/**
 * Sync Engine for HAPI Telegram Bot (Direct Connect)
 *
 * In the direct-connect architecture:
 * - hapi-hub is the hub (Socket.IO + REST)
 * - hapi CLI connects directly to the hub (no relay)
 * - No E2E encryption; data is stored as JSON in SQLite
 */

import { SessionCostTracker, type SessionCost } from './sessionCost'
import { type SessionReadStateRequest, isKnownFlavor, isRemovedFlavor, isRunnableFlavor, matchesClaudeSessionId, isLiveLifecycleState, isSteeringSupportedForSession, hasActiveSteeringTurn, MACHINE_CAPABILITIES, type LocalResumeTarget, type ResumableSession, type SessionEndReason } from '@hapi/protocol'
import {
    cliBinaryUpdatedOnDisk,
    isMachineCapabilitySkewed,
} from '@hapi/protocol/runnerCapabilities'
import type { AbortChunkedUploadResponse, InitChunkedUploadRequest, InitChunkedUploadResponse, MessageContextResponse, MessageDeliveryMode, MessagesResponse, QueuedStateResponse, RewindConversationErrorCode, SlashCommandsResponse, UploadChunkResponse } from '@hapi/protocol/apiTypes'
import { FORK_PREVIEW_TAIL_ROWS, type ForkBoundary, type ForkBoundaryErrorCode, type ForkPreviewRequest, type ForkPreviewResponse, type ForkPreviewRow } from '@hapi/protocol/forkBoundary'
import type { UsageQueryAgent, UsageQueryAgentSettings, UsageQueryResult, UsageQuerySettingsResponse, UsageQueryTemplate } from '@hapi/protocol/usageQuery'
import type { ForceStopOutcome, ScheduledStop, ScheduledStopTrigger, SteerQueuedMessageResponse } from '@hapi/protocol/schemas'
import type { ListLocalSessionsRpcResponse, LocalSessionFlavor } from '@hapi/protocol/localTranscript'
import type { AgentFlavor, AssistantStream, BackgroundTask, CodexCollaborationMode, DecryptedMessage, ExternalRef, PermissionMode, Session, SyncEvent } from '@hapi/protocol/types'
import { hasConversationMessageContent, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { Server } from 'socket.io'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BranchConversationRequest, BranchConversationResponse, WorkspaceDeletePathRequest, WorkspaceDeletePathResponse, WorkspaceWriteFileRequest, WorkspaceWriteFileResponse } from '@hapi/protocol/apiTypes'
import { branchSessionId, buildBranchPrompt } from './branchTranscript'
import type { Store, CancelQueuedMessageResult } from '../store'
import type { StoredMessage } from '../store/types'
import type {
    MessageContentSearchMatch,
    SessionContentSearchOrder,
    SessionMessageContentSearchResult
} from '../store/messageContentSearch'
import type { HapiSessionExportResult } from '@hapi/protocol/sessionExport'
import type { RpcRegistry } from '../socket/rpcRegistry'
import { clearAgentTerminalBuffer } from '../socket/agentTerminalBuffer'
import type { SSEManager } from '../sse/sseManager'
import { toAttachedJob } from '../store/sessionJobs'
import {
    buildJobTerminalWakePrompt,
    buildJobWakeLocalId,
    isTerminalJobStatus,
    waitUntilSessionActive,
} from './sessionJobWake'

import { isUserInputMessage } from '../store/sessionUserActivity'
import { EventPublisher, type SyncEventListener } from './eventPublisher'
import { MachineCache, type Machine } from './machineCache'
import { MessageService, type RetryIndeterminateMessageResult } from './messageService'
import { createTitleSuggestionService, type TitleSuggestionService } from './titleSuggestion'
import { createInputTranslationService, type InputTranslationService } from './inputTranslation'
import { createPromptTitle } from './promptTitle'
import { resolveForkBoundary, resolveRewindBoundary, invokedTailSeq, type ResolvedBoundary } from './forkBoundary'
import { buildForkSessionSummary } from './forkSessionSummary'
import { isMachineSpawnPreallocatedStub } from '../store/sessions'
import {
    RpcGateway,
    RpcTargetMissingError,
    RunnerStopRpcError,
    type FileSearchOptions,
    type RpcCommandResponse,
    type RpcDeleteUploadResponse,
    type RpcGeneratedImageResponse,
    type RpcListDirectoryResponse,
    type RpcStatFilesResponse,
    type RpcListClaudeModelsResponse,
    type RpcReadFileResponse,
    type RpcUploadFileResponse
} from './rpcGateway'
import { SessionCache } from './sessionCache'
import { ArchiveCleanupError } from './archiveCleanupError'
import { AutomaticTitleSuggestionService } from './automaticTitleSuggestion'
import { extractMessageEventType } from '../notifications/eventParsing'
import { SessionEnumerationCache } from './sessionEnumerationCache'
import { MetadataSchema, type OpenCodeRewindOperation } from '@hapi/protocol/schemas'
import type { AgentQuotasResponse, ClaudeInstructionsResponse, OpenCodeRewindReport } from '@hapi/protocol/apiTypes'
import { AGENT_QUOTA_CACHE_FILE, AgentQuotaCache } from './agentQuotaCache'
import { SessionTaskRunner, type SessionWakeOutcome } from './sessionTaskRunner'
import { SessionTaskService } from './sessionTaskService'
import { parseClaudeUsageLimitReset } from './usageLimitSignal'
import type { CreateSessionTaskRequest, SessionTaskPromptOutcome, UpdateSessionTaskRequest } from '@hapi/protocol'
import { extractTodoWriteTodosFromMessageContent } from './todos'
import {
    FLAVOR_REMOVED_CODE,
    getRemovedSessionFlavor,
    removedFlavorMessage,
    SessionFlavorRemovedError,
    type FlavorRemovedCode
} from './flavorGate'
import { getConfiguration } from '../configuration'
import { getSettingsFile, readSettingsOrThrowCached } from '../config/settings'
import { AssistantStreamRegistry } from './assistantStreams'
import { SCHEDULED_STOPS_FILE, ScheduledStopService, describeScheduledStopReason, type ScheduledStopFireReason } from './scheduledStops'

type PtyResumeAttempt = NonNullable<NonNullable<Session['metadata']>['ptyResumeAttempt']>

export type { Session, SyncEvent } from '@hapi/protocol/types'
export type { Machine } from './machineCache'
export type { SyncEventListener } from './eventPublisher'
export type {
    RpcCommandResponse,
    RpcDeleteUploadResponse,
    RpcGeneratedImageResponse,
    RpcListDirectoryResponse,
    RpcStatFilesResponse,
    RpcListClaudeModelsResponse,
    RpcPathExistsResponse,
    RpcReadFileResponse,
    RpcUploadFileResponse
} from './rpcGateway'

/** SOF-57: a scheduled message wakes its inactive session only this long after it came due. */
const SCHEDULED_WAKE_WINDOW_MS = 15 * 60_000
/** After a successful resume, wait this long for the process before trying again. */
const SCHEDULED_WAKE_ACTIVE_GRACE_MS = 60_000
const SCHEDULED_WAKE_MIN_BACKOFF_MS = 15_000
const SCHEDULED_WAKE_MAX_BACKOFF_MS = 60_000
/** SOF-65: at most this many task wakes (session resumes) run at once. */
const TASK_WAKE_MAX_CONCURRENT = 3

type SessionWakeState = { inFlight: boolean; retryAt: number; backoffMs: number; lastError?: string; lastCode?: string }

/**
 * SOF-60 (upstream #2722): how long the hub waits for a CLI to acknowledge an
 * Abort. It was the general RPC timeout (30 s), which a request going nowhere
 * made the user wait out with nothing said.
 */
export const ABORT_RPC_TIMEOUT_MS = 8_000
/** A forced stop asks the agent once more to stop, and gives it this long to show that it has. */
const FORCE_STOP_ABORT_TIMEOUT_MS = 3_000
const FORCE_STOP_ABORT_GRACE_MS = 1_500
/**
 * What the hub waits for the runner in all: it ends a process with SIGTERM
 * and, 2 s later, SIGKILL. The ask by session id and the one by process share it.
 */
const FORCE_STOP_STOP_TIMEOUT_MS = 12_000
/** After the runner says the process is gone, the CLI's socket leaves (its last writes have landed by then). */
const FORCE_STOP_SOCKET_LEAVE_TIMEOUT_MS = 1_500
const FORCE_STOP_SETTLE_MS = 200
/** How long the queue of a session the hub is ending is kept from the end-of-session sweep. */
const FORCE_STOP_QUEUE_PROTECT_MS = 30_000
/** When to look once more for an archive the CLI wrote on its way out. */
const FORCE_STOP_UNARCHIVE_RECHECK_MS = [5_000, 12_000]
/** How long a stop the hub could only record stays armed: it is sent again when the session reports running. */
const PENDING_ABORT_TTL_MS = 10 * 60_000
const STOP_POLL_MS = 50

export type { ForceStopOutcome }
export type ForceStopResult = { outcome: ForceStopOutcome }
type ForceStopUnderWay = {
    /** When the runner was asked to end the process (0 until then). */
    askedAt: number
    /** The runner confirmed the process is gone. */
    processEnded: boolean
    /** The session reported alive since then: a new run of it. */
    resumed: boolean
    /** The CLI reported the end of its session itself: that report ran the full end of the session. */
    reportedEnd: boolean
}
type ForceStopMemory = {
    /** Coalesce concurrent force-stop requests: retries cannot end a session twice. */
    requests: Map<string, Promise<ForceStopResult>>
    /** A forced stop under way, per session. */
    stopping: Map<string, ForceStopUnderWay>
    /** Sessions whose queued messages the end-of-session sweep leaves alone, and until when. */
    queueProtectedUntil: Map<string, number>
    /** A stop the hub could only record, per session: when it was armed. */
    pendingAbortArmedAt: Map<string, number>
    pendingAbortTimers: Map<string, ReturnType<typeof setTimeout>>
    /** Sessions whose Abort is under way inside a keepalive: nothing queued is replayed to them meanwhile. */
    abortBeforeReplay: Map<string, symbol>
    /** Sessions that may still receive the archive a CLI writes on its way out, and until when: it is undone. */
    undoCliArchiveUntil: Map<string, number>
}

export type ResumeSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed' | FlavorRemovedCode; rollbackSafe?: boolean }

export type ReopenSessionResult =
    | { type: 'success'; sessionId: string; resumed: boolean }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed' | 'metadata_conflict' | FlavorRemovedCode }

export type LocalResumeTargetResult =
    | { type: 'success'; target: LocalResumeTarget }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'resume_unavailable' | FlavorRemovedCode }

export type LocalResumeTargetByAgentResult =
    | { type: 'success'; target: LocalResumeTarget | null; historical: boolean }
    | { type: 'error'; message: string; code: 'resume_unavailable' | FlavorRemovedCode }

export type LocalResumePrepareResult =
    | { type: 'success'; revived: boolean }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'session_active' }

export type LocalHandoffResult =
    | { type: 'success' }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'already_local' | 'handoff_failed' | 'control_mode_not_applicable' }

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function normalizeUserMessageText(value: string): string | undefined {
    const text = value.trim().replace(/\s+/g, ' ')
    return text.length > 0 ? text : undefined
}

function extractUserMessageText(content: unknown): string | undefined {
    if (typeof content === 'string') {
        return normalizeUserMessageText(content)
    }

    if (Array.isArray(content)) {
        const parts = content
            .map((block) => {
                const record = asRecord(block)
                return record?.type === 'text' && typeof record.text === 'string'
                    ? record.text
                    : null
            })
            .filter((text): text is string => text !== null)
        return normalizeUserMessageText(parts.join(' '))
    }

    const record = asRecord(content)
    if (record?.type === 'text' && typeof record.text === 'string') {
        return normalizeUserMessageText(record.text)
    }

    return undefined
}

function extractClaudeUserMessageTextFromAgentOutput(content: unknown): string | undefined {
    const record = asRecord(content)
    if (record?.type !== 'output') return undefined

    const data = asRecord(record.data)
    if (data?.type !== 'user') return undefined

    const message = asRecord(data.message)
    if (message?.role !== 'user') return undefined

    return extractUserMessageText(message.content)
}

export class SyncEngine {
    private readonly archiveRequests = new Map<string, Promise<void>>()
    /**
     * What the hub remembers per session about stopping it (SOF-60). Lazily
     * built: a test may build the engine from its prototype.
     */
    private stopMemory: ForceStopMemory | null = null
    private get stops(): ForceStopMemory {
        this.stopMemory ??= {
            requests: new Map(),
            stopping: new Map(),
            queueProtectedUntil: new Map(),
            pendingAbortArmedAt: new Map(),
            pendingAbortTimers: new Map(),
            abortBeforeReplay: new Map(),
            undoCliArchiveUntil: new Map()
        }
        return this.stopMemory
    }
    /** Waits inside a forced stop, in ms. Tests shorten them. */
    readonly forceStopWaits = {
        abortGraceMs: FORCE_STOP_ABORT_GRACE_MS,
        settleMs: FORCE_STOP_SETTLE_MS,
        socketLeaveMs: FORCE_STOP_SOCKET_LEAVE_TIMEOUT_MS,
    }
    private readonly eventPublisher: EventPublisher
    /** SOF-58: live assistant snapshots, memory only (never stored as messages). */
    private readonly assistantStreams = new AssistantStreamRegistry()
    private readonly sessionCache: SessionCache
    private readonly machineCache: MachineCache
    private readonly messageService: MessageService
    private readonly titleSuggestionService: TitleSuggestionService
    private readonly inputTranslationService: InputTranslationService
    private readonly automaticTitleSuggestionService: AutomaticTitleSuggestionService
    /** Completed turns whose final chat message may still be in transit. */
    private readonly titleTurnCompletedIds = new Set<string>()
    private readonly rpcGateway: RpcGateway
    /** Last successful quota probe per machine, served when a probe fails (SOF-95). */
    private readonly agentQuotaCache = new AgentQuotaCache(() => {
        const dataDir = this.resolveSettingsDataDir()
        return dataDir ? join(dataDir, AGENT_QUOTA_CACHE_FILE) : null
    })
    /** SOF-103: stops the hub runs for a session at a time or at a quota level. */
    private readonly scheduledStops = new ScheduledStopService({
        resolveFile: () => {
            const dataDir = this.resolveSettingsDataDir()
            return dataDir ? join(dataDir, SCHEDULED_STOPS_FILE) : null
        },
        getSession: (sessionId) => {
            const session = this.sessionCache.getSession(sessionId)
            if (!session) return null
            return {
                active: session.active,
                machineId: session.metadata?.machineId ?? null,
                flavor: session.metadata?.flavor ?? null
            }
        },
        readQuotas: (machineId) => this.getAgentQuotas(machineId),
        fire: (sessionId, reason) => this.runScheduledStop(sessionId, reason),
        publish: (sessionId, scheduledStop) => {
            this.eventPublisher.emit({ type: 'scheduled-stop-changed', sessionId, scheduledStop })
        }
    })
    private inactivityTimer: NodeJS.Timeout | null = null
    /** Sessions that emitted `session-ready`. */
    private readonly sessionReadyIds = new Set<string>()
    /** SOF-80: listeners for "a client has read this session" (see `onSessionRead`). */
    private readonly sessionReadListeners = new Set<(sessionId: string) => void>()
    /** SOF-112: hub time of the latest session-read signal per session. */
    private readonly sessionReadAt = new Map<string, number>()
    /** Same-ID PTY rows with a resume currently in flight. */
    private readonly ptyResumeInFlightIds = new Set<string>()
    /** PTY rows kept fail-closed after a metadata write/clear failure. */
    private readonly ptyResumeQuarantinedIds = new Set<string>()
    /** Serialize scratchlist uploads per session so disk-byte caps cannot race. */
    private readonly scratchlistUploadTails = new Map<string, Promise<unknown>>()
    /** Coalesce concurrent resume/reopen requests so parallel callers share in-flight startup. */
    private readonly resumeTails = new Map<string, Promise<ResumeSessionResult>>()
    private readonly reopenTails = new Map<string, Promise<ReopenSessionResult>>()
    /** Serialize fork/rewind per session so concurrent native rollbacks cannot stack. */
    private readonly historyActionsInFlight = new Set<string>()
    private readonly followUpSteerChains = new Map<string, Promise<void>>()
    /** Track Claude rewind RPCs in flight on this hub process so live metadata writes wait for the RPC outcome. */
    private readonly claudeRewindRpcsInFlight = new Map<string, string>()
    /** Pending #1489 wake retries after recoverable pre-delivery failures. */
    private readonly jobTerminalWakeRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
    private readonly jobTerminalWakeRetryAttempts = new Map<string, number>()
    /** SOF-57: resume attempts for inactive sessions with a due scheduled message. */
    private readonly scheduledMessageWakes = new Map<string, SessionWakeState>()
    /** SOF-65: resume attempts for inactive sessions with a due task. */
    private readonly taskWakes = new Map<string, SessionWakeState>()
    /** SOF-65: usage limit reported by Claude in a session ("usage limit reached"), per machine -> reset (ms). */
    private readonly usageLimitUntil = new Map<string, number>()
    private sessionTaskRunnerInstance: SessionTaskRunner | null = null
    private sessionTaskServiceInstance: SessionTaskService | null = null
    /** Debounced scan of DB-pending wakes after runner recovery / hub start. */
    private jobWakeRequeueTimer: ReturnType<typeof setTimeout> | null = null
    /** Base delay for wake retries; tests may lower this. */
    private jobWakeRetryBaseMs = 1_000
    private static readonly JOB_WAKE_RETRY_MAX_ATTEMPTS = 8
    /**
     * Single-flight + last-good caches for session enumerations. The backing
     * RPCs can queue for tens of seconds behind a busy engine (mid-turn or
     * reconnecting socket) while clients re-fetch on every session open;
     * enumerations change rarely, so serve cached values and revalidate.
     */
    private readonly slashCommandsEnumeration = new SessionEnumerationCache({
        ttlMs: 30_000,
        fetchTimeoutMs: 8_000
    })
    private readonly skillsEnumeration = new SessionEnumerationCache({
        ttlMs: 30_000,
        fetchTimeoutMs: 8_000
    })
    /**
     * Same single-flight + last-good treatment for machine/session model
     * lists. The backing RPC round-trips even when healthy (observed ~1s
     * floor, 3-13s under load) and every picker open re-fetches; a stalled
     * engine stretches them past the web server's 30s request cap. Model
     * catalogs change rarely, so serve cached values and revalidate. The
     * 8s cold cap sits well under that request cap — callers get a typed
     * error instead of an opaque gateway timeout.
     */
    private readonly modelListCache = new SessionEnumerationCache({
        ttlMs: 30_000,
        fetchTimeoutMs: 8_000
    })

    /** A model-list payload is only cacheable when the RPC actually
     *  succeeded — error bodies must propagate, never get pinned. */
    private static readonly modelListCacheable = (result: unknown): boolean =>
        !!result && typeof result === 'object' && (result as { success?: unknown }).success === true

    /** Drop cached enumeration RPCs for a session leaving the active set
     *  (deleted or archived). The keys are never queried again; without this
     *  the per-session entries would accumulate for the hub's lifetime. */
    private releaseSessionEnumerations(sessionId: string): void {
        this.slashCommandsEnumeration.releaseSession(sessionId)
        this.skillsEnumeration.releaseSession(sessionId)
        this.modelListCache.releaseSession(sessionId)
        this.sessionReadAt.delete(sessionId)
    }
    /** Test-only settings root so settings reads work without full hub boot. */
    private settingsDataDirForTests: string | null = null

