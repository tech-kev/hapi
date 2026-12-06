package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.data.sse.SseEngine
import app.hapi.data.sse.SseRawEvent
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.sse.SseTransport
import app.hapi.data.sse.TransportEvent
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.MessageWindowStores
import app.hapi.data.store.SessionDetailStore
import app.hapi.data.store.StoreSyncTargets
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.ForceStopResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesPage
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.ReopenSessionResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.UploadFileResponse
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

private const val LIVE_SESSION = "sess-live"

// ------------------------------------------------------------------ fakes --

private class LiveSessionStore : SessionDetailStore {
    override val sessions: StateFlow<List<SessionSummary>> = MutableStateFlow(emptyList())
    private val details = MutableStateFlow<Map<String, Session>>(emptyMap())
    var detailToLoad: Session? = null

    fun setDetail(session: Session) {
        details.value = details.value + (session.id to session)
    }

    override fun sessionDetail(sessionId: String): Flow<Session?> = details.map { it[sessionId] }.distinctUntilChanged()
    override fun currentDetail(sessionId: String): Session? = details.value[sessionId]
    override suspend fun loadSessionDetail(sessionId: String): Session {
        val session = detailToLoad ?: throw RuntimeException("no scripted detail")
        setDetail(session)
        return session
    }
    override fun releaseDetail(sessionId: String) {}
    override fun updateDetailLocal(sessionId: String, transform: (Session) -> Session) {
        val current = details.value[sessionId] ?: return
        setDetail(transform(current))
    }
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override suspend fun fullResync() {}
    override fun applySessionEvent(scope: SseSubscriptionKey, event: SyncEvent) {}
    override suspend fun setPinMode(sessionId: String, mode: String) {}
    override suspend fun archiveSession(sessionId: String) {}
    override suspend fun renameSession(sessionId: String, name: String?) {}
    override suspend fun deleteSession(sessionId: String) {}
    override suspend fun reopenSession(sessionId: String) = ReopenSessionResponse(sessionId = sessionId, resumed = true)
}

private class LiveMachineStore : MachineListStore {
    override val machines: StateFlow<List<Machine>> = MutableStateFlow(emptyList())
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override fun applyMachineEvent(event: SyncEvent.MachineUpdated) {}
}

/** Only the stop endpoints are scripted; the rest answers inertly. */
private class LiveTurnApi : ChatSessionApi {
    val calls = MutableStateFlow<List<String>>(emptyList())
    var abortError: Exception? = null
    var forceOutcome = "killed"

    override suspend fun abortSession(sessionId: String) {
        calls.value = calls.value + "abort:$sessionId"
        abortError?.let { throw it }
    }

    override suspend fun forceStopSession(sessionId: String, kill: Boolean): ForceStopResponse {
        calls.value = calls.value + "force:$sessionId:$kill"
        return ForceStopResponse(outcome = forceOutcome)
    }

    override suspend fun getMessages(sessionId: String, query: MessagesQuery) = MessagesResponse(
        messages = emptyList(),
        page = MessagesPage(
            direction = when (query) {
                is MessagesQuery.After -> "after"
                is MessagesQuery.Before -> "before"
                is MessagesQuery.Latest -> "latest"
            },
            limit = 200,
            epoch = 1,
            reset = false,
            hasMore = false,
        ),
    )
    override suspend fun getQueuedState(sessionId: String, localIds: List<String>) =
        QueuedStateResponse(queuedLocalIds = emptyList(), invokedLocalMessages = emptyList())
    override suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse? = null
    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse = error("unused")
    override suspend fun implementCodexPlan(sessionId: String, planId: String) = error("unused")
    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest) {}
    override suspend fun cancelMessage(sessionId: String, messageId: String) = CancelMessageResponse(status = "cancelled")
    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String) =
        RetryIndeterminateMessageResponse(status = "retried", localId = messageId)
    override suspend fun steerMessage(sessionId: String, messageId: String) = SteerQueuedMessageResponse(status = "steered")
    override suspend fun getFeatures() = FeaturesResponse()
    override suspend fun getHubSettings() = HubSettingsResponse()
    override suspend fun setSessionTranslateInput(sessionId: String, enabled: Boolean) {}
    override suspend fun resumeSession(sessionId: String, permissionMode: String?) = ResumeSessionResponse(sessionId = sessionId)
    override suspend fun approvePermission(sessionId: String, requestId: String, options: ApprovePermissionRequest) {}
    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) {}
    override suspend fun setPermissionMode(sessionId: String, mode: String) {}
    override suspend fun setModel(sessionId: String, model: String?) {}
    override suspend fun setEffort(sessionId: String, effort: String?) {}
    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) {}
    override suspend fun getSessionCodexModels(sessionId: String) = CodexModelsResponse(success = false)
    override suspend fun getSlashCommands(sessionId: String) = SlashCommandsResponse(success = false)
    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?) = FileSearchResponse(success = false)
    override suspend fun uploadFile(sessionId: String, filename: String, contentBase64: String, mimeType: String) =
        UploadFileResponse(success = false)
    override suspend fun deleteUpload(sessionId: String, path: String) = DeleteUploadResponse(success = true)
}

