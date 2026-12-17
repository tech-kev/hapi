package app.hapi.companion.feature.chat

/**
 * Follow-the-tail decisions of the chat transcript (SOF-160), free of
 * Compose so JVM tests pin them down. Mirrors the web (`HappyThread`
 * `getScrollIntent`, SOF-28):
 *
 * - Only the reader's own scroll toward older rows (drag or fling) ends
 *   following. Content growth (streaming deltas, markdown, images, expanding
 *   cards), new rows, prepended pages, snapshot replacement and programmatic
 *   scrolls never do.
 * - The reader's own scroll that settles at the end resumes following.
 * - While following, the list is corrected to the end whenever it is not
 *   there, except while the reader's finger is on the list.
 *
 * Deltas use the nested-scroll convention of a vertical list: a positive y
 * moves the content down, i.e. reveals older rows.
 */
internal object TranscriptFollow {
    /**
     * Content left below the viewport in px; 0 at the end. Null while the
     * last item is not laid out (it lies beyond the viewport). Offsets as in
     * `LazyListLayoutInfo`: item offsets start after the before-padding, the
     * viewport end includes the after-padding.
     */
    fun distanceToEnd(
        lastIndex: Int,
        lastVisibleIndex: Int?,
        lastVisibleOffset: Int,
        lastVisibleSize: Int,
        viewportEndOffset: Int,
        afterContentPadding: Int,
    ): Int? {
        if (lastVisibleIndex == null || lastVisibleIndex != lastIndex) return null
        val contentEnd = viewportEndOffset - afterContentPadding
        return (lastVisibleOffset + lastVisibleSize - contentEnd).coerceAtLeast(0)
    }

    /** At the end, with a small tolerance for sub-pixel fling and drag stops. */
    fun isAtEnd(canScrollForward: Boolean, distanceToEnd: Int?, tolerancePx: Int): Boolean =
        !canScrollForward || (distanceToEnd != null && distanceToEnd <= tolerancePx)

    /**
     * One step of the reader's own scroll. Moving toward older rows ends
     * following; moving toward newer rows (or a no-op drag at the end) keeps
     * the current intent. A list that cannot move back (everything visible)
     * is not left by an upward drag.
     */
    fun afterReaderScroll(following: Boolean, deltaY: Float, canScrollBackward: Boolean): Boolean =
        if (deltaY > 0f && canScrollBackward) false else following

    /** The reader's own scroll (drag plus fling) settled: the end resumes following. */
    fun afterReaderSettled(following: Boolean, atEnd: Boolean): Boolean = following || atEnd

    /**
     * Whether a following transcript must be moved to its end. [lastIndex]
     * is the index of the tail item (0 = only the history header, nothing
     * to follow); [itemCount] must already include it, otherwise the layout
     * is stale and the next layout pass asks again.
     */
    fun needsTailCorrection(
        following: Boolean,
        readerDragging: Boolean,
        lastIndex: Int,
        itemCount: Int,
        viewportHeight: Int,
        lastRowLaidOut: Boolean,
        canScrollForward: Boolean,
    ): Boolean {
        if (!following || readerDragging) return false
        if (lastIndex <= 0 || viewportHeight <= 0 || itemCount != lastIndex + 1) return false
        return canScrollForward || !lastRowLaidOut
    }
}
