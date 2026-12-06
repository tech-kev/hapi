package app.hapi.companion.feature.chat.tasks

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.SessionTask
import kotlinx.coroutines.delay

/** Row actions of the task bar. */
internal class SessionTaskActions(
    val onSetPaused: (SessionTask, Boolean) -> Unit,
    val onRunNow: (SessionTask) -> Unit,
    val onDelete: (SessionTask) -> Unit,
    /** Save an edit; throws so the form keeps the error. */
    val onUpdate: suspend (SessionTask, TaskFormValues) -> Unit,
    val onDismissNotice: () -> Unit,
)

/**
 * Bar above the queued messages with the session's repeat and queue tasks
 * (SOF-107, web `SessionTasksBar.tsx`): kind, schedule, progress, next
 * prompt and status, with pause/resume, run now, edit and delete (asks
 * first). Hidden while the session has no task. Android difference: the
 * edit form opens in a dialog instead of unfolding inside the row.
 */
@Composable
internal fun SessionTasksBar(
    state: SessionTasksUi,
    sessionBusy: Boolean,
    actions: SessionTaskActions,
    modifier: Modifier = Modifier,
) {
    if (state.unsupported || state.tasks.isEmpty()) return
    val resources = LocalContext.current.resources
    // Keep "Nächster Lauf: in 5 Min." fresh (web: every 30 s).
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    var editing by remember { mutableStateOf<SessionTask?>(null) }
    var confirmDeleteId by remember { mutableStateOf<String?>(null) }

    Surface(
        color = MaterialTheme.hapi.composerSurface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(0.5.dp, MaterialTheme.hapi.divider),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp)
            .padding(top = 4.dp)
            .testTag("session-tasks-bar"),
    ) {
        Column(
            modifier = Modifier
                .animateContentSize()
                .heightIn(max = 220.dp)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 2.dp),
            ) {
                Icon(
                    painterResource(R.drawable.ic_sym_refresh),
                    contentDescription = null,
                    tint = MaterialTheme.hapi.textSecondary,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = stringResource(R.string.tasks_bar_title),
                    style = HapiTypography.caption,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.hapi.textSecondary,
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
            state.notice?.let { notice ->
                Text(
                    text = TaskLabels.notice(resources, notice),
                    style = HapiTypography.caption,
                    color = MaterialTheme.hapi.warning,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = actions.onDismissNotice)
                        .padding(horizontal = 14.dp, vertical = 2.dp)
                        .testTag("session-tasks-notice"),
                )
            }
            state.tasks.forEachIndexed { index, task ->
                key(task.id) {
                    if (index > 0) HorizontalDivider(color = MaterialTheme.hapi.divider, modifier = Modifier.padding(start = 14.dp))
                    TaskRow(
                        task = task,
                        now = now,
                        sessionBusy = sessionBusy,
                        busy = task.id in state.busyTaskIds,
                        confirmingDelete = confirmDeleteId == task.id,
                        onToggleDelete = { confirmDeleteId = if (confirmDeleteId == task.id) null else task.id },
                        onEdit = { editing = task },
                        actions = actions,
                    )
                }
            }
        }
    }

    // The task may change or vanish while its form is open; edit the newest copy.
    val editTask = editing?.let { open -> state.tasks.firstOrNull { it.id == open.id } }
    if (editing != null && editTask == null) editing = null
    if (editTask != null) {
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text(TaskLabels.kind(resources, editTask)) },
            text = {
                Box(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    SessionTaskForm(
                        kind = TaskKind.of(editTask),
                        creating = false,
                        initialText = if (editTask.isRepeat) editTask.items.firstOrNull()?.text.orEmpty() else "",
                        initialItems = if (editTask.isRepeat) emptyList() else editTask.unsentItems,
                        initialIntervalMs = editTask.intervalMs,
                        initialMaxRuns = editTask.maxRuns,
                        onCancel = { editing = null },
                        onSubmit = { values ->
                            actions.onUpdate(editTask, values)
                            editing = null
                        },
                    )
                }
            },
            confirmButton = {},
        )
    }
}

@Composable
private fun TaskRow(
    task: SessionTask,
    now: Long,
    sessionBusy: Boolean,
    busy: Boolean,
    confirmingDelete: Boolean,
    onToggleDelete: () -> Unit,
    onEdit: () -> Unit,
    actions: SessionTaskActions,
) {
    val resources = LocalContext.current.resources
    val status = SessionTasks.status(task, now, sessionBusy)
    val secondary = MaterialTheme.hapi.textSecondary
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 14.dp, end = 2.dp, top = 4.dp, bottom = 4.dp)
            .testTag("session-task-row"),
    ) {
        Row(verticalAlignment = Alignment.Top) {
            Column(modifier = Modifier.weight(1f).padding(top = 4.dp)) {
                Text(
                    text = listOf(
                        TaskLabels.kind(resources, task),
                        TaskLabels.schedule(resources, task),
                        TaskLabels.progress(resources, task),
                    ).joinToString(" · "),
                    style = HapiTypography.caption,
                    color = secondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                SessionTasks.nextPromptText(task)?.let { prompt ->
                    Text(
                        text = prompt,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    text = TaskLabels.status(resources, status, now),
                    style = HapiTypography.caption,
                    color = if (status.warning) MaterialTheme.hapi.warning else secondary,
                )
            }
            TaskIconAction(
                painter = if (task.paused) rememberVectorPainter(Icons.Filled.PlayArrow) else painterResource(R.drawable.ic_pause),
                label = stringResource(if (task.paused) R.string.tasks_action_resume else R.string.tasks_action_pause),
                enabled = !busy,
                onClick = { actions.onSetPaused(task, !task.paused) },
            )
            TaskIconAction(
                painter = painterResource(R.drawable.ic_sym_bolt),
                label = stringResource(R.string.tasks_action_run_now),
                enabled = !busy && !task.pending,
                onClick = { actions.onRunNow(task) },
            )
            TaskIconAction(
                painter = painterResource(R.drawable.ic_sym_edit),
                label = stringResource(R.string.tasks_action_edit),
                enabled = !busy,
                onClick = onEdit,
            )
            TaskIconAction(
                painter = painterResource(R.drawable.ic_sym_close),
                label = stringResource(R.string.tasks_action_delete),
                enabled = !busy,
                onClick = onToggleDelete,
            )
        }
        if (confirmingDelete) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = stringResource(R.string.tasks_delete_question),
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.weight(1f, fill = false),
                )
                TextButton(
                    onClick = {
                        onToggleDelete()
                        actions.onDelete(task)
                    },
                    enabled = !busy,
                    modifier = Modifier.testTag("session-task-confirm-delete"),
                ) {
                    Text(stringResource(R.string.tasks_action_confirm_delete), color = MaterialTheme.colorScheme.error)
                }
                TextButton(onClick = onToggleDelete) {
                    Text(stringResource(R.string.tasks_form_cancel))
                }
            }
        }
    }
}

@Composable
private fun TaskIconAction(
    painter: Painter,
    label: String,
    enabled: Boolean,
    tint: Color = MaterialTheme.hapi.textSecondary,
    onClick: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                role = Role.Button
                if (!enabled) disabled()
            },
    ) {
        Icon(
            painter,
            contentDescription = null,
            tint = if (enabled) tint else tint.copy(alpha = 0.38f),
            modifier = Modifier.size(18.dp),
        )
    }
}
