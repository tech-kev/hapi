import type { Database } from 'bun:sqlite'

import { decodeMessageContent } from './contentCodec'
import { sidechainParentOf } from './messages'
import { prepareCached } from './statementCache'

/**
 * SOF-210: background classification of rows that existed before the
 * `messages.sidechain_parent` column was added.
 *
 * Store.ensureSidechainParentColumn only adds the column (fast) and records the
 * boundary = MAX(rowid) at that moment. Rows above the boundary are written by
 * code that already sets the column. Rows up to it are classified here in short
 * chunks by ascending rowid after the hub is up, so a large database never
 * delays startup (and `/health`). The cursor is persisted after every chunk, so
 * a restart or crash resumes where it stopped.
 *
 * Until the backfill finishes, old subagent rows still have
 * `sidechain_parent IS NULL` and therefore show up in `thread=main` pages.
 * That is not a correctness problem: clients already drop sidechain rows they
 * cannot attach to a parent card; the pages are just less dense for a while.
 */

/** Unversioned fork key/value table (like the column itself, it must not
 *  consume a schema version that upstream may claim). */
export const FORK_META_TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS fork_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
`

const BOUNDARY_KEY = 'sidechain_backfill_boundary'
const CURSOR_KEY = 'sidechain_backfill_cursor'

export const SIDECHAIN_BACKFILL_CHUNK_SIZE = 1000

export type SidechainBackfillState = { boundary: number; cursor: number }

export type SidechainBackfillChunkResult = {
    scanned: number
    classified: number
    done: boolean
    cursor: number
    boundary: number
}

/** Record the backfill range when the column has just been added. Call inside
 *  the same transaction as the ALTER TABLE. */
export function initSidechainBackfill(db: Database): void {
    const row = db.prepare('SELECT MAX(rowid) AS maxRowid FROM messages').get() as { maxRowid: number | null }
    const boundary = row.maxRowid ?? 0
    if (boundary <= 0) return
    const upsert = db.prepare('INSERT INTO fork_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    upsert.run(BOUNDARY_KEY, String(boundary))
    upsert.run(CURSOR_KEY, '0')
}

export function getSidechainBackfillState(db: Database): SidechainBackfillState | null {
    const rows = prepareCached(db, 'SELECT key, value FROM fork_meta WHERE key IN (?, ?)')
        .all(BOUNDARY_KEY, CURSOR_KEY) as Array<{ key: string; value: string }>
    const values = new Map(rows.map((row) => [row.key, Number(row.value)]))
    const boundary = values.get(BOUNDARY_KEY)
    if (boundary === undefined || !Number.isFinite(boundary)) return null
    const cursor = values.get(CURSOR_KEY)
    return { boundary, cursor: cursor !== undefined && Number.isFinite(cursor) ? cursor : 0 }
}

const utf8Decoder = new TextDecoder()

/** Classify one chunk (rowid > cursor, <= boundary) in one short transaction
 *  and persist the new cursor. Only sidechain rows are written; main-thread
 *  rows stay NULL. Removes the state once the boundary is reached. */
export function runSidechainBackfillChunk(
    db: Database,
    chunkSize: number = SIDECHAIN_BACKFILL_CHUNK_SIZE
): SidechainBackfillChunkResult {
    return db.transaction(() => {
        const state = getSidechainBackfillState(db)
        if (!state) return { scanned: 0, classified: 0, done: true, cursor: 0, boundary: 0 }
        const limit = Math.max(1, Math.floor(chunkSize))
        const rows = prepareCached(db, `
            SELECT rowid AS rid, content FROM messages
            WHERE rowid > ? AND rowid <= ?
            ORDER BY rowid ASC
            LIMIT ?
        `).all(state.cursor, state.boundary, limit) as Array<{ rid: number; content: string | Uint8Array }>

        const update = prepareCached(db, 'UPDATE messages SET sidechain_parent = ? WHERE rowid = ?')
        let classified = 0
        for (const row of rows) {
            let json: string
            try {
                // Bun's native zstd is several times faster per call than
                // node:zlib, which matters when every old row is visited once.
                json = typeof row.content === 'string'
                    ? row.content
                    : utf8Decoder.decode(Bun.zstdDecompressSync(row.content))
            } catch {
                continue
            }
            if (!json.includes('"isSidechain"')) continue
            const parent = sidechainParentOf(decodeMessageContent(json))
            if (parent === null) continue
            update.run(parent, row.rid)
            classified += 1
        }

        const last = rows.length > 0 ? rows[rows.length - 1]!.rid : state.boundary
        const done = rows.length < limit || last >= state.boundary
        if (done) {
            prepareCached(db, 'DELETE FROM fork_meta WHERE key IN (?, ?)').run(BOUNDARY_KEY, CURSOR_KEY)
        } else {
            prepareCached(db, 'UPDATE fork_meta SET value = ? WHERE key = ?').run(String(last), CURSOR_KEY)
        }
        return { scanned: rows.length, classified, done, cursor: done ? state.boundary : last, boundary: state.boundary }
    })()
}

export type SidechainBackfillHandle = {
    /** Stop after the current chunk; the persisted cursor lets the next start resume. */
    stop(): void
    /** Resolves when the backfill finished, was stopped, or failed (never rejects). */
    finished: Promise<void>
}

/**
 * Drive the backfill chunk by chunk off the synchronous startup path, yielding
 * to the event loop between chunks. `runChunk` returns null once the store is
 * closed, which ends the loop quietly.
 */
export function startSidechainBackfillLoop(options: {
    getState: () => SidechainBackfillState | null
    runChunk: (chunkSize: number) => SidechainBackfillChunkResult | null
    chunkSize?: number
    pauseMs?: number
    progressLogMs?: number
    log?: (message: string) => void
}): SidechainBackfillHandle {
    const chunkSize = options.chunkSize ?? SIDECHAIN_BACKFILL_CHUNK_SIZE
    const pauseMs = options.pauseMs ?? 10
    const progressLogMs = options.progressLogMs ?? 10_000
    const log = options.log ?? ((message: string) => console.log(message))
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let resolveFinished: () => void = () => {}
    const finished = new Promise<void>((resolve) => { resolveFinished = resolve })

    const initial = options.getState()
    if (!initial) {
        resolveFinished()
        return { stop: () => {}, finished }
    }

    const started = Date.now()
    let lastLog = started
    let scanned = 0
    let classified = 0
    log(`[Store] Subagent row backfill started (rowid ${initial.cursor} → ${initial.boundary}).`)

    const finish = () => {
        timer = null
        resolveFinished()
    }

    const step = () => {
        if (stopped) return finish()
        let result: SidechainBackfillChunkResult | null
        try {
            result = options.runChunk(chunkSize)
        } catch (error) {
            log(`[Store] Subagent row backfill failed, resumes on next start: ${error instanceof Error ? error.message : String(error)}`)
            return finish()
        }
        if (!result) return finish()
        scanned += result.scanned
        classified += result.classified
        if (result.done) {
            log(`[Store] Subagent row backfill finished: ${classified} of ${scanned} rows classified as subagent rows (${Date.now() - started} ms).`)
            return finish()
        }
        if (Date.now() - lastLog >= progressLogMs) {
            lastLog = Date.now()
            log(`[Store] Subagent row backfill: rowid ${result.cursor} of ${result.boundary}, ${classified} subagent rows so far.`)
        }
        timer = setTimeout(step, pauseMs)
    }

    timer = setTimeout(step, 0)
    return {
        stop: () => {
            if (stopped) return
            stopped = true
            if (timer) {
                clearTimeout(timer)
                finish()
            }
        },
        finished
    }
}
