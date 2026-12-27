@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.ForkConversationResponse
import app.hapi.protocol.wire.ForkPreviewResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.RewindConversationResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UploadFileResponse
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Web `useForkFlow` twin: preview → confirm with token, boundary_moved, 404 legacy, fork-safe fallback. */
class ForkFlowControllerTest {

    private class Harness(
        val api: HistoryApi,
        val flow: ForkFlowController,
        val forked: MutableList<String>,
        val rewound: MutableList<String>,
    )

    private fun TestScope.harness(thinking: Boolean = false, latestCompleted: Boolean = false): Harness {
        val api = HistoryApi()
        val forked = mutableListOf<String>()
        val rewound = mutableListOf<String>()
        val flow = ForkFlowController(
            sessionId = "s1",
            api = api,
            scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler)),
            isThinking = { thinking },
            supportsLatestCompleted = { latestCompleted },
            onForked = { forked += it },
            onRewound = { rewound += it },
        )
        return Harness(api, flow, forked, rewound)
    }

    private fun token(epoch: Int) = buildJsonObject { put("v", 1); put("epoch", epoch) }

    @Test
    fun `fork at a message previews then confirms with the boundary token`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(1)))
        h.flow.openFork("lm-1")
        assertTrue(h.flow.state.value.loading)
        advanceUntilIdle()
        assertEquals(listOf("message:lm-1"), h.api.previewCalls)
        assertNotNull(h.flow.state.value.preview)

        h.flow.confirm()
        advanceUntilIdle()
        assertEquals(listOf(ForkCall("lm-1", false, token(1))), h.api.forkCalls)
        assertEquals(listOf("child"), h.forked)
        assertFalse(h.flow.state.value.open)
    }

    @Test
    fun `latestCompleted preview forks the head with latestCompleted`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "latestCompleted", boundary = token(2)))
        h.flow.openFork(null)
        advanceUntilIdle()
        assertEquals(listOf("current:null"), h.api.previewCalls)
        h.flow.confirm()
        advanceUntilIdle()
        assertEquals(listOf(ForkCall(null, true, token(2))), h.api.forkCalls)
    }

    @Test
    fun `boundary_moved refreshes the preview and asks again`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(1)))
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(2)))
        h.api.forks += Result.failure(ApiError(409, "boundary_moved", """{"error":"moved","code":"boundary_moved"}"""))
        h.flow.openFork("lm-1")
        advanceUntilIdle()
        h.flow.confirm()
        advanceUntilIdle()
        assertTrue(h.flow.state.value.stale)
        assertNotNull(h.flow.state.value.preview)
        assertEquals(2, h.api.previewCalls.size)
        assertTrue(h.forked.isEmpty())

        h.flow.confirm()
        advanceUntilIdle()
        assertEquals(token(2), h.api.forkCalls.last().boundary)
        assertEquals(listOf("child"), h.forked)
    }

    @Test
    fun `a 404 preview falls back to the legacy confirm`() = runTest {
        val h = harness(thinking = true, latestCompleted = true)
        h.api.previews += Result.failure(ApiError(404, null, "Not Found"))
        h.flow.openFork(null)
        advanceUntilIdle()
        assertTrue(h.flow.state.value.legacy)
        h.flow.confirm()
        advanceUntilIdle()
        assertEquals(listOf(ForkCall(null, true, null)), h.api.forkCalls)
    }

    @Test
    fun `rewind confirms with the token and reloads`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "rewind", boundary = token(3)))
        h.flow.openRewind("lm-2")
        advanceUntilIdle()
        assertTrue(h.flow.state.value.rewind)
        h.flow.confirm()
        advanceUntilIdle()
        assertEquals(listOf<Pair<String, JsonObject?>>("lm-2" to token(3)), h.api.rewindCalls)
        assertEquals(listOf("lm-2"), h.rewound)
    }

    @Test
    fun `ambiguous fork-safe rewind offers forking at that point`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "rewind", boundary = token(3)))
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(4)))
        h.api.rewinds += Result.failure(
            ApiError(409, "ambiguous_native_boundary_fork_safe", """{"error":"x","code":"ambiguous_native_boundary_fork_safe"}"""),
        )
        h.flow.openRewind("lm-2")
        advanceUntilIdle()
        h.flow.confirm()
        advanceUntilIdle()
        assertEquals("lm-2", h.flow.state.value.rewindFallbackLocalId)
        assertNull(h.flow.state.value.preview)

        h.flow.acceptRewindFallback()
        advanceUntilIdle()
        assertEquals("message:lm-2", h.api.previewCalls.last())
        assertNull(h.flow.state.value.rewindFallbackLocalId)
    }

    @Test
    fun `a refused preview shows the hub error, a transport failure can retry`() = runTest {
        val h = harness()
        h.api.previews += Result.failure(
            ApiError(409, "flavor_removed", """{"error":"read-only session","code":"flavor_removed"}"""),
        )
        h.flow.openFork("lm-1")
        advanceUntilIdle()
        assertEquals("read-only session", h.flow.state.value.errorMessage)
        assertFalse(h.flow.state.value.errorRetryable)

        h.api.previews += Result.failure(IOException("offline"))
        h.flow.openFork("lm-1")
        advanceUntilIdle()
        assertTrue(h.flow.state.value.errorRetryable)
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(1)))
        h.flow.retry()
        advanceUntilIdle()
        assertNotNull(h.flow.state.value.preview)
    }

    @Test
    fun `a confirm error keeps the dialog open with the message`() = runTest {
        val h = harness()
        h.api.previews += Result.success(ForkPreviewResponse(mode = "message", boundary = token(1)))
        h.api.forks += Result.failure(ApiError(409, "busy", """{"error":"Session is busy"}"""))
        h.flow.openFork("lm-1")
        advanceUntilIdle()
        h.flow.confirm()
        advanceUntilIdle()
        assertEquals("Session is busy", h.flow.state.value.confirmError)
        assertNotNull(h.flow.state.value.preview)
        assertFalse(h.flow.state.value.confirming)
    }

    @Test
    fun `a thinking edge re-asks an open preview`() = runTest {
        val h = harness()
        h.flow.onThinkingChanged(false)
        h.api.previews += Result.success(ForkPreviewResponse(mode = "current", boundary = token(1)))
        h.api.previews += Result.success(ForkPreviewResponse(mode = "latestCompleted", boundary = token(2)))
        h.flow.openFork(null)
        advanceUntilIdle()
        h.flow.onThinkingChanged(true)
        advanceUntilIdle()
        assertEquals(2, h.api.previewCalls.size)
        assertEquals("latestCompleted", h.flow.state.value.preview?.kind)
    }
}

