package app.hapi.companion.ui.markdown

import android.content.Context
import android.os.SystemClock
import android.util.LruCache
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.hapi.companion.R
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.wire.FileReadResponse
import coil.ImageLoader
import coil.compose.AsyncImage
import coil.compose.AsyncImagePainter
import coil.disk.DiskCache
import coil.request.ImageRequest
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

/**
 * Where workspace-relative markdown images come from. Provided by the chat
 * (session file API, chat message = file in the workspace root) and by the
 * file viewer's markdown preview (relative to the previewed file). Without
 * it, only remote and `data:` images render.
 */
class MarkdownImageContext(
    /** The markdown's own path; relative `src`s resolve against its folder. */
    val currentFilePath: String = MarkdownImageSources.CHAT_MESSAGE_FILE,
    /** Session root, for absolute `src`s inside the workspace; null rejects those. */
    val workspacePath: String?,
    /** `GET /api/sessions/:id/file?path=&maxBytes=`; null disables workspace images. */
    val readFile: (suspend (path: String, maxBytes: Long) -> FileReadResponse)?,
)

val LocalMarkdownImages = staticCompositionLocalOf<MarkdownImageContext?> { null }

/**
 * False renders every image as its link-text fallback, e.g. inside the
 * share-as-image card, which records into a software canvas (Coil's
 * hardware bitmaps cannot be drawn there).
 */
val LocalMarkdownImagesEnabled = staticCompositionLocalOf { true }

/** [MarkdownImageSources.resolve] against the current context; workspace images need a reader. */
internal fun MarkdownImageContext?.resolveImage(src: String): MarkdownImageSource? {
    val source = MarkdownImageSources.resolve(
        src,
        currentFilePath = this?.currentFilePath ?: MarkdownImageSources.CHAT_MESSAGE_FILE,
        workspacePath = this?.workspacePath,
    )
    return if (source is MarkdownImageSource.Workspace && this?.readFile == null) null else source
}

private sealed interface ImageLoad {
    data object Loading : ImageLoad
    data object Failed : ImageLoad
    class Ready(val data: Any, val cacheKey: String?) : ImageLoad
}

/**
 * One block-level markdown image (web `ChatMarkdownImage`): natural size
 * capped to the column width and 360dp height, rounded; loading and failure
 * show a quiet placeholder with the alt text. Tap opens a full-screen viewer.
 * Plain Coil `AsyncImage` (no subcompose), so intrinsic measurement in
 * blockquotes keeps working.
 */
@Composable
internal fun MarkdownImageView(source: MarkdownImageSource, alt: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val images = LocalMarkdownImages.current
    val loader = remember(context) { MarkdownImageLoader.get(context) }
    val load by produceState<ImageLoad>(ImageLoad.Loading, source, images) {
        value = loadImage(source, images)
    }
    var painterFailed by remember(load) { mutableStateOf(false) }
    var loaded by remember(load) { mutableStateOf(false) }
    var viewerOpen by remember(source) { mutableStateOf(false) }
    val failedLabel = stringResource(R.string.chat_markdown_image_failed)
    val loadingLabel = stringResource(R.string.chat_markdown_image_loading)

    Column(modifier.testTag("markdown-image")) {
        when (val current = load) {
            ImageLoad.Loading -> ImagePlaceholder(alt.ifBlank { loadingLabel }, loadingLabel)
            ImageLoad.Failed -> ImagePlaceholder(failedText(alt, failedLabel), failedLabel)
            is ImageLoad.Ready -> {
                if (painterFailed) {
                    ImagePlaceholder(failedText(alt, failedLabel), failedLabel)
                } else {
                    if (!loaded) ImagePlaceholder(alt.ifBlank { loadingLabel }, loadingLabel)
                    val request = remember(current) {
                        ImageRequest.Builder(context)
                            .data(current.data)
                            .apply { current.cacheKey?.let { memoryCacheKey(it) } }
                            .build()
                    }
                    AsyncImage(
                        model = request,
                        imageLoader = loader,
                        contentDescription = alt.ifBlank { null },
                        contentScale = ContentScale.Fit,
                        onState = { state ->
                            loaded = state is AsyncImagePainter.State.Success
                            painterFailed = state is AsyncImagePainter.State.Error
                        },
                        modifier = Modifier
                            .heightIn(max = 360.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(enabled = loaded) { viewerOpen = true },
                    )
                }
                if (viewerOpen) {
                    MarkdownImageViewer(current, alt, loader) { viewerOpen = false }
                }
            }
        }
    }
}

private fun failedText(alt: String, failedLabel: String): String =
    if (alt.isBlank()) failedLabel else "$failedLabel · $alt"

@Composable
private fun ImagePlaceholder(text: String, description: String) {
    Box(
        modifier = Modifier
            .widthIn(min = 120.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.hapi.codeHeaderBackground)
            .semantics { contentDescription = description }
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.hapi.hint,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun MarkdownImageViewer(load: ImageLoad.Ready, alt: String, loader: ImageLoader, onClose: () -> Unit) {
    val context = LocalContext.current
    val request = remember(load) {
        ImageRequest.Builder(context)
            .data(load.data)
            .apply { load.cacheKey?.let { memoryCacheKey("$it:full") } }
            .build()
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.92f))
                .clickable(onClick = onClose)
                .testTag("markdown-image-viewer"),
            contentAlignment = Alignment.Center,
        ) {
            AsyncImage(
                model = request,
                imageLoader = loader,
                contentDescription = alt.ifBlank { null },
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize().padding(8.dp),
            )
        }
    }
}

