import { useSessionFilesPanel } from '@/components/SessionFilesPanel'
import { BranchConversationDialog } from '@/components/BranchConversationDialog'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { PRESERVE_SESSION_SIDEBAR_SCROLL } from '@/lib/sessionNavigation'
import { AssistantRuntimeProvider, useAui, useAuiState } from '@assistant-ui/react'
import { DragDropZone } from '@/components/AssistantChat/DragDropZone'
import { ApiError, type ApiClient } from '@/api/client'
import { requestFailureMessage } from '@/lib/requestFailure'
import type {
    AgyModelSummary,
    AttachmentMetadata,
    ClaudeModelSummary,
    CodexCollaborationMode,
    CodexModelSummary,
    CopilotAgentMode,
    DecryptedMessage,
    PermissionMode,
    Session,
    PiModelSummary,
    SessionContentMatch,
    SlashCommand
} from '@/types/api'
import type { ChatBlock, NormalizedMessage } from '@/chat/types'
import type { SuggestionHandler, Suggestion } from '@/hooks/useActiveSuggestions'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { reduceChatBlocks } from '@/chat/reducer'
import { reconcileChatBlocks } from '@/chat/reconcile'
import { buildConversationOutline } from '@/chat/outline'
import { buildVisibleChatBlocks, isToolGroupBlock, type ToolGroupBlock, type VisibleChatBlock, visibleBlockRole } from '@/chat/toolGroups'
import { filterConciseChatBlocks } from '@/chat/conciseView'
import { getAssistantResponseGroups, hasUnambiguousResponseOwner, responseBlockKey, responseBlockIdentity, responseGroupIdentity } from '@/chat/responseGroups'
import { useUnseenBlockCount } from '@/hooks/useUnseenBlockCount'
import { useCodexExplorationCollapse } from '@/hooks/useCodexExplorationCollapse'
import { isQueuedForInvocation } from '@/lib/messages'
import { inactiveSessionBannerKey, inactiveSessionCanResume } from '@/lib/sessionResume'
import { useStopSession } from '@/hooks/useStopSession'
import { createSerialAsyncQueue } from '@/lib/serialAsyncQueue'
import { HappyComposer, type ComposerSendError } from '@/components/AssistantChat/HappyComposer'
import type { PendingSchedule } from '@/components/AssistantChat/ScheduleTimePicker'
import { resolvePendingSchedule } from '@/components/AssistantChat/ScheduleTimePicker'
import { HappyThread, scrollChatTargetIntoView } from '@/components/AssistantChat/HappyThread'
import { QueuedMessagesBar } from '@/components/AssistantChat/QueuedMessagesBar'
import { SessionTasksBar } from '@/components/AssistantChat/SessionTasksBar'
import { SessionTaskHistory } from '@/components/AssistantChat/SessionTaskHistory'
import { useSessionTasks } from '@/hooks/queries/useSessionTasks'
import { AsyncQuestionsPanel } from '@/components/AssistantChat/AsyncQuestionsPanel'
import { isAsyncRequestUserInput } from '@/components/ToolCard/requestUserInput'
import { getPendingRequestNavigationTarget } from '@/lib/pendingRequests'
import { ScratchlistDrawer } from '@/components/AssistantChat/ScratchlistPanel'
import { useChatShortcuts } from '@/hooks/useChatShortcuts'
import { DEFAULT_CHAT_SHORTCUTS, isChatShortcutEvent, isGlobalChatShortcutInScope, matchesChatShortcut } from '@/lib/chatShortcuts'
import { useHubScratchlist } from '@/lib/use-hub-scratchlist'
import { useComposerQuotes } from '@/lib/use-composer-quotes'
import { serializeQuotes, type Quote } from '@/lib/quotes'
import { useSessions } from '@/hooks/queries/useSessions'
import { getSessionTitle } from '@/lib/sessionTitle'
import { formatSessionMentionTooltip } from '@/lib/sessionReference'
import { classifySessionAttention, getSessionAttentionLabelKey } from '@/lib/sessionAttention'
import { getSessionLastSeenAt } from '@/lib/sessionLastSeen'
import { formatRelativeTime } from '@/lib/relativeTime'
import { ScratchlistMigrationBanner } from '@/components/AssistantChat/ScratchlistMigrationBanner'
import { assignThreadMessageIds, findLatestCompletedBoundaryId, useHappyRuntime } from '@/lib/assistant-runtime'
import { resolveAssistantForkPointsForCanonicalBlocks } from '@/lib/assistant-fork-points'
import { useStableForkPoints } from '@/lib/stable-entries'
import {
    getRestoredComposerSendIntent,
    resolveMessageDeliveryMode,
    type ComposerSendIntent,
} from '@/lib/messageDelivery'
import type { CreateSessionTaskRequest, MessageDeliveryMode } from '@hapi/protocol'
import { getFlavorLabel, getWorkingSince, hasActiveSteeringTurn } from '@hapi/protocol'
import { getClaudeDefaultEffortForModel, getClaudeEffortLevelsForModel, resolveClaudeEffortForModel } from '@hapi/protocol'
import { getClaudeCatalogOptions } from '@/components/AssistantChat/modelOptions'
import { createAttachmentAdapter } from '@/lib/attachmentAdapter'
import { rewindMessageWindow, type OlderLoadOutcome } from '@/lib/message-window-store'
import { ShareSeedConsumer } from '@/components/ShareSeedConsumer'
import {
    createScratchlistAttachmentAdapter,
    type ScratchlistAttachmentAdapter,
} from '@/lib/scratchlistAttachmentAdapter'
import {
    attachmentsNeedScratchlistMigration,
    finalizeMigratedScratchlistParkCleanup,
    prepareScratchlistParkAttachments,
    rehydrateScratchlistAttachmentsToComposer,
    stageScratchlistAttachmentsForComposeSend,
    type PendingParkAttachment,
    type ScratchlistParkResult,
} from '@/lib/scratchlistAttachmentFlow'
import type { ScratchlistEntry } from '@/lib/scratchlist'
import { isHubScratchlistAttachmentPath } from '@hapi/protocol'
import {
    type AttachmentDraftInput,
} from '@/lib/composer-attachment-drafts'
import { useTranslation } from '@/lib/use-translation'
import { useOptionalAddToast } from '@/lib/toast-context'
import { useSessionInputTranslation } from '@/hooks/useSessionInputTranslation'
import type { SendMessageAcceptance } from '@/hooks/mutations/useSendMessage'
import { handoffComposerDraft, transferComposerDraftThenNavigate } from '@/lib/composer-draft-transfer'
import { SessionHeader } from '@/components/SessionHeader'
import { TeamPanel } from '@/components/TeamPanel'
import { SessionStatusPanel } from '@/components/SessionStatusPanel'
import { buildSessionStatusData } from '@/chat/sessionStatus'
import { AgentOutputDialog, type AgentOutputTarget } from '@/components/AgentOutputDialog'
import { usePlatform } from '@/hooks/usePlatform'
import { getToolCardDisplayPresentation, useToolCardDisplayMode } from '@/hooks/useToolCardDisplayMode'
import { useConciseChatMode } from '@/hooks/useConciseChatMode'
import { useSessionActions } from '@/hooks/mutations/useSessionActions'
import { useClaudeModels } from '@/hooks/queries/useClaudeModels'
import { queryKeys } from '@/lib/query-keys'
import { SessionSearchPanel } from '@/components/SessionSearchPanel'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ForkPreviewDialog } from '@/components/AssistantChat/ForkPreviewDialog'
import { useForkFlow } from '@/hooks/useForkFlow'
import { isRemoteTerminalSupported } from '@/utils/terminalSupport'
import { lazyWithReload } from '@/lib/lazyWithReload'
import { LoadingState } from '@/components/LoadingState'

// The agent terminal (xterm) loads as its own chunk on first open (SOF-76).
// Until then it renders nothing; while the chunk loads, the visible terminal
// area shows a loading indicator.
const AgentTerminalView = lazyWithReload(() =>
    import('@/components/AgentTerminal/AgentTerminalView').then((m) => ({ default: m.AgentTerminalView }))
)

type SessionModelSelection = { provider: string; modelId: string } | string | null

/**
 * The effort to send along with a model change, or undefined to leave it.
 * Only a Claude catalog carries per-model effort levels, so other flavors
 * (whose catalog here is empty) never get one.
 */
export function resolveEffortForModelChange(args: {
    currentEffort: string | null
    model: SessionModelSelection
    claudeModels: readonly ClaudeModelSummary[]
}): { effort: string | null } | undefined {
    if (typeof args.model === 'object' && args.model !== null) {
        return undefined
    }
    const effort = resolveClaudeEffortForModel(args.currentEffort, args.model, args.claudeModels)
    return effort === args.currentEffort ? undefined : { effort }
}

/**
 * Returns whether a PendingSchedule should trigger an auto-clear timer.
 *
 * Only 'absolute' schedules expire (the chosen instant passes).
 * 'preset' schedules are relative to send time and have no fixed expiry.
 *
 * Used both by the auto-clear useEffect and by unit tests, so a future
 * variant of PendingSchedule only needs to update this single helper.
 */
export function shouldAutoClearPendingSchedule(pending: PendingSchedule | null): boolean {
    return pending !== null && pending.type === 'absolute'
}

/**
 * Match the scratchlist-mode binding. The default is Ctrl/Cmd + Shift + S.
 */
export function isScratchlistToggleHotkey(e: {
    metaKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    altKey: boolean
    key: string
}, shortcut: string | null = DEFAULT_CHAT_SHORTCUTS.scratchlist): boolean {
    return matchesChatShortcut(e, shortcut)
}

/**
 * True when the global scratchlist hotkey should be SKIPPED for the
 * given event target. Window-level shortcuts that fire regardless of
 * focus can quietly toggle modes "behind" modal dialogs (rename,
 * schedule picker, FUE callout) and that's the kind of UX bug the bot
 * caught on PR #798.
 *
 * Block targets:
 *   - any descendant of an open dialog (Radix UI's DialogContent renders
 *     role="dialog", as do FueCallout / ScheduleTimePicker / ImagePreview)
 *   - HTMLInputElement (single-line inputs)
 *   - HTMLSelectElement
 *   - contentEditable hosts outside the chat composer
 *
 * NOT blocked:
 *   - HTMLTextAreaElement (the composer textarea is the normal focus
 *     target when the operator presses the hotkey - blocking it would
 *     defeat the shortcut)
 *   - the document body / unfocused targets
 *
 * Pure / exported for unit tests.
 */
export function isScratchlistHotkeyBlockedTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    if (target.closest('[role="dialog"]') !== null) return true
    if (target instanceof HTMLInputElement) return true
    if (target instanceof HTMLSelectElement) return true
    if (target.closest('[data-composer-shortcut-input]')) return false
    // isContentEditable is the authoritative check in real browsers but
    // jsdom doesn't implement it; the attribute fallback covers both.
    if (target.isContentEditable === true) return true
    return target.getAttribute('contenteditable') === 'true'
}

/**
 * True when a global select-all shortcut (Ctrl/Cmd+A) should be left to
 * the browser default: focus is inside the rich composer
 * (contentEditable), a textarea (the fallback composer), a single-line
 * input/select, or a modal dialog. In every other case the app takes
 * over the shortcut because Chromium's SelectAll collapses to an empty
 * caret when the page contains a contenteditable (the rich composer)
 * but focus is outside it — plain Ctrl+A would select nothing and
 * Ctrl+C would copy nothing (see applyGlobalSelectAll).
 *
 * Deliberately differs from isScratchlistHotkeyBlockedTarget: textareas
 * are blocked here (textarea select-all works natively) while the
 * scratchlist hotkey must keep firing from the composer textarea.
 *
 * Pure / exported for unit tests.
 */
