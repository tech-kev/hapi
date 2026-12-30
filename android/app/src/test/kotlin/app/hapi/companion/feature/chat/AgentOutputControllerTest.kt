package app.hapi.companion.feature.chat

import app.hapi.data.api.MessagesApi
import app.hapi.data.api.MessagesQuery
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.ChatBlock
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesPage
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse
import java.io.IOException
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Test

class AgentOutputControllerTest {
    private fun text(seq: Long, value: String) = DecryptedMessage(
        id = "m$seq",
        seq = seq,
        createdAt = seq * 1_000,
        content = buildJsonObject {
            put("role", "agent")
            putJsonObject("content") {
                put("type", "output")
                putJsonObject("data") {
                    put("type", "assistant")
                    put("uuid", "u$seq")
                    put("isSidechain", true)
                    put("parentToolUseId", "call-1")
                    putJsonObject("message") {
                        put("role", "assistant")
                        putJsonArray("content") {
                            addJsonObject { put("type", "text"); put("text", value) }
                        }
                    }
                }
            }
        },
    )

    private class FakeApi : MessagesApi {
        val queries = mutableListOf<MessagesQuery>()
        val responses = ArrayDeque<() -> MessagesResponse>()
        override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse {
            queries += query
            return responses.removeFirst()()
        }
        override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse = error("unused")
        override suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse? = error("unused")
    }

    private fun page(vararg rows: DecryptedMessage, older: Pair<Long, Long>? = null): () -> MessagesResponse = {
        MessagesResponse(
            rows.toList(),
            MessagesPage(
                direction = "latest", limit = 100, epoch = 0, reset = false,
                nextBeforeAt = older?.first, nextBeforeSeq = older?.second, hasMore = older != null,
            ),
        )
    }

    private fun texts(blocks: List<ChatBlock>) = blocks.map { (it as AgentTextBlock).text }

    @Test
    fun `refresh follows the agent and older rows go in front`() = runBlocking {
        val api = FakeApi()
        var published = emptyList<ChatBlock>()
        val controller = AgentOutputController(api, "s1", EmptyCoroutineContext) { published = it }

        api.responses += page(text(5, "five"), older = 5_000L to 5L)
        controller.refresh("call-1")
        assertTrue(controller.state.value.canLoadOlder)

        // A later poll starts further down; the cursor must stay at the first page.
        api.responses += page(text(6, "six"), older = 6_000L to 6L)
        controller.refresh("call-1")
        assertEquals(listOf("five", "six"), texts(controller.state.value.blocks))

        api.responses += page(text(1, "one"))
        controller.loadOlder()
        assertEquals(MessagesQuery.Subagent("call-1", 100, beforeAt = 5_000, beforeSeq = 5), api.queries.last())
        assertEquals(listOf("one", "five", "six"), texts(controller.state.value.blocks))
        assertFalse(controller.state.value.canLoadOlder)
        assertEquals(controller.state.value.blocks, published)
    }

    @Test
    fun `a failure is shown only while there is nothing on screen`() = runBlocking {
        val api = FakeApi()
        val controller = AgentOutputController(api, "s1", EmptyCoroutineContext)
        api.responses += { throw IOException("offline") }
        controller.refresh("call-1")
        assertEquals(AgentOutputStatus.Failed, controller.state.value.status)

        api.responses += page(text(1, "one"))
        controller.refresh("call-1")
        api.responses += { throw IOException("offline") }
        controller.refresh("call-1")
        assertEquals(AgentOutputStatus.Ready, controller.state.value.status)
        assertEquals(listOf("one"), texts(controller.state.value.blocks))

        // Another agent starts empty.
        api.responses += page()
        controller.refresh("call-2")
        assertTrue(controller.state.value.blocks.isEmpty())
    }
}
