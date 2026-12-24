package dev.salamifocus.data

import android.content.Context
import android.system.Os
import android.system.OsConstants
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.time.Instant
import java.util.UUID

/** The type of audio this phone records: AAC in ADTS frames. */
const val RECORDING_TYPE = "audio/aac"

/** A recording that has not been given its Inbox entry yet, and the file it is being written to. */
class UnaddedRecording(val captureId: String, val capturedAt: Instant, val file: File)

/**
 * The recordings of voice captures, each named after its capture. They are kept
 * in the app's files, not its cache, so nothing but the app removes them.
 */
class Recordings(context: Context, private val tasks: Tasks) {
    private val directory = File(context.filesDir, "recordings")

    // A recording starts here and is moved out once it has its Inbox entry, so
    // one found here was cut off before that, and deleting a task never brings
    // it back.
    private val unaddedDirectory = File(directory, "unadded")

    private val moved = MutableStateFlow(0)

    /** Changes whenever a recording reaches [file], which can be after its Inbox entry appears, or is deleted from there. */
    val kept: StateFlow<Int> = moved.asStateFlow()

    /** The captures whose recordings are still being written or saved, which must not be uploaded yet. */
    val beingRecorded = MutableStateFlow<Set<String>>(emptySet())

    /** Where a recording is once it has its Inbox entry. */
    fun file(captureId: String): File = File(directory, "$captureId.aac")

    /** Where a recording is now, whether or not it has its Inbox entry. */
    fun locate(recording: UnaddedRecording): File = if (recording.file.exists()) recording.file else file(recording.captureId)

    fun create(): UnaddedRecording {
        unaddedDirectory.mkdirs()
        val captureId = UUID.randomUUID().toString()
        val capturedAt = Instant.now()
        return UnaddedRecording(captureId, capturedAt, File(unaddedDirectory, "${captureId}_${capturedAt.toEpochMilli()}.aac"))
    }

    /** Gives a recording its Inbox entry, unless it already has one. It may still be being written to. */
    suspend fun addToInbox(recording: UnaddedRecording) {
        tasks.captureVoice(recording.captureId, RECORDING_TYPE, recording.capturedAt)
        withContext(Dispatchers.IO) {
            val destination = file(recording.captureId)
            if (!destination.exists()) {
                if (!recording.file.renameTo(destination)) throw IOException("Could not keep the recording.")
                moved.update { it + 1 }
            }
            sync(directory)
        }
    }

    /** Returns once the recording's bytes would survive the phone losing power. */
    suspend fun flush(file: File) = withContext(Dispatchers.IO) { FileInputStream(file).use { it.fd.sync() } }

    /** The recordings left without an Inbox entry. Only safe to recover those listed before any new recording starts. */
    fun unadded(): List<UnaddedRecording> = unaddedDirectory.listFiles().orEmpty().mapNotNull { file ->
        val (captureId, millis) = file.name.removeSuffix(".aac").split('_').takeIf { it.size == 2 } ?: return@mapNotNull null
        UnaddedRecording(captureId, Instant.ofEpochMilli(millis.toLongOrNull() ?: return@mapNotNull null), file)
    }

    /** Gives each recording cut off before it reached the Inbox its entry now. */
    suspend fun recover(recordings: List<UnaddedRecording>) {
        for (recording in recordings) {
            try {
                if (recording.file.length() == 0L) {
                    recording.file.delete()
                } else {
                    flush(recording.file)
                    addToInbox(recording)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Left where it is, to be tried again the next time the app starts.
                Log.w("Recordings", "Could not recover ${recording.file.name}", e)
            }
        }
    }

    /**
     * Deletes each recording once the server holds it and its task has left the Inbox, as it has been dealt with and
     * nothing on the phone plays it after that. One whose task was only just completed goes the next time the data
     * changes or the app starts. Runs until cancelled.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun discardProcessed() {
        kept.flatMapLatest { tasks.processedRecordings(keptIds()) }.collect { captureIds ->
            val deleted = withContext(Dispatchers.IO) { captureIds.count { file(it).delete() } }
            if (deleted > 0) moved.update { it + 1 }
        }
    }

    // The captures whose recordings are in [file]'s directory.
    private fun keptIds(): List<String> =
        directory.listFiles().orEmpty().filter { it.isFile && it.extension == "aac" }.map { it.nameWithoutExtension }

    private fun sync(directory: File) {
        val descriptor = Os.open(directory.path, OsConstants.O_RDONLY, 0)
        try {
            Os.fsync(descriptor)
        } finally {
            Os.close(descriptor)
        }
    }
}
