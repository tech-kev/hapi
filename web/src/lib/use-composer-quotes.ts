import { useCallback, useEffect, useState } from 'react'
import { createQuote, persistQuotes, readQuotes, QUOTES_MAX, type Quote } from '@/lib/quotes'

/**
 * Zitatliste pro Session (SOF-66).
 *
 * Session-ID und Zitate liegen in einem State und werden zusammen getauscht.
 * Gespeichert wird unter der geladenen Session-ID, nicht unter der aktuellen
 * Prop: Sonst würde nach einem Session-Wechsel, bevor der Rehydrate-Effekt
 * läuft, die alte Liste unter dem Schlüssel der neuen Session landen.
 */
export function useComposerQuotes(sessionId: string) {
    const [{ sessionId: loadedSessionId, quotes }, setState] = useState<{
        sessionId: string
        quotes: Quote[]
    }>(() => ({ sessionId, quotes: readQuotes(sessionId) }))

    useEffect(() => {
        setState((prev) => (prev.sessionId === sessionId ? prev : { sessionId, quotes: readQuotes(sessionId) }))
    }, [sessionId])

    useEffect(() => {
        persistQuotes(loadedSessionId, quotes)
    }, [loadedSessionId, quotes])

    const add = useCallback((text: string, messageId: string) => {
        setState((prev) => {
            if (prev.quotes.length >= QUOTES_MAX) return prev
            return { sessionId: prev.sessionId, quotes: [...prev.quotes, createQuote(text, messageId)] }
        })
    }, [])

    const remove = useCallback((id: string) => {
        setState((prev) => ({
            sessionId: prev.sessionId,
            quotes: prev.quotes.filter((quote) => quote.id !== id),
        }))
    }, [])

    const clear = useCallback(() => {
        setState((prev) => (prev.quotes.length === 0 ? prev : { sessionId: prev.sessionId, quotes: [] }))
    }, [])

    return { quotes, add, remove, clear }
}
