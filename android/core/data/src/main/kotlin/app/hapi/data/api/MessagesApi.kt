package app.hapi.data.api

import app.hapi.protocol.wire.MessageContextResponse
import app.hapi.protocol.wire.MessagesResponse
import app.hapi.protocol.wire.QueuedStateResponse

/**
 * One `GET /api/sessions/:id/messages` request. Every variant pages the main
 * thread (`thread=main`) except [Subagent] (SOF-210). The first three variants
 * are the only shapes the reference client's paging issues
 * (`docs/api/client-contract/pagination.md`): the store cannot produce an
 * invalid parameter combination by construction, and the pagination fixture
 * harness asserts these against the recorded `expectedRequests` — `After`
 * always carries the `until` keys (explicitly null on the first catch-up
 * request), the other variants never do.
 */
sealed interface MessagesQuery {
    val limit: Int

    /** Newest page, no cursor. */
    data class Latest(override val limit: Int) : MessagesQuery

    /** Rows strictly older than the compound cursor. */
    data class Before(
        val beforeAt: Long,
        val beforeSeq: Long,
        override val limit: Int,
    ) : MessagesQuery

    /** Tail catch-up: rows strictly newer than the cursor, snapshot-bounded. */
    data class After(
        val afterAt: Long,
        val afterSeq: Long,
        val untilAt: Long?,
        val untilSeq: Long?,
        val epoch: Long,
        override val limit: Int,
    ) : MessagesQuery

    /**
     * One subagent's newest rows (`parentToolUseId`, SOF-210), or the ones
     * before a cursor when both `before` keys are set: history pages
     * carry the main thread only, so an Agent card from history loads its
     * steps through this on demand.
     */
    data class Subagent(
        val parentToolUseId: String,
        override val limit: Int,
        val beforeAt: Long? = null,
        val beforeSeq: Long? = null,
    ) : MessagesQuery
}

/**
 * Minimal seam over the two message endpoints the window store drives —
 * implemented by [HapiApi] in production and by a scripted fake in the
 * pagination fixture harness. Extracted (instead of depending on the concrete
 * [HapiApi]) so the REAL orchestration is what the fixtures replay.
 */
interface MessagesApi {
    /** `GET /api/sessions/:id/messages`. */
    suspend fun getMessages(sessionId: String, query: MessagesQuery): MessagesResponse

    /** `POST /api/sessions/:id/messages/queued-state`. */
    suspend fun getQueuedState(sessionId: String, localIds: List<String>): QueuedStateResponse

    /**
     * `GET /api/sessions/:id/messages/:messageId/context` — a bounded history
     * window centered on one message, or null when the message does not
     * resolve. The gap-recovery sweep re-reads out-of-page merged rows
     * through it (web `getMessageContext`).
     */
    suspend fun getMessageContext(sessionId: String, messageId: String): MessageContextResponse?
}
