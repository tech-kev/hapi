import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Session } from '@hapi/protocol/types'
import { Store } from '../store'
import { SessionTaskRunner, QUEUE_MIN_GAP_MS, SESSION_TASK_QUOTA_RESET_MARGIN_MS, type SessionWakeOutcome } from './sessionTaskRunner'

const MIN = 60_000

type Harness = {
    store: Store
    sessionId: string
    now: number
    session: Session
    idle: boolean
    wakeResult: SessionWakeOutcome
    wakes: number
    sent: Array<{ text: string; localId: string }>
    cancelled: string[]
    changed: number
    quotaUntil: number | null
    runner: SessionTaskRunner
    newRunner: () => SessionTaskRunner
}

function makeHarness(): Harness {
    const store = new Store(':memory:')
    const stored = store.sessions.getOrCreateSession('task-test', { path: '/w', host: 'h', machineId: 'm1' }, null, 'default')
    const h = {
        store,
        sessionId: stored.id,
        now: 1_000_000,
        session: { id: stored.id, namespace: 'default', active: true, thinking: false, metadata: { path: '/w', host: 'h', machineId: 'm1' } } as unknown as Session,
        idle: true,
        wakeResult: { type: 'waking' } as SessionWakeOutcome,
        wakes: 0,
        sent: [] as Array<{ text: string; localId: string }>,
        cancelled: [] as string[],
        changed: 0,
        quotaUntil: null as number | null
    } as Harness
    h.newRunner = () => new SessionTaskRunner({
        store,
        getSession: (id) => (id === h.sessionId ? h.session : undefined),
        isIdle: () => h.idle,
        wake: () => {
            h.wakes += 1
            return h.wakeResult
        },
        sendPrompt: async (sessionId, payload) => {
            h.sent.push(payload)
            store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: payload.text } }, payload.localId)
        },
        cancelPrompt: async (sessionId, localId) => {
            h.cancelled.push(localId)
            store.messages.deleteQueuedMessageById(sessionId, localId)
            return 'cancelled'
        },
        quotaBlockedUntil: () => h.quotaUntil,
        onTasksChanged: () => { h.changed += 1 },
        now: () => h.now,
        retryDelayMs: 1_000
    })
    h.runner = h.newRunner()
    return h
}

function take(h: Harness, localId: string, at: number = h.now): void {
    h.store.messages.markMessagesInvoked(h.sessionId, [localId], at)
}

