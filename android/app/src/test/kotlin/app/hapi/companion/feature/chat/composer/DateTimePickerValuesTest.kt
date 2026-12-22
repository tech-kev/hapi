package app.hapi.companion.feature.chat.composer

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DateTimePickerValuesTest {
    private val dayMs = 86_400_000L

    @Test
    fun `picker millis and date text round-trip`() {
        val millis = DateTimePickerValues.dateTextToUtcMillis("2026-12-23")
        assertEquals(LocalDate.of(2026, 12, 23).toEpochDay() * dayMs, millis)
        assertEquals("2026-12-23", DateTimePickerValues.utcMillisToDateText(millis!!))
        // Any instant within the UTC day is that day.
        assertEquals("2026-12-23", DateTimePickerValues.utcMillisToDateText(millis + dayMs - 1))
        assertNull(DateTimePickerValues.dateTextToUtcMillis(""))
        assertNull(DateTimePickerValues.dateTextToUtcMillis("2026-02-30"))
    }

    @Test
    fun `picked values feed the specific parser`() {
        val date = DateTimePickerValues.utcMillisToDateText(LocalDate.of(2026, 11, 5).toEpochDay() * dayMs)
        val time = DateTimePickerValues.timeText(9, 5)
        assertEquals("09:05", time)
        assertEquals(
            Instant.parse("2026-11-05T09:05:00Z").toEpochMilli(),
            ScheduleSend.parseSpecificInput(date, time, ZoneOffset.UTC),
        )
        assertEquals(LocalTime.of(9, 5), DateTimePickerValues.parseTime(time))
    }

    @Test
    fun `only today through the maximum is selectable`() {
        val today = LocalDate.of(2026, 12, 22)
        fun selectable(date: LocalDate) =
            DateTimePickerValues.isSelectable(date.toEpochDay() * dayMs, today, ScheduleSend.MAX_SCHEDULE_DAYS)
        assertFalse(selectable(today.minusDays(1)))
        assertTrue(selectable(today))
        assertTrue(selectable(today.plusDays(7)))
        assertFalse(selectable(today.plusDays(8)))
    }

    @Test
    fun `suggested time is the next full quarter hour`() {
        val zone = ZoneId.of("UTC")
        fun at(text: String) = Instant.parse("2026-12-22T${text}Z").toEpochMilli()
        assertEquals(LocalTime.of(14, 15), DateTimePickerValues.suggestedTime(at("14:07:00"), zone))
        assertEquals(LocalTime.of(14, 30), DateTimePickerValues.suggestedTime(at("14:15:00"), zone))
        assertEquals(LocalTime.of(0, 0), DateTimePickerValues.suggestedTime(at("23:50:00"), zone))
    }
}
