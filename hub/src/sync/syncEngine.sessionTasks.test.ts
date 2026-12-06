import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine, type ResumeSessionResult } from './syncEngine'

// SOF-65: the engine drives session tasks on its 5 s tick.
const io = { of: () => ({ to: () => ({ emit: () => {} }), adapter: { rooms: new Map() } }) }
let engine: SyncEngine

function setup() {
    const store = new Store(':memory:')
    engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    const resume = spyOn(engine, 'resumeSession')
    const events: SyncEvent[] = []
    engine.subscribe((event) => { events.push(event) })
    return { store, resume, events }
}

function createSession(tag: string) {
    return engine.getOrCreateSession(tag, { path: '/tmp/project', host: 'localhost', flavor: 'claude', machineId: 'm1' }, null, 'default')
}

function tick(): void {
    ;(engine as unknown as { expireInactive(): void }).expireInactive()
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
    engine.stop()
})

describe('session tasks in the engine', () => {
    it('wakes an inactive session for a due task and sends nothing before it runs', async () => {
        const { store, resume, events } = setup()
        resume.mockResolvedValue({ type: 'success', sessionId: 'x' })
        const session = createSession('task-wake')
        const created = engine.createSessionTask(session.id, { kind: 'repeat', text: 'nightly check', intervalMs: 60_000 })
        expect(created.ok).toBe(true)
        expect(events.some((event) => event.type === 'session-tasks-changed' && event.sessionId === session.id)).toBe(true)

        tick()
        await flush()
        expect(resume.mock.calls.map(([id]) => id)).toEqual([session.id])
        expect(store.messages.getMessages(session.id, 10)).toHaveLength(0)
    })

    it('sends into an idle running session, and waits while it is thinking', async () => {
        const { store } = setup()
        const session = createSession('task-idle')
        engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: true })
        engine.createSessionTask(session.id, { kind: 'queue', items: [{ text: 'first' }, { text: 'second' }], intervalMs: 0 })

        tick()
        await flush()
        expect(store.messages.getMessages(session.id, 10)).toHaveLength(0)

        engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
        tick()
        await flush()
        const messages = store.messages.getMessages(session.id, 10)
        expect(messages).toHaveLength(1)
        expect(messages[0].localId?.startsWith('hapi-task:')).toBe(true)
    })

    it('waits while another user prompt is queued', async () => {
        const { store } = setup()
        const session = createSession('task-queued')
        engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'mine first' } }, 'user-1')
        engine.createSessionTask(session.id, { kind: 'repeat', text: 'task', intervalMs: 60_000 })
        tick()
        await flush()
        expect(store.messages.getMessages(session.id, 10).map((message) => message.localId)).toEqual(['user-1'])
    })

    it('holds runs after Claude reported the usage limit', async () => {
        const { store } = setup()
        const session = createSession('task-limit')
        engine.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })
        const resetSeconds = Math.floor((Date.now() + 60 * 60_000) / 1000)
        const limitMessage = store.messages.addMessage(session.id, {
            role: 'agent',
            content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Claude AI usage limit reached|${resetSeconds}|five_hour` }] } } }
        })
        ;(engine as unknown as { eventPublisher: { emit(event: SyncEvent): void } }).eventPublisher.emit({
            type: 'message-received',
            sessionId: session.id,
            message: { id: limitMessage.id, seq: limitMessage.seq, localId: null, content: limitMessage.content, createdAt: limitMessage.createdAt }
        } as SyncEvent)
        const created = engine.createSessionTask(session.id, { kind: 'repeat', text: 'task', intervalMs: 60_000 })
        tick()
        await flush()
        expect(store.messages.getMessages(session.id, 10).filter((m) => m.localId?.startsWith('hapi-task:'))).toHaveLength(0)
        const task = engine.listSessionTasks(session.id).find((t) => created.ok && t.id === created.task.id)
        expect(task?.lastError).toBe('quota_exhausted')
        expect(task?.heldUntil).toBeGreaterThan(resetSeconds * 1000)
    })

    it('keeps a task prompt queued through the end-of-session sweep', () => {
        const { store } = setup()
        const session = createSession('task-sweep')
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'task' } }, 'hapi-task:t1:1')
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'user' } }, 'user-1')
        const swept = (engine as unknown as { messageService: { sweepImmediateQueuedOnSessionEnd(id: string, at: number): { localIds: string[] } | null } })
            .messageService.sweepImmediateQueuedOnSessionEnd(session.id, Date.now())
        expect(swept?.localIds).toEqual(['user-1'])
        expect(store.messages.lookupQueuedMessage(session.id, 'hapi-task:t1:1').status).toBe('queued')
    })

    it('deletes tasks with their session', async () => {
        const { store, resume } = setup()
        resume.mockResolvedValue({ type: 'error', code: 'no_machine_online', message: 'offline' } satisfies ResumeSessionResult)
        const session = createSession('task-delete')
        const created = engine.createSessionTask(session.id, { kind: 'repeat', text: 't', intervalMs: 60_000 })
        if (!created.ok) throw new Error('create failed')
        await engine.deleteSession(session.id)
        expect(store.sessionTasks.getById(created.task.id)).toBeNull()
    })
})
