package app.hapi.companion.feature.chat

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.chat.visibleBlockRole
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Wohin ein Sprung im Verlauf führt (SOF-66/67/68). */
internal sealed interface NavigationTarget {
    /** Diese Zeile des Verlaufs. */
    data class Row(val index: Int) : NavigationTarget

    /** Noch nicht geladen: ältere Nachrichten nachladen und erneut auflösen. */
    data object NeedsOlder : NavigationTarget

    /** Anfang der Unterhaltung (es gibt nichts davor). */
    data object Start : NavigationTarget

    /** Ende der Unterhaltung (es kommt noch nichts danach). */
    data object End : NavigationTarget

    /** Die Ausgangszeile gibt es nicht mehr. */
    data object Lost : NavigationTarget
}

/**
 * ↑ „Zu deiner Nachricht zu dieser Antwort“ (Web `navigateToTurnInput`):
 * von der Antwort rückwärts zur nächsten Nutzer-Nachricht. Liegt keine im
 * geladenen Fenster, erst ältere laden; gibt es keine ältere mehr (etwa eine
 * Systemrunde), ist der Anfang das nächstliegende Ziel.
 */
internal fun turnInputTarget(blocks: List<VisibleChatBlock>, anchorId: String, hasMore: Boolean): NavigationTarget {
    val anchor = blocks.indexOfFirst { it.stableId == anchorId }
    if (anchor < 0) return NavigationTarget.Lost
    for (index in anchor - 1 downTo 0) {
        if (visibleBlockRole(blocks[index]) == "user") return NavigationTarget.Row(index)
    }
    return if (hasMore) NavigationTarget.NeedsOlder else NavigationTarget.Start
}

/**
 * ↓ „Zur nächsten Antwort“ (Web `navigateToNextResponse`): an den Rest der
 * eigenen Antwort vorbei zum Anfang der nächsten. Gibt es keine, ist das Ende
 * der Unterhaltung das Ziel — dort erscheint sie.
 */
internal fun nextResponseTarget(blocks: List<VisibleChatBlock>, anchorId: String): NavigationTarget {
    val anchor = blocks.indexOfFirst { it.stableId == anchorId }
    if (anchor < 0) return NavigationTarget.Lost
    var index = anchor + 1
    while (index < blocks.size && visibleBlockRole(blocks[index]) == "assistant") index += 1
    while (index < blocks.size) {
        if (visibleBlockRole(blocks[index]) == "assistant") return NavigationTarget.Row(index)
        index += 1
    }
    return NavigationTarget.End
}

/** Die Antwort mit diesem Fußbereich ist die letzte Zeile: ↓ hat kein Ziel (Web `isLastMessage`). */
internal fun isLastRow(blocks: List<VisibleChatBlock>, anchorId: String): Boolean =
    blocks.lastOrNull()?.stableId == anchorId

/**
 * Zeile einer gespeicherten Nachricht (Suchtreffer, Zitatquelle): Blöcke
 * tragen die Nachrichten-ID selbst oder `{messageId}:{index}`; Tool-Gruppen
 * die ihrer Tools. Eine ID mit Index (`m1:2`) findet notfalls auch die
 * übrigen Blöcke derselben Nachricht.
 */
internal fun messageRowIndex(blocks: List<VisibleChatBlock>, id: String): Int {
    blocks.indexOfFirst { it.stableId == id }.takeIf { it >= 0 }?.let { return it }
    val messageId = id.substringBefore(':')
    return blocks.indexOfFirst { block -> blockBelongsTo(block, messageId) }
}

private fun blockBelongsTo(block: VisibleChatBlock, messageId: String): Boolean {
    fun matches(id: String) = id == messageId || id.startsWith("$messageId:")
    return when (block) {
        is ToolGroupBlock -> matches(block.id) || block.tools.any { matches(it.id) }
        else -> matches(block.stableId)
    }
}

/** Wie oft ein Sprung höchstens ältere Seiten nachlädt (Web `MAX_NAVIGATION_LOAD_ATTEMPTS`). */
private const val MAX_NAVIGATION_PAGES = 200

/** So lange bleibt eine angesprungene Zeile markiert. */
private const val HIGHLIGHT_MS = 1_800L

/**
 * Sprünge im Verlauf: Suchtreffer, Antwort-Navigation und Zitatquelle. Lädt
 * bei Bedarf ältere Nachrichten seitenweise nach (derselbe begrenzte Weg wie
 * „Frühere laden“ in der Gliederung), löst das Ziel danach neu auf, scrollt
 * hin und markiert die Zeile kurz. Es läuft immer nur ein Sprung.
 */
