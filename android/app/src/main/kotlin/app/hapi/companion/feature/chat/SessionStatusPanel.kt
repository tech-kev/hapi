package app.hapi.companion.feature.chat

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.chat.SessionStatusData
import app.hapi.protocol.chat.SessionStatusSubagent
import app.hapi.protocol.chat.SessionSubagentState
import app.hapi.protocol.chat.ThreadGoalStatus
import app.hapi.protocol.chat.elapsedSince
import app.hapi.protocol.chat.formatCompactDuration
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

/** Two columns once the panel is at least this wide (phone portrait stays single-column). */
private val TwoColumnMinWidth = 640.dp

/** Scroll cap for the expanded body (web `max-h-[min(50dvh,24rem)]`). */
internal val SessionStatusBodyMaxHeight = 384.dp

/**
 * Live status panel above the chat (SOF-72, web `SessionStatusPanel`):
 * thread goal, todo progress, running subagents and background tasks.
 * Collapsed by default to one header line (title + short counts); expands in
 * place. The background section reuses the SOF-49 rows with "Beenden" — the
 * status line's "N Hintergrund-Tasks laufen" opens the panel there instead of
 * a separate sheet: a non-zero [focusTerminalsRequest] scrolls the section
 * into view once, then [onFocusTerminalsHandled] resets it.
 *
 * Nothing ticks while collapsed; the one-second clock runs only while a row
 * is still moving. [now] is the wall clock; tests substitute a counted one.
 */
@Composable
internal fun SessionStatusPanel(
    status: SessionStatusData,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    stopStates: Map<String, BackgroundTaskStopState>,
    onStopTask: (String) -> Unit,
    modifier: Modifier = Modifier,
    bodyMaxHeight: Dp = SessionStatusBodyMaxHeight,
    focusTerminalsRequest: Int = 0,
    onFocusTerminalsHandled: () -> Unit = {},
    now: () -> Long = System::currentTimeMillis,
    /** Opens an agent's output by its Agent call id; the second value is its title. */
    onOpenAgent: ((String, String) -> Unit)? = null,
) {
    Surface(
        modifier = modifier
            .testTag("session-status-panel")
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.hapi.divider),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) { onExpandedChange(!expanded) }
                    .padding(horizontal = 12.dp, vertical = 10.dp)
                    .testTag("session-status-header"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.session_status_title),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = statusSummary(status),
                    style = HapiTypography.caption,
                    color = MaterialTheme.hapi.hint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .padding(start = 8.dp),
                )
                Icon(
                    painterResource(if (expanded) R.drawable.ic_sym_expand_more else R.drawable.ic_sym_chevron_right),
                    contentDescription = null,
                    tint = MaterialTheme.hapi.hint,
                    modifier = Modifier
                        .padding(start = 8.dp)
                        .size(16.dp),
                )
            }
            if (expanded) {
                HorizontalDivider(color = MaterialTheme.hapi.divider)
                StatusSections(
                    status = status,
                    nowMs = tickingNowMillis(status.hasLiveElapsed, now),
                    bodyMaxHeight = bodyMaxHeight,
                    stopStates = stopStates,
                    onStopTask = onStopTask,
                    onOpenAgent = onOpenAgent,
                    focusTerminalsRequest = focusTerminalsRequest,
                    onFocusTerminalsHandled = onFocusTerminalsHandled,
                )
            }
        }
    }
}

/** Collapsed header counts: `Aufgaben 2/5 · 1 Subagent · 2 Hintergrund-Tasks`. */
@Composable
private fun statusSummary(status: SessionStatusData): String = listOfNotNull(
    status.tasks.takeIf { it.isNotEmpty() }?.let {
        stringResource(R.string.session_status_summary_tasks, status.completedTaskCount, it.size)
    },
    status.subagents.size.takeIf { it > 0 }?.let {
        pluralStringResource(R.plurals.session_status_summary_subagents, it, it)
    },
    status.terminals.size.takeIf { it > 0 }?.let {
        pluralStringResource(R.plurals.session_status_summary_terminals, it, it)
    },
).joinToString(" · ")

/**
 * The one-second clock the expanded sections read. Composed only inside the
 * expanded branch, so it starts with the current time when the panel opens
 * and is torn down — coroutine included — when it collapses or nothing is
 * left to time.
 */
@Composable
private fun tickingNowMillis(ticking: Boolean, now: () -> Long): Long {
    val nowMs = remember { mutableLongStateOf(now()) }
    if (ticking) {
        LaunchedEffect(Unit) {
            while (true) {
                nowMs.longValue = now()
                delay(1_000)
            }
        }
    }
    return nowMs.longValue
}

