package app.hapi.companion.feature.chat

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.components.FullTextCopyIcon
import app.hapi.companion.ui.components.rememberFullTextCopy
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.VisibleChatBlock
import java.text.SimpleDateFormat
import java.util.Date

/**
 * The row closing one agent response (web `MessageActions`, start-aligned):
 * copy, share, details and time. Glyphs sit in 28dp circles whose 16dp
 * artwork lines up with the prose's leading edge; Compose extends their
 * touch bounds to the 48dp minimum without padding the transcript.
 *
 * @param onShare shares the surrounding turn (prompt and response); the
 *   glyph shows only when the response has prose of its own.
 */
@Composable
internal fun ResponseActions(
    footer: ResponseFooter,
    onShowDetails: (VisibleChatBlock) -> Unit,
    modifier: Modifier = Modifier,
    onShare: (() -> Unit)? = null,
    /** Fork / branch for this answer (SOF-99 part 2); null or empty hides the ⋯ menu. */
    history: MessageHistoryActions? = null,
    onHistoryAction: (HistoryAction) -> Unit = {},
    /** Rechts angeschlagen: Navigation zwischen Antworten (SOF-67); null blendet sie aus. */
    trailing: (@Composable () -> Unit)? = null,
    /** SOF-107: Turn als Bild teilen; gesetzt öffnet Teilen ein Menü (Text / Bild). */
    onShareImage: (() -> Unit)? = null,
) {
    val copy = footer.copyText?.let { rememberFullTextCopy(it, revertAfterMs = 1_500) }
    val details = footer.detailsBlock
    val share = onShare.takeIf { footer.copyText != null }
    val historyActions = history?.takeUnless { it.isEmpty }
    val leadsWithGlyph = copy != null || details != null || historyActions != null
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .padding(top = if (leadsWithGlyph) 2.dp else 6.dp)
            .offset(x = if (leadsWithGlyph) (-6).dp else 0.dp)
            .then(if (trailing != null) Modifier.fillMaxWidth() else Modifier)
            .testTag("chat-response-actions"),
    ) {
        if (copy != null) {
            ResponseActionGlyph(onClick = copy.invoke, enabled = !copy.busy, tag = "chat-message-copy") {
                val label = when {
                    copy.export -> copy.label
                    copy.copied -> stringResource(R.string.code_copied)
                    else -> stringResource(R.string.code_copy)
                }
                FullTextCopyIcon(copy, 16.dp, contentDescription = label)
            }
        }
        if (share != null) {
            var shareMenu by remember { mutableStateOf(false) }
            Box {
                ResponseActionGlyph(
                    onClick = { if (onShareImage != null) shareMenu = true else share() },
                    tag = "chat-message-share",
                ) {
                    Icon(
                        painterResource(R.drawable.ic_sym_share),
                        contentDescription = stringResource(R.string.chat_message_share),
                        tint = MaterialTheme.hapi.textSecondary,
                        modifier = Modifier.size(16.dp),
                    )
                }
                if (onShareImage != null) {
                    DropdownMenu(expanded = shareMenu, onDismissRequest = { shareMenu = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.chat_share_as_text)) },
                            onClick = { shareMenu = false; share() },
                            modifier = Modifier.testTag("chat-message-share-text"),
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.chat_share_as_image)) },
                            onClick = { shareMenu = false; onShareImage() },
                            modifier = Modifier.testTag("chat-message-share-image"),
                        )
                    }
                }
            }
        }
        if (details != null) {
            ResponseActionGlyph(onClick = { onShowDetails(details) }, tag = "chat-message-info") {
                Icon(
                    painterResource(R.drawable.ic_sym_info),
                    contentDescription = stringResource(R.string.chat_message_details),
                    tint = MaterialTheme.hapi.textSecondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
        if (historyActions != null) {
            HistoryActionsButton(historyActions, onHistoryAction)
        }
        MessageTime(footer.timestamp, Modifier.padding(start = if (leadsWithGlyph) 4.dp else 0.dp))
        if (trailing != null) {
            Spacer(Modifier.weight(1f))
            trailing()
        }
    }
}

/** The quiet time of day under agent prose: in the closing row and under each intermediate text. */
@Composable
internal fun MessageTime(epochMs: Long, modifier: Modifier = Modifier) {
    Text(
        text = rememberMessageTimestamp(epochMs),
        style = HapiTypography.caption.copy(fontFeatureSettings = "tnum"),
        color = MaterialTheme.hapi.hint,
        modifier = modifier.testTag("chat-message-time"),
    )
}

@Composable
private fun ResponseActionGlyph(
    onClick: () -> Unit,
    tag: String,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .testTag(tag),
    ) { content() }
}

/**
 * Time of day only, always 24-hour: the row stays short, and the date is
 * rarely what a reader wants from it.
 */
@Composable
private fun rememberMessageTimestamp(epochMs: Long): String {
    val locale = LocalConfiguration.current.locales[0]
    return remember(epochMs, locale) {
        val pattern = DateFormat.getBestDateTimePattern(locale, "HHmm")
        SimpleDateFormat(pattern, locale).format(Date(epochMs))
    }
}

/**
 * Message details popup: one pre-formatted metadata line per row.
 */
@Composable
internal fun MessageMetadataDialog(
    labels: List<String>,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.chat_message_details)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                labels.forEach { label ->
                    Text(
                        label,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.chat_message_details_close))
            }
        },
    )
}
