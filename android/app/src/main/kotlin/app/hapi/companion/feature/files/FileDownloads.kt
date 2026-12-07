package app.hapi.companion.feature.files

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import app.hapi.companion.R
import java.io.IOException
import java.util.Base64
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Outcome of reading one workspace file for a download (SOF-107, upstream #2129). */
sealed interface FileDownloadResult {
    class Ready(val bytes: ByteArray) : FileDownloadResult
    data class Failed(val message: String?) : FileDownloadResult
    data object TooLarge : FileDownloadResult
}

/**
 * Workspace file download, the Android take on web `downloadBase64File`
 * (`lib/file-download.ts`): the bytes come from the session file API
 * (`GET /api/sessions/:id/file`, base64), the destination from the Storage
 * Access Framework (`ACTION_CREATE_DOCUMENT`, no storage permission).
 */
object FileDownloads {

    /** Web default when no mime is known. */
    const val FALLBACK_MIME = "application/octet-stream"

    /**
     * App-side cap. The file travels base64-encoded through the hub's
     * Socket.IO RPC (48 MiB buffer, so ~36 MiB raw at most) and is held in
     * memory twice while decoding; larger files fail anyway.
     */
    const val MAX_DOWNLOAD_BYTES: Long = 32L * 1024 * 1024

    /** Web viewer parity (`file.tsx`): images keep their mime, everything else is octet-stream. */
    fun downloadMimeType(path: String): String =
        FileViewerViewModel.imageMimeType(path) ?: FALLBACK_MIME

    /** Suggested document name: the last path segment. */
    fun suggestedName(path: String): String =
        path.trimEnd('/').substringAfterLast('/').ifEmpty { "download" }

    fun exceedsLimit(size: Long?): Boolean = size != null && size > MAX_DOWNLOAD_BYTES

    /** Reads and decodes [path]; transport errors become [FileDownloadResult.Failed]. */
    suspend fun fetch(gateway: FilesGateway, sessionId: String, path: String): FileDownloadResult {
        val response = try {
            gateway.readFile(sessionId, path)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return FileDownloadResult.Failed(e.message)
        }
        if (!response.success) return FileDownloadResult.Failed(response.error)
        if (exceedsLimit(response.size)) return FileDownloadResult.TooLarge
        val content = response.content.orEmpty()
        val bytes = try {
            Base64.getMimeDecoder().decode(content)
        } catch (_: IllegalArgumentException) {
            return FileDownloadResult.Failed(null)
        }
        if (bytes.size > MAX_DOWNLOAD_BYTES) return FileDownloadResult.TooLarge
        return FileDownloadResult.Ready(bytes)
    }

    /** Writes [bytes] to the SAF document [uri]; false on any write failure. */
    suspend fun writeTo(context: Context, uri: Uri, bytes: ByteArray): Boolean = try {
        withContext(Dispatchers.IO) {
            context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) } != null
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: IOException) {
        false
    } catch (_: SecurityException) {
        false
    } catch (_: IllegalArgumentException) {
        false
    }

    /** Removes the empty document the picker created when the download fails (best effort). */
    fun discard(context: Context, uri: Uri) {
        runCatching { DocumentsContract.deleteDocument(context.contentResolver, uri) }
    }
}

/**
 * `ACTION_CREATE_DOCUMENT` whose input is (mime type, suggested name): the
 * stock `CreateDocument` contract fixes the mime at registration.
 */
class CreateDocumentNamed : ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: Context, input: Pair<String, String>): Intent =
        Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setTypeAndNormalize(input.first)
            .putExtra(Intent.EXTRA_TITLE, input.second)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
        intent.takeIf { resultCode == Activity.RESULT_OK }?.data
}

/** One download surface's handle: [start] asks for a destination, then fetches and writes. */
@Stable
class FileDownloadHandle internal constructor(
    private val onStart: (path: String, knownSize: Long?) -> Unit,
    private val busyPathState: () -> String?,
) {
    /** Path currently being fetched/written, or null. One download at a time per surface. */
    val busyPath: String? get() = busyPathState()

    fun start(path: String, knownSize: Long? = null) = onStart(path, knownSize)
}

/**
 * Picker first, then fetch: the destination is chosen while nothing is held
 * in memory, and the pending path is saveable, so a process death while the
 * picker is open still finishes the download when the result comes back. A
 * failed fetch or write deletes the empty document again.
 */
@Composable
internal fun rememberFileDownload(
    fetch: suspend (path: String) -> FileDownloadResult,
    snackbar: SnackbarHostState,
): FileDownloadHandle {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val latestFetch by rememberUpdatedState(fetch)
    var pendingPath by rememberSaveable { mutableStateOf<String?>(null) }
    var busyPath by remember { mutableStateOf<String?>(null) }

    fun notify(text: String) {
        scope.launch { snackbar.showSnackbar(text) }
    }

    fun failed(detail: String?) = notify(
        context.getString(
            R.string.files_download_failed,
            detail?.takeIf { it.isNotBlank() } ?: context.getString(R.string.files_download_failed_default),
        ),
    )

    fun tooLarge() = notify(
        context.getString(R.string.files_download_too_large, formatFileSize(FileDownloads.MAX_DOWNLOAD_BYTES)),
    )

    val picker = rememberLauncherForActivityResult(CreateDocumentNamed()) { uri ->
        val path = pendingPath
        pendingPath = null
        if (uri == null || path == null) return@rememberLauncherForActivityResult
        busyPath = path
        scope.launch {
            var saved = false
            try {
                when (val result = latestFetch(path)) {
                    is FileDownloadResult.Ready -> {
                        saved = FileDownloads.writeTo(context, uri, result.bytes)
                        if (saved) {
                            notify(context.getString(R.string.files_download_saved, FileDownloads.suggestedName(path)))
                        } else {
                            failed(null)
                        }
                    }
                    is FileDownloadResult.Failed -> failed(result.message)
                    FileDownloadResult.TooLarge -> tooLarge()
                }
            } finally {
                if (!saved) FileDownloads.discard(context, uri)
                busyPath = null
            }
        }
    }

    return remember(picker) {
        FileDownloadHandle(
            onStart = { path, knownSize ->
                when {
                    busyPath != null || pendingPath != null -> Unit
                    FileDownloads.exceedsLimit(knownSize) -> tooLarge()
                    else -> {
                        pendingPath = path
                        try {
                            picker.launch(FileDownloads.downloadMimeType(path) to FileDownloads.suggestedName(path))
                        } catch (_: ActivityNotFoundException) {
                            pendingPath = null
                            failed(null)
                        }
                    }
                }
            },
            busyPathState = { busyPath },
        )
    }
}
