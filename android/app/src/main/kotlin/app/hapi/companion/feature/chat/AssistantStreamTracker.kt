package app.hapi.companion.feature.chat

import app.hapi.data.sse.EngineEvent
import app.hapi.protocol.chat.settlesAssistantStream
import app.hapi.protocol.wire.AssistantStreamSnapshot
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * SOF-58: the live text/thinking block Claude is writing in this chat (web
 * `assistant-stream-store.ts`), fed from the session SSE pipe.
 *
 * Deliberately outside the message window and the transcript pipeline: a
 * snapshot every ~500 ms must only recompose the one streaming row, and it
 * never becomes a message (outline, search, export and forks only see final
 * messages). Clear rules (`sse.md`): `null`, the final message
 * (`message-received` that [settlesAssistantStream]), `session-ended` /
 * `messages-invalidated` / `session-removed`, and every new handshake.
 *
 * The final message reaches the screen through the window store and the
 * throttled transcript pipeline, so a settle (and the hub's `null` right
 * after it) is applied only once the transcript moved past the revision it
 * had when the message arrived ([awaitRevisionAfter], at most
 * [settleTimeoutMs]): the live row hands over to the final row without a
 * frame where neither shows. Every other clear applies at once.
 */
internal class AssistantStreamTracker(
    private val sessionId: String,
    private val scope: CoroutineScope,
    /** The transcript's current tail revision. */
    private val revision: () -> Long,
    /** Suspends until the transcript's tail revision differs from the given one. */
    private val awaitRevisionAfter: suspend (Long) -> Unit,
    private val settleTimeoutMs: Long = SETTLE_TIMEOUT_MS,
) {
    private val lock = Any()
    private val mutableStream = MutableStateFlow<AssistantStreamSnapshot?>(null)
    private var settleJob: Job? = null

    /** The block being written right now, or null. */
    val stream: StateFlow<AssistantStreamSnapshot?> = mutableStream.asStateFlow()

    /** Feed every event of the session pipe, before it is routed to the stores. */
    fun onEngineEvent(event: EngineEvent) {
        when (event) {
            // Snapshots are never replayed: the hub sends the current one after the handshake.
            is EngineEvent.Handshake -> clear()
            is EngineEvent.Sync -> onSyncEvent(event.event)
        }
    }

    private fun onSyncEvent(event: SyncEvent) {
        when (event) {
            is SyncEvent.AssistantStream -> if (event.sessionId == sessionId) apply(event.stream)
            is SyncEvent.MessageReceived -> if (event.sessionId == sessionId) settleWith(event)
            is SyncEvent.SessionEnded -> if (event.sessionId == sessionId) clear()
            is SyncEvent.MessagesInvalidated -> if (event.sessionId == sessionId) clear()
            is SyncEvent.SessionRemoved -> if (event.sessionId == sessionId) clear()
            else -> Unit
        }
    }

    private fun apply(next: AssistantStreamSnapshot?) = synchronized(lock) {
        if (next == null) {
            // The hub clears right after the final message: a pending settle hands over.
            if (settleJob?.isActive != true) mutableStream.value = null
            return@synchronized
        }
        val current = mutableStream.value
        if (current != null && current.id == next.id && current.kind == next.kind && current.text == next.text) {
            return@synchronized
        }
        settleJob?.cancel()
        settleJob = null
        mutableStream.value = next
    }

    private fun settleWith(event: SyncEvent.MessageReceived) = synchronized(lock) {
        val current = mutableStream.value ?: return@synchronized
        if (settleJob?.isActive == true) return@synchronized
        if (!settlesAssistantStream(event.message.content, current)) return@synchronized
        val mark = revision()
        settleJob = scope.launch {
            withTimeoutOrNull(settleTimeoutMs) { awaitRevisionAfter(mark) }
            synchronized(lock) {
                // A newer block may have started meanwhile; only the settled one goes.
                if (mutableStream.value == current) mutableStream.value = null
            }
        }
    }

    /** Drops the snapshot at once (handshake, invalidation, end, chat closed). */
    fun clear() = synchronized(lock) {
        settleJob?.cancel()
        settleJob = null
        mutableStream.value = null
    }

    companion object {
        /** Longest the live row waits for its final row before it goes anyway. */
        const val SETTLE_TIMEOUT_MS: Long = 1_500
    }
}
