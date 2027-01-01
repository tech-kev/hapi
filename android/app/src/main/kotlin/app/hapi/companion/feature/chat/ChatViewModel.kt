package app.hapi.companion.feature.chat

import androidx.annotation.MainThread
import app.hapi.companion.feature.chat.attachments.ComposerAttachments
import app.hapi.companion.feature.chat.attachments.PrepareResult
import app.hapi.companion.feature.chat.attachments.ScratchlistPromoter
import app.hapi.companion.feature.chat.attachments.chatUploadBase64
import app.hapi.companion.feature.chat.composer.appendSharedText
import app.hapi.companion.feature.share.PendingShare
import app.hapi.companion.feature.share.SharedFile
import app.hapi.companion.feature.share.SharedFileStatus
import app.hapi.companion.feature.chat.blocks.planProposalMarkdown
import app.hapi.companion.feature.chat.composer.ChatDrafts
import app.hapi.companion.feature.chat.composer.MentionSuggestion
import app.hapi.companion.feature.chat.composer.Mentions
import app.hapi.companion.feature.chat.composer.PendingSchedule
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.companion.feature.chat.composer.SlashCommands
import app.hapi.companion.feature.chat.quota.ChatQuota
import app.hapi.companion.feature.chat.quota.ChatQuotaPoller
import app.hapi.companion.feature.chat.quotes.SessionQuotes
import app.hapi.companion.feature.chat.search.SessionSearchController
import app.hapi.companion.feature.chat.stop.ScheduledStopController
import app.hapi.companion.feature.chat.tasks.SessionTasksController
import app.hapi.companion.ui.markdown.MarkdownRenderCache
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.companion.feature.home.GlobalConnectionNotice
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.sessions.formatReopenError
import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.sse.EngineEvent
import app.hapi.data.sse.OutageNotice
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.sse.SyncEventRouter
import app.hapi.data.sse.SyncTargets
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.MessageWindowStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.ChatHistoryPagingState
import app.hapi.data.store.ScratchlistCreateResult
import app.hapi.data.store.ScratchlistUploadResult
import app.hapi.data.store.SessionDetailStore
import app.hapi.data.store.SessionScratchlist
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.Flavors
import app.hapi.protocol.catalog.ModelCatalog
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModes
import app.hapi.protocol.chat.ChatBlock
import app.hapi.protocol.chat.ConversationOutlineItem
import app.hapi.protocol.chat.NormalizedMessage
import app.hapi.protocol.chat.SessionStatusData
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupingOptions
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.aggregateResponseGroups
import app.hapi.protocol.chat.buildConversationOutline
import app.hapi.protocol.chat.buildSessionStatusData
import app.hapi.protocol.chat.buildVisibleChatBlocks
import app.hapi.protocol.chat.getInputStringAny
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.window.MessageStatus
import app.hapi.protocol.window.MessageWindowState
import app.hapi.protocol.window.MessageViewMode
import app.hapi.protocol.window.OlderLoadOutcome
import app.hapi.protocol.window.WindowMessage
import app.hapi.protocol.window.asWindowMessage
import app.hapi.protocol.wire.AgentState
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.AttachmentMetadata
import app.hapi.protocol.wire.BackgroundTask
import app.hapi.protocol.wire.BranchConversationRequest
import app.hapi.protocol.wire.ScratchlistAttachment
import app.hapi.protocol.wire.ScratchlistEntry
import app.hapi.protocol.wire.ClaudeModelSummary
import app.hapi.protocol.wire.CodexModelSummary
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionReadState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SkillSummary
import app.hapi.protocol.wire.SlashCommand
import app.hapi.protocol.wire.arrayOrNull
import app.hapi.protocol.wire.objOrNull
import app.hapi.protocol.wire.stringOrNull
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Chat top-bar model: title cascade + status + meta line. */
data class ChatHeaderUi(
    val title: String,
    /** "Flavor · machine · worktree/path" meta line; null when nothing known. */
    val subtitle: String?,
    /** Raw `metadata.flavor` — drives the brand icon next to the meta line. */
    val flavor: String? = null,
    /** Raw custom `metadata.name` (rename-dialog prefill; the title cascade may show more). */
    val name: String? = null,
    val active: Boolean,
    val thinking: Boolean,
    /**
     * Start of the running work for the working timer: the turn while
     * [thinking] (SOF-55), background tasks that outlived it otherwise (SOF-82).
     */
    val thinkingSince: Long? = null,
    /** Hub-owned `metadata.translateInput` from the detail (the list summary does not carry it). */
    val translateInput: Boolean = false,
    /**
     * `detail.metadata.capabilities.terminal ?? true` (SOF-73): gates the
     * terminal entry in the overflow menu. Detail-only; an unloaded detail
     * allows it (the terminal screen re-checks).
     */
    val terminalSupported: Boolean = true,
    /** [subtitle] split for the SOF-99 header: the flavor label… */
    val flavorLabel: String? = null,
    /** …and "machine · worktree", so model/effort/cost can sit between them. */
    val location: String? = null,
)

/** Optimistic-permission UI state layered over the reduced blocks (M3b). */
enum class PermissionRowOverride {
    /** Decision POSTed; waiting for the agentState patch to settle it. */
    Resolving,

    /** The hub said the request is no longer pending (404/409) — benign. */
    AlreadyHandled,
}
/** What [ChatScreen] renders. */
data class ChatUiState(
    val sessionId: String,
    val header: ChatHeaderUi,
    /** Raw agent flavor id (`claude`, `codex`, …); drives permission button sets. */
    val flavor: String?,
    /** Workspace root, for path display in tool cards. */
    val basePath: String?,
    val blocks: List<VisibleChatBlock>,
    /** Per-request optimistic permission state, keyed by request id. */
    val permissionOverrides: Map<String, PermissionRowOverride>,
    val hasMore: Boolean,
    val isLoadingOlder: Boolean,
    val isSyncingTail: Boolean,
    /** First sync still running and nothing (snapshot included) to show yet. */
    val isInitialLoading: Boolean,
    /** Initial load produced nothing and the last attempt failed → error state. */
    val loadFailed: Boolean,
    /** Tail sync warning — the connection/staleness banner. */
    val warning: String?,
    /** Bumps on tail-side content changes. */
    val tailRevision: Long,
    val historyVersion: Long = 0,
    val messagesVersion: Long = 0,
    val requiresLatestReset: Boolean = false,
    val processSteps: Map<String, Int> = emptyMap(),
    val readThroughRevision: Long? = null,
    val renderedReadState: SessionReadState? = null,
    /** Summed usage metadata per response group, keyed by first-block id. */
    val messageAggregates: Map<String, AggregatedAssistantMeta> = emptyMap(),
    /** Context-remaining readout for the composer strip; null until usage arrives. */
    val contextUsage: ContextUsageIndicator? = null,
    /**
     * Jump-to-message outline of the loaded window: one entry per locatable
     * user message, stored order. Each entry targets the same block id the
     * transcript rows are keyed by, so it stays scroll-addressable.
     */
    val conversationOutline: List<ConversationOutlineItem> = emptyList(),
    /**
     * Live status panel (SOF-72): goal, todos, subagents and running
     * background tasks, or null when the session has none. Derived from the
     * reduced block tree before projection strips tool results and children.
     */
    val sessionStatus: SessionStatusData? = null,
    /**
     * Fork / rewind / branch actions per row id (SOF-99 part 2): user rows by
     * their own id, assistant answers by the id of their last block.
     */
    val historyActions: Map<String, MessageHistoryActions> = emptyMap(),
    /** Chat menu "Abzweigen": fork the current conversation. */
    val canForkSession: Boolean = false,
    /** Chat menu "Abzweigen mit Optionen…" (branch at the latest completed turn). */
    val canBranchSession: Boolean = false,
)

/** Branch dialog state (SOF-36, web `BranchConversationDialog`). */
data class BranchDialogUi(
    val point: BranchPoint,
    val pending: Boolean = false,
    val error: String? = null,
)

/** Composer bar state (M3a). */
data class ComposerUiState(
    val text: String,
    /** A send (or its inactive-session resume) is in flight — spinner on the send button. */
    val isSending: Boolean,
    /** A turn is active: long-press send offers Steer; an empty draft shows Stop. */
    val canSteer: Boolean,
    /** Local focus intent; does not replace or send the draft. */
    val focusRequest: Long = 0,
    val isImportingShare: Boolean = false,
    /**
     * Where the caret rests after a VM-driven text change (mention insert,
     * draft prefill, send-clear) — consumed by the composer when it adopts
     * external text. `-1` ⇒ the text tail; tracks the live caret otherwise.
     */
    val caretPosition: Int = -1,
    /**
     * The raw scratchlist mode (SOF-75, web `scratchlistMode`) — what the
     * composer toggle shows and flips. Differs from [routesToScratchlist]
     * only while a scheduled send is pending: the mode stays on, Send delivers.
     */
    val scratchlistMode: Boolean = false,
    /**
     * Scratchlist routing: Send parks the draft instead of delivering (amber
     * send button, web `shouldRouteToScratchlist`) — the mode minus a
     * pending schedule.
     */
    val routesToScratchlist: Boolean = false,
    /**
     * A promote-to-composer fetch is rehydrating attachments into the tray:
     * the text is already live but no chips exist yet — submission waits so
     * the text can never go out without its attachments.
     */
    val isRestoringAttachments: Boolean = false,
)

/**
 * Web `shouldRouteToScratchlist` (SessionChat park interception): while the
 * composer sits in scratchlist mode, Send parks the draft instead of
 * delivering — unless a scheduled send is pending, which keeps the real send
 * contract (web: scheduled sends fall through to chat).
 */
fun scratchlistSendRouting(scratchlistMode: Boolean, schedulePending: Boolean): Boolean =
    scratchlistMode && !schedulePending

data class ShareImportFailure(val fileId: String, val status: SharedFileStatus)

/** One row of the queued-messages bar (uninvoked sends). */
data class QueuedRowUi(
    val id: String,
    val localId: String?,
    val text: String,
    val attachmentNames: List<String>,
    val scheduledAt: Long?,
    /**
     * Server echo has landed (`id != localId`) and no queued operation is in
     * flight — Cancel/Edit act only then (web `computeCanCancel`).
     */
    val canAct: Boolean,
    /** Steer offered: turn active, not future-scheduled, actionable. */
    val canSteer: Boolean,
    /** Native delivery outcome is unknown; show explicit retry instead of normal Steer. */
    val indeterminate: Boolean = false,
    /** Written to the running turn; the agent has not picked it up yet. */
    val awaitingAgent: Boolean = false,
    /** "Now" offered: running tools move to the background so the agent reads the message right away. */
    val canDeliverNow: Boolean = false,
)

/** Session config sheet model (M3b switching). */
data class SessionConfigUi(
    val flavor: String?,
    val active: Boolean,
    /** Terminal-controlled sessions reject config posts with 409. */
    val controlledByUser: Boolean,
    /** Raw wire mode; may be outside [permissionModes] (render verbatim). */
    val permissionMode: String?,
    /** Catalog modes for this flavor; empty → hide the section (pi). */
    val permissionModes: List<PermissionMode>,
    val model: String?,
    /** null → hide the model section (flavor without a known catalog). */
    val modelOptions: List<CatalogOption>?,
    /** True while the codex model catalog loads (sheet shows a spinner row). */
    val modelOptionsLoading: Boolean,
    /** Claude `effort` or codex `modelReasoningEffort`, whichever applies. */
    val effort: String?,
    /** null → hide the effort section. */
    val effortOptions: List<CatalogOption>?,
    /**
     * SOF-56: a locally driven Claude session only takes model/effort at
     * spawn — the hub answers 409, so the sheet hides both pickers.
     */
    val modelLocked: Boolean = false,
)

/** One-shot side effects for the screen. */
sealed interface ChatEvent {
    /** Resume/reopen returned a different session id — renavigate to it. */
    data class SessionSuperseded(val sessionId: String) : ChatEvent

    /** The session was deleted — leave the chat screen. */
    data object SessionDeleted : ChatEvent

    /** A fork or branch created [sessionId] — open it (the source stays). */
    data class OpenSession(val sessionId: String) : ChatEvent

    /** Transient failure/notice for a snackbar (resolved to a string at the UI layer). */
    data class Notice(val notice: ChatNotice) : ChatEvent
}

/**
 * Semantic snackbar notices (B-M5a): the ViewModel stays string-free so the
 * UI layer localizes; `detail` carries server/exception text and, when
 * present, is shown verbatim (matching the previous `message ?: fallback`
 * behavior).
 */
sealed interface ChatNotice {
    data object DraftParked : ChatNotice
    data object ScratchlistFull : ChatNotice
    data object ScratchlistParkFailed : ChatNotice

    /** Promote-to-queue could not stage the entry's attachments (fetch/upload). */
    data object ScratchlistPromoteStagingFailed : ChatNotice

    /** Promote-to-composer rehydrated only part of the entry's attachments. */
    data object ScratchlistRehydratePartial : ChatNotice
    data object AttachmentsUploading : ChatNotice

    /** A promote-to-composer fetch is still loading the entry's attachments — Send waits. */
    data object PromotedAttachmentsLoading : ChatNotice
    data object ResumeFailed : ChatNotice
    data object QueuedEditKeptDraft : ChatNotice
    data object QueuedEditScheduleDropped : ChatNotice
    data object ScheduleAttachmentConflict : ChatNotice
    data object QueuedAlreadyDelivered : ChatNotice
    data object PermissionAlreadyHandled : ChatNotice

    /** `DELETE` answered 409 — the session is still active (archive first). */
    data object DeleteConflictActive : ChatNotice

    data class AbortFailed(val detail: String?) : ChatNotice
    data class RenameFailed(val detail: String?) : ChatNotice
    data class DeleteFailed(val detail: String?) : ChatNotice
    data class ReopenFailed(val detail: String?) : ChatNotice
    data class CancelQueuedFailed(val detail: String?) : ChatNotice
    data class SteerFailed(val detail: String?) : ChatNotice
    data class PermissionRequestFailed(val detail: String?) : ChatNotice
    data class ModelsLoadFailed(val detail: String?) : ChatNotice
    data class ReadStateFailed(val detail: String?) : ChatNotice
    data class ConfigUpdateFailed(val detail: String?) : ChatNotice
    data class TranslateInputFailed(val detail: String?) : ChatNotice
    data class MuteFailed(val detail: String?) : ChatNotice
    data class ArchiveFailed(val detail: String?) : ChatNotice

    /** A rewind went through; the transcript reloads from the hub. */
    data object Rewound : ChatNotice

    /** The branch was created but the hub reported a warning. */
    data class BranchWarning(val detail: String) : ChatNotice
}

/** A permission decision the UI can request (bodies mirror `PermissionFooter.tsx`). */
sealed interface PermissionAction {
    /** Plain allow — `{}` (claude family) or `{"decision":"approved"}` (codex family). */
    data object Allow : PermissionAction

    /** Claude: `{"allowTools":[…]}`; everyone else: `{"decision":"approved_for_session"}`. */
    data object AllowForSession : PermissionAction

    /** Claude edit tools: `{"mode":"acceptEdits"}`. */
    data object AllowAllEdits : PermissionAction

    /** Plain deny — `{}`. */
    data object Deny : PermissionAction

    /** Codex family: deny with `{"decision":"abort"}`. */
    data object Abort : PermissionAction

    /** AskUserQuestion: flat `{"<key>": ["label", …]}`. */
    data class FlatAnswers(val answers: Map<String, List<String>>) : PermissionAction

    /** request_user_input: nested `{"<fieldId>": {"answers": […]}}`. */
    data class NestedAnswers(val answers: Map<String, List<String>>) : PermissionAction
}

