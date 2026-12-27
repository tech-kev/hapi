package app.hapi.companion.feature.chat.quota

import app.hapi.data.api.ChatSessionApi
import app.hapi.data.api.MessagesQuery
import app.hapi.protocol.wire.AgentQuotaAccount
import app.hapi.protocol.wire.AgentQuotaBucket
import app.hapi.protocol.wire.AgentQuotasResponse
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UploadFileResponse
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** Web `AgentQuotaStatus.tsx` twins and the chat's quota polling (SOF-99). */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ChatQuotaTest {

    private fun bucket(
        window: String?,
        used: Double,
        resetsAt: Long? = null,
        group: String? = null,
    ) = AgentQuotaBucket(
        label = window ?: "x",
        remainingPercent = 100 - used,
        usedPercent = used,
        resetsAt = resetsAt,
        id = "${group ?: ""}$window",
        group = group,
        window = window,
    )

    private fun response(status: String, vararg buckets: AgentQuotaBucket, agent: String = "claude", stale: Boolean = false) =
        AgentQuotasResponse(
            accounts = listOf(
                AgentQuotaAccount(agent, true, status, buckets.toList(), stale = stale, bucketsUpdatedAt = 7),
            ),
            fetchedAt = 1,
        )

    @Test
    fun `selects the 5h then weekly account-wide windows of the session flavor`() {
        val quotas = response(
            "ok",
            bucket("weekly", 10.0),
            bucket("weekly", 5.0, group = "opus"),
            bucket("5h", 42.0, resetsAt = 9_000),
        )
        assertEquals(listOf("5h", "weekly"), ChatQuota.composerBuckets(quotas, "claude").map { it.window })
        assertNull(ChatQuota.composerBuckets(quotas, "claude").firstOrNull { it.group != null })
        assertEquals(9_000L, ChatQuota.limitResetAt(quotas, "claude"))
        assertTrue(ChatQuota.composerBuckets(quotas, "codex").isEmpty())
        assertTrue(ChatQuota.composerBuckets(null, "claude").isEmpty())
        assertTrue(ChatQuota.composerBuckets(quotas, null).isEmpty())
    }

    @Test
    fun `a full weekly window moves the limit reset to the weekly reset (SOF-119)`() {
        val now = 1_000L
        // 5h unused (no reset), weekly full: the weekly reset.
        assertEquals(
            50_000L,
            ChatQuota.limitResetAt(response("ok", bucket("5h", 0.0), bucket("weekly", 100.0, resetsAt = 50_000)), "claude", now),
        )
        // Both ahead: the later one.
        assertEquals(
            60_000L,
            ChatQuota.limitResetAt(
                response("ok", bucket("5h", 100.0, resetsAt = 60_000), bucket("weekly", 100.0, resetsAt = 50_000)),
                "claude",
                now,
            ),
        )
        // Weekly not full: the 5h reset as before.
        assertEquals(
            9_000L,
            ChatQuota.limitResetAt(
                response("ok", bucket("5h", 40.0, resetsAt = 9_000), bucket("weekly", 99.0, resetsAt = 50_000)),
                "claude",
                now,
            ),
        )
        // Weekly reset already passed: back to the 5h window.
        assertNull(
            ChatQuota.limitResetAt(response("ok", bucket("5h", 0.0), bucket("weekly", 100.0, resetsAt = 500)), "claude", now),
        )
    }

    @Test
    fun `a failed probe counts only when the hub kept the last windows (SOF-95)`() {
        assertEquals(1, ChatQuota.composerBuckets(response("error", bucket("5h", 1.0), stale = true), "claude").size)
        assertTrue(ChatQuota.composerBuckets(response("error"), "claude").isEmpty())
        assertTrue(ChatQuota.composerBuckets(response("unauthenticated", bucket("5h", 1.0)), "claude").isEmpty())
    }

    @Test
    fun `compact countdown keeps the two most significant units`() {
        val minute = 60_000L
        assertEquals("35m", ChatQuota.formatCompactCountdown(35 * minute))
        assertEquals("1m", ChatQuota.formatCompactCountdown(10_000))
        assertEquals("2h13m", ChatQuota.formatCompactCountdown((2 * 60 + 13) * minute))
        assertEquals("2h", ChatQuota.formatCompactCountdown(2 * 60 * minute))
        assertEquals("2d14h", ChatQuota.formatCompactCountdown((2 * 24 * 60 + 14 * 60 + 5) * minute))
        // Minutes round up: 59.5 minutes is still "60m" → "1h".
        assertEquals("1h", ChatQuota.formatCompactCountdown(59 * minute + 30_000))
    }

    @Test
    fun `segments show the countdown only while the reset lies ahead`() {
        val now = 1_000_000L
        assertEquals("5h 42% (2h)", ChatQuota.segment(bucket("5h", 42.4, resetsAt = now + 2 * 3_600_000L), now))
        assertEquals("7d 11%", ChatQuota.segment(bucket("weekly", 10.6, resetsAt = now - 1), now))
        assertEquals("7d 0%", ChatQuota.segment(bucket("weekly", 0.0), now))
    }

    @Test
    fun `tone escalates on the smallest remaining share`() {
        assertEquals(QuotaTone.Normal, ChatQuota.tone(listOf(bucket("5h", 50.0))))
        assertEquals(QuotaTone.Elevated, ChatQuota.tone(listOf(bucket("5h", 10.0), bucket("weekly", 85.0))))
        assertEquals(QuotaTone.Critical, ChatQuota.tone(listOf(bucket("5h", 96.0))))
    }

    @Test
    fun `poller refetches on its interval and keeps the last value when a refetch fails`() = runTest {
        val api = QuotaApi()
        val first = response("ok", bucket("5h", 10.0, resetsAt = 5_000))
        api.answers += Result.success(first)
        api.answers += Result.failure(IOException("offline"))
        val poller = ChatQuotaPoller(api, backgroundScope, intervalMs = 1_000)

        poller.watch("m1")
        runCurrent()
        assertEquals(first, poller.state.value.response)
        assertFalse(poller.state.value.lastFetchFailed)

        advanceTimeBy(1_001)
        runCurrent()
        assertEquals(listOf("m1", "m1"), api.calls)
        assertEquals(first, poller.state.value.response)
        assertTrue(poller.state.value.lastFetchFailed)

        // Same machine: no extra fetch; a stop halts polling.
        poller.watch("m1")
        poller.stop()
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(2, api.calls.size)
    }

    @Test
    fun `switching machines drops the old numbers and null stops polling`() = runTest {
        val api = QuotaApi()
        api.answers += Result.success(response("ok", bucket("5h", 10.0)))
        val poller = ChatQuotaPoller(api, backgroundScope, intervalMs = 1_000)
        poller.watch("m1")
        runCurrent()
        assertEquals(1, poller.state.value.response?.accounts?.size)

        api.answers += Result.failure(IOException("down"))
        poller.watch("m2")
        runCurrent()
        assertNull(poller.state.value.response)
        assertTrue(poller.state.value.lastFetchFailed)

        poller.watch(null)
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(listOf("m1", "m2"), api.calls)
        assertNull(poller.state.value.response)
    }
}

/** Scripted [ChatSessionApi]: only the quota route answers; empty script = empty response. */
private class QuotaApi : ChatSessionApi {
    val answers = ArrayDeque<Result<AgentQuotasResponse>>()
    val calls = mutableListOf<String>()

    override suspend fun getMachineAgentQuotas(machineId: String): AgentQuotasResponse {
        calls += machineId
        return (answers.removeFirstOrNull() ?: Result.success(AgentQuotasResponse())).getOrThrow()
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

    private fun unused(): Nothing = error("not used by the quota tests")
}
