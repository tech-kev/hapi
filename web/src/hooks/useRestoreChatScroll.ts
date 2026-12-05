import { useCallback, useEffect, useState } from 'react'

/** SOF-28: return to where you left a chat instead of jumping to its end. */
export const RESTORE_CHAT_SCROLL_STORAGE_KEY = 'hapi-restore-chat-scroll'
export const DEFAULT_RESTORE_CHAT_SCROLL = true

export function readRestoreChatScroll(): boolean {
    try {
        return localStorage.getItem(RESTORE_CHAT_SCROLL_STORAGE_KEY) !== 'false'
    } catch {
        return DEFAULT_RESTORE_CHAT_SCROLL
    }
}

export function useRestoreChatScroll(): {
    restoreChatScroll: boolean
    setRestoreChatScroll: (value: boolean) => void
} {
    const [restoreChatScroll, setState] = useState(readRestoreChatScroll)

    useEffect(() => {
        const onStorage = (event: StorageEvent) => {
            if (event.key === RESTORE_CHAT_SCROLL_STORAGE_KEY) setState(readRestoreChatScroll())
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [])

    const setRestoreChatScroll = useCallback((value: boolean) => {
        setState(value)
        try {
            if (value === DEFAULT_RESTORE_CHAT_SCROLL) {
                localStorage.removeItem(RESTORE_CHAT_SCROLL_STORAGE_KEY)
            } else {
                localStorage.setItem(RESTORE_CHAT_SCROLL_STORAGE_KEY, String(value))
            }
        } catch {
            // Ignore storage errors
        }
    }, [])

    return { restoreChatScroll, setRestoreChatScroll }
}
