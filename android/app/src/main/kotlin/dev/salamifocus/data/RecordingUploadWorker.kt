package dev.salamifocus.data

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.salamifocus.SalamifocusApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Uploads voice capture recordings once the phone has a network, including after the app has closed or been
 * killed. A failed attempt is retried later, with Android choosing when.
 */
class RecordingUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        when ((applicationContext as SalamifocusApp).recordingUploads.uploadWaiting()) {
            UploadOutcome.TRY_AGAIN -> Result.retry()
            // Signing in schedules this again.
            UploadOutcome.DONE, UploadOutcome.SIGNED_OUT -> Result.success()
        }

    companion object {
        const val NAME = "recording-upload"

        /**
         * Uploads the waiting recordings now, rather than after a failed job's retry delay, which can grow to hours.
         * A running job may already have listed what was waiting, so a new one then follows it.
         */
        suspend fun schedule(context: Context) {
            val jobs = withContext(Dispatchers.IO) { WorkManager.getInstance(context).getWorkInfosForUniqueWork(NAME).get() }
            val running = jobs.any { it.state == WorkInfo.State.RUNNING }
            enqueue(context, if (running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE)
        }

        private fun enqueue(context: Context, policy: ExistingWorkPolicy) {
            val request = OneTimeWorkRequestBuilder<RecordingUploadWorker>()
                .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, policy, request)
        }
    }
}
