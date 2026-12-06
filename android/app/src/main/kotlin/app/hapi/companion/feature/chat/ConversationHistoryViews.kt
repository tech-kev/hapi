package app.hapi.companion.feature.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.ClaudeModelSummary

/**
 * The "⋯" history menu on a user message or under an agent answer (SOF-99
 * part 2): Fork, Rewind, Branch with options — only the actions the row
 * offers (see [buildHistoryActions]).
 */
@Composable
internal fun HistoryActionsButton(
    actions: MessageHistoryActions,
    onAction: (HistoryAction) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(28.dp)
                .clip(CircleShape)
                .clickable(enabled = enabled, role = Role.Button) { open = true }
                .testTag("chat-history-actions"),
        ) {
            Icon(
                painterResource(R.drawable.ic_sym_more_horiz),
                contentDescription = stringResource(R.string.chat_history_actions),
                tint = MaterialTheme.hapi.textSecondary,
                modifier = Modifier.size(16.dp),
            )
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            val fork = when {
                actions.forkCurrent -> HistoryAction.Fork(null)
                actions.forkAtLocalId != null -> HistoryAction.Fork(actions.forkAtLocalId)
                else -> null
            }
            if (fork != null) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_history_fork)) },
                    onClick = {
                        open = false
                        onAction(fork)
                    },
                    modifier = Modifier.testTag("chat-history-fork"),
                )
            }
            actions.rewindLocalId?.let { localId ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_history_rewind)) },
                    onClick = {
                        open = false
                        onAction(HistoryAction.Rewind(localId))
                    },
                    modifier = Modifier.testTag("chat-history-rewind"),
                )
            }
            actions.branch?.let { point ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.chat_history_branch)) },
                    onClick = {
                        open = false
                        onAction(HistoryAction.Branch(point))
                    },
                    modifier = Modifier.testTag("chat-history-branch"),
                )
            }
        }
    }
}

/**
 * Every dialog of the fork/rewind flow: preview (web `ForkPreviewDialog`),
 * the plain confirm for hubs without a preview route, the preview error,
 * and the "fork here instead" offer after an ambiguous rewind.
 */
@Composable
internal fun ForkFlowDialogs(
    flow: ForkFlowUi,
    /** Older messages exist beyond the loaded window. */
    prefixMayHaveMore: Boolean,
    controller: ForkFlowController,
) {
    val preview = flow.preview
    when {
        preview != null -> ForkPreviewDialog(
            view = preview,
            prefixMayHaveMore = prefixMayHaveMore || preview.prefixTruncated,
            stale = flow.stale,
            loading = flow.loading,
            confirming = flow.confirming,
            error = flow.confirmError,
            onCancel = controller::close,
            onConfirm = controller::confirm,
        )
        flow.legacy -> AlertDialog(
            onDismissRequest = { if (!flow.confirming) controller.close() },
            title = {
                Text(stringResource(if (flow.rewind) R.string.rewind_confirm_title else R.string.fork_confirm_title))
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        stringResource(
                            if (flow.rewind) R.string.rewind_confirm_description else R.string.fork_confirm_description,
                        ),
                    )
                    flow.confirmError?.let { ErrorBox(it) }
                }
            },
            confirmButton = {
                TextButton(onClick = controller::confirm, enabled = !flow.confirming) {
                    Text(
                        stringResource(
                            when {
                                flow.confirming && flow.rewind -> R.string.rewind_confirming
                                flow.confirming -> R.string.fork_confirming
                                flow.rewind -> R.string.chat_history_rewind
                                else -> R.string.chat_history_fork
                            },
                        ),
                        color = if (flow.rewind) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = controller::close, enabled = !flow.confirming) {
                    Text(stringResource(R.string.fork_preview_cancel))
                }
            },
        )
        flow.errorMessage != null -> AlertDialog(
            onDismissRequest = controller::close,
            title = {
                Text(stringResource(if (flow.rewind) R.string.rewind_confirm_title else R.string.fork_confirm_title))
            },
            text = { Text(flow.errorMessage.ifEmpty { stringResource(R.string.history_error_default) }) },
            confirmButton = {
                if (flow.errorRetryable) {
                    TextButton(onClick = controller::retry) { Text(stringResource(R.string.chat_retry)) }
                } else {
                    TextButton(onClick = controller::close) { Text(stringResource(R.string.history_error_dismiss)) }
                }
            },
            dismissButton = if (flow.errorRetryable) {
                { TextButton(onClick = controller::close) { Text(stringResource(R.string.fork_preview_cancel)) } }
            } else {
                null
            },
        )
        flow.loading -> AlertDialog(
            onDismissRequest = controller::close,
            title = {
                Text(stringResource(if (flow.rewind) R.string.fork_preview_rewind_title else R.string.fork_preview_title))
            },
            text = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text(stringResource(R.string.fork_preview_loading))
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = controller::close) { Text(stringResource(R.string.fork_preview_cancel)) }
            },
        )
    }
    if (flow.rewindFallbackLocalId != null) {
        AlertDialog(
            onDismissRequest = controller::dismissRewindFallback,
            title = { Text(stringResource(R.string.rewind_fallback_title)) },
            text = { Text(stringResource(R.string.rewind_fallback_description)) },
            confirmButton = {
                TextButton(onClick = controller::acceptRewindFallback) {
                    Text(stringResource(R.string.rewind_fallback_fork))
                }
            },
            dismissButton = {
                TextButton(onClick = controller::dismissRewindFallback) {
                    Text(stringResource(R.string.fork_preview_cancel))
                }
            },
        )
    }
}

