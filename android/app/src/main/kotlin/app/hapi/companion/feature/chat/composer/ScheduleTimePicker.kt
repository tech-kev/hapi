package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import app.hapi.companion.R
import app.hapi.companion.feature.chat.tasks.SessionTaskForm
import app.hapi.companion.feature.chat.tasks.SessionTaskHistory
import app.hapi.companion.feature.chat.tasks.SessionTasks
import app.hapi.companion.feature.chat.tasks.TaskHistoryUi
import app.hapi.companion.feature.chat.tasks.TaskKind
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.companion.ui.components.clockParts
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi
import java.time.ZoneId

/**
 * The schedule panel (B-M16b, web `ScheduleTimePicker.tsx` twin): Relative /
 * Specific tabs; Relative = the exact web preset set (`+5m/+30m/+1h/+4h`,
 * labels unlocalized like the web) in a 2×2 grid with the active preset
 * highlighted; Specific = date + time fields (the web's single
 * `datetime-local` box, minute resolution, split for touch keyboards) with
 * the 30 s-grace / 7-day validation, error shown red and cleared on edit,
 * Submit disabled while empty — the web's exact submit gating.
 *
 * web 同构/分歧:
 * - 分歧 (placement): the web anchors a fixed panel above the clock button
 *   (bottom sheet on touch viewports); Android renders it above the input
 *   card like the slash/mention dropdowns, the composer's popup precedent.
 * - 分歧 (entry): the web's single `datetime-local` box relies on browser
 *   affordances for the `YYYY-MM-DDTHH:mm` shape; Android splits it into two
 *   digit-keyboard fields (minute resolution) whose separators the masks
 *   insert as digits arrive ([ScheduleSend.maskDateInput] /
 *   [ScheduleSend.maskTimeInput] — a numeric IME has no `-`/`:` keys), with
 *   the 30 s-grace / 7-day validation, error shown red and cleared on edit
 *   (plus an Android-only invalid-shape error, since two text fields can be
 *   submitted half-typed), Submit disabled while either field is empty.
 * - 分歧 (dismiss): the web closes on outside-pointer-down; Android closes on
 *   the clock-button toggle and on selection, matching the dropdown
 *   precedent. Closing without picking never touches the pending value
 *   (web: "关面板不动已选值").
 * - 分歧 (mutual exclusion): an open panel is dismissed the moment the
 *   attachment tray grows a chip ([ChatComposer]); the ViewModel rejects
 *   arming over the tray regardless, and validates again before consuming
 *   uploads on send.
 * - The web's `min`/`max` input attributes are browser affordances; the real
 *   gate is [ScheduleSend.validateSpecificDatetime], as on the web.
 */
