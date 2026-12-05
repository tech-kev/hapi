import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { WorkspaceDeletePathResponse, WorkspaceWriteFileResponse } from '@hapi/protocol/apiTypes'
import { resolveMaxUploadBytes, UPLOAD_CHUNK_MAX_BYTES } from '@hapi/protocol/apiTypes'
import { rpcError } from './rpcResponses'

/**
 * Upload into / delete from the session workspace (files panel, SOF-64).
 *
 * Path rules (stricter than the read-only handlers):
 * - The workspace is the session cwd, canonicalised and inside the runner's
 *   workspace roots; the filesystem root is never a workspace.
 * - Paths are workspace-relative, `/`-separated plain segments: no absolute
 *   paths, no empty, `.` or `..` segments, no NUL or backslash.
 * - Every component below the workspace is checked with lstat: a symlink
 *   anywhere (folders or the target itself) is refused, never followed.
 * - Delete removes regular files only, never folders or symlinks.
 * - Uploads never replace an existing file unless `overwrite` is set (the web
 *   asks first), and never replace a folder, symlink or special file.
 *
 * Threat model: these checks stop crafted requests. They do not win a race
 * against another process running as the same OS user that rewrites the
 * folder between check and rename/link/unlink; such a process (e.g. the
 * session's own agent) can already write anything the runner can.
 */

export type WorkspaceWritePathPolicy = {
    resolveForCheck: (path: string) => Promise<string>
    isWithinSpawnRoots: (path: string) => boolean
}

export type WorkspaceWriteFileRequest = {
    cwd?: unknown
    /** Target directory, relative to `cwd` ('' = workspace root). */
    dir?: unknown
    /** Plain file name; no path separators. */
    name?: unknown
    /** Client-generated id naming the temporary part file. */
    uploadId?: unknown
    /** Base64 chunk content; may be empty. */
    content?: unknown
    /** Byte offset of this chunk; 0 starts (or restarts) the upload. */
    offset?: unknown
    /** Publish the part file onto the target after writing this chunk. */
    final?: unknown
    /** Replace an existing regular file at the target. */
    overwrite?: unknown
    /** Discard the part file instead of writing. */
    abort?: unknown
}

export type WorkspaceDeletePathRequest = {
    cwd?: unknown
    path?: unknown
}

export const UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
export const UPLOAD_STAGING_PREFIX = '.hapi-upload-'
const MAX_ACTIVE_WORKSPACE_UPLOADS = 16
const UPLOAD_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const UNSUPPORTED_LINK_ERRORS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'])
const UPLOAD_OPEN_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0)

const OUTSIDE_WORKSPACE_ERROR = 'Path is outside workspace roots'
const SYMLINK_ERROR = 'Symlinks are not allowed'

type WorkspaceUpload = {
    handle: FileHandle
    size: number
    timer?: ReturnType<typeof setTimeout>
}

/** `null` marks a part file whose request is currently being processed. */
export type WorkspaceUploads = Map<string, WorkspaceUpload | null>

export function isPlainFileName(name: string): boolean {
    return name.length > 0
        && Buffer.byteLength(name) <= 255
        && name !== '.'
        && name !== '..'
        && !name.includes('/')
        && !name.includes('\\')
        && !name.includes('\0')
}

/**
 * Split a workspace-relative path into plain segments. `''` is the workspace
 * root (only when `allowEmpty`). Anything absolute, with `.`/`..`/empty
 * segments or odd characters is refused instead of normalised.
 */
export function parseRelativeSegments(raw: unknown, allowEmpty: boolean): string[] | null {
    if (typeof raw !== 'string') return null
    if (raw === '') return allowEmpty ? [] : null
    if (isAbsolute(raw) || (process.platform === 'win32' && /^[A-Za-z]:/.test(raw))) return null
    const segments = raw.split('/')
    return segments.every(isPlainFileName) ? segments : null
}

type ResolvedCwd = { cwd: string } | { error: string }

async function resolveWriteCwd(policy: WorkspaceWritePathPolicy, value: unknown): Promise<ResolvedCwd> {
    const raw = typeof value === 'string' ? value : ''
    if (!raw) return { error: 'Workspace path is required' }
    const cwd = await policy.resolveForCheck(raw)
    if (!policy.isWithinSpawnRoots(cwd)) return { error: OUTSIDE_WORKSPACE_ERROR }
    if (dirname(cwd) === cwd) return { error: 'The filesystem root cannot be modified' }
    const stats = await entryStats(cwd)
    if (!stats?.isDirectory()) return { error: 'Session workspace is not a folder' }
    return { cwd }
}

