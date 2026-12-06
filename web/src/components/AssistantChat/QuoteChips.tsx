import { CloseIcon } from '@/components/icons'
import { useTranslation } from '@/lib/use-translation'
import type { Quote } from '@/lib/quotes'

/**
 * Zitate als Chips über dem Eingabefeld (SOF-66). Springen und Entfernen
 * sind zwei getrennte Buttons, damit Tastatur und Screenreader sie
 * unterscheiden können.
 */
export function QuoteChips(props: {
    quotes: readonly Quote[]
    onRemove: (id: string) => void
    onJump: (quote: Quote) => void
    activeQuoteId?: string | null
    onHover?: (id: string | null) => void
}) {
    const { t } = useTranslation()
    if (props.quotes.length === 0) return null

    return (
        <div className="flex flex-wrap gap-1.5 px-4 pt-3" data-testid="quote-chips">
            {props.quotes.map((quote, index) => (
                <div
                    key={quote.id}
                    data-testid="quote-chip"
                    onMouseEnter={() => props.onHover?.(quote.id)}
                    onMouseLeave={() => props.onHover?.(null)}
                    className={`relative flex min-w-0 max-w-full items-center overflow-hidden rounded-md bg-[var(--app-md-quote-bg)] text-xs ring-[var(--app-chat-user-chip-fg)] transition-shadow focus-within:ring-1 hover:ring-1 ${
                        props.activeQuoteId === quote.id ? 'ring-1' : ''
                    }`}
                >
                    <span
                        aria-hidden="true"
                        className="absolute inset-y-0 left-0 w-0.5 bg-[var(--app-chat-user-chip-fg)]"
                    />
                    <button
                        type="button"
                        data-testid="quote-chip-jump"
                        title={t('quote.jumpToSource')}
                        onClick={() => props.onJump(quote)}
                        className="flex min-w-0 items-center gap-1.5 py-1 pl-2.5 pr-1 text-left outline-none"
                    >
                        <span className="shrink-0 font-mono text-[10px] font-bold leading-none text-[var(--app-chat-user-chip-fg)]">
                            {index + 1}
                        </span>
                        <span className="max-w-[12rem] truncate text-[var(--app-md-quote-fg)]">
                            {quote.text.replace(/\s+/g, ' ')}
                        </span>
                    </button>
                    <button
                        type="button"
                        aria-label={t('quote.remove')}
                        title={t('quote.remove')}
                        data-testid="quote-chip-remove"
                        onClick={() => props.onRemove(quote.id)}
                        className="mr-1 grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--app-hint)] outline-none transition-colors hover:text-[var(--app-fg)] focus-visible:text-[var(--app-fg)]"
                    >
                        <CloseIcon className="h-3 w-3" />
                    </button>
                </div>
            ))}
        </div>
    )
}
