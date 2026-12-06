package app.hapi.companion.feature.chat.tasks

import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.OptionalField
import app.hapi.protocol.wire.SessionTask
import app.hapi.protocol.wire.SessionTaskLimits
import app.hapi.protocol.wire.UpdateSessionTaskRequest
import java.time.ZoneId

/** Interval units of the task form (web `TaskIntervalUnit`: m / h / d). */
enum class TaskIntervalUnit(val ms: Long) {
    Minutes(60_000L),
    Hours(60 * 60_000L),
    Days(24 * 60 * 60_000L),
}

/** The two task kinds of the clock panel and the task bar. */
enum class TaskKind(val wire: String) {
    Repeat(SessionTask.KIND_REPEAT),
    Queue(SessionTask.KIND_QUEUE),
    ;

    companion object {
        fun of(task: SessionTask): TaskKind = if (task.isRepeat) Repeat else Queue
    }
}

/**
 * Where a task stands, one line in the task bar (web `describeTaskStatus`):
 * paused, held by an error or the usage limit, waiting for the agent, due,
 * or the next run time.
 */
sealed interface TaskStatus {
    /** Warning tone (errors, usage limit) vs. the normal hint tone. */
    val warning: Boolean get() = false

    data object Paused : TaskStatus
    data class QuotaExhausted(val until: Long) : TaskStatus {
        override val warning: Boolean get() = true
    }

    /** `machine_offline`, `session_unavailable`, `prompt_indeterminate`, `prompt_not_taken`, `send_failed`. */
    data class Error(val code: String) : TaskStatus {
        override val warning: Boolean get() = true
    }

    data object Pending : TaskStatus
    data object AfterTurn : TaskStatus
    data class Due(val sessionBusy: Boolean) : TaskStatus
    data class Next(val at: Long) : TaskStatus
}

/** Why the form refused to submit (web `tasks.form.*` errors). */
enum class TaskFormError { InvalidInterval, InvalidGap, EmptyPrompt, EmptyQueue, InvalidFirstRun, InvalidMaxRuns }

/** What the form hands over; the caller builds the create or update request (web `SessionTaskFormValues`). */
data class TaskFormValues(
    val kind: TaskKind,
    /** repeat: the message. */
    val text: String,
    /** queue: the prompts (not sent yet), blanks dropped. */
    val items: List<String>,
    val intervalMs: Long,
    /** Only offered when creating; null = now. */
    val startAt: Long?,
    /** repeat only; null = no limit. */
    val maxRuns: Int?,
)

/** Raw form input, validated by [SessionTasks.validateForm]. */
data class TaskFormInput(
    val kind: TaskKind,
    val creating: Boolean,
    val text: String = "",
    val items: List<String> = emptyList(),
    val amount: String = "",
    val unit: TaskIntervalUnit = TaskIntervalUnit.Minutes,
    /** `YYYY-MM-DD` + `HH:mm` of the first run (create only); both empty = now. */
    val firstRunDate: String = "",
    val firstRunTime: String = "",
    val maxRuns: String = "",
)

/**
 * Pure helpers for session tasks in the app (SOF-107), the web
 * `lib/sessionTasks.ts` + `SessionTaskForm` / `SessionTasksBar` logic, so the
 * limits and validation match the web exactly.
 */
object SessionTasks {
    /** Interval from the form; null when the number is not usable (web `parseTaskInterval`). */
    fun parseInterval(amount: String, unit: TaskIntervalUnit): Long? {
        val trimmed = amount.trim().replace(',', '.')
        if (trimmed.isEmpty()) return null
        val value = trimmed.toDoubleOrNull() ?: return null
        if (value.isNaN() || value.isInfinite() || value < 0) return null
        return Math.round(value * unit.ms)
    }

    /** repeat: 1 min to 30 days; queue: 0 to 30 days (web `isValidTaskInterval`). */
    fun isValidInterval(kind: TaskKind, intervalMs: Long?): Boolean {
        if (intervalMs == null) return false
        val min = if (kind == TaskKind.Repeat) SessionTaskLimits.MIN_REPEAT_INTERVAL_MS else SessionTaskLimits.MIN_QUEUE_INTERVAL_MS
        return intervalMs >= min && intervalMs <= SessionTaskLimits.MAX_INTERVAL_MS
    }

    /** A stored interval in the largest unit that divides it, for an edit form (web `splitTaskInterval`). */
    fun splitInterval(intervalMs: Long): Pair<String, TaskIntervalUnit> = when {
        intervalMs > 0 && intervalMs % TaskIntervalUnit.Days.ms == 0L ->
            (intervalMs / TaskIntervalUnit.Days.ms).toString() to TaskIntervalUnit.Days
        intervalMs > 0 && intervalMs % TaskIntervalUnit.Hours.ms == 0L ->
            (intervalMs / TaskIntervalUnit.Hours.ms).toString() to TaskIntervalUnit.Hours
        else -> Math.round(intervalMs / TaskIntervalUnit.Minutes.ms.toDouble()).toString() to TaskIntervalUnit.Minutes
    }

