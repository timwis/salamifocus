package dev.salamifocus.data

import com.powersync.PowerSyncDatabase
import com.powersync.db.SqlCursor
import com.powersync.db.getLongOptional
import com.powersync.db.getString
import com.powersync.db.getStringOptional
import com.powersync.db.internal.PowerSyncTransaction
import java.time.DateTimeException
import java.time.Instant
import java.time.ZoneId

/** The unfinished work beneath a task, which would be finished along with it. */
data class Inside(
    val unfinished: Int,
    /** How many of those repeat, and would stop. */
    val repeating: Int,
)

/**
 * Completing tasks, and taking a completion back. The server works out for itself what each does besides the task
 * asked for (server/src/application/operations.ts); the phone writes its own copy so that it shows at once, offline too.
 */
class Completion(private val db: PowerSyncDatabase, private val clock: () -> Instant = Instant::now) {
    /**
     * Completes a task and the unfinished tasks beneath it, in one operation; completing a repeating one creates its
     * next occurrence. With tasks beneath it and no [confirmed], nothing is written and this says what there is.
     */
    suspend fun complete(taskId: String, confirmed: Boolean = false): Inside? = db.writeTransaction { tx ->
        val repeats = tx.getOptional("SELECT repeat_mode FROM tasks t WHERE id = ? AND $OPEN", listOf(taskId)) { it.getStringOptional("repeat_mode") != null }
            ?: return@writeTransaction null
        val beneath = tx.getAll(
            // Nothing beneath a dropped or deleted task is still to do.
            "WITH RECURSIVE beneath(id) AS (SELECT id FROM tasks WHERE parent_id = ? AND dropped_at IS NULL AND deleted_at IS NULL " +
                "UNION SELECT t.id FROM tasks t JOIN beneath b ON t.parent_id = b.id WHERE t.dropped_at IS NULL AND t.deleted_at IS NULL) " +
                "SELECT id, repeat_mode FROM tasks WHERE id IN (SELECT id FROM beneath) AND id != ? AND completed_at IS NULL",
            listOf(taskId, taskId),
        ) { it.getString("id") to (it.getStringOptional("repeat_mode") != null) }
        if (beneath.isNotEmpty() && !confirmed) {
            // A repeating task carries the repeats beneath it on in its next occurrence.
            return@writeTransaction Inside(beneath.size, repeating = if (repeats) 0 else beneath.count { (_, repeats) -> repeats })
        }
        val completedAt = clock()
        val metadata = operationMetadata(OperationName.COMPLETE_TASK, at = completedAt)
        // The task itself comes first: the server reads the operation from it.
        for (id in listOf(taskId) + beneath.map { (id) -> id }) {
            tx.execute("UPDATE tasks SET completed_at = ?, _metadata = ? WHERE id = ?", listOf(completedAt.stored(), metadata, id))
        }
        // One kept when an earlier completion was undone is still the next occurrence.
        if (!exists(tx, successorId(taskId))) successor(tx, taskId, completedAt).forEach { create(tx, it, completedAt, metadata) }
        null
    }

    /**
     * Marks a task just completed unfinished again, and takes its next occurrence away unless something has been done
     * to it since. Tasks completed along with it stay completed.
     */
    suspend fun undo(taskId: String) = db.writeTransaction { tx ->
        val completedAt = tx.getOptional("SELECT completed_at FROM tasks WHERE id = ? AND completed_at IS NOT NULL", listOf(taskId)) { it.getString("completed_at") }
            ?: return@writeTransaction
        val metadata = operationMetadata(OperationName.REOPEN_TASK)
        val created = successor(tx, taskId, storedTime(completedAt))
        val untouched = created.isNotEmpty() && created.toSet() == untouchedTree(tx, created.first().id)
        tx.execute("UPDATE tasks SET completed_at = NULL, _metadata = ? WHERE id = ?", listOf(metadata, taskId))
        if (!untouched) return@writeTransaction
        for (id in created.map { it.id }) {
            tx.execute("UPDATE task_tags SET _deleted = TRUE, _metadata = ? WHERE task_id = ?", listOf(metadata, id))
            tx.execute("UPDATE tasks SET _deleted = TRUE, _metadata = ? WHERE id = ?", listOf(metadata, id))
        }
    }

