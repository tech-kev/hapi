import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import type { RpcGateway } from './rpcGateway'

function fixture(flavor = 'claude') {
    const store = new Store(':memory:')
    const engine = new SyncEngine(store, {} as never, new RpcRegistry(), { broadcast() {} } as never)
    const source = engine.getOrCreateSession('source', {
        path: '/tmp/work', host: 'test', machineId: 'machine', flavor,
        capabilities: { conversationHistory: { forkCurrent: true, forkAtMessage: true, rewindToMessage: true } },
        conversationHistoryPoints: { retained: true, boundary: true },
        conversationHistoryTurns: { retained: 'turn-1', boundary: 'turn-2' }
    }, { controlledByUser: false }, 'default')
    engine.handleSessionAlive({ sid: source.id, time: Date.now(), thinking: true, mode: 'remote' })
    for (const id of ['retained', 'boundary', 'running']) {
        store.messages.addMessage(source.id, { role: 'user', content: id }, id)
        store.messages.markMessagesInvoked(source.id, [id], Date.now())
    }
    const rpc = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
    return { store, engine, source, rpc }
}

describe('historical forks while the source runs', () => {

    for (const flavor of ['claude']) {
        it(`retains the busy guard for ${flavor}`, async () => {
            const { engine, source } = fixture(flavor)
            try {
                expect(await engine.forkConversation(source.id, 'default', 'boundary'))
                    .toEqual({ type: 'error', message: 'Session is busy' })
            } finally { engine.stop() }
        })
    }

})

describe('opencode fork-at-message exclusive boundary', () => {
})

describe('latest completed mode admission', () => {
    it('fails closed for old Runner capabilities and non-Codex sessions', async () => {
        const { engine, source, rpc } = fixture();
        try {
            let calls = 0;
            rpc.forkConversation = async () => { calls++; return { nativeSessionId: 'unused' }; };
            expect(await engine.forkConversation(source.id, 'default', undefined, true)).toMatchObject({ type: 'error' });
            expect(calls).toBe(0);
        } finally { engine.stop(); }
    });
});
