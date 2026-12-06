@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.files

import app.hapi.protocol.wire.WorkspaceWriteResponse
import java.io.ByteArrayInputStream
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest

/** SOF-64 files panel writes (web `useWorkspaceFileActions`). */
class WorkspaceWritesTest {

    private data class Chunk(val offset: Long, val final: Boolean, val overwrite: Boolean, val size: Int, val uploadId: String)

    private class WriteGateway : FilesGateway by FakeFilesGateway() {
        val chunks = mutableListOf<Chunk>()
        val aborts = mutableListOf<String>()
        val deletes = mutableListOf<String>()
        val answers = ArrayDeque<WorkspaceWriteResponse>()
        var deleteAnswer = WorkspaceWriteResponse(success = true)

        override suspend fun uploadChunk(
            sessionId: String,
            dir: String,
            name: String,
            uploadId: String,
            offset: Long,
            final: Boolean,
            overwrite: Boolean,
            chunk: ByteArray,
        ): WorkspaceWriteResponse {
            chunks += Chunk(offset, final, overwrite, chunk.size, uploadId)
            return answers.removeFirstOrNull() ?: WorkspaceWriteResponse(success = true)
        }

        override suspend fun abortUpload(sessionId: String, dir: String, name: String, uploadId: String): WorkspaceWriteResponse {
            aborts += "$dir/$name"
            return WorkspaceWriteResponse(success = true)
        }

        override suspend fun deleteFile(sessionId: String, path: String): WorkspaceWriteResponse {
            deletes += path
            return deleteAnswer
        }
    }

    private class Harness(val gateway: WriteGateway, val writes: WorkspaceWrites, val changed: MutableList<String>, val notices: MutableList<FilesNotice>)

    private fun TestScope.harness(chunkBytes: Int = 4): Harness {
        val gateway = WriteGateway()
        val changed = mutableListOf<String>()
        val notices = mutableListOf<FilesNotice>()
        var ids = 0
        val dispatcher = StandardTestDispatcher(testScheduler)
        val writes = WorkspaceWrites(
            sessionId = "s1",
            gateway = gateway,
            scope = CoroutineScope(SupervisorJob() + dispatcher),
            onChanged = { changed += it },
            ioDispatcher = dispatcher,
            chunkBytes = chunkBytes,
            uploadIds = { "upload${++ids}" },
        )
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { writes.notices.toList(notices) }
        return Harness(gateway, writes, changed, notices)
    }

    private fun source(name: String, bytes: Int) =
        UploadSource(name, bytes.toLong()) { ByteArrayInputStream(ByteArray(bytes) { it.toByte() }) }

    @Test
    fun `uploads in chunks and marks the last one final`() = runTest {
        val h = harness()
        h.writes.upload("src", listOf(source("a.txt", 10)))
        advanceUntilIdle()
        assertEquals(listOf(0L to 4, 4L to 4, 8L to 2), h.gateway.chunks.map { it.offset to it.size })
        assertEquals(listOf(false, false, true), h.gateway.chunks.map { it.final })
        assertEquals(setOf("upload1"), h.gateway.chunks.map { it.uploadId }.toSet())
        assertEquals(listOf("src"), h.changed)
        assertEquals(listOf<FilesNotice>(FilesNotice.UploadDone("a.txt", "src")), h.notices)
        assertNull(h.writes.progress.value)
    }

    @Test
    fun `an exact multiple ends with an empty final chunk`() = runTest {
        val h = harness()
        h.writes.upload("", listOf(source("b.bin", 8)))
        advanceUntilIdle()
        assertEquals(listOf(4, 4, 0), h.gateway.chunks.map { it.size })
        assertTrue(h.gateway.chunks.last().final)
    }

    @Test
    fun `a name clash asks and restarts at offset 0 with overwrite`() = runTest {
        val h = harness()
        h.gateway.answers += WorkspaceWriteResponse(success = false, code = "exists")
        h.writes.upload("", listOf(source("c.txt", 3)))
        advanceUntilIdle()
        assertEquals(FilesConfirm.Replace("c.txt", ""), h.writes.confirm.value)

        h.writes.answer(true)
        advanceUntilIdle()
        assertNull(h.writes.confirm.value)
        assertEquals(listOf(false, true), h.gateway.chunks.map { it.overwrite })
        assertEquals(listOf(0L, 0L), h.gateway.chunks.map { it.offset })
        assertEquals("upload2", h.gateway.chunks.last().uploadId)
        assertEquals(listOf<FilesNotice>(FilesNotice.UploadDone("c.txt", "")), h.notices)
    }

    @Test
    fun `declining the replace skips the file`() = runTest {
        val h = harness()
        h.gateway.answers += WorkspaceWriteResponse(success = false, code = "exists")
        h.writes.upload("", listOf(source("c.txt", 3)))
        advanceUntilIdle()
        h.writes.answer(false)
        advanceUntilIdle()
        assertEquals(1, h.gateway.chunks.size)
        assertTrue(h.notices.isEmpty())
        assertTrue(h.changed.isEmpty())
    }

    @Test
    fun `a failure after the first chunk aborts the staging file`() = runTest {
        val h = harness()
        h.gateway.answers += WorkspaceWriteResponse(success = true)
        h.gateway.answers += WorkspaceWriteResponse(success = false, error = "disk full")
        h.writes.upload("dir", listOf(source("d.txt", 10)))
        advanceUntilIdle()
        assertEquals(listOf("dir/d.txt"), h.gateway.aborts)
        assertEquals(listOf<FilesNotice>(FilesNotice.UploadFailed("d.txt", "disk full")), h.notices)
    }

    @Test
    fun `an unreadable pick reports and does not abort`() = runTest {
        val h = harness()
        h.writes.upload("", listOf(UploadSource("e.txt", null) { throw IOException("gone") }))
        advanceUntilIdle()
        assertTrue(h.gateway.chunks.isEmpty())
        assertTrue(h.gateway.aborts.isEmpty())
        assertEquals(listOf<FilesNotice>(FilesNotice.UploadFailed("e.txt", "gone")), h.notices)
    }

    @Test
    fun `delete asks first and re-lists the parent folder`() = runTest {
        val h = harness()
        h.writes.requestDelete("src/a.txt")
        assertEquals(FilesConfirm.Delete("src/a.txt"), h.writes.confirm.value)
        h.writes.answer(true)
        advanceUntilIdle()
        assertEquals(listOf("src/a.txt"), h.gateway.deletes)
        assertEquals(listOf("src"), h.changed)
        assertEquals(listOf<FilesNotice>(FilesNotice.Deleted("src/a.txt")), h.notices)
    }

    @Test
    fun `a cancelled or refused delete changes nothing`() = runTest {
        val h = harness()
        h.writes.requestDelete("a.txt")
        h.writes.answer(false)
        advanceUntilIdle()
        assertTrue(h.gateway.deletes.isEmpty())

        h.gateway.deleteAnswer = WorkspaceWriteResponse(success = false, error = "not a regular file", code = "not_regular")
        h.writes.requestDelete("a.txt")
        h.writes.answer(true)
        advanceUntilIdle()
        assertTrue(h.changed.isEmpty())
        assertIs<FilesNotice.DeleteFailed>(h.notices.single())
    }
}
