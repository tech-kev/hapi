package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/**
 * SOF-58: the text or thinking block Claude is writing right now
 * (`AssistantStreamSchema`, `shared/src/schemas.ts`), carried by the
 * `assistant-stream` SSE event to session subscriptions only.
 *
 * Never a message: no SSE `id`, never replayed, never stored. [text] is
 * cumulative; [id] (`<messageId>:<blockIndex>`) is stable per block;
 * [messageId] is the Claude API message the final row will carry.
 */
@Serializable
data class AssistantStreamSnapshot(
    val id: String,
    val messageId: String,
    /** `'text'` or `'reasoning'` (see [KIND_TEXT] / [KIND_REASONING]). */
    val kind: String,
    val text: String,
) {
    val isReasoning: Boolean get() = kind == KIND_REASONING

    companion object {
        const val KIND_TEXT = "text"
        const val KIND_REASONING = "reasoning"

        /** The schema's limits: non-empty ids and one of the two kinds. */
        fun isValid(snapshot: AssistantStreamSnapshot): Boolean =
            snapshot.id.isNotEmpty() && snapshot.messageId.isNotEmpty() &&
                (snapshot.kind == KIND_TEXT || snapshot.kind == KIND_REASONING)
    }
}
