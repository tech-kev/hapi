import { useCallback, useEffect, useRef, useState } from 'react'
import { usePlatform } from '@/hooks/usePlatform'

export type QuotableSelection = {
    text: string
    /** Viewport-Koordinaten zum Positionieren der Blase. */
    rect: DOMRect
    /** Anker-ID der Quellnachricht. */
    messageId: string
}

const SELECTION_DEBOUNCE_MS = 110

function closestElement(node: Node | null): Element | null {
    if (!node) return null
    return node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
}

/**
 * Prüft, ob die aktuelle Auswahl zitierbar ist, und liefert die Daten dafür.
 * Ohne React, damit es sich direkt testen lässt.
 */
export function resolveQuotableSelection(
    selection: Selection | null,
    container: HTMLElement | null
): QuotableSelection | null {
    if (!selection || !container) return null
    if (selection.isCollapsed || selection.rangeCount === 0) return null

    const text = selection.toString().trim()
    if (!text) return null

    const range = selection.getRangeAt(0)
    // Beide Enden müssen im Nachrichtenbereich liegen. Wer in einer Nachricht
    // anfängt und im Composer loslässt, hätte sonst UI-Text im Zitat.
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
        return null
    }

    let message = closestElement(range.commonAncestorContainer)?.closest('.happy-message') ?? null
    if (!message) {
        // Über mehrere Nachrichten: der Nachricht zuordnen, in der die Auswahl beginnt.
        message = closestElement(range.startContainer)?.closest('.happy-message') ?? null
    }
    if (!message || !container.contains(message) || !message.id) return null

    return { text, rect: range.getBoundingClientRect(), messageId: message.id }
}

/**
 * Beobachtet die Textauswahl und liefert die aktuell zitierbare Auswahl
 * (oder null). Nur mit Maus/Trackpad: Auf Touch-Geräten kollidiert eine
 * eigene Blase mit den nativen Auswahl-Griffen.
 */
export function useQuoteSelection(containerRef: React.RefObject<HTMLElement | null>) {
    const [selection, setSelection] = useState<QuotableSelection | null>(null)
    const { isTouch } = usePlatform()
    const timerRef = useRef<number | null>(null)
    const pointerDownRef = useRef(false)

    const refresh = useCallback(() => {
        // Während des Ziehens keine Blase zeigen, erst nach dem Loslassen.
        if (pointerDownRef.current) return
        setSelection(resolveQuotableSelection(window.getSelection(), containerRef.current))
    }, [containerRef])

    const clear = useCallback(() => {
        window.getSelection()?.removeAllRanges()
        setSelection(null)
    }, [])

    useEffect(() => {
        if (isTouch) return
        const onSelectionChange = () => {
            if (timerRef.current !== null) window.clearTimeout(timerRef.current)
            timerRef.current = window.setTimeout(refresh, SELECTION_DEBOUNCE_MS)
        }
        const onMouseDown = (event: MouseEvent) => {
            if (event.button === 0) pointerDownRef.current = true
        }
        // Nach dem Loslassen separat prüfen: selectionchange kann vor der
        // endgültigen Range kommen.
        const onMouseUp = () => {
            pointerDownRef.current = false
            window.setTimeout(refresh, 0)
        }
        document.addEventListener('selectionchange', onSelectionChange)
        document.addEventListener('mousedown', onMouseDown, true)
        document.addEventListener('mouseup', onMouseUp, true)
        return () => {
            if (timerRef.current !== null) window.clearTimeout(timerRef.current)
            document.removeEventListener('selectionchange', onSelectionChange)
            document.removeEventListener('mousedown', onMouseDown, true)
            document.removeEventListener('mouseup', onMouseUp, true)
        }
    }, [isTouch, refresh])

    return { selection, clear }
}
