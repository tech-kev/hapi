package app.hapi.data.api

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.fakeJwt
import app.hapi.protocol.wire.ForceStopOutcome
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

/** SOF-60: abort errors and `force-stop` against MockWebServer. */
class StopApiTest {

    private lateinit var server: MockWebServer
    private lateinit var session: HubSession

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        val store = InMemoryCredentialStore()
        store.set(
            HubCredentials(
                hubUrl = server.url("/").toString().removeSuffix("/"),
                refreshToken = "token",
                jwt = fakeJwt(expSeconds = 4_000_000_000),
            )
        )
        session = HubSession(server.url("/"), store)
    }

    @AfterTest
    fun tearDown() {
        session.close()
        server.shutdown()
    }

    private fun json(body: String, code: Int = 200) = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    @Test
    fun `force-stop posts kill and decodes the outcome`() {
        server.enqueue(json("""{"ok":true,"outcome":"killed"}"""))

        val response = runBlocking { session.api.forceStopSession("s 1", kill = true) }

        assertEquals(ForceStopOutcome.KILLED, response.outcome)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/s%201/force-stop", request.path)
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("true", body.getValue("kill").jsonPrimitive.content)
    }

    @Test
    fun `force-stop always sends kill, also when false`() {
        server.enqueue(json("""{"ok":true,"outcome":"detached"}"""))

        val response = runBlocking { session.api.forceStopSession("s1", kill = false) }

        assertEquals(ForceStopOutcome.DETACHED, response.outcome)
        val body = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("false", body.getValue("kill").jsonPrimitive.content)
    }

    @Test
    fun `abort 503 codes surface as ApiError codes`() {
        server.enqueue(json("""{"error":"Agent did not answer","code":"engine_unresponsive"}""", code = 503))
        server.enqueue(json("""{"error":"No CLI","code":"rpc_target_missing"}""", code = 503))

        val unresponsive = assertFailsWith<ApiError> { runBlocking { session.api.abortSession("s1") } }
        assertEquals(503, unresponsive.status)
        assertEquals("engine_unresponsive", unresponsive.code)
        val missing = assertFailsWith<ApiError> { runBlocking { session.api.abortSession("s1") } }
        assertEquals("rpc_target_missing", missing.code)
    }
}
