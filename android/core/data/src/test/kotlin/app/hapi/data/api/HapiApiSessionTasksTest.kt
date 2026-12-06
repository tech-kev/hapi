package app.hapi.data.api

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.fakeJwt
import app.hapi.protocol.wire.CreateSessionTaskRequest
import app.hapi.protocol.wire.OptionalField
import app.hapi.protocol.wire.ScheduledStopTrigger
import app.hapi.protocol.wire.UpdateSessionTaskRequest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

/** SOF-107: the session task and scheduled-stop routes of [HapiApi] against MockWebServer. */
class HapiApiSessionTasksTest {

    private lateinit var server: MockWebServer
    private lateinit var session: HubSession
    private val jwt = fakeJwt(expSeconds = 4_000_000_000)

    private val taskJson = """{"id":"t/1","sessionId":"s1","kind":"repeat","paused":false,"items":[{"text":"ping"}],
        "intervalMs":3600000,"maxRuns":null,"runCount":0,"totalRuns":null,"nextRunAt":5,"pending":false,
        "startAt":5,"lastRunAt":null,"heldUntil":null,"lastError":null,"createdAt":1,"updatedAt":1}"""

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        val hubUrl = server.url("/").toString().removeSuffix("/")
        val store = InMemoryCredentialStore()
        store.set(HubCredentials(hubUrl = hubUrl, refreshToken = "token", jwt = jwt))
        session = HubSession(server.url("/"), store)
    }

    @AfterTest
    fun tearDown() {
        session.close()
        server.shutdown()
    }

    private fun ok(body: String, code: Int = 200) = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    @Test
    fun `lists tasks`() = runBlocking {
        server.enqueue(ok("""{"tasks":[$taskJson]}"""))
        val tasks = session.api.getSessionTasks("s1").tasks
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/sessions/s1/tasks", request.path)
        assertEquals("t/1", tasks.single().id)
    }

    @Test
    fun `creates a repeat task with the strict body`() = runBlocking {
        server.enqueue(ok("""{"task":$taskJson}""", code = 201))
        session.api.createSessionTask("s1", CreateSessionTaskRequest.Repeat("ping", 3_600_000, maxRuns = 2))
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/s1/tasks", request.path)
        assertEquals("""{"kind":"repeat","text":"ping","intervalMs":3600000,"maxRuns":2}""", request.body.readUtf8())
    }

    @Test
    fun `patches, runs and deletes one task with an encoded id`() = runBlocking {
        server.enqueue(ok("""{"task":$taskJson}"""))
        session.api.updateSessionTask("s1", "t/1", UpdateSessionTaskRequest(maxRuns = OptionalField.Present(null)))
        val patch = server.takeRequest()
        assertEquals("PATCH", patch.method)
        assertEquals("/api/sessions/s1/tasks/t%2F1", patch.path)
        assertEquals("""{"maxRuns":null}""", patch.body.readUtf8())

        server.enqueue(ok("""{"task":$taskJson}"""))
        session.api.runSessionTaskNow("s1", "t/1")
        val run = server.takeRequest()
        assertEquals("POST", run.method)
        assertEquals("/api/sessions/s1/tasks/t%2F1/run", run.path)

        server.enqueue(ok("""{"ok":true,"prompt":"unconfirmed"}"""))
        val deleted = session.api.deleteSessionTask("s1", "t/1")
        val delete = server.takeRequest()
        assertEquals("DELETE", delete.method)
        assertEquals("unconfirmed", deleted.prompt)
    }

    @Test
    fun `history passes the limit and errors keep the hub code`() {
        server.enqueue(ok("""{"runs":[]}"""))
        runBlocking { session.api.getSessionTaskHistory("s1", 50) }
        assertEquals("/api/sessions/s1/tasks/history?limit=50", server.takeRequest().path)

        server.enqueue(ok("""{"error":"Too many active tasks","code":"too_many_tasks"}""", code = 409))
        val error = assertFailsWith<ApiError> {
            runBlocking { session.api.createSessionTask("s1", CreateSessionTaskRequest.Queue(listOf("a"), 0)) }
        }
        assertEquals(409, error.status)
        assertEquals("too_many_tasks", error.code)
    }

    @Test
    fun `scheduled stop get, put and delete`() = runBlocking {
        server.enqueue(ok("""{"scheduledStop":null}"""))
        assertNull(session.api.getScheduledStop("s1").scheduledStop)
        assertEquals("/api/sessions/s1/scheduled-stop", server.takeRequest().path)

        server.enqueue(
            ok("""{"scheduledStop":{"sessionId":"s1","trigger":{"type":"quota","window":"5h","mode":"used","percent":90},"createdAt":3}}"""),
        )
        val armed = session.api.setScheduledStop("s1", ScheduledStopTrigger.quota("5h", "used", 90)).scheduledStop
        val put = server.takeRequest()
        assertEquals("PUT", put.method)
        assertEquals("""{"trigger":{"type":"quota","window":"5h","mode":"used","percent":90}}""", put.body.readUtf8())
        assertEquals(90, armed?.trigger?.percent)

        server.enqueue(ok("""{"ok":true,"cancelled":true}"""))
        assertTrue(session.api.cancelScheduledStop("s1").cancelled)
        assertEquals("DELETE", server.takeRequest().method)
    }
}
