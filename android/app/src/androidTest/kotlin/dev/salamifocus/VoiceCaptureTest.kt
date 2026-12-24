package dev.salamifocus

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.pm.ShortcutManager
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.printToLog
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.powersync.db.getString
import com.powersync.db.getStringOptional
import dev.salamifocus.data.UnaddedRecording
import dev.salamifocus.data.voiceCaptureTitle
import dev.salamifocus.recording.RecordingService
import dev.salamifocus.recording.RecordingState
import dev.salamifocus.ui.RecordActivity
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant

/** Speaking a capture from the home-screen shortcut, with the real recorder, signed out. */
@RunWith(AndroidJUnit4::class)
class VoiceCaptureTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val app get() = ApplicationProvider.getApplicationContext<SalamifocusApp>()
    private val notifications get() = app.getSystemService(NotificationManager::class.java)
    private var scenario: ActivityScenario<RecordActivity>? = null

    @Before
    fun start() {
        app.sessions.clear()
        allowRecording()
        app.recordingState.value = RecordingState.Idle
        notifications.cancelAll()
    }

    @After
    fun stop() {
        scenario?.close()
        RecordingService.stop(app)
        waitFor("the recorder to finish") {
            app.recordingState.value.let { it !is RecordingState.Recording && it != RecordingState.Saving }
        }
    }

    @Test
    fun theShortcutRecordsAtOnceAndStoppingSavesAPlayableRecordingToTheInbox() {
        openShortcut()
        val recording = waitForRecording()
        // The Inbox entry is there while it is still being spoken.
        waitFor("the Inbox entry") { capturedTitle(recording.captureId) != null }
        Thread.sleep(1_500)

        compose.onNodeWithText("Stop and save").performClick()
        waitForText("Saved on this phone")

        assertTrue(capturedTitle(recording.captureId)!!.startsWith("Voice capture, "))
        val (text, type) = capture(recording.captureId)
        assertNull(text)
        assertEquals("audio/aac", type)
        val audio = app.recordings.file(recording.captureId)
        assertTrue("$audio is kept in the app's files, not its cache", audio.path.startsWith(app.filesDir.path))
        assertTrue("At least a second of audio", secondsOfAudio(audio) > 1.0)

        compose.onNodeWithText("Play").performClick()
        waitForText("Stop playing")
        // It plays to the end by itself.
        waitForText("Play")
    }

    @Test
    fun recordingCarriesOnWithTheScreenClosedAndStopsFromTheNotification() {
        openShortcut()
        val recording = waitForRecording()
        scenario!!.close()

        val audio = app.recordings.file(recording.captureId)
        val sizeWhenClosed = audio.length()
        Thread.sleep(2_000)
        assertTrue("Still recording", audio.length() > sizeWhenClosed)

        val ongoing = notifications.activeNotifications.single { it.id == RecordingService.ONGOING }.notification
        ongoing.actions.single { it.title == "Stop and save" }.actionIntent.send()

        waitFor("the recording to be saved") { app.recordingState.value == RecordingState.Saved(recording.captureId) }
        waitFor("the notification that it was saved") { notifications.activeNotifications.any { it.id == RecordingService.RESULT } }
        assertTrue(secondsOfAudio(audio) > 1.5)
    }

    @Test
    fun aRecordingLeftRunningStopsByItselfAndIsSaved() {
        RecordingService.maxDurationMs = 3_000
        try {
            openShortcut()
            val recording = waitForRecording()

            waitForText("Recording stopped early. ${RecordingService.MAX_DURATION_REACHED}")
            assertEquals(RecordingState.Saved(recording.captureId, RecordingService.MAX_DURATION_REACHED), app.recordingState.value)
            waitFor("the notification that it stopped") {
                notifications.activeNotifications.any {
                    it.id == RecordingService.RESULT && it.notification.extras.getString(Notification.EXTRA_TEXT) == RecordingService.MAX_DURATION_REACHED
                }
            }
            assertTrue(capturedTitle(recording.captureId)!!.startsWith("Voice capture, "))
            val seconds = secondsOfAudio(app.recordings.file(recording.captureId))
            assertTrue("About 3 seconds of audio, not $seconds", seconds in 2.5..3.5)
        } finally {
            RecordingService.maxDurationMs = 60_000
        }
    }

    @Test
    fun openingTheShortcutAgainShowsTheRecordingInProgress() {
        openShortcut()
        val first = waitForRecording()
        scenario!!.close()

        openShortcut()

        waitForText("Stop and save")
        assertEquals(first, app.recordingState.value)
    }

    @Test
    fun aRecordingThatCannotBeAddedSaysSoInANotificationAndIsAddedLater() {
        runBlocking {
            app.database.execute("CREATE TRIGGER fail_local_writes BEFORE INSERT ON ps_crud BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END")
        }
        try {
            openShortcut()
            val recording = waitForRecording()
            scenario!!.close()
            Thread.sleep(1_000)
            notifications.activeNotifications.single { it.id == RecordingService.ONGOING }
                .notification.actions.single { it.title == "Stop and save" }.actionIntent.send()

            waitFor("the notification of the problem") {
                notifications.activeNotifications.any {
                    it.id == RecordingService.RESULT &&
                        it.notification.extras.getString(Notification.EXTRA_TEXT).orEmpty().startsWith("Could not add the voice capture")
                }
            }
            assertNull(capturedTitle(recording.captureId))
        } finally {
            runBlocking { app.database.execute("DROP TRIGGER IF EXISTS fail_local_writes") }
        }

        val kept = app.recordings.unadded().single()
        runBlocking { app.recordings.recover(listOf(kept)) }

        assertTrue(capturedTitle(kept.captureId) != null)
        assertTrue(secondsOfAudio(app.recordings.file(kept.captureId)) > 0.5)
    }

    @Test
    fun aRecordingCutOffBeforeItReachedTheInboxIsAddedWhenRecovered() {
        openShortcut()
        val spoken = waitForRecording()
        Thread.sleep(1_000)
        compose.onNodeWithText("Stop and save").performClick()
        waitForText("Saved on this phone")
        // The screen's database watch runs only while this thread waits through Compose, and would hold up the write below.
        scenario!!.close()
        compose.waitForIdle()
        // What a process killed in the moment before the entry was made leaves behind.
        val cutOff = app.recordings.create()
        app.recordings.file(spoken.captureId).copyTo(cutOff.file)
        assertNull(capturedTitle(cutOff.captureId))

        runBlocking { app.recordings.recover(app.recordings.unadded()) }

        assertEquals(voiceCaptureTitle(cutOff.capturedAt), capturedTitle(cutOff.captureId))
        // History says when it was spoken, not when it was recovered.
        assertEquals(cutOff.capturedAt.toEpochMilli(), performedAt(cutOff.captureId).toEpochMilli())
        assertTrue(secondsOfAudio(app.recordings.file(cutOff.captureId)) > 0.5)
        assertEquals(emptyList<UnaddedRecording>(), app.recordings.unadded())
    }

    private fun openShortcut() {
        val shortcut = app.getSystemService(ShortcutManager::class.java).manifestShortcuts.single { it.id == "capture_voice" }
        scenario = ActivityScenario.launch(shortcut.intent!!)
    }

    private fun waitForRecording(): RecordingState.Recording {
        waitForText("Stop and save")
        return app.recordingState.value as RecordingState.Recording
    }

    private fun allowRecording() {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        automation.grantRuntimePermission(app.packageName, Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) automation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    /** When the capture waiting to upload says it was made. */
    private fun performedAt(captureId: String): Instant = runBlocking {
        app.database.get(
            "SELECT json_extract(json_extract(data, '$.metadata'), '$.at') AS at FROM ps_crud WHERE json_extract(data, '$.id') = ?",
            listOf(captureId),
        ) { Instant.parse(it.getString("at")) }
    }

    private fun capturedTitle(captureId: String): String? = runBlocking {
        app.database.getOptional(
            "SELECT t.title FROM captures c JOIN tasks t ON t.id = c.task_id WHERE c.id = ?",
            listOf(captureId),
        ) { it.getString("title") }
    }

    private fun capture(captureId: String): Pair<String?, String> = runBlocking {
        app.database.get("SELECT text, recording_type FROM captures WHERE id = ?", listOf(captureId)) {
            it.getStringOptional("text") to it.getString("recording_type")
        }
    }

    /** Counts the audio frames, since an ADTS file does not say how long it is. */
    private fun secondsOfAudio(file: File): Double {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.path)
            val rate = extractor.getTrackFormat(0).getInteger(MediaFormat.KEY_SAMPLE_RATE)
            extractor.selectTrack(0)
            var frames = 0
            while (extractor.sampleTime >= 0) {
                frames++
                if (!extractor.advance()) break
            }
            return frames * 1024.0 / rate
        } finally {
            extractor.release()
        }
    }

    private fun waitForText(text: String) =
        waitFor("\"$text\"") { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun waitFor(what: String, condition: () -> Boolean) {
        try {
            compose.waitUntil(timeoutMillis = 15_000, condition = condition)
        } catch (e: ComposeTimeoutException) {
            runCatching { compose.onRoot(useUnmergedTree = true).printToLog("VoiceCaptureTest") }
            throw AssertionError("Gave up waiting for $what; the recorder is ${app.recordingState.value}", e)
        }
    }
}
