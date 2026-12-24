package dev.salamifocus.data

import com.powersync.PowerSyncDatabase
import com.powersync.db.getLong
import com.powersync.db.getString
import com.powersync.db.getStringOptional
import com.powersync.db.schema.Column
import com.powersync.db.schema.Index
import com.powersync.db.schema.IndexedColumn
import com.powersync.db.schema.Schema
import com.powersync.db.schema.Table
import com.powersync.db.schema.TableOptions
import com.powersync.db.schema.TrackPreviousValuesOptions
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

// Rows carry their operation in _metadata, and updates send the values they
// replaced, so the server can attribute changes and later detect conflicts.
private val synced = TableOptions(
    trackMetadata = true,
    trackPreviousValues = TrackPreviousValuesOptions(onlyWhenChanged = true),
    ignoreEmptyUpdates = true,
)

val AppSchema = Schema(
    listOf(
        Table(
            name = "tasks",
            columns = listOf(
                Column.text("title"),
                Column.text("created_at"),
                Column.text("project_id"),
                Column.text("parent_id"),
                Column.text("position"),
                Column.text("note"),
                Column.text("completed_at"),
                Column.text("dropped_at"),
                Column.text("deleted_at"),
                Column.text("defer_until"),
                Column.text("due_at"),
                Column.integer("flagged"),
                Column.text("repeat_mode"),
                Column.text("repeat_time_zone"),
                Column.integer("repeat_day"),
            ),
            indexes = listOf(Index("parent", listOf(IndexedColumn.ascending("parent_id")))),
            options = synced,
        ),
        Table(
            name = "projects",
            columns = listOf(
                Column.text("name"),
                Column.text("status"),
                Column.text("folder_id"),
                Column.text("dropped_at"),
                Column.text("deleted_at"),
                Column.text("defer_until"),
                Column.text("due_at"),
            ),
            options = synced,
        ),
        Table(
            name = "tags",
            columns = listOf(Column.text("name"), Column.text("parent_id"), Column.text("position"), Column.text("deleted_at")),
            options = synced,
        ),
        Table(
            name = "folders",
            columns = listOf(Column.text("name"), Column.text("parent_id"), Column.text("deleted_at")),
            options = synced,
        ),
        // A single row, created by the server.
        Table(name = "settings", columns = listOf(Column.text("personal_folder_id"), Column.text("work_folder_id")), options = synced),
        Table(
            name = "captures",
            columns = listOf(Column.text("task_id"), Column.text("text"), Column.text("recording_type"), Column.text("captured_at")),
            // Indexed by task, since the Inbox looks up each task's recording.
            indexes = listOf(Index("task", listOf(IndexedColumn.ascending("task_id")))),
            options = synced,
        ),
        // Written by the server once a voice capture's recording has arrived whole; the id is the capture's.
        Table(
            name = "recordings",
            columns = listOf(Column.integer("size"), Column.text("sha256"), Column.text("received_at")),
            options = synced,
        ),
        // Written by the server: a voice capture's original transcript, or why transcribing it has failed so far.
        Table(
            name = "transcriptions",
            columns = listOf(Column.text("text"), Column.text("transcribed_at"), Column.text("failure"), Column.text("failed_at")),
            options = synced,
        ),
        // This phone's attempts to upload each recording, kept until the recording has arrived. Never synced.
        Table.localOnly(
            name = "recording_uploads",
            columns = listOf(Column.integer("attempts"), Column.text("last_attempt_at"), Column.text("last_error")),
        ),
        Table(
            name = "task_tags",
            columns = listOf(Column.text("task_id"), Column.text("tag_id")),
            // Indexed by task, since the Inbox checks each task for a tag.
            indexes = listOf(Index("task", listOf(IndexedColumn.ascending("task_id")))),
            options = synced,
        ),
    ),
)

