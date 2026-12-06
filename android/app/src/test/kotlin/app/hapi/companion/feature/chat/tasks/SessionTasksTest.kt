package app.hapi.companion.feature.chat.tasks

import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.OptionalField
import app.hapi.protocol.wire.SessionTask
import app.hapi.protocol.wire.SessionTaskLimits
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Web `lib/sessionTasks.ts` + `SessionTaskForm` / `buildTaskUpdate` twins (SOF-107). */
class SessionTasksTest {
    private val zone: ZoneId = ZoneOffset.UTC
    private val now = LocalDateTime.of(2026, 12, 6, 12, 0).atZone(zone).toInstant().toEpochMilli()

    private fun validate(input: TaskFormInput) = SessionTasks.validateForm(input, now, zone)

    @Test
    fun `interval parsing accepts comma decimals and rejects junk`() {
        assertEquals(90 * 60_000L, SessionTasks.parseInterval("1,5", TaskIntervalUnit.Hours))
        assertEquals(2 * 24 * 60 * 60_000L, SessionTasks.parseInterval(" 2 ", TaskIntervalUnit.Days))
        assertEquals(0L, SessionTasks.parseInterval("0", TaskIntervalUnit.Minutes))
        assertNull(SessionTasks.parseInterval("", TaskIntervalUnit.Minutes))
        assertNull(SessionTasks.parseInterval("-1", TaskIntervalUnit.Minutes))
        assertNull(SessionTasks.parseInterval("abc", TaskIntervalUnit.Minutes))
    }

    @Test
    fun `interval limits differ per kind`() {
        assertFalse(SessionTasks.isValidInterval(TaskKind.Repeat, 59_999))
        assertTrue(SessionTasks.isValidInterval(TaskKind.Repeat, 60_000))
        assertTrue(SessionTasks.isValidInterval(TaskKind.Queue, 0))
        assertTrue(SessionTasks.isValidInterval(TaskKind.Queue, SessionTaskLimits.MAX_INTERVAL_MS))
        assertFalse(SessionTasks.isValidInterval(TaskKind.Queue, SessionTaskLimits.MAX_INTERVAL_MS + 1))
        assertFalse(SessionTasks.isValidInterval(TaskKind.Queue, null))
    }

    @Test
    fun `split interval picks the largest whole unit`() {
        assertEquals("2" to TaskIntervalUnit.Days, SessionTasks.splitInterval(2 * 86_400_000L))
        assertEquals("3" to TaskIntervalUnit.Hours, SessionTasks.splitInterval(3 * 3_600_000L))
        assertEquals("90" to TaskIntervalUnit.Minutes, SessionTasks.splitInterval(90 * 60_000L))
        assertEquals("0" to TaskIntervalUnit.Minutes, SessionTasks.splitInterval(0))
    }

    @Test
    fun `form errors come in the web's order`() {
        val repeat = TaskFormInput(kind = TaskKind.Repeat, creating = true, text = "", amount = "0", unit = TaskIntervalUnit.Minutes)
        assertEquals(TaskFormError.InvalidInterval, validate(repeat).second)
        assertEquals(TaskFormError.EmptyPrompt, validate(repeat.copy(amount = "5")).second)
        assertEquals(
            TaskFormError.InvalidGap,
            validate(TaskFormInput(kind = TaskKind.Queue, creating = true, items = listOf("a"), amount = "31", unit = TaskIntervalUnit.Days)).second,
        )
        assertEquals(
            TaskFormError.EmptyQueue,
            validate(TaskFormInput(kind = TaskKind.Queue, creating = true, items = listOf(" ", ""), amount = "0")).second,
        )
        val ok = repeat.copy(text = "ping", amount = "5")
        assertEquals(TaskFormError.InvalidMaxRuns, validate(ok.copy(maxRuns = "0")).second)
        assertEquals(TaskFormError.InvalidMaxRuns, validate(ok.copy(maxRuns = "10001")).second)
        assertEquals(3, validate(ok.copy(maxRuns = "3")).first?.maxRuns)
    }

    @Test
    fun `first run is optional, must be complete and within a year`() {
        val base = TaskFormInput(kind = TaskKind.Repeat, creating = true, text = "ping", amount = "1", unit = TaskIntervalUnit.Hours)
        assertNull(validate(base).first?.startAt)
        assertEquals(TaskFormError.InvalidFirstRun, validate(base.copy(firstRunDate = "2026-12-07")).second)
        assertEquals(TaskFormError.InvalidFirstRun, validate(base.copy(firstRunDate = "2026-12-05", firstRunTime = "12:00")).second)
        assertEquals(TaskFormError.InvalidFirstRun, validate(base.copy(firstRunDate = "2027-12-08", firstRunTime = "12:00")).second)
        val values = validate(base.copy(firstRunDate = "2026-12-07", firstRunTime = "08:30")).first
        assertEquals(LocalDateTime.of(2026, 12, 7, 8, 30).atZone(zone).toInstant().toEpochMilli(), values?.startAt)
        // Edit forms have no first run: whatever the fields hold is ignored.
        assertNull(validate(base.copy(creating = false, firstRunDate = "2020-01-01", firstRunTime = "00:00")).first?.startAt)
    }