/**
 * Walk `segments` below `cwd` with lstat: each must be a real folder, never a
 * symlink. Returns the absolute folder path.
 */
async function walkFolders(cwd: string, segments: string[]): Promise<{ path: string } | { error: string }> {
    let cursor = cwd
    for (const segment of segments) {
        cursor = join(cursor, segment)
        const stats = await entryStats(cursor)
        if (!stats) return { error: 'Folder does not exist' }
        if (stats.isSymbolicLink()) return { error: SYMLINK_ERROR }
        if (!stats.isDirectory()) return { error: 'Not a folder' }
    }
    return { path: cursor }
}

async function entryStats(path: string) {
    try {
        return await lstat(path, { bigint: true })
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

/** Stats of the staging entry, only if it is still the very file we opened. */
async function ownedFileStats(path: string, handle: FileHandle) {
    const [entry, opened] = await Promise.all([entryStats(path), handle.stat({ bigint: true })])
    return entry?.isFile() && entry.dev === opened.dev && entry.ino === opened.ino ? opened : null
}

async function discardUploadPart(part: string, handle: FileHandle): Promise<void> {
    try {
        if (await ownedFileStats(part, handle)) await unlink(part)
    } finally {
        await handle.close()
    }
}

class UnsupportedPublishError extends Error {}

/**
 * Publish a new file without ever replacing one: link(2) fails with EEXIST
 * instead. A filesystem without hard links (FAT/exFAT, some network mounts)
 * has no atomic no-replace publish, and copying into a freshly created target
 * would expose a partial file, so such folders refuse new uploads instead.
 */
async function publishNewFile(part: string, target: string): Promise<void> {
    try {
        await link(part, target)
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code && UNSUPPORTED_LINK_ERRORS.has(code)) throw new UnsupportedPublishError()
        throw error
    }
}

type TargetCheck = { ok: true; existingMode: number | null } | { ok: false; response: WorkspaceWriteFileResponse }

/** The upload target may be missing or a regular file (the latter only with `overwrite`). */
async function checkUploadTarget(target: string, overwrite: boolean): Promise<TargetCheck> {
    const existing = await entryStats(target)
    if (!existing) return { ok: true, existingMode: null }
    if (existing.isSymbolicLink()) return { ok: false, response: rpcError(SYMLINK_ERROR, { code: 'not_regular' }) }
    if (existing.isDirectory()) {
        return { ok: false, response: rpcError('A folder with this name already exists', { code: 'not_regular' }) }
    }
    if (!existing.isFile()) {
        return { ok: false, response: rpcError('An entry with this name already exists and is not a regular file', { code: 'not_regular' }) }
    }
    if (!overwrite) {
        return { ok: false, response: rpcError('A file with this name already exists', { code: 'exists' }) }
    }
    return { ok: true, existingMode: Number(existing.mode & 0o777n) }
}

export async function handleWorkspaceWriteFile(
    policy: WorkspaceWritePathPolicy,
    uploads: WorkspaceUploads,
    data: WorkspaceWriteFileRequest,
): Promise<WorkspaceWriteFileResponse> {
    const name = typeof data.name === 'string' ? data.name : ''
    if (!isPlainFileName(name)) return rpcError('Invalid file name')
    if (name.startsWith(UPLOAD_STAGING_PREFIX)) return rpcError('Invalid file name')
    const uploadId = typeof data.uploadId === 'string' ? data.uploadId : ''
    if (!UPLOAD_ID_PATTERN.test(uploadId)) return rpcError('Invalid upload id')
    const dirSegments = parseRelativeSegments(data.dir ?? '', true)
    if (!dirSegments) return rpcError('Invalid folder path')

    const cwd = await resolveWriteCwd(policy, data.cwd)
    if ('error' in cwd) return rpcError(cwd.error)
    const folder = await walkFolders(cwd.cwd, dirSegments)
    if ('error' in folder) return rpcError(folder.error)

    const target = join(folder.path, name)
    const partId = createHash('sha256').update(name).update('\0').update(uploadId).digest('hex')
    const part = join(folder.path, `${UPLOAD_STAGING_PREFIX}${partId}`)
    let upload = uploads.get(part)
    if (upload === null) return rpcError('Upload operation already in progress')
    if (!upload && data.abort === true) return { success: true }
    if (!upload && uploads.size >= MAX_ACTIVE_WORKSPACE_UPLOADS) return rpcError('Too many concurrent uploads')

    clearTimeout(upload?.timer)
    uploads.set(part, null)
    let keepOpen = false
    try {
        if (data.abort === true) return { success: true }

        const offset = data.offset
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
            return rpcError('Invalid offset')
        }
        if (data.content !== undefined && typeof data.content !== 'string') return rpcError('Invalid chunk')
        const content = typeof data.content === 'string' ? Buffer.from(data.content, 'base64') : Buffer.alloc(0)
        if (content.byteLength > UPLOAD_CHUNK_MAX_BYTES) return rpcError('Chunk too large')
        const size = offset + content.byteLength
        if (size > resolveMaxUploadBytes(process.env.HAPI_MAX_UPLOAD_BYTES)) {
            return rpcError('File exceeds maximum upload size')
        }

        const overwrite = data.overwrite === true
        if (offset === 0) {
            const check = await checkUploadTarget(target, overwrite)
            if (!check.ok) return check.response
            if (upload) {
                const previous = upload
                upload = undefined
                await discardUploadPart(part, previous.handle)
            }
            // O_EXCL | O_NOFOLLOW: never reuse or follow an existing entry.
            upload = { handle: await open(part, UPLOAD_OPEN_FLAGS, 0o600), size: 0 }
        } else if (!upload) {
            return rpcError('Upload was not started or has expired')
        }

        if ((await ownedFileStats(part, upload.handle))?.size !== BigInt(upload.size)) {
            return rpcError('Upload staging file has changed')
        }
        if (upload.size !== offset) {
            keepOpen = true
            return rpcError(`Unexpected offset ${offset}; ${upload.size} bytes received so far`)
        }
        await upload.handle.writeFile(content)
        upload.size = size
        if (data.final !== true) {
            keepOpen = true
            return { success: true, size }
        }

        // Re-check right before publishing: the folder chain and the target
        // may have changed since the first chunk.
        const folderAgain = await walkFolders(cwd.cwd, dirSegments)
        if ('error' in folderAgain) return rpcError(folderAgain.error)
        const check = await checkUploadTarget(target, overwrite)
        if (!check.ok) return check.response
        // The staging file is private (0600) while it fills; the published
        // file keeps a replaced file's bits, or gets the usual umask mode.
        await upload.handle.chmod(check.existingMode ?? (0o666 & ~process.umask()))
        if ((await ownedFileStats(part, upload.handle))?.size !== BigInt(size)) {
            return rpcError('Upload staging file has changed')
        }
        if (check.existingMode !== null) {
            await rename(part, target)
        } else {
            try {
                await publishNewFile(part, target)
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                    return rpcError('A file with this name already exists', { code: 'exists' })
                }
                if (error instanceof UnsupportedPublishError) {
                    return rpcError('This folder is on a filesystem that cannot publish uploads safely (no hard links)')
                }
                throw error
            }
        }
        return { success: true, size, path: [...dirSegments, name].join('/') }
    } finally {
        if (keepOpen && upload) {
            const handle = upload.handle
            upload.timer = setTimeout(() => {
                uploads.set(part, null)
                void discardUploadPart(part, handle).catch(() => {}).finally(() => uploads.delete(part))
            }, UPLOAD_IDLE_TIMEOUT_MS)
            upload.timer.unref?.()
            uploads.set(part, upload)
        } else {
            try {
                // After a hard-link publish the part is a second name of the
                // published file; unlinking it leaves the target intact.
                if (upload) await discardUploadPart(part, upload.handle)
            } finally {
                uploads.delete(part)
            }
        }
    }
}

export async function handleWorkspaceDeletePath(
    policy: WorkspaceWritePathPolicy,
    data: WorkspaceDeletePathRequest,
): Promise<WorkspaceDeletePathResponse> {
    const segments = parseRelativeSegments(data.path, false)
    if (!segments) return rpcError('Invalid path')
    const cwd = await resolveWriteCwd(policy, data.cwd)
    if ('error' in cwd) return rpcError(cwd.error)

    const name = segments[segments.length - 1]!
    const folder = await walkFolders(cwd.cwd, segments.slice(0, -1))
    if ('error' in folder) return rpcError(folder.error)
    const target = join(folder.path, name)

    try {
        const stats = await entryStats(target)
        if (!stats) return rpcError('File does not exist', { code: 'not_found' })
        if (stats.isSymbolicLink()) return rpcError(SYMLINK_ERROR, { code: 'not_regular' })
        if (!stats.isFile()) return rpcError('Only files can be deleted', { code: 'not_regular' })
        await unlink(target)
        return { success: true }
    } catch (error) {
        return rpcError(error instanceof Error && error.message ? error.message : 'Failed to delete')
    }
}