/** Names of logical operations; these match domain/src/operations.ts. */
object OperationName {
    const val CAPTURE_TEXT = "capture_text"
    const val CAPTURE_VOICE = "capture_voice"
    const val COMPLETE_TASK = "complete_task"
    const val REOPEN_TASK = "reopen_task"
}

/** `at` is when the operation was performed, which can be long before it is written or uploaded. */
fun operationMetadata(op: String, opId: String = UUID.randomUUID().toString(), at: Instant = Instant.now()): String =
    buildJsonObject {
        put("op_id", opId)
        put("op", op)
        put("at", at.stored())
    }.toString()

// Always three fraction digits, like JavaScript's toISOString(), so stored times sort as text.
private val timestamp = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

fun Instant.stored(): String = timestamp.format(this)

/** Reads a stored time, whether this phone or the server wrote it. */
fun storedTime(value: String): Instant = Instant.parse(value.replace(' ', 'T'))

private val titleTime = DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm", Locale.ENGLISH)

/** What a voice capture is called until its words are known: when it was made, on this phone's clock. */
fun voiceCaptureTitle(capturedAt: Instant): String = "Voice capture, ${titleTime.format(capturedAt.atZone(ZoneId.systemDefault()))}"

/** The title a voice capture takes from its transcript, or null when nothing was heard. This repeats domain/src/titles.ts. */
fun titleFromTranscript(transcript: String): String? {
    val title = transcript.replace(Regex("\\s+"), " ").trim()
    return title.takeIf { Regex("[\\p{L}\\p{N}]").containsMatchIn(it) }
}

/**
 * [recordingId] is the capture id of a voice capture's recording, and null for other tasks. [recordingUploadError]
 * says why the last attempt to upload the recording failed. Once the server has the recording, [transcript] is what
 * it was heard to say (empty when nothing was), or [transcriptionFailure] why transcribing it has failed so far.
 */
data class InboxTask(
    val id: String,
    val title: String,
    val waitingToUpload: Boolean,
    val recordingId: String?,
    val recordingUploadError: String?,
    val recordingArrived: Boolean,
    val transcript: String?,
    val transcriptionFailure: String?,
)

// Whether a local change to the task with this id has not uploaded yet. The
// subquery does not depend on the row, so SQLite reads the queue once per query.
private fun waitingToUploadSql(idExpression: String) =
    "$idExpression IN (SELECT json_extract(data, '\$.id') FROM ps_crud WHERE json_extract(data, '\$.type') = 'tasks')"

// Whether a task (aliased t) is in the Inbox: unfinished, not dropped or deleted, and still lacking a project or a
// tag. This repeats the Inbox rule in domain/src/inbox.ts.
private const val IN_INBOX =
    "$OPEN AND (t.project_id IS NULL OR NOT EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id))"

class Tasks(private val db: PowerSyncDatabase) {
    /**
     * Saves typed text as a new Inbox task, keeping the text exactly as typed
     * as its original capture. Returns once it is stored on this phone.
     */
    suspend fun captureText(text: String): String {
        require(text.isNotBlank()) { "There is nothing to capture." }
        val taskId = UUID.randomUUID().toString()
        val now = Instant.now().stored()
        val metadata = operationMetadata(OperationName.CAPTURE_TEXT)
        db.writeTransaction { tx ->
            tx.execute(
                "INSERT INTO tasks (id, title, created_at, _metadata) VALUES (?, ?, ?, ?)",
                listOf(taskId, text.trim(), now, metadata),
            )
            tx.execute(
                "INSERT INTO captures (id, task_id, text, captured_at, _metadata) VALUES (?, ?, ?, ?, ?)",
                listOf(UUID.randomUUID().toString(), taskId, text, now, metadata),
            )
        }
        return taskId
    }