@Composable
internal fun ScheduleTimePicker(
    pendingSchedule: PendingSchedule?,
    onSchedule: (PendingSchedule) -> Unit,
    modifier: Modifier = Modifier,
    /** Injectable clock for previews; validation runs on submit, like the web. */
    now: () -> Long = System::currentTimeMillis,
    /**
     * When the plan's 5h session limit resets (epoch ms), if known (SOF-35).
     * Offers "Nach Reset des Session-Limits" (reset + 2 min) and the two
     * windows after it (SOF-102) while the reset lies ahead; hidden once it
     * passed (web `computeLimitResetOptions`).
     */
    limitResetAt: Long? = null,
    /**
     * Repeat / queue tasks (SOF-107, web `ScheduleTaskOptions`): adds the
     * mode switch "Später senden / Wiederholen / Warteschlange" and the
     * history. Null offers "send later" alone.
     */
    tasks: ScheduleTaskOptions? = null,
    /** Close the panel (a task was created). */
    onClose: () -> Unit = {},
) {
    var mode by remember { mutableStateOf(SchedulePanelMode.Later) }
    var tab by remember { mutableStateOf(SchedulePickerTab.Relative) }
    var customAmount by remember { mutableStateOf("") }
    var customHours by remember { mutableStateOf(false) }
    var dateText by remember { mutableStateOf("") }
    var timeText by remember { mutableStateOf("") }
    var specificError by remember { mutableStateOf<ScheduleSend.SpecificError?>(null) }
    val dialogDescription = stringResource(R.string.chat_schedule_send)

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = RoundedCornerShape(12.dp),
        tonalElevation = 2.dp,
        modifier = modifier
            .fillMaxWidth()
            .semantics { contentDescription = dialogDescription },
    ) {
        Column(
            modifier = Modifier
                .heightIn(max = 360.dp)
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text(
                    text = stringResource(
                        when {
                            mode == SchedulePanelMode.History -> R.string.tasks_history_title
                            tasks != null -> R.string.tasks_mode_label
                            else -> R.string.chat_schedule_send
                        },
                    ),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.hapi.hint,
                    modifier = Modifier.weight(1f),
                )
                if (tasks != null) {
                    TextButton(
                        onClick = {
                            if (mode == SchedulePanelMode.History) {
                                mode = SchedulePanelMode.Later
                                tasks.onCloseHistory()
                            } else {
                                mode = SchedulePanelMode.History
                                tasks.onOpenHistory()
                            }
                        },
                        modifier = Modifier.testTag("schedule-task-history"),
                    ) {
                        Text(
                            stringResource(
                                if (mode == SchedulePanelMode.History) R.string.tasks_history_back else R.string.tasks_history,
                            ),
                        )
                    }
                }
            }
            if (tasks != null) {
                // The history must not keep refetching once the panel is gone.
                DisposableEffect(Unit) { onDispose { tasks.onCloseHistory() } }
            }
            if (tasks != null && mode != SchedulePanelMode.History) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    listOf(
                        SchedulePanelMode.Later to R.string.tasks_mode_later,
                        SchedulePanelMode.Repeat to R.string.tasks_mode_repeat,
                        SchedulePanelMode.Queue to R.string.tasks_mode_queue,
                    ).forEach { (value, label) ->
                        PickerTab(
                            label = stringResource(label),
                            selected = mode == value,
                            onClick = { mode = value },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("schedule-mode-${value.name.lowercase()}"),
                        )
                    }
                }
            }
            if (tasks != null && mode == SchedulePanelMode.History) {
                SessionTaskHistory(history = tasks.history ?: TaskHistoryUi())
                return@Column
            }
            if (tasks != null && (mode == SchedulePanelMode.Repeat || mode == SchedulePanelMode.Queue)) {
                val kind = if (mode == SchedulePanelMode.Repeat) TaskKind.Repeat else TaskKind.Queue
                key(kind) {
                    SessionTaskForm(
                        kind = kind,
                        creating = true,
                        initialText = if (kind == TaskKind.Repeat) tasks.draftText else "",
                        initialItems = if (kind == TaskKind.Queue && tasks.draftText.isNotBlank()) listOf(tasks.draftText) else emptyList(),
                        now = now,
                        onSubmit = { values ->
                            tasks.onCreate(SessionTasks.buildCreateRequest(values))
                            if (SessionTasks.usedDraft(tasks.draftText, values)) tasks.onDraftConsumed()
                            onClose()
                        },
                    )
                }
                return@Column
            }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                PickerTab(
                    label = stringResource(R.string.chat_schedule_relative_tab),
                    selected = tab == SchedulePickerTab.Relative,
                    onClick = { tab = SchedulePickerTab.Relative },
                    modifier = Modifier.weight(1f),
                )
                PickerTab(
                    label = stringResource(R.string.chat_schedule_specific_tab),
                    selected = tab == SchedulePickerTab.Specific,
                    onClick = { tab = SchedulePickerTab.Specific },
                    modifier = Modifier.weight(1f),
                )
            }
            when (tab) {
                // The 2×2 preset grid as two rows of two (web `grid
                // grid-cols-2`); cell order follows [ScheduleSend.PRESETS].
                SchedulePickerTab.Relative -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        PresetCell(
                            preset = ScheduleSend.PRESETS[0],
                            pendingSchedule = pendingSchedule,
                            onSchedule = onSchedule,
                            modifier = Modifier.weight(1f),
                        )
                        PresetCell(
                            preset = ScheduleSend.PRESETS[1],
                            pendingSchedule = pendingSchedule,
                            onSchedule = onSchedule,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        PresetCell(
                            preset = ScheduleSend.PRESETS[2],
                            pendingSchedule = pendingSchedule,
                            onSchedule = onSchedule,
                            modifier = Modifier.weight(1f),
                        )
                        PresetCell(
                            preset = ScheduleSend.PRESETS[3],
                            pendingSchedule = pendingSchedule,
                            onSchedule = onSchedule,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    CustomDelayRow(
                        amount = customAmount,
                        hours = customHours,
                        onAmountChange = { customAmount = it },
                        onUnitChange = { customHours = it },
                        onApply = { delayMs -> onSchedule(PendingSchedule.Relative(delayMs)) },
                    )
                    val renderNow = now()
                    ScheduleSend.computeLimitResetOptions(limitResetAt, renderNow).forEach { option ->
                        AfterLimitResetCell(
                            option = option,
                            now = renderNow,
                            onClick = { onSchedule(PendingSchedule.Absolute(option.fireAt)) },
                        )
                    }
                }
                SchedulePickerTab.Specific -> SpecificPicker(
                    dateText = dateText,
                    timeText = timeText,
                    error = specificError,
                    onDateChange = {
                        dateText = ScheduleSend.maskDateInput(it)
                        specificError = null
                    },
                    onTimeChange = {
                        timeText = ScheduleSend.maskTimeInput(it)
                        specificError = null
                    },
                    onSubmit = {
                        val parsed = ScheduleSend.parseSpecificInput(dateText, timeText, ZoneId.systemDefault())
                        // A shape the mask cannot complete (partial date,
                        // "9:9", Feb 30) surfaces as an inline error instead
                        // of silently failing the submit tap.
                        if (parsed == null) {
                            specificError = ScheduleSend.SpecificError.Invalid
                            return@SpecificPicker
                        }
                        val error = ScheduleSend.validateSpecificDatetime(parsed, now())
                        if (error != null) {
                            specificError = error
                        } else {
                            onSchedule(PendingSchedule.Absolute(parsed))
                        }
                    },
                )
            }
        }
    }
}