    constructor(
        private readonly store: Store,
        private readonly io: Server,
        rpcRegistry: RpcRegistry,
        sseManager: SSEManager,
    ) {
        this.eventPublisher = new EventPublisher(sseManager, (event) => this.resolveNamespace(event))
        this.sessionCache = new SessionCache(store, this.eventPublisher, {
            // mergeSessionData is the single choke point that deletes rows for
            // merges — resume-id rotation here and sessionCache's internal
            // dedup alike — so enumeration cleanup rides on one hook.
            onSessionMergedAway: (oldSessionId, newSessionId) => {
                this.releaseSessionEnumerations(oldSessionId)
                this.scheduledStops.transfer(oldSessionId, newSessionId)
            }
        })
        this.eventPublisher.subscribe((event) => {
            if (event.type === 'message-received') {
                if (isUserInputMessage(event.message.content)) {
                    this.sessionCache.refreshLastUserMessageAt(event.sessionId)
                }
                // A web-spawned session's first prompt often reaches the
                // hub only as a transcript echo from the CLI (the queued row
                // itself never emits message-received). Echoes must not count
                // as fresh user activity, but the provisional title is
                // display-only and gated on the session being untitled, so
                // they may still seed it.
                this.recordPromptTitle(event.sessionId, event.message.content)
                this.noteUsageLimit(event.sessionId, event.message.content)
                if (!this.sessionCache.getSession(event.sessionId)?.hasConversationContent
                    && hasConversationMessageContent(event.message.content)) {
                    this.sessionCache.refreshConversationContent(event.sessionId)
                }
            } else if (event.type === 'message-cancelled' || event.type === 'messages-invalidated') {
                this.sessionCache.refreshConversationContent(event.sessionId)
            }
            if (event.type === 'messages-invalidated' || event.type === 'session-ended' || event.type === 'session-removed') {
                this.clearAssistantStream(event.sessionId)
            }
            // SOF-103: a deleted session takes its scheduled stop with it. After
            // this call stack: a merge hands the stop on to the new session
            // right after announcing the old one's removal.
            if (event.type === 'session-removed') {
                const sessionId = event.sessionId
                queueMicrotask(() => this.scheduledStops.forgetSession(sessionId))
            }
        })
        this.machineCache = new MachineCache(store, this.eventPublisher)
        this.inputTranslationService = createInputTranslationService()
        this.messageService = new MessageService(
            store,
            io,
            this.eventPublisher,
            (sessionId, updatedAt) => this.recordSessionActivity(sessionId, updatedAt),
            this.inputTranslationService,
            async () => {
                const dataDir = this.resolveSettingsDataDir()
                if (!dataDir) return false
                const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir))
                return settings.translateInputByDefault === true
            }
        )
        this.titleSuggestionService = createTitleSuggestionService(store)
        this.automaticTitleSuggestionService = new AutomaticTitleSuggestionService(
            this.sessionCache,
            this.titleSuggestionService
        )
        this.rpcGateway = new RpcGateway(io, rpcRegistry)
        this.sessionCache.closeTurnsLeftOpen()
        this.reloadAll()
        this.inactivityTimer = setInterval(() => this.expireInactive(), 5_000)
        // Hub start: undelivered opt-in wakes survive process restart as eligible
        // SQLite rows — requeue after caches are warm.
        this.requeuePendingJobTerminalWakes()
        this.scheduledStops.start()
    }

    stop(): void {
        this.automaticTitleSuggestionService.stop()
        this.titleTurnCompletedIds.clear()
        if (this.inactivityTimer) {
            clearInterval(this.inactivityTimer)
            this.inactivityTimer = null
        }
        if (this.jobWakeRequeueTimer) {
            clearTimeout(this.jobWakeRequeueTimer)
            this.jobWakeRequeueTimer = null
        }
        for (const timer of this.jobTerminalWakeRetryTimers.values()) {
            clearTimeout(timer)
        }
        this.jobTerminalWakeRetryTimers.clear()
        this.jobTerminalWakeRetryAttempts.clear()
        for (const timer of this.stops.pendingAbortTimers.values()) clearTimeout(timer)
        this.stops.pendingAbortTimers.clear()
        this.stops.pendingAbortArmedAt.clear()
    }

    subscribe(listener: SyncEventListener): () => void {
        return this.eventPublisher.subscribe(listener)
    }

    /**
     * SOF-80: fires when a client has read a session up to its latest content
     * - a `read` read-state update that leaves nothing unread, or an explicit
     * `markSessionViewed` (open transcript showing its tail). Hub-internal
     * only: not a SyncEvent, never forwarded to SSE clients.
     */
    onSessionRead(listener: (sessionId: string) => void): () => void {
        this.sessionReadListeners.add(listener)
        return () => { this.sessionReadListeners.delete(listener) }
    }

    markSessionViewed(sessionId: string): void {
        this.emitSessionRead(sessionId)
    }

    /**
     * SOF-112: a client read the session up to its latest content after the
     * last user prompt, e.g. the open web chat showed the reply. A "ready"
     * notification would then be stale before it arrives. In memory only:
     * after a hub restart this is false until the next read.
     */
    isReadSinceLastPrompt(sessionId: string): boolean {
        const readAt = this.sessionReadAt.get(sessionId)
        if (readAt === undefined) return false
        const stored = this.store.sessions.getSession(sessionId)
        if (!stored?.readState || stored.readState.manualUnread) return false
        if (stored.readState.readRevision < (stored.contentRevision ?? 0)) return false
        return readAt >= (stored.lastUserMessageAt ?? 0)
    }

    private emitSessionRead(sessionId: string): void {
        this.sessionReadAt.set(sessionId, Date.now())
        for (const listener of this.sessionReadListeners) {
            try {
                listener(sessionId)
            } catch (error) {
                console.error('[SyncEngine] session-read listener failed:', error)
            }
        }
    }

    private resolveNamespace(event: SyncEvent): string | undefined {
        if (event.namespace) {
            return event.namespace
        }
        if ('sessionId' in event) {
            return this.getSession(event.sessionId)?.namespace
        }
        if ('machineId' in event) {
            return this.machineCache.getMachine(event.machineId)?.namespace
        }
        return undefined
    }

    getSessions(): Session[] {
        return this.sessionCache.getSessions()
    }

    private resolveOnlineMachineForSession(
        session: Session,
        namespace: string,
        options?: { strictMachineId?: boolean }
    ): Machine | null {
        const onlineMachines = this.machineCache.getOnlineMachinesByNamespace(namespace)
        if (session.metadata?.machineId) {
            const exact = onlineMachines.find((machine) => machine.id === session.metadata?.machineId)
            if (exact) return exact
            if (options?.strictMachineId) return null
        }
        if (session.metadata?.host) {
            const hostMatch = onlineMachines.find((machine) => machine.metadata?.host === session.metadata?.host)
            if (hostMatch) return hostMatch
        }
        return null
    }

    /**
     * Inactive sessions no longer have a session-scoped CLI socket, but their
     * recorded machine may still have the long-lived runner online. In that
     * case the runner can serve the current workspace without reviving the
     * agent or taking a snapshot. Keep this gate strict: only an inactive row
     * with matching machine metadata and the new read-only capability may use
     * the fallback.
     */
    private getInactiveWorkspaceFallback(sessionId: string): { machineId: string; cwd: string } | null {
        const session = this.sessionCache.getSession(sessionId)
        const machineId = session?.metadata?.machineId
        const cwd = session?.metadata?.path
        if (!session || session.active || !machineId || !cwd) {
            return null
        }

        const machine = this.resolveOnlineMachineForSession(session, session.namespace, { strictMachineId: true })
        if (!machine?.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.WorkspaceFileAccess)) {
            return null
        }

        return { machineId: machine.id, cwd }
    }

    private async withInactiveWorkspaceFallback<T>(
        sessionId: string,
        originalError: unknown,
        action: (fallback: { machineId: string; cwd: string }) => Promise<T>
    ): Promise<T> {
        if (!(originalError instanceof RpcTargetMissingError)) {
            throw originalError
        }

        const fallback = this.getInactiveWorkspaceFallback(sessionId)
        if (!fallback) {
            throw originalError
        }

        try {
            return await action(fallback)
        } catch (fallbackError) {
            // An older runner may be online but not implement this capability
            // yet. Preserve the original session-RPC diagnostic in that case;
            // real fallback errors still propagate normally.
            if (fallbackError instanceof RpcTargetMissingError) {
                throw originalError
            }
            throw fallbackError
        }
    }

    getSessionsByNamespace(namespace: string): Session[] {
        return this.sessionCache.getSessionsByNamespace(namespace)
    }

    searchSessionContent(
        query: string,
        namespace: string,
        limit: number = 50,
        sessionIds?: readonly string[]
    ): MessageContentSearchMatch[] {
        return this.store.messages.searchContent(query, namespace, limit, sessionIds)
    }

    searchSessionContentMatches(
        query: string,
        namespace: string,
        sessionId: string,
        limit: number = 500,
        order: SessionContentSearchOrder = 'recent'
    ): SessionMessageContentSearchResult {
        return this.store.messages.searchContentInSession(query, namespace, sessionId, limit, order)
    }

    hasPotentiallyIncompleteSessionContent(
        namespace: string,
        query: string,
        sessionIds?: readonly string[]
    ): boolean {
        return this.store.messages.hasPotentiallyIncompleteContent(namespace, query, sessionIds)
    }

    setSessionPinned(sessionId: string, pinned: boolean): void {
        this.sessionCache.setSessionPinned(sessionId, pinned)
    }

    setSessionPinMode(sessionId: string, mode: 'none' | 'project' | 'global'): void {
        this.sessionCache.setSessionPinMode(sessionId, mode)
    }

    getFutureScheduledMessageCounts(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return this.store.messages.countFutureScheduledBySessionIds(sessionIds, now)
    }

    getNextScheduledAtBySessionIds(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return this.store.messages.minFutureScheduledAtBySessionIds(sessionIds, now)
    }

    getSession(sessionId: string): Session | undefined {
        return this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId) ?? undefined
    }

    getSessionByNamespace(sessionId: string, namespace: string): Session | undefined {
        const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
            ?? this.sessionCache.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) {
            return undefined
        }
        return session
    }

    /**
     * Session lookup for route handlers. With `followRedirects`, a merged-away
     * id resolves to its surviving session and callers must continue with the
     * returned `sessionId`; only clients that rebind to that id opt in (CLI
     * REST always; web via FOLLOW_SESSION_REDIRECTS_HEADER).
     */
    resolveSessionAccess(
        sessionId: string,
        namespace: string,
        opts?: { followRedirects?: boolean }
    ): { ok: true; sessionId: string; session: Session } | { ok: false; reason: 'not-found' | 'access-denied' } {
        return opts?.followRedirects
            ? this.sessionCache.resolveSessionAccessFollowingRedirects(sessionId, namespace)
            : this.sessionCache.resolveSessionAccess(sessionId, namespace)
    }

    /** Follow job-owner redirects after merge/dedup (tiann/hapi#1404 cold review). */
    resolveAttachedJobSessionId(sessionId: string, namespace: string): string {
        return this.sessionCache.resolveAttachedJobSessionId(sessionId, namespace)
    }

    /** Follow dual-running same-key remaps after merge (tiann/hapi#1404). */
    resolveAttachedJobKey(
        requestedSessionId: string,
        ownerSessionId: string,
        jobKey: string,
        namespace: string
    ): string {
        return this.sessionCache.resolveAttachedJobKey(
            requestedSessionId,
            ownerSessionId,
            jobKey,
            namespace
        )
    }

    /**
     * PUT path: follow existing remaps, or allocate one when a redirected late
     * registration would overwrite a different running generation.
     */
    resolveAttachedJobKeyForUpsert(
        requestedSessionId: string,
        ownerSessionId: string,
        jobKey: string,
        namespace: string,
        incomingRunId: string | undefined
    ): string {
        return this.sessionCache.resolveAttachedJobKeyForUpsert(
            requestedSessionId,
            ownerSessionId,
            jobKey,
            namespace,
            incomingRunId
        )
    }

    getActiveSessions(): Session[] {
        return this.sessionCache.getActiveSessions()
    }

    getMachines(): Machine[] {
        return this.machineCache.getMachines()
    }

    getMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getMachinesByNamespace(namespace)
    }

    getMachine(machineId: string): Machine | undefined {
        return this.machineCache.getMachine(machineId)
    }

    getMachineByNamespace(machineId: string, namespace: string): Machine | undefined {
        return this.machineCache.getMachineByNamespace(machineId, namespace)
    }

    getOnlineMachines(): Machine[] {
        return this.machineCache.getOnlineMachines()
    }

    getOnlineMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getOnlineMachinesByNamespace(namespace)
    }

    async renameMachine(machineId: string, displayName: string): Promise<void> {
        return this.machineCache.renameMachine(machineId, displayName)
    }

    getMessagesPage(
        sessionId: string,
        options: {
            limit: number
            before?: { at: number; seq: number } | null
            after?: { at: number; seq: number } | null
            until?: { at: number; seq: number } | null
            epoch?: number | null
        }
    ): MessagesResponse {
        return this.messageService.getMessagesPage(sessionId, options)
    }

    getMessageContext(sessionId: string, messageId: string): MessageContextResponse | null {
        return this.messageService.getMessageContext(sessionId, messageId)
    }

    getQueuedState(sessionId: string, localIds: string[]): QueuedStateResponse {
        return this.messageService.getQueuedState(sessionId, localIds)
    }

    getSessionExport(sessionId: string, session: Session, options?: { force?: boolean }): HapiSessionExportResult {
        return this.messageService.getSessionExport(sessionId, session, options)
    }

    getDeliverableMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number; now: number }): DecryptedMessage[] {
        return this.messageService.getDeliverableMessagesAfter(sessionId, options)
    }

    handleRealtimeEvent(event: SyncEvent): void {
        if (event.type === 'session-updated' && event.sessionId) {
            // Closes the second half of #884: when a CLI handler emits a
            // structured patch (todos / teamState / metadata / agentState),
            // apply it in place and forward the patch as-is. This skips both
            // the DB re-read AND the full-Session SSE broadcast that the
            // legacy no-data path went through. Web clients hit
            // getSessionPatch's truthy path and patch the cache instead of
            // falling through to the per-session REST invalidation that drove
            // the refetch storm.
            //
            // `applySessionPatch` MUTATES the cached Session in place (it
            // reassigns `session.metadata = patch.metadata.value`), so we
            // MUST snapshot the metadata reference BEFORE calling it.
            // Reading `before?.metadata` after the mutation would see the
            // new value and `hasSameAgentSessionIds` would always return
            // true — breaking the dedup-on-metadata-id-change trigger that
            // the legacy `refreshSession` path got for free (refresh
            // REPLACES the cache entry, leaving the old object reference
            // intact for the caller). Use the snapshot for BOTH branches
            // so the comparison contract is identical.
            const before = this.sessionCache.getSession(event.sessionId)
            const beforeMetadata = before?.metadata ?? null
            const patchApplied = event.data
                ? this.sessionCache.applySessionPatch(event.sessionId, event.data, event.namespace)
                : false

            if (patchApplied) {
                this.eventPublisher.emit(event)
                const after = this.sessionCache.getSession(event.sessionId)
                this.reconcileSteerDeliveryOwner(beforeMetadata, after)
                this.reconcilePendingClaudeRewind(after)
                if (after?.metadata && !this.hasSameAgentSessionIds(beforeMetadata, after.metadata)) {
                    void this.sessionCache.deduplicateByAgentSessionId(event.sessionId).catch(() => {
                        // best-effort: dedup failure is harmless, web-side safety net hides remaining duplicates
                    })
                }
                return
            }

            // No-data event (or data we can't apply directly, e.g. full
            // Session payload from a different emitter): fall back to the
            // legacy refresh-from-DB-and-broadcast path.
            this.sessionCache.refreshSession(event.sessionId)
            const after = this.sessionCache.getSession(event.sessionId)
            this.reconcileSteerDeliveryOwner(beforeMetadata, after)
            this.reconcilePendingClaudeRewind(after)
            if (after?.metadata && !this.hasSameAgentSessionIds(beforeMetadata, after.metadata)) {
                void this.sessionCache.deduplicateByAgentSessionId(event.sessionId).catch(() => {
                    // best-effort: dedup failure is harmless, web-side safety net hides remaining duplicates
                })
            }
            return
        }

        if (event.type === 'machine-updated' && event.machineId) {
            // Connect publishes machine-update-state (active=1 in SQLite) before the
            // first heartbeat. Requeue here so wake recovery is not skipped when
            // handleMachineAlive later sees wasActive already true.
            const wasActive = this.machineCache.getMachine(event.machineId)?.active === true
            const refreshed = this.machineCache.refreshMachine(event.machineId)
            const nowActive = refreshed?.active === true
            if (!wasActive && nowActive) {
                this.requeuePendingJobTerminalWakes()
            }
            return
        }

        if (event.type === 'message-received' && event.sessionId) {
            if (!this.getSession(event.sessionId)) {
                this.sessionCache.refreshSession(event.sessionId)
            }
            this.sessionCache.syncReadState(event.sessionId)
        }

        // Emit chat updates before ledger capture so SSE is not blocked on
        // synchronous SQLite ingest (cold review m5).
        this.eventPublisher.emit(event)

        // SOF-58: the final message of a live block replaces its snapshot.
        // Cleared after the message went out, so clients never see a gap
        // between the last snapshot and the final row.
        if (event.type === 'message-received' && event.sessionId
            && this.assistantStreams.has(event.sessionId)
            && this.assistantStreams.settleWith(event.sessionId, event.message.content)) {
            this.eventPublisher.emitEphemeral({ type: 'assistant-stream', sessionId: event.sessionId, stream: null })
        }

        if (event.type === 'message-received' && event.sessionId && 'message' in event && event.message) {
            if (extractMessageEventType(event) === 'ready') {
                this.titleTurnCompletedIds.add(event.sessionId)
                void this.automaticTitleSuggestionService.onTurnCompleted(event.sessionId)
            } else if (this.titleTurnCompletedIds.has(event.sessionId) && !this.getSession(event.sessionId)?.thinking) {
                void this.automaticTitleSuggestionService.onTurnCompleted(event.sessionId)
            }
        }
    }

    /** SOF-58: CLI snapshot of the block Claude is writing; `null` clears it. */
    handleAssistantStream(sessionId: string, namespace: string, stream: AssistantStream | null): void {
        if (!this.assistantStreams.set(sessionId, stream)) return
        this.eventPublisher.emitEphemeral({ type: 'assistant-stream', sessionId, namespace, stream })
    }

    /** Current live snapshot for a new session subscription, or null. */
    getAssistantStream(sessionId: string): AssistantStream | null {
        return this.assistantStreams.get(sessionId)
    }

    private clearAssistantStream(sessionId: string): void {
        if (!this.assistantStreams.set(sessionId, null)) return
        this.eventPublisher.emitEphemeral({ type: 'assistant-stream', sessionId, stream: null })
    }

    handleSessionAlive(payload: {
        sid: string
        time: number
        thinking?: boolean
        mode?: 'local' | 'remote'
        permissionMode?: PermissionMode
        model?: string | null
        modelReasoningEffort?: string | null
        effort?: string | null
        serviceTier?: string | null
        collaborationMode?: CodexCollaborationMode
    }): void {
        const before = this.sessionCache.getSession(payload.sid) ?? this.sessionCache.refreshSession(payload.sid)
        // A buffered keepalive is not a reopen. Hub-archived rows can only be
        // revived after clearSessionArchiveMetadata; self-archived CLIs keep
        // their existing reconnect path. Drop before replaying queued prompts.
        if (before?.metadata?.lifecycleState === 'archived' && before.metadata.archivedBy === 'hub') return
        const wasThinking = before?.thinking === true
        // SOF-60: a session that reports alive after its process was confirmed
        // ended is a new run: what was held for the old one is let go. One that
        // reports idle while no stop is under way is not the turn that was being
        // ended either. A keepalive from a turn still running (a process the hub
        // could not confirm ended) changes nothing: that process may still
        // report the end of its session, and archive itself.
        const stop = this.stops.stopping.get(payload.sid)
        if (stop?.processEnded === true || (!stop && payload.thinking !== true)) {
            if (stop) stop.resumed = true
            this.stops.queueProtectedUntil.delete(payload.sid)
            this.stops.undoCliArchiveUntil.delete(payload.sid)
        }
        const armedAbortAt = this.armedAbortAt(payload.sid)
        if (payload.thinking === false || (armedAbortAt === null && this.stops.pendingAbortArmedAt.has(payload.sid))) {
            this.disarmPendingAbort(payload.sid)
        }
        if (!wasThinking && payload.thinking === true) {
            this.automaticTitleSuggestionService.onTurnStarted(payload.sid)
        }
        this.sessionCache.handleSessionAlive(payload)
        if (wasThinking && !this.sessionCache.getSession(payload.sid)?.thinking) {
            this.titleTurnCompletedIds.add(payload.sid)
            void this.automaticTitleSuggestionService.onTurnCompleted(payload.sid)
        }
        // The turn that could not be stopped is still running: stop it again
        // now, before anything queued is handed to it.
        if (payload.thinking === true && armedAbortAt !== null) {
            this.abortBeforeQueueReplay(payload.sid, armedAbortAt)
        }
        if (!this.stops.abortBeforeReplay.has(payload.sid)) this.messageService.replayImmediateQueuedMessages(payload.sid)
        this.triggerDedupIfNeeded(payload.sid)
    }

    handleSessionReady(payload: { sid: string; time: number }): void {
        this.sessionReadyIds.add(payload.sid)
        this.triggerDedupIfNeeded(payload.sid)
    }

    /** @internal test hook — hub settings dataDir without createConfiguration(). */
    setSettingsDataDirForTests(dataDir: string | null): void {
        this.settingsDataDirForTests = dataDir
    }

    private resolveSettingsDataDir(): string | null {
        if (this.settingsDataDirForTests) {
            return this.settingsDataDirForTests
        }
        try {
            return getConfiguration().dataDir
        } catch {
            return null
        }
    }

    clearQueuedThinkingGrace(sessionId: string): void {
        this.sessionCache.clearQueuedThinkingGrace(sessionId)
    }

    private reconcileSteerDeliveryOwner(before: Session['metadata'], after: Session | undefined): void {
        const current = after?.metadata
        if (before?.flavor !== 'claude' || current?.flavor !== before.flavor) return
        // Steer admission closes before an existing request finishes draining.
        // Only replacement of the owning worker ends its confirmation lease.
        if (before.machineId !== current.machineId || before.hostPid !== current.hostPid
            || before.hostStartMarker !== current.hostStartMarker) {
            this.markSteerDispatchesUncertain(after)
        }
    }

    private markSteerDispatchesUncertain(session: Session | undefined): void {
        // These launchers own confirmation through a single worker. Shared-client
        // runtimes have separate delivery ownership and are not fenced here.
        if (session?.metadata?.flavor !== 'claude') return
        const localIds = this.store.messages.markDispatchingMessagesIndeterminate(session.id)
        if (localIds.length > 0) {
            this.eventPublisher.emit({ type: 'messages-indeterminate', sessionId: session.id, localIds })
        }
    }

    handleSessionEnd(payload: { sid: string; time: number; reason?: SessionEndReason }): void {
        // A forced stop under way for this session is watching for this report (SOF-60).
        const stop = this.stops.stopping.get(payload.sid)
        if (stop) stop.reportedEnd = true
        const before = this.sessionCache.getSession(payload.sid)
        const ownsPtyAttempt = before?.metadata?.ptyResumeAttempt !== undefined
        const restorePtyArchive = ownsPtyAttempt && !this.sessionReadyIds.has(payload.sid)

        this.sessionCache.handleSessionEnd(payload)
        this.markSteerDispatchesUncertain(this.sessionCache.getSession(payload.sid))
        // A turn whose ready event or thinking-false transition was never
        // observed (dropped heartbeat, crash, abort) stays open forever and
        // the session would end without any title. Ending the session is the
        // last reliable turn boundary, so run the best-effort title fallback
        // for every reason, not just clean completions. Generation itself stays gated on the store rows
        // (answered prompt), so an aborted turn yields no title, not a wrong
        // one.
        this.titleTurnCompletedIds.add(payload.sid)
        void this.automaticTitleSuggestionService.onTurnCompleted(payload.sid)
        this.eventPublisher.emit({
            type: 'session-ended',
            sessionId: payload.sid,
            reason: payload.reason
        })
        // Retry dedup now that this session is inactive — a prior dedup may have
        // skipped it because it was still active at the time.
        this.triggerDedupIfNeeded(payload.sid)
        this.sessionReadyIds.delete(payload.sid)
        if (ownsPtyAttempt) {
            void this.writePtyResumeAttempt(payload.sid, before!.namespace, null, restorePtyArchive).catch(() => {})
        }

        // Notify agent-terminal subscribers so the web UI shows a clear
        // termination message instead of staying connected with stale output.
        if (typeof this.io.of === 'function') {
            this.io.of('/terminal').to(`agent-session:${payload.sid}`).emit('agent-terminal:output', {
                sessionId: payload.sid,
                terminalId: 'agent',
                data: '\r\n[Session terminated]\r\n'
            })
        }
        clearAgentTerminalBuffer(payload.sid)
    }

    /**
     * A runner reported that one of its child processes exited without the
     * CLI's normal session-end handshake (crash, SIGKILL, OOM). Accept the
     * notice only while the reported OS generation still owns the session, so
     * a late notice about a replaced process cannot flip a session that was
     * already resumed elsewhere. Accepted notices reuse the existing crash
     * path: active/thinking clear immediately, the row stays unarchived and
     * resumable, and no second lifecycle event fires for an already-ended row.
     */
    handleSessionChildExited(payload: {
        machineId: string
        namespace: string
        sid: string
        pid: number
        processStartMarker?: string
        time: number
    }): boolean {
        const session = this.sessionCache.getSessionByNamespace(payload.sid, payload.namespace)
        if (!session) return false
        if (session.metadata?.machineId !== payload.machineId) return false
        if (session.metadata?.hostPid !== payload.pid) return false
        // A marker on either side binds the notice to one process generation:
        // only an exact match proves the dying process is the registered owner.
        // When BOTH sides lack a marker (the CLI's start-marker probe can fail),
        // a pid-only match must still reject a notice older than the current
        // owner's registration — a reused pid's late notice would otherwise
        // deactivate the new owner. lifecycleStateSince is written by the CLI
        // together with hostPid on every (re)spawn of the row.
        const ownerStartMarker = session.metadata?.hostStartMarker
        if (ownerStartMarker !== undefined || payload.processStartMarker !== undefined) {
            if (ownerStartMarker !== payload.processStartMarker) return false
        } else {
            const ownerRegisteredAt = session.metadata?.lifecycleStateSince
            if (ownerRegisteredAt === undefined || payload.time < ownerRegisteredAt) return false
        }
        if (!session.active && !session.thinking) return false

        this.handleSessionEnd({ sid: session.id, time: payload.time, reason: 'error' })
        return true
    }

    handleBackgroundTasks(sessionId: string, tasks: BackgroundTask[]): void {
        this.sessionCache.setBackgroundTasks(sessionId, tasks)
    }

    updateReadState(sessionId: string, namespace: string, request: SessionReadStateRequest) {
        const result = this.store.sessions.updateReadState(sessionId, namespace, request)
        if (result?.status === 'ok') {
            this.sessionCache.syncReadState(sessionId)
            if (request.type === 'read' && !result.readState.manualUnread
                && result.readState.readRevision >= result.contentRevision) {
                this.emitSessionRead(sessionId)
            }
        }
        return result
    }

    recordSessionActivity(sessionId: string, updatedAt: number): void {
        this.sessionCache.recordSessionActivity(sessionId, updatedAt)
    }

    /**
     * tiann/hapi#1820: any message on the wire is agent progress, whichever
     * side authored it. Separate from `recordSessionActivity`, which also
     * bumps `updatedAt` and is deliberately restricted to human turns so the
     * session list keeps ordering by human interaction.
     */
    recordAgentProgress(sessionId: string, at: number): void {
        this.sessionCache.recordAgentProgress(sessionId, at)
    }

    /**
     * tiann/hapi#893 (scratchlist v2). Read-side: list entries for a
     * session. Auth / namespace check is the route layer's job (via
     * `requireSessionFromParam`); by the time we get here the caller
     * already proved access.
     */
    listScratchlistEntries(sessionId: string): Array<{
        entryId: string
        text: string
        createdAt: number
        updatedAt: number
        attachments: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
    }> {
        return this.store.scratchlist.list(sessionId).map((row) => ({
            entryId: row.entryId,
            text: row.text,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            attachments: row.attachments,
        }))
    }

    countScratchlistEntries(sessionId: string): number {
        return this.store.scratchlist.count(sessionId)
    }

    getScratchlistSessionIdsByNamespace(namespace: string): string[] {
        return this.store.scratchlist.listSessionIdsByNamespace(namespace)
    }

    sumScratchlistAttachmentBytes(sessionId: string): number {
        return this.store.scratchlist.sumAttachmentBytes(sessionId)
    }

    /**
     * Read a single entry by id. The route layer uses this to short-
     * circuit duplicate POSTs (migration retry) BEFORE running the
     * server-side cap check; otherwise an idempotent retry against a
     * session that has hit `SCRATCHLIST_MAX_ENTRIES` would 409 when it
     * should 200 with the existing row.
     */
    getScratchlistEntry(
        sessionId: string,
        entryId: string
    ): {
        entryId: string
        text: string
        createdAt: number
        updatedAt: number
        attachments: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
    } | null {
        const row = this.store.scratchlist.get(sessionId, entryId)
        if (!row) return null
        return {
            entryId: row.entryId,
            text: row.text,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            attachments: row.attachments,
        }
    }

    /**
     * Insert a scratchlist entry. Returns the canonical row on success
     * (so the route layer can serialise it without a follow-up read).
     * Emits a `session-updated` SSE patch carrying `scratchlistUpdatedAt`
     * so other clients viewing the same session refetch.
     *
     * `outcome: 'duplicate'` covers the migration path's idempotency:
     * the web client may retry pushing a localStorage entry after a
     * partial failure; the second attempt should be a no-op rather than
     * a hard error. Route layer maps duplicate → 200/conflict per its
     * own contract; this layer just reports it.
     */
    createScratchlistEntry(
        sessionId: string,
        text: string,
        options?: {
            entryId?: string
            createdAt?: number
            attachments?: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
        }
    ): {
        outcome: 'created' | 'duplicate'
        entry: {
            entryId: string
            text: string
            createdAt: number
            updatedAt: number
            attachments: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
        }
    } | { outcome: 'session-not-found' } {
        const result = this.store.scratchlist.create(sessionId, text, options)
        if (result.outcome === 'session-not-found') {
            return result
        }
        if (result.outcome === 'created') {
            this.sessionCache.emitScratchlistChanged(sessionId, result.entry.updatedAt)
        }
        return {
            outcome: result.outcome,
            entry: {
                entryId: result.entry.entryId,
                text: result.entry.text,
                createdAt: result.entry.createdAt,
                updatedAt: result.entry.updatedAt,
                attachments: result.entry.attachments,
            }
        }
    }

    updateScratchlistEntry(
        sessionId: string,
        entryId: string,
        patch: {
            text?: string
            attachments?: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
        }
    ): {
        entryId: string
        text: string
        createdAt: number
        updatedAt: number
        attachments: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
    } | null {
        const updated = this.store.scratchlist.update(sessionId, entryId, patch)
        if (!updated) return null
        this.sessionCache.emitScratchlistChanged(sessionId, updated.updatedAt)
        return {
            entryId: updated.entryId,
            text: updated.text,
            createdAt: updated.createdAt,
            updatedAt: updated.updatedAt,
            attachments: updated.attachments,
        }
    }

    deleteScratchlistEntry(sessionId: string, entryId: string): boolean {
        const existing = this.store.scratchlist.get(sessionId, entryId)
        const removed = this.store.scratchlist.delete(sessionId, entryId)
        if (removed && existing) {
            // Attachment ids may be shared across entries (direct REST).
            // Only delete blobs that no remaining entry still references.
            const remainingIds = new Set(
                this.store.scratchlist
                    .list(sessionId)
                    .flatMap((entry) => entry.attachments.map((att) => att.id))
            )
            const orphaned = existing.attachments.filter((att) => !remainingIds.has(att.id))
            if (orphaned.length > 0) {
                void import('../scratchlistAttachments/storage').then(({ deleteScratchlistAttachmentFiles, getHapiHomeDir }) =>
                    deleteScratchlistAttachmentFiles(getHapiHomeDir(), orphaned)
                )
            }
            this.sessionCache.emitScratchlistChanged(sessionId, Date.now())
        }
        return removed
    }

    listSessionJobs(sessionId: string) {
        return this.store.sessionJobs.list(sessionId).map((job) => toAttachedJob(job))
    }

    getPrimaryAttachedJob(sessionId: string) {
        return this.store.sessionJobs.getPrimaryRunning(sessionId)
    }

    getPrimaryAttachedJobsBySessionIds(sessionIds: string[]) {
        return this.store.sessionJobs.getPrimaryRunningBySessionIds(sessionIds)
    }

    /** Move outliving jobs + redirects onto another session (pre-delete). */
    transferAttachedJobs(fromSessionId: string, toSessionId: string, namespace: string): void {
        this.sessionCache.transferAttachedJobs(fromSessionId, toSessionId, namespace)
    }

    /** Shared REST/SSE watermark allocator for attachedJob patches. */
    allocateAttachedJobVersion(sessionId: string): number {
        return this.sessionCache.allocateAttachedJobVersion(sessionId)
    }

    upsertSessionJob(
        sessionId: string,
        jobKey: string,
        body: import('@hapi/protocol').AttachedJobUpsert
    ):
        | { outcome: 'upserted'; job: import('@hapi/protocol').AttachedJob }
        | { outcome: 'session-not-found' }
        | { outcome: 'run-conflict'; job?: import('@hapi/protocol').AttachedJob } {
        const result = this.store.sessionJobs.upsert(sessionId, jobKey, body)
        if (result.outcome === 'session-not-found') {
            return result
        }
        if (result.outcome === 'run-conflict') {
            return result.job
                ? { outcome: 'run-conflict', job: toAttachedJob(result.job) }
                : { outcome: 'run-conflict' }
        }
        const primary = this.store.sessionJobs.getPrimaryRunning(sessionId)
        this.sessionCache.emitAttachedJobChanged(sessionId, primary)
        this.maybeScheduleJobTerminalWake(sessionId, jobKey)
        return {
            outcome: 'upserted',
            job: toAttachedJob(result.job)
        }
    }

    patchSessionJob(
        sessionId: string,
        jobKey: string,
        patch: import('@hapi/protocol').AttachedJobPatch
    ):
        | { outcome: 'patched'; job: import('@hapi/protocol').AttachedJob }
        | { outcome: 'not-found' }
        | { outcome: 'run-mismatch' } {
        const result = this.store.sessionJobs.patch(sessionId, jobKey, patch)
        if (result.outcome !== 'patched') {
            return result
        }
        const primary = this.store.sessionJobs.getPrimaryRunning(sessionId)
        this.sessionCache.emitAttachedJobChanged(sessionId, primary)
        this.maybeScheduleJobTerminalWake(sessionId, jobKey)
        return {
            outcome: 'patched',
            job: toAttachedJob(result.job)
        }
    }

    private jobTerminalWakeRetryKey(sessionId: string, jobKey: string): string {
        return `${sessionId}\0${jobKey}`
    }

    /**
     * Follow merge/OpenCode job-owner + key redirects before claim/release/retry
     * so a deferred wake does not abandon a transferred row.
     */
    private resolveJobWakeLocation(
        sessionId: string,
        jobKey: string,
        namespace: string
    ): { sessionId: string; jobKey: string; namespace: string } {
        const ownerId = this.resolveAttachedJobSessionId(sessionId, namespace)
        const resolvedKey = this.resolveAttachedJobKey(sessionId, ownerId, jobKey, namespace)
        return { sessionId: ownerId, jobKey: resolvedKey, namespace }
    }

    private clearJobTerminalWakeRetry(sessionId: string, jobKey: string): void {
        const key = this.jobTerminalWakeRetryKey(sessionId, jobKey)
        const timer = this.jobTerminalWakeRetryTimers.get(key)
        if (timer) {
            clearTimeout(timer)
            this.jobTerminalWakeRetryTimers.delete(key)
        }
        this.jobTerminalWakeRetryAttempts.delete(key)
    }

    /**
     * After a recoverable pre-delivery failure, drop the provisional claim and
     * retry with capped rapid backoff. Exhausted budgets leave the row eligible
     * in SQLite; {@link requeuePendingJobTerminalWakes} picks them up when a
     * runner returns (or on hub start).
     */
    private scheduleJobTerminalWakeRetry(
        sessionId: string,
        jobKey: string,
        namespace: string
    ): void {
        const key = this.jobTerminalWakeRetryKey(sessionId, jobKey)
        const attempt = (this.jobTerminalWakeRetryAttempts.get(key) ?? 0) + 1
        if (attempt > SyncEngine.JOB_WAKE_RETRY_MAX_ATTEMPTS) {
            console.warn('[session-job-wake] rapid retry budget exhausted; awaiting runner recovery', {
                sessionId,
                jobKey,
                attempt,
            })
            this.clearJobTerminalWakeRetry(sessionId, jobKey)
            return
        }
        this.jobTerminalWakeRetryAttempts.set(key, attempt)
        const existing = this.jobTerminalWakeRetryTimers.get(key)
        if (existing) clearTimeout(existing)
        const delayMs = Math.min(30_000, this.jobWakeRetryBaseMs * (2 ** (attempt - 1)))
        const timer = setTimeout(() => {
            this.jobTerminalWakeRetryTimers.delete(key)
            const loc = this.resolveJobWakeLocation(sessionId, jobKey, namespace)
            this.maybeScheduleJobTerminalWake(loc.sessionId, loc.jobKey)
        }, delayMs)
        this.jobTerminalWakeRetryTimers.set(key, timer)
    }

    /**
     * Re-claim opted-in terminal wakes that are still undelivered. Called on
     * hub start and when a machine flips offline→online. Resets rapid-retry
     * budgets so a long outage can still complete after recovery.
     */
    requeuePendingJobTerminalWakes(): void {
        if (this.jobWakeRequeueTimer) return
        this.jobWakeRequeueTimer = setTimeout(() => {
            this.jobWakeRequeueTimer = null
            this.jobTerminalWakeRetryAttempts.clear()
            let pending: import('../store/types').StoredSessionJob[] = []
            try {
                // Hub restart leaves pending:<claimId> markers with no in-flight
                // deliverer — clear them so rows are reclaimable.
                this.store.sessionJobs.clearAbandonedProvisionalWakeClaims()
                pending = this.store.sessionJobs.listPendingTerminalWakes()
            } catch (error) {
                console.warn('[session-job-wake] list pending failed', {
                    error: error instanceof Error ? error.message : String(error),
                })
                return
            }
            for (const job of pending) {
                const session = this.sessionCache.getSession(job.sessionId)
                if (!session) continue
                const loc = this.resolveJobWakeLocation(job.sessionId, job.key, session.namespace)
                this.maybeScheduleJobTerminalWake(loc.sessionId, loc.jobKey)
            }
        }, 250)
    }

    /**
     * After a durable job write: claim one-shot terminal wake and fire-and-forget
     * resume→send (same ordering as pingPeer). Heartbeats never reach here with
     * a new terminal claim. Claim is provisional until send persists.
     */
    private maybeScheduleJobTerminalWake(sessionId: string, jobKey: string): void {
        const session = this.sessionCache.getSession(sessionId)
        const namespace = session?.namespace
        const loc = namespace
            ? this.resolveJobWakeLocation(sessionId, jobKey, namespace)
            : { sessionId, jobKey }
        const claimed = this.store.sessionJobs.claimTerminalWake(loc.sessionId, loc.jobKey)
        if (!claimed || !isTerminalJobStatus(claimed.status)) {
            return
        }
        void this.deliverJobTerminalWake(loc.sessionId, claimed, namespace).catch((error) => {
            console.warn('[session-job-wake] deliver failed', {
                sessionId: loc.sessionId,
                jobKey: loc.jobKey,
                status: claimed.status,
                error: error instanceof Error ? error.message : String(error),
            })
        })
    }

    /**
     * Resume inactive owner (if needed), wait for active, then POST a user message.
     * Injectable seams live on sessionJobWake helpers for unit tests.
     * Pre-delivery failures release the provisional claim and schedule a retry.
     */
    private async deliverJobTerminalWake(
        sessionId: string,
        job: import('../store/types').StoredSessionJob,
        namespaceHint?: string
    ): Promise<void> {
        const claimId = job.runId ?? `norun:${job.startedAt}`
        let ownerSessionId = sessionId
        let ownerJobKey = job.key
        let namespace = namespaceHint

        const releaseAndRetry = (info: Record<string, unknown>): void => {
            const ns = namespace
                ?? this.sessionCache.getSession(ownerSessionId)?.namespace
                ?? this.sessionCache.getSession(sessionId)?.namespace
            if (ns) {
                const loc = this.resolveJobWakeLocation(ownerSessionId, ownerJobKey, ns)
                ownerSessionId = loc.sessionId
                ownerJobKey = loc.jobKey
                namespace = loc.namespace
            }
            console.warn('[session-job-wake] delivery deferred', {
                sessionId: ownerSessionId,
                jobKey: ownerJobKey,
                ...info,
            })
            this.store.sessionJobs.releaseTerminalWake(ownerSessionId, ownerJobKey, claimId)
            // Also clear a stale provisional claim left on the pre-transfer row.
            if (ownerSessionId !== sessionId || ownerJobKey !== job.key) {
                this.store.sessionJobs.releaseTerminalWake(sessionId, job.key, claimId)
            }
            if (namespace) {
                this.scheduleJobTerminalWakeRetry(ownerSessionId, ownerJobKey, namespace)
            }
        }

        try {
            const session = this.sessionCache.getSession(ownerSessionId)
            if (!session) {
                releaseAndRetry({ reason: 'session_missing' })
                return
            }
            namespace = session.namespace
            let targetId = ownerSessionId

            // A turn is running: the agent is present and can read `job list`.
            // Injecting a message here would interrupt it, so drop the wake.
            if (session.active && session.thinking) {
                this.store.sessionJobs.markTerminalWakeDelivered(ownerSessionId, ownerJobKey, claimId)
                this.clearJobTerminalWakeRetry(ownerSessionId, ownerJobKey)
                this.clearJobTerminalWakeRetry(sessionId, job.key)
                return
            }

            // A removed agent's session is read-only: it can never be resumed
            // to receive the wake, so drop it instead of retrying forever.
            if (!session.active && getRemovedSessionFlavor(session) !== null) {
                console.warn('[session-job-wake] dropped: session flavor removed', {
                    sessionId: ownerSessionId,
                    jobKey: ownerJobKey,
                    flavor: session.metadata?.flavor,
                })
                this.store.sessionJobs.markTerminalWakeDelivered(ownerSessionId, ownerJobKey, claimId)
                this.clearJobTerminalWakeRetry(ownerSessionId, ownerJobKey)
                this.clearJobTerminalWakeRetry(sessionId, job.key)
                return
            }

            if (!session.active) {
                const resume = await this.resumeSession(ownerSessionId, namespace)
                if (resume.type !== 'success') {
                    releaseAndRetry({
                        reason: 'resume_failed',
                        code: resume.code,
                        message: resume.message,
                    })
                    return
                }
                targetId = resume.sessionId
                // Resume/merge may have moved the job — follow redirects before release/send.
                const loc = this.resolveJobWakeLocation(ownerSessionId, ownerJobKey, namespace)
                ownerSessionId = loc.sessionId
                ownerJobKey = loc.jobKey
                const becameActive = await waitUntilSessionActive({
                    getActive: () => this.sessionCache.getSession(targetId)?.active === true,
                    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                    now: Date.now,
                    timeoutMs: 30_000,
                    pollMs: 250,
                })
                if (!becameActive) {
                    releaseAndRetry({ reason: 'not_active', sessionId: targetId })
                    return
                }
            }

            // Fence to the claimed run — key reuse mid-resume must not describe run B.
            const liveJob = this.store.sessionJobs.get(ownerSessionId, ownerJobKey)
            const liveClaimId = liveJob
                ? (liveJob.runId ?? `norun:${liveJob.startedAt}`)
                : null
            if (
                !liveJob
                || liveClaimId !== claimId
                || !liveJob.wakeOnTerminal
                || !isTerminalJobStatus(liveJob.status)
            ) {
                console.warn('[session-job-wake] claimed run superseded; dropping wake', {
                    sessionId: ownerSessionId,
                    jobKey: ownerJobKey,
                    claimId,
                    liveClaimId,
                    liveStatus: liveJob?.status,
                    liveWake: liveJob?.wakeOnTerminal,
                })
                this.store.sessionJobs.releaseTerminalWake(ownerSessionId, ownerJobKey, claimId)
                this.clearJobTerminalWakeRetry(ownerSessionId, ownerJobKey)
                this.clearJobTerminalWakeRetry(sessionId, job.key)
                return
            }

            // Prompt text from the claimed snapshot (run A), not a newer live generation.
            const text = buildJobTerminalWakePrompt({
                key: job.key,
                label: job.label,
                status: job.status,
                ...(job.detail !== undefined ? { detail: job.detail } : {}),
                ...(job.wakePrompt !== undefined ? { wakePrompt: job.wakePrompt } : {}),
                ...(job.runId !== undefined ? { runId: job.runId } : {}),
            })
            // Run-scoped localId so a rare double-send after persist dedupes.
            // Prefix must stay exempt from session-end synthetic sweep (see
            // MessageService.sweepImmediateQueuedOnSessionEnd).
            await this.sendMessage(targetId, {
                text,
                sentFrom: 'hapi-system',
                localId: buildJobWakeLocalId(ownerJobKey, claimId),
            })
            this.store.sessionJobs.markTerminalWakeDelivered(ownerSessionId, ownerJobKey, claimId)
            this.clearJobTerminalWakeRetry(ownerSessionId, ownerJobKey)
            this.clearJobTerminalWakeRetry(sessionId, job.key)
        } catch (error) {
            releaseAndRetry({
                reason: 'exception',
                error: error instanceof Error ? error.message : String(error),
            })
        }
    }

    deleteSessionJob(
        sessionId: string,
        jobKey: string,
        expectedRunId?: string
    ):
        | { outcome: 'deleted' }
        | { outcome: 'not-found' }
        | { outcome: 'run-mismatch' } {
        const result = this.store.sessionJobs.delete(sessionId, jobKey, expectedRunId)
        if (result.outcome === 'deleted') {
            const primary = this.store.sessionJobs.getPrimaryRunning(sessionId)
            this.sessionCache.emitAttachedJobChanged(sessionId, primary)
        }
        return result
    }

    private async withScratchlistUploadLock<T>(
        namespace: string,
        sessionId: string,
        fn: () => Promise<T>
    ): Promise<T> {
        const key = `${namespace}:${sessionId}`
        const previous = this.scratchlistUploadTails.get(key) ?? Promise.resolve()
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
            release = resolve
        })
        const tail = previous.catch(() => undefined).then(() => gate)
        this.scratchlistUploadTails.set(key, tail)
        await previous.catch(() => undefined)
        try {
            return await fn()
        } finally {
            release()
            if (this.scratchlistUploadTails.get(key) === tail) {
                this.scratchlistUploadTails.delete(key)
            }
        }
    }

    async uploadScratchlistAttachment(
        sessionId: string,
        namespace: string,
        filename: string,
        contentBase64: string,
        mimeType: string
    ): Promise<{ success: true; attachment: import('@hapi/protocol').ScratchlistAttachmentMetadata } | { success: false; error: string; code?: string }> {
        const { loadScratchlistAttachmentLimitsFromEnv, isAllowedScratchlistMime } = await import('../config/scratchlistAttachmentLimits')
        const {
            estimateBase64Bytes,
            writeScratchlistAttachmentFile,
            getHapiHomeDir,
            sumScratchlistAttachmentBytesOnDisk,
        } = await import('../scratchlistAttachments/storage')
        const { validateScratchlistAttachmentsForWrite } = await import('../scratchlistAttachments/validate')

        const limits = loadScratchlistAttachmentLimitsFromEnv()
        const estimated = estimateBase64Bytes(contentBase64)
        if (estimated > limits.maxBytesPerFile) {
            return { success: false, error: 'File too large', code: 'scratchlist_attachment_too_large' }
        }
        if (!isAllowedScratchlistMime(mimeType, limits)) {
            return { success: false, error: 'Mime type not allowed', code: 'scratchlist_attachment_mime' }
        }

        const hapiHome = getHapiHomeDir()
        const buffer = Buffer.from(contentBase64, 'base64')
        return await this.withScratchlistUploadLock(namespace, sessionId, async () => {
            const sessionBytes = await sumScratchlistAttachmentBytesOnDisk(hapiHome, namespace, sessionId)
            const provisional = {
                id: 'pending',
                filename,
                mimeType,
                size: buffer.length,
                path: 'pending',
            }
            const validation = validateScratchlistAttachmentsForWrite([provisional], limits, sessionBytes)
            if (!validation.ok) {
                return { success: false, error: validation.error, code: validation.code }
            }

            const attachment = await writeScratchlistAttachmentFile(
                hapiHome,
                namespace,
                sessionId,
                filename,
                mimeType,
                buffer
            )
            return { success: true, attachment }
        })
    }

    async resolveScratchlistAttachmentsForSession(
        sessionId: string,
        namespace: string,
        claimed: import('@hapi/protocol').ScratchlistAttachmentMetadata[]
    ): Promise<
        | { ok: true; attachments: import('@hapi/protocol').ScratchlistAttachmentMetadata[] }
        | { ok: false; error: string }
    > {
        const {
            resolveScratchlistAttachmentsForSession: resolveAttachments,
            getHapiHomeDir,
        } = await import('../scratchlistAttachments/storage')
        return resolveAttachments(getHapiHomeDir(), namespace, sessionId, claimed)
    }

    async sumScratchlistAttachmentBytesOnDisk(sessionId: string, namespace: string): Promise<number> {
        const {
            sumScratchlistAttachmentBytesOnDisk: sumOnDisk,
            getHapiHomeDir,
        } = await import('../scratchlistAttachments/storage')
        return sumOnDisk(getHapiHomeDir(), namespace, sessionId)
    }

    async deleteScratchlistAttachmentById(
        sessionId: string,
        namespace: string,
        attachmentId: string
    ): Promise<boolean> {
        const {
            deleteScratchlistAttachmentById: deleteById,
            getHapiHomeDir,
        } = await import('../scratchlistAttachments/storage')
        return deleteById(getHapiHomeDir(), namespace, sessionId, attachmentId)
    }

    async readScratchlistAttachment(
        hubPath: string
    ): Promise<{ buffer: Buffer; mimeType: string; filename: string } | null> {
        const { readScratchlistAttachmentFile, getHapiHomeDir } = await import('../scratchlistAttachments/storage')
        const read = await readScratchlistAttachmentFile(getHapiHomeDir(), hubPath)
        if (!read) return null
        return { buffer: read.buffer, mimeType: 'application/octet-stream', filename: 'attachment' }
    }

    handleMachineAlive(payload: { machineId: string; time: number; health?: unknown }): void {
        const wasActive = this.machineCache.getMachine(payload.machineId)?.active === true
        this.machineCache.handleMachineAlive(payload)
        const nowActive = this.machineCache.getMachine(payload.machineId)?.active === true
        if (!wasActive && nowActive) {
            // Runner recovery: requeue wakes whose rapid-retry budget expired.
            this.requeuePendingJobTerminalWakes()
        }
    }

    /**
     * Manual stop-runner for supervised hosts only (banner Restart).
     * Detached `hapi runner start` has no supervisor — stop would leave the
     * host offline. Require `metadata.supervisedRestart` (HAPI_RUNNER_SUPERVISED=1).
     */
    async restartMachineRunner(machineId: string, namespace: string): Promise<
        | { type: 'success'; message: string }
        | { type: 'error'; message: string; code: 'machine_not_found' | 'machine_offline' | 'restart_unsupported' | 'restart_failed' }
    > {
        const machine = this.machineCache.getMachineByNamespace(machineId, namespace)
            ?? this.machineCache.refreshMachine(machineId)
        if (!machine || machine.namespace !== namespace) {
            return { type: 'error', message: 'Machine not found', code: 'machine_not_found' }
        }
        if (!machine.active) {
            return { type: 'error', message: 'Machine is offline', code: 'machine_offline' }
        }
        if (machine.metadata?.supervisedRestart !== true) {
            return {
                type: 'error',
                message: 'Restart requires a supervised runner (HAPI_RUNNER_SUPERVISED=1); unsupervised stop would leave the host offline',
                code: 'restart_unsupported',
            }
        }
        try {
            await this.rpcGateway.stopRunner(machineId)
            return { type: 'success', message: 'Runner stop requested; supervisor will relaunch' }
        } catch (error) {
            return {
                type: 'error',
                message: error instanceof Error ? error.message : 'Failed to restart runner',
                code: 'restart_failed',
            }
        }
    }

    private expireInactive(): void {
        const expired = this.sessionCache.expireInactive()
        // Sort by most recent first so dedup keeps the newest session when multiple
        // duplicates for the same agent thread expire in the same sweep.
        const sorted = expired
            .map((id) => this.sessionCache.getSession(id))
            .filter((s): s is NonNullable<typeof s> => s != null)
            .sort((a, b) => (b.activeAt - a.activeAt) || (b.updatedAt - a.updatedAt))
        for (const session of sorted) {
            this.markSteerDispatchesUncertain(session)
            this.triggerDedupIfNeeded(session.id)
        }
        this.machineCache.expireInactive?.()
        // tiann/hapi#1820: `activeAt` expiry above only catches sessions whose
        // socket went quiet. Keepalive-only zombies keep `activeAt` fresh
        // forever, so reconcile their agent-health signal separately.
        this.sessionCache.reconcileKeepaliveIdle()
        // Piggybacked on the inactivity tick; not a logical part of expireInactive
        // but shares its 5s cadence (avoids a second timer).
        const releasedTo = new Map<string, number>()
        const matured = this.messageService.releaseMatureScheduledMessages(Date.now(), new Set(this.historyActionsInFlight), releasedTo)
        // A scheduled prompt starts its turn when it is released, not when it was sent.
        for (const sessionId of matured) {
            this.markPromptQueued(sessionId, Date.now())
        }
        this.wakeSessionsForScheduledMessages(releasedTo, Date.now())
        this.tickSessionTasks()
        // SOF-103: scheduled stops that came due (time, or a quota round).
        void this.scheduledStops.tick()
        this.reconcileDerivedToolWork()
    }

    /**
     * SOF-57 (upstream #2613): a due scheduled message only reaches a running
     * session. Resume an inactive one the way a job-end wake does; the next
     * tick (or the reconnect replay) then delivers the row. Only rows that came
     * due recently count, so old leftovers never wake a pile of sessions after
     * a hub restart. One attempt per session at a time; failures back off.
     */
    private wakeSessionsForScheduledMessages(releasedTo: ReadonlyMap<string, number>, now: number): void {
        for (const [sessionId, wake] of this.scheduledMessageWakes) {
            if (!wake.inFlight && !releasedTo.has(sessionId)) this.scheduledMessageWakes.delete(sessionId)
        }
        for (const [sessionId, scheduledAt] of releasedTo) {
            if (now - scheduledAt > SCHEDULED_WAKE_WINDOW_MS) continue
            const session = this.sessionCache.getSession(sessionId)
            if (!session || session.active || getRemovedSessionFlavor(session) !== null) continue
            const previous = this.scheduledMessageWakes.get(sessionId)
            if (previous && (previous.inFlight || now < previous.retryAt)) continue
            this.startSessionWake(this.scheduledMessageWakes, session, previous, '[scheduled-wake]')
        }
    }

    /**
     * Resume an inactive session for a wake (SOF-57 scheduled message, SOF-65
     * task). A successful resume waits `SCHEDULED_WAKE_ACTIVE_GRACE_MS` for the
     * process before another try; failures back off up to a minute.
     */
    private startSessionWake(
        wakes: Map<string, SessionWakeState>,
        session: Session,
        previous: SessionWakeState | undefined,
        logTag: string
    ): void {
        const sessionId = session.id
        const wake: SessionWakeState = {
            inFlight: true,
            retryAt: 0,
            backoffMs: previous?.backoffMs ?? 0,
            lastError: previous?.lastError,
            lastCode: previous?.lastCode
        }
        wakes.set(sessionId, wake)
        const settle = (error: { code: string; message: string } | null) => {
            wake.inFlight = false
            if (!error) {
                // Give the spawned process time to connect before another try.
                wake.backoffMs = 0
                wake.retryAt = Date.now() + SCHEDULED_WAKE_ACTIVE_GRACE_MS
                wake.lastCode = undefined
                return
            }
            wake.backoffMs = Math.min(Math.max(wake.backoffMs * 2, SCHEDULED_WAKE_MIN_BACKOFF_MS), SCHEDULED_WAKE_MAX_BACKOFF_MS)
            wake.retryAt = Date.now() + wake.backoffMs
            wake.lastCode = error.code
            const key = `${error.code}:${error.message}`
            if (wake.lastError !== key) {
                wake.lastError = key
                console.warn(`${logTag} resume failed`, { sessionId, ...error })
            }
        }
        void this.resumeSession(sessionId, session.namespace).then(
            (result) => settle(result.type === 'success' ? null : { code: result.code, message: result.message }),
            (error: unknown) => settle({ code: 'resume_failed', message: error instanceof Error ? error.message : String(error) })
        )
    }

    // ----- Session tasks (SOF-65) -----

    private get sessionTaskRunner(): SessionTaskRunner {
        this.sessionTaskRunnerInstance ??= new SessionTaskRunner({
            store: this.store,
            getSession: (sessionId) => this.sessionCache.getSession(sessionId),
            isIdle: (session) => this.isSessionIdleForTask(session),
            wake: (session) => this.wakeSessionForTask(session),
            sendPrompt: async (sessionId, payload) => {
                await this.sendMessage(sessionId, {
                    text: payload.text,
                    localId: payload.localId,
                    sentFrom: 'webapp',
                    deliveryMode: 'queue'
                })
            },
            cancelPrompt: (sessionId, localId) => this.cancelTaskPrompt(sessionId, localId),
            quotaBlockedUntil: (session) => this.quotaBlockedUntil(session),
            onTasksChanged: (sessionId) => this.emitSessionTasksChanged(sessionId),
            log: (message, detail) => console.warn(message, detail)
        })
        return this.sessionTaskRunnerInstance
    }

    private get sessionTasks(): SessionTaskService {
        this.sessionTaskServiceInstance ??= new SessionTaskService({
            store: this.store,
            runner: this.sessionTaskRunner,
            cancelPrompt: (sessionId, localId) => this.cancelTaskPrompt(sessionId, localId),
            onTasksChanged: (sessionId) => this.emitSessionTasksChanged(sessionId)
        })
        return this.sessionTaskServiceInstance
    }

    private tickSessionTasks(): void {
        // Tests may build the engine around a partial store.
        if (!this.store.sessionTasks) return
        for (const [sessionId, wake] of this.taskWakes) {
            const session = this.sessionCache.getSession(sessionId)
            if (!wake.inFlight && (!session || session.active)) this.taskWakes.delete(sessionId)
        }
        void this.sessionTaskRunner.tick().catch((error: unknown) => {
            console.warn('[session-task] tick failed', { error: error instanceof Error ? error.message : String(error) })
        })
    }

    /**
     * A task's prompt goes out only into an idle session: running, no turn,
     * nothing waiting for the user, no other prompt queued, no stop or history
     * action under way. The run waits otherwise (see SessionTaskRunner).
     */
    private isSessionIdleForTask(session: Session): boolean {
        if (!session.active || session.thinking) return false
        if (Object.keys(session.agentState?.requests ?? {}).length > 0) return false
        if (this.historyActionsInFlight.has(session.id) || this.stops.stopping.has(session.id)) return false
        const now = Date.now()
        return !this.store.messages.getUninvokedLocalMessages(session.id).some((message) =>
            message.deliveryState !== 'indeterminate'
            && (message.scheduledAt === null || message.scheduledAt <= now))
    }

    private wakeSessionForTask(session: Session): SessionWakeOutcome {
        if (session.active) return { type: 'active' }
        if (getRemovedSessionFlavor(session) !== null) return { type: 'refused', code: FLAVOR_REMOVED_CODE }
        const now = Date.now()
        const previous = this.taskWakes.get(session.id)
        if (previous?.inFlight) return { type: 'waking' }
        if (previous && now < previous.retryAt) {
            return previous.lastCode ? { type: 'refused', code: previous.lastCode } : { type: 'waking' }
        }
        let running = 0
        for (const wake of this.taskWakes.values()) if (wake.inFlight) running += 1
        if (running >= TASK_WAKE_MAX_CONCURRENT) return { type: 'waking' }
        this.startSessionWake(this.taskWakes, session, previous, '[session-task-wake]')
        return { type: 'waking' }
    }

    private quotaBlockedUntil(session: Session): number | null {
        const now = Date.now()
        const machineId = session.metadata?.machineId
        const key = machineId ?? `session:${session.id}`
        let until: number | null = null
        const reported = this.usageLimitUntil.get(key)
        if (reported !== undefined) {
            if (reported > now) until = reported
            else this.usageLimitUntil.delete(key)
        }
        if (machineId) {
            const cached = this.agentQuotaCache.exhaustedUntil(machineId, now)
            if (cached !== null) until = Math.max(until ?? 0, cached)
        }
        return until
    }

    /** Claude reported "usage limit reached" in a session: remember the reset for its machine. */
    private noteUsageLimit(sessionId: string, content: unknown): void {
        const resetAt = parseClaudeUsageLimitReset(content)
        if (resetAt === null || resetAt <= Date.now()) return
        const session = this.sessionCache.getSession(sessionId)
        const key = session?.metadata?.machineId ?? `session:${sessionId}`
        this.usageLimitUntil.set(key, Math.max(this.usageLimitUntil.get(key) ?? 0, resetAt))
    }

    private async cancelTaskPrompt(sessionId: string, localId: string): Promise<SessionTaskPromptOutcome> {
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, localId)
        if (lookup.status === 'absent') return 'none'
        if (lookup.status === 'invoked') return 'taken'
        const result = await this.messageService.cancelQueuedMessage(sessionId, localId)
        if (result.status === 'cancelled') return 'cancelled'
        if (result.status === 'invoked') return 'taken'
        return 'unconfirmed'
    }

    private emitSessionTasksChanged(sessionId: string): void {
        this.eventPublisher.emit({ type: 'session-tasks-changed', sessionId })
    }

    listSessionTasks(sessionId: string) {
        return this.sessionTasks.list(sessionId)
    }

    listSessionTaskRuns(sessionId: string, limit: number) {
        return this.sessionTasks.listRuns(sessionId, limit)
    }

    createSessionTask(sessionId: string, request: CreateSessionTaskRequest) {
        return this.sessionTasks.create(sessionId, request)
    }

    updateSessionTask(sessionId: string, taskId: string, patch: UpdateSessionTaskRequest) {
        return this.sessionTasks.update(sessionId, taskId, patch)
    }

    runSessionTaskNow(sessionId: string, taskId: string) {
        return this.sessionTasks.runNow(sessionId, taskId)
    }

    deleteSessionTask(sessionId: string, taskId: string) {
        return this.sessionTasks.delete(sessionId, taskId)
    }

    /**
     * Work-scoped liveness sweep, piggybacked on the 5s inactivity tick.
     *
     * `thinking` is turn-scoped: the CLI flips it false at the SDK result
     * even while autonomous rounds (background tasks, scheduled follow-ups)
     * keep streaming tool calls. For connected sessions that claim neither
     * thinking nor background tasks nor an attached job, derive "open tool
     * work" straight from the transcript tail and broadcast it as
     * `derivedToolWork`, so the session row shows work instead of a stale
     * "waiting". Sessions inside the queued-prompt thinking grace are left
     * alone — their spinner is already accounted for. When a session stops
     * being eligible while the flag is still set, clear it so the derived
     * signal never outlives the state it vouched for.
     */
    private reconcileDerivedToolWork(): void {
        const now = Date.now()
        const candidates: Session[] = []
        for (const session of this.sessionCache.getSessions()) {
            if (this.isDerivedToolWorkCandidate(session)) {
                candidates.push(session)
            } else if (session.derivedToolWork === true) {
                this.sessionCache.noteDerivedWork(session.id, false)
            }
        }
        if (candidates.length === 0) return
        // One batched primary-job read: a session with a running attached
        // job already renders work; the sweep must not double-report.
        const primaryJobs = this.getPrimaryAttachedJobsBySessionIds(candidates.map((session) => session.id))
        for (const session of candidates) {
            if ((primaryJobs.get(session.id) ?? null) !== null) continue
            this.sessionCache.noteDerivedWork(session.id, this.store.messages.getLiveToolWork(session.id))
        }
    }

    /** Eligibility for the derived-work sweep: connected, no thinking flag,
     *  and no declared background tasks. */
    private isDerivedToolWorkCandidate(session: Session): boolean {
        if (!session.active || session.thinking) return false
        if ((session.backgroundTaskCount ?? 0) > 0) return false
        return true
    }

    private reloadAll(): void {
        this.sessionCache.reloadAll()
        this.machineCache.reloadAll()
        this.reconcilePendingClaudeRewinds()
    }

    getOrCreateSession(
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string,
        requestedId?: string
    ): Session {
        return this.sessionCache.getOrCreateSession(
            tag,
            metadata,
            agentState,
            namespace,
            model,
            effort,
            modelReasoningEffort,
            requestedId
        )
    }

    adoptPreallocatedSession(
        id: string,
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string
    ): Session {
        return this.sessionCache.adoptPreallocatedSession(
            id,
            tag,
            metadata,
            agentState,
            namespace,
            model,
            effort,
            modelReasoningEffort
        )
    }

    getOrCreateMachine(id: string, metadata: unknown, runnerState: unknown, namespace: string): Machine {
        return this.machineCache.getOrCreateMachine(id, metadata, runnerState, namespace)
    }

    async sendMessage(
        sessionId: string,
        payload: {
            text: string
            localId?: string | null
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
            sentFrom?: 'telegram-bot' | 'webapp' | 'hapi-system'
            scheduledAt?: number | null
            deliveryMode?: MessageDeliveryMode | 'default'
        }
    ): Promise<void> {
        if (this.historyActionsInFlight.has(sessionId)) {
            throw new Error('Conversation history action already in progress')
        }
        // A prompt scheduled for later must not show the agent as working now;
        // the release tick marks the turn when it is delivered.
        const deferred = payload.scheduledAt != null && payload.scheduledAt > Date.now()
        // A repeat (weak-network retry) of a row the agent took already starts
        // no turn either.
        const duplicateOfInvoked = Boolean(
            payload.localId
            && this.store.messages.lookupQueuedMessage(sessionId, payload.localId).status === 'invoked'
        )
        if (!deferred && !duplicateOfInvoked && !this.sessionCache.getSession(sessionId)?.thinking) {
            this.automaticTitleSuggestionService.onTurnStarted(sessionId)
        }
        const steer = duplicateOfInvoked ? false : await this.followUpSteers(sessionId, payload)
        const { actualSessionId, createdAt: activeTurnStartedAt, inserted, alreadyInvoked } = await this.messageService.sendMessage(sessionId, {
            ...payload,
            deliveryMode: steer || payload.deliveryMode === 'default' ? 'queue' : payload.deliveryMode
        })
        if (alreadyInvoked) return
        // A replayed localId reuses its row, which an earlier steer may already have delivered.
        if (steer && inserted) this.steerFollowUp(actualSessionId, payload.localId!)
        const current = this.store.sessions.getSession(actualSessionId)
        const metadata = current?.metadata as Record<string, unknown> | null | undefined
        if (current && typeof metadata?.codexImportedAt === 'number') {
            this.store.sessions.updateSessionMetadata(actualSessionId,
                { ...metadata, codexImportedAt: null }, current.metadataVersion, current.namespace,
                { touchUpdatedAt: false })
            this.sessionCache.refreshSession(actualSessionId)
        }
        if (deferred) {
            this.sessionCache.recordSessionActivity(actualSessionId, Date.now())
            return
        }
        this.sessionCache.markMessageQueued(actualSessionId, Date.now(), activeTurnStartedAt)
        this.sessionCache.recordSessionActivity(actualSessionId, Date.now())
    }

    private markPromptQueued(sessionId: string, now: number): void {
        if (!this.sessionCache.getSession(sessionId)?.thinking) {
            this.automaticTitleSuggestionService.onTurnStarted(sessionId)
        }
        this.sessionCache.markMessageQueued(sessionId, now, now)
    }

    /**
     * Whether this send should be offered to the running turn. Steering is the
     * queued row's existing Steer action, so the message is always queued first
     * and simply stays queued when the turn cannot take it.
     */
    private async followUpSteers(
        sessionId: string,
        payload: { text: string; localId?: string | null; attachments?: unknown[]; scheduledAt?: number | null; deliveryMode?: MessageDeliveryMode | 'default' }
    ): Promise<boolean> {
        const session = this.sessionCache.getSession(sessionId)
        // Pi keeps its direct steer for an explicit request (attachments included).
        if (payload.deliveryMode === 'steer' && session?.metadata?.flavor === 'pi') return false
        if (!payload.localId || payload.scheduledAt != null || payload.attachments?.length) return false
        // Slash commands run between turns.
        if (payload.text.trimStart().startsWith('/')) return false
        if (!this.canSteerFollowUp(sessionId)) return false
        if (payload.deliveryMode !== 'default') return payload.deliveryMode === 'steer'
        const dataDir = this.resolveSettingsDataDir()
        if (!dataDir) return false
        // Unreadable settings queue too.
        const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir)).catch(() => null)
        return settings !== null && settings.followUpDefault !== 'queue'
    }

    /**
     * A turn that can take a steer now, with no approval or question waiting (a Claude steer would deny it).
     * An older Claude runner denies a decision that opens after this check, so it only gets the queue.
     */
    private canSteerFollowUp(sessionId: string): boolean {
        const session = this.sessionCache.getSession(sessionId)
        if (session?.metadata?.flavor === 'claude' && session.metadata.capabilities?.automaticSteer !== true) return false
        return Boolean(session?.active && session.thinking && hasActiveSteeringTurn(session))
            && Object.keys(session?.agentState?.requests ?? {}).length === 0
    }

    /** One steer at a time per session, and never past an older message that is still waiting. */
    private steerFollowUp(sessionId: string, localId: string): void {
        const attempt = async (): Promise<boolean> => {
            const now = Date.now()
            // Agent rows with a localId (OpenCode compaction events) are never acknowledged; only prompts wait.
            const oldest = this.store.messages.getUninvokedLocalMessages(sessionId, { deliverableOnly: true })
                .find((message) => unwrapRoleWrappedRecordEnvelope(message.content)?.role === 'user'
                    && (message.scheduledAt == null || message.scheduledAt <= now))
            // The turn may have ended, or asked for a decision, since the message was accepted.
            if ((oldest && oldest.localId !== localId) || !this.canSteerFollowUp(sessionId)) return true
            if (this.store.messages.lookupQueuedMessage(sessionId, localId).status !== 'queued') return true
            return (await this.steerQueuedMessage(sessionId, localId, { automatic: true })).status !== 'failed'
        }
        const run = (this.followUpSteerChains.get(sessionId) ?? Promise.resolve()).then(async () => {
            if (await attempt()) return
            // A runner may still be admitting the message to its own queue; try once more.
            await new Promise((resolve) => setTimeout(resolve, 1_000))
            await attempt()
        }).catch(() => undefined).finally(() => {
            if (this.followUpSteerChains.get(sessionId) === run) this.followUpSteerChains.delete(sessionId)
        })
        this.followUpSteerChains.set(sessionId, run)
    }

    async cancelQueuedMessage(
        sessionId: string,
        messageId: string
    ): Promise<CancelQueuedMessageResult> {
        return this.messageService.cancelQueuedMessage(sessionId, messageId)
    }

    async retryIndeterminateMessage(
        sessionId: string,
        messageId: string
    ): Promise<RetryIndeterminateMessageResult> {
        return this.messageService.retryIndeterminateMessage(sessionId, messageId)
    }

    /**
     * Ask the CLI to deliver one waiting-queue message into the active turn
     * (native steer). Supported for Claude, Pi, Codex, OpenCode, Antigravity,
     * and Cursor ACP sessions; the CLI's handler is registered per flavor. Legacy
     * stream-json Cursor sessions and other flavors are rejected by the
     * capability gate.
     */
    async steerQueuedMessage(
        sessionId: string,
        messageId: string,
        options?: { automatic?: boolean }
    ): Promise<SteerQueuedMessageResponse> {
        const session = this.getSession(sessionId)
        if (!session) {
            return { status: 'failed', error: 'Session not found', localId: null }
        }
        if (!isSteeringSupportedForSession(session.metadata)) {
            return { status: 'failed', error: 'Steering is only supported for Claude sessions', localId: null }
        }
        if (session.agentState?.controlledByUser === true && !session.metadata?.capabilities?.concurrentClients) {
            return { status: 'failed', error: 'Steering is only available for remote sessions', localId: null }
        }

        const invokedResponse = (message: DecryptedMessage): SteerQueuedMessageResponse => ({
            status: 'invoked',
            message: {
                id: message.id,
                seq: message.seq,
                localId: message.localId,
                content: message.content,
                createdAt: message.createdAt,
                invokedAt: message.invokedAt,
                scheduledAt: message.scheduledAt
            }
        })
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (lookup.status === 'absent') {
            return { status: 'failed', error: 'Message not found', localId: null }
        }
        if (lookup.status === 'invoked') {
            return invokedResponse(lookup.message)
        }
        const { localId, scheduledAt } = lookup
        if (!localId) {
            return { status: 'failed', error: 'Message has no localId', localId: null }
        }
        // Reject every scheduled row — mature ones included. A matured row is
        // released by the scheduled-FIFO path moments later anyway, and the web
        // never offers Steer on scheduled rows.
        if (scheduledAt != null) {
            return { status: 'failed', error: 'Scheduled messages cannot be steered', localId }
        }

        let failure: string
        try {
            const result = await this.rpcGateway.steerQueuedMessage(sessionId, localId, options)
            const settled = this.store.messages.lookupQueuedMessage(sessionId, messageId)
            if (settled.status === 'invoked') return { status: 'invoked', message: settled.message }
            if (result.steered) {
                return { status: 'steered', localId }
            }
            failure = result.error ?? 'Steer failed'
        } catch (error) {
            failure = error instanceof Error ? error.message : 'Steer failed'
        }
        // The consumed event can win the race against an RPC error or stale
        // negative reply. Persisted invocation is authoritative in either case.
        const current = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (current.status === 'invoked') return invokedResponse(current.message)
        return { status: 'failed', error: failure, localId }
    }

    sweepImmediateQueuedOnSessionEnd(sessionId: string, invokedAt: number): void {
        // SOF-60: the sweep is for a CLI that exited on its own. One the hub is
        // ending because the user asked to stop leaves its queue for the next run.
        if (this.stops.queueProtectedUntil.has(sessionId)) {
            if ((this.stops.queueProtectedUntil.get(sessionId) ?? 0) > Date.now()) return
            this.stops.queueProtectedUntil.delete(sessionId)
        }
        this.messageService.sweepImmediateQueuedOnSessionEnd(sessionId, invokedAt)
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    ): Promise<void> {
        // Do not clear agentState.requests here on PermissionRequestNotFoundError.
        // A concurrent first answer may still be finalizing asynchronously; hub-side
        // cancel would race it into "canceled" and drop the real decision
        // (tiann/hapi#2415 review). CLI orphan finalize owns sticky-badge cleanup.
        await this.rpcGateway.approvePermission(sessionId, requestId, mode, allowTools, decision, answers)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    ): Promise<void> {
        await this.rpcGateway.denyPermission(sessionId, requestId, decision)
    }

    /**
     * Ask the agent to stop the turn it is on. The wait for the CLI's
     * acknowledgement is bounded (SOF-60): `RpcTimeoutError` past it,
     * `RpcTargetMissingError` when no CLI socket is there.
     *
     * When the queue is held after a stop (SOF-57 setting off), the grace that
     * keeps a session with a queued prompt shown as running after an idle
     * report ends here: no prompt is about to start the next turn.
     */
    async abortSession(sessionId: string, timeoutMs: number = ABORT_RPC_TIMEOUT_MS): Promise<void> {
        const continueQueue = await this.continueQueueAfterStop()
        if (!continueQueue) this.sessionCache.clearQueuedThinkingGrace(sessionId)
        await this.rpcGateway.abortSession(sessionId, { continueQueue, timeoutMs })
    }

    /**
     * SOF-60 (upstream #2722): stop a session that an Abort did not stop, and
     * say which way it went.
     *
     * The agent is asked once more (its queue held) and given a moment. A
     * session still running after that has its process ended by the runner
     * (`killed`) when the caller allows it (`kill`: only for a session that can
     * be resumed) and a runner of the session's namespace started it.
     * Otherwise the hub only marks the session stopped (`detached`) and keeps
     * the stop armed for when the session reports running again.
     *
     * The session need not be online: the case this is for is one whose CLI
     * socket is gone while the hub still shows it running.
     */
    async forceStopSession(sessionId: string, options: { kill: boolean }): Promise<ForceStopResult> {
        const existing = this.stops.requests.get(sessionId)
        if (existing) return existing
        const operation = this.forceStopOnce(sessionId, options.kill === true)
        this.stops.requests.set(sessionId, operation)
        try {
            return await operation
        } finally {
            if (this.stops.requests.get(sessionId) === operation) this.stops.requests.delete(sessionId)
        }
    }

    private async forceStopOnce(sessionId: string, kill: boolean): Promise<ForceStopResult> {
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        if (!session) throw new Error('Session not found')
        // A stop left armed from an earlier attempt counts as still running: the turn was never seen to end.
        if (!session.thinking && this.armedAbortAt(sessionId) === null) return { outcome: 'already-idle' }
        // This request takes over from it.
        this.disarmPendingAbort(sessionId)

        if (await this.abortOnceMore(sessionId)) return { outcome: 'aborted' }

        const state: ForceStopUnderWay = { askedAt: 0, processEnded: false, resumed: false, reportedEnd: false }
        this.stops.stopping.set(sessionId, state)
        let outcome: ForceStopOutcome = 'detached'
        try {
            const metadata = this.sessionCache.getSession(sessionId)?.metadata
            if (kill && metadata && await this.endSessionProcess(sessionId, session.namespace, metadata, state)) {
                state.processEnded = true
                await this.settleEndedProcess(sessionId, state)
                outcome = 'killed'
            }
        } finally {
            this.stops.stopping.delete(sessionId)
        }
        if (outcome === 'detached') {
            // Only what the hub knows by itself: the session is not running here.
            // The full end of the session is not run: the turn may still be
            // going on a machine the hub could not reach.
            this.sessionCache.handleSessionEnd({ sid: sessionId, time: Date.now() })
            this.armPendingAbort(sessionId)
        }
        return { outcome }
    }

    /** One more Abort (queue held), and a moment for the agent to show that it stopped. */
    private async abortOnceMore(sessionId: string): Promise<boolean> {
        // After a forced stop the session is to read as stopped: no queued prompt starts the next turn.
        this.sessionCache.clearQueuedThinkingGrace(sessionId)
        const stopped = (): boolean => {
            const session = this.sessionCache.getSession(sessionId)
            return session != null && !session.thinking
        }
        const until = Date.now() + this.forceStopWaits.abortGraceMs
        const attempt: Promise<'answered' | 'nobody-there' | 'unanswered'> = this.rpcGateway
            .abortSession(sessionId, { continueQueue: false, timeoutMs: FORCE_STOP_ABORT_TIMEOUT_MS })
            .then(
                () => 'answered' as const,
                (error: unknown) => error instanceof RpcTargetMissingError ? 'nobody-there' as const : 'unanswered' as const
            )
        const answer = await Promise.race([attempt, this.waitUntil(stopped, until)])
        // Nobody there to take it: ending the process is the only way left.
        if (answer !== 'nobody-there') await this.waitUntil(stopped, until)
        return stopped()
    }

    /** Resolves as soon as `done` holds, or when `until` has passed (null then). */
    private async waitUntil(done: () => boolean, until: number): Promise<true | null> {
        while (!done()) {
            if (Date.now() >= until) return null
            await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS))
        }
        return true
    }

    /**
     * Have the runner end the session's process. True once it confirmed the
     * process is gone; false when there is no runner to ask, none answered in
     * time, or it says the process is still alive.
     */
    private async endSessionProcess(
        sessionId: string,
        namespace: string,
        meta: NonNullable<Session['metadata']>,
        state: { askedAt: number }
    ): Promise<boolean> {
        const machineId = meta.machineId
        const startedByRunner = meta.startedBy === 'runner' || meta.startedFromRunner === true
        // A wrapper that serves several sessions at once is not one session's to end.
        if (!machineId || !startedByRunner || meta.capabilities?.concurrentClients === true) return false
        // Which Runner started the session is the CLI's word: only a Runner of the
        // session's own namespace is asked to end anything.
        if (!this.getMachineByNamespace(machineId, namespace)) return false

        const askedAt = Date.now()
        state.askedAt = askedAt
        // From here on the CLI may report the end of its session: its queue stays.
        this.stops.queueProtectedUntil.set(sessionId, askedAt + FORCE_STOP_QUEUE_PROTECT_MS)
        // …and it may archive itself on the way out. That is undone when it shows.
        this.scheduleArchiveUndo(sessionId, askedAt)
        const timeLeft = (): number => Math.max(1_000, askedAt + FORCE_STOP_STOP_TIMEOUT_MS - Date.now())
        let status: Awaited<ReturnType<RpcGateway['stopRunnerSession']>>
        try {
            status = await this.rpcGateway.stopRunnerSession(machineId, sessionId, { timeoutMs: timeLeft(), namespace })
            // The runner may not know the session, and still know the process the hub has on record.
            if (status === 'unknown' && typeof meta.hostPid === 'number' && meta.hostPid > 0) {
                status = await this.rpcGateway.stopRunnerSession(machineId, `PID-${meta.hostPid}`, {
                    timeoutMs: timeLeft(),
                    namespace,
                    ...(meta.hostStartMarker ? { processStartMarker: meta.hostStartMarker } : {})
                })
            }
        } catch (error) {
            console.warn('[force-stop] the runner could not be asked to end the session', {
                sessionId,
                machineId,
                error: error instanceof Error ? error.message : error
            })
            return false
        }
        return status === 'stopped' || status === 'already_gone'
    }

    /**
     * The runner confirmed the process is gone. Whether or not the CLI reported
     * the end of its session on its way out, the session is over on the hub's
     * side too, and it stays in the list.
     */
    private async settleEndedProcess(sessionId: string, state: ForceStopUnderWay): Promise<void> {
        const socketLeft = await this.waitUntil(
            () => !this.messageService.hasCliSocket(sessionId),
            Date.now() + this.forceStopWaits.socketLeaveMs
        ) !== null
        if (!socketLeft && !state.resumed) {
            console.warn('[force-stop] the CLI\'s socket did not leave with its process', { sessionId })
        }
        // A breath for what was in flight on the hub's own side of that socket.
        await this.waitUntil(() => false, Date.now() + this.forceStopWaits.settleMs)
        // The old socket is gone, so its end-of-session report cannot be late any more.
        if (socketLeft) this.stops.queueProtectedUntil.delete(sessionId)
        if (state.resumed) return
        await this.undoCliArchive(sessionId, state.askedAt)
        // The CLI's own report ran the full end of the session already; a process
        // killed outright (or one whose report was lost) left it to the hub.
        if (!state.reportedEnd) this.handleSessionEnd({ sid: sessionId, time: Date.now(), reason: 'terminated' })
    }

    /**
     * A CLI that exits marks its session archived. One the hub ended because
     * the user asked to stop is to be used again, so an archive written by the
     * CLI since `notBefore` is taken back.
     */
    private async undoCliArchive(sessionId: string, notBefore: number): Promise<void> {
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        const metadata = session?.metadata
        if (!metadata || metadata.lifecycleState !== 'archived' || metadata.archivedBy !== 'cli') return
        if (typeof metadata.lifecycleStateSince === 'number' && metadata.lifecycleStateSince < notBefore) return
        try {
            await this.sessionCache.clearSessionArchiveMetadata(sessionId)
        } catch (error) {
            console.warn('[force-stop] could not take back the archive the CLI wrote', {
                sessionId,
                error: error instanceof Error ? error.message : error
            })
        }
    }

    /** The archive may land after the first look: look again a few times, unless the session is back by then. */
    private scheduleArchiveUndo(sessionId: string, askedAt: number): void {
        const delays = FORCE_STOP_UNARCHIVE_RECHECK_MS
        this.stops.undoCliArchiveUntil.set(sessionId, askedAt + delays[delays.length - 1])
        delays.forEach((delay, index) => {
            const timer = setTimeout(() => {
                if (!this.stops.undoCliArchiveUntil.has(sessionId)) return
                if (index === delays.length - 1) this.stops.undoCliArchiveUntil.delete(sessionId)
                void this.undoCliArchive(sessionId, askedAt)
            }, delay)
            timer.unref?.()
        })
    }

    /**
     * The session reported the turn that could not be stopped as still
     * running: one more Abort goes out now, before anything queued is replayed.
     */
    private abortBeforeQueueReplay(sessionId: string, armedAt: number): void {
        this.disarmPendingAbort(sessionId)
        const inFlight = Symbol(sessionId)
        this.stops.abortBeforeReplay.set(sessionId, inFlight)
        void this.rpcGateway.abortSession(sessionId, { continueQueue: false, timeoutMs: FORCE_STOP_ABORT_TIMEOUT_MS })
            .then(
                () => undefined,
                (error: unknown) => {
                    // Its socket left before the Abort was taken: the stop stays armed for the next time.
                    if (error instanceof RpcTargetMissingError && error.code === 'socket-disconnected') {
                        this.armPendingAbort(sessionId, armedAt)
                    }
                }
            )
            .finally(() => {
                if (this.stops.abortBeforeReplay.get(sessionId) === inFlight) this.stops.abortBeforeReplay.delete(sessionId)
            })
    }

    /** When the session's stop was armed, or null when none is or its time has passed. */
    private armedAbortAt(sessionId: string): number | null {
        const armedAt = this.stops.pendingAbortArmedAt.get(sessionId)
        if (armedAt === undefined) return null
        return Date.now() - armedAt < PENDING_ABORT_TTL_MS ? armedAt : null
    }

    /** Keep a stop the hub could only record: it is sent when the session next reports running, within `PENDING_ABORT_TTL_MS`. */
    private armPendingAbort(sessionId: string, armedAt: number = Date.now()): void {
        const timeLeft = PENDING_ABORT_TTL_MS - (Date.now() - armedAt)
        if (timeLeft <= 0) {
            this.disarmPendingAbort(sessionId)
            return
        }
        this.clearPendingAbortTimer(sessionId)
        this.stops.pendingAbortArmedAt.set(sessionId, armedAt)
        const timer = setTimeout(() => this.disarmPendingAbort(sessionId), timeLeft)
        timer.unref?.()
        this.stops.pendingAbortTimers.set(sessionId, timer)
    }

    private disarmPendingAbort(sessionId: string): void {
        this.stops.pendingAbortArmedAt.delete(sessionId)
        this.clearPendingAbortTimer(sessionId)
    }

    private clearPendingAbortTimer(sessionId: string): void {
        const timer = this.stops.pendingAbortTimers.get(sessionId)
        if (timer) clearTimeout(timer)
        this.stops.pendingAbortTimers.delete(sessionId)
    }

    /** Hub setting `continueQueueAfterStop` (SOF-57); default and unreadable settings continue. */
    private async continueQueueAfterStop(): Promise<boolean> {
        const dataDir = this.resolveSettingsDataDir()
        if (!dataDir) return true
        const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir)).catch(() => null)
        return settings?.continueQueueAfterStop !== false
    }

    /**
     * Stop one background task of the session's Claude process (SOF-49).
     * SOF-98: when no Claude process runs any more (it was stopped), its tasks
     * went with it and nobody can stop them: the stale list is dropped and the
     * stop counts as done (`cleared`).
     */
    async stopBackgroundTask(sessionId: string, taskId: string): Promise<{ stopped: boolean; error?: string; cleared?: boolean }> {
        const result = await this.rpcGateway.stopBackgroundTask(sessionId, taskId)
        if (!result.stopped && result.notRunning) {
            this.sessionCache.setBackgroundTasks(sessionId, [])
            return { stopped: true, cleared: true }
        }
        return { stopped: result.stopped, ...(result.error !== undefined ? { error: result.error } : {}) }
    }

    /** SOF-103: the session's armed scheduled stop, or null. */
    getScheduledStop(sessionId: string): ScheduledStop | null {
        return this.scheduledStops.get(sessionId)
    }

    /** SOF-103: arm (or replace) the session's scheduled stop. */
    setScheduledStop(sessionId: string, trigger: ScheduledStopTrigger): ScheduledStop {
        return this.scheduledStops.set(sessionId, trigger)
    }

    /** SOF-103: disarm the session's scheduled stop; true when one was armed. */
    cancelScheduledStop(sessionId: string): boolean {
        return this.scheduledStops.cancel(sessionId)
    }

    /** @internal tests: one round of quota checks for armed quota stops. */
    async pollScheduledStopQuotasForTests(): Promise<void> {
        await this.scheduledStops.pollNow()
    }

    /** @internal tests: what the 5-s tick does for scheduled stops, as of `now`. */
    async tickScheduledStopsForTests(now?: number): Promise<void> {
        await this.scheduledStops.tick(now)
    }

    /**
     * SOF-103: a scheduled stop came due. The session is stopped as by the
     * user's stop button (Abort, then the forced stop when the turn goes on),
     * with one difference: the queue is always held, whatever
     * `continueQueueAfterStop` says. Whoever plans a stop (e.g. to save the
     * plan's limit) does not want the next queued prompt to start a new turn.
     *
     * An idle session is aborted too: Claude's process (and with it its
     * background tasks) ends. The chat gets an event line saying so.
     */
    private async runScheduledStop(sessionId: string, reason: ScheduledStopFireReason): Promise<void> {
        const session = this.sessionCache.getSession(sessionId)
        if (!session) return
        const wasActive = session.active
        // First, so no task prompt is queued into (or wakes) the session being stopped.
        const pausedTasks = await this.pauseSessionTasksForStop(sessionId)
        // Read again: the session may have moved on while the tasks were paused.
        const result = await this.stopForSchedule(this.sessionCache.getSession(sessionId) ?? session)
        if (result === 'not-running' && !wasActive && pausedTasks === 0) return
        const why = describeScheduledStopReason(reason)
        const tasksNote = pausedTasks === 0
            ? ''
            : `; ${pausedTasks} ${pausedTasks === 1 ? 'wiederkehrende Aufgabe' : 'wiederkehrende Aufgaben'} pausiert`
        this.addHubEventMessage(
            sessionId,
            result === 'unreachable'
                ? `Geplanter Stopp (${why}) fehlgeschlagen: Session nicht erreichbar${tasksNote}`
                : `Automatisch gestoppt (${why})${tasksNote}`
        )
    }

    /**
     * SOF-103 with SOF-65: a scheduled stop is to stop everything, and a
     * repeat or queue task would start the next turn (or wake the session)
     * a few seconds later. Its active tasks are paused; the user resumes them.
     * Returns how many were paused.
     */
    private async pauseSessionTasksForStop(sessionId: string): Promise<number> {
        // Tests may build the engine around a partial store.
        if (!this.store.sessionTasks) return 0
        let paused = 0
        for (const task of this.sessionTasks.list(sessionId)) {
            if (task.paused) continue
            try {
                const result = await this.sessionTasks.update(sessionId, task.id, { paused: true })
                if (result.ok) paused += 1
            } catch (error) {
                console.warn('[scheduled-stop] could not pause a session task', {
                    sessionId,
                    taskId: task.id,
                    error: error instanceof Error ? error.message : error
                })
            }
        }
        return paused
    }

    private async stopForSchedule(session: Session): Promise<'stopped' | 'not-running' | 'unreachable'> {
        const sessionId = session.id
        // Like the web's stop: the process may be ended when the session can be resumed afterwards.
        const kill = getRemovedSessionFlavor(session) === null && Boolean(session.metadata?.path)
        if (session.thinking || this.armedAbortAt(sessionId) !== null) {
            const { outcome } = await this.forceStopSession(sessionId, { kill })
            return outcome === 'detached' ? 'unreachable' : 'stopped'
        }
        if (!session.active) return 'not-running'
        this.sessionCache.clearQueuedThinkingGrace(sessionId)
        try {
            await this.rpcGateway.abortSession(sessionId, { continueQueue: false, timeoutMs: ABORT_RPC_TIMEOUT_MS })
            return 'stopped'
        } catch {
            // No answer. Nothing to end unless background tasks are still listed.
        }
        const metadata = session.metadata
        if ((session.backgroundTasks?.length ?? 0) === 0) return 'not-running'
        if (!kill || !metadata) return 'unreachable'
        const state: ForceStopUnderWay = { askedAt: 0, processEnded: false, resumed: false, reportedEnd: false }
        this.stops.stopping.set(sessionId, state)
        try {
            if (await this.endSessionProcess(sessionId, session.namespace, metadata, state)) {
                state.processEnded = true
                await this.settleEndedProcess(sessionId, state)
                return 'stopped'
            }
        } finally {
            this.stops.stopping.delete(sessionId)
        }
        return 'unreachable'
    }

    /** A session event line written by the hub itself (rendered like the CLI's `message` events). */
    private addHubEventMessage(sessionId: string, text: string): void {
        const content = {
            role: 'agent',
            content: { id: randomUUID(), type: 'event', data: { type: 'message', message: text } }
        }
        try {
            const msg = this.store.messages.addMessage(sessionId, content)
            this.eventPublisher.emit({
                type: 'message-received',
                sessionId,
                message: {
                    id: msg.id,
                    seq: msg.seq,
                    localId: msg.localId,
                    content: msg.content,
                    createdAt: msg.createdAt,
                    invokedAt: msg.invokedAt
                }
            })
        } catch (error) {
            console.warn('[scheduled-stop] could not write the chat note', {
                sessionId,
                error: error instanceof Error ? error.message : error
            })
        }
    }

    private assertConversationHistoryIdle(session: Session, allowRunningHistoricalFork = false, requireActive = true): void {
        if (requireActive && !session.active) {
            throw new Error('Session must be active')
        }
        if (session.active && session.agentState?.controlledByUser === true && !session.metadata?.capabilities?.concurrentClients) {
            throw new Error('Conversation history actions require a remote session')
        }
        if (session.thinking && !allowRunningHistoricalFork) {
            throw new Error('Session is busy')
        }
        if (session.metadata?.conversationHistoryDiverged === true) {
            throw new Error('Conversation history is diverged; refuse further fork/rewind')
        }
        const queued = this.store.messages.getUninvokedLocalMessages(session.id)
        if (queued.length > 0) {
            throw new Error('Session has queued messages')
        }
        // A pending Claude rewind means the hub transcript and the native
        // boundary are mid-handoff: the hub truncated at RPC success and the
        // CLI is re-arming the native boundary. Forking or rewinding here
        // would copy rows the native side already dropped (the #1673 class of
        // drift), so history actions wait for the next prompt to settle it.
        if (session.metadata?.claudeRewind) {
            throw new Error('A Claude rewind is pending; send a message to settle it first')
        }
    }

    /** Stale localIds must fail before native fork/rewind mutates agent history. */
    private assertInvokedHistoryBoundary(sessionId: string, messageLocalId: string): void {
        const boundary = this.store.messages.getAllMessages(sessionId).find(
            (message) => message.localId === messageLocalId && message.invokedAt != null
        )
        if (!boundary) {
            throw new Error('History boundary message not found or not yet invoked')
        }
    }

    /**
     * Claude `--fork-session` materializes only after the child process starts.
     * Poll until the child metadata has a native id distinct from the source.
     */
    private async waitForClaudeForkBound(
        childId: string,
        sourceNativeSessionId: string,
        timeoutMs: number = 60_000
    ): Promise<boolean> {
        const startedAt = Date.now()
        while (Date.now() - startedAt < timeoutMs) {
            this.sessionCache.refreshSession(childId)
            const child = this.sessionCache.getSession(childId)
            const boundId = child?.metadata?.claudeSessionId
            if (
                typeof boundId === 'string'
                && boundId.length > 0
                && boundId !== sourceNativeSessionId
            ) {
                return true
            }
            // Give the runner a few seconds to come up before treating inactivity as failure.
            if (child && !child.active && Date.now() - startedAt > 5_000) {
                return false
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    private restoreForkSummaryMetadata(
        childId: string,
        namespace: string,
        summary: NonNullable<Session['metadata']>['summary']
    ): void {
        if (!summary) return
        for (let retry = 0; retry < 5; retry++) {
            const current = this.sessionCache.refreshSession(childId)
            if (!current?.metadata) return
            if (current.metadata.name?.trim()) return
            const updated = this.store.sessions.updateSessionMetadata(
                childId,
                { ...current.metadata, summary },
                current.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (updated.result === 'success') { this.sessionCache.refreshSession(childId); return }
            if (updated.result === 'error') return
        }
    }

    /** Drop history locators that no longer have a corresponding message row. */
    private scrubHistoryLocators(sessionId: string, namespace: string): void {
        const remainingLocalIds = new Set(
            this.store.messages.getAllMessages(sessionId)
                .flatMap((message) => (message.localId ? [message.localId] : []))
        )
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!session?.metadata) return

            const nextMetadata: Record<string, unknown> = { ...session.metadata }
            let changed = false

            const points = session.metadata.conversationHistoryPoints
            if (points) {
                const nextPoints = Object.fromEntries(
                    Object.entries(points).filter(([localId]) => remainingLocalIds.has(localId))
                )
                if (Object.keys(nextPoints).length !== Object.keys(points).length) {
                    changed = true
                    if (Object.keys(nextPoints).length > 0) {
                        nextMetadata.conversationHistoryPoints = nextPoints
                    } else {
                        delete nextMetadata.conversationHistoryPoints
                    }
                }
            }

            const indexes = session.metadata.conversationHistoryIndexes
            if (indexes) {
                const nextIndexes = Object.fromEntries(
                    Object.entries(indexes).filter(([localId]) => remainingLocalIds.has(localId))
                )
                if (Object.keys(nextIndexes).length !== Object.keys(indexes).length) {
                    changed = true
                    if (Object.keys(nextIndexes).length > 0) {
                        nextMetadata.conversationHistoryIndexes = nextIndexes
                    } else {
                        delete nextMetadata.conversationHistoryIndexes
                    }
                }
            }

            const turns = session.metadata.conversationHistoryTurns
            if (turns) {
                const nextTurns = Object.fromEntries(
                    Object.entries(turns).filter(([localId]) => remainingLocalIds.has(localId))
                )
                if (Object.keys(nextTurns).length !== Object.keys(turns).length) {
                    changed = true
                    if (Object.keys(nextTurns).length > 0) {
                        nextMetadata.conversationHistoryTurns = nextTurns
                    } else {
                        delete nextMetadata.conversationHistoryTurns
                    }
                }
            }

            const entryIds = session.metadata.conversationHistoryEntryIds
            if (entryIds) {
                const nextEntryIds = Object.fromEntries(
                    Object.entries(entryIds).filter(([localId]) => remainingLocalIds.has(localId))
                )
                if (Object.keys(nextEntryIds).length !== Object.keys(entryIds).length) {
                    changed = true
                    if (Object.keys(nextEntryIds).length > 0) {
                        nextMetadata.conversationHistoryEntryIds = nextEntryIds
                    } else {
                        delete nextMetadata.conversationHistoryEntryIds
                    }
                }
            }

            if (!changed) return

            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                nextMetadata,
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
            this.sessionCache.refreshSession(sessionId)
        }
    }

    private markConversationHistoryDiverged(sessionId: string, namespace: string): void {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!session?.metadata) return
            if (session.metadata.conversationHistoryDiverged === true) return

            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                { ...session.metadata, conversationHistoryDiverged: true },
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
            this.sessionCache.refreshSession(sessionId)
        }
    }

    private isPtySession(sessionId: string, namespace: string): boolean {
        const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
        return (session?.agentState as { startingMode?: string } | null)?.startingMode === 'pty'
    }

    async branchConversation(
        sessionId: string,
        namespace: string,
        request: BranchConversationRequest
    ): Promise<({ type: 'success' } & BranchConversationResponse) | { type: 'error'; message: string; code?: FlavorRemovedCode }> {
        const candidate = this.sessionCache.getSessionByNamespace(sessionId, namespace)
        if (candidate && isRemovedFlavor(candidate.metadata?.flavor)) {
            return { type: 'error', message: removedFlavorMessage(candidate.metadata?.flavor), code: FLAVOR_REMOVED_CODE }
        }
        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Conversation history action already in progress' }
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            const access = this.resolveSessionAccess(sessionId, namespace)
            if (!access.ok) throw new Error('Session not found or access denied')
            const source = access.session
            const childId = branchSessionId(namespace, sessionId, request.requestId)
            const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex')
            const existing = this.getSessionByNamespace(childId, namespace)
            if (existing) {
                if (existing.metadata?.conversationBranch?.requestFingerprint !== fingerprint) {
                    throw new Error('Branch request id was already used with different options')
                }
                return { type: 'success', sessionId: childId,
                    ...(existing.metadata.conversationBranch.state !== 'started'
                        ? { warning: 'Launch outcome is uncertain. Inspect this child before starting another branch.' } : {}) }
            }
            this.assertConversationHistoryIdle(source, false, false)
            if (request.agent !== 'claude') {
                throw new Error('Branches can only start Claude Code sessions')
            }
            const machineId = source.metadata?.machineId
            const directory = source.metadata?.path
            const machine = machineId ? this.getMachineByNamespace(machineId, namespace) : undefined
            if (!machineId || !directory || !machine?.active) throw new Error('Source machine must be online')
            if (request.model) {
                const catalog = await this.listClaudeModelsForMachine(machineId)
                const models = catalog.availableModels?.map(model => model.value)
                if (!catalog.success || !models?.includes(request.model)) throw new Error('Selected model is not available on the source machine')
            }
            // Catalog discovery is asynchronous; reject if a new turn began meanwhile.
            const latestSource = this.getSessionByNamespace(sessionId, namespace)
            if (!latestSource) throw new Error('Source session no longer exists')
            this.assertConversationHistoryIdle(latestSource, false, false)
            if (latestSource.metadata?.machineId !== machineId || latestSource.metadata?.path !== directory) {
                throw new Error('Source location changed; reopen the branch dialog')
            }
            // Freeze the invoked prefix before any asynchronous spawn work. Pending
            // inputs and subsequent source events can never enter this reference.
            const reference = buildBranchPrompt(this.store.messages.getAllMessages(sessionId), request)
            const branch = {
                sourceSessionId: sessionId, messageLocalId: request.messageLocalId, messageId: request.messageId,
                boundary: request.boundary, mode: 'visible-text' as const,
                requestFingerprint: fingerprint, state: 'launching' as const,
                createdAt: Date.now(), messageCount: reference.messageCount, workspace: request.workspace
            }
            this.sessionCache.getOrCreateSession(`machine-spawn:${childId}`, {
                path: directory, host: source.metadata?.host ?? 'unknown', machineId,
                flavor: request.agent, startedBy: 'runner', startedFromRunner: true,
                forkedFrom: sessionId, conversationBranch: branch,
                summary: { text: `Branch: ${source.metadata?.name ?? source.metadata?.summary?.text ?? 'Conversation'}`, updatedAt: Date.now() }
            }, null, namespace, request.model, undefined, undefined, childId)
            // Persist before dispatch so a lost RPC response never loses the
            // reference/instruction. A mature scheduled row is redelivered until
            // CLI acknowledgement, including after hub restart. A retry returns
            // this same child without spawning.
            const localId = `branch-${request.requestId}`
            const scheduledAt = Date.now()
            this.store.messages.addMessage(childId, {
                role: 'user', content: { type: 'text', text: reference.text },
                meta: { sentFrom: 'webapp', deliveryMode: 'queue' }
            }, localId, scheduledAt)
            let warning: string | undefined
            try {
                const spawn = await this.rpcGateway.spawnSession(
                    machineId, directory, request.agent, request.model,
                    undefined, undefined, request.workspace === 'worktree' ? 'worktree' : 'simple',
                    request.worktreeName, undefined, undefined, undefined, undefined,
                    undefined, 'remote', undefined, childId
                )
                if (spawn.type !== 'success') {
                    if (spawn.childStarted === false) {
                        await this.deleteSession(childId)
                        return { type: 'error', message: spawn.message }
                    }
                    throw new Error(spawn.message)
                }
                if (spawn.sessionId !== childId) throw new Error('Runner returned a different branch session id')
                await this.sendMessage(childId, { text: reference.text, localId, scheduledAt, deliveryMode: 'queue' })
            } catch (error) {
                warning = `Launch outcome is uncertain. Inspect this child before retrying: ${error instanceof Error ? error.message : String(error)}`
            }
            // Merge with CLI metadata using version checks; never overwrite a native binding.
            for (let attempt = 0; attempt < 3; attempt++) {
                const child = this.sessionCache.refreshSession(childId)
                if (!child?.metadata) break
                const result = this.store.sessions.updateSessionMetadata(childId, {
                    ...child.metadata, conversationBranch: { ...branch, state: warning ? 'uncertain' : 'started' }
                }, child.metadataVersion, namespace, { touchUpdatedAt: false })
                if (result.result !== 'version-mismatch') break
            }
            this.sessionCache.refreshSession(childId)
            return { type: 'success', sessionId: childId, ...(warning ? { warning } : {}) }
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        } finally {
            this.historyActionsInFlight.delete(sessionId)
        }
    }

    async forkConversation(
        sessionId: string,
        namespace: string,
        messageLocalId?: string,
        latestCompleted = false,
        boundary?: ForkBoundary
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string; code?: ForkBoundaryErrorCode | FlavorRemovedCode }> {
        const candidate = this.sessionCache.getSessionByNamespace(sessionId, namespace)
        if (candidate && isRemovedFlavor(candidate.metadata?.flavor)) {
            return { type: 'error', message: removedFlavorMessage(candidate.metadata?.flavor), code: FLAVOR_REMOVED_CODE }
        }
        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Conversation history action already in progress' }
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            return await this.forkConversationUnlocked(sessionId, namespace, messageLocalId, latestCompleted, boundary)
        } finally {
            this.historyActionsInFlight.delete(sessionId)
        }
    }

    /**
     * Re-check a fork-preview boundary against the live transcript, right
     * after the confirm lock is taken and before any flavor dispatch. Returns
     * a human-readable reason when the source moved since the preview.
     */
    private boundaryMovedReason(
        sessionId: string,
        source: Session,
        boundary: ForkBoundary,
        expectedMode: ForkBoundary['mode'],
        messageLocalId?: string
    ): string | null {
        if (boundary.mode !== expectedMode) {
            return `Boundary token describes a ${boundary.mode} boundary, not ${expectedMode}`
        }
        if ((expectedMode === 'message' || expectedMode === 'rewind') && boundary.messageLocalId !== messageLocalId) {
            return 'Boundary token does not match the requested message'
        }
        // The preview chose its admission path (live guards vs archived-fork
        // rules) from the source's active state; a transition between preview
        // and confirm routes the confirm onto a path the token was not minted
        // for: an inactive source fails the archived-fork admission (or forks
        // archived state that ignores a live cut), a reopened one runs the
        // live path with an archived cut.
        if (boundary.sourceActive !== undefined && boundary.sourceActive !== source.active) {
            return boundary.sourceActive
                ? 'The source session stopped running since the preview'
                : 'The source session was reopened since the preview'
        }
        if (boundary.epoch !== this.store.messages.getMessageEpoch(sessionId)) {
            return 'Conversation history changed since the preview'
        }
        const rows = this.store.messages.getAllMessages(sessionId)
        switch (boundary.mode) {
            case 'current':
                if (invokedTailSeq(rows) > boundary.tailSeq) {
                    return 'New conversation rows appeared since the preview'
                }
                if (source.thinking) {
                    return 'The source session started running since the preview'
                }
                break
            case 'message': {
                const boundaryRow = rows.find((row) => row.localId === boundary.messageLocalId)
                if (!boundaryRow || boundaryRow.invokedAt == null) {
                    return 'The boundary message is no longer part of the invoked history'
                }
                // A live message fork must still be idle at confirm; without
                // this the busy rejection surfaces as an uncoded dead end.
                if (source.thinking) {
                    return 'The source session started running since the preview'
                }
                break
            }
            case 'latestCompleted':
                // The pinned native turn is re-verified by the runner against
                // native history; epoch covers hub-side truncation.
                // A latestCompleted token is only minted for a running source,
                // so an inactive source at confirm means the runner exited:
                // refresh instead of confirming into the archived path, which
                // ignores the pin.
                if (!source.active) {
                    return 'The source session stopped running since the preview'
                }
                break
            case 'rewind':
                if (invokedTailSeq(rows) > boundary.tailSeq) {
                    return 'New conversation rows appeared since the preview'
                }
                // The rewind confirm demands an idle source; a thinking edge
                // would otherwise fail as an uncoded 'Session is busy'.
                if (source.thinking) {
                    return 'The source session started running since the preview'
                }
                break
        }
        return null
    }

    /**
     * Read-only fork/rewind preview answered by the boundary owner. Runs the
     * same admission guards as confirm, without taking the history-action
     * lock, so previewing never blocks or races a concurrent confirm.
     */
    async forkPreview(
        sessionId: string,
        namespace: string,
        intent: ForkPreviewRequest['intent'],
        messageLocalId?: string
    ): Promise<{ type: 'success'; preview: ForkPreviewResponse } | { type: 'error'; message: string; code?: typeof FLAVOR_REMOVED_CODE }> {
        const access = this.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { type: 'error', message: access.reason === 'not-found' ? 'Session not found' : 'Access denied' }
        }
        const source = access.session
        if (isRemovedFlavor(source.metadata?.flavor)) {
            return { type: 'error', message: removedFlavorMessage(source.metadata?.flavor), code: FLAVOR_REMOVED_CODE }
        }
        const history = source.metadata?.capabilities?.conversationHistory
        const guardError = (error: unknown) =>
            ({ type: 'error' as const, message: error instanceof Error ? error.message : String(error) })

        if (intent === 'rewind') {
            if (!source.active) {
                return { type: 'error', message: 'Rewind is not supported for this session' }
            }
            try {
                this.assertConversationHistoryIdle(source)
            } catch (error) {
                return guardError(error)
            }
            if (history?.rewindToMessage !== true) {
                return { type: 'error', message: 'Rewind is not supported for this session' }
            }
            try {
                this.assertInvokedHistoryBoundary(sessionId, messageLocalId!)
            } catch (error) {
                return guardError(error)
            }
            return this.buildForkPreviewResponse(sessionId, source, 'rewind', messageLocalId)
        }

        // Mirror forkConversation's admission guards on the fork intents: the
        // preview must never open a dialog whose confirm the engine refuses
        // outright. (The rewind confirm runs its own guards, so rewind
        // previews keep theirs.)
        if (!source.active) {
            return { type: 'error', message: 'Fork requires a running session; reopen it first' }
        }

        const mode: 'current' | 'message' = intent === 'message' ? 'message' : 'current'
        try {
            this.assertConversationHistoryIdle(source)
        } catch (error) {
            return guardError(error)
        }

        if (mode === 'message') {
            if (history?.forkAtMessage !== true) {
                return { type: 'error', message: 'Historical fork is not supported for this session' }
            }
            try {
                this.assertInvokedHistoryBoundary(sessionId, messageLocalId!)
            } catch (error) {
                return guardError(error)
            }
        } else if (history?.forkCurrent !== true) {
            return { type: 'error', message: 'Fork current is not supported for this session' }
        }

        return this.buildForkPreviewResponse(sessionId, source, mode, messageLocalId)
    }

    private async buildForkPreviewResponse(
        sessionId: string,
        source: Session,
        mode: ForkBoundary['mode'],
        messageLocalId?: string
    ): Promise<{ type: 'success'; preview: ForkPreviewResponse } | { type: 'error'; message: string }> {
        const rows = this.store.messages.getAllMessages(sessionId)
        let resolved: ResolvedBoundary<StoredMessage>
        try {
            resolved = mode === 'rewind'
                ? resolveRewindBoundary(rows, messageLocalId!)
                : resolveForkBoundary(rows, { mode, messageLocalId })
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
        const toRow = (message: StoredMessage): ForkPreviewRow =>
            ({ id: message.id, seq: message.seq, localId: message.localId, content: message.content, createdAt: message.createdAt, invokedAt: message.invokedAt })
        const keptTail = resolved.prefix.slice(-FORK_PREVIEW_TAIL_ROWS).map(toRow)
        const excluded = mode === 'rewind'
            ? resolved.excluded.slice(0, FORK_PREVIEW_TAIL_ROWS).map(toRow)
            : resolved.excluded.slice(0, 1).map(toRow)
        const preview: ForkPreviewResponse = {
            mode,
            boundary: {
                v: 1,
                mode,
                ...(messageLocalId && (mode === 'message' || mode === 'rewind') ? { messageLocalId } : {}),
                sourceActive: source.active,
                epoch: this.store.messages.getMessageEpoch(sessionId),
                tailSeq: resolved.tailSeq
            },
            keptTail,
            excluded,
            counts: { kept: resolved.prefix.length, excluded: resolved.excluded.length }
        }
        return { type: 'success', preview }
    }

    private async forkConversationUnlocked(
        sessionId: string,
        namespace: string,
        messageLocalId?: string,
        latestCompleted = false,
        boundary?: ForkBoundary
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string; code?: ForkBoundaryErrorCode }> {
        const access = this.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { type: 'error', message: access.reason === 'not-found' ? 'Session not found' : 'Access denied' }
        }
        let source = access.session
        if (boundary) {
            const expectedMode: ForkBoundary['mode'] = messageLocalId ? 'message' : latestCompleted ? 'latestCompleted' : 'current'
            const moved = this.boundaryMovedReason(sessionId, source, boundary, expectedMode, messageLocalId)
            if (moved) {
                return { type: 'error', message: moved, code: 'boundary_moved' }
            }
        }
        // Only Codex supported a latest-completed fork of a running turn.
        if (latestCompleted) {
            return { type: 'error', message: 'No verified completed turn is available for this session' }
        }
        if (!source.active) {
            return { type: 'error', message: 'Fork requires a running session; reopen it first' }
        }
        try {
            this.assertConversationHistoryIdle(source)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        const history = source.metadata?.capabilities?.conversationHistory
        if (messageLocalId) {
            if (history?.forkAtMessage !== true) {
                return { type: 'error', message: 'Historical fork is not supported for this session' }
            }
            try {
                this.assertInvokedHistoryBoundary(sessionId, messageLocalId)
            } catch (error) {
                return { type: 'error', message: error instanceof Error ? error.message : String(error) }
            }
        } else if (history?.forkCurrent !== true) {
            return { type: 'error', message: 'Fork current is not supported for this session' }
        }

        const machineId = source.metadata?.machineId
        const directory = source.metadata?.path
        if (!machineId || !directory) {
            return { type: 'error', message: 'Session is missing machine or path metadata' }
        }

        let rpcResult: Awaited<ReturnType<RpcGateway['forkConversation']>>
        try {
            rpcResult = await this.rpcGateway.forkConversation(
                sessionId,
                messageLocalId
                    ? { messageLocalId }
                    : boundary?.nativeTurnId ? { lastTurnId: boundary.nativeTurnId } : {}
            )
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        if (
            rpcResult &&
            typeof rpcResult === 'object' &&
            'error' in rpcResult &&
            typeof rpcResult.error === 'string' &&
            rpcResult.error.trim()
        ) {
            return { type: 'error', message: rpcResult.error }
        }

        if (
            !rpcResult ||
            typeof rpcResult !== 'object' ||
            !('nativeSessionId' in rpcResult) ||
            !rpcResult.nativeSessionId
        ) {
            return { type: 'error', message: 'Native fork did not return a session id' }
        }

        // Native fork RPC can race CLI metadata/transcript updates. Construct
        // the child only from a fresh source snapshot, never the pre-RPC row.
        const refreshedSource = this.sessionCache.refreshSession(sessionId)
        if (!refreshedSource || refreshedSource.namespace !== namespace) {
            return { type: 'error', message: 'Source session disappeared after native fork' }
        }
        source = refreshedSource

        const flavor = this.resolveFlavor(source)
        const childId = randomUUID()
        let prefix
        try {
            prefix = resolveForkBoundary(this.store.messages.getAllMessages(sessionId), {
                mode: messageLocalId ? 'message' : 'current',
                messageLocalId
            }).prefix
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
        const copiedLocalIds = new Set(
            prefix.flatMap((message) => (message.localId ? [message.localId] : []))
        )
        const forkSummary = buildForkSessionSummary(source.metadata)
        const childMetadata: Record<string, unknown> = {
            path: directory,
            host: source.metadata?.host ?? 'unknown',
            machineId,
            flavor,
            ...(forkSummary ? { summary: forkSummary } : {}),
            forkedFrom: sessionId,
            startedBy: 'runner',
            capabilities: source.metadata?.capabilities,
            conversationHistoryPoints: Object.fromEntries(
                Object.entries(source.metadata?.conversationHistoryPoints ?? {})
                    .filter(([localId]) => copiedLocalIds.has(localId))
            ),
            conversationHistoryIndexes: Object.fromEntries(
                Object.entries(source.metadata?.conversationHistoryIndexes ?? {})
                    .filter(([localId]) => copiedLocalIds.has(localId))
            ),
            conversationHistoryTurns: Object.fromEntries(
                Object.entries(source.metadata?.conversationHistoryTurns ?? {})
                    .filter(([localId]) => copiedLocalIds.has(localId))
            ),
            conversationHistoryEntryIds: Object.fromEntries(
                Object.entries(source.metadata?.conversationHistoryEntryIds ?? {})
                    .filter(([localId]) => copiedLocalIds.has(localId))
            )
        }
        // Child will bind the forked Claude id after --fork-session starts.
        childMetadata.claudeSessionId = rpcResult.forkSession ? undefined : rpcResult.nativeSessionId

        const forkModel = source.model ?? undefined
        const forkEffort = source.effort ?? undefined

        let childCreated = false
        let spawnAttempted = false
        try {
            this.sessionCache.getOrCreateSession(
                `fork:${childId}`,
                childMetadata,
                null,
                namespace,
                forkModel,
                forkEffort,
                source.modelReasoningEffort ?? undefined,
                childId
            )
            childCreated = true

            // Native fork keeps agent context, but the new HAPI row starts empty.
            // Hydrate the transcript prefix so web navigation is not a blank thread.
            this.store.messages.copyMessagesToSession(
                childId,
                prefix.map((message) => ({
                    content: message.content,
                    createdAt: message.createdAt,
                    localId: message.localId,
                    invokedAt: message.invokedAt,
                    scheduledAt: message.scheduledAt
                }))
            )
            this.sessionCache.rebuildTodosFromTranscript(childId)
            this.sessionCache.refreshSession(childId)

            spawnAttempted = true
            const spawn = await this.rpcGateway.spawnSession(
                machineId,
                directory,
                flavor,
                forkModel,
                source.modelReasoningEffort ?? undefined,
                undefined,
                'simple',
                undefined,
                rpcResult.nativeSessionId,
                forkEffort,
                source.permissionMode,
                source.serviceTier ?? undefined,
                childId,
                undefined,
                rpcResult.forkSession === true,
                undefined,
                rpcResult.resumeSessionAt
            )
            if (spawn.type !== 'success') {
                throw new Error(spawn.message)
            }
            // CLI bootstrap can replace the provisional fork metadata before
            // the child becomes ready. Restore the generated fork title only
            // when startup left the child without an explicit title or summary.
            this.restoreForkSummaryMetadata(childId, namespace, forkSummary)

            // Claude fork is spawn+flag, not an RPC-time snapshot. Keep the
            // source history lock (caller holds historyActionsInFlight) until
            // the child binds a distinct native id — otherwise the source can
            // advance before --fork-session materializes.
            if (rpcResult.forkSession === true) {
                const bound = await this.waitForClaudeForkBound(childId, rpcResult.nativeSessionId)
                if (!bound) {
                    throw new Error('Claude fork did not materialize before timeout')
                }
            }

            return { type: 'success', sessionId: childId }
        } catch (error) {
            if (childCreated) {
                try {
                    await this.cleanupFailedForkChild(childId, machineId, spawnAttempted)
                } catch (cleanupError) {
                    const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                    return { type: 'error', message: `Fork failed; child cleanup was not confirmed: ${message}` }
                }
            }
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
    }

    /** Kill an active fork child (if any) then delete the HAPI row. */
    private async cleanupFailedForkChild(
        childId: string,
        machineId: string,
        spawnAttempted: boolean
    ): Promise<void> {
        if (spawnAttempted) {
            const status = await this.rpcGateway.stopRunnerSession(machineId, childId)
            if (status === 'still_alive' || status === 'unknown') {
                throw new Error('Fork child termination was not confirmed')
            }
        }
        const child = this.sessionCache.refreshSession(childId)
        if (child?.active) {
            this.handleSessionEnd({ sid: childId, time: Date.now(), reason: 'error' })
        }
        await this.deleteSession(childId)
    }

    async rewindConversation(
        sessionId: string,
        namespace: string,
        messageLocalId: string,
        boundary?: ForkBoundary
    ): Promise<{ type: 'success' } | { type: 'error'; message: string; code?: RewindConversationErrorCode | FlavorRemovedCode; hydrateFailed?: boolean }> {
        const candidate = this.sessionCache.getSessionByNamespace(sessionId, namespace)
        if (candidate && isRemovedFlavor(candidate.metadata?.flavor)) {
            return { type: 'error', message: removedFlavorMessage(candidate.metadata?.flavor), code: FLAVOR_REMOVED_CODE }
        }
        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'Conversation history action already in progress' }
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            return await this.rewindConversationUnlocked(sessionId, namespace, messageLocalId, boundary)
        } finally {
            this.historyActionsInFlight.delete(sessionId)
        }
    }

    /**
     * Hub-restart recovery for interrupted Claude rewind RPCs: if a committed
     * `claudeRewind` intent persisted in metadata still has its boundary in SQLite,
     * apply the idempotent transcript cut before accepting CLI or user traffic.
     */
    private reconcilePendingClaudeRewinds(): void {
        for (const session of this.sessionCache.getSessions()) {
            this.reconcilePendingClaudeRewind(session)
        }
    }

    /** Clear the in-flight RPC marker only if it still belongs to the same rewind request. */
    private clearClaudeRewindInFlight(sessionId: string, messageLocalId: string): void {
        if (this.claudeRewindRpcsInFlight.get(sessionId) === messageLocalId) {
            this.claudeRewindRpcsInFlight.delete(sessionId)
        }
    }

    /** Idempotently reconcile a persisted claudeRewind intent when no matching rewind RPC is active. */
    private reconcilePendingClaudeRewind(session: Session | undefined): void {
        if (!session) {
            return
        }
        const stored = this.store.sessions.getSession(session.id)
        const rawMetadata = asRecord(stored?.metadata)
        const hasRawRewind = rawMetadata !== null && rawMetadata.claudeRewind !== undefined
        const intent = session.metadata?.claudeRewind
        if (!intent && !hasRawRewind) {
            return
        }
        if (session.metadata?.conversationHistoryDiverged === true || rawMetadata?.conversationHistoryDiverged === true) {
            return
        }

        const truncateFromLocalId = typeof intent?.truncateFromLocalId === 'string' && intent.truncateFromLocalId.length > 0
            ? intent.truncateFromLocalId
            : null
        if (truncateFromLocalId && this.claudeRewindRpcsInFlight.get(session.id) === truncateFromLocalId) {
            return
        }
        if (!truncateFromLocalId) {
            if (session.metadata) {
                this.markConversationHistoryDiverged(session.id, session.namespace)
            } else if (rawMetadata && stored) {
                const { claudeRewind: _invalid, ...rest } = rawMetadata
                this.store.sessions.updateSessionMetadata(
                    session.id,
                    { ...rest, conversationHistoryDiverged: true } as unknown as Session['metadata'],
                    stored.metadataVersion,
                    session.namespace,
                    { touchUpdatedAt: false }
                )
                this.sessionCache.refreshSession(session.id)
            }
            return
        }

        const states = this.store.messages.getLocalMessageStates(session.id, [truncateFromLocalId])
        if (states.length === 0) {
            // Already truncated (RPC reply, catch recovery, or prior startup).
            // Record the commitment so the CLI's native proof can clear the
            // intent instead of holding it until the next restart.
            this.markClaudeRewindCutApplied(session.id, session.namespace, truncateFromLocalId)
            return
        }

        const targetState = states[0]
        // The cut is bounded by the intent's discardedThroughSeq: uninvoked
        // rows queued after that bound are newer input the recovery cut must
        // preserve, not evidence of an unsafe transcript. Intents without a
        // bound (written by an older CLI or hub) cut unbounded, so any
        // uninvoked row still blocks the cut.
        const discardedThroughSeq = intent?.discardedThroughSeq
        const uninvokedMessages = this.store.messages.getUninvokedLocalMessages(session.id)
        const hasUninvokedMessages = discardedThroughSeq === undefined
            ? uninvokedMessages.length > 0
            : uninvokedMessages.some((message) => message.seq <= discardedThroughSeq)
        const isClaudeSession = session.metadata?.flavor === undefined || session.metadata.flavor === 'claude'
        if (!isClaudeSession || targetState?.invokedAt == null || hasUninvokedMessages) {
            this.markConversationHistoryDiverged(session.id, session.namespace)
            return
        }

        try {
            this.truncateHubTranscriptFrom(session.id, session.namespace, truncateFromLocalId, intent?.discardedThroughSeq)
        } catch {
            this.markConversationHistoryDiverged(session.id, session.namespace)
        }
    }

    /**
     * Hub-side half of a rewind: delete the transcript from the keyed localId
     * on, refresh derived state, and tell clients to refetch. Runs once, at
     * rewind-RPC success — the native re-arm is the CLI's durable intent, so
     * no later metadata-driven truncation pass can eat post-rewind turns.
     * `discardedThroughSeq` is the newest row that existed when the rewind was
     * dispatched: a delayed or recovery cut never deletes rows created later.
     */
    private truncateHubTranscriptFrom(
        sessionId: string,
        namespace: string,
        truncateFromLocalId: string,
        discardedThroughSeq?: number
    ): void {
        this.store.messages.truncateMessagesFromLocalId(sessionId, truncateFromLocalId, [], discardedThroughSeq)
        this.scrubHistoryLocators(sessionId, namespace)
        this.sessionCache.rebuildTodosFromTranscript(sessionId)
        this.markClaudeRewindCutApplied(sessionId, namespace, truncateFromLocalId)
        this.eventPublisher.emit({
            type: 'messages-invalidated',
            sessionId,
            namespace,
            reason: 'rewind',
            truncateFromLocalId
        })
        this.sessionCache.refreshSession(sessionId)
    }

    /**
     * Record on the intent that this hub has applied the transcript cut.
     *
     * The CLI owns the native branch and deletes the intent as soon as its
     * proof (post-rewind input re-parented onto the kept boundary) lands. A
     * transient disconnect can drop the rewind RPC reply, so the proof may be
     * observed while the hub cut has not happened yet: the pending guard then
     * skips reconciliation for this hub process, and the deletion would leave
     * the transcript mismatched with no intent left to repair it. The marker
     * is what lets the CLI tell the two apart - it only clears the intent once
     * the cut is confirmed, so the timeout/reconnect reconcile still finds it.
     */
    private markClaudeRewindCutApplied(sessionId: string, namespace: string, truncateFromLocalId: string): void {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!session?.metadata) return
            const intent = asRecord(session.metadata.claudeRewind)
            if (intent === null || intent.truncateFromLocalId !== truncateFromLocalId || intent.hubCutApplied === true) return
            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                { ...session.metadata, claudeRewind: { ...intent, hubCutApplied: true } },
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                // A CLI holding native proof clears the intent on this update;
                // without the push it waits for its next write or a reconnect,
                // keeping fork/rewind blocked on an already-applied cut.
                this.emitCliSessionMetadataUpdate(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
        }
    }

    /**
     * A `claudeRewind` intent visible in hub metadata means the rewind is
     * committed: the CLI's unknown-outcome settlement arms the native boundary
     * as soon as it sees the intent (flush timeout released the local launch),
     * so the hub transcript cut has to happen here too. The RPC reply can be a
     * rejection that was produced after the write landed; deleting the intent
     * then would leave the hub with turns the native side already dropped.
     * Returns the truncate key when that committed intent matches the request.
     */
    private committedClaudeRewindLocalId(sessionId: string, messageLocalId: string): string | null {
        const intent = asRecord(asRecord(this.sessionCache.refreshSession(sessionId)?.metadata)?.claudeRewind)
        const truncateFromLocalId = typeof intent?.truncateFromLocalId === 'string' && intent.truncateFromLocalId.length > 0
            ? intent.truncateFromLocalId
            : null
        return truncateFromLocalId === messageLocalId ? truncateFromLocalId : null
    }

    /**
     * Drop a `claudeRewind` intent that the RPC outcome proved was never
     * committed: this rewind's own target (`messageLocalId`), or a stale
     * intent for an older target whose retrying metadata write lost its
     * version race (that write's rejection finds nothing matching and lands
     * here). Leaving one behind would arm a bogus native boundary on the next
     * start and block history actions behind the pending-rewind guard.
     */
    private clearUncommittedClaudeRewind(sessionId: string, namespace: string): void {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!session?.metadata) return
            if (asRecord(session.metadata.claudeRewind) === null) return

            const { claudeRewind: _cleared, ...nextMetadata } = session.metadata
            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                nextMetadata,
                session.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') return
        }
    }

    private async rewindConversationUnlocked(
        sessionId: string,
        namespace: string,
        messageLocalId: string,
        boundary?: ForkBoundary
    ): Promise<{ type: 'success' } | { type: 'error'; message: string; code?: RewindConversationErrorCode; hydrateFailed?: boolean }> {
        const access = this.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { type: 'error', message: access.reason === 'not-found' ? 'Session not found' : 'Access denied' }
        }
        const session = access.session
        if (boundary) {
            const moved = this.boundaryMovedReason(sessionId, session, boundary, 'rewind', messageLocalId)
            if (moved) {
                return { type: 'error', message: moved, code: 'boundary_moved' }
            }
        }
        try {
            this.assertConversationHistoryIdle(session)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
        if (session.metadata?.capabilities?.conversationHistory?.rewindToMessage !== true) {
            return { type: 'error', message: 'Rewind is not supported for this session' }
        }
        try {
            this.assertInvokedHistoryBoundary(sessionId, messageLocalId)
        } catch (error) {
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }

        this.claudeRewindRpcsInFlight.set(sessionId, messageLocalId)
        // The CLI persists this bound with its intent, so recovery after a
        // lost reply or a hub restart cuts exactly what was discarded now.
        const discardedThroughSeq = this.store.messages.getMaxSeq(sessionId)
        let rpcResult: Awaited<ReturnType<RpcGateway['rewindConversation']>>
        try {
            rpcResult = await this.rpcGateway.rewindConversation(sessionId, { messageLocalId, discardedThroughSeq })
        } catch (error) {
            // Crash window: the runner persists the durable rewind intent
            // BEFORE it starts the restart teardown, and the native branch
            // re-arms from that intent on the next start. If the intent for
            // exactly this rewind is already visible here, the rewind is
            // committed - truncate now (idempotent with the success path)
            // instead of leaving the hub transcript diverged from the native
            // side that will inevitably cut the same turns.
            try {
                this.sessionCache.refreshSession(sessionId)
                const intent = this.getSession(sessionId)?.metadata?.claudeRewind as { truncateFromLocalId?: string } | undefined
                if (intent?.truncateFromLocalId === messageLocalId) {
                    try {
                        this.truncateHubTranscriptFrom(sessionId, namespace, messageLocalId, discardedThroughSeq)
                        return { type: 'success' }
                    } catch {
                        // Fall through: the diverged marker below is the honest state.
                    }
                }
                if (!(error instanceof RpcTargetMissingError)) {
                    this.markConversationHistoryDiverged(sessionId, namespace)
                    return {
                        type: 'error',
                        hydrateFailed: true,
                        message: 'Rewind outcome is unknown; session history requires reconciliation'
                    }
                }
                return { type: 'error', message: error.message }
            } finally {
                this.clearClaudeRewindInFlight(sessionId, messageLocalId)
            }
        }

        try {
            if (rpcResult?.success !== true) {
                // The write can land while the RPC reply is still a rejection
                // (the CLI aborts the retrying write on a flush timeout but the
                // first attempt persisted). A rejection then must not delete an
                // intent that the CLI's local settlement already consumed:
                // treat it as committed and reconcile the cut idempotently.
                // (The lost-RPC catch above does the same.)
                const committedLocalId = this.committedClaudeRewindLocalId(sessionId, messageLocalId)
                if (committedLocalId) {
                    // Nothing to truncate (already cut) or the boundary is gone:
                    // the native side already dropped those turns either way.
                    try {
                        this.truncateHubTranscriptFrom(sessionId, namespace, committedLocalId, discardedThroughSeq)
                    } catch {
                        // Preserve the committed intent: the startup reconcile
                        // owns the cut once the transcript is repairable again.
                    }
                    return { type: 'success' }
                }
                this.clearUncommittedClaudeRewind(sessionId, namespace)
                return {
                    type: 'error',
                    message: rpcResult?.error ?? 'Native rewind failed',
                    ...(rpcResult?.success === false && rpcResult.code ? { code: rpcResult.code } : {})
                }
            }
        } finally {
            this.clearClaudeRewindInFlight(sessionId, messageLocalId)
        }

        try {
            this.truncateHubTranscriptFrom(sessionId, namespace, rpcResult.truncateFromLocalId ?? messageLocalId, discardedThroughSeq)
            return { type: 'success' }
        } catch (error) {
            // Native history already changed; refuse further history actions until repaired.
            this.markConversationHistoryDiverged(sessionId, namespace)
            return {
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
                hydrateFailed: true
            }
        }
    }

    async archiveSession(sessionId: string): Promise<void> {
        const existing = this.archiveRequests.get(sessionId)
        if (existing) return existing
        const operation = this.archiveSessionOnce(sessionId)
        this.archiveRequests.set(sessionId, operation)
        try { await operation } finally {
            if (this.archiveRequests.get(sessionId) === operation) this.archiveRequests.delete(sessionId)
        }
    }

    private async archiveSessionOnce(sessionId: string): Promise<void> {
        if (this.historyActionsInFlight.has(sessionId)) {
            throw new Error('A conversation history action is in progress; retry archiving when it finishes')
        }
        this.historyActionsInFlight.add(sessionId)
        try {
            await this.archiveSessionUnlocked(sessionId)
        } finally { this.historyActionsInFlight.delete(sessionId) }
    }

    private async archiveSessionUnlocked(sessionId: string): Promise<void> {
        // Windows may need longer than the ordinary 30s RPC timeout to prove a
        // complete tree exited. All PID fallbacks share this bounded operation
        // budget; an acknowledgement timeout must never become archive success.
        const deadline = performance.now() + 90_000
        const stopRunner = async (machineId: string, id: string, processStartMarker?: string) => {
            const timeoutMs = Math.ceil(deadline - performance.now())
            if (timeoutMs <= 0) throw new ArchiveCleanupError('timeout')
            try {
                return await this.rpcGateway.stopRunnerSession(machineId, id, {
                    timeoutMs, ...(processStartMarker ? { processStartMarker } : {}),
                })
            } catch (error) {
                throw new ArchiveCleanupError(error instanceof RunnerStopRpcError && error.timedOut ? 'timeout' : 'unavailable', error)
            }
        }
        // tiann/hapi#916 / #1910: KillSession is a session-socket RPC. A missing
        // target does not prove the runner child is dead (stale registration,
        // mid-reconnect, id rotation on resume). Always fall through to the
        // machine-level StopSession RPC when we know a machineId, and refuse
        // to archive while the runner reports still_alive / unknown.
        let cliUnreachable = false
        let killPid: number | undefined
        let killProcessStartMarker: string | undefined
        try {
            const killResult = (await this.rpcGateway.killSession(sessionId)) ?? {}
            killPid = killResult.pid
            killProcessStartMarker = killResult.processStartMarker
        } catch (error) {
            if (error instanceof RpcTargetMissingError) {
                cliUnreachable = true
            } else {
                throw error
            }
        }

        const sessionMeta = this.sessionCache.getSession(sessionId)?.metadata
        const machineId = sessionMeta?.machineId
        const runnerSpawned = sessionMeta?.startedBy === 'runner' || sessionMeta?.startedFromRunner === true
        if (machineId && runnerSpawned) {
            // Missing Runner acknowledgement leaves cleanup unconfirmed.
            let status = await stopRunner(machineId, sessionId)
            // KillSession acknowledges before cleanupAndExit finishes, and socket
            // loss is not exit proof. When the runner cannot find the HAPI id,
            // confirm the KillSession-reported OS pid + start marker.
            const killPidConfirmable = (
                typeof killPid === 'number'
                && killPid > 0
                && typeof killProcessStartMarker === 'string'
                && killProcessStartMarker.length > 0
            )
            if (status === 'unknown' && killPidConfirmable) {
                status = await stopRunner(machineId, `PID-${killPid}`, killProcessStartMarker)
            }
            // Estate dogfood (#1911 / Peer #1820): KillSession often supplies no
            // pid+marker when the CLI socket is already gone. If session-id stop
            // is unknown, ask the runner about metadata.hostPid as a tombstone —
            // without a start marker the runner returns already_gone only when
            // the OS pid is dead (alive → unknown; never tree-kills). Refuse
            // still_alive / unknown on that confirm.
            if (status === 'unknown' && !killPidConfirmable) {
                const hostPid = sessionMeta?.hostPid
                if (typeof hostPid === 'number' && hostPid > 0) {
                    status = await stopRunner(machineId, `PID-${hostPid}`)
                }
            }
            // Ambiguous machine-spawn keep-stub: startedBy=runner, no hostPid, still
            // tagged machine-spawn:<id>. StopSession returns unknown forever (nothing
            // tracked). There is no OS child to confirm — allow hub archive so the
            // ghost is not permanent while the runner is online (#1911 Opus Major).
            // A late-booting child that later hits reopen must not resurrect: CLI
            // bootstrapExistingSession refuses archived rows (#1911 cold-read M1).
            if (status === 'unknown') {
                const stored = this.store.sessions.getSession(sessionId)
                if (
                    stored
                    && isMachineSpawnPreallocatedStub(stored)
                    && !(typeof sessionMeta?.hostPid === 'number' && sessionMeta.hostPid > 0)
                ) {
                    status = 'already_gone'
                }
            }
            if (status === 'still_alive' || status === 'unknown') {
                throw new ArchiveCleanupError('unconfirmed')
            }
        } else if (machineId && !runnerSpawned) {
            // Terminal / non-runner sessions: KillSession is the primary stop.
            // Best-effort machine StopSession when a runner is connected; do not
            // refuse archive when no runner exists (#1911 bot Major).
            try {
                await this.rpcGateway.stopRunnerSession(machineId, sessionId)
            } catch {
                // ignore — terminal archive proceeds after KillSession
            }
        }

        // KillSession cleanup writes archive metadata asynchronously; StopSession
        // may terminate the CLI mid-flush. If the row is still not archived,
        // hub-author the metadata so we do not leave lifecycleState=running.
        const lifecycleState = this.sessionCache.getSession(sessionId)?.metadata?.lifecycleState
        if (lifecycleState !== 'archived') {
            this.sessionCache.markSessionArchivedFromHub(
                sessionId,
                cliUnreachable
                    ? 'Archived from hub (CLI unreachable)'
                    : 'Archived from hub (CLI stopped before archive metadata)'
            )
            this.emitCliSessionMetadataUpdate(sessionId)
        }
        this.releaseSessionEnumerations(sessionId)
        this.handleSessionEnd({ sid: sessionId, time: Date.now() })
    }

    /**
     * Broadcast versioned session metadata to CLI sockets in `session:<id>`.
     * Mirrors the shape used by update-metadata handlers so ApiSessionClient
     * applies the same hub-archived detection path.
     */
    private emitCliSessionMetadataUpdate(sessionId: string): void {
        const session = this.sessionCache.getSession(sessionId)
        if (!session?.metadata) return
        if (typeof this.io.of !== 'function') return
        const update = {
            id: randomUUID(),
            seq: Date.now(),
            createdAt: Date.now(),
            body: {
                t: 'update-session' as const,
                sid: sessionId,
                metadata: { version: session.metadataVersion, value: session.metadata },
                agentState: null as null
            }
        }
        this.io.of('/cli').to(`session:${sessionId}`).emit('update', update)
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        if (this.getSession(sessionId)?.metadata?.capabilities?.concurrentClients) throw new Error('control_mode_not_applicable')
        if (this.historyActionsInFlight.has(sessionId)) {
            throw new Error('Conversation history action already in progress')
        }
        await this.rpcGateway.switchSession(sessionId, to)
    }

    async renameSession(sessionId: string, name: string | null | undefined, titleLocked?: boolean): Promise<void> {
        await this.sessionCache.renameSession(sessionId, name, titleLocked)
    }

    async setSessionExternalRefs(sessionId: string, externalRefs: ExternalRef[]): Promise<void> {
        await this.sessionCache.setSessionExternalRefs(sessionId, externalRefs)
    }

    async mutateSessionExternalRefs(
        sessionId: string,
        mutate: (current: ExternalRef[]) => ExternalRef[]
    ): Promise<ExternalRef[]> {
        return await this.sessionCache.mutateSessionExternalRefs(sessionId, mutate)
    }

    /** Whether a translation provider is configured (drives the web toggle's visibility). */
    isInputTranslationAvailable(): boolean {
        return this.inputTranslationService.available
    }

    async setSessionTranslateInput(sessionId: string, enabled: boolean): Promise<void> {
        if (enabled && !this.inputTranslationService.available) {
            throw new Error('Input translation is not configured on this hub')
        }
        await this.sessionCache.setSessionTranslateInput(sessionId, enabled)
    }

    async suggestSessionTitle(sessionId: string): Promise<string> {
        return await this.titleSuggestionService.suggestTitle(sessionId)
    }

    async updateSessionSummary(sessionId: string, text: string, titleLocked?: boolean): Promise<void> {
        await this.sessionCache.updateSessionSummary(sessionId, text, titleLocked)
    }

    async markModelErrorNotified(sessionId: string, eventId: string): Promise<void> {
        await this.sessionCache.markModelErrorNotified(sessionId, eventId)
    }

    async deleteSession(sessionId: string): Promise<void> {
        if (this.historyActionsInFlight.has(sessionId)) {
            throw new Error('A conversation history action is in progress; retry deleting when it finishes')
        }
        await this.sessionCache.deleteSession(sessionId)
        this.titleTurnCompletedIds.delete(sessionId)
        this.automaticTitleSuggestionService.forgetSession(sessionId)
        this.releaseSessionEnumerations(sessionId)
        this.disarmPendingAbort(sessionId)
    }

    async applySessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: { provider: string; modelId: string } | string | null
            modelReasoningEffort?: string | null
            effort?: string | null
            serviceTier?: string | null
        }
    ): Promise<void> {
        const session = this.sessionCache.getSession(sessionId)
        if (!session?.active) {
            // For inactive sessions, update the in-memory cache directly without
            // an RPC call — the CLI is not running yet. The updated value will be
            // passed to the spawned process when the session is resumed.
            this.sessionCache.applySessionConfig(sessionId, config)
            return
        }

        const result = await this.rpcGateway.requestSessionConfig(sessionId, config) as Record<string, unknown>
        if (!result || typeof result !== 'object') {
            throw new Error('Invalid response from session config RPC')
        }
        const obj = result as {
            error?: string
            applied?: {
                permissionMode?: Session['permissionMode']
                model?: Session['model']
                modelReasoningEffort?: Session['modelReasoningEffort']
                effort?: Session['effort']
                serviceTier?: Session['serviceTier']
            }
        }
        if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
            throw new Error(obj.error)
        }
        const applied = obj.applied
        if (!applied || typeof applied !== 'object') {
            throw new Error(`Missing applied session config, got: ${JSON.stringify(result)}`)
        }

        const requestedKeys = Object.keys(config) as Array<keyof typeof config>
        for (const key of requestedKeys) {
            if (!(key in applied)) {
                throw new Error(`Session did not apply ${key}`)
            }
        }

        this.sessionCache.applySessionConfig(sessionId, applied)
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: AgentFlavor = 'claude',
        model?: string,
        modelReasoningEffort?: string,
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        effort?: string,
        permissionMode?: PermissionMode,
        serviceTier?: string,
        existingSessionId?: string,
        startingMode?: 'remote' | 'pty',
        // Required for fresh machine spawns so the runner stamps the HAPI id on
        // argv before the first webhook (#1911 Major: unreapable window).
        namespace?: string,
        /** Claude: resume the spawned child truncated to this entry uuid. */
        resumeSessionAt?: string
    ): ReturnType<RpcGateway['spawnSession']> {
        // Only Claude Code sessions can be started by this build.
        if (!isRunnableFlavor(agent)) {
            return { type: 'error', message: removedFlavorMessage(agent), childStarted: false }
        }
        // Fresh machine spawns historically omitted existingSessionId, so
        // buildCliArgs could not stamp --hapi-session-id / --existing-session-id.
        // A runner restart before the first webhook then left no persisted PID
        // map and no argv id — StopSession returned unknown. Preallocate the
        // hub row (same pattern as fork / OpenCode clear) and pass that id.
        let allocatedSessionId = existingSessionId
        let preallocated = false
        if (!allocatedSessionId && namespace) {
            const machine = this.getMachineByNamespace(machineId, namespace)
                ?? this.getMachine(machineId)
            allocatedSessionId = randomUUID()
            this.sessionCache.getOrCreateSession(
                `machine-spawn:${allocatedSessionId}`,
                {
                    path: directory,
                    host: machine?.metadata?.host ?? 'unknown',
                    flavor: agent,
                    machineId,
                    startedBy: 'runner',
                    startedFromRunner: true,
                },
                null,
                namespace,
                model,
                effort,
                modelReasoningEffort,
                allocatedSessionId
            )
            preallocated = true
        }

        let result: Awaited<ReturnType<RpcGateway['spawnSession']>>
        try {
            result = await this.rpcGateway.spawnSession(
                machineId,
                directory,
                agent,
                model,
                modelReasoningEffort,
                yolo,
                sessionType,
                worktreeName,
                resumeSessionId,
                effort,
                permissionMode,
                serviceTier,
                // Fresh prealloc stubs must not go down reopen (--existing-session-id):
                // Codex would demand a thread binding that does not exist yet (#1911).
                preallocated ? undefined : allocatedSessionId,
                startingMode,
                undefined,
                preallocated ? allocatedSessionId : undefined,
                resumeSessionAt
            )
        } catch (error) {
            // Ambiguous post-dispatch failure — keep the stub (child may exist).
            if (preallocated && allocatedSessionId) {
                return {
                    type: 'error',
                    message: error instanceof Error ? error.message : String(error),
                }
            }
            throw error
        }

        if (result.type !== 'success' && preallocated && allocatedSessionId) {
            const deleteStubIfStillPrealloc = async (): Promise<void> => {
                try {
                    // Session wire type has no tag — read the store row for stub check.
                    const stored = this.store.sessions.getSession(allocatedSessionId!)
                    if (!stored || !isMachineSpawnPreallocatedStub(stored)) return
                    const row = this.sessionCache.refreshSession(allocatedSessionId!)
                    if (!row) return
                    if (row.active) {
                        this.handleSessionEnd({ sid: allocatedSessionId!, time: Date.now(), reason: 'error' })
                    }
                    await this.deleteSession(allocatedSessionId!)
                } catch {
                    // Leave the stub visible rather than claiming cleanup succeeded.
                }
            }

            // Pre-exec rejection: runner never started an OS child — safe to delete.
            if (result.childStarted === false) {
                await deleteStubIfStillPrealloc()
                return result
            }

            // Ambiguous (RPC timeout, post-exec failure, etc.): keep the stub.
            // Do NOT call stopRunnerSession — that would kill a healthy late-booting
            // CLI — and do NOT deleteSession (ON DELETE CASCADE wipes transcript).
            // Matches the throw-path keep-stub policy above (#1911 Critical).
            // Archive of these stubs is allowed via isMachineSpawnPreallocatedStub
            // hatch in archiveSession (no hostPid → no process to confirm).
            return result
        }

        // Runner must bind the preallocated id — a divergent success id leaves
        // the stub as a silent ghost (#1911 Opus robustness note).
        if (
            result.type === 'success'
            && preallocated
            && allocatedSessionId
            && result.sessionId !== allocatedSessionId
        ) {
            console.warn(
                `[spawn] runner reported sessionId ${result.sessionId} but prealloc was ${allocatedSessionId}; treating as error and keeping stub`
            )
            return {
                type: 'error',
                message: `Runner reported unexpected session id ${result.sessionId} (expected ${allocatedSessionId})`,
            }
        }

        return result
    }

    /**
     * Runnable flavor of a session. Unset flavor means a legacy Claude row;
     * a removed agent's flavor is never mapped to Claude. Callers that start
     * or resume a session must run the legacy gate (`getRemovedSessionFlavor`)
     * first; this throws if one slips through.
     */
    private resolveFlavor(session: Session): AgentFlavor {
        const flavor = session.metadata?.flavor
        if (isKnownFlavor(flavor)) return flavor
        if (isRunnableFlavor(flavor)) return 'claude'
        throw new SessionFlavorRemovedError(flavor)
    }

    private resolveAgentResumeId(session: Session, namespace: string): string | null {
        const metadata = session.metadata
        if (!metadata) {
            return null
        }
        return metadata.claudeSessionId ?? this.recoverClaudeSessionIdFromMessages(session.id, namespace)
    }

    resolveLocalResumeTarget(sessionId: string, namespace: string): LocalResumeTargetResult {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        const session = access.session
        const removedFlavor = getRemovedSessionFlavor(session)
        if (removedFlavor !== null) {
            return { type: 'error', message: removedFlavorMessage(removedFlavor), code: FLAVOR_REMOVED_CODE }
        }
        const metadata = session.metadata
        if (!metadata || typeof metadata.path !== 'string' || metadata.path.length === 0) {
            return { type: 'error', message: 'Session metadata missing path', code: 'resume_unavailable' }
        }

        const agentSessionId = this.resolveAgentResumeId(session, namespace)
        if (!agentSessionId) {
            return {
                type: 'error',
                message: 'Resume session ID unavailable. Start a new session in this directory, or retry after the agent has initialized.',
                code: 'resume_unavailable'
            }
        }

        return {
            type: 'success',
            target: {
                sessionId: access.sessionId,
                flavor: this.resolveFlavor(session),
                directory: metadata.path,
                machineId: metadata.machineId,
                host: metadata.host,
                active: session.active,
                thinking: session.thinking,
                controlledByUser: session.agentState?.controlledByUser === true,
                agentSessionId,
                model: session.model ?? null,
                effort: session.effort ?? null,
                modelReasoningEffort: session.modelReasoningEffort ?? null,
                permissionMode: session.permissionMode,
                collaborationMode: session.collaborationMode,
                copilotAgentMode: session.copilotAgentMode
            }
        }
    }

    listLocalResumableSessions(namespace: string, opts?: { machineId?: string }): ResumableSession[] {
        return this.getSessionsByNamespace(namespace)
            .map((session) => this.resolveLocalResumeTarget(session.id, namespace))
            .filter((result): result is { type: 'success'; target: LocalResumeTarget } => result.type === 'success')
            .map(({ target }) => {
                const session = this.getSessionByNamespace(target.sessionId, namespace)
                return {
                    sessionId: target.sessionId,
                    flavor: target.flavor,
                    directory: target.directory,
                    machineId: target.machineId,
                    host: target.host,
                    active: target.active,
                    thinking: target.thinking,
                    controlledByUser: target.controlledByUser,
                    agentSessionId: target.agentSessionId,
                    model: target.model,
                    effort: target.effort,
                    modelReasoningEffort: target.modelReasoningEffort,
                    permissionMode: target.permissionMode,
                    collaborationMode: target.collaborationMode,
                    copilotAgentMode: target.copilotAgentMode,
                    updatedAt: session?.updatedAt ?? 0,
                    name: session?.metadata?.name,
                    summary: session?.metadata?.summary?.text,
                    promptTitle: session?.metadata?.promptTitle,
                    firstUserMessage: this.resolveFirstUserMessage(target.sessionId)
                }
            })
            .filter((session) => !opts?.machineId || session.machineId === opts.machineId)
            .sort((a, b) => b.updatedAt - a.updatedAt)
    }

    /**
     * Intentional terminal revive of an inactive session (`hapi resume`,
     * `hapi claude --resume`): clear a hub-authored archive before the CLI
     * reopens the row with `--existing-session-id`, the same way hub reopen
     * does before spawning. The #1911 guard still rejects CLI metadata writes
     * that try to un-archive on their own.
     */
    async prepareLocalResume(sessionId: string, namespace: string): Promise<LocalResumePrepareResult> {
        const access = this.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return access.reason === 'access-denied'
                ? { type: 'error', message: 'Session access denied', code: 'access_denied' }
                : { type: 'error', message: 'Session not found', code: 'session_not_found' }
        }
        if (access.session.active) {
            return { type: 'error', message: 'Session is active; hand it off before reopening locally', code: 'session_active' }
        }
        const metadata = access.session.metadata
        if (metadata?.lifecycleState !== 'archived' || metadata.archivedBy !== 'hub') {
            return { type: 'success', revived: false }
        }
        await this.sessionCache.clearSessionArchiveMetadata(access.sessionId)
        return { type: 'success', revived: true }
    }

    /**
     * Find the HAPI session that owns a native Claude session id (current or
     * rotated-away), so a terminal `hapi claude --resume <id>` reopens that
     * session instead of minting a duplicate HAPI id. `target: null` means no
     * HAPI session owns the id yet.
     */
    resolveLocalResumeTargetByAgentSessionId(
        agentSessionId: string,
        namespace: string,
        opts?: { machineId?: string }
    ): LocalResumeTargetByAgentResult {
        const candidates: Array<{ session: Session; match: 'current' | 'historical' }> = []
        for (const session of this.getSessionsByNamespace(namespace)) {
            if (getRemovedSessionFlavor(session) !== null) continue
            const metadata = session.metadata
            if (opts?.machineId && metadata?.machineId && metadata.machineId !== opts.machineId) continue
            const match = matchesClaudeSessionId(metadata, agentSessionId)
            if (match) candidates.push({ session, match })
        }
        if (candidates.length === 0) {
            return { type: 'success', target: null, historical: false }
        }

        // Current-id owners beat historical ones; then the live row; then recency.
        candidates.sort((a, b) => {
            if (a.match !== b.match) return a.match === 'current' ? -1 : 1
            if (a.session.active !== b.session.active) return a.session.active ? -1 : 1
            return b.session.updatedAt - a.session.updatedAt
        })
        const best = candidates[0]!
        const result = this.resolveLocalResumeTarget(best.session.id, namespace)
        if (result.type === 'error') {
            return { type: 'error', message: result.message, code: result.code === FLAVOR_REMOVED_CODE ? FLAVOR_REMOVED_CODE : 'resume_unavailable' }
        }
        return { type: 'success', target: result.target, historical: best.match === 'historical' }
    }

    private resolveFirstUserMessage(sessionId: string): string | undefined {
        for (const message of this.store.messages.getFirstMessages(sessionId, 50)) {
            const roleWrapped = unwrapRoleWrappedRecordEnvelope(message.content)
            const text = roleWrapped?.role === 'user'
                ? extractUserMessageText(roleWrapped.content)
                : roleWrapped?.role === 'agent'
                    ? extractClaudeUserMessageTextFromAgentOutput(roleWrapped.content)
                    : undefined
            if (text) return text
        }

        return undefined
    }

    /** Inactive session with directory path but no agent thread and no prior user turn. */
    private canFreshSpawnNeverStartedSession(session: Session, sessionId: string, namespace: string): boolean {
        const metadata = session.metadata
        if (!metadata || typeof metadata.path !== 'string' || metadata.path.length === 0) {
            return false
        }
        if (this.resolveAgentResumeId(session, namespace)) {
            return false
        }
        return this.store.messages.getFirstMessages(sessionId, 1).length === 0
    }

    async resumeSession(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.resumeTails.get(sessionId)
            if (existing) return await existing
        }

        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'A conversation history action is in progress; retry reopening when it finishes', code: 'resume_failed' }
        }
        this.historyActionsInFlight.add(sessionId)
        const promise = (async () => {
            try {
                return await this.resumeSessionUnlocked(sessionId, namespace, opts)
            } finally {
                this.historyActionsInFlight.delete(sessionId)
                this.resumeTails.delete(sessionId)
            }
        })()
        if (!isPty) {
            this.resumeTails.set(sessionId, promise)
        }
        return await promise
    }

    private async resumeSessionUnlocked(sessionId: string, namespace: string, opts?: { permissionMode?: PermissionMode }): Promise<ResumeSessionResult> {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        let initialSession = access.session
        // Legacy read-only gate: a removed agent's session is never restarted.
        const removedFlavor = getRemovedSessionFlavor(initialSession)
        if (removedFlavor !== null) {
            return { type: 'error', message: removedFlavorMessage(removedFlavor), code: FLAVOR_REMOVED_CODE }
        }
        const initialPtyMode =
            (initialSession.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
        if (initialPtyMode && this.ptyResumeInFlightIds.has(access.sessionId)) {
            return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
        }
        if (
            initialPtyMode
            && this.ptyResumeQuarantinedIds.has(access.sessionId)
            && !initialSession.metadata?.ptyResumeAttempt
        ) {
            return { type: 'error', message: 'PTY resume cleanup is incomplete', code: 'resume_failed', rollbackSafe: false }
        }
        if (initialSession.metadata?.ptyResumeAttempt) {
            const reconciled = await this.reconcilePersistedPtyResumeAttempt(initialSession)
            if (!reconciled) {
                return {
                    type: 'error',
                    message: 'PTY resume timed out and the child is still active',
                    code: 'resume_failed',
                    rollbackSafe: false,
                }
            }
            this.ptyResumeQuarantinedIds.delete(access.sessionId)
            initialSession = this.sessionCache.getSessionByNamespace(access.sessionId, namespace) ?? initialSession
        }
        if (initialSession.active) {
            return { type: 'success', sessionId: access.sessionId }
        }

        const session = initialSession
        const targetResult = this.resolveLocalResumeTarget(access.sessionId, namespace)
        let flavor: AgentFlavor
        let resumeToken: string | undefined
        let directory: string

        if (targetResult.type === 'success') {
            flavor = targetResult.target.flavor
            resumeToken = targetResult.target.agentSessionId
            directory = targetResult.target.directory
        } else if (
            targetResult.code === 'resume_unavailable'
            && this.canFreshSpawnNeverStartedSession(session, access.sessionId, namespace)
        ) {
            const metadata = session.metadata!
            flavor = this.resolveFlavor(session)
            resumeToken = undefined
            directory = metadata.path
        } else {
            return targetResult
        }

        const metadata = session.metadata!

        const targetMachine = this.resolveOnlineMachineForSession(session, namespace)
        if (!targetMachine) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        const metadataPermissionMode = session.metadata?.preferredPermissionMode
        const preferredPermissionMode = metadataPermissionMode === 'yolo' && opts?.permissionMode === 'default'
            ? metadataPermissionMode
            : opts?.permissionMode
                ?? session.permissionMode
                ?? metadataPermissionMode
        const resumedStartingMode =
            (session.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
                ? 'pty'
                : undefined
        if (resumedStartingMode === 'pty') {
            if (this.ptyResumeInFlightIds.has(access.sessionId)) {
                return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
            }
            this.ptyResumeInFlightIds.add(access.sessionId)
            // Persist before spawn so a Hub restart cannot forget an in-place
            // child whose readiness outcome is still unknown.
            try {
                await this.writePtyResumeAttempt(access.sessionId, namespace, {
                    state: 'resuming',
                    machineId: targetMachine.id,
                    startedAt: Date.now(),
                    archiveSnapshot: {
                        lifecycleState: metadata.lifecycleState,
                        lifecycleStateSince: metadata.lifecycleStateSince,
                        archivedBy: metadata.archivedBy,
                        archiveReason: metadata.archiveReason,
                    },
                })
            } catch {
                this.ptyResumeInFlightIds.delete(access.sessionId)
                return { type: 'error', message: 'Failed to record PTY resume attempt', code: 'resume_failed' }
            }
            // PTY reopen intentionally reuses the archived session id. Any
            // readiness bit from the previous process must not satisfy the
            // replacement process's readiness barrier.
            this.sessionReadyIds.delete(access.sessionId)
        }
        let ptyResumeSucceeded = false
        try {
            // #1911 M1: clear archived lifecycle immediately before spawn so the
            // CLI is not refused / cannot CAS-resurrect. The PTY attempt row
            // above already captured archiveSnapshot while the row was archived.
            const liveBeforeSpawn = this.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                ?? this.sessionCache.refreshSession(access.sessionId)
            if (liveBeforeSpawn?.metadata?.lifecycleState === 'archived') {
                try {
                    await this.sessionCache.clearSessionArchiveMetadata(access.sessionId)
                } catch (error) {
                    const message = error instanceof Error ? error.message : 'Failed to clear archive metadata'
                    return { type: 'error', message, code: 'resume_failed' }
                }
            }

            const spawnResult = await this.rpcGateway.spawnSession(
                targetMachine.id,
                directory,
                flavor,
                session.model ?? undefined,
                session.modelReasoningEffort ?? undefined,
                undefined,
                undefined,
                undefined,
                resumeToken,
                session.effort ?? undefined,
                preferredPermissionMode,
                session.serviceTier ?? undefined,
                access.sessionId,
                resumedStartingMode
            )

            if (spawnResult.type !== 'success') {
                return { type: 'error', message: spawnResult.message, code: 'resume_failed' }
            }

            const becameActive = await this.waitForSessionActive(spawnResult.sessionId)
            if (!becameActive) {
                if (resumedStartingMode === 'pty') {
                    const current = this.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                    const stopped = current
                        ? await this.reconcilePersistedPtyResumeAttempt(current)
                        : false
                    if (!stopped) {
                        this.ptyResumeQuarantinedIds.add(access.sessionId)
                        return {
                            type: 'error',
                            message: 'PTY resume failed and the child is still active',
                            code: 'resume_failed',
                            rollbackSafe: false,
                        }
                    }
                }
                return { type: 'error', message: 'Session failed to become active', code: 'resume_failed' }
            }

            if (resumedStartingMode === 'pty') {
                const readyResult = await this.waitForSessionReady(spawnResult.sessionId)
                if (readyResult !== 'ready') {
                    if (readyResult === 'timeout') {
                        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
                        try {
                            status = await this.rpcGateway.stopRunnerSession(
                                targetMachine.id,
                                spawnResult.sessionId
                            )
                        } catch {
                            status = 'still_alive'
                        }
                        let inactive = false
                        if (status === 'already_gone') {
                            const current = this.sessionCache.getSession(spawnResult.sessionId)
                            if (current?.active) {
                                this.handleSessionEnd({ sid: spawnResult.sessionId, time: Date.now(), reason: 'error' })
                            }
                            inactive = true
                        } else if (status === 'stopped') {
                            inactive = await this.waitForSessionInactive(spawnResult.sessionId)
                        }
                        if (!inactive) {
                            this.ptyResumeQuarantinedIds.add(access.sessionId)
                            try {
                                const existingAttempt = this.sessionCache.getSession(access.sessionId)
                                    ?.metadata?.ptyResumeAttempt
                                await this.writePtyResumeAttempt(access.sessionId, namespace, {
                                    ...existingAttempt,
                                    state: 'quarantined',
                                    machineId: targetMachine.id,
                                    startedAt: Date.now(),
                                })
                            } catch {
                                // The durable pre-spawn `resuming` marker remains
                                // the restart-safe fail-closed source of truth.
                            }
                            return {
                                type: 'error',
                                message: 'PTY resume timed out and the child is still active',
                                code: 'resume_failed',
                                rollbackSafe: false,
                            }
                        }
                    }
                    try {
                        // Child stopped after timeout — restore archive from
                        // the attempt snapshot (clear-before-spawn already ran).
                        await this.writePtyResumeAttempt(access.sessionId, namespace, null, true)
                    } catch {
                        this.ptyResumeQuarantinedIds.add(access.sessionId)
                        return {
                            type: 'error',
                            message: 'PTY resume failed and cleanup metadata could not be cleared',
                            code: 'resume_failed',
                            rollbackSafe: false,
                        }
                    }
                    const message = readyResult === 'ended'
                        ? 'Session ended before the agent PTY became ready'
                        : 'Session failed to become ready'
                    return { type: 'error', message, code: 'resume_failed' }
                }
            }

            if (spawnResult.sessionId !== access.sessionId) {
                const oldSession = this.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                if (oldSession) {
                    try {
                        // Enumeration cleanup for the deleted old row fires via
                        // the onSessionMergedAway hook wired in the constructor.
                        await this.sessionCache.mergeSessions(access.sessionId, spawnResult.sessionId, namespace)
                    } catch (error) {
                        const message = error instanceof Error ? error.message : 'Failed to merge resumed session'
                        return { type: 'error', message, code: 'resume_failed' }
                    }
                }
            }

            this.sessionCache.markSessionActive(spawnResult.sessionId)
            if (resumedStartingMode === 'pty') {
                try {
                    await this.writePtyResumeAttempt(access.sessionId, namespace, null)
                    this.ptyResumeQuarantinedIds.delete(access.sessionId)
                    ptyResumeSucceeded = true
                } catch {
                    this.ptyResumeQuarantinedIds.add(access.sessionId)
                    return {
                        type: 'error',
                        message: 'PTY resumed but cleanup metadata could not be cleared',
                        code: 'resume_failed',
                        rollbackSafe: false,
                    }
                }
            }
            return { type: 'success', sessionId: spawnResult.sessionId }
        } finally {
            if (resumedStartingMode === 'pty') {
                this.ptyResumeInFlightIds.delete(access.sessionId)
                // Do not clear a deliberate fail-closed `resuming` marker left
                // when quarantine write failed or still_alive refused stop —
                // those paths add ptyResumeQuarantinedIds and keep the durable
                // attempt (with archiveSnapshot) as the restart-safe truth.
                if (
                    !ptyResumeSucceeded
                    && !this.ptyResumeQuarantinedIds.has(access.sessionId)
                    && this.sessionCache.getSession(access.sessionId)?.metadata?.ptyResumeAttempt?.state === 'resuming'
                ) {
                    await this.writePtyResumeAttempt(access.sessionId, namespace, null, true).catch(() => {})
                }
            }
        }
    }

    /**
     * Revive an archived session so the web UI can reach it again.
     *
     * Behaviour:
     * - Active session: idempotent no-op (`resumed: false`).
     * - Non-archived inactive session: forwards to `resumeSession` without touching metadata.
     * - Session of a removed agent flavor: refused with `flavor_removed` (read-only).
     * - Archived session: clears the archive metadata (`lifecycleState`, `archivedBy`,
     *   `archiveReason`), then forwards to `resumeSession`. The CLI's `sessionFactory` will re-stamp `lifecycleState='running'`
     *   when it boots, so we do not pre-write that here.
     *
     * Failure rollback: if `resumeSession` fails (no machine online, spawn timeout, etc.)
     * the archive snapshot is restored so the operator can retry without losing
     * `archiveReason`/`archivedBy`/`lifecycleState` and the UI still shows the row as
     * archived rather than a dangling inactive non-archived ghost.

     */
    async reopenSession(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        const isPty = this.isPtySession(sessionId, namespace)
        if (!isPty) {
            const existing = this.reopenTails.get(sessionId)
            if (existing) return await existing

            const existingResume = this.resumeTails.get(sessionId)
            if (existingResume) {
                const result = await existingResume
                return result.type === 'error'
                    ? { type: 'error', message: result.message, code: result.code }
                    : { type: 'success', sessionId: result.sessionId, resumed: true }
            }
        }

        if (this.historyActionsInFlight.has(sessionId)) {
            return { type: 'error', message: 'A conversation history action is in progress; retry reopening when it finishes', code: 'resume_failed' }
        }
        this.historyActionsInFlight.add(sessionId)
        const promise = (async () => {
            try {
                return await this.reopenSessionUnlocked(sessionId, namespace)
            } finally {
                this.historyActionsInFlight.delete(sessionId)
                this.reopenTails.delete(sessionId)
            }
        })()
        if (!isPty) {
            this.reopenTails.set(sessionId, promise)
        }
        return await promise
    }

    private async reopenSessionUnlocked(sessionId: string, namespace: string): Promise<ReopenSessionResult> {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        let session = access.session
        // Legacy read-only gate: a removed agent's session is never restarted.
        const removedFlavor = getRemovedSessionFlavor(session)
        if (removedFlavor !== null) {
            return { type: 'error', message: removedFlavorMessage(removedFlavor), code: FLAVOR_REMOVED_CODE }
        }
        let metadata = session.metadata
        const isPtyResume =
            (session.agentState as { startingMode?: 'local' | 'remote' | 'pty' } | null)?.startingMode === 'pty'
        if (isPtyResume && this.ptyResumeInFlightIds.has(access.sessionId)) {
            return { type: 'error', message: 'PTY resume is already in progress', code: 'resume_failed' }
        }

        if (
            this.ptyResumeQuarantinedIds.has(access.sessionId)
            && !metadata?.ptyResumeAttempt
        ) {
            return { type: 'error', message: 'PTY resume cleanup is incomplete', code: 'resume_failed' }
        }
        if (metadata?.ptyResumeAttempt) {
            const reconciled = await this.reconcilePersistedPtyResumeAttempt(session)
            if (!reconciled) {
                return {
                    type: 'error',
                    message: 'PTY resume timed out and the child is still active',
                    code: 'resume_failed',
                }
            }
            this.ptyResumeQuarantinedIds.delete(access.sessionId)
            session = this.sessionCache.getSessionByNamespace(access.sessionId, namespace) ?? session
            metadata = session.metadata
        }

        if (session.active) {
            return { type: 'success', sessionId: access.sessionId, resumed: false }
        }

        const isArchived = metadata?.lifecycleState === 'archived'

        if (isArchived && metadata) {
            const archiveSnapshot = {
                lifecycleState: metadata.lifecycleState,
                archivedBy: metadata.archivedBy,
                archiveReason: metadata.archiveReason,
                lifecycleStateSince: metadata.lifecycleStateSince
            }

            // #1911 M1: clear runs inside resumeSession immediately before spawn
            // (after the PTY attempt row captures archiveSnapshot). Hub restart
            // between clear and spawn leaves a non-archived inactive row;
            // archiveSnapshot still rolls back on resume failure while alive.
            const resumeResult = await this.resumeSessionUnlocked(access.sessionId, namespace)
            if (resumeResult.type === 'error') {
                // Never restore archived metadata over a live child. A live
                // row blocks retry by itself and must remain visible as active.
                const current = this.sessionCache.getSessionByNamespace(access.sessionId, namespace)
                if (resumeResult.rollbackSafe !== false && !current?.active) {
                    try {
                        await this.sessionCache.restoreSessionArchiveMetadata(access.sessionId, archiveSnapshot)
                    } catch {
                        // Swallow restore failures - the resume error is the more important signal.
                    }
                }
                return resumeResult
            }

            return { type: 'success', sessionId: resumeResult.sessionId, resumed: true }
        }

        // Not active and not archived (e.g. brand-new session that has not yet connected,
        // or one that ended without writing archive metadata). Forward to resume so the
        // operator still gets one-click revival.
        const resumeResult = await this.resumeSessionUnlocked(access.sessionId, namespace)
        if (resumeResult.type === 'error') {
            return resumeResult
        }

        return { type: 'success', sessionId: resumeResult.sessionId, resumed: true }
    }

    async handoffSessionToLocal(sessionId: string, namespace: string): Promise<LocalHandoffResult> {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        if (access.session.metadata?.capabilities?.concurrentClients) {
            return { type: 'error', message: 'Shared sessions attach without handoff', code: 'control_mode_not_applicable' }
        }
        if (!access.session.active) {
            return { type: 'success' }
        }

        if (access.session.agentState?.controlledByUser === true && !access.session.metadata?.capabilities?.concurrentClients) {
            return {
                type: 'error',
                message: 'Session is already controlled by a local terminal',
                code: 'already_local'
            }
        }

        try {
            await this.rpcGateway.handoffSessionToLocal(access.sessionId)
        } catch (error) {
            return {
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
                code: 'handoff_failed'
            }
        }

        const inactive = await this.waitForSessionInactive(access.sessionId)
        if (!inactive) {
            return {
                type: 'error',
                message: 'Timed out waiting for remote session to hand off',
                code: 'handoff_failed'
            }
        }

        return { type: 'success' }
    }

    private recoverClaudeSessionIdFromMessages(sessionId: string, namespace: string): string | null {
        const messages = this.messageService.getMessages(sessionId, 200)
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            const found = this.extractClaudeSessionId(messages[i].content)
            if (!found) continue

            return this.persistRecoveredAgentSessionId(sessionId, namespace, 'claudeSessionId', found)
        }
        return null
    }

    private extractClaudeSessionId(value: unknown): string | null {
        if (!value || typeof value !== 'object') {
            return null
        }

        const obj = value as Record<string, unknown>
        const direct = this.normalizeAgentSessionId(obj.session_id) ?? this.normalizeAgentSessionId(obj.sessionId)
        if (direct) {
            return direct
        }

        const content = obj.content
        if (content && typeof content === 'object') {
            const found = this.extractClaudeSessionId(content)
            if (found) return found
        }

        const data = obj.data
        if (data && typeof data === 'object') {
            const found = this.extractClaudeSessionId(data)
            if (found) return found
        }

        return null
    }

    private normalizeAgentSessionId(value: unknown): string | null {
        if (typeof value !== 'string') {
            return null
        }
        const trimmed = value.trim()
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
            ? trimmed
            : null
    }

    private persistRecoveredAgentSessionId(
        sessionId: string,
        namespace: string,
        field: 'claudeSessionId',
        agentSessionId: string
    ): string {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const latest = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!latest?.metadata) return agentSessionId

            const existingAgentSessionId = latest.metadata[field]
            if (typeof existingAgentSessionId === 'string') {
                return existingAgentSessionId
            }

            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                { ...latest.metadata, [field]: agentSessionId },
                latest.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                return agentSessionId
            }
            if (result.result !== 'version-mismatch') {
                return agentSessionId
            }

            this.sessionCache.refreshSession(sessionId)
            const refreshed = this.sessionCache.getSessionByNamespace(sessionId, namespace)
            const authoritativeAgentSessionId = refreshed?.metadata?.[field]
            if (typeof authoritativeAgentSessionId === 'string') {
                return authoritativeAgentSessionId
            }
        }
        return agentSessionId
    }

    private hasSameAgentSessionIds(
        prev: Session['metadata'] | null,
        next: NonNullable<Session['metadata']>
    ): boolean {
        return (prev?.claudeSessionId ?? null) === (next.claudeSessionId ?? null)
    }

    private async writePtyResumeAttempt(
        sessionId: string,
        namespace: string,
        attempt: PtyResumeAttempt | null,
        restoreArchive = false
    ): Promise<void> {
        for (let i = 0; i < 5; i += 1) {
            const current = this.sessionCache.getSessionByNamespace(sessionId, namespace)
                ?? this.sessionCache.refreshSession(sessionId)
            if (!current?.metadata) throw new Error('PTY resume attempt session metadata is unavailable')
            const next = { ...current.metadata }
            if (attempt) next.ptyResumeAttempt = attempt
            else {
                const snapshot = current.metadata.ptyResumeAttempt?.archiveSnapshot
                delete next.ptyResumeAttempt
                if (restoreArchive && snapshot) {
                    if (snapshot.lifecycleState === undefined) delete next.lifecycleState
                    else next.lifecycleState = snapshot.lifecycleState
                    if (snapshot.lifecycleStateSince === undefined) delete next.lifecycleStateSince
                    else next.lifecycleStateSince = snapshot.lifecycleStateSince
                    if (snapshot.archivedBy === undefined) delete next.archivedBy
                    else next.archivedBy = snapshot.archivedBy
                    if (snapshot.archiveReason === undefined) delete next.archiveReason
                    else next.archiveReason = snapshot.archiveReason
                }
            }
            const result = this.store.sessions.updateSessionMetadata(
                sessionId,
                next,
                current.metadataVersion,
                namespace,
                { touchUpdatedAt: false }
            )
            if (result.result === 'success') {
                this.sessionCache.refreshSession(sessionId)
                return
            }
            if (result.result !== 'version-mismatch') throw new Error('Failed to update PTY resume attempt')
            this.sessionCache.refreshSession(sessionId)
        }
        throw new Error('PTY resume attempt metadata was modified concurrently')
    }

    private async reconcilePersistedPtyResumeAttempt(session: Session): Promise<boolean> {
        const attempt = session.metadata?.ptyResumeAttempt
        if (!attempt) return true
        let status: 'stopped' | 'already_gone' | 'still_alive' | 'unknown'
        try {
            status = await this.rpcGateway.stopRunnerSession(attempt.machineId, session.id)
        } catch {
            return false
        }
        if (status === 'still_alive' || status === 'unknown') return false

        const current = this.sessionCache.getSession(session.id)
        if (current?.active) {
            this.handleSessionEnd({ sid: session.id, time: Date.now(), reason: 'error' })
        }
        try {
            // Restore archive from the attempt snapshot when cleaning a failed
            // resume (clear-before-spawn already dropped live archive fields).
            await this.writePtyResumeAttempt(session.id, session.namespace, null, true)
            this.ptyResumeQuarantinedIds.delete(session.id)
            return true
        } catch {
            this.ptyResumeQuarantinedIds.add(session.id)
            return false
        }
    }

    private recordPromptTitle(sessionId: string, content: unknown): void {
        const metadata = this.sessionCache.getSession(sessionId)?.metadata
        if (!metadata || metadata.name?.trim() || metadata.summary?.text?.trim() || metadata.promptTitle) return
        const title = createPromptTitle(content)
        if (!title) return
        try {
            this.sessionCache.updatePromptTitle(sessionId, title)
        } catch {
            // A display-only title must never interrupt message delivery.
        }
    }

    private triggerDedupIfNeeded(sessionId: string): void {
        const session = this.sessionCache.getSession(sessionId)
        if (session?.metadata) {
            void this.sessionCache.deduplicateByAgentSessionId(sessionId).catch(() => {
                // best-effort: web-side safety net hides remaining duplicates
            })
        }
    }

    async waitForSessionActive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async waitForSessionReady(sessionId: string, timeoutMs: number = 60_000): Promise<'ready' | 'ended' | 'timeout'> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            if (this.sessionReadyIds.has(sessionId)) {
                return 'ready'
            }
            const session = this.getSession(sessionId)
            if (!session?.active) {
                return 'ended'
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return 'timeout'
    }

    async waitForSessionInactive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (!session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async checkPathsExist(machineId: string, paths: string[]): ReturnType<RpcGateway['checkPathsExist']> {
        return await this.rpcGateway.checkPathsExist(machineId, paths)
    }

    async getAgentAvailability(machineId: string): ReturnType<RpcGateway['getAgentAvailability']> {
        return await this.rpcGateway.getAgentAvailability(machineId)
    }

    async getUsageQuerySettings(machineId: string, agent: UsageQueryAgent): Promise<UsageQuerySettingsResponse> {
        return await this.rpcGateway.getUsageQuerySettings(machineId, agent)
    }

    async saveUsageQuerySettings(
        machineId: string,
        agent: UsageQueryAgent,
        settings: UsageQueryAgentSettings
    ): Promise<UsageQuerySettingsResponse> {
        return await this.rpcGateway.saveUsageQuerySettings(machineId, agent, settings)
    }

    async testUsageQueryTemplate(
        machineId: string,
        agent: UsageQueryAgent,
        template: UsageQueryTemplate
    ): Promise<UsageQueryResult> {
        return await this.rpcGateway.testUsageQueryTemplate(machineId, agent, template)
    }

    async queryUsage(
        machineId: string,
        agent: UsageQueryAgent,
        force = false
    ): Promise<UsageQueryResult> {
        return await this.rpcGateway.queryUsage(machineId, agent, force)
    }

    async getAgentQuotas(machineId: string, options?: { refresh?: boolean }): ReturnType<RpcGateway['getAgentQuotas']> {
        let response: AgentQuotasResponse
        try {
            response = await this.rpcGateway.getAgentQuotas(machineId, options)
        } catch (error) {
            // SOF-95: serve the last known windows rather than nothing.
            const fallback = this.agentQuotaCache.fallback(
                machineId,
                error instanceof Error ? error.message : 'Failed to inspect Agent quotas'
            )
            if (fallback) return fallback
            throw error
        }
        return this.agentQuotaCache.apply(machineId, response)
    }

    /**
     * Deletes a folder on a machine together with the HAPI sessions in it
     * (SOF-20): running sessions are archived first, the runner deletes the
     * folder, then the sessions go. A session that cannot be deleted (e.g.
     * a running attached job) is reported and kept.
     */
    async deleteMachineDirectoryWithSessions(
        machineId: string,
        namespace: string,
        path: string
    ): Promise<{ success: true; deletedSessions: number; keptSessions: number } | { success: false; error: string }> {
        const folder = path.length > 1 ? path.replace(/\/+$/, '') : path
        const inFolder = this.getSessionsByNamespace(namespace).filter((session) => {
            const metadata = session.metadata as { path?: unknown; machineId?: unknown } | null
            if (metadata?.machineId !== machineId || typeof metadata.path !== 'string') return false
            return metadata.path === folder || metadata.path.startsWith(`${folder}/`)
        })
        for (const session of inFolder) {
            if (session.active) await this.archiveSession(session.id)
        }
        const deleted = await this.rpcGateway.deleteMachineDirectory(machineId, folder)
        if (!deleted.success) {
            return { success: false, error: deleted.error ?? 'Failed to delete directory' }
        }
        let deletedSessions = 0
        for (const session of inFolder) {
            try {
                await this.deleteSession(session.id)
                deletedSessions += 1
            } catch {
                // Kept (e.g. an attached job still runs); the folder is gone either way.
            }
        }
        return { success: true, deletedSessions, keptSessions: inFolder.length - deletedSessions }
    }

    private sessionCostTracker: SessionCostTracker | null = null

    /** Approximate API cost of a session from Claude Code's per-round costs (SOF-27). */
    getSessionCost(sessionId: string): SessionCost {
        this.sessionCostTracker ??= new SessionCostTracker(this.store)
        return this.sessionCostTracker.getCost(sessionId)
    }

    async readClaudeInstructions(machineId: string): Promise<ClaudeInstructionsResponse> {
        return await this.rpcGateway.readClaudeInstructions(machineId)
    }

    async listMachineDirectory(machineId: string, path: string, includeHidden?: boolean): Promise<RpcListDirectoryResponse> {
        return await this.rpcGateway.listMachineDirectory(machineId, path, includeHidden)
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitStatus(sessionId, cwd)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitStatus(machineId, { cwd: fallbackCwd })
            )
        }
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitDiffNumstat(sessionId, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitDiffNumstat(machineId, {
                    ...options,
                    cwd: fallbackCwd,
                })
            )
        }
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.getGitDiffFile(sessionId, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.getWorkspaceGitDiffFile(machineId, {
                    ...options,
                    cwd: fallbackCwd,
                })
            )
        }
    }

    async readSessionFile(sessionId: string, path: string, options?: { maxBytes?: number }): Promise<RpcReadFileResponse> {
        try {
            return options === undefined
                ? await this.rpcGateway.readSessionFile(sessionId, path)
                : await this.rpcGateway.readSessionFile(sessionId, path, options)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.readWorkspaceFile(machineId, { cwd, path, ...options })
            )
        }
    }

    /**
     * Files panel upload/delete (SOF-64) always go through the session's
     * runner (machine socket), whether or not the agent is still attached,
     * and only to the exact recorded machine: no hostname fallback for writes.
     */
    private getWorkspaceWriteTarget(sessionId: string):
        | { ok: true; machineId: string; cwd: string }
        | { ok: false; error: string; code: 'workspace_unavailable' | 'runner_outdated' } {
        const session = this.sessionCache.getSession(sessionId)
        const cwd = session?.metadata?.path
        if (!session?.metadata?.machineId || !cwd) {
            return { ok: false, error: 'Session workspace is not available', code: 'workspace_unavailable' }
        }
        const machine = this.resolveOnlineMachineForSession(session, session.namespace, { strictMachineId: true })
        if (!machine) {
            return { ok: false, error: 'The runner for this session is offline', code: 'workspace_unavailable' }
        }
        if (!machine.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.WorkspaceFileWrite)) {
            return { ok: false, error: 'The runner for this session does not support file management yet; update and restart it', code: 'runner_outdated' }
        }
        return { ok: true, machineId: machine.id, cwd }
    }

    async writeWorkspaceFile(
        sessionId: string,
        request: Omit<WorkspaceWriteFileRequest, 'cwd'>
    ): Promise<WorkspaceWriteFileResponse> {
        const target = this.getWorkspaceWriteTarget(sessionId)
        if (!target.ok) return { success: false, error: target.error, code: target.code }
        return await this.rpcGateway.writeWorkspaceFile(target.machineId, { ...request, cwd: target.cwd })
    }

    async deleteWorkspacePath(
        sessionId: string,
        request: Omit<WorkspaceDeletePathRequest, 'cwd'>
    ): Promise<WorkspaceDeletePathResponse> {
        const target = this.getWorkspaceWriteTarget(sessionId)
        if (!target.ok) return { success: false, error: target.error, code: target.code }
        return await this.rpcGateway.deleteWorkspacePath(target.machineId, { ...request, cwd: target.cwd })
    }

    async readGeneratedImage(sessionId: string, imageId: string): Promise<RpcGeneratedImageResponse> {
        return await this.rpcGateway.readGeneratedImage(sessionId, imageId)
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        try {
            return await this.rpcGateway.listDirectory(sessionId, path)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.listWorkspaceDirectory(machineId, { cwd, path })
            )
        }
    }

    async statFiles(sessionId: string, paths: string[]): Promise<RpcStatFilesResponse> {
        try {
            return await this.rpcGateway.statFiles(sessionId, paths)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd }) =>
                this.rpcGateway.statWorkspaceFiles(machineId, { cwd, paths })
            )
        }
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.rpcGateway.uploadFile(sessionId, filename, content, mimeType)
    }

    async initChunkedUpload(sessionId: string, request: InitChunkedUploadRequest): Promise<InitChunkedUploadResponse> {
        return await this.rpcGateway.initChunkedUpload(sessionId, request)
    }

    async uploadFileChunk(sessionId: string, uploadId: string, index: number, content: string): Promise<UploadChunkResponse> {
        return await this.rpcGateway.uploadFileChunk(sessionId, uploadId, index, content)
    }

    async finalizeChunkedUpload(sessionId: string, uploadId: string): Promise<RpcUploadFileResponse> {
        return await this.rpcGateway.finalizeChunkedUpload(sessionId, uploadId)
    }

    async abortChunkedUpload(sessionId: string, uploadId: string): Promise<AbortChunkedUploadResponse> {
        return await this.rpcGateway.abortChunkedUpload(sessionId, uploadId)
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.rpcGateway.deleteUploadFile(sessionId, path)
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string, fileSearch?: FileSearchOptions): Promise<RpcCommandResponse> {
        try {
            return await this.rpcGateway.runRipgrep(sessionId, args, cwd, fileSearch)
        } catch (error) {
            return await this.withInactiveWorkspaceFallback(sessionId, error, ({ machineId, cwd: fallbackCwd }) =>
                this.rpcGateway.runWorkspaceRipgrep(machineId, { args, cwd: fallbackCwd, fileSearch })
            )
        }
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<SlashCommandsResponse> {
        return await this.slashCommandsEnumeration.get(
            `${sessionId}|${agent}`,
            () => this.rpcGateway.listSlashCommands(sessionId, agent),
            (result) => result.success === true && Array.isArray(result.commands)
        )
    }

    async listSkills(sessionId: string, flavor?: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.skillsEnumeration.get(
            `${sessionId}|${flavor ?? ''}`,
            () => this.rpcGateway.listSkills(sessionId, flavor),
            (result) => result.success === true && Array.isArray(result.skills)
        )
    }

    async listClaudeModelsForMachine(machineId: string): Promise<RpcListClaudeModelsResponse> {
        return await this.modelListCache.get(
            `${machineId}|claude-models`,
            () => this.rpcGateway.listClaudeModelsForMachine(machineId),
            SyncEngine.modelListCacheable
        ) as RpcListClaudeModelsResponse
    }

    async listLocalSessionsForMachine(machineId: string, params: {
        flavor: LocalSessionFlavor
        cwd?: string | null
        sessionIds?: string[] | null
    }): Promise<ListLocalSessionsRpcResponse> {
        return await this.rpcGateway.listLocalSessionsForMachine(machineId, params)
    }

}
