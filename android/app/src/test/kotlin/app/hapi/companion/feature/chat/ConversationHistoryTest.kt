package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.AgentEvent
import app.hapi.protocol.chat.AgentEventBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.wire.ConversationHistoryCapabilities
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.ForkPreviewCounts
import app.hapi.protocol.wire.ForkPreviewResponse
import app.hapi.protocol.wire.SessionCapabilities
import app.hapi.protocol.wire.SessionMetadata
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * SOF-99 part 2: fork / rewind / branch gating at message boundaries (web
 * `UserMessage` / `AssistantMessage` + `findLatestCompletedBoundaryId` +
 * `resolveAssistantForkPoints`) and the compact fork preview view.
 */
class ConversationHistoryTest {

    private fun user(id: String, at: Long, invoked: Boolean = true) = UserTextBlock(
        id = id, localId = "local-$id", createdAt = at, invokedAt = if (invoked) at else null,
        text = "prompt $id", attachments = null, status = null, originalText = null, meta = null,
    )

    private fun agent(id: String, at: Long) = AgentTextBlock(
        id = id, localId = null, createdAt = at, invokedAt = at, text = "answer $id", meta = null,
    )

    private fun event(id: String, at: Long) = AgentEventBlock(
        id = id, createdAt = at, invokedAt = at, model = null,
        event = AgentEvent.Switch(raw = buildJsonObject { put("type", "agent_switch") }), meta = null,
    )

    private fun metadata(
        points: Map<String, Boolean> = emptyMap(),
        forkCurrent: Boolean = true,
        forkAtMessage: Boolean = true,
        rewind: Boolean = true,
        diverged: Boolean? = null,
        machineId: String? = "m1",
    ) = SessionMetadata(
        path = "/w", host = "h", flavor = "claude", machineId = machineId,
        capabilities = SessionCapabilities(
            conversationHistory = ConversationHistoryCapabilities(
                forkCurrent = forkCurrent, forkAtMessage = forkAtMessage, rewindToMessage = rewind,
            ),
        ),
        conversationHistoryPoints = points,
        conversationHistoryDiverged = diverged,
    )

    private fun gate(
        metadata: SessionMetadata?,
        active: Boolean = true,
        thinking: Boolean = false,
        controlled: Boolean = false,
        browsing: Boolean = false,
    ) = HistoryGateInput(metadata, active, thinking, null, controlled, browsing)

    private val transcript: List<VisibleChatBlock> =
        listOf(user("u1", 100), agent("a1", 200), user("u2", 300), agent("a2", 400), agent("a3", 500))

    @Test
    fun `latest boundary is the head of the last assistant run`() {
        assertEquals("a2", findLatestCompletedBoundaryId(transcript, isRunning = false, activeTurnStartedAt = null))
    }

    @Test
    fun `a running turn excludes the active prompt and its answer`() {
        assertEquals("a1", findLatestCompletedBoundaryId(transcript, isRunning = true, activeTurnStartedAt = null))
        assertEquals("a1", findLatestCompletedBoundaryId(transcript, isRunning = true, activeTurnStartedAt = 300))
        assertNull(findLatestCompletedBoundaryId(listOf(user("u1", 1, invoked = false)), isRunning = true, activeTurnStartedAt = null))
    }

    @Test
    fun `user rows offer fork at a native point and rewind, the latest answer forks the head`() {
        val actions = buildHistoryActions(
            transcript,
            gate(metadata(points = mapOf("local-u1" to true, "local-u2" to true))),
        )
        val u1 = actions.getValue("u1")
        assertEquals("local-u1", u1.forkAtLocalId)
        assertEquals("local-u1", u1.rewindLocalId)
        assertEquals(BranchPoint(messageLocalId = "local-u1"), u1.branch)
        assertFalse(u1.forkCurrent)
        // The first answer forks after itself: at the next prompt's native point.
        assertEquals("local-u2", actions.getValue("a1").forkAtLocalId)
        // The latest run keys by its last block and forks the head.
        val latest = actions.getValue("a3")
        assertTrue(latest.forkCurrent)
        assertEquals(BranchPoint(), latest.branch)
        assertNull(actions["a2"])
    }

