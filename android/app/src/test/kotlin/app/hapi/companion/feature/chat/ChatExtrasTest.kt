package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HubSettingsResponse
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Pure SOF-99 helpers: header toggles, cost format, labels, errors, /clear marker, mutes. */
class ChatExtrasTest {

    @Test
    fun `header prefs follow the web toggles and fall back to defaults`() {
        assertEquals(SessionHeaderPrefs(), SessionHeaderPrefs.parse(null))
        assertEquals(SessionHeaderPrefs(), SessionHeaderPrefs.parse("not json"))
        assertEquals(SessionHeaderPrefs(), SessionHeaderPrefs.parse("[1,2]"))
        val prefs = SessionHeaderPrefs.parse("""{"cost":false,"model":true,"reasoning":"no","showLabels":false}""")
        assertFalse(prefs.cost)
        assertTrue(prefs.model)
        assertTrue(prefs.reasoning) // a non-boolean keeps the default
        assertFalse(prefs.showLabels)
    }

    @Test
    fun `cost formats like the web header`() {
        assertEquals("<$0.01", formatSessionCost(0.004))
        assertEquals("$0.42", formatSessionCost(0.4201))
        assertEquals("$12.30", formatSessionCost(12.3))
        assertEquals("$123", formatSessionCost(123.4))
    }

    @Test
    fun `model and effort labels skip defaults`() {
        assertEquals("Opus", headerModelLabel("opus"))
        assertEquals("claude-opus-4-1", headerModelLabel(" claude-opus-4-1 "))
        assertNull(headerModelLabel("default"))
        assertNull(headerModelLabel(null))
        assertEquals("XHigh", headerEffortLabel("xhigh"))
        assertEquals("High", headerEffortLabel("HIGH"))
        assertEquals("Minimal", headerEffortLabel("minimal"))
        assertNull(headerEffortLabel("auto"))
    }

    @Test
    fun `short errors use the hub error text and never a raw body`() {
        assertEquals("Task already finished", shortErrorMessage(ApiError.from(409, """{"error":"Task already finished"}""")))
        assertEquals("HTTP 502", shortErrorMessage(ApiError.from(502, "<html><body>Bad gateway</body></html>")))
        assertEquals("HTTP 500", shortErrorMessage(ApiError.from(500, null)))
        assertEquals("offline", shortErrorMessage(IOException("offline\nstack")))
        assertNull(shortErrorMessage(IOException()))
    }

    @Test
    fun `detects the context reset marker in its envelopes (SOF-81)`() {
        val direct = """{"role":"agent","content":{"type":"event","data":{"type":"message","message":"Context was reset"}}}"""
        assertTrue(isContextResetEventContent(HapiJson.parseToJsonElement(direct)))
        assertTrue(isContextResetEventContent(HapiJson.parseToJsonElement("""{"message":$direct}""")))
        assertTrue(isContextResetEventContent(HapiJson.parseToJsonElement("""{"data":{"message":$direct}}""")))
        val dotted = direct.replace("Context was reset", "Context was reset. Fresh start")
        assertTrue(isContextResetEventContent(HapiJson.parseToJsonElement(dotted)))
        val failed = direct.replace("Context was reset", "Could not reset context")
        assertFalse(isContextResetEventContent(HapiJson.parseToJsonElement(failed)))
        val user = direct.replace("\"agent\"", "\"user\"")
        assertFalse(isContextResetEventContent(HapiJson.parseToJsonElement(user)))
        assertFalse(isContextResetEventContent(null))
    }

    @Test
    fun `mutes honor expiry, forever and containing folders`() {
        val now = 1_000L
        val settings = HubSettingsResponse(
            mutedSessions = mapOf("s1" to 2_000L, "s2" to 500L, "s3" to null),
            mutedFolders = mapOf("/repo" to null, "/old" to 10L),
        )
        assertTrue(ChatMute.isSessionMutedDirectly(settings, "s1", now))
        assertFalse(ChatMute.isSessionMutedDirectly(settings, "s2", now))
        assertTrue(ChatMute.isSessionMutedDirectly(settings, "s3", now))
        assertFalse(ChatMute.isSessionMutedDirectly(settings, "s4", now))
        assertTrue(ChatMute.isSessionMuted(settings, "s4", "/repo/app", now))
        assertFalse(ChatMute.isSessionMuted(settings, "s4", "/repository", now))
        assertFalse(ChatMute.isSessionMuted(settings, "s4", "/old/app", now))
        assertFalse(ChatMute.isSessionMuted(null, "s1", "/repo", now))
        assertTrue(ChatMute.folderContains("/", "/anything"))
        assertTrue(ChatMute.folderContains("/repo/", "/repo"))
    }
}
