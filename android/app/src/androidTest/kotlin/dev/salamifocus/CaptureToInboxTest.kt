package dev.salamifocus

import androidx.compose.ui.test.onAllNodesWithTag
import android.Manifest
import android.os.Build
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.powersync.db.getLong
import com.powersync.db.getString
import androidx.work.WorkInfo
import androidx.work.WorkManager
import dev.salamifocus.data.RecordingUploadWorker
import dev.salamifocus.data.Session
import dev.salamifocus.data.UploadWorker
import dev.salamifocus.recording.RecordingState
import dev.salamifocus.ui.CaptureActivity
import dev.salamifocus.ui.MainActivity
import dev.salamifocus.ui.RecordActivity
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/**
 * Captures and what becomes of them. Besides those of [SignedInTest], it takes the instrumentation argument
 * transcriptionService: the stand-in transcription service the server uses (e2e/support/transcription.ts);
 * transcription tests are skipped without it.
 */
@RunWith(AndroidJUnit4::class)
class CaptureToInboxTest : SignedInTest() {
    private val transcriptionService = args.getString("transcriptionService")

    @Test
    fun aCaptureReachesTheServerAndARenameOnTheWebComesBack() {
        val captured = "buy oat milk $run"
        capture(captured)
        waitForTask(captured)
        waitForText("All changes uploaded", substring = true)

        val web = SimulatedWebClient.signIn(directServerUrl, password)
        // The rename only applies if the capture already exists on the server.
        assertEquals("applied", web.rename(localTaskId(captured), "Buy oat milk, renamed on the web $run"))

        waitForTask("Buy oat milk, renamed on the web $run")
    }

    @Test
    fun aCaptureSavedOfflineUploadsOnReconnectionAndConvergesWithTheWeb() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        val first = "call the garage $run"
        capture(first)
        waitForText("All changes uploaded", substring = true)

        network("offline")
        waitForText("Offline", substring = true)
        val second = "renew parking permit $run"
        capture(second)
        waitForTask(second, waitingToUpload = true)
        compose.onNodeWithTag("capture-message").assertTextEquals("Saved on this phone")
        waitForText("1 change waiting to upload", substring = true)
        assertTrue("An upload job should be waiting", uploadJobs().any { !it.isFinished })

        // Meanwhile the web, which is still online, rewords the first capture.
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        assertEquals("applied", web.rename(localTaskId(first), "Call the garage about the MOT $run"))
        assertEquals("rejected", web.rename(localTaskId(second), "Not uploaded yet"))

