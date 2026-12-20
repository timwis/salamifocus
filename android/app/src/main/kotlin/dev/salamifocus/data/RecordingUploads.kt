package dev.salamifocus.data

import android.util.Log
import com.powersync.PowerSyncDatabase
import com.powersync.db.getLong
import com.powersync.db.getString
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.time.Instant
import kotlin.time.Duration.Companion.minutes

/** How an attempt to upload the waiting recordings ended. */
enum class UploadOutcome { DONE, TRY_AGAIN, SIGNED_OUT }

/**
 * Uploads voice capture recordings, separately from their captures' rows, in pieces the server can resume from.
 * A recording is waiting until the server says it holds all of it (its row in `recordings` syncs back), and the
 * phone keeps its own copy either way. Each attempt's outcome is kept in `recording_uploads`.
 */
class RecordingUploads(
    private val db: PowerSyncDatabase,
    private val recordings: Recordings,
    private val sessions: SessionStore,
    private val api: ServerApi,
) {
    // One upload at a time, even if a replaced job is still finishing its last request.
    private val uploading = Mutex()

    /** The captures whose recordings are on this phone, finished, and not yet held by the server. */
    fun waiting(): Flow<Set<String>> =
        combine(
            db.watch(
                "SELECT c.id FROM captures c LEFT JOIN recordings r ON r.id = c.id " +
                    "WHERE c.recording_type IS NOT NULL AND r.id IS NULL ORDER BY c.captured_at",
            ) { it.getString("id") },
            recordings.beingRecorded,
            // A recording can reach its place after its capture's row.
            recordings.kept,
        ) { ids, beingRecorded, _ -> ids.filter { it !in beingRecorded && recordings.file(it).exists() }.toSet() }

    /** Whether the server holds a capture's recording, starting from the database's current answer. */
    fun uploaded(captureId: String): Flow<Boolean> =
        db.watch("SELECT count(*) AS n FROM recordings WHERE id = ?", listOf(captureId)) { it.getLong("n") > 0 }
            .map { rows -> rows.single() }

    suspend fun uploadWaiting(): UploadOutcome = uploading.withLock {
        val session = sessions.session.value ?: return UploadOutcome.SIGNED_OUT
        val waiting = waiting().first()
        if (waiting.isEmpty()) return UploadOutcome.DONE
        // The server takes a recording only once it has its capture, whose row travels with the other changes.
        withTimeoutOrNull(2.minutes) { capturesWaitingToUpload(waiting).first { it.isEmpty() } }
        val ready = waiting - capturesWaitingToUpload(waiting).first()
        var outcome = if (ready.size == waiting.size) UploadOutcome.DONE else UploadOutcome.TRY_AGAIN
        for (captureId in ready) {
            try {
                attempted(captureId, error = null)
                upload(session, captureId, recordings.file(captureId))
                db.execute("DELETE FROM recording_uploads WHERE id = ?", listOf(captureId))
            } catch (e: CancellationException) {
                throw e
            } catch (e: SessionEndedException) {
                // Unless the user has signed in again since this attempt began, in which case that session is tried next.
                if (sessions.session.value != session) return UploadOutcome.TRY_AGAIN
                sessions.clear()
                attempted(captureId, error = "Sign in again to upload it.", count = false)
                return UploadOutcome.SIGNED_OUT
            } catch (e: RecordingRefusedException) {
                // Trying again would not help, so it waits with the reason shown.
                Log.w(TAG, "The server refused the recording of $captureId", e)
                attempted(captureId, error = e.message, count = false)
            } catch (e: IOException) {
                Log.i(TAG, "Could not upload the recording of $captureId", e)
                attempted(captureId, error = describe(e), count = false)
                outcome = UploadOutcome.TRY_AGAIN
            }
        }
        outcome
    }

    private suspend fun upload(session: Session, captureId: String, file: File) {
        val size = file.length()
        val sha256 = digest(file)
        var state = api.recordingUploadState(session, captureId)
        if (state.received) return
        // The server may say to start again (a piece went missing) or carry on from elsewhere; it never takes long.
        repeat(MAX_ROUNDS) {
            var offset = state.offset
            while (offset < size) {
                val piece = read(file, offset, minOf(PIECE_BYTES.toLong(), size - offset).toInt())
                offset = try {
                    api.appendToRecording(session, captureId, offset, piece)
                } catch (e: UploadOffsetException) {
                    e.offset
                }
            }
            try {
                api.finishRecording(session, captureId, size, sha256)
                return
            } catch (e: UploadOffsetException) {
                state = RecordingUploadState(e.offset, received = false)
            }
        }
        throw IOException("The server kept asking for the recording again.")
    }

    // Counts an attempt when it starts, and keeps why it failed.
    private suspend fun attempted(captureId: String, error: String?, count: Boolean = true) {
        db.writeTransaction { tx ->
            val attempts = tx.getOptional("SELECT attempts FROM recording_uploads WHERE id = ?", listOf(captureId)) { it.getLong("attempts") }
            val now = Instant.now().toString()
            if (attempts == null) {
                tx.execute(
                    "INSERT INTO recording_uploads (id, attempts, last_attempt_at, last_error) VALUES (?, ?, ?, ?)",
                    listOf(captureId, if (count) 1L else 0L, now, error),
                )
            } else if (count) {
                tx.execute(
                    "UPDATE recording_uploads SET attempts = ?, last_attempt_at = ? WHERE id = ?",
                    listOf(attempts + 1, now, captureId),
                )
            } else {
                tx.execute("UPDATE recording_uploads SET last_error = ? WHERE id = ?", listOf(error, captureId))
            }
        }
    }

    private fun capturesWaitingToUpload(captureIds: Set<String>): Flow<Set<String>> =
        db.watch(
            "SELECT DISTINCT json_extract(data, '\$.id') AS id FROM ps_crud WHERE json_extract(data, '\$.type') = 'captures'",
        ) { it.getString("id") }.map { ids -> ids.toSet().intersect(captureIds) }

    private suspend fun read(file: File, offset: Long, count: Int): ByteArray = withContext(Dispatchers.IO) {
        RandomAccessFile(file, "r").use { it.seek(offset); ByteArray(count).also(it::readFully) }
    }

    private suspend fun digest(file: File): String = withContext(Dispatchers.IO) {
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                sha.update(buffer, 0, read)
            }
        }
        sha.digest().joinToString("") { "%02x".format(it) }
    }

    // The app's own failures say what the server did; anything else is the connection.
    private fun describe(e: IOException): String = e.message?.takeIf { it.startsWith("The server") } ?: "Could not reach the server."

    private companion object {
        const val TAG = "RecordingUploads"
        // A minute of speech is about 480 KB, so a recording takes a few pieces and each is a point to resume from.
        const val PIECE_BYTES = 256 * 1024
        const val MAX_ROUNDS = 3
    }
}