@Stable
internal class TranscriptNavigator(
    private val scope: CoroutineScope,
    private val listState: LazyListState,
    private val readingState: TranscriptReadingState,
    private val blocks: () -> List<VisibleChatBlock>,
    private val hasMore: () -> Boolean,
    private val loadOlder: suspend () -> Boolean,
    private val jumpToLatest: () -> Unit,
) {
    /** Kurz markierte Zeile nach einem Sprung. */
    var highlightedRowId by mutableStateOf<String?>(null)
        private set

    private var current: Job? = null
    private var highlightJob: Job? = null

    private fun start(block: suspend () -> Unit): Job {
        current?.cancel()
        // Ein Sprung übernimmt den Viewport: das Nachziehen ans Ende darf
        // ihn nicht zurückholen.
        readingState.followsTail = false
        return scope.launch { block() }.also { current = it }
    }

    /** ⇈ Alles Ältere laden, dann ganz nach oben. */
    fun jumpToConversationStart(): Job = start {
        var pages = 0
        while (hasMore() && pages < MAX_NAVIGATION_PAGES) {
            if (!loadOlder()) break
            pages += 1
        }
        listState.scrollToItem(0)
    }

    /** ↑ Zur Nutzer-Nachricht, die diese Antwort ausgelöst hat. */
    fun jumpToTurnInput(anchorId: String): Job = start {
        repeat(MAX_NAVIGATION_PAGES) {
            when (val target = turnInputTarget(blocks(), anchorId, hasMore())) {
                is NavigationTarget.Row -> return@start reveal(target.index)
                NavigationTarget.Start -> return@start listState.scrollToItem(0)
                NavigationTarget.NeedsOlder -> if (!loadOlder()) return@start listState.scrollToItem(0)
                else -> return@start
            }
        }
    }

    /** ↓ Zur nächsten Antwort, sonst ans Ende. */
    fun jumpToNextResponse(anchorId: String): Job {
        val target = nextResponseTarget(blocks(), anchorId)
        if (target == NavigationTarget.End) {
            current?.cancel()
            jumpToLatest()
            return Job().apply { complete() }
        }
        return start { if (target is NavigationTarget.Row) reveal(target.index) }
    }

    /**
     * Zu einer gespeicherten Nachricht (Suchtreffer, Zitatquelle); lädt
     * Älteres nach, bis sie da ist. [onMissing] meldet, dass sie nicht (mehr)
     * zu finden ist.
     */
    fun jumpToMessage(id: String, onMissing: () -> Unit = {}): Job = start {
        repeat(MAX_NAVIGATION_PAGES) {
            val index = messageRowIndex(blocks(), id)
            if (index >= 0) return@start reveal(index)
            if (!hasMore() || !loadOlder()) {
                // Die letzte Seite kann noch angekommen sein.
                val late = messageRowIndex(blocks(), id)
                if (late >= 0) reveal(late) else onMissing()
                return@start
            }
        }
        onMissing()
    }

    private suspend fun reveal(index: Int) {
        val row = blocks().getOrNull(index) ?: return
        // Zeile 0 der Liste ist die feste Verlaufs-Kopfzeile, daher +1.
        listState.scrollToItem(index + 1)
        highlight(row.stableId)
    }

    private fun highlight(rowId: String) {
        highlightJob?.cancel()
        highlightedRowId = rowId
        highlightJob = scope.launch {
            delay(HIGHLIGHT_MS)
            if (highlightedRowId == rowId) highlightedRowId = null
        }
    }
}

/** Der Navigator des offenen Chats; null in Vorschauen und Tests. */
internal val LocalTranscriptNavigator = staticCompositionLocalOf<TranscriptNavigator?> { null }

@Composable
internal fun rememberTranscriptNavigator(
    viewModel: ChatViewModel,
    listState: LazyListState,
    readingState: TranscriptReadingState,
): TranscriptNavigator {
    val scope = rememberCoroutineScope()
    val currentViewModel by rememberUpdatedState(viewModel)
    return remember(viewModel, listState, readingState, scope) {
        TranscriptNavigator(
            scope = scope,
            listState = listState,
            readingState = readingState,
            blocks = { currentViewModel.uiState.value.blocks },
            hasMore = { currentViewModel.uiState.value.hasMore },
            loadOlder = { currentViewModel.loadOlderForJump() },
            jumpToLatest = { currentViewModel.jumpToLatest() },
        )
    }
}
