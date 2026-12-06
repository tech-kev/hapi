package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.ForceStopOutcome
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Wie weit ein Stopp ist (SOF-60, web `useStopSession.ts`).
 *
 * - [Stopping]: der Abbruch ist raus, der Agent läuft noch.
 * - [Forcing]: der Hub beendet den Prozess der Session.
 * - [Stopped]: der Agent hat gestoppt.
 * - [Forced]: der Hub hat den Prozess beendet; die Session ist offline bis zur nächsten Nachricht.
 * - [Detached]: der Hub konnte die Session nur bei sich als gestoppt markieren.
 * - [Failed]: der Hub konnte die Session nicht stoppen.
 */
enum class StopPhase { Stopping, Forcing, Stopped, Forced, Detached, Failed }

/** Der Hinweis zu einem Stopp; [detail] ist bei [StopPhase.Failed] die kurze Fehlermeldung. */
data class StopNoticeUi(val phase: StopPhase, val detail: String? = null)

/**
 * Stoppt die Session und sagt in einem Hinweis, was daraus wird (SOF-60,
 * Gegenstück zu web `useStopSession.ts` / `StopNotice.tsx`).
 *
 * Der Hinweis steht, sobald Stopp gedrückt ist. Gestoppt ist die Session,
 * wenn der Hub ihren Turn als beendet meldet ([onRunningChanged] mit
 * `thinking`), egal was aus der Abbruch-Anfrage wurde. Scheitert der Abbruch
 * (kein CLI-Socket, keine Antwort binnen 8 s: 503 `rpc_target_missing` /
 * `engine_unresponsive`), läuft der Agent nach [forceAfterMs] noch oder
 * drückt der Nutzer „Stopp erzwingen“, wird die Session per `force-stop`
 * gestoppt. Dessen Antwort beendet den Stopp, so oder so.
 */
