package app.hapi.companion.feature.newsession

import kotlin.test.Test
import kotlin.test.assertEquals

class DirectorySplitTest {
    @Test
    fun `joins base and folder and keeps an empty folder empty`() {
        assertEquals("/home/kevin/projekte/app", NewSessionLogic.joinBaseDirectory("/home/kevin/projekte/", "app"))
        assertEquals("", NewSessionLogic.joinBaseDirectory("/home/kevin/projekte", "  "))
        assertEquals("/tmp", NewSessionLogic.joinBaseDirectory("/", "tmp"))
    }

    @Test
    fun `keeps the base below it and moves it to the parent otherwise`() {
        assertEquals(
            NewSessionLogic.DirectorySplit("/home/kevin/projekte", "app/web"),
            NewSessionLogic.splitDirectory("/home/kevin/projekte/app/web", "/home/kevin/projekte"),
        )
        assertEquals(
            NewSessionLogic.DirectorySplit("/home/kevin/projekte", ""),
            NewSessionLogic.splitDirectory("", "/home/kevin/projekte/"),
        )
        assertEquals(
            NewSessionLogic.DirectorySplit("/srv/other", "tool"),
            NewSessionLogic.splitDirectory("/srv/other/tool", "/home/kevin/projekte"),
        )
    }
}
