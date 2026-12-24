/**
 * SOF-210: page the Claude main thread without subagent ("sidechain") rows and
 * fetch one subagent's rows on demand (`messages.sidechain_parent`).
 */
import { describe, expect, it } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { Database as SqliteDatabase } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Server } from 'socket.io'
import { Store } from './index'
import { MessageService } from '../sync/messageService'

let uuidCounter = 0

/** A Claude passthrough row as the CLI stores it. Padded past the codec's
 *  compression threshold so the row lands as a zstd BLOB, like real rows. */
function claudeRow(text: string, sidechain?: { parent?: string }): unknown {
    uuidCounter += 1
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: {
                type: 'assistant',
                uuid: `uuid-${uuidCounter}`,
                sessionId: 'claude-session',
                cwd: '/home/user/project',
                ...(sidechain ? { isSidechain: true } : { isSidechain: false }),
                ...(sidechain?.parent !== undefined ? { parentToolUseId: sidechain.parent } : {}),
                message: {
                    role: 'assistant',
                    content: [{ type: 'text', text: `${text} ${'lorem ipsum '.repeat(40)}` }]
                }
            }
        },
        meta: { sentFrom: 'cli' }
    }
}

function rawDb(store: Store): Database {
    return (store as unknown as { db: Database }).db
}

function makeService(store: Store): MessageService {
    const io = {
        of: () => ({
            to: () => ({ emit: () => {}, timeout: () => ({ emit: () => {} }) }),
            adapter: { rooms: { get: () => undefined } }
        })
    } as unknown as Server
    return new MessageService(store, io, { emit: () => {} } as never)
}

type Seeded = { store: Store; sessionId: string; ids: Record<string, string> }

/**
 * Timeline (createdAt = invokedAt for agent rows without localId):
 *   m1 (main) 1000, a1 (agent A) 2000, b1 (agent B) 3000, a2 (agent A) 4000,
 *   m2 (main) 5000, legacy (sidechain, no parent) 6000, m3 (main) 7000
 */
function seed(): Seeded {
    const store = new Store(':memory:')
    const session = store.sessions.getOrCreateSession('sidechain', { path: '/tmp/sidechain' }, null, 'default')
    const ids: Record<string, string> = {}
    const add = (key: string, content: unknown, at: number) => {
        ids[key] = store.messages.addMessage(session.id, content, undefined, undefined, at).id
    }
    add('m1', claudeRow('main 1'), 1_000)
    add('a1', claudeRow('agent A 1', { parent: 'toolu_A' }), 2_000)
    add('b1', claudeRow('agent B 1', { parent: 'toolu_B' }), 3_000)
    add('a2', claudeRow('agent A 2', { parent: 'toolu_A' }), 4_000)
    add('m2', claudeRow('main 2'), 5_000)
    add('legacy', claudeRow('legacy sidechain', {}), 6_000)
    add('m3', claudeRow('main 3'), 7_000)
    return { store, sessionId: session.id, ids }
}