    @Test
    fun `no native point means no rewind and no historical fork`() {
        val actions = buildHistoryActions(transcript, gate(metadata()))
        assertNull(actions.getValue("u1").rewindLocalId)
        assertNull(actions.getValue("u1").forkAtLocalId)
        assertNull(actions["a1"])
        assertTrue(actions.getValue("a3").forkCurrent)
    }

    @Test
    fun `events split an answer from the next prompt`() {
        val blocks = listOf(user("u1", 1), agent("a1", 2), event("e1", 3), user("u2", 4), agent("a2", 5))
        val actions = buildHistoryActions(blocks, gate(metadata(points = mapOf("local-u2" to true))))
        assertNull(actions["a1"])
    }

    @Test
    fun `inactive or terminal controlled sessions keep only branch`() {
        val points = mapOf("local-u1" to true)
        for (input in listOf(gate(metadata(points), active = false), gate(metadata(points), controlled = true))) {
            val u1 = buildHistoryActions(transcript, input).getValue("u1")
            assertNull(u1.forkAtLocalId)
            assertNull(u1.rewindLocalId)
            assertEquals(BranchPoint(messageLocalId = "local-u1"), u1.branch)
        }
    }

    @Test
    fun `diverged history or a pending Claude rewind locks everything`() {
        assertTrue(buildHistoryActions(transcript, gate(metadata(mapOf("local-u1" to true), diverged = true))).isEmpty())
        val pending = metadata(mapOf("local-u1" to true)).copy(claudeRewind = JsonPrimitive("x"))
        assertTrue(buildHistoryActions(transcript, gate(pending)).isEmpty())
        assertFalse(canForkSession(gate(pending)))
    }

    @Test
    fun `browsing older pages withholds the current fork`() {
        val actions = buildHistoryActions(transcript, gate(metadata(), browsing = true))
        assertNull(actions["a3"])
    }

    @Test
    fun `session fork needs an idle or completed-fork capable source`() {
        assertTrue(canForkSession(gate(metadata())))
        assertFalse(canForkSession(gate(metadata(), thinking = true)))
        assertFalse(canForkSession(gate(metadata(), active = false)))
        assertFalse(canForkSession(gate(metadata(forkCurrent = false))))
        assertFalse(canForkSession(gate(null)))
    }

    private fun row(id: String, role: String, text: String, at: Long) = DecryptedMessage(
        id = id,
        seq = at,
        localId = null,
        content = buildJsonObject {
            put("role", role)
            put(
                "content",
                if (role == "user") {
                    buildJsonObject { put("type", "text"); put("text", text) }
                } else {
                    buildJsonObject {
                        put("type", "output")
                        put(
                            "data",
                            buildJsonObject {
                                put("type", "assistant")
                                put(
                                    "message",
                                    buildJsonObject {
                                        put(
                                            "content",
                                            kotlinx.serialization.json.buildJsonArray {
                                                add(buildJsonObject { put("type", "text"); put("text", text) })
                                            },
                                        )
                                    },
                                )
                            },
                        )
                    }
                },
            )
        },
        createdAt = at,
    )

    @Test
    fun `preview view compacts kept turns and quotes the boundary once`() {
        val response = ForkPreviewResponse(
            mode = "rewind",
            boundary = buildJsonObject { put("v", 1) },
            keptTail = listOf(row("1", "user", "first   question", 1), row("2", "agent", "first answer", 2)),
            excluded = listOf(row("3", "user", "second question", 3), row("4", "agent", "second answer", 4)),
            counts = ForkPreviewCounts(kept = 2, excluded = 5),
        )
        val view = buildForkPreviewView(response)
        assertEquals(listOf(ForkPreviewTurn(true, "first question"), ForkPreviewTurn(false, "first answer")), view.keptTurns)
        assertEquals("second question", view.boundaryText)
        assertEquals(listOf(ForkPreviewTurn(false, "second answer")), view.excludedTurns)
        assertTrue(view.rewind)
        assertTrue(view.excludedTruncated)
        assertEquals(3, view.excludedHidden)
        assertFalse(view.prefixTruncated)
    }

    @Test
    fun `a plain current fork shows no boundary`() {
        val view = buildForkPreviewView(
            ForkPreviewResponse(mode = "current", boundary = buildJsonObject { put("v", 1) }),
        )
        assertFalse(view.showsBoundary)
        assertTrue(view.keptTurns.isEmpty())
    }
}