/** Transport that hands the test's frames to the session pipe. */
private class FrameTransport : SseTransport {
    val frames = Channel<String>(Channel.UNLIMITED)

    override fun open(url: String, lastEventId: String?) = flow<TransportEvent> {
        emit(TransportEvent.Connected)
        for (frame in frames) emit(TransportEvent.Event(SseRawEvent(id = null, data = frame)))
        awaitCancellation()
    }

    fun handshake(subscriptionId: String = "sub-1") {
        frames.trySend("""{"type":"connection-changed","data":{"status":"connected","subscriptionId":"$subscriptionId","resume":"ok"}}""")
    }
}

private fun liveDetail(thinking: Boolean) = Session(
    id = LIVE_SESSION,
    namespace = "default",
    seq = 1,
    createdAt = 1,
    updatedAt = 1,
    active = true,
    metadata = SessionMetadata(path = "/repo/app", host = "devbox", flavor = "claude"),
    metadataVersion = 1,
    agentStateVersion = 1,
    thinking = thinking,
    thinkingAt = 0,
)

private class LiveHarness(testScope: TestScope, thinking: Boolean = true) {
    val transport = FrameTransport()
    val api = LiveTurnApi()
    val sessionStore = LiveSessionStore().apply { detailToLoad = liveDetail(thinking) }
    private val scope = testScope.backgroundScope
    private val windows = MessageWindowStores(api = api, scope = scope)
    val viewModel = ChatViewModel(
        sessionId = LIVE_SESSION,
        api = api,
        sessionStore = sessionStore,
        machineStore = LiveMachineStore(),
        lastSeenStore = LastSeenStore(scope),
        messageWindows = windows,
        sseEngine = SseEngine(baseUrl = "http://hub.test", transport = transport, tokenProvider = { "jwt" }, scope = scope),
        syncTargets = StoreSyncTargets(sessionStore, LiveMachineStore(), scope, windows),
        scope = scope,
        pipelineDispatcher = StandardTestDispatcher(testScope.testScheduler),
        uiDispatcher = StandardTestDispatcher(testScope.testScheduler),
    )
}

// ------------------------------------------------------------------ tests --

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ChatViewModelLiveTurnTest {

    @Test
    fun `session pipe snapshots reach the stream row and a new handshake drops them`() = runTest {
        val h = LiveHarness(this)
        h.viewModel.start()
        h.transport.handshake()
        h.transport.frames.trySend(
            """{"type":"assistant-stream","sessionId":"$LIVE_SESSION",""" +
                """"stream":{"id":"msg_1:0","messageId":"msg_1","kind":"text","text":"Hello"}}"""
        )
        val stream = h.viewModel.assistantStream.first { it != null }
        assertEquals("Hello", stream?.text)

        h.transport.handshake("sub-2")
        h.viewModel.assistantStream.first { it == null }

        h.transport.frames.trySend(
            """{"type":"assistant-stream","sessionId":"$LIVE_SESSION",""" +
                """"stream":{"id":"msg_1:1","messageId":"msg_1","kind":"reasoning","text":"Hmm"}}"""
        )
        h.viewModel.assistantStream.first { it?.isReasoning == true }
        h.transport.frames.trySend("""{"type":"session-ended","sessionId":"$LIVE_SESSION","reason":"completed"}""")
        h.viewModel.assistantStream.first { it == null }
        h.viewModel.stop()
    }

    @Test
    fun `stop forces at once when the agent cannot be reached`() = runTest {
        val h = LiveHarness(this)
        h.api.abortError = ApiError(503, "rpc_target_missing", """{"error":"No CLI","code":"rpc_target_missing"}""")
        h.viewModel.start()
        runCurrent()

        h.viewModel.abortSession()
        assertEquals(StopPhase.Stopping, h.viewModel.stopNotice.value?.phase)

        // A Claude session with a path may have its process ended.
        h.api.calls.first { "force:$LIVE_SESSION:true" in it }
        h.viewModel.stopNotice.first { it?.phase == StopPhase.Forced }
        assertEquals(listOf("abort:$LIVE_SESSION", "force:$LIVE_SESSION:true"), h.api.calls.value)
        h.viewModel.stop()
    }

    @Test
    fun `stop is over when the hub reports the turn ended`() = runTest {
        val h = LiveHarness(this)
        h.viewModel.start()
        runCurrent()

        h.viewModel.abortSession()
        h.api.calls.first { "abort:$LIVE_SESSION" in it }
        assertEquals(StopPhase.Stopping, h.viewModel.stopNotice.value?.phase)

        h.sessionStore.setDetail(liveDetail(thinking = false))
        h.viewModel.stopNotice.first { it?.phase == StopPhase.Stopped }
        assertEquals(listOf("abort:$LIVE_SESSION"), h.api.calls.value)

        h.viewModel.dismissStopNotice()
        assertNull(h.viewModel.stopNotice.value)
        h.viewModel.stop()
    }
}
