package app.hapi.data.api

import app.hapi.protocol.wire.SessionReadStateRequest
import app.hapi.protocol.wire.SessionReadStateResponse
import app.hapi.data.auth.HubUrls
import app.hapi.protocol.wire.AgentAvailabilityResponse
import app.hapi.protocol.wire.AgentQuotasResponse
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.CancelScheduledStopResponse
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.ScheduledStopResponse
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.SessionTaskDeleteResponse
import app.hapi.protocol.wire.SessionTaskListResponse
import app.hapi.protocol.wire.SessionTaskResponse
import app.hapi.protocol.wire.SessionTaskRunListResponse
import app.hapi.protocol.wire.SetScheduledStopRequest
import app.hapi.protocol.wire.UpdateSessionTaskRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.RestartRunnerResponse
import app.hapi.protocol.wire.ClaudeModelsResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadRequest
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.DenyPermissionRequest
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.ForceStopResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.GrokModelsResponse
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HubHealthResponse
import app.hapi.protocol.wire.LoginRequest
import app.hapi.protocol.wire.PasskeyLoginVerifyRequest
import app.hapi.protocol.wire.RefreshRequest
import app.hapi.protocol.wire.ListDirectoryResponse
import app.hapi.protocol.wire.MachineListDirectoryRequest
import app.hapi.protocol.wire.MachineListDirectoryResponse
import app.hapi.protocol.wire.MachinePathsExistsRequest
import app.hapi.protocol.wire.MachinePathsExistsResponse
import app.hapi.protocol.wire.MachinesResponse
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateRequest
import app.hapi.protocol.wire.QueuedStateResponse
import app.hapi.protocol.wire.RegisterDeviceRequest
import app.hapi.protocol.wire.RenameMachineRequest
import app.hapi.protocol.wire.RenameSessionRequest
import app.hapi.protocol.wire.SetSessionTranslateInputRequest
import app.hapi.protocol.wire.FeaturesResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.WebSettingsResponse
import app.hapi.protocol.wire.ReopenSessionResponse
import app.hapi.protocol.wire.ResumeSessionRequest
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.ScratchlistEntriesResponse
import app.hapi.protocol.wire.ScratchlistEntryCreateRequest
import app.hapi.protocol.wire.ScratchlistEntryResponse
import app.hapi.protocol.wire.ScratchlistEntryUpdateRequest
import app.hapi.protocol.wire.ScratchlistLimitsResponse
import app.hapi.protocol.wire.ScratchlistUploadResponse
import app.hapi.protocol.wire.SESSION_EXPORT_SCHEMA_VERSION
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SessionContentMatchesResponse
import app.hapi.protocol.wire.SessionCostResponse
import app.hapi.protocol.wire.SessionExportResponse
import app.hapi.protocol.wire.SessionResponse
import app.hapi.protocol.wire.SessionsResponse
import app.hapi.protocol.wire.SetSessionPinRequest
import app.hapi.protocol.wire.SkillsResponse
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SpawnResponse
import app.hapi.protocol.wire.SpawnSessionRequest
import app.hapi.protocol.wire.SqliteStorageUsageResponse
import app.hapi.protocol.wire.SteerQueuedMessageRequest
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UnregisterDeviceRequest
import app.hapi.protocol.wire.UpdateSessionSummaryRequest
import app.hapi.protocol.wire.UploadFileRequest
import app.hapi.protocol.wire.UploadFileResponse
import app.hapi.protocol.wire.UsageQuotasResponse
import app.hapi.protocol.wire.UsageSummaryResponse
import app.hapi.protocol.wire.VisibilityRequest
import app.hapi.data.net.CountingRequestBody
import app.hapi.protocol.wire.BranchConversationRequest
import app.hapi.protocol.wire.BranchConversationResponse
import app.hapi.protocol.wire.ForkConversationRequest
import app.hapi.protocol.wire.ForkConversationResponse
import app.hapi.protocol.wire.ForkPreviewRequest
import app.hapi.protocol.wire.ForkPreviewResponse
import app.hapi.protocol.wire.RewindConversationRequest
import app.hapi.protocol.wire.RewindConversationResponse
import app.hapi.protocol.wire.WorkspaceDeleteRequest
import app.hapi.protocol.wire.WorkspaceUploadAbortRequest
import app.hapi.protocol.wire.WorkspaceWriteResponse
import java.util.concurrent.TimeUnit
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** Raw generated-image payload (`GET /api/sessions/:id/generated-images/:imageId`). */
class GeneratedImage(
    val bytes: ByteArray,
    /** `Content-Type` response header, e.g. `image/png`. */
    val mimeType: String?,
)

/** Raw scratchlist-attachment payload (`GET /api/sessions/:id/scratchlist/attachments/:attachmentId`). */
class ScratchlistAttachmentFile(
    val bytes: ByteArray,
    /** `Content-Type` response header (stored attachment metadata). */
    val mimeType: String?,
)

/**
 * Typed REST surface of one hub — plain OkHttp + kotlinx.serialization
 * ([HapiJson]), one suspend method per endpoint, all funneled through
 * [request]. Paths/queries/bodies per `docs/api/client-contract/rest.md`;
 * `web/src/api/client.ts` is the reference consumer.
 *
 * - [client] carries `AuthInterceptor` + `TokenAuthenticator` (silent 401
 *   re-auth); every `/api` method uses it.
 * - [imageClient] is [client] plus a disk `Cache` for the immutable
 *   generated-image bytes (the hub sends `ETag` + `immutable`, so OkHttp
 *   revalidates with `If-None-Match` and answers 304s from disk).
 * - [authClient] is the bare client: `POST /api/auth` (unauthenticated by
 *   definition, and must not recurse into the authenticator) and `GET /health`
 *   (outside `/api`, no auth).
 *
 * Calls carry graded `callTimeout`s ([HapiCallTimeouts], mirroring the web's
 * `WRITE_REQUEST_TIMEOUT_MS`): message reads 20 s, writes 30 s, archive and
 * delete 120 s, visibility 5 s. Uploads, spawn/resume/reopen/clear and the
 * [longClient] calls wait without a total limit (web `timeoutMs: null`). An
 * expired budget throws [RequestTimedOutException].
 *
 * Non-2xx responses throw [ApiError]. RPC-wrapped endpoints (slash-commands,
 * skills, uploads, list-directory, spawn, …) can also fail with HTTP 200 +
 * `{success: false}` — callers must check the envelope
 * (`docs/api/client-contract/errors.md#rpc-wrapped-endpoints`).
 */
