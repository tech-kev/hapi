package app.hapi.companion.ui.markdown

import app.hapi.protocol.wire.FileReadResponse
import java.io.IOException
import java.net.URLDecoder
import java.util.Base64
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer

/**
 * Where one markdown image `![alt](src)` loads from (SOF-107, upstream #2157,
 * web `markdown-image.tsx` / `markdown-file-assets.ts`).
 */
sealed interface MarkdownImageSource {
    /** Absolute https image; loaded without hub credentials. */
    data class Remote(val url: String) : MarkdownImageSource

    /** Workspace-relative file, read through `GET /api/sessions/:id/file`. */
    data class Workspace(val path: String, val mimeType: String) : MarkdownImageSource

    /** Inline `data:image/...;base64,` payload (still encoded). */
    data class Data(val mimeType: String, val base64: String) : MarkdownImageSource
}

/**
 * Pure rules for markdown images: which `src` loads from where, and the size
 * limits. Anything not resolvable stays the existing link-text fallback.
 */
object MarkdownImageSources {

    /** Web `MAX_MARKDOWN_IMAGE_BYTES`; also the hub's upper bound for `maxBytes`. */
    const val MAX_IMAGE_BYTES: Long = 10L * 1024 * 1024

    /** Inline data images: base64 text cap (about 6 MB decoded). */
    const val MAX_DATA_URI_CHARS: Int = 8 * 1024 * 1024

    /** The chat message counts as a file in the workspace root (web `.hapi-chat-message.md`). */
    const val CHAT_MESSAGE_FILE = ".hapi-chat-message.md"

    /**
     * Web `IMAGE_MIME_BY_EXTENSION` minus `svg`: the app has no SVG decoder,
     * so SVG references keep the link fallback.
     */
    private val IMAGE_MIME_BY_EXTENSION = mapOf(
        "apng" to "image/apng",
        "avif" to "image/avif",
        "bmp" to "image/bmp",
        "gif" to "image/gif",
        "ico" to "image/x-icon",
        "jpeg" to "image/jpeg",
        "jpg" to "image/jpeg",
        "png" to "image/png",
        "tif" to "image/tiff",
        "tiff" to "image/tiff",
        "webp" to "image/webp",
    )

    private val SCHEME = Regex("^[A-Za-z][A-Za-z0-9+.-]*:")
    private val WINDOWS_ABSOLUTE = Regex("^[A-Za-z]:[\\\\/]")
    private val WINDOWS_DRIVE = Regex("^[A-Za-z]:$")
    private val DATA_URI = Regex("^data:(image/[A-Za-z0-9.+-]+)((?:;[^;,]*)*);base64,(.*)$", RegexOption.DOT_MATCHES_ALL)

    fun imageMimeType(path: String): String? {
        val name = path.substringAfterLast('/').substringAfterLast('\\')
        val dot = name.lastIndexOf('.')
        if (dot < 0 || dot == name.length - 1) return null
        return IMAGE_MIME_BY_EXTENSION[name.substring(dot + 1).lowercase()]
    }

    /**
     * Web `resolveMarkdownFileImage` (chat: [currentFilePath] =
     * [CHAT_MESSAGE_FILE]) plus inline `data:image` payloads:
     * - `https://…`, `http://…` (upgraded, cleartext is off) and `//host/…` → [MarkdownImageSource.Remote]
     * - `data:image/<raster>;base64,…` within [MAX_DATA_URI_CHARS] → [MarkdownImageSource.Data]
     * - relative image paths, or absolute ones inside [workspacePath] → [MarkdownImageSource.Workspace]
     *   (always returned workspace-relative)
     * - everything else (anchors, `~/`, other schemes, escapes above the root) → null
     */
    fun resolve(src: String, currentFilePath: String = CHAT_MESSAGE_FILE, workspacePath: String? = null): MarkdownImageSource? {
        val raw = src.trim()
        if (raw.isEmpty() || raw.startsWith("#") || raw.startsWith("?")) return null
        if (raw.startsWith("//")) return MarkdownImageSource.Remote("https:$raw")
        val scheme = SCHEME.find(raw)?.value
        if (scheme != null && !WINDOWS_ABSOLUTE.containsMatchIn(raw)) {
            return when (scheme.lowercase()) {
                "https:", "http:" -> {
                    val rest = raw.substring(scheme.length)
                    if (rest.startsWith("//") && rest.length > 2) MarkdownImageSource.Remote("https:$rest") else null
                }
                "data:" -> resolveData(raw)
                else -> null
            }
        }

        val decoded = decodeHref(stripHrefMeta(raw))
        if (decoded.isEmpty() || decoded.startsWith("~/") || decoded == "~") return null
        val mimeType = imageMimeType(decoded) ?: return null

        val absoluteTarget = isAbsolutePath(decoded)
        if (absoluteTarget && workspacePath.isNullOrBlank()) return null
        if (isAbsolutePath(currentFilePath) && workspacePath.isNullOrBlank()) return null

        val normalized = normalizeLocalPath(currentFilePath, decoded) ?: return null
        val relative = if (isAbsolutePath(normalized)) {
            workspaceRelative(normalized, workspacePath ?: return null) ?: return null
        } else {
            normalized
        }
        if (relative.isEmpty()) return null
        return MarkdownImageSource.Workspace(relative, mimeType)
    }

    private fun resolveData(raw: String): MarkdownImageSource? {
        if (raw.length > MAX_DATA_URI_CHARS) return null
        val match = DATA_URI.matchEntire(raw) ?: return null
        val mime = match.groupValues[1].lowercase()
        if (mime == "image/svg+xml" || mime !in IMAGE_MIME_BY_EXTENSION.values) return null
        val payload = match.groupValues[3]
        if (payload.isBlank()) return null
        return MarkdownImageSource.Data(mime, payload)
    }

