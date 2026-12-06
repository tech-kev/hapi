package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.data.api.ChatSessionApi
import app.hapi.protocol.wire.ForkPreviewResponse
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the fork/rewind dialogs show (web `useForkFlow` state). */
data class ForkFlowUi(
    /** `current` | `message` | `rewind`; null while closed. */
    val intent: String? = null,
    val messageLocalId: String? = null,
    /** A preview request is in flight. */
    val loading: Boolean = false,
    /** The fork/rewind call is in flight. */
    val confirming: Boolean = false,
    val preview: ForkPreviewView? = null,
    /** Preview failure; the error dialog shows it. */
    val errorMessage: String? = null,
    /** The failure was connect-level (no hub answer): retry makes sense. */
    val errorRetryable: Boolean = false,
    /** Confirm failure, shown inside the still-open preview dialog. */
    val confirmError: String? = null,
    /** The hub has no preview route (404): plain confirm dialog. */
    val legacy: Boolean = false,
    /** The last confirm met `boundary_moved`; the preview was refreshed. */
    val stale: Boolean = false,
    /** Rewind refused as ambiguous but fork-safe: offer "fork here" instead. */
    val rewindFallbackLocalId: String? = null,
) {
    val rewind: Boolean get() = intent == "rewind"

    /** The flow holds a dialog on screen. */
    val open: Boolean get() = loading || preview != null || errorMessage != null || legacy
}

/**
 * One fork/rewind flow for the chat (web `useForkFlow`): ask the hub for a
 * preview, show it, confirm with the boundary token. A 409 `boundary_moved`
 * refreshes the preview in place and asks again; a 404 (older hub) falls
 * back to the plain confirm; a rewind refused as
 * `ambiguous_native_boundary_fork_safe` offers forking at that point.
 * While open, a start or stop of the running turn re-asks the preview, so
 * the shown boundary never outlives the state it was taken from.
 */