class HapiApi internal constructor(
    baseUrl: HttpUrl,
    private val client: OkHttpClient,
    private val imageClient: OkHttpClient = client,
    private val authClient: OkHttpClient = client,
    internal val callTimeouts: HapiCallTimeouts = HapiCallTimeouts.DEFAULT,
) : ChatSessionApi {
    /** Public production entry point: cleartext hub origins are rejected. */
    constructor(
        hubUrl: String,
        client: OkHttpClient,
        imageClient: OkHttpClient = client,
        authClient: OkHttpClient = client,
    ) : this(
        baseUrl = requireHttpsBaseUrl(hubUrl),
        client = client,
        imageClient = imageClient,
        authClient = authClient,
        callTimeouts = HapiCallTimeouts.DEFAULT,
    )

    private val baseUrl: HttpUrl = baseUrl.newBuilder()
        .encodedPath("/")
        .query(null)
        .fragment(null)
        .build()

    /** [client] with room for the hub's long agent waits (fork, branch, uploads). */
    private val longClient: OkHttpClient by lazy {
        client.newBuilder()
            .readTimeout(LONG_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(LONG_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
    }

    /** Normalized hub origin this instance talks to. */
    val hubUrl: String = baseUrl.toString().removeSuffix("/")

    /** Short-timeout client for `POST /api/visibility` (shares pool & dispatcher). */
    internal val visibilityClient: OkHttpClient = client.newBuilder()
        .callTimeout(callTimeouts.visibilityMs, TimeUnit.MILLISECONDS)
        .build()

    /** Message page / context fetch client (20 s total call timeout, shares pool & dispatcher). */
    internal val messagesClient: OkHttpClient = client.newBuilder()
        .callTimeout(callTimeouts.messagesMs, TimeUnit.MILLISECONDS)
        .build()

    /** Regular write operations client (30 s total call timeout, shares pool & dispatcher). */
    internal val writeClient: OkHttpClient = client.newBuilder()
        .callTimeout(callTimeouts.writeMs, TimeUnit.MILLISECONDS)
        .build()

    /** Auth write operations client (login, refresh, logout; 30 s total call timeout). */
    private val authWriteClient: OkHttpClient = authClient.newBuilder()
        .callTimeout(callTimeouts.writeMs, TimeUnit.MILLISECONDS)
        .build()

    /** Archive / delete client (120 s total call timeout & read timeout, shares pool & dispatcher). */
    internal val archiveClient: OkHttpClient = client.newBuilder()
        .readTimeout(maxOf(client.readTimeoutMillis.toLong(), callTimeouts.archiveMs), TimeUnit.MILLISECONDS)
        .callTimeout(callTimeouts.archiveMs, TimeUnit.MILLISECONDS)
        .build()

    /** Exempt client for uploads and long hub waits (no call timeout, shares pool & dispatcher). */
    internal val exemptClient: OkHttpClient = client.newBuilder()
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    // ---------------------------------------------------------------- core --

    private enum class CallTimeoutTier {
        /**
         * GET uses the passed client as-is; non-GET writes on [client] or
         * [authClient] apply the 30 s write callTimeout. Any other passed
         * client ([longClient]) keeps its own settings.
         */
        DEFAULT,
        /** Message page / context fetches (20 s). */
        MESSAGES,
        /** Archive / delete endpoints (120 s). */
        ARCHIVE,
        /** Visibility heartbeats (5 s). */
        VISIBILITY,
        /** Uploads and long hub waits (exempt from callTimeout). */
        EXEMPT,
    }

    private fun resolveClientAndTimeout(
        method: String,
        base: OkHttpClient,
        tier: CallTimeoutTier,
    ): Pair<OkHttpClient, Long?> = when (tier) {
        CallTimeoutTier.MESSAGES -> messagesClient to callTimeouts.messagesMs
        CallTimeoutTier.ARCHIVE -> archiveClient to callTimeouts.archiveMs
        CallTimeoutTier.VISIBILITY -> visibilityClient to callTimeouts.visibilityMs
        CallTimeoutTier.EXEMPT -> exemptClient to null
        CallTimeoutTier.DEFAULT -> when {
            method.equals("GET", ignoreCase = true) ->
                base to base.callTimeoutMillis.takeIf { it > 0 }?.toLong()
            base === authClient -> authWriteClient to callTimeouts.writeMs
            base === client -> writeClient to callTimeouts.writeMs
            else -> base to base.callTimeoutMillis.takeIf { it > 0 }?.toLong()
        }
    }

    private suspend fun executeRaw(
        method: String,
        url: HttpUrl,
        body: RequestBody?,
        baseClient: OkHttpClient,
        tier: CallTimeoutTier,
    ): String {
        val (callClient, timeoutMs) = resolveClientAndTimeout(method, baseClient, tier)
        val request = Request.Builder().url(url).method(method, body).build()
        val call = callClient.newCall(request)
        val startedNanos = System.nanoTime()
        try {
            return call.await().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) throw ApiError.from(response.code, text)
                text
            }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: IOException) {
            currentCoroutineContext().ensureActive()
            val timedOut = timeoutMs != null && timeoutMs > 0L && (
                (error is InterruptedIOException && error !is SocketTimeoutException && error.message == "timeout") ||
                    (call.isCanceled() && (System.nanoTime() - startedNanos) >= TimeUnit.MILLISECONDS.toNanos(timeoutMs))
                )
            if (timedOut) {
                throw RequestTimedOutException(((timeoutMs!! + 999L) / 1_000L).coerceAtLeast(1L))
            }
            throw error
        }
    }

    /**
     * Shared transport: build → await → status check → decode. `Unit` reads
     * skip decoding (the many `{ok: true}` bodies carry no information beyond
     * 2xx). OkHttp follows the request's `Accept-Encoding: gzip` default, so
     * hub-gzipped JSON is decompressed transparently.
     */
    @Suppress("UNCHECKED_CAST")
    private suspend inline fun <reified T> request(
        method: String,
        url: HttpUrl,
        body: RequestBody? = null,
        client: OkHttpClient = this.client,
        tier: CallTimeoutTier = CallTimeoutTier.DEFAULT,
    ): T {
        val text = executeRaw(method, url, body, client, tier)
        return if (T::class == Unit::class) Unit as T else HapiJson.decodeFromString(text)
    }

    /** URL builder; each segment is percent-encoded (`encodeURIComponent` twin). */
    private fun url(vararg segments: String): HttpUrl.Builder =
        baseUrl.newBuilder().apply { segments.forEach(::addPathSegment) }

    private inline fun <reified T> T.toJsonBody(): RequestBody =
        HapiJson.encodeToString(this).toRequestBody(JSON_MEDIA_TYPE)

    private fun jsonBody(element: JsonElement): RequestBody =
        element.toString().toRequestBody(JSON_MEDIA_TYPE)

    // ------------------------------------------------------ health & auth --

    /** `GET /health` — no auth, outside `/api`. */
    suspend fun health(): HubHealthResponse =
        request("GET", url("health").build(), client = authClient)

    /**
     * `POST /api/auth/login` — the hub's admin account. Returns a 4-hour JWT
     * and the refresh token the app stores (never the password). 401 = wrong
     * credentials, 429 = rate limited, 503 `setup_required` = no account yet.
     */
    suspend fun login(username: String, password: String, totpCode: String? = null): AuthResponse =
        request(
            "POST",
            url("api", "auth", "login").build(),
            LoginRequest(username = username, password = password, client = "android", totpCode = totpCode).toJsonBody(),
            authClient,
        )

    /**
     * `POST /api/auth/passkey/login/options` — WebAuthn request options for
     * Credential Manager, as JSON text. 400 `passkey_unavailable` when the hub
     * URL is not a domain over HTTPS.
     */
    suspend fun passkeyLoginOptions(): String =
        request<JsonObject>("POST", url("api", "auth", "passkey", "login", "options").build(), jsonBody(JsonObject(emptyMap())), authClient)
            .toString()

    /** `POST /api/auth/passkey/login/verify` — trades the passkey assertion for a JWT + refresh token. */
    suspend fun passkeyLoginVerify(authenticationResponseJson: String): AuthResponse =
        request(
            "POST",
            url("api", "auth", "passkey", "login", "verify").build(),
            PasskeyLoginVerifyRequest(
                response = HapiJson.parseToJsonElement(authenticationResponseJson),
                client = "android",
            ).toJsonBody(),
            authClient,
        )

    /** `POST /api/auth/logout` — revokes the refresh token on the hub. */
    suspend fun logout(refreshToken: String) {
        request<Unit>("POST", url("api", "auth", "logout").build(), RefreshRequest(refreshToken).toJsonBody(), authClient)
    }

    // ------------------------------------------------------------ sessions --

    /** `GET /api/sessions` — `order = "updatedAt"` for pure recency. */
    suspend fun getSessions(limit: Int? = null, order: String? = null): SessionsResponse {
        val target = url("api", "sessions").apply {
            limit?.let { addQueryParameter("limit", it.toString()) }
            order?.let { addQueryParameter("order", it) }
        }
        return request("GET", target.build())
    }

    /** `GET /api/sessions/:id`. */
    suspend fun updateSessionReadState(sessionId: String, state: SessionReadStateRequest): SessionReadStateResponse =
        request("PUT", url("api", "sessions", sessionId, "read-state").build(), state.toJsonBody())

    suspend fun getSession(sessionId: String): SessionResponse =
        request("GET", url("api", "sessions", sessionId).build())

    /**
     * `GET /api/sessions/:id/export[?force=true]` — 200 answers either the
     * full payload ([SessionExportResponse.Full], raw element kept for the
     * JSON outlet) or the over-limit warning (unforced requests past the
     * message threshold). The 413 hard cap still throws [ApiError] with code
     * `session_export_too_large`; parse details via
     * [app.hapi.protocol.wire.SessionExportTooLarge.fromBody].
     */
    suspend fun getSessionExport(sessionId: String, force: Boolean = false): SessionExportResponse {
        val target = url("api", "sessions", sessionId, "export").apply {
            if (force) addQueryParameter("force", "true")
        }
        val parsed = SessionExportResponse.from(request<JsonElement>("GET", target.build()))
        if (parsed is SessionExportResponse.Full &&
            parsed.export.schemaVersion != SESSION_EXPORT_SCHEMA_VERSION
        ) {
            // zod's literal(2) rejects mismatches loudly; mirror that.
            throw SerializationException(
                "Unsupported session export schema version ${parsed.export.schemaVersion}",
            )
        }
        return parsed
    }

    /**
     * `GET /api/sessions/:id/messages`. Cursors are `(seq, at)` pairs that
     * always travel together; `epoch` accompanies the `after` cursor and a
     * mismatch makes the hub answer the latest page with `reset: true`
     * (`docs/api/client-contract/pagination.md`). Parameters pass through
     * unvalidated, like the web reference — the hub 400s bad combinations.
     */
    suspend fun getMessages(
        sessionId: String,
        limit: Int? = null,
        beforeSeq: Long? = null,
        beforeAt: Long? = null,
        afterSeq: Long? = null,
        afterAt: Long? = null,
        untilSeq: Long? = null,
        untilAt: Long? = null,
        epoch: Long? = null,
        parentToolUseId: String? = null,
    ): MessagesResponse {
        val target = url("api", "sessions", sessionId, "messages").apply {
            // The chat pages the main thread; subagent rows come live or per
            // Agent card (SOF-210). The hub answers either filter alone.
            if (parentToolUseId != null) {
                addQueryParameter("parentToolUseId", parentToolUseId)
            } else {
                addQueryParameter("thread", "main")
            }
            beforeAt?.let { addQueryParameter("beforeAt", it.toString()) }
            beforeSeq?.let { addQueryParameter("beforeSeq", it.toString()) }
            afterAt?.let { addQueryParameter("afterAt", it.toString()) }
            afterSeq?.let { addQueryParameter("afterSeq", it.toString()) }
            untilAt?.let { addQueryParameter("untilAt", it.toString()) }
            untilSeq?.let { addQueryParameter("untilSeq", it.toString()) }
            epoch?.let { addQueryParameter("epoch", it.toString()) }
            limit?.let { addQueryParameter("limit", it.toString()) }
        }
        return request("GET", target.build(), tier = CallTimeoutTier.MESSAGES)
    }

    /** [MessagesApi] seam over [getMessages] — the window store's transport. */
    override suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse = when (query) {
        is MessagesQuery.Latest -> getMessages(sessionId, limit = query.limit)
        is MessagesQuery.Before -> getMessages(
            sessionId,
            limit = query.limit,
            beforeSeq = query.beforeSeq,
            beforeAt = query.beforeAt,
        )
        is MessagesQuery.After -> getMessages(
            sessionId,
            limit = query.limit,
            afterSeq = query.afterSeq,
            afterAt = query.afterAt,
            untilSeq = query.untilSeq,
            untilAt = query.untilAt,
            epoch = query.epoch,
        )
        is MessagesQuery.Subagent -> getMessages(
            sessionId,
            limit = query.limit,
            beforeSeq = query.beforeSeq,
            beforeAt = query.beforeAt,
            parentToolUseId = query.parentToolUseId,
        )
    }

    /**
     * `GET /api/sessions/:id/messages/:messageId/context` — a bounded history
     * window centered on one message, or null when it does not resolve
     * ([MessagesApi] seam over the same call — the recovery sweep's
     * transport).
     */
    override suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse? =
        request(
            "GET",
            // Main thread around the hit; the hit itself comes back even if it is a subagent row (SOF-210).
            url("api", "sessions", sessionId, "messages", messageId, "context").addQueryParameter("thread", "main").build(),
            tier = CallTimeoutTier.MESSAGES,
        )

    /**
     * `POST /api/sessions/:id/messages` — responds `{ok: true}` only; the
     * message itself arrives via SSE (`message-received`), reconciled by
     * `localId`.
     */
    override suspend fun sendMessage(sessionId: String, message: SendMessageRequest) {
        request<Unit>("POST", url("api", "sessions", sessionId, "messages").build(), message.toJsonBody())
    }

    /** `DELETE /api/sessions/:id/messages/:messageId` — cancel a queued message. */
    override suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse =
        request("DELETE", url("api", "sessions", sessionId, "messages", messageId).build())

    override suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse =
        request("POST", url("api", "sessions", sessionId, "messages", messageId, "retry").build(), EMPTY_JSON)

    /** `POST /api/sessions/:id/messages/:messageId/steer`. */
    override suspend fun steerMessage(sessionId: String, messageId: String, immediate: Boolean): SteerQueuedMessageResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "messages", messageId, "steer").build(),
            if (immediate) SteerQueuedMessageRequest(immediate = true).toJsonBody() else EMPTY_JSON,
        )

    /** `POST /api/sessions/:id/messages/queued-state` — resync optimistic sends after reconnect. */
    override suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "messages", "queued-state").build(),
            QueuedStateRequest(localIds).toJsonBody(),
        )

    /** `POST /api/sessions/:id/clear` — shared sessions; returns an independent root. */
    override suspend fun clearConversation(sessionId: String): ResumeSessionResponse =
        request("POST", url("api", "sessions", sessionId, "clear").build(), EMPTY_JSON, tier = CallTimeoutTier.EXEMPT)

    /** CLI validates the proposal, switches to Default, then queues implementation. */
    override suspend fun implementCodexPlan(sessionId: String, planId: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "codex", "plan", "implement").build(),
            jsonBody(buildJsonObject { put("planId", planId) }),
            tier = CallTimeoutTier.EXEMPT,
        )
    }

    /** `POST /api/sessions/:id/abort` — active sessions only. */
    override suspend fun abortSession(sessionId: String) {
        request<Unit>("POST", url("api", "sessions", sessionId, "abort").build(), EMPTY_JSON)
    }

    /** `POST /api/sessions/:id/force-stop {kill}` (SOF-60) — `{ok, outcome}`. */
    override suspend fun forceStopSession(sessionId: String, kill: Boolean): ForceStopResponse =
        request("POST", url("api", "sessions", sessionId, "force-stop").build(), jsonBody(buildJsonObject { put("kill", kill) }))

    /**
     * `POST /api/sessions/:id/viewed` (SOF-80) — the chat is on screen; the hub
     * withdraws this session's notifications on other devices. No state change.
     */
    suspend fun markSessionViewed(sessionId: String) {
        request<Unit>("POST", url("api", "sessions", sessionId, "viewed").build(), EMPTY_JSON)
    }

    /** `POST /api/sessions/:id/switch` — hand a terminal-controlled session to remote control. */
    suspend fun switchSession(sessionId: String) {
        request<Unit>("POST", url("api", "sessions", sessionId, "switch").build(), EMPTY_JSON)
    }

    /**
     * `POST /api/sessions/:id/resume`. The returned `sessionId` may differ
     * from [sessionId] (superseding spawn) — migrate drafts and navigation.
     */
    override suspend fun resumeSession(sessionId: String, permissionMode: String?): ResumeSessionResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "resume").build(),
            ResumeSessionRequest(permissionMode).toJsonBody(),
            tier = CallTimeoutTier.EXEMPT,
        )

    // -------------------------------------------- conversation history --
    // The hub waits up to 120 s for the agent and up to 90 s for a new
    // session to bind (web: `timeoutMs: null`), longer than [client]'s read
    // timeout — these calls ride [longClient].

    /** `POST /api/sessions/:id/fork-preview` — `{intent, messageLocalId?}`. */
    override suspend fun forkPreview(sessionId: String, intent: String, messageLocalId: String?): ForkPreviewResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "fork-preview").build(),
            ForkPreviewRequest(intent, messageLocalId).toJsonBody(),
            client = longClient,
        )

    /** `POST /api/sessions/:id/fork`; nulls and `latestCompleted=false` are omitted (web `{}` body for the head). */
    override suspend fun forkConversation(
        sessionId: String,
        messageLocalId: String?,
        latestCompleted: Boolean,
        boundary: JsonObject?,
    ): ForkConversationResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "fork").build(),
            ForkConversationRequest(
                messageLocalId = messageLocalId,
                latestCompleted = latestCompleted.takeIf { it },
                boundary = boundary,
            ).toJsonBody(),
            client = longClient,
        )

    /** `POST /api/sessions/:id/rewind` — truncates the session at the boundary. */
    override suspend fun rewindConversation(
        sessionId: String,
        messageLocalId: String,
        boundary: JsonObject?,
    ): RewindConversationResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "rewind").build(),
            RewindConversationRequest(messageLocalId, boundary).toJsonBody(),
            client = longClient,
        )

    /** `POST /api/sessions/:id/branch` (SOF-36) — 400 invalid options, 409 rejected launch. */
    override suspend fun branchConversation(
        sessionId: String,
        request: BranchConversationRequest,
    ): BranchConversationResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "branch").build(),
            request.toJsonBody(),
            client = longClient,
        )

    /** `GET /api/sessions/:id/content-search` — Suche in der Session (SOF-68). */
    override suspend fun searchSessionContent(
        sessionId: String,
        query: String,
        limit: Int,
        order: String,
    ): SessionContentMatchesResponse {
        val target = url("api", "sessions", sessionId, "content-search").apply {
            addQueryParameter("query", query.trim())
            addQueryParameter("limit", limit.toString())
            addQueryParameter("order", order)
        }
        return request("GET", target.build())
    }

    /** `POST /api/sessions/:id/reopen` — same superseding-id caveat as resume; 422 when metadata is incomplete. */
    suspend fun reopenSession(sessionId: String): ReopenSessionResponse =
        request("POST", url("api", "sessions", sessionId, "reopen").build(), EMPTY_JSON, tier = CallTimeoutTier.EXEMPT)

    /** `POST /api/sessions/:id/archive` — 409 for a plain inactive session. */
    suspend fun archiveSession(sessionId: String) {
        request<Unit>("POST", url("api", "sessions", sessionId, "archive").build(), EMPTY_JSON, tier = CallTimeoutTier.ARCHIVE)
    }

    /** `DELETE /api/sessions/:id` — 409 while active (archive first). */
    /** A running session is archived (stopped) by the hub first, then deleted. */
    suspend fun deleteSession(sessionId: String) {
        request<Unit>(
            "DELETE",
            url("api", "sessions", sessionId).addQueryParameter("archive", "1").build(),
            tier = CallTimeoutTier.ARCHIVE,
        )
    }

    /**
     * `PATCH /api/sessions/:id` — rename (1–255 chars). `null` removes the
     * custom name so the session uses its auto-generated title again; it is
     * sent as an explicit `{"name":null}` (HapiJson drops null fields).
     */
    suspend fun renameSession(sessionId: String, name: String?) {
        val body = if (name == null) {
            jsonBody(buildJsonObject { put("name", JsonNull) })
        } else {
            RenameSessionRequest(name).toJsonBody()
        }
        request<Unit>("PATCH", url("api", "sessions", sessionId).build(), body)
    }

    /** `PATCH /api/sessions/:id {translateInput}` — hub-owned per-session input translation. */
    override suspend fun setSessionTranslateInput(sessionId: String, enabled: Boolean) {
        request<Unit>(
            "PATCH",
            url("api", "sessions", sessionId).build(),
            SetSessionTranslateInputRequest(enabled).toJsonBody(),
        )
    }


    /** `GET /api/features`. */
    override suspend fun getFeatures(): FeaturesResponse =
        request("GET", url("api", "features").build())

    /** `GET /api/hub-settings`. */
    override suspend fun getHubSettings(): HubSettingsResponse =
        request("GET", url("api", "hub-settings").build())

    /**
     * `PUT /api/hub-settings {mute:{target,key,until}}` (SOF-39): [until] is
     * an epoch-ms instant, null = until turned off; [unmute] sends
     * `until: 'off'`. Answers the updated settings.
     */
    override suspend fun updateNotificationMute(
        target: String,
        key: String,
        until: Long?,
        unmute: Boolean,
    ): HubSettingsResponse =
        request(
            "PUT",
            url("api", "hub-settings").build(),
            jsonBody(buildJsonObject {
                put("mute", buildJsonObject {
                    put("target", target)
                    put("key", key)
                    when {
                        unmute -> put("until", "off")
                        until == null -> put("until", JsonNull)
                        else -> put("until", until)
                    }
                })
            }),
        )

    /** `PUT /api/hub-settings {continueQueueAfterStop}` (SOF-57). */
    suspend fun updateContinueQueueAfterStop(enabled: Boolean): HubSettingsResponse =
        request(
            "PUT",
            url("api", "hub-settings").build(),
            jsonBody(buildJsonObject { put("continueQueueAfterStop", enabled) }),
        )

    /** `GET /api/sessions/:id/cost` — summed Claude Code cost estimate (SOF-27). */
    override suspend fun getSessionCost(sessionId: String): SessionCostResponse =
        request("GET", url("api", "sessions", sessionId, "cost").build())

    /**
     * `POST /api/sessions/:id/background-tasks/:taskId/stop` (SOF-49) — 409
     * when the CLI could not stop it (`{error}`), 502 on an RPC failure.
     */
    override suspend fun stopBackgroundTask(sessionId: String, taskId: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "background-tasks", taskId, "stop").build(),
            EMPTY_JSON,
            tier = CallTimeoutTier.EXEMPT,
        )
    }

    // ------------------------------------------- session tasks (SOF-65) --

    override suspend fun getSessionTasks(sessionId: String): SessionTaskListResponse =
        request("GET", url("api", "sessions", sessionId, "tasks").build())

    override suspend fun createSessionTask(sessionId: String, request: CreateSessionTaskRequest): SessionTaskResponse =
        request("POST", url("api", "sessions", sessionId, "tasks").build(), jsonBody(request.toJson()))

    override suspend fun updateSessionTask(
        sessionId: String,
        taskId: String,
        request: UpdateSessionTaskRequest,
    ): SessionTaskResponse =
        request("PATCH", url("api", "sessions", sessionId, "tasks", taskId).build(), jsonBody(request.toJson()))

    override suspend fun runSessionTaskNow(sessionId: String, taskId: String): SessionTaskResponse =
        request("POST", url("api", "sessions", sessionId, "tasks", taskId, "run").build(), EMPTY_JSON)

    override suspend fun deleteSessionTask(sessionId: String, taskId: String): SessionTaskDeleteResponse =
        request("DELETE", url("api", "sessions", sessionId, "tasks", taskId).build())

    override suspend fun getSessionTaskHistory(sessionId: String, limit: Int): SessionTaskRunListResponse =
        request(
            "GET",
            url("api", "sessions", sessionId, "tasks", "history")
                .addQueryParameter("limit", limit.coerceIn(1, 200).toString())
                .build(),
        )

    // ------------------------------------------ scheduled stop (SOF-103) --

    override suspend fun getScheduledStop(sessionId: String): ScheduledStopResponse =
        request("GET", url("api", "sessions", sessionId, "scheduled-stop").build())

    override suspend fun setScheduledStop(sessionId: String, trigger: ScheduledStopTrigger): ScheduledStopResponse =
        request(
            "PUT",
            url("api", "sessions", sessionId, "scheduled-stop").build(),
            SetScheduledStopRequest(trigger).toJsonBody(),
        )

    override suspend fun cancelScheduledStop(sessionId: String): CancelScheduledStopResponse =
        request("DELETE", url("api", "sessions", sessionId, "scheduled-stop").build())

    /** `GET /api/web-settings` — settings shared with the web UI. */
    override suspend fun getWebSettings(): WebSettingsResponse =
        request("GET", url("api", "web-settings").build())

    /** `PUT /api/web-settings` — patch: a value sets the key, null removes it. */
    suspend fun updateWebSettings(patch: Map<String, String?>): WebSettingsResponse =
        request(
            "PUT",
            url("api", "web-settings").build(),
            jsonBody(buildJsonObject {
                put("settings", JsonObject(patch.mapValues { (_, value) -> value?.let(::JsonPrimitive) ?: JsonNull }))
            }),
        )

    /** `PATCH /api/sessions/:id/summary` (1–255 chars). */
    suspend fun updateSessionSummary(sessionId: String, text: String) {
        request<Unit>(
            "PATCH",
            url("api", "sessions", sessionId, "summary").build(),
            UpdateSessionSummaryRequest(text).toJsonBody(),
        )
    }

    /** `PUT /api/sessions/:id/pin` — mode `'none' | 'project' | 'global'`. */
    suspend fun setSessionPinMode(sessionId: String, mode: String) {
        request<Unit>("PUT", url("api", "sessions", sessionId, "pin").build(), SetSessionPinRequest(mode).toJsonBody())
    }

    // --------------------------------------------------------- permissions --

    /**
     * `POST /api/sessions/:id/permissions/:requestId/approve`. 404 when the
     * request is no longer pending; 409 `session_inactive` on an inactive
     * session (offer Reopen).
     */
    override suspend fun approvePermission(
        sessionId: String,
        requestId: String,
        options: ApprovePermissionRequest,
    ) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "permissions", requestId, "approve").build(),
            options.toJsonBody(),
        )
    }

    /** `POST /api/sessions/:id/permissions/:requestId/deny`. */
    override suspend fun denyPermission(sessionId: String, requestId: String, decision: String?) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "permissions", requestId, "deny").build(),
            DenyPermissionRequest(decision).toJsonBody(),
        )
    }

    // ------------------------------------------- session config (per flavor) --
    // All respond `{ok: true}`; wrong flavor → 400, apply-failure → 409.
    // Clearing endpoints need an explicit JSON `null`, which HapiJson's
    // `explicitNulls = false` would drop from a DTO — hence raw JsonObjects.

    /** `POST /api/sessions/:id/permission-mode` — allowed set per flavor (`modes.ts`). */
    override suspend fun setPermissionMode(sessionId: String, mode: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "permission-mode").build(),
            jsonBody(buildJsonObject { put("mode", mode) }),
        )
    }

    /** `POST /api/sessions/:id/model` — string id, or null to clear back to the agent default. */
    override suspend fun setModel(sessionId: String, model: String?) {
        setModelElement(sessionId, model?.let(::JsonPrimitive) ?: JsonNull)
    }

    /** `POST /api/sessions/:id/model` — `{provider, modelId}` variant (pi). */
    suspend fun setModel(sessionId: String, provider: String, modelId: String) {
        setModelElement(
            sessionId,
            buildJsonObject {
                put("provider", provider)
                put("modelId", modelId)
            },
        )
    }

    private suspend fun setModelElement(sessionId: String, model: JsonElement) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "model").build(),
            jsonBody(buildJsonObject { put("model", model) }),
        )
    }

    /** `POST /api/sessions/:id/model-reasoning-effort` (codex, opencode) — null clears. */
    override suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "model-reasoning-effort").build(),
            jsonBody(
                buildJsonObject {
                    put("modelReasoningEffort", modelReasoningEffort?.let(::JsonPrimitive) ?: JsonNull)
                }
            ),
        )
    }

    /** `POST /api/sessions/:id/effort` (claude, grok, pi) — null clears. */
    override suspend fun setEffort(sessionId: String, effort: String?) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "effort").build(),
            jsonBody(buildJsonObject { put("effort", effort?.let(::JsonPrimitive) ?: JsonNull) }),
        )
    }

    /** `POST /api/sessions/:id/service-tier` (codex) — `'fast' | 'standard'` (standard = explicit off). */
    suspend fun setServiceTier(sessionId: String, serviceTier: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "service-tier").build(),
            jsonBody(buildJsonObject { put("serviceTier", serviceTier) }),
        )
    }

    /** `POST /api/sessions/:id/collaboration-mode` (codex) — `'default' | 'plan'`. */
    suspend fun setCollaborationMode(sessionId: String, mode: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "collaboration-mode").build(),
            jsonBody(buildJsonObject { put("mode", mode) }),
        )
    }

    /** `POST /api/sessions/:id/copilot-agent-mode` (copilot). */
    suspend fun setCopilotAgentMode(sessionId: String, mode: String) {
        request<Unit>(
            "POST",
            url("api", "sessions", sessionId, "copilot-agent-mode").build(),
            jsonBody(buildJsonObject { put("mode", mode) }),
        )
    }

    /**
     * `GET /api/sessions/:id/codex-models` — active codex session's model
     * catalog (RPC-wrapped: check `success`; 400 on other flavors).
     */
    override suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse =
        request("GET", url("api", "sessions", sessionId, "codex-models").build())

    // ------------------------------------------------- commands & skills --

    /** `GET /api/sessions/:id/slash-commands` (RPC-wrapped: check `success`). */
    override suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse =
        request("GET", url("api", "sessions", sessionId, "slash-commands").build())

    /** `GET /api/sessions/:id/skills` (RPC-wrapped: check `success`). */
    override suspend fun getSkills(sessionId: String): SkillsResponse =
        request("GET", url("api", "sessions", sessionId, "skills").build())

    // ------------------------------------------------------------ machines --

    /** `GET /api/machines` — online machines in the caller's namespace. */
    suspend fun getMachines(): MachinesResponse =
        request("GET", url("api", "machines").build())

    /** `PATCH /api/machines/:id` — empty [displayName] clears back to the hostname. */
    suspend fun renameMachine(machineId: String, displayName: String) {
        request<Unit>(
            "PATCH",
            url("api", "machines", machineId).build(),
            RenameMachineRequest(displayName).toJsonBody(),
        )
    }

    /**
     * `POST /api/machines/:id/restart-runner` — the skew banner's manual
     * exit: the hub stops a supervised runner so its supervisor relaunches it
     * with the newer on-disk CLI. Fails (HTTP error) when the runner is not
     * supervised or not newer-on-disk.
     */
    suspend fun restartMachineRunner(machineId: String): RestartRunnerResponse =
        request("POST", url("api", "machines", machineId, "restart-runner").build(), EMPTY_JSON)

    /**
     * `POST /api/machines/:id/spawn`. The response discriminates on `type`,
     * not HTTP status — a failed spawn is still HTTP 200 with `type: 'error'`.
     */
    suspend fun spawnSession(machineId: String, spawn: SpawnSessionRequest): SpawnResponse =
        request("POST", url("api", "machines", machineId, "spawn").build(), spawn.toJsonBody(), tier = CallTimeoutTier.EXEMPT)

    /**
     * `GET /api/machines/:id/agent-quotas[?refresh=1]` — the machine's CLI
     * account windows (5h / weekly), cached hub-side; a failed probe keeps
     * the last windows marked `stale` (SOF-95).
     */
    override suspend fun getMachineAgentQuotas(machineId: String): AgentQuotasResponse =
        request("GET", url("api", "machines", machineId, "agent-quotas").build())

    /** Installed/static-configured Agents reported by the selected runner. */
    suspend fun getMachineAgentAvailability(machineId: String): AgentAvailabilityResponse =
        request("GET", url("api", "machines", machineId, "agent-availability").build())

    /** `POST /api/machines/:id/list-directory` (RPC-wrapped: check `success`). */
    suspend fun listMachineDirectory(
        machineId: String,
        path: String,
        includeHidden: Boolean = false,
    ): MachineListDirectoryResponse =
        request(
            "POST",
            url("api", "machines", machineId, "list-directory").build(),
            MachineListDirectoryRequest(path, includeHidden).toJsonBody(),
        )

    /** `POST /api/machines/:id/paths/exists` (≤ 1000 paths). */
    suspend fun checkMachinePathsExist(machineId: String, paths: List<String>): MachinePathsExistsResponse =
        request(
            "POST",
            url("api", "machines", machineId, "paths", "exists").build(),
            MachinePathsExistsRequest(paths).toJsonBody(),
        )

    /**
     * `GET /api/machines/:id/codex-models` — pre-spawn codex model catalog
     * (RPC-wrapped: check `success`). A runner without the machine RPC answers
     * 503 with code `rpc_target_missing` → [ApiError]; callers hide the picker
     * (web ref: `useCodexModels`). Added in B-M3d.
     */
    suspend fun getMachineCodexModels(machineId: String): CodexModelsResponse =
        request("GET", url("api", "machines", machineId, "codex-models").build())

    /**
     * `GET /api/machines/:id/claude-models` — the machine's `claude` model
     * picker with effort levels and default effort (RPC-wrapped: check
     * `success`; web ref: `useClaudeModels`).
     */
    override suspend fun getMachineClaudeModels(machineId: String): ClaudeModelsResponse =
        request("GET", url("api", "machines", machineId, "claude-models").build())

    /**
     * `GET /api/machines/:id/grok-models?cwd=` — directory-scoped Grok probe
     * (RPC-wrapped). Consumed for `autoPermissionModeSupported` (create-form
     * Auto gate, web ref: `useGrokModelsForCwd`); the cwd must exist.
     */
    suspend fun getMachineGrokModelsForCwd(machineId: String, cwd: String): GrokModelsResponse =
        request(
            "GET",
            url("api", "machines", machineId, "grok-models")
                .apply { addQueryParameter("cwd", cwd) }
                .build(),
        )

    // --------------------------------------------------------- git & files --
    // RAW-stdout contract (`docs/api/client-contract/rest.md` "Git & files"):
    // the hub relays git output verbatim inside `GitCommandResponse.stdout`;
    // parsing happens client-side in `app.hapi.protocol.git`. All six are
    // RPC-wrapped — check `success` (HTTP 200 + `{success:false}` is normal).

    /** `GET /api/sessions/:id/git-status` — raw `git status --porcelain=v2 --branch` stdout. */
    suspend fun getGitStatus(sessionId: String): GitCommandResponse =
        request("GET", url("api", "sessions", sessionId, "git-status").build())

    /** `GET /api/sessions/:id/git-diff-numstat?staged=` — raw `git diff --numstat` stdout. */
    suspend fun getGitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse {
        val target = url("api", "sessions", sessionId, "git-diff-numstat")
            .addQueryParameter("staged", staged.toString())
        return request("GET", target.build())
    }

    /** `GET /api/sessions/:id/git-diff-file?path=&staged=` — raw unified diff for one file. */
    suspend fun getGitDiffFile(sessionId: String, path: String, staged: Boolean? = null): GitCommandResponse {
        val target = url("api", "sessions", sessionId, "git-diff-file")
            .addQueryParameter("path", path)
            .apply { staged?.let { addQueryParameter("staged", it.toString()) } }
        return request("GET", target.build())
    }

    /**
     * `GET /api/sessions/:id/file?path=[&maxBytes=]` — `content` is base64;
     * decode before display. [maxBytes] (the hub accepts at most 10 MiB) makes
     * the CLI refuse larger files instead of sending them.
     */
    suspend fun readSessionFile(sessionId: String, path: String, maxBytes: Long? = null): FileReadResponse {
        val target = url("api", "sessions", sessionId, "file")
            .addQueryParameter("path", path)
            .apply { maxBytes?.let { addQueryParameter("maxBytes", it.toString()) } }
        return request("GET", target.build())
    }

    /** `GET /api/sessions/:id/files?query=&limit=` — ripgrep-backed search (limit 1–500, default 200). */
    override suspend fun searchSessionFiles(sessionId: String, query: String, limit: Int?): FileSearchResponse {
        val target = url("api", "sessions", sessionId, "files").apply {
            if (query.isNotEmpty()) addQueryParameter("query", query)
            limit?.let { addQueryParameter("limit", it.toString()) }
        }
        return request("GET", target.build())
    }

    /** `GET /api/sessions/:id/directory?path=` — omitted path lists the session root. */
    suspend fun listSessionDirectory(sessionId: String, path: String? = null): ListDirectoryResponse {
        val target = url("api", "sessions", sessionId, "directory").apply {
            if (!path.isNullOrEmpty()) addQueryParameter("path", path)
        }
        return request("GET", target.build())
    }

    // ------------------------------------------------ workspace writes --
    // SOF-64: files panel upload/delete on the runner. Logical failures are
    // HTTP 200 `{success:false, code?}` (`exists`, `not_regular`, `not_found`,
    // `workspace_unavailable`, `runner_outdated`).

    /**
     * `POST /api/sessions/:id/workspace/upload?dir&name&uploadId&offset&final&overwrite`
     * — one raw chunk (≤ 8 MiB; the web sends 1 MiB). [dir] `""` is the root.
     */
    suspend fun uploadWorkspaceChunk(
        sessionId: String,
        dir: String,
        name: String,
        uploadId: String,
        offset: Long,
        final: Boolean,
        overwrite: Boolean,
        chunk: ByteArray,
    ): WorkspaceWriteResponse {
        val target = url("api", "sessions", sessionId, "workspace", "upload")
            .addQueryParameter("dir", dir)
            .addQueryParameter("name", name)
            .addQueryParameter("uploadId", uploadId)
            .addQueryParameter("offset", offset.toString())
            .addQueryParameter("final", final.toString())
            .addQueryParameter("overwrite", overwrite.toString())
            .build()
        return request("POST", target, chunk.toRequestBody(OCTET_STREAM_MEDIA_TYPE), client = longClient)
    }

    /** `POST /api/sessions/:id/workspace/upload/abort` — drops the hidden staging file. */
    suspend fun abortWorkspaceUpload(sessionId: String, dir: String, name: String, uploadId: String): WorkspaceWriteResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "workspace", "upload", "abort").build(),
            WorkspaceUploadAbortRequest(dir, name, uploadId).toJsonBody(),
        )

    /** `POST /api/sessions/:id/workspace/delete {path}` — regular files only. */
    suspend fun deleteWorkspaceFile(sessionId: String, path: String): WorkspaceWriteResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "workspace", "delete").build(),
            WorkspaceDeleteRequest(path).toJsonBody(),
        )

    // ---------------------------------------------------------- visibility --

    /**
     * `POST /api/visibility` — report foreground/background for the SSE
     * subscription so the hub can suppress redundant push. 404 when the
     * subscription is gone (reconnect will mint a new id).
     */
    suspend fun setVisibility(subscriptionId: String, visibility: String) {
        request<Unit>(
            "POST",
            url("api", "visibility").build(),
            VisibilityRequest(subscriptionId, visibility).toJsonBody(),
            tier = CallTimeoutTier.VISIBILITY,
        )
    }

    // ------------------------------------------------------------- images --

    /**
     * `GET /api/sessions/:id/generated-images/:imageId` — raw bytes. Rides
     * [imageClient]'s disk cache: the image id is an immutable content
     * fingerprint doubling as the `ETag`, so revalidation is a 304 without the
     * CLI round-trip and repeat views are served from disk.
     */
    suspend fun getGeneratedImage(sessionId: String, imageId: String): GeneratedImage {
        val target = url("api", "sessions", sessionId, "generated-images", imageId).build()
        return imageClient.newCall(Request.Builder().url(target).build()).await().use { response ->
            if (!response.isSuccessful) {
                throw ApiError.from(response.code, response.body?.string().orEmpty())
            }
            GeneratedImage(
                bytes = response.body?.bytes() ?: ByteArray(0),
                mimeType = response.header("Content-Type"),
            )
        }
    }

    // ------------------------------------------------------------ uploads --

    /**
     * `POST /api/sessions/:id/upload` — JSON + base64 [contentBase64] (NOT
     * multipart), ≤ 50 MB decoded → 413. The returned `path` feeds the
     * `attachments` of send-message.
     */
    override suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): UploadFileResponse = uploadFile(sessionId, filename, contentBase64, mimeType, onProgress = null)

    /** [uploadFile] reporting bytes written to the socket ([CountingRequestBody]). */
    override suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
        onProgress: ((bytesWritten: Long, totalBytes: Long) -> Unit)?,
    ): UploadFileResponse {
        val rawBody = UploadFileRequest(filename, contentBase64, mimeType).toJsonBody()
        val body = if (onProgress != null) CountingRequestBody(rawBody, onProgress) else rawBody
        return request(
            "POST",
            url("api", "sessions", sessionId, "upload").build(),
            body,
            tier = CallTimeoutTier.EXEMPT,
        )
    }

    /** `POST /api/sessions/:id/upload/delete`. */
    override suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "upload", "delete").build(),
            DeleteUploadRequest(path).toJsonBody(),
        )

    // ---------------------------------------------------- usage & storage --
    // Owner-only dashboards: both 403 unless the JWT namespace is `default`
    // (`docs/api/client-contract/rest.md#usage--storage-owner-only`).

    /**
     * `GET /api/usage/summary?range=7d|30d|all&timeZone=<IANA>` — token-usage
     * dashboard aggregates. The hub validates [timeZone] (400 when invalid)
     * and buckets `daily` by that zone's calendar days.
     */
    suspend fun getUsageSummary(range: String = "7d", timeZone: String = "UTC"): UsageSummaryResponse {
        val target = url("api", "usage", "summary")
            .addQueryParameter("range", range)
            .addQueryParameter("timeZone", timeZone)
        return request("GET", target.build())
    }

    suspend fun getUsageQuotas(refresh: Boolean = false): UsageQuotasResponse {
        val target = url("api", "usage", "quotas")
        if (refresh) target.addQueryParameter("refresh", "1")
        return request("GET", target.build())
    }

    /** `GET /api/storage/sqlite` — hub db/wal/shm file sizes. */
    suspend fun getSqliteStorageUsage(): SqliteStorageUsageResponse =
        request("GET", url("api", "storage", "sqlite").build())

    // --------------------------------------------------------- scratchlist --
    // Per-session operator notes (tiann/hapi#893, B-M4d). Mutations bump
    // `scratchlistUpdatedAt` in the session's SSE patch — a bare refetch
    // trigger for [getScratchlist]. Error codes:
    // `app.hapi.protocol.wire.ScratchlistErrorCodes`.

    /** `GET /api/sessions/:id/scratchlist` — all entries, `createdAt DESC`. */
    suspend fun getScratchlist(sessionId: String): ScratchlistEntriesResponse =
        request("GET", url("api", "sessions", sessionId, "scratchlist").build())

    /**
     * `POST /api/sessions/:id/scratchlist` — 201 with the canonical row; 200
     * when [ScratchlistEntryCreateRequest.entryId] already exists (idempotent
     * retry); 409 `scratchlist_at_cap` at 200 entries.
     */
    suspend fun createScratchlistEntry(
        sessionId: String,
        body: ScratchlistEntryCreateRequest,
    ): ScratchlistEntryResponse =
        request("POST", url("api", "sessions", sessionId, "scratchlist").build(), body.toJsonBody())

    /** `PUT /api/sessions/:id/scratchlist/:entryId` — 404 when the entry is gone. */
    suspend fun updateScratchlistEntry(
        sessionId: String,
        entryId: String,
        body: ScratchlistEntryUpdateRequest,
    ): ScratchlistEntryResponse =
        request("PUT", url("api", "sessions", sessionId, "scratchlist", entryId).build(), body.toJsonBody())

    /** `DELETE /api/sessions/:id/scratchlist/:entryId` — 404 when already gone. */
    suspend fun deleteScratchlistEntry(sessionId: String, entryId: String) {
        request<Unit>("DELETE", url("api", "sessions", sessionId, "scratchlist", entryId).build())
    }

    /** `GET /api/sessions/:id/scratchlist/limits` — attachment size/count/byte budgets. */
    suspend fun getScratchlistLimits(sessionId: String): ScratchlistLimitsResponse =
        request("GET", url("api", "sessions", sessionId, "scratchlist", "limits").build())

    /**
     * `POST /api/sessions/:id/scratchlist/upload` — JSON + base64 (NOT
     * multipart), same body shape as the CLI upload. Over
     * `limits.maxBytesPerFile` → 413 `scratchlist_attachment_too_large`.
     */
    suspend fun uploadScratchlistAttachment(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): ScratchlistUploadResponse =
        request(
            "POST",
            url("api", "sessions", sessionId, "scratchlist", "upload").build(),
            UploadFileRequest(filename, contentBase64, mimeType).toJsonBody(),
            tier = CallTimeoutTier.EXEMPT,
        )

    /**
     * `GET /api/sessions/:id/scratchlist/attachments/:attachmentId` — raw
     * bytes. Rides [imageClient] (auth + disk cache) like generated images;
     * attachment content is immutable per id, so any cache hit is safe.
     */
    suspend fun getScratchlistAttachment(sessionId: String, attachmentId: String): ScratchlistAttachmentFile {
        val target = url("api", "sessions", sessionId, "scratchlist", "attachments", attachmentId).build()
        return imageClient.newCall(Request.Builder().url(target).build()).await().use { response ->
            if (!response.isSuccessful) {
                throw ApiError.from(response.code, response.body?.string().orEmpty())
            }
            ScratchlistAttachmentFile(
                bytes = response.body?.bytes() ?: ByteArray(0),
                mimeType = response.header("Content-Type"),
            )
        }
    }

    /**
     * `DELETE /api/sessions/:id/scratchlist/attachments/:attachmentId` — 409
     * `scratchlist_attachment_in_use` while an entry still references it.
     */
    suspend fun deleteScratchlistAttachment(sessionId: String, attachmentId: String) {
        request<Unit>(
            "DELETE",
            url("api", "sessions", sessionId, "scratchlist", "attachments", attachmentId).build(),
        )
    }

    // ------------------------------------------------------------- devices --

    /** `POST /api/devices/register` (upsert) — FCM contract (`native-companion-contract.md`). */
    suspend fun registerDevice(token: String, deviceId: String, pushKey: String, platform: String = "phone") {
        request<Unit>(
            "POST",
            url("api", "devices", "register").build(),
            RegisterDeviceRequest(token = token, platform = platform, deviceId = deviceId, pushKey = pushKey).toJsonBody(),
        )
    }

    /** `DELETE /api/devices/register` — call on unpair while the JWT is still valid. */
    suspend fun unregisterDevice(token: String) {
        request<Unit>(
            "DELETE",
            url("api", "devices", "register").build(),
            UnregisterDeviceRequest(token).toJsonBody(),
        )
    }

    private companion object {
        fun requireHttpsBaseUrl(raw: String): HttpUrl = HubUrls.normalize(raw)
            ?.toHttpUrl()
            ?: throw IllegalArgumentException("Invalid HTTPS hub URL: $raw")

        val JSON_MEDIA_TYPE = "application/json".toMediaType()
        val OCTET_STREAM_MEDIA_TYPE = "application/octet-stream".toMediaType()

        /** Hub agent waits (120 s) plus session binding (90 s) plus slack. */
        const val LONG_READ_TIMEOUT_SECONDS = 240L

        /** Reusable `{}` body for POSTs whose zod schema is an empty object. */
        val EMPTY_JSON: RequestBody = "{}".toRequestBody(JSON_MEDIA_TYPE)
    }
}

