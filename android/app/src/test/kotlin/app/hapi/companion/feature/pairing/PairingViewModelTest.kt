// Dispatchers.setMain + advanceUntilIdle are still experimental in coroutines-test.
@file:OptIn(ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.pairing

import app.hapi.companion.feature.passkey.PasskeyCeremonyException
import app.hapi.companion.feature.passkey.PasskeyPlatform
import app.hapi.data.api.ApiError
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.auth.InMemoryHubRegistryStorage
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.AuthUser
import app.hapi.protocol.wire.HubHealthResponse
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before

private const val HUB = "https://localhost:3006"

/** Programmable [PairingClient]: default = healthy hub + accepted credentials. */
private class FakePairingClient : PairingClient {
    var healthResult: () -> HubHealthResponse =
        { HubHealthResponse(status = "ok", protocolVersion = SUPPORTED_PROTOCOL_VERSION) }
    var loginResult: (String, String) -> AuthResponse =
        { _, _ -> AuthResponse(token = "jwt-1", refreshToken = "refresh-1", user = AuthUser(id = 1)) }

    /** Hub with TOTP on: logins without the right code fail like the real hub. */
    var requiredTotp: String? = null
    var passkeyOptions: () -> String = { """{"challenge":"c1","rpId":"hub.example"}""" }
    var passkeyVerify: (String) -> AuthResponse =
        { AuthResponse(token = "jwt-pk", refreshToken = "refresh-pk", user = AuthUser(id = 1)) }

    val loginCalls = mutableListOf<Pair<String, String>>()
    val totpCodes = mutableListOf<String?>()
    val verifiedAssertions = mutableListOf<String>()
    var healthCalls = 0

    override suspend fun health(): HubHealthResponse {
        healthCalls++
        return healthResult()
    }

    override suspend fun login(username: String, password: String, totpCode: String?): AuthResponse {
        loginCalls += username to password
        totpCodes += totpCode
        requiredTotp?.let { expected ->
            if (totpCode == null) throw ApiError(status = 401, code = "totp_required", message = "Two-factor code required")
            if (totpCode != expected) throw ApiError(status = 401, code = "invalid_totp", message = "Invalid two-factor code")
        }
        return loginResult(username, password)
    }

    override suspend fun passkeyLoginOptions(): String = passkeyOptions()

    override suspend fun passkeyLoginVerify(authenticationResponseJson: String): AuthResponse {
        verifiedAssertions += authenticationResponseJson
        return passkeyVerify(authenticationResponseJson)
    }
}

/** Scripted Credential Manager: records the options it got, then answers or throws. */
private class FakePasskeyPlatform(var result: (String) -> String) : PasskeyPlatform {
    val requests = mutableListOf<String>()
    override suspend fun getPasskey(requestJson: String): String {
        requests += requestJson
        return result(requestJson)
    }
}

class PairingViewModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val client = FakePairingClient()
    private val credentialStore = InMemoryCredentialStore()

    @Before
    fun setUp() {
        kotlinx.coroutines.Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        kotlinx.coroutines.Dispatchers.resetMain()
    }

    private fun TestScope.newViewModel(): Pair<PairingViewModel, HubRegistry> {
        val registry = HubRegistry(InMemoryHubRegistryStorage())
        val viewModel = PairingViewModel(
            clientFactory = { client },
            credentialStore = credentialStore,
            registry = registry,
            ioDispatcher = dispatcher,
            nowMs = { 1_000L },
        )
        return viewModel to registry
    }

    @Test
    fun `successful sign-in stores the refresh token, never the password, and activates the hub`() = runTest(dispatcher) {
        val (viewModel, registry) = newViewModel()

        viewModel.signIn("https://localhost:3006/", " admin ", "correct-horse-battery")
        advanceUntilIdle()

        assertEquals(PairingUiState.Success(HUB), viewModel.state.value)
        assertEquals(listOf("admin" to "correct-horse-battery"), client.loginCalls)
        val stored = credentialStore.get(HUB)
        assertEquals("refresh-1", stored?.refreshToken)
        assertEquals("admin", stored?.username)
        assertEquals("jwt-1", stored?.jwt)
        assertTrue(stored.toString().contains("correct-horse-battery").not())
        assertEquals(HUB, registry.state.value.activeHubUrl)
    }

    @Test
    fun `invalid url and empty credentials fail before any network call`() = runTest(dispatcher) {
        val (viewModel, _) = newViewModel()

        viewModel.signIn("not a url", "admin", "pw")
        assertEquals(PairingUiState.Error(PairingError.InvalidUrl), viewModel.state.value)

        viewModel.signIn(HUB, " ", "pw")
        assertEquals(PairingUiState.Error(PairingError.MissingCredentials), viewModel.state.value)
        viewModel.signIn(HUB, "admin", "")
        assertEquals(PairingUiState.Error(PairingError.MissingCredentials), viewModel.state.value)
        assertEquals(0, client.healthCalls)
    }

    @Test
    fun `hub answers map to semantic errors`() = runTest(dispatcher) {
        val (viewModel, _) = newViewModel()
        val cases = listOf(
            ApiError(status = 401, code = null, message = "Invalid username or password") to PairingError.InvalidCredentials,
            ApiError(status = 429, code = "rate_limited", message = "Too many") to PairingError.RateLimited,
            ApiError(status = 503, code = "setup_required", message = "Run hapi setup") to PairingError.SetupRequired,
            ApiError(status = 500, code = null, message = "boom") to PairingError.AuthFailed(500),
        )
        for ((error, expected) in cases) {
            client.loginResult = { _, _ -> throw error }
            viewModel.signIn(HUB, "admin", "pw")
            advanceUntilIdle()
            assertEquals(PairingUiState.Error(expected), viewModel.state.value)
            viewModel.dismissError()
        }
        assertNull(credentialStore.get(HUB))
    }

    @Test
    fun `unreachable hub and protocol mismatch stop before login`() = runTest(dispatcher) {
        val (viewModel, _) = newViewModel()

        client.healthResult = { throw IOException("offline") }
        viewModel.signIn(HUB, "admin", "pw")
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.Unreachable(HUB)), viewModel.state.value)

        client.healthResult = { HubHealthResponse(status = "ok", protocolVersion = SUPPORTED_PROTOCOL_VERSION + 1) }
        viewModel.signIn(HUB, "admin", "pw")
        advanceUntilIdle()
        val state = assertIs<PairingUiState.Error>(viewModel.state.value)
        assertIs<PairingError.ProtocolMismatch>(state.error)
        assertTrue(client.loginCalls.isEmpty())
    }

    @Test
    fun `TOTP on - asks for the code, retries with it, and keeps the code step after a wrong one`() = runTest(dispatcher) {
        val (viewModel, registry) = newViewModel()
        client.requiredTotp = "123456"

        viewModel.signIn(HUB, "admin", "correct-horse-battery")
        advanceUntilIdle()
        assertEquals(PairingUiState.TotpRequired(), viewModel.state.value)
        assertNull(credentialStore.get(HUB))

        viewModel.signIn(HUB, "admin", "correct-horse-battery", " 000000 ")
        advanceUntilIdle()
        assertEquals(PairingUiState.TotpRequired(invalidCode = true), viewModel.state.value)

        viewModel.signIn(HUB, "admin", "correct-horse-battery", "123456")
        advanceUntilIdle()
        assertEquals(PairingUiState.Success(HUB), viewModel.state.value)
        assertEquals(listOf(null, "000000", "123456"), client.totpCodes)
        assertEquals("refresh-1", credentialStore.get(HUB)?.refreshToken)
        assertEquals(HUB, registry.state.value.activeHubUrl)
    }

    @Test
    fun `cancelling the code step goes back to the password form`() = runTest(dispatcher) {
        val (viewModel, _) = newViewModel()
        client.requiredTotp = "123456"
        viewModel.signIn(HUB, "admin", "pw")
        advanceUntilIdle()
        viewModel.cancelTotp()
        assertEquals(PairingUiState.Idle, viewModel.state.value)
    }

    @Test
    fun `passkey sign-in hands the hub options to Credential Manager and stores the result`() = runTest(dispatcher) {
        val (viewModel, registry) = newViewModel()
        val platform = FakePasskeyPlatform { """{"id":"cred","type":"public-key"}""" }

        viewModel.signInWithPasskey("$HUB/", " admin ", platform)
        advanceUntilIdle()

        assertEquals(PairingUiState.Success(HUB), viewModel.state.value)
        assertEquals(listOf("""{"challenge":"c1","rpId":"hub.example"}"""), platform.requests)
        assertEquals(listOf("""{"id":"cred","type":"public-key"}"""), client.verifiedAssertions)
        assertEquals("refresh-pk", credentialStore.get(HUB)?.refreshToken)
        assertEquals("admin", credentialStore.get(HUB)?.username)
        assertTrue(client.loginCalls.isEmpty())
        assertEquals(HUB, registry.state.value.activeHubUrl)
    }

    @Test
    fun `passkey failures map to errors, a dismissed sheet is silent`() = runTest(dispatcher) {
        val (viewModel, _) = newViewModel()

        viewModel.signInWithPasskey(HUB, "", FakePasskeyPlatform { throw PasskeyCeremonyException.Cancelled() })
        advanceUntilIdle()
        assertEquals(PairingUiState.Idle, viewModel.state.value)

        viewModel.signInWithPasskey(HUB, "", FakePasskeyPlatform { throw PasskeyCeremonyException.NoCredential() })
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.NoPasskey), viewModel.state.value)
        viewModel.dismissError()

        client.passkeyOptions = { throw ApiError(status = 400, code = "passkey_unavailable", message = "needs a domain") }
        viewModel.signInWithPasskey(HUB, "", FakePasskeyPlatform { "{}" })
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.PasskeyUnavailable), viewModel.state.value)
        viewModel.dismissError()

        client.passkeyOptions = { "{}" }
        client.passkeyVerify = { throw ApiError(status = 401, code = "passkey_invalid", message = "nope") }
        viewModel.signInWithPasskey(HUB, "", FakePasskeyPlatform { "{}" })
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.PasskeyFailed("passkey_invalid")), viewModel.state.value)
        assertNull(credentialStore.get(HUB))
    }
}