    /** Decoded bytes of an inline image, or null when broken or too large. */
    fun decodeData(source: MarkdownImageSource.Data): ByteArray? {
        val bytes = try {
            Base64.getMimeDecoder().decode(decodeHref(source.base64))
        } catch (_: IllegalArgumentException) {
            return null
        }
        return bytes.takeIf { it.isNotEmpty() && it.size <= MAX_IMAGE_BYTES }
    }

    /** Web `ChatMarkdownImage` checks: success, content, size within [maxBytes]. */
    fun decodeWorkspace(response: FileReadResponse, maxBytes: Long = MAX_IMAGE_BYTES): ByteArray? {
        if (!response.success) return null
        val size = response.size
        if (size != null && size > maxBytes) return null
        val content = response.content
        if (content.isNullOrEmpty()) return null
        val bytes = try {
            Base64.getMimeDecoder().decode(content)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return bytes.takeIf { it.isNotEmpty() && it.size <= maxBytes }
    }

    // ── Path helpers (web markdown-file-assets.ts) ──────────────────────────

    private fun decodeHref(value: String): String = try {
        // URLDecoder would turn '+' into a space; paths keep it literal.
        URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")
    } catch (_: IllegalArgumentException) {
        value
    }

    private fun stripHrefMeta(value: String): String {
        val cut = listOf(value.indexOf('#'), value.indexOf('?')).filter { it >= 0 }.minOrNull()
        return if (cut == null) value else value.substring(0, cut)
    }

    private fun isAbsolutePath(value: String): Boolean =
        value.startsWith("/") || WINDOWS_ABSOLUTE.containsMatchIn(value)

    /** Web `normalizeLocalPath`: resolve `.`/`..` against the current file's folder; null above the root. */
    internal fun normalizeLocalPath(currentFilePath: String, target: String): String? {
        val current = currentFilePath.replace('\\', '/')
        val rawTarget = target.replace('\\', '/')
        val driveTarget = Regex("^[A-Za-z]:/").containsMatchIn(rawTarget)
        val absolute = rawTarget.startsWith("/") || driveTarget
        val currentAbsolute = current.startsWith("/") || Regex("^[A-Za-z]:/").containsMatchIn(current)
        val parts = if (absolute) mutableListOf() else current.split('/').dropLast(1).toMutableList()
        val targetParts = rawTarget.split('/').toMutableList()
        val rootBoundary = when {
            absolute -> if (driveTarget) 1 else 0
            currentAbsolute -> 1
            else -> 0
        }
        if (driveTarget) {
            parts.add(rawTarget.substring(0, 2))
            targetParts.removeAt(0)
        }
        for (part in targetParts) {
            if (part.isEmpty() || part == ".") continue
            if (part == "..") {
                if (parts.size <= rootBoundary || (parts.size == 1 && WINDOWS_DRIVE.matches(parts[0]))) return null
                parts.removeAt(parts.size - 1)
                continue
            }
            parts.add(part)
        }
        if (parts.isEmpty()) return if (absolute) "/" else null
        val joined = parts.joinToString("/")
        if (absolute && joined.length == 2 && WINDOWS_DRIVE.matches(joined)) return "$joined/"
        return if (absolute && !joined.startsWith("/") && !Regex("^[A-Za-z]:").containsMatchIn(joined)) "/$joined" else joined
    }

    /** Absolute [path] inside [workspacePath] → workspace-relative; null outside (web `isWithinWorkspace`). */
    internal fun workspaceRelative(path: String, workspacePath: String): String? {
        val root = normalizeLocalPath("", workspacePath.replace('\\', '/'))?.trimEnd('/') ?: return null
        val target = path.replace('\\', '/').trimEnd('/')
        val windows = WINDOWS_ABSOLUTE.containsMatchIn(target) && WINDOWS_ABSOLUTE.containsMatchIn("$root/")
        val comparableTarget = if (windows) target.lowercase() else target
        val comparableRoot = if (windows) root.lowercase() else root
        return when {
            comparableTarget == comparableRoot -> ""
            comparableTarget.startsWith("$comparableRoot/") -> target.substring(root.length + 1)
            else -> null
        }
    }
}

/**
 * Network cap for remote markdown images: refuses a declared
 * `Content-Length` above [maxBytes] and stops streaming bodies that grow
 * past it, so a huge or endless response never fills memory or disk.
 */
internal class MaxBodySizeInterceptor(private val maxBytes: Long) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        val body = response.body ?: return response
        if (body.contentLength() > maxBytes) {
            response.close()
            throw IOException("Image larger than $maxBytes bytes")
        }
        return response.newBuilder().body(CappedResponseBody(body, maxBytes)).build()
    }
}

internal class CappedResponseBody(private val delegate: ResponseBody, private val maxBytes: Long) : ResponseBody() {
    private val capped: BufferedSource by lazy {
        object : ForwardingSource(delegate.source()) {
            private var total = 0L
            override fun read(sink: Buffer, byteCount: Long): Long {
                val read = super.read(sink, byteCount)
                if (read > 0) {
                    total += read
                    if (total > maxBytes) throw IOException("Image larger than $maxBytes bytes")
                }
                return read
            }
        }.buffer()
    }

    override fun contentType(): MediaType? = delegate.contentType()
    override fun contentLength(): Long = delegate.contentLength()
    override fun source(): BufferedSource = capped
    override fun close() = delegate.close()
}
