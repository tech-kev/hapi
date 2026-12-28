import * as Popover from '@radix-ui/react-popover'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAuiState } from '@assistant-ui/react'
import {
    ArrowDownIcon,
    ArrowUpIcon,
    CheckIcon,
    CopyIcon,
    DoubleChevronUpIcon,
    ForkIcon,
    InfoIcon,
    RewindIcon
} from '@/components/icons'
import { Spinner } from '@/components/Spinner'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useTranslation } from '@/lib/use-translation'
import { MessageMetadata, buildMessageMetadataLabels, type MessageMetadataProps } from './MessageMetadata'
import { MessageTimestamp } from './MessageTimestamp'
import { cn } from '@/lib/utils'
import { ShareTurnButton } from './ShareTurnButton'
import { MessageActionButton } from './MessageActionButton'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { SessionMetadataSummary } from '@/types/api'

/**
 * Hub rejects all conversation history mutations while a Claude rewind branch is
 * unconfirmed or when native/hub transcripts have diverged.
 */
export function isConversationHistoryBlocked(
    metadata: SessionMetadataSummary | null | undefined
): boolean {
    return Boolean(metadata?.conversationHistoryDiverged || metadata?.claudeRewind)
}

export type MessageHistoryAction = {
    kind: 'forkCurrent' | 'forkAtMessage' | 'rewind'
    messageLocalId?: string
}

type MessageActionsProps = {
    align: 'start' | 'end'
    copyText?: string
    metadata?: Omit<MessageMetadataProps, 'className'>
    messageElementId?: string
    onBranch?: () => void
    showFork?: boolean
    allowForkWhileRunning?: boolean
    showRewind?: boolean
    historyActionPending?: boolean
    onFork?: () => Promise<void>
    onRewind?: () => Promise<void>
    /** Response navigation (SOF-67), shown on the right of assistant footers. */
    onJumpToConversationStart?: () => Promise<void> | void
    onJumpToTurnInput?: () => Promise<void> | void
    onJumpToNextResponse?: () => Promise<void> | void
}

type MessageActionsAuiState = {
    message: { id: string }
    thread?: {
        isRunning?: boolean
    } | null
}

/**
 * Primitive selector for `useAuiState` / `useSyncExternalStore`.
 * Must return an Object.is-stable value rather than a fresh object.
 *
 * @internal Exported for unit testing.
 */
export function selectThreadIsRunning(state: MessageActionsAuiState): boolean {
    return state.thread?.isRunning ?? false
}