class ForkFlowController(
    private val sessionId: String,
    private val api: ChatSessionApi,
    private val scope: CoroutineScope,
    /** The source's live thinking flag. */
    private val isThinking: () -> Boolean,
    /** `capabilities.conversationHistory.forkLatestCompleted` (legacy fork while running). */
    private val supportsLatestCompleted: () -> Boolean,
    /** A child session exists: open it. */
    private val onForked: (childSessionId: String) -> Unit,
    /** The source was cut at [messageLocalId]: reload its transcript. */
    private val onRewound: suspend (messageLocalId: String) -> Unit,
) {
    private val mutableState = MutableStateFlow(ForkFlowUi())
    val state: StateFlow<ForkFlowUi> = mutableState.asStateFlow()

    private val requestSeq = AtomicLong(0)
    private val confirming = AtomicBoolean(false)
    @Volatile private var response: ForkPreviewResponse? = null
    @Volatile private var lastThinking: Boolean? = null

    fun openFork(messageLocalId: String?) {
        if (confirming.get()) return
        fetchPreview(if (messageLocalId != null) "message" else "current", messageLocalId, stale = false)
    }

    fun openRewind(messageLocalId: String) {
        if (confirming.get()) return
        fetchPreview("rewind", messageLocalId, stale = false)
    }

    fun close() {
        if (confirming.get()) return
        requestSeq.incrementAndGet()
        response = null
        mutableState.update { ForkFlowUi(rewindFallbackLocalId = it.rewindFallbackLocalId) }
    }

    /** Re-run the request behind the error dialog. */
    fun retry() {
        val current = mutableState.value
        val intent = current.intent ?: return
        fetchPreview(intent, current.messageLocalId, stale = current.stale)
    }

    fun dismissRewindFallback() {
        mutableState.update { it.copy(rewindFallbackLocalId = null) }
    }

    /** "Fork here" after an ambiguous rewind: the regular fork preview at that point. */
    fun acceptRewindFallback() {
        val localId = mutableState.value.rewindFallbackLocalId ?: return
        mutableState.update { it.copy(rewindFallbackLocalId = null) }
        openFork(localId)
    }

    /** Feed every thinking value; an edge while open re-asks the preview. */
    fun onThinkingChanged(thinking: Boolean) {
        val previous = lastThinking
        lastThinking = thinking
        if (previous == null || previous == thinking || confirming.get()) return
        val current = mutableState.value
        val intent = current.intent ?: return
        if (current.preview == null && !current.loading && !current.legacy) return
        fetchPreview(intent, current.messageLocalId, stale = current.stale)
    }

    private fun fetchPreview(intent: String, messageLocalId: String?, stale: Boolean) {
        val seq = requestSeq.incrementAndGet()
        mutableState.update {
            it.copy(
                intent = intent,
                messageLocalId = messageLocalId,
                loading = true,
                errorMessage = null,
                errorRetryable = false,
                confirmError = null,
                stale = stale,
            )
        }
        scope.launch {
            try {
                val answer = api.forkPreview(sessionId, intent, messageLocalId)
                if (seq != requestSeq.get()) return@launch
                response = answer
                val view = buildForkPreviewView(answer)
                mutableState.update { it.copy(loading = false, preview = view, legacy = false) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                if (seq != requestSeq.get()) return@launch
                response = null
                if (error is ApiError && error.status == 404) {
                    // Older hub without the preview route: plain confirm.
                    mutableState.update { it.copy(loading = false, preview = null, legacy = true) }
                    return@launch
                }
                mutableState.update {
                    it.copy(
                        loading = false,
                        preview = null,
                        errorMessage = shortErrorMessage(error) ?: "",
                        errorRetryable = error !is ApiError,
                    )
                }
            }
        }
    }

    /** Confirm the shown preview (or the legacy dialog). */
    fun confirm() {
        val current = mutableState.value
        val intent = current.intent ?: return
        if (current.loading) return
        if (!current.legacy && response == null) return
        if (!confirming.compareAndSet(false, true)) return
        val localId = current.messageLocalId
        val preview = response
        mutableState.update { it.copy(confirming = true, confirmError = null) }
        scope.launch {
            try {
                if (intent == "rewind") {
                    api.rewindConversation(sessionId, localId!!, preview?.boundary.takeUnless { current.legacy })
                    finish()
                    onRewound(localId)
                    return@launch
                }
                val result = if (current.legacy) {
                    // Old hub: derive the mode client-side like the pre-preview dialog.
                    if (localId == null && isThinking() && supportsLatestCompleted()) {
                        api.forkConversation(sessionId, null, latestCompleted = true)
                    } else {
                        api.forkConversation(sessionId, localId)
                    }
                } else {
                    api.forkConversation(
                        sessionId,
                        messageLocalId = if (intent == "message") localId else null,
                        latestCompleted = preview?.mode == "latestCompleted",
                        boundary = preview?.boundary,
                    )
                }
                finish()
                onForked(result.sessionId)
            } catch (cancellation: CancellationException) {
                confirming.set(false)
                throw cancellation
            } catch (error: Exception) {
                confirming.set(false)
                when {
                    error is ApiError && error.code == "boundary_moved" && !current.legacy -> {
                        mutableState.update { it.copy(confirming = false) }
                        fetchPreview(intent, localId, stale = true)
                    }
                    intent == "rewind" && error is ApiError && error.code == "ambiguous_native_boundary_fork_safe" -> {
                        requestSeq.incrementAndGet()
                        response = null
                        mutableState.value = ForkFlowUi(rewindFallbackLocalId = localId)
                    }
                    else -> mutableState.update {
                        it.copy(confirming = false, confirmError = shortErrorMessage(error) ?: "")
                    }
                }
            }
        }
    }

    private fun finish() {
        requestSeq.incrementAndGet()
        response = null
        confirming.set(false)
        mutableState.value = ForkFlowUi()
    }
}
