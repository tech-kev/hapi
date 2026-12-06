import { useCallback, useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { CheckIcon, CopyIcon } from '@/components/icons'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useQuoteSelection, type QuotableSelection } from '@/hooks/useQuoteSelection'
import { useTranslation } from '@/lib/use-translation'

function QuoteIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="h-4 w-4">
            <path d="M6.4 5C4.5 5 3 6.6 3 8.6c0 1.9 1.5 3.5 3.4 3.5.3 0 .6 0 .9-.1-.4 1.8-1.9 3.1-3.7 3.3V19c3.5-.2 6.2-3.2 6.2-6.8V8.6C9.8 6.6 8.3 5 6.4 5zm10.2 0c-1.9 0-3.4 1.6-3.4 3.6 0 1.9 1.5 3.5 3.4 3.5.3 0 .6 0 .9-.1-.4 1.8-1.9 3.1-3.7 3.3V19c3.5-.2 6.2-3.2 6.2-6.8V8.6C20 6.6 18.5 5 16.6 5z" />
        </svg>
    )
}

export function QuoteSelectionPopover(props: {
    selection: QuotableSelection | null
    onQuote: (selection: QuotableSelection) => void
}) {
    const { t } = useTranslation()
    const { copied, copy } = useCopyToClipboard()
    const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

    // Die Kopier-Bestätigung bleibt sichtbar, auch wenn die Auswahl danach
    // verschwindet (Maus weg, Klick daneben).
    const open = Boolean(props.selection) || copied

    useEffect(() => {
        if (!props.selection) return
        const rect = props.selection.rect
        setPosition({ left: rect.left + rect.width / 2, top: rect.top })
    }, [props.selection])

    if (!open || !position) return null

    return (
        <Popover.Root open modal={false}>
            {/* Unsichtbarer 0×0-Anker an der Auswahl: Radix braucht ein echtes DOM-Element. */}
            <Popover.Anchor asChild>
                <span
                    aria-hidden="true"
                    style={{
                        position: 'fixed',
                        left: position.left,
                        top: position.top,
                        width: 0,
                        height: 0,
                        pointerEvents: 'none',
                    }}
                />
            </Popover.Anchor>
            <Popover.Portal>
                <Popover.Content
                    side="top"
                    sideOffset={8}
                    collisionPadding={8}
                    // Ohne diese Handler holt Radix den Fokus ins Popover, und
                    // ein Fokuswechsel löscht die Textauswahl.
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    onMouseDown={(event) => event.preventDefault()}
                    data-testid="quote-selection-popover"
                    className="z-50 flex items-center gap-0.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-1 text-[var(--app-fg)] shadow-lg"
                >
                    <button
                        type="button"
                        data-testid="quote-button"
                        onClick={() => { if (props.selection) props.onQuote(props.selection) }}
                        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-chat-user-chip-fg)]"
                    >
                        <QuoteIcon />
                        <span>{t('quote.action')}</span>
                    </button>
                    <span className="h-4 w-px shrink-0 bg-[var(--app-border)]" aria-hidden="true" />
                    <button
                        type="button"
                        data-testid="quote-copy-button"
                        onClick={() => { if (props.selection) void copy(props.selection.text) }}
                        className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors ${
                            copied
                                ? 'text-green-600'
                                : 'hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-chat-user-chip-fg)]'
                        }`}
                    >
                        {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
                        <span>{copied ? t('message.copied') : t('message.copy')}</span>
                    </button>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}

/**
 * Eigene Komponente, damit Auswahländerungen nur diese Ebene neu rendern und
 * nicht den ganzen Chat-Thread (SOF-77).
 */
export function QuoteSelectionLayer(props: {
    containerRef: React.RefObject<HTMLElement | null>
    onQuote: (text: string, messageId: string) => void
}) {
    const { selection, clear } = useQuoteSelection(props.containerRef)
    const { onQuote } = props
    const handleQuote = useCallback((picked: QuotableSelection) => {
        onQuote(picked.text, picked.messageId)
        // Auswahl sofort aufheben, sonst bleibt die Blase über dem schon zitierten Text stehen.
        clear()
    }, [onQuote, clear])
    return <QuoteSelectionPopover selection={selection} onQuote={handleQuote} />
}
