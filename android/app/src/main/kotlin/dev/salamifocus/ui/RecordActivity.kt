package dev.salamifocus.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.text.format.DateUtils
import androidx.activity.ComponentActivity
import androidx.activity.compose.ReportDrawnWhen
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.recording.RecordingService
import dev.salamifocus.recording.RecordingState
import kotlinx.coroutines.delay

/**
 * Opened from the home-screen shortcut, which starts recording at once. It
 * works signed out too; captures wait on the phone until sign-in.
 */
class RecordActivity : ComponentActivity() {
    // A recording asked for but not yet started, kept across the permission prompt and re-creation.
    private var wanted = false
    private var asking = false
    private var refused by mutableStateOf(false)

    private val microphone = registerForActivityResult(RequestPermission()) { granted ->
        asking = false
        // If granted, the recording starts as the activity resumes.
        if (!granted) {
            wanted = false
            refused = true
        }
    }

    // Only for the notification that can stop a recording; it records either way.
    private val notifications = registerForActivityResult(RequestPermission()) { granted ->
        if (granted) RecordingService.showNotification(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Reopening from the recent apps list, or from the notification, only shows the recorder.
        wanted = savedInstanceState?.getBoolean(WANTED)
            ?: (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0 && !intent.getBooleanExtra(EXTRA_SHOW_ONLY, false))
        asking = savedInstanceState?.getBoolean(ASKING) ?: false
        refused = savedInstanceState?.getBoolean(REFUSED) ?: false
        val app = application as SalamifocusApp
        setContent {
            MaterialTheme {
                RecordScreen(
                    app,
                    refused = refused,
                    onRecord = {
                        wanted = true
                        startIfWanted()
                    },
                    onStop = { RecordingService.stop(this) },
                    onAllowInSettings = {
                        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                    },
                    onRecording = ::askToNotify,
                    onOpenInbox = {
                        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        finish()
                    },
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (allowed(Manifest.permission.RECORD_AUDIO)) refused = false
        startIfWanted()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(WANTED, wanted)
        outState.putBoolean(ASKING, asking)
        outState.putBoolean(REFUSED, refused)
    }

    private fun startIfWanted() {
        if (!wanted || asking) return
        if (!allowed(Manifest.permission.RECORD_AUDIO)) {
            asking = true
            microphone.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        wanted = false
        refused = false
        RecordingService.start(this)
    }

    private fun askToNotify() {
        if (Build.VERSION.SDK_INT >= 33 && !allowed(Manifest.permission.POST_NOTIFICATIONS)) {
            notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun allowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    companion object {
        const val EXTRA_SHOW_ONLY = "show_only"
        private const val WANTED = "wanted"
        private const val ASKING = "asking"
        private const val REFUSED = "refused"
    }
}

@Composable
private fun RecordScreen(
    app: SalamifocusApp,
    refused: Boolean,
    onRecord: () -> Unit,
    onStop: () -> Unit,
    onAllowInSettings: () -> Unit,
    onRecording: () -> Unit,
    onOpenInbox: () -> Unit,
) {
    val state by app.recordingState.collectAsStateWithLifecycle()
    val playback = rememberPlayback()
    // Marks launch as complete for `am start` and logcat timings once audio is being recorded.
    ReportDrawnWhen { state is RecordingState.Recording }
    LaunchedEffect(state is RecordingState.Recording) {
        if (state is RecordingState.Recording) onRecording()
    }

    Column(
        modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("Voice capture", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            TextButton(onClick = onOpenInbox) { Text("Inbox") }
        }
        val announced = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        if (refused) {
            Text("Recording needs permission to use the microphone.", color = MaterialTheme.colorScheme.error, modifier = announced)
            Button(onClick = onRecord) { Text("Allow and record") }
            // Once refused twice, Android no longer shows the prompt.
            TextButton(onClick = onAllowInSettings) { Text("Open app settings") }
            return@Column
        }
        when (val current = state) {
            RecordingState.Idle -> Button(onClick = onRecord) { Text("Record") }
            RecordingState.Starting -> Text("Starting…", modifier = announced)
            is RecordingState.Recording -> {
                Text("Recording", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.error, modifier = announced)
                Elapsed(current.startedAt)
                Button(onClick = onStop, modifier = Modifier.fillMaxWidth().height(96.dp)) { Text("Stop and save") }
            }
            RecordingState.Saving -> Text("Saving…", modifier = announced)
            is RecordingState.Saved -> {
                current.interruption?.let { Text("Recording stopped early. $it", color = MaterialTheme.colorScheme.error) }
                Text("Saved on this phone", modifier = announced)
                val uploaded by remember(current.captureId) { app.recordingUploads.uploaded(current.captureId) }.collectAsStateWithLifecycle(initialValue = false)
                Text(if (uploaded) "Uploaded" else "Waiting to upload", style = MaterialTheme.typography.bodySmall)
                PlayButton(playback, app.recordings.file(current.captureId))
                Button(onClick = {
                    playback.stop()
                    onRecord()
                }) { Text("Record another") }
            }
            is RecordingState.Failed -> {
                Text(current.reason, color = MaterialTheme.colorScheme.error, modifier = announced)
                Button(onClick = onRecord) { Text("Try again") }
            }
        }
    }
}

@Composable
private fun Elapsed(startedAt: Long) {
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(startedAt) {
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(200)
        }
    }
    Text(DateUtils.formatElapsedTime(maxOf(0, now - startedAt) / 1000), style = MaterialTheme.typography.displayMedium)
}
