import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { SessionTaskPromptOutcome } from '@hapi/protocol'
import type { Session } from '@hapi/protocol/types'
import { Store } from '../store'
import { SessionTaskRunner } from './sessionTaskRunner'
import { SessionTaskService } from './sessionTaskService'

const MIN = 60_000

describe('SessionTaskService (SOF-65)', () => {
    let store: Store
    let sessionId: string
    let now: number
    let cancelOutcome: SessionTaskPromptOutcome
    let cancelled: string[]
    let changed: string[]
    let runner: SessionTaskRunner
    let service: SessionTaskService

    beforeEach(() => {
        store = new Store(':memory:')
        sessionId = store.sessions.getOrCreateSession('svc', { path: '/w', host: 'h' }, null, 'default').id
        now = 5_000_000
        cancelOutcome = 'cancelled'
        cancelled = []
        changed = []
        const session = { id: sessionId, namespace: 'default', active: true, thinking: false, metadata: { path: '/w', host: 'h' } } as unknown as Session
        runner = new SessionTaskRunner({
            store,
            getSession: () => session,
            isIdle: () => true,
            wake: () => ({ type: 'active' }),
            sendPrompt: async (sid, payload) => {
                store.messages.addMessage(sid, { role: 'user', content: { type: 'text', text: payload.text } }, payload.localId)
            },
            cancelPrompt: async () => 'cancelled',
            quotaBlockedUntil: () => null,
            onTasksChanged: () => {},
            now: () => now
        })
        service = new SessionTaskService({
            store,
            runner,
            cancelPrompt: async (sid, localId) => {
                cancelled.push(localId)
                if (cancelOutcome === 'cancelled') store.messages.deleteQueuedMessageById(sid, localId)
                return cancelOutcome
            },
            onTasksChanged: (sid) => changed.push(sid),
            now: () => now
        })
    })
    afterEach(() => store.close())

    it('creates tasks, defaults the first run to now and refuses a start in the past', () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'hi', intervalMs: MIN })
        expect(created.ok).toBe(true)
        if (!created.ok) return
        expect(created.task).toMatchObject({ kind: 'repeat', nextRunAt: now, items: [{ text: 'hi' }], totalRuns: null, pending: false })
        expect(changed).toEqual([sessionId])

        const past = service.create(sessionId, { kind: 'queue', items: [{ text: 'a' }], intervalMs: 0, startAt: now - 10 * MIN })
        expect(past).toMatchObject({ ok: false, status: 400, code: 'invalid_start_at' })
    })

    it('caps active tasks per session', () => {
        for (let i = 0; i < 20; i += 1) {
            expect(service.create(sessionId, { kind: 'repeat', text: `t${i}`, intervalMs: MIN }).ok).toBe(true)
        }
        expect(service.create(sessionId, { kind: 'repeat', text: 'one more', intervalMs: MIN }))
            .toMatchObject({ ok: false, status: 409, code: 'too_many_tasks' })
    })

    it('pausing takes a waiting prompt back; resuming sends the same item again', async () => {
        const created = service.create(sessionId, { kind: 'queue', items: [{ text: 'a' }, { text: 'b' }], intervalMs: 0 })
        if (!created.ok) throw new Error('create failed')
        await runner.tick()
        const pending = store.sessionTasks.getById(created.task.id)!.pendingLocalId
        expect(pending).toBe(`hapi-task:${created.task.id}:1`)

        const paused = await service.update(sessionId, created.task.id, { paused: true })
        expect(paused).toMatchObject({ ok: true, task: { paused: true, pending: false, runCount: 0, nextRunAt: null } })
        expect(cancelled).toEqual([pending!])

        const resumed = await service.update(sessionId, created.task.id, { paused: false })
        expect(resumed.ok).toBe(true)
        await runner.tick()
        // A new localId: the withdrawn one is never reused.
        expect(store.sessionTasks.getById(created.task.id)!.pendingLocalId).toBe(`hapi-task:${created.task.id}:2`)
        expect(store.messages.lookupQueuedMessage(sessionId, `hapi-task:${created.task.id}:2`).status).toBe('queued')
    })

    it('keeps a prompt pending when the pause could not withdraw it', async () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'x', intervalMs: MIN })
        if (!created.ok) throw new Error('create failed')
        await runner.tick()
        cancelOutcome = 'unconfirmed'
        const paused = await service.update(sessionId, created.task.id, { paused: true })
        expect(paused).toMatchObject({ ok: true, task: { paused: true, pending: true } })
    })

    it('edits the unsent prompts of a queue and checks the kind', async () => {
        const created = service.create(sessionId, { kind: 'queue', items: [{ text: 'a' }, { text: 'b' }], intervalMs: 0 })
        if (!created.ok) throw new Error('create failed')
        await runner.tick()
        const edited = await service.update(sessionId, created.task.id, { items: [{ text: 'c' }, { text: 'd' }] })
        expect(edited).toMatchObject({ ok: true, task: { items: [{ text: 'a' }, { text: 'c' }, { text: 'd' }], totalRuns: 3 } })
        expect(await service.update(sessionId, created.task.id, { text: 'nope' }))
            .toMatchObject({ ok: false, code: 'wrong_task_kind' })
    })

    it('refuses a run limit at or below the runs already done and a too short repeat interval', async () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'x', intervalMs: MIN, maxRuns: 5 })
        if (!created.ok) throw new Error('create failed')
        await runner.tick()
        store.messages.markMessagesInvoked(sessionId, [`hapi-task:${created.task.id}:1`], now)
        await runner.tick()
        expect(await service.update(sessionId, created.task.id, { maxRuns: 1 }))
            .toMatchObject({ ok: false, code: 'invalid_max_runs' })
        expect(await service.update(sessionId, created.task.id, { intervalMs: 1_000 }))
            .toMatchObject({ ok: false, code: 'invalid_interval' })
        expect(await service.update(sessionId, created.task.id, { maxRuns: null }))
            .toMatchObject({ ok: true, task: { maxRuns: null } })
    })

    it('resumes a repeat task on its grid without catching up missed slots', async () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'x', intervalMs: 10 * MIN })
        if (!created.ok) throw new Error('create failed')
        await runner.tick()
        store.messages.markMessagesInvoked(sessionId, [`hapi-task:${created.task.id}:1`], now)
        await runner.tick()
        await service.update(sessionId, created.task.id, { paused: true })
        now += 95 * MIN
        const resumed = await service.update(sessionId, created.task.id, { paused: false })
        if (!resumed.ok) throw new Error('resume failed')
        expect(resumed.task.nextRunAt).toBe(created.task.startAt + 100 * MIN)
    })

    it('runs now, refuses while a prompt waits, and deletes with the prompt outcome', async () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'x', intervalMs: 10 * MIN, startAt: now + 60 * MIN })
        if (!created.ok) throw new Error('create failed')
        const run = service.runNow(sessionId, created.task.id)
        expect(run).toMatchObject({ ok: true, task: { nextRunAt: now } })
        await runner.tick()
        expect(service.runNow(sessionId, created.task.id)).toMatchObject({ ok: false, status: 409, code: 'prompt_pending' })

        const deleted = await service.delete(sessionId, created.task.id)
        expect(deleted).toEqual({ ok: true, prompt: 'cancelled' })
        expect(store.sessionTasks.getById(created.task.id)).toBeNull()
        // History stays after the task is gone.
        expect(service.listRuns(sessionId, 10)[0]).toMatchObject({ outcome: 'cancelled', taskId: created.task.id })
    })

    it('answers 404 for a task of another session', async () => {
        const other = store.sessions.getOrCreateSession('other', { path: '/o', host: 'h' }, null, 'default').id
        const created = service.create(other, { kind: 'repeat', text: 'x', intervalMs: MIN })
        if (!created.ok) throw new Error('create failed')
        expect(await service.update(sessionId, created.task.id, { paused: true })).toMatchObject({ ok: false, status: 404 })
        expect(await service.delete(sessionId, created.task.id)).toMatchObject({ ok: false, status: 404 })
        expect(service.runNow(sessionId, created.task.id)).toMatchObject({ ok: false, status: 404 })
    })

    it('moves tasks and history to the surviving session of a merge', () => {
        const created = service.create(sessionId, { kind: 'repeat', text: 'x', intervalMs: MIN })
        if (!created.ok) throw new Error('create failed')
        store.sessionTasks.recordRun({ sessionId, taskId: created.task.id, taskKind: 'repeat', runNumber: 1, outcome: 'sent', scheduledFor: now }, now)
        const target = store.sessions.getOrCreateSession('target', { path: '/w', host: 'h' }, null, 'default').id
        expect(store.sessionTasks.transfer(sessionId, target)).toBe(2)
        expect(service.list(target).map((task) => task.id)).toEqual([created.task.id])
        expect(service.listRuns(target, 10)).toHaveLength(1)
        expect(service.list(sessionId)).toHaveLength(0)
    })
})
