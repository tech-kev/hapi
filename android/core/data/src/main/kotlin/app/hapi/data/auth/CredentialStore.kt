package app.hapi.data.auth

import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.Serializable

/**
 * Credentials for one hub, keyed by normalized hub origin
 * ([HubUrls.normalize]).
 *
 * A hub is authenticated by the **refresh token** issued by
 * `POST /api/auth/login` (username + password of the hub's admin account).
 * The password itself is never stored. The refresh token is traded for a
 * 4-hour [jwt] via `POST /api/auth/refresh`; persisting the JWT just saves
 * one round-trip on cold start. Entries written by older app versions (access
 * token / passkey session) decode with a null [refreshToken] and require a
 * new sign-in.
 */
@Serializable
data class HubCredentials(
    /** Normalized hub origin, e.g. `https://hub.example:8443`. */
    val hubUrl: String,
    /** Refresh token from `POST /api/auth/login`. */
    val refreshToken: String? = null,
    /** Username shown in the UI; not a secret. */
    val username: String? = null,
    /** Last JWT from `POST /api/auth/refresh`, or null before the first exchange. */
    val jwt: String? = null,
    /** Epoch ms when [jwt] was obtained, or null. */
    val jwtObtainedAtMs: Long? = null,
) {
    /** True while this entry can still exchange for a JWT. */
    val hasCredential: Boolean get() = refreshToken != null
}

/**
 * Per-hub credential storage. Production uses [EncryptedPrefsCredentialStore]
 * (androidx.security-crypto); the interface keeps the mechanism swappable
 * (e.g. a direct-Keystore implementation) and tests hermetic
 * ([InMemoryCredentialStore]).
 *
 * Implementations may perform blocking I/O — call from a background thread
 * (OkHttp interceptor/authenticator threads qualify). Keys are normalized with
 * [HubUrls.normalize] internally, so any spelling of the same origin hits the
 * same entry.
 */
interface CredentialStore {
    fun get(hubUrl: String): HubCredentials?
    fun set(credentials: HubCredentials)
    fun delete(hubUrl: String)
}

/** Normalized storage key for [hubUrl]; falls back to the raw string. */
internal fun credentialKey(hubUrl: String): String = HubUrls.normalize(hubUrl) ?: hubUrl

/** Hermetic in-memory [CredentialStore] for tests and previews. */
class InMemoryCredentialStore : CredentialStore {
    private val entries = ConcurrentHashMap<String, HubCredentials>()

    override fun get(hubUrl: String): HubCredentials? = entries[credentialKey(hubUrl)]

    override fun set(credentials: HubCredentials) {
        entries[credentialKey(credentials.hubUrl)] = credentials
    }

    override fun delete(hubUrl: String) {
        entries.remove(credentialKey(hubUrl))
    }
}
