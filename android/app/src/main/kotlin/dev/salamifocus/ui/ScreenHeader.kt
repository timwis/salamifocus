package dev.salamifocus.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.powersync.sync.SyncStatusData
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp

/** A screen's name, with a way back if there is somewhere to go back to, and how syncing stands. */
@Composable
fun ScreenHeader(app: SalamifocusApp, title: String, onBack: (() -> Unit)? = null, action: @Composable () -> Unit = {}) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.heightIn(min = 48.dp)) {
        if (onBack != null) IconButton(onClick = onBack) { Icon(painterResource(R.drawable.ic_back), contentDescription = "Back") }
        Text(
            title,
            style = MaterialTheme.typography.headlineSmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).semantics { heading() }.testTag("title"),
        )
        action()
    }
    val pending by remember { app.tasks.pendingUploads() }.collectAsStateWithLifecycle(initialValue = 0L)
    val waitingRecordings by remember { app.recordingUploads.waiting() }.collectAsStateWithLifecycle(initialValue = emptySet())
    val status by remember { app.database.currentStatus.asFlow() }.collectAsStateWithLifecycle(initialValue = null)
    Text(
        describe(status, pending + waitingRecordings.size),
        style = MaterialTheme.typography.bodySmall,
        modifier = Modifier.testTag("sync-status"),
    )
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
