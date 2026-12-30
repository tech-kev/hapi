import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ApiClient } from '@/api/client'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { reduceChatBlocks } from '@/chat/reducer'
import type { ChatBlock, NormalizedMessage } from '@/chat/types'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { TOOL_DETAIL_DIALOG_CLASS } from '@/components/ToolCard/ToolCard'
import { TraceChildRow } from '@/components/ToolCard/trace'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslation } from '@/lib/use-translation'
import type { DecryptedMessage, SessionMetadataSummary } from '@/types/api'

/** The agent whose output to show: the id of its Agent call and a heading. */
export type AgentOutputTarget = { callId: string; title: string }

const PAGE_SIZE = 100
const POLL_MS = 3_000

/** One agent's rows as a conversation of their own: its texts, thoughts and tool calls. */
export function buildAgentOutputBlocks(messages: readonly DecryptedMessage[]): ChatBlock[] {
    const normalized: NormalizedMessage[] = []
    for (const message of messages) {
        const next = normalizeDecryptedMessage(message)
        // As sidechain rows they would need their Agent card as a parent.
        if (next) normalized.push({ ...next, isSidechain: false })
    }
    return reduceChatBlocks(normalized, null).blocks
}

function mergeRows(previous: readonly DecryptedMessage[], incoming: readonly DecryptedMessage[]): DecryptedMessage[] {
    const byId = new Map(previous.map((message) => [message.id, message]))
    for (const message of incoming) byId.set(message.id, message)
    const position = (message: DecryptedMessage) => message.invokedAt ?? message.createdAt
    return [...byId.values()].sort((a, b) => position(a) - position(b) || (a.seq ?? 0) - (b.seq ?? 0))
}

/**
 * Reads the agent's rows straight from the hub instead of the chat window, so
 * it also works when the Agent card is far up in the history. Follows a
 * running agent by polling; one last read after it ends catches the tail.
 */
function useAgentOutput(api: ApiClient, sessionId: string, callId: string, running: boolean) {
    const [messages, setMessages] = useState<DecryptedMessage[]>([])
    const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading')
    const [olderCursor, setOlderCursor] = useState<{ at: number; seq: number } | null>(null)
    const [loadingOlder, setLoadingOlder] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const pagedRef = useRef(false)

    useEffect(() => {
        let cancelled = false
        let timer: number | undefined
        const load = async () => {
            try {
                const { messages: rows, page } = await api.getMessages(sessionId, { parentToolUseId: callId, limit: PAGE_SIZE })
                if (cancelled) return
                setMessages((previous) => mergeRows(previous, rows))
                // Only the first page sets the cursor; later polls would move it forward again.
                if (!pagedRef.current && rows.length > 0) {
                    pagedRef.current = true
                    setOlderCursor(page.hasMore && page.nextBeforeAt !== null && page.nextBeforeSeq !== null
                        ? { at: page.nextBeforeAt, seq: page.nextBeforeSeq } : null)
                }
                setStatus('ready')
            } catch {
                if (cancelled) return
                // A failed refresh keeps what is already on screen.
                setStatus((previous) => previous === 'ready' ? 'ready' : 'failed')
            }
            if (!cancelled && running) timer = window.setTimeout(() => { void load() }, POLL_MS)
        }
        void load()
        return () => { cancelled = true; window.clearTimeout(timer) }
    }, [api, sessionId, callId, running, attempt])

    /** `beforeApply` runs right before the rows go in, to remember the scroll position. */
    const loadOlder = useCallback(async (beforeApply: () => void) => {
        if (!olderCursor) return
        setLoadingOlder(true)
        try {
            const { messages: rows, page } = await api.getMessages(sessionId, {
                parentToolUseId: callId, limit: PAGE_SIZE, beforeAt: olderCursor.at, beforeSeq: olderCursor.seq
            })
            beforeApply()
            setMessages((previous) => mergeRows(previous, rows))
            setOlderCursor(page.hasMore && page.nextBeforeAt !== null && page.nextBeforeSeq !== null
                ? { at: page.nextBeforeAt, seq: page.nextBeforeSeq } : null)
        } catch {
            // The button stays, so the user can simply try again.
        } finally {
            setLoadingOlder(false)
        }
    }, [api, sessionId, callId, olderCursor])

    const retry = useCallback(() => { setStatus('loading'); setAttempt((value) => value + 1) }, [])
    return { messages, status, retry, loadOlder: olderCursor ? loadOlder : null, loadingOlder }
}

