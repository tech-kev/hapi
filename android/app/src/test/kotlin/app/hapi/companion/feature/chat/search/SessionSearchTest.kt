package app.hapi.companion.feature.chat.search

import app.hapi.protocol.wire.SessionContentMatch
import app.hapi.protocol.wire.SessionContentMatchesResponse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SessionSearchTest {
    private fun match(id: String) = SessionContentMatch(messageId = id, role = "assistant", seq = 1, createdAt = 1, snippet = "x")

    @Test fun `query is trimmed and whitespace collapsed`() {
        assertEquals("two words", normalizeSessionSearchQuery("  two \n\t words "))
        assertEquals("", normalizeSessionSearchQuery("   "))
    }

    @Test fun `snippet highlights every case-insensitive hit`() {
        assertEquals(
            listOf(
                SnippetPart("a ", false), SnippetPart("Needle", true), SnippetPart(" and ", false),
                SnippetPart("needle", true),
            ),
            splitSnippetHighlights("a Needle and needle", " needle "),
        )
        assertEquals(listOf(SnippetPart("nothing", false)), splitSnippetHighlights("nothing", "xyz"))
        assertEquals(listOf(SnippetPart("abc", false)), splitSnippetHighlights("abc", ""))
    }

    @Test fun `short input never reaches the hub`() = runTest {
        val calls = mutableListOf<String>()
        val controller = SessionSearchController(backgroundScope, debounceMs = 250) { query, _ ->
            calls += query
            SessionContentMatchesResponse()
        }
        controller.onTextChange("a")
        assertEquals(SessionSearchState.Phase.TooShort, controller.state.value.phase)
        controller.onTextChange("  ")
        assertEquals(SessionSearchState.Phase.Idle, controller.state.value.phase)
        advanceTimeBy(1_000)
        runCurrent()
        assertTrue(calls.isEmpty())
    }

    @Test fun `typing is debounced and only the last query is searched`() = runTest {
        val calls = mutableListOf<Pair<String, Int>>()
        val controller = SessionSearchController(backgroundScope, debounceMs = 250) { query, limit ->
            calls += query to limit
            SessionContentMatchesResponse(matches = listOf(match("m1")), total = 120, hasPotentiallyIncompleteResults = true)
        }
        controller.onTextChange("ne")
        advanceTimeBy(100)
        controller.onTextChange("needle  ")
        assertEquals(SessionSearchState.Phase.Loading, controller.state.value.phase)
        advanceTimeBy(300)
        runCurrent()
        assertEquals(listOf("needle" to SESSION_SEARCH_RESULT_LIMIT), calls)
        val state = controller.state.value
        assertEquals(SessionSearchState.Phase.Loaded, state.phase)
        assertEquals("needle  ", state.text)
        assertEquals("needle", state.query)
        assertEquals(120, state.total)
        assertTrue(state.capped)
        assertTrue(state.incomplete)

        // Same normalized query: no new request.
        controller.onTextChange("needle ")
        advanceTimeBy(300)
        runCurrent()
        assertEquals(1, calls.size)

        // Reopening refreshes without debounce.
        controller.refresh()
        runCurrent()
        assertEquals(2, calls.size)
    }

    @Test fun `a failure is reported and a stale answer is dropped`() = runTest {
        val gate = CompletableDeferred<SessionContentMatchesResponse>()
        var failNext = true
        val controller = SessionSearchController(backgroundScope, debounceMs = 0) { query, _ ->
            when {
                failNext -> { failNext = false; error("boom") }
                query == "slow" -> gate.await()
                else -> SessionContentMatchesResponse(matches = listOf(match("fast")), total = 1)
            }
        }
        controller.onTextChange("boom")
        runCurrent()
        assertEquals(SessionSearchState.Phase.Failed, controller.state.value.phase)

        controller.onTextChange("slow")
        runCurrent()
        controller.onTextChange("fast")
        runCurrent()
        gate.complete(SessionContentMatchesResponse(matches = listOf(match("slow")), total = 1))
        runCurrent()
        val state = controller.state.value
        assertEquals("fast", state.query)
        assertEquals(listOf("fast"), state.matches.map { it.messageId })
        assertFalse(state.capped)
    }

    @Test fun `input is capped at the hub limit`() = runTest {
        val controller = SessionSearchController(backgroundScope) { _, _ -> SessionContentMatchesResponse() }
        controller.onTextChange("x".repeat(SESSION_SEARCH_MAX_CHARACTERS + 10))
        assertEquals(SESSION_SEARCH_MAX_CHARACTERS, controller.state.value.text.length)
    }
}