export function isSelectAllTargetBlocked(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    if (target.closest('[role="dialog"]') !== null) return true
    if (target instanceof HTMLInputElement) return true
    if (target instanceof HTMLTextAreaElement) return true
    if (target instanceof HTMLSelectElement) return true
    // isContentEditable is the authoritative check in real browsers but
    // jsdom doesn't implement it; the attribute fallback also covers
    // `plaintext-only` composers, which is what the rich composer uses
    // on modern Chromium.
    if (target.isContentEditable === true) return true
    const contenteditable = target.getAttribute('contenteditable')
    return contenteditable !== null && contenteditable !== 'false'
}

function findFilesPanelForSelectAll(target: EventTarget | null): HTMLElement | null {
    const panelOf = (node: Node | null | undefined): HTMLElement | null => {
        const element = node instanceof Element ? node : node?.parentElement
        return element?.closest<HTMLElement>('[data-session-files-panel]') ?? null
    }
    return panelOf(target instanceof Node ? target : null)
        ?? panelOf(window.getSelection()?.anchorNode)
}

/**
 * Chromium quirk: when a page contains a contenteditable element (the
 * rich composer), Ctrl/Cmd+A with focus OUTSIDE the editable collapses
 * to an empty caret instead of selecting the page — Ctrl+C then copies
 * nothing. Reproduced in headless and headed Chrome with both
 * `contenteditable="true"` and `"plaintext-only"`; the bare presence of
 * the editable root is what breaks SelectAll, while focus inside it
 * selects the composer text correctly.
 *
 * This takes over Ctrl/Cmd+A whenever focus is outside the composer
 * (see isSelectAllTargetBlocked) and selects the message thread
 * manually, so select-all + copy restores the expected
 * "select the conversation" behavior.
 *
 * Returns true when the keystroke was handled (preventDefault + range
 * selection). Pure / exported for unit tests and the Playwright fixture.
 */
export function applyGlobalSelectAll(e: KeyboardEvent): boolean {
    if (e.defaultPrevented || e.repeat) return false
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false
    if (e.key !== 'a' && e.key !== 'A') return false
    if (isSelectAllTargetBlocked(e.target)) return false
    // With the files panel open beside the chat, select the pane the user is
    // working in: clicking file text can leave focus on <body>, so the
    // current selection's anchor counts as well as the key target.
    const filesPanel = findFilesPanelForSelectAll(e.target)
    // The thread container is rendered by HappyThread; its class is the
    // stable handle between the page-level shortcut and the message DOM.
    const scope = filesPanel
        ? filesPanel.querySelector<HTMLElement>('[data-hapi-file-scroll]') ?? filesPanel
        : document.querySelector<HTMLElement>('.happy-thread-messages')
    if (!scope || !scope.textContent) return false
    e.preventDefault()
    const range = document.createRange()
    range.selectNodeContents(scope)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    return true
}

/**
 * Decide whether a submit should be routed to the per-session scratchlist
 * or to the regular chat send. Scratchlist entries support text and hub-
 * stored attachments; scheduled sends still fall through to chat.
 *
 * Chat-path chips attached before scratchlist mode are migrated in the
 * park-before-clear path (`prepareScratchlistParkAttachments`, #1226).
 * This predicate still rejects non-hub paths as a fail-closed backstop
 * for any leftover composer.send() route.
 *
 * Pure / exported so it can be unit tested without mounting SessionChat.
 */
export function shouldRouteToScratchlist(
    scratchlistMode: boolean,
    attachments: AttachmentMetadata[] | undefined,
    scheduledAt: number | null | undefined,
): boolean {
    if (!scratchlistMode) return false
    if (scheduledAt != null) return false
    // Only park when every attachment is already hub-resident. Composer
    // uploads made before scratchlist mode was enabled still have normal
    // CLI paths; the hub rejects those as scratchlist metadata.
    return (attachments ?? []).every((att) => isHubScratchlistAttachmentPath(att.path))
}

export function mergeStagedAttachmentsInOrder(
    attachments: readonly AttachmentMetadata[],
    staged: readonly AttachmentMetadata[],
): AttachmentMetadata[] {
    const stagedById = new Map(staged.map((attachment) => [attachment.id, attachment]))
    return attachments.map((attachment) => stagedById.get(attachment.id) ?? attachment)
}

function isUninvokedScheduledMessage(message: DecryptedMessage): boolean {
    return message.invokedAt == null && message.scheduledAt != null
}

/**
 * Watches for incoming `abort-restore` events (emitted by the PTY launcher
 * when the user aborts a running turn) and surfaces the aborted prompt text —
 * carried on the event itself — via the existing sendError path
 * (onAbortRestore prop). Acts only when no user message has been sent after the
 * abort-restore event, so we never replay a prompt the user already resubmitted.
 */
function AbortRestoreConsumer(props: {
    messages: NormalizedMessage[]
    onAbortRestore: (text: string) => void
}) {
    const lastHandledIdRef = useRef<string | null>(null)

    useEffect(() => {
        // Walk backwards: find an abort-restore event with no user message after it.
        // If a user message comes after the abort-restore, the restore was already
        // acted on — treat it as consumed regardless of page reload.
        let abortRestore: { id: string; text: string } | null = null
        for (let i = props.messages.length - 1; i >= 0; i--) {
            const msg = props.messages[i]
            if (!msg) continue
            if (msg.role === 'user') break  // user message after abort-restore → stale
            if (msg.role !== 'event') continue
            if (msg.content.type === 'abort-restore') {
                // The exact in-flight prompt rides on the event; no need to guess
                // it by scanning historical user turns.
                const text = typeof msg.content.text === 'string' ? msg.content.text : ''
                abortRestore = { id: msg.id, text }
                break
            }
        }
        if (!abortRestore) return
        if (lastHandledIdRef.current === abortRestore.id) return
        lastHandledIdRef.current = abortRestore.id

        // Surface it via the sendError path so HappyComposer restores it the
        // same way it handles a failed send.
        if (abortRestore.text.length > 0) {
            props.onAbortRestore(abortRestore.text)
        }
    }, [props.messages, props.onAbortRestore])

    return null
}

/**
 * Mounts the per-session scratchlist DRAWER (composer-controlled).
 *
 * The drawer renders only when the operator toggles into "scratchlist
 * mode" via the notepad icon in the composer toolbar. While in that mode:
 * - drawer (this component) is visible above the composer
 * - composer's send button repaints amber (handled in ComposerButtons)
 * - SessionChat's wrapped onSend routes adds into the scratchlist
 *
 * Entries state is owned by SessionChat's useScratchlist() so the
 * composer-toolbar counter and the drawer share one source of truth.
 */
export function ScratchlistDrawerHost(props: {
    sessionId: string
    api: ApiClient
    entries: ReturnType<typeof useHubScratchlist>['entries']
    onMove: ReturnType<typeof useHubScratchlist>['move']
    onDelete: ReturnType<typeof useHubScratchlist>['remove']
    onSend: (
        text: string,
        attachments?: AttachmentMetadata[],
        scheduledAt?: number | null,
        deliveryMode?: MessageDeliveryMode,
    ) => Promise<boolean | SendMessageAcceptance>
    onExitScratchlistMode: () => void
    disabled?: boolean
}) {
    const assistantApi = useAui()
    const handlePromoteToComposer = useCallback(async (entry: ScratchlistEntry) => {
        if (props.disabled) return
        assistantApi.composer().setText(entry.text)
        // Exit scratchlist mode before rehydrating attachments so addAttachment
        // uses the normal chat upload adapter (not the scratchlist hub adapter).
        flushSync(() => {
            props.onExitScratchlistMode()
        })
        if (entry.attachments && entry.attachments.length > 0) {
            await rehydrateScratchlistAttachmentsToComposer(
                props.api,
                props.sessionId,
                entry.attachments,
                assistantApi.composer()
            )
        }
    }, [assistantApi, props.api, props.disabled, props.onExitScratchlistMode, props.sessionId])
    const handlePromoteToQueue = useCallback(async (entry: ScratchlistEntry) => {
        if (props.disabled) return false
        let attachments: AttachmentMetadata[] | undefined
        if (entry.attachments && entry.attachments.length > 0) {
            attachments = await stageScratchlistAttachmentsForComposeSend(
                props.api,
                props.sessionId,
                entry.attachments
            )
        }
        // This action is explicitly labelled “Send to queue”. It must retain
        // that contract even when the Pi session is actively thinking.
        const accepted = await props.onSend(entry.text, attachments, undefined, 'queue')
        if (accepted) {
            props.onExitScratchlistMode()
        }
        return Boolean(accepted)
    }, [props.api, props.disabled, props.onSend, props.onExitScratchlistMode, props.sessionId])
    return (
        <ScratchlistDrawer
            entries={props.entries}
            sessionId={props.sessionId}
            api={props.api}
            onMove={props.onMove}
            onDelete={props.onDelete}
            onPromoteToComposer={handlePromoteToComposer}
            onPromoteToQueue={handlePromoteToQueue}
            disabled={props.disabled}
        />
    )
}

export function buildGoalStateMessages(
    messages: DecryptedMessage[]
): DecryptedMessage[] {
    return messages.filter((message) => !isUninvokedScheduledMessage(message))
}

/**
 * Keep the latest completed fork boundary available while reading history.
 * The history window can no longer contain the tail after older pages are
 * loaded, so recomputing a boundary from that window would either hide the
 * current Fork action or incorrectly mark an older message as current.
 * A live tail revision invalidates the remembered boundary until tail view
 * observes the authoritative current boundary again.
 */
type CompletedBoundaryMemory = {
    id: string | null
    tailRevision: number
    sessionId?: string
    canonicalBlocks?: readonly ChatBlock[]
    visibleBlocks?: readonly VisibleChatBlock[]
}

type BoundaryProjection = {
    sessionId: string
    canonicalBlocks: readonly ChatBlock[]
    visibleBlocks: readonly VisibleChatBlock[]
    isRunning: boolean
}

function renderedResponseGroups(blocks: readonly VisibleChatBlock[]): { id: string; keys: string[] }[] {
    const groups: { id: string; keys: string[] }[] = []
    let group: { id: string; keys: string[] } | null = null
    for (const { block, threadMessageId } of assignThreadMessageIds(blocks)) {
        if (visibleBlockRole(block) !== 'assistant') { group = null; continue }
        if (!group) { group = { id: threadMessageId, keys: [] }; groups.push(group) }
        group.keys.push(...(block.kind === 'tool-group' ? block.tools.map(responseBlockKey) : [responseBlockKey(block)]))
    }
    return groups
}

/**
 * SOF-33/SOF-57: the list summary follows turn starts over SSE; the detail
 * object only learns them from full payloads (the detail patch deliberately
 * ignores `activeTurnStartedAt`). Prefer the list value, fall back to detail.
 */
export function resolveActiveTurnStartedAt(
    summaries: readonly { id: string; activeTurnStartedAt?: number | null }[],
    session: { id: string; activeTurnStartedAt?: number | null }
): number | null {
    return summaries.find((summary) => summary.id === session.id)?.activeTurnStartedAt
        ?? session.activeTurnStartedAt
        ?? null
}

/**
 * SOF-82: start of the work the status line shows as running. A running turn
 * shows its own start; background work that outlived the turn shows the hub's
 * work stretch. Like the turn start, that one follows SSE in the list only.
 */
export function resolveWorkingSince(
    summaries: readonly { id: string; activeTurnStartedAt?: number | null; workStartedAt?: number | null }[],
    session: { id: string; thinking: boolean; activeTurnStartedAt?: number | null; workStartedAt?: number | null }
): number | null {
    const summary = summaries.find((item) => item.id === session.id)
    return getWorkingSince({
        thinking: session.thinking,
        activeTurnStartedAt: resolveActiveTurnStartedAt(summaries, session),
        workStartedAt: summary?.workStartedAt !== undefined ? summary.workStartedAt : session.workStartedAt
    })
}