export function MessageActions({
    align,
    copyText,
    metadata,
    messageElementId,
    onBranch,
    showFork = false,
    allowForkWhileRunning = false,
    showRewind = false,
    historyActionPending = false,
    onFork,
    onRewind,
    onJumpToConversationStart,
    onJumpToTurnInput,
    onJumpToNextResponse
}: MessageActionsProps) {
    const { copied, copy } = useCopyToClipboard()
    const { t } = useTranslation()
    const threadIsRunning = useAuiState((state) => selectThreadIsRunning(state))
    const canCopy = Boolean(copyText)
    const hasMetadata = metadata ? buildMessageMetadataLabels(metadata).length > 0 : false
    const actionsLocked = historyActionPending
    const hasNavigation = align === 'start'
        && Boolean(onJumpToConversationStart || onJumpToTurnInput || onJumpToNextResponse)

    const shareButton = messageElementId ? (
        <ShareTurnButton
            messageElementId={messageElementId}
            fallbackText={copyText}
        />
    ) : null

    const historyButtons = !actionsLocked ? (
        <>
            {onBranch && !threadIsRunning ? (
                <MessageActionButton label={t('branch.title')} onClick={onBranch} className="w-auto gap-1 px-1">
                    <ForkIcon className="h-3.5 w-3.5" />
                    <span className="text-[10px]">{t('branch.options')}</span>
                </MessageActionButton>
            ) : null}
            {showRewind && onRewind && !threadIsRunning ? (
                <MessageActionButton
                    label={t('message.rewind')}
                    onClick={() => { void onRewind() }}
                >
                    <RewindIcon className="h-3.5 w-3.5" />
                </MessageActionButton>
            ) : null}
            {showFork && onFork && (!threadIsRunning || allowForkWhileRunning) ? (
                <MessageActionButton
                    label={t('message.fork')}
                    data-testid="message-fork"
onClick={() => { void onFork() }}
                >
                    <ForkIcon className="h-3.5 w-3.5" />
                </MessageActionButton>
            ) : null}
        </>
    ) : null

    const copyButton = canCopy ? (
        <MessageActionButton
            label={copied ? t('message.copied') : t('message.copy')}
            onClick={() => copy(copyText!)}
        >
            {copied ? <CheckIcon className="h-3.5 w-3.5 text-green-500" /> : <CopyIcon className="h-3.5 w-3.5" />}
        </MessageActionButton>
    ) : null

    return (
        <>
            <div
                className={cn(
                    'happy-message-actions mt-1 flex h-5 items-center gap-1',
                    align === 'end' ? 'justify-end' : 'justify-start'
                )}
            >
                {align === 'end' ? <DesktopTimestamp /> : null}
                {align === 'end' && hasMetadata && metadata ? <MessageInfoPopover metadata={metadata} /> : null}
                {align === 'end' ? shareButton : null}
                {align === 'end' ? historyButtons : null}
                {align === 'end' ? copyButton : null}
                {align === 'start' ? copyButton : null}
                {align === 'start' ? historyButtons : null}
                {align === 'start' ? shareButton : null}
                {align === 'start' && hasMetadata && metadata ? <MessageInfoPopover metadata={metadata} /> : null}
                {align === 'start' ? <DesktopTimestamp /> : null}
                {hasNavigation ? (
                    <div className="ml-auto flex h-5 items-center gap-1" data-testid="message-navigation">
                        {onJumpToConversationStart ? (
                            <NavigationButton
                                label={t('message.jumpToConversationStart')}
                                onClick={onJumpToConversationStart}
                            >
                                <DoubleChevronUpIcon className="h-3.5 w-3.5" />
                            </NavigationButton>
                        ) : null}
                        {onJumpToTurnInput ? (
                            <NavigationButton label={t('message.jumpToTurnInput')} onClick={onJumpToTurnInput}>
                                <ArrowUpIcon className="h-3.5 w-3.5" />
                            </NavigationButton>
                        ) : null}
                        {onJumpToNextResponse ? (
                            <NavigationButton label={t('message.jumpToNextResponse')} onClick={onJumpToNextResponse}>
                                <ArrowDownIcon className="h-3.5 w-3.5" />
                            </NavigationButton>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </>
    )
}

/**
 * Icon-only navigation button. Tracks its own pending state, so a jump that
 * pages in older history shows a spinner on this button only and the chat
 * context stays untouched (SOF-77).
 */
function NavigationButton(props: {
    label: string
    onClick: () => Promise<void> | void
    children: ReactNode
}) {
    const [pending, setPending] = useState(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => { mountedRef.current = false }
    }, [])
    const handleClick = () => {
        if (pending) return
        const result = props.onClick()
        if (!result) return
        setPending(true)
        void Promise.resolve(result)
            .catch(() => {})
            .finally(() => { if (mountedRef.current) setPending(false) })
    }
    return (
        <MessageActionButton
            label={props.label}
            aria-busy={pending || undefined}
            aria-disabled={pending || undefined}
            onClick={handleClick}
            className="aria-disabled:cursor-wait"
        >
            {pending ? <Spinner size="sm" label={null} className="h-3.5 w-3.5" /> : props.children}
        </MessageActionButton>
    )
}

function DesktopTimestamp() {
    return (
        <span className="happy-message-time inline-flex ml-1 items-center">
            <MessageTimestamp className="text-[10px] leading-none text-[var(--app-hint)]" />
        </span>
    )
}

function MessageInfoPopover({ metadata }: { metadata: Omit<MessageMetadataProps, 'className'> }) {
    const { t } = useTranslation()
    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <button
                    type="button"
                    title={t('message.info')}
                    aria-label={t('message.info')}
                    className="flex h-5 w-5 items-center justify-center rounded text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)]"
                >
                    <InfoIcon className="h-3.5 w-3.5" />
                </button>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    side="bottom"
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    className="z-50 rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 shadow-lg"
                >
                    <MessageMetadata {...metadata} />
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}