@Composable
private fun ForkPreviewDialog(
    view: ForkPreviewView,
    prefixMayHaveMore: Boolean,
    stale: Boolean,
    loading: Boolean,
    confirming: Boolean,
    error: String?,
    onCancel: () -> Unit,
    onConfirm: () -> Unit,
) {
    val rewind = view.rewind
    val accent = if (rewind) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary
    AlertDialog(
        onDismissRequest = { if (!confirming) onCancel() },
        modifier = Modifier.testTag("fork-preview"),
        title = { Text(stringResource(if (rewind) R.string.fork_preview_rewind_title else R.string.fork_preview_title)) },
        text = {
            Column(
                modifier = Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (view.keptTurns.isNotEmpty()) {
                    view.keptTurns.forEach { PreviewTurn(it, removed = false) }
                    PreviewCaption(stringResource(if (rewind) R.string.fork_preview_kept_stays else R.string.fork_preview_kept_above))
                    if (prefixMayHaveMore) PreviewCaption(stringResource(R.string.fork_preview_no_text_preview))
                } else {
                    PreviewCaption(
                        stringResource(
                            when {
                                prefixMayHaveMore -> R.string.fork_preview_no_text_preview
                                rewind -> R.string.fork_preview_rewind_empty_prefix
                                else -> R.string.fork_preview_empty_prefix
                            },
                        ),
                    )
                }
                if (view.showsBoundary) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        HorizontalDivider(Modifier.weight(1f), color = accent)
                        Text(
                            stringResource(if (rewind) R.string.fork_preview_rewind_boundary_badge else R.string.fork_preview_boundary_badge),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.surface,
                            modifier = Modifier
                                .padding(horizontal = 6.dp)
                                .background(accent, RoundedCornerShape(50))
                                .padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                        HorizontalDivider(Modifier.weight(1f), color = accent)
                    }
                    view.boundaryText?.let { text ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(2.dp, accent),
                            color = MaterialTheme.colorScheme.surface,
                        ) {
                            Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                                Text(
                                    stringResource(
                                        if (rewind) R.string.fork_preview_rewind_session_start else R.string.fork_preview_new_session_start,
                                    ),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = accent,
                                )
                                Text(text, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                    if (rewind && (view.excludedTurns.isNotEmpty() || view.excludedTruncated)) {
                        view.excludedTurns.forEach { PreviewTurn(it, removed = true) }
                        PreviewCaption(
                            if (view.excludedTruncated) {
                                stringResource(R.string.fork_preview_excluded_truncated, view.excludedHidden)
                            } else {
                                stringResource(R.string.fork_preview_deleted_below)
                            },
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }
                Text(
                    stringResource(
                        when {
                            rewind -> R.string.fork_preview_rewind_below
                            view.kind == "message" -> R.string.fork_preview_below
                            view.kind == "latestCompleted" || (view.kind == "current" && view.excludedCount > 0) ->
                                R.string.fork_preview_latest_completed_tail
                            else -> R.string.fork_preview_current_tail
                        },
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.hapi.hint,
                )
                if (stale) {
                    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Text(
                            stringResource(R.string.fork_preview_stale),
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(10.dp).testTag("fork-preview-stale"),
                        )
                    }
                }
                error?.let { ErrorBox(it.ifEmpty { stringResource(R.string.history_error_default) }) }
            }
        },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                enabled = !confirming && !loading,
                modifier = Modifier.testTag("fork-preview-confirm"),
            ) {
                if (confirming || loading) {
                    CircularProgressIndicator(Modifier.size(14.dp).padding(end = 4.dp), strokeWidth = 2.dp)
                }
                Text(
                    stringResource(
                        when {
                            confirming && rewind -> R.string.rewind_confirming
                            confirming -> R.string.fork_confirming
                            rewind -> R.string.fork_preview_rewind_confirm
                            else -> R.string.fork_preview_confirm
                        },
                    ),
                    color = accent,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onCancel, enabled = !confirming) {
                Text(stringResource(R.string.fork_preview_cancel))
            }
        },
    )
}

@Composable
private fun PreviewTurn(turn: ForkPreviewTurn, removed: Boolean) {
    val error = MaterialTheme.colorScheme.error
    Column(
        horizontalAlignment = if (turn.user) Alignment.End else Alignment.Start,
        modifier = Modifier.fillMaxWidth(),
    ) {
        val bubble = if (turn.user) {
            Modifier
                .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))
                .then(if (removed) Modifier.border(1.dp, error, RoundedCornerShape(12.dp)) else Modifier)
                .padding(horizontal = 10.dp, vertical = 6.dp)
        } else {
            Modifier
        }
        Column(bubble) {
            Text(
                stringResource(if (turn.user) R.string.fork_preview_role_user else R.string.fork_preview_role_assistant),
                style = MaterialTheme.typography.labelSmall,
                color = if (removed) error else MaterialTheme.hapi.hint,
            )
            Text(
                turn.text,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodySmall,
                textDecoration = if (removed && !turn.user) TextDecoration.LineThrough else null,
            )
        }
    }
}

