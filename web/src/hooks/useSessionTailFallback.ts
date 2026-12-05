import { useCallback, useEffect, useRef } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { SessionsResponse, SyncEvent } from '@/types/api'
import {
    clearMessageWindow,
    getMessageWindowState,
    ingestIncomingMessages,
    rewindMessageWindow,
    syncTailMessages
} from '@/lib/message-window-store'
import { queryKeys } from '@/lib/query-keys'

/**
 * Tick of the fallback while the open conversation's own stream is down. A busy
 * session (active/thinking) is synced on every tick.
 */
export const SESSION_TAIL_BUSY_TICK_MS = 10_000

/** Minimum gap between fallback syncs of an idle session. */
export const SESSION_TAIL_IDLE_MIN_GAP_MS = 30_000

/**
 * Keeps the open conversation's tail converging while its session-scoped
 * EventSource is down (reconnect backoff, a drop of that one connection while
 * the list's stream stays up). Ported from tiann/hapi#2465, narrowed to the
 * time the session stream is actually down:
 *
 *  1. The global `all` stream receives `message-received` and
 *     `messages-invalidated` for every session. While the session stream is
 *     down, the open session's events are taken from it. While the session
 *     stream is up it owns the window, so a late replay on the global stream
 *     cannot put back rows a rewind already took away.
 *  2. A visibility-gated ticker syncs the tail from REST while the session
 *     stream stays down: every tick for a busy session, at most every 30 s for
 *     an idle one. It does nothing while the reader is in history (or the
 *     window waits for a latest reset), so the reading position is never
 *     replaced. The reconnect of the session stream then runs the full gap
 *     recovery (`recoverWindowAfterGapResume`) as before.
 */
export function useSessionTailFallback(options: {
    api: ApiClient | null
    sessionId: string | null
    queryClient: QueryClient
    /** Whether the open conversation's own stream is connected right now. */
    isSessionStreamUp: () => boolean
}): (event: SyncEvent) => void {
    const { api, sessionId, queryClient, isSessionStreamUp } = options

    // Latest-value refs so the returned handler identity stays stable.
    const sessionIdRef = useRef(sessionId)
    sessionIdRef.current = sessionId
    const apiRef = useRef(api)
    apiRef.current = api
    const isSessionStreamUpRef = useRef(isSessionStreamUp)
    isSessionStreamUpRef.current = isSessionStreamUp
    const lastIdleSyncAtRef = useRef(0)

    const handleGlobalEvent = useCallback((event: SyncEvent) => {
        const selectedId = sessionIdRef.current
        if (!selectedId || !('sessionId' in event) || event.sessionId !== selectedId) {
            return
        }
        if (isSessionStreamUpRef.current()) {
            return
        }
        if (event.type === 'message-received') {
            // Only extend a window the user has actually opened; seeding a
            // window from one event would race the full page load.
            if (getMessageWindowState(selectedId).epoch !== null) {
                ingestIncomingMessages(selectedId, [event.message])
            }
            return
        }
        if (event.type === 'messages-invalidated') {
            if (event.reason === 'rewind' && event.truncateFromLocalId) {
                rewindMessageWindow(selectedId, event.truncateFromLocalId)
            } else {
                clearMessageWindow(selectedId)
            }
            const currentApi = apiRef.current
            if (currentApi) {
                void syncTailMessages(currentApi, selectedId)
            }
        }
    }, [])

    useEffect(() => {
        if (!api || !sessionId) {
            return
        }
        lastIdleSyncAtRef.current = 0
        const timer = window.setInterval(() => {
            if (document.visibilityState !== 'visible') return
            if (isSessionStreamUpRef.current()) return
            const windowState = getMessageWindowState(sessionId)
            // Nothing opened yet, or the reader is in history: leave the window alone.
            if (
                windowState.epoch === null
                || windowState.viewMode !== 'tail'
                || windowState.requiresLatestReset
                || windowState.hasMoreNewer
            ) {
                return
            }
            const now = Date.now()
            const sessions = queryClient.getQueryData<SessionsResponse>(queryKeys.sessions)
            const row = sessions?.sessions.find((session) => session.id === sessionId)
            const busy = row?.active === true || row?.thinking === true
            if (!busy && now - lastIdleSyncAtRef.current < SESSION_TAIL_IDLE_MIN_GAP_MS) {
                return
            }
            lastIdleSyncAtRef.current = now
            void syncTailMessages(api, sessionId, { ensureAfterCurrent: true }).catch(() => {
                // The next tick (or the stream's reconnect) tries again.
            })
        }, SESSION_TAIL_BUSY_TICK_MS)
        return () => {
            window.clearInterval(timer)
        }
    }, [api, sessionId, queryClient])

    return handleGlobalEvent
}
