package app.hapi.companion.feature.chat

import app.hapi.data.sse.EngineEvent
import app.hapi.protocol.wire.AssistantStreamSnapshot
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SyncEvent
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** SOF-58: the live block's clear rules (`sse.md`, web `assistant-stream-store.ts`). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AssistantStreamTrackerTest {

    private class Fixture(scope: TestScope) {
        /** Stands in for the transcript's tail revision. */
        val revision = MutableStateFlow(0L)
        val tracker = AssistantStreamTracker(
            sessionId = "s1",
            scope = scope.backgroundScope,
            revision = { revision.value },
            awaitRevisionAfter = { since -> revision.first { it != since } },
        )

        fun sync(event: SyncEvent) = tracker.onEngineEvent(EngineEvent.Sync(event))
        fun stream(snapshot: AssistantStreamSnapshot?, sessionId: String = "s1") =
            sync(SyncEvent.AssistantStream(sessionId = sessionId, stream = snapshot))
    }

    private fun snapshot(text: String, id: String = "msg_1:0", kind: String = "text") =
        AssistantStreamSnapshot(id = id, messageId = id.substringBefore(':'), kind = kind, text = text)

    private fun finalMessage(messageId: String, text: String) = SyncEvent.MessageReceived(
        sessionId = "s1",
        message = DecryptedMessage(
            id = "row-$messageId",
            seq = 7,
            createdAt = 1,
            content = HapiJson.parseToJsonElement(
                """{"role":"agent","content":{"type":"output","data":{"type":"assistant",""" +
                    """"message":{"id":"$messageId","content":[{"type":"text","text":"$text"}]}}}}"""
            ),
        ),
    )

    @Test
    fun `keeps the latest snapshot and ignores other sessions`() = runTest {
        val fixture = Fixture(this)
        fixture.stream(snapshot("Hel"))
        val second = snapshot("Hello")
        fixture.stream(second)
        assertSame(second, fixture.tracker.stream.value)

        // An identical snapshot keeps the current value (no recomposition).
        fixture.stream(snapshot("Hello"))
        assertSame(second, fixture.tracker.stream.value)

        fixture.stream(snapshot("Other"), sessionId = "s2")
        assertSame(second, fixture.tracker.stream.value)
    }

    @Test
    fun `null, handshake, end, invalidation and removal clear at once`() = runTest {
        val fixture = Fixture(this)
        val clears: List<() -> Unit> = listOf(
            { fixture.stream(null) },
            { fixture.tracker.onEngineEvent(EngineEvent.Handshake("sub-2", EngineEvent.Resume.Ok)) },
            { fixture.sync(SyncEvent.SessionEnded(sessionId = "s1", reason = "completed")) },
            { fixture.sync(SyncEvent.MessagesInvalidated(sessionId = "s1")) },
            { fixture.sync(SyncEvent.SessionRemoved(sessionId = "s1")) },
            { fixture.tracker.clear() },
        )
        for (clear in clears) {
            fixture.stream(snapshot("Hi"))
            clear()
            assertNull(fixture.tracker.stream.value)
        }
    }

    @Test
    fun `the final message hands over once the transcript rendered it`() = runTest {
        val fixture = Fixture(this)
        fixture.stream(snapshot("Hello wor"))

        fixture.sync(finalMessage("msg_1", "Hello world"))
        // The hub's null right after the final message waits for the hand-over too.
        fixture.stream(null)
        runCurrent()
        assertEquals("Hello wor", fixture.tracker.stream.value?.text)

        fixture.revision.value = 1
        runCurrent()
        assertNull(fixture.tracker.stream.value)
    }

    @Test
    fun `the hand-over gives up after the timeout`() = runTest {
        val fixture = Fixture(this)
        fixture.stream(snapshot("Hello"))
        fixture.sync(finalMessage("msg_1", "Hello there"))

        advanceTimeBy(AssistantStreamTracker.SETTLE_TIMEOUT_MS + 1)
        runCurrent()
        assertNull(fixture.tracker.stream.value)
    }

    @Test
    fun `unrelated messages do not settle and a new block replaces the settling one`() = runTest {
        val fixture = Fixture(this)
        fixture.stream(snapshot("Hello"))
        fixture.sync(finalMessage("msg_9", "Hello"))
        fixture.revision.value = 1
        runCurrent()
        assertEquals("Hello", fixture.tracker.stream.value?.text)

        fixture.sync(finalMessage("msg_1", "Hello"))
        val next = snapshot("Thinking", id = "msg_2:0", kind = "reasoning")
        fixture.stream(next)
        fixture.revision.value = 2
        runCurrent()
        assertSame(next, fixture.tracker.stream.value)
    }
}
