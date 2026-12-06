package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.UserTextBlock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TranscriptNavigationTest {
    private fun user(id: String) = UserTextBlock(id, null, 0, 0, "q", null, null, null, null)
    private fun text(id: String) =
        AgentTextBlock(id = id, localId = null, createdAt = 0, invokedAt = null, text = "a", meta = null)
    private fun event(id: String) = AgentEventBlock(
        id = id, createdAt = 0, invokedAt = 0, model = null,
        event = AgentEvent.Switch(raw = buildJsonObject { put("type", "agent_switch") }), meta = null,
    )

    // u1 | a1:0 tool a1:1 | u2 | a2:0 | ev | a3:0
    private val blocks = listOf(
        user("u1"), text("a1:0"), previewToolCall("t1", "Bash"), text("a1:1"),
        user("u2"), text("a2:0"), event("ev"), text("a3:0"),
    )

    @Test fun `up goes to the user message that started the answer`() {
        assertEquals(NavigationTarget.Row(0), turnInputTarget(blocks, "a1:1", hasMore = false))
        assertEquals(NavigationTarget.Row(4), turnInputTarget(blocks, "a2:0", hasMore = false))
        // System events are walked past, like the web.
        assertEquals(NavigationTarget.Row(4), turnInputTarget(blocks, "a3:0", hasMore = true))
    }

    @Test fun `up without a user message loads older or falls back to the start`() {
        val tail = listOf(text("a0"), previewToolCall("t0", "Bash"), text("a0:1"))
        assertEquals(NavigationTarget.NeedsOlder, turnInputTarget(tail, "a0:1", hasMore = true))
        assertEquals(NavigationTarget.Start, turnInputTarget(tail, "a0:1", hasMore = false))
        assertEquals(NavigationTarget.Lost, turnInputTarget(tail, "gone", hasMore = true))
    }

    @Test fun `down skips the rest of the answer to the next one or the end`() {
        assertEquals(NavigationTarget.Row(5), nextResponseTarget(blocks, "a1:1"))
        // From the middle of an answer the rest of it is skipped too.
        assertEquals(NavigationTarget.Row(5), nextResponseTarget(blocks, "a1:0"))
        assertEquals(NavigationTarget.Row(7), nextResponseTarget(blocks, "a2:0"))
        assertEquals(NavigationTarget.End, nextResponseTarget(blocks, "a3:0"))
        assertEquals(NavigationTarget.Lost, nextResponseTarget(blocks, "gone"))
    }

    @Test fun `last row hides the down button`() {
        assertTrue(isLastRow(blocks, "a3:0"))
        assertFalse(isLastRow(blocks, "a2:0"))
        assertFalse(isLastRow(emptyList(), "a"))
    }

    @Test fun `stored message ids resolve to their rows`() {
        // Exact block id, then the first block of the stored message.
        assertEquals(0, messageRowIndex(blocks, "u1"))
        assertEquals(3, messageRowIndex(blocks, "a1:1"))
        assertEquals(1, messageRowIndex(blocks, "a1"))
        assertEquals(5, messageRowIndex(blocks, "a2"))
        // A quote source whose part is gone still finds its message.
        assertEquals(1, messageRowIndex(blocks, "a1:9"))
        assertEquals(-1, messageRowIndex(blocks, "missing"))
        // No prefix confusion between `a1` and `a10`.
        assertEquals(-1, messageRowIndex(listOf(text("a10:0")), "a1"))
    }
}
