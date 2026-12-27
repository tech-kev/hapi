package app.hapi.data.api

import app.hapi.protocol.wire.AgentQuotasResponse
import app.hapi.protocol.wire.BranchConversationRequest
import app.hapi.protocol.wire.BranchConversationResponse
import app.hapi.protocol.wire.ForkConversationResponse
import app.hapi.protocol.wire.ForkPreviewResponse
import app.hapi.protocol.wire.RewindConversationResponse
import kotlinx.serialization.json.JsonObject
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.ClaudeModelsResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.ForceStopResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionContentMatchesResponse
import app.hapi.protocol.wire.SessionCostResponse
import app.hapi.protocol.wire.SkillsResponse
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UploadFileResponse
import app.hapi.protocol.wire.WebSettingsResponse
import app.hapi.protocol.wire.CancelScheduledStopResponse
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.ScheduledStopResponse
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.SessionTaskDeleteResponse
import app.hapi.protocol.wire.SessionTaskListResponse
import app.hapi.protocol.wire.SessionTaskResponse
import app.hapi.protocol.wire.SessionTaskRunListResponse
import app.hapi.protocol.wire.UpdateSessionTaskRequest

/**
 * Message-attachment upload seam (B-M3f). Split from [ChatSessionApi] so the
 * composer attachment controller can be tested against a two-method fake.
 */
interface AttachmentUploadApi {
    /**
     * `POST /api/sessions/:id/upload` — JSON + base64 (NOT multipart),
     * ≤ 50 MB decoded → 413. The returned `path` becomes
     * `AttachmentMetadata.path` in the send-message body.
     */
    suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): UploadFileResponse

    /**
     * Progress-reporting overload for slow mobile uplinks. Defaults to
     * delegating to the 4-argument overload so test fakes need not change.
     */
    suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
        onProgress: ((bytesWritten: Long, totalBytes: Long) -> Unit)?,
    ): UploadFileResponse = uploadFile(sessionId, filename, contentBase64, mimeType)

    /** `POST /api/sessions/:id/upload/delete` — best-effort orphan cleanup. */
    suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse
}

/**
 * The endpoint seam the chat interaction layer (B-M3ab) drives — send /
 * queued-message actions / abort-resume / permission decisions / per-flavor
 * session config. [HapiApi] is the production implementation; ViewModel tests
 * substitute a scripted fake and assert the exact request bodies.
 *
 * Extends [MessagesApi] so one fake covers the window store's transport too,
 * and [AttachmentUploadApi] for the composer attachment flow (B-M3f).
 */
interface ChatSessionApi : MessagesApi, AttachmentUploadApi {
    /** Shared root creation; only the initiating client navigates. */
    suspend fun clearConversation(sessionId: String): ResumeSessionResponse

    /** Shared Codex client action, separate from permissions. Never auto-retry an unconfirmed result. */
    suspend fun implementCodexPlan(sessionId: String, planId: String)

    /** `POST /api/sessions/:id/messages` — `{ok:true}`; the row arrives via SSE. */
    suspend fun sendMessage(sessionId: String, message: SendMessageRequest)

    /** `DELETE /api/sessions/:id/messages/:messageId` — `cancelled` or `invoked` (too late). */
    suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse

    /** `POST /api/sessions/:id/messages/:messageId/retry` — explicit unknown-delivery retry. */
    suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse

    /**
     * `POST /api/sessions/:id/messages/:messageId/steer` — `steered`/`invoked`/`failed`.
     * [immediate] moves the running tools to the background so the agent reads the message now.
     */
    suspend fun steerMessage(sessionId: String, messageId: String, immediate: Boolean = false): SteerQueuedMessageResponse

    /**
     * `POST /api/sessions/:id/abort` — active sessions only, confirm-free.
     * Answers within ~8 s; 503 `rpc_target_missing` / `engine_unresponsive`
     * when the CLI cannot be reached or does not acknowledge (SOF-60).
     */
    suspend fun abortSession(sessionId: String)

    /**
     * `POST /api/sessions/:id/force-stop {kill}` (SOF-60) — for a session an
     * abort did not stop or cannot reach; also takes an offline session.
     */
    suspend fun forceStopSession(sessionId: String, kill: Boolean): ForceStopResponse =
        throw UnsupportedOperationException("force-stop not supported")