/**
 * Graded per-endpoint OkHttp `callTimeout` budgets for [HapiApi]:
 * - [messagesMs] (20 s): message page / context reads
 * - [writeMs] (30 s): regular write operations
 * - [archiveMs] (120 s): session archive / delete
 * - [visibilityMs] (5 s): visibility heartbeats
 * Uploads and long hub waits are explicitly exempt (`callTimeout = 0`).
 */
internal data class HapiCallTimeouts(
    val messagesMs: Long = MESSAGES_CALL_TIMEOUT_MS,
    val writeMs: Long = WRITE_CALL_TIMEOUT_MS,
    val archiveMs: Long = ARCHIVE_CALL_TIMEOUT_MS,
    val visibilityMs: Long = VISIBILITY_CALL_TIMEOUT_MS,
) {
    companion object {
        const val MESSAGES_CALL_TIMEOUT_MS: Long = 20_000L
        const val WRITE_CALL_TIMEOUT_MS: Long = 30_000L
        const val ARCHIVE_CALL_TIMEOUT_MS: Long = 120_000L
        const val VISIBILITY_CALL_TIMEOUT_MS: Long = 5_000L

        val DEFAULT = HapiCallTimeouts()
    }
}

/** Suspends over [Call.enqueue]; cancelling the coroutine cancels the call. */
internal suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) {
            // Close the response when the coroutine was cancelled in the
            // hand-off window, so the connection is not leaked.
            continuation.resume(response) { _, resp, _ -> resp.close() }
        }

        override fun onFailure(call: Call, e: IOException) {
            if (!continuation.isCancelled) continuation.resumeWithException(e)
        }
    })
    continuation.invokeOnCancellation { cancel() }
}
