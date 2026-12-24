package dev.salamifocus.data

import com.powersync.db.SqlCursor
import com.powersync.db.getString
import kotlinx.serialization.json.Json

// How tags nest and group tasks. This repeats domain/src/tags.ts.

/** SQL for the ids of the tags on a task (aliased t), which [tagIds] reads from a column of that name. */
const val TAG_IDS = "(SELECT json_group_array(tt.tag_id) FROM task_tags tt WHERE tt.task_id = t.id)"

fun tagIds(row: SqlCursor): Set<String> = Json.decodeFromString(row.getString("tag_ids"))

data class Tag(val id: String, val name: String, val parentId: String?, val position: String?)

/** A tag with the names from the top-level tag down to it. */
data class PlacedTag(val id: String, val path: List<String>) {
    val name get() = path.last()

    /** 1 at the top level. */
    val depth get() = path.size
}

private val siblingOrder = compareBy<Tag, String?>(nullsLast()) { it.position }.thenBy { it.id }

/**
 * Every tag in the desktop sidebar's order, each before those beneath it. A tag whose parent is missing (or that is
 * caught in a cycle) is at the top level rather than hidden.
 */
fun placeTags(tags: List<Tag>): List<PlacedTag> {
    val ordered = tags.sortedWith(siblingOrder)
    val ids = tags.mapTo(HashSet()) { it.id }
    val children = ordered.groupBy { tag -> tag.parentId?.takeIf { it in ids } }
    val placed = LinkedHashMap<String, PlacedTag>()
    fun place(tag: Tag, above: List<String>) {
        if (tag.id in placed) return
        val path = above + tag.name
        placed[tag.id] = PlacedTag(tag.id, path)
        children[tag.id].orEmpty().forEach { place(it, path) }
    }
    children[null].orEmpty().forEach { place(it, emptyList()) }
    ordered.forEach { place(it, emptyList()) }
    return placed.values.toList()
}

/** A tag and every tag beneath it, from tags placed by [placeTags]. Empty if it is not among them. */
fun List<PlacedTag>.branch(tagId: String): List<PlacedTag> {
    val start = indexOfFirst { it.id == tagId }
    if (start == -1) return emptyList()
    return listOf(this[start]) + drop(start + 1).takeWhile { it.depth > this[start].depth }
}

/** Tasks shown together under a tag, or, with none, those that have no tag. */
data class TaskGroup(val tag: PlacedTag?, val tasks: List<ListedTask>)

/** One group per tag that has tasks. A task with several of the tags appears under each; every appearance is the same task. */
fun groupByTag(tags: List<PlacedTag>, tasks: List<ListedTask>): List<TaskGroup> =
    tags.map { tag -> TaskGroup(tag, tasks.filter { tag in it.tags }) }.filter { it.tasks.isNotEmpty() }