        network("online")
        waitForText("All changes uploaded", substring = true)
        compose.onNodeWithTag("capture-message").assertTextEquals("Uploaded")
        compose.waitUntil(timeoutMillis = 30_000) { uploadJobs().all { it == WorkInfo.State.SUCCEEDED } }
        waitForTask(second, waitingToUpload = false)
        waitForTask("Call the garage about the MOT $run")
        assertEquals("applied", web.rename(localTaskId(second), "Renew the parking permit $run"))
        waitForTask("Renew the parking permit $run")
    }

    @Test
    fun aCaptureFromTheShortcutWithAnExpiredSessionUploadsAfterSigningInAgain() {
        app.sessions.signedIn(Session(serverUrl, "expired-$run"))
        waitForText("Sign in")
        scenario?.close()

        val captured = "post the birthday card $run"
        ActivityScenario.launch(CaptureActivity::class.java).use {
            compose.onNodeWithTag("capture-field").performTextInput(captured)
            compose.onNodeWithText("Save").performClick()
            waitForText("Saved on this phone · sign in to upload")
        }

        scenario = ActivityScenario.launch(MainActivity::class.java)
        signIn()
        waitForTask(captured, waitingToUpload = false)
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        assertEquals("applied", web.rename(localTaskId(captured), "Post the birthday card, renamed $run"))
        waitForTask("Post the birthday card, renamed $run")
    }

    @Test
    fun aVoiceCaptureReachesTheServerAsAnInboxTaskAndItsRecordingFollows() {
        scenario?.close()
        val captureId = recordVoiceCapture()

        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitForText("All changes uploaded", substring = true)

        // The rename only applies if the voice capture exists on the server.
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val renamed = "Ring the plumber $run"
        assertEquals("applied", web.rename(taskIdOf(captureId), renamed))
        // All changes uploaded includes the recording, so its row no longer says it is waiting.
        waitForTask(renamed, waitingToUpload = false)
        assertArrayEquals(app.recordings.file(captureId).readBytes(), web.recording(captureId))
        // The phone keeps its copy while the task is in the Inbox, and it still plays from there.
        val play = hasTestTag("play") and hasAnyAncestor(hasText(renamed))
        compose.onNode(play).performClick()
        compose.onNode(play and hasText("Stop playing")).assertExists()
    }

    @Test
    fun aVoiceCaptureTakesItsTranscriptAsItsTitleAndStillPlaysOnThePhone() {
        assumeTrue("Needs the transcriptionService argument", transcriptionService != null)
        scenario?.close()
        val heard = "Book the Zanzibar ferry $run"
        val captureId = recordVoiceCapture { answerTranscription(it, buildJsonObject { put("text", heard); put("delayMs", 10_000) }) }
        val placeholder = titleOf(captureId)

        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitForRow(placeholder, "Waiting for transcript")
        waitForTask(heard, waitingToUpload = false)
        val play = hasTestTag("play") and hasAnyAncestor(hasText(heard))
        compose.onNode(play).performClick()
        compose.onNode(play and hasText("Stop playing")).assertExists()

        // Renamed on the desktop, the transcript shows beside the new title.
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        assertEquals("applied", web.rename(taskIdOf(captureId), "Ferry tickets $run"))
        waitForRow("Ferry tickets $run", "“$heard”")
    }

    @Test
    fun aFailedTranscriptionShowsAsFailedOnThePhone() {
        assumeTrue("Needs the transcriptionService argument", transcriptionService != null)
        scenario?.close()
        val captureId = recordVoiceCapture { answerTranscription(it, buildJsonObject { put("status", 503); put("error", "Overloaded") }) }

        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitForRow(titleOf(captureId), "Transcription failed")
    }

    @Test
    fun aRecordingMadeOfflineUploadsOnceThePhoneIsBackOnline() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        network("offline")
        scenario?.close()
        val captureId = recordVoiceCapture(whenSaved = "Waiting to upload")
        compose.waitUntil(timeoutMillis = 10_000) { recordingUploadJobs().any { !it.isFinished } }

        network("online")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitForText("All changes uploaded", substring = true)
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val renamed = "Book the boiler service $run"
        assertEquals("applied", web.rename(taskIdOf(captureId), renamed))

        waitForTask(renamed, waitingToUpload = false)
        assertArrayEquals(app.recordings.file(captureId).readBytes(), web.recording(captureId))
        assertEquals(1, runBlocking { app.database.get("SELECT count(*) AS n FROM tasks WHERE title = ?", listOf(renamed)) { it.getLong("n") } })
    }

    @Test
    fun aRecordingUploadThatFailedCarriesOnFromWhatTheServerHoldsWhenTheAppIsOpened() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        // Only recordings are cut off, so the capture's own row still reaches the server.
        network("offline?prefix=/api/recordings")
        scenario?.close()
        val captureId = recordVoiceCapture()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        compose.waitUntil(timeoutMillis = 30_000) { queuedChanges() == 0L }
        // Everything but the recording.
        waitForText("1 change waiting to upload", substring = true)
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val renamed = "Ask about the lease $run"
        assertEquals("applied", web.rename(taskIdOf(captureId), renamed))
        waitForRow(renamed, "Waiting to upload. Could not reach the server.")

        // What an earlier attempt that broke off after its first piece leaves on the server.
        val audio = app.recordings.file(captureId).readBytes()
        web.appendToRecording(captureId, 0, audio.copyOfRange(0, audio.size / 2))
        assertEquals(null, web.recording(captureId))

        network("online")
        // Opening the app tries again at once, rather than when Android would next retry.
        scenario?.close()
        scenario = ActivityScenario.launch(MainActivity::class.java)

        compose.waitUntil(timeoutMillis = 30_000) { web.recording(captureId) != null }
        assertArrayEquals(audio, web.recording(captureId))
        waitForTask(renamed, waitingToUpload = false)
        assertTrue(app.recordings.file(captureId).exists())
    }

    @Test
    fun aNewRecordingUploadsAtOnceRatherThanWaitingOutAnEarlierFailuresRetry() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        network("offline?prefix=/api/recordings")
        scenario?.close()
        val failed = recordVoiceCapture()
        compose.waitUntil(timeoutMillis = 30_000) {
            runBlocking { app.database.get("SELECT count(*) AS n FROM recording_uploads WHERE id = ? AND last_error IS NOT NULL", listOf(failed)) { it.getLong("n") } } == 1L
        }

        // Its job now waits at least 30 seconds to try again. The app is not opened, which would try again at once.
        network("online")
        val next = recordVoiceCapture()
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        compose.waitUntil(timeoutMillis = 15_000) { web.recording(next) != null }
        assertArrayEquals(app.recordings.file(next).readBytes(), web.recording(next))
        compose.waitUntil(timeoutMillis = 15_000) { web.recording(failed) != null }
    }

    @Test
    fun aRecordingIsDeletedFromThePhoneOnceTheServerHasItAndItsTaskHasLeftTheInbox() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        network("offline?prefix=/api/recordings")
        scenario?.close()
        val captureId = recordVoiceCapture()
        val recording = app.recordings.file(captureId)
        val audio = recording.readBytes()
        compose.waitUntil(timeoutMillis = 30_000) { queuedChanges() == 0L }

        // Dealt with on the desktop before its recording arrived, so the phone holds the only copy.
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val taskId = taskIdOf(captureId)
        assertEquals("applied", web.write("complete_task", "PATCH", "tasks", taskId, mapOf("completed_at" to "2026-12-20T10:00:00.000Z")))
        compose.waitUntil(timeoutMillis = 30_000) {
            runBlocking { app.database.get("SELECT count(*) AS n FROM tasks WHERE id = ? AND completed_at IS NOT NULL", listOf(taskId)) { it.getLong("n") } } == 1L
        }
        Thread.sleep(2_000)
        assertTrue(recording.exists())

        network("online")
        scenario = ActivityScenario.launch(MainActivity::class.java)
        compose.waitUntil(timeoutMillis = 30_000) { !recording.exists() }
        assertArrayEquals(audio, web.recording(captureId))
    }

    @Test
    fun undoingTheCompletionOfAVoiceCaptureBringsItBackWithItsRecording() {
        scenario?.close()
        val captureId = recordVoiceCapture()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitForText("All changes uploaded", substring = true)
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val title = "Ring the piano tuner $run"
        val calls = web.createTag("Calls $run")
        web.change("rename_task", "tasks", taskIdOf(captureId), "title" to title)
        // Still in the Inbox, as it has no project.
        assertEquals("applied", web.write("tag_task", "PUT", "task_tags", UUID.randomUUID().toString(), mapOf("task_id" to taskIdOf(captureId), "tag_id" to calls)))
        waitForTask(title, waitingToUpload = false)

        compose.onNodeWithTag("go-tags").performClick()
        waitFor("The tag never appeared") { compose.scrollToRow("tags", hasText("Calls $run")) }
        compose.onNode(hasText("Calls $run") and hasAnyAncestor(hasTestTag("tags"))).performClick()
        waitFor("The task never appeared") { compose.scrollToRow("tasks", hasText(title)) }
        compose.onNode(hasText(title) and hasAnyAncestor(hasTestTag("tasks"))).performClick()
        waitForText("Undo")
        // Long enough for its recording to have been discarded.
        Thread.sleep(1_500)
        compose.onNodeWithText("Undo").performClick()

        compose.onNodeWithTag("go-inbox").performClick()
        waitForTask(title)
        compose.onNode(hasTestTag("play") and hasAnyAncestor(hasText(title))).assertExists()
    }

    @Test
    fun theCaptureScreensInboxButtonOpensTheInboxWhicheverListWasLastShown() {
        scenario?.close()
        repeat(2) {
            ActivityScenario.launch(CaptureActivity::class.java).use {
                waitForText("Capture to Inbox")
                compose.onNodeWithText("Inbox").performClick()
                waitFor("The app never opened") { compose.onAllNodesWithTag("title").fetchSemanticsNodes().isNotEmpty() }
            }
            compose.onNodeWithTag("title").assertTextEquals("Inbox")
            compose.onNodeWithTag("go-tags").performClick()
            compose.onNodeWithTag("title").assertTextEquals("Tags")
        }
    }

    @Test
    fun capturesDroppedOrDeletedOnTheWebLeaveTheInbox() {
        val (dropped, deleted, shelved) = listOf("learn the oboe $run", "buy a second oboe $run", "find an oboe teacher $run")
        listOf(dropped, deleted, shelved).forEach { capture(it); waitForTask(it, waitingToUpload = false) }
        val web = SimulatedWebClient.signIn(directServerUrl, password)
        val project = UUID.randomUUID().toString()
        val now = "2026-11-29T10:00:00.000Z"
        val created = mapOf("name" to "Music $run", "kind" to "project", "position" to "a0")
        assertEquals("applied", web.write("create_project", "PUT", "projects", project, created))
        assertEquals("applied", web.write("move_task", "PATCH", "tasks", localTaskId(shelved), mapOf("project_id" to project, "position" to "a0")))

        assertEquals("applied", web.write("drop_task", "PATCH", "tasks", localTaskId(dropped), mapOf("dropped_at" to now)))
        assertEquals("applied", web.write("delete_task", "PATCH", "tasks", localTaskId(deleted), mapOf("deleted_at" to now)))
        waitForNoTask(dropped)
        waitForNoTask(deleted)
        // In a project with no tag it is still Inbox work, until the project is dropped.
        waitForTask(shelved)
        assertEquals("applied", web.write("drop_project", "PATCH", "projects", project, mapOf("dropped_at" to now)))
        waitForNoTask(shelved)
    }

    @Test
    fun aCaptureThatCouldNotBeStoredStaysShownAfterVisitingAListAndAfterTheNextCapture() {
        val failed = "this will not save $run"
        runBlocking {
            app.database.execute("CREATE TRIGGER fail_local_writes BEFORE INSERT ON ps_crud BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END")
        }
        try {
            capture(failed)
            waitForText("Could not save “$failed”", substring = true)
            compose.onNodeWithTag("go-tags").performClick()
            compose.onNodeWithTag("title").assertTextEquals("Tags")
            compose.onNodeWithTag("go-inbox").performClick()
            waitForText("Could not save “$failed”", substring = true)
        } finally {
            runBlocking { app.database.execute("DROP TRIGGER IF EXISTS fail_local_writes") }
        }

        val saved = "this one will save $run"
        compose.onNodeWithTag("capture-field").performTextReplacement(saved)
        compose.onNodeWithText("Save").performClick()
        // Not waitForTask: on a small screen these messages and the keyboard leave the list no room.
        waitForText("Uploaded")
        compose.onNodeWithText("Could not save “$failed”", substring = true).assertExists()
    }

    /**
     * Records a couple of seconds from the Record shortcut's screen and returns the capture's id. [whileRecording] gets
     * the id before the recording can be uploaded.
     */
    private fun recordVoiceCapture(whenSaved: String? = null, whileRecording: (captureId: String) -> Unit = {}): String {
        InstrumentationRegistry.getInstrumentation().uiAutomation.apply {
            grantRuntimePermission(app.packageName, Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        app.recordingState.value = RecordingState.Idle
        ActivityScenario.launch(RecordActivity::class.java).use {
            waitForText("Stop and save")
            compose.waitUntil(timeoutMillis = 10_000) { app.recordingState.value is RecordingState.Recording }
            whileRecording((app.recordingState.value as RecordingState.Recording).captureId)
            Thread.sleep(2_000)
            compose.onNodeWithText("Stop and save").performClick()
            waitForText("Saved on this phone")
            if (whenSaved != null) waitForText(whenSaved)
        }
        return (app.recordingState.value as RecordingState.Saved).captureId
    }

    private fun queuedChanges(): Long = runBlocking { app.database.get("SELECT count(*) AS n FROM ps_crud") { it.getLong("n") } }

    private fun titleOf(captureId: String): String = runBlocking {
        app.database.get("SELECT t.title FROM tasks t JOIN captures c ON c.task_id = t.id WHERE c.id = ?", listOf(captureId)) { it.getString("title") }
    }

    /** Decides what the stand-in transcription service hears in a capture's recording. */
    private fun answerTranscription(captureId: String, answer: JsonObject) {
        val request = Request.Builder().url("$transcriptionService/answers/$captureId").put(answer.toString().toRequestBody()).build()
        OkHttpClient().newCall(request).execute().use { assertTrue(it.isSuccessful) }
    }

    private fun taskIdOf(captureId: String): String = runBlocking {
        app.database.get("SELECT task_id FROM captures WHERE id = ?", listOf(captureId)) { it.getString("task_id") }
    }

    /** Waits for a task's row to show some text as well as its title, scrolling the list to it. */
    private fun waitForRow(title: String, text: String) {
        waitFor("\"$title\" never showed \"$text\"") { compose.scrollToRow("inbox", hasText(title) and hasText(text)) }
    }

    private fun recordingUploadJobs(): List<WorkInfo.State> =
        WorkManager.getInstance(app).getWorkInfosForUniqueWork(RecordingUploadWorker.NAME).get().map { it.state }

    private fun capture(text: String) {
        compose.onNodeWithTag("capture-field").performTextInput(text)
        compose.onNodeWithText("Save").performClick()
    }

    /** Waits for a task to be in the Inbox, scrolling the list to it, and optionally for its upload state. */
    private fun waitForTask(title: String, waitingToUpload: Boolean? = null) {
        val row = when (waitingToUpload) {
            null -> hasText(title)
            true -> hasText(title) and hasText("Waiting to upload", substring = true)
            false -> hasText(title) and !hasText("Waiting to upload", substring = true)
        }
        waitFor("\"$title\" never appeared in the Inbox") { compose.scrollToRow("inbox", row) }
    }

    private fun waitForNoTask(title: String) {
        val row = hasText(title) and hasAnyAncestor(hasTestTag("inbox"))
        compose.waitUntil(timeoutMillis = 30_000) { compose.onAllNodes(row).fetchSemanticsNodes().isEmpty() }
    }

    /** The states of the background jobs that keep the app alive to upload. */
    private fun uploadJobs(): List<WorkInfo.State> =
        WorkManager.getInstance(app).getWorkInfosForUniqueWork(UploadWorker.NAME).get().map { it.state }

    private fun localTaskId(title: String): String = runBlocking {
        app.database.get("SELECT id FROM tasks WHERE title = ?", listOf(title)) { it.getString("id") }
    }
}
