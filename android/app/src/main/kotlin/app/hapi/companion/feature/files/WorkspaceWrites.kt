package app.hapi.companion.feature.files

import java.io.InputStream
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One picked file: its display name and a fresh stream per attempt (a replace restarts at 0). */
class UploadSource(val name: String, val size: Long?, val open: () -> InputStream)

/** The running upload, for the progress row. */
data class UploadProgress(val dir: String, val name: String, val sent: Long, val total: Long?) {
    val percent: Int?
        get() = total?.takeIf { it > 0 }?.let { ((sent * 100) / it).toInt().coerceIn(0, 100) }
}

/** A question the files screen must answer before a write continues. */
sealed interface FilesConfirm {
    /** The upload target exists; replace it? */
    data class Replace(val name: String, val dir: String) : FilesConfirm

    /** Delete this file for good? */
    data class Delete(val path: String) : FilesConfirm
}

/** Outcome lines for the snackbar (localized by the screen). */
sealed interface FilesNotice {
    data class UploadDone(val name: String, val dir: String) : FilesNotice
    data class UploadFailed(val name: String, val detail: String) : FilesNotice
    data class Deleted(val path: String) : FilesNotice
    data class DeleteFailed(val detail: String) : FilesNotice
}

/**
 * Files panel writes (SOF-64, web `useWorkspaceFileActions`): chunked upload
 * into a folder of the session workspace (1 MiB chunks, `final` on the last;
 * a name clash asks, then restarts at offset 0 with `overwrite`; a failure
 * after the first chunk aborts the staging file) and deleting single files
 * after a confirm. Uploads and confirms never overlap. [onChanged] gets the
 * touched folder so the screen re-lists it.
 */
class WorkspaceWrites(
    private val sessionId: String,
    private val gateway: FilesGateway,
    private val scope: CoroutineScope,
    private val onChanged: (dir: String) -> Unit,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val chunkBytes: Int = CHUNK_BYTES,
    private val uploadIds: () -> String = { UUID.randomUUID().toString().replace("-", "") },
) {
    private val mutableProgress = MutableStateFlow<UploadProgress?>(null)
    val progress: StateFlow<UploadProgress?> = mutableProgress.asStateFlow()

    private val mutableConfirm = MutableStateFlow<FilesConfirm?>(null)
    val confirm: StateFlow<FilesConfirm?> = mutableConfirm.asStateFlow()

    private val mutableNotices = MutableSharedFlow<FilesNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<FilesNotice> = mutableNotices.asSharedFlow()

    private val busy = AtomicBoolean(false)
    private var replaceAnswer: CompletableDeferred<Boolean>? = null

    /** Upload [files] into [dir] (`""` = workspace root), one after another. */
    fun upload(dir: String, files: List<UploadSource>) {
        if (files.isEmpty() || !busy.compareAndSet(false, true)) return
        scope.launch {
            try {
                for (file in files) uploadWithReplace(dir, file)
            } finally {
                mutableProgress.value = null
                busy.set(false)
            }
        }
    }

    private suspend fun uploadWithReplace(dir: String, file: UploadSource) {
        try {
            var outcome = uploadOne(dir, file, overwrite = false)
            if (outcome == Outcome.Exists) {
                if (!askToReplace(file.name, dir)) return
                outcome = uploadOne(dir, file, overwrite = true)
            }
            if (outcome == Outcome.Ok) {
                onChanged(dir)
                mutableNotices.tryEmit(FilesNotice.UploadDone(file.name, dir))
            } else {
                mutableNotices.tryEmit(FilesNotice.UploadFailed(file.name, ""))
            }
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: Exception) {
            mutableNotices.tryEmit(FilesNotice.UploadFailed(file.name, error.message.orEmpty()))
        }
    }

    private enum class Outcome { Ok, Exists }

    private suspend fun uploadOne(dir: String, file: UploadSource, overwrite: Boolean): Outcome {
        val uploadId = uploadIds()
        var offset = 0L
        mutableProgress.value = UploadProgress(dir, file.name, 0, file.size)
        try {
            withContext(ioDispatcher) { file.open() }.use { input ->
                val buffer = ByteArray(chunkBytes)
                while (true) {
                    val read = withContext(ioDispatcher) { readChunk(input, buffer) }
                    // A short read is the end; an exact multiple sends one empty final chunk.
                    val final = read < chunkBytes
                    val response = gateway.uploadChunk(
                        sessionId, dir, file.name, uploadId, offset, final, overwrite,
                        if (read == chunkBytes) buffer.copyOf() else buffer.copyOf(read),
                    )
                    if (!response.success) {
                        if (response.code == "exists") return Outcome.Exists
                        throw IllegalStateException(response.error ?: response.code ?: "upload failed")
                    }
                    offset += read
                    mutableProgress.value = UploadProgress(dir, file.name, offset, file.size)
                    if (final) return Outcome.Ok
                }
            }
        } catch (error: Throwable) {
            if (offset > 0) {
                withContext(NonCancellable) {
                    runCatching { gateway.abortUpload(sessionId, dir, file.name, uploadId) }
                }
            }
            throw error
        }
        @Suppress("UNREACHABLE_CODE")
        return Outcome.Ok
    }

    private suspend fun askToReplace(name: String, dir: String): Boolean {
        val answer = CompletableDeferred<Boolean>()
        replaceAnswer = answer
        mutableConfirm.value = FilesConfirm.Replace(name, dir)
        return try {
            answer.await()
        } finally {
            replaceAnswer = null
            if (mutableConfirm.value is FilesConfirm.Replace) mutableConfirm.value = null
        }
    }

    /** Ask before deleting [path] (files only; ignored while an upload or a question runs). */
    fun requestDelete(path: String) {
        if (busy.get() || mutableConfirm.value != null) return
        mutableConfirm.value = FilesConfirm.Delete(path)
    }

    /** The screen's answer to [confirm]. */
    fun answer(accepted: Boolean) {
        when (val pending = mutableConfirm.value) {
            is FilesConfirm.Replace -> replaceAnswer?.complete(accepted)
            is FilesConfirm.Delete -> {
                mutableConfirm.value = null
                if (accepted) delete(pending.path)
            }
            null -> Unit
        }
    }

    private fun delete(path: String) {
        if (!busy.compareAndSet(false, true)) return
        scope.launch {
            try {
                val response = gateway.deleteFile(sessionId, path)
                if (response.success) {
                    onChanged(path.substringBeforeLast('/', missingDelimiterValue = ""))
                    mutableNotices.tryEmit(FilesNotice.Deleted(path))
                } else {
                    mutableNotices.tryEmit(FilesNotice.DeleteFailed(response.error ?: response.code.orEmpty()))
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                mutableNotices.tryEmit(FilesNotice.DeleteFailed(error.message.orEmpty()))
            } finally {
                busy.set(false)
            }
        }
    }

    companion object {
        /** Web `WORKSPACE_UPLOAD_CHUNK_BYTES`: 1 MiB keeps progress moving. */
        const val CHUNK_BYTES = 1024 * 1024

        /** Fill [buffer] as far as the stream allows; the count read (0 at the end). */
        internal fun readChunk(input: InputStream, buffer: ByteArray): Int {
            var total = 0
            while (total < buffer.size) {
                val read = input.read(buffer, total, buffer.size - total)
                if (read < 0) break
                total += read
            }
            return total
        }
    }
}
