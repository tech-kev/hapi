package app.hapi.companion.feature.chat.stop

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.components.clockParts
import app.hapi.companion.ui.theme.HapiTypography
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.ScheduledStop

/**
 * What the armed stop waits for, one short line (web `describeScheduledStop`),
 * e.g. „Stoppt bei 5h ≤ 40 % übrig · jetzt 66 % übrig“ or „Stoppt um 14:30“
 * (with the date when not today).
 */
internal fun describeScheduledStop(context: Context, stop: ScheduledStop, now: Long = System.currentTimeMillis()): String {
    val resources = context.resources
    val trigger = stop.trigger
    if (trigger.isTime) {
        val parts = clockParts(context, trigger.at ?: now, now)
        val time = if (parts.date == null) parts.time else "${parts.date}, ${parts.time}"
        return resources.getString(R.string.scheduled_stop_chip_time, time)
    }
    val window = resources.getString(
        if (ScheduledStops.windowOf(trigger) == StopWindow.Weekly) {
            R.string.scheduled_stop_window_weekly_short
        } else {
            R.string.scheduled_stop_window_5h_short
        },
    )
    val mode = ScheduledStops.modeOf(trigger)
    val head = resources.getString(
        if (mode == StopMode.Used) R.string.scheduled_stop_chip_used else R.string.scheduled_stop_chip_remaining,
        window,
        trigger.percent ?: 0,
    )
    val reading = ScheduledStops.readingValue(stop) ?: return head
    val readingText = resources.getString(
        if (mode == StopMode.Used) R.string.scheduled_stop_chip_reading_used else R.string.scheduled_stop_chip_reading_left,
        reading.toInt(),
    )
    return "$head · $readingText"
}

/**
 * The armed scheduled stop of the session (SOF-107, web `ScheduledStopChip`),
 * under the chat header: what it waits for, tap to change, × to cancel.
 */
@Composable
internal fun ScheduledStopChip(
    stop: ScheduledStop,
    cancelling: Boolean,
    onOpen: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val tint = MaterialTheme.hapi.warning
    val cancelLabel = stringResource(R.string.scheduled_stop_cancel)
    Surface(
        color = MaterialTheme.hapi.warningFill.copy(alpha = 0.10f),
        contentColor = tint,
        shape = RoundedCornerShape(50),
        border = BorderStroke(0.5.dp, MaterialTheme.hapi.warningFill.copy(alpha = 0.4f)),
        modifier = modifier.testTag("scheduled-stop-chip"),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .weight(1f, fill = false)
                    .clickable(onClickLabel = stringResource(R.string.scheduled_stop_menu_change), onClick = onOpen)
                    .padding(start = 10.dp, top = 4.dp, bottom = 4.dp, end = 4.dp),
            ) {
                Icon(
                    painterResource(R.drawable.ic_sym_stop_filled),
                    contentDescription = null,
                    modifier = Modifier.size(10.dp),
                )
                Text(
                    text = describeScheduledStop(context, stop),
                    style = HapiTypography.caption,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(enabled = !cancelling, onClick = onCancel)
                    .semantics(mergeDescendants = true) {
                        contentDescription = cancelLabel
                        role = Role.Button
                    }
                    .testTag("scheduled-stop-chip-cancel"),
            ) {
                Icon(
                    painterResource(R.drawable.ic_sym_close),
                    contentDescription = null,
                    tint = if (cancelling) tint.copy(alpha = 0.38f) else tint,
                    modifier = Modifier.size(14.dp),
                )
            }
        }
    }
}
