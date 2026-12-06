import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { SessionContentMatch } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { formatAbsoluteDateTime, formatRelativeTime } from '@/lib/relativeTime'
import { useTranslation } from '@/lib/use-translation'

/** Matches shown in the panel; the hub ranks the whole session first (SOF-68). */
export const SESSION_SEARCH_RESULT_LIMIT = 50
const SEARCH_DEBOUNCE_MS = 250
// Live updates (streaming, rewinds, queued prompts reaching the agent) change
// what the index holds. Refetch once the transcript has been quiet briefly
// instead of on every streamed chunk.
const CONTENT_REFRESH_DEBOUNCE_MS = 1500
const MIN_QUERY_CHARACTERS = 2

export function normalizeSessionSearchQuery(value: string): string {
    return value.trim().replace(/\s+/g, ' ')
}

/** Split a snippet into plain and highlighted parts (case-insensitive). */
export function splitSnippetHighlights(snippet: string, query: string): Array<{ text: string; match: boolean }> {
    const needle = normalizeSessionSearchQuery(query).toLocaleLowerCase()
    if (!needle) return [{ text: snippet, match: false }]
    const haystack = snippet.toLocaleLowerCase()
    // Lowercasing can change string length for a few scripts; fall back to
    // an unhighlighted snippet rather than misplacing the marks.
    if (haystack.length !== snippet.length) return [{ text: snippet, match: false }]
    const parts: Array<{ text: string; match: boolean }> = []
    let from = 0
    while (from <= snippet.length) {
        const at = haystack.indexOf(needle, from)
        if (at < 0) break
        if (at > from) parts.push({ text: snippet.slice(from, at), match: false })
        parts.push({ text: snippet.slice(at, at + needle.length), match: true })
        from = at + needle.length
    }
    if (from < snippet.length) parts.push({ text: snippet.slice(from), match: false })
    return parts.length > 0 ? parts : [{ text: snippet, match: false }]
}

function HighlightedSnippet(props: { snippet: string; query: string }): ReactNode {
    const parts = useMemo(() => splitSnippetHighlights(props.snippet, props.query), [props.snippet, props.query])
    return parts.map((part, index) => part.match
        ? (
            <mark key={index} className="rounded-sm bg-[var(--app-search-match-bg)] px-0.5 text-[var(--app-search-match-fg)]">
                {part.text}
            </mark>
        )
        : <span key={index}>{part.text}</span>)
}

