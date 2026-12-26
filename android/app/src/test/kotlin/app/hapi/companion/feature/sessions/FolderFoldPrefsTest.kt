@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.sessions

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

/** Eingeklappte Ordner: Web-Stand gewinnt, sobald er sich ändert (SOF-230). */
class FolderFoldPrefsTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private fun runWithStore(body: suspend (DataStore<Preferences>) -> Unit) = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        try {
            body(PreferenceDataStoreFactory.create(scope = scope) { File(tmp.root, "folds.preferences_pb") })
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `an unchanged web state keeps local folds and a changed one replaces them`() = runWithStore { store ->
        val folds = FolderFoldPrefs(store, "https://hub")
        folds.toggle("m1::/local")
        folds.applyWeb("""["m1::/a","m1::/b"]""")
        assertEquals(setOf("m1::/a", "m1::/b"), folds.closed.first())

        folds.toggle("m1::/a")
        folds.toggle("m1::/c")
        folds.applyWeb("""["m1::/b","m1::/a"]""")
        assertEquals(setOf("m1::/b", "m1::/c"), folds.closed.first())

        folds.applyWeb("""["m1::/a"]""")
        assertEquals(setOf("m1::/a"), folds.closed.first())
        folds.applyWeb("[]")
        assertEquals(emptySet(), folds.closed.first())
    }

    @Test
    fun `folds are kept per hub and survive a new instance`() = runWithStore { store ->
        FolderFoldPrefs(store, "https://one").applyWeb("""["m1::/a"]""")
        FolderFoldPrefs(store, "https://one").toggle("m1::/b")
        assertEquals(emptySet(), FolderFoldPrefs(store, "https://two").closed.first())

        val again = FolderFoldPrefs(store, "https://one")
        again.applyWeb("""["m1::/a"]""")
        assertEquals(setOf("m1::/a", "m1::/b"), again.closed.first())
    }

    @Test
    fun `an unreadable web state changes nothing`() = runWithStore { store ->
        val folds = FolderFoldPrefs(store, "https://hub")
        folds.toggle("m1::/a")
        listOf("", "{", "{}", "null").forEach { folds.applyWeb(it) }
        assertEquals(setOf("m1::/a"), folds.closed.first())
    }

    @Test
    fun `web keys and app keys name the same folder`() {
        assertEquals("m1::/work/app", folderFoldKey("m1", "/work/app"))
        assertEquals("__unknown__::Other", folderFoldKey(null, null))
        assertEquals(
            setOf("m1::/work/app", "__unknown__::Other", "win::C:/work/repo", "m1::/odd::path"),
            parseWebFolds("""["m1::/work/app","__unknown__::Other","win::C:\\work\\repo","m1::/odd::path","broken",7]"""),
        )
        assertNull(parseWebFolds("{}"))
    }
}