private enum class StatusSectionKind { GOAL, TASKS, SUBAGENTS, TERMINALS }

@Composable
private fun StatusSections(
    status: SessionStatusData,
    nowMs: Long,
    bodyMaxHeight: Dp,
    stopStates: Map<String, BackgroundTaskStopState>,
    onStopTask: (String) -> Unit,
    onOpenAgent: ((String, String) -> Unit)?,
    focusTerminalsRequest: Int,
    onFocusTerminalsHandled: () -> Unit,
) {
    val sections = listOfNotNull(
        StatusSectionKind.GOAL.takeIf { status.goal != null },
        StatusSectionKind.TASKS.takeIf { status.tasks.isNotEmpty() },
        StatusSectionKind.SUBAGENTS.takeIf { status.subagents.isNotEmpty() },
        StatusSectionKind.TERMINALS.takeIf { status.terminals.isNotEmpty() },
    )
    val scrollState = rememberScrollState()
    // Content offset of the row holding the background section; -1 until placed.
    var terminalsOffset by remember { mutableIntStateOf(-1) }
    LaunchedEffect(focusTerminalsRequest) {
        if (focusTerminalsRequest <= 0) return@LaunchedEffect
        val offset = snapshotFlow { terminalsOffset }.first { it >= 0 }
        scrollState.animateScrollTo(offset)
        // One-shot: a later collapse/expand must not jump there again.
        onFocusTerminalsHandled()
    }

    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val twoColumns = maxWidth >= TwoColumnMinWidth
        val rows: List<List<StatusSectionKind>> = if (twoColumns) sections.chunked(2) else sections.map { listOf(it) }
        Column(
            modifier = Modifier
                .heightIn(max = bodyMaxHeight)
                .verticalScroll(scrollState)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            rows.forEach { row ->
                val holdsTerminals = StatusSectionKind.TERMINALS in row
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = if (holdsTerminals) {
                        Modifier.onPlaced { terminalsOffset = it.positionInParent().y.roundToInt() }
                    } else {
                        Modifier
                    },
                ) {
                    row.forEach { kind ->
                        StatusSectionCell(
                            kind = kind,
                            status = status,
                            nowMs = nowMs,
                            stopStates = stopStates,
                            onStopTask = onStopTask,
                            onOpenAgent = onOpenAgent,
                        )
                    }
                    // Two columns: a lone trailing section keeps to its half.
                    if (twoColumns && row.size == 1) {
                        Box(modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

/** Cell of one section; tagged so tests can find where a section lands. */
@Composable
private fun RowScope.StatusSectionCell(
    kind: StatusSectionKind,
    status: SessionStatusData,
    nowMs: Long,
    stopStates: Map<String, BackgroundTaskStopState>,
    onStopTask: (String) -> Unit,
    onOpenAgent: ((String, String) -> Unit)?,
) {
    Box(modifier = Modifier.weight(1f).testTag("session-status-${kind.name.lowercase()}")) {
        when (kind) {
            StatusSectionKind.GOAL -> status.goal?.let { goal ->
                Section(title = stringResource(R.string.session_status_goal)) {
                    Text(
                        text = goal.objective,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    val used = if (goal.timeUsedSeconds > 0) {
                        " · " + formatCompactDuration(goal.timeUsedSeconds * 1000)
                    } else {
                        ""
                    }
                    Text(
                        text = goalStatusLabel(goal.status) + used,
                        style = HapiTypography.caption,
                        color = MaterialTheme.hapi.hint,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
            }

            StatusSectionKind.TASKS -> Section(
                title = stringResource(R.string.session_status_tasks) +
                    " · ${status.completedTaskCount}/${status.tasks.size}",
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    status.tasks.forEach { task -> TaskRow(text = task.content, status = task.status) }
                }
            }

            StatusSectionKind.SUBAGENTS -> Section(title = stringResource(R.string.session_status_subagents)) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    status.subagents.forEach { subagent ->
                        SubagentRow(
                            subagent = subagent,
                            nowMs = nowMs,
                            onOpen = onOpenAgent?.let { open -> { open(subagent.id, subagent.title) } },
                        )
                    }
                }
            }

            StatusSectionKind.TERMINALS -> Section(title = stringResource(R.string.chat_background_tasks_title)) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    status.terminals.forEach { terminal ->
                        BackgroundTaskRow(
                            task = terminal,
                            nowMs = nowMs,
                            stopState = stopStates[terminal.id],
                            onStop = { onStopTask(terminal.id) },
                            onOpen = terminal.agentCallId?.let { callId ->
                                onOpenAgent?.let { open -> { open(callId, terminal.command) } }
                            },
                        )
                    }
                }
            }
        }
    }
}

/** Localized goal status label; unknown statuses fall back to the raw value. */
@Composable
private fun goalStatusLabel(status: String): String = when (status) {
    ThreadGoalStatus.ACTIVE -> stringResource(R.string.session_status_goal_active)
    ThreadGoalStatus.PAUSED -> stringResource(R.string.session_status_goal_paused)
    ThreadGoalStatus.BUDGET_LIMITED -> stringResource(R.string.session_status_goal_budget_limited)
    ThreadGoalStatus.USAGE_LIMITED -> stringResource(R.string.session_status_goal_usage_limited)
    ThreadGoalStatus.BLOCKED -> stringResource(R.string.session_status_goal_blocked)
    ThreadGoalStatus.COMPLETE -> stringResource(R.string.session_status_goal_complete)
    else -> status
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column {
        Text(
            text = title,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.hapi.hint,
        )
        Column(modifier = Modifier.padding(top = 4.dp)) {
            content()
        }
    }
}

/** One todo: checked once done, a neutral spinner while in progress, an empty box otherwise. */
@Composable
private fun TaskRow(text: String, status: String) {
    val completed = status == "completed"
    val inProgress = status == "in_progress"
    val tone = if (completed) MaterialTheme.hapi.textSecondary else MaterialTheme.colorScheme.onSurface
    Row {
        Box(modifier = Modifier.size(16.dp), contentAlignment = Alignment.Center) {
            when {
                completed -> Text("☑", style = MaterialTheme.typography.bodyMedium, color = tone)
                inProgress -> CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 1.5.dp,
                    color = MaterialTheme.hapi.textSecondary,
                )
                else -> Text("☐", style = MaterialTheme.typography.bodyMedium, color = tone)
            }
        }
        Text(
            text = text.trim().ifEmpty { stringResource(R.string.session_status_task_empty) },
            style = MaterialTheme.typography.bodyMedium,
            color = tone,
            textDecoration = if (completed) TextDecoration.LineThrough else null,
            modifier = Modifier.padding(start = 6.dp),
        )
    }
}

@Composable
private fun SubagentRow(subagent: SessionStatusSubagent, nowMs: Long, onOpen: (() -> Unit)?) {
    val label = when (subagent.state) {
        SessionSubagentState.ERROR -> stringResource(R.string.session_status_subagent_error)
        SessionSubagentState.WAITING -> stringResource(R.string.session_status_subagent_waiting)
        else -> stringResource(R.string.session_status_subagent_running)
    }
    // A failed call without a recorded end shows no clock (web parity).
    val elapsed = if (subagent.state == SessionSubagentState.ERROR && subagent.endedAt == null) {
        null
    } else {
        elapsedSince(subagent.startedAt, subagent.endedAt ?: nowMs)
    }
    Column(modifier = Modifier.openable(onOpen)) {
        Row(verticalAlignment = Alignment.Top) {
            Box(modifier = Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                when (subagent.state) {
                    SessionSubagentState.ERROR -> StatusSymbol(
                        icon = R.drawable.ic_sym_error,
                        tint = MaterialTheme.colorScheme.error,
                        label = label,
                    )
                    SessionSubagentState.WAITING -> StatusSymbol(
                        icon = R.drawable.ic_sym_hourglass_empty,
                        tint = MaterialTheme.hapi.warning,
                        label = label,
                    )
                    else -> CircularProgressIndicator(
                        modifier = Modifier.size(14.dp),
                        strokeWidth = 1.5.dp,
                        color = MaterialTheme.hapi.textSecondary,
                    )
                }
            }
            Text(
                text = if (onOpen == null) subagent.title else "${subagent.title} ›",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 6.dp),
            )
            Text(
                text = label + (elapsed?.let { " · $it" } ?: ""),
                style = HapiTypography.caption,
                color = when (subagent.state) {
                    SessionSubagentState.ERROR -> MaterialTheme.colorScheme.error
                    SessionSubagentState.WAITING -> MaterialTheme.hapi.warning
                    else -> MaterialTheme.hapi.textSecondary
                },
                modifier = Modifier.padding(start = 8.dp),
            )
        }
        subagent.detail?.let { detail ->
            Text(
                text = detail,
                style = HapiTypography.caption,
                color = MaterialTheme.hapi.hint,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 22.dp, top = 1.dp),
            )
        }
    }
}

/** A tinted Material Symbol that names its meaning to accessibility services. */
@Composable
private fun StatusSymbol(@DrawableRes icon: Int, tint: Color, label: String) {
    Icon(
        painterResource(icon),
        contentDescription = label,
        tint = tint,
        modifier = Modifier.size(16.dp),
    )
}
