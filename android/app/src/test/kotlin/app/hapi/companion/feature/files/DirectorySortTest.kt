package app.hapi.companion.feature.files

import app.hapi.protocol.wire.DirectoryEntry
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Web `directory-sort.test.ts` twin (subset). */
class DirectorySortTest {

    private fun file(name: String, size: Long? = null, modified: Long? = null) = DirectoryEntry(name, "file", size, modified)
    private fun dir(name: String) = DirectoryEntry(name, "directory")

    private fun names(entries: List<DirectoryEntry>) = entries.map { it.name }

    @Test
    fun `name order is natural, case-insensitive and keeps folders first`() {
        val entries = listOf(file("file10"), dir("b"), file("File2"), dir("A"), file("file1"))
        assertEquals(listOf("A", "b", "file1", "File2", "file10"), names(sortDirectoryEntries(entries, DirectorySort())))
        assertEquals(
            listOf("b", "A", "file10", "File2", "file1"),
            names(sortDirectoryEntries(entries, DirectorySort(DirectorySort.Field.Name, ascending = false))),
        )
    }

    @Test
    fun `missing sizes and times sink last in both directions`() {
        val entries = listOf(file("a", size = 5), file("b"), file("c", size = 1))
        assertEquals(listOf("c", "a", "b"), names(sortDirectoryEntries(entries, DirectorySort(DirectorySort.Field.Size, true))))
        assertEquals(listOf("a", "c", "b"), names(sortDirectoryEntries(entries, DirectorySort(DirectorySort.Field.Size, false))))
        val dated = listOf(file("old", modified = 1), file("new", modified = 9), file("none"))
        assertEquals(listOf("new", "old", "none"), names(sortDirectoryEntries(dated, DirectorySort(DirectorySort.Field.Modified, false))))
    }

    @Test
    fun `folders sorted by size fall back to their names`() {
        val entries = listOf(dir("z"), dir("a"), file("f", size = 1))
        assertEquals(listOf("a", "z", "f"), names(sortDirectoryEntries(entries, DirectorySort(DirectorySort.Field.Size, false))))
    }

    @Test
    fun `natural compare treats leading zeros by value`() {
        assertTrue(compareNatural("v2", "v10") < 0)
        assertEquals(0, compareNatural("ABC", "abc"))
        assertTrue(compareNatural("a", "ab") < 0)
    }
}
