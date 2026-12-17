import { memo, useEffect, useRef, useState } from 'react'
import { TextMessagePartProvider } from '@assistant-ui/react'
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown'
import type { AssistantStream } from '@hapi/protocol/types'
import { cn } from '@/lib/utils'
import { useAssistantStream } from '@/lib/assistant-stream-store'
import { useReasoningCollapse } from '@/hooks/useReasoningCollapse'
import { useTranslation } from '@/lib/use-translation'
import {
    MARKDOWN_CLASSNAME,
    MARKDOWN_COMPONENTS_BY_LANGUAGE,
    MARKDOWN_PLUGINS,
    MARKDOWN_REHYPE_PLUGINS,
    defaultComponents,
    denyOnlyTransform,
    UriConfirmProvider,
} from '@/components/assistant-ui/markdown-text'

const STREAM_HANDOFF_MAX_MS = 2000

function StreamingMarkdown(props: { text: string; className?: string }) {
    // The text present at mount (late join, reconnect, reopening the chat)
    // shows at once, like hydrated history. Growth after that uses
    // assistant-ui's typewriter smoothing between the ~500 ms snapshots.
    const initialTextRef = useRef(props.text)
    const smooth = props.text !== initialTextRef.current
    return (
        <UriConfirmProvider>
            <TextMessagePartProvider text={props.text} isRunning>
                <MarkdownTextPrimitive
                    smooth={smooth}
                    remarkPlugins={MARKDOWN_PLUGINS}
                    rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
                    components={defaultComponents}
                    componentsByLanguage={MARKDOWN_COMPONENTS_BY_LANGUAGE}
                    urlTransform={denyOnlyTransform}
                    className={cn(MARKDOWN_CLASSNAME, props.className)}
                />
            </TextMessagePartProvider>
        </UriConfirmProvider>
    )
}

function StreamingReasoning(props: { stream: AssistantStream }) {
    const { t } = useTranslation()
    const { reasoningCollapsed } = useReasoningCollapse()
    const [isOpen, setIsOpen] = useState(() => !reasoningCollapsed)
    useEffect(() => {
        setIsOpen(!reasoningCollapsed)
    }, [reasoningCollapsed])

    // Same look as the final reasoning group, so the swap is seamless.
    return (
        <div data-hapi-share-exclude="true" className="aui-reasoning-group my-3 overflow-hidden rounded-2xl bg-[var(--app-reasoning-bg)]">
            <button
                type="button"
                onClick={() => setIsOpen((open) => !open)}
                aria-expanded={isOpen}
                className="flex w-full cursor-pointer select-none items-center gap-1.5 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--app-hint)] transition-colors hover:text-[var(--app-fg)]"
            >
                <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className={cn('transition-transform duration-200', isOpen ? 'rotate-90' : '')}
                >
                    <polyline points="9 18 15 12 9 6" />
                </svg>
                <span>{t('chat.streaming.reasoning')}</span>
                <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
            </button>
            {isOpen ? (
                <div className="aui-reasoning-scroll max-h-[60vh] overflow-y-auto border-t border-[var(--app-divider)] px-3.5 py-3">
                    <StreamingMarkdown key={props.stream.id} text={props.stream.text} className="aui-reasoning-content text-[13.5px] text-[var(--app-hint)]" />
                </div>
            ) : null}
        </div>
    )
}

/**
 * SOF-58: the block Claude is writing right now, below the thread. Lives
 * outside `.happy-thread-messages` and the assistant-ui runtime: it is not a
 * message (no actions, no outline/search entry) and only this row
 * re-renders on each snapshot. The final message replaces it.
 */
export const AssistantStreamRow = memo(function AssistantStreamRow(props: {
    sessionId: string
    visible: boolean
    /** Concise view hides reasoning, so the live reasoning stays hidden too. */
    hideReasoning?: boolean
    /**
     * SOF-160: messages version the thread has rendered. The snapshot is
     * dropped when its final message is ingested, but the thread renders
     * that message only a render (or a long markdown pass) later. Keep the
     * last snapshot until the rendered version moves on, so the chat never
     * shrinks by a whole answer and jumps back to where it started.
     */
    renderedMessagesVersion?: number
}) {
    const { t } = useTranslation()
    const liveStream = useAssistantStream(props.sessionId)
    const [previousStream, setPreviousStream] = useState(liveStream)
    const [handoff, setHandoff] = useState<{ stream: AssistantStream; version: number } | null>(null)
    if (liveStream !== previousStream) {
        setPreviousStream(liveStream)
        setHandoff(!liveStream && previousStream && props.renderedMessagesVersion !== undefined
            ? { stream: previousStream, version: props.renderedMessagesVersion }
            : null)
    }
    const holding = !liveStream && handoff !== null && handoff.version === props.renderedMessagesVersion
    useEffect(() => {
        if (!holding) return
        // The final row may never come (stream cleared on reconnect or
        // invalidation): do not keep stale text around.
        const timer = window.setTimeout(() => setHandoff(null), STREAM_HANDOFF_MAX_MS)
        return () => window.clearTimeout(timer)
    }, [holding])
    const stream = liveStream ?? (holding ? handoff.stream : null)
    if (!props.visible || !stream || !stream.text) return null
    if (stream.kind === 'reasoning' && props.hideReasoning) return null

    return (
        <div
            data-testid="assistant-stream-row"
            data-hapi-stream-id={stream.id}
            aria-live="off"
            aria-label={t('chat.streaming.label')}
            className="happy-message mt-3 min-w-0 max-w-full overflow-x-hidden px-1"
        >
            {stream.kind === 'reasoning'
                ? <StreamingReasoning stream={stream} />
                : <StreamingMarkdown key={stream.id} text={stream.text} />}
        </div>
    )
})
