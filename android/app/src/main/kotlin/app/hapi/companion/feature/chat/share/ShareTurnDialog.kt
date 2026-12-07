package app.hapi.companion.feature.chat.share

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Picture
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.drawscope.draw
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import app.hapi.companion.R
import app.hapi.companion.feature.files.CreateDocumentNamed
import app.hapi.companion.feature.files.FileDownloads
import app.hapi.companion.ui.markdown.LocalMarkdownImagesEnabled
import app.hapi.companion.ui.markdown.LocalMarkdownLinkHandler
import app.hapi.companion.ui.markdown.Markdown
import app.hapi.companion.ui.markdown.MarkdownLinkHandler
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.markdown.HrefDecision
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * "Share turn as image" (SOF-107, upstream #2202, web `ShareTurnDialog`):
 * a preview of the card, then Share (Android sharesheet, PNG via
 * FileProvider) or Download (SAF picker). The card is recorded into a
 * [Picture] while it is drawn, so the export matches the preview pixel for
 * pixel at a scale that stays within [ShareTurnImages.MAX_EXPORT_PIXELS].
 * Markdown images render as their alt-text links in the card; embedded
 * WebViews (math, mermaid) are not part of the recording.
 */
@Composable
internal fun ShareTurnDialog(content: ShareTurnContent, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val recorder = remember(content) { CardRecorder() }
    val fileName = remember(content) { ShareTurnImages.fileName(content.title) }
    val background = MaterialTheme.colorScheme.background.toArgb()
    var busy by remember { mutableStateOf<ShareAction?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var pendingSave by remember { mutableStateOf<ByteArray?>(null) }
    val failedText = stringResource(R.string.share_turn_failed)
    val tooLongText = stringResource(R.string.share_turn_too_long)
    val savedText = stringResource(R.string.share_turn_saved)

    val savePicker = rememberLauncherForActivityResult(CreateDocumentNamed()) { uri ->
        val bytes = pendingSave
        pendingSave = null
        if (uri == null || bytes == null) {
            busy = null
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            val saved = FileDownloads.writeTo(context, uri, bytes)
            busy = null
            if (saved) {
                Toast.makeText(context, savedText, Toast.LENGTH_SHORT).show()
                onDismiss()
            } else {
                FileDownloads.discard(context, uri)
                error = failedText
            }
        }
    }

    fun export(action: ShareAction) {
        if (busy != null) return
        busy = action
        error = null
        scope.launch {
            val result = try {
                recorder.renderPng(background)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                PngResult.Failed
            } catch (_: OutOfMemoryError) {
                PngResult.Failed
            }
            when (result) {
                PngResult.Failed -> { error = failedText; busy = null }
                PngResult.TooLong -> { error = tooLongText; busy = null }
                is PngResult.Ready -> when (action) {
                    ShareAction.SHARE -> {
                        try {
                            val intent = pngShareIntent(context, result.bytes, fileName)
                            context.startActivity(Intent.createChooser(intent, null))
                            onDismiss()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            error = failedText
                        }
                        busy = null
                    }
                    ShareAction.SAVE -> {
                        pendingSave = result.bytes
                        try {
                            savePicker.launch("image/png" to fileName)
                        } catch (_: ActivityNotFoundException) {
                            pendingSave = null
                            busy = null
                            error = failedText
                        }
                    }
                }
            }
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val maxHeight = (LocalConfiguration.current.screenHeightDp * 0.9f).dp
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier
                .padding(12.dp)
                .widthIn(max = 560.dp)
                .heightIn(max = maxHeight)
                .testTag("share-turn-dialog"),
        ) {
            Column(Modifier.padding(16.dp)) {
                Text(
                    text = stringResource(R.string.share_turn_title),
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
                Box(
                    modifier = Modifier
                        .padding(top = 12.dp)
                        .weight(1f, fill = false)
                        .clip(RoundedCornerShape(16.dp))
                        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
                        .verticalScroll(rememberScrollState()),
                ) {
                    ShareTurnCard(content, Modifier.recordInto(recorder))
                }
                error?.let {
                    Text(
                        text = it,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                ) {
                    TextButton(onClick = onDismiss) { Text(stringResource(R.string.share_turn_cancel)) }
                    OutlinedButton(
                        onClick = { export(ShareAction.SAVE) },
                        enabled = busy == null,
                        modifier = Modifier.testTag("share-turn-save"),
                    ) {
                        Text(stringResource(if (busy == ShareAction.SAVE) R.string.share_turn_saving else R.string.share_turn_download))
                    }
                    Button(
                        onClick = { export(ShareAction.SHARE) },
                        enabled = busy == null,
                        modifier = Modifier.testTag("share-turn-share"),
                    ) {
                        Text(stringResource(if (busy == ShareAction.SHARE) R.string.share_turn_sharing else R.string.share_turn_share))
                    }
                }
            }
        }
    }
}

/** The exported card itself (web `hapi-share-preview-root`). */
@Composable
internal fun ShareTurnCard(content: ShareTurnContent, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.hapi
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.background)
            .padding(20.dp),
    ) {
        Text(
            text = content.title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        content.metadata?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.bodySmall,
                color = colors.hint,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        HorizontalDivider(color = colors.divider, modifier = Modifier.padding(top = 12.dp, bottom = 16.dp))
        CompositionLocalProvider(
            LocalMarkdownImagesEnabled provides false,
            LocalMarkdownLinkHandler provides InertLinks,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                content.question?.let { question ->
                    Surface(
                        color = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 16.dp, bottomEnd = 4.dp),
                        modifier = Modifier.align(Alignment.End).widthIn(max = 480.dp),
                    ) {
                        Text(
                            text = question,
                            style = MaterialTheme.typography.bodyLarge,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        )
                    }
                }
                if (content.answer.isNotBlank()) {
                    Markdown(text = content.answer, modifier = Modifier.fillMaxWidth())
                }
            }
        }
        HorizontalDivider(color = colors.divider, modifier = Modifier.padding(top = 16.dp, bottom = 10.dp))
        Text(
            text = stringResource(R.string.share_turn_generated),
            fontSize = 10.sp,
            color = colors.hint,
            textAlign = TextAlign.End,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

private object InertLinks : MarkdownLinkHandler {
    override fun onFilePath(path: String, line: Int?) = Unit
    override fun onUrl(url: String, decision: HrefDecision) = Unit
}

private enum class ShareAction { SHARE, SAVE }

private sealed interface PngResult {
    class Ready(val bytes: ByteArray) : PngResult
    data object TooLong : PngResult
    data object Failed : PngResult
}

/** Latest drawing of the card as a [Picture] (replaced on every draw). */
private class CardRecorder {
    @Volatile
    var picture: Picture? = null
        private set

    @Volatile
    var widthPx: Int = 0
        private set

    @Volatile
    var heightPx: Int = 0
        private set

    fun update(picture: Picture, width: Int, height: Int) {
        this.picture = picture
        widthPx = width
        heightPx = height
    }

    suspend fun renderPng(background: Int): PngResult {
        val source = picture ?: return PngResult.Failed
        val width = widthPx
        val height = heightPx
        val scale = ShareTurnImages.exportScale(width, height) ?: return if (width > 0 && height > 0) PngResult.TooLong else PngResult.Failed
        return withContext(Dispatchers.Default) {
            val bitmap = Bitmap.createBitmap(
                (width * scale).roundToInt().coerceAtLeast(1),
                (height * scale).roundToInt().coerceAtLeast(1),
                Bitmap.Config.ARGB_8888,
            )
            try {
                val canvas = android.graphics.Canvas(bitmap)
                canvas.drawColor(background)
                canvas.scale(scale, scale)
                canvas.drawPicture(source)
                val out = ByteArrayOutputStream()
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) PngResult.Failed else PngResult.Ready(out.toByteArray())
            } finally {
                bitmap.recycle()
            }
        }
    }
}

/** Records the node's drawing into [recorder] and draws it on screen as usual. */
private fun Modifier.recordInto(recorder: CardRecorder): Modifier = drawWithCache {
    val width = size.width.toInt()
    val height = size.height.toInt()
    onDrawWithContent {
        if (width <= 0 || height <= 0) {
            drawContent()
            return@onDrawWithContent
        }
        val picture = Picture()
        val pictureCanvas = androidx.compose.ui.graphics.Canvas(picture.beginRecording(width, height))
        draw(this, layoutDirection, pictureCanvas, size) {
            this@onDrawWithContent.drawContent()
        }
        picture.endRecording()
        recorder.update(picture, width, height)
        drawIntoCanvas { canvas -> canvas.nativeCanvas.drawPicture(picture) }
    }
}

/** ACTION_SEND of the PNG through the app's FileProvider (cache/share-turns/). */
private suspend fun pngShareIntent(context: Context, bytes: ByteArray, fileName: String): Intent {
    val file = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, "share-turns").apply { mkdirs() }
        directory.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.delete() }
        File(directory, fileName).apply { writeBytes(bytes) }
    }
    val uri = FileProvider.getUriForFile(context, context.packageName + ".attachments", file)
    return Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(fileName, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
}
