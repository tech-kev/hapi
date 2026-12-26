package app.hapi.companion.di

import android.content.Context
import androidx.datastore.preferences.preferencesDataStore
import app.hapi.companion.fcm.PushNotifications
import app.hapi.companion.fcm.RegisterDeviceWorker
import app.hapi.companion.feature.newsession.DataStoreNewSessionPrefs
import app.hapi.companion.feature.newsession.NewSessionPrefs
import app.hapi.companion.feature.pairing.PairingClient
import app.hapi.companion.feature.pairing.PairingClientFactory
import app.hapi.companion.feature.settings.AppLanguage
import app.hapi.companion.feature.settings.LanguagePrefs
import app.hapi.companion.feature.sessions.DataStoreSessionExportFormatStore
import app.hapi.companion.feature.sessions.FolderFoldPrefs
import app.hapi.companion.feature.sessions.SessionExportFormatStore
import app.hapi.companion.feature.sessions.SessionListOrderPrefs
import app.hapi.companion.feature.settings.ThemePrefs
import app.hapi.companion.feature.share.ContentResolverShareReader
import app.hapi.companion.feature.share.ShareInbox
import app.hapi.companion.feature.share.SharedInput
import java.io.File
import app.hapi.data.push.EncryptedPrefsPushIdentityStore
import app.hapi.data.push.PushIdentityManager
import app.hapi.data.push.PushMessageDecoder
import app.hapi.companion.push.PushBinding
import app.hapi.data.api.HapiApi
import app.hapi.data.auth.AuthEvents
import app.hapi.data.auth.AuthTerminalReason
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.EncryptedPrefsCredentialStore
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.HubRegistryStorage
import app.hapi.data.push.ApiPushDeviceGateway
import app.hapi.data.push.DeviceRegistrar
import app.hapi.data.push.PushActionRunner
import app.hapi.data.push.PushHubAccess
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.HubHealthResponse
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient

/** One terminal auth failure, re-emitted off OkHttp threads as a flow. */
data class AuthTerminal(
    val hubUrl: String,
    val reason: AuthTerminalReason,
)

/** Process-wide Preferences DataStore (hub roster + future app settings). */
private val Context.hapiDataStore by preferencesDataStore(name = "hapi_prefs")

/**
 * Process-singleton graph, hand-rolled (no Hilt by design — see plan track B).
 * Constructed once in [app.hapi.companion.HapiApp]; Compose reads it via
 * [LocalAppGraph]; per-active-hub types live in [HubGraph], swapped by this
 * class whenever `HubRegistry.state`'s active hub changes.
 *
 * Call [start] right after construction: it loads the persisted roster
 * ([ready] flips true) and then keeps [activeHubGraph] in sync with the
 * registry.
 */
class AppGraph(context: Context) {

    private val appContext = context.applicationContext

    /** App-lifetime scope; nothing here is ever torn down before the process. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** The protocol-configured Json (lenient, ignores unknown keys). */
    val json: Json = HapiJson

    val shareIntakeFailed = MutableStateFlow(false)
    val shareInbox = ShareInbox(File(appContext.noBackupFilesDir, "share-inbox"),
        ContentResolverShareReader(appContext.contentResolver), scope,
        onFailure = { shareIntakeFailed.value = true })

    fun receiveShare(input: SharedInput) {
        if (input.isEmpty) {
            shareIntakeFailed.value = true
            return
        }
        scope.launch {
            try {
                shareInbox.receive(input)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                shareIntakeFailed.value = true
            }
        }
    }

    val hubRegistryStorage: HubRegistryStorage =
        DataStoreHubRegistryStorage(appContext.hapiDataStore)

    val credentialStore: CredentialStore = EncryptedPrefsCredentialStore(appContext)

    val hubRegistry: HubRegistry = HubRegistry(hubRegistryStorage)

