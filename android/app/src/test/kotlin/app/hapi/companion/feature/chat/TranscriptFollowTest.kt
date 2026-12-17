package app.hapi.companion.feature.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SOF-160: when the transcript follows the newest message. */
class TranscriptFollowTest {
    // Viewport 1000 px of content plus 20 px bottom padding.
    private fun distance(lastVisibleIndex: Int?, offset: Int, size: Int, lastIndex: Int = 10) =
        TranscriptFollow.distanceToEnd(
            lastIndex = lastIndex,
            lastVisibleIndex = lastVisibleIndex,
            lastVisibleOffset = offset,
            lastVisibleSize = size,
            viewportEndOffset = 1020,
            afterContentPadding = 20,
        )

    @Test fun distanceToEndMeasuresContentBelowTheViewport() {
        assertEquals(0, distance(10, offset = 600, size = 400))
        assertEquals(150, distance(10, offset = 750, size = 400))
        // Short content never reports a negative distance.
        assertEquals(0, distance(10, offset = 100, size = 300))
    }

    @Test fun distanceToEndIsUnknownWhileTheLastRowIsNotLaidOut() {
        assertNull(distance(9, offset = 600, size = 400))
        assertNull(distance(null, offset = 0, size = 0))
    }

    @Test fun atEndToleratesSubPixelStopsOnly() {
        assertTrue(TranscriptFollow.isAtEnd(canScrollForward = false, distanceToEnd = null, tolerancePx = 4))
        assertTrue(TranscriptFollow.isAtEnd(canScrollForward = true, distanceToEnd = 3, tolerancePx = 4))
        assertTrue(TranscriptFollow.isAtEnd(canScrollForward = true, distanceToEnd = 4, tolerancePx = 4))
        assertFalse(TranscriptFollow.isAtEnd(canScrollForward = true, distanceToEnd = 5, tolerancePx = 4))
        assertFalse(TranscriptFollow.isAtEnd(canScrollForward = true, distanceToEnd = null, tolerancePx = 4))
    }

    @Test fun onlyScrollingTowardOlderRowsEndsFollowing() {
        // Finger moves down: older rows come into view.
        assertFalse(TranscriptFollow.afterReaderScroll(following = true, deltaY = 12f, canScrollBackward = true))
        // Finger moves up at the end (toward newer rows, nothing to consume):
        // the live tail must not be lost while the finger rests on the list.
        assertTrue(TranscriptFollow.afterReaderScroll(following = true, deltaY = -12f, canScrollBackward = true))
        // A short transcript cannot move back, so an upward drag changes nothing.
        assertTrue(TranscriptFollow.afterReaderScroll(following = true, deltaY = 12f, canScrollBackward = false))
        // Scrolling toward newer rows alone never resumes; settling at the end does.
        assertFalse(TranscriptFollow.afterReaderScroll(following = false, deltaY = -12f, canScrollBackward = true))
    }

    @Test fun settledReaderScrollResumesFollowingOnlyAtTheEnd() {
        assertTrue(TranscriptFollow.afterReaderSettled(following = false, atEnd = true))
        assertFalse(TranscriptFollow.afterReaderSettled(following = false, atEnd = false))
        // Content that grew below the finger during a downward drag does not
        // end following: the correction catches up once the finger lifts.
        assertTrue(TranscriptFollow.afterReaderSettled(following = true, atEnd = false))
    }

    private fun correction(
        following: Boolean = true,
        dragging: Boolean = false,
        lastIndex: Int = 10,
        itemCount: Int = 11,
        viewportHeight: Int = 1000,
        lastRowLaidOut: Boolean = true,
        canScrollForward: Boolean = true,
    ) = TranscriptFollow.needsTailCorrection(
        following, dragging, lastIndex, itemCount, viewportHeight, lastRowLaidOut, canScrollForward,
    )

    @Test fun followingTranscriptIsCorrectedWhenContentGrowsBelowTheViewport() {
        // Streaming delta, taller markdown/image or an expanded card in the last row.
        assertTrue(correction(canScrollForward = true, lastRowLaidOut = true))
        // A new row (tool card, settled message) or a prepended page moved the tail out of view.
        assertTrue(correction(canScrollForward = false, lastRowLaidOut = false))
        // Already at the end: nothing to do.
        assertFalse(correction(canScrollForward = false, lastRowLaidOut = true))
    }

    @Test fun correctionWaitsForTheReaderAndForAFreshLayout() {
        assertFalse(correction(following = false))
        assertFalse(correction(dragging = true))
        // Stale layout: the new rows are not measured yet.
        assertFalse(correction(itemCount = 10))
        // Only the history header, or not measured at all.
        assertFalse(correction(lastIndex = 0, itemCount = 1))
        assertFalse(correction(viewportHeight = 0))
    }

    @Test fun readerSessionWhileClaudeWrites() {
        // At the end and following; the reader touches and drags toward newer rows.
        var following = TranscriptFollow.afterReaderScroll(true, deltaY = -30f, canScrollBackward = true)
        assertTrue(following)
        // The live row grows while the finger is down: no correction yet ...
        assertFalse(correction(following = following, dragging = true))
        // ... the finger lifts not exactly at the end, following stays ...
        following = TranscriptFollow.afterReaderSettled(following, atEnd = false)
        assertTrue(following)
        // ... and the correction catches up.
        assertTrue(correction(following = following, dragging = false))

        // Now the reader scrolls up to read: following ends.
        following = TranscriptFollow.afterReaderScroll(following, deltaY = 40f, canScrollBackward = true)
        following = TranscriptFollow.afterReaderSettled(following, atEnd = false)
        assertFalse(following)
        assertFalse(correction(following = following))

        // Back down to the end by their own scroll: following resumes.
        following = TranscriptFollow.afterReaderScroll(following, deltaY = -400f, canScrollBackward = true)
        following = TranscriptFollow.afterReaderSettled(following, atEnd = true)
        assertTrue(following)
    }
}