export function resolveLatestCompletedBoundaryIdForView(
    viewMode: 'tail' | 'history',
    currentTailBoundaryId: string | null,
    rememberedTailBoundary: CompletedBoundaryMemory | null,
    currentTailRevision: number,
    projection?: BoundaryProjection
): string | null {
    if (viewMode === 'tail') return currentTailBoundaryId
    const memory = rememberedTailBoundary
    if (!memory || memory.tailRevision !== currentTailRevision) return null
    if (!projection) return memory.id
    if (projection.isRunning || memory.sessionId !== projection.sessionId
        || !memory.id || !memory.canonicalBlocks || !memory.visibleBlocks) return null

    // User boundaries retain their canonical identity through either projection.
    const rememberedUser = assignThreadMessageIds(memory.visibleBlocks).find(({ block, threadMessageId }) =>
        threadMessageId === memory.id && visibleBlockRole(block) === 'user')
    if (rememberedUser && rememberedUser.block.kind !== 'tool-group') {
        const identity = JSON.stringify(responseBlockIdentity(rememberedUser.block))
        const matches = assignThreadMessageIds(projection.visibleBlocks).filter(({ block }) =>
            block.kind !== 'tool-group' && visibleBlockRole(block) === 'user'
            && JSON.stringify(responseBlockIdentity(block)) === identity)
        return matches.length === 1 ? matches[0].threadMessageId : null
    }

    const rememberedCard = renderedResponseGroups(memory.visibleBlocks).find(group => group.id === memory.id)
    if (!rememberedCard) return null
    const originals = getAssistantResponseGroups(memory.canonicalBlocks).filter(group =>
        rememberedCard.keys.every(key => group.blocks.some(block => responseBlockKey(block) === key)))
    if (originals.length !== 1 || !hasUnambiguousResponseOwner(originals[0])) return null
    const signature = responseGroupIdentity(originals[0])
    const matches = getAssistantResponseGroups(projection.canonicalBlocks).filter(group =>
        hasUnambiguousResponseOwner(group) && responseGroupIdentity(group) === signature)
    if (matches.length !== 1) return null
    const keys = new Set(matches[0].blocks.map(responseBlockKey))
    if (keys.size !== matches[0].blocks.length || matches[0].blocks.some(block => !block.id.trim())) return null
    const cards = renderedResponseGroups(projection.visibleBlocks).filter(group => group.keys.every(key => keys.has(key)))
    // A hidden event can join distinct original groups into one card. Its extra
    // keys fail the subset check above; do not invent current ownership.
    return cards.length === 1 ? cards[0].id : null
}

function hasAbortableAgentRun(blocks: readonly ChatBlock[]): boolean {
    for (const block of blocks) {
        if (block.kind === 'tool-call') {
            if (
                block.tool.name === 'CodexAgent'
                && (block.tool.state === 'running' || block.tool.state === 'pending')
            ) {
                return true
            }
            if (hasAbortableAgentRun(block.children)) {
                return true
            }
        }
    }
    return false
}

type PendingRequestNavigation = {
    requestId: string
    version: number
    fromRoute: boolean
}

type PendingRequestTarget = {
    messageId: string
    version: number
    fromRoute: boolean
}

type SessionChatProps = {
    checkingSession?: boolean
    readThroughRevision?: number
    api: ApiClient
    titleSuggestionAvailable?: boolean
    session: Session
    cursorChatOnDisk?: boolean
    reopenDisabledReason?: string
    reopenHint?: string
    messages: DecryptedMessage[]
    messagesWarning: string | null
    hasMoreMessages: boolean
    hasMoreNewerMessages?: boolean
    isSyncingTail: boolean
    /** Cached re-entry: the authoritative latest-page fetch is still in flight. */
    isCatchingUpFromCache: boolean
    /** Cached re-entry of a hydrated tail window: first frame can render at the bottom before the sync settles. */
    cachedTailFirstFrame: boolean
    isLoadingMoreMessages: boolean
    isSending: boolean
    viewMode: 'tail' | 'history'
    messagesVersion: number
    historyVersion: number
    tailRevision: number
    onBack: () => void
    onRefresh: () => void | Promise<void>
    onLoadMore: (onBeforeApply?: (historyVersion: number) => boolean) => Promise<OlderLoadOutcome>
    onLoadNewer?: (resolvePreserveMessageId?: () => string | null) => Promise<boolean>
    onCancelLoadMore: () => void
    // Returns the accepted mutation's attempt id, or false when
    // pre-mutation guards (no-api / no-session / pending) rejected the call OR async
    // inactive-session resume failed. Composer state that should only be cleared on
    // actual send (pendingSchedule) must await this — see handleSend below.
    onSend: (
        text: string,
        attachments?: AttachmentMetadata[],
        scheduledAt?: number | null,
        deliveryMode?: MessageDeliveryMode,
    ) => Promise<SendMessageAcceptance | false>
    resolveSessionIdForUpload?: (sessionId: string) => Promise<string>
    onUploadSessionResolved?: (sessionId: string) => void
    onViewModeChange: (mode: 'tail' | 'history') => void
    onJumpToTail: () => void
    onRetryMessage?: (localId: string) => void
    autocompleteSuggestions?: SuggestionHandler
    autocompleteSkillNames?: readonly string[]
    availableSlashCommands?: readonly SlashCommand[]
    // The latest send the hub rejected (4xx/5xx/network).  When set, the
    // composer is asked to restore the typed text and surface an inline
    // error -- see HappyComposer.  Cleared by `onClearSendError` once the
    // user dismisses or starts editing.
    sendError?: ComposerSendError | null
    onClearSendError?: () => void
    onSuppressSendErrorRestore?: (id: number) => void
    initialOutlineOpen?: boolean
    onInitialOutlineConsumed?: () => void
    initialTargetMessageId?: string
    initialTargetMessageQuery?: string
    searchRequestId?: number
    initialPendingRequestId?: string
    onInitialPendingRequestConsumed?: () => void
    onLoadMessageContext?: (messageId: string) => Promise<boolean>
    onInitialTargetConsumed?: () => void
    onSearchTargetDismissed?: () => void
    // Called when an `abort-restore` event arrives and the composer is not empty,
    // so the caller can surface the aborted text via the existing sendError path.
    onAbortRestore?: (text: string) => void
}

/**
 * Public entry point. Thin wrapper around `SessionChatInner` keyed by
 * the session id so that ALL inner state - including the scratchlist
 * (entries + mode) and the assistant-ui runtime - resets atomically
 * when the operator navigates between sessions on the same route
 * (e.g. /sessions/A -> /sessions/B).
 *
 * Without the key, React reuses the same component instance, and
 * effects run AFTER the first paint of the new session. That window
 * briefly renders the new session with the previous session's
 * scratchlist entries / drawer-open state, which is the bot finding
 * on PR #798 (PRRT_kwDOQuQOSc6HHOsa). The keyed wrapper is the
 * canonical React pattern for "fully reset state on prop change"; it
 * supersedes the effect-based mode-reset that previously lived in
 * SessionChatInner.
 */
export function SessionChat(props: SessionChatProps) {
    return <SessionChatInner key={props.session.id} {...props} />
}

