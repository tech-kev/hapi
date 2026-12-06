package app.hapi.protocol.wire

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * Fork / rewind / branch wire types (SOF-99, SOF-56, SOF-36):
 * `shared/src/forkBoundary.ts` and the `*ConversationRequestSchema`s in
 * `shared/src/apiTypes.ts`.
 */

/**
 * `POST /api/sessions/:id/fork-preview` (`ForkPreviewRequestSchema`):
 * [intent] `current` | `message` | `rewind`; `message` and `rewind` need
 * [messageLocalId], `current` forbids it.
 */
@Serializable
data class ForkPreviewRequest(
    val intent: String,
    val messageLocalId: String? = null,
)

/**
 * The hub's read-only preview answer. [boundary] is the confirm token
 * (`ForkBoundarySchema`); it is echoed verbatim on confirm, so it stays an
 * opaque object here. Rows are shaped like stored chat messages, so the
 * regular normalize/reduce pipeline can render them.
 */
@Serializable
data class ForkPreviewResponse(
    /** `current` | `message` | `latestCompleted` | `rewind`. */
    val mode: String,
    val boundary: JsonObject,
    val keptTail: List<DecryptedMessage> = emptyList(),
    val excluded: List<DecryptedMessage> = emptyList(),
    val counts: ForkPreviewCounts = ForkPreviewCounts(),
)

@Serializable
data class ForkPreviewCounts(
    val kept: Int = 0,
    val excluded: Int = 0,
)

/**
 * `POST /api/sessions/:id/fork` (`ForkConversationRequestSchema`): no
 * [messageLocalId] forks the current head; [latestCompleted] (never together
 * with [messageLocalId]) forks up to the last finished turn; [boundary] is the
 * preview token (absent = legacy behavior).
 */
@Serializable
data class ForkConversationRequest(
    val messageLocalId: String? = null,
    val latestCompleted: Boolean? = null,
    val boundary: JsonObject? = null,
)

/** `{sessionId}` of the new child session; the source stays untouched. */
@Serializable
data class ForkConversationResponse(
    val sessionId: String,
)

/** `POST /api/sessions/:id/rewind` (`RewindConversationRequestSchema`). */
@Serializable
data class RewindConversationRequest(
    val messageLocalId: String,
    val boundary: JsonObject? = null,
)

/** `{success: true}`; the transcript change also arrives as `messages-invalidated`. */
@Serializable
data class RewindConversationResponse(
    val success: Boolean = true,
)

/**
 * `POST /api/sessions/:id/branch` (`BranchConversationRequestSchema`, strict):
 * a new Claude session that gets the visible text as reference. [requestId]
 * stays the same for an unchanged retry so the hub can recover the child.
 */
@Serializable
data class BranchConversationRequest(
    val requestId: String,
    val agent: String,
    val instruction: String,
    val messageLocalId: String? = null,
    val messageId: String? = null,
    /** `before` | `after`; the hub defaults to `before`. */
    val boundary: String? = null,
    val model: String? = null,
    /** `current` | `worktree`; the hub defaults to `current`. */
    val workspace: String? = null,
)

@Serializable
data class BranchConversationResponse(
    val sessionId: String,
    val warning: String? = null,
)
