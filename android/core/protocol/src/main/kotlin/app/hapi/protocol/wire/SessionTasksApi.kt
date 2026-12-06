package app.hapi.protocol.wire

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.addJsonObject

/**
 * Session tasks (SOF-65, `shared/src/sessionTasks.ts`): prompts the hub sends
 * into a session on its own schedule. `repeat` sends one prompt on a fixed
 * grid, `queue` a list one after another. Routes in
 * `docs/api/client-contract/rest.md#session-tasks`.
 */
object SessionTaskLimits {
    /** Shortest interval of a `repeat` task (1 min). */
    const val MIN_REPEAT_INTERVAL_MS: Long = 60_000L

    /** A `queue` may send its next prompt right after the previous turn. */
    const val MIN_QUEUE_INTERVAL_MS: Long = 0L
    const val MAX_INTERVAL_MS: Long = 30L * 24 * 60 * 60 * 1000
    const val MAX_ITEMS: Int = 50
    const val MAX_TEXT_LENGTH: Int = 20_000
    const val MAX_RUNS: Int = 10_000

    /** How far ahead a task's first run may be (366 days). */
    const val MAX_START_OFFSET_MS: Long = 366L * 24 * 60 * 60 * 1000

    /** Tolerance for a first-run time that is already in the past. */
    const val START_GRACE_MS: Long = 60_000L

    /** Active (not paused) tasks per session. */
    const val MAX_ACTIVE_PER_SESSION: Int = 20

    /** Shared `checkSessionTaskStartAt`: null when [startAt] is acceptable. */
    fun checkStartAt(startAt: Long, now: Long): StartAtIssue? = when {
        startAt < now - START_GRACE_MS -> StartAtIssue.Past
        startAt > now + MAX_START_OFFSET_MS -> StartAtIssue.TooFar
        else -> null
    }

    enum class StartAtIssue { Past, TooFar }
}

@Serializable
data class SessionTaskItem(val text: String)

/** `SessionTaskSchema`. `kind` is `repeat` or `queue`. */
@Serializable
data class SessionTask(
    val id: String,
    val sessionId: String = "",
    val kind: String,
    val paused: Boolean = false,
    /** `repeat`: exactly one entry. `queue`: all prompts in sending order (sent ones included). */
    val items: List<SessionTaskItem> = emptyList(),
    val intervalMs: Long = 0,
    /** `repeat`: stop after this many runs. `queue`: null. */
    val maxRuns: Int? = null,
    /** Prompts the agent took (or the user discarded) so far. */
    val runCount: Int = 0,
    /** Runs in total when the task ends on its own, else null. */
    val totalRuns: Int? = null,
    /** When the next run is due; null while a queue waits for the agent to take its prompt. */
    val nextRunAt: Long? = null,
    /** A prompt of this task is waiting for the agent. */
    val pending: Boolean = false,
    val startAt: Long = 0,
    val lastRunAt: Long? = null,
    /** No run before this time (usage-limit reset, retry delay). */
    val heldUntil: Long? = null,
    /** `SessionTaskErrorCode`, e.g. `machine_offline`, `quota_exhausted`. */
    val lastError: String? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
) {
    val isRepeat: Boolean get() = kind == KIND_REPEAT

    /** The prompts a queue has not sent yet (the edit form's list). */
    val unsentItems: List<String>
        get() = items.drop(runCount + if (pending) 1 else 0).map { it.text }

    companion object {
        const val KIND_REPEAT = "repeat"
        const val KIND_QUEUE = "queue"
    }
}

/** One line of what a task did (`SessionTaskRunSchema`); runs outlive their task. */
@Serializable
data class SessionTaskRun(
    val id: Long,
    val sessionId: String = "",
    val taskId: String = "",
    val taskKind: String = SessionTask.KIND_REPEAT,
    /** 1-based number of the prompt, null when no prompt went out. */
    val runNumber: Int? = null,
    /** `sent` | `skipped` | `failed` | `cancelled`. */
    val outcome: String,
    val scheduledFor: Long? = null,
    val recordedAt: Long = 0,
    /** For `sent`: when the agent took the prompt, null while it waits. */
    val takenAt: Long? = null,
    /** For `skipped`/`failed`: `session_busy`, `previous_prompt_waiting` or an error code. */
    val detail: String? = null,
    val preview: String? = null,
)

@Serializable
data class SessionTaskListResponse(val tasks: List<SessionTask> = emptyList())

@Serializable
data class SessionTaskResponse(val task: SessionTask)