export function SessionSearchPanel(props: {
    api: ApiClient | null
    sessionId: string
    /** Bumps whenever the loaded transcript changes; drives a debounced refetch. */
    contentVersion: number
    /** Increments on each explicit open request so the input regains focus. */
    focusRequest: number
    /** Text to restore when the panel reopens in the same session. */
    initialText?: string
    onTextChange?: (text: string) => void
    onSelect: (match: SessionContentMatch, query: string) => void
    onClose: () => void
}) {
    const { t } = useTranslation()
    const inputRef = useRef<HTMLInputElement | null>(null)
    const panelRef = useRef<HTMLDivElement | null>(null)
    const listId = useId()
    const [text, setText] = useState(props.initialText ?? '')
    const [query, setQuery] = useState(() => normalizeSessionSearchQuery(props.initialText ?? ''))
    const [activeIndex, setActiveIndex] = useState(0)

    useEffect(() => {
        const input = inputRef.current
        if (!input) return
        input.focus()
        input.select()
    }, [props.focusRequest])

    useEffect(() => {
        const next = normalizeSessionSearchQuery(text)
        if (next === query) return
        const timer = window.setTimeout(() => setQuery(next), SEARCH_DEBOUNCE_MS)
        return () => window.clearTimeout(timer)
    }, [query, text])

    const enabled = Boolean(props.api) && Array.from(query).length >= MIN_QUERY_CHARACTERS
    const searchQuery = useQuery({
        queryKey: queryKeys.sessionContentSearchRanked(props.sessionId, query),
        queryFn: ({ signal }) => props.api!.searchSessionContentMatches(
            props.sessionId,
            query,
            SESSION_SEARCH_RESULT_LIMIT,
            signal,
            'relevance'
        ),
        enabled,
        staleTime: 0,
        retry: false,
    })
    const { refetch } = searchQuery

    const lastContentVersionRef = useRef(props.contentVersion)
    useEffect(() => {
        if (lastContentVersionRef.current === props.contentVersion || !enabled) return
        const timer = window.setTimeout(() => {
            lastContentVersionRef.current = props.contentVersion
            void refetch()
        }, CONTENT_REFRESH_DEBOUNCE_MS)
        return () => window.clearTimeout(timer)
    }, [enabled, props.contentVersion, refetch])

    const matches = enabled ? searchQuery.data?.matches ?? [] : []
    const total = searchQuery.data?.total ?? matches.length
    useEffect(() => {
        setActiveIndex(0)
    }, [query, searchQuery.data])

    const onCloseRef = useRef(props.onClose)
    onCloseRef.current = props.onClose
    useEffect(() => {
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target
            if (!(target instanceof Node)) return
            if (panelRef.current?.contains(target)) return
            if (target instanceof Element && target.closest('[data-session-search-toggle]')) return
            onCloseRef.current()
        }
        document.addEventListener('pointerdown', onPointerDown)
        return () => document.removeEventListener('pointerdown', onPointerDown)
    }, [])

    const select = (match: SessionContentMatch | undefined) => {
        if (!match) return
        props.onSelect(match, query)
    }

    const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
            event.preventDefault()
            props.onClose()
            return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (matches.length === 0) return
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            setActiveIndex((index) => (index + step + matches.length) % matches.length)
            return
        }
        if (event.key === 'Enter') {
            event.preventDefault()
            // Typing fast and pressing Enter must not open a stale result.
            if (normalizeSessionSearchQuery(text) !== query || searchQuery.isFetching) return
            select(matches[activeIndex])
        }
    }

    useEffect(() => {
        const option = document.getElementById(`${listId}-option-${activeIndex}`)
        option?.scrollIntoView?.({ block: 'nearest' })
    }, [activeIndex, listId])

    const queryLength = Array.from(normalizeSessionSearchQuery(text)).length
    let status: string | null = null
    if (queryLength > 0 && queryLength < MIN_QUERY_CHARACTERS) {
        status = t('sessions.search.content.minQuery')
    } else if (enabled && searchQuery.isError) {
        status = t('sessions.search.content.error')
    } else if (enabled && searchQuery.isPending) {
        status = t('session.search.loading')
    } else if (enabled && matches.length === 0) {
        status = searchQuery.data?.hasPotentiallyIncompleteResults
            ? t('sessions.search.content.noResultsIncomplete')
            : t('sessions.search.content.noResults')
    } else if (enabled) {
        status = total > matches.length
            ? t('session.search.resultsCapped', { shown: matches.length, total })
            : t('session.search.results', { n: total })
    }

    return (
        <div
            ref={panelRef}
            role="dialog"
            aria-label={t('session.search.label')}
            data-testid="session-search-panel"
            className="absolute inset-x-2 top-1 z-40 flex max-h-[min(70vh,32rem)] flex-col overflow-hidden rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg sm:left-auto sm:w-[30rem]"
        >
            <div className="flex items-center gap-2 border-b border-[var(--app-border)] px-3 py-2">
                <SearchIcon className="shrink-0 text-[var(--app-hint)]" />
                <input
                    ref={inputRef}
                    type="text"
                    value={text}
                    onChange={(event) => {
                        setText(event.target.value)
                        props.onTextChange?.(event.target.value)
                    }}
                    onKeyDown={onKeyDown}
                    placeholder={t('session.search.placeholder')}
                    aria-label={t('session.search.label')}
                    role="combobox"
                    aria-expanded={matches.length > 0}
                    aria-controls={listId}
                    aria-activedescendant={matches.length > 0 ? `${listId}-option-${activeIndex}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={200}
                    className="min-w-0 flex-1 bg-transparent text-sm text-[var(--app-fg)] outline-none placeholder:text-[var(--app-hint)]"
                />
                <button
                    type="button"
                    onClick={props.onClose}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)]"
                    title={t('session.search.close')}
                    aria-label={t('session.search.close')}
                >
                    <CloseIcon />
                </button>
            </div>
            {status ? (
                <div className="px-3 py-1.5 text-xs text-[var(--app-hint)]" aria-live="polite">
                    {status}
                    {enabled && matches.length > 0 && searchQuery.data?.hasPotentiallyIncompleteResults
                        ? ` ${t('sessions.search.content.incomplete')}`
                        : null}
                </div>
            ) : (
                <div className="px-3 py-1.5 text-xs text-[var(--app-hint)]">{t('session.search.hint')}</div>
            )}
            {matches.length > 0 ? (
                <ul id={listId} role="listbox" aria-label={t('session.search.label')} className="min-h-0 flex-1 overflow-y-auto pb-1">
                    {matches.map((match, index) => {
                        const active = index === activeIndex
                        const age = formatRelativeTime(match.createdAt, t)
                        return (
                            <li
                                key={match.messageId}
                                id={`${listId}-option-${index}`}
                                role="option"
                                aria-selected={active}
                                data-testid="session-search-result"
                                className={`mx-1 cursor-pointer rounded-md px-2 py-1.5 ${active ? 'bg-[var(--app-secondary-bg)]' : 'hover:bg-[var(--app-secondary-bg)]'}`}
                                onPointerMove={() => { if (!active) setActiveIndex(index) }}
                                onClick={() => select(match)}
                            >
                                <div className="flex items-center gap-2 text-xs text-[var(--app-hint)]">
                                    <span className={`font-medium ${match.role === 'user' ? 'text-[var(--app-link)]' : 'text-[var(--app-fg)]'}`}>
                                        {match.role === 'user' ? t('session.search.role.user') : t('session.search.role.assistant')}
                                    </span>
                                    {age ? <span title={formatAbsoluteDateTime(match.createdAt) ?? undefined}>{age}</span> : null}
                                </div>
                                <div className="mt-0.5 line-clamp-3 break-words text-sm text-[var(--app-fg)]">
                                    <HighlightedSnippet snippet={match.snippet} query={query} />
                                </div>
                            </li>
                        )
                    })}
                </ul>
            ) : null}
        </div>
    )
}

export function SearchIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
            aria-hidden="true"
        >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
        </svg>
    )
}

function CloseIcon() {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
        </svg>
    )
}
