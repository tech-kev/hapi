package app.hapi.protocol.wire

import app.hapi.protocol.chat.settlesAssistantStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** SOF-58: `assistant-stream` decoding and the final-message settle rule. */
class AssistantStreamDecodingTest {

    @Test
    fun `decodes a text snapshot`() {
        val event = assertIs<SyncEvent.AssistantStream>(
            SyncEvents.parse(
                """{"type":"assistant-stream","namespace":"default","sessionId":"s-1",""" +
                    """"stream":{"id":"msg_1:0","messageId":"msg_1","kind":"text","text":"Hello"}}"""
            )
        )
        assertEquals("s-1", event.sessionId)
        assertEquals("default", event.namespace)
        val stream = assertNotNull(event.stream)
        assertEquals("msg_1:0", stream.id)
        assertEquals("msg_1", stream.messageId)
        assertFalse(stream.isReasoning)
        assertEquals("Hello", stream.text)
    }

    @Test
    fun `decodes a reasoning snapshot`() {
        val event = assertIs<SyncEvent.AssistantStream>(
            SyncEvents.parse(
                """{"type":"assistant-stream","sessionId":"s-1",""" +
                    """"stream":{"id":"msg_1:0","messageId":"msg_1","kind":"reasoning","text":"Let me"}}"""
            )
        )
        assertTrue(assertNotNull(event.stream).isReasoning)
    }

    @Test
    fun `null and absent stream clear`() {
        val cleared = assertIs<SyncEvent.AssistantStream>(
            SyncEvents.parse("""{"type":"assistant-stream","sessionId":"s-1","stream":null}""")
        )
        assertNull(cleared.stream)
        val absent = assertIs<SyncEvent.AssistantStream>(
            SyncEvents.parse("""{"type":"assistant-stream","sessionId":"s-1"}""")
        )
        assertNull(absent.stream)
    }

    @Test
    fun `snapshots outside the schema degrade to Unknown`() {
        val badKind = SyncEvents.parse(
            """{"type":"assistant-stream","sessionId":"s-1",""" +
                """"stream":{"id":"a:0","messageId":"a","kind":"tool","text":"x"}}"""
        )
        assertEquals("assistant-stream", assertIs<SyncEvent.Unknown>(badKind).type)

        val emptyId = SyncEvents.parse(
            """{"type":"assistant-stream","sessionId":"s-1",""" +
                """"stream":{"id":"","messageId":"a","kind":"text","text":"x"}}"""
        )
        assertIs<SyncEvent.Unknown>(emptyId)

        val noSession = SyncEvents.parse(
            """{"type":"assistant-stream","stream":{"id":"a:0","messageId":"a","kind":"text","text":"x"}}"""
        )
        assertIs<SyncEvent.Unknown>(noSession)

        val notAnObject = SyncEvents.parse("""{"type":"assistant-stream","sessionId":"s-1","stream":"text"}""")
        assertIs<SyncEvent.Unknown>(notAnObject)
    }

    // ------------------------------------------------------------- settle --

    private fun assistant(messageId: String, vararg blocks: String) = HapiJson.parseToJsonElement(
        """{"role":"agent","content":{"type":"output","data":{"type":"assistant",""" +
            """"message":{"id":"$messageId","content":[${blocks.joinToString(",")}]}}}}"""
    )

    private val textStream = AssistantStreamSnapshot(id = "msg_1:0", messageId = "msg_1", kind = "text", text = "Hello wor")
    private val reasoningStream = AssistantStreamSnapshot(id = "msg_1:0", messageId = "msg_1", kind = "reasoning", text = "Let me")

    @Test
    fun `final text block with the streamed prefix settles`() {
        assertTrue(settlesAssistantStream(assistant("msg_1", """{"type":"text","text":"Hello world"}"""), textStream))
    }

    @Test
    fun `final thinking block settles a reasoning stream`() {
        assertTrue(
            settlesAssistantStream(assistant("msg_1", """{"type":"thinking","thinking":"Let me check"}"""), reasoningStream)
        )
        assertFalse(
            settlesAssistantStream(assistant("msg_1", """{"type":"text","text":"Let me check"}"""), reasoningStream)
        )
    }

    @Test
    fun `other messages and other blocks do not settle`() {
        // Another API message.
        assertFalse(settlesAssistantStream(assistant("msg_2", """{"type":"text","text":"Hello world"}"""), textStream))
        // A second text block of the same message: different text.
        assertFalse(settlesAssistantStream(assistant("msg_1", """{"type":"text","text":"Done."}"""), textStream))
        // A user message.
        val user = HapiJson.parseToJsonElement("""{"role":"user","content":{"type":"text","text":"Hello wor"}}""")
        assertFalse(settlesAssistantStream(user, textStream))
        assertFalse(settlesAssistantStream(null, textStream))
    }
}
