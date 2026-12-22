package app.hapi.companion.feature.chat.composer

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.hapi
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale

/**
 * Date + time entry for a specific moment (SOF-167): two fields that open
 * the M3 date picker and time picker, instead of typing `YYYY-MM-DD` and
 * `HH:mm`. The values keep that machine shape, so
 * [ScheduleSend.parseSpecificInput] and every validation stay unchanged; the
 * fields only show them localized. Picking a date while no time is set opens
 * the time picker right away. Days before today and after [maxDaysAhead]
 * cannot be picked (the validation still has the last word, e.g. for a time
 * earlier today).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DateTimePickerFields(
    dateText: String,
    timeText: String,
    onDateChange: (String) -> Unit,
    onTimeChange: (String) -> Unit,
    dateTag: String,
    timeTag: String,
    maxDaysAhead: Long,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    /** Optional values: shows a clear button while either one is set. */
    onClear: (() -> Unit)? = null,
    now: () -> Long = System::currentTimeMillis,
) {
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    var showDate by remember { mutableStateOf(false) }
    var showTime by remember { mutableStateOf(false) }

    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PickerField(
            iconRes = R.drawable.ic_calendar,
            text = DateTimePickerValues.displayDate(dateText, zone, now())
                ?: stringResource(R.string.datetime_picker_date),
            empty = dateText.isBlank(),
            enabled = enabled,
            onClick = { showDate = true },
            modifier = Modifier.weight(1.4f).testTag(dateTag),
        )
        PickerField(
            iconRes = R.drawable.ic_sym_schedule,
            text = DateTimePickerValues.parseTime(timeText)
                ?.let { DateFormat.getTimeFormat(context).format(Date(DateTimePickerValues.todayAt(it, zone))) }
                ?: stringResource(R.string.datetime_picker_time),
            empty = timeText.isBlank(),
            enabled = enabled,
            onClick = { showTime = true },
            modifier = Modifier.weight(1f).testTag(timeTag),
        )
        if (onClear != null && (dateText.isNotBlank() || timeText.isNotBlank())) {
            IconButton(
                onClick = onClear,
                enabled = enabled,
                modifier = Modifier.size(36.dp).testTag("$dateTag-clear"),
            ) {
                Icon(
                    Icons.Filled.Close,
                    contentDescription = stringResource(R.string.datetime_picker_clear),
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }

    if (showDate) {
        val today = remember { Instant.ofEpochMilli(now()).atZone(zone).toLocalDate() }
        val state = rememberDatePickerState(
            initialSelectedDateMillis = DateTimePickerValues.dateTextToUtcMillis(dateText)
                ?: DateTimePickerValues.dateTextToUtcMillis(today.toString()),
            selectableDates = object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long): Boolean =
                    DateTimePickerValues.isSelectable(utcTimeMillis, today, maxDaysAhead)

                override fun isSelectableYear(year: Int): Boolean =
                    year in today.year..today.plusDays(maxDaysAhead).year
            },
        )
        DatePickerDialog(
            onDismissRequest = { showDate = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        state.selectedDateMillis?.let { onDateChange(DateTimePickerValues.utcMillisToDateText(it)) }
                        showDate = false
                        if (timeText.isBlank()) showTime = true
                    },
                    enabled = state.selectedDateMillis != null,
                    modifier = Modifier.testTag("$dateTag-ok"),
                ) {
                    Text(stringResource(R.string.datetime_picker_ok))
                }
            },
            dismissButton = {
                TextButton(onClick = { showDate = false }) {
                    Text(stringResource(R.string.datetime_picker_cancel))
                }
            },
        ) {
            DatePicker(state = state, showModeToggle = false)
        }
    }

    if (showTime) {
        val initial = remember { DateTimePickerValues.parseTime(timeText) ?: DateTimePickerValues.suggestedTime(now(), zone) }
        val state = rememberTimePickerState(
            initialHour = initial.hour,
            initialMinute = initial.minute,
            is24Hour = DateFormat.is24HourFormat(context),
        )
        AlertDialog(
            onDismissRequest = { showTime = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        onTimeChange(DateTimePickerValues.timeText(state.hour, state.minute))
                        showTime = false
                    },
                    modifier = Modifier.testTag("$timeTag-ok"),
                ) {
                    Text(stringResource(R.string.datetime_picker_ok))
                }
            },
            dismissButton = {
                TextButton(onClick = { showTime = false }) {
                    Text(stringResource(R.string.datetime_picker_cancel))
                }
            },
            text = { TimePicker(state = state) },
        )
    }
}

/** One field: an outlined button showing the value, or the hint while empty. */
@Composable
private fun PickerField(
    iconRes: Int,
    text: String,
    empty: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 14.dp),
        modifier = modifier,
    ) {
        Icon(painterResource(iconRes), contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = if (empty) MaterialTheme.hapi.hint else MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * Conversions between the machine values (`YYYY-MM-DD`, `HH:mm`) and the M3
 * pickers, which count dates as UTC midnights.
 */
internal object DateTimePickerValues {
    private const val MILLIS_PER_DAY = 86_400_000L
    private val strictDate = ScheduleSend.strictDate
    private val clockTime = ScheduleSend.clockTime

    fun parseDate(text: String): LocalDate? = runCatching { LocalDate.parse(text.trim(), strictDate) }.getOrNull()

    fun parseTime(text: String): LocalTime? = runCatching { LocalTime.parse(text.trim(), clockTime) }.getOrNull()

    fun dateTextToUtcMillis(text: String): Long? = parseDate(text)?.toEpochDay()?.times(MILLIS_PER_DAY)

    fun utcMillisToDateText(utcMillis: Long): String =
        LocalDate.ofEpochDay(Math.floorDiv(utcMillis, MILLIS_PER_DAY)).format(strictDate)

    fun timeText(hour: Int, minute: Int): String = "%02d:%02d".format(Locale.ROOT, hour, minute)

    /** Today through [maxDaysAhead] days later, inclusive. */
    fun isSelectable(utcMillis: Long, today: LocalDate, maxDaysAhead: Long): Boolean {
        val day = Math.floorDiv(utcMillis, MILLIS_PER_DAY)
        return day in today.toEpochDay()..today.plusDays(maxDaysAhead).toEpochDay()
    }

    /** Start the time picker at the next full quarter hour. */
    fun suggestedTime(now: Long, zone: ZoneId): LocalTime {
        val current = Instant.ofEpochMilli(now).atZone(zone).toLocalTime()
        val minutes = (current.hour * 60 + current.minute) / 15 * 15 + 15
        return LocalTime.of((minutes / 60) % 24, minutes % 60)
    }

    /** [time] today in [zone], for formatting with the system clock style. */
    fun todayAt(time: LocalTime, zone: ZoneId): Long =
        LocalDate.now(zone).atTime(time).atZone(zone).toInstant().toEpochMilli()

    /** "Di., 23. Dez." in the device locale, with the year when it is not the current one. */
    fun displayDate(text: String, zone: ZoneId, now: Long, locale: Locale = Locale.getDefault()): String? {
        val date = parseDate(text) ?: return null
        val currentYear = Instant.ofEpochMilli(now).atZone(zone).year
        val skeleton = if (date.year == currentYear) "EEEMMMd" else "EEEMMMdy"
        return date.format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, skeleton), locale))
    }
}
