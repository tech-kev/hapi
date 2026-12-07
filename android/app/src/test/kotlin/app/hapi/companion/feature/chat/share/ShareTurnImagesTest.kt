package app.hapi.companion.feature.chat.share

import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.UserTextBlock
import java.time.LocalDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** SOF-107: "share turn as image" content and export limits (upstream #2202, web `ShareTurnDialog`). */
class ShareTurnImagesTest {
    private fun user(id: String, body: String) = UserTextBlock(id, null, 0, null, body, null, null, null, null)
    private fun text(id: String, body: String) =
        AgentTextBlock(id = id, localId = null, createdAt = 0, invokedAt = null, model = null, text = body, meta = null)
    private fun reasoning(id: String) =
        AgentReasoningBlock(id = id, localId = null, createdAt = 0, invokedAt = null, text = "thinking", meta = null)

    @Test fun `card holds the turn's question and every answer, not the reasoning`() {
        val blocks = listOf(
            user("u0", "earlier"), text("a0", "old"),
            user("u1", "  Wie spät ist es?  "), reasoning("r1"), text("a1", "Es ist **zwölf**."), text("a2", "Noch etwas?"),
            user("u2", "next"),
        )
        val content = ShareTurnImages.content(blocks, "a2", title = " Session ", metadata = "Claude · host")!!
        assertEquals("Session", content.title)
        assertEquals("Claude · host", content.metadata)
        assertEquals("Wie spät ist es?", content.question)
        assertEquals("Es ist **zwölf**.\n\nNoch etwas?", content.answer)
        // Same turn from the prompt row.
        assertEquals(content, ShareTurnImages.content(blocks, "u1", title = "Session", metadata = "Claude · host"))
    }

    @Test fun `turns without text and unknown anchors have no card`() {
        assertNull(ShareTurnImages.content(listOf(reasoning("r1")), "r1", "t", null))
        assertNull(ShareTurnImages.content(listOf(text("a1", "x")), "missing", "t", null))
        val noPrompt = ShareTurnImages.content(listOf(text("a1", "answer")), "a1", "t", " ")!!
        assertNull(noPrompt.question)
        assertNull(noPrompt.metadata)
    }

    @Test fun `export scale keeps the bitmap within the pixel cap`() {
        assertEquals(1f, ShareTurnImages.exportScale(1080, 4000))
        val scale = ShareTurnImages.exportScale(1000, 32_000, maxPixels = 16_000_000)!!
        assertEquals(0.7071f, scale, 0.001f)
        assertNull(ShareTurnImages.exportScale(1000, 80_000, maxPixels = 16_000_000))
        assertNull(ShareTurnImages.exportScale(0, 100))
    }

    @Test fun `file names follow the web pattern`() {
        val at = LocalDateTime.of(2026, 12, 6, 9, 5, 7)
        assertEquals("HAPI-Fix login bug-20261206090507.png", ShareTurnImages.fileName("Fix login bug", at))
        assertEquals("HAPI-a-b-c-20261206090507.png", ShareTurnImages.fileName("a/b\\c", at))
        assertEquals("HAPI-Shared turn-20261206090507.png", ShareTurnImages.fileName(" .. ", at))
        assertEquals(80, ShareTurnImages.sanitizeFileNamePart("x".repeat(200)).length)
        assertEquals("tabtitle", ShareTurnImages.sanitizeFileNamePart("tab\ttitle\u0007"))
    }
}