/**
 * Per-session chat state machine. The M2 read-only slice (SSE pipe + window +
 * pipeline, see below) plus the B-M3ab interaction layer:
 *
 * - **Composer** ([composer]/[setComposerText]/[sendMessage]): optimistic send
 *   (`appendOptimistic` → POST → status settle), queue-by-default with an
 *   explicit steer intent, failed rows retried via [retryFailedMessage];
 *   `session_inactive` (409) auto-resumes once and retries, following a
 *   superseding session id with a window seed + draft move +
 *   [ChatEvent.SessionSuperseded]. Drafts persist per session via [ChatDrafts].
 * - **Queued bar** ([queuedRows]): uninvoked sends with Cancel (DELETE,
 *   invoked-race ingested), Edit (cancel + prefill) and Steer (POST steer).
 * - **Permissions** ([resolvePermission]): flavor-exact approve/deny bodies,
 *   optimistic [PermissionRowOverride]s settled by the agentState patch.
 * - **Config** ([config]/[setPermissionMode]/[setModel]/[setEffort]): catalog
 *   pickers with optimistic detail updates, rolled back to server truth on
 *   error; codex model catalog fetched per session ([loadModelOptions]).
 *
 * B-M3f adds:
 * - **Attachments** ([attachments], a [ComposerAttachments] tray): picks are
 *   prepared by the screen (ContentResolver read + image downscale) and
 *   uploaded immediately; [sendMessage] refuses while any chip is unsettled,
 *   then rides the Ready set as `SendMessageRequest.attachments` — the
 *   optimistic row carries them so the user bubble shows thumbnails at once,
 *   and [retryFailedMessage] re-extracts them from the row's wire content.
 *   Attachments are NOT part of drafts (v1 simplification vs the web's
 *   IndexedDB attachment drafts): leaving the chat for good
 *   ([discardAttachments], holder `onCleared`) drops un-sent chips after a
 *   best-effort hub delete.
 *
 * B-M3ce adds:
 * - **Slash commands** ([slashSuggestions]/[selectSlashCommand]): `/token`
 *   composer input opens the dropdown; sources = `metadata.slashCommands`
 *   names + the lazily-fetched `GET /slash-commands` list (RPC wins dedupe).
 * - **Session ops** ([renameSession]/[deleteSession]/[reopenSession]):
 *   store-optimistic rename, delete (409-aware) with [ChatEvent.SessionDeleted],
 *   reopen reusing the supersede path (window seed + draft move +
 *   [ChatEvent.SessionSuperseded]) and [formatReopenError] for 422s.
 *
 * B-M16a adds:
 * - **Composer mentions** ([mentionSuggestions]/[selectMentionSuggestion]): an
 *   active `@word` at the composer tail opens the mention dropdown. Sources:
 *   cached session rows (`matchSessionsForMention` — content gate, scored,
 *   self-excluded) merged ahead of `GET /files` hits (codex/copilot only,
 *   limit 50, silent on failure); selection swaps the whole word for the
 *   suggestion's insert text (Copy-reference prose / flavor `@path` form).
 *
 * B-M16b adds:
 * - **Scheduled send** ([pendingSchedule]/[setPendingSchedule]): the composer
 *   clock pick (web `ScheduleTimePicker`) resolves `scheduledAt` at the send
 *   instant inside [sendMessage] (a pending pick downgrades steer to queue),
 *   absolute picks auto-clear when their instant passes, and the queued
 *   bar's Edit re-arms a future fire time as a new pick
 *   (`computeEditPendingSchedule`).
 *
 * M2 core (unchanged): owns the session-scope SSE subscription while
 * [start]ed (dual-subscription model: `HubGraph` owns the global pipe) and
 * routes engine events into the shared [SyncTargets]; opens the
 * [MessageWindowStore], activates it, tail-syncs and reconciles queued state;
 * runs the normalize → reduce → toolGroups pipeline over the window + the
 * detail's `agentState` on [pipelineDispatcher], throttled to one run per
 * [pipelineIntervalMs]; stamps the [LastSeenStore] watermark.
 *
 * Plain constructor — JVM tests drive it with fake stores and a scripted
 * transport; Navigation hosts it behind a lifecycle-aware holder.
 */
