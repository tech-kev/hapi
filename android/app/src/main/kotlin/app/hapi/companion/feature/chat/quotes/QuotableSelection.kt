package app.hapi.companion.feature.chat.quotes

import android.os.SystemClock
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus
import androidx.compose.ui.res.stringResource
import app.hapi.companion.R

/** Nimmt markierten Text als Zitat an (SOF-66); null außerhalb des Chats. */
fun interface QuoteSink {
    fun quote(text: String, sourceBlockId: String)
}

val LocalQuoteSink = staticCompositionLocalOf<QuoteSink?> { null }

/**
 * Markierbarer Nachrichtentext mit „Zitieren“ in der Auswahlleiste.
 *
 * Compose reicht den markierten Text nur an „Kopieren“ weiter. „Zitieren“
 * löst deshalb ein Kopieren aus, das eine vorgeschaltete Zwischenablage
 * abfängt: Der Text landet als Zitat-Chip, nicht in der Systemablage.
 * Gewöhnliches Kopieren geht unverändert durch.
 *
 * Ohne [LocalQuoteSink] (Vorschau, Leser) bleibt es eine normale
 * Auswahl — oder gar keine, wenn [selectableWithoutQuotes] aus ist.
 */
@Composable
fun QuotableSelectionContainer(
    sourceBlockId: String,
    selectableWithoutQuotes: Boolean = true,
    content: @Composable () -> Unit,
) {
    val sink = LocalQuoteSink.current
    if (sink == null) {
        if (selectableWithoutQuotes) SelectionContainer(content = content) else content()
        return
    }
    val view = LocalView.current
    val clipboard = LocalClipboard.current
    val quoteLabel = stringResource(R.string.quote_action)
    val copyLabel = stringResource(android.R.string.copy)
    val selectAllLabel = stringResource(android.R.string.selectAll)
    val currentSink by rememberUpdatedState(sink)
    val currentSource by rememberUpdatedState(sourceBlockId)
    val capture = remember { QuoteCapture() }
    val toolbar = remember(view, quoteLabel, copyLabel, selectAllLabel) {
        QuoteTextToolbar(view, copyLabel, quoteLabel, selectAllLabel, onQuoteArmed = capture::arm)
    }
    val interceptor = remember(clipboard, capture) {
        QuoteCapturingClipboard(clipboard, capture) { text -> currentSink.quote(text, currentSource) }
    }
    DisposableEffect(toolbar) { onDispose { toolbar.hide() } }
    CompositionLocalProvider(LocalTextToolbar provides toolbar, LocalClipboard provides interceptor) {
        SelectionContainer(content = content)
    }
}

/** Merkt sich kurz, dass das nächste Kopieren ein Zitat ist. */
internal class QuoteCapture(private val clock: () -> Long = SystemClock::uptimeMillis) {
    private var armedAt: Long? = null

    fun arm() {
        armedAt = clock()
    }

    /** True genau einmal, wenn kurz zuvor „Zitieren“ getippt wurde. */
    fun consume(): Boolean {
        val at = armedAt ?: return false
        armedAt = null
        return clock() - at <= ARM_WINDOW_MS
    }

    private companion object {
        /** Das Kopieren läuft über eine Coroutine; mehr als einen Frame braucht es nicht. */
        const val ARM_WINDOW_MS = 2_000L
    }
}

/** Leitet ein als Zitat markiertes Kopieren an [onQuote] statt in die Systemablage. */
internal class QuoteCapturingClipboard(
    private val delegate: Clipboard,
    private val capture: QuoteCapture,
    private val onQuote: (String) -> Unit,
) : Clipboard {
    override suspend fun getClipEntry(): ClipEntry? = delegate.getClipEntry()

    override suspend fun setClipEntry(clipEntry: ClipEntry?) {
        if (capture.consume()) {
            val data = clipEntry?.clipData
            val text = if (data != null && data.itemCount > 0) data.getItemAt(0).text?.toString() else null
            if (!text.isNullOrBlank()) onQuote(text)
            return
        }
        delegate.setClipEntry(clipEntry)
    }

    override val nativeClipboard get() = delegate.nativeClipboard
}

/**
 * Schwebende Auswahlleiste mit Kopieren, Zitieren und Alles auswählen —
 * nachgebaut nach Composes `AndroidTextToolbar`, die keine eigenen Einträge
 * kennt.
 */
internal class QuoteTextToolbar(
    private val view: View,
    private val copyLabel: String,
    private val quoteLabel: String,
    private val selectAllLabel: String,
    private val onQuoteArmed: () -> Unit,
) : TextToolbar {
    private var actionMode: ActionMode? = null
    private var rect: Rect = Rect.Zero
    private var onCopy: (() -> Unit)? = null
    private var onSelectAll: (() -> Unit)? = null

    override var status: TextToolbarStatus = TextToolbarStatus.Hidden
        private set

    override fun showMenu(
        rect: Rect,
        onCopyRequested: (() -> Unit)?,
        onPasteRequested: (() -> Unit)?,
        onCutRequested: (() -> Unit)?,
        onSelectAllRequested: (() -> Unit)?,
    ) {
        this.rect = rect
        onCopy = onCopyRequested
        onSelectAll = onSelectAllRequested
        val mode = actionMode
        if (mode == null) {
            status = TextToolbarStatus.Shown
            actionMode = view.startActionMode(callback, ActionMode.TYPE_FLOATING)
        } else {
            mode.invalidate()
        }
    }

    override fun hide() {
        status = TextToolbarStatus.Hidden
        actionMode?.finish()
        actionMode = null
    }

    private val callback = object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            populate(menu)
            return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            menu.clear()
            populate(menu)
            return true
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            when (item.itemId) {
                ITEM_COPY -> onCopy?.invoke()
                ITEM_QUOTE -> onCopy?.let { copy ->
                    onQuoteArmed()
                    copy()
                }
                ITEM_SELECT_ALL -> onSelectAll?.invoke()
                else -> return false
            }
            // Wie Composes Leiste: nach Kopieren/Zitieren schließt die Auswahl
            // selbst; nach „Alles auswählen“ zeigt sie die Leiste neu.
            mode.finish()
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
            if (actionMode === mode) {
                actionMode = null
                status = TextToolbarStatus.Hidden
            }
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: android.graphics.Rect) {
            outRect.set(rect.left.toInt(), rect.top.toInt(), rect.right.toInt(), rect.bottom.toInt())
        }
    }

    private fun populate(menu: Menu) {
        if (onCopy != null) {
            menu.add(0, ITEM_COPY, 0, copyLabel).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
            menu.add(0, ITEM_QUOTE, 1, quoteLabel).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
        }
        if (onSelectAll != null) {
            menu.add(0, ITEM_SELECT_ALL, 2, selectAllLabel).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        }
    }

    private companion object {
        const val ITEM_COPY = 1
        const val ITEM_QUOTE = 2
        const val ITEM_SELECT_ALL = 3
    }
}
