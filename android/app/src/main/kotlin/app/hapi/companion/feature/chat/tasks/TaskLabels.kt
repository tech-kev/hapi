package app.hapi.companion.feature.chat.tasks

import android.content.res.Resources
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.protocol.wire.SessionTask
import app.hapi.protocol.wire.SessionTaskRun

/** Web `formatFutureRelativeTime` steps: "bald", "in <1 Min.", "in 5 Min.", "in 3 Std.", "in 2 T.", else absolute. */
sealed interface RelativeTime {
    data object Soon : RelativeTime
    data object LessThanMinute : RelativeTime
    data class Minutes(val n: Long) : RelativeTime
    data class Hours(val n: Long) : RelativeTime
    data class Days(val n: Long) : RelativeTime

    /** A week or more ahead: only the absolute time. */
    data object Absolute : RelativeTime

    companion object {
        fun of(at: Long, now: Long): RelativeTime {
            val delta = at - now
            if (delta <= 0) return Soon
            if (delta < 60_000L) return LessThanMinute
            val minutes = ceilDiv(delta, 60_000L)
            if (minutes < 60) return Minutes(minutes)
            val hours = ceilDiv(minutes, 60)
            if (hours < 24) return Hours(hours)
            val days = ceilDiv(hours, 24)
            if (days < 7) return Days(days)
            return Absolute
        }

        private fun ceilDiv(a: Long, b: Long): Long = (a + b - 1) / b
    }
}

/** String mapping of the task bar, form and history (web `tasks.*` keys). */
internal object TaskLabels {
    fun unit(resources: Resources, unit: TaskIntervalUnit): String = resources.getString(
        when (unit) {
            TaskIntervalUnit.Minutes -> R.string.tasks_unit_minutes
            TaskIntervalUnit.Hours -> R.string.tasks_unit_hours
            TaskIntervalUnit.Days -> R.string.tasks_unit_days
        },
    )

    /** Web `formatTaskInterval`: "2 Std.". */
    fun interval(resources: Resources, intervalMs: Long): String {
        val (amount, unit) = SessionTasks.splitInterval(intervalMs)
        return "$amount ${unit(resources, unit)}"
    }

    /** Web `describeTaskSchedule`: "alle 2 Std." / "nacheinander" / "10 Min. Abstand". */
    fun schedule(resources: Resources, task: SessionTask): String = when {
        task.isRepeat -> resources.getString(R.string.tasks_every, interval(resources, task.intervalMs))
        task.intervalMs == 0L -> resources.getString(R.string.tasks_queue_direct)
        else -> resources.getString(R.string.tasks_queue_gap, interval(resources, task.intervalMs))
    }

    /** Web `describeTaskProgress`: "2/5 erledigt" or "3 Läufe". */
    fun progress(resources: Resources, task: SessionTask): String {
        val total = task.totalRuns
        return if (total != null) {
            resources.getString(R.string.tasks_progress, task.runCount, total)
        } else {
            resources.getString(R.string.tasks_runs, task.runCount)
        }
    }

    fun kind(resources: Resources, task: SessionTask): String =
        resources.getString(if (task.isRepeat) R.string.tasks_kind_repeat else R.string.tasks_kind_queue)

    /** Web `formatScheduledFireLabel`: "in 5 Min. · 25. Okt., 14:30". */
    fun fireLabel(resources: Resources, at: Long, now: Long): String {
        val absolute = ScheduleSend.formatScheduledTime(at, now = { now })
        val relative = when (val rel = RelativeTime.of(at, now)) {
            RelativeTime.Soon -> resources.getString(R.string.tasks_time_soon)
            RelativeTime.LessThanMinute -> resources.getString(R.string.tasks_time_in_less_than_minute)
            is RelativeTime.Minutes -> resources.getString(R.string.tasks_time_in_minutes, rel.n.toInt())
            is RelativeTime.Hours -> resources.getString(R.string.tasks_time_in_hours, rel.n.toInt())
            is RelativeTime.Days -> resources.getString(R.string.tasks_time_in_days, rel.n.toInt())
            RelativeTime.Absolute -> return absolute
        }
        return "$relative · $absolute"
    }

