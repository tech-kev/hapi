import { useCallback, useSyncExternalStore } from 'react'
import type { AssistantStream } from '@hapi/protocol/types'
import type { DecryptedMessage } from '@/types/api'
import { settlesAssistantStream } from '@hapi/protocol/messages'

/**
 * SOF-58: the live text/thinking block Claude is writing, per session.
 *
 * Deliberately outside the message window and the chat block pipeline: a
 * snapshot every ~500 ms must only re-render the one streaming row, never
 * the message list (SOF-77), and it must never become a message (search,
 * outline, concise view and forks only see final messages).
 */
const streams = new Map<string, AssistantStream>()
const listeners = new Map<string, Set<() => void>>()

function notify(sessionId: string): void {
    const set = listeners.get(sessionId)
    if (!set) return
    for (const listener of set) listener()
}

export function setAssistantStream(sessionId: string, stream: AssistantStream | null): void {
    const current = streams.get(sessionId) ?? null
    if (stream === null) {
        if (!current) return
        streams.delete(sessionId)
        notify(sessionId)
        return
    }
    if (current && current.id === stream.id && current.text === stream.text && current.kind === stream.kind) return
    streams.set(sessionId, stream)
    notify(sessionId)
}

export function getAssistantStream(sessionId: string): AssistantStream | null {
    return streams.get(sessionId) ?? null
}

export function clearAssistantStream(sessionId: string): void {
    setAssistantStream(sessionId, null)
}

/**
 * Drop the snapshot as soon as its final message is ingested, in the same
 * task, so the final row and the live row never show at the same time.
 */
export function settleAssistantStream(sessionId: string, messages: readonly DecryptedMessage[]): void {
    const current = streams.get(sessionId)
    if (!current) return
    if (messages.some((message) => settlesAssistantStream(message.content, current))) {
        clearAssistantStream(sessionId)
    }
}

export function subscribeAssistantStream(sessionId: string, listener: () => void): () => void {
    let set = listeners.get(sessionId)
    if (!set) {
        set = new Set()
        listeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(sessionId)
    }
}

export function useAssistantStream(sessionId: string): AssistantStream | null {
    const subscribe = useCallback((listener: () => void) => subscribeAssistantStream(sessionId, listener), [sessionId])
    const getSnapshot = useCallback(() => getAssistantStream(sessionId), [sessionId])
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Test hook. */
export function resetAssistantStreamsForTests(): void {
    streams.clear()
    listeners.clear()
}
