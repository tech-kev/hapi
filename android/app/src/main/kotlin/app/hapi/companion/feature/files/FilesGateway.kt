package app.hapi.companion.feature.files

import app.hapi.data.api.HapiApi
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse
import app.hapi.protocol.wire.WorkspaceWriteResponse

/**
 * The git/files REST surface the files feature consumes — a seam over
 * [HapiApi] so [FilesViewModel]/[FileViewerViewModel] tests run against fakes
 * (same pattern as `NewSessionGateway`). All six endpoints are RPC-wrapped:
 * check `success` on the body; transport failures throw.
 */
interface FilesGateway {
    suspend fun gitStatus(sessionId: String): GitCommandResponse
    suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse
    suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?): GitCommandResponse
    suspend fun readFile(sessionId: String, path: String): FileReadResponse

    /**
     * [readFile] with a byte cap (hub: at most 10 MiB); the CLI refuses
     * larger files. Used for markdown images. Fakes default to [readFile].
     */
    suspend fun readFileBounded(sessionId: String, path: String, maxBytes: Long): FileReadResponse =
        readFile(sessionId, path)
    suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse

    /** [path] is relative to the session root; null lists the root itself. */
    suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse

    // SOF-64 workspace writes (files panel upload/delete). Defaults keep
    // read-only fakes compiling; production overrides all three.

    /** One raw upload chunk into [dir] (`""` = root); `code: 'exists'` on a name clash without [overwrite]. */
    suspend fun uploadChunk(
        sessionId: String,
        dir: String,
        name: String,
        uploadId: String,
        offset: Long,
        final: Boolean,
        overwrite: Boolean,
        chunk: ByteArray,
    ): WorkspaceWriteResponse = throw UnsupportedOperationException("upload not supported")

    /** Drop the hidden staging file of an unfinished upload (best effort). */
    suspend fun abortUpload(sessionId: String, dir: String, name: String, uploadId: String): WorkspaceWriteResponse =
        WorkspaceWriteResponse(success = false)

    /** Delete one regular file (never a folder). */
    suspend fun deleteFile(sessionId: String, path: String): WorkspaceWriteResponse =
        throw UnsupportedOperationException("delete not supported")
}

class ApiFilesGateway(private val api: HapiApi) : FilesGateway {
    override suspend fun gitStatus(sessionId: String): GitCommandResponse =
        api.getGitStatus(sessionId)

    override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse =
        api.getGitDiffNumstat(sessionId, staged)

    override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?): GitCommandResponse =
        api.getGitDiffFile(sessionId, path, staged)

    override suspend fun readFile(sessionId: String, path: String): FileReadResponse =
        api.readSessionFile(sessionId, path)

    override suspend fun readFileBounded(sessionId: String, path: String, maxBytes: Long): FileReadResponse =
        api.readSessionFile(sessionId, path, maxBytes)

    override suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse =
        api.searchSessionFiles(sessionId, query, limit)

    override suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse =
        api.listSessionDirectory(sessionId, path)

    override suspend fun uploadChunk(
        sessionId: String,
        dir: String,
        name: String,
        uploadId: String,
        offset: Long,
        final: Boolean,
        overwrite: Boolean,
        chunk: ByteArray,
    ): WorkspaceWriteResponse = api.uploadWorkspaceChunk(sessionId, dir, name, uploadId, offset, final, overwrite, chunk)

    override suspend fun abortUpload(sessionId: String, dir: String, name: String, uploadId: String): WorkspaceWriteResponse =
        api.abortWorkspaceUpload(sessionId, dir, name, uploadId)

    override suspend fun deleteFile(sessionId: String, path: String): WorkspaceWriteResponse =
        api.deleteWorkspaceFile(sessionId, path)
}
