package app.hapi.protocol.window

import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.OptionalField
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Subagent ("sidechain") rows get their own budget (SOF-210, mirrors the web
 * `subagent rows (SOF-210)` suite): parallel subagents must not push the main
 * thread out of the window, and their rows never move paging cursors.
 */
class SubagentWindowTest {

    private fun claudeOutput(id: String, seq: Long, data: JsonObject): WindowMessage = DecryptedMessage(
        id = id,
        seq = seq,
        createdAt = seq,
        invokedAt = OptionalField.Present(seq),
        content = buildJsonObject {
            put("role", "agent")
            putJsonObject("content") {
                put("type", "output")
                put("data", data)
            }
        },
    ).asWindowMessage()

    private fun agentCall(id: String, seq: Long, toolUseId: String) = claudeOutput(id, seq, buildJsonObject {
        put("type", "assistant")
        put("uuid", id)
        putJsonObject("message") {
            put("role", "assistant")
            putJsonArray("content") {
                addJsonObject {
                    put("type", "tool_use")
                    put("id", toolUseId)
                    put("name", "Agent")
                    putJsonObject("input") { put("prompt", "work") }
                }
            }
        }
    })

    private fun step(id: String, seq: Long, parentToolUseId: String) = claudeOutput(id, seq, buildJsonObject {
        put("type", "assistant")
        put("uuid", id)
        put("isSidechain", true)
        put("parentToolUseId", parentToolUseId)
        putJsonObject("message") {
            put("role", "assistant")
            putJsonArray("content") {
                addJsonObject {
                    put("type", "text")
                    put("text", id)
                }
            }
        }
    })

    private fun mainRow(id: String, seq: Long) = claudeOutput(id, seq, buildJsonObject {
        put("type", "assistant")
        put("uuid", id)
        putJsonObject("message") {
            put("role", "assistant")
            putJsonArray("content") {
                addJsonObject {
                    put("type", "text")
                    put("text", id)
                }
            }
        }
    })

    private fun merge(rows: List<WindowMessage>, previous: MessageWindowState = MessageWindowLogic.createState("s")) =
        MessageWindowLogic.mergeIntoWindow(previous, rows)

    @Test
    fun `sidechain parent reads the Agent tool_use id`() {
        assertEquals("toolu_a", MessageWindowLogic.sidechainParent(step("x", 1, "toolu_a")))
        assertEquals("", MessageWindowLogic.sidechainParent(step("x", 1, "")))
        assertNull(MessageWindowLogic.sidechainParent(agentCall("y", 1, "toolu_a")))
    }

    @Test
    fun `main-thread rows survive when parallel subagents flood the window`() {
        val main = (0 until VISIBLE_WINDOW_SIZE).map { index ->
            if (index == 0) agentCall("agent-call", 1, "toolu_agent") else mainRow("main-$index", index + 1L)
        }
        val steps = (0 until 500).map { step("side-$it", VISIBLE_WINDOW_SIZE + it + 1L, "toolu_agent") }
        val state = merge(main + steps)

        assertEquals(VISIBLE_WINDOW_SIZE, state.messages.count { it.id == "agent-call" || it.id.startsWith("main-") })
        val kept = state.messages.filter { it.id.startsWith("side-") }.map { it.id }
        assertEquals(SIDECHAIN_ROWS_PER_AGENT, kept.size)
        assertEquals("side-400", kept.first())
        assertEquals("side-499", kept.last())
        // Dropping subagent rows says nothing about older main-thread history.
        assertFalse(state.hasMore)
    }

    @Test
    fun `subagent rows without their Agent call in the window are dropped`() {
        val state = merge(listOf(
            agentCall("agent-call", 1, "toolu_agent"),
            step("side-kept", 2, "toolu_agent"),
            step("side-orphan", 3, "toolu_gone"),
            step("side-no-parent", 4, ""),
        ))
        assertEquals(listOf("agent-call", "side-kept"), state.messages.map { it.id })
    }

    @Test
    fun `a running agent pins its call and paging resumes from the main-thread edge`() {
        val parent = agentCall("agent-call", 1, "toolu_agent")
        val main = (0 until VISIBLE_WINDOW_SIZE + 5).map { mainRow("main-$it", it + 2L) }
        val state = merge(listOf(parent) + main + step("side-live", VISIBLE_WINDOW_SIZE + 10L, "toolu_agent"))

        assertEquals("agent-call", state.messages.first().id)
        assertEquals("side-live", state.messages.last().id)
        assertEquals(VISIBLE_WINDOW_SIZE + 2, state.messages.size)
        // main-0..main-4 were trimmed: the cursor is the oldest retained main row, not the pinned parent.
        assertEquals(7L, state.oldestPosition?.seq)
    }

    @Test
    fun `subagent rows never set the newest cursor and are not persisted`() {
        val state = merge(listOf(agentCall("agent-call", 1, "toolu_agent"), step("side-1", 50, "toolu_agent")))
        assertEquals(1L, MessageWindowLogic.derivePosition(state.messages, MessageWindowLogic.PositionEnd.Newest)?.seq)
        assertEquals(listOf("agent-call"), MessageWindowLogic.toPersisted(state).messages.map { it.id })
    }

    @Test
    fun `loading one agent in history mode does not request a latest reset`() {
        val history = merge(listOf(agentCall("agent-call", 1, "toolu_agent")))
            .copy(viewMode = MessageViewMode.History)
        val steps = (0 until SIDECHAIN_ROWS_PER_AGENT + 20).map { step("side-$it", it + 2L, "toolu_agent") }
        val state = merge(steps, history)
        assertFalse(state.requiresLatestReset)
        assertEquals(SIDECHAIN_ROWS_PER_AGENT + 1, state.messages.size)
    }
}
