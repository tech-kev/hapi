package app.hapi.companion.feature.chat.quotes

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Ein zitierter Ausschnitt aus dem Chat (SOF-66, Web `lib/quotes.ts`).
 *
 * @property text der markierte Text, nur außen getrimmt.
 * @property sourceBlockId Zeile im Verlauf, aus der zitiert wurde; Ziel für
 *   „Zur Quelle springen“.
 */
data class ChatQuote(
    val id: String,
    val text: String,
    val sourceBlockId: String,
    val createdAt: Long,
)

/** Schutz gegen unkontrolliertes Wachstum, keine Produktgrenze (Web `QUOTES_MAX`). */
const val QUOTES_MAX = 50

/** Serialisierung wie im Web (`serializeQuotes`). */
object QuoteSerialization {
    /**
     * Jede Zeile bekommt ein eigenes `> `, damit Code-Fences und Einrückungen
     * im Zitat gültig bleiben. Leerzeilen werden zu einem nackten `>`, sonst
     * zerfällt das Zitat in zwei Blöcke.
     */
    fun blockquote(text: String): String =
        text.split('\n').joinToString("\n") { line -> if (line.isNotEmpty()) "> $line" else ">" }

    /**
     * Zitate vor den Nachrichtentext. Erst ab zwei Zitaten wird mit `**[N]**`
     * nummeriert; serialisiert wird beim Senden, damit ein zweites Zitat auch
     * das erste nachträglich nummeriert.
     */
    fun serialize(quotes: List<ChatQuote>, body: String): String {
        if (quotes.isEmpty()) return body
        val numbered = quotes.size > 1
        val blocks = quotes.mapIndexed { index, quote ->
            blockquote(if (numbered) "**[${index + 1}]**\n${quote.text}" else quote.text)
        }
        return blocks.joinToString("\n\n") + "\n\n" + body
    }

    /** Ein Slash-Befehl (`/clear`, `/compact`) bleibt ein Befehl: ohne Zitate senden, Chips behalten. */
    fun isSlashCommand(text: String): Boolean = text.trimStart().startsWith("/")

    /**
     * Was beim Senden mit [text] passiert: der Text, der rausgeht, und ob die
     * Zitate danach verbraucht sind.
     */
    fun compose(quotes: List<ChatQuote>, text: String): Composed {
        if (quotes.isEmpty() || isSlashCommand(text)) return Composed(text, consumed = false)
        return Composed(serialize(quotes, text).trimEnd(), consumed = true)
    }

    data class Composed(val text: String, val consumed: Boolean)
}

/**
 * Zitate pro Session, solange die App läuft (bewusst nicht auf Platte). Ein
 * Prozess teilt sich [Process], damit die Chips einen Wechsel zwischen
 * Sessions überstehen.
 */
class ChatQuoteStore(
    private val now: () -> Long = System::currentTimeMillis,
    private val newId: () -> String = { UUID.randomUUID().toString() },
) {
    private val sessions = ConcurrentHashMap<String, MutableStateFlow<List<ChatQuote>>>()

    private fun flow(sessionId: String): MutableStateFlow<List<ChatQuote>> =
        sessions.getOrPut(sessionId) { MutableStateFlow(emptyList()) }

    fun quotes(sessionId: String): StateFlow<List<ChatQuote>> = flow(sessionId).asStateFlow()

    fun current(sessionId: String): List<ChatQuote> = flow(sessionId).value

    /** Leerer Text wird ignoriert; über [QUOTES_MAX] auch. Liefert, ob das Zitat dazukam. */
    fun add(sessionId: String, text: String, sourceBlockId: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return false
        var added = false
        flow(sessionId).update { quotes ->
            if (quotes.size >= QUOTES_MAX) {
                quotes
            } else {
                added = true
                quotes + ChatQuote(id = newId(), text = trimmed, sourceBlockId = sourceBlockId, createdAt = now())
            }
        }
        return added
    }

    fun remove(sessionId: String, quoteId: String) {
        flow(sessionId).update { quotes -> quotes.filterNot { it.id == quoteId } }
    }

    fun clear(sessionId: String) {
        flow(sessionId).value = emptyList()
    }

    companion object {
        /** Der eine Speicher des App-Prozesses. */
        val Process = ChatQuoteStore()
    }
}

/** Die Zitate einer Session, wie der Chat sie braucht. */
class SessionQuotes(
    private val sessionId: String,
    private val store: ChatQuoteStore = ChatQuoteStore.Process,
) {
    val quotes: StateFlow<List<ChatQuote>> = store.quotes(sessionId)

    fun add(text: String, sourceBlockId: String): Boolean = store.add(sessionId, text, sourceBlockId)

    fun remove(quoteId: String) = store.remove(sessionId, quoteId)

    /**
     * Baut den Sendetext. Gehen die Zitate mit raus, sind sie danach weg
     * (sie stehen jetzt im Text; ein fehlgeschlagenes Senden behält den
     * ganzen Text samt Zitaten in der Fehlerzeile).
     */
    fun composeForSend(text: String): String {
        val composed = QuoteSerialization.compose(store.current(sessionId), text)
        if (composed.consumed) store.clear(sessionId)
        return composed.text
    }
}
