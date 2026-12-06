package app.hapi.companion.feature.chat

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.hapi
import kotlinx.coroutines.Job

/**
 * ⇈ ↑ ↓ rechts im Fußbereich einer Antwort (SOF-67, Web `MessageActions`
 * Navigation): zum Anfang der Unterhaltung, zur auslösenden Nachricht, zur
 * nächsten Antwort. ↓ fehlt unter der letzten Zeile. Jeder Knopf zeigt
 * seinen eigenen Spinner, solange er ältere Nachrichten nachlädt.
 */
@Composable
internal fun ResponseNavigationButtons(
    navigator: TranscriptNavigator,
    anchorId: String,
    isLast: Boolean,
) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("chat-response-navigation")) {
        NavigationGlyph(
            iconRes = R.drawable.ic_sym_double_arrow_up,
            label = stringResource(R.string.message_jump_to_conversation_start),
            tag = "chat-jump-start",
            onClick = navigator::jumpToConversationStart,
        )
        NavigationGlyph(
            iconRes = R.drawable.ic_sym_arrow_upward,
            label = stringResource(R.string.message_jump_to_turn_input),
            tag = "chat-jump-turn-input",
            onClick = { navigator.jumpToTurnInput(anchorId) },
        )
        if (!isLast) {
            NavigationGlyph(
                iconRes = R.drawable.ic_sym_arrow_upward,
                rotation = 180f,
                label = stringResource(R.string.message_jump_to_next_response),
                tag = "chat-jump-next-response",
                onClick = { navigator.jumpToNextResponse(anchorId) },
            )
        }
    }
}

@Composable
private fun NavigationGlyph(
    iconRes: Int,
    label: String,
    tag: String,
    onClick: () -> Job,
    rotation: Float = 0f,
) {
    var pending by remember { mutableStateOf(false) }
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .clickable(enabled = !pending, role = Role.Button, onClickLabel = label) {
                val job = onClick()
                if (job.isActive) {
                    pending = true
                    job.invokeOnCompletion { pending = false }
                }
            }
            .testTag(tag),
    ) {
        if (pending) {
            CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 1.5.dp)
        } else {
            Icon(
                painterResource(iconRes),
                contentDescription = label,
                tint = MaterialTheme.hapi.textSecondary,
                modifier = Modifier.size(16.dp).rotate(rotation),
            )
        }
    }
}

/**
 * Hinterlegt eine Zeile kurz, nachdem ein Sprung (Suche, Navigation,
 * Zitatquelle) sie angesteuert hat; blendet danach wieder aus.
 */
@Composable
internal fun JumpHighlight(rowId: String, content: @Composable () -> Unit) {
    val navigator = LocalTranscriptNavigator.current
    val active = navigator?.highlightedRowId == rowId
    val target = if (active) MaterialTheme.colorScheme.primary.copy(alpha = 0.12f) else Color.Transparent
    val color by animateColorAsState(target, animationSpec = tween(durationMillis = if (active) 150 else 600), label = "jump-highlight")
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(color),
    ) { content() }
}
