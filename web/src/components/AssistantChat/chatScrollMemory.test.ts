import { describe, expect, it } from 'vitest'
import { peekChatScroll, rememberChatScroll, takeChatScroll } from './chatScrollMemory'

describe('chat scroll memory', () => {
    it('keeps the position per session and forgets it when the chat was left at its end', () => {
        rememberChatScroll('a', { id: 'hapi-message-1', topOffset: 12 })
        rememberChatScroll('b', { id: 'hapi-message-9', topOffset: 0 })
        expect(peekChatScroll('a')).toEqual({ id: 'hapi-message-1', topOffset: 12 })

        rememberChatScroll('a', null)
        expect(peekChatScroll('a')).toBeNull()
        expect(takeChatScroll('b')).toEqual({ id: 'hapi-message-9', topOffset: 0 })
        expect(peekChatScroll('b')).toBeNull()
    })
})
