package app.hapi.companion.feature.chat.stop

import app.hapi.data.api.ChatSessionApi
import app.hapi.protocol.wire.ScheduledStop
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.SyncEvent
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The two plan windows a limit stop can watch. */
enum class StopWindow(val wire: String) { FiveHour("5h"), Weekly("weekly") }

/** `used`: stop once at least X % are used; `remaining`: once only X % are left. */
enum class StopMode(val wire: String) { Used("used"), Remaining("remaining") }

/** Pure helpers of the stop dialog and chip (web `ScheduleStopDialog` / `ScheduledStopChip`). */
object ScheduledStops {
    /** A whole percentage from 1 to 99, or null (web `parseStopPercent`). */
    fun parsePercent(value: String): Int? {
        val trimmed = value.trim()
        if (trimmed.isEmpty() || trimmed.length > 2 || !trimmed.all { it in '0'..'9' }) return null
        val percent = trimmed.toInt()
        return if (percent in 1..99) percent else null
    }

    /** Whether a quota condition already holds for a usage (web `stopQuotaConditionMet`, mirrors the hub). */
    fun conditionMet(mode: StopMode, percent: Int, usedPercent: Double): Boolean =
        if (mode == StopMode.Used) usedPercent >= percent else 100 - usedPercent <= percent

    /**
     * The time a fixed-time stop is sent with: never in the past (a minute
     * picked a few seconds ago still counts, web `Math.max(at, now + 1000)`).
     */
    fun timeTriggerAt(at: Long, now: Long): Long = maxOf(at, now + 1_000L)

    fun windowOf(trigger: ScheduledStopTrigger): StopWindow =
        if (trigger.window == StopWindow.Weekly.wire) StopWindow.Weekly else StopWindow.FiveHour

    fun modeOf(trigger: ScheduledStopTrigger): StopMode =
        if (trigger.mode == StopMode.Used.wire) StopMode.Used else StopMode.Remaining

    /** The chip's reading: used (mode `used`) or left (mode `remaining`), rounded; null without one. */
    fun readingValue(stop: ScheduledStop): Long? {
        val used = stop.lastReading?.usedPercent ?: return null
        return if (modeOf(stop.trigger) == StopMode.Used) Math.round(used) else Math.round(100 - used)
    }
}

/**
 * The session's scheduled stop (SOF-107, web `useScheduledStop`). Loaded when
 * the chat opens; `scheduled-stop-changed` replaces it directly (also a new
 * reading, a cancel, or the stop firing → null).
 */
class ScheduledStopController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val scope: CoroutineScope,
) {
    private val mutableStop = MutableStateFlow<ScheduledStop?>(null)
    val stop: StateFlow<ScheduledStop?> = mutableStop.asStateFlow()

    private val mutableCancelling = MutableStateFlow(false)

    /** The chip's × is cancelling. */
    val cancelling: StateFlow<Boolean> = mutableCancelling.asStateFlow()

    @Volatile private var refreshJob: Job? = null

    fun refresh() {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            try {
                mutableStop.value = api.getScheduledStop(sessionId).scheduledStop
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // Keep what is known (older hub: stays null, no chip).
            }
        }
    }

    fun onSyncEvent(event: SyncEvent) {
        if (event !is SyncEvent.ScheduledStopChanged || event.sessionId != sessionId) return
        // An SSE value is newer than a GET still in flight.
        refreshJob?.cancel()
        mutableStop.value = event.scheduledStop
    }

    /** Arm (or replace) the stop. Throws the hub's error for the dialog. */
    suspend fun schedule(trigger: ScheduledStopTrigger) {
        val result = api.setScheduledStop(sessionId, trigger)
        refreshJob?.cancel()
        mutableStop.value = result.scheduledStop
    }

    /** Disarm the stop. Throws the hub's error. */
    suspend fun cancel() {
        mutableCancelling.value = true
        try {
            api.cancelScheduledStop(sessionId)
            refreshJob?.cancel()
            mutableStop.value = null
        } finally {
            mutableCancelling.value = false
        }
    }
}
