package app.hapi.companion.feature.chat.search

import app.hapi.protocol.wire.SessionContentMatch
import app.hapi.protocol.wire.SessionContentMatchesResponse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Treffer, die die Suche zeigt; der Hub rankt vorher die ganze Session (Web `SESSION_SEARCH_RESULT_LIMIT`). */
const val SESSION_SEARCH_RESULT_LIMIT = 50

/** Kürzere Anfragen beantwortet der Hub nicht sinnvoll (Web `MIN_QUERY_CHARACTERS`). */
const val SESSION_SEARCH_MIN_CHARACTERS = 2

/** Längere Anfragen lehnt der Hub mit 400 ab; das Eingabefeld kappt vorher. */
const val SESSION_SEARCH_MAX_CHARACTERS = 200

private const val SEARCH_DEBOUNCE_MS = 250L

/** Web `normalizeSessionSearchQuery`: trimmen, Leerraum-Folgen zu einem Leerzeichen. */
fun normalizeSessionSearchQuery(value: String): String = value.trim().replace(Regex("\\s+"), " ")

/** Länge in Unicode-Zeichen (Web `Array.from(query).length`). */
internal fun codePointLength(value: String): Int = value.codePointCount(0, value.length)

/** Ein Stück Snippet, [match] = Treffer zum Hervorheben. */
data class SnippetPart(val text: String, val match: Boolean)

/**
 * Web `splitSnippetHighlights`: das Snippet in normale und hervorgehobene
 * Teile zerlegen, ohne Groß-/Kleinschreibung. Ändert das Kleinschreiben die
 * Länge (einige Schriften), bleibt das Snippet lieber unmarkiert.
 */
fun splitSnippetHighlights(snippet: String, query: String): List<SnippetPart> {
    val needle = normalizeSessionSearchQuery(query).lowercase()
    if (needle.isEmpty()) return listOf(SnippetPart(snippet, false))
    val haystack = snippet.lowercase()
    if (haystack.length != snippet.length) return listOf(SnippetPart(snippet, false))
    val parts = ArrayList<SnippetPart>()
    var from = 0
    while (from <= snippet.length) {
        val at = haystack.indexOf(needle, from)
        if (at < 0) break
        if (at > from) parts += SnippetPart(snippet.substring(from, at), false)
        parts += SnippetPart(snippet.substring(at, at + needle.length), true)
        from = at + needle.length
    }
    if (from < snippet.length) parts += SnippetPart(snippet.substring(from), false)
    return parts.ifEmpty { listOf(SnippetPart(snippet, false)) }
}

/** Zustand der Suche in einer Session (SOF-68). */
data class SessionSearchState(
    /** Was im Feld steht. */
    val text: String = "",
    /** Die normalisierte Anfrage, zu der [matches] gehören. */
    val query: String = "",
    val phase: Phase = Phase.Idle,
    val matches: List<SessionContentMatch> = emptyList(),
    val total: Int = 0,
    val incomplete: Boolean = false,
) {
    enum class Phase { Idle, TooShort, Loading, Loaded, Failed }

    /** Mehr Treffer als gezeigt („Die besten 50 von N Treffern“). */
    val capped: Boolean get() = total > matches.size
}

/**
 * Suche in einer Session: entprellt die Eingabe, fragt
 * `GET /api/sessions/:id/content-search?order=relevance&limit=50` ab und
 * merkt sich Eingabe und Treffer, solange der Chat offen ist.
 */
class SessionSearchController(
    private val scope: CoroutineScope,
    private val debounceMs: Long = SEARCH_DEBOUNCE_MS,
    private val search: suspend (query: String, limit: Int) -> SessionContentMatchesResponse,
) {
    private val mutableState = MutableStateFlow(SessionSearchState())
    val state: StateFlow<SessionSearchState> = mutableState.asStateFlow()
    private var job: Job? = null

    /** Neue Eingabe: kurze Anfragen sofort einordnen, gültige entprellt suchen. */
    fun onTextChange(text: String) {
        val capped = if (text.length > SESSION_SEARCH_MAX_CHARACTERS) text.take(SESSION_SEARCH_MAX_CHARACTERS) else text
        val query = normalizeSessionSearchQuery(capped)
        val previous = mutableState.value
        if (query == previous.query && previous.phase != SessionSearchState.Phase.Idle &&
            previous.phase != SessionSearchState.Phase.TooShort && previous.phase != SessionSearchState.Phase.Failed
        ) {
            mutableState.update { it.copy(text = capped) }
            return
        }
        job?.cancel()
        val length = codePointLength(query)
        if (length < SESSION_SEARCH_MIN_CHARACTERS) {
            mutableState.value = SessionSearchState(
                text = capped,
                query = query,
                phase = if (length == 0) SessionSearchState.Phase.Idle else SessionSearchState.Phase.TooShort,
            )
            return
        }
        mutableState.value = SessionSearchState(text = capped, query = query, phase = SessionSearchState.Phase.Loading)
        job = scope.launch {
            delay(debounceMs)
            run(query)
        }
    }

    /**
     * Die aktuelle Anfrage neu stellen, ohne Entprellung — beim erneuten
     * Öffnen kann sich der Verlauf seit der letzten Suche geändert haben.
     */
    fun refresh() {
        val query = mutableState.value.query
        if (codePointLength(query) < SESSION_SEARCH_MIN_CHARACTERS) return
        job?.cancel()
        mutableState.update { it.copy(phase = SessionSearchState.Phase.Loading) }
        job = scope.launch { run(query) }
    }

    private suspend fun run(query: String) {
        val response = try {
            search(query, SESSION_SEARCH_RESULT_LIMIT)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            if (mutableState.value.query == query) {
                mutableState.update {
                    it.copy(phase = SessionSearchState.Phase.Failed, matches = emptyList(), total = 0, incomplete = false)
                }
            }
            return
        }
        if (mutableState.value.query != query) return
        mutableState.update {
            it.copy(
                phase = SessionSearchState.Phase.Loaded,
                matches = response.matches,
                total = maxOf(response.total, response.matches.size),
                incomplete = response.hasPotentiallyIncompleteResults,
            )
        }
    }
}