    /**
     * Create-form persistence (last machine / recent paths / draft), app-wide
     * like the web's localStorage twin — machine ids are globally unique, so
     * hub scoping is unnecessary.
     */
    val newSessionPrefs: NewSessionPrefs = DataStoreNewSessionPrefs(appContext.hapiDataStore)

    /** Appearance choice (B-M4e); MainActivity reads it at setContent. */
    val themePrefs: ThemePrefs = ThemePrefs(appContext.hapiDataStore)

    /** Session-list sort + Active first, app-wide like web's localStorage view keys. */
    val sessionListOrderPrefs: SessionListOrderPrefs = SessionListOrderPrefs(appContext.hapiDataStore)

    /** A hub's folded project folders; the web's are taken over by `WebSettingsSync` (SOF-230). */
    fun folderFoldPrefs(hubUrl: String): FolderFoldPrefs = FolderFoldPrefs(appContext.hapiDataStore, hubUrl)

    /** Language choice (B-M5a: applied via per-app locales; Settings writes it). */
    val languagePrefs: LanguagePrefs = LanguagePrefs(appContext.hapiDataStore)

    /** Export-dialog format choice (web localStorage twin; sessions feature reads it). */
    val sessionExportFormatStore: SessionExportFormatStore =
        DataStoreSessionExportFormatStore(appContext.hapiDataStore)

    /**
     * Eagerly-cached language for non-composable surfaces (B-M5a): FCM
     * notifications and WorkManager updates resolve strings from the
     * application context, which appcompat's per-app locales do not retarget
     * on API < 33 — they wrap it via `localizedForAppLanguage` instead. May
     * briefly read [AppLanguage.SYSTEM] on a cold process before the first
     * DataStore emission (a system-locale notification once — benign).
     */
    val appLanguage: StateFlow<AppLanguage> = languagePrefs.language
        .stateIn(scope, SharingStarted.Eagerly, AppLanguage.SYSTEM)

    private val mutableAuthTerminals = MutableSharedFlow<AuthTerminal>(extraBufferCapacity = 16)

    /**
     * Terminal auth failures for any hub (re-pair required). Fired by OkHttp
     * worker threads via [authEvents]; navigation collects and routes to the
     * pairing screen with an explanatory banner.
     */
    val authTerminals: SharedFlow<AuthTerminal> = mutableAuthTerminals.asSharedFlow()

    /** The [AuthEvents] sink every [HubSession][app.hapi.data.HubSession] gets. */
    val authEvents: AuthEvents = AuthEvents { hubUrl, reason ->
        mutableAuthTerminals.tryEmit(AuthTerminal(hubUrl, reason))
    }

    /**
     * Session id from a tapped push notification, waiting for navigation
     * (the internal intent route — no public URI). MainActivity posts;
     * `HapiNavigation` consumes, clears, and opens the chat.
     */
    val pendingOpenSessionId = MutableStateFlow<String?>(null)

    /**
     * The session id of the currently composed chat screen, or null. Feeds
     * the FCM suppress-when-open rule (`shouldSuppressPush`): while that
     * exact session is on screen in the foreground, the in-app SSE stream
     * already shows the event, so no OS notification is posted for it.
     */
    val openChatSessionId = MutableStateFlow<String?>(null)

    /** One-line banner for the pairing screen ("signed out because …"). */
    val pairingNotice = MutableStateFlow<String?>(null)