    /**
     * Gives the recording of a voice capture its Inbox task, unless it already
     * has one. Returns the task's id once it is stored on this phone.
     */
    suspend fun captureVoice(captureId: String, recordingType: String, capturedAt: Instant): String =
        db.writeTransaction { tx ->
            tx.getOptional("SELECT task_id FROM captures WHERE id = ?", listOf(captureId)) { it.getString("task_id") }
                ?: UUID.randomUUID().toString().also { taskId ->
                    val now = capturedAt.stored()
                    val metadata = operationMetadata(OperationName.CAPTURE_VOICE, at = capturedAt)
                    tx.execute(
                        "INSERT INTO tasks (id, title, created_at, _metadata) VALUES (?, ?, ?, ?)",
                        listOf(taskId, voiceCaptureTitle(capturedAt), now, metadata),
                    )
                    tx.execute(
                        "INSERT INTO captures (id, task_id, recording_type, captured_at, _metadata) VALUES (?, ?, ?, ?, ?)",
                        listOf(captureId, taskId, recordingType, now, metadata),
                    )
                }
        }

    /**
     * Unfinished tasks, not dropped or deleted, still lacking a project or a tag, newest first, so
     * fresh captures and their upload state are in view. This repeats the
     * Inbox rule in domain/src/inbox.ts.
     */
    fun inbox(): Flow<List<InboxTask>> =
        db.watch(
            "SELECT t.id, t.title, ${waitingToUploadSql("t.id")} AS waiting, c.id AS recording_id, " +
                "u.last_error AS recording_upload_error, r.id IS NOT NULL AS recording_arrived, " +
                "tr.text AS transcript, tr.failure AS transcription_failure FROM tasks t " +
                "LEFT JOIN captures c ON c.task_id = t.id AND c.recording_type IS NOT NULL LEFT JOIN recording_uploads u ON u.id = c.id " +
                "LEFT JOIN recordings r ON r.id = c.id LEFT JOIN transcriptions tr ON tr.id = c.id " +
                "WHERE $IN_INBOX ORDER BY t.created_at DESC, t.id DESC",
        ) { cursor ->
            InboxTask(
                id = cursor.getString("id"),
                title = cursor.getString("title"),
                waitingToUpload = cursor.getLong("waiting") != 0L,
                recordingId = cursor.getStringOptional("recording_id"),
                recordingUploadError = cursor.getStringOptional("recording_upload_error"),
                recordingArrived = cursor.getLong("recording_arrived") != 0L,
                transcript = cursor.getStringOptional("transcript"),
                transcriptionFailure = cursor.getStringOptional("transcription_failure"),
            )
        }

    /** Whether a task still has changes waiting to upload, starting from the database's current answer. */
    fun waitingToUpload(taskId: String): Flow<Boolean> =
        db.watch("SELECT ${waitingToUploadSql("?")} AS waiting", listOf(taskId)) { cursor -> cursor.getLong("waiting") != 0L }
            .map { rows -> rows.single() }

    /** How many local transactions are still waiting to upload. */
    /**
     * Of these voice captures, those whose recordings the server holds and whose tasks have left the Inbox. One completed
     * in the last few minutes is not among them, since undoing that brings it back.
     */
    fun processedRecordings(captureIds: List<String>): Flow<List<String>> =
        db.watch(
            "SELECT c.id FROM captures c JOIN recordings r ON r.id = c.id LEFT JOIN tasks t ON t.id = c.task_id " +
                "WHERE c.id IN (SELECT value FROM json_each(?)) AND (t.id IS NULL OR NOT ($IN_INBOX)) " +
                "AND (t.completed_at IS NULL OR julianday(t.completed_at) < julianday('now', '-5 minutes'))",
            listOf(JsonArray(captureIds.map(::JsonPrimitive)).toString()),
        ) { it.getString("id") }

    fun pendingUploads(): Flow<Long> =
        db.watch("SELECT count(DISTINCT tx_id) AS pending FROM ps_crud") { cursor -> cursor.getLong("pending") }
            .map { rows -> rows.firstOrNull() ?: 0L }
}
