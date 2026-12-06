@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.chat.tasks

import app.hapi.companion.feature.chat.stop.ScheduledStopController
import app.hapi.companion.feature.chat.stop.ScheduledStops
import app.hapi.companion.feature.chat.stop.StopMode
import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.ScheduledStop
import app.hapi.protocol.wire.ScheduledStopReading
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.SessionTaskRun
import app.hapi.protocol.wire.SyncEvent
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest

/** SOF-107 controllers: tasks (web `useSessionTasks` + bar actions) and the scheduled stop (`useScheduledStop`). */
class SessionAutomationControllersTest {

    private fun TestScope.childScope() = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))

    // ---------------------------------------------------------------- tasks --

    @Test
    fun `refresh loads the list and a 404 hides the task ui for good`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        api.tasks = Result.success(listOf(task("t1")))
        controller.refresh()
        advanceUntilIdle()
        assertEquals(listOf("t1"), controller.state.value.tasks.map { it.id })

        api.tasks = Result.failure(ApiError(404, body = """{"error":"Not found"}"""))
        controller.refresh()
        advanceUntilIdle()
        assertTrue(controller.state.value.unsupported)
        assertTrue(controller.state.value.tasks.isEmpty())

        api.calls.clear()
        controller.refresh()
        advanceUntilIdle()
        assertTrue(api.calls.isEmpty(), "no refetch once unsupported")
    }

    @Test
    fun `a transient failure keeps the last list`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        api.tasks = Result.success(listOf(task("t1")))
        controller.refresh()
        advanceUntilIdle()
        api.tasks = Result.failure(IOException("offline"))
        controller.refresh()
        advanceUntilIdle()
        assertEquals(listOf("t1"), controller.state.value.tasks.map { it.id })
        assertFalse(controller.state.value.unsupported)
    }

    @Test
    fun `sse refetches only for this session, history too while open`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        controller.onSyncEvent(SyncEvent.SessionTasksChanged(sessionId = "other"))
        controller.onSyncEvent(SyncEvent.ScheduledMatured(sessionId = "s1"))
        advanceUntilIdle()
        assertTrue(api.calls.isEmpty())

        controller.onSyncEvent(SyncEvent.SessionTasksChanged(sessionId = "s1"))
        advanceUntilIdle()
        assertEquals(listOf("list"), api.calls)

        api.runs = Result.success(listOf(SessionTaskRun(id = 1, outcome = "sent", recordedAt = 5)))
        controller.openHistory()
        assertTrue(controller.history.value!!.loading)
        advanceUntilIdle()
        assertEquals(1, controller.history.value!!.runs.size)

        api.calls.clear()
        controller.onSyncEvent(SyncEvent.SessionTasksChanged(sessionId = "s1"))
        advanceUntilIdle()
        assertEquals(listOf("list", "history:50"), api.calls)

        controller.closeHistory()
        assertNull(controller.history.value)
    }

    @Test
    fun `history failure is shown, not thrown`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        api.runs = Result.failure(IOException("boom"))
        controller.openHistory()
        advanceUntilIdle()
        val history = controller.history.value!!
        assertFalse(history.loading)
        assertTrue(history.failed)
    }

    @Test
    fun `pause that could not withdraw the prompt says so`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        val t = task("t1")
        api.updateResult = Result.success(t.copy(paused = true, pending = true))
        controller.setPaused(t, true)
        assertTrue("t1" in controller.state.value.busyTaskIds)
        advanceUntilIdle()
        assertEquals(TaskNotice.PauseNotWithdrawn, controller.state.value.notice)
        assertTrue(controller.state.value.busyTaskIds.isEmpty())
        assertEquals(true, api.updates.single().second.paused)
        assertTrue("list" in api.calls, "actions refetch the list")

        // Resuming never reports a waiting prompt.
        api.updateResult = Result.success(t.copy(pending = true))
        controller.setPaused(t, false)
        advanceUntilIdle()
        assertNull(controller.state.value.notice)
    }

    @Test
    fun `delete reports what became of the waiting prompt`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        api.deletePrompt = "taken"
        controller.delete(task("t1"))
        advanceUntilIdle()
        assertEquals(TaskNotice.DeletedTaken, controller.state.value.notice)
        api.deletePrompt = "unconfirmed"
        controller.delete(task("t1"))
        advanceUntilIdle()
        assertEquals(TaskNotice.DeletedUnconfirmed, controller.state.value.notice)
        api.deletePrompt = "cancelled"
        controller.delete(task("t1"))
        advanceUntilIdle()
        assertNull(controller.state.value.notice)
    }

    @Test
    fun `a failed action shows the hub's error line`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        api.actionError = ApiError(409, code = "prompt_pending", body = """{"error":"A prompt is still waiting","code":"prompt_pending"}""")
        controller.runNow(task("t1"))
        advanceUntilIdle()
        val notice = assertIs<TaskNotice.ActionFailed>(controller.state.value.notice)
        assertEquals("A prompt is still waiting", notice.message)
        controller.dismissNotice()
        assertNull(controller.state.value.notice)
    }

    @Test
    fun `create and update throw for the form and refetch on success`() = runTest {
        val api = AutomationApi()
        val controller = SessionTasksController("s1", api, childScope())
        controller.create(CreateSessionTaskRequest.Queue(listOf("a"), 0))
        controller.update("t1", null)
        advanceUntilIdle()
        assertEquals(1, api.created.size)
        assertTrue(api.updates.isEmpty(), "a form without changes sends nothing")
        assertEquals(listOf("create", "list"), api.calls.distinct())

        api.actionError = ApiError(409, code = "too_many_tasks")
        assertFailsWith<ApiError> { controller.create(CreateSessionTaskRequest.Queue(listOf("a"), 0)) }
    }

    // --------------------------------------------------------- scheduled stop --

    private fun quotaStop(used: Double?) = ScheduledStop(
        sessionId = "s1",
        trigger = ScheduledStopTrigger.quota("5h", "remaining", 40),
        lastReading = used?.let { ScheduledStopReading(usedPercent = it, at = 1) },
    )

    @Test
    fun `stop loads, follows sse and ignores other sessions`() = runTest {
        val api = AutomationApi()
        val controller = ScheduledStopController("s1", api, childScope())
        api.stop = Result.success(quotaStop(10.0))
        controller.refresh()
        advanceUntilIdle()
        assertEquals(10.0, controller.stop.value?.lastReading?.usedPercent)

        controller.onSyncEvent(SyncEvent.ScheduledStopChanged(sessionId = "other", scheduledStop = null))
        assertEquals(10.0, controller.stop.value?.lastReading?.usedPercent)
        controller.onSyncEvent(SyncEvent.ScheduledStopChanged(sessionId = "s1", scheduledStop = quotaStop(55.0)))
        assertEquals(55.0, controller.stop.value?.lastReading?.usedPercent)
        // Fired or cancelled elsewhere.
        controller.onSyncEvent(SyncEvent.ScheduledStopChanged(sessionId = "s1", scheduledStop = null))
        assertNull(controller.stop.value)
    }

    @Test
    fun `an sse value beats a get still in flight`() = runTest {
        val api = AutomationApi()
        val controller = ScheduledStopController("s1", api, childScope())
        api.stop = Result.success(quotaStop(10.0))
        controller.refresh()
        controller.onSyncEvent(SyncEvent.ScheduledStopChanged(sessionId = "s1", scheduledStop = null))
        advanceUntilIdle()
        assertNull(controller.stop.value)
    }

    @Test
    fun `schedule and cancel update the state, failures throw`() = runTest {
        val api = AutomationApi()
        val controller = ScheduledStopController("s1", api, childScope())
        controller.schedule(ScheduledStopTrigger.time(5_000))
        assertEquals(5_000L, controller.stop.value?.trigger?.at)
        controller.cancel()
        assertNull(controller.stop.value)
        assertFalse(controller.cancelling.value)

        controller.schedule(ScheduledStopTrigger.time(6_000))
        api.cancelStopError = IOException("offline")
        assertFailsWith<IOException> { controller.cancel() }
        assertEquals(6_000L, controller.stop.value?.trigger?.at, "a failed cancel keeps the stop")
        assertFalse(controller.cancelling.value)

        api.setStopError = ApiError(409, code = "Session is inactive")
        assertFailsWith<ApiError> { controller.schedule(ScheduledStopTrigger.time(7_000)) }
        assertEquals(6_000L, controller.stop.value?.trigger?.at)
    }

    @Test
    fun `stop helpers mirror the web dialog`() {
        assertEquals(40, ScheduledStops.parsePercent(" 40 "))
        assertEquals(1, ScheduledStops.parsePercent("1"))
        assertNull(ScheduledStops.parsePercent("0"))
        assertNull(ScheduledStops.parsePercent("100"))
        assertNull(ScheduledStops.parsePercent("4.5"))
        assertNull(ScheduledStops.parsePercent(""))

        assertTrue(ScheduledStops.conditionMet(StopMode.Used, 80, 80.0))
        assertFalse(ScheduledStops.conditionMet(StopMode.Used, 80, 79.9))
        assertTrue(ScheduledStops.conditionMet(StopMode.Remaining, 40, 60.0))
        assertFalse(ScheduledStops.conditionMet(StopMode.Remaining, 40, 59.0))

        assertEquals(10_000L, ScheduledStops.timeTriggerAt(10_000, 5_000))
        assertEquals(6_000L, ScheduledStops.timeTriggerAt(4_000, 5_000))

        assertEquals(34L, ScheduledStops.readingValue(quotaStop(66.2)))
        assertNull(ScheduledStops.readingValue(quotaStop(null)))
        val used = ScheduledStop(trigger = ScheduledStopTrigger.quota("weekly", "used", 90), lastReading = ScheduledStopReading(71.6))
        assertEquals(72L, ScheduledStops.readingValue(used))
    }
}