class ChatViewModel(
    val sessionId: String,
    private val api: ChatSessionApi,
    private val sessionStore: SessionDetailStore,
    private val machineStore: MachineListStore,
    private val lastSeenStore: LastSeenStore,
    private val messageWindows: MessageWindowStores,
    private val sseEngine: SseEngine,
    syncTargets: SyncTargets,
    private val scope: CoroutineScope,
    private val drafts: ChatDrafts? = null,
    /** null ⇒ scratchlist UI hidden (badge, park) — tests/previews without a store. */
    private val scratchlist: SessionScratchlist? = null,
    /**
     * Hub scratchlist blob fetch for the promote flows (SOF-75, web
     * `fetchScratchlistAttachmentBlob`); null ⇒ promotes degrade to text-only
     * (tests/previews without a hub).
     */
    private val scratchlistBlobFetcher: ScratchlistPromoter.AttachmentFetcher? = null,
    /**
     * Rebuilds fetched scratchlist bytes as composer picks (Android policy
     * pipeline); null ⇒ promote-to-composer skips attachment rehydration.
     */
    private val scratchlistPickPreparer: ScratchlistPromoter.PickPreparer? = null,
    private val pipelineDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val pipelineIntervalMs: Long = PIPELINE_INTERVAL_MS,
    private val draftSaveDebounceMs: Long = DRAFT_SAVE_DEBOUNCE_MS,
    private val now: () -> Long = System::currentTimeMillis,
    /** Web `makeClientSideId('local')` twin; injectable for deterministic tests. */
    private val localIdGenerator: () -> String = { "local-${UUID.randomUUID()}" },
    /** Serialized UI event loop; JVM tests inject their UI dispatcher. */
    uiDispatcher: CoroutineDispatcher = Dispatchers.Main,
    /** Process foreground state; cold-open auto-retry pauses while backgrounded. */
    private val lifecycleForeground: StateFlow<Boolean> = MutableStateFlow(true),
    /** Global connection banner state (Offline / Reconnecting / Syncing) for chat chrome. */
    val globalConnectionNotice: StateFlow<GlobalConnectionNotice?> = MutableStateFlow(null),
    /** Exponential backoff ladder for cold-open load failure retries. */
    private val coldOpenRetryDelaysMs: List<Long> = DEFAULT_COLD_OPEN_RETRY_DELAYS_MS,
) {
    // The holder's scope is a Default worker scope, NOT the coordinator's
    // executor. Share its lifetime, but serialize all history/lifecycle state
    // with Compose callbacks. Use queued Main (not Main.immediate), so a
    // synchronous completion cannot clear a job before its handle is assigned.
    private val uiScope = CoroutineScope(scope.coroutineContext + uiDispatcher)
    private val workerContext = scope.coroutineContext.minusKey(Job)
    private val router = SyncEventRouter(syncTargets)
    private val subscriptionKey = SseSubscriptionKey.Session(sessionId)

    private val windowStore = MutableStateFlow<MessageWindowStore?>(null)
    private val detailLoadFailed = MutableStateFlow(false)

    private var sseJob: Job? = null
    private var initJob: Job? = null
    private var olderJob: Job? = null
    private var jumpJob: Job? = null
    private var coldRetryObserver: Job? = null
    private var coldRetryJob: Job? = null
    private var coldRetryAttempt: Int = 0
    private val mutableHistoryPaging = MutableStateFlow(ChatHistoryPagingState())
    val historyPaging: StateFlow<ChatHistoryPagingState> = mutableHistoryPaging.asStateFlow()
    private val mutableJumpToken = MutableStateFlow(0L)
    val jumpToken: StateFlow<Long> = mutableJumpToken.asStateFlow()
    private val mutableJumpingLatest = MutableStateFlow(false)
    val jumpingLatest: StateFlow<Boolean> = mutableJumpingLatest.asStateFlow()
    private var historyObserver: Job? = null
    private var historyRetryJob: Job? = null
    private var historyCancellation: Job? = null
    private var windowModeJob: Job? = null
    private var historyGate: AtomicBoolean? = null
    private var historyDemand = false
    /** Pages the outline sheet still wants; unlike [historyDemand], spent by one applied page. */
    private var outlinePageBudget = 0
    private var readerFollowsTail = true
    private var transcriptVisible = true
    internal val inspection = ChatInspectionState()
    internal val agentOutput = AgentOutputController(api, sessionId, workerContext, inspection::publishAgentOutput)
    private val transcriptProjection = TranscriptProjection()
    val reconnecting: StateFlow<Boolean> = sseEngine.reconnecting(subscriptionKey)
        .stateIn(scope, SharingStarted.Eagerly, false)

    /** Session-pipe outage attribution (disconnect reason + optional HTTP code). */
    val sessionOutageNotice: StateFlow<OutageNotice?> = sseEngine.connectionOutageNotice(subscriptionKey)
        .stateIn(scope, SharingStarted.Eagerly, null)

    @MainThread
    internal fun setTranscriptVisible(visible: Boolean) {
        transcriptVisible = visible
        if (!visible) {
            historyDemand = false
            outlinePageBudget = 0
            cancelHistory()
        }
    }

    /** The UI calls only after laying out the observed tail in a resumed screen. */
    @MainThread
    internal fun markDisplayed(revision: Long?, serverState: SessionReadState?) {
        val rendered = uiState.value
        if (!started || !transcriptVisible || !readerFollowsTail || revision == null ||
            rendered.isSyncingTail || rendered.isInitialLoading || rendered.loadFailed ||
            rendered.warning != null || rendered.requiresLatestReset) return
        scope.launch {
            try { lastSeenStore.markSeen(sessionId, revision, serverState) }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { _events.tryEmit(ChatEvent.Notice(ChatNotice.ReadStateFailed(error.message))) }
        }
    }

    @MainThread
    internal fun beginInspection() {
        jumpJob?.cancel()
        jumpJob = null
        mutableJumpingLatest.value = false
        readingViewportChanged(followsTail = false, needsOlder = false)
        setTranscriptVisible(false)
    }
    private var historyPumpScheduled = false
    private var lastHistoryLayout: Pair<Long, Boolean>? = null
    private var lastHistoryEpoch: Long? = null
    private var started = false
    private var everStarted = false
    private var draftJob: Job? = null

    // ------------------------------------------------------------ M3 state --

    /** Composer text + live caret, updated atomically (mirrors the composer's TextFieldValue). */
    private data class ComposerDraft(
        val text: String = "",
        val selectionStart: Int = 0,
        val selectionEnd: Int = 0,
    )

    private val composerDraft = MutableStateFlow(ComposerDraft())
    private val sendInFlight = MutableStateFlow(false)
    private val importingShare = MutableStateFlow(false)
    private val draftReady = CompletableDeferred<Unit>()
    private val importedShares = mutableSetOf<String>()
    private val importedShareTexts = mutableSetOf<String>()
    private val importedSharedFiles = mutableSetOf<String>()
    private val shareImportMutex = Mutex()

    /**
     * Pending scheduled-send pick (B-M16b, web SessionChat `pendingSchedule`):
     * null = immediate send; a pick makes the next Send carry
     * `scheduledAt` resolved at the send instant. Owned here so the queued
     * bar's Edit can re-arm it ([editQueuedMessage]) and the expiry auto-clear
     * below survives UI recomposition.
     */
    private val mutablePendingSchedule = MutableStateFlow<PendingSchedule?>(null)

    /** The composer clock-button state; collected by [ChatScreen]. */
    val pendingSchedule: StateFlow<PendingSchedule?> = mutablePendingSchedule.asStateFlow()

    /**
     * Monotonic revision of the pending-schedule slot (web
     * `pendingScheduleRevision`): bumped by EVERY schedule interaction —
     * picks, clears, send-consume clears, expiry auto-clears and edit
     * restores. Value equality cannot tell a pick from a pick→clear→re-pick
     * of the same value; the revision can, which is what the queued-edit
     * restore guard ([editQueuedMessage]) needs.
     */
    private val pendingScheduleRevision = AtomicLong(0L)

    /**
     * Serializes the pending-schedule transition (value swap + expiry
     * registration) across the Main thread (picker callbacks, send) and the
     * edit-restore coroutine on the holder's Default scope. Without the lock
     * an AtomicReference job handle still leaves a window: a restore could
     * publish pick A, a Main callback could select B before A's expiry job
     * is stored (B finds no timer to cancel), and A's stale timer would then
     * clear B at A's deadline — the next Send going out immediately despite
     * the newer pick. The mutex makes value+timer one critical section; the
     * revision check inside the timer is the second layer (an obsolete timer
     * can never clear a newer pick). Guarded by [scheduleMutex].
     */
    private val scheduleMutex = Mutex()

    /** Expiry auto-clear job for the current pick; guarded by [scheduleMutex]. */
    private var pendingScheduleExpiryJob: Job? = null

    /**
     * Composer attachment tray (B-M3f). The screen feeds prepared picks in
     * and renders `attachments.items`; [sendMessage] consumes the Ready set.
     */
    val attachments = ComposerAttachments(api = api, sessionId = sessionId, scope = scope)

    /** Zitat-Chips über dem Eingabefeld (SOF-66); pro Session, solange die App läuft. */
    val quotes = SessionQuotes(sessionId)

    /** Suche in dieser Session (SOF-68); merkt sich die letzte Eingabe, solange der Chat offen ist. */
    val contentSearch = SessionSearchController(scope = scope) { query, limit ->
        api.searchSessionContent(sessionId, query, limit, order = "relevance")
    }
    private val queuedOpPending = MutableStateFlow(false)
    private val permissionOverrides = MutableStateFlow<Map<String, PermissionRowOverride>>(emptyMap())
    private val configOpPending = MutableStateFlow(false)
    private val composerFocusRequest = MutableStateFlow(0L)
    private data class CodexPlanOperations(
        val pendingPlanId: String? = null,
        val implementedPlanIds: Set<String> = emptySet(),
        val continuedPlanIds: Set<String> = emptySet(),
        val errors: Map<String, CodexPlanFailure> = emptyMap(),
    )
    private val codexPlanOperations = MutableStateFlow(CodexPlanOperations())

    private sealed interface CodexModels {
        data object Idle : CodexModels
        data object Loading : CodexModels
        data class Loaded(val models: List<CodexModelSummary>) : CodexModels
        data object Failed : CodexModels
    }

    private val codexModels = MutableStateFlow<CodexModels>(CodexModels.Idle)

    /**
     * The machine's `claude` catalog (web `useClaudeModels`). Empty while
     * loading or when the runner cannot answer; the picker then keeps the
     * static presets, so a selection is never lost to a missing catalog.
     */
    private val claudeCatalog = MutableStateFlow<List<ClaudeModelSummary>>(emptyList())
    private var claudeCatalogRequested = false

    private sealed interface SlashFetch {
        data object Idle : SlashFetch
        data object Loading : SlashFetch
        data class Loaded(val commands: List<SlashCommand>) : SlashFetch
        data object Failed : SlashFetch
    }

    private val slashFetch = MutableStateFlow<SlashFetch>(SlashFetch.Idle)

    private sealed interface SkillFetch {
        data object Idle : SkillFetch
        data object Loading : SkillFetch
        data class Loaded(val skills: List<SkillSummary>) : SkillFetch
        data object Failed : SkillFetch
    }

    private val skillFetch = MutableStateFlow<SkillFetch>(SkillFetch.Idle)
    private val sessionOpPending = MutableStateFlow(false)
    private val translateTogglePending = AtomicBoolean(false)
    private var featuresRequested = false
    private val mutableInputTranslationAvailable = MutableStateFlow(false)

    /**
     * `GET /api/features` `inputTranslation.available` — the hub has a
     * translation provider. With [ChatHeaderUi.translateInput] it gates the
     * menu toggle (web: `available || metadata.translateInput === true`, so a
     * session left on can still be switched off).
     */
    val inputTranslationAvailable: StateFlow<Boolean> = mutableInputTranslationAvailable.asStateFlow()

    /** Hub-wide `translateInputByDefault`; sessions without an explicit choice follow it. */
    private val translateInputByDefault = MutableStateFlow(false)

    // ------------------------------------------------------ SOF-99 state --

    private val mutableHubSettings = MutableStateFlow<HubSettingsResponse?>(null)

    /** Last `GET`/`PUT /api/hub-settings` answer (mutes, follow-up default); null until loaded. */
    val hubSettings: StateFlow<HubSettingsResponse?> = mutableHubSettings.asStateFlow()

    /**
     * Whether the hub accepts `deliveryMode: 'default'` (it advertises
     * `followUpDefault`); null = not known yet (web `hubSupportsFollowUpDefault`).
     */
    @Volatile private var followUpDefaultSupport: Boolean? = null

    private val quotaPoller = ChatQuotaPoller(api, scope)
    private val sessionCost = MutableStateFlow<Double?>(null)
    private val headerPrefs = MutableStateFlow(SessionHeaderPrefs())
    private var headerPrefsRequested = false
    private var extrasJobs: List<Job> = emptyList()
    private val backgroundTaskStops = MutableStateFlow<Map<String, BackgroundTaskStopState>>(emptyMap())
    private val muteOpPending = AtomicBoolean(false)

    private val _events = MutableSharedFlow<ChatEvent>(extraBufferCapacity = 16)

    /** One-shot effects: renavigation on supersede, snackbar notices. */
    val events: SharedFlow<ChatEvent> = _events.asSharedFlow()

    // ------------------------------------------ SOF-99 part 2: history --

    /**
     * Fork / rewind with hub preview (web `useForkFlow`). A fork opens the
     * child session; a rewind reloads this transcript from the hub (the hub
     * also invalidates the window over SSE).
     */
    val forkFlow = ForkFlowController(
        sessionId = sessionId,
        api = api,
        scope = scope,
        isThinking = { currentSessionState().thinking },
        supportsLatestCompleted = {
            currentDetail()?.metadata?.capabilities?.conversationHistory?.forkLatestCompleted == true
        },
        onForked = { child -> _events.tryEmit(ChatEvent.OpenSession(child)) },
        onRewound = { reloadAfterRewind() },
    )

    // ------------------------------------- SOF-107: tasks and scheduled stop --

    /** Repeat / queue tasks of this session (task bar, clock panel modes). */
    val sessionTasks = SessionTasksController(sessionId, api, scope)

    /** The armed scheduled stop (chip, menu entry, dialog). */
    val scheduledStop = ScheduledStopController(sessionId, api, scope)

    /** Session-pipe events only the task bar and the stop chip care about. */
    private fun routeSessionAutomationEvent(event: EngineEvent) {
        when (event) {
            is EngineEvent.Sync -> {
                sessionTasks.onSyncEvent(event.event)
                scheduledStop.onSyncEvent(event.event)
            }
            is EngineEvent.Handshake -> if (event.resume == EngineEvent.Resume.Gap) {
                sessionTasks.onResync()
                scheduledStop.refresh()
            }
        }
    }

    private val mutableBranchDialog = MutableStateFlow<BranchDialogUi?>(null)

    /** Open branch dialog, or null. */
    val branchDialog: StateFlow<BranchDialogUi?> = mutableBranchDialog.asStateFlow()

    /** Model choices for the branch dialog: the machine's Claude catalog minus its "default" row. */
    val branchModels: StateFlow<List<ClaudeModelSummary>> = claudeCatalog
        .map { list -> list.filter { it.value != "default" } }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    /** Same options + same request id on a retry, so the hub recovers the same child (web `attempt`). */
    private var branchAttempt: Pair<BranchConversationRequest, String>? = null

    /**
     * Last session id a resume/clear superseded this session with, retained
     * as consumable state (SOF-75): [events] is a no-replay SharedFlow
     * collected only in ChatHost, which is out of composition while the
     * scratchlist route covers it — a queue promote from there would lose
     * the event. The scratchlist route and ChatHost both claim it through
     * [consumeSupersededBySessionId], so exactly one of them navigates.
     */
    private val _supersededBySessionId = MutableStateFlow<String?>(null)

    /** See [_supersededBySessionId]. */
    val supersededBySessionId: StateFlow<String?> = _supersededBySessionId.asStateFlow()

    /** Record a supersession for both consumers — the event flow and the retained state. */
    private fun emitSuperseded(sessionId: String) {
        _supersededBySessionId.value = sessionId
        _events.tryEmit(ChatEvent.SessionSuperseded(sessionId))
    }

    /**
     * Claim the retained replacement [sessionId] for one navigation. Returns
     * false when it was already consumed (another owner navigated, or the
     * retained id moved on), so chat and scratchlist never both act on it.
     */
    fun consumeSupersededBySessionId(sessionId: String): Boolean =
        _supersededBySessionId.compareAndSet(sessionId, null)

    // Pipeline memo state — touched only inside the single uiState map stage.
    private val normalizeCache = HashMap<String, NormalizeCacheEntry>()
    private var previousGroups: List<ToolGroupBlock> = emptyList()
    internal val markdownCache = MarkdownRenderCache()
    private var previousMarkdownSources = emptySet<String>()

    private class NormalizeCacheEntry(val source: WindowMessage, val normalized: NormalizedMessage?)

    private data class PipelineInputs(
        val window: MessageWindowState,
        val detail: Session?,
        val summary: SessionSummary?,
        val machines: List<Machine>,
        val detailLoadFailed: Boolean,
        val permissionOverrides: Map<String, PermissionRowOverride>,
        val translateInputByDefault: Boolean,
    )

    @OptIn(ExperimentalCoroutinesApi::class)
    val uiState: StateFlow<ChatUiState> = windowStore
        .filterNotNull()
        .flatMapLatest { store ->
            combine(
                store.state,
                sessionStore.sessionDetail(sessionId),
                summaryFlow(),
                machineStore.machines,
                detailLoadFailed,
                permissionOverrides,
                translateInputByDefault,
            ) { values: Array<Any?> -> pipelineInputs(values) }
        }
        // The web samples pipeline runs through React batching; here: emit the
        // first value immediately, then at most one (latest) run per interval.
        .conflate()
        .transform { inputs ->
            emit(inputs)
            delay(pipelineIntervalMs)
        }
        .map(::buildUiState)
        .flowOn(pipelineDispatcher)
        .stateIn(scope, SharingStarted.Eagerly, initialState())

    // ------------------------------------------------- SOF-60 live turn --

    private val stopController = StopSessionController(
        scope = scope,
        abort = { api.abortSession(sessionId) },
        forceStop = { kill -> api.forceStopSession(sessionId, kill).outcome },
        canKill = ::canKillProcess,
    )

    /** The stop notice (SOF-60), or null. */
    val stopNotice: StateFlow<StopNoticeUi?> = stopController.notice

    /**
     * Web `scratchlistMode` composer toggle (SOF-75): while on, Send parks the
     * draft (see [scratchlistSendRouting]); promote actions and the toggle
     * itself turn it back off.
     */
    private val scratchlistMode = MutableStateFlow(false)

    /** See [scratchlistMode]. */
    val composerScratchlistMode: StateFlow<Boolean> = scratchlistMode.asStateFlow()

    /** Set the park-instead-of-send mode (promote actions exit it with `false`). */
    fun setScratchlistMode(enabled: Boolean) {
        scratchlistMode.value = enabled
    }

    /**
     * The composer's note-icon toggle (web `onScratchlistToggle`: `!m`).
     * Flips the raw mode, never the send routing: with a pending schedule the
     * routing is off while the mode is on, and flipping that would leave the
     * user stuck in the mode until the schedule was consumed.
     */
    fun toggleScratchlistMode() {
        scratchlistMode.update { !it }
    }

    /**
     * Promote-to-composer attachments still rehydrating (blob fetch +
     * prepare): the entry text is already in the composer but no chips exist
     * yet, so the send button, [sendMessage] and [parkComposerDraft] wait —
     * an eager send would deliver the text without its attachments. Counted,
     * not boolean, so consecutive promotes stack.
     */
    private val promoteRehydrationPending = MutableStateFlow(0)

    /** Composer bar state (text is VM-owned so drafts and edit-prefill flow through it). */
    val composer: StateFlow<ComposerUiState> = combine(
        composerDraft,
        sendInFlight,
        sessionStateFlow(),
        composerFocusRequest,
        importingShare,
        scratchlistMode,
        promoteRehydrationPending,
        // The pending schedule is part of the routing: a scheduled send is a
        // chat message even in scratchlist mode, so the button and banner
        // must not promise a park (same condition as sendMessage).
        mutablePendingSchedule,
    ) { values: Array<Any?> ->
        // Heterogeneous sources overflow the typed five-flow combine; the
        // samples pipeline uses the same Array<Any?> unpacking.
        val draft = values[0] as ComposerDraft
        val session = values[2] as SessionLiveState
        val mode = values[5] as Boolean
        ComposerUiState(
            text = draft.text,
            isSending = values[1] as Boolean,
            canSteer = session.thinking && session.active,
            focusRequest = values[3] as Long,
            isImportingShare = values[4] as Boolean,
            caretPosition = draft.selectionEnd,
            scratchlistMode = mode,
            routesToScratchlist = scratchlistSendRouting(mode, schedulePending = values[7] != null),
            isRestoringAttachments = (values[6] as Int) > 0,
        )
    }.stateIn(scope, SharingStarted.Eagerly, ComposerUiState(text = "", isSending = false, canSteer = false))

    /** Uninvoked sends for the queued bar, ordered like the web (immediate first, then scheduled). */
    @OptIn(ExperimentalCoroutinesApi::class)
    val queuedRows: StateFlow<List<QueuedRowUi>> = windowStore
        .filterNotNull()
        .flatMapLatest { store ->
            combine(store.state, queuedOpPending, sessionStateFlow()) { window, opPending, session ->
                buildQueuedRows(window, opPending, session.thinking, session.canDeliverNow, session.canWithdraw)
            }
        }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    /** Plan availability updates independently of the transcript pipeline. */
    val codexPlanActions: StateFlow<CodexPlanActions> = combine(
        sessionStore.sessionDetail(sessionId), codexPlanOperations, sendInFlight, configOpPending,
    ) { detail, operations, sending, configuring ->
        buildCodexPlanActions(detail, operations, sending || configuring)
    }.stateIn(scope, SharingStarted.Eagerly, CodexPlanActions())

    /** Session config sheet model. */
    val config: StateFlow<SessionConfigUi> = combine(
        sessionStore.sessionDetail(sessionId),
        summaryFlow(),
        codexModels,
        claudeCatalog,
        configOpPending,
    ) { detail, summary, models, claude, _ ->
        buildConfigUi(detail, summary, models, claude)
    }.stateIn(scope, SharingStarted.Eagerly, buildConfigUi(null, null, CodexModels.Idle, emptyList()))

    /**
     * Plan quota of the session's machine (SOF-99): the 5h / weekly windows
     * for the status line (hidden after a failed refetch, like the web) and
     * the limit reset for the schedule picker (kept across failures).
     */
    val quota: StateFlow<ChatQuotaUi> = combine(quotaPoller.state, flavorFlow()) { state, flavor ->
        val account = ChatQuota.selectAccount(state.response, flavor)
        ChatQuotaUi(
            buckets = if (state.lastFetchFailed) emptyList() else ChatQuota.composerBuckets(state.response, flavor),
            staleSince = if (account?.stale == true) account.bucketsUpdatedAt else null,
            limitResetAt = ChatQuota.limitResetAt(state.response, flavor),
        )
    }.stateIn(scope, SharingStarted.Eagerly, ChatQuotaUi())

    /** Model, effort and cost for the header subtitle, filtered by the web's header toggles. */
    val headerExtras: StateFlow<ChatHeaderExtras> = combine(
        sessionStore.sessionDetail(sessionId),
        sessionCost,
        headerPrefs,
    ) { detail, cost, prefs ->
        val flavor = detail?.metadata?.flavor
        val effort = if (flavor == "codex" || flavor == "opencode") detail?.modelReasoningEffort else detail?.effort
        ChatHeaderExtras(
            modelLabel = if (prefs.model) headerModelLabel(detail?.model) else null,
            effortLabel = if (prefs.reasoning) headerEffortLabel(effort) else null,
            costUsd = if (prefs.cost) cost?.takeIf { it > 0 } else null,
            showCostLabel = prefs.showLabels,
        )
    }.stateIn(scope, SharingStarted.Eagerly, ChatHeaderExtras())

    /**
     * Claude's running background tasks (SOF-49) while the session is live;
     * empty at rest. The list rides the session payload and its patches.
     */
    val backgroundTasks: StateFlow<List<BackgroundTask>> = combine(
        sessionStore.sessionDetail(sessionId),
        summaryFlow(),
    ) { detail, summary -> liveBackgroundTasks(detail, summary) }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    /** Per-task stop progress / short error for the background-task list. */
    val backgroundTaskStopStates: StateFlow<Map<String, BackgroundTaskStopState>> = backgroundTaskStops.asStateFlow()

    /**
     * Slash-command dropdown rows (B-M3ce): non-empty only while the composer
     * text is a lone `/token`. Sources: the session's `metadata.slashCommands`
     * names merged with the `GET /slash-commands` RPC list (fetched lazily on
     * the first `/`), RPC entries winning dedupe.
     */
    val slashSuggestions: StateFlow<List<SlashCommand>> = combine(
        composerDraft,
        slashFetch,
        sessionStore.sessionDetail(sessionId),
    ) { draft, fetch, detail ->
        val query = SlashCommands.queryOf(draft.text) ?: return@combine emptyList()
        val fetched = (fetch as? SlashFetch.Loaded)?.commands
        SlashCommands.filter(SlashCommands.merge(detail?.metadata?.slashCommands, fetched), query)
    }.stateIn(scope, SharingStarted.Eagerly, emptyList())

    /**
     * Mention dropdown rows (B-M16a): non-empty only while the composer caret
     * sits in an active `@word` (web `findActiveWord` rules — see [Mentions];
     * a selected range suppresses detection). Sources merge like the web
     * (`[...sessionHits, ...fileHits]`):
     * - Sessions from the cached list (`matchSessionsForMention`: content
     *   filter + score, current session excluded, limit 20) — pure client.
     * - Files via `GET /api/sessions/:id/files` (limit 50) — codex/copilot
     *   flavors only; RPC failure is silently an empty file leg (web parity).
     * Each query change restarts the file leg (flatMapLatest = the web's
     * generation guard); the file leg emits an empty batch BEFORE awaiting
     * the RPC, so the new query's session hits publish immediately and the
     * previous query's rows never linger through the request (the web hides
     * suggestions the moment the input no longer matches).
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    val mentionSuggestions: StateFlow<List<MentionSuggestion>> = composerDraft
        .map { Mentions.mentionQueryOf(it.text, it.selectionStart, it.selectionEnd) }
        .distinctUntilChanged()
        .flatMapLatest { query ->
            if (query == null) {
                flowOf(emptyList())
            } else {
                val sessionFlow = sessionStore.sessions
                    .map { sessions -> Mentions.sessionSuggestions(sessions, query, excludeId = sessionId) }
                val fileFlow = sessionStore.sessionDetail(sessionId)
                    .map { detail -> detail?.metadata?.flavor }
                    .distinctUntilChanged()
                    .flatMapLatest { flavor ->
                        if (flavor == null || flavor !in Mentions.FILE_MENTION_FLAVORS) {
                            flowOf(emptyList())
                        } else {
                            flow {
                                // Invalidate the previous query's rows right away
                                // (review fix): `combine` can publish this query's
                                // session hits while the file RPC is in flight.
                                emit(emptyList())
                                val files = try {
                                    val response = api.searchSessionFiles(sessionId, query, Mentions.FILE_SEARCH_LIMIT)
                                    if (response.success) response.files.orEmpty() else emptyList()
                                } catch (cancellation: CancellationException) {
                                    throw cancellation
                                } catch (_: Exception) {
                                    emptyList()
                                }
                                emit(files.map { Mentions.fileSuggestion(flavor, it) })
                            }
                        }
                    }
                combine(sessionFlow, fileFlow) { sessionHits, fileHits -> sessionHits + fileHits }
            }
        }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    /**
     * `$` skill rows (SOF-99, web `useSkills`): non-empty while the caret
     * sits in a `$word` and `GET /skills` answered; rendered in the mention
     * dropdown slot, selection swaps the word like a mention.
     */
    val skillSuggestions: StateFlow<List<MentionSuggestion>> = combine(composerDraft, skillFetch) { draft, fetch ->
        val query = Mentions.skillQueryOf(draft.text, draft.selectionStart, draft.selectionEnd)
            ?: return@combine emptyList()
        val skills = (fetch as? SkillFetch.Loaded)?.skills ?: return@combine emptyList()
        Mentions.skillSuggestions(skills, query)
    }.stateIn(scope, SharingStarted.Eagerly, emptyList())

    /**
     * Entry count for the top-bar scratchlist badge (B-M4d); stays 0 without
     * a wired store. The store refetches on [start] (open) and on the
     * `scratchlistUpdatedAt` SSE trigger.
     */
    val scratchlistCount: StateFlow<Int> =
        (scratchlist?.state(sessionId)?.map { it.entries.size } ?: flowOf(0))
            .stateIn(scope, SharingStarted.Eagerly, 0)

    /** Whether a scratchlist store is wired — gates the badge and park affordances. */
    val scratchlistEnabled: Boolean = scratchlist != null

    /** Single-flight guard for the park pipeline (web `parkPending`). */
    private val parkPending = AtomicBoolean(false)

    /** Chat-upload seams for scratchlist promote staging (see [ScratchlistPromoter]). */
    private val queueStagingUploader = ScratchlistPromoter.ChatUploader { id, filename, bytes, mimeType ->
        try {
            val response = api.uploadFile(id, filename, chatUploadBase64(bytes), mimeType)
            if (response.success) response.path else null
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            null
        }
    }
    private val queueStagingDeleter = ScratchlistPromoter.ChatUploadDeleter { id, path ->
        try {
            api.deleteUpload(id, path)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // Best-effort by contract.
        }
    }

    // ------------------------------------------------------------ lifecycle --

    /** Idempotent; the conversation host starts this, the holder calls [stop] on exit. */
    @MainThread
    fun start() {
        if (started) return
        val preservingHistory = everStarted && (!readerFollowsTail || windowStore.value?.state?.value?.requiresLatestReset == true)
        started = true
        everStarted = true

        initJob = uiScope.launch {
            val store = withContext(workerContext) {
                messageWindows.open(sessionId).also {
                    if (preservingHistory) it.setViewMode(MessageViewMode.History) else it.activate()
                }
            }
            windowStore.value = store
            historyObserver?.cancel()
            historyObserver = uiScope.launch {
                store.state.collect { window ->
                    mutableHistoryPaging.value = mutableHistoryPaging.value.refreshAvailability(window.hasMore)
                    val epoch = window.epoch
                    if (epoch != null) {
                        if (lastHistoryEpoch != null && lastHistoryEpoch != epoch) {
                            cancelHistory()
                            mutableJumpToken.value += 1
                        }
                        lastHistoryEpoch = epoch
                    }
                    scheduleHistoryPump()
                }
            }
            coldRetryObserver?.cancel()
            coldRetryObserver = uiScope.launch {
                combine(store.state, detailLoadFailed) { window, detailFailed -> window to detailFailed }
                    .collect { (window, detailFailed) ->
                        updateColdOpenAutoRetry(store, window, detailFailed)
                    }
            }

            // Subscribe only after the window exists: every routed message
            // event / gap resync then finds a peekable window, and the
            // collector registers before `subscribe` because the engine's
            // SharedFlow has zero replay.
            sseJob = scope.launch {
                sseEngine.events(subscriptionKey)
                    .onSubscription { sseEngine.subscribe(subscriptionKey) }
                    .collect {
                        router.route(subscriptionKey, it)
                        routeSessionAutomationEvent(it)
                    }
            }

            launch(workerContext) {
                if (preservingHistory) return@launch
                runCatching { store.syncTail() }
                // Now that sends exist, verify optimistic queued rows against
                // the hub on every chat open (web queued-state reconciliation).
                runCatching { store.reconcileQueuedState() }
            }
            launch(workerContext) { restoreDraft() }
            if (!featuresRequested) {
                featuresRequested = true
                launch(workerContext) { loadFeatures() }
            }
            withContext(workerContext) { loadDetail() }
        }

        // Badge count + SSE-triggered refetches while this chat is on screen.
        scratchlist?.open(sessionId)
        startExtras()
        sessionTasks.refresh()
        scheduledStop.refresh()

    }

    /** Tears the session pipe down (engine keeps the resume cursor). */
    @MainThread
    fun stop() {
        started = false
        historyObserver?.cancel()
        historyObserver = null
        coldRetryObserver?.cancel()
        coldRetryObserver = null
        coldRetryJob?.cancel()
        coldRetryJob = null
        coldRetryAttempt = 0
        sseJob?.cancel()
        sseJob = null
        initJob?.cancel()
        cancelHistory()
        jumpJob?.cancel()
        jumpJob = null
        mutableJumpingLatest.value = false
        flushPendingDraft()
        lastSeenStore.flush(sessionId)
        windowStore.value?.flushSnapshotsAsync()
        sseEngine.unsubscribe(subscriptionKey)
        sessionStore.releaseDetail(sessionId)
        scratchlist?.release(sessionId)
        extrasJobs.forEach { it.cancel() }
        extrasJobs = emptyList()
        quotaPoller.stop()
    }

    /**
     * SOF-99 background work while the chat is on screen: quota polling for
     * the session's machine, cost refreshes (web refetches on `updatedAt` /
     * `thinking` changes and on a `/clear` marker, SOF-81) at most every
     * [COST_MIN_INTERVAL_MS], and the web's header toggles once per screen.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun startExtras() {
        extrasJobs.forEach { it.cancel() }
        extrasJobs = listOf(
            scope.launch {
                combine(sessionStore.sessionDetail(sessionId), summaryFlow()) { detail, summary ->
                    detail?.metadata?.machineId ?: summary?.metadata?.machineId
                }
                    .distinctUntilChanged()
                    .collect { quotaPoller.watch(it) }
            },
            // A start/stop of the turn re-asks an open fork preview (web useForkFlow).
            scope.launch {
                sessionStateFlow().map { it.thinking }.distinctUntilChanged().collect(forkFlow::onThinkingChanged)
            },
            // SOF-60: the hub's `thinking` decides whether a stop is over.
            scope.launch {
                sessionStateFlow().map { it.thinking }.distinctUntilChanged().collect(stopController::onRunningChanged)
            },
            scope.launch {
                combine(
                    sessionStore.sessionDetail(sessionId).map { detail -> detail?.updatedAt to detail?.thinking },
                    windowStore.filterNotNull().flatMapLatest { it.state }.map { window ->
                        window.messages.count { message -> isContextResetEventContent(message.wire.content) }
                    },
                ) { session, resets -> Triple(session.first, session.second, resets) }
                    .distinctUntilChanged()
                    .conflate()
                    .collect {
                        refreshCost()
                        delay(COST_MIN_INTERVAL_MS)
                    }
            },
        )
        if (!headerPrefsRequested) {
            headerPrefsRequested = true
            scope.launch { loadHeaderPrefs() }
        }
    }

    private suspend fun refreshCost() {
        try {
            sessionCost.value = api.getSessionCost(sessionId).totalCostUsd
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // Keep the last value (web `placeholderData: previous`).
        }
    }

    private suspend fun loadHeaderPrefs() {
        try {
            val raw = api.getWebSettings().settings[SessionHeaderPrefs.STORAGE_KEY]
            headerPrefs.value = SessionHeaderPrefs.parse(raw)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // Web defaults stay (everything on).
        }
    }

    /**
     * A debounced draft save cancelled by screen exit would lose the last
     * keystrokes; flush it on a detached scope — [scope] is torn down right
     * after [stop] returns (the web analogue is the beforeunload persist).
     */
    @OptIn(kotlinx.coroutines.DelicateCoroutinesApi::class)
    private fun flushPendingDraft() {
        val pending = draftJob?.isActive == true
        draftJob?.cancel()
        if (!pending) return
        val store = drafts ?: return
        val text = composerDraft.value.text
        kotlinx.coroutines.GlobalScope.launch(Dispatchers.IO) {
            runCatching { store.save(sessionId, text) }
        }
    }

    /** Initial-load error state → try again immediately and reset automatic backoff. */
    fun retry() {
        coldRetryJob?.cancel()
        coldRetryJob = null
        coldRetryAttempt = 0
        sseEngine.requestReconnect(subscriptionKey)
        scope.launch {
            loadDetail()
            windowStore.value?.let { store -> runCatching { store.syncTail(ensureAfterCurrent = true) } }
        }
    }

    /**
     * Exponential backoff auto-retry (`2s / 4s / 8s / 16s / 30s`) while a cold
     * open sits in the empty-and-failed state, gated on page active + process
     * foreground + network available.
     */
    private fun updateColdOpenAutoRetry(
        store: MessageWindowStore,
        window: MessageWindowState,
        detailFailed: Boolean,
    ) {
        if (!started || coldOpenRetryDelaysMs.isEmpty()) {
            coldRetryJob?.cancel()
            coldRetryJob = null
            return
        }
        val syncSettled = window.syncGeneration > 0 && !window.isSyncingTail
        val isColdFailed = window.messages.isEmpty() && syncSettled && (window.warning != null || detailFailed)
        if (!isColdFailed) {
            if (!window.isSyncingTail) {
                // Settled without cold-open failure (or rows arrived): clear backoff.
                coldRetryJob?.cancel()
                coldRetryJob = null
                coldRetryAttempt = 0
            }
            return
        }
        if (coldRetryJob?.isActive == true) return
        val delayMs = coldOpenRetryDelaysMs[coldRetryAttempt.coerceAtMost(coldOpenRetryDelaysMs.lastIndex)]
        coldRetryJob = uiScope.launch {
            val self = coroutineContext[Job]
            try {
                awaitForegroundAndOnline()
                delay(delayMs)
                awaitForegroundAndOnline()
                if (!started) return@launch
                coldRetryAttempt += 1
                withContext(workerContext) {
                    loadDetail()
                    runCatching { store.syncTail(ensureAfterCurrent = true) }
                }
            } finally {
                if (coldRetryJob === self) coldRetryJob = null
            }
            // If the retry settled back into cold-open failure, arm the next step.
            updateColdOpenAutoRetry(store, store.state.value, detailLoadFailed.value)
        }
    }

    private suspend fun awaitForegroundAndOnline() {
        combine(lifecycleForeground, globalConnectionNotice) { visible, notice ->
            visible && notice !is GlobalConnectionNotice.Offline
        }.first { it }
    }

    /** Explicit retry/continue. Ordinary paging is driven by viewport coverage. */
    @MainThread
    fun loadOlder() {
        mutableHistoryPaging.value = mutableHistoryPaging.value.resume()
        historyDemand = true
        scheduleHistoryPump()
    }

    /**
     * One bounded page of history on behalf of the outline sheet. Unlike
     * [loadOlder], this never leaves the transcript's persistent demand on:
     * while the reader sits at the tail, [readingViewportChanged] only
     * republishes on a change, so a plain `historyDemand = true` would let
     * every layout acknowledgement start another page until the retention
     * limit dropped the live tail. The request enters history mode (so the
     * window keeps its tail and grows backwards) and is consumed by the first
     * page that is applied; [dismissOutlinePaging] drops it when the sheet
     * closes without one.
     */
    @MainThread
    fun loadOlderForOutline() {
        if (!transcriptVisible) return
        mutableHistoryPaging.value = mutableHistoryPaging.value.resume()
        outlinePageBudget = 1
        enterHistoryMode()
        scheduleHistoryPump()
    }

    /** The outline sheet closed: forget a page it asked for that has not landed yet. */
    @MainThread
    fun dismissOutlinePaging() {
        if (outlinePageBudget > 0) {
            outlinePageBudget = 0
            if (!historyDemand) cancelHistory()
        }
    }

    /**
     * One page of older history on behalf of a jump (search hit, answer
     * navigation, quote source — SOF-66/67/68). Same bounded request as the
     * outline's "load earlier"; suspends until the page reached [uiState] or
     * nothing more can come. True when the rendered history changed.
     */
    @MainThread
    internal suspend fun loadOlderForJump(): Boolean {
        val start = uiState.value
        if (!start.hasMore || !transcriptVisible) return false
        loadOlderForOutline()
        val settled = withTimeoutOrNull(JUMP_PAGE_TIMEOUT_MS) {
            combine(uiState, historyPaging) { ui, paging -> ui to paging }.first { (ui, paging) ->
                ui.historyVersion != start.historyVersion || !ui.hasMore ||
                    paging.phase == ChatHistoryPagingState.Phase.Failed ||
                    paging.phase == ChatHistoryPagingState.Phase.Paused ||
                    paging.phase == ChatHistoryPagingState.Phase.Exhausted
            }
        }
        if (settled == null) {
            dismissOutlinePaging()
            return false
        }
        return settled.first.historyVersion != start.historyVersion
    }

    /**
     * History mode keeps the window's newest rows and pages in behind them.
     * Only the window's view mode changes: whether the reader follows the
     * tail stays what the transcript last published. A reader at the tail
     * stays one (the transcript republishes only on a change), so the next
     * rendered tail is still marked as displayed.
     */
    private fun enterHistoryMode() {
        val store = windowStore.value ?: return
        if (mutableJumpingLatest.value) return
        val previous = windowModeJob
        windowModeJob = uiScope.launch {
            previous?.join()
            withContext(workerContext) { store.setViewMode(MessageViewMode.History) }
        }
    }

    @MainThread
    fun readingViewportChanged(followsTail: Boolean, needsOlder: Boolean) {
        if (!transcriptVisible) return
        val changed = readerFollowsTail != followsTail
        readerFollowsTail = followsTail
        historyDemand = needsOlder
        val store = windowStore.value
        if (changed && !mutableJumpingLatest.value && store != null) {
            if (followsTail && store.state.value.requiresLatestReset) { jumpToLatest(); return }
            val previous = windowModeJob
            windowModeJob = uiScope.launch {
                previous?.join()
                withContext(workerContext) {
                    store.setViewMode(if (followsTail) MessageViewMode.Tail else MessageViewMode.History)
                }
            }
        }
        if (!needsOlder && (olderJob != null || mutableHistoryPaging.value.phase == ChatHistoryPagingState.Phase.Retrying)) {
            cancelHistory()
        }
        scheduleHistoryPump()
    }

    @MainThread
    fun historyLaidOut(version: Long, madeProgress: Boolean) {
        val old = lastHistoryLayout
        lastHistoryLayout = version to (madeProgress || (old?.first == version && old.second))
        acknowledgeHistoryLayout()
    }

    private fun acknowledgeHistoryLayout() {
        val layout = lastHistoryLayout ?: return
        val old = mutableHistoryPaging.value
        val next = old.laidOut(layout.first, layout.second)
        mutableHistoryPaging.value = next
        if (next != old) scheduleHistoryPump()
    }

    private fun scheduleHistoryPump() {
        if (historyPumpScheduled) return
        historyPumpScheduled = true
        uiScope.launch {
            yield()
            historyPumpScheduled = false
            pumpHistory()
        }
    }

    private fun pumpHistory() {
        val store = windowStore.value ?: return
        val window = store.state.value
        if (!started || !transcriptVisible || mutableJumpingLatest.value ||
            !(historyDemand || outlinePageBudget > 0) || !window.hasMore ||
            window.isSyncingTail || window.isLoadingMore || olderJob != null ||
            mutableHistoryPaging.value.phase != ChatHistoryPagingState.Phase.Idle) return
        // An outline page is bounded: this request is the one it asked for.
        val forOutline = !historyDemand && outlinePageBudget > 0
        val request = mutableHistoryPaging.value.begin()
        mutableHistoryPaging.value = request
        val gate = AtomicBoolean(true)
        historyGate = gate
        val cancellation = historyCancellation
        val modeChange = windowModeJob
        olderJob = uiScope.launch {
            cancellation?.join()
            modeChange?.join()
            if (!gate.get()) return@launch
            val outcome = withContext(workerContext) { store.fetchOlder(onBeforeApply = { gate.get() }) }
            if (mutableHistoryPaging.value.generation != request.generation) return@launch
            olderJob = null
            historyGate = null
            mutableHistoryPaging.value = mutableHistoryPaging.value.received(outcome, request.generation)
            if (forOutline && outcome is OlderLoadOutcome.Applied) outlinePageBudget = 0
            acknowledgeHistoryLayout()
            // Tail sync may have completed while olderJob blocked observer
            // pumps. An invalidated page has no layout callback to wake us.
            if (outcome == OlderLoadOutcome.Stopped(OlderLoadOutcome.StopReason.Invalidated) ||
                outcome == OlderLoadOutcome.Stopped(OlderLoadOutcome.StopReason.EpochReset)) {
                scheduleHistoryPump()
            }
            mutableHistoryPaging.value.retryDelayMillis?.let { milliseconds ->
                historyRetryJob = uiScope.launch {
                    delay(milliseconds)
                    mutableHistoryPaging.value = mutableHistoryPaging.value.retryElapsed(request.generation)
                    scheduleHistoryPump()
                }
            }
        }
    }

    private fun cancelHistory() {
        historyGate?.set(false)
        historyGate = null
        olderJob?.cancel()
        olderJob = null
        historyRetryJob?.cancel()
        historyRetryJob = null
        mutableHistoryPaging.value = mutableHistoryPaging.value.cancel()
        lastHistoryLayout = null
        windowStore.value?.let { store ->
            val previous = historyCancellation
            historyCancellation = uiScope.launch {
                previous?.join()
                withContext(workerContext) { store.cancelOlderLoad() }
            }
        }
    }

    @MainThread
    fun jumpToLatest() {
        if (!started || mutableJumpingLatest.value) return
        val store = windowStore.value ?: return
        cancelHistory()
        historyDemand = false
        outlinePageBudget = 0
        mutableJumpingLatest.value = true
        val cancellation = historyCancellation
        val modeChange = windowModeJob
        jumpJob = uiScope.launch {
            cancellation?.join()
            modeChange?.join()
            if (store.state.value.requiresLatestReset) {
                withContext(workerContext) { store.syncTail(ensureAfterCurrent = true, allowingHistoryReset = true) }
            }
            if (!started) return@launch
            if (store.state.value.requiresLatestReset) {
                mutableJumpingLatest.value = false
                jumpJob = null
                return@launch
            }
            withContext(workerContext) { store.setViewMode(MessageViewMode.Tail) }
            mutableJumpingLatest.value = false
            jumpJob = null
            readerFollowsTail = true
            mutableJumpToken.value += 1
        }
    }

    private suspend fun loadDetail() {
        try {
            sessionStore.loadSessionDetail(sessionId)
            detailLoadFailed.value = false
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            detailLoadFailed.value = true
        }
    }

    // ------------------------------------------------------------- composer --

    fun setComposerText(text: String) = setComposerText(text, text.length)

    /**
     * [setComposerText] with an explicit resting caret (mention insert lands
     * mid-draft); every other programmatic set rests at the tail. The caret
     * only moves when the text actually changes, so a same-text call never
     * teleports the user's caret.
     */
    private fun setComposerText(text: String, caret: Int) {
        if (importingShare.value) return
        // Fetch the RPC command list on the transition INTO slash mode (the
        // web refetches when the menu opens) — not on every keystroke, so a
        // wedged CLI cannot be hammered while the user types a command.
        val enteredSlashMode = SlashCommands.queryOf(text) != null &&
            SlashCommands.queryOf(composerDraft.value.text) == null
        if (text != composerDraft.value.text) {
            composerDraft.value = ComposerDraft(text, caret, caret)
        }
        if (enteredSlashMode) loadSlashCommands()
        draftJob?.cancel()
        val store = drafts ?: return
        draftJob = scope.launch {
            delay(draftSaveDebounceMs)
            runCatching { store.save(sessionId, text) }
        }
    }

    /**
     * User edit from the composer's TextFieldValue — one atomic text+caret
     * update, so detection never observes a transient text/selection mix.
     */
    fun onComposerChange(text: String, selectionStart: Int, selectionEnd: Int) {
        if (importingShare.value) return
        // Fetch the RPC command list on the transition INTO slash mode (the
        // web refetches when the menu opens) — not on every keystroke, so a
        // wedged CLI cannot be hammered while the user types a command.
        val enteredSlashMode = SlashCommands.queryOf(text) != null &&
            SlashCommands.queryOf(composerDraft.value.text) == null
        composerDraft.value = ComposerDraft(text, selectionStart, selectionEnd)
        if (enteredSlashMode) loadSlashCommands()
        if (Mentions.skillQueryOf(text, selectionStart, selectionEnd) != null) loadSkills()
        draftJob?.cancel()
        val store = drafts ?: return
        draftJob = scope.launch {
            delay(draftSaveDebounceMs)
            runCatching { store.save(sessionId, text) }
        }
    }

    /**
     * Raw text swap for paths that must bypass [setComposerText]'s guards
     * (share import) or skip its draft debounce (send-clear, prefill
     * restore) — keeps the caret resting at the tail.
     */
    private fun replaceComposerTextRaw(text: String) {
        if (text == composerDraft.value.text) return
        val tail = text.length
        composerDraft.value = ComposerDraft(text, tail, tail)
    }

    /** Commit the latest keystrokes before a share picker can reopen this session under a new ID. */
    suspend fun persistComposerDraft() {
        draftReady.await()
        draftJob?.cancelAndJoin()
        drafts?.save(sessionId, composerDraft.value.text)
    }

    /** Caller is the chat entry's Main-thread effect; cancellation preserves the inbox batch. */
    suspend fun importShare(
        share: PendingShare,
        complete: suspend (ShareImportFailure?) -> Unit = {},
        prepare: suspend (SharedFile) -> PrepareResult,
    ): ShareImportFailure? = shareImportMutex.withLock {
        check(share.canImport)
        importingShare.value = true
        try {
            if (share.id in importedShares) {
                complete(null)
                return@withLock null
            }
            draftReady.await()
            draftJob?.cancelAndJoin()
            if (share.text.isNotBlank() && share.id !in importedShareTexts) {
                val appended = drafts?.appendSharedText(sessionId, share.id, composerDraft.value.text, share.text)
                    ?: appendSharedText(composerDraft.value.text, share.text)
                replaceComposerTextRaw(appended)
                importedShareTexts += share.id
            }
            for (file in share.files) {
                if (file.id in importedSharedFiles) continue
                when (val result = prepare(file)) {
                    is PrepareResult.Ready -> {
                        attachments.add(result.attachment)
                        importedSharedFiles += file.id
                    }
                    is PrepareResult.TooLarge -> return@withLock ShareImportFailure(file.id, SharedFileStatus.TooLarge).also { complete(it) }
                    is PrepareResult.Unreadable -> return@withLock ShareImportFailure(file.id, SharedFileStatus.Unreadable).also { complete(it) }
                }
            }
            importedShares += share.id
            complete(null)
            composerFocusRequest.value += 1
            null
        } finally {
            importingShare.value = false
        }
    }

    /**
     * Scratchlist "Send to composer" (B-M4d): insert [text] into the composer
     * — an empty composer takes it verbatim, an existing draft keeps its
     * words and the entry lands on a new line (the entry itself stays on the
     * scratchlist, like the web's promote-to-composer).
     */
    fun insertComposerText(text: String) {
        if (text.isBlank()) return
        val current = composerDraft.value.text
        setComposerText(if (current.isBlank()) text else "${current.trimEnd()}\n$text")
    }

    /**
     * Scratchlist "In die Warteschlange" promote (SOF-75, web
     * `handlePromoteToQueue`): stage every entry attachment through the chat
     * upload pipeline (a hub scratchlist path is not a valid send path), then
     * deliver the entry text as a durable-queue send. Returns true when the
     * hub accepted — the caller removes the entry; false keeps it, retryable.
     */
    suspend fun sendScratchlistEntryToQueue(entry: ScratchlistEntry): Boolean {
        val text = entry.text.trim()
        if (text.isEmpty() && entry.attachments.isEmpty()) return false
        val fetcher = scratchlistBlobFetcher
        val staged = if (entry.attachments.isEmpty() || fetcher == null) {
            null
        } else {
            ScratchlistPromoter.stageForQueueSend(
                sessionId,
                entry.attachments,
                fetcher,
                queueStagingUploader,
                queueStagingDeleter,
            ) ?: run {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistPromoteStagingFailed))
                return false
            }
        }
        val accepted = performSend(
            text = text,
            localId = localIdGenerator(),
            createdAt = now(),
            deliveryMode = DELIVERY_QUEUE,
            attachments = staged?.takeIf { it.isNotEmpty() },
            isRetry = false,
        )
        if (accepted) scratchlistMode.value = false
        return accepted
    }

    /**
     * Scratchlist "Ins Eingabefeld" promote (SOF-75, web
     * `handlePromoteToComposer`): the entry text lands in the composer (see
     * [insertComposerText]) and every attachment rehydrates as a fresh
     * composer pick (hub blob fetch → the tray re-uploads through the normal
     * chat pipeline). Copy, not move — the entry itself stays. Scratchlist
     * mode is left first so the next Send delivers the promoted draft instead
     * of re-parking it (web flushSync exit order). The rehydration is
     * registered synchronously, before any suspension, so Send and park are
     * gated on it from the first frame (see [promoteRehydrationPending]).
     */
    fun promoteScratchlistEntryToComposer(entry: ScratchlistEntry) {
        scratchlistMode.value = false
        insertComposerText(entry.text)
        val fetcher = scratchlistBlobFetcher
        val preparer = scratchlistPickPreparer
        if (fetcher == null || preparer == null || entry.attachments.isEmpty()) return
        // Atomic read-modify-write: overlapping promotions finish on worker
        // threads, and a plain `value -= n` could leave the flag stuck on.
        promoteRehydrationPending.update { it + entry.attachments.size }
        scope.launch {
            try {
                val picks = ScratchlistPromoter.rehydrateToComposer(sessionId, entry.attachments, fetcher, preparer)
                picks.forEach { attachments.add(it) }
                if (picks.size < entry.attachments.size) {
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistRehydratePartial))
                }
            } finally {
                promoteRehydrationPending.update { it - entry.attachments.size }
            }
        }
    }

    /**
     * Scratchlist "Park from composer" (B-M4d + attachment migration,
     * SOF-75): the current draft becomes a scratchlist entry and the composer
     * clears only after the hub accepts, so a failed park cannot lose the
     * draft. Ready attachment chips migrate into hub scratchlist storage
     * first (their chat upload paths are not valid entry attachments); any
     * rejection frees the migrated hub blobs so a retry can re-migrate from
     * the intact chips. The launch snapshot (text + chip ids) is re-validated
     * after the migration (web `composerParkSnapshotUnchanged`): a draft
     * edited while the POSTs ran aborts the park instead of splitting it into
     * an old-text entry plus a chip-less composer.
     */
    fun parkComposerDraft() {
        val store = scratchlist ?: return
        if (!parkPending.compareAndSet(false, true)) return
        if (attachments.hasUnsettled()) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.AttachmentsUploading))
            parkPending.set(false)
            return
        }
        // A park mid-rehydration would split the promoted draft: the entry
        // keeps the text while the fetched chips land in the next draft.
        if (promoteRehydrationPending.value > 0) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.PromotedAttachmentsLoading))
            parkPending.set(false)
            return
        }
        val text = composerDraft.value.text
        val chips = attachments.parkableChips()
        if (text.isBlank() && chips.isEmpty()) {
            parkPending.set(false)
            return
        }
        scope.launch {
            try {
                // 1. Migrate Ready chips into hub scratchlist storage; the
                //    tray stays untouched until the entry write is accepted.
                val migrated = mutableListOf<ScratchlistAttachment>()
                var migrationFailed = false
                for (chip in chips) {
                    val uploaded = try {
                        store.uploadAttachment(sessionId, chip.filename, chip.bytes, chip.mimeType)
                    } catch (cancellation: CancellationException) {
                        // Holder cancellation mid-migration (leaving chat):
                        // blobs uploaded so far are unreferenced — free them
                        // before the cancellation propagates (they count
                        // against the session's byte quota).
                        if (migrated.isNotEmpty()) freeMigratedBlobs(store, migrated)
                        throw cancellation
                    } catch (_: Exception) {
                        null
                    }
                    val attachment = (uploaded as? ScratchlistUploadResult.Uploaded)?.attachment
                    if (attachment == null) migrationFailed = true else migrated += attachment
                }
                if (migrationFailed) {
                    freeMigratedBlobs(store, migrated)
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistParkFailed))
                    return@launch
                }
                // 2. Validate the launch snapshot before the irreversible
                //    entry write: text, chip ids, or a new chip still
                //    settling — any change aborts the park (blobs freed,
                //    nothing written, the whole draft stays retryable).
                val snapshotChanged = composerDraft.value.text != text ||
                    attachments.hasUnsettled() ||
                    attachments.parkableChips().map { it.id } != chips.map { it.id }
                if (snapshotChanged) {
                    freeMigratedBlobs(store, migrated)
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistParkFailed))
                    return@launch
                }
                // 3. Persist the entry (text + migrated attachments).
                val created = try {
                    store.createEntry(sessionId, text, migrated)
                } catch (cancellation: CancellationException) {
                    // Cancelled while the entry POST is suspended: an entry
                    // that did not persist leaves the blobs unreferenced.
                    freeMigratedBlobs(store, migrated)
                    throw cancellation
                }
                when (created) {
                    is ScratchlistCreateResult.Created -> {
                        // Clear only when the draft is still what we parked:
                        // the POST itself can race another edit — keep a
                        // diverged draft whole (its chips' uploads stay
                        // referenced, so nothing orphans).
                        if (composerDraft.value.text == text) {
                            setComposerText("")
                            attachments.removeParked(chips.map { it.id }.toSet())
                        }
                        _events.tryEmit(ChatEvent.Notice(ChatNotice.DraftParked))
                    }
                    ScratchlistCreateResult.AtCap -> {
                        freeMigratedBlobs(store, migrated)
                        _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistFull))
                    }
                    is ScratchlistCreateResult.Failed -> {
                        freeMigratedBlobs(store, migrated)
                        _events.tryEmit(ChatEvent.Notice(ChatNotice.ScratchlistParkFailed))
                    }
                }
            } finally {
                parkPending.set(false)
            }
        }
    }

    /**
     * Rejected park: drop the migrated hub blobs so a retry re-migrates from
     * the chips. Runs under [NonCancellable] — the owning scope may already
     * be cancelling, and every delete must still reach the hub.
     */
    private suspend fun freeMigratedBlobs(store: SessionScratchlist, migrated: List<ScratchlistAttachment>) {
        if (migrated.isEmpty()) return
        withContext(NonCancellable) {
            migrated.forEach { attachment ->
                try {
                    store.deleteAttachment(sessionId, attachment.id)
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // Best-effort.
                }
            }
        }
    }

    /** Dropdown tap: replace the slash token with `/name ` ready for arguments. */
    fun selectSlashCommand(command: SlashCommand) {
        setComposerText("/${command.name} ")
    }

    /**
     * Mention dropdown tap: replace the active `@word` at the composer caret
     * with the suggestion's insert text (web `applySuggestion` — whole-word
     * swap + trailing space, cursor landing after the insertion). Replacing
     * the word closes the menu.
     */
    fun selectMentionSuggestion(suggestion: MentionSuggestion) {
        val draft = composerDraft.value
        val edit = Mentions.applySuggestion(draft.text, draft.selectionStart, draft.selectionEnd, suggestion.insertText)
        setComposerText(edit.text, edit.cursorPosition)
    }

    /**
     * Schedule-picker selection / clock-button clear (B-M16b). Mirrors the
     * web SessionChat `updatePendingSchedule`: every call — including clears
     * — bumps [pendingScheduleRevision], and absolute picks also arm an
     * expiry auto-clear (a pick whose instant passes stops highlighting the
     * clock instead of silently scheduling into the past; a within-grace
     * past pick — still valid at validation time — clears immediately, the
     * web's exact `remaining <= 0` behavior). Presets are send-relative and
     * never expire on a timer.
     *
     * Mutual exclusion (wire: `scheduledAt` excludes attachments): arming a
     * pick while the tray holds any chip is REJECTED here. The clock button
     * disables with a non-empty tray, but the picker panel can stay open
     * across an attachment add and the share-import path can drop a file in
     * while a pick is armed — the ViewModel transition is the gate the UI
     * gates only mirror; [sendMessage] validates again before consuming.
     * Clearing is always allowed.
     */
    fun setPendingSchedule(pending: PendingSchedule?) {
        // Fast path: apply inline while uncontended so UI callbacks (and the
        // JVM tests driving them) stay synchronous. When the edit-restore
        // coroutine holds the lock, queue behind it on the holder scope.
        if (scheduleMutex.tryLock()) {
            try {
                applyPendingScheduleLocked(pending)
            } finally {
                scheduleMutex.unlock()
            }
        } else {
            scope.launch { scheduleMutex.withLock { applyPendingScheduleLocked(pending) } }
        }
    }

    /**
     * The transition itself — caller must hold [scheduleMutex]. Atomic by
     * construction: the value swap, the revision bump and the expiry-job
     * registration happen with no interleaving point between them.
     */
    private fun applyPendingScheduleLocked(pending: PendingSchedule?) {
        if (pending != null && attachments.items.value.isNotEmpty()) return
        pendingScheduleExpiryJob?.cancel()
        pendingScheduleExpiryJob = null
        mutablePendingSchedule.value = pending
        val armedRevision = pendingScheduleRevision.incrementAndGet()
        if (!ScheduleSend.shouldAutoClearPendingSchedule(pending)) return
        val ms = (pending as PendingSchedule.Absolute).ms
        val remaining = ms - now()
        if (remaining <= 0) {
            mutablePendingSchedule.value = null
            return
        }
        pendingScheduleExpiryJob = scope.launch {
            delay(remaining)
            // Revision guard: only the timer armed by the CURRENT pick may
            // clear it. A timer that lost a race (or an obsolete restore)
            // sees a newer revision and no-ops instead of clobbering.
            scheduleMutex.withLock {
                if (pendingScheduleRevision.get() != armedRevision) return@withLock
                mutablePendingSchedule.value = null
                pendingScheduleRevision.incrementAndGet()
            }
        }
    }

    /**
     * `GET /skills` once per screen on the first `$` (a failed fetch retries
     * on the next one); RPC failure is silent — no skill rows, like the web.
     */
    private fun loadSkills() {
        if (skillFetch.value is SkillFetch.Loading || skillFetch.value is SkillFetch.Loaded) return
        skillFetch.value = SkillFetch.Loading
        scope.launch {
            skillFetch.value = try {
                val response = api.getSkills(sessionId)
                val skills = response.skills
                if (response.success && skills != null) SkillFetch.Loaded(skills) else SkillFetch.Failed
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                SkillFetch.Failed
            }
        }
    }

    /**
     * `GET /slash-commands` once per screen (near-static list; a failed fetch
     * retries on the next `/`). RPC failure is silent — the metadata names
     * still populate the menu, like the web's builtin fallback.
     */
    private fun loadSlashCommands() {
        if (slashFetch.value is SlashFetch.Loading || slashFetch.value is SlashFetch.Loaded) return
        slashFetch.value = SlashFetch.Loading
        scope.launch {
            slashFetch.value = try {
                val response = api.getSlashCommands(sessionId)
                val commands = response.commands
                if (response.success && commands != null) SlashFetch.Loaded(commands) else SlashFetch.Failed
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                SlashFetch.Failed
            }
        }
    }

    /**
     * Submit the composer. A plain Send follows the hub's follow-up default
     * (`deliveryMode: "default"`, SOF-63 — `messageDelivery.ts` semantics;
     * hubs that do not advertise `followUpDefault` get `"queue"`). The
     * long-press menu overrides it for this one message: [steer] delivers
     * into the active turn, [queue] holds it until the turn ends
     * (attachments may ride a steer, only `scheduledAt` excludes them).
     *
     * Ready attachments are consumed into `SendMessageRequest.attachments`;
     * an unsettled chip (uploading/failed) blocks the send with a notice.
     * Text may be empty when attachments exist (wire: text OR attachments).
     *
     * B-M16b: a pending schedule resolves here, at the send instant (web
     * `resolvePendingSchedule(pending, Date.now())`) — presets are relative to
     * the Send tap. A pending pick also downgrades a steer long-press to
     * queue: the wire forbids `scheduledAt` + steer and the web forces the
     * send intent to 'default' while a schedule is pending. The pick is
     * cleared with the draft once the send consumes it.
     */
    fun sendMessage(steer: Boolean = false, queue: Boolean = false) {
        if (sendInFlight.value || importingShare.value) return
        if (attachments.hasUnsettled()) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.AttachmentsUploading))
            return
        }
        // Promoted attachments are still rehydrating: the text alone must
        // not go out (and must not park text-only either).
        if (promoteRehydrationPending.value > 0) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.PromotedAttachmentsLoading))
            return
        }
        // Web `shouldRouteToScratchlist` (SOF-75): in scratchlist mode Send
        // parks the draft (tap, steer and queue alike — the web interceptor
        // runs before any intent handling). A pending schedule keeps the real
        // send contract instead of parking.
        if (scratchlistSendRouting(scratchlistMode.value, schedulePending = mutablePendingSchedule.value != null)) {
            parkComposerDraft()
            return
        }
        val typedText = composerDraft.value.text.trim()
        val scheduledAt = ScheduleSend.resolvePendingSchedule(mutablePendingSchedule.value, now())
        // Mutual exclusion, checked BEFORE the draft clears or the tray
        // consumes: a scheduled send cannot carry attachments on the wire,
        // and the pre-consume order keeps both recoverable — the chips stay
        // in the tray and the draft keeps its text so the operator can drop
        // one side and re-tap Send. (Reaching performSend with the combo
        // would throw on its invariant before a recoverable row exists.)
        if (scheduledAt != null && attachments.items.value.isNotEmpty()) {
            _events.tryEmit(ChatEvent.Notice(ChatNotice.ScheduleAttachmentConflict))
            return
        }
        val attachmentMetadata = attachments.consume()
        if (typedText.isEmpty() && attachmentMetadata == null) return
        // SOF-66: Zitate gehen beim Senden als Markdown-Zitate vor den Text;
        // ein Slash-Befehl bleibt unverändert und behält die Chips.
        val text = quotes.composeForSend(typedText)
        // Web `resolveMessageDeliveryMode`: a scheduled send always queues.
        val intent = when {
            scheduledAt != null -> DELIVERY_QUEUE
            steer -> DELIVERY_STEER
            queue -> DELIVERY_QUEUE
            else -> DELIVERY_DEFAULT
        }
        replaceComposerTextRaw("")
        // 分歧 (same intent as the web, Android-native restore): the web
        // clears the pick in SessionChat only after the send is accepted and
        // restores it on failure; the Android failed row already carries wire
        // `scheduledAt` and `retryFailedMessage` re-fires with it — the retry
        // IS the restore — so clearing at dispatch loses nothing.
        setPendingSchedule(null)
        draftJob?.cancel()
        sendInFlight.value = true
        scope.launch {
            try {
                drafts?.let { runCatching { it.clear(sessionId) } }
                // A scheduled /clear|/new goes out as a queued message like any
                // other scheduled text (web gates the shortcut the same way).
                if (attachmentMetadata == null && scheduledAt == null &&
                    (text == "/clear" || text == "/new") &&
                    sessionStore.sessionDetail(sessionId).first()?.metadata?.capabilities?.concurrentClients == true) {
                    sendInFlight.value = true
                    try {
                        val result = api.clearConversation(sessionId)
                        emitSuperseded(result.sessionId)
                    } catch (cancellation: CancellationException) {
                        throw cancellation
                    } catch (error: Exception) {
                        replaceComposerTextRaw(text)
                        _events.tryEmit(ChatEvent.Notice(ChatNotice.ReopenFailed(error.message)))
                    } finally { sendInFlight.value = false }
                    return@launch
                }
                val deliveryMode = if (intent == DELIVERY_DEFAULT && !supportsFollowUpDefault()) {
                    DELIVERY_QUEUE
                } else {
                    intent
                }
                performSend(
                    text = text,
                    localId = localIdGenerator(),
                    createdAt = now(),
                    deliveryMode = deliveryMode,
                    attachments = attachmentMetadata,
                    scheduledAt = scheduledAt,
                    isRetry = false,
                )
            } finally { sendInFlight.value = false }
        }
    }

    /**
     * The screen is going away for good (holder `onCleared`, not a config
     * change): un-sent uploads are discarded after a best-effort hub delete.
     * Attachments deliberately do not persist in drafts v1.
     */
    fun discardAttachments() {
        attachments.discardAllDetached()
    }

    /** Tap-to-retry on a failed optimistic row: re-fires the send with the same localId. */
    fun retryFailedMessage(localId: String) {
        if (sendInFlight.value) return
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages
                .firstOrNull { it.localId == localId && it.status == MessageStatus.Failed }
                ?: return@launch
            val payload = sendPayloadOf(row) ?: return@launch
            performSend(
                text = payload.text,
                localId = localId,
                createdAt = row.createdAt,
                // A retry cannot prove the original turn is still live —
                // steer degrades to queue (web `getRetryDeliveryMode`).
                deliveryMode = "queue",
                attachments = payload.attachments,
                scheduledAt = row.wire.scheduledAt,
                isRetry = true,
            )
        }
    }

    private class SendPayload(val text: String, val attachments: List<AttachmentMetadata>?)

    /** Extract text + attachments from an optimistic user row's wire content. */
    private fun sendPayloadOf(row: WindowMessage): SendPayload? {
        val inner = row.wire.content.objOrNull?.get("content").objOrNull ?: return null
        val text = inner["text"].stringOrNull ?: return null
        val attachments = inner["attachments"].arrayOrNull?.let { array ->
            runCatching {
                HapiJson.decodeFromJsonElement(ListSerializer(AttachmentMetadata.serializer()), array)
            }.getOrNull()
        }?.takeIf { it.isNotEmpty() }
        return SendPayload(text, attachments)
    }

    /**
     * Optimistic send pipeline. Returns true when the hub accepted the send
     * (directly or after an inactive-session resume) — the scratchlist
     * promote-to-queue contract for deleting the entry.
     */
    private suspend fun performSend(
        text: String,
        localId: String,
        createdAt: Long,
        deliveryMode: String,
        attachments: List<AttachmentMetadata>? = null,
        scheduledAt: Long? = null,
        isRetry: Boolean,
    ): Boolean {
        // Wire constraint (SendMessageRequestSchema): scheduled sends exclude
        // attachments (and steer). No Android surface can produce the combo
        // today — this trips loudly if a scheduled-send UI ever forgets it.
        check(scheduledAt == null || attachments.isNullOrEmpty()) {
            "scheduled sends cannot carry attachments"
        }
        sendInFlight.value = true
        try {
            val store = awaitWindowStore()
            if (isRetry) {
                store.updateStatus(localId, MessageStatus.Sending)
            } else {
                store.appendOptimistic(
                    localId = localId,
                    text = text,
                    attachments = attachments,
                    scheduledAt = scheduledAt,
                    // The hub stores a `default` send as a queued row.
                    deliveryMode = if (deliveryMode == DELIVERY_DEFAULT) DELIVERY_QUEUE else deliveryMode,
                    createdAt = createdAt,
                )
            }
            val request = SendMessageRequest(
                text = text,
                localId = localId,
                attachments = attachments,
                scheduledAt = scheduledAt,
                deliveryMode = deliveryMode,
            )
            return try {
                api.sendMessage(sessionId, request)
                store.updateStatus(localId, successStatus())
                true
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                if (error.isSessionInactive()) {
                    resumeAndRetry(store, request, localId)
                } else {
                    store.updateStatus(localId, MessageStatus.Failed)
                    false
                }
            }
        } finally {
            sendInFlight.value = false
        }
    }

    /** Queued while a turn is active, sent otherwise (web `onMutate` successStatus). */
    private fun successStatus(): MessageStatus =
        if (currentSessionState().thinking) MessageStatus.Queued else MessageStatus.Sent

    /**
     * `session_inactive` recovery (web `resolveSessionId` semantics,
     * `router.tsx`): one `POST /resume`, then retry the send against the id
     * the hub returns. A different id supersedes this session — seed the new
     * window from this one, migrate the draft, retarget the optimistic row,
     * and tell the screen to renavigate. Returns the retry's outcome.
     */
    private suspend fun resumeAndRetry(
        store: MessageWindowStore,
        request: SendMessageRequest,
        localId: String,
    ): Boolean {
        val targetSessionId = try {
            api.resumeSession(sessionId, currentDetail()?.permissionMode).sessionId
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            store.updateStatus(localId, MessageStatus.Failed)
            _events.tryEmit(ChatEvent.Notice(ChatNotice.ResumeFailed))
            return false
        }

        val optimisticRow = store.state.value.messages.firstOrNull { it.localId == localId }
        var targetStore = store
        if (targetSessionId != sessionId) {
            messageWindows.seed(sessionId, targetSessionId)
            targetStore = messageWindows.open(targetSessionId)
            if (optimisticRow != null) {
                // Seeding copies rows across, but make the hand-off explicit:
                // the pending row must live in the target window only.
                targetStore.appendOptimistic(optimisticRow)
                store.removeMessage(localId)
            }
            drafts?.let { runCatching { it.move(sessionId, targetSessionId) } }
        }

        // Resume succeeded: reflect activity locally, refresh the list row.
        sessionStore.updateDetailLocal(sessionId) { it.copy(active = true) }
        sessionStore.scheduleRefresh()

        var accepted = false
        try {
            api.sendMessage(targetSessionId, request)
            targetStore.updateStatus(localId, successStatus())
            accepted = true
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            targetStore.updateStatus(localId, MessageStatus.Failed)
        }
        if (targetSessionId != sessionId) {
            emitSuperseded(targetSessionId)
        }
        return accepted
    }

    /**
     * Confirm-free stop of the active turn (SOF-60): `POST /abort` with the
     * notice up at once, `force-stop` after 5 s or when the abort cannot
     * reach the agent. See [StopSessionController].
     */
    fun abortSession() = stopController.stop()

    /** The notice's "Stopp erzwingen" / "Erneut versuchen". */
    fun forceStopSession() = stopController.force()

    fun dismissStopNotice() = stopController.dismiss()

    /** Web `inactiveSessionCanResume`: a Claude session with a path resumes on its next message. */
    private fun canKillProcess(): Boolean {
        val detail = currentDetail()
        val summary = sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        val flavor = currentFlavor()
        val path = detail?.metadata?.path ?: summary?.metadata?.path
        return (flavor == null || flavor == "claude") && !path.isNullOrBlank()
    }

    // ---------------------------------------------------------- session ops --

    /** `PATCH /sessions/:id` rename — optimistic name in the store, rolled forward on failure. */
    fun renameSession(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        scope.launch {
            try {
                sessionStore.renameSession(sessionId, trimmed)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.RenameFailed(error.message)))
            }
        }
    }

    /** `PATCH /sessions/:id {name:null}` — remove the custom name, back to the auto-generated title. */
    fun clearSessionName() {
        scope.launch {
            try {
                sessionStore.renameSession(sessionId, null)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.RenameFailed(error.message)))
            }
        }
    }

    /** Explicit hub-owned `metadata.translateInput` wins; absent ⇒ the hub default (web parity). */
    private fun effectiveTranslateInput(explicit: Boolean?, hubDefault: Boolean): Boolean = explicit ?: hubDefault

    /** Best-effort feature discovery; a failure (or an older hub) leaves the toggle hidden. */
    private suspend fun loadFeatures() {
        var available = false
        try {
            available = api.getFeatures().inputTranslationAvailable
            mutableInputTranslationAvailable.value = available
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // Hidden unless the session already has translation on.
        }
        try {
            val settings = api.getHubSettings()
            applyHubSettings(settings)
            // Sessions without an explicit choice follow the hub default.
            if (available) translateInputByDefault.value = settings.translateInputByDefault
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            // Mutes stay unknown; sends ask again for the follow-up default.
        }
    }

    private fun applyHubSettings(settings: HubSettingsResponse) {
        mutableHubSettings.value = settings
        followUpDefaultSupport = settings.followUpDefault != null
    }

    /**
     * Web `hubSupportsFollowUpDefault`: hubs that advertise `followUpDefault`
     * accept `deliveryMode: 'default'`; others reject it, so those sends
     * queue. A failed probe queues this send and asks again next time.
     */
    private suspend fun supportsFollowUpDefault(): Boolean {
        followUpDefaultSupport?.let { return it }
        return try {
            val settings = api.getHubSettings()
            applyHubSettings(settings)
            settings.followUpDefault != null
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            false
        }
    }

    // ------------------------------------------------- mute / archive / tasks --

    /**
     * Mute this session's notifications (SOF-39): `PUT /api/hub-settings
     * {mute:{target:'session', key, until}}`; a duration without ms = until
     * turned off. The answer replaces [hubSettings].
     */
    fun muteSession(duration: ChatMute.Duration) {
        val until = duration.ms?.let { now() + it }
        updateMute(until = until, unmute = false)
    }

    /** Lift this session's own mute (`until: 'off'`). */
    fun unmuteSession() {
        updateMute(until = null, unmute = true)
    }

    private fun updateMute(until: Long?, unmute: Boolean) {
        if (!muteOpPending.compareAndSet(false, true)) return
        scope.launch {
            try {
                applyHubSettings(api.updateNotificationMute("session", sessionId, until, unmute))
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.MuteFailed(shortErrorMessage(error))))
            } finally {
                muteOpPending.set(false)
            }
        }
    }

    /**
     * `POST /archive` from the chat menu: stops the running session; the
     * chat stays open and turns inactive through the session events.
     */
    fun archiveSession() {
        if (!sessionOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                sessionStore.archiveSession(sessionId)
                try {
                    sessionStore.loadSessionDetail(sessionId)
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // The session events bring the inactive state anyway.
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ArchiveFailed(shortErrorMessage(error))))
            } finally {
                sessionOpPending.value = false
            }
        }
    }

    // ------------------------------------------------- fork / rewind / branch --

    /** A row menu or the chat menu picked a history action. */
    fun onHistoryAction(action: HistoryAction) {
        when (action) {
            is HistoryAction.Fork -> forkFlow.openFork(action.messageLocalId)
            is HistoryAction.Rewind -> forkFlow.openRewind(action.messageLocalId)
            is HistoryAction.Branch -> openBranch(action.point)
        }
    }

    /** The rewind cut the transcript: drop the window and load the new tail. */
    private suspend fun reloadAfterRewind() {
        _events.tryEmit(ChatEvent.Notice(ChatNotice.Rewound))
        val store = windowStore.value ?: return
        withContext(workerContext) {
            store.clear()
            runCatching { store.syncTail() }
        }
        uiScope.launch {
            readerFollowsTail = true
            mutableJumpToken.value += 1
        }
    }

    fun openBranch(point: BranchPoint) {
        if (mutableBranchDialog.value?.pending == true) return
        mutableBranchDialog.value = BranchDialogUi(point)
        loadClaudeCatalog()
    }

    fun closeBranch() {
        if (mutableBranchDialog.value?.pending == true) return
        mutableBranchDialog.value = null
    }

    /**
     * `POST /branch` (SOF-36). This fork only runs Claude Code, so the branch
     * is always a Claude session; null [model] = "Standardmodell". [boundary]
     * matters only for a message point. On success the new session opens.
     */
    fun submitBranch(model: String?, boundary: String, workspace: String, instruction: String) {
        val dialog = mutableBranchDialog.value ?: return
        if (dialog.pending) return
        val text = instruction.trim()
        if (text.isEmpty()) return
        val hasPoint = dialog.point.messageLocalId != null || dialog.point.messageId != null
        val options = BranchConversationRequest(
            requestId = "",
            agent = "claude",
            instruction = text,
            messageLocalId = dialog.point.messageLocalId,
            messageId = dialog.point.messageId,
            boundary = boundary.takeIf { hasPoint },
            model = model?.takeIf { it.isNotBlank() },
            workspace = workspace,
        )
        val requestId = branchAttempt?.takeIf { it.first == options }?.second ?: UUID.randomUUID().toString()
        branchAttempt = options to requestId
        mutableBranchDialog.value = dialog.copy(pending = true, error = null)
        scope.launch {
            try {
                val result = api.branchConversation(sessionId, options.copy(requestId = requestId))
                branchAttempt = null
                mutableBranchDialog.value = null
                result.warning?.takeIf { it.isNotBlank() }?.let {
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.BranchWarning(it)))
                }
                _events.tryEmit(ChatEvent.OpenSession(result.sessionId))
            } catch (cancellation: CancellationException) {
                mutableBranchDialog.update { it?.copy(pending = false) }
                throw cancellation
            } catch (error: Exception) {
                mutableBranchDialog.update { it?.copy(pending = false, error = shortErrorMessage(error) ?: "") }
            }
        }
    }

    /**
     * Stop one background task (SOF-49). The row shows "Wird beendet…" until
     * the hub's next task snapshot drops it; a failure keeps the row with a
     * short error line (the hub's `error` text, never a raw body).
     */
    fun stopBackgroundTask(taskId: String) {
        if (backgroundTaskStops.value[taskId]?.stopping == true) return
        backgroundTaskStops.update { it + (taskId to BackgroundTaskStopState(stopping = true)) }
        scope.launch {
            try {
                api.stopBackgroundTask(sessionId, taskId)
            } catch (cancellation: CancellationException) {
                backgroundTaskStops.update { it - taskId }
                throw cancellation
            } catch (error: Exception) {
                backgroundTaskStops.update {
                    it + (taskId to BackgroundTaskStopState(stopping = false, error = shortErrorMessage(error)))
                }
            }
        }
    }

    /**
     * Flips hub-owned `metadata.translateInput` (`PATCH /sessions/:id`). On
     * success the cached detail is updated locally, then refetched (web
     * invalidates the session query); the session-updated SSE carries the
     * same truth. Failures (e.g. 400 without a provider) surface as
     * [ChatNotice.TranslateInputFailed].
     */
    fun toggleTranslateInput() {
        if (!translateTogglePending.compareAndSet(false, true)) return
        val enabled = !effectiveTranslateInput(currentDetail()?.metadata?.translateInput, translateInputByDefault.value)
        scope.launch {
            try {
                api.setSessionTranslateInput(sessionId, enabled)
                sessionStore.updateDetailLocal(sessionId) { detail ->
                    detail.metadata?.let { detail.copy(metadata = it.copy(translateInput = enabled)) } ?: detail
                }
                try {
                    sessionStore.loadSessionDetail(sessionId)
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // The local update stands until SSE/next load brings server truth.
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.TranslateInputFailed(error.message)))
            } finally {
                translateTogglePending.set(false)
            }
        }
    }

    /** `DELETE /sessions/:id` — [ChatEvent.SessionDeleted] on success; 409 while active. */
    fun deleteSession() {
        if (!sessionOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                sessionStore.deleteSession(sessionId)
                _events.tryEmit(ChatEvent.SessionDeleted)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                val notice = if (error is ApiError && error.status == 409) {
                    ChatNotice.DeleteConflictActive
                } else {
                    ChatNotice.DeleteFailed(error.message)
                }
                _events.tryEmit(ChatEvent.Notice(notice))
            } finally {
                sessionOpPending.value = false
            }
        }
    }

    /**
     * `POST /reopen` for an inactive session. A superseding id gets the same
     * treatment as the send-resume path: window seed + draft move +
     * [ChatEvent.SessionSuperseded]. 422 (metadata incomplete) surfaces via
     * [formatReopenError].
     */
    fun reopenSession() {
        if (!sessionOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                val response = sessionStore.reopenSession(sessionId)
                if (response.sessionId != sessionId) {
                    messageWindows.seed(sessionId, response.sessionId)
                    drafts?.let { runCatching { it.move(sessionId, response.sessionId) } }
                    emitSuperseded(response.sessionId)
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ReopenFailed(formatReopenError(error))))
            } finally {
                sessionOpPending.value = false
            }
        }
    }

    // ----------------------------------------------------------- queued bar --

    /**
     * Cancel one queued message: optimistic removal, `DELETE`; an `invoked`
     * answer means the agent already consumed it — ingest the authoritative
     * row as sent (web `useCancelQueuedMessage`). Errors restore the row.
     */
    fun cancelQueuedMessage(messageId: String) {
        scope.launch { cancelQueuedInternal(messageId) }
    }

    /** @return the cancel verdict: `"cancelled"`, `"invoked"`, or null on guard/error. */
    private suspend fun cancelQueuedInternal(messageId: String): String? {
        val store = awaitWindowStore()
        val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return null
        if (!canActOnQueuedRow(row)) return null
        if (!queuedOpPending.compareAndSet(expect = false, update = true)) return null
        val localId = row.localId ?: row.id
        store.removeMessage(localId)
        return try {
            val response = api.cancelMessage(sessionId, messageId)
            val invokedMessage = response.message
            if (response.status == "invoked" && invokedMessage != null) {
                store.appendOptimistic(invokedMessage.asWindowMessage(MessageStatus.Sent))
            } else if (response.status == "busy") {
                store.appendOptimistic(row.copy(status = MessageStatus.Indeterminate))
                runCatching { store.reconcileQueuedState() }
            }
            response.status
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            store.appendOptimistic(row)
            _events.tryEmit(ChatEvent.Notice(ChatNotice.CancelQueuedFailed(error.message)))
            null
        } finally {
            queuedOpPending.value = false
        }
    }

    fun retryIndeterminateMessage(messageId: String) {
        if (!queuedOpPending.compareAndSet(expect = false, update = true)) return
        scope.launch {
            try {
                val response = api.retryIndeterminateMessage(sessionId, messageId)
                val message = response.message
                if (response.status == "invoked" && message != null) {
                    val localId = message.localId
                    val invokedAt = message.invokedAtOrNull
                    if (localId != null && invokedAt != null) {
                        awaitWindowStore().markConsumed(listOf(localId), invokedAt)
                    }
                }
                if (response.status == "retried" || response.status == "already-queued") {
                    response.localId?.let { awaitWindowStore().markRequeued(listOf(it)) }
                } else if (response.status == "not-found") {
                    awaitWindowStore().removeMessage(messageId)
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.CancelQueuedFailed("Message is no longer available")))
                } else if (response.status == "retry-unavailable") {
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.CancelQueuedFailed("Delivery is still being resolved")))
                }
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.CancelQueuedFailed(error.message)))
            } finally {
                queuedOpPending.value = false
            }
        }
    }

    /**
     * Edit = cancel + prefill composer (kept when the operator typed
     * meanwhile). B-M16b: a future `scheduledAt` re-arms the pending schedule
     * as an absolute pick so a re-send keeps (or adjusts) the fire time;
     * past/null clears it so the re-send goes out immediately (web
     * `computeEditPendingSchedule`). The restore is guarded by the schedule
     * revision, like the web's `pendingScheduleRevisionAtEdit` check in
     * `onEdit`: every schedule interaction bumps the revision, so a pick —
     * or a pick and an explicit clear of it — re-made while the cancel
     * round-trip is in flight wins over the restore even when the slot's
     * value lands back where it started (value equality cannot see that).
     * The restore is also skipped (with a notice) when the attachment tray
     * is non-empty — a schedule cannot carry attachments on the wire and
     * the clock button is disabled while the tray is non-empty, so
     * re-arming would arm a state the operator can neither see nor clear,
     * and the send would crash on the scheduledAt+attachments invariant.
     */
    fun editQueuedMessage(messageId: String) {
        // Snapshot on the calling thread: a single atomic read — any
        // schedule interaction after the tap (pick, clear, expiry) bumps the
        // revision and must win over the restore below.
        val revisionAtEdit = pendingScheduleRevision.get()
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return@launch
            val preview = queuedPreview(row)
            val editText = preview.text.ifEmpty { preview.attachmentNames.joinToString(", ") }
            val restoredSchedule = ScheduleSend.computeEditPendingSchedule(row.wire.scheduledAt, now())
            val composerAtEdit = composerDraft.value.text
            when (cancelQueuedInternal(messageId)) {
                "cancelled" -> {
                    if (composerDraft.value.text == composerAtEdit) {
                        setComposerText(editText)
                    } else {
                        _events.tryEmit(ChatEvent.Notice(ChatNotice.QueuedEditKeptDraft))
                    }
                    // Check + restore as one critical section, serialized
                    // against picker picks and expiry timers by the same
                    // mutex the transitions hold.
                    scheduleMutex.withLock {
                        if (pendingScheduleRevision.get() != revisionAtEdit) return@withLock
                        if (restoredSchedule != null && attachments.items.value.isNotEmpty()) {
                            _events.tryEmit(ChatEvent.Notice(ChatNotice.QueuedEditScheduleDropped))
                        } else {
                            applyPendingScheduleLocked(restoredSchedule)
                        }
                    }
                }
                "invoked" -> _events.tryEmit(ChatEvent.Notice(ChatNotice.QueuedAlreadyDelivered))
                else -> Unit
            }
        }
    }

    /**
     * Steer one queued message into the active turn. Non-optimistic: the
     * `messages-consumed` event settles the row (web `useSteerQueuedMessage`);
     * an `invoked` answer reconciles a missed consume.
     */
    fun steerQueuedMessage(messageId: String) = steerQueuedRow(messageId, immediate = false)

    /** "Now": like Steer, but the running tools move to the background instead of being waited for. */
    fun deliverQueuedMessageNow(messageId: String) = steerQueuedRow(messageId, immediate = true)

    private fun steerQueuedRow(messageId: String, immediate: Boolean) {
        scope.launch {
            val store = awaitWindowStore()
            val row = store.state.value.messages.firstOrNull { it.id == messageId } ?: return@launch
            if (!canActOnQueuedRow(row) || row.wire.scheduledAt != null) return@launch
            if (!queuedOpPending.compareAndSet(expect = false, update = true)) return@launch
            try {
                val response = api.steerMessage(sessionId, messageId, immediate)
                when (response.status) {
                    "failed" -> _events.tryEmit(
                        ChatEvent.Notice(ChatNotice.SteerFailed(response.error)),
                    )
                    "invoked" -> {
                        val message = response.message
                        val invokedLocalId = message?.localId
                        val invokedAt = message?.invokedAtOrNull
                        if (invokedLocalId != null && invokedAt != null) {
                            store.markConsumed(listOf(invokedLocalId), invokedAt)
                        }
                    }
                    else -> Unit // "steered": messages-consumed removes the row.
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.SteerFailed(error.message)))
            } finally {
                queuedOpPending.value = false
            }
        }
    }

    private fun canActOnQueuedRow(row: WindowMessage): Boolean {
        val hasServerEcho = row.localId == null || row.id != row.localId
        return hasServerEcho && !queuedOpPending.value
    }

    private class QueuedPreview(val text: String, val attachmentNames: List<String>)

    private fun queuedPreview(row: WindowMessage): QueuedPreview {
        val normalized = normalizeDecryptedMessage(row.wire) as? NormalizedMessage.User
            ?: return QueuedPreview("", emptyList())
        return QueuedPreview(
            text = normalized.text.trim(),
            attachmentNames = normalized.attachments?.map { it.filename } ?: emptyList(),
        )
    }

    private fun buildQueuedRows(
        window: MessageWindowState,
        opPending: Boolean,
        thinking: Boolean,
        deliverNowSupported: Boolean,
        withdrawSupported: Boolean,
    ): List<QueuedRowUi> {
        val queued = window.messages.filter { it.isQueuedForInvocation }
        // Web `sortQueuedMessages`: immediate first (submission order), then
        // scheduled by fire time.
        val sorted = queued.sortedWith(
            compareBy<WindowMessage> { it.wire.scheduledAt != null }
                .thenBy { it.wire.scheduledAt ?: it.createdAt },
        )
        return sorted.map { row ->
            val preview = queuedPreview(row)
            val hasServerEcho = row.localId == null || row.id != row.localId
            val awaitingAgent = thinking && row.status == MessageStatus.Indeterminate && row.wire.deliveryPending
            val indeterminate = row.status == MessageStatus.Indeterminate && !awaitingAgent
            // Only newer runners can take back a row the turn already holds (web `canWithdraw`).
            val canAct = hasServerEcho && !opPending && (!awaitingAgent || withdrawSupported)
            QueuedRowUi(
                id = row.id,
                localId = row.localId,
                text = preview.text,
                attachmentNames = preview.attachmentNames,
                scheduledAt = row.wire.scheduledAt,
                canAct = canAct,
                canSteer = canAct && thinking && row.wire.scheduledAt == null
                    && row.status != MessageStatus.Indeterminate,
                indeterminate = indeterminate,
                awaitingAgent = awaitingAgent,
                canDeliverNow = deliverNowSupported && hasServerEcho && !opPending && thinking
                    && row.wire.scheduledAt == null && !indeterminate,
            )
        }
    }

    // ---------------------------------------------------------- permissions --

    /**
     * Apply one permission decision. Wire bodies match the web
     * `PermissionFooter`/`AskUserQuestionFooter`/`RequestUserInputFooter`
     * exactly; 404/409 from the hub mean the request already settled
     * elsewhere — surfaced as a benign [PermissionRowOverride.AlreadyHandled].
     */
    fun resolvePermission(requestId: String, action: PermissionAction) {
        if (permissionOverrides.value.containsKey(requestId)) return
        permissionOverrides.update { it + (requestId to PermissionRowOverride.Resolving) }
        scope.launch {
            try {
                when (action) {
                    PermissionAction.Deny -> api.denyPermission(sessionId, requestId)
                    PermissionAction.Abort -> api.denyPermission(sessionId, requestId, decision = "abort")
                    else -> api.approvePermission(sessionId, requestId, approveBody(requestId, action))
                }
                // Success: stay `Resolving`; the agentState patch clears the
                // pending request and the pipeline prunes the override.
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                if (error is ApiError && (error.status == 404 || error.status == 409)) {
                    permissionOverrides.update { it + (requestId to PermissionRowOverride.AlreadyHandled) }
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionAlreadyHandled))
                } else {
                    permissionOverrides.update { it - requestId }
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.PermissionRequestFailed(error.message)))
                }
                // Refresh session detail (`agentState.requests`) best-effort so a
                // permission that settled elsewhere or via a timed-out POST clears
                // even when SSE is down or lagged.
                scope.launch(workerContext) {
                    runCatching { sessionStore.loadSessionDetail(sessionId) }
                }
            }
        }
    }

    private fun approveBody(requestId: String, action: PermissionAction): ApprovePermissionRequest {
        val flavor = currentFlavor()
        val request = currentDetail()?.agentState?.requests?.get(requestId)
        val toolName = request?.tool
        val codexUx = isCodexPermissionUx(flavor, toolName)
        return when (action) {
            PermissionAction.Allow ->
                if (codexUx) ApprovePermissionRequest(decision = "approved")
                else ApprovePermissionRequest()

            PermissionAction.AllowForSession ->
                if (flavor == "claude") {
                    val command = if (toolName == "Bash") {
                        getInputStringAny(request?.arguments, listOf("command", "cmd"))
                    } else {
                        null
                    }
                    val toolIdentifier = if (toolName == "Bash" && command != null) {
                        "Bash($command)"
                    } else {
                        toolName ?: ""
                    }
                    ApprovePermissionRequest(allowTools = listOf(toolIdentifier))
                } else {
                    ApprovePermissionRequest(decision = "approved_for_session")
                }

            PermissionAction.AllowAllEdits -> ApprovePermissionRequest(mode = "acceptEdits")

            is PermissionAction.FlatAnswers -> ApprovePermissionRequest(
                answers = buildJsonObject {
                    action.answers.forEach { (key, values) ->
                        put(key, JsonArray(values.map(::JsonPrimitive)))
                    }
                },
            )

            is PermissionAction.NestedAnswers -> ApprovePermissionRequest(
                answers = buildJsonObject {
                    action.answers.forEach { (key, values) ->
                        put(
                            key,
                            buildJsonObject {
                                put("answers", buildJsonArray { values.forEach { add(JsonPrimitive(it)) } })
                            },
                        )
                    }
                },
            )

            PermissionAction.Deny, PermissionAction.Abort ->
                error("deny actions do not build approve bodies")
        }
    }

    // ---------------------------------------------------- Codex plan actions --

    private fun buildCodexPlanActions(
        detail: Session?, operations: CodexPlanOperations, busy: Boolean,
    ): CodexPlanActions = CodexPlanActions(
        proposalId = detail?.agentState?.codexPlanProposalId?.takeIf {
            detail.active && detail.metadata?.flavor == "codex"
                && detail.metadata?.capabilities?.concurrentClients == true
                && it !in operations.implementedPlanIds
                && it !in operations.continuedPlanIds
        },
        pendingPlanId = operations.pendingPlanId,
        disabled = busy || detail?.thinking == true,
        errors = operations.errors,
    )

    // Re-read live inputs for callbacks; a combined StateFlow can lag a UI tap.
    private fun currentCodexPlanActions() = buildCodexPlanActions(
        sessionStore.currentDetail(sessionId), codexPlanOperations.value,
        sendInFlight.value || configOpPending.value,
    )

    fun implementCodexPlan(planId: String) {
        val previous = codexPlanOperations.value
        if (!currentCodexPlanActions().forPlan(planId).canAct) return
        if (!codexPlanOperations.compareAndSet(previous, previous.copy(
                pendingPlanId = planId, errors = previous.errors - planId,
            ))) return
        scope.launch {
            try {
                try {
                    api.implementCodexPlan(sessionId, planId)
                    // Acceptance wins over a failed or temporarily stale refresh.
                    codexPlanOperations.update { it.copy(implementedPlanIds = it.implementedPlanIds + planId) }
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (error: Exception) {
                    val serverMessage = (error as? ApiError)?.body?.let {
                        runCatching { HapiJson.parseToJsonElement(it).objOrNull?.get("error").stringOrNull }.getOrNull()
                    }
                    codexPlanOperations.update {
                        it.copy(errors = it.errors + (planId to CodexPlanFailure(serverMessage ?: error.message)))
                    }
                }
                // Another client may have consumed/withdrawn the proposal, even
                // after a failure. Refresh without resubmitting an uncertain POST.
                try {
                    sessionStore.loadSessionDetail(sessionId)
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) {
                    // Keep the last state; SSE/reconnection will refresh later.
                }
            } finally {
                codexPlanOperations.update { it.copy(pendingPlanId = null) }
            }
        }
    }

    fun continueCodexPlan(planId: String) {
        if (!currentCodexPlanActions().forPlan(planId).canAct) return
        codexPlanOperations.update {
            it.copy(continuedPlanIds = it.continuedPlanIds + planId, errors = it.errors - planId)
        }
        composerFocusRequest.update { it + 1 }
    }

    // ---------------------------------------------------------------- config --

    /**
     * Web's terminal-control flag (SessionChat.tsx:996):
     * `controlledByUser && !concurrentClients` — shared-clients sessions
     * report the flag but keep remote config switching.
     */
    private fun terminalControlled(detail: Session?): Boolean =
        detail?.agentState?.controlledByUser == true && detail?.metadata?.capabilities?.concurrentClients != true

    /**
     * `POST /permission-mode` with an optimistic detail flip; server truth on
     * error. Inactive sessions stay switchable (web parity — the send path
     * auto-resumes); only copilot sessions under local terminal control lose
     * the switcher (web withholds the callback, SessionChat.tsx:2159-2163).
     */
    fun setPermissionMode(mode: PermissionMode) {
        if (currentFlavor() == "copilot" && terminalControlled(currentDetail())) return
        runConfigChange(
            optimistic = { it.copy(permissionMode = mode.wireId) },
            call = { api.setPermissionMode(sessionId, mode.wireId) },
        )
    }

    /**
     * SOF-56: a locally driven Claude session takes model/effort only at
     * spawn; the hub answers 409, so the switch is withheld (web hides it).
     */
    private fun modelLocked(detail: Session?): Boolean =
        (detail?.metadata?.flavor ?: currentFlavor()) == "claude" && terminalControlled(detail)

    /** `POST /model` — null clears back to the agent default. */
    fun setModel(model: String?) {
        if (modelLocked(currentDetail())) return
        runConfigChange(
            optimistic = { it.copy(model = model) },
            call = { api.setModel(sessionId, model) },
        )
    }

    /**
     * Effort switch, flavor-routed: claude → `POST /effort`; codex/opencode →
     * `POST /model-reasoning-effort`. Null clears.
     */
    fun setEffort(effort: String?) {
        if (modelLocked(currentDetail())) return
        val usesReasoningEffort = currentFlavor() == "codex" || currentFlavor() == "opencode"
        runConfigChange(
            optimistic = {
                if (usesReasoningEffort) it.copy(modelReasoningEffort = effort) else it.copy(effort = effort)
            },
            call = {
                if (usesReasoningEffort) {
                    api.setModelReasoningEffort(sessionId, effort)
                } else {
                    api.setEffort(sessionId, effort)
                }
            },
        )
    }

    /** Fetch the model catalog for the picker (codex per session, claude per machine). */
    fun loadModelOptions() {
        if (currentFlavor() == "claude") {
            loadClaudeCatalog()
            return
        }
        if (currentFlavor() != "codex") return
        if (codexModels.value is CodexModels.Loading || codexModels.value is CodexModels.Loaded) return
        codexModels.value = CodexModels.Loading
        scope.launch {
            codexModels.value = try {
                val response = api.getSessionCodexModels(sessionId)
                val models = response.models
                if (response.success && models != null) {
                    CodexModels.Loaded(models)
                } else {
                    _events.tryEmit(ChatEvent.Notice(ChatNotice.ModelsLoadFailed(response.error)))
                    CodexModels.Failed
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ModelsLoadFailed(error.message)))
                CodexModels.Failed
            }
        }
    }

    private fun runConfigChange(optimistic: (Session) -> Session, call: suspend () -> Unit) {
        if (!configOpPending.compareAndSet(expect = false, update = true)) return
        sessionStore.updateDetailLocal(sessionId, optimistic)
        scope.launch {
            try {
                call()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // Roll back by rolling forward to server truth (an SSE patch
                // may have moved other fields since the optimistic write).
                runCatching { sessionStore.loadSessionDetail(sessionId) }
                _events.tryEmit(ChatEvent.Notice(ChatNotice.ConfigUpdateFailed(error.message)))
            } finally {
                configOpPending.value = false
            }
        }
    }

    private fun loadClaudeCatalog() {
        if (claudeCatalogRequested) return
        val machineId = currentDetail()?.metadata?.machineId
            ?: sessionStore.sessions.value.firstOrNull { it.id == sessionId }?.metadata?.machineId
            ?: return
        claudeCatalogRequested = true
        scope.launch {
            try {
                val response = api.getMachineClaudeModels(machineId)
                claudeCatalog.value = if (response.success) response.availableModels.orEmpty() else emptyList()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // Presets stay; the next sheet opening asks again.
            } finally {
                if (claudeCatalog.value.isEmpty()) claudeCatalogRequested = false
            }
        }
    }

    private fun buildConfigUi(
        detail: Session?,
        summary: SessionSummary?,
        models: CodexModels,
        claudeModels: List<ClaudeModelSummary>,
    ): SessionConfigUi {
        val flavor = detail?.metadata?.flavor ?: summary?.metadata?.flavor
        val model = detail?.model
        val modelOptions: List<CatalogOption>?
        var modelOptionsLoading = false
        var effort: String? = null
        var effortOptions: List<CatalogOption>? = null

        when (flavor) {
            "claude" -> {
                modelOptions = ModelCatalog.claudeCatalogModelOptions(claudeModels, model)
                effort = detail?.effort
                effortOptions = ModelCatalog.claudeEffortOptions(
                    effort,
                    ModelCatalog.claudeEffortLevels(claudeModels, model),
                    ModelCatalog.claudeDefaultEffort(claudeModels, model),
                )
            }
            "codex" -> {
                when (models) {
                    is CodexModels.Loaded -> {
                        modelOptions = models.models.map { summaryRow ->
                            CatalogOption(
                                value = summaryRow.id,
                                label = summaryRow.displayName + if (summaryRow.isDefault) " · default" else "",
                            )
                        }
                        val selected = models.models.firstOrNull { it.id == model }
                            ?: models.models.firstOrNull { it.isDefault }
                        val efforts = selected?.supportedReasoningEfforts.orEmpty()
                        if (efforts.isNotEmpty()) {
                            effort = detail?.modelReasoningEffort
                            effortOptions = listOf(CatalogOption(null, "Default")) + efforts.map { level ->
                                CatalogOption(level, level.replaceFirstChar { it.uppercaseChar() })
                            }
                        }
                    }
                    is CodexModels.Loading -> {
                        modelOptions = emptyList()
                        modelOptionsLoading = true
                    }
                    else -> modelOptions = emptyList()
                }
            }
            else -> modelOptions = null // Generic fallback: hide the picker.
        }

        return SessionConfigUi(
            flavor = flavor,
            active = detail?.active ?: summary?.active ?: false,
            controlledByUser = terminalControlled(detail),
            permissionMode = detail?.permissionMode,
            permissionModes = PermissionModes.forFlavor(flavor),
            model = model,
            modelOptions = modelOptions,
            modelOptionsLoading = modelOptionsLoading,
            effort = effort,
            effortOptions = effortOptions,
            modelLocked = flavor == "claude" && terminalControlled(detail),
        )
    }

    /**
     * History pages carry the main thread only (SOF-210), so an Agent card
     * scrolled in from history has no steps. Opening its process fetches the
     * agent's newest steps; once merged, the block gains its children.
     */
    suspend fun loadSubagentMessages(parentToolUseId: String) {
        val store = awaitWindowStore()
        withContext(workerContext) { store.loadSubagentMessages(parentToolUseId) }
    }

    // ------------------------------------------------------------- internals --

    private suspend fun awaitWindowStore(): MessageWindowStore =
        windowStore.filterNotNull().first()

    private fun currentDetail(): Session? =
        sessionStore.currentDetail(sessionId)

    private fun currentFlavor(): String? =
        currentDetail()?.metadata?.flavor
            ?: sessionStore.sessions.value.firstOrNull { it.id == sessionId }?.metadata?.flavor

    private class SessionLiveState(
        val active: Boolean,
        val thinking: Boolean,
        val canDeliverNow: Boolean = false,
        val canWithdraw: Boolean = false,
    )

    private fun currentSessionState(): SessionLiveState {
        val detail = currentDetail()
        if (detail != null) return SessionLiveState(detail.active, detail.thinking)
        val summary = sessionStore.sessions.value.firstOrNull { it.id == sessionId }
        return SessionLiveState(summary?.active ?: false, summary?.thinking ?: false)
    }

    private fun sessionStateFlow() = combine(
        sessionStore.sessionDetail(sessionId),
        summaryFlow(),
    ) { detail, summary ->
        SessionLiveState(
            active = detail?.active ?: summary?.active ?: false,
            thinking = detail?.thinking ?: summary?.thinking ?: false,
            canDeliverNow = detail?.metadata?.capabilities?.immediateSteer == true && !terminalControlled(detail),
            canWithdraw = detail?.metadata?.capabilities?.withdrawSteer == true && !terminalControlled(detail),
        )
    }

    private fun summaryFlow() = sessionStore.sessions
        .map { list -> list.firstOrNull { it.id == sessionId } }
        .distinctUntilChanged()

    private fun flavorFlow() = combine(sessionStore.sessionDetail(sessionId), summaryFlow()) { detail, summary ->
        detail?.metadata?.flavor ?: summary?.metadata?.flavor
    }.distinctUntilChanged()

    private suspend fun restoreDraft() {
        if (draftReady.isCompleted) return
        try {
            val draft = drafts?.load(sessionId)
            if (composerDraft.value.text.isEmpty() && draft != null) replaceComposerTextRaw(draft)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Ordinary chat remains usable when local draft storage fails.
        } finally {
            draftReady.complete(Unit)
        }
    }

    private fun pipelineInputs(values: Array<Any?>): PipelineInputs {
        @Suppress("UNCHECKED_CAST")
        return PipelineInputs(
            window = values[0] as MessageWindowState,
            detail = values[1] as Session?,
            summary = values[2] as SessionSummary?,
            machines = values[3] as List<Machine>,
            detailLoadFailed = values[4] as Boolean,
            permissionOverrides = values[5] as Map<String, PermissionRowOverride>,
            translateInputByDefault = values[6] as Boolean,
        )
    }

    // ------------------------------------------------------------- pipeline --

    private fun initialState() = ChatUiState(
        sessionId = sessionId,
        header = ChatHeaderUi(title = sessionId.take(8), subtitle = null, active = false, thinking = false),
        flavor = null,
        basePath = null,
        blocks = emptyList(),
        permissionOverrides = emptyMap(),
        hasMore = false,
        isLoadingOlder = false,
        isSyncingTail = true,
        isInitialLoading = true,
        loadFailed = false,
        warning = null,
        tailRevision = 0,
    )

    private fun buildUiState(inputs: PipelineInputs): ChatUiState {
        val window = inputs.window

        // Queued-not-yet-invoked rows belong to the composer bar, not the
        // thread — shared predicate with the window store, like the web.
        val visibleMessages = window.messages.filter { !it.isQueuedForInvocation }

        val normalized = ArrayList<NormalizedMessage>(visibleMessages.size)
        val seen = HashSet<String>(visibleMessages.size * 2)
        for (message in visibleMessages) {
            if (!seen.add(message.id)) continue
            val cached = normalizeCache[message.id]
            if (cached != null && cached.source === message) {
                cached.normalized?.let(normalized::add)
                continue
            }
            // Re-attach the window row's client-side status after normalizing
            // the bare wire (web parity: `normalize.ts` copies `message.status`
            // onto the normalized row). Without this, failed sends never render
            // as failed and tap-to-retry can't trigger. Memo-safe: status
            // changes always allocate a new row instance (B-M2c contract).
            val bare = normalizeDecryptedMessage(message.wire)
            val rowStatus = message.status
            val next = if (bare is NormalizedMessage.User && rowStatus != null) {
                bare.copy(status = rowStatus.wire)
            } else {
                bare
            }
            normalizeCache[message.id] = NormalizeCacheEntry(message, next)
            next?.let(normalized::add)
        }
        normalizeCache.keys.retainAll(seen)

        val agentState = inputs.detail?.agentState
        val reduced = reduceChatBlocks(normalized, agentState)
        // Outline entries come from the same reduced tree the transcript
        // renders; user blocks survive projection untouched, so every
        // entry's target block keeps its row and position in the list.
        val outlineItems = buildConversationOutline(reduced.blocks)
        // Before projection: the visible blocks below drop tool results and
        // children, but the status derivation needs both (web parity).
        val sessionStatus = buildSessionStatusData(
            goal = reduced.latestGoal,
            tasks = inputs.detail?.todos,
            blocks = reduced.blocks,
            backgroundTasks = liveBackgroundTasks(inputs.detail, inputs.summary),
        )
        val visibleBlocks = buildVisibleChatBlocks(
            filterEmptyReasoning(reduced.blocks),
            ToolGroupingOptions(hasMoreMessages = window.hasMore, previousGroups = previousGroups),
        )
        previousGroups = visibleBlocks.filterIsInstance<ToolGroupBlock>()
        inspection.update(visibleBlocks, window.epoch)
        val sources = visibleBlocks.mapNotNull { block ->
            when (block) {
                is AgentTextBlock -> block.text
                is AgentReasoningBlock -> block.text
                is ToolCallBlock -> planProposalMarkdown(block.tool)
                else -> null
            }
        }.toSet()
        // buildUiState runs on pipelineDispatcher, before these rows reach UI.
        markdownCache.prepare(sources - previousMarkdownSources)
        previousMarkdownSources = sources

        prunePermissionOverrides(agentState, inputs.permissionOverrides)

        val isEmpty = visibleBlocks.isEmpty()
        // syncGeneration 0 = no tail sync has even begun (the moment between
        // open and syncTail) — still "loading", never a flash of empty state.
        val syncSettled = !window.isSyncingTail && window.syncGeneration > 0
        val flavor = inputs.detail?.metadata?.flavor ?: inputs.summary?.metadata?.flavor
        // Composer-strip context readout rides the session-level usage
        // projection; the window falls back to a flavor/model estimate when
        // the usage signal omits one.
        val contextUsage = ContextUsage.indicator(
            usage = reduced.latestUsage,
            sessionModel = inputs.detail?.model,
            flavor = flavor,
        )
        val historyGate = HistoryGateInput(
            metadata = inputs.detail?.metadata,
            active = inputs.detail?.active ?: inputs.summary?.active ?: false,
            thinking = inputs.detail?.thinking ?: inputs.summary?.thinking ?: false,
            activeTurnStartedAt = inputs.summary?.activeTurnStartedAt ?: inputs.detail?.activeTurnStartedAt,
            controlledByUser = terminalControlled(inputs.detail),
            browsingHistory = window.requiresLatestReset,
        )
        return ChatUiState(
            sessionId = sessionId,
            header = buildHeader(inputs),
            flavor = flavor,
            basePath = inputs.detail?.metadata?.path ?: inputs.summary?.metadata?.path,
            blocks = transcriptProjection.project(visibleBlocks),
            messageAggregates = aggregateResponseGroups(visibleBlocks),
            processSteps = visibleBlocks.filterIsInstance<ToolCallBlock>().filter(::opensToolProcess)
                .associate { it.id to it.children.size },
            permissionOverrides = inputs.permissionOverrides,
            hasMore = window.hasMore,
            isLoadingOlder = window.isLoadingMore,
            isSyncingTail = window.isSyncingTail,
            isInitialLoading = isEmpty && !syncSettled && window.warning == null,
            loadFailed = isEmpty && syncSettled &&
                (window.warning != null || inputs.detailLoadFailed),
            warning = window.warning,
            tailRevision = window.tailRevision,
            historyVersion = window.historyVersion,
            messagesVersion = window.messagesVersion,
            requiresLatestReset = window.requiresLatestReset,
            readThroughRevision = window.readThroughRevision,
            renderedReadState = SessionReadState.merge(inputs.detail?.readState, inputs.summary?.readState),
            contextUsage = contextUsage,
            conversationOutline = outlineItems,
            sessionStatus = sessionStatus,
            historyActions = buildHistoryActions(visibleBlocks, historyGate),
            canForkSession = canForkSession(historyGate),
            canBranchSession = inputs.detail?.metadata?.machineId != null &&
                !isConversationHistoryBlocked(inputs.detail?.metadata),
        )
    }

    // Web's assistant-ui drops blank reasoning parts; hide them before native
    // presentation too, including in nested agent processes.
    private fun filterEmptyReasoning(blocks: List<ChatBlock>): List<ChatBlock> =
        blocks.filterNot { it is AgentReasoningBlock && it.text.isBlank() }.onEach { block ->
            if (block is ToolCallBlock && block.children.isNotEmpty()) {
                block.children = filterEmptyReasoning(block.children)
            }
        }

    /** A settled request (gone from `agentState.requests`) drops its override. */
    private fun prunePermissionOverrides(
        agentState: AgentState?,
        overrides: Map<String, PermissionRowOverride>,
    ) {
        if (overrides.isEmpty()) return
        // A missing agentState means the detail is (re)loading, not that the
        // requests settled — never prune on absence of evidence.
        if (agentState == null) return
        val pendingIds = agentState.requests?.keys ?: emptySet()
        val stale = overrides.keys.filter { it !in pendingIds }
        if (stale.isEmpty()) return
        permissionOverrides.update { current -> current - stale.toSet() }
    }

    private fun buildHeader(inputs: PipelineInputs): ChatHeaderUi {
        val detail = inputs.detail
        val summary = inputs.summary

        // Detail first — the fresher source once loaded (this pipe patches it
        // live); a detail without usable metadata falls through to the list
        // summary, then to the id prefix (`getSessionTitle` cascade).
        val title = detail?.let(::detailTitle)
            ?: summary?.let(SessionListViewModel::sessionTitle)
            ?: sessionId.take(8)

        val flavor = detail?.metadata?.flavor ?: summary?.metadata?.flavor
        val machineId = detail?.metadata?.machineId ?: summary?.metadata?.machineId
        val machineLabel = machineId?.let { id ->
            val metadata = inputs.machines.firstOrNull { it.id == id }?.metadata
            metadata?.displayName?.takeIf { it.isNotBlank() } ?: metadata?.host ?: id.take(8)
        }
        val worktree = (detail?.metadata?.worktree ?: summary?.metadata?.worktree)
            ?.let { it.name.ifBlank { it.branch } }
        val subtitle = listOfNotNull(flavor?.let(Flavors::label), machineLabel, worktree)
            .takeIf { it.isNotEmpty() }
            ?.joinToString(" · ")

        return ChatHeaderUi(
            title = title,
            subtitle = subtitle,
            flavor = flavor,
            name = detail?.metadata?.name ?: summary?.metadata?.name,
            active = detail?.active ?: summary?.active ?: false,
            thinking = detail?.thinking ?: summary?.thinking ?: false,
            thinkingSince = workingSince(detail, summary),
            translateInput = effectiveTranslateInput(detail?.metadata?.translateInput, inputs.translateInputByDefault),
            terminalSupported = detail?.metadata?.capabilities?.terminal ?: true,
            flavorLabel = flavor?.let(Flavors::label),
            location = listOfNotNull(machineLabel, worktree).takeIf { it.isNotEmpty() }?.joinToString(" · "),
        )
    }

    /**
     * Start of the work the header shows as running, or null at rest. The
     * list patch keeps both starts current; the detail patch ignores them by
     * contract, so the summary goes first (web parity, `resolveWorkingSince`).
     */
    private fun workingSince(detail: Session?, summary: SessionSummary?): Long? {
        val active = detail?.active ?: summary?.active ?: false
        val thinking = detail?.thinking ?: summary?.thinking ?: false
        val background = (detail?.backgroundTaskCount ?: summary?.backgroundTaskCount ?: 0) > 0
        if (!active || !(thinking || background)) return null
        val turnStartedAt = if (thinking) summary?.activeTurnStartedAt ?: detail?.activeTurnStartedAt else null
        return turnStartedAt ?: if (summary != null) summary.workStartedAt else detail?.workStartedAt
    }

    /** Detail title cascade; null when the metadata carries nothing usable. */
    private fun detailTitle(detail: Session): String? {
        val metadata = detail.metadata ?: return null
        metadata.name?.takeIf { it.isNotEmpty() }?.let { return it }
        metadata.summary?.text?.takeIf { it.isNotEmpty() }?.let { return it }
        return metadata.path.split('/').lastOrNull { it.isNotEmpty() }
    }

    private companion object {
        /** Web-equivalent render batching for the pipeline (the "sample(100ms)"). */
        const val PIPELINE_INTERVAL_MS: Long = 100
        /** A jump waits this long for one page of older history (SOF-67/68). */
        const val JUMP_PAGE_TIMEOUT_MS: Long = 20_000

        const val DRAFT_SAVE_DEBOUNCE_MS: Long = 300

        /** Cold-open auto-retry exponential backoff ladder: 2s / 4s / 8s / 16s / 30s. */
        val DEFAULT_COLD_OPEN_RETRY_DELAYS_MS: List<Long> = listOf(
            2_000L,
            4_000L,
            8_000L,
            16_000L,
            30_000L,
        )

        /** Cost refreshes follow session changes, but at most this often. */
        const val COST_MIN_INTERVAL_MS: Long = 5_000

        /** Wire `deliveryMode` values (`SendMessageRequestSchema`). */
        const val DELIVERY_DEFAULT = "default"
        const val DELIVERY_QUEUE = "queue"
        const val DELIVERY_STEER = "steer"

        fun Exception.isSessionInactive(): Boolean =
            this is ApiError && status == 409 && code == "session_inactive"

        /**
         * Codex-style approval UX (`PermissionFooter.isCodexSession`): codex
         * family or cursor flavor, or a codex-dialect tool name.
         */
        fun isCodexPermissionUx(flavor: String?, toolName: String?): Boolean =
            Flavors.isCodexFamily(flavor) ||
                flavor == "cursor" ||
                toolName?.let { name ->
                    name.startsWith("Codex") || name.startsWith("Gemini") ||
                        name.startsWith("OpenCode") || name.startsWith("Copilot") ||
                        name.startsWith("Cursor")
                } == true
    }
}