private suspend fun loadImage(source: MarkdownImageSource, images: MarkdownImageContext?): ImageLoad = when (source) {
    is MarkdownImageSource.Remote -> ImageLoad.Ready(source.url, cacheKey = null)
    is MarkdownImageSource.Data -> withContext(Dispatchers.Default) {
        MarkdownImageSources.decodeData(source)
            ?.let { ImageLoad.Ready(it, "md-data:${it.size}:${it.contentHashCode()}") }
            ?: ImageLoad.Failed
    }
    is MarkdownImageSource.Workspace -> {
        val read = images?.readFile
        if (read == null) {
            ImageLoad.Failed
        } else {
            val bytes = WorkspaceImageCache.get(read, source.path) ?: try {
                val response = read(source.path, MarkdownImageSources.MAX_IMAGE_BYTES)
                withContext(Dispatchers.Default) { MarkdownImageSources.decodeWorkspace(response) }
                    ?.also { WorkspaceImageCache.put(read, source.path, it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            bytes?.let { ImageLoad.Ready(it, "md-ws:${source.path}:${it.size}:${it.contentHashCode()}") } ?: ImageLoad.Failed
        }
    }
}

/**
 * Recently read workspace images, so scrolling the transcript does not
 * re-read them over the RPC each time a row recomposes. Short-lived: an
 * agent that rewrites `chart.png` shows the new file a minute later.
 */
private object WorkspaceImageCache {
    private const val TTL_MS = 60_000L
    private class Entry(val bytes: ByteArray, val at: Long)

    private val cache = object : LruCache<String, Entry>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Entry): Int = value.bytes.size
    }

    private fun key(reader: Any, path: String) = "${System.identityHashCode(reader)}:$path"

    fun get(reader: Any, path: String): ByteArray? {
        val entry = cache.get(key(reader, path)) ?: return null
        if (SystemClock.elapsedRealtime() - entry.at > TTL_MS) {
            cache.remove(key(reader, path))
            return null
        }
        return entry.bytes
    }

    fun put(reader: Any, path: String, bytes: ByteArray) {
        cache.put(key(reader, path), Entry(bytes, SystemClock.elapsedRealtime()))
    }
}

/**
 * Image loader for markdown images. Deliberately not the hub's authed loader:
 * remote images go to third-party hosts and must never carry the hub JWT.
 * Bodies are capped at [MarkdownImageSources.MAX_IMAGE_BYTES].
 */
internal object MarkdownImageLoader {
    @Volatile
    private var instance: ImageLoader? = null

    fun get(context: Context): ImageLoader =
        instance ?: synchronized(this) {
            instance ?: build(context.applicationContext).also { instance = it }
        }

    private fun build(context: Context): ImageLoader = ImageLoader.Builder(context)
        .okHttpClient {
            OkHttpClient.Builder()
                .addInterceptor(MaxBodySizeInterceptor(MarkdownImageSources.MAX_IMAGE_BYTES))
                .build()
        }
        .diskCache {
            DiskCache.Builder()
                .directory(context.cacheDir.resolve("markdown-images"))
                .maxSizeBytes(32L * 1024 * 1024)
                .build()
        }
        .build()
}
