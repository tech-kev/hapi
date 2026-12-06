package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/**
 * Ein Treffer der Suche in einer Session (`SessionContentMatch` in
 * `shared/src/apiTypes.ts`, SOF-68). [messageId] ist die gespeicherte
 * Nachricht, zu der gesprungen wird; [snippet] ist reiner Text rund um den
 * Treffer.
 */
@Serializable
data class SessionContentMatch(
    val messageId: String,
    /** `'user' | 'assistant'`. */
    val role: String,
    val seq: Long = 0,
    /** Epoch-Millisekunden. */
    val createdAt: Long = 0,
    val snippet: String = "",
    val truncated: Boolean = false,
)

/**
 * `GET /api/sessions/:id/content-search` (`SessionContentMatchesResponse`):
 * [total] zählt alle Treffer, auch jenseits von `limit`.
 */
@Serializable
data class SessionContentMatchesResponse(
    val matches: List<SessionContentMatch> = emptyList(),
    val total: Int = 0,
    val hasPotentiallyIncompleteResults: Boolean = false,
)
