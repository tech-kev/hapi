package app.hapi.companion.feature.chat.quotes

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ChatQuotesTest {
    private fun quote(text: String, id: String = text) = ChatQuote(id = id, text = text, sourceBlockId = "b", createdAt = 0)

    @Test fun `no quotes leaves the body untouched`() {
        assertEquals("hello", QuoteSerialization.serialize(emptyList(), "hello"))
    }

    @Test fun `a single quote is not numbered`() {
        assertEquals("> picked text\n\nwhy?", QuoteSerialization.serialize(listOf(quote("picked text")), "why?"))
    }

    @Test fun `from two quotes on each block is numbered`() {
        assertEquals(
            "> **[1]**\n> one\n\n> **[2]**\n> two\n\nbody",
            QuoteSerialization.serialize(listOf(quote("one"), quote("two")), "body"),
        )
    }

    @Test fun `every line is quoted and blank lines become a bare marker`() {
        val text = "```kotlin\nval x = 1\n\n    indented\n```"
        assertEquals(
            "> ```kotlin\n> val x = 1\n>\n>     indented\n> ```\n\nok",
            QuoteSerialization.serialize(listOf(quote(text)), "ok"),
        )
    }

    @Test fun `slash commands go out unchanged and keep the quotes`() {
        val quotes = listOf(quote("q"))
        assertEquals(QuoteSerialization.Composed("/clear", consumed = false), QuoteSerialization.compose(quotes, "/clear"))
        assertEquals(QuoteSerialization.Composed("  /compact", consumed = false), QuoteSerialization.compose(quotes, "  /compact"))
        assertEquals(QuoteSerialization.Composed("> q\n\nhi", consumed = true), QuoteSerialization.compose(quotes, "hi"))
    }

    @Test fun `quotes without text drop the trailing blank line`() {
        assertEquals("> q", QuoteSerialization.compose(listOf(quote("q")), "").text)
    }

    @Test fun `store trims, ignores blank text and caps the list`() {
        var next = 0
        val store = ChatQuoteStore(now = { 42 }, newId = { "id-${next++}" })
        assertFalse(store.add("s1", "   \n ", "b1"))
        assertTrue(store.add("s1", "  picked \n", "b1"))
        val added = store.current("s1").single()
        assertEquals(ChatQuote("id-0", "picked", "b1", 42), added)
        repeat(QUOTES_MAX + 5) { store.add("s1", "q$it", "b") }
        assertEquals(QUOTES_MAX, store.current("s1").size)
        assertTrue(store.current("s2").isEmpty())
    }

    @Test fun `store removes by id and keeps sessions apart`() {
        var next = 0
        val store = ChatQuoteStore(newId = { "id-${next++}" })
        store.add("s1", "a", "b")
        store.add("s1", "b", "b")
        store.add("s2", "c", "b")
        store.remove("s1", "id-0")
        assertEquals(listOf("b"), store.current("s1").map { it.text })
        assertEquals(listOf("c"), store.current("s2").map { it.text })
        store.clear("s1")
        assertTrue(store.quotes("s1").value.isEmpty())
    }

    @Test fun `session quotes are consumed only when they went out`() {
        val quotes = SessionQuotes("s1", ChatQuoteStore())
        quotes.add("picked", "b1")
        assertEquals("/new", quotes.composeForSend("/new"))
        assertEquals(1, quotes.quotes.value.size)
        assertEquals("> picked\n\nhi", quotes.composeForSend("hi"))
        assertTrue(quotes.quotes.value.isEmpty())
        assertEquals("plain", quotes.composeForSend("plain"))
    }

    @Test fun `chip label collapses whitespace`() {
        assertEquals("a b c", quoteChipLabel("  a\n\n b\tc "))
    }

    @Test fun `quote capture fires once and expires`() {
        var clock = 0L
        val capture = QuoteCapture(clock = { clock })
        assertFalse(capture.consume())
        capture.arm()
        assertTrue(capture.consume())
        assertFalse(capture.consume())
        capture.arm()
        clock += 5_000
        assertFalse(capture.consume())
    }
}
