package dev.salamifocus.ui

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.salamifocus.SalamifocusApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as SalamifocusApp
        setContent {
            MaterialTheme {
                val session by app.sessions.session.collectAsStateWithLifecycle()
                if (session == null) SignInScreen(app) else HomeScreen(app)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        (application as SalamifocusApp).resumeRecordingUploads()
    }

    companion object {
        /** Opens the Inbox, or returns to it if the app is open. The launcher's own intent, so that both reach the same screen. */
        fun inbox(context: Context): Intent = Intent.makeMainActivity(ComponentName(context, MainActivity::class.java))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
}
