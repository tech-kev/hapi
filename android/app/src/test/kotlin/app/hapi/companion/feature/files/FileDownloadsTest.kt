package app.hapi.companion.feature.files

import app.hapi.protocol.wire.FileReadResponse
import java.io.IOException
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

/** SOF-107: workspace file download (upstream #2129, web `downloadBase64File`). */
class FileDownloadsTest {

    private fun base64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)

    @Test fun `ready download carries the decoded bytes`() = runTest {
        val bytes = byteArrayOf(0, 1, 2, -1, 10)
        val gateway = FakeFilesGateway().apply {
            readFileResult = FileReadResponse(success = true, content = base64(bytes), size = 5)
        }
        val result = FileDownloads.fetch(gateway, "s1", "out/data.bin")
        assertIs<FileDownloadResult.Ready>(result)
        assertContentEquals(bytes, result.bytes)
    }

    @Test fun `empty files download as empty documents`() = runTest {
        val gateway = FakeFilesGateway().apply { readFileResult = FileReadResponse(success = true, content = "", size = 0) }
        val result = FileDownloads.fetch(gateway, "s1", "empty.txt")
        assertIs<FileDownloadResult.Ready>(result)
        assertEquals(0, result.bytes.size)
    }

    @Test fun `hub errors and transport failures surface their message`() = runTest {
        val refused = FakeFilesGateway().apply { readFileResult = FileReadResponse(success = false, error = "Access denied") }
        assertEquals(FileDownloadResult.Failed("Access denied"), FileDownloads.fetch(refused, "s1", "../x"))

        val offline = object : FilesGateway by FakeFilesGateway() {
            override suspend fun readFile(sessionId: String, path: String): FileReadResponse = throw IOException("offline")
        }
        assertEquals(FileDownloadResult.Failed("offline"), FileDownloads.fetch(offline, "s1", "a.txt"))
    }

    @Test fun `broken base64 fails instead of writing garbage`() = runTest {
        val gateway = FakeFilesGateway().apply { readFileResult = FileReadResponse(success = true, content = "!!!not base64") }
        assertIs<FileDownloadResult.Failed>(FileDownloads.fetch(gateway, "s1", "a.bin"))
    }

    @Test fun `files over the cap are refused`() = runTest {
        val gateway = FakeFilesGateway().apply {
            readFileResult = FileReadResponse(success = true, content = base64(byteArrayOf(1)), size = FileDownloads.MAX_DOWNLOAD_BYTES + 1)
        }
        assertEquals(FileDownloadResult.TooLarge, FileDownloads.fetch(gateway, "s1", "huge.iso"))
        assertTrue(FileDownloads.exceedsLimit(FileDownloads.MAX_DOWNLOAD_BYTES + 1))
        assertFalse(FileDownloads.exceedsLimit(FileDownloads.MAX_DOWNLOAD_BYTES))
        assertFalse(FileDownloads.exceedsLimit(null))
    }

    @Test fun `mime and suggested name follow the web viewer`() {
        assertEquals("image/png", FileDownloads.downloadMimeType("docs/Chart.PNG"))
        assertEquals("application/octet-stream", FileDownloads.downloadMimeType("src/main.kt"))
        assertEquals("application/octet-stream", FileDownloads.downloadMimeType("Makefile"))
        assertEquals("main.kt", FileDownloads.suggestedName("src/app/main.kt"))
        assertEquals("README", FileDownloads.suggestedName("README"))
    }
}
