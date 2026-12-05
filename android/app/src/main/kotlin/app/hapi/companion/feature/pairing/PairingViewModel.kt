package app.hapi.companion.feature.pairing

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.hapi.data.api.ApiError
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.HubUrls
import app.hapi.companion.feature.passkey.PasskeyCeremonyException
import app.hapi.companion.feature.passkey.PasskeyPlatform
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Sign-in progress; one attempt at a time. */
sealed interface PairingUiState {
    data object Idle : PairingUiState
    data object Validating : PairingUiState
    data class Error(val error: PairingError) : PairingUiState

    /**
     * Password accepted, the hub wants the second factor (TOTP or a recovery
     * code). [invalidCode] is true after a wrong code.
     */
    data class TotpRequired(val invalidCode: Boolean = false) : PairingUiState

    /** Credentials stored, hub registered + active — navigate home. */
    data class Success(val hubUrl: String) : PairingUiState
}

/**
 * Semantic sign-in failures: the ViewModel stays string-free and JVM tests
 * assert these directly; the login screen localizes them.
 */
sealed interface PairingError {
    data object InvalidUrl : PairingError
    data object MissingCredentials : PairingError

    /** Wrong username or password (the hub never says which). */
    data object InvalidCredentials : PairingError

    /** The hub has no admin account yet: run `hapi setup` on the hub host. */
    data object SetupRequired : PairingError

    /** Too many attempts; the hub asks to wait. */
    data object RateLimited : PairingError

    /** Passkeys need the hub URL to be a domain over HTTPS. */
    data object PasskeyUnavailable : PairingError

    /** No passkey for this hub on the device. */
    data object NoPasskey : PairingError

    /** The passkey was rejected or the ceremony failed. */
    data class PasskeyFailed(val detail: String?) : PairingError

    data class Unreachable(val hubUrl: String) : PairingError
    data class NotAHub(val hubUrl: String) : PairingError
    data class ProtocolMismatch(val hubVersion: Int, val supportedVersion: Int) : PairingError
    data class AuthFailed(val httpStatus: Int) : PairingError
}

/**
 * Drives one sign-in attempt: normalize the URL → `GET /health`
 * reachability + protocol check → `POST /api/auth/login` → persist
 * [HubCredentials] (refresh token + JWT, never the password) → register +
 * activate in the [HubRegistry] → [PairingUiState.Success].
 */
