package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.hapi.companion.R
import app.hapi.companion.feature.chat.blocks.AgentReasoningBlockView
import app.hapi.companion.feature.chat.blocks.AgentTextBlockView
import app.hapi.protocol.chat.AgentReasoningBlock
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.wire.AssistantStreamSnapshot
import kotlinx.coroutines.flow.StateFlow

/** Whether [stream] has something to show (web: no row for an empty snapshot). */
internal fun AssistantStreamSnapshot?.isShowable(): Boolean = this != null && text.isNotEmpty()

/**
 * SOF-58: the block Claude is writing right now, below the last message
 * (web `AssistantStreamRow.tsx`). Not a message: no actions, no footer, no
 * outline entry. It collects [stream] itself, so a snapshot every ~500 ms
 * recomposes only this row. Text uses the transcript's Markdown renderer,
 * thinking the reasoning row's look, so the final row replaces it seamlessly.
 */
@Composable
internal fun AssistantStreamRow(stream: StateFlow<AssistantStreamSnapshot?>, modifier: Modifier = Modifier) {
    val current by stream.collectAsState()
    val snapshot = current?.takeIf { it.isShowable() } ?: return
    val label = stringResource(R.string.chat_streaming_label)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .semantics { contentDescription = label }
            .testTag("assistant-stream-row"),
    ) {
        if (snapshot.isReasoning) {
            AgentReasoningBlockView(
                AgentReasoningBlock(
                    id = snapshot.id,
                    localId = null,
                    createdAt = 0,
                    invokedAt = null,
                    text = snapshot.text,
                    meta = null,
                ),
            )
        } else {
            AgentTextBlockView(
                AgentTextBlock(
                    id = snapshot.id,
                    localId = null,
                    createdAt = 0,
                    invokedAt = null,
                    text = snapshot.text,
                    meta = null,
                ),
            )
        }
    }
}
