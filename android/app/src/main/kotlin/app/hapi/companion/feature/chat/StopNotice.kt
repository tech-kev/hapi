package app.hapi.companion.feature.chat

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R

/** Was der Hinweis in einer Phase zeigt (web `stopNoticeFor`). */
internal data class StopNoticeView(
    @StringRes val title: Int,
    @StringRes val body: Int?,
    /** Knopf im Hinweis: „Stopp erzwingen“ oder „Erneut versuchen“; beide erzwingen den Stopp. */
    @StringRes val action: Int?,
    /** Der Stopp läuft noch. */
    val working: Boolean,
)

internal fun stopNoticeView(phase: StopPhase): StopNoticeView = when (phase) {
    StopPhase.Stopping -> StopNoticeView(
        R.string.chat_stop_stopping, R.string.chat_stop_stopping_body, R.string.chat_stop_force, working = true,
    )
    StopPhase.Forcing -> StopNoticeView(R.string.chat_stop_forcing, null, null, working = true)
    StopPhase.Stopped -> StopNoticeView(R.string.chat_stop_stopped, null, null, working = false)
    StopPhase.Forced -> StopNoticeView(R.string.chat_stop_forced, R.string.chat_stop_forced_body, null, working = false)
    StopPhase.Detached -> StopNoticeView(R.string.chat_stop_detached, R.string.chat_stop_detached_body, null, working = false)
    StopPhase.Failed -> StopNoticeView(R.string.chat_stop_failed, null, R.string.chat_stop_retry, working = false)
}

/**
 * Der schwebende Hinweis zu einem Stopp (SOF-60, web `StopNotice.tsx`):
 * solange der Stopp läuft, mit „Stopp erzwingen“ griffbereit; danach, wie er
 * ausging. Ein gescheiterter Stopp nennt die kurze Fehlermeldung.
 */
@Composable
internal fun StopNoticeCard(
    notice: StopNoticeUi,
    onForce: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val view = stopNoticeView(notice.phase)
    val body = if (notice.phase == StopPhase.Failed) notice.detail else view.body?.let { stringResource(it) }
    Surface(
        shape = RoundedCornerShape(12.dp),
        tonalElevation = 6.dp,
        shadowElevation = 4.dp,
        color = if (notice.phase == StopPhase.Failed) {
            MaterialTheme.colorScheme.errorContainer
        } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
        },
        modifier = modifier
            .fillMaxWidth()
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("stop-notice"),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(start = 14.dp, top = 6.dp, bottom = 6.dp, end = 2.dp),
        ) {
            if (view.working) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(start = if (view.working) 12.dp else 0.dp, top = 4.dp, bottom = 4.dp),
            ) {
                Text(
                    text = stringResource(view.title),
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                )
                if (!body.isNullOrBlank()) {
                    Text(
                        text = body,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        color = if (notice.phase == StopPhase.Failed) {
                            LocalContentColor.current
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
            }
            view.action?.let { action ->
                TextButton(onClick = onForce, modifier = Modifier.testTag("stop-notice-action")) {
                    Text(stringResource(action))
                }
            }
            IconButton(onClick = onDismiss, modifier = Modifier.size(40.dp)) {
                Icon(
                    painter = painterResource(R.drawable.ic_sym_close),
                    contentDescription = stringResource(R.string.chat_stop_dismiss),
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}
