import { afterEach, describe, expect, it } from 'bun:test'
import { toSessionSummary } from '@hapi/protocol'
import type { SessionPatch, SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import type { EventPublisher } from './eventPublisher'
import { SessionCache } from './sessionCache'

// SOF-82: the list spinner also runs for background work after the turn
// ended, so the hub keeps the start of the whole work stretch.

function createPublisher(events: SyncEvent[]): EventPublisher {
    return {
        emit: (event: SyncEvent) => {
            events.push(event)
        }
    } as unknown as EventPublisher
}

function workStartPatches(events: SyncEvent[], sessionId: string): Array<number | null> {
    return events
        .filter((event): event is Extract<SyncEvent, { type: 'session-updated' }> =>
            event.type === 'session-updated' && event.sessionId === sessionId)
        .map((event) => event.data as SessionPatch | undefined)
        .filter((data) => data !== undefined && Object.prototype.hasOwnProperty.call(data, 'workStartedAt'))
        .map((data) => data!.workStartedAt ?? null)
}

const originalDateNow = Date.now
let clock = 0
function setNow(value: number): void {
    clock = value
    Date.now = () => clock
}

afterEach(() => {
    Date.now = originalDateNow
})

const task = { id: 'task-1', type: 'local_agent', description: 'Review the network' }

function createCache() {
    const store = new Store(':memory:')
    const events: SyncEvent[] = []
    const cache = new SessionCache(store, createPublisher(events))
    const session = cache.getOrCreateSession(
        `work-started-${Math.random()}`,
        { path: '/tmp/project', host: 'localhost', flavor: 'claude' },
        null,
        'default'
    )
    return { store, events, cache, sessionId: session.id }
}

describe('workStartedAt (SOF-82)', () => {
    it('keeps the turn start while background tasks outlive the turn', () => {
        const base = originalDateNow() - 60_000
        setNow(base)
        const { store, events, cache, sessionId } = createCache()

        cache.handleSessionAlive({ sid: sessionId, time: base, thinking: false })
        expect(cache.getSession(sessionId)?.workStartedAt ?? null).toBeNull()

        cache.markMessageQueued(sessionId, base + 1_000, base + 1_000)
        expect(cache.getSession(sessionId)?.activeTurnStartedAt).toBe(base + 1_000)
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base + 1_000)

        setNow(base + 5_000)
        cache.handleSessionAlive({ sid: sessionId, time: base + 5_000, thinking: true })
        cache.setBackgroundTasks(sessionId, [task])
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base + 1_000)

        // The turn ends, the background agent keeps running.
        events.length = 0
        setNow(base + 20_000)
        cache.handleSessionAlive({ sid: sessionId, time: base + 20_000, thinking: false })
        const session = cache.getSession(sessionId)!
        expect(session.thinking).toBe(false)
        expect(session.activeTurnStartedAt).toBeNull()
        expect(session.workStartedAt).toBe(base + 1_000)
        expect(toSessionSummary(session).workStartedAt).toBe(base + 1_000)
        expect(workStartPatches(events, sessionId)).toEqual([base + 1_000])

        // The last task finishes: the stretch ends.
        events.length = 0
        setNow(base + 40_000)
        cache.setBackgroundTasks(sessionId, [])
        expect(cache.getSession(sessionId)?.workStartedAt).toBeNull()
        expect(workStartPatches(events, sessionId)).toEqual([null])
        store.close()
    })

    it('starts now when the agent works without a prompt', () => {
        const base = originalDateNow() - 60_000
        setNow(base)
        const { store, cache, sessionId } = createCache()
        cache.handleSessionAlive({ sid: sessionId, time: base, thinking: false })

        setNow(base + 3_000)
        cache.setBackgroundTasks(sessionId, [task])
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base + 3_000)

        cache.setBackgroundTasks(sessionId, [])
        expect(cache.getSession(sessionId)?.workStartedAt).toBeNull()

        setNow(base + 7_000)
        cache.noteDerivedWork(sessionId, true)
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base + 7_000)
        cache.noteDerivedWork(sessionId, false)
        expect(cache.getSession(sessionId)?.workStartedAt).toBeNull()
        store.close()
    })

    it('keeps an earlier background start when a prompt arrives meanwhile', () => {
        const base = originalDateNow() - 60_000
        setNow(base)
        const { store, cache, sessionId } = createCache()
        cache.handleSessionAlive({ sid: sessionId, time: base, thinking: false })
        cache.setBackgroundTasks(sessionId, [task])

        setNow(base + 10_000)
        cache.markMessageQueued(sessionId, base + 10_000, base + 10_000)
        const session = cache.getSession(sessionId)!
        expect(session.activeTurnStartedAt).toBe(base + 10_000)
        expect(session.workStartedAt).toBe(base)
        store.close()
    })

    it('is cleared when the session ends or expires and survives a refresh', () => {
        const base = originalDateNow() - 60_000
        setNow(base)
        const { store, events, cache, sessionId } = createCache()
        cache.handleSessionAlive({ sid: sessionId, time: base, thinking: false })
        cache.setBackgroundTasks(sessionId, [task])

        cache.refreshSession(sessionId)
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base)

        events.length = 0
        cache.handleSessionEnd({ sid: sessionId, time: base + 1_000 })
        expect(cache.getSession(sessionId)?.workStartedAt).toBeNull()
        expect(workStartPatches(events, sessionId)).toEqual([null])

        cache.handleSessionAlive({ sid: sessionId, time: base + 2_000, thinking: false })
        cache.setBackgroundTasks(sessionId, [task])
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base)
        cache.expireInactive(base + 120_000)
        expect(cache.getSession(sessionId)?.workStartedAt).toBeNull()
        store.close()
    })

    it('publishes a change caused by a forwarded CLI patch', () => {
        const base = originalDateNow() - 60_000
        setNow(base)
        const { store, events, cache, sessionId } = createCache()
        cache.handleSessionAlive({ sid: sessionId, time: base, thinking: false })

        events.length = 0
        expect(cache.applySessionPatch(sessionId, { backgroundTaskCount: 1 })).toBe(true)
        expect(cache.getSession(sessionId)?.workStartedAt).toBe(base)
        expect(workStartPatches(events, sessionId)).toEqual([base])
        store.close()
    })
})
