package app.hapi.protocol.wire

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull

/** SOF-107 wire shapes: session tasks (SOF-65) and the scheduled stop (SOF-103). */
class SessionTasksWireTest {

    @Test
    fun `decodes a session task with nullable fields`() {
        val task = HapiJson.decodeFromString<SessionTaskResponse>(
            """
            {"task":{"id":"t1","sessionId":"s1","kind":"queue","paused":false,
             "items":[{"text":"a"},{"text":"b"},{"text":"c"}],"intervalMs":0,"maxRuns":null,
             "runCount":1,"totalRuns":3,"nextRunAt":null,"pending":true,"startAt":1000,
             "lastRunAt":2000,"heldUntil":null,"lastError":"machine_offline","createdAt":1,"updatedAt":2}}
            """.trimIndent(),
        ).task
        assertFalse(task.isRepeat)
        assertEquals(3, task.totalRuns)
        assertNull(task.nextRunAt)
        assertEquals("machine_offline", task.lastError)
        // Sent: a; waiting: b; not sent yet: c.
        assertEquals(listOf("c"), task.unsentItems)
    }

    @Test
    fun `decodes run history and the delete outcome`() {
        val runs = HapiJson.decodeFromString<SessionTaskRunListResponse>(
            """{"runs":[{"id":7,"sessionId":"s1","taskId":"t1","taskKind":"repeat","runNumber":null,
               "outcome":"skipped","scheduledFor":5,"recordedAt":6,"takenAt":null,"detail":"session_busy","preview":null}]}""",
        ).runs
        assertEquals("skipped", runs.single().outcome)
        assertEquals("session_busy", runs.single().detail)
        assertEquals("taken", HapiJson.decodeFromString<SessionTaskDeleteResponse>("""{"ok":true,"prompt":"taken"}""").prompt)
    }

    @Test
    fun `create requests are strict objects without absent optionals`() {
        val repeat = CreateSessionTaskRequest.Repeat(text = "ping", intervalMs = 60_000).toJson()
        assertEquals("""{"kind":"repeat","text":"ping","intervalMs":60000}""", repeat.toString())
        val limited = CreateSessionTaskRequest.Repeat(text = "ping", intervalMs = 60_000, startAt = 99, maxRuns = 3).toJson()
        assertEquals("""{"kind":"repeat","text":"ping","intervalMs":60000,"startAt":99,"maxRuns":3}""", limited.toString())
        val queue = CreateSessionTaskRequest.Queue(items = listOf("a", "b"), intervalMs = 0).toJson()
        assertEquals("""{"kind":"queue","items":[{"text":"a"},{"text":"b"}],"intervalMs":0}""", queue.toString())
    }

    @Test
    fun `update sends maxRuns null explicitly to remove the limit`() {
        val clear = UpdateSessionTaskRequest(maxRuns = OptionalField.Present(null)).toJson()
        assertEquals(JsonNull, clear["maxRuns"])
        assertEquals("""{"paused":true}""", UpdateSessionTaskRequest(paused = true).toJson().toString())
        assertTrue(UpdateSessionTaskRequest().isEmpty)
        assertFalse(UpdateSessionTaskRequest(maxRuns = OptionalField.Present(null)).isEmpty)
    }

    @Test
    fun `start time check mirrors the shared helper`() {
        val now = 10_000_000_000L
        assertNull(SessionTaskLimits.checkStartAt(now - 59_000, now))
        assertEquals(SessionTaskLimits.StartAtIssue.Past, SessionTaskLimits.checkStartAt(now - 61_000, now))
        assertEquals(
            SessionTaskLimits.StartAtIssue.TooFar,
            SessionTaskLimits.checkStartAt(now + SessionTaskLimits.MAX_START_OFFSET_MS + 1, now),
        )
    }

    @Test
    fun `scheduled stop triggers encode without nulls`() {
        assertEquals(
            """{"trigger":{"type":"time","at":123}}""",
            HapiJson.encodeToString(SetScheduledStopRequest.serializer(), SetScheduledStopRequest(ScheduledStopTrigger.time(123))),
        )
        assertEquals(
            """{"trigger":{"type":"quota","window":"5h","mode":"remaining","percent":40}}""",
            HapiJson.encodeToString(
                SetScheduledStopRequest.serializer(),
                SetScheduledStopRequest(ScheduledStopTrigger.quota("5h", "remaining", 40)),
            ),
        )
    }

    @Test
    fun `decodes the new session events`() {
        val tasks = assertIs<SyncEvent.SessionTasksChanged>(
            SyncEvents.parse("""{"type":"session-tasks-changed","namespace":"default","sessionId":"s1"}"""),
        )
        assertEquals("s1", tasks.sessionId)

        val armed = assertIs<SyncEvent.ScheduledStopChanged>(
            SyncEvents.parse(
                """{"type":"scheduled-stop-changed","sessionId":"s1","scheduledStop":{"sessionId":"s1",
                   "trigger":{"type":"quota","window":"weekly","mode":"used","percent":80},"createdAt":5,
                   "lastReading":{"usedPercent":61.5,"at":9}}}""",
            ),
        )
        assertEquals("weekly", armed.scheduledStop?.trigger?.window)
        assertEquals(61.5, armed.scheduledStop?.lastReading?.usedPercent)

        val fired = assertIs<SyncEvent.ScheduledStopChanged>(
            SyncEvents.parse("""{"type":"scheduled-stop-changed","sessionId":"s1","scheduledStop":null}"""),
        )
        assertNull(fired.scheduledStop)
    }
}
