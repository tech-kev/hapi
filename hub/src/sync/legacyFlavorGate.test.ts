import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import type { RpcGateway } from './rpcGateway'

// Sessions created with agents this fork removed (Codex, Cursor, ...) stay
// listed and readable but must never be started, resumed, forked, rewound or
// branched again.
function fixture(flavor: string | undefined) {
    const store = new Store(':memory:')
    const engine = new SyncEngine(store, {} as never, new RpcRegistry(), { broadcast() {} } as never)
    engine.getOrCreateMachine('machine', { host: 'test', platform: 'linux', happyCliVersion: 'test' }, null, 'default')
    engine.handleMachineAlive({ machineId: 'machine', time: Date.now() })
    const session = engine.getOrCreateSession('legacy', {
        path: '/tmp/work', host: 'test', machineId: 'machine',
        ...(flavor ? { flavor } : {}),
        ...(flavor === 'codex' ? { codexSessionId: 'codex-thread' } : { claudeSessionId: 'claude-thread' })
    }, null, 'default')
    for (const localId of ['u1', 'a1', 'u2']) {
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: localId } }, localId)
        store.messages.markMessagesInvoked(session.id, [localId], Date.now())
    }
    const rpc = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
    let spawns = 0
    rpc.spawnSession = async () => {
        spawns++
        return { type: 'error', message: 'runner not reachable in test', childStarted: false }
    }
    return { store, engine, session, spawns: () => spawns }
}

describe('legacy flavor read-only gate', () => {
    it.each(['codex', 'cursor', 'opencode', 'pi', 'gemini'])('keeps a %s session listed and readable', (flavor) => {
        const { engine, session } = fixture(flavor)
        try {
            const listed = engine.getSessionsByNamespace('default').find((s) => s.id === session.id)
            expect(listed?.metadata?.flavor).toBe(flavor)
            const page = engine.getMessagesPage(session.id, { limit: 50 })
            expect(page.messages.length).toBe(3)
        } finally {
            engine.stop()
        }
    })

    it.each(['codex', 'cursor', 'opencode', 'pi'])('refuses every restart path for a %s session', async (flavor) => {
        const { engine, session, spawns } = fixture(flavor)
        try {
            expect(await engine.resumeSession(session.id, 'default')).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(await engine.reopenSession(session.id, 'default')).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(engine.resolveLocalResumeTarget(session.id, 'default')).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(await engine.forkConversation(session.id, 'default', undefined, true)).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(await engine.forkPreview(session.id, 'default', 'current')).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(await engine.rewindConversation(session.id, 'default', 'u2')).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(await engine.branchConversation(session.id, 'default', {
                requestId: 'b428e5be-dc54-4edc-9903-59250c1b5c31', messageLocalId: 'u2', boundary: 'before',
                agent: 'claude', workspace: 'same', instruction: 'continue'
            } as never)).toMatchObject({ type: 'error', code: 'flavor_removed' })
            expect(spawns()).toBe(0)
        } finally {
            engine.stop()
        }
    })

    it.each(['claude', undefined])('still lets a %s session reach the runner on resume', async (flavor) => {
        const { engine, session, spawns } = fixture(flavor)
        try {
            const result = await engine.resumeSession(session.id, 'default')
            expect(result).not.toMatchObject({ code: 'flavor_removed' })
            expect(spawns()).toBe(1)
        } finally {
            engine.stop()
        }
    })
})
