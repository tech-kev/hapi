package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.ChatBlock
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupingOptions
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.buildVisibleChatBlocks
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.chat.visibleBlockRole
import app.hapi.protocol.wire.DecryptedMessage
import app.hapi.protocol.wire.ForkPreviewResponse
import app.hapi.protocol.wire.SessionMetadata

/**
 * Conversation-history actions at message boundaries (SOF-99 part 2,
 * SOF-56, SOF-36): which transcript rows offer Fork, Rewind and Branch, and
 * the compact text view of a hub fork preview. Pure ports of the web's
 * `UserMessage`/`AssistantMessage` gating, `findLatestCompletedBoundaryId`
 * (`assistant-runtime.ts`), `resolveAssistantForkPoints` and
 * `buildForkPreviewView` (`lib/forkPreview.ts`); upstream Android PR #2180
 * carries the same rules.
 */

/** Where a branch starts: a user message, or (both null) the latest completed turn. */
data class BranchPoint(val messageLocalId: String? = null, val messageId: String? = null)

/**
 * History actions of one transcript row. User rows key by their own id,
 * assistant runs by the id of the run's last block (where the response
 * footer sits).
 */
data class MessageHistoryActions(
    /** Fork the current head (the row is the latest completed boundary). */
    val forkCurrent: Boolean = false,
    /** Fork at this native boundary (`conversationHistoryPoints[localId]`). */
    val forkAtLocalId: String? = null,
    /** Rewind this session to this native boundary. */
    val rewindLocalId: String? = null,
    /** Branch with options from here (visible text as reference). */
    val branch: BranchPoint? = null,
) {
    val isEmpty: Boolean
        get() = !forkCurrent && forkAtLocalId == null && rewindLocalId == null && branch == null
}

/** One history action the user picked from a row menu. */
sealed interface HistoryAction {
    /** null = fork the current head. */
    data class Fork(val messageLocalId: String?) : HistoryAction
    data class Rewind(val messageLocalId: String) : HistoryAction
    data class Branch(val point: BranchPoint) : HistoryAction
}

/** Session facts the gating reads; a slice of the detail + window state. */
data class HistoryGateInput(
    val metadata: SessionMetadata?,
    val active: Boolean,
    val thinking: Boolean,
    val activeTurnStartedAt: Long?,
    /** Terminal-controlled (`controlledByUser && !concurrentClients`). */
    val controlledByUser: Boolean,
    /** The window does not reach the live tail (older pages browsed). */
    val browsingHistory: Boolean,
)

/** Web `isConversationHistoryBlocked`: diverged history or a pending Claude rewind. */
fun isConversationHistoryBlocked(metadata: SessionMetadata?): Boolean =
    metadata?.conversationHistoryDiverged == true || metadata?.claudeRewind != null

/** `block.invokedAt ?? block.createdAt`. */
private fun invokedOrCreatedAt(block: VisibleChatBlock): Long = when (block) {
    is ChatBlock -> block.invokedAt ?: block.createdAt
    is ToolGroupBlock -> block.invokedAt ?: block.createdAt
}

/**
 * Port of web `findLatestCompletedBoundaryId`: the stable id of the latest
 * row the agent has fully processed — an invoked user message or the first
 * block of an assistant run. While running, the active turn (from its first
 * user message on) is excluded; without a known turn start the limit is the
 * last invoked user message, and a running turn without one has none.
 */
fun findLatestCompletedBoundaryId(
    blocks: List<VisibleChatBlock>,
    isRunning: Boolean,
    activeTurnStartedAt: Long?,
): String? {
    var limit = blocks.size
    if (isRunning) {
        if (activeTurnStartedAt == null) {
            val lastInvokedUser = blocks.indexOfLast { block ->
                visibleBlockRole(block) == "user" && (block as? ChatBlock)?.invokedAt != null
            }
            if (lastInvokedUser < 0) return null
            limit = lastInvokedUser
        } else {
            val activeUserStart = blocks.indexOfFirst { block ->
                visibleBlockRole(block) == "user" && invokedOrCreatedAt(block) >= activeTurnStartedAt
            }
            limit = if (activeUserStart >= 0) {
                activeUserStart
            } else {
                val firstActive = blocks.indexOfFirst { invokedOrCreatedAt(it) >= activeTurnStartedAt }
                if (firstActive >= 0) firstActive else blocks.size
            }
        }
    }
    var candidate: String? = null
    var previousRole: String? = null
    for (index in 0 until limit) {
        val block = blocks[index]
        val role = visibleBlockRole(block)
        val userInvoked = role == "user" && (block as? ChatBlock)?.invokedAt != null
        val assistantRunStart = role == "assistant" && previousRole != "assistant"
        if (userInvoked || assistantRunStart) candidate = block.stableId
        previousRole = role
    }
    return candidate
}

