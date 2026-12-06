package app.hapi.companion.feature.chat.tasks

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.ScheduleTaskOptions
import app.hapi.companion.feature.chat.shortErrorMessage
import app.hapi.companion.feature.chat.stop.ScheduledStopChip
import app.hapi.companion.feature.chat.stop.ScheduledStopController
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

/**
 * The chat screen's glue for SOF-107, kept out of `ChatScreen.kt`: the task
 * bar, the clock panel's task options and the scheduled-stop chip, each
 * bound to its controller.
 */
@Composable
internal fun SessionTasksBarHost(controller: SessionTasksController, sessionBusy: Boolean) {
    val state by controller.state.collectAsState()
    val actions = remember(controller) {
        SessionTaskActions(
            onSetPaused = controller::setPaused,
            onRunNow = controller::runNow,
            onDelete = controller::delete,
            onUpdate = { task, values -> controller.update(task.id, SessionTasks.buildUpdate(task, values)) },
            onDismissNotice = controller::dismissNotice,
        )
    }
    SessionTasksBar(state = state, sessionBusy = sessionBusy, actions = actions)
}

/** The clock panel's repeat/queue modes; null while the hub has no task routes. */
@Composable
internal fun rememberScheduleTaskOptions(
    controller: SessionTasksController,
    draftText: String,
    onDraftConsumed: () -> Unit,
): ScheduleTaskOptions? {
    val state by controller.state.collectAsState()
    val history by controller.history.collectAsState()
    if (state.unsupported) return null
    return ScheduleTaskOptions(
        draftText = draftText,
        onCreate = controller::create,
        onDraftConsumed = onDraftConsumed,
        history = history,
        onOpenHistory = controller::openHistory,
        onCloseHistory = controller::closeHistory,
    )
}

/**
 * The armed stop under the chat header (web: under `SessionHeader`); tap
 * opens the dialog, × cancels, a failed cancel says so in a snackbar.
 */
@Composable
internal fun ScheduledStopChipHost(
    controller: ScheduledStopController,
    onOpen: () -> Unit,
    snackbarHostState: SnackbarHostState,
) {
    val stop by controller.stop.collectAsState()
    val cancelling by controller.cancelling.collectAsState()
    val current = stop ?: return
    val scope = rememberCoroutineScope()
    val resources = LocalContext.current.resources
    ScheduledStopChip(
        stop = current,
        cancelling = cancelling,
        onOpen = onOpen,
        onCancel = {
            scope.launch {
                try {
                    controller.cancel()
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (failure: Exception) {
                    val prefix = resources.getString(R.string.scheduled_stop_cancel_failed)
                    snackbarHostState.showSnackbar(shortErrorMessage(failure)?.let { "$prefix: $it" } ?: prefix)
                }
            }
        },
        modifier = Modifier
            .fillMaxWidth()
            .wrapContentWidth(Alignment.Start)
            .padding(horizontal = 12.dp, vertical = 4.dp),
    )
}
