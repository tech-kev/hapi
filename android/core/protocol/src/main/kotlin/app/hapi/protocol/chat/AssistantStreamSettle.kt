package app.hapi.protocol.chat

import app.hapi.protocol.wire.AssistantStreamSnapshot
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/**
 * `settlesAssistantStream` (`shared/src/messages.ts`, SOF-58): whether a
 * stored message is the final form of the live [stream] — an assistant
 * message with the same Claude message id and a block of the stream's kind
 * (`text` / `thinking`) whose text starts with the streamed text. Another
 * block of the same API message (a second text block after a tool call)
 * does not match, because its text differs.
 */
fun settlesAssistantStream(content: JsonElement?, stream: AssistantStreamSnapshot): Boolean {
    val record = unwrapRoleWrappedRecordEnvelope(content) ?: return false
    if (record.role != "agent" && record.role != "assistant") return false
    val body = asObject(record.content) ?: return false
    if (asString(body["type"]) != "output") return false
    val data = asObject(body["data"]) ?: return false
    if (asString(data["type"]) != "assistant") return false
    val message = asObject(data["message"]) ?: return false
    if (asString(message["id"]) != stream.messageId) return false
    val blocks = message["content"] as? JsonArray ?: return false
    val blockType = if (stream.isReasoning) "thinking" else "text"
    return blocks.any { element ->
        val block = asObject(element) ?: return@any false
        if (asString(block["type"]) != blockType) return@any false
        val text = asString(block[blockType]) ?: return@any false
        text.startsWith(stream.text)
    }
}
