package app.hapi.companion.feature.chat.composer

import androidx.compose.material3.Surface
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentStatus
import app.hapi.companion.feature.chat.attachments.ComposerAttachmentUi
import app.hapi.companion.ui.theme.HapiTheme
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Instrumented state-transition coverage for the schedule picker (B-M16b,
 * PR review asks): the schedule×attachment mutual exclusion at the composer
 * surface (panel dismissed when a chip lands, clock disabled) and the
 * Specific tab's date and time pickers (SOF-167).
 *
 * Budget: the composer alone (no transcript) fits the CI AVD's 320×640
 * viewport; each test mounts exactly one [androidx.compose.ui.test.junit4
 * .createComposeRule.setContent].
 */
class ScheduleComposerTest {
    @get:Rule val compose = createComposeRule()

    private fun shotChip(id: String = "att-1") = ComposerAttachmentUi(
        id = id,
        filename = "shot.jpg",
        mimeType = "image/jpeg",
        sizeBytes = 3,
        previewBytes = null,
        status = ComposerAttachmentStatus.Ready,
    )

    private fun mountComposer(
        attachments: MutableState<List<ComposerAttachmentUi>>,
        onSchedule: (PendingSchedule) -> Unit,
    ) {
        compose.setContent {
            HapiTheme {
                Surface {
                    ChatComposer(
                        state = ComposerUiState(text = "", isSending = false, canSteer = false),
                        onTextChange = { _, _, _ -> },
                        onSend = {},
                        onSendSteer = {},
                        onAbort = {},
                        attachments = attachments.value,
                        onAddAttachment = {},
                        pendingSchedule = null,
                        onScheduleSelected = onSchedule,
                        onClearSchedule = {},
                    )
                }
            }
        }
    }

    private fun openPicker() {
        // The resting composer is one row (+ / field / send); focusing the
        // field expands it to the tool row that hosts the clock. With the
        // tray empty only the clock button carries this description (the
        // panel's own semantics node exists just after the tap).
        compose.onNodeWithTag("chat-composer-input").performClick()
        compose.onNodeWithContentDescription("Schedule send").performClick()
    }

    @Test
    fun openPickerDismissesWhenAnAttachmentLandsAndTheClockDisables() {
        val attachments = mutableStateOf(listOf<ComposerAttachmentUi>())
        mountComposer(attachments, onSchedule = {})

        openPicker()
        compose.onNodeWithText("Relative").assertIsDisplayed()

        // "+ → pick a file" while the panel is open: the still-interactive
        // panel must dismiss the moment the chip appears (every pick in it
        // would arm the illegal schedule+attachments combo), and the clock
        // entry point disables with the non-empty tray.
        compose.runOnIdle { attachments.value = listOf(shotChip()) }
        compose.onNodeWithText("Relative").assertDoesNotExist()
        compose.onNodeWithContentDescription("Schedule send").assertIsNotEnabled()
    }

    @Test
    fun presetTapDeliversThePickAndClosesThePanel() {
        val picked = mutableListOf<PendingSchedule>()
        mountComposer(mutableStateOf(emptyList()), onSchedule = { picked += it })

        openPicker()
        compose.onNodeWithText("+30m").performClick()

        assertEquals(listOf(PendingSchedule.Preset("+30m")), picked)
        compose.onNodeWithText("Relative").assertDoesNotExist()
    }

    @Test
    fun specificPickersDeliverTheChosenMoment() {
        val picked = mutableListOf<PendingSchedule>()
        mountComposer(mutableStateOf(emptyList()), onSchedule = { picked += it })

        openPicker()
        compose.onNodeWithText("Specific").performClick()
        compose.onNodeWithTag("schedule-submit").assertIsNotEnabled()

        // SOF-167: the date picker opens on today; confirming it opens the
        // time picker right away, preset to the next full quarter hour.
        compose.onNodeWithTag("schedule-date-input").performClick()
        compose.onNodeWithTag("schedule-date-input-ok").performClick()
        compose.onNodeWithTag("schedule-time-input-ok").performClick()

        compose.onNodeWithTag("schedule-submit").performClick()
        compose.waitForIdle()
        val pick = picked.single()
        assertTrue(pick is PendingSchedule.Absolute)
        val local = java.time.Instant.ofEpochMilli((pick as PendingSchedule.Absolute).ms)
            .atZone(ZoneId.systemDefault())
        assertEquals(LocalDate.now(), local.toLocalDate())
        assertEquals(0, local.minute % 15)
    }

    @Test
    fun submitStaysDisabledUntilDateAndTimeArePicked() {
        mountComposer(mutableStateOf(emptyList()), onSchedule = {})

        openPicker()
        compose.onNodeWithText("Specific").performClick()

        compose.onNodeWithTag("schedule-date-input").performClick()
        compose.onNodeWithTag("schedule-date-input-ok").performClick()
        // Dismiss the time picker without a time.
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("schedule-submit").assertIsNotEnabled()
    }
}