internal class StopSessionController(
    private val scope: CoroutineScope,
    /** `POST /abort`. */
    private val abort: suspend () -> Unit,
    /** `POST /force-stop {kill}` → `outcome`. */
    private val forceStop: suspend (kill: Boolean) -> String,
    /** Der Prozess darf beendet werden: die nächste Nachricht kann die Session fortsetzen. */
    private val canKill: () -> Boolean,
    /** Der Hub hat den Abbruch angenommen. */
    private val onAborted: () -> Unit = {},
    private val forceAfterMs: Long = STOP_FORCE_AFTER_MS,
) {
    private val lock = Any()
    private val mutableNotice = MutableStateFlow<StopNoticeUi?>(null)

    /** Der Hinweis, oder null. Weggeklickt bleibt er weg, außer der Stopp scheitert. */
    val notice: StateFlow<StopNoticeUi?> = mutableNotice.asStateFlow()

    private var phase: StopPhase? = null
    private var detail: String? = null
    private var attempt = 0
    private var forcing = false
    private var dismissed = false
    private var running = false
    private var timer: Job? = null
    private var linger: Job? = null

    /** Ein Stopp läuft gerade: Stopp tut dann nichts. */
    val busy: Boolean get() = synchronized(lock) { phase == StopPhase.Stopping || phase == StopPhase.Forcing }

    /** Startet einen Stopp. Der Hinweis steht sofort, bevor der Hub gefragt wird. */
    fun stop() {
        synchronized(lock) {
            if (phase == StopPhase.Stopping || phase == StopPhase.Forcing) return
            val current = ++attempt
            forcing = false
            dismissed = false
            publish(StopPhase.Stopping)
            timer = scope.launch {
                delay(forceAfterMs)
                beginForce(current)
            }
            scope.launch { runAbort(current) }
            // Läuft schon nichts mehr, ist nichts zu stoppen.
            if (!running) publish(StopPhase.Stopped)
        }
    }

    private suspend fun runAbort(current: Int) {
        try {
            abort()
            val accepted = synchronized(lock) { current == attempt }
            if (accepted) onAborted()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            synchronized(lock) {
                if (current != attempt || phase != StopPhase.Stopping) return
                if (error is ApiError && error.code == SESSION_INACTIVE) {
                    publish(StopPhase.Stopped)
                    return
                }
            }
            // Niemand hat den Abbruch angenommen (kein CLI-Socket, oder einer, der nicht
            // antwortet): auf das Beenden des Prozesses muss man nicht 5 Sekunden warten.
            beginForce(current)
        }
    }

    /** Beendet den Prozess jetzt: aus dem Hinweis, solange der Agent läuft, oder erneut, nachdem es scheiterte. */
    fun force() {
        synchronized(lock) {
            val now = phase ?: return
            if (now == StopPhase.Forcing) return
            // Gedrückt im Hinweis: der Nutzer will sehen, wie der Stopp ausgeht.
            dismissed = false
            beginForce(attempt)
        }
    }

    private fun beginForce(current: Int) {
        synchronized(lock) {
            if (current != attempt || forcing) return
            // Schon gestoppt (der Hub meldete den Turn beendet): nichts mehr zu erzwingen.
            if (phase == StopPhase.Stopped || phase == StopPhase.Forced || phase == StopPhase.Detached) return
            forcing = true
            timer?.cancel()
            publish(StopPhase.Forcing)
            val kill = canKill()
            scope.launch {
                val (next, failure) = try {
                    phaseOf(forceStop(kill)) to null
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (error: Exception) {
                    StopPhase.Failed to shortErrorMessage(error)
                }
                synchronized(lock) {
                    if (current != attempt) return@launch
                    forcing = false
                    publish(next, failure)
                }
            }
        }
    }

    /** Was der Hub über die Session sagt (`thinking`), bestimmt den Hinweis. */
    fun onRunningChanged(nowRunning: Boolean) {
        synchronized(lock) {
            val wasRunning = running
            running = nowRunning
            when (phase) {
                StopPhase.Stopping -> if (!nowRunning) publish(StopPhase.Stopped)
                // Sie hat doch noch gestoppt.
                StopPhase.Failed -> if (!nowRunning) publish(StopPhase.Stopped)
                StopPhase.Stopped, StopPhase.Forced -> {
                    // Ein Hinweis zu einer gestoppten Session ist Geschichte, sobald der Agent wieder arbeitet.
                    if (!wasRunning && nowRunning) publish(null)
                }
                // Der gestoppte Turn, der mit der Antwort seiner Maschine zurückkommt, ist kein neuer:
                // der Hinweis bleibt seine Zeit stehen.
                StopPhase.Detached, StopPhase.Forcing, null -> Unit
            }
        }
    }

    /** Schließt den Hinweis; der Stopp selbst läuft weiter. */
    fun dismiss() {
        synchronized(lock) {
            dismissed = true
            refreshNotice()
        }
    }

    /** Die Ansicht der Session ist weg: der Stopp läuft im Hub weiter, sein Ergebnis ist der Zustand der Session. */
    fun reset() {
        synchronized(lock) {
            attempt += 1
            forcing = false
            timer?.cancel()
            linger?.cancel()
            phase = null
            detail = null
            refreshNotice()
        }
    }

    private fun publish(next: StopPhase?, failure: String? = null) {
        phase = next
        detail = failure
        if (next != StopPhase.Stopping) timer?.cancel()
        linger?.cancel()
        lingerMsOf(next)?.let { ms ->
            val shown = next
            val current = attempt
            linger = scope.launch {
                delay(ms)
                synchronized(lock) {
                    if (current == attempt && phase == shown) {
                        phase = null
                        detail = null
                        refreshNotice()
                    }
                }
            }
        }
        refreshNotice()
    }

    private fun refreshNotice() {
        val now = phase
        mutableNotice.value = when {
            now == null -> null
            // Ein gescheiterter Stopp wird auch nach Wegklicken gemeldet: erneut versuchen soll gehen.
            dismissed && now != StopPhase.Failed -> null
            else -> StopNoticeUi(now, detail)
        }
    }

    companion object {
        /** So lange bekommt der Agent nach „Stopp“, bevor die Session zum Stoppen gezwungen wird. */
        const val STOP_FORCE_AFTER_MS: Long = 5_000

        private const val SESSION_INACTIVE = "session_inactive"

        /** Wie lange ein Hinweis, der nichts mehr vom Nutzer will, stehen bleibt (web `LINGER_MS`). */
        fun lingerMsOf(phase: StopPhase?): Long? = when (phase) {
            StopPhase.Stopped -> 2_000
            StopPhase.Forced, StopPhase.Detached -> 8_000
            else -> null
        }

        fun phaseOf(outcome: String): StopPhase = when (outcome) {
            ForceStopOutcome.ALREADY_IDLE, ForceStopOutcome.ABORTED -> StopPhase.Stopped
            ForceStopOutcome.KILLED -> StopPhase.Forced
            ForceStopOutcome.DETACHED -> StopPhase.Detached
            else -> StopPhase.Failed
        }
    }
}