    /** `GET /api/features` — hub feature discovery (input translation availability). */
    suspend fun getFeatures(): FeaturesResponse

    /** `GET /api/hub-settings` — hub-wide settings (input-translation default). */
    suspend fun getHubSettings(): HubSettingsResponse

    /** `PATCH /api/sessions/:id {translateInput}` — 400 when enabling without a hub provider. */
    suspend fun setSessionTranslateInput(sessionId: String, enabled: Boolean)

    /** `POST /api/sessions/:id/resume` — the returned id may differ (superseding spawn). */
    suspend fun resumeSession(sessionId: String, permissionMode: String? = null): ResumeSessionResponse

    /** `POST .../permissions/:rid/approve`; 404 not-pending, 409 `session_inactive`. */
    suspend fun approvePermission(
        sessionId: String,
        requestId: String,
        options: ApprovePermissionRequest = ApprovePermissionRequest(),
    )

    /** `POST .../permissions/:rid/deny` — [decision] is only ever `'abort'` or absent. */
    suspend fun denyPermission(sessionId: String, requestId: String, decision: String? = null)

    /** `POST /api/sessions/:id/permission-mode` — allowed set per flavor. */
    suspend fun setPermissionMode(sessionId: String, mode: String)

    /** `POST /api/sessions/:id/model` — string id, null clears to the agent default. */
    suspend fun setModel(sessionId: String, model: String?)

    /** `POST /api/sessions/:id/effort` (claude, grok, pi) — null clears. */
    suspend fun setEffort(sessionId: String, effort: String?)