    /** Form default: 1 h for a repeat, 0 (right away) for a queue. */
    fun defaultIntervalMs(kind: TaskKind): Long = if (kind == TaskKind.Repeat) 60 * 60_000L else 0L

    /** The prompt that goes out next (web `nextTaskPromptText`). */
    fun nextPromptText(task: SessionTask): String? {
        if (task.isRepeat) return task.items.firstOrNull()?.text
        val index = task.runCount + if (task.pending) 1 else 0
        return task.items.getOrNull(index)?.text
    }

    /** Web `describeTaskStatus`, as data; the bar renders the wording. */
    fun status(task: SessionTask, now: Long, sessionBusy: Boolean): TaskStatus {
        if (task.paused) return TaskStatus.Paused
        val error = task.lastError
        if (error == "quota_exhausted") return TaskStatus.QuotaExhausted(task.heldUntil ?: now)
        if (error != null) return TaskStatus.Error(error)
        if (task.pending) return TaskStatus.Pending
        val next = task.nextRunAt ?: return TaskStatus.AfterTurn
        if (next <= now) return TaskStatus.Due(sessionBusy)
        return TaskStatus.Next(next)
    }

    /**
     * Validate the form like the web `SessionTaskForm.submit`: interval,
     * then the prompt(s), then the first run (create only), then the run
     * limit (repeat only). Returns the values or the first error.
     */
    fun validateForm(
        input: TaskFormInput,
        now: Long,
        zone: ZoneId = ZoneId.systemDefault(),
    ): Pair<TaskFormValues?, TaskFormError?> {
        val intervalMs = parseInterval(input.amount, input.unit)
        if (!isValidInterval(input.kind, intervalMs) || intervalMs == null) {
            return null to if (input.kind == TaskKind.Repeat) TaskFormError.InvalidInterval else TaskFormError.InvalidGap
        }
        val cleanItems = input.items.filter { it.isNotBlank() }
        if (input.kind == TaskKind.Repeat && input.text.isBlank()) return null to TaskFormError.EmptyPrompt
        if (input.kind == TaskKind.Queue && cleanItems.isEmpty()) return null to TaskFormError.EmptyQueue
        var startAt: Long? = null
        if (input.creating && (input.firstRunDate.isNotBlank() || input.firstRunTime.isNotBlank())) {
            // A half-typed first run is an error, not "now" (two masked fields
            // can be left incomplete; the web's datetime-local box cannot).
            val parsed = ScheduleSend.parseSpecificInput(input.firstRunDate, input.firstRunTime, zone)
                ?: return null to TaskFormError.InvalidFirstRun
            if (SessionTaskLimits.checkStartAt(parsed, now) != null) return null to TaskFormError.InvalidFirstRun
            startAt = parsed
        }
        var maxRuns: Int? = null
        if (input.kind == TaskKind.Repeat && input.maxRuns.isNotBlank()) {
            val value = input.maxRuns.trim().toIntOrNull()
            if (value == null || value < 1 || value > SessionTaskLimits.MAX_RUNS) return null to TaskFormError.InvalidMaxRuns
            maxRuns = value
        }
        return TaskFormValues(
            kind = input.kind,
            text = input.text,
            items = cleanItems,
            intervalMs = intervalMs,
            startAt = startAt,
            maxRuns = maxRuns,
        ) to null
    }

    /** The create request from the form (web `buildCreateTaskRequest`). */
    fun buildCreateRequest(values: TaskFormValues): CreateSessionTaskRequest = when (values.kind) {
        TaskKind.Repeat -> CreateSessionTaskRequest.Repeat(
            text = values.text,
            intervalMs = values.intervalMs,
            startAt = values.startAt,
            maxRuns = values.maxRuns,
        )
        TaskKind.Queue -> CreateSessionTaskRequest.Queue(
            items = values.items,
            intervalMs = values.intervalMs,
            startAt = values.startAt,
        )
    }

    /** Edit request from the form: only what changed, or null (web `buildTaskUpdate`). */
    fun buildUpdate(task: SessionTask, values: TaskFormValues): UpdateSessionTaskRequest? {
        var update = UpdateSessionTaskRequest()
        if (values.intervalMs != task.intervalMs) update = update.copy(intervalMs = values.intervalMs)
        if (task.isRepeat) {
            if (values.text != task.items.firstOrNull()?.text) update = update.copy(text = values.text)
            if (values.maxRuns != task.maxRuns) update = update.copy(maxRuns = OptionalField.Present(values.maxRuns))
        } else {
            val unsent = task.unsentItems
            if (values.items != unsent) update = update.copy(items = values.items)
        }
        return update.takeUnless { it.isEmpty }
    }

    /**
     * Whether the composer's draft became part of the created task, so the
     * composer is cleared (web clock panel `usedDraft`).
     */
    fun usedDraft(draft: String, values: TaskFormValues): Boolean {
        val trimmed = draft.trim()
        if (trimmed.isEmpty()) return false
        return if (values.kind == TaskKind.Repeat) {
            values.text.trim() == trimmed
        } else {
            values.items.any { it.trim() == trimmed }
        }
    }
}
