package dev.salamifocus.data

import com.powersync.PowerSyncDatabase
import com.powersync.db.getLong
import com.powersync.db.getString
import com.powersync.db.getStringOptional
import com.powersync.db.internal.ConnectionContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.transformLatest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import java.time.Duration
import java.time.Instant

/** An unfinished task as a list shows it. */
data class ListedTask(
    val id: String,
    val title: String,
    val projectName: String?,
    /** In the desktop sidebar's order. */
    val tags: List<PlacedTag>,
    val unavailable: List<Unavailable>,
    /** The latest defer date among the task and what it is in, which may have passed. */
    val deferredUntil: Instant?,
    /** The earliest due date among the task and what it is in. */
    val dueBy: Instant?,
    val overdue: Boolean,
    val repeats: Boolean,
)

/** Reads a stored time, whether this phone or the server wrote it. */
fun storedTime(value: String): Instant = Instant.parse(value.replace(' ', 'T'))

/**
 * The lists the phone shows, worked out from local data alone. Each is a flow that gives the list again when the data
 * changes, and when the clock passes a date that changes it.
 */
class Lists(private val db: PowerSyncDatabase, private val clock: () -> Instant = Instant::now) {
    /** Every tag, in the desktop sidebar's order. */
    fun tags(): Flow<List<PlacedTag>> = watch({ tx -> readTags(tx) to emptyList() }) { tags, _ -> tags }

    /**
     * The unfinished tasks carrying a tag or any tag beneath it, available or not, grouped by tag, oldest first: what
     * selecting the tag on the desktop shows.
     */
    fun tagged(tagId: String): Flow<List<TaskGroup>> =
        watch({ tx ->
            val branch = readTags(tx).branch(tagId)
            val ids = JsonArray(branch.map { JsonPrimitive(it.id) }).toString()
            branch to readTasks(tx, "t.id IN (SELECT tt.task_id FROM task_tags tt WHERE tt.tag_id IN (SELECT value FROM json_each(?)))", ids)
        }) { branch, tasks -> groupByTag(branch, tasks) }

    /** What an Actionable perspective shows, with a tag [chosen], [UNTAGGED], or null for everything. */
    fun actionable(scope: FolderScope, chosen: String?): Flow<Actionable> =
        watch({ tx ->
            val designated = tx.getOptional("SELECT ${scope.column} IS NOT NULL AS designated FROM settings", emptyList()) { it.getLong("designated") != 0L }
            val inFolder = "t.project_id IN (SELECT pr.id FROM projects pr WHERE pr.deleted_at IS NULL AND pr.folder_id IN (" +
                "WITH RECURSIVE inside(id) AS (SELECT f.id FROM folders f JOIN settings s ON s.${scope.column} = f.id WHERE f.deleted_at IS NULL " +
                "UNION SELECT f.id FROM folders f JOIN inside ON f.parent_id = inside.id WHERE f.deleted_at IS NULL) SELECT id FROM inside))"
            (designated to readTags(tx)) to readTasks(tx, inFolder)
        }) { (designated, tags), tasks -> actionable(designated, tags, chosen, tasks.filter { it.unavailable.isEmpty() }) }

    /** What [view] makes of the tasks [read] finds, and of whatever else it read along with them. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <R, T> watch(read: (ConnectionContext) -> Pair<R, List<TaskRow>>, view: (R, List<ListedTask>) -> T): Flow<T> =
        db.onChange(TABLES, triggerImmediately = true)
            .conflate()
            .map { db.readTransaction { tx -> read(tx) } }
            .transformLatest { (found, tasks) ->
                val dates = tasks.flatMap { listOfNotNull(it.deferredUntil, it.dueBy) }
                while (true) {
                    val now = clock()
                    emit(view(found, tasks.map { it.at(now) }))
                    val next = dates.filter { it > now }.minOrNull() ?: break
                    delay(Duration.between(now, next).toMillis() + 1)
                }
            }
            .distinctUntilChanged()
            .flowOn(Dispatchers.Default)

    private fun readTags(tx: ConnectionContext): List<PlacedTag> =
        placeTags(
            tx.getAll("SELECT id, name, parent_id, position FROM tags WHERE deleted_at IS NULL", emptyList()) {
                Tag(it.getString("id"), it.getString("name"), it.getStringOptional("parent_id"), it.getStringOptional("position"))
            },
        )

    /** The unfinished tasks (aliased t) that meet a condition, oldest first. */
    private fun readTasks(tx: ConnectionContext, condition: String, vararg parameters: String): List<TaskRow> {
        val tags = readTags(tx)
        return tx.getAll(
            "SELECT t.id, t.title, t.repeat_mode, p.name AS project_name, p.status AS project_status, $UNFINISHED_CHILDREN AS unfinished_children, " +
                "$DEFERRED_UNTIL AS deferred_until, $DUE_BY AS due_by, " +
                "(SELECT json_group_array(tt.tag_id) FROM task_tags tt WHERE tt.task_id = t.id) AS tag_ids " +
                "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE $OPEN AND $condition ORDER BY t.created_at, t.id",
            parameters.toList(),
        ) { cursor ->
            val tagIds = Json.decodeFromString<Set<String>>(cursor.getString("tag_ids"))
            TaskRow(
                id = cursor.getString("id"),
                title = cursor.getString("title"),
                projectName = cursor.getStringOptional("project_name"),
                projectStatus = cursor.getStringOptional("project_status"),
                tags = tags.filter { it.id in tagIds },
                unfinishedChildren = cursor.getLong("unfinished_children"),
                deferredUntil = cursor.getStringOptional("deferred_until")?.let(::storedTime),
                dueBy = cursor.getStringOptional("due_by")?.let(::storedTime),
                repeats = cursor.getStringOptional("repeat_mode") != null,
            )
        }
    }

    private data class TaskRow(
        val id: String,
        val title: String,
        val projectName: String?,
        val projectStatus: String?,
        val tags: List<PlacedTag>,
        val unfinishedChildren: Long,
        val deferredUntil: Instant?,
        val dueBy: Instant?,
        val repeats: Boolean,
    ) {
        /** The task as it stands at a time. One is overdue from the moment it is due. */
        fun at(now: Instant) = ListedTask(
            id = id,
            title = title,
            projectName = projectName,
            tags = tags,
            unavailable = unavailability(unfinishedChildren, deferredUntil, projectStatus, now),
            deferredUntil = deferredUntil,
            dueBy = dueBy,
            overdue = dueBy != null && dueBy <= now,
            repeats = repeats,
        )
    }

    private companion object {
        val TABLES = setOf("tasks", "projects", "folders", "tags", "task_tags", "settings")
    }
}