/** `prompt`: `none` | `cancelled` | `taken` | `unconfirmed`. */
@Serializable
data class SessionTaskDeleteResponse(val ok: Boolean = true, val prompt: String = "none")

@Serializable
data class SessionTaskRunListResponse(val runs: List<SessionTaskRun> = emptyList())

/** `POST /api/sessions/:id/tasks` body (`CreateSessionTaskRequestSchema`, strict). */
sealed interface CreateSessionTaskRequest {
    val intervalMs: Long
    val startAt: Long?

    data class Repeat(
        val text: String,
        override val intervalMs: Long,
        override val startAt: Long? = null,
        val maxRuns: Int? = null,
    ) : CreateSessionTaskRequest

    data class Queue(
        val items: List<String>,
        override val intervalMs: Long,
        override val startAt: Long? = null,
    ) : CreateSessionTaskRequest

    /** The strict wire object: absent optionals are left out, never sent as null. */
    fun toJson(): JsonObject = buildJsonObject {
        when (val request = this@CreateSessionTaskRequest) {
            is Repeat -> {
                put("kind", SessionTask.KIND_REPEAT)
                put("text", request.text)
                put("intervalMs", request.intervalMs)
                request.startAt?.let { put("startAt", it) }
                request.maxRuns?.let { put("maxRuns", it) }
            }
            is Queue -> {
                put("kind", SessionTask.KIND_QUEUE)
                putJsonArray("items") { request.items.forEach { text -> addJsonObject { put("text", text) } } }
                put("intervalMs", request.intervalMs)
                request.startAt?.let { put("startAt", it) }
            }
        }
    }
}

/**
 * `PATCH /api/sessions/:id/tasks/:taskId` body (`UpdateSessionTaskRequestSchema`,
 * strict, at least one field). [maxRuns] is tri-state: `Present(null)` removes
 * the limit, [OptionalField.Absent] leaves it alone.
 */
data class UpdateSessionTaskRequest(
    val paused: Boolean? = null,
    val text: String? = null,
    val items: List<String>? = null,
    val intervalMs: Long? = null,
    val maxRuns: OptionalField<Int?> = OptionalField.Absent,
) {
    val isEmpty: Boolean
        get() = paused == null && text == null && items == null && intervalMs == null && !maxRuns.isPresent

    fun toJson(): JsonObject = buildJsonObject {
        paused?.let { put("paused", it) }
        text?.let { put("text", it) }
        items?.let { list -> putJsonArray("items") { list.forEach { text -> addJsonObject { put("text", text) } } } }
        intervalMs?.let { put("intervalMs", it) }
        val limit = maxRuns
        if (limit is OptionalField.Present) {
            val value = limit.value
            if (value == null) put("maxRuns", JsonNull) else put("maxRuns", value)
        }
    }
}

// ---------------------------------------------------------------------------
// Scheduled stop (SOF-103): `GET/PUT/DELETE /api/sessions/:id/scheduled-stop`.
// ---------------------------------------------------------------------------

/**
 * `ScheduledStopTriggerSchema`, flattened: `{type:'time', at}` or
 * `{type:'quota', window:'5h'|'weekly', mode:'used'|'remaining', percent:1..99}`.
 * Absent fields are left out when encoded ([HapiJson] has `explicitNulls = false`).
 */
@Serializable
data class ScheduledStopTrigger(
    val type: String,
    val at: Long? = null,
    val window: String? = null,
    val mode: String? = null,
    val percent: Int? = null,
) {
    val isTime: Boolean get() = type == TYPE_TIME

    companion object {
        const val TYPE_TIME = "time"
        const val TYPE_QUOTA = "quota"

        fun time(at: Long): ScheduledStopTrigger = ScheduledStopTrigger(type = TYPE_TIME, at = at)

        fun quota(window: String, mode: String, percent: Int): ScheduledStopTrigger =
            ScheduledStopTrigger(type = TYPE_QUOTA, window = window, mode = mode, percent = percent)
    }
}

/** Quota stops: the window's usage at the hub's last check. */
@Serializable
data class ScheduledStopReading(val usedPercent: Double, val at: Long = 0)

@Serializable
data class ScheduledStop(
    val sessionId: String = "",
    val trigger: ScheduledStopTrigger,
    val createdAt: Long = 0,
    val lastReading: ScheduledStopReading? = null,
)

@Serializable
data class ScheduledStopResponse(val scheduledStop: ScheduledStop? = null)

@Serializable
data class SetScheduledStopRequest(val trigger: ScheduledStopTrigger)

@Serializable
data class CancelScheduledStopResponse(val ok: Boolean = true, val cancelled: Boolean = false)
