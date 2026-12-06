package app.hapi.companion.ui.components

import android.content.Context
import android.text.format.DateFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date

/**
 * Clock time of an epoch-ms instant in the device's 12/24h style, plus the
 * short date ("8. Dez.") when it is not on the same local day as [now]
 * (web `formatClockParts`, SOF-101/SOF-102).
 */
internal data class ClockParts(val date: String?, val time: String)

internal fun clockParts(context: Context, epochMs: Long, now: Long): ClockParts {
    val time = DateFormat.getTimeFormat(context).format(Date(epochMs))
    if (isSameLocalDay(epochMs, now)) return ClockParts(null, time)
    val locale = context.resources.configuration.locales[0]
    val pattern = DateFormat.getBestDateTimePattern(locale, "MMMd")
    return ClockParts(SimpleDateFormat(pattern, locale).format(Date(epochMs)), time)
}

internal fun isSameLocalDay(a: Long, b: Long): Boolean {
    val first = Calendar.getInstance().apply { timeInMillis = a }
    val second = Calendar.getInstance().apply { timeInMillis = b }
    return first.get(Calendar.YEAR) == second.get(Calendar.YEAR) &&
        first.get(Calendar.DAY_OF_YEAR) == second.get(Calendar.DAY_OF_YEAR)
}
