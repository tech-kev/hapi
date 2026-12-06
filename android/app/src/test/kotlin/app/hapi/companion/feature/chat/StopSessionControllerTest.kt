package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.ForceStopOutcome
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** SOF-60: the stop flow (web `useStopSession.test.tsx`). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class StopSessionControllerTest {

    private class Fixture(scope: TestScope, canKill: Boolean = true) {
        val calls = mutableListOf<String>()
        var abortError: Exception? = null
        var abortGate: CompletableDeferred<Unit>? = null
        var outcome: String = ForceStopOutcome.ABORTED
        var forceError: Exception? = null
        val controller = StopSessionController(
            scope = scope.backgroundScope,
            abort = {
                calls += "abort"
                abortGate?.await()
                abortError?.let { throw it }
            },
            forceStop = { kill ->
                calls += "force:$kill"
                forceError?.let { throw it }
                outcome
            },
            canKill = { canKill },
        )

        val phase: StopPhase? get() = controller.notice.value?.phase
    }

    @Test
    fun `notice is up at once and the hub's thinking decides it stopped`() = runTest {
        val fixture = Fixture(this)
        fixture.controller.onRunningChanged(true)

        fixture.controller.stop()
        assertEquals(StopPhase.Stopping, fixture.phase)
        runCurrent()
        assertEquals(listOf("abort"), fixture.calls)
        // The abort answered, but the agent still runs.
        assertEquals(StopPhase.Stopping, fixture.phase)

        fixture.controller.onRunningChanged(false)
        assertEquals(StopPhase.Stopped, fixture.phase)

        // "Gestoppt" lingers 2 s, then goes; no force-stop was needed.
        advanceTimeBy(2_001)
        assertNull(fixture.phase)
        assertEquals(listOf("abort"), fixture.calls)
    }

    @Test
    fun `still running after 5 s forces the stop`() = runTest {
        val fixture = Fixture(this)
        fixture.outcome = ForceStopOutcome.KILLED
        fixture.controller.onRunningChanged(true)

        fixture.controller.stop()
        runCurrent()
        advanceTimeBy(4_999)
        assertEquals(StopPhase.Stopping, fixture.phase)
        advanceTimeBy(2)
        runCurrent()

        assertEquals(listOf("abort", "force:true"), fixture.calls)
        assertEquals(StopPhase.Forced, fixture.phase)
    }

    @Test
    fun `an unreachable agent forces at once`() = runTest {
        for (code in listOf("rpc_target_missing", "engine_unresponsive")) {
            val fixture = Fixture(this, canKill = false)
            fixture.abortError = ApiError(503, code, """{"error":"x","code":"$code"}""")
            fixture.outcome = ForceStopOutcome.DETACHED
            fixture.controller.onRunningChanged(true)

            fixture.controller.stop()
            runCurrent()

            assertEquals(listOf("abort", "force:false"), fixture.calls, code)
            assertEquals(StopPhase.Detached, fixture.phase, code)
        }
    }

    @Test
    fun `session_inactive means it is already stopped`() = runTest {
        val fixture = Fixture(this)
        fixture.abortError = ApiError(409, "session_inactive", """{"error":"inactive","code":"session_inactive"}""")
        fixture.controller.onRunningChanged(true)

        fixture.controller.stop()
        runCurrent()

        assertEquals(StopPhase.Stopped, fixture.phase)
        assertEquals(listOf("abort"), fixture.calls)
    }

    @Test
    fun `force from the notice does not wait and outcomes map like the web`() = runTest {
        val expected = mapOf(
            ForceStopOutcome.ALREADY_IDLE to StopPhase.Stopped,
            ForceStopOutcome.ABORTED to StopPhase.Stopped,
            ForceStopOutcome.KILLED to StopPhase.Forced,
            ForceStopOutcome.DETACHED to StopPhase.Detached,
            "something-new" to StopPhase.Failed,
        )
        for ((outcome, phase) in expected) {
            val fixture = Fixture(this)
            fixture.abortGate = CompletableDeferred()
            fixture.outcome = outcome
            fixture.controller.onRunningChanged(true)
            fixture.controller.stop()
            runCurrent()

            fixture.controller.force()
            assertEquals(StopPhase.Forcing, fixture.phase)
            runCurrent()
            assertEquals(phase, fixture.phase, outcome)
            assertEquals(listOf("abort", "force:true"), fixture.calls)
            fixture.abortGate?.complete(Unit)
        }
    }

    @Test
    fun `a failed stop shows a short message and retry forces again`() = runTest {
        val fixture = Fixture(this)
        fixture.abortError = ApiError(503, "rpc_target_missing", """{"error":"x","code":"rpc_target_missing"}""")
        fixture.forceError = ApiError(500, null, "<html><body>Internal Server Error</body></html>")
        fixture.controller.onRunningChanged(true)

        fixture.controller.stop()
        runCurrent()

        val failed = fixture.controller.notice.value
        assertEquals(StopPhase.Failed, failed?.phase)
        assertEquals("HTTP 500", failed?.detail)

        // Dismissed, a failure stays visible: the user must be able to retry.
        fixture.controller.dismiss()
        assertEquals(StopPhase.Failed, fixture.phase)

        fixture.forceError = null
        fixture.outcome = ForceStopOutcome.ABORTED
        fixture.controller.force()
        runCurrent()
        // Pressed on the notice: the outcome shows again.
        assertEquals(StopPhase.Stopped, fixture.phase)
        assertEquals(listOf("abort", "force:true", "force:true"), fixture.calls)
    }

    @Test
    fun `a failed stop turns into stopped when the hub says so`() = runTest {
        val fixture = Fixture(this)
        fixture.abortError = ApiError(503, "rpc_target_missing")
        fixture.forceError = IllegalStateException("boom")
        fixture.controller.onRunningChanged(true)
        fixture.controller.stop()
        runCurrent()
        assertEquals(StopPhase.Failed, fixture.phase)

        fixture.controller.onRunningChanged(false)
        assertEquals(StopPhase.Stopped, fixture.phase)
    }

    @Test
    fun `stop while a stop runs does nothing and a new turn clears an old notice`() = runTest {
        val fixture = Fixture(this)
        fixture.controller.onRunningChanged(true)
        fixture.controller.stop()
        fixture.controller.stop()
        runCurrent()
        assertEquals(listOf("abort"), fixture.calls)

        fixture.controller.onRunningChanged(false)
        assertEquals(StopPhase.Stopped, fixture.phase)
        fixture.controller.onRunningChanged(true)
        assertNull(fixture.phase)
        // The 5 s timer of the finished stop never fires.
        advanceTimeBy(10_000)
        assertEquals(listOf("abort"), fixture.calls)
    }

    @Test
    fun `dismissing hides the notice while the stop keeps going`() = runTest {
        val fixture = Fixture(this)
        fixture.outcome = ForceStopOutcome.KILLED
        fixture.controller.onRunningChanged(true)
        fixture.controller.stop()
        runCurrent()
        fixture.controller.dismiss()
        assertNull(fixture.controller.notice.value)

        advanceTimeBy(5_001)
        runCurrent()
        assertTrue("force:true" in fixture.calls)
        assertNull(fixture.controller.notice.value)
    }
}