function SessionChatInner(props: SessionChatProps) {
    const { haptic } = usePlatform()
    const { t } = useTranslation()
    const { codexExplorationCollapsed } = useCodexExplorationCollapse()
    const navigate = useNavigate()
    const { toolCardDisplayMode } = useToolCardDisplayMode()
    const { conciseChatMode, setConciseChatMode } = useConciseChatMode()
    const { groupingMode: toolGroupingMode } = getToolCardDisplayPresentation(toolCardDisplayMode)
    const [historyActionPending, setHistoryActionPending] = useState(false)
    const [branchPoint, setBranchPoint] = useState<{ messageLocalId?: string; messageId?: string } | null>(null)
    const [rewindForkFallback, setRewindForkFallback] = useState<string | null>(null)
    const forkFlow = useForkFlow({
        session: props.session,
        api: props.api,
        onForked: (childSessionId) => {
            void navigate({
                to: '/sessions/$sessionId',
                params: { sessionId: childSessionId },
                ...PRESERVE_SESSION_SIDEBAR_SCROLL,
            })
        },
        onRewound: async (messageLocalId) => {
            // Apply the deterministic local part immediately so the removed
            // suffix cannot flash back while the authoritative refresh runs.
            rewindMessageWindow(props.session.id, messageLocalId)
            await props.onRefresh()
            // Force the same tail behavior as a successful send after the
            // refreshed message window has been committed.
            setForceScrollToken((token) => token + 1)
        },
        onRewindForkSafeFallback: (messageLocalId) => {
            setRewindForkFallback(messageLocalId)
        }
    })

    const onForkConversation = useCallback(async (messageLocalId?: string) => {
        forkFlow.openFork(messageLocalId)
    }, [forkFlow])

    const onRewindConversation = useCallback(async (messageLocalId: string) => {
        forkFlow.openRewind(messageLocalId)
    }, [forkFlow])

    const onRewindForkFallback = useCallback(() => {
        if (!rewindForkFallback) return
        const localId = rewindForkFallback
        setRewindForkFallback(null)
        forkFlow.openFork(localId)
    }, [forkFlow, rewindForkFallback])
    const sessionInactive = !props.session.active
    const inactiveCanResume = inactiveSessionCanResume(props.session, props.messages.length)
    const inactiveBanner = inactiveSessionBannerKey(props.session, Boolean(props.checkingSession), inactiveCanResume)
    const terminalSupported = isRemoteTerminalSupported(props.session.metadata)
    // Offer the agent terminal only for an ACTIVE PTY session: a 'remote'/SDK
    // session has no agent PTY, and an archived/inactive one has no live PTY (and
    // no buffer once the runner exits), so its terminal would just be an empty,
    // misleadingly "connected" view. Matches the composer terminal button, which
    // is likewise gated on `session.active`.
    const canViewAgentTerminal =
        props.session.metadata?.startingMode === 'pty' && props.session.active
    const normalizedCacheRef = useRef<Map<string, { source: DecryptedMessage; normalized: NormalizedMessage | null }>>(new Map())
    const focusComposerRef = useRef<(() => void) | null>(null)
    const blocksByIdRef = useRef<Map<string, ChatBlock>>(new Map())
    const visibleGroupsRef = useRef<ToolGroupBlock[]>([])
    const visibleGroupsModeRef = useRef(toolGroupingMode)
    const [rememberedTailBoundary, setRememberedTailBoundary] = useState<CompletedBoundaryMemory | null>(null)
    const [forceScrollToken, setForceScrollToken] = useState(0)
    const uploadDraftSnapshotRef = useRef<{ text: string; attachments: AttachmentDraftInput[] }>({
        text: '',
        attachments: [],
    })
    const [outlineOpen, setOutlineOpen] = useState(props.initialOutlineOpen ?? false)
    const [terminalVisible, setTerminalVisible] = useState(false)
    // Mount the terminal on first open only, then keep it mounted (hidden)
    // so toggling keeps scrollback and the PTY subscription.
    const [terminalMounted, setTerminalMounted] = useState(false)
    useEffect(() => {
        if (terminalVisible) setTerminalMounted(true)
    }, [terminalVisible])
    const pendingRequestSequenceRef = useRef(0)
    const [pendingRequestNavigation, setPendingRequestNavigation] = useState<PendingRequestNavigation | null>(() =>
        props.initialPendingRequestId
            ? { requestId: props.initialPendingRequestId, version: 1, fromRoute: true }
            : null
    )
    const [livePendingRequestId, setLivePendingRequestId] = useState<string | null>(props.initialPendingRequestId ?? null)
    const [pendingMessageTarget, setPendingMessageTarget] = useState<PendingRequestTarget | null>(null)
    const [pendingAsyncTarget, setPendingAsyncTarget] = useState<PendingRequestNavigation | null>(null)
    useEffect(() => {
        if (!props.initialOutlineOpen) {
            return
        }
        setOutlineOpen(true)
        props.onInitialOutlineConsumed?.()
    }, [props.initialOutlineOpen, props.onInitialOutlineConsumed])

    useEffect(() => {
        if (!props.initialPendingRequestId) return
        setLivePendingRequestId(props.initialPendingRequestId)
        pendingRequestSequenceRef.current += 1
        setPendingRequestNavigation({
            requestId: props.initialPendingRequestId,
            version: pendingRequestSequenceRef.current,
            fromRoute: true,
        })
    }, [props.initialPendingRequestId])

    const consumePendingRequestNavigation = useCallback((fromRoute: boolean) => {
        setPendingRequestNavigation(null)
        setPendingMessageTarget(null)
        setPendingAsyncTarget(null)
        if (fromRoute) props.onInitialPendingRequestConsumed?.()
    }, [props.onInitialPendingRequestConsumed])

    const locatePendingRequest = useCallback((requestId: string) => {
        setLivePendingRequestId(requestId)
        pendingRequestSequenceRef.current += 1
        setPendingRequestNavigation({
            requestId,
            version: pendingRequestSequenceRef.current,
            fromRoute: false,
        })
    }, [])

    const consumeMessagePendingRequestTarget = useCallback(() => {
        if (!pendingMessageTarget) return
        const fromRoute = pendingMessageTarget.fromRoute
        consumePendingRequestNavigation(fromRoute)
        if (fromRoute || props.initialTargetMessageId) {
            props.onInitialTargetConsumed?.()
            if (!fromRoute) props.onSearchTargetDismissed?.()
        }
    }, [
        consumePendingRequestNavigation,
        pendingMessageTarget,
        props.initialTargetMessageId,
        props.onInitialTargetConsumed,
        props.onSearchTargetDismissed,
    ])

    const dismissMessagePendingRequestTarget = useCallback(() => {
        if (pendingMessageTarget) consumePendingRequestNavigation(pendingMessageTarget.fromRoute)
        props.onSearchTargetDismissed?.()
    }, [consumePendingRequestNavigation, pendingMessageTarget, props.onSearchTargetDismissed])

    const consumeAsyncPendingRequestTarget = useCallback(() => {
        if (pendingAsyncTarget) consumePendingRequestNavigation(pendingAsyncTarget.fromRoute)
    }, [consumePendingRequestNavigation, pendingAsyncTarget])

    useEffect(() => {
        if (!pendingRequestNavigation) return
        const request = props.session.agentState?.requests?.[pendingRequestNavigation.requestId]
        if (!request) {
            setLivePendingRequestId(null)
            consumePendingRequestNavigation(pendingRequestNavigation.fromRoute)
            return
        }
        const target = getPendingRequestNavigationTarget(
            pendingRequestNavigation.requestId,
            request,
            isAsyncRequestUserInput(request.tool, request.arguments)
        )
        if (target.kind === 'async') {
            setPendingMessageTarget(null)
            setPendingAsyncTarget(pendingRequestNavigation)
            return
        }
        setPendingAsyncTarget(null)
        setPendingMessageTarget({
            messageId: target.messageId,
            version: pendingRequestNavigation.version,
            fromRoute: pendingRequestNavigation.fromRoute,
        })
    }, [consumePendingRequestNavigation, pendingRequestNavigation, props.session.agentState?.requests])
    useEffect(() => {
        if (livePendingRequestId && !props.session.agentState?.requests?.[livePendingRequestId]) {
            setLivePendingRequestId(null)
        }
    }, [livePendingRequestId, props.session.agentState?.requests])
    const [cursorSelectedBase, setCursorSelectedBase] = useState('auto')
    // Serialize Cursor setModel RPCs so drill-down default apply cannot finish
    // after a later explicit variant click and overwrite it.
    const enqueueCursorModelApply = useMemo(() => createSerialAsyncQueue(), [])
    const lastSyncedCursorModelRef = useRef<string | null | undefined>(undefined)
    const scratchlist = useHubScratchlist(props.session.id, props.api)
    // Repeat / queue tasks (SOF-65): bar above the composer, modes in the clock panel.
    const sessionTasks = useSessionTasks(props.api, props.session.id)
    const sessionTaskApi = props.api
    const sessionTaskSessionId = props.session.id
    const tasksQueryClient = useQueryClient()
    const composerSessionTasks = useMemo(() => sessionTasks.unsupported ? undefined : {
        onCreate: async (request: CreateSessionTaskRequest) => {
            await sessionTaskApi.createSessionTask(sessionTaskSessionId, request)
            await tasksQueryClient.invalidateQueries({ queryKey: queryKeys.sessionTasks(sessionTaskSessionId) })
        },
        renderHistory: () => <SessionTaskHistory api={sessionTaskApi} sessionId={sessionTaskSessionId} />
    }, [sessionTasks.unsupported, sessionTaskApi, sessionTaskSessionId, tasksQueryClient])
    // Quotes from selected message text (SOF-66). Read at send time from the
    // ref (same pattern as pendingScheduleRef), serialized in handleSend.
    const composerQuotes = useComposerQuotes(props.session.id)
    const quotesRef = useRef<readonly Quote[]>(composerQuotes.quotes)
    quotesRef.current = composerQuotes.quotes
    const [activeQuoteId, setActiveQuoteId] = useState<string | null>(null)
    const handleQuoteJump = useCallback((quote: Quote) => {
        // The source may have been paged out of the message window; then do nothing.
        const target = document.getElementById(quote.messageId)
        if (target) scrollChatTargetIntoView(target, { block: 'center', behavior: 'smooth' })
    }, [])
    const addQuote = composerQuotes.add
    const clearQuotes = composerQuotes.clear
    const handleQuoteAdd = useCallback((text: string, messageId: string) => {
        addQuote(text, messageId)
        // Quoting means "ask about this": move the caret to the composer.
        focusComposerRef.current?.()
    }, [addQuote])
    const queryClient = useQueryClient()
    const { sessions: allSessions } = useSessions(props.api)
    const turnStartedAt = resolveActiveTurnStartedAt(allSessions, props.session)
    const workingSince = resolveWorkingSince(allSessions, props.session)
    const resolveSessionMentionTooltip = useCallback((id: string, title: string) => {
        const hit = allSessions.find((s) => s.id === id) ?? null
        if (!hit) {
            return {
                model: formatSessionMentionTooltip(null, title, id),
                session: null,
            }
        }
        const attention = classifySessionAttention(hit, {
            selected: false,
            lastSeenAt: getSessionLastSeenAt(hit.id),
        })
        const attentionLabel = attention
            ? t(getSessionAttentionLabelKey(attention))
            : null
        return {
            model: formatSessionMentionTooltip(
                {
                    id: hit.id,
                    title: getSessionTitle(hit),
                    active: hit.active,
                    lifecycleState: hit.metadata?.lifecycleState ?? null,
                    path: hit.metadata?.path ?? null,
                    worktreePath: hit.metadata?.worktree?.worktreePath ?? null,
                    relativeTime: formatRelativeTime(hit.updatedAt, t),
                    thinking: hit.thinking,
                    attentionLabel,
                },
                title,
                id
            ),
            session: hit,
        }
    }, [allSessions, t])
    const [scratchlistMode, setScratchlistMode] = useState(false)
    const [isScratchlistParking, setIsScratchlistParking] = useState(false)
    // Mode resets across sessions implicitly: SessionChat is keyed by
    // session.id at the public-export boundary, so a session switch
    // remounts SessionChatInner from scratch and `scratchlistMode`
    // initializes to false again. (Previous effect-based reset was
    // racy on first paint - see public-export comment for context.)
    const handleScratchlistToggle = useCallback(() => {
        if (isScratchlistParking) return
        setScratchlistMode((m) => !m)
    }, [isScratchlistParking])
    const { scratchlist: scratchlistShortcut } = useChatShortcuts()
    // Keep the binding active when the drawer is closed and unmounted.
    useEffect(() => {
        const onKeyDown = (e: globalThis.KeyboardEvent) => {
            if (isScratchlistParking) return
            if (!isChatShortcutEvent(e) || !isScratchlistToggleHotkey(e, scratchlistShortcut)) return
            if (!isGlobalChatShortcutInScope(e)) return
            if (isScratchlistHotkeyBlockedTarget(e.target)) return
            e.preventDefault()
            setScratchlistMode((m) => !m)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [isScratchlistParking, scratchlistShortcut])
    /**
     * Global select-all takeover: see applyGlobalSelectAll. Bound at
     * window scope because the broken case is focus on the page body /
     * message thread, which never routes keydown through the composer or
     * the thread viewport.
     */
    useEffect(() => {
        window.addEventListener('keydown', applyGlobalSelectAll)
        return () => window.removeEventListener('keydown', applyGlobalSelectAll)
    }, [])
    /**
     * onSend wrapper: when scratchlist mode is on AND the submission is
     * not scheduled, route to scratchlist (text and/or hub attachments).
     *
     * The composer (HappyComposer) uses the boolean return value to
     * decide whether to clear text/attachments/schedule, so we resolve
     * true on a successful add - the operator's text gets cleared and
     * they can keep adding entries while sticky-mode is on. If add()
     * returns false (empty after trim, at-cap), we resolve false so
     * the composer keeps its text and the operator can fix it.
     *
     * Chat-path chips attached before scratchlist mode are migrated in
     * the scratchlist attachment adapter's send() (#1226). If any
     * non-hub path still reaches this wrapper, fail closed — never park
     * text-only and clear chips.
     */
    // Stable handle so HappyComposer can release parked chips without
    // deleting hub blobs when clearAttachments() calls adapter.remove().
    const scratchlistAdapterRef = useRef<ScratchlistAttachmentAdapter | null>(null)

    /**
     * Park from a live composer snapshot *before* assistant-ui's
     * `composer.send()` empties text/chips. Returning false leaves the
     * composer intact for retry (at-cap / hub error).
     */
    const onParkScratchlist = useCallback(
        async (
            text: string,
            pending: readonly PendingParkAttachment[],
        ): Promise<ScratchlistParkResult> => {
            let prepared
            try {
                prepared = await prepareScratchlistParkAttachments(
                    props.api,
                    props.session.id,
                    pending,
                )
            } catch {
                return false
            }
            let aborted = false
            const abort = async () => {
                if (aborted) return
                aborted = true
                await finalizeMigratedScratchlistParkCleanup(
                    props.api,
                    props.session.id,
                    prepared,
                    false,
                )
            }
            return {
                abort,
                commit: async () => {
                    const accepted = await scratchlist.add(text, prepared)
                    if (!accepted) {
                        await abort()
                        return false
                    }
                    return true
                },
                beforeClear: async () => {
                    await finalizeMigratedScratchlistParkCleanup(
                        props.api,
                        props.session.id,
                        prepared,
                        true,
                    )
                    scratchlistAdapterRef.current?.releaseWithoutDelete(
                        pending.map((chip) => chip.id),
                    )
                },
            }
        },
        [props.api, props.session.id, scratchlist],
    )

    const onSendForComposer = useCallback(
        async (
            text: string,
            attachments?: AttachmentMetadata[],
            scheduledAt?: number | null,
            deliveryMode?: MessageDeliveryMode,
        ): Promise<{ attemptId: string | null } | false> => {
            if (
                scratchlistMode
                && scheduledAt == null
                && attachmentsNeedScratchlistMigration(attachments)
            ) {
                return false
            }
            if (shouldRouteToScratchlist(scratchlistMode, attachments, scheduledAt)) {
                // Legacy path if something still calls composer.send() while
                // scratchlist mode is on. Prefer onParkScratchlist (clears
                // only after accept).
                const accepted = await scratchlist.add(text, attachments)
                await finalizeMigratedScratchlistParkCleanup(
                    props.api,
                    props.session.id,
                    attachments,
                    accepted,
                )
                return accepted ? { attemptId: null } : false
            }
            // If the user uploaded while scratchlist mode was on, then toggled
            // it off before send, pending items still carry hub paths. Stage
            // those through the normal CLI upload dir before chat send.
            const list = attachments ?? []
            const hubItems = list.filter((att) => isHubScratchlistAttachmentPath(att.path))
            if (hubItems.length > 0) {
                const staged = await stageScratchlistAttachmentsForComposeSend(
                    props.api,
                    props.session.id,
                    hubItems,
                )
                const ordered = mergeStagedAttachmentsInOrder(list, staged)
                const accepted = await props.onSend(
                    text,
                    ordered,
                    scheduledAt,
                    deliveryMode,
                )
                if (accepted) {
                    // Hub blobs were copied into the normal upload dir; drop the
                    // scratchlist copies so they stop counting against the session cap.
                    await Promise.allSettled(
                        hubItems.map((att) => props.api.deleteScratchlistAttachment(props.session.id, att.id))
                    )
                }
                return accepted
            }
            if (!scratchlistMode && scheduledAt == null && !attachments?.length
                && props.session.metadata?.capabilities?.concurrentClients && /^\/(clear|new)\s*$/.test(text.trim())) {
                const result = await props.api.clearConversation(props.session.id)
                await navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId }, ...PRESERVE_SESSION_SIDEBAR_SCROLL })
                return { attemptId: null }
            }
            return props.onSend(text, attachments, scheduledAt, deliveryMode)
        },
        [props.onSend, props.api, props.session.id, props.session.metadata?.capabilities?.concurrentClients, navigate, scratchlist, scratchlistMode],
    )
    const agentFlavor = props.session.metadata?.flavor ?? null
    const controlledByUser = props.session.agentState?.controlledByUser === true && !props.session.metadata?.capabilities?.concurrentClients
    const sessionMachineId = props.session.metadata?.machineId ?? null
    const addToast = useOptionalAddToast()
    const inputTranslation = useSessionInputTranslation(props.api, props.session)
    const inputTranslationToggle = inputTranslation.toggle
    const handleToggleInputTranslation = useCallback(() => {
        void inputTranslationToggle().catch((error: unknown) => {
            addToast?.({
                title: t('dialog.error.default'),
                body: error instanceof Error ? error.message : t('dialog.error.default'),
                sessionId: props.session.id,
                url: `/sessions/${props.session.id}`
            })
        })
    }, [addToast, inputTranslationToggle, props.session.id, t])
    // A locally driven Claude passes model and effort only at spawn and never
    // forwards a later switch (the hub answers 409), so the pickers are hidden
    // rather than offering a change the runner drops. Inactive sessions keep
    // them unchanged (as upstream does).
    const localConfigLocked = props.session.active && controlledByUser
    const claudeModelsState = useClaudeModels({
        api: props.api,
        machineId: sessionMachineId,
        enabled: agentFlavor === 'claude' && props.session.active && !controlledByUser && Boolean(sessionMachineId)
    })
    // Until the catalog arrives (or on a runner without discovery) this stays
    // undefined and the composer keeps its built-in Claude presets.
    const claudeModelOptions = useMemo(() => (
        agentFlavor === 'claude' && claudeModelsState.availableModels.length > 0
            ? getClaudeCatalogOptions(claudeModelsState.availableModels, t('misc.otherModels'))
            : undefined
    ), [agentFlavor, claudeModelsState.availableModels, t])
    // Levels the current Claude model accepts; undefined when unknown (no
    // catalog, or a model it does not list), which keeps every level.
    const claudeEffortOptions = useMemo(() => (
        getClaudeEffortLevelsForModel(props.session.model ?? null, claudeModelsState.availableModels)
            ?.map((level) => ({ value: level }))
    ), [props.session.model, claudeModelsState.availableModels])
    const claudeDefaultEffort = getClaudeDefaultEffortForModel(props.session.model ?? null, claudeModelsState.availableModels)
    const {
        switchSession,
        setPermissionMode,
        setModel,
        setEffort
    } = useSessionActions(
        props.api,
        props.session.id,
        agentFlavor
    )

    // Track session id to clear caches when it changes
    const prevSessionIdRef = useRef<string | null>(null)

    useEffect(() => {
        normalizedCacheRef.current.clear()
        blocksByIdRef.current.clear()
        visibleGroupsRef.current = []
        setOutlineOpen(false)
    }, [props.session.id])

    // Exclude user messages that haven't been invoked yet — those appear in the
    // QueuedMessagesBar above the composer, not in the thread timeline. The
    // `isQueuedForInvocation` predicate is shared with the window store and the
    // floating bar so the three views never disagree about queued state.
    const visibleMessages = useMemo(
        () => props.messages.filter((m) => !isQueuedForInvocation(m)),
        [props.messages]
    )

    const normalizedMessages: NormalizedMessage[] = useMemo(() => {
        // Clear caches immediately when session changes (before useEffect runs)
        if (prevSessionIdRef.current !== null && prevSessionIdRef.current !== props.session.id) {
            normalizedCacheRef.current.clear()
            blocksByIdRef.current.clear()
            visibleGroupsRef.current = []
        }
        prevSessionIdRef.current = props.session.id

        const cache = normalizedCacheRef.current
        const normalized: NormalizedMessage[] = []
        const seen = new Set<string>()
        for (const message of visibleMessages) {
            if (seen.has(message.id)) {
                continue
            }
            seen.add(message.id)
            const cached = cache.get(message.id)
            if (cached && cached.source === message) {
                if (cached.normalized) normalized.push(cached.normalized)
                continue
            }
            const next = normalizeDecryptedMessage(message)
            cache.set(message.id, { source: message, normalized: next })
            if (next) normalized.push(next)
        }
        for (const id of cache.keys()) {
            if (!seen.has(id)) {
                cache.delete(id)
            }
        }
        return normalized
    }, [visibleMessages])

    const goalStateSourceMessages = useMemo(
        () => buildGoalStateMessages(props.messages),
        [props.messages]
    )

    const normalizedGoalStateMessages: NormalizedMessage[] = useMemo(() => {
        const normalized: NormalizedMessage[] = []
        for (const message of goalStateSourceMessages) {
            const next = normalizeDecryptedMessage(message)
            if (next) normalized.push(next)
        }
        return normalized
    }, [goalStateSourceMessages])

    const reduced = useMemo(
        () => reduceChatBlocks(normalizedMessages, props.session.agentState, {
            goalStateMessages: normalizedGoalStateMessages,
            pendingRequestTargetId: livePendingRequestId ?? undefined
        }),
        [normalizedMessages, normalizedGoalStateMessages, props.session.agentState, livePendingRequestId]
    )
    const reconciled = useMemo(
        () => reconcileChatBlocks(reduced.blocks, blocksByIdRef.current),
        [reduced.blocks]
    )
    const sessionStatus = useMemo(
        () => buildSessionStatusData({
            goal: reduced.latestGoal,
            tasks: props.session.todos,
            blocks: reconciled.blocks,
            backgroundTasks: props.session.backgroundTasks
        }),
        [
            reduced.latestGoal,
            props.session.todos,
            props.session.backgroundTasks,
            reconciled.blocks
        ]
    )
    const [agentOutput, setAgentOutput] = useState<AgentOutputTarget | null>(null)
    const closeAgentOutput = useCallback(() => setAgentOutput(null), [])
    const agentOutputRunning = agentOutput !== null && (
        (sessionStatus?.terminals.some((task) => task.agentCallId === agentOutput.callId) ?? false)
        || (sessionStatus?.subagents.some((agent) => agent.id === agentOutput.callId && agent.state !== 'error') ?? false)
    )
    const hasRunningChildAgent = useMemo(
        () => hasAbortableAgentRun(reduced.blocks),
        [reduced.blocks]
    )

    useEffect(() => {
        blocksByIdRef.current = reconciled.byId
    }, [reconciled.byId])

    // A search jump can target any message, so show the full thread while a
    // search target is active and restore the concise view once dismissed.
    const conciseViewActive = conciseChatMode
        && !pendingMessageTarget
        && !(props.initialTargetMessageId && props.initialTargetMessageQuery)
    const threadBlocks = useMemo(
        () => conciseViewActive ? filterConciseChatBlocks(reconciled.blocks) : reconciled.blocks,
        [conciseViewActive, reconciled.blocks]
    )

    const visibleBlocks = useMemo(
        () => buildVisibleChatBlocks(threadBlocks, {
            hasMoreMessages: props.hasMoreMessages,
            previousGroups: visibleGroupsRef.current,
            previousGroupingMode: visibleGroupsModeRef.current,
            groupingMode: toolGroupingMode,
            codexExplorationCollapsed
        }),
        [threadBlocks, props.hasMoreMessages, toolGroupingMode, codexExplorationCollapsed]
    )

    // Fork-current must compare against assistant-ui message ids (`kind:id`),
    // not raw hub message ids — MessageActions receive the rendered card id,
    // and adjacent assistant blocks join under the first block's id.
    //
    // Calculate the boundary from the tail window, then remember it while the
    // operator reads history. Otherwise changing viewMode to `history` hides
    // a valid current Fork action, and loading older pages can make the last
    // visible historical message look like the current fork boundary.
    const currentTailBoundaryId = useMemo(() => {
        if (props.viewMode !== 'tail') return null
        // SOF-57: use the list value; the cached detail keeps a stale turn
        // start when a queued message starts the turn over SSE.
        return findLatestCompletedBoundaryId(
            visibleBlocks,
            props.session.thinking,
            turnStartedAt
        )
    }, [props.viewMode, turnStartedAt, props.session.thinking, visibleBlocks])

    useEffect(() => {
        if (props.viewMode !== 'tail') return
        setRememberedTailBoundary((previous) => (
            previous?.id === currentTailBoundaryId && previous.tailRevision === props.tailRevision
                && previous.sessionId === props.session.id && previous.canonicalBlocks === reconciled.blocks
                && previous.visibleBlocks === visibleBlocks
                ? previous
                : { id: currentTailBoundaryId, tailRevision: props.tailRevision, sessionId: props.session.id,
                    canonicalBlocks: reconciled.blocks, visibleBlocks }
        ))
    }, [currentTailBoundaryId, props.tailRevision, props.viewMode, props.session.id, reconciled.blocks, visibleBlocks])

    const latestCompletedBoundaryId = resolveLatestCompletedBoundaryIdForView(
        props.viewMode,
        currentTailBoundaryId,
        rememberedTailBoundary,
        props.tailRevision,
        { sessionId: props.session.id, canonicalBlocks: reconciled.blocks, visibleBlocks,
            isRunning: props.session.thinking }
    )

    const computedForkPoints = useMemo(
        // Resolve against the canonical thread: concise filtering hides
        // compact-summary/system/CLI boundaries and would bridge an
        // assistant fork point across them.
        () => resolveAssistantForkPointsForCanonicalBlocks(reconciled.blocks, {
            hasMoreMessages: props.hasMoreMessages,
            previousGroups: visibleGroupsRef.current,
            previousGroupingMode: visibleGroupsModeRef.current,
            groupingMode: toolGroupingMode,
            codexExplorationCollapsed
        }, props.session.metadata?.conversationHistoryPoints),
        [reconciled.blocks, props.hasMoreMessages, toolGroupingMode, codexExplorationCollapsed,
            props.session.metadata?.conversationHistoryPoints]
    )
    // Keep the Map instance while its entries are unchanged so the chat
    // context (read by every row) stays stable across live updates (SOF-77).
    const assistantForkPoints = useStableForkPoints(computedForkPoints)
    const handleContinuePlan = useCallback(() => {
        focusComposerRef.current?.()
    }, [])
    const handleBranchConversation = useCallback((messageLocalId?: string, messageId?: string) => {
        setBranchPoint({ messageLocalId, messageId })
    }, [])
    const canBranchConversation = Boolean(props.session.metadata?.machineId)
        && (!props.session.active || !controlledByUser)
        && ['claude', 'codex'].includes(props.session.metadata?.flavor ?? 'claude')
    const isLatestCompletedBoundary = useCallback((messageId: string) => {
        return latestCompletedBoundaryId === messageId
    }, [latestCompletedBoundaryId])

    useEffect(() => {
        visibleGroupsModeRef.current = toolGroupingMode
        visibleGroupsRef.current = visibleBlocks.filter(isToolGroupBlock)
    }, [toolGroupingMode, visibleBlocks])

    // "N new messages" counts rendered blocks, not raw messages: a subagent run
    // is dozens of sidechain messages but a single Task card, and a tool_use +
    // tool_result pair is one card.
    const unseenCount = useUnseenBlockCount(props.viewMode, visibleBlocks)

    const outlineItems = useMemo(
        () => buildConversationOutline(reconciled.blocks),
        [reconciled.blocks]
    )

    /**
     * Says of a setting that the hub did not confirm its change: the hub's reason when it gave one, and
     * otherwise what the page says of a request it stopped waiting for or that could not be sent — with a
     * way to ask again. The session is asked for as well: a change whose answer was lost may have been made,
     * and the picker is to show the model and the effort the session has.
     */
    const reportChangeNotConfirmed = useCallback((error: unknown, tryAgain: () => Promise<unknown>) => {
        // The hub's own sentence when it gave one. When it gave nothing to read (an error page a proxy
        // put in the way), the page's sentence with the status: a bare "operation failed" says too little.
        const fallback = t('dialog.error.default')
        const sentence = requestFailureMessage(error, fallback, t)
        const body = error instanceof ApiError && sentence === fallback
            ? `${fallback} (HTTP ${error.status})`
            : sentence
        addToast?.({
            title: t('session.configChange.unconfirmed'),
            body,
            action: {
                label: t('button.retry'),
                onClick: () => {
                    void tryAgain().catch((againError: unknown) => reportChangeNotConfirmed(againError, tryAgain))
                },
            },
            sessionId: props.session.id,
            url: `/sessions/${props.session.id}`,
        })
        props.onRefresh()
    }, [addToast, props.onRefresh, props.session.id, t])

    // Permission mode change handler
    const handlePermissionModeChange = useCallback(async (mode: PermissionMode) => {
        try {
            await setPermissionMode(mode)
            haptic.notification('success')
            props.onRefresh()
        } catch (e) {
            haptic.notification('error')
            console.error('Failed to set permission mode:', e)
            reportChangeNotConfirmed(e, () => setPermissionMode(mode).then(() => props.onRefresh()))
        }
    }, [setPermissionMode, props.onRefresh, haptic, reportChangeNotConfirmed])

    // Model mode change handler
    const handleModelChange = useCallback(async (model: SessionModelSelection) => {
        // Sent in the same request so the session never runs the new model
        // with an effort it does not offer.
        const effortChange = resolveEffortForModelChange({
            currentEffort: props.session.effort ?? null,
            model,
            claudeModels: claudeModelsState.availableModels
        })
        const apply = () => setModel(model, effortChange).then(() => props.onRefresh())
        try {
            await setModel(model, effortChange)
            haptic.notification('success')
            props.onRefresh()
        } catch (e) {
            haptic.notification('error')
            console.error('Failed to set model:', e)
            reportChangeNotConfirmed(e, apply)
        }
    }, [
        claudeModelsState.availableModels,
        props.session.effort,
        setModel,
        props.onRefresh,
        haptic,
        reportChangeNotConfirmed
    ])

    const handleEffortChange = useCallback(async (effort: string | null) => {
        try {
            await setEffort(effort)
            haptic.notification('success')
            props.onRefresh()
        } catch (e) {
            haptic.notification('error')
            console.error('Failed to set effort:', e)
            reportChangeNotConfirmed(e, () => setEffort(effort).then(() => props.onRefresh()))
        }
    }, [setEffort, props.onRefresh, haptic, reportChangeNotConfirmed])

    // SOF-60: the stop is run from useStopSession; the notice is up at once and
    // what the hub says of the session decides when it is over. The process
    // may only be ended for a session that its next message can resume.
    const stopSession = useStopSession({
        api: props.api,
        sessionId: props.session.id,
        running: props.session.thinking || hasRunningChildAgent,
        canKill: inactiveSessionCanResume({ ...props.session, active: false }, props.messages.length),
        onAborted: () => props.onRefresh(),
    })
    const startStop = stopSession.stop
    const handleAbort = useCallback(async () => {
        startStop()
    }, [startStop])

    // Stop one background task; the hub then gets a new task snapshot (SOF-49).
    const handleStopBackgroundTask = useCallback(async (taskId: string) => {
        try {
            await props.api.stopBackgroundTask(props.session.id, taskId)
        } catch (e) {
            throw new Error(requestFailureMessage(e, t('dialog.error.default'), t))
        }
    }, [props.api, props.session.id, t])

    // Switch to remote handler
    const handleSwitchToRemote = useCallback(async () => {
        await switchSession()
        props.onRefresh()
    }, [switchSession, props.onRefresh])

    const filesPanel = useSessionFilesPanel()
    const filesPanelOpen = filesPanel?.open ?? false
    const closeFilesPanel = filesPanel?.close
    const handleToggleFiles = useCallback(() => {
        if (filesPanelOpen && closeFilesPanel) {
            closeFilesPanel()
            return
        }
        navigate({
            to: '/sessions/$sessionId/files',
            params: { sessionId: props.session.id },
            ...PRESERVE_SESSION_SIDEBAR_SCROLL,
        })
    }, [closeFilesPanel, filesPanelOpen, navigate, props.session.id])

    const handleToggleOutline = useCallback(() => {
        setOutlineOpen((open) => !open)
    }, [])

    // In-session full-text search (SOF-68). A picked match reuses the
    // route-level message target (same path as a sidebar content-search hit):
    // HappyThread pages in older history until the message renders, scrolls
    // to it, highlights the phrase and offers prev/next for the same query.
    const [searchOpen, setSearchOpen] = useState(false)
    const [searchFocusRequest, setSearchFocusRequest] = useState(0)
    const handleToggleSearch = useCallback(() => {
        setSearchOpen((open) => !open)
        setSearchFocusRequest((request) => request + 1)
    }, [])
    const closeSearch = useCallback(() => setSearchOpen(false), [])
    const searchTextRef = useRef('')
    const handleSearchTextChange = useCallback((text: string) => {
        searchTextRef.current = text
    }, [])
    const handleSearchSelect = useCallback((match: SessionContentMatch, query: string) => {
        setSearchOpen(false)
        if (filesPanelOpen && closeFilesPanel) closeFilesPanel()
        // The prev/next bar caches matches per query; this pick may follow
        // live changes (new output, rewinds), so let it load fresh.
        void queryClient.invalidateQueries({
            queryKey: queryKeys.sessionContentSearch(props.session.id, query),
            exact: true,
        })
        void navigate({
            to: '/sessions/$sessionId',
            params: { sessionId: props.session.id },
            search: (previous: { sidebar?: 'hidden' }) => ({
                ...(previous.sidebar === 'hidden' ? { sidebar: 'hidden' as const } : {}),
                messageId: match.messageId,
                messageQuery: query,
            }),
            replace: true,
            ...PRESERVE_SESSION_SIDEBAR_SCROLL,
        })
    }, [closeFilesPanel, filesPanelOpen, navigate, props.session.id, queryClient])
    const { search: searchShortcut } = useChatShortcuts()
    useEffect(() => {
        const onKeyDown = (e: globalThis.KeyboardEvent) => {
            if (!isChatShortcutEvent(e) || !matchesChatShortcut(e, searchShortcut)) return
            if (!isGlobalChatShortcutInScope(e)) return
            const inSearchPanel = e.target instanceof Element
                && e.target.closest('[data-testid="session-search-panel"]') !== null
            if (!inSearchPanel && isScratchlistHotkeyBlockedTarget(e.target)) return
            e.preventDefault()
            setSearchOpen(true)
            setSearchFocusRequest((request) => request + 1)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [searchShortcut])

    const handleViewTerminal = useCallback(() => {
        navigate({
            to: '/sessions/$sessionId/terminal',
            params: { sessionId: props.session.id },
            ...PRESERVE_SESSION_SIDEBAR_SCROLL,
        })
    }, [navigate, props.session.id])

    // Scheduled message state — lifted here so useHappyRuntime can read the ref.
    //
    // pendingSchedule holds what the user selected (preset or absolute ms).
    // The ref is read at send time; resolvePendingSchedule converts it to an
    // absolute epoch-ms using Date.now() at that moment (send-time base for presets).
    const [pendingSchedule, setPendingSchedule] = useState<PendingSchedule | null>(null)
    const [pendingScheduleRevision, setPendingScheduleRevision] = useState(0)
    const updatePendingSchedule = useCallback((next: PendingSchedule | null) => {
        setPendingSchedule(next)
        setPendingScheduleRevision((revision) => revision + 1)
    }, [])
    const pendingScheduleRef = useRef<PendingSchedule | null>(null)
    // Keep render ref in sync so onNew can snapshot at send time
    pendingScheduleRef.current = pendingSchedule
    // The single, shared intent ref travels HappyComposer -> useHappyRuntime
    // -> handleSend. The runtime consumes and resets it in the same submit
    // turn, so explicit or retry-safe queue intents never stick to later
    // ordinary sends.
    const pendingSendIntentRef = useRef<ComposerSendIntent>('default')
    const attachmentOrderRef = useRef<string[]>([])
    const restoredSendErrorIdRef = useRef<number | null>(null)

    useEffect(() => {
        const error = props.sendError
        if (!error) {
            restoredSendErrorIdRef.current = null
            return
        }
        if (restoredSendErrorIdRef.current === error.id) return
        // A retry cannot carry the original Pi streaming generation. Preserve
        // queue, but deliberately downgrade a failed turn-scoped steer to the
        // HAPI queue so a later active turn is never steered by stale text.
        pendingSendIntentRef.current = getRestoredComposerSendIntent(error.deliveryMode)
        restoredSendErrorIdRef.current = error.id
    }, [props.sendError])

    const handleClearSendError = useCallback(() => {
        pendingSendIntentRef.current = 'default'
        props.onClearSendError?.()
    }, [props.onClearSendError])

    // Auto-clear absolute-type pendingSchedule when the chosen time expires so
    // the composer clock button doesn't stay active past the scheduled instant.
    // Preset-type schedules are relative so they don't expire until send — the
    // shouldAutoClearPendingSchedule predicate is the single source of truth so
    // adding a new PendingSchedule variant only needs to update that helper.
    useEffect(() => {
        if (!shouldAutoClearPendingSchedule(pendingSchedule)) return
        // Narrowed to 'absolute' by the predicate above.
        const ms = (pendingSchedule as Extract<PendingSchedule, { type: 'absolute' }>).ms
        const remaining = ms - Date.now()
        if (remaining <= 0) {
            updatePendingSchedule(null)
            return
        }
        const timer = setTimeout(() => updatePendingSchedule(null), remaining)
        return () => clearTimeout(timer)
    }, [pendingSchedule, updatePendingSchedule])

    const handleSend = useCallback(async (
        text: string,
        attachments?: AttachmentMetadata[],
        scheduledAt?: number | null,
        intent: ComposerSendIntent = 'default',
    ) => {
        // Route through the scratchlist-aware wrapper. When scratchlistMode
        // is on AND the payload is pure text, this turns into
        // addScratchlistEntry; otherwise it goes to props.onSend (the chat
        // send path). The wrapper resolves true on success either way so
        // the composer-clear is shared, but the schedule-clear / scroll
        // dance below must gate on the actual route taken (not just
        // scratchlistMode), or a scheduled chat send made while the
        // scratchlist toggle is on will leave pendingSchedule sticky and
        // the next normal send would reuse the same schedule. (Per
        // upstream review on PR #798: [Major] "Clear accepted scheduled
        // chat sends after scratchlist fallback".)
        const routedToScratchlist = shouldRouteToScratchlist(scratchlistMode, attachments, scheduledAt)
        const deliveryMode = resolveMessageDeliveryMode({
            agentFlavor,
            // Do not use assistant-ui's broader `isRunning` here: a
            // child-agent run is not the Pi main session's steer target.
            isSessionThinking: props.session.thinking,
            intent,
            scheduledAt,
            routesToScratchlist: routedToScratchlist,
        })
        // Quotes are serialized at send time (SOF-66), so a second quote can
        // still number the first one retroactively. Every send entry point of
        // the composer ends up here. A slash command (`/clear`, `/compact`)
        // must stay a command, so it goes out unchanged and the chips stay
        // for the next message.
        const quotes = text.trimStart().startsWith('/') ? [] : quotesRef.current
        const composedText = serializeQuotes(quotes, text)
        // The quotes now live in the text, like the composer input that was
        // just cleared: a failed send restores the composed text (quotes
        // included) into the composer, so keeping the chips would send them
        // twice.
        if (quotes.length > 0) clearQuotes()
        const accepted = await onSendForComposer(composedText, attachments, scheduledAt, deliveryMode)
        if (!accepted) return
        if (!routedToScratchlist) {
            // Clear pendingSchedule only after the mutation is actually
            // accepted - covers both pre-mutation guards AND async
            // inactive-session resume failure. SessionChat is the single
            // owner of schedule clear (HappyComposer no longer clears on
            // its own send path). Schedule clear / forced scroll only
            // matter for chat sends; scratchlist adds don't have a
            // schedule and shouldn't move the chat viewport.
            updatePendingSchedule(null)
            setForceScrollToken((token) => token + 1)
        }
    }, [agentFlavor, clearQuotes, onSendForComposer, props.session.thinking, scratchlistMode, updatePendingSchedule])

    const attachmentAdapter = useMemo(() => {
        if (props.session.active && scratchlistMode) {
            const adapter = createScratchlistAttachmentAdapter(props.api, props.session.id)
            scratchlistAdapterRef.current = adapter
            return adapter
        }
        scratchlistAdapterRef.current = null
        if (props.session.active) {
            return createAttachmentAdapter(props.api, props.session.id)
        }
        // Only offer attachments on inactive sessions that can actually resume;
        // otherwise file picks become stuck error attachments that cannot send.
        if (!inactiveCanResume || !props.resolveSessionIdForUpload) {
            return undefined
        }
        // Keep one resume promise for every generator created by this adapter
        // instance. Preview generation can outlive navigation; a remount clears
        // the router cache, so a second file must reuse this closure's promise
        // instead of starting a fresh resume against the retired source id.
        let uploadResolution: Promise<string> | undefined
        const resolveUploadSession = () => {
            uploadResolution ??= props.resolveSessionIdForUpload!(props.session.id).catch((error) => {
                uploadResolution = undefined
                throw error
            })
            return uploadResolution
        }
        return createAttachmentAdapter(
            props.api,
            props.session.id,
            resolveUploadSession,
            async (resolvedSessionId, pending) => {
                // Include the in-flight file and coalesce multi-file drops into
                // one transfer + navigation before the source composer unmounts.
                // isCancelled is sampled at save time so a mid-handoff remove
                // still drops the file (and any prior inactive persist of it).
                await handoffComposerDraft(
                    props.session.id,
                    resolvedSessionId,
                    pending,
                    async (targetSessionId) => {
                        props.onUploadSessionResolved?.(targetSessionId)
                    },
                )
            },
        )
    }, [props.api, props.session.id, props.session.active, props.resolveSessionIdForUpload, scratchlistMode, inactiveCanResume])


    const runtime = useHappyRuntime({
        session: props.session,
        blocks: visibleBlocks,
        messagesVersion: props.messagesVersion,
        historyVersion: props.historyVersion,
        viewMode: props.viewMode,
        isSyncingTail: props.isSyncingTail,
        isLoadingMore: props.isLoadingMoreMessages,
        isSending: props.isSending,
        isRunning: props.session.thinking || hasRunningChildAgent,
        onSendMessage: handleSend,
        attachmentOrderRef,
        onAbort: handleAbort,
        attachmentAdapter,
        allowSendWhenInactive: true,
        pendingScheduleRef,
        pendingSendIntentRef,
    })

    return (
        <div className="flex h-full min-h-0 flex-col">
            <SessionHeader
                session={props.session}
                serviceTier={props.session.serviceTier}
                onBack={props.onBack}
                onToggleFiles={props.session.metadata?.path ? handleToggleFiles : undefined}
                filesActive={filesPanelOpen}
                onToggleOutline={handleToggleOutline}
                outlineActive={outlineOpen}
                onToggleSearch={handleToggleSearch}
                searchActive={searchOpen}
                onToggleConciseView={() => setConciseChatMode(!conciseChatMode)}
                conciseViewActive={conciseChatMode}
                onToggleTerminal={canViewAgentTerminal ? () => setTerminalVisible(v => !v) : undefined}
                terminalActive={terminalVisible}
                api={props.api}
                titleSuggestionAvailable={props.titleSuggestionAvailable}
                canReopen={inactiveCanResume}
                reopenDisabledReason={props.reopenDisabledReason}
                reopenHint={props.reopenHint}
                onSessionDeleted={props.onBack}
                onSessionReopened={async (newSessionId) => {
                    await transferComposerDraftThenNavigate(
                        props.session.id,
                        newSessionId,
                        () => navigate({
                            to: '/sessions/$sessionId',
                            params: { sessionId: newSessionId },
                            replace: true,
                            ...PRESERVE_SESSION_SIDEBAR_SCROLL,
                        }),
                    )
                }}
            />

            {searchOpen ? (
                <div className="relative z-40 h-0">
                    <SessionSearchPanel
                        api={props.api}
                        sessionId={props.session.id}
                        contentVersion={props.messagesVersion}
                        focusRequest={searchFocusRequest}
                        initialText={searchTextRef.current}
                        onTextChange={handleSearchTextChange}
                        onSelect={handleSearchSelect}
                        onClose={closeSearch}
                    />
                </div>
            ) : null}

            {sessionStatus ? <SessionStatusPanel data={sessionStatus} onOpenAgent={setAgentOutput} /> : null}
            {agentOutput ? (
                <AgentOutputDialog
                    key={agentOutput.callId}
                    api={props.api}
                    sessionId={props.session.id}
                    metadata={props.session.metadata}
                    target={agentOutput}
                    running={agentOutputRunning}
                    onClose={closeAgentOutput}
                />
            ) : null}

            <div className="flex flex-col min-h-0 flex-1">
            {props.session.teamState && (
                <TeamPanel teamState={props.session.teamState} />
            )}

            {inactiveBanner ? (
                <div className="mx-auto w-full max-w-content bg-[var(--app-subtle-bg)] p-3 text-center text-sm text-[var(--app-hint)]">
                    {t(inactiveBanner, { agent: getFlavorLabel(props.session.metadata?.flavor) })}
                </div>
            ) : null}

            <AssistantRuntimeProvider runtime={runtime}>
                <ShareSeedConsumer sessionId={props.session.id} sessionActive={props.session.active} />
                {forkFlow.preview ? (
                    <ForkPreviewDialog
                        isOpen
                        view={forkFlow.preview.view}
                        prefixMayHaveMore={props.hasMoreMessages || forkFlow.preview.view.prefixTruncated}
                        stale={forkFlow.stale}
                        loading={forkFlow.loading}
                        onCancel={forkFlow.closePreview}
                        onConfirm={forkFlow.confirmPreview}
                    />
                ) : null}
                {forkFlow.legacyFallback && forkFlow.legacyRequest?.intent !== 'rewind' ? (
                    <ConfirmDialog
                        isOpen
                        onClose={() => { if (!forkFlow.confirming) forkFlow.closePreview() }}
                        title={t('message.fork.confirmTitle')}
                        description={t('message.fork.confirmDescription')}
                        confirmLabel={t('message.fork')}
                        confirmingLabel={t('message.fork.confirming')}
                        isPending={forkFlow.confirming}
                        centerTitle
                        onConfirm={forkFlow.confirmLegacy}
                    />
                ) : null}
                {forkFlow.legacyFallback && forkFlow.legacyRequest?.intent === 'rewind' ? (
                    <ConfirmDialog
                        isOpen
                        onClose={() => { if (!forkFlow.confirming) forkFlow.closePreview() }}
                        title={t('message.rewind.confirmTitle')}
                        description={t('message.rewind.confirmDescription')}
                        confirmLabel={t('message.rewind')}
                        confirmingLabel={t('message.rewind.confirming')}
                        isPending={forkFlow.confirming}
                        destructive
                        centerTitle
                        onConfirm={forkFlow.confirmLegacy}
                    />
                ) : null}
                {forkFlow.errorMessage && !forkFlow.preview ? (
                    <ConfirmDialog
                        isOpen
                        onClose={forkFlow.closePreview}
                        title={forkFlow.errorIntent === 'rewind' ? t('message.rewind.confirmTitle') : t('message.fork.confirmTitle')}
                        description={forkFlow.errorMessage}
                        confirmLabel={forkFlow.errorWasConnectFailure ? t('button.retry') : t('dialog.reopen.dismiss')}
                        confirmingLabel={forkFlow.errorWasConnectFailure ? t('button.retry') : t('dialog.reopen.dismiss')}
                        isPending={forkFlow.loading}
                        hideCancel
                        keepOpenAfterConfirm={forkFlow.errorWasConnectFailure}
                        centerTitle
                        onConfirm={async () => {
                            if (forkFlow.errorWasConnectFailure) forkFlow.retryPreview()
                            else forkFlow.closePreview()
                        }}
                    />
                ) : null}
                <AbortRestoreConsumer messages={normalizedMessages} onAbortRestore={props.onAbortRestore ?? (() => {})} />
                <DragDropZone disabled={(!props.session.active && !inactiveCanResume) || props.isSending || pendingSchedule != null || isScratchlistParking}>
                    <div className="relative flex min-h-0 flex-1 flex-col">
                        {canViewAgentTerminal && terminalMounted && (
                            // SessionChatInner is keyed by session.id, so switching sessions remounts this subtree.
                            <Suspense fallback={terminalVisible ? (
                                <div className="flex flex-1 min-h-0 items-center justify-center p-4">
                                    <LoadingState className="text-sm" />
                                </div>
                            ) : null}>
                                <AgentTerminalView
                                    sessionId={props.session.id}
                                    visible={terminalVisible}
                                    className={terminalVisible ? 'flex-1 min-h-0' : 'hidden'}
                                />
                            </Suspense>
                        )}
                        <div className={(terminalVisible && canViewAgentTerminal) ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>

                    {props.session.metadata?.conversationBranch ? (
                        <div className="border-b border-[var(--app-divider)] p-3 text-xs text-[var(--app-hint)]">
                            <Link to="/sessions/$sessionId" params={{ sessionId: props.session.metadata.conversationBranch.sourceSessionId }} className="underline">
                                {t('branch.source')}
                            </Link>{' · '}{t('branch.filesNotice')}
                            {props.session.metadata.conversationBranch.state !== 'started'
                                ? <p role="status">{t('branch.uncertain')}</p> : null}
                        </div>
                    ) : null}
                    {branchPoint && props.session.metadata?.machineId ? <BranchConversationDialog
                        api={props.api}
                        machineId={props.session.metadata.machineId}
                        sourceAgent={props.session.metadata.flavor ?? 'claude'}
                        messageLocalId={branchPoint.messageLocalId}
                        messageId={branchPoint.messageId}
                        onClose={() => setBranchPoint(null)}
                        onSubmit={async options => {
                            setHistoryActionPending(true)
                            try {
                                const result = await props.api.branchConversation(props.session.id, options)
                                await navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId }, ...PRESERVE_SESSION_SIDEBAR_SCROLL })
                                setBranchPoint(null)
                            } finally { setHistoryActionPending(false) }
                        }}
                    /> : null}
                    <HappyThread
                        // Key with prefix: different components under the same session
                        // (thread, scratchlist, composer) must have distinct keys to avoid
                        // React reconciliation issues when switching sessions rapidly.
                        // Without prefixes, React may reuse the wrong component's DOM/localStorage.
                        key={`thread-${props.session.id}`}
                        api={props.api}
                        session={props.session}
                        serviceTier={props.session.serviceTier}
                        sessionId={props.session.id}
                        metadata={props.session.metadata}
                        disabled={sessionInactive}
                        allowInactiveFork={sessionInactive && props.session.metadata?.flavor === 'codex'
                            && Boolean(props.session.metadata?.codexSessionId && props.session.metadata?.machineId)}
                        onRefresh={props.onRefresh}
                        onRetryMessage={props.onRetryMessage}
                        onContinuePlan={handleContinuePlan}
                        historyActionPending={forkFlow.loading || historyActionPending}
                        onBranchConversation={canBranchConversation ? handleBranchConversation : undefined}
                        onForkConversation={controlledByUser && !sessionInactive ? undefined : onForkConversation}
                        onRewindConversation={controlledByUser ? undefined : onRewindConversation}
                        isLatestCompletedBoundary={isLatestCompletedBoundary}
                        assistantForkPoints={assistantForkPoints}
                        onViewModeChange={props.onViewModeChange}
                        onJumpToTail={props.onJumpToTail}
                        readThroughRevision={!terminalVisible && props.viewMode === 'tail' ? props.readThroughRevision : undefined}
                        isSyncingTail={props.isSyncingTail}
                        isCatchingUpFromCache={props.isCatchingUpFromCache}
                        cachedTailFirstFrame={props.cachedTailFirstFrame}
                        messagesWarning={props.messagesWarning}
                        hasMoreMessages={props.hasMoreMessages}
                        hasMoreNewerMessages={props.hasMoreNewerMessages}
                        isLoadingMoreMessages={props.isLoadingMoreMessages}
                        onLoadMore={props.onLoadMore}
                        onLoadNewer={props.onLoadNewer}
                        onCancelLoadMore={props.onCancelLoadMore}
                        unseenCount={unseenCount}
                        rawMessagesCount={visibleMessages.length}
                        normalizedMessagesCount={normalizedMessages.length}
                        messagesVersion={props.messagesVersion}
                        historyVersion={props.historyVersion}
                        forceScrollToken={forceScrollToken}
                        outlineOpen={outlineOpen}
                        outlineItems={outlineItems}
                        onOutlineOpenChange={setOutlineOpen}
                        initialTargetMessageId={pendingMessageTarget?.messageId ?? props.initialTargetMessageId}
                        initialTargetMessageQuery={pendingMessageTarget ? undefined : props.initialTargetMessageQuery}
                        targetHighlightKind={pendingMessageTarget ? 'pending-request' : 'search'}
                        searchRequestId={(props.searchRequestId ?? 0) + (pendingMessageTarget?.version ?? 0)}
                        onLoadMessageContext={props.onLoadMessageContext}
                        onInitialTargetConsumed={pendingMessageTarget
                            ? consumeMessagePendingRequestTarget
                            : props.onInitialTargetConsumed}
                        onSearchTargetDismissed={pendingMessageTarget
                            ? dismissMessagePendingRequestTarget
                            : props.onSearchTargetDismissed}
                        quotes={composerQuotes.quotes}
                        onQuoteAdd={handleQuoteAdd}
                        activeQuoteId={activeQuoteId}
                    />
                    </div>

                    <div className={outlineOpen ? 'max-sm:hidden' : undefined}>
                        {/*
                         * tiann/hapi#893: one-time banner shown on first
                         * v2-load when localStorage entries got migrated to
                         * the hub. Sits above the drawer so the operator
                         * sees it whether or not the drawer is open.
                         * Auto-renders nothing unless `migrationStatus ===
                         * 'completed'`.
                         */}
                        <ScratchlistMigrationBanner
                            migrationStatus={scratchlist.migrationStatus}
                            onDismiss={scratchlist.dismissMigrationBanner}
                        />

                        <div className="px-3">
                            <AsyncQuestionsPanel
                                key={`questions-${props.session.id}`}
                                api={props.api}
                                sessionId={props.session.id}
                                requests={props.session.agentState?.requests}
                                disabled={sessionInactive}
                                onRefresh={props.onRefresh}
                                targetRequestId={pendingAsyncTarget?.requestId}
                                targetVersion={pendingAsyncTarget?.version}
                                onTargetConsumed={consumeAsyncPendingRequestTarget}
                            />
                            {/*
                             * Scratchlist drawer - composer-controlled. Only
                             * mounted when the operator clicks the notepad icon
                             * in the composer toolbar. State lives in the
                             * useScratchlist hook above (so the toolbar counter
                             * and the drawer share one source of truth).
                             */}
                            {scratchlistMode ? (
                                <ScratchlistDrawerHost
                                    sessionId={props.session.id}
                                    api={props.api}
                                    entries={scratchlist.entries}
                                    onMove={scratchlist.move}
                                    onDelete={scratchlist.remove}
                                    onSend={props.onSend}
                                    onExitScratchlistMode={() => setScratchlistMode(false)}
                                    disabled={props.isSending || isScratchlistParking}
                                />
                            ) : null}
                            <SessionTasksBar
                                api={props.api}
                                sessionId={props.session.id}
                                tasks={sessionTasks.tasks}
                                sessionBusy={props.session.active && props.session.thinking}
                            />
                            <QueuedMessagesBar
                                sessionId={props.session.id}
                                compactionPendingMessageIds={agentFlavor === 'codex' && props.session.active
                                    && props.session.agentState?.steeringActive === true
                                    ? props.session.agentState.codexCompactionPendingMessageIds ?? undefined : undefined}
                                api={props.api}
                                pendingSchedule={pendingSchedule}
                                pendingScheduleRevision={pendingScheduleRevision}
                                onEdit={({ pendingSchedule: restored }) => {
                                    // Restore the schedule so the clock button re-activates
                                    updatePendingSchedule(restored)
                                }}
                                deliveryActive={props.session.active && props.session.thinking}
                                canSteer={props.session.active && props.session.thinking
                                    && hasActiveSteeringTurn(props.session)
                                    && !controlledByUser}
                                canDeliverNow={props.session.active && props.session.thinking
                                    && hasActiveSteeringTurn(props.session)
                                    && !controlledByUser
                                    && props.session.metadata?.capabilities?.immediateSteer === true}
                                canWithdraw={!controlledByUser
                                    && props.session.metadata?.capabilities?.withdrawSteer === true}
                            />
                        </div>

                        <HappyComposer
                        focusInputRef={focusComposerRef}
                        key={`composer-${props.session.id}`}
                        sessionId={props.session.id}
                        canRestoreAttachments={props.session.active}
                        isAborting={stopSession.busy}
                        attachmentsEnabled={attachmentAdapter !== undefined}
                        onUploadDraftSnapshot={(text, attachments) => {
                            uploadDraftSnapshotRef.current = { text, attachments }
                        }}
                        attachmentOrderRef={attachmentOrderRef}
                        resolveSessionMentionTooltip={resolveSessionMentionTooltip}
                        disabled={props.isSending}
                        pendingSchedule={pendingSchedule}
                        onSchedule={updatePendingSchedule}
                        onClearSchedule={() => updatePendingSchedule(null)}
                        sessionTasks={composerSessionTasks}
                        permissionMode={props.session.permissionMode}
                        model={props.session.model}
                        effort={props.session.effort}
                        agentFlavor={agentFlavor}
                        machineId={sessionMachineId}
                        inputTranslation={inputTranslation.visible ? {
                            enabled: inputTranslation.enabled,
                            fromDefault: inputTranslation.fromDefault,
                            pending: inputTranslation.pending,
                            onToggle: handleToggleInputTranslation
                        } : undefined}
                        availableModelOptions={claudeModelOptions}
                        availableEffortOptions={claudeEffortOptions}
                        defaultEffort={claudeDefaultEffort}
                        active={props.session.active}
                        allowSendWhenInactive
                        onResumeStoredDraft={() => handleSend('', undefined, null)}
                        thinking={props.session.thinking}
                        workingSince={workingSince}
                        agentState={props.session.agentState}
                        onPendingRequestClick={locatePendingRequest}
                        backgroundTaskCount={props.session.backgroundTaskCount}
                        backgroundTasks={sessionStatus?.terminals}
                        onStopBackgroundTask={handleStopBackgroundTask}
                        onOpenAgent={setAgentOutput}
                        contextSize={reduced.latestUsage?.contextSize}
                        contextCacheRead={reduced.latestUsage?.cacheRead}
                        contextWindow={reduced.latestUsage?.contextWindow}
                        contextModel={reduced.latestUsage?.model ?? props.session.model}
                        controlledByUser={controlledByUser}
                        onPermissionModeChange={handlePermissionModeChange}
                        onModelChange={localConfigLocked ? undefined : handleModelChange}
                        onEffortChange={localConfigLocked ? undefined : handleEffortChange}
                        onSwitchToRemote={handleSwitchToRemote}
                        onTerminal={props.session.active && terminalSupported ? handleViewTerminal : undefined}
                        terminalUnsupported={props.session.active && !terminalSupported}
                        autocompleteSuggestions={props.autocompleteSuggestions}
                        autocompleteSkillNames={props.autocompleteSkillNames}
                        scratchlistMode={scratchlistMode}
                        scratchlistCount={scratchlist.entries.length}
                        onScratchlistToggle={handleScratchlistToggle}
                        quotes={composerQuotes.quotes}
                        onQuoteRemove={composerQuotes.remove}
                        onQuoteJump={handleQuoteJump}
                        activeQuoteId={activeQuoteId}
                        onQuoteHover={setActiveQuoteId}
                        onParkScratchlist={onParkScratchlist}
                        onScratchlistParkingChange={setIsScratchlistParking}
                        sendError={props.sendError ?? null}
                        onClearSendError={handleClearSendError}
                        onSuppressSendErrorRestore={props.onSuppressSendErrorRestore}
                        pendingSendIntentRef={pendingSendIntentRef}
                        />
                    </div>
                    </div>
                </DragDropZone>
            </AssistantRuntimeProvider>
            </div>

            <ConfirmDialog
                isOpen={rewindForkFallback !== null}
                onClose={() => setRewindForkFallback(null)}
                title={t('message.rewind.fallbackTitle')}
                description={t('message.rewind.fallbackDescription')}
                confirmLabel={t('message.rewind.fallbackFork')}
                confirmingLabel={t('message.rewind.fallbackForking')}
                isPending={false}
                onConfirm={async () => onRewindForkFallback()}
            />
        </div>
    )
}
