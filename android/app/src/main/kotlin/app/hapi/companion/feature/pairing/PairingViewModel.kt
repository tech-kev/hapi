package app.hapi.companion.feature.pairing

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.hapi.data.api.ApiError
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.HubUrls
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

    /** Starts a sign-in attempt; no-op while one is already validating. */
    fun signIn(hubUrl: String, username: String, password: String) {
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
        mutableState.value = PairingUiState.Validating
        viewModelScope.launch {
            mutableState.value = runSignIn(normalized, user, password)
        }
    }

    /** Error → Idle (retry affordance); other states are left alone. */
    fun dismissError() {
        if (mutableState.value is PairingUiState.Error) {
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

    private suspend fun runSignIn(hubUrl: String, username: String, password: String): PairingUiState {
        val client = clientFactory.create(hubUrl)
        probeHub(client, hubUrl)?.let { return it }

        val auth = try {
            client.login(username, password)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: ApiError) {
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
    }
}
