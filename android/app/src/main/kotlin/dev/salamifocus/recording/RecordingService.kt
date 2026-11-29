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
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.ui.MainActivity
import dev.salamifocus.ui.RecordActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File

/** What the voice recorder is doing, or what became of the last recording. */
sealed interface RecordingState {
    data object Idle : RecordingState

    data object Starting : RecordingState

    /** Audio is being written to the phone. [startedAt] is in [SystemClock.elapsedRealtime] terms. */
    data class Recording(val captureId: String, val startedAt: Long) : RecordingState

    data object Saving : RecordingState

    /**
     * The recording and its Inbox entry are stored on this phone.
     * [interruption] says why it stopped, when the user did not stop it.
     */
    data class Saved(val captureId: String, val interruption: String? = null) : RecordingState

    data class Failed(val reason: String) : RecordingState
}

/**
 * Records a voice capture. As a foreground service of the microphone type it
 * keeps recording when the screen locks or the app goes to the background.
 */
class RecordingService : Service() {
    private val app get() = application as SalamifocusApp
    private val notifications get() = getSystemService(NotificationManager::class.java)

    // Completed to end the latest recording: with why, if it was not asked to stop.
    private var stop: CompletableDeferred<String?>? = null
    private var recording: Job? = null
    private var stoppedFromNotification = false
    private var startedAt = 0L
    private var lastStartId = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        if (intent?.action == ACTION_STOP) {
            stoppedFromNotification = intent.getBooleanExtra(EXTRA_FROM_NOTIFICATION, false)
            stop?.complete(null) ?: stopSelf(startId)
        } else if (intent?.action == ACTION_SHOW) {
            // The notification is dropped if posted before the app may show it, so it is posted again.
            if (stop?.isCompleted == false) {
                notifications.notify(ONGOING, ongoingNotification())
            } else if (recording?.isActive != true) {
                stopSelf(startId)
            }
        } else if (stop?.isCompleted != false) {
            start()
        }
        // A recording the system had to kill is not resumed: what it wrote is already saved.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stop?.complete(null)
    }

    private fun start() {
        notifications.createNotificationChannel(
            // Not low importance: a lock screen can be set to hide silent notifications, and with them
            // the way to stop. Sound and vibration are off, or they would end up in the recording.
            NotificationChannel(CHANNEL, "Voice capture", NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
        startedAt = System.currentTimeMillis()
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
        val stop = CompletableDeferred<String?>().also { this.stop = it }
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

    private suspend fun record(stop: CompletableDeferred<String?>) {
        val state = app.recordingState
        state.value = RecordingState.Starting
        val new = app.recordings.create()
        var audio = new.file
        val recorder = try {
            startRecorder(audio, onInterrupted = { stop.complete(it) })
        } catch (e: Exception) {
            audio.delete()
            state.value = RecordingState.Failed("Could not start recording: ${e.message}")
            return
        }
        try {
            // Only claim to be recording once audio has reached the file.
            while (audio.length() == 0L && !stop.isCompleted) delay(10)
            if (!stop.isCompleted) {
                state.value = RecordingState.Recording(new.captureId, SystemClock.elapsedRealtime())
                // The Inbox entry is made now, so it is there even if this recording is never stopped.
                // A failure is tried again, and reported, when the recording is saved.
                runCatching { audio = app.recordings.addToInbox(new) }
                stop.await()
            }
        } finally {
            // Throws if no audio was captured, which the empty file shows.
            runCatching { recorder.stop() }
            recorder.release()
        }

        state.value = RecordingState.Saving
        if (audio.length() == 0L) {
            audio.delete()
            state.value = RecordingState.Failed("Nothing was recorded.")
            return
        }
        val interruption = stop.await()
        state.value = try {
            app.recordings.flush(audio)
            app.recordings.addToInbox(new)
            if (stoppedFromNotification || interruption != null) notifySaved(interruption)
            RecordingState.Saved(new.captureId, interruption)
        } catch (e: Exception) {
            RecordingState.Failed("Could not add the voice capture to the Inbox: ${e.message}. The recording is kept, and added when the app next starts.")
        }
    }

    private fun startRecorder(file: File, onInterrupted: (String) -> Unit): MediaRecorder {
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
            recorder.setOnErrorListener { _, _, _ -> onInterrupted("The recorder failed.") }
            // A phone call, or an app given priority over this one, leaves the recorder
            // running but hearing only silence. Better to stop and keep what was said.
            recorder.registerAudioRecordingCallback(
                mainExecutor,
                object : AudioManager.AudioRecordingCallback() {
                    override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                        if (configs.any { it.isClientSilenced }) onInterrupted("Something else took the microphone, such as a phone call.")
                    }
                },
            )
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
            .setWhen(startedAt)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_recording), "Stop and save", stop).build())
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.build()
    }

    // For a stop made away from the app, where nothing else says it was saved.
    private fun notifySaved(interruption: String?) {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_recording)
            .setContentTitle(if (interruption == null) "Voice capture saved on this phone" else "Recording stopped and saved")
            .setContentText(interruption)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .setAutoCancel(true)
        // An interruption stays until it has been seen, since more may need saying.
        if (interruption == null) notification.setTimeoutAfter(60_000)
        notifications.notify(RESULT, notification.build())
    }

    companion object {
        const val ONGOING = 1
        const val RESULT = 2
        private const val CHANNEL = "voice-capture"
        private const val ACTION_STOP = "dev.salamifocus.STOP_RECORDING"
        private const val ACTION_SHOW = "dev.salamifocus.SHOW_RECORDING"
        private const val EXTRA_FROM_NOTIFICATION = "from_notification"

        /** Starts recording, unless already doing so. The app must be on screen and allowed to use the microphone. */
        fun start(context: Context) {
            val app = context.applicationContext as SalamifocusApp
            // Replaces the last recording's outcome straight away.
            if (app.recordingState.value !is RecordingState.Recording) app.recordingState.value = RecordingState.Starting
            context.startForegroundService(Intent(context, RecordingService::class.java))
        }

        /** Posts the notification of the recording in progress, once the app is allowed to. */
        fun showNotification(context: Context) {
            context.startService(Intent(context, RecordingService::class.java).setAction(ACTION_SHOW))
        }

        fun stop(context: Context) {
            context.startService(stopIntent(context))
        }

        private fun stopIntent(context: Context) = Intent(context, RecordingService::class.java).setAction(ACTION_STOP)
    }
}
