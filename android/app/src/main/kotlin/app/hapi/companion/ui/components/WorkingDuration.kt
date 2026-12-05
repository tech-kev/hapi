package app.hapi.companion.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import kotlinx.coroutines.delay

/** "42s", "3m 05s", "1h 02m": how long a turn has been running (web `formatWorkingDuration`, SOF-33/55). */
fun formatWorkingDuration(ms: Long): String {
    val totalSeconds = (ms / 1000).coerceAtLeast(0)
    val hours = totalSeconds / 3600
    val minutes = (totalSeconds % 3600) / 60
    val seconds = totalSeconds % 60
    return when {
        hours > 0 -> "${hours}h ${minutes.toString().padStart(2, '0')}m"
        minutes > 0 -> "${minutes}m ${seconds.toString().padStart(2, '0')}s"
        else -> "${seconds}s"
    }
}

/** Live elapsed time since [startedAt] (epoch ms), ticking once a second. */
@Composable
fun rememberWorkingDuration(startedAt: Long): String {
    val now by produceState(System.currentTimeMillis(), startedAt) {
        while (true) {
            value = System.currentTimeMillis()
            delay(1_000)
        }
    }
    return formatWorkingDuration(now - startedAt)
}
