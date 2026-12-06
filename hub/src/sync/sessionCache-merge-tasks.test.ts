import { describe, expect, it } from 'bun:test'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import type { EventPublisher } from './eventPublisher'
import { SessionCache } from './sessionCache'

// SOF-65: a merge (resume with a new id, dedup) must not drop session tasks
// through the ON DELETE CASCADE of the old row.
describe('mergeSessions - session task transfer', () => {
    it('moves tasks and their history to the surviving session and announces it', async () => {
        const store = new Store(':memory:')
        const events: SyncEvent[] = []
        const cache = new SessionCache(store, { emit: (event: SyncEvent) => { events.push(event) } } as unknown as EventPublisher)
        const oldSession = cache.getOrCreateSession('merge-old', { path: '/tmp/p', host: 'h', flavor: 'claude' }, null, 'default')
        const newSession = cache.getOrCreateSession('merge-new', { path: '/tmp/p', host: 'h', flavor: 'claude' }, null, 'default')
        const task = store.sessionTasks.create({
            sessionId: oldSession.id, kind: 'repeat', items: ['x'], intervalMs: 60_000, startAt: 1, maxRuns: null, now: 1
        })
        store.sessionTasks.recordRun({ sessionId: oldSession.id, taskId: task.id, taskKind: 'repeat', runNumber: 1, outcome: 'sent', scheduledFor: 1 }, 1)

        await cache.mergeSessions(oldSession.id, newSession.id, 'default')

        expect(store.sessionTasks.getById(task.id)?.sessionId).toBe(newSession.id)
        expect(store.sessionTasks.listRuns(newSession.id, 10)).toHaveLength(1)
        expect(events.some((event) => event.type === 'session-tasks-changed' && event.sessionId === newSession.id)).toBe(true)
        store.close()
    })
})
