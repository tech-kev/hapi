import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Quote } from '@/lib/quotes'

const HIGHLIGHT_NAME = 'hapi-quote'
const ACTIVE_HIGHLIGHT_NAME = 'hapi-quote-active'

type Marker = { id: string; index: number; left: number; top: number }

function supportsHighlightApi(): boolean {
    return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
}

/**
 * Sucht die Range eines Zitats in seiner Quellnachricht.
 *
 * Gespeichert ist nur der Text (eine Range überlebt kein Neuladen). Verglichen
 * wird ohne Leerraum, weil `Selection.toString()` zwischen Absätzen
 * Zeilenumbrüche einfügt, die es in den Textknoten nicht gibt. Kommt der Text
 * mehrfach vor, gewinnt das erste Vorkommen.
 */
export function findQuoteRange(host: HTMLElement, text: string): Range | null {
    const needle = text.replace(/\s+/g, '')
    if (!needle) return null

    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    const nodeIndexes: number[] = []
    const offsets: number[] = []
    let haystack = ''
    let node: Node | null
    while ((node = walker.nextNode())) {
        const textNode = node as Text
        const value = textNode.nodeValue ?? ''
        const nodeIndex = nodes.length
        nodes.push(textNode)
        for (let i = 0; i < value.length; i += 1) {
            const char = value[i]!
            if (/\s/.test(char)) continue
            haystack += char
            nodeIndexes.push(nodeIndex)
            offsets.push(i)
        }
    }

    const start = haystack.indexOf(needle)
    if (start < 0) return null
    const end = start + needle.length - 1

    const range = document.createRange()
    range.setStart(nodes[nodeIndexes[start]!]!, offsets[start]!)
    range.setEnd(nodes[nodeIndexes[end]!]!, offsets[end]! + 1)
    return range
}

/**
 * Hinterlegt zitierte Stellen farbig und setzt eine Nummer daneben (SOF-66).
 *
 * Die Markierung nutzt die CSS Custom Highlight API statt `<mark>`-Elementen:
 * Nachrichten rendert React, eingefügte Knoten wären beim nächsten Render weg.
 * Ohne die API (ältere Firefox-Versionen) entfallen Markierung und Nummern,
 * Zitieren funktioniert trotzdem. Die Nummern liegen als Overlay über dem
 * Text, damit sie keinen Zeilenumbruch auslösen.
 */
export function QuoteHighlights(props: {
    quotes: readonly Quote[]
    containerRef: React.RefObject<HTMLElement | null>
    activeQuoteId?: string | null
}) {
    const [markers, setMarkers] = useState<Marker[]>([])
    const { quotes, containerRef, activeQuoteId } = props
    const activeRef = useRef(activeQuoteId)
    activeRef.current = activeQuoteId

    const layout = useCallback(() => {
        const container = containerRef.current
        if (!container || !supportsHighlightApi()) {
            setMarkers((prev) => (prev.length === 0 ? prev : []))
            return
        }

        const containerRect = container.getBoundingClientRect()
        const ranges: Range[] = []
        const activeRanges: Range[] = []
        const next: Marker[] = []

        quotes.forEach((quote, index) => {
            const host = document.getElementById(quote.messageId)
            if (!host || !container.contains(host)) return
            const range = findQuoteRange(host, quote.text)
            if (!range) return
            ranges.push(range)
            if (quote.id === activeRef.current) activeRanges.push(range)
            const rects = range.getClientRects()
            const last = rects[rects.length - 1]
            if (!last) return
            next.push({
                id: quote.id,
                index,
                left: last.right - containerRect.left + 2,
                top: last.top - containerRect.top - 4,
            })
        })

        // Leere Highlights abmelden statt leer zu setzen, sonst bleibt der
        // Name dauerhaft registriert.
        if (ranges.length === 0) CSS.highlights.delete(HIGHLIGHT_NAME)
        else CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges))
        if (activeRanges.length === 0) CSS.highlights.delete(ACTIVE_HIGHLIGHT_NAME)
        else CSS.highlights.set(ACTIVE_HIGHLIGHT_NAME, new Highlight(...activeRanges))

        setMarkers((prev) => (
            prev.length === next.length && prev.every((marker, i) => {
                const other = next[i]!
                return marker.id === other.id && marker.index === other.index
                    && Math.abs(marker.left - other.left) < 0.5 && Math.abs(marker.top - other.top) < 0.5
            })
                ? prev
                : next
        ))
    }, [quotes, containerRef])

    useLayoutEffect(() => { layout() }, [layout, activeQuoteId])

    useEffect(() => {
        // Neu berechnen, wenn sich die Geometrie ändert: Fenstergröße und
        // Inhaltshöhe (Streaming, nachgeladener Verlauf).
        let frame: number | null = null
        const schedule = () => {
            if (frame !== null) return
            frame = window.requestAnimationFrame(() => {
                frame = null
                layout()
            })
        }
        window.addEventListener('resize', schedule)
        const container = containerRef.current
        let observer: ResizeObserver | null = null
        if (container && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(schedule)
            observer.observe(container)
        }
        return () => {
            if (frame !== null) window.cancelAnimationFrame(frame)
            window.removeEventListener('resize', schedule)
            observer?.disconnect()
        }
    }, [layout, containerRef])

    useEffect(() => () => {
        if (!supportsHighlightApi()) return
        CSS.highlights.delete(HIGHLIGHT_NAME)
        CSS.highlights.delete(ACTIVE_HIGHLIGHT_NAME)
    }, [])

    return (
        <>
            {markers.map((marker) => (
                <span
                    key={marker.id}
                    data-testid="quote-marker"
                    aria-hidden="true"
                    style={{ position: 'absolute', left: marker.left, top: marker.top }}
                    className={`pointer-events-none z-[5] rounded px-1 py-0.5 font-mono text-[9.5px] font-bold leading-none text-[var(--app-chat-user-chip-fg)] shadow-[0_0_0_1px_var(--app-chat-user-chip-fg)] ${
                        activeQuoteId === marker.id
                            ? 'bg-[var(--app-chat-user-chip-bg)]'
                            : 'bg-[var(--app-bg)]'
                    }`}
                >
                    {marker.index + 1}
                </span>
            ))}
        </>
    )
}
