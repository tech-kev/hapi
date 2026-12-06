package app.hapi.companion.feature.chat

import app.hapi.protocol.wire.AgentQuotaBucket
import app.hapi.protocol.wire.BackgroundTask
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary

/**
 * Plan quota for the chat status line and the schedule picker (SOF-99, web
 * `AgentQuotaStatus` / `QuotaResetProbe`).
 */
data class ChatQuotaUi(
    /** 5h then weekly window; empty hides the readout (no data, or the last refetch failed). */
    val buckets: List<AgentQuotaBucket> = emptyList(),
    /** SOF-95: the windows come from an older probe taken at this instant. */
    val staleSince: Long? = null,
    /** 5h window reset (epoch ms), kept across a failed refetch for the schedule picker. */
    val limitResetAt: Long? = null,
)

/** Header subtitle additions (web `SessionHeader`): model, effort and the cost estimate. */
data class ChatHeaderExtras(
    val modelLabel: String? = null,
    val effortLabel: String? = null,
    /** Summed Claude Code cost; null hides it (unknown, zero, or turned off in the web settings). */
    val costUsd: Double? = null,
    /** Web "show labels": `Kosten: ≈ $x` instead of `≈ $x`. */
    val showCostLabel: Boolean = true,
)

/** Per-task "Beenden" state of the background-task list (SOF-49). */
data class BackgroundTaskStopState(
    val stopping: Boolean = false,
    /** Short error line from the hub; never a raw body. */
    val error: String? = null,
)

/**
 * Claude's running background tasks (SOF-49) while the session is live;
 * empty at rest, even when a stale snapshot lingers on the record. Feeds both
 * the status line and the live status panel (SOF-72).
 */
internal fun liveBackgroundTasks(detail: Session?, summary: SessionSummary?): List<BackgroundTask> {
    val active = detail?.active ?: summary?.active ?: false
    val tasks = detail?.backgroundTasks.orEmpty()
    val count = detail?.backgroundTaskCount ?: summary?.backgroundTaskCount ?: tasks.size
    return if (active && count > 0) tasks else emptyList()
}
