import { describe, expect, it } from 'bun:test'
import type { AssistantStream, SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { ASSISTANT_STREAM_STALE_MS, AssistantStreamRegistry } from './assistantStreams'
import { SyncEngine } from './syncEngine'

const stream: AssistantStream = { id: 'msg_1:0', messageId: 'msg_1', kind: 'text', text: 'Hallo, ich' }

function finalMessage(messageId: string, text: string) {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: { type: 'assistant', uuid: 'u1', message: { id: messageId, role: 'assistant', content: [{ type: 'text', text }] } }
        },
        meta: { sentFrom: 'cli' }
    }
}

describe('AssistantStreamRegistry', () => {
    it('stores, reports changes and clears', () => {
        const registry = new AssistantStreamRegistry()
        expect(registry.set('s', stream)).toBe(true)
        expect(registry.set('s', stream)).toBe(false)
        expect(registry.set('s', { ...stream, text: 'Hallo, ich bin' })).toBe(true)
        expect(registry.get('s')?.text).toBe('Hallo, ich bin')
        expect(registry.set('s', null)).toBe(true)
        expect(registry.set('s', null)).toBe(false)
        expect(registry.get('s')).toBeNull()
    })

    it('drops a snapshot nobody refreshed for a long time', () => {
        let now = 1_000
        const registry = new AssistantStreamRegistry(() => now)
        registry.set('s', stream)
        now += ASSISTANT_STREAM_STALE_MS + 1
        expect(registry.get('s')).toBeNull()
    })

    it('settles only with the final message of the same block', () => {
        const registry = new AssistantStreamRegistry()
        registry.set('s', stream)
        expect(registry.settleWith('s', finalMessage('msg_2', 'Hallo, ich bin da'))).toBe(false)
        expect(registry.settleWith('s', finalMessage('msg_1', 'Etwas anderes'))).toBe(false)
        expect(registry.settleWith('s', finalMessage('msg_1', 'Hallo, ich bin da'))).toBe(true)
        expect(registry.get('s')).toBeNull()
    })
})

describe('SSEManager.sendEphemeral', () => {
    it('reaches only matching session subscriptions, without id and without replay', () => {
        const manager = new SSEManager(0, new VisibilityTracker())
        const session: Array<{ event: SyncEvent; id?: string }> = []
        const global: SyncEvent[] = []
        const other: SyncEvent[] = []
        manager.subscribe({ id: 'a', namespace: 'default', sessionId: 's1', send: (event, id) => { session.push({ event, id }) }, sendHeartbeat: () => {} })
        manager.subscribe({ id: 'b', namespace: 'default', all: true, send: (event) => { global.push(event) }, sendHeartbeat: () => {} })
        manager.subscribe({ id: 'c', namespace: 'other', sessionId: 's1', send: (event) => { other.push(event) }, sendHeartbeat: () => {} })

        manager.broadcast({ type: 'session-updated', sessionId: 's1', namespace: 'default' })
        const cursorSeen = session.at(-1)?.id
        manager.sendEphemeral({ type: 'assistant-stream', sessionId: 's1', namespace: 'default', stream })

        expect(session.at(-1)).toEqual({ event: { type: 'assistant-stream', sessionId: 's1', namespace: 'default', stream }, id: undefined })
        expect(global.some((event) => event.type === 'assistant-stream')).toBe(false)
        expect(other).toHaveLength(0)

        // A reconnect from the last cursor replays nothing: the stream was never recorded.
        const resumed = manager.subscribe({ id: 'd', namespace: 'default', sessionId: 's1', resumeFrom: cursorSeen, send: () => {}, sendHeartbeat: () => {} })
        expect(resumed.resume).toBe('ok')
        expect(resumed.replay).toHaveLength(0)
    })
})

describe('SyncEngine assistant streams', () => {
    function setup() {
        const store = new Store(':memory:')
        const manager = new SSEManager(0, new VisibilityTracker())
        const io = { of: () => ({ adapter: { rooms: new Map() }, to: () => ({ emit() {} }) }) }
        const engine = new SyncEngine(store, io as never, new RpcRegistry(), manager)
        const received: SyncEvent[] = []
        const session = engine.getOrCreateSession('live', { path: '/work', host: 'test', flavor: 'claude' }, null, 'default')
        manager.subscribe({ id: 'web', namespace: 'default', sessionId: session.id, send: (event) => { received.push(event) }, sendHeartbeat: () => {} })
        const streams = () => received.filter((event) => event.type === 'assistant-stream')
        return { store, engine, session, received, streams }
    }

    it('forwards snapshots, keeps them out of the message store and clears on the final message', () => {
        const { store, engine, session, received, streams } = setup()
        try {
            engine.handleAssistantStream(session.id, 'default', stream)
            engine.handleAssistantStream(session.id, 'default', stream)
            expect(streams()).toHaveLength(1)
            expect(engine.getAssistantStream(session.id)).toEqual(stream)
            expect(store.messages.getMessages(session.id)).toHaveLength(0)

            const message = store.messages.addMessage(session.id, finalMessage('msg_1', 'Hallo, ich bin fertig.'))
            engine.handleRealtimeEvent({ type: 'message-received', sessionId: session.id, message })

            const types = received.map((event) => event.type)
            expect(types.lastIndexOf('message-received')).toBeLessThan(types.lastIndexOf('assistant-stream'))
            expect(streams().at(-1)).toMatchObject({ stream: null })
            expect(engine.getAssistantStream(session.id)).toBeNull()
        } finally {
            engine.stop()
            store.close()
        }
    })

    it('clears the snapshot when the session ends', () => {
        const { store, engine, session, streams } = setup()
        try {
            engine.handleAssistantStream(session.id, 'default', stream)
            engine.handleSessionEnd({ sid: session.id, time: Date.now() })
            expect(engine.getAssistantStream(session.id)).toBeNull()
            expect(streams().at(-1)).toMatchObject({ stream: null })
        } finally {
            engine.stop()
            store.close()
        }
    })
})
