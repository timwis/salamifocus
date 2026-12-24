package dev.salamifocus.data

// The Actionable perspectives show the tasks that can be worked on now in a folder the user designates on the desktop,
// grouped by tag. This repeats domain/src/actionable.ts.

/** The parts of the user's life that each have an Actionable perspective, and the setting that holds each one's folder. */
enum class FolderScope(val column: String) {
    PERSONAL("personal_folder_id"),
    WORK("work_folder_id"),
}

/** The choice of the tasks with no tag, where a tag's id would be. */
const val UNTAGGED = "untagged"

data class Actionable(
    /** Whether a folder has been designated, or null until the settings have synced. */
    val designated: Boolean?,
    val groups: List<TaskGroup>,
    /** The tags to choose from: those with available tasks, the tags above them, and the one chosen. */
    val tags: List<PlacedTag>,
    /** Whether the tasks with no tag are a choice too. */
    val untagged: Boolean,
)

/**
 * What an Actionable perspective shows of these available tasks: a group for each tag in [tags], then one for the
 * tasks with none, so nothing available is hidden. With a tag [chosen], only it and the tags beneath it; with
 * [UNTAGGED], only the tasks with no tag.
 */
fun actionable(designated: Boolean?, tags: List<PlacedTag>, chosen: String?, tasks: List<ListedTask>): Actionable {
    val untagged = tasks.filter { it.tags.isEmpty() }
    val shown = when (chosen) {
        null -> tags
        UNTAGGED -> emptyList()
        else -> tags.branch(chosen)
    }
    val groups = groupByTag(shown, tasks).toMutableList()
    if (untagged.isNotEmpty() && (chosen == null || chosen == UNTAGGED)) groups += TaskGroup(null, untagged)
    val used = tasks.flatMapTo(HashSet()) { task -> task.tags.map { it.id } }
    return Actionable(
        designated = designated,
        groups = groups,
        tags = tags.filter { tag -> tags.branch(tag.id).any { it.id in used || it.id == chosen } },
        untagged = untagged.isNotEmpty() || chosen == UNTAGGED,
    )
}
