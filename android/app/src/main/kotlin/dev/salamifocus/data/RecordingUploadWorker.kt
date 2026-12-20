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

        /** Queues a job after any existing one, so a recording that has just become ready is not missed. */
        fun schedule(context: Context) = enqueue(context, ExistingWorkPolicy.APPEND_OR_REPLACE)

        /** Starts again now, unless a job is already running, rather than waiting out a retry's delay. */
        suspend fun resume(context: Context) {
            val jobs = withContext(Dispatchers.IO) { WorkManager.getInstance(context).getWorkInfosForUniqueWork(NAME).get() }
            if (jobs.none { it.state == WorkInfo.State.RUNNING }) enqueue(context, ExistingWorkPolicy.REPLACE)
        }

        private fun enqueue(context: Context, policy: ExistingWorkPolicy) {
            val request = OneTimeWorkRequestBuilder<RecordingUploadWorker>()
                .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, policy, request)
        }
    }
}
