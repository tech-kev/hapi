package app.hapi.companion.feature.settings

import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import app.hapi.companion.di.AppGraph
import app.hapi.companion.ui.theme.ColorThemePreset
import app.hapi.data.api.HapiApi
import app.hapi.protocol.wire.WebSettingsResponse
import kotlinx.coroutines.flow.first

/**
 * Shares the settings the app and the web UI have in common through the
 * hub (SOF-16): appearance, color theme and language, under the web's
 * localStorage keys. The hub holds the last value either side set; a key it
 * does not hold means the default.
 */
class WebSettingsSync(
    private val fetch: suspend () -> WebSettingsResponse,
    private val push: suspend (Map<String, String?>) -> WebSettingsResponse,
    private val themePrefs: ThemePrefs,
    private val languagePrefs: LanguagePrefs,
    /** Applies a language picked elsewhere (AppCompat locales, main thread). */
    private val applyLanguage: (AppLanguage) -> Unit,
) {
    /** Takes over the hub's values; a hub nobody uploaded to yet (revision 0) is left to the web. */
    suspend fun pull() {
        val remote = fetch()
        if (remote.revision == 0L) return
        val theme = themePrefs.settings.first()
        val mode = ThemeMode.fromStorageKey(remote.settings[APPEARANCE_KEY])
        if (mode != theme.mode) themePrefs.setMode(mode)
        val preset = ColorThemePreset.fromStorageKey(remote.settings[COLOR_THEME_KEY])
        if (preset != theme.preset) themePrefs.setPreset(preset)
        val language = AppLanguage.fromStorageKey(remote.settings[LANGUAGE_KEY])
        if (language != languagePrefs.language.first()) {
            languagePrefs.setLanguage(language)
            applyLanguage(language)
        }
    }

    suspend fun pushThemeMode(mode: ThemeMode) {
        push(mapOf(APPEARANCE_KEY to mode.storageKey.takeUnless { mode == ThemeMode.SYSTEM }))
    }

    suspend fun pushPreset(preset: ColorThemePreset) {
        push(mapOf(COLOR_THEME_KEY to preset.storageKey.takeUnless { preset == ColorThemePreset.DEFAULT }))
    }

    suspend fun pushLanguage(language: AppLanguage) {
        push(mapOf(LANGUAGE_KEY to language.storageKey.takeUnless { language == AppLanguage.SYSTEM }))
    }

    companion object {
        /** Production wiring: the active hub's API and the app-wide prefs. */
        fun create(graph: AppGraph, api: HapiApi): WebSettingsSync = WebSettingsSync(
            fetch = api::getWebSettings,
            push = api::updateWebSettings,
            themePrefs = graph.themePrefs,
            languagePrefs = graph.languagePrefs,
            applyLanguage = { language ->
                AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(language.localeTags))
            },
        )

        const val APPEARANCE_KEY = "hapi-appearance"
        const val COLOR_THEME_KEY = "hapi-color-theme"
        const val LANGUAGE_KEY = "hapi-lang"
    }
}
