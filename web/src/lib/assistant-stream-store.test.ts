import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantStream } from '@hapi/protocol/types'
import type { DecryptedMessage } from '@/types/api'
import {
    clearAssistantStream,
    getAssistantStream,
    resetAssistantStreamsForTests,
    setAssistantStream,
    settleAssistantStream,
    subscribeAssistantStream
} from './assistant-stream-store'

const stream: AssistantStream = { id: 'msg_1:0', messageId: 'msg_1', kind: 'text', text: 'Hallo' }

function claudeMessage(messageId: string, blocks: Array<Record<string, unknown>>): DecryptedMessage {
    return {
        id: `row-${messageId}`,
        seq: 1,
        localId: null,
        createdAt: 1,
        content: {
            role: 'agent',
            content: { type: 'output', data: { type: 'assistant', uuid: 'u', message: { id: messageId, role: 'assistant', content: blocks } } }
        }
    } as unknown as DecryptedMessage
}

afterEach(() => resetAssistantStreamsForTests())

describe('assistant stream store', () => {
    it('notifies only the subscribers of the changed session, and only on real changes', () => {
        const a = vi.fn()
        const b = vi.fn()
        subscribeAssistantStream('a', a)
        subscribeAssistantStream('b', b)
        setAssistantStream('a', stream)
        setAssistantStream('a', { ...stream })
        expect(a).toHaveBeenCalledTimes(1)
        expect(b).not.toHaveBeenCalled()
        setAssistantStream('a', { ...stream, text: 'Hallo Welt' })
        expect(a).toHaveBeenCalledTimes(2)
        clearAssistantStream('a')
        clearAssistantStream('a')
        expect(a).toHaveBeenCalledTimes(3)
        expect(getAssistantStream('a')).toBeNull()
    })

    it('settles when the final message of the block arrives, not for other messages', () => {
        setAssistantStream('s', stream)
        settleAssistantStream('s', [claudeMessage('msg_2', [{ type: 'text', text: 'Hallo Welt' }])])
        expect(getAssistantStream('s')).not.toBeNull()
        settleAssistantStream('s', [claudeMessage('msg_1', [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }])])
        expect(getAssistantStream('s')).not.toBeNull()
        settleAssistantStream('s', [claudeMessage('msg_1', [{ type: 'text', text: 'Hallo Welt' }])])
        expect(getAssistantStream('s')).toBeNull()
    })

    it('settles reasoning with the final thinking block', () => {
        setAssistantStream('s', { ...stream, kind: 'reasoning', text: 'Ich denke' })
        settleAssistantStream('s', [claudeMessage('msg_1', [{ type: 'text', text: 'Ich denke' }])])
        expect(getAssistantStream('s')).not.toBeNull()
        settleAssistantStream('s', [claudeMessage('msg_1', [{ type: 'thinking', thinking: 'Ich denke nach' }])])
        expect(getAssistantStream('s')).toBeNull()
    })
})