    /** What completing a task at a time creates; nothing when it does not repeat. */
    private fun successor(tx: PowerSyncTransaction, taskId: String, completedAt: Instant): List<Occurrence> {
        val task = tx.getOptional("$OCCURRENCES WHERE t.id = ?", listOf(taskId), ::occurrence) ?: return emptyList()
        val zone = try {
            ZoneId.of(task.repeatTimeZone ?: return emptyList())
        } catch (_: DateTimeException) {
            // A zone newer than this phone's Android: the next occurrence shows once the server has worked it out.
            return emptyList()
        }
        val rule = RepeatRule(fixed = task.repeatMode == "fixed", zone = zone, day = task.repeatDay)
        // As on the server, a task in no project is copied alone.
        val beneath = if (task.projectId == null) emptyList() else tx.getAll("$OCCURRENCES WHERE t.id IN ($BENEATH) AND t.id != ?", listOf(taskId, taskId)) {
            Beneath(occurrence(it), leftBehind = it.getStringOptional("dropped_at") != null || it.getStringOptional("deleted_at") != null)
        }
        return planSuccessor(task, rule, beneath, completedAt)
    }

    /** A next occurrence and everything beneath it, to compare with what was created; null if it is no longer untouched. */
    private fun untouchedTree(tx: PowerSyncTransaction, id: String): Set<Occurrence>? {
        val tree = tx.getAll("$OCCURRENCES WHERE t.id = ? OR t.id IN ($BENEATH)", listOf(id, id)) {
            val touched = listOf("completed_at", "dropped_at", "deleted_at").any { column -> it.getStringOptional(column) != null } || it.getLongOptional("flagged") == 1L
            occurrence(it) to touched
        }
        if (tree.any { (_, touched) -> touched }) return null
        // Its own place in the list is the server's to decide, so moving it is not a change.
        return tree.mapTo(HashSet()) { (task) -> if (task.id == id) task.copy(position = null) else task }
    }

    private fun create(tx: PowerSyncTransaction, task: Occurrence, createdAt: Instant, metadata: String) {
        tx.execute(
            "INSERT INTO tasks (id, title, note, project_id, parent_id, position, created_at, defer_until, due_at, repeat_mode, repeat_time_zone, repeat_day, _metadata) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            listOf(
                task.id, task.title, task.note, task.projectId, task.parentId, task.position, createdAt.stored(),
                task.deferUntil?.stored(), task.dueAt?.stored(), task.repeatMode, task.repeatTimeZone, task.repeatDay, metadata,
            ),
        )
        for (tagId in task.tagIds) {
            tx.execute("INSERT INTO task_tags (id, task_id, tag_id, _metadata) VALUES (?, ?, ?, ?)", listOf(occurrenceTagId(task.id, tagId), task.id, tagId, metadata))
        }
    }

    private fun exists(tx: PowerSyncTransaction, taskId: String): Boolean =
        tx.getOptional("SELECT id FROM tasks WHERE id = ?", listOf(taskId)) { it.getString("id") } != null

    private companion object {
        /** The ids of the tasks beneath the one given, to any depth. */
        const val BENEATH =
            "WITH RECURSIVE beneath(id) AS (SELECT id FROM tasks WHERE parent_id = ? UNION SELECT c.id FROM tasks c JOIN beneath b ON c.parent_id = b.id) SELECT id FROM beneath"

        const val OCCURRENCES = "SELECT t.*, $TAG_IDS AS tag_ids FROM tasks t"

        fun occurrence(row: SqlCursor) = Occurrence(
            id = row.getString("id"),
            title = row.getString("title"),
            note = row.getStringOptional("note").orEmpty(),
            projectId = row.getStringOptional("project_id"),
            parentId = row.getStringOptional("parent_id"),
            position = row.getStringOptional("position"),
            deferUntil = row.getStringOptional("defer_until")?.let(::storedTime),
            dueAt = row.getStringOptional("due_at")?.let(::storedTime),
            repeatMode = row.getStringOptional("repeat_mode"),
            repeatTimeZone = row.getStringOptional("repeat_time_zone"),
            repeatDay = row.getLongOptional("repeat_day")?.toInt(),
            tagIds = tagIds(row),
        )
    }
}
