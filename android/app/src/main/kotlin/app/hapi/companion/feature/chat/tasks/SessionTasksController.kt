package app.hapi.companion.feature.chat.tasks

import app.hapi.companion.feature.chat.shortErrorMessage
import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.SessionTask
import app.hapi.protocol.wire.SessionTaskRun
import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.UpdateSessionTaskRequest
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A one-line result the task bar shows above its rows (web `notice`). */
sealed interface TaskNotice {
    /** Deleted, but the agent had already taken the last prompt. */
    data object DeletedTaken : TaskNotice

    /** Deleted, the last prompt could not be withdrawn. */
    data object DeletedUnconfirmed : TaskNotice

    /** Paused, the waiting prompt could not be withdrawn. */
    data object PauseNotWithdrawn : TaskNotice

    data class ActionFailed(val message: String) : TaskNotice
}

/** The task bar's model. */
data class SessionTasksUi(
    val tasks: List<SessionTask> = emptyList(),
    /** The hub has no task routes (404): no task UI at all. */
    val unsupported: Boolean = false,
    /** Tasks with a row action in flight. */
    val busyTaskIds: Set<String> = emptySet(),
    val notice: TaskNotice? = null,
)

/** The clock panel's history view; fetched only while shown. */
data class TaskHistoryUi(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val runs: List<SessionTaskRun> = emptyList(),
)

/**
 * The session's repeat / queue tasks (SOF-107, web `useSessionTasks` +
 * `SessionTasksBar` actions). Loaded when the chat opens, refetched on the
 * `session-tasks-changed` SSE event and after every action.
 */
class SessionTasksController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val scope: CoroutineScope,
) {
    private val mutableState = MutableStateFlow(SessionTasksUi())
    val state: StateFlow<SessionTasksUi> = mutableState.asStateFlow()

    private val mutableHistory = MutableStateFlow<TaskHistoryUi?>(null)

    /** Non-null while the history view is open. */
    val history: StateFlow<TaskHistoryUi?> = mutableHistory.asStateFlow()

    @Volatile private var refreshJob: Job? = null
    @Volatile private var historyJob: Job? = null

    /** Refetch the task list; the newest request wins. */
    fun refresh() {
        if (mutableState.value.unsupported) return
        refreshJob?.cancel()
        refreshJob = scope.launch {
            try {
                val tasks = api.getSessionTasks(sessionId).tasks
                mutableState.update { it.copy(tasks = tasks) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: ApiError) {
                // A hub without the routes: hide the task UI, never retry.
                if (error.status == 404) mutableState.update { it.copy(unsupported = true, tasks = emptyList()) }
            } catch (_: UnsupportedOperationException) {
                mutableState.update { it.copy(unsupported = true) }
            } catch (_: Exception) {
                // Keep the last list; the next event or chat open refetches.
            }
        }
    }

    /** `session-tasks-changed` for this session: refetch the list (and the history, if shown). */
    fun onSyncEvent(event: SyncEvent) {
        if (event !is SyncEvent.SessionTasksChanged || event.sessionId != sessionId) return
        refresh()
        if (mutableHistory.value != null) loadHistory()
    }

    /** The session pipe could not prove continuity: refetch. */
    fun onResync() {
        refresh()
        if (mutableHistory.value != null) loadHistory()
    }

    /** Create a task; throws so the form keeps the panel open with the error. */
    suspend fun create(request: CreateSessionTaskRequest) {
        api.createSessionTask(sessionId, request)
        refresh()
    }

    /** Save an edit; throws so the form shows the error. A null update only closes the form. */
    suspend fun update(taskId: String, update: UpdateSessionTaskRequest?) {
        if (update != null) api.updateSessionTask(sessionId, taskId, update)
        refresh()
    }

    /** Pause or resume (web: a pause that could not withdraw the waiting prompt says so). */
    fun setPaused(task: SessionTask, paused: Boolean) = runAction(task.id) {
        val result = api.updateSessionTask(sessionId, task.id, UpdateSessionTaskRequest(paused = paused))
        if (paused && result.task.pending) TaskNotice.PauseNotWithdrawn else null
    }

    fun runNow(task: SessionTask) = runAction(task.id) {
        api.runSessionTaskNow(sessionId, task.id)
        null
    }

    fun delete(task: SessionTask) = runAction(task.id) {
        when (api.deleteSessionTask(sessionId, task.id).prompt) {
            "taken" -> TaskNotice.DeletedTaken
            "unconfirmed" -> TaskNotice.DeletedUnconfirmed
            else -> null
        }
    }

    fun dismissNotice() {
        mutableState.update { it.copy(notice = null) }
    }

    fun openHistory() {
        mutableHistory.value = TaskHistoryUi()
        loadHistory()
    }

    fun closeHistory() {
        historyJob?.cancel()
        historyJob = null
        mutableHistory.value = null
    }

    private fun loadHistory() {
        historyJob?.cancel()
        historyJob = scope.launch {
            try {
                val runs = api.getSessionTaskHistory(sessionId, HISTORY_LIMIT).runs
                if (mutableHistory.value != null) mutableHistory.value = TaskHistoryUi(loading = false, runs = runs)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                if (mutableHistory.value != null) {
                    mutableHistory.update { it?.copy(loading = false, failed = true) }
                }
            }
        }
    }

    private fun runAction(taskId: String, action: suspend () -> TaskNotice?) {
        if (taskId in mutableState.value.busyTaskIds) return
        mutableState.update { it.copy(busyTaskIds = it.busyTaskIds + taskId, notice = null) }
        scope.launch {
            val notice = try {
                action()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                TaskNotice.ActionFailed(shortErrorMessage(error) ?: error.javaClass.simpleName)
            }
            mutableState.update { it.copy(busyTaskIds = it.busyTaskIds - taskId, notice = notice) }
            refresh()
        }
    }

    companion object {
        /** Web `getSessionTaskHistory(sessionId, 50)`. */
        const val HISTORY_LIMIT = 50
    }
}
