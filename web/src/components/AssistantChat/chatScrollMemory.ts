/**
 * Where the user left each chat (SOF-28): the message at the top of the
 * viewport and its offset. Nothing is kept for a chat left at its end, which
 * then opens at the end as before. Kept in memory only, so switching chats
 * returns to the old spot while a reload starts at the latest message again.
 */
export type SavedChatScroll = { id: string; topOffset: number }

const MAX_SESSIONS = 100
const saved = new Map<string, SavedChatScroll>()

export function rememberChatScroll(sessionId: string, position: SavedChatScroll | null): void {
    saved.delete(sessionId)
    if (!position) return
    saved.set(sessionId, position)
    if (saved.size > MAX_SESSIONS) {
        const oldest = saved.keys().next().value
        if (oldest !== undefined) saved.delete(oldest)
    }
}

export function takeChatScroll(sessionId: string): SavedChatScroll | null {
    const position = saved.get(sessionId) ?? null
    saved.delete(sessionId)
    return position
}

export function peekChatScroll(sessionId: string): SavedChatScroll | null {
    return saved.get(sessionId) ?? null
}