class PairingViewModel(
    private val clientFactory: PairingClientFactory,
    private val credentialStore: CredentialStore,
    private val registry: HubRegistry,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val nowMs: () -> Long = System::currentTimeMillis,
) : ViewModel() {

    private val mutableState = MutableStateFlow<PairingUiState>(PairingUiState.Idle)
    val state: StateFlow<PairingUiState> = mutableState.asStateFlow()

    /**
     * Starts a sign-in attempt; no-op while one is already validating.
     * [totpCode] is sent once the hub asked for it ([PairingUiState.TotpRequired]).
     */
    fun signIn(hubUrl: String, username: String, password: String, totpCode: String? = null) {
        if (mutableState.value == PairingUiState.Validating) return
        val normalized = HubUrls.normalize(hubUrl)
        if (normalized == null) {
            mutableState.value = PairingUiState.Error(PairingError.InvalidUrl)
            return
        }
        val user = username.trim()
        if (user.isEmpty() || password.isEmpty()) {
            mutableState.value = PairingUiState.Error(PairingError.MissingCredentials)
            return
        }
        val code = totpCode?.trim()?.takeIf { it.isNotEmpty() }
        mutableState.value = PairingUiState.Validating
        viewModelScope.launch {
            mutableState.value = runSignIn(normalized, user, password, code)
        }
    }

    /**
     * Passkey sign-in: options from the hub → Credential Manager → verify.
     * Needs no username, password or TOTP code.
     */
    fun signInWithPasskey(hubUrl: String, username: String, platform: PasskeyPlatform) {
        if (mutableState.value == PairingUiState.Validating) return
        val normalized = HubUrls.normalize(hubUrl)
        if (normalized == null) {
            mutableState.value = PairingUiState.Error(PairingError.InvalidUrl)
            return
        }
        mutableState.value = PairingUiState.Validating
        viewModelScope.launch {
            mutableState.value = runPasskeySignIn(normalized, username.trim(), platform)
        }
    }

    /** Error → Idle (retry affordance); other states are left alone. */
    fun dismissError() {
        if (mutableState.value is PairingUiState.Error) {
            mutableState.value = PairingUiState.Idle
        }
    }

    /** Leaves the code step (back to username + password). */
    fun cancelTotp() {
        if (mutableState.value is PairingUiState.TotpRequired) {
            mutableState.value = PairingUiState.Idle
        }
    }

    /** `GET /health` reachability + protocol check; null when the hub is usable. */
    private suspend fun probeHub(client: PairingClient, hubUrl: String): PairingUiState.Error? {
        val health = try {
            client.health()
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: IOException) {
            return PairingUiState.Error(PairingError.Unreachable(hubUrl))
        } catch (_: Exception) {
            // Non-2xx or a body that is not the health schema: something
            // answered, but it does not look like a HAPI hub.
            return PairingUiState.Error(PairingError.NotAHub(hubUrl))
        }
        if (health.protocolVersion != SUPPORTED_PROTOCOL_VERSION) {
            return PairingUiState.Error(
                PairingError.ProtocolMismatch(health.protocolVersion, SUPPORTED_PROTOCOL_VERSION),
            )
        }
        return null
    }

    private suspend fun runSignIn(hubUrl: String, username: String, password: String, totpCode: String?): PairingUiState {
        val client = clientFactory.create(hubUrl)
        probeHub(client, hubUrl)?.let { return it }

        val auth = try {
            client.login(username, password, totpCode)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: ApiError) {
            if (error.status == 401 && error.code == TOTP_REQUIRED_CODE) return PairingUiState.TotpRequired()
            if (error.status == 401 && error.code == INVALID_TOTP_CODE) return PairingUiState.TotpRequired(invalidCode = true)
            return PairingUiState.Error(
                when {
                    error.status == 401 -> PairingError.InvalidCredentials
                    error.status == 429 -> PairingError.RateLimited
                    error.status == 503 && error.code == SETUP_REQUIRED_CODE -> PairingError.SetupRequired
                    else -> PairingError.AuthFailed(error.status)
                },
            )
        } catch (_: Exception) {
            return PairingUiState.Error(PairingError.Unreachable(hubUrl))
        }
        return storeAndActivate(hubUrl, username, auth)
    }

    private suspend fun runPasskeySignIn(hubUrl: String, username: String, platform: PasskeyPlatform): PairingUiState {
        val client = clientFactory.create(hubUrl)
        probeHub(client, hubUrl)?.let { return it }

        val auth = try {
            val options = client.passkeyLoginOptions()
            val assertion = platform.getPasskey(options)
            client.passkeyLoginVerify(assertion)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (_: PasskeyCeremonyException.Cancelled) {
            return PairingUiState.Idle
        } catch (_: PasskeyCeremonyException.NoCredential) {
            return PairingUiState.Error(PairingError.NoPasskey)
        } catch (error: PasskeyCeremonyException) {
            return PairingUiState.Error(PairingError.PasskeyFailed(error.message))
        } catch (error: ApiError) {
            return PairingUiState.Error(
                when {
                    error.code == PASSKEY_UNAVAILABLE_CODE -> PairingError.PasskeyUnavailable
                    error.status == 429 -> PairingError.RateLimited
                    error.status == 503 && error.code == SETUP_REQUIRED_CODE -> PairingError.SetupRequired
                    else -> PairingError.PasskeyFailed(error.code)
                },
            )
        } catch (_: IOException) {
            return PairingUiState.Error(PairingError.Unreachable(hubUrl))
        }
        return storeAndActivate(hubUrl, username, auth)
    }

    private suspend fun storeAndActivate(hubUrl: String, username: String, auth: AuthResponse): PairingUiState {
        val refreshToken = auth.refreshToken
            ?: return PairingUiState.Error(PairingError.AuthFailed(200))

        // Credentials first, then the roster: the active-hub observer builds a
        // HubGraph as soon as the registry flips, and it must find the token.
        withContext(ioDispatcher) {
            credentialStore.set(
                HubCredentials(
                    hubUrl = hubUrl,
                    refreshToken = refreshToken,
                    username = username,
                    jwt = auth.token,
                    jwtObtainedAtMs = nowMs(),
                )
            )
        }
        registry.addHub(hubUrl, makeActive = true)
        return PairingUiState.Success(hubUrl)
    }

    private companion object {
        const val SETUP_REQUIRED_CODE = "setup_required"
        const val TOTP_REQUIRED_CODE = "totp_required"
        const val INVALID_TOTP_CODE = "invalid_totp"
        const val PASSKEY_UNAVAILABLE_CODE = "passkey_unavailable"
    }
}