export function AgentOutputDialog(props: {
    api: ApiClient
    sessionId: string
    metadata: SessionMetadataSummary | null
    target: AgentOutputTarget
    running: boolean
    onClose: () => void
}) {
    const { t } = useTranslation()
    const { messages, status, retry, loadOlder, loadingOlder } = useAgentOutput(
        props.api, props.sessionId, props.target.callId, props.running
    )
    const blocks = useMemo(() => buildAgentOutputBlocks(messages), [messages])
    const [expandedId, setExpandedId] = useState<string | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const followRef = useRef(true)
    const olderAnchorRef = useRef<number | null>(null)

    // Opens at the newest step and follows it until the reader scrolls up.
    // Earlier steps load above without moving what is on screen.
    useLayoutEffect(() => {
        const element = scrollRef.current
        if (!element) return
        if (olderAnchorRef.current !== null) {
            element.scrollTop = element.scrollHeight - olderAnchorRef.current
            olderAnchorRef.current = null
        } else if (followRef.current) {
            element.scrollTop = element.scrollHeight
        }
    }, [blocks])

    const handleLoadOlder = async () => {
        followRef.current = false
        await loadOlder?.(() => {
            const element = scrollRef.current
            olderAnchorRef.current = element ? element.scrollHeight - element.scrollTop : null
        })
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
            <DialogContent className={TOOL_DETAIL_DIALOG_CLASS} closeButtonClassName="top-2" aria-describedby={undefined}>
                <DialogHeader className="text-left">
                    <DialogTitle className="break-words pr-8">{props.target.title}</DialogTitle>
                </DialogHeader>
                <div className={`text-xs ${props.running ? 'text-emerald-600' : 'text-[var(--app-hint)]'}`}>
                    ● {t(props.running ? 'agentOutput.running' : 'agentOutput.finished')}
                </div>
                <div
                    ref={scrollRef}
                    data-testid="agent-output"
                    className="mt-3 flex max-h-[70vh] min-h-24 flex-col gap-3 overflow-y-auto pr-1"
                    onScroll={(event) => {
                        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
                        followRef.current = scrollHeight - scrollTop - clientHeight < 40
                    }}
                >
                    {loadOlder ? (
                        <button
                            type="button"
                            disabled={loadingOlder}
                            onClick={() => { void handleLoadOlder() }}
                            className="self-center text-xs text-[var(--app-link)] hover:underline disabled:opacity-60"
                        >
                            {t(loadingOlder ? 'agentOutput.loading' : 'agentOutput.loadOlder')}
                        </button>
                    ) : null}
                    {blocks.map((block) => block.kind === 'agent-text' ? (
                        <MarkdownRenderer key={block.id} content={block.text} standalone sessionId={props.sessionId} workspacePath={props.metadata?.path} />
                    ) : block.kind === 'agent-reasoning' ? (
                        block.text.trim() ? (
                            <details key={block.id} className="text-xs text-[var(--app-hint)]">
                                <summary className="cursor-pointer">{t('agentOutput.reasoning')}</summary>
                                <div className="mt-1 whitespace-pre-wrap break-words border-l border-[var(--app-border)] pl-3">{block.text}</div>
                            </details>
                        ) : null
                    ) : (
                        <TraceChildRow
                            key={block.id}
                            child={block}
                            metadata={props.metadata}
                            expanded={expandedId === block.id}
                            onToggle={() => setExpandedId((previous) => previous === block.id ? null : block.id)}
                            mode="session"
                        />
                    ))}
                    {blocks.length === 0 ? (
                        <div className="flex items-center gap-2 text-sm text-[var(--app-hint)]">
                            <span>{t(status === 'loading' ? 'agentOutput.loading' : status === 'failed' ? 'agentOutput.loadFailed' : 'agentOutput.empty')}</span>
                            {status === 'failed' ? (
                                <button type="button" className="underline hover:text-[var(--app-fg)]" onClick={retry}>{t('agentOutput.retry')}</button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    )
}
