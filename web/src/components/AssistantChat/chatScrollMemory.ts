/**
 * Where the user left each chat (SOF-28): the message at the top of the
 * viewport and its offset. Nothing is kept for a chat left at its end, which
 * then opens at the end as before. Kept for this tab (sessionStorage), so it
 * also survives a reload.
 */
export type SavedChatScroll = { id: string; topOffset: number }

const MAX_SESSIONS = 100
const STORAGE_KEY = 'hapi:chat-scroll'

function load(): Map<string, SavedChatScroll> {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY)
        const parsed: unknown = raw ? JSON.parse(raw) : null
        if (!Array.isArray(parsed)) return new Map()
        return new Map(parsed.filter((entry): entry is [string, SavedChatScroll] =>
            Array.isArray(entry)
            && typeof entry[0] === 'string'
            && typeof entry[1]?.id === 'string'
            && typeof entry[1]?.topOffset === 'number'))
    } catch {
        return new Map()
    }
}

const saved = load()

function persist(): void {
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(saved.entries())))
    } catch {
        // Storage full or unavailable: the in-memory copy still works.
    }
}

export function rememberChatScroll(sessionId: string, position: SavedChatScroll | null): void {
    const previous = saved.get(sessionId)
    if (!position && !previous) return
    if (position && previous && previous.id === position.id && previous.topOffset === position.topOffset) return
    saved.delete(sessionId)
    if (position) {
        saved.set(sessionId, position)
        if (saved.size > MAX_SESSIONS) {
            const oldest = saved.keys().next().value
            if (oldest !== undefined) saved.delete(oldest)
        }
    }
    persist()
}

export function takeChatScroll(sessionId: string): SavedChatScroll | null {
    const position = saved.get(sessionId) ?? null
    if (position) {
        saved.delete(sessionId)
        persist()
    }
    return position
}

export function peekChatScroll(sessionId: string): SavedChatScroll | null {
    return saved.get(sessionId) ?? null
}
