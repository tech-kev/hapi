package app.hapi.companion.feature.chat.tasks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi

/**
 * What the session's tasks did (SOF-107, web `SessionTaskHistory.tsx`):
 * prompts sent and when the agent took them, skipped slots and runs that
 * could not go out, newest first. The caller scrolls it.
 */
@Composable
internal fun SessionTaskHistory(history: TaskHistoryUi, modifier: Modifier = Modifier) {
    val resources = LocalContext.current.resources
    when {
        history.loading -> HintLine(stringResource(R.string.tasks_history_loading), modifier)
        history.failed -> Text(
            text = stringResource(R.string.tasks_history_failed),
            style = HapiTypography.caption,
            color = MaterialTheme.colorScheme.error,
            modifier = modifier,
        )
        history.runs.isEmpty() -> HintLine(stringResource(R.string.tasks_history_empty), modifier)
        else -> Column(
            modifier = modifier.testTag("session-task-history"),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            history.runs.forEach { run ->
                Surface(
                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) {
                        Row {
                            Text(
                                text = TaskLabels.runOutcome(resources, run),
                                style = HapiTypography.caption,
                                fontWeight = FontWeight.Medium,
                                color = if (run.outcome == "failed") MaterialTheme.hapi.warning else MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = ScheduleSend.formatScheduledTime(run.recordedAt),
                                style = HapiTypography.caption,
                                color = MaterialTheme.hapi.hint,
                            )
                        }
                        run.preview?.takeIf { it.isNotBlank() }?.let { preview ->
                            Text(
                                text = preview,
                                style = HapiTypography.caption,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        TaskLabels.runDetail(resources, run)?.let { detail ->
                            Text(text = detail, style = HapiTypography.caption, color = MaterialTheme.hapi.hint)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HintLine(text: String, modifier: Modifier) {
    Text(text = text, style = HapiTypography.caption, color = MaterialTheme.hapi.hint, modifier = modifier)
}
