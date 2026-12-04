// Dispatchers.setMain + advanceUntilIdle are still experimental in coroutines-test.
@file:OptIn(ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.pairing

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

    val loginCalls = mutableListOf<Pair<String, String>>()
    var healthCalls = 0

    override suspend fun health(): HubHealthResponse {
        healthCalls++
        return healthResult()
    }

    override suspend fun login(username: String, password: String): AuthResponse {
        loginCalls += username to password
        return loginResult(username, password)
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
}
