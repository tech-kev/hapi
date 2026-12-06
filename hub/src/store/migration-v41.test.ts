import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './index'

describe('migration v40 → v41 (session tasks, SOF-65)', () => {
    it('adds the task tables and keeps sessions, messages and the account of a v40 database', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-tasks-v41-migration-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            const session = first.sessions.getOrCreateSession('v40-session', { path: '/work', host: 'h' }, null, 'default')
            first.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'hello' } }, 'local-1')
            first.adminAccount.setAccount('admin', 'hash')
            first.close()
            // Shape of a v40 database: no task tables.
            const db = new Database(dbPath)
            db.exec('DROP TABLE session_task_runs; DROP TABLE session_tasks; PRAGMA user_version = 40;')
            db.close()

            const store = new Store(dbPath)
            try {
                const version = (store as unknown as { db: Database }).db.prepare('PRAGMA user_version').get() as { user_version: number }
                expect(version.user_version).toBe(41)
                expect(store.sessions.getSession(session.id)?.metadata).toMatchObject({ path: '/work' })
                expect(store.messages.getMessages(session.id, 10)).toHaveLength(1)
                expect(store.adminAccount.getAccount()?.username).toBe('admin')

                const task = store.sessionTasks.create({
                    sessionId: session.id,
                    kind: 'repeat',
                    items: ['check the build'],
                    intervalMs: 60_000,
                    startAt: 1_000,
                    maxRuns: 3,
                    now: 1_000
                })
                expect(store.sessionTasks.list(session.id).map((t) => t.id)).toEqual([task.id])
                store.sessionTasks.recordRun({
                    sessionId: session.id,
                    taskId: task.id,
                    taskKind: 'repeat',
                    runNumber: 1,
                    outcome: 'sent',
                    scheduledFor: 1_000
                }, 1_000)
                expect(store.sessionTasks.listRuns(session.id, 10)).toHaveLength(1)

                // Session delete cascades to tasks and history.
                expect(store.sessions.deleteSession(session.id, 'default')).toBe(true)
                expect(store.sessionTasks.getById(task.id)).toBeNull()
                expect(store.sessionTasks.listRuns(session.id, 10)).toHaveLength(0)
            } finally {
                store.close()
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('is idempotent when the tables already exist', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-tasks-v41-idem-'))
        const dbPath = join(dir, 'hapi.db')
        try {
            const first = new Store(dbPath)
            const session = first.sessions.getOrCreateSession('s', { path: '/w', host: 'h' }, null, 'default')
            const task = first.sessionTasks.create({
                sessionId: session.id, kind: 'queue', items: ['a', 'b'], intervalMs: 0, startAt: 5, maxRuns: null, now: 5
            })
            first.close()
            const db = new Database(dbPath)
            db.exec('PRAGMA user_version = 40;')
            db.close()

            const store = new Store(dbPath)
            try {
                expect(store.sessionTasks.getById(task.id)?.items).toEqual(['a', 'b'])
            } finally {
                store.close()
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