    /**
     * Bare client for the sign-in endpoints (`GET /health`,
     * `POST /api/auth/login`, `POST /api/auth/logout`) — no interceptors:
     * there are no (or no longer) credentials.
     */
    private val pairingHttpClient: OkHttpClient = OkHttpClient.Builder()
        .dns(app.hapi.data.net.Ipv4PreferredDns.INSTANCE)
        // The login body carries the password: never follow a redirect.
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    /** Builds the pairing probe for a candidate hub URL (normalized upstream). */
    val pairingClientFactory: PairingClientFactory = PairingClientFactory { hubUrl ->
        val api = HapiApi(hubUrl = hubUrl, client = pairingHttpClient)
        object : PairingClient {
            override suspend fun health(): HubHealthResponse = api.health()
            override suspend fun login(username: String, password: String, totpCode: String?): AuthResponse =
                api.login(username, password, totpCode)
            override suspend fun passkeyLoginOptions(): String = api.passkeyLoginOptions()
            override suspend fun passkeyLoginVerify(authenticationResponseJson: String): AuthResponse =
                api.passkeyLoginVerify(authenticationResponseJson)
        }
    }

    // ------------------------------------------------------------ push (B-M4a) --

    /** Authed per-hub API access for background push work (no HubGraph needed). */
    val pushHubAccess: PushHubAccess = PushHubAccess(hubRegistry, credentialStore, authEvents)

    /** Executes notification actions with active-hub-first resolution. */
    val pushActionRunner: PushActionRunner = PushActionRunner(pushHubAccess)

    /**
     * FCM device registration fan-out: every paired hub gets this install's
     * token and persisted encryption identity (`POST /api/devices/register`).
     * All entry points no-op when Firebase isn't configured
     * ([PushBinding.currentToken] returns null).
     */
    val pushIdentityManager = PushIdentityManager(EncryptedPrefsPushIdentityStore(appContext))
    val pushMessageDecoder = PushMessageDecoder(pushIdentityManager::existingKey)

    val deviceRegistrar: DeviceRegistrar = DeviceRegistrar(
        registry = hubRegistry,
        gateway = ApiPushDeviceGateway(pushHubAccess),
        tokenSource = { PushBinding.currentToken(appContext) },
        identities = { withContext(Dispatchers.IO) { pushIdentityManager.getOrCreate() } },
        retryScheduler = { hubUrl -> RegisterDeviceWorker.enqueueRetry(appContext, hubUrl) },
        scope = scope,
    )

    /** `onNewToken` hook: waits for the roster load, then re-registers everywhere. */
    fun onPushTokenRotated(token: String) {
        scope.launch {
            awaitReady()
            deviceRegistrar.onNewToken(token)
        }
    }

    /** Suspends until the persisted hub roster is loaded (workers, FCM paths). */
    suspend fun awaitReady() {
        ready.first { it }
    }

    // --------------------------------------------------------------------------

    private val mutableActiveHubGraph = MutableStateFlow<HubGraph?>(null)

    /** Per-active-hub graph; null while unpaired. Recreated on hub switch. */
    val activeHubGraph: StateFlow<HubGraph?> = mutableActiveHubGraph.asStateFlow()

    private val mutableReady = MutableStateFlow(false)

    /** False until the persisted hub roster is loaded (gate the first frame). */
    val ready: StateFlow<Boolean> = mutableReady.asStateFlow()

    /** Idempotent-enough for the single Application.onCreate call site. */
    fun start() {
        scope.launch {
            try {
                shareInbox.load()
            } catch (_: Exception) {
                shareIntakeFailed.value = true
            }
            hubRegistry.load()
            mutableReady.value = true
            // Roster is loaded: the registrar's first emission re-registers
            // every persisted hub (cheap upsert), then fresh pairings as added.
            deviceRegistrar.start()
            hubRegistry.state
                .map { it.activeHubUrl }
                .distinctUntilChanged()
                .collect { activeHubUrl -> swapActiveHub(activeHubUrl) }
        }
    }

