package app.hapi.companion.ui.components

import kotlin.test.assertEquals
import org.junit.Test

/** Same labels as the web `formatWorkingDuration` (SOF-33/55). */
class WorkingDurationTest {
    @Test fun `seconds, then minutes with seconds, then hours with minutes`() {
        assertEquals("0s", formatWorkingDuration(0))
        assertEquals("42s", formatWorkingDuration(42_999))
        assertEquals("3m 05s", formatWorkingDuration(185_000))
        assertEquals("1h 02m", formatWorkingDuration(3_725_000))
    }

    @Test fun `clock skew never shows a negative time`() {
        assertEquals("0s", formatWorkingDuration(-5_000))
    }
}