describe('messages.sidechain_parent column', () => {
    it('classifies compressed Claude rows on insert', () => {
        const { store, ids } = seed()
        const rows = rawDb(store).prepare(
            'SELECT id, typeof(content) AS kind, sidechain_parent FROM messages ORDER BY seq'
        ).all() as Array<{ id: string; kind: string; sidechain_parent: string | null }>
        const byId = new Map(rows.map((row) => [row.id, row]))
        // Real Claude rows are zstd BLOBs: SQLite JSON functions cannot see into them.
        expect(byId.get(ids.a1!)!.kind).toBe('blob')
        expect(byId.get(ids.m1!)!.sidechain_parent).toBeNull()
        expect(byId.get(ids.a1!)!.sidechain_parent).toBe('toolu_A')
        expect(byId.get(ids.b1!)!.sidechain_parent).toBe('toolu_B')
        expect(byId.get(ids.legacy!)!.sidechain_parent).toBe('')
        expect(byId.get(ids.m3!)!.sidechain_parent).toBeNull()
        store.close()
    })

    it('classifies rows written by the copy and fork paths', () => {
        const { store, sessionId } = seed()
        const target = store.sessions.getOrCreateSession('fork', { path: '/tmp/fork' }, null, 'default')
        const source = store.messages.getAllMessages(sessionId)
        store.messages.copyMessagesToSession(target.id, source)
        store.messages.copyMessageToSession(target.id, source[1]!)
        const parents = rawDb(store).prepare(
            'SELECT sidechain_parent FROM messages WHERE session_id = ? ORDER BY seq'
        ).all(target.id) as Array<{ sidechain_parent: string | null }>
        expect(parents.map((row) => row.sidechain_parent)).toEqual([
            null, 'toolu_A', 'toolu_B', 'toolu_A', null, '', null, 'toolu_A'
        ])
        store.close()
    })

    it('uses the partial indexes for both filtered paging queries', () => {
        const { store, sessionId } = seed()
        const db = rawDb(store)
        const plan = (sql: string, params: Record<string, string | number>) =>
            (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params) as Array<{ detail: string }>)
                .map((row) => row.detail).join(' | ')
        const mainPlan = plan(`
            SELECT *, COALESCE(invoked_at, created_at) AS position_at FROM messages
            WHERE session_id = @sessionId AND sidechain_parent IS NULL
              AND (COALESCE(invoked_at, created_at) < @beforeAt OR (COALESCE(invoked_at, created_at) = @beforeAt AND seq < @beforeSeq))
            ORDER BY position_at DESC, seq DESC LIMIT 200
        `, { sessionId, beforeAt: 9_999, beforeSeq: 99 })
        expect(mainPlan).toContain('idx_messages_main_thread_position')
        expect(mainPlan).not.toContain('TEMP B-TREE')
        const parentPlan = plan(`
            SELECT *, COALESCE(invoked_at, created_at) AS position_at FROM messages
            WHERE session_id = @sessionId AND sidechain_parent = @parentToolUseId
            ORDER BY position_at DESC, seq DESC LIMIT 200
        `, { sessionId, parentToolUseId: 'toolu_A' })
        expect(parentPlan).toContain('idx_messages_sidechain_parent_position')
        expect(parentPlan).not.toContain('TEMP B-TREE')
        store.close()
    })

    it('adds the column to an existing database on open and classifies existing rows via the backfill', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-sidechain-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            const session = first.sessions.getOrCreateSession('old', { path: '/tmp/old' }, null, 'default')
            const main = first.messages.addMessage(session.id, claudeRow('main'), undefined, undefined, 1_000)
            const sub = first.messages.addMessage(session.id, claudeRow('sub', { parent: 'toolu_X' }), undefined, undefined, 2_000)
            const legacy = first.messages.addMessage(session.id, claudeRow('legacy', {}), undefined, undefined, 3_000)
            const user = first.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'hi' } }, 'local-1')
            first.close()

            // Simulate a database from before SOF-210: no column, no indexes.
            const raw = new SqliteDatabase(dbPath)
            raw.exec('DROP INDEX idx_messages_main_thread_position')
            raw.exec('DROP INDEX idx_messages_sidechain_parent_position')
            raw.exec('ALTER TABLE messages DROP COLUMN sidechain_parent')
            expect((raw.prepare('PRAGMA table_xinfo(messages)').all() as Array<{ name: string }>)
                .some((column) => column.name === 'sidechain_parent')).toBe(false)
            raw.close()

            const reopened = new Store(dbPath)
            const db = rawDb(reopened)
            // Opening only adds the column and records the range; rows stay
            // unclassified (main thread) until the backfill runs.
            expect(reopened.getSidechainBackfillState()).toEqual({ boundary: 4, cursor: 0 })
            expect((db.prepare('SELECT COUNT(*) AS n FROM messages WHERE sidechain_parent IS NOT NULL').get() as { n: number }).n).toBe(0)
            const result = reopened.runSidechainBackfillChunk(100)
            expect(result).toMatchObject({ scanned: 4, classified: 2, done: true })
            expect(reopened.getSidechainBackfillState()).toBeNull()
            const parents = new Map((db.prepare('SELECT id, sidechain_parent FROM messages').all() as Array<{
                id: string
                sidechain_parent: string | null
            }>).map((row) => [row.id, row.sidechain_parent]))
            expect(parents.get(main.id)).toBeNull()
            expect(parents.get(sub.id)).toBe('toolu_X')
            expect(parents.get(legacy.id)).toBe('')
            expect(parents.get(user.id)).toBeNull()
            const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'").all() as Array<{ name: string }>)
                .map((row) => row.name)
            expect(indexes).toContain('idx_messages_main_thread_position')
            expect(indexes).toContain('idx_messages_sidechain_parent_position')
            expect(reopened.messages.getMessagesByPosition(session.id, 10, undefined, { thread: 'main' }).map((m) => m.id))
                .toEqual([main.id, user.id])
            reopened.close()

            // Idempotent: a third open neither fails nor schedules a new backfill.
            const third = new Store(dbPath)
            expect(third.getSidechainBackfillState()).toBeNull()
            third.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('resumes a partial backfill from the persisted cursor after a restart', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-sidechain-resume-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            const session = first.sessions.getOrCreateSession('resume', { path: '/tmp/resume' }, null, 'default')
            const ids: string[] = []
            for (let i = 0; i < 7; i += 1) {
                const content = i % 2 === 0 ? claudeRow(`main ${i}`) : claudeRow(`sub ${i}`, { parent: `toolu_${i}` })
                ids.push(first.messages.addMessage(session.id, content, undefined, undefined, 1_000 + i).id)
            }
            first.close()
            const raw = new SqliteDatabase(dbPath)
            raw.exec('DROP INDEX idx_messages_main_thread_position')
            raw.exec('DROP INDEX idx_messages_sidechain_parent_position')
            raw.exec('ALTER TABLE messages DROP COLUMN sidechain_parent')
            raw.close()

            const second = new Store(dbPath)
            // A row written after the column exists is classified on insert and
            // lies above the boundary, so the backfill never needs to visit it.
            const late = second.messages.addMessage(session.id, claudeRow('late sub', { parent: 'toolu_late' }), undefined, undefined, 9_000)
            expect(second.runSidechainBackfillChunk(3)).toMatchObject({ scanned: 3, classified: 1, done: false, cursor: 3, boundary: 7 })
            second.close() // "crash" mid-way

            const third = new Store(dbPath)
            expect(third.getSidechainBackfillState()).toEqual({ boundary: 7, cursor: 3 })
            const parentOf = (id: string) => (rawDb(third).prepare('SELECT sidechain_parent AS p FROM messages WHERE id = ?').get(id) as { p: string | null }).p
            expect(parentOf(ids[1]!)).toBe('toolu_1')
            expect(parentOf(ids[3]!)).toBeNull() // not reached yet
            expect(parentOf(late.id)).toBe('toolu_late')
            expect(third.runSidechainBackfillChunk(3)).toMatchObject({ scanned: 3, classified: 2, done: false, cursor: 6 })
            expect(third.runSidechainBackfillChunk(3)).toMatchObject({ scanned: 1, classified: 0, done: true })
            expect(third.getSidechainBackfillState()).toBeNull()
            expect(ids.map(parentOf)).toEqual([null, 'toolu_1', null, 'toolu_3', null, 'toolu_5', null])
            // Only sidechain rows were written; a further chunk is a no-op.
            expect(third.runSidechainBackfillChunk(3)).toMatchObject({ scanned: 0, done: true })
            third.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('runs the backfill loop in the background and stops on close', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-sidechain-loop-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            const session = first.sessions.getOrCreateSession('loop', { path: '/tmp/loop' }, null, 'default')
            for (let i = 0; i < 10; i += 1) {
                first.messages.addMessage(session.id, claudeRow(`sub ${i}`, { parent: 'toolu_L' }), undefined, undefined, 1_000 + i)
            }
            first.close()
            const dropColumn = () => {
                const raw = new SqliteDatabase(dbPath)
                raw.exec('DROP INDEX idx_messages_main_thread_position')
                raw.exec('DROP INDEX idx_messages_sidechain_parent_position')
                raw.exec('UPDATE messages SET sidechain_parent = NULL')
                raw.exec('ALTER TABLE messages DROP COLUMN sidechain_parent')
                raw.close()
            }
            dropColumn()

            const logs: string[] = []
            const store = new Store(dbPath)
            const handle = store.startSidechainBackfill({ chunkSize: 3, pauseMs: 0, log: (m) => logs.push(m) })
            // Nothing ran synchronously: startup is not blocked.
            expect(store.getSidechainBackfillState()).toEqual({ boundary: 10, cursor: 0 })
            await handle.finished
            expect(store.getSidechainBackfillState()).toBeNull()
            expect(store.messages.getMessagesByPosition(session.id, 50, undefined, { parentToolUseId: 'toolu_L' })).toHaveLength(10)
            expect(logs[0]).toContain('started')
            expect(logs.at(-1)).toContain('finished: 10 of 10')
            store.close()

            // Closing mid-way stops the loop; the cursor survives for the next start.
            dropColumn()
            const again = new Store(dbPath)
            const stopped = again.startSidechainBackfill({ chunkSize: 3, pauseMs: 5, log: () => {} })
            await new Promise((resolve) => setTimeout(resolve, 1))
            again.close()
            await stopped.finished
            const resumed = new Store(dbPath)
            const state = resumed.getSidechainBackfillState()
            expect(state).not.toBeNull()
            expect(state!.cursor).toBeLessThan(10)
            await resumed.startSidechainBackfill({ chunkSize: 100, pauseMs: 0, log: () => {} }).finished
            expect(resumed.getSidechainBackfillState()).toBeNull()
            resumed.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('store position paging with a thread filter', () => {
    it('keeps the unfiltered behavior without a filter or with thread=all', () => {
        const { store, sessionId, ids } = seed()
        const all = [ids.m1, ids.a1, ids.b1, ids.a2, ids.m2, ids.legacy, ids.m3]
        expect(store.messages.getMessagesByPosition(sessionId, 50).map((m) => m.id)).toEqual(all)
        expect(store.messages.getMessagesByPosition(sessionId, 50, undefined, { thread: 'all' }).map((m) => m.id)).toEqual(all)
        expect(store.messages.getMessagesAfterPosition(sessionId, 50, { at: 0, seq: 0 }).map((m) => m.id)).toEqual(all)
        store.close()
    })

    it('thread=main skips every sidechain row, before and after a cursor', () => {
        const { store, sessionId, ids } = seed()
        const main = (before?: { at: number; seq: number }, limit = 50) =>
            store.messages.getMessagesByPosition(sessionId, limit, before, { thread: 'main' }).map((m) => m.id)
        expect(main()).toEqual([ids.m1, ids.m2, ids.m3])
        expect(main(undefined, 2)).toEqual([ids.m2, ids.m3])
        const m2 = store.messages.getMessageById(sessionId, ids.m2!)!
        expect(main({ at: 5_000, seq: m2.seq })).toEqual([ids.m1])
        expect(store.messages.getMessagesAfterPosition(sessionId, 50, { at: 1_000, seq: 1 }, undefined, { thread: 'main' })
            .map((m) => m.id)).toEqual([ids.m2, ids.m3])
        store.close()
    })

    it('parentToolUseId returns only that agent, also for legacy rows', () => {
        const { store, sessionId, ids } = seed()
        const parent = (parentToolUseId: string) =>
            store.messages.getMessagesByPosition(sessionId, 50, undefined, { parentToolUseId }).map((m) => m.id)
        expect(parent('toolu_A')).toEqual([ids.a1, ids.a2])
        expect(parent('toolu_B')).toEqual([ids.b1])
        expect(parent('')).toEqual([ids.legacy])
        expect(parent('toolu_missing')).toEqual([])
        const a1 = store.messages.getMessageById(sessionId, ids.a1!)!
        expect(store.messages.getMessagesAfterPosition(sessionId, 50, { at: 2_000, seq: a1.seq }, undefined, { parentToolUseId: 'toolu_A' })
            .map((m) => m.id)).toEqual([ids.a2])
        store.close()
    })

    it('rejects combining both filters', () => {
        const { store, sessionId } = seed()
        expect(() => store.messages.getMessagesByPosition(sessionId, 10, undefined, { thread: 'main', parentToolUseId: 'toolu_A' }))
            .toThrow('mutually exclusive')
        store.close()
    })
})

describe('MessageService.getMessagesPage with a thread filter', () => {
    it('without a filter pages raw rows as before', () => {
        const { store, sessionId, ids } = seed()
        const page = makeService(store).getMessagesPage(sessionId, { limit: 2, before: null })
        expect(page.messages.map((m) => m.id)).toEqual([ids.legacy, ids.m3])
        expect(page.page.hasMore).toBe(true)
        store.close()
    })

    it('thread=main reaches main rows behind 200+ newest sidechain rows', () => {
        const store = new Store(':memory:')
        const session = store.sessions.getOrCreateSession('heavy', { path: '/tmp/heavy' }, null, 'default')
        const old1 = store.messages.addMessage(session.id, claudeRow('old main 1'), undefined, undefined, 1_000)
        const old2 = store.messages.addMessage(session.id, claudeRow('old main 2'), undefined, undefined, 2_000)
        for (let i = 0; i < 250; i += 1) {
            store.messages.addMessage(session.id, claudeRow(`sub ${i}`, { parent: `toolu_${i % 19}` }), undefined, undefined, 10_000 + i)
        }
        const service = makeService(store)

        const latest = service.getMessagesPage(session.id, { limit: 1, before: null, thread: 'main' })
        expect(latest.messages.map((m) => m.id)).toEqual([old2.id])
        expect(latest.page.nextBeforeAt).toBe(2_000)
        expect(latest.page.nextBeforeSeq).toBe(old2.seq)
        expect(latest.page.hasMore).toBe(true)
        // Snapshot head still describes the whole session (incl. sidechain rows).
        expect(latest.page.snapshotHeadAt).toBe(10_249)
        expect(latest.page.readThroughRevision).toBeDefined()

        const older = service.getMessagesPage(session.id, {
            limit: 1,
            before: { at: latest.page.nextBeforeAt!, seq: latest.page.nextBeforeSeq! },
            thread: 'main'
        })
        expect(older.messages.map((m) => m.id)).toEqual([old1.id])
        expect(older.page.hasMore).toBe(false)

        // Unfiltered, the latest 200 rows are all sidechain rows.
        const raw = service.getMessagesPage(session.id, { limit: 200, before: null })
        expect(raw.messages.some((m) => m.id === old1.id || m.id === old2.id)).toBe(false)
        store.close()
    })

    it('parentToolUseId pages one agent and does not pin queued main-thread rows', () => {
        const { store, sessionId, ids } = seed()
        const queued = store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: 'queued' } }, 'local-queued')
        const service = makeService(store)

        const page = service.getMessagesPage(sessionId, { limit: 1, before: null, parentToolUseId: 'toolu_A' })
        expect(page.messages.map((m) => m.id)).toEqual([ids.a2])
        expect(page.page.hasMore).toBe(true)
        expect(page.page.nextBeforeAt).toBe(4_000)
        expect(page.page.readThroughRevision).toBeUndefined()

        const older = service.getMessagesPage(sessionId, {
            limit: 1,
            before: { at: page.page.nextBeforeAt!, seq: page.page.nextBeforeSeq! },
            parentToolUseId: 'toolu_A'
        })
        expect(older.messages.map((m) => m.id)).toEqual([ids.a1])
        expect(older.page.hasMore).toBe(false)

        // thread=main still pins the uninvoked local row out of band.
        const main = service.getMessagesPage(sessionId, { limit: 1, before: null, thread: 'main' })
        expect(main.messages.map((m) => m.id)).toContain(queued.id)
        store.close()
    })

    it('after-paging with thread=main skips sidechain rows and jumps the cursor to the head', () => {
        const { store, sessionId, ids } = seed()
        const m1 = store.messages.getMessageById(sessionId, ids.m1!)!
        const service = makeService(store)
        const page = service.getMessagesPage(sessionId, { limit: 50, after: { at: 1_000, seq: m1.seq }, thread: 'main' })
        expect(page.messages.map((m) => m.id)).toEqual([ids.m2, ids.m3])
        expect(page.page.hasMore).toBe(false)
        expect(page.page.nextAfterAt).toBe(7_000)

        // Trailing sidechain rows after the last main row: cursor still reaches the head.
        store.messages.addMessage(sessionId, claudeRow('late sub', { parent: 'toolu_A' }), undefined, undefined, 8_000)
        const tail = service.getMessagesPage(sessionId, { limit: 50, after: { at: 1_000, seq: m1.seq }, thread: 'main' })
        expect(tail.messages.map((m) => m.id)).toEqual([ids.m2, ids.m3])
        expect(tail.page.hasMore).toBe(false)
        expect(tail.page.nextAfterAt).toBe(8_000)
        expect(tail.page.snapshotHeadAt).toBe(8_000)
        store.close()
    })

    it('rejects thread together with parentToolUseId', () => {
        const { store, sessionId } = seed()
        expect(() => makeService(store).getMessagesPage(sessionId, {
            limit: 10,
            before: null,
            thread: 'main',
            parentToolUseId: 'toolu_A'
        })).toThrow('mutually exclusive')
        store.close()
    })

    it('message context with thread=main skips sidechain neighbours', () => {
        const { store, sessionId, ids } = seed()
        const service = makeService(store)
        const context = service.getMessageContext(sessionId, ids.m2!, { thread: 'main' })!
        expect(context.messages.map((m) => m.id)).toEqual([ids.m1, ids.m2, ids.m3])
        expect(context.page.hasMore).toBe(false)
        const unfiltered = service.getMessageContext(sessionId, ids.m2!)!
        expect(unfiltered.messages).toHaveLength(7)
        store.close()
    })
})