    /** Error codes of a task (`tasks.error.*`); an unknown code reads like a failed send. */
    fun error(resources: Resources, code: String, heldUntil: Long? = null): String = when (code) {
        "machine_offline" -> resources.getString(R.string.tasks_error_machine_offline)
        "session_unavailable" -> resources.getString(R.string.tasks_error_session_unavailable)
        "quota_exhausted" -> resources.getString(
            R.string.tasks_error_quota_exhausted,
            ScheduleSend.formatScheduledTime(heldUntil ?: System.currentTimeMillis()),
        )
        "prompt_indeterminate" -> resources.getString(R.string.tasks_error_prompt_indeterminate)
        "prompt_not_taken" -> resources.getString(R.string.tasks_error_prompt_not_taken)
        else -> resources.getString(R.string.tasks_error_send_failed)
    }

    fun status(resources: Resources, status: TaskStatus, now: Long): String = when (status) {
        TaskStatus.Paused -> resources.getString(R.string.tasks_status_paused)
        is TaskStatus.QuotaExhausted -> error(resources, "quota_exhausted", status.until)
        is TaskStatus.Error -> error(resources, status.code)
        TaskStatus.Pending -> resources.getString(R.string.tasks_status_pending)
        TaskStatus.AfterTurn -> resources.getString(R.string.tasks_status_after_turn)
        is TaskStatus.Due -> resources.getString(
            if (status.sessionBusy) R.string.tasks_status_due_busy else R.string.tasks_status_due,
        )
        is TaskStatus.Next -> resources.getString(R.string.tasks_status_next, fireLabel(resources, status.at, now))
    }

    fun notice(resources: Resources, notice: TaskNotice): String = when (notice) {
        TaskNotice.DeletedTaken -> resources.getString(R.string.tasks_deleted_taken)
        TaskNotice.DeletedUnconfirmed -> resources.getString(R.string.tasks_deleted_unconfirmed)
        TaskNotice.PauseNotWithdrawn -> resources.getString(R.string.tasks_pause_not_withdrawn)
        is TaskNotice.ActionFailed -> resources.getString(R.string.tasks_action_failed, notice.message)
    }

    fun formError(resources: Resources, error: TaskFormError): String = resources.getString(
        when (error) {
            TaskFormError.InvalidInterval -> R.string.tasks_form_invalid_interval
            TaskFormError.InvalidGap -> R.string.tasks_form_invalid_gap
            TaskFormError.EmptyPrompt -> R.string.tasks_form_empty_prompt
            TaskFormError.EmptyQueue -> R.string.tasks_form_empty_queue
            TaskFormError.InvalidFirstRun -> R.string.tasks_form_invalid_first_run
            TaskFormError.InvalidMaxRuns -> R.string.tasks_form_invalid_max_runs
        },
    )

    /** History row head: "Gesendet #3". */
    fun runOutcome(resources: Resources, run: SessionTaskRun): String {
        val label = resources.getString(
            when (run.outcome) {
                "sent" -> R.string.tasks_history_sent
                "skipped" -> R.string.tasks_history_skipped
                "failed" -> R.string.tasks_history_failed_run
                else -> R.string.tasks_history_cancelled
            },
        )
        return run.runNumber?.let { "$label #$it" } ?: label
    }

    /** History row detail: "angenommen 25. Okt., 14:30 · die Session war beschäftigt". */
    fun runDetail(resources: Resources, run: SessionTaskRun): String? {
        val reason = run.detail?.let { detail ->
            when (detail) {
                "session_busy" -> resources.getString(R.string.tasks_reason_session_busy)
                "previous_prompt_waiting" -> resources.getString(R.string.tasks_reason_previous_prompt_waiting)
                "quota_exhausted" -> resources.getString(R.string.tasks_reason_quota_exhausted)
                else -> error(resources, detail)
            }
        }
        val taken = if (run.outcome == "sent") {
            run.takenAt?.let { resources.getString(R.string.tasks_history_taken, ScheduleSend.formatScheduledTime(it)) }
                ?: resources.getString(R.string.tasks_history_waiting)
        } else {
            null
        }
        return listOfNotNull(taken, reason).joinToString(" · ").ifEmpty { null }
    }
}