private enum class SchedulePickerTab { Relative, Specific }

/** What the panel does (web `PanelMode`). */
private enum class SchedulePanelMode { Later, Repeat, Queue, History }

/**
 * Repeat and queue tasks in the clock panel (SOF-107, web
 * `ScheduleTaskOptions`). Without it the panel offers "send later" alone.
 */
class ScheduleTaskOptions(
    /** The composer's text: a new task starts from it. */
    val draftText: String,
    /** Create the task; throws to keep the panel open with the error. */
    val onCreate: suspend (CreateSessionTaskRequest) -> Unit,
    /** The composer's text became a task: clear the composer. */
    val onDraftConsumed: () -> Unit,
    /** The history while it is open (null = closed / not loaded yet). */
    val history: TaskHistoryUi?,
    val onOpenHistory: () -> Unit,
    val onCloseHistory: () -> Unit,
)

/** One half-width tab pill; the selected one gets the filled background. */
@Composable
private fun PickerTab(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Surface(
        color = if (selected) {
            MaterialTheme.colorScheme.surfaceContainerHighest
        } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
        },
        contentColor = if (selected) {
            MaterialTheme.colorScheme.onSurface
        } else {
            MaterialTheme.hapi.hint
        },
        shape = RoundedCornerShape(8.dp),
        onClick = onClick,
        modifier = modifier,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(vertical = 6.dp),
        )
    }
}

/** One preset cell; the active preset renders accent-filled (web blue → primary). */
@Composable
private fun PresetCell(
    preset: String,
    pendingSchedule: PendingSchedule?,
    onSchedule: (PendingSchedule) -> Unit,
    modifier: Modifier = Modifier,
) {
    val selected = pendingSchedule is PendingSchedule.Preset && pendingSchedule.preset == preset
    Surface(
        color = if (selected) {
            MaterialTheme.colorScheme.primary
        } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
        },
        contentColor = if (selected) {
            MaterialTheme.colorScheme.onPrimary
        } else {
            MaterialTheme.colorScheme.onSurface
        },
        shape = RoundedCornerShape(10.dp),
        border = if (selected) null else BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
        onClick = { onSchedule(PendingSchedule.Preset(preset)) },
        modifier = modifier,
    ) {
        Text(
            text = preset,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(vertical = 10.dp),
        )
    }
}

/**
 * Custom relative delay (SOF-35, web number + Min./Std. select + Planen):
 * the amount accepts decimals; Apply stays disabled until
 * [ScheduleSend.parseCustomDelay] accepts it (1 minute to 7 days).
 */
