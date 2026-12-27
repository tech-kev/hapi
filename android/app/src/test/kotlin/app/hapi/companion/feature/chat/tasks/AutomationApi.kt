package app.hapi.companion.feature.chat.tasks

import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CancelScheduledStopResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.ScheduledStop
import app.hapi.protocol.wire.ScheduledStopResponse
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionTask
import app.hapi.protocol.wire.SessionTaskDeleteResponse
import app.hapi.protocol.wire.SessionTaskItem
import app.hapi.protocol.wire.SessionTaskListResponse
import app.hapi.protocol.wire.SessionTaskResponse
import app.hapi.protocol.wire.SessionTaskRun
import app.hapi.protocol.wire.SessionTaskRunListResponse
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UpdateSessionTaskRequest
import app.hapi.protocol.wire.UploadFileResponse

/** Scripted task / stop routes for the SOF-107 controller tests. */
internal class AutomationApi : ChatSessionApi {
    val calls = mutableListOf<String>()
    var tasks: Result<List<SessionTask>> = Result.success(emptyList())
    var runs: Result<List<SessionTaskRun>> = Result.success(emptyList())
    var updateResult: Result<SessionTask>? = null
    var deletePrompt: String = "none"
    var actionError: Exception? = null
    var stop: Result<ScheduledStop?> = Result.success(null)
    var setStopError: Exception? = null
    var cancelStopError: Exception? = null
    val created = mutableListOf<CreateSessionTaskRequest>()
    val updates = mutableListOf<Pair<String, UpdateSessionTaskRequest>>()
    val triggers = mutableListOf<ScheduledStopTrigger>()

    override suspend fun getSessionTasks(sessionId: String): SessionTaskListResponse {
        calls += "list"
        return SessionTaskListResponse(tasks.getOrThrow())
    }

    override suspend fun createSessionTask(sessionId: String, request: CreateSessionTaskRequest): SessionTaskResponse {
        calls += "create"
        actionError?.let { throw it }
        created += request
        return SessionTaskResponse(task("new"))
    }

    override suspend fun updateSessionTask(sessionId: String, taskId: String, request: UpdateSessionTaskRequest): SessionTaskResponse {
        calls += "update:$taskId"
        actionError?.let { throw it }
        updates += taskId to request
        return SessionTaskResponse(updateResult?.getOrThrow() ?: task(taskId))
    }

    override suspend fun runSessionTaskNow(sessionId: String, taskId: String): SessionTaskResponse {
        calls += "run:$taskId"
        actionError?.let { throw it }
        return SessionTaskResponse(task(taskId))
    }

    override suspend fun deleteSessionTask(sessionId: String, taskId: String): SessionTaskDeleteResponse {
        calls += "delete:$taskId"
        actionError?.let { throw it }
        return SessionTaskDeleteResponse(prompt = deletePrompt)
    }

    override suspend fun getSessionTaskHistory(sessionId: String, limit: Int): SessionTaskRunListResponse {
        calls += "history:$limit"
        return SessionTaskRunListResponse(runs.getOrThrow())
    }

    override suspend fun getScheduledStop(sessionId: String): ScheduledStopResponse {
        calls += "stop"
        return ScheduledStopResponse(stop.getOrThrow())
    }

    override suspend fun setScheduledStop(sessionId: String, trigger: ScheduledStopTrigger): ScheduledStopResponse {
        calls += "set-stop"
        setStopError?.let { throw it }
        triggers += trigger
        return ScheduledStopResponse(ScheduledStop(sessionId = sessionId, trigger = trigger, createdAt = 1))
    }

    override suspend fun cancelScheduledStop(sessionId: String): CancelScheduledStopResponse {
        calls += "cancel-stop"
        cancelStopError?.let { throw it }
        return CancelScheduledStopResponse(cancelled = true)
    }

    override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse = unused()
    override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse = unused()
    override suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse? = unused()
    override suspend fun uploadFile(sessionId: String, filename: String, contentBase64: String, mimeType: String): UploadFileResponse = unused()
    override suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse = unused()
    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse = unused()
    override suspend fun implementCodexPlan(sessionId: String, planId: String) = unused()
    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest) = unused()
    override suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse = unused()
    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse = unused()
    override suspend fun steerMessage(sessionId: String, messageId: String, immediate: Boolean): SteerQueuedMessageResponse = unused()
    override suspend fun abortSession(sessionId: String) = unused()
    override suspend fun getFeatures(): FeaturesResponse = unused()
    override suspend fun getHubSettings(): HubSettingsResponse = unused()
    override suspend fun setSessionTranslateInput(sessionId: String, enabled: Boolean) = unused()
    override suspend fun resumeSession(sessionId: String, permissionMode: String?): ResumeSessionResponse = unused()
    override suspend fun approvePermission(sessionId: String, requestId: String, options: ApprovePermissionRequest) = unused()
    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) = unused()
    override suspend fun setPermissionMode(sessionId: String, mode: String) = unused()
    override suspend fun setModel(sessionId: String, model: String?) = unused()
    override suspend fun setEffort(sessionId: String, effort: String?) = unused()
    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) = unused()
    override suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse = unused()
    override suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse = unused()
    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?): FileSearchResponse = unused()

    private fun unused(): Nothing = error("not used by the SOF-107 tests")
}

internal fun task(
    id: String,
    kind: String = SessionTask.KIND_REPEAT,
    items: List<String> = listOf("ping"),
    intervalMs: Long = 3_600_000,
    maxRuns: Int? = null,
    runCount: Int = 0,
    pending: Boolean = false,
    paused: Boolean = false,
    nextRunAt: Long? = 10_000,
    lastError: String? = null,
    heldUntil: Long? = null,
) = SessionTask(
    id = id,
    sessionId = "s1",
    kind = kind,
    paused = paused,
    items = items.map(::SessionTaskItem),
    intervalMs = intervalMs,
    maxRuns = maxRuns,
    runCount = runCount,
    pending = pending,
    nextRunAt = nextRunAt,
    lastError = lastError,
    heldUntil = heldUntil,
)