@Composable
private fun PreviewCaption(text: String, color: androidx.compose.ui.graphics.Color = MaterialTheme.hapi.hint) {
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        color = color,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun ErrorBox(text: String) {
    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.errorContainer) {
        Text(
            text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onErrorContainer,
            modifier = Modifier.padding(10.dp),
        )
    }
}

/**
 * Branch with options (SOF-36, web `BranchConversationDialog`): always a
 * Claude session; model ("Standardmodell" = the CLI default), workspace and
 * the first instruction. A message point also picks before/after.
 */
@Composable
internal fun BranchConversationDialog(
    ui: BranchDialogUi,
    models: List<ClaudeModelSummary>,
    onDismiss: () -> Unit,
    onSubmit: (model: String?, boundary: String, workspace: String, instruction: String) -> Unit,
) {
    var model by rememberSaveable { mutableStateOf<String?>(null) }
    var boundary by rememberSaveable { mutableStateOf("before") }
    var workspace by rememberSaveable { mutableStateOf("current") }
    var instruction by rememberSaveable { mutableStateOf("") }
    var modelMenu by remember { mutableStateOf(false) }
    val hasPoint = ui.point.messageLocalId != null || ui.point.messageId != null
    AlertDialog(
        onDismissRequest = { if (!ui.pending) onDismiss() },
        modifier = Modifier.testTag("branch-dialog"),
        title = { Text(stringResource(R.string.branch_title)) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.branch_description), style = MaterialTheme.typography.bodySmall)
                if (hasPoint) {
                    Text(stringResource(R.string.branch_boundary), style = MaterialTheme.typography.labelLarge)
                    ChoiceRow(stringResource(R.string.branch_before), boundary == "before", !ui.pending) { boundary = "before" }
                    ChoiceRow(stringResource(R.string.branch_after), boundary == "after", !ui.pending) { boundary = "after" }
                } else {
                    Text(stringResource(R.string.branch_current), style = MaterialTheme.typography.bodySmall)
                }
                Text(stringResource(R.string.branch_model), style = MaterialTheme.typography.labelLarge)
                Box {
                    val label = model?.let { value -> models.firstOrNull { it.value == value }?.displayName ?: value }
                        ?: stringResource(R.string.branch_default_model)
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = !ui.pending) { modelMenu = true },
                    ) {
                        Text(label, modifier = Modifier.padding(12.dp))
                    }
                    DropdownMenu(expanded = modelMenu, onDismissRequest = { modelMenu = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.branch_default_model)) },
                            onClick = {
                                model = null
                                modelMenu = false
                            },
                        )
                        models.forEach { option ->
                            DropdownMenuItem(
                                text = { Text(option.displayName ?: option.value) },
                                onClick = {
                                    model = option.value
                                    modelMenu = false
                                },
                            )
                        }
                    }
                }
                Text(stringResource(R.string.branch_workspace), style = MaterialTheme.typography.labelLarge)
                ChoiceRow(stringResource(R.string.branch_current_workspace), workspace == "current", !ui.pending) {
                    workspace = "current"
                }
                ChoiceRow(stringResource(R.string.branch_worktree), workspace == "worktree", !ui.pending) {
                    workspace = "worktree"
                }
                Text(
                    stringResource(R.string.branch_files_notice),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.hapi.hint,
                )
                OutlinedTextField(
                    value = instruction,
                    onValueChange = { if (it.length <= 16_000) instruction = it },
                    label = { Text(stringResource(R.string.branch_instruction)) },
                    enabled = !ui.pending,
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth().testTag("branch-instruction"),
                )
                ui.error?.let { message ->
                    ErrorBox(
                        listOf(message.ifEmpty { stringResource(R.string.history_error_default) }, stringResource(R.string.branch_retry_notice))
                            .joinToString("\n"),
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onSubmit(model, boundary, workspace, instruction) },
                enabled = !ui.pending && instruction.isNotBlank(),
                modifier = Modifier.testTag("branch-create"),
            ) {
                Text(stringResource(if (ui.pending) R.string.branch_creating else R.string.branch_create))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !ui.pending) {
                Text(stringResource(R.string.fork_preview_cancel))
            }
        },
    )
}

@Composable
private fun ChoiceRow(label: String, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onSelect),
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 8.dp))
    }
}
