package app.hapi.companion.feature.chat.tasks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.ScheduleSend
import app.hapi.companion.feature.chat.shortErrorMessage
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.SessionTaskLimits
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/**
 * Form of a repeat or queue task (SOF-107, web `SessionTaskForm.tsx`), used
 * by the clock panel to create one and by the task bar to edit one. Same
 * limits and checks as the web ([SessionTasks.validateForm]); [onSubmit]
 * throws to keep the form open with "Speichern fehlgeschlagen: …".
 *
 * Android differences: the first run is two masked fields (date + time,
 * like the Specific tab of the schedule picker) instead of a
 * `datetime-local` box; the unit select is three chips.
 */
@Composable
internal fun SessionTaskForm(
    kind: TaskKind,
    creating: Boolean,
    onSubmit: suspend (TaskFormValues) -> Unit,
    modifier: Modifier = Modifier,
    initialText: String = "",
    initialItems: List<String> = emptyList(),
    initialIntervalMs: Long = SessionTasks.defaultIntervalMs(kind),
    initialMaxRuns: Int? = null,
    onCancel: (() -> Unit)? = null,
    now: () -> Long = System::currentTimeMillis,
) {
    val resources = LocalContext.current.resources
    val scope = rememberCoroutineScope()
    val initialInterval = remember { SessionTasks.splitInterval(initialIntervalMs) }
    var text by remember { mutableStateOf(initialText) }
    val items = remember {
        mutableStateListOf<String>().apply {
            val initial = initialItems.filter { it.isNotEmpty() }
            addAll(initial.ifEmpty { listOf("") })
        }
    }
    var amount by remember { mutableStateOf(initialInterval.first) }
    var unit by remember { mutableStateOf(initialInterval.second) }
    var firstRunDate by remember { mutableStateOf("") }
    var firstRunTime by remember { mutableStateOf("") }
    var maxRuns by remember { mutableStateOf(initialMaxRuns?.toString().orEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    val submit: () -> Unit = submit@{
        if (busy) return@submit
        val (values, formError) = SessionTasks.validateForm(
            TaskFormInput(
                kind = kind,
                creating = creating,
                text = text,
                items = items.toList(),
                amount = amount,
                unit = unit,
                firstRunDate = firstRunDate,
                firstRunTime = firstRunTime,
                maxRuns = maxRuns,
            ),
            now = now(),
        )
        if (formError != null || values == null) {
            error = formError?.let { TaskLabels.formError(resources, it) }
            return@submit
        }
        error = null
        busy = true
        scope.launch {
            try {
                onSubmit(values)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (failure: Exception) {
                error = resources.getString(
                    R.string.tasks_form_failed,
                    shortErrorMessage(failure) ?: failure.javaClass.simpleName,
                )
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("session-task-form-${kind.wire}"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (kind == TaskKind.Repeat) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it.take(SessionTaskLimits.MAX_TEXT_LENGTH) },
                label = { Text(stringResource(R.string.tasks_form_prompt)) },
                placeholder = { Text(stringResource(R.string.tasks_form_prompt_placeholder)) },
                minLines = 2,
                maxLines = 6,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("session-task-text"),
            )
        } else {
            items.forEachIndexed { index, item ->
                Row(verticalAlignment = Alignment.Top) {
                    OutlinedTextField(
                        value = item,
                        onValueChange = { items[index] = it.take(SessionTaskLimits.MAX_TEXT_LENGTH) },
                        label = { Text(stringResource(R.string.tasks_form_item, index + 1)) },
                        minLines = 1,
                        maxLines = 4,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("session-task-item-$index"),
                    )
                    Column {
                        IconButton(
                            onClick = {
                                if (index > 0) {
                                    val moved = items[index]
                                    items[index] = items[index - 1]
                                    items[index - 1] = moved
                                }
                            },
                            enabled = index > 0,
                            modifier = Modifier.size(36.dp),
                        ) {
                            Icon(
                                painterResource(R.drawable.ic_sym_arrow_upward),
                                contentDescription = stringResource(R.string.tasks_form_move_up),
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        IconButton(
                            onClick = {
                                if (items.size > 1) items.removeAt(index) else items[0] = ""
                            },
                            modifier = Modifier.size(36.dp),
                        ) {
                            Icon(
                                Icons.Filled.Close,
                                contentDescription = stringResource(R.string.tasks_form_remove_item),
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
            }
            if (items.size < SessionTaskLimits.MAX_ITEMS) {
                TextButton(onClick = { items.add("") }, modifier = Modifier.testTag("session-task-add-item")) {
                    Text("+ " + stringResource(R.string.tasks_form_add_item))
                }
            }
        }

        Text(
            text = stringResource(if (kind == TaskKind.Repeat) R.string.tasks_form_every else R.string.tasks_form_gap),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.hapi.hint,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = amount,
                onValueChange = { value -> amount = value.filter { it.isDigit() || it == '.' || it == ',' }.take(6) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier
                    .width(84.dp)
                    .testTag("session-task-interval"),
            )
            TaskIntervalUnit.entries.forEach { option ->
                FilterChip(
                    selected = unit == option,
                    onClick = { unit = option },
                    label = { Text(TaskLabels.unit(resources, option)) },
                )
            }
        }
        if (kind == TaskKind.Queue) {
            Text(
                text = stringResource(R.string.tasks_form_gap_hint),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.hapi.hint,
            )
        }

        if (creating) {
            Text(
                text = stringResource(R.string.tasks_form_first_run),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.hapi.hint,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                // Format hints, unlocalized like the schedule picker's Specific tab.
                OutlinedTextField(
                    value = firstRunDate,
                    onValueChange = { firstRunDate = ScheduleSend.maskDateInput(it) },
                    singleLine = true,
                    placeholder = { Text("YYYY-MM-DD") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier
                        .weight(1.4f)
                        .testTag("session-task-first-run-date"),
                )
                OutlinedTextField(
                    value = firstRunTime,
                    onValueChange = { firstRunTime = ScheduleSend.maskTimeInput(it) },
                    singleLine = true,
                    placeholder = { Text("HH:mm") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("session-task-first-run-time"),
                )
            }
        }

        if (kind == TaskKind.Repeat) {
            OutlinedTextField(
                value = maxRuns,
                onValueChange = { value -> maxRuns = value.filter { it.isDigit() }.take(5) },
                singleLine = true,
                label = { Text(stringResource(R.string.tasks_form_max_runs)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("session-task-max-runs"),
            )
        }

        val currentError = error
        if (currentError != null) {
            Text(
                text = currentError,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.testTag("session-task-error"),
            )
        } else if (creating) {
            Text(
                text = stringResource(R.string.tasks_form_hint),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.hapi.hint,
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Button(
                onClick = submit,
                enabled = !busy,
                modifier = Modifier
                    .weight(1f)
                    .testTag("session-task-submit"),
            ) {
                Text(stringResource(if (creating) R.string.tasks_form_create else R.string.tasks_form_save))
            }
            if (onCancel != null) {
                OutlinedButton(onClick = onCancel) {
                    Text(stringResource(R.string.tasks_form_cancel))
                }
            }
        }
    }
}
