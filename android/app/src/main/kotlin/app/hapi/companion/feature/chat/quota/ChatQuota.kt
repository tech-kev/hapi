package app.hapi.companion.feature.chat.quota

import app.hapi.data.api.ChatSessionApi
import app.hapi.protocol.wire.AgentQuotaAccount
import app.hapi.protocol.wire.AgentQuotaBucket
import app.hapi.protocol.wire.AgentQuotasResponse
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Pure quota helpers for the chat (web `AgentQuotaStatus.tsx` twins): which
 * account and windows the status line shows, the compact countdown, and the
 * 5h reset the schedule picker offers ("Nach Reset des Session-Limits").
 */
object ChatQuota {
    /** The two account-wide windows the chat shows, in this order. */
    val WINDOWS: List<String> = listOf("5h", "weekly")

    /** Web `WINDOW_SHORT_LABELS`: `5h` → `5h`, `weekly` → `7d`. */
    fun shortLabel(window: String?): String = when (window) {
        "weekly" -> "7d"
        null -> ""
        else -> window
    }

    /**
     * Web `selectQuotaAccount`: the flavor's account when it has usable
     * windows — a successful probe, or a failed one the hub filled with the
     * last known windows (SOF-95, `stale`).
     */
    fun selectAccount(response: AgentQuotasResponse?, flavor: String?): AgentQuotaAccount? {
        if (response == null || flavor == null) return null
        val account = response.accounts.firstOrNull { it.agent == flavor } ?: return null
        if (account.status == "ok" || (account.status == "error" && account.buckets.isNotEmpty())) return account
        return null
    }

    /** Web `selectComposerQuotaBuckets`: the account-wide 5h and weekly windows, in that order. */
    fun composerBuckets(response: AgentQuotasResponse?, flavor: String?): List<AgentQuotaBucket> {
        val account = selectAccount(response, flavor) ?: return emptyList()
        return WINDOWS.mapNotNull { window ->
            account.buckets.firstOrNull { it.group == null && it.window == window }
        }
    }

    /**
     * Web `selectLimitResetAt`: when the plan accepts prompts again (epoch
     * ms) — the 5h reset, or the weekly reset when the weekly window is full
     * (SOF-119; the 5h window then often has no reset at all). Null when
     * unknown.
     */
    fun limitResetAt(
        response: AgentQuotasResponse?,
        flavor: String?,
        now: Long = System.currentTimeMillis(),
    ): Long? {
        val buckets = composerBuckets(response, flavor)
        val fiveHour = buckets.firstOrNull { it.window == "5h" }
        val weekly = buckets.firstOrNull { it.window == "weekly" }
        val fiveHourAhead = fiveHour?.resetsAt?.takeIf { it > now }
        val weeklyReset = weekly?.takeIf { it.usedPercent >= 100 }?.resetsAt?.takeIf { it > now }
        if (weeklyReset != null) return maxOf(weeklyReset, fiveHourAhead ?: 0L)
        return fiveHour?.resetsAt
    }

    /**
     * Web `durationParts`: the two most significant units (days+hours,
     * hours+minutes, or minutes), minutes rounded up, at least one minute;
     * a zero second unit is dropped.
     */
    internal fun durationParts(ms: Long): List<Pair<Char, Long>> {
        val totalMinutes = maxOf(1L, (ms + MINUTE_MS - 1) / MINUTE_MS)
        val days = totalMinutes / (24 * 60)
        val hours = (totalMinutes % (24 * 60)) / 60
        val minutes = totalMinutes % 60
        val parts = when {
            days > 0 -> listOf('d' to days, 'h' to hours)
            hours > 0 -> listOf('h' to hours, 'm' to minutes)
            else -> listOf('m' to minutes)
        }
        return parts.filterIndexed { index, part -> index == 0 || part.second > 0 }
    }

    /** Web `formatCompactCountdown`: `2d14h`, `2h13m`, `35m`. */
    fun formatCompactCountdown(ms: Long): String =
        durationParts(ms).joinToString("") { (unit, value) -> "$value$unit" }

    /**
     * One status-line segment, e.g. `5h 42% (2h13m)`; the countdown only
     * while the reset lies ahead (web `AgentQuotaStatus` parts).
     */
    fun segment(bucket: AgentQuotaBucket, now: Long): String {
        val head = "${shortLabel(bucket.window)} ${Math.round(bucket.usedPercent)}%"
        val resetsAt = bucket.resetsAt
        return if (resetsAt != null && resetsAt > now) "$head (${formatCompactCountdown(resetsAt - now)})" else head
    }

    /** Web `quotaToneClass` bands on the smallest remaining share. */
    fun tone(buckets: List<AgentQuotaBucket>): QuotaTone {
        val minRemaining = buckets.minOfOrNull { it.remainingPercent } ?: return QuotaTone.Normal
        return when {
            minRemaining <= 5 -> QuotaTone.Critical
            minRemaining <= 20 -> QuotaTone.Elevated
            else -> QuotaTone.Normal
        }
    }

    private const val MINUTE_MS = 60_000L
}

enum class QuotaTone { Normal, Elevated, Critical }

/**
 * What the chat knows about the plan quota of the session's machine:
 * [response] is the last successful answer (kept when a refetch fails, so
 * the schedule picker keeps the reset time, web `QuotaResetProbe`);
 * [lastFetchFailed] hides the numbers in the status line, like the web
 * hides them on `query.isError`.
 */
data class ChatQuotaState(
    val response: AgentQuotasResponse? = null,
    val lastFetchFailed: Boolean = false,
)

/**
 * Polls `GET /api/machines/:id/agent-quotas` every [intervalMs] while
 * started (web `refetchInterval: 120_000`). A machine change refetches at
 * once and drops the previous machine's numbers; a failed refetch keeps the
 * last value and only sets [ChatQuotaState.lastFetchFailed].
 */
class ChatQuotaPoller(
    private val api: ChatSessionApi,
    private val scope: CoroutineScope,
    private val intervalMs: Long = DEFAULT_INTERVAL_MS,
) {
    private val mutableState = MutableStateFlow(ChatQuotaState())
    val state: StateFlow<ChatQuotaState> = mutableState.asStateFlow()

    @Volatile private var job: Job? = null
    @Volatile private var machineId: String? = null

    /** (Re)start polling for [machineId]; null stops it. Idempotent per machine. */
    fun watch(machineId: String?) {
        if (machineId == this.machineId && (machineId == null || job?.isActive == true)) return
        job?.cancel()
        job = null
        if (machineId != this.machineId) mutableState.value = ChatQuotaState()
        this.machineId = machineId
        if (machineId == null) return
        job = scope.launch {
            while (isActive) {
                fetch(machineId)
                delay(intervalMs)
            }
        }
    }

    /** Stops polling; the last value stays for the next [watch] of the same machine. */
    fun stop() {
        job?.cancel()
        job = null
    }

    private suspend fun fetch(machineId: String) {
        try {
            val response = api.getMachineAgentQuotas(machineId)
            if (this.machineId == machineId) mutableState.value = ChatQuotaState(response, lastFetchFailed = false)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: Exception) {
            if (this.machineId == machineId) mutableState.value = mutableState.value.copy(lastFetchFailed = true)
        }
    }

    companion object {
        const val DEFAULT_INTERVAL_MS: Long = 120_000
    }
}
