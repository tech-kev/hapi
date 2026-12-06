package app.hapi.companion.feature.files

import app.hapi.protocol.wire.DirectoryEntry

/** Browse sort (web `directory-sort.ts`): field and direction. */
data class DirectorySort(val field: Field = Field.Name, val ascending: Boolean = true) {
    enum class Field { Name, Modified, Size }
}

/**
 * Natural, case-insensitive name order (`file2` < `file10`), the twin of the
 * web's `Intl.Collator(locale, {numeric: true, sensitivity: 'base'})`.
 */
internal fun compareNatural(left: String, right: String): Int {
    var i = 0
    var j = 0
    while (i < left.length && j < right.length) {
        val a = left[i]
        val b = right[j]
        if (a.isDigit() && b.isDigit()) {
            var endA = i
            while (endA < left.length && left[endA].isDigit()) endA++
            var endB = j
            while (endB < right.length && right[endB].isDigit()) endB++
            val numA = left.substring(i, endA).trimStart('0')
            val numB = right.substring(j, endB).trimStart('0')
            if (numA.length != numB.length) return numA.length - numB.length
            val cmp = numA.compareTo(numB)
            if (cmp != 0) return cmp
            i = endA
            j = endB
        } else {
            val cmp = a.lowercaseChar().compareTo(b.lowercaseChar())
            if (cmp != 0) return cmp
            i++
            j++
        }
    }
    return (left.length - i) - (right.length - j)
}

/** Missing values sink last whatever the direction (web `compareOptionalNumbers`). */
private fun compareOptional(left: Long?, right: Long?, ascending: Boolean): Int = when {
    left == null && right == null -> 0
    left == null -> 1
    right == null -> -1
    ascending -> left.compareTo(right)
    else -> right.compareTo(left)
}

/** Web `sortDirectoryEntries`: folders first; folders sorted by size fall back to name. */
fun sortDirectoryEntries(entries: List<DirectoryEntry>, sort: DirectorySort): List<DirectoryEntry> =
    entries.sortedWith { left, right ->
        val leftDir = left.type == "directory"
        val rightDir = right.type == "directory"
        when {
            leftDir != rightDir -> if (leftDir) -1 else 1
            sort.field == DirectorySort.Field.Name ->
                compareNatural(left.name, right.name).let { if (sort.ascending) it else -it }
            sort.field == DirectorySort.Field.Size && leftDir -> compareNatural(left.name, right.name)
            else -> {
                val value = { entry: DirectoryEntry ->
                    if (sort.field == DirectorySort.Field.Size) entry.size else entry.modified
                }
                compareOptional(value(left), value(right), sort.ascending)
                    .takeIf { it != 0 } ?: compareNatural(left.name, right.name)
            }
        }
    }
