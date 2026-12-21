package dev.salamifocus.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.powersync.sync.SyncStatusData
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.InboxTask
import dev.salamifocus.data.titleFromTranscript
import dev.salamifocus.recording.RecordingService
import dev.salamifocus.recording.RecordingState
import kotlinx.coroutines.launch

@Composable
fun InboxScreen(app: SalamifocusApp) {
    val inbox by remember { app.tasks.inbox() }.collectAsStateWithLifecycle(initialValue = emptyList())
    val pending by remember { app.tasks.pendingUploads() }.collectAsStateWithLifecycle(initialValue = 0L)
    val waitingRecordings by remember { app.recordingUploads.waiting() }.collectAsStateWithLifecycle(initialValue = emptySet())
    val status by remember { app.database.currentStatus.asFlow() }.collectAsStateWithLifecycle(initialValue = null)
    val capture = rememberCaptureState(app)
    val recorder by app.recordingState.collectAsStateWithLifecycle()
    val playback = rememberPlayback()
    val kept by app.recordings.kept.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    Column(modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Inbox", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = {
                val session = app.sessions.session.value
                app.sessions.clear()
                if (session != null) scope.launch { app.api.signOut(session) }
            }) { Text("Sign out") }
        }
        Text(
            describe(status, pending + waitingRecordings.size),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.testTag("sync-status"),
        )
        CaptureField(capture, modifier = Modifier.padding(vertical = 12.dp))
        capture.recent.firstOrNull()?.let {
            CaptureOutcome(app, it, named = true, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("capture-message"))
        }
        // Earlier failures stay in view, since a later capture replaces the message above.
        capture.recent.drop(1).filter { it.result is CaptureResult.Failed }.forEach {
            CaptureOutcome(app, it, named = true)
        }
        LazyColumn(modifier = Modifier.fillMaxWidth().weight(1f).testTag("inbox")) {
            items(inbox, key = { it.id }) { task ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp).semantics(mergeDescendants = true) {},
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(task.title)
                        // A voice capture is only on the server once its recording is too.
                        val recordingWaiting = task.recordingId in waitingRecordings
                        if (task.waitingToUpload || recordingWaiting) {
                            Text(
                                listOfNotNull("Waiting to upload", task.recordingUploadError?.takeIf { recordingWaiting }).joinToString(". "),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.secondary,
                            )
                        } else if (task.recordingArrived) {
                            TranscriptNote(task)
                        }
                    }
                    task.recordingId?.let { RecordingControl(app, recorder, playback, it, kept) }
                }
                HorizontalDivider()
            }
        }
    }
}

/** How transcribing a voice capture is going, or what was said when its title no longer says it. */
@Composable
private fun TranscriptNote(task: InboxTask) {
    val transcript = task.transcript
    val heard = transcript?.let(::titleFromTranscript)
    val (text, failed) = when {
        transcript == null && task.transcriptionFailure != null -> "Transcription failed" to true
        transcript == null -> "Waiting for transcript" to false
        heard == null -> "No words heard" to false
        heard != task.title.trim() -> "“$transcript”" to false
        else -> return
    }
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.secondary,
    )
}

/** Plays a voice capture's recording, or stops it if it is still being recorded. */
@Composable
private fun RecordingControl(app: SalamifocusApp, recorder: RecordingState, playback: Playback, captureId: String, kept: Int) {
    val context = LocalContext.current
    if ((recorder as? RecordingState.Recording)?.captureId == captureId) {
        TextButton(onClick = { RecordingService.stop(context) }) { Text("Stop recording") }
        return
    }
    val recording = app.recordings.file(captureId)
    if (remember(captureId, kept) { recording.exists() }) PlayButton(playback, recording)
}

private fun describe(status: SyncStatusData?, pending: Long): String {
    val connection = if (status?.connected == true) "Online" else "Offline"
    val uploads = when (pending) {
        0L -> "All changes uploaded"
        1L -> "1 change waiting to upload"
        else -> "$pending changes waiting to upload"
    }
    return "$connection · $uploads"
}