    @Test
    fun `create requests follow the kind`() {
        val queue = validate(
            TaskFormInput(kind = TaskKind.Queue, creating = true, items = listOf("a", " ", "b"), amount = "10", unit = TaskIntervalUnit.Minutes),
        ).first!!
        val request = assertIs<CreateSessionTaskRequest.Queue>(SessionTasks.buildCreateRequest(queue))
        assertEquals(listOf("a", "b"), request.items)
        assertEquals(600_000L, request.intervalMs)

        val repeat = validate(
            TaskFormInput(kind = TaskKind.Repeat, creating = true, text = "ping", amount = "1", unit = TaskIntervalUnit.Hours, maxRuns = "4"),
        ).first!!
        val created = assertIs<CreateSessionTaskRequest.Repeat>(SessionTasks.buildCreateRequest(repeat))
        assertEquals(4, created.maxRuns)
        assertNull(created.startAt)
    }

    @Test
    fun `updates carry only what changed`() {
        val repeat = task("t1", maxRuns = 5)
        val same = TaskFormValues(TaskKind.Repeat, "ping", emptyList(), repeat.intervalMs, null, 5)
        assertNull(SessionTasks.buildUpdate(repeat, same))
        val cleared = SessionTasks.buildUpdate(repeat, same.copy(maxRuns = null))!!
        assertEquals(OptionalField.Present(null), cleared.maxRuns)
        assertNull(cleared.text)
        val retext = SessionTasks.buildUpdate(repeat, same.copy(text = "pong", intervalMs = 60_000))!!
        assertEquals("pong", retext.text)
        assertEquals(60_000L, retext.intervalMs)

        // Queue: a sent, b waiting, c and d not sent yet.
        val queue = task("q1", kind = SessionTask.KIND_QUEUE, items = listOf("a", "b", "c", "d"), intervalMs = 0, runCount = 1, pending = true)
        val unchanged = TaskFormValues(TaskKind.Queue, "", listOf("c", "d"), 0, null, null)
        assertNull(SessionTasks.buildUpdate(queue, unchanged))
        assertEquals(listOf("d", "c"), SessionTasks.buildUpdate(queue, unchanged.copy(items = listOf("d", "c")))?.items)
    }

    @Test
    fun `next prompt and status follow the web`() {
        val queue = task("q1", kind = SessionTask.KIND_QUEUE, items = listOf("a", "b", "c"), runCount = 1, pending = false)
        assertEquals("b", SessionTasks.nextPromptText(queue))
        assertEquals("c", SessionTasks.nextPromptText(queue.copy(pending = true)))
        assertNull(SessionTasks.nextPromptText(queue.copy(runCount = 3)))

        val t = task("t1", nextRunAt = 20_000)
        assertEquals(TaskStatus.Paused, SessionTasks.status(t.copy(paused = true, lastError = "send_failed"), 0, false))
        assertEquals(TaskStatus.QuotaExhausted(99), SessionTasks.status(t.copy(lastError = "quota_exhausted", heldUntil = 99), 0, false))
        assertTrue(SessionTasks.status(t.copy(lastError = "machine_offline"), 0, false).warning)
        assertEquals(TaskStatus.Pending, SessionTasks.status(t.copy(pending = true), 0, false))
        assertEquals(TaskStatus.AfterTurn, SessionTasks.status(t.copy(nextRunAt = null), 0, false))
        assertEquals(TaskStatus.Due(sessionBusy = true), SessionTasks.status(t, 20_000, true))
        assertEquals(TaskStatus.Next(20_000), SessionTasks.status(t, 10_000, false))
    }

    @Test
    fun `the draft is consumed only when it became part of the task`() {
        val repeat = TaskFormValues(TaskKind.Repeat, " ping ", emptyList(), 60_000, null, null)
        assertTrue(SessionTasks.usedDraft("ping", repeat))
        assertFalse(SessionTasks.usedDraft("pong", repeat))
        assertFalse(SessionTasks.usedDraft("  ", repeat))
        val queue = TaskFormValues(TaskKind.Queue, "", listOf("a", "ping"), 0, null, null)
        assertTrue(SessionTasks.usedDraft("ping", queue))
    }

    @Test
    fun `relative time steps match formatFutureRelativeTime`() {
        assertEquals(RelativeTime.Soon, RelativeTime.of(1_000, 1_000))
        assertEquals(RelativeTime.LessThanMinute, RelativeTime.of(30_000, 0))
        assertEquals(RelativeTime.Minutes(2), RelativeTime.of(61_000, 0))
        assertEquals(RelativeTime.Hours(2), RelativeTime.of(61 * 60_000L, 0))
        assertEquals(RelativeTime.Days(2), RelativeTime.of(25 * 3_600_000L, 0))
        assertEquals(RelativeTime.Absolute, RelativeTime.of(7 * 86_400_000L, 0))
    }
}
