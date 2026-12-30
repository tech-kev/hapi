package app.hapi.protocol.chat

import app.hapi.protocol.wire.BackgroundTask
import app.hapi.protocol.wire.TodoItem
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test

class SessionStatusTest {

    private fun toolBlock(
        name: String,
        toolId: String = "tool-$name",
        state: String = ToolState.RUNNING,
        input: JsonObject = buildJsonObject { },
        result: JsonElement? = null,
        startedAt: Double? = null,
        completedAt: Double? = null,
        createdAt: Long = 100,
        children: List<ChatBlock> = emptyList(),
        nativeTitle: String? = null,
    ): ToolCallBlock = ToolCallBlock(
        id = "block-$toolId",
        localId = null,
        createdAt = createdAt,
        invokedAt = null,
        tool = ChatToolCall(
            id = toolId,
            name = name,
            state = state,
            input = input,
            createdAt = createdAt,
            startedAt = startedAt,
            completedAt = completedAt,
            description = null,
            nativeTitle = nativeTitle,
            result = result,
        ),
        children = children,
        meta = null,
    )

    private fun goalObject(status: String = "active"): JsonObject = buildJsonObject {
        put("threadId", "thread-1")
        put("objective", "Ship status panel")
        put("status", status)
        put("tokenBudget", JsonNull)
        put("tokensUsed", 10_000.0)
        put("timeUsedSeconds", 120.0)
    }

    @Test
    fun `returns null when the session has nothing live`() {
        assertNull(buildSessionStatusData(goal = null, tasks = null, blocks = emptyList()))
        assertNull(buildSessionStatusData(goal = null, tasks = emptyList(), blocks = emptyList(), backgroundTasks = emptyList()))
    }

    @Test
    fun `keeps goal and ordered todos with done count`() {
        val tasks = listOf(
            TodoItem(content = "Research", status = "completed", id = "1"),
            TodoItem(content = "Implement", status = "in_progress", id = "2"),
            TodoItem(content = "Ship", status = "pending", id = "3"),
        )
        val data = buildSessionStatusData(goal = goalObject(), tasks = tasks, blocks = emptyList())!!

        assertEquals("Ship status panel", data.goal?.objective)
        assertEquals(ThreadGoalStatus.ACTIVE, data.goal?.status)
        assertEquals(120.0, data.goal?.timeUsedSeconds)
        assertNull(data.goal?.tokenBudget)
        assertEquals(tasks, data.tasks)
        assertEquals(1, data.completedTaskCount)
        assertFalse(data.hasLiveElapsed)
    }

    @Test
    fun `drops a malformed goal object`() {
        val malformed = buildJsonObject {
            put("threadId", "thread-1")
            put("status", "active")
        }
        assertNull(buildSessionStatusData(goal = malformed, tasks = emptyList(), blocks = emptyList()))
    }

    @Test
    fun `lists running, waiting and failed subagents but not finished ones`() {
        val blocks = listOf(
            toolBlock(
                name = "Agent",
                toolId = "running",
                input = buildJsonObject { put("description", "Explore   the\nreducer") },
                startedAt = 1_000.0,
                children = listOf(toolBlock(name = "Read", toolId = "read-1", nativeTitle = "Read Reducer.kt")),
            ),
            toolBlock(
                name = "Task",
                toolId = "pending",
                state = ToolState.PENDING,
                input = buildJsonObject { put("prompt", "Needs permission") },
            ),
            toolBlock(
                name = "Agent",
                toolId = "failed",
                state = ToolState.ERROR,
                input = buildJsonObject { put("subagent_type", "reviewer") },
                startedAt = 1_000.0,
                completedAt = 4_000.0,
            ),
            toolBlock(
                name = "Agent",
                toolId = "done",
                state = ToolState.COMPLETED,
                input = buildJsonObject { put("description", "Done") },
                children = listOf(
                    toolBlock(name = "Agent", toolId = "nested", input = buildJsonObject { put("description", "Nested work") }),
                ),
            ),
            toolBlock(name = "Bash", toolId = "not-an-agent"),
        )

        val subagents = buildSessionStatusData(goal = null, tasks = null, blocks = blocks)!!.subagents

        assertEquals(listOf("running", "pending", "failed", "nested"), subagents.map { it.id })
        val running = subagents[0]
        assertEquals("Explore the reducer", running.title)
        assertEquals("Read Reducer.kt", running.detail)
        assertEquals(SessionSubagentState.RUNNING, running.state)
        assertEquals(1_000L, running.startedAt)

        val pending = subagents[1]
        assertEquals("Needs permission", pending.title)
        assertEquals(SessionSubagentState.WAITING, pending.state)
        assertNull(pending.startedAt)

        val failed = subagents[2]
        assertEquals("reviewer", failed.title)
        assertEquals(SessionSubagentState.ERROR, failed.state)
        assertEquals(4_000L, failed.endedAt)

        // The nested call has no explicit start: the block's creation stands in.
        assertEquals(100L, subagents[3].startedAt)
    }

    @Test
    fun `a waiting activity marks a running subagent as waiting`() {
        val blocks = listOf(
            toolBlock(
                name = "Agent",
                toolId = "a",
                children = listOf(toolBlock(name = "Bash", toolId = "b", nativeTitle = "Waiting for approval")),
            ),
        )
        val subagent = buildSessionStatusData(goal = null, tasks = null, blocks = blocks)!!.subagents.single()
        assertEquals(SessionSubagentState.WAITING, subagent.state)
    }

