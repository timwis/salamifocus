package dev.salamifocus

import android.app.Application
import com.powersync.DatabaseDriverFactory
import com.powersync.PowerSyncDatabase
import dev.salamifocus.data.AppSchema
import dev.salamifocus.data.Completion
import dev.salamifocus.data.Connector
import dev.salamifocus.data.Lists
import dev.salamifocus.data.RecordingUploadWorker
import dev.salamifocus.data.RecordingUploads
import dev.salamifocus.data.Recordings
import dev.salamifocus.data.ServerApi
import dev.salamifocus.data.SessionStore
import dev.salamifocus.data.Tasks
import dev.salamifocus.data.UploadWorker
import dev.salamifocus.recording.RecordingState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class SalamifocusApp : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    lateinit var sessions: SessionStore
    lateinit var api: ServerApi
    lateinit var database: PowerSyncDatabase
    lateinit var tasks: Tasks
    lateinit var lists: Lists
    lateinit var completion: Completion
    lateinit var recordings: Recordings
    lateinit var recordingUploads: RecordingUploads
    val recordingState = MutableStateFlow<RecordingState>(RecordingState.Idle)

    override fun onCreate() {
        super.onCreate()
        sessions = SessionStore(this)
        api = ServerApi()
        database = PowerSyncDatabase(
            factory = DatabaseDriverFactory(this),
            schema = AppSchema,
            dbFilename = "salamifocus.db",
        )
        tasks = Tasks(database)
        lists = Lists(database)
        completion = Completion(database)
        recordings = Recordings(this, tasks)
        recordingUploads = RecordingUploads(database, recordings, sessions, api)
        // Listed now, before anything can start a new recording.
        val cutOff = recordings.unadded()
        scope.launch { recordings.recover(cutOff) }
        scope.launch { recordings.discardProcessed() }

        // Sync whenever there is a session. Signing out stops syncing but keeps
        // local data, including changes that have not uploaded yet.
        scope.launch {
            sessions.session.collect { session ->
                if (session == null) database.disconnect()
                else database.connect(Connector(sessions, api))
            }
        }

        // Whenever there are changes to upload and a session to upload them
        // with, queue a job so they still upload if the app closes first.
        scope.launch {
            combine(tasks.pendingUploads(), sessions.session) { pending, session -> pending > 0 && session != null }
                .distinctUntilChanged()
                .filter { it }
                .collect { UploadWorker.schedule(this@SalamifocusApp) }
        }

        // Likewise whenever a recording is ready to upload, which includes those left waiting
        // when the app last closed.
        scope.launch {
            combine(recordingUploads.waiting(), sessions.session) { waiting, session -> if (session == null) emptySet() else waiting }
                .distinctUntilChanged()
                .filter { it.isNotEmpty() }
                .collect { RecordingUploadWorker.schedule(this@SalamifocusApp) }
        }
    }

    /** On opening the app, tries the waiting recordings again now rather than when a retry was due. */
    fun resumeRecordingUploads() {
        scope.launch {
            if (sessions.session.value != null && recordingUploads.waiting().first().isNotEmpty()) RecordingUploadWorker.schedule(this@SalamifocusApp)
        }
    }
}
