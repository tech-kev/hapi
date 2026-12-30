package app.hapi.protocol.chat

import app.hapi.protocol.wire.DecryptedMessage

/**
 * One agent's rows as a conversation of their own: its texts, thoughts and
 * tool calls (web `buildAgentOutputBlocks`). As sidechain rows they would need
 * their Agent card as a parent, so the flag is dropped here.
 */
fun buildAgentOutputBlocks(messages: List<DecryptedMessage>): List<ChatBlock> {
    val normalized = messages.mapNotNull { message ->
        when (val next = normalizeDecryptedMessage(message)) {
            is NormalizedMessage.Agent -> next.copy(isSidechain = false)
            is NormalizedMessage.User -> next.copy(isSidechain = false)
            else -> next
        }
    }
    return reduceChatBlocks(normalized, null).blocks
        .filterNot { it is AgentReasoningBlock && it.text.isBlank() }
}
