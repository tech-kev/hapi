package app.hapi.companion.feature.chat.stop

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.companion.feature.chat.shortErrorMessage
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.AgentQuotaBucket
import app.hapi.protocol.wire.ScheduledStop
import app.hapi.protocol.wire.ScheduledStopTrigger
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

private enum class StopTab { Time, Limit }

/**
 * „Stopp planen“ (SOF-107, web `ScheduleStopDialog.tsx`): like scheduled
 * send, only for stopping. At a time (+5m/+30m/+1h/+4h, a custom delay or a
 * date and time at most 7 days ahead) or once a plan window reaches a
 * threshold. The Limit tab shows the current usage of the window from the
 * quota the chat already polls (SOF-99) and warns when the condition holds
 * already. Opening shows what is armed, so it can be changed from there.
 */
@Composable
internal fun ScheduleStopDialog(
    scheduledStop: ScheduledStop?,
    /** The session's 5h and weekly windows (empty: usage unknown). */
    quotaBuckets: List<AgentQuotaBucket>,
    onSchedule: suspend (ScheduledStopTrigger) -> Unit,
    onCancelStop: suspend () -> Unit,
    onDismiss: () -> Unit,
    now: () -> Long = System::currentTimeMillis,
) {
    val resources = LocalContext.current.resources
    val scope = rememberCoroutineScope()
    val armed = scheduledStop?.trigger
    var tab by remember { mutableStateOf(if (armed != null && !armed.isTime) StopTab.Limit else StopTab.Time) }
    var customAmount by remember { mutableStateOf("") }
    var customHours by remember { mutableStateOf(false) }
    var dateText by remember { mutableStateOf(armed?.takeIf { it.isTime }?.at?.let { formatLocal(it, "uuuu-MM-dd") }.orEmpty()) }
    var timeText by remember { mutableStateOf(armed?.takeIf { it.isTime }?.at?.let { formatLocal(it, "HH:mm") }.orEmpty()) }
    var window by remember { mutableStateOf(armed?.takeUnless { it.isTime }?.let(ScheduledStops::windowOf) ?: StopWindow.FiveHour) }
    var mode by remember { mutableStateOf(armed?.takeUnless { it.isTime }?.let(ScheduledStops::modeOf) ?: StopMode.Remaining) }
    var percentText by remember { mutableStateOf(armed?.takeUnless { it.isTime }?.percent?.toString() ?: "40") }
    var error by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf(false) }

    fun submit(trigger: ScheduledStopTrigger) {
        if (pending) return
        pending = true
        error = null
        scope.launch {
            try {
                onSchedule(trigger)
                onDismiss()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (failure: Exception) {
                error = failureLine(resources.getString(R.string.scheduled_stop_failed), failure)
            } finally {
                pending = false
            }
        }
    }

    fun cancelStop() {
        if (pending) return
        pending = true
        error = null
        scope.launch {
            try {
                onCancelStop()
                onDismiss()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (failure: Exception) {
                error = failureLine(resources.getString(R.string.scheduled_stop_cancel_failed), failure)
            } finally {
                pending = false
            }
        }
    }

    val customDelayMs = ScheduleSend.parseCustomDelay(customAmount, customHours)
    val percent = ScheduledStops.parsePercent(percentText)
    val bucket = quotaBuckets.firstOrNull { it.window == window.wire }

    AlertDialog(
        onDismissRequest = { if (!pending) onDismiss() },
        modifier = Modifier.testTag("schedule-stop-dialog"),
        title = { Text(stringResource(R.string.scheduled_stop_title)) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    stringResource(R.string.scheduled_stop_description),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.hapi.hint,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    StopTabPill(
                        label = stringResource(R.string.scheduled_stop_tab_time),
                        selected = tab == StopTab.Time,
                        onClick = { tab = StopTab.Time; error = null },
                        modifier = Modifier.weight(1f).testTag("schedule-stop-tab-time"),
                    )
                    StopTabPill(
                        label = stringResource(R.string.scheduled_stop_tab_limit),
                        selected = tab == StopTab.Limit,
                        onClick = { tab = StopTab.Limit; error = null },
                        modifier = Modifier.weight(1f).testTag("schedule-stop-tab-limit"),
                    )
                }
                if (tab == StopTab.Time) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        ScheduleSend.PRESETS.forEach { preset ->
                            OutlinedButton(
                                onClick = { submit(ScheduledStopTrigger.time(ScheduleSend.parsePreset(preset, now()))) },
                                enabled = !pending,
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 4.dp),
                                modifier = Modifier.weight(1f).testTag("schedule-stop-preset-$preset"),
                            ) {
                                Text(preset, maxLines = 1)
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = customAmount,
                            onValueChange = { value -> customAmount = value.filter { it.isDigit() || it == '.' || it == ',' }.take(6) },
                            singleLine = true,
                            placeholder = { Text(stringResource(R.string.chat_schedule_custom_amount)) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            modifier = Modifier.weight(1f).testTag("schedule-stop-custom-amount"),
                        )
                        FilterChip(
                            selected = !customHours,
                            onClick = { customHours = false },
                            label = { Text(stringResource(R.string.chat_schedule_custom_minutes)) },
                        )
                        FilterChip(
                            selected = customHours,
                            onClick = { customHours = true },
                            label = { Text(stringResource(R.string.chat_schedule_custom_hours)) },
                        )
                    }
                    Button(
                        onClick = { customDelayMs?.let { submit(ScheduledStopTrigger.time(now() + it)) } },
                        enabled = !pending && customDelayMs != null,
                        modifier = Modifier.fillMaxWidth().testTag("schedule-stop-custom-apply"),
                    ) {
                        Text(stringResource(R.string.chat_schedule_custom_apply))
                    }
                    Text(
                        stringResource(R.string.scheduled_stop_specific),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        // Format hints, unlocalized like the schedule picker's Specific tab.
                        OutlinedTextField(
                            value = dateText,
                            onValueChange = { dateText = ScheduleSend.maskDateInput(it); error = null },
                            singleLine = true,
                            placeholder = { Text("YYYY-MM-DD") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1.4f).testTag("schedule-stop-date"),
                        )
                        OutlinedTextField(
                            value = timeText,
                            onValueChange = { timeText = ScheduleSend.maskTimeInput(it); error = null },
                            singleLine = true,
                            placeholder = { Text("HH:mm") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f).testTag("schedule-stop-time"),
                        )
                    }
                    Button(
                        onClick = {
                            val parsed = ScheduleSend.parseSpecificInput(dateText, timeText, ZoneId.systemDefault())
                            val issue = if (parsed == null) {
                                ScheduleSend.SpecificError.Invalid
                            } else {
                                ScheduleSend.validateSpecificDatetime(parsed, now())
                            }
                            if (issue != null || parsed == null) {
                                error = resources.getString(
                                    when (issue) {
                                        ScheduleSend.SpecificError.Past -> R.string.chat_schedule_error_past
                                        ScheduleSend.SpecificError.TooFar -> R.string.chat_schedule_error_too_far
                                        else -> R.string.chat_schedule_error_invalid
                                    },
                                )
                            } else {
                                submit(ScheduledStopTrigger.time(ScheduledStops.timeTriggerAt(parsed, now())))
                            }
                        },
                        enabled = !pending && dateText.isNotBlank() && timeText.isNotBlank(),
                        modifier = Modifier.fillMaxWidth().testTag("schedule-stop-specific-apply"),
                    ) {
                        Text(stringResource(R.string.chat_schedule_custom_apply))
                    }
                } else {
                    Text(
                        stringResource(R.string.scheduled_stop_window),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            selected = window == StopWindow.FiveHour,
                            onClick = { window = StopWindow.FiveHour },
                            label = { Text(stringResource(R.string.scheduled_stop_window_5h)) },
                        )
                        FilterChip(
                            selected = window == StopWindow.Weekly,
                            onClick = { window = StopWindow.Weekly },
                            label = { Text(stringResource(R.string.scheduled_stop_window_weekly)) },
                        )
                    }
                    Text(
                        stringResource(R.string.scheduled_stop_mode),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.hapi.hint,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            selected = mode == StopMode.Used,
                            onClick = { mode = StopMode.Used },
                            label = { Text(stringResource(R.string.scheduled_stop_mode_used), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        )
                        FilterChip(
                            selected = mode == StopMode.Remaining,
                            onClick = { mode = StopMode.Remaining },
                            label = { Text(stringResource(R.string.scheduled_stop_mode_remaining), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        OutlinedTextField(
                            value = percentText,
                            onValueChange = { value -> percentText = value.filter { it.isDigit() }.take(3); error = null },
                            singleLine = true,
                            label = { Text(stringResource(R.string.scheduled_stop_percent)) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.width(120.dp).testTag("schedule-stop-percent"),
                        )
                        Text("%", color = MaterialTheme.hapi.hint)
                    }
                    val usage = if (bucket != null) {
                        resources.getString(
                            R.string.scheduled_stop_current,
                            Math.round(bucket.usedPercent).toInt(),
                            Math.round(bucket.remainingPercent).toInt(),
                        )
                    } else {
                        resources.getString(R.string.scheduled_stop_current_unknown)
                    }
                    Text(
                        text = usage + " " + stringResource(R.string.scheduled_stop_limit_hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.testTag("schedule-stop-usage"),
                    )
                    if (bucket != null && percent != null && ScheduledStops.conditionMet(mode, percent, bucket.usedPercent)) {
                        Text(
                            text = stringResource(R.string.scheduled_stop_limit_already_met),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.hapi.warning,
                            modifier = Modifier.testTag("schedule-stop-already-met"),
                        )
                    }
                    Button(
                        onClick = {
                            if (percent == null) {
                                error = resources.getString(R.string.scheduled_stop_error_percent)
                            } else {
                                submit(ScheduledStopTrigger.quota(window.wire, mode.wire, percent))
                            }
                        },
                        enabled = !pending,
                        modifier = Modifier.fillMaxWidth().testTag("schedule-stop-apply"),
                    ) {
                        Text(stringResource(R.string.scheduled_stop_apply))
                    }
                }
                error?.let { message ->
                    Surface(
                        color = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth().testTag("schedule-stop-error"),
                    ) {
                        Text(message, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(10.dp))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss, enabled = !pending) {
                Text(stringResource(R.string.scheduled_stop_close))
            }
        },
        dismissButton = if (scheduledStop != null) {
            {
                TextButton(
                    onClick = { cancelStop() },
                    enabled = !pending,
                    modifier = Modifier.testTag("schedule-stop-cancel"),
                ) {
                    Text(stringResource(R.string.scheduled_stop_cancel), color = MaterialTheme.colorScheme.error)
                }
            }
        } else {
            null
        },
    )
}

@Composable
private fun StopTabPill(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Surface(
        color = if (selected) MaterialTheme.colorScheme.surfaceContainerHighest else MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.hapi.hint,
        shape = RoundedCornerShape(8.dp),
        onClick = onClick,
        modifier = modifier,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 6.dp, horizontal = 8.dp),
        )
    }
}

/** "Stopp konnte nicht geplant werden: <hub error>". */
private fun failureLine(prefix: String, failure: Throwable): String =
    shortErrorMessage(failure)?.let { "$prefix: $it" } ?: prefix

private fun formatLocal(ms: Long, pattern: String): String =
    Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern(pattern))