@Composable
private fun CustomDelayRow(
    amount: String,
    hours: Boolean,
    onAmountChange: (String) -> Unit,
    onUnitChange: (Boolean) -> Unit,
    onApply: (Long) -> Unit,
) {
    val delayMs = ScheduleSend.parseCustomDelay(amount, hours)
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
    ) {
        OutlinedTextField(
            value = amount,
            onValueChange = { value -> onAmountChange(value.filter { it.isDigit() || it == '.' || it == ',' }.take(6)) },
            modifier = Modifier
                .weight(1f)
                .testTag("schedule-custom-amount"),
            singleLine = true,
            placeholder = { Text(stringResource(R.string.chat_schedule_custom_amount)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        )
        FilterChip(
            selected = !hours,
            onClick = { onUnitChange(false) },
            label = { Text(stringResource(R.string.chat_schedule_custom_minutes)) },
        )
        FilterChip(
            selected = hours,
            onClick = { onUnitChange(true) },
            label = { Text(stringResource(R.string.chat_schedule_custom_hours)) },
        )
        Button(
            onClick = { delayMs?.let(onApply) },
            enabled = delayMs != null,
            modifier = Modifier.testTag("schedule-custom-apply"),
        ) {
            Text(stringResource(R.string.chat_schedule_custom_apply))
        }
    }
}

/**
 * "Nach Reset des Session-Limits (14:32)" and the later windows (SOF-102,
 * "Ein/Zwei Session-Fenster später") — full-width cells under the presets,
 * with the date when not today.
 */
@Composable
private fun AfterLimitResetCell(option: ScheduleSend.LimitResetOption, now: Long, onClick: () -> Unit) {
    val context = LocalContext.current
    val parts = clockParts(context, option.fireAt, now)
    val clock = if (parts.date == null) parts.time else "${parts.date}, ${parts.time}"
    val label = when (option.windowsLater) {
        0 -> R.string.chat_schedule_after_limit_reset
        1 -> R.string.chat_schedule_one_window_later
        else -> R.string.chat_schedule_two_windows_later
    }
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant),
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .testTag(if (option.windowsLater == 0) "schedule-after-limit-reset" else "schedule-after-limit-reset-${option.windowsLater}"),
    ) {
        Text(
            text = stringResource(label, clock),
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
        )
    }
}

/** The Specific tab: date + time entry, error/hint line, full-width Submit. */
@Composable
private fun SpecificPicker(
    dateText: String,
    timeText: String,
    error: ScheduleSend.SpecificError?,
    onDateChange: (String) -> Unit,
    onTimeChange: (String) -> Unit,
    onSubmit: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            // Format hints, not prose — kept unlocalized like the web's
            // datetime-local pattern (YYYY-MM-DDTHH:mm). The keyboard stays
            // Number: the masks below insert the `-`/`:` separators the
            // digit IME cannot type (web browsers give datetime-local the
            // same affordance natively).
            OutlinedTextField(
                value = dateText,
                onValueChange = onDateChange,
                modifier = Modifier
                    .weight(1.4f)
                    .testTag("schedule-date-input"),
                singleLine = true,
                placeholder = { Text("YYYY-MM-DD") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            )
            OutlinedTextField(
                value = timeText,
                onValueChange = onTimeChange,
                modifier = Modifier
                    .weight(1f)
                    .testTag("schedule-time-input"),
                singleLine = true,
                placeholder = { Text("HH:mm") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            )
        }
        Text(
            text = when (error) {
                ScheduleSend.SpecificError.Past -> stringResource(R.string.chat_schedule_error_past)
                ScheduleSend.SpecificError.TooFar -> stringResource(R.string.chat_schedule_error_too_far)
                ScheduleSend.SpecificError.Invalid -> stringResource(R.string.chat_schedule_error_invalid)
                null -> stringResource(R.string.chat_schedule_specific_hint)
            },
            style = MaterialTheme.typography.labelSmall,
            color = if (error != null) {
                MaterialTheme.colorScheme.error
            } else {
                MaterialTheme.hapi.hint
            },
        )
        Button(
            onClick = onSubmit,
            enabled = dateText.isNotBlank() && timeText.isNotBlank(),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("schedule-submit"),
        ) {
            Text(stringResource(R.string.chat_schedule_send))
        }
    }
}

// -------------------------------------------------------------- previews --

@Preview(showBackground = true)
@Composable
private fun ScheduleTimePickerPreview() {
    HapiTheme {
        Surface {
            ScheduleTimePicker(
                pendingSchedule = PendingSchedule.Preset("+30m"),
                onSchedule = {},
            )
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun ScheduleTimePickerAbsolutePreview() {
    HapiTheme {
        Surface {
            ScheduleTimePicker(
                pendingSchedule = PendingSchedule.Absolute(1_761_000_000_000),
                onSchedule = {},
            )
        }
    }
}
