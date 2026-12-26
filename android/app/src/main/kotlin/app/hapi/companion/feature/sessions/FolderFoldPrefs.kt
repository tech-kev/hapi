package app.hapi.companion.feature.sessions

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringSetPreferencesKey
import app.hapi.protocol.wire.HapiJson
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/** Eingeklappte Projektordner der Session-Liste, als Schlüssel aus [folderFoldKey]. */
interface FolderFoldStore {
    val closed: Flow<Set<String>>
    suspend fun toggle(key: String)
}

/** Nicht gespeichert: Tests, Vorschauen und die Auswahl beim Teilen. */
class InMemoryFolderFoldStore : FolderFoldStore {
    private val state = MutableStateFlow<Set<String>>(emptySet())
    override val closed: Flow<Set<String>> = state
    override suspend fun toggle(key: String) = state.update { it.toggled(key) }
}

/**
 * Eingeklappte Ordner eines Hubs im `hapi_prefs`-DataStore (SOF-230).
 *
 * Der Abgleich läuft nur vom Web zur App. Neben dem eigenen Stand merkt sich
 * die App den zuletzt übernommenen Web-Stand: Erst wenn sich dieser ändert,
 * ersetzt er den eigenen. Bis dahin bleibt, was hier auf- oder zugeklappt wurde.
 */
class FolderFoldPrefs(private val dataStore: DataStore<Preferences>, hubKey: String) : FolderFoldStore {
    private val closedKey = stringSetPreferencesKey("folder_folds:$hubKey")
    private val webKey = stringSetPreferencesKey("folder_folds_web:$hubKey")

    override val closed: Flow<Set<String>> = dataStore.data
        .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
        .map { it[closedKey].orEmpty() }
        .distinctUntilChanged()

    override suspend fun toggle(key: String) {
        dataStore.edit { it[closedKey] = it[closedKey].orEmpty().toggled(key) }
    }

    /** Übernimmt den Web-Stand vom Hub ([raw]: JSON-Array); Unlesbares ändert nichts. */
    suspend fun applyWeb(raw: String) {
        val web = parseWebFolds(raw) ?: return
        dataStore.edit { prefs ->
            if (prefs[webKey] != web) {
                prefs[webKey] = web
                prefs[closedKey] = web
            }
        }
    }
}

private fun Set<String>.toggled(key: String): Set<String> = if (key in this) this - key else this + key

/** Ordner ohne Pfad heißen im Web-Schlüssel so (web `groupSessionsByDirectory`). */
private const val NO_PATH = "Other"

/** Derselbe Schlüssel wie im Web: `<machineId>::<pfad>`. */
internal fun folderFoldKey(machineId: String?, path: String?): String =
    "${machineId ?: UNKNOWN_MACHINE_ID}::${path?.trim() ?: NO_PATH}"

/**
 * Web-Schlüssel in App-Schlüssel. Das Web lässt Windows-Pfade, wie sie sind,
 * die App vereinheitlicht die Schrägstriche und gruppiert auch danach.
 */
internal fun parseWebFolds(raw: String): Set<String>? {
    val stored = try {
        HapiJson.parseToJsonElement(raw)
    } catch (_: SerializationException) {
        return null
    }
    if (stored !is JsonArray) return null
    return stored.mapNotNull { entry ->
        val key = (entry as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@mapNotNull null
        val separator = key.indexOf("::")
        if (separator < 0) return@mapNotNull null
        folderFoldKey(key.substring(0, separator), normalizeFolderPath(key.substring(separator + 2)))
    }.toSet()
}
