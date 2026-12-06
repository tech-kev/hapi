package app.hapi.companion.feature.chat

import android.text.format.DateUtils
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.quota.ChatQuota
import app.hapi.companion.feature.chat.quota.QuotaTone
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.AgentQuotaBucket
import app.hapi.protocol.wire.BackgroundTask
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/**
 * One caption line above the composer (web `StatusBar` twin, SOF-99): the
 * running background tasks on the left (tap → list with "Beenden"), the plan
 * quota on the right (`5h 42% (2h13m) · 7d 10%`, tap → details). Renders
 * nothing when neither is known, so a quiet chat loses no transcript line.
 */
@Composable
internal fun ChatStatusStrip(
    quota: ChatQuotaUi,
    backgroundTasks: List<BackgroundTask>,
    onOpenQuota: () -> Unit,
    onOpenBackgroundTasks: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (quota.buckets.isEmpty() && backgroundTasks.isEmpty()) return
    val now = rememberTickingNow(COUNTDOWN_TICK_MS)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp),
    ) {
        if (backgroundTasks.isNotEmpty()) {
            Text(
                text = pluralStringResource(
                    R.plurals.chat_background_tasks_running,
                    backgroundTasks.size,
                    backgroundTasks.size,
                ),
                style = HapiTypography.caption,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .heightIn(min = 32.dp)
                    .clickable(onClick = onOpenBackgroundTasks)
                    .padding(vertical = 8.dp)
                    .testTag("chat-background-tasks"),
            )
        }
        Spacer(Modifier.weight(1f))
        if (quota.buckets.isNotEmpty()) {
            Text(
                text = quota.buckets.joinToString(" · ") { ChatQuota.segment(it, now) },
                style = HapiTypography.caption,
                color = quotaToneColor(ChatQuota.tone(quota.buckets)),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .heightIn(min = 32.dp)
                    .clickable(onClick = onOpenQuota)
                    .padding(vertical = 8.dp)
                    .testTag("chat-quota-status"),
            )
        }
    }
}

@Composable
private fun quotaToneColor(tone: QuotaTone): Color = when (tone) {
    QuotaTone.Normal -> MaterialTheme.colorScheme.onSurfaceVariant
    QuotaTone.Elevated -> MaterialTheme.hapi.warning
    QuotaTone.Critical -> MaterialTheme.colorScheme.error
}

/** Details behind the quota line (web popover): per window used %, bar, reset countdown + time, stale hint. */
@Composable
internal fun QuotaDetailsDialog(quota: ChatQuotaUi, onDismiss: () -> Unit) {
    val now = rememberTickingNow(COUNTDOWN_TICK_MS)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.chat_quota_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                quota.buckets.forEach { bucket -> QuotaBucketRow(bucket, now) }
                quota.staleSince?.let { since ->
                    Text(
                        text = stringResource(R.string.chat_quota_stale_since, formatDateTime(since)),
                        style = HapiTypography.caption,
                        color = MaterialTheme.hapi.hint,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.chat_quota_close)) }
        },
    )
}

@Composable
private fun QuotaBucketRow(bucket: AgentQuotaBucket, now: Long) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = bucket.label,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = stringResource(R.string.chat_quota_used, bucket.usedPercent.roundToInt()),
                style = HapiTypography.caption,
                color = MaterialTheme.hapi.hint,
            )
        }
        LinearProgressIndicator(
            progress = { (bucket.usedPercent / 100).toFloat().coerceIn(0f, 1f) },
            color = when (ChatQuota.tone(listOf(bucket))) {
                QuotaTone.Normal -> MaterialTheme.colorScheme.primary
                QuotaTone.Elevated -> MaterialTheme.hapi.warning
                QuotaTone.Critical -> MaterialTheme.colorScheme.error
            },
            modifier = Modifier.fillMaxWidth(),
        )
        bucket.resetsAt?.takeIf { it > 0 }?.let { resetsAt ->
            val relative = if (resetsAt > now) {
                stringResource(R.string.chat_quota_resets_in, ChatQuota.formatCompactCountdown(resetsAt - now))
            } else {
                stringResource(R.string.chat_quota_resets_soon)
            }
            Text(
                text = "$relative · ${formatDateTime(resetsAt)}",
                style = HapiTypography.caption,
                color = MaterialTheme.hapi.hint,
            )
        }
    }
}

/**
 * The running background tasks with "Beenden" per row (SOF-49, web
 * `BackgroundTasksPopover`). Kept free of chat state so the later live
 * status panel (SOF-72) can host the same list.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BackgroundTasksSheet(
    tasks: List<BackgroundTask>,
    stopStates: Map<String, BackgroundTaskStopState>,
    onStop: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        BackgroundTaskList(
            tasks = tasks,
            stopStates = stopStates,
            onStop = onStop,
            modifier = Modifier.padding(bottom = 24.dp),
        )
    }
}

/** Reusable body of [BackgroundTasksSheet]: title + one row per task. */
@Composable
internal fun BackgroundTaskList(
    tasks: List<BackgroundTask>,
    stopStates: Map<String, BackgroundTaskStopState>,
    onStop: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Text(
            text = stringResource(R.string.chat_background_tasks_title),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.hapi.hint,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
        )
        if (tasks.isEmpty()) {
            Text(
                text = stringResource(R.string.chat_background_tasks_none),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.hapi.hint,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
            )
        }
        Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
            tasks.forEachIndexed { index, task ->
                if (index > 0) HorizontalDivider(color = MaterialTheme.hapi.divider)
                BackgroundTaskRow(
                    task = task,
                    stopState = stopStates[task.id],
                    onStop = { onStop(task.id) },
                )
            }
        }
    }
}

@Composable
private fun BackgroundTaskRow(task: BackgroundTask, stopState: BackgroundTaskStopState?, onStop: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 10.dp)
            .testTag("background-task-row"),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = task.description.ifBlank { task.type },
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = stringResource(backgroundTaskTypeLabel(task.type)),
                style = HapiTypography.caption,
                color = MaterialTheme.hapi.hint,
            )
            stopState?.error?.let { error ->
                Text(
                    text = stringResource(R.string.chat_background_task_stop_failed, error),
                    style = HapiTypography.caption,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
        if (task.id.isNotEmpty()) {
            val stopping = stopState?.stopping == true
            OutlinedButton(
                onClick = onStop,
                enabled = !stopping,
                border = BorderStroke(1.dp, MaterialTheme.hapi.divider),
                modifier = Modifier.padding(start = 12.dp),
            ) {
                Text(
                    text = stringResource(
                        if (stopping) R.string.chat_background_task_stopping else R.string.chat_background_task_stop,
                    ),
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

/** Web `backgroundTaskTypeKey`. */
internal fun backgroundTaskTypeLabel(type: String): Int = when {
    type == "local_bash" -> R.string.chat_background_task_type_shell
    type == "local_agent" -> R.string.chat_background_task_type_agent
    type == "remote_agent" -> R.string.chat_background_task_type_remote_agent
    type.startsWith("monitor") -> R.string.chat_background_task_type_monitor
    else -> R.string.chat_background_task_type_other
}

@Composable
private fun formatDateTime(epochMs: Long): String {
    val context = LocalContext.current
    return DateUtils.formatDateTime(
        context,
        epochMs,
        DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH,
    )
}

/** Wall clock that re-reads every [intervalMs] so countdowns move (web `useNow`). */
@Composable
internal fun rememberTickingNow(intervalMs: Long): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(intervalMs) {
        while (true) {
            delay(intervalMs)
            now = System.currentTimeMillis()
        }
    }
    return now
}

private const val COUNTDOWN_TICK_MS = 30_000L