    /**
     * Removes [hubUrl]'s pairing: FCM registration deleted best-effort (must
     * happen first, while this hub's JWT still works — afterwards nothing
     * could ever authenticate the DELETE), then credentials wiped and the
     * roster entry dropped (the registry auto-activates the next hub, or
     * none). The active [HubGraph] swap follows via the registry observer.
     */
    suspend fun signOut(hubUrl: String) {
        withTimeoutOrNull(UNREGISTER_TIMEOUT_MS) { deviceRegistrar.unregisterHub(hubUrl) }
        val credentials = withContext(Dispatchers.IO) { credentialStore.get(hubUrl) }
        lastSignedOut = credentials?.hubUrl?.let { it to credentials.username }
        // Revoke the refresh token on the hub (best effort; offline sign-out still clears it locally).
        credentials?.refreshToken?.let { refreshToken ->
            withTimeoutOrNull(UNREGISTER_TIMEOUT_MS) {
                runCatching { HapiApi(hubUrl = hubUrl, client = pairingHttpClient).logout(refreshToken) }
            }
        }
        withContext(Dispatchers.IO) { credentialStore.delete(hubUrl) }
        hubRegistry.removeHub(hubUrl)
    }

    /** Hub and username of the last sign-out, to prefill the login form. */
    @Volatile
    private var lastSignedOut: Pair<String, String?>? = null

    /** Login form prefill: the active hub (re-auth) or the one just signed out of. */
    fun lastHubUrl(): String = hubRegistry.state.value.activeHubUrl ?: lastSignedOut?.first ?: DEFAULT_HUB_URL

    fun lastUsername(): String {
        val active = hubRegistry.state.value.activeHubUrl
        val stored = active?.let { credentialStore.get(it)?.username }
        return stored ?: lastSignedOut?.second.orEmpty()
    }

    /** Sequential by construction: only the [start] collector calls this. */
    private suspend fun swapActiveHub(activeHubUrl: String?) {
        val previous = mutableActiveHubGraph.value
        // Flush debounced snapshots before close() cancels the hub scope. A
        // failed read-state write stays dirty and close() retries it.
        try {
            previous?.lastSeenStore?.flushPersistence()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
        }
        previous?.messageWindows?.flush()
        previous?.close()
        mutableActiveHubGraph.value = activeHubUrl?.let { hubUrl ->
            HubGraph(
                hubUrl = hubUrl,
                credentialStore = credentialStore,
                authEvents = authEvents,
                context = appContext,
            ).also { graph ->
                // A hub activated while backgrounded must not burn retries.
                if (!isForeground) graph.setLifecycleForeground(false)
            }
        }
    }

    @Volatile private var isForeground = true

    /** Current process foreground state (FCM suppress-when-open check). */
    val foreground: Boolean get() = isForeground

    /**
     * Process lifecycle input (`ProcessLifecycleOwner` via `HapiApp`):
     * forwarded to the active hub's SSE engine (retry deferral / stale-socket
     * rebuild) and visibility reporter (`POST /api/visibility`).
     */
    fun setForeground(foreground: Boolean) {
        isForeground = foreground
        mutableActiveHubGraph.value?.setLifecycleForeground(foreground)
        if (foreground) clearOpenChatNotifications()
    }

    /**
     * SOF-80: the chat of [openChatSessionId] is on screen in the foreground,
     * so its notifications are read — withdraw them here right away and tell
     * the hub, which withdraws them on other devices. Called when a chat
     * opens and when the app returns to the foreground.
     */
    fun clearOpenChatNotifications() {
        if (!isForeground) return
        val sessionId = openChatSessionId.value ?: return
        PushNotifications.cancelSession(appContext, sessionId)
        mutableActiveHubGraph.value?.reportSessionViewed(sessionId)
    }

    private companion object {
        /**
         * Sign-out unregister is best-effort: bounded so a dead hub cannot
         * hang the sign-out UX. A leaked registration self-heals hub-side
         * (FCM reports the token dead after uninstall / token rotation).
         */
        const val UNREGISTER_TIMEOUT_MS = 5_000L

        /** Prefill for the hub field before any sign-in (per build flavor). */
        val DEFAULT_HUB_URL: String = app.hapi.companion.BuildConfig.DEFAULT_HUB_URL
    }
}
