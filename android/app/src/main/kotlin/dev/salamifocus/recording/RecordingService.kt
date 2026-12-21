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
import dev.salamifocus.data.UnaddedRecording
import dev.salamifocus.ui.MainActivity
import dev.salamifocus.ui.RecordActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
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

/** Why a recording is to stop: [interruption] when it was not the user who asked. */
private class Stop(val interruption: String? = null, val fromNotification: Boolean = false)

/**
 * Records a voice capture. As a foreground service of the microphone type it
 * keeps recording when the screen locks or the app goes to the background.
 */
class RecordingService : Service() {
    private val app get() = application as SalamifocusApp
    private val notifications get() = getSystemService(NotificationManager::class.java)

    // Completed to end the latest recording.
    private var stop: CompletableDeferred<Stop>? = null
    private var recording: Job? = null
    private var startedAt = 0L
    private var lastStartId = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        when (intent?.action) {
            ACTION_STOP -> stop?.complete(Stop(fromNotification = intent.getBooleanExtra(EXTRA_FROM_NOTIFICATION, false)))
                ?: stopSelf(startId)
            // The notification is dropped if posted before the app may show it, so it is posted again.
            ACTION_SHOW -> if (stop?.isCompleted == false) {
                notifications.notify(ONGOING, ongoingNotification())
            } else if (recording?.isActive != true) {
                stopSelf(startId)
            }
            else -> if (stop?.isCompleted != false) start()
        }
        // A recording the system had to kill is not resumed: what it wrote is already saved.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stop?.complete(Stop())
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
        val stop = CompletableDeferred<Stop>().also { this.stop = it }
        recording = app.scope.launch(Dispatchers.Main.immediate) {
            // The last recording may still be being saved.
            previous?.join()
            val new = app.recordings.create()
            // Not uploaded until it is finished and saved, even if another recording finishes first.
            app.recordings.beingRecorded.update { it + new.captureId }
            try {
                record(stop, new)
            } finally {
                app.recordings.beingRecorded.update { it - new.captureId }
            }
            if (this@RecordingService.stop === stop) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf(lastStartId)
            }
        }
    }

    private suspend fun record(stop: CompletableDeferred<Stop>, new: UnaddedRecording) {
        // A newer recording may be waiting for this one to be saved, and its state then stands.
        fun publish(state: RecordingState) {
            if (this.stop === stop) app.recordingState.value = state
        }

        // Also notified, since the phone may have been put away.
        fun fail(reason: String) {
            publish(RecordingState.Failed(reason))
            notifyResult("Voice capture problem", reason)
        }

        publish(RecordingState.Starting)
        val recorder = try {
            startRecorder(new.file, onInterrupted = { stop.complete(Stop(interruption = it)) })
        } catch (e: Exception) {
            new.file.delete()
            fail("Could not start recording: ${e.message}")
            return
        }
        try {
            // Only claim to be recording once audio has reached the file.
            while (new.file.length() == 0L && !stop.isCompleted) delay(10)
            if (!stop.isCompleted) {
                publish(RecordingState.Recording(new.captureId, SystemClock.elapsedRealtime()))
                // The Inbox entry is made now, so it is there even if this recording is never stopped.
                // A failure is tried again, and reported, when the recording is saved.
                runCatching { app.recordings.addToInbox(new) }
                stop.await()
            }
        } finally {
            // Throws if no audio was captured, which the empty file shows.
            runCatching { recorder.stop() }
            recorder.release()
        }

        publish(RecordingState.Saving)
        val why = stop.await()
        // It may have moved even if adding it to the Inbox then failed.
        val audio = app.recordings.locate(new)
        if (audio.length() == 0L) {
            audio.delete()
            fail(listOfNotNull("Nothing was recorded.", why.interruption).joinToString(" "))
            return
        }
        try {
            app.recordings.flush(audio)
            app.recordings.addToInbox(new)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail("Could not add the voice capture to the Inbox: ${e.message}. The recording is kept, and added when the app next starts.")
            return
        }
        // For a stop made away from the app, where nothing else says it was saved.
        if (why.interruption != null) {
            notifyResult("Recording stopped and saved", why.interruption)
        } else if (why.fromNotification) {
            // Nothing more to say, so it goes by itself.
            notifyResult("Voice capture saved on this phone", timeout = 60_000)
        }
        publish(RecordingState.Saved(new.captureId, why.interruption))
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
            recorder.setMaxDuration(maxDurationMs)
            recorder.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) onInterrupted(MAX_DURATION_REACHED)
            }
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

    private fun notifyResult(title: String, text: String? = null, timeout: Long? = null) {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_recording)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .setAutoCancel(true)
        if (timeout != null) notification.setTimeoutAfter(timeout)
        notifications.notify(RESULT, notification.build())
    }

    companion object {
        const val ONGOING = 1
        const val RESULT = 2
        private const val CHANNEL = "voice-capture"
        private const val ACTION_STOP = "dev.salamifocus.STOP_RECORDING"
        private const val ACTION_SHOW = "dev.salamifocus.SHOW_RECORDING"
        private const val EXTRA_FROM_NOTIFICATION = "from_notification"
        const val MAX_DURATION_REACHED = "Voice captures stop after a minute."

        /**
         * The longest a voice capture records before the recorder stops it, as a failsafe against one left running
         * by a pocket dial, say. Captures are expected to take seconds. Lowered by tests.
         */
        var maxDurationMs = 60_000

        /** Starts recording, unless already doing so. The app must be on screen and allowed to use the microphone. */
        fun start(context: Context) {
            val app = context.applicationContext as SalamifocusApp
            // Replaces the last recording's outcome straight away.
            if (app.recordingState.value !is RecordingState.Recording) app.recordingState.value = RecordingState.Starting
            // Not startForegroundService, which crashes the app if going into the foreground then fails.
            context.startService(Intent(context, RecordingService::class.java))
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
