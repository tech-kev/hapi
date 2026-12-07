package app.hapi.companion.ui.markdown

import app.hapi.protocol.wire.FileReadResponse
import java.io.IOException
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.commonmark.node.Image
import org.commonmark.node.Paragraph

/** SOF-107: markdown image routing and limits (upstream #2157, web `markdown-image.tsx`). */
class MarkdownImageSourcesTest {

    private fun resolve(src: String, workspace: String? = "/home/kev/proj", current: String = MarkdownImageSources.CHAT_MESSAGE_FILE) =
        MarkdownImageSources.resolve(src, current, workspace)

    @Test fun `remote images load over https only`() {
        assertEquals(MarkdownImageSource.Remote("https://example.com/a.png"), resolve("https://example.com/a.png"))
        assertEquals(MarkdownImageSource.Remote("https://example.com/b.png"), resolve("HTTP://example.com/b.png"))
        assertEquals(MarkdownImageSource.Remote("https://cdn.example/x.png"), resolve("//cdn.example/x.png"))
        assertEquals(MarkdownImageSource.Remote("https://shields.io/badge/x"), resolve("https://shields.io/badge/x"))
        assertNull(resolve("https:"))
        assertNull(resolve("javascript:alert(1)"))
        assertNull(resolve("file:///etc/passwd"))
        assertNull(resolve("ftp://host/a.png"))
    }

    @Test fun `workspace images resolve relative to the chat message in the root`() {
        assertEquals(MarkdownImageSource.Workspace("chart.png", "image/png"), resolve("chart.png"))
        assertEquals(MarkdownImageSource.Workspace("out/plot 1.jpg", "image/jpeg"), resolve("./out/plot%201.jpg?raw=1#x"))
        assertEquals(MarkdownImageSource.Workspace("docs/a.webp", "image/webp"), resolve("/home/kev/proj/docs/a.webp"))
        assertEquals(MarkdownImageSource.Workspace("a.png", "image/png"), resolve("docs/../a.png"))
    }

    @Test fun `escapes and non-images stay link fallbacks`() {
        assertNull(resolve("../secret.png"))
        assertNull(resolve("/etc/shadow.png"))
        assertNull(resolve("/home/kev/project-other/a.png"))
        assertNull(resolve("/home/kev/proj/a.png", workspace = null))
        assertNull(resolve("~/a.png"))
        assertNull(resolve("#top"))
        assertNull(resolve("?q=1"))
        assertNull(resolve("notes.txt"))
        assertNull(resolve("diagram.svg"))
        assertNull(resolve("   "))
    }

    @Test fun `file previews resolve against the previewed file's folder`() {
        assertEquals(
            MarkdownImageSource.Workspace("docs/img/a.png", "image/png"),
            resolve("img/a.png", workspace = null, current = "docs/README.md"),
        )
        assertEquals(
            MarkdownImageSource.Workspace("assets/logo.gif", "image/gif"),
            resolve("../assets/logo.gif", workspace = null, current = "docs/README.md"),
        )
        assertNull(resolve("../../x.png", workspace = null, current = "docs/README.md"))
    }

    @Test fun `data images decode within the cap`() {
        val png = byteArrayOf(-119, 80, 78, 71, 1, 2, 3)
        val src = "data:image/png;base64," + Base64.getEncoder().encodeToString(png)
        val source = resolve(src)
        assertEquals(MarkdownImageSource.Data("image/png", Base64.getEncoder().encodeToString(png)), source)
        assertContentEquals(png, MarkdownImageSources.decodeData(source as MarkdownImageSource.Data))

        assertNull(resolve("data:image/svg+xml;base64,PHN2Zz4="))
        assertNull(resolve("data:text/html;base64,PGI+"))
        assertNull(resolve("data:image/png,rawbytes"))
        assertNull(resolve("data:image/png;base64,"))
        assertNull(MarkdownImageSources.decodeData(MarkdownImageSource.Data("image/png", "@@@")))
        val oversized = "data:image/png;base64," + "A".repeat(MarkdownImageSources.MAX_DATA_URI_CHARS)
        assertNull(resolve(oversized))
    }

    @Test fun `workspace reads need success, content and a size within the cap`() {
        val bytes = byteArrayOf(1, 2, 3)
        val content = Base64.getEncoder().encodeToString(bytes)
        assertContentEquals(bytes, MarkdownImageSources.decodeWorkspace(FileReadResponse(success = true, content = content, size = 3)))
        assertNull(MarkdownImageSources.decodeWorkspace(FileReadResponse(success = false, error = "File is too large to display inline")))
        assertNull(MarkdownImageSources.decodeWorkspace(FileReadResponse(success = true, content = null)))
        assertNull(MarkdownImageSources.decodeWorkspace(FileReadResponse(success = true, content = content, size = 11L * 1024 * 1024)))
        assertNull(MarkdownImageSources.decodeWorkspace(FileReadResponse(success = true, content = content), maxBytes = 2))
    }

    @Test fun `capped bodies stop past the limit`() {
        val small = CappedResponseBody(ByteArray(8).toResponseBody("image/png".toMediaType()), maxBytes = 8)
        assertEquals(8, small.bytes().size)
        val large = CappedResponseBody(ByteArray(64 * 1024).toResponseBody("image/png".toMediaType()), maxBytes = 1024)
        assertFailsWith<IOException> { large.bytes() }
    }

    @Test fun `paragraph images split out, nested and unresolvable ones stay inline`() {
        val parsed = prepareDocument("Look: ![chart](chart.png) and [![badge](https://x.io/b.png)](https://x.io) ![doc](notes.txt)")
        val paragraph = parsed.document.firstChild as Paragraph
        val segments = splitParagraphImages(paragraph) { src -> MarkdownImageSources.resolve(src) }!!
        assertEquals(3, segments.size)
        assertEquals("chart", (segments[1] as ParagraphSegment.Picture).alt)
        assertEquals(MarkdownImageSource.Workspace("chart.png", "image/png"), (segments[1] as ParagraphSegment.Picture).source)
        // The link-wrapped badge and the text file remain part of the inline run.
        val tail = (segments[2] as ParagraphSegment.Inline).nodes
        assertEquals(true, tail.any { it is org.commonmark.node.Link })
        assertEquals(true, tail.any { it is Image })

        val plain = prepareDocument("no images here").document.firstChild as Paragraph
        assertNull(splitParagraphImages(plain) { src -> MarkdownImageSources.resolve(src) })

        val only = prepareDocument("![](a.png)\n![**bold** alt](b.png)").document.firstChild as Paragraph
        val pictures = splitParagraphImages(only) { src -> MarkdownImageSources.resolve(src) }!!
        assertEquals(listOf("", "bold alt"), pictures.map { (it as ParagraphSegment.Picture).alt })
    }
}
