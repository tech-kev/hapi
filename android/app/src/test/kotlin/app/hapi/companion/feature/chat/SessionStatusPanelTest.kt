package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.SessionStatusData
import app.hapi.protocol.chat.SessionStatusSubagent
import app.hapi.protocol.chat.SessionStatusTerminal
import app.hapi.protocol.chat.SessionSubagentState
import app.hapi.protocol.chat.ThreadGoal
import app.hapi.protocol.chat.ThreadGoalStatus
import app.hapi.protocol.wire.TodoItem
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** SOF-72: collapsed by default with nothing ticking; the background rows stop tasks. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "en-w412dp-h915dp-xxhdpi")
class SessionStatusPanelTest {
    @get:Rule val compose = createComposeRule()

    private val goal = ThreadGoal(threadId = "thread-1", objective = "Ship the status panel", status = ThreadGoalStatus.ACTIVE)
    private val subagent = SessionStatusSubagent(
        id = "agent-1", title = "Explore the reducer", state = SessionSubagentState.RUNNING, startedAt = 1_000L,
    )
    private val terminal = SessionStatusTerminal(id = "bg-1", type = "local_bash", command = "bun run dev", startedAt = 1_000L)

    private fun setPanel(
        status: SessionStatusData,
        reads: () -> Long = { 0L },
        onStop: (String) -> Unit = {},
        onOpenAgent: ((String, String) -> Unit)? = null,
    ) {
        compose.setContent {
            var expanded by remember { mutableStateOf(false) }
            HapiTheme(darkTheme = false, dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background) {
                    SessionStatusPanel(
                        status = status,
                        expanded = expanded,
                        onExpandedChange = { expanded = it },
                        stopStates = emptyMap(),
                        onStopTask = onStop,
                        modifier = Modifier.fillMaxWidth(),
                        now = reads,
                        onOpenAgent = onOpenAgent,
                    )
                }
            }
        }
    }

    private fun toggle() {
        compose.onNodeWithTag("session-status-header").performClick()
        compose.waitForIdle()
    }

    @Test
    fun `collapsed header shows the counts and the clock only runs while open`() {
        var reads = 0
        setPanel(
            SessionStatusData(
                tasks = listOf(TodoItem(content = "Ship it", status = "completed"), TodoItem(content = "Test", status = "pending")),
                subagents = listOf(subagent),
                terminals = listOf(terminal),
            ),
            reads = { reads++; 5_000L },
        )
        compose.onNodeWithText("Session status").assertIsDisplayed()
        compose.onNodeWithText("Tasks 1/2 · 1 subagent · 1 background task").assertIsDisplayed()
        compose.onNodeWithTag("session-status-tasks").assertDoesNotExist()

        compose.mainClock.advanceTimeBy(10_000)
        compose.waitForIdle()
        assertEquals(0, reads, "a collapsed panel has nothing to time")

        toggle()
        compose.onNodeWithTag("session-status-tasks").assertIsDisplayed()
        assertTrue(reads > 0, "opening reads the time at once")

        val openedAt = reads
        compose.mainClock.advanceTimeBy(5_000)
        compose.waitForIdle()
        assertTrue(reads > openedAt, "an open panel with live rows keeps reading the time")

        toggle()
        val closedAt = reads
        compose.mainClock.advanceTimeBy(10_000)
        compose.waitForIdle()
        assertEquals(closedAt, reads, "collapsing stops the clock")
    }

    @Test
    fun `an open panel with nothing left to time does not tick`() {
        var reads = 0
        setPanel(
            SessionStatusData(goal = goal, tasks = listOf(TodoItem(content = "Ship it", status = "completed"))),
            reads = { reads++; 5_000L },
        )
        toggle()
        compose.onNodeWithText("Ship the status panel").assertIsDisplayed()
        val openedAt = reads
        compose.mainClock.advanceTimeBy(10_000)
        compose.waitForIdle()
        assertEquals(openedAt, reads)
    }

    @Test
    fun `background rows stop their task`() {
        val stopped = mutableListOf<String>()
        setPanel(SessionStatusData(terminals = listOf(terminal)), onStop = { stopped += it })
        toggle()
        compose.onNodeWithText("bun run dev").assertIsDisplayed()
        compose.onNodeWithText("Stop").performClick()
        compose.waitForIdle()
        assertEquals(listOf("bg-1"), stopped)
    }

    @Test
    fun `an agent row opens its output, a shell row does not`() {
        val opened = mutableListOf<Pair<String, String>>()
        setPanel(
            SessionStatusData(
                terminals = listOf(
                    terminal,
                    SessionStatusTerminal(id = "a1", type = "local_agent", command = "Review backend", agentCallId = "call-1"),
                ),
            ),
            onOpenAgent = { callId, title -> opened += callId to title },
        )
        toggle()
        compose.onNodeWithText("bun run dev").performClick()
        compose.onNodeWithText("Review backend ›", substring = true).performClick()
        compose.waitForIdle()
        assertEquals(listOf("call-1" to "Review backend"), opened)
    }
}