/**
 * History actions per row id (see [MessageHistoryActions]). Mirrors the web:
 * fork needs an active session that the terminal does not control, rewind a
 * native point and the same, branch only a machine; diverged history or a
 * pending Claude rewind locks fork and rewind and branch. While older pages
 * are browsed there is no reliable "current" boundary, so the current fork
 * and current branch are withheld (native-point actions stay).
 */
fun buildHistoryActions(
    blocks: List<VisibleChatBlock>,
    gate: HistoryGateInput,
): Map<String, MessageHistoryActions> {
    val metadata = gate.metadata ?: return emptyMap()
    if (isConversationHistoryBlocked(metadata)) return emptyMap()
    val history = metadata.capabilities?.conversationHistory
    val points = metadata.conversationHistoryPoints.orEmpty()
    val canFork = gate.active && !gate.controlledByUser
    val canRewind = gate.active && !gate.controlledByUser
    val canBranch = metadata.machineId != null
    val latest = if (gate.browsingHistory) {
        null
    } else {
        findLatestCompletedBoundaryId(blocks, gate.thinking, gate.activeTurnStartedAt)
    }
    fun hasPoint(localId: String?) = !localId.isNullOrEmpty() && points[localId] == true

    val result = HashMap<String, MessageHistoryActions>()
    var runFirst: VisibleChatBlock? = null
    var runLast: VisibleChatBlock? = null

    fun flushRun(next: UserTextBlock?) {
        val first = runFirst ?: return
        val last = runLast ?: first
        runFirst = null
        runLast = null
        val isLatest = first.stableId == latest
        val forkCurrent = history?.forkCurrent == true && isLatest && canFork
        // Native historical forks exclude the selected prompt, so the next
        // recorded user prompt anchors a fork after this answer.
        val forkAt = next?.localId?.takeIf {
            !forkCurrent && history?.forkAtMessage == true && hasPoint(it) && canFork
        }
        val actions = MessageHistoryActions(
            forkCurrent = forkCurrent,
            forkAtLocalId = forkAt,
            branch = if (canBranch && isLatest) BranchPoint() else null,
        )
        if (!actions.isEmpty) result[last.stableId] = actions
    }

    for (block in blocks) {
        val role = visibleBlockRole(block)
        when {
            block is UserTextBlock -> {
                flushRun(block)
                val localId = block.localId
                val isLatest = block.stableId == latest
                val actions = MessageHistoryActions(
                    forkCurrent = history?.forkCurrent == true && isLatest && canFork,
                    forkAtLocalId = localId?.takeIf {
                        history?.forkAtMessage == true && hasPoint(it) && !isLatest && canFork
                    },
                    rewindLocalId = localId?.takeIf {
                        history?.rewindToMessage == true && hasPoint(it) && canRewind
                    },
                    branch = if (canBranch && !localId.isNullOrEmpty() && block.invokedAt != null) {
                        BranchPoint(messageLocalId = localId)
                    } else {
                        null
                    },
                )
                if (!actions.isEmpty) result[block.stableId] = actions
            }
            role == "assistant" -> {
                if (runFirst == null) runFirst = block
                runLast = block
            }
            else -> {
                // Never bridge an answer across events or user CLI output.
                flushRun(null)
            }
        }
    }
    flushRun(null)
    return result
}

/** Session-level "Abzweigen": fork the current conversation from the chat menu. */
fun canForkSession(gate: HistoryGateInput): Boolean {
    val metadata = gate.metadata ?: return false
    if (isConversationHistoryBlocked(metadata)) return false
    val history = metadata.capabilities?.conversationHistory ?: return false
    if (!gate.active || gate.controlledByUser) return false
    // A running turn forks up to the last finished turn, when the agent can.
    return history.forkCurrent == true && (!gate.thinking || history.forkLatestCompleted == true)
}

