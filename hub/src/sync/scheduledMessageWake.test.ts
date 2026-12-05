import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine, type ResumeSessionResult } from './syncEngine'

// SOF-57 (upstream #2613): a due scheduled message resumes its inactive session.
const io = { of: () => ({ to: () => ({ emit: () => {} }) }) }
let engine: SyncEngine

function setup() {
    const store = new Store(':memory:')
    engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    const resume = spyOn(engine, 'resumeSession')
    return { store, resume }
}

function createSession(store: Store, tag: string) {
    return engine.getOrCreateSession(tag, { path: '/tmp/project', host: 'localhost', flavor: 'claude' }, null, 'default')
}

function schedule(store: Store, sessionId: string, localId: string, scheduledAt: number): void {
    store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: 'scheduled hi' } }, localId, scheduledAt)
}

function tick(): void {
    ;(engine as unknown as { expireInactive(): void }).expireInactive()
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
    engine.stop()
})

describe('scheduled message wake', () => {
    it('resumes only the inactive session whose scheduled message came due', async () => {
        const { store, resume } = setup()
        resume.mockResolvedValue({ type: 'success', sessionId: 'x' })
        const inactive = createSession(store, 'wake-inactive')
        const active = createSession(store, 'wake-active')
        engine.handleSessionAlive({ sid: active.id, time: Date.now(), thinking: false })
        schedule(store, inactive.id, 'due-1', Date.now() - 1_000)
        schedule(store, active.id, 'due-2', Date.now() - 1_000)

        tick()
        await flush()

        expect(resume.mock.calls.map(([id]) => id)).toEqual([inactive.id])
    })

    it('does nothing for future or long-overdue scheduled messages', async () => {
        const { store, resume } = setup()
        const future = createSession(store, 'wake-future')
        const stale = createSession(store, 'wake-stale')
        schedule(store, future.id, 'future-1', Date.now() + 60_000)
        schedule(store, stale.id, 'stale-1', Date.now() - 60 * 60_000)

        tick()
        await flush()

        expect(resume).not.toHaveBeenCalled()
    })

    it('makes one attempt at a time and backs off after a failure', async () => {
        const { store, resume } = setup()
        let finish!: (result: ResumeSessionResult) => void
        resume.mockImplementation(() => new Promise<ResumeSessionResult>((resolve) => { finish = resolve }))
        const session = createSession(store, 'wake-backoff')
        schedule(store, session.id, 'due-1', Date.now() - 1_000)

        tick()
        tick()
        expect(resume).toHaveBeenCalledTimes(1)

        finish({ type: 'error', code: 'no_machine_online', message: 'No machine online' })
        await flush()
        tick()
        expect(resume).toHaveBeenCalledTimes(1)
    })
})