    @Test
    fun `background tasks follow the hub list and borrow the launching Bash call`() {
        val blocks = listOf(
            toolBlock(
                name = "Agent",
                toolId = "parent",
                state = ToolState.COMPLETED,
                children = listOf(
                    toolBlock(
                        name = "Bash",
                        toolId = "bash-1",
                        state = ToolState.COMPLETED,
                        input = buildJsonObject {
                            put("command", "bun run dev")
                            put("cwd", "/repo/web")
                        },
                        result = JsonPrimitive("Command running in background with ID: bg-1"),
                        startedAt = 123.0,
                    ),
                ),
            ),
            toolBlock(
                name = "Bash",
                toolId = "bash-2",
                state = ToolState.COMPLETED,
                input = buildJsonObject {
                    put("command", buildJsonArray { add("bun"); add("test"); add("--watch") })
                },
                result = buildJsonArray {
                    add(buildJsonObject { put("type", "text"); put("text", "Command was moved to the background (ID: bg-2)") })
                },
                createdAt = 456,
            ),
            // Same id prefix must not be mistaken for bg-1.
            toolBlock(
                name = "Bash",
                toolId = "bash-3",
                state = ToolState.COMPLETED,
                input = buildJsonObject { put("command", "wrong") },
                result = JsonPrimitive("Command running in background with ID: bg-10"),
            ),
        )
        val hubTasks = listOf(
            BackgroundTask(id = "bg-2", type = "local_bash", description = "Watch tests"),
            BackgroundTask(id = "bg-1", type = "local_bash", description = "Dev server", startedAt = 999),
            BackgroundTask(id = "agent-7", type = "local_agent", description = "Review the diff", startedAt = 777),
            BackgroundTask(id = "bg-9", type = "local_bash", description = ""),
        )

        val terminals = buildSessionStatusData(
            goal = null,
            tasks = null,
            blocks = blocks,
            backgroundTasks = hubTasks,
        )!!.terminals

        assertEquals(listOf("bg-2", "bg-1", "agent-7", "bg-9"), terminals.map { it.id })
        assertEquals("bun test --watch", terminals[0].command)
        assertEquals(456L, terminals[0].startedAt)
        assertEquals("bun run dev", terminals[1].command)
        assertEquals("/repo/web", terminals[1].cwd)
        // The launching call is the earlier, exact start.
        assertEquals(123L, terminals[1].startedAt)
        // Non-shell tasks and launches outside the window keep the hub's label and stamp.
        assertEquals("Review the diff", terminals[2].command)
        assertEquals("local_agent", terminals[2].type)
        assertEquals(777L, terminals[2].startedAt)
        assertEquals("local_bash", terminals[3].command)
        assertNull(terminals[3].startedAt)
    }

    @Test
    fun `background agents name the call whose output can be opened`() {
        val blocks = listOf(
            toolBlock(
                name = "Agent",
                toolId = "call-1",
                state = ToolState.COMPLETED,
                result = JsonPrimitive("Async agent launched successfully.\nagentId: a1 (internal ID)"),
                startedAt = 50.0,
            ),
        )
        val terminals = buildSessionStatusData(
            goal = null,
            tasks = null,
            blocks = blocks,
            backgroundTasks = listOf(
                BackgroundTask(id = "a1", type = "local_agent", description = "Review", startedAt = 60),
                BackgroundTask(id = "a2", type = "local_agent", description = "Out of window", callId = "call-2", startedAt = 70),
                BackgroundTask(id = "a3", type = "local_agent", description = "Unlinked", startedAt = 80),
            ),
        )!!.terminals

        assertEquals(listOf("call-1", "call-2", null), terminals.map { it.agentCallId })
        assertEquals(listOf<Long?>(50, 70, 80), terminals.map { it.startedAt })
    }

    @Test
    fun `background launches without a hub task are not listed`() {
        val blocks = listOf(
            toolBlock(
                name = "Bash",
                toolId = "bash-1",
                state = ToolState.COMPLETED,
                input = buildJsonObject { put("command", "sleep 100") },
                result = JsonPrimitive("Command running in background with ID: bg-1"),
            ),
        )
        assertNull(buildSessionStatusData(goal = null, tasks = null, blocks = blocks, backgroundTasks = emptyList()))
    }

    @Test
    fun `live elapsed only while a timed row is still moving`() {
        val terminal = SessionStatusTerminal(id = "bg-1", type = "local_bash", command = "x", startedAt = 5L)
        val untimed = terminal.copy(startedAt = null)
        val running = SessionStatusSubagent(id = "a", title = "a", state = SessionSubagentState.RUNNING, startedAt = 5L)
        val failed = running.copy(state = SessionSubagentState.ERROR, endedAt = 9L)

        assertTrue(SessionStatusData(terminals = listOf(terminal)).hasLiveElapsed)
        assertFalse(SessionStatusData(terminals = listOf(untimed)).hasLiveElapsed)
        assertTrue(SessionStatusData(subagents = listOf(running)).hasLiveElapsed)
        assertFalse(SessionStatusData(subagents = listOf(failed)).hasLiveElapsed)
        assertFalse(SessionStatusData(subagents = listOf(running.copy(startedAt = null))).hasLiveElapsed)
    }

    @Test
    fun `compact durations`() {
        assertEquals("7.3s", formatCompactDuration(7_300.0))
        assertEquals("1m 5s", formatCompactDuration(65_000.0))
        assertEquals("2h", formatCompactDuration(7_200_000.0))
        assertEquals("1h 1m", formatCompactDuration(3_660_000.0))
        assertNull(elapsedSince(null, 10_000))
        assertNull(elapsedSince(0, 10_000))
        assertEquals("0.0s", elapsedSince(20_000, 10_000))
        assertEquals("5.0s", elapsedSince(5_000, 10_000))
    }
}
