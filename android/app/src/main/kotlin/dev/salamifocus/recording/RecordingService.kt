package dev.salamifocus.recording

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.RECORDING_TYPE
import dev.salamifocus.ui.MainActivity
import dev.salamifocus.ui.RecordActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.util.UUID

/** What the voice recorder is doing, or what became of the last recording. */
sealed interface RecordingState {
    data object Idle : RecordingState

    data object Starting : RecordingState

    /** Audio is being written to the phone. [startedAt] is in [SystemClock.elapsedRealtime] terms. */
    data class Recording(val captureId: String, val startedAt: Long) : RecordingState

    data object Saving : RecordingState

    /** The recording and its Inbox entry are stored on this phone. */
    data class Saved(val captureId: String) : RecordingState

    data class Failed(val reason: String) : RecordingState
}

/**
 * Records a voice capture. As a foreground service of the microphone type it
 * keeps recording when the screen locks or the app goes to the background.
 */
class RecordingService : Service() {
    private val app get() = application as SalamifocusApp
    private val notifications get() = getSystemService(NotificationManager::class.java)

    // Completed to end the latest recording.
    private var stop: CompletableDeferred<Unit>? = null
    private var recording: Job? = null
    private var stoppedFromNotification = false
    private var lastStartId = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        if (intent?.action == ACTION_STOP) {
            stoppedFromNotification = intent.getBooleanExtra(EXTRA_FROM_NOTIFICATION, false)
            stop?.complete(Unit) ?: stopSelf(startId)
        } else if (stop?.isCompleted != false) {
            start()
        }
        // A recording the system had to kill is not resumed: what it wrote is already saved.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stop?.complete(Unit)
    }

    private fun start() {
        notifications.createNotificationChannel(
            // Low importance, so it makes no sound that would end up in the recording.
            NotificationChannel(CHANNEL, "Voice capture", NotificationManager.IMPORTANCE_LOW),
        )
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(ONGOING, ongoingNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            } else {
                startForeground(ONGOING, ongoingNotification())
            }
        } catch (e: Exception) {
            app.recordingState.value = RecordingState.Failed("Could not start recording: ${e.message}")
            stopSelf(lastStartId)
            return
        }
        val previous = recording
        val stop = CompletableDeferred<Unit>().also { this.stop = it }
        stoppedFromNotification = false
        recording = app.scope.launch(Dispatchers.Main.immediate) {
            // The last recording may still be being saved.
            previous?.join()
            record(stop)
            if (this@RecordingService.stop === stop) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf(lastStartId)
            }
        }
    }

    private suspend fun record(stop: CompletableDeferred<Unit>) {
        val state = app.recordingState
        state.value = RecordingState.Starting
        val captureId = UUID.randomUUID().toString()
        val capturedAt = Instant.now()
        val file = app.recordings.file(captureId)
        val recorder = try {
            startRecorder(file, onError = { stop.complete(Unit) })
        } catch (e: Exception) {
            file.delete()
            state.value = RecordingState.Failed("Could not start recording: ${e.message}")
            return
        }
        try {
            // Only claim to be recording once audio has reached the file.
            while (file.length() == 0L && !stop.isCompleted) delay(10)
            if (!stop.isCompleted) {
                state.value = RecordingState.Recording(captureId, SystemClock.elapsedRealtime())
                // The Inbox entry is made now, so it is there even if this recording is never stopped.
                // A failure is tried again, and reported, when the recording is saved.
                runCatching { app.tasks.captureVoice(captureId, RECORDING_TYPE, capturedAt) }
                stop.await()
            }
        } finally {
            // Throws if no audio was captured, which the empty file shows.
            runCatching { recorder.stop() }
            recorder.release()
        }

        state.value = RecordingState.Saving
        if (file.length() == 0L) {
            file.delete()
            state.value = RecordingState.Failed("Nothing was recorded.")
            return
        }
        state.value = try {
            withContext(Dispatchers.IO) { app.recordings.flush(file) }
            app.tasks.captureVoice(captureId, RECORDING_TYPE, capturedAt)
            if (stoppedFromNotification) notifySaved()
            RecordingState.Saved(captureId)
        } catch (e: Exception) {
            RecordingState.Failed("Could not save the voice capture: ${e.message}")
        }
    }

    private fun startRecorder(file: File, onError: () -> Unit): MediaRecorder {
        val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else @Suppress("DEPRECATION") MediaRecorder()
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            // ADTS is a run of self-contained frames, so whatever reached the file stays
            // playable if the recording is cut short. An MP4 file would not.
            recorder.setOutputFormat(MediaRecorder.OutputFormat.AAC_ADTS)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioChannels(1)
            recorder.setAudioSamplingRate(44_100)
            recorder.setAudioEncodingBitRate(64_000)
            recorder.setOutputFile(file)
            recorder.setOnErrorListener { _, _, _ -> onError() }
            recorder.prepare()
            recorder.start()
        } catch (e: Exception) {
            recorder.release()
            throw e
        }
        return recorder
    }

    private fun ongoingNotification(): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, RecordActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(RecordActivity.EXTRA_SHOW_ONLY, true),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            0,
            stopIntent(this).putExtra(EXTRA_FROM_NOTIFICATION, true),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_recording)
            .setContentTitle("Recording a voice capture")
            .setOngoing(true)
            .setUsesChronometer(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_recording), "Stop and save", stop).build())
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.build()
    }

    // For a stop made away from the app, where nothing else says it was saved.
    private fun notifySaved() {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_recording)
            .setContentTitle("Voice capture saved on this phone")
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setTimeoutAfter(60_000)
            .build()
        notifications.notify(RESULT, notification)
    }

    companion object {
        const val ONGOING = 1
        const val RESULT = 2
        private const val CHANNEL = "voice-capture"
        private const val ACTION_STOP = "dev.salamifocus.STOP_RECORDING"
        private const val EXTRA_FROM_NOTIFICATION = "from_notification"

        /** Starts recording, unless already doing so. The app must be on screen and allowed to use the microphone. */
        fun start(context: Context) {
            val app = context.applicationContext as SalamifocusApp
            // Replaces the last recording's outcome straight away.
            if (app.recordingState.value !is RecordingState.Recording) app.recordingState.value = RecordingState.Starting
            context.startForegroundService(Intent(context, RecordingService::class.java))
        }

        fun stop(context: Context) {
            context.startService(stopIntent(context))
        }

        private fun stopIntent(context: Context) = Intent(context, RecordingService::class.java).setAction(ACTION_STOP)
    }
}