// ------------------------------------------------------------- preview view --

/** One compact text turn of a fork preview. */
data class ForkPreviewTurn(val user: Boolean, val text: String)

/** Web `ForkPreviewView`: what the confirm dialog shows. */
data class ForkPreviewView(
    /** `current` | `message` | `latestCompleted` | `rewind`. */
    val kind: String,
    val keptTurns: List<ForkPreviewTurn>,
    val boundaryText: String?,
    val excludedTurns: List<ForkPreviewTurn>,
    val prefixTruncated: Boolean,
    val excludedTruncated: Boolean,
    val excludedHidden: Int,
    val keptCount: Int,
    val excludedCount: Int,
) {
    val rewind: Boolean get() = kind == "rewind"

    /** A boundary marker is shown unless a plain current fork copies everything. */
    val showsBoundary: Boolean
        get() = kind != "current" || boundaryText != null || excludedCount > 0
}

private const val MAX_KEPT_TURNS = 3
private const val MAX_TURN_CHARS = 240

private fun truncateTurn(text: String): String {
    val collapsed = text.replace(Regex("\\s+"), " ").trim()
    return if (collapsed.length > MAX_TURN_CHARS) collapsed.take(MAX_TURN_CHARS) + "…" else collapsed
}

private fun previewRowsToBlocks(rows: List<DecryptedMessage>): List<VisibleChatBlock> {
    val normalized = rows.mapNotNull(::normalizeDecryptedMessage)
    val reduced = reduceChatBlocks(normalized, null)
    return buildVisibleChatBlocks(reduced.blocks, ToolGroupingOptions(hasMoreMessages = false))
}

private class CompactTurns(val turns: List<ForkPreviewTurn>, val incomplete: Boolean)

private fun compactTurns(blocks: List<VisibleChatBlock>): CompactTurns {
    val turns = ArrayList<ForkPreviewTurn>()
    var incomplete = false
    for (block in blocks) {
        val role = visibleBlockRole(block)
        val text = when {
            role == "system" -> null
            block is UserTextBlock ->
                listOf(block.text, block.attachments?.joinToString(", ") { it.filename })
                    .filter { !it.isNullOrEmpty() }
                    .joinToString(" ")
            block is AgentTextBlock -> block.text
            block is CliOutputBlock -> block.text
            else -> null
        }
        if (text.isNullOrBlank()) {
            // Events are status rows; reasoning, tools and images are copied
            // by the hub but left out of this compact text preview.
            if (role != "system") incomplete = true
            continue
        }
        val user = role == "user"
        val previous = turns.lastOrNull()
        if (previous != null && previous.user == user) {
            turns[turns.size - 1] = previous.copy(text = truncateTurn("${previous.text} $text"))
        } else {
            turns += ForkPreviewTurn(user, truncateTurn(text))
        }
    }
    return CompactTurns(turns, incomplete)
}

/** Web `buildForkPreviewView`: the hub owns the boundary; this only compacts its rows. */
fun buildForkPreviewView(response: ForkPreviewResponse): ForkPreviewView {
    val kept = compactTurns(previewRowsToBlocks(response.keptTail))
    val keptTurns = kept.turns.takeLast(MAX_KEPT_TURNS)
    val boundaryText = compactTurns(previewRowsToBlocks(response.excluded.take(1))).turns.firstOrNull()?.text
    val removed = if (response.mode == "rewind") {
        compactTurns(previewRowsToBlocks(response.excluded.drop(1))).turns
    } else {
        emptyList()
    }
    return ForkPreviewView(
        kind = response.mode,
        keptTurns = keptTurns,
        boundaryText = boundaryText,
        excludedTurns = removed,
        prefixTruncated = kept.incomplete || kept.turns.size > keptTurns.size ||
            response.counts.kept > response.keptTail.size,
        excludedTruncated = response.mode == "rewind" && response.counts.excluded > response.excluded.size,
        excludedHidden = maxOf(0, response.counts.excluded - response.excluded.size),
        keptCount = response.counts.kept,
        excludedCount = response.counts.excluded,
    )
}