internal data class ForkCall(val messageLocalId: String?, val latestCompleted: Boolean, val boundary: JsonObject?)

/** Scripted history routes; everything else is unused. */
internal class HistoryApi : ChatSessionApi {
    val previews = ArrayDeque<Result<ForkPreviewResponse>>()
    val forks = ArrayDeque<Result<ForkConversationResponse>>()
    val rewinds = ArrayDeque<Result<RewindConversationResponse>>()
    val previewCalls = mutableListOf<String>()
    val forkCalls = mutableListOf<ForkCall>()
    val rewindCalls = mutableListOf<Pair<String, JsonObject?>>()

    override suspend fun forkPreview(sessionId: String, intent: String, messageLocalId: String?): ForkPreviewResponse {
        previewCalls += "$intent:$messageLocalId"
        return (previews.removeFirstOrNull() ?: error("no preview scripted")).getOrThrow()
    }

    override suspend fun forkConversation(
        sessionId: String,
        messageLocalId: String?,
        latestCompleted: Boolean,
        boundary: JsonObject?,
    ): ForkConversationResponse {
        forkCalls += ForkCall(messageLocalId, latestCompleted, boundary)
        return (forks.removeFirstOrNull() ?: Result.success(ForkConversationResponse("child"))).getOrThrow()
    }

    override suspend fun rewindConversation(sessionId: String, messageLocalId: String, boundary: JsonObject?): RewindConversationResponse {
        rewindCalls += messageLocalId to boundary
        return (rewinds.removeFirstOrNull() ?: Result.success(RewindConversationResponse())).getOrThrow()
    }

    override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse = unused()
    override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse = unused()
    override suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse? = unused()
    override suspend fun uploadFile(sessionId: String, filename: String, contentBase64: String, mimeType: String): UploadFileResponse = unused()
    override suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse = unused()
    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse = unused()
    override suspend fun implementCodexPlan(sessionId: String, planId: String) = unused()
    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest) = unused()
    override suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse = unused()
    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse = unused()
    override suspend fun steerMessage(sessionId: String, messageId: String, immediate: Boolean): SteerQueuedMessageResponse = unused()
    override suspend fun abortSession(sessionId: String) = unused()
    override suspend fun getFeatures(): FeaturesResponse = unused()
    override suspend fun getHubSettings(): HubSettingsResponse = unused()
    override suspend fun setSessionTranslateInput(sessionId: String, enabled: Boolean) = unused()
    override suspend fun resumeSession(sessionId: String, permissionMode: String?): ResumeSessionResponse = unused()
    override suspend fun approvePermission(sessionId: String, requestId: String, options: ApprovePermissionRequest) = unused()
    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) = unused()
    override suspend fun setPermissionMode(sessionId: String, mode: String) = unused()
    override suspend fun setModel(sessionId: String, model: String?) = unused()
    override suspend fun setEffort(sessionId: String, effort: String?) = unused()
    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) = unused()
    override suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse = unused()
    override suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse = unused()
    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?): FileSearchResponse = unused()

    private fun unused(): Nothing = error("not used by the history tests")
}