describe('SessionTaskRunner (SOF-65)', () => {
    let h: Harness
    beforeEach(() => { h = makeHarness() })
    afterEach(() => { h.store.close() })

    function createRepeat(intervalMs = 10 * MIN, maxRuns: number | null = null) {
        return h.store.sessionTasks.create({
            sessionId: h.sessionId, kind: 'repeat', items: ['check build'], intervalMs, startAt: h.now, maxRuns, now: h.now
        })
    }

    it('sends a due repeat prompt into an idle session and keeps the grid', async () => {
        const task = createRepeat()
        await h.runner.tick()
        expect(h.sent).toEqual([{ text: 'check build', localId: `hapi-task:${task.id}:1` }])
        const afterSend = h.store.sessionTasks.getById(task.id)!
        expect(afterSend.pendingLocalId).toBe(`hapi-task:${task.id}:1`)
        expect(afterSend.nextRunAt).toBe(task.startAt + 10 * MIN)

        h.now += 30_000
        take(h, afterSend.pendingLocalId!, h.now)
        await h.runner.tick()
        const settled = h.store.sessionTasks.getById(task.id)!
        expect(settled.pendingLocalId).toBeNull()
        expect(settled.runCount).toBe(1)
        expect(settled.nextRunAt).toBe(task.startAt + 10 * MIN)
        const runs = h.store.sessionTasks.listRuns(h.sessionId, 10)
        expect(runs[0]).toMatchObject({ outcome: 'sent', runNumber: 1, takenAt: h.now })
    })

    it('waits while the session is busy and runs once afterwards, without catching up missed slots', async () => {
        const task = createRepeat(10 * MIN)
        h.idle = false
        await h.runner.tick()
        expect(h.sent).toHaveLength(0)
        // Three hours busy: 18 slots pass.
        h.now += 3 * 60 * MIN
        await h.runner.tick()
        expect(h.sent).toHaveLength(0)
        const skipped = h.store.sessionTasks.listRuns(h.sessionId, 10)
        expect(skipped.map((run) => [run.outcome, run.detail])).toEqual([['skipped', 'session_busy']])

        h.idle = true
        await h.runner.tick()
        await h.runner.tick()
        expect(h.sent).toHaveLength(1)
        const stored = h.store.sessionTasks.getById(task.id)!
        expect(stored.nextRunAt).toBeGreaterThan(h.now)
        expect(stored.nextRunAt! - h.now).toBeLessThanOrEqual(10 * MIN)
        expect((stored.nextRunAt! - task.startAt) % (10 * MIN)).toBe(0)
    })

    it('wakes an inactive session first and sends only once it runs', async () => {
        createRepeat()
        h.session = { ...h.session, active: false }
        await h.runner.tick()
        expect(h.wakes).toBe(1)
        expect(h.sent).toHaveLength(0)

        h.session = { ...h.session, active: true }
        await h.runner.tick()
        expect(h.sent).toHaveLength(1)
    })

    it('shows why a wake was refused and records it once', async () => {
        const task = createRepeat()
        h.session = { ...h.session, active: false }
        h.wakeResult = { type: 'refused', code: 'no_machine_online' }
        await h.runner.tick()
        await h.runner.tick()
        expect(h.store.sessionTasks.getById(task.id)!.lastError).toBe('machine_offline')
        expect(h.store.sessionTasks.listRuns(h.sessionId, 10).map((run) => run.detail)).toEqual(['machine_offline'])
    })

    it('holds runs while the usage limit is exhausted and sends after the reset', async () => {
        const task = createRepeat()
        h.quotaUntil = h.now + 30 * MIN
        await h.runner.tick()
        expect(h.sent).toHaveLength(0)
        const held = h.store.sessionTasks.getById(task.id)!
        expect(held.lastError).toBe('quota_exhausted')
        expect(held.heldUntil).toBe(h.quotaUntil + SESSION_TASK_QUOTA_RESET_MARGIN_MS)
        await h.runner.tick()
        expect(h.store.sessionTasks.listRuns(h.sessionId, 10)).toHaveLength(1)

        h.now = held.heldUntil! + 1
        h.quotaUntil = null
        await h.runner.tick()
        expect(h.sent).toHaveLength(1)
        expect(h.store.sessionTasks.getById(task.id)!.lastError).toBeNull()
    })

    it('runs a queue one prompt at a time and removes itself after the last', async () => {
        const task = h.store.sessionTasks.create({
            sessionId: h.sessionId, kind: 'queue', items: ['one', 'two'], intervalMs: 0, startAt: h.now, maxRuns: null, now: h.now
        })
        await h.runner.tick()
        expect(h.sent.map((s) => s.text)).toEqual(['one'])
        await h.runner.tick()
        expect(h.sent).toHaveLength(1)

        take(h, h.sent[0].localId)
        await h.runner.tick()
        const waiting = h.store.sessionTasks.getById(task.id)!
        expect(waiting.runCount).toBe(1)
        expect(waiting.nextRunAt).toBe(h.now + QUEUE_MIN_GAP_MS)

        h.now += QUEUE_MIN_GAP_MS
        await h.runner.tick()
        expect(h.sent.map((s) => s.text)).toEqual(['one', 'two'])
        take(h, h.sent[1].localId)
        await h.runner.tick()
        expect(h.store.sessionTasks.getById(task.id)).toBeNull()
        expect(h.store.sessionTasks.listRuns(h.sessionId, 10).filter((run) => run.outcome === 'sent')).toHaveLength(2)
    })

    it('counts a prompt the user discarded and moves on', async () => {
        const task = h.store.sessionTasks.create({
            sessionId: h.sessionId, kind: 'queue', items: ['one', 'two'], intervalMs: MIN, startAt: h.now, maxRuns: null, now: h.now
        })
        await h.runner.tick()
        h.store.messages.deleteQueuedMessageById(h.sessionId, h.sent[0].localId)
        await h.runner.tick()
        const stored = h.store.sessionTasks.getById(task.id)!
        expect(stored.runCount).toBe(1)
        expect(h.store.sessionTasks.listRuns(h.sessionId, 10)[0].outcome).toBe('cancelled')
    })

    it('ends a repeat task after maxRuns', async () => {
        const task = createRepeat(MIN, 1)
        await h.runner.tick()
        take(h, h.sent[0].localId)
        await h.runner.tick()
        expect(h.store.sessionTasks.getById(task.id)).toBeNull()
    })

    it('does not send twice when a restarted hub finds the prompt already inserted', async () => {
        const task = createRepeat()
        // Previous process inserted the prompt and died before recording it.
        h.store.messages.addMessage(h.sessionId, { role: 'user', content: { type: 'text', text: 'check build' } }, `hapi-task:${task.id}:1`)
        const restarted = h.newRunner()
        await restarted.tick()
        expect(h.sent).toHaveLength(0)
        expect(h.store.sessionTasks.getById(task.id)!.pendingLocalId).toBe(`hapi-task:${task.id}:1`)
        expect(h.store.messages.getMessages(h.sessionId, 10)).toHaveLength(1)
    })

    it('skips repeat slots while its prompt still waits, and wakes an ended session for it', async () => {
        const task = createRepeat(MIN)
        await h.runner.tick()
        h.now += 3 * MIN
        h.session = { ...h.session, active: false }
        await h.runner.tick()
        const stored = h.store.sessionTasks.getById(task.id)!
        expect(stored.nextRunAt).toBeGreaterThan(h.now)
        expect(h.wakes).toBe(1)
        expect(h.store.sessionTasks.listRuns(h.sessionId, 10)[0]).toMatchObject({ outcome: 'skipped', detail: 'previous_prompt_waiting' })
    })

    it('takes a prompt back when the task was paused while it was being sent', async () => {
        const task = createRepeat()
        const runner = new SessionTaskRunner({
            store: h.store,
            getSession: () => h.session,
            isIdle: () => true,
            wake: () => ({ type: 'active' }),
            sendPrompt: async (sessionId, payload) => {
                h.store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: payload.text } }, payload.localId)
                h.store.sessionTasks.update(task.id, { paused: true }, h.now)
            },
            cancelPrompt: async (_sessionId, localId) => { h.cancelled.push(localId); return 'cancelled' },
            quotaBlockedUntil: () => null,
            onTasksChanged: () => {},
            now: () => h.now
        })
        await runner.tick()
        expect(h.cancelled).toEqual([`hapi-task:${task.id}:1`])
        expect(h.store.sessionTasks.getById(task.id)!.pendingLocalId).toBeNull()
    })

    it('does nothing for a paused task or one whose run is not due', async () => {
        const task = createRepeat()
        h.store.sessionTasks.update(task.id, { paused: true }, h.now)
        await h.runner.tick()
        h.store.sessionTasks.update(task.id, { paused: false, nextRunAt: h.now + MIN }, h.now)
        await h.runner.tick()
        expect(h.sent).toHaveLength(0)
    })
})