    /** `POST /api/sessions/:id/model-reasoning-effort` (codex, opencode) — null clears. */
    suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?)

    /** `GET /api/sessions/:id/codex-models` (RPC-wrapped: check `success`). */
    suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse

    /** `GET /api/machines/:id/claude-models` (RPC-wrapped: check `success`). */
    suspend fun getMachineClaudeModels(machineId: String): ClaudeModelsResponse =
        ClaudeModelsResponse(success = false)

    /**
     * `GET /api/sessions/:id/slash-commands` (RPC-wrapped: check `success`) —
     * the composer's `/` autocomplete source (B-M3ce), merged with the
     * session's `metadata.slashCommands` names.
     */
    suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse

    /**
     * `GET /api/sessions/:id/files?query=&limit=` — ripgrep-backed file search,
     * the composer `@`-mention file source (codex/copilot flavors only; the
     * web passes `limit=50`). RPC-wrapped: check `success`.
     */
    suspend fun searchSessionFiles(
        sessionId: String,
        query: String,
        limit: Int? = null,
    ): FileSearchResponse

    // SOF-99 chat parity with the web. Defaults keep older scripted fakes
    // compiling: reads answer "nothing known", writes refuse.

    /** `GET /api/sessions/:id/skills` (RPC-wrapped) — the composer `$` autocomplete source. */
    suspend fun getSkills(sessionId: String): SkillsResponse = SkillsResponse(success = false)

    /** `GET /api/machines/:id/agent-quotas` — 5h / weekly windows for the chat status line. */
    suspend fun getMachineAgentQuotas(machineId: String): AgentQuotasResponse = AgentQuotasResponse()

    /** `GET /api/sessions/:id/cost` — header cost estimate (SOF-27). */
    suspend fun getSessionCost(sessionId: String): SessionCostResponse = SessionCostResponse()

    /** `GET /api/web-settings` — the web's shared settings (header metadata toggles). */
    suspend fun getWebSettings(): WebSettingsResponse = WebSettingsResponse()

    /** `PUT /api/hub-settings {mute}` (SOF-39); null [until] = until turned off. */
    suspend fun updateNotificationMute(
        target: String,
        key: String,
        until: Long?,
        unmute: Boolean = false,
    ): HubSettingsResponse = throw UnsupportedOperationException("mute not supported")

    /** `POST /api/sessions/:id/background-tasks/:taskId/stop` (SOF-49). */
    suspend fun stopBackgroundTask(sessionId: String, taskId: String): Unit =
        throw UnsupportedOperationException("background task stop not supported")

    // SOF-99 part 2: conversation history (fork / rewind / branch).

    /**
     * `POST /api/sessions/:id/fork-preview` — the hub resolves where a fork or
     * rewind would cut and hands back the confirm token. 404 = older hub
     * without the route (legacy confirm), 409 `{error, code?}` = refused
     * (busy, diverged, `flavor_removed`, …).
     */
    suspend fun forkPreview(sessionId: String, intent: String, messageLocalId: String? = null): ForkPreviewResponse =
        throw UnsupportedOperationException("fork preview not supported")

    /**
     * `POST /api/sessions/:id/fork` — null [messageLocalId] forks the head;
     * [boundary] echoes the preview token. 409 `boundary_moved` asks for a
     * fresh preview.
     */
    suspend fun forkConversation(
        sessionId: String,
        messageLocalId: String? = null,
        latestCompleted: Boolean = false,
        boundary: JsonObject? = null,
    ): ForkConversationResponse = throw UnsupportedOperationException("fork not supported")

    /**
     * `POST /api/sessions/:id/rewind` — 409 may carry `boundary_moved` or
     * `ambiguous_native_boundary_fork_safe`; 500 `hydrateFailed` = diverged.
     */
    suspend fun rewindConversation(
        sessionId: String,
        messageLocalId: String,
        boundary: JsonObject? = null,
    ): RewindConversationResponse = throw UnsupportedOperationException("rewind not supported")

    /** `POST /api/sessions/:id/branch` — new Claude session with the visible text as reference (SOF-36). */
    suspend fun branchConversation(sessionId: String, request: BranchConversationRequest): BranchConversationResponse =
        throw UnsupportedOperationException("branch not supported")

    /**
     * `GET /api/sessions/:id/content-search?query=&limit=&order=` — Volltextsuche
     * in der Session (SOF-68). [order] ist `recent` oder `relevance`; 400 bei
     * Anfragen über 200 Zeichen.
     */
    suspend fun searchSessionContent(
        sessionId: String,
        query: String,
        limit: Int,
        order: String = "relevance",
    ): SessionContentMatchesResponse = throw UnsupportedOperationException("content search not supported")

    // SOF-107: session tasks (SOF-65) and the scheduled stop (SOF-103).

    /** `GET /api/sessions/:id/tasks`; 404 = hub without task routes. */
    suspend fun getSessionTasks(sessionId: String): SessionTaskListResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `POST /api/sessions/:id/tasks` — 400 `invalid_start_at`, 409 `too_many_tasks`, 413 too large. */
    suspend fun createSessionTask(sessionId: String, request: CreateSessionTaskRequest): SessionTaskResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `PATCH /api/sessions/:id/tasks/:taskId` — pause/resume and edits. */
    suspend fun updateSessionTask(sessionId: String, taskId: String, request: UpdateSessionTaskRequest): SessionTaskResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `POST /api/sessions/:id/tasks/:taskId/run` — due now; 409 `prompt_pending`. */
    suspend fun runSessionTaskNow(sessionId: String, taskId: String): SessionTaskResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `DELETE /api/sessions/:id/tasks/:taskId` — what became of a waiting prompt. */
    suspend fun deleteSessionTask(sessionId: String, taskId: String): SessionTaskDeleteResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `GET /api/sessions/:id/tasks/history?limit=` — newest first. */
    suspend fun getSessionTaskHistory(sessionId: String, limit: Int = 50): SessionTaskRunListResponse =
        throw UnsupportedOperationException("session tasks not supported")

    /** `GET /api/sessions/:id/scheduled-stop`. */
    suspend fun getScheduledStop(sessionId: String): ScheduledStopResponse =
        throw UnsupportedOperationException("scheduled stop not supported")

    /** `PUT /api/sessions/:id/scheduled-stop` — replaces an armed one; 400 invalid trigger, 409 inactive. */
    suspend fun setScheduledStop(sessionId: String, trigger: ScheduledStopTrigger): ScheduledStopResponse =
        throw UnsupportedOperationException("scheduled stop not supported")

    /** `DELETE /api/sessions/:id/scheduled-stop`. */
    suspend fun cancelScheduledStop(sessionId: String): CancelScheduledStopResponse =
        throw UnsupportedOperationException("scheduled stop not supported")
}
