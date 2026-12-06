package app.hapi.companion.feature.settings

import app.hapi.data.auth.JwtPeek
import app.hapi.protocol.wire.HubHealthResponse
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.companion.ui.theme.ColorThemePreset
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** Namespace whose JWT belongs to the hub owner (usage/storage visible). */
const val OWNER_NAMESPACE: String = "default"

/**
 * Owner gate for the usage/storage entries: peeks the (unverified) `ns` claim
 * — the web twin is `getNamespaceFromToken(token) === 'default'`
 * (`SettingsNav.tsx`). Fails closed: no JWT / undecodable / missing claim all
 * hide the owner-only rows; the endpoints' own 403 stays the real enforcement.
 */
fun isOwnerNamespace(jwt: String?): Boolean =
    jwt != null && JwtPeek.peek(jwt)?.ns == OWNER_NAMESPACE

/** `GET`/`PUT /api/hub-settings` seam for the settings page (production wraps `HapiApi`). */
class HubSettingsAccess(
    val load: suspend () -> HubSettingsResponse,
    val setContinueQueueAfterStop: suspend (Boolean) -> HubSettingsResponse,
)

/** About-section hub probe (`GET /health`). */
sealed interface HubInfoState {
    data object Loading : HubInfoState
    data class Loaded(val health: HubHealthResponse) : HubInfoState
    data class Failed(val message: String?) : HubInfoState
}

/**
 * Settings-home state: appearance + language prefs (DataStore-backed), the
 * owner gate, and the About hub probe. Plain constructor for JVM tests;
 * Navigation hosts it behind a per-hub lifecycle holder. The hub directory
 * passes [probeHealth] = false — it needs only the owner gate, so opening the
 * hub itself fires no `/health` request (the General subpage's holder does).
 */
class SettingsViewModel(
    private val themePrefs: ThemePrefs,
    private val languagePrefs: LanguagePrefs,
    /** Active hub origin, shown in About. */
    val hubUrl: String,
    /** Current JWT for the active hub (blocking-safe: called on a worker). */
    private val currentJwt: suspend () -> String?,
    private val fetchHealth: suspend () -> HubHealthResponse,
    private val scope: CoroutineScope,
    /** Kick off the About hub probe eagerly (default) or skip it. */
    probeHealth: Boolean = true,
    /** Mirrors appearance/language changes to the hub for the web UI (SOF-16). */
    private val webSettingsSync: WebSettingsSync? = null,
    /** Hub-wide settings (SOF-57 queue after stop); null hides the Hub section. */
    private val hubSettings: HubSettingsAccess? = null,
) {
    private val mutableContinueQueue = MutableStateFlow<Boolean?>(null)

    /**
     * Hub `continueQueueAfterStop` (default on, like the hub); null while
     * unknown — the switch stays hidden until the hub answered.
     */
    val continueQueueAfterStop: StateFlow<Boolean?> = mutableContinueQueue.asStateFlow()

    private val mutableHubSettingFailed = MutableStateFlow(false)

    /** The last save was refused; the switch shows the hub's value again. */
    val hubSettingFailed: StateFlow<Boolean> = mutableHubSettingFailed.asStateFlow()

    /** `PUT /api/hub-settings {continueQueueAfterStop}` with an optimistic switch. */
    fun setContinueQueueAfterStop(enabled: Boolean) {
        val access = hubSettings ?: return
        val previous = mutableContinueQueue.value
        mutableContinueQueue.value = enabled
        mutableHubSettingFailed.value = false
        scope.launch {
            try {
                val answer = access.setContinueQueueAfterStop(enabled)
                mutableContinueQueue.value = answer.continueQueueAfterStop ?: enabled
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                mutableContinueQueue.value = previous
                mutableHubSettingFailed.value = true
            }
        }
    }

    private suspend fun loadHubSettings() {
        val access = hubSettings ?: return
        try {
            // Older hubs omit the field; the hub's own default is on.
            mutableContinueQueue.value = access.load().continueQueueAfterStop ?: true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Hidden until the next visit.
        }
    }

    val themeSettings: StateFlow<ThemeSettings> = themePrefs.settings
        .stateIn(scope, SharingStarted.Eagerly, ThemeSettings())

    val language: StateFlow<AppLanguage> = languagePrefs.language
        .stateIn(scope, SharingStarted.Eagerly, AppLanguage.SYSTEM)

    private val mutableIsOwner = MutableStateFlow(false)

    /** True when the active hub's JWT namespace is [OWNER_NAMESPACE]. */
    val isOwner: StateFlow<Boolean> = mutableIsOwner.asStateFlow()

    private val mutableHubInfo = MutableStateFlow<HubInfoState>(HubInfoState.Loading)

    val hubInfo: StateFlow<HubInfoState> = mutableHubInfo.asStateFlow()

    init {
        scope.launch {
            mutableIsOwner.value = isOwnerNamespace(runCatching { currentJwt() }.getOrNull())
        }
        if (probeHealth) {
            scope.launch { loadHubInfo() }
            scope.launch { loadHubSettings() }
        }
    }

    fun setThemeMode(mode: ThemeMode) {
        scope.launch {
            themePrefs.setMode(mode)
            runCatching { webSettingsSync?.pushThemeMode(mode) }
        }
    }

    fun setDynamicColor(enabled: Boolean) {
        scope.launch { themePrefs.setDynamicColor(enabled) }
    }

    fun setPreset(preset: ColorThemePreset) {
        scope.launch {
            themePrefs.setPreset(preset)
            runCatching { webSettingsSync?.pushPreset(preset) }
        }
    }

    fun setLanguage(language: AppLanguage) {
        scope.launch {
            languagePrefs.setLanguage(language)
            runCatching { webSettingsSync?.pushLanguage(language) }
        }
    }

    fun retryHubInfo() {
        mutableHubInfo.value = HubInfoState.Loading
        scope.launch { loadHubInfo() }
    }

    private suspend fun loadHubInfo() {
        mutableHubInfo.value = try {
            HubInfoState.Loaded(fetchHealth())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            HubInfoState.Failed(e.message)
        }
    }
}
