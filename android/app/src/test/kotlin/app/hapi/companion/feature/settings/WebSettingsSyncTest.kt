@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.settings

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import app.hapi.companion.feature.sessions.FolderFoldPrefs
import app.hapi.companion.ui.theme.ColorThemePreset
import app.hapi.protocol.wire.WebSettingsResponse
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

/** Appearance and language shared with the web UI through the hub (SOF-16). */
class WebSettingsSyncTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private lateinit var folds: FolderFoldPrefs

    private fun runWithSync(
        remote: WebSettingsResponse,
        body: suspend (WebSettingsSync, ThemePrefs, LanguagePrefs, MutableList<Map<String, String?>>, MutableList<AppLanguage>) -> Unit,
    ) = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        try {
            val dataStore = PreferenceDataStoreFactory.create(scope = scope) {
                File(tmp.root, "web-sync-${System.nanoTime()}.preferences_pb")
            }
            val themePrefs = ThemePrefs(dataStore)
            val languagePrefs = LanguagePrefs(dataStore)
            folds = FolderFoldPrefs(dataStore, "https://hub")
            val pushes = mutableListOf<Map<String, String?>>()
            val applied = mutableListOf<AppLanguage>()
            val sync = WebSettingsSync(
                fetch = { remote },
                push = { patch -> pushes += patch; remote },
                themePrefs = themePrefs,
                languagePrefs = languagePrefs,
                folderFolds = folds,
                applyLanguage = { applied += it },
            )
            body(sync, themePrefs, languagePrefs, pushes, applied)
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `pull takes over the web appearance, color theme and language`() = runWithSync(
        WebSettingsResponse(
            settings = mapOf("hapi-appearance" to "dark", "hapi-color-theme" to "notion", "hapi-lang" to "de"),
            revision = 3,
        ),
    ) { sync, themePrefs, languagePrefs, _, applied ->
        sync.pull()
        val theme = themePrefs.settings.first()
        assertEquals(ThemeMode.DARK, theme.mode)
        assertEquals(ColorThemePreset.NOTION, theme.preset)
        assertEquals(AppLanguage.GERMAN, languagePrefs.language.first())
        assertEquals(listOf(AppLanguage.GERMAN), applied)
    }

    @Test
    fun `a hub nobody uploaded to leaves the local settings alone`() = runWithSync(
        WebSettingsResponse(settings = emptyMap(), revision = 0),
    ) { sync, themePrefs, _, _, applied ->
        themePrefs.setMode(ThemeMode.LIGHT)
        sync.pull()
        assertEquals(ThemeMode.LIGHT, themePrefs.settings.first().mode)
        assertEquals(emptyList(), applied)
    }

    @Test
    fun `pull takes over the web folds but keeps a later local change`() = runWithSync(
        WebSettingsResponse(settings = mapOf("hapi.closed-projects.v1" to """["m1::/a"]"""), revision = 3),
    ) { sync, _, _, pushes, _ ->
        sync.pull()
        assertEquals(setOf("m1::/a"), folds.closed.first())
        folds.toggle("m1::/a")
        sync.pull()
        assertEquals(emptySet(), folds.closed.first())
        assertEquals(emptyList(), pushes)
    }

    @Test
    fun `a hub without web folds leaves the local ones alone`() = runWithSync(
        WebSettingsResponse(settings = mapOf("hapi-appearance" to "dark"), revision = 3),
    ) { sync, _, _, _, _ ->
        folds.toggle("m1::/a")
        sync.pull()
        assertEquals(setOf("m1::/a"), folds.closed.first())
    }

    @Test
    fun `pushes use the web keys and clear them for the defaults`() = runWithSync(
        WebSettingsResponse(revision = 1),
    ) { sync, _, _, pushes, _ ->
        sync.pushThemeMode(ThemeMode.OLED)
        sync.pushThemeMode(ThemeMode.SYSTEM)
        sync.pushLanguage(AppLanguage.GERMAN)
        assertEquals(
            listOf<Map<String, String?>>(
                mapOf("hapi-appearance" to "oled"),
                mapOf("hapi-appearance" to null),
                mapOf("hapi-lang" to "de"),
            ),
            pushes,
        )
    }
}
