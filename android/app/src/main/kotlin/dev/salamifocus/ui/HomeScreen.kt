package dev.salamifocus.ui

import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.core.util.Consumer
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.FolderScope

private enum class Destination(val label: String, @param:DrawableRes val icon: Int) {
    INBOX("Inbox", R.drawable.ic_inbox),
    PERSONAL("Personal", R.drawable.ic_personal),
    WORK("Work", R.drawable.ic_work),
    TAGS("Tags", R.drawable.ic_tag),
}

/** The signed-in app: the Inbox, and the lists of tasks by context, one tap apart. */
@Composable
fun HomeScreen(app: SalamifocusApp) {
    var destination by rememberSaveable { mutableStateOf(Destination.INBOX) }
    // Each keeps its place (a tag opened, text half typed) while another is shown.
    val kept = rememberSaveableStateHolder()
    BackHandler(enabled = destination != Destination.INBOX) { destination = Destination.INBOX }
    // Kept here so that a capture that could not be saved is still shown after a visit to another list.
    val capture = rememberCaptureState(app)
    val activity = LocalActivity.current as ComponentActivity
    DisposableEffect(activity) {
        // Only MainActivity.inbox reaches the app this way when it is already open.
        val toInbox = Consumer<Intent> { destination = Destination.INBOX }
        activity.addOnNewIntentListener(toInbox)
        onDispose { activity.removeOnNewIntentListener(toInbox) }
    }
    val completing = rememberCompleting(app)
    CompletingQuestion(completing)
    Scaffold(
        snackbarHost = { SnackbarHost(completing.messages) },
        bottomBar = {
            NavigationBar {
                Destination.entries.forEach {
                    NavigationBarItem(
                        selected = it == destination,
                        onClick = { destination = it },
                        icon = { Icon(painterResource(it.icon), contentDescription = null) },
                        label = { Text(it.label) },
                        modifier = Modifier.testTag("go-${it.name.lowercase()}"),
                    )
                }
            }
        },
    ) { padding ->
        Box(modifier = Modifier.padding(padding).consumeWindowInsets(padding).safeDrawingPadding()) {
            kept.SaveableStateProvider(destination) {
                when (destination) {
                    Destination.INBOX -> InboxScreen(app, capture)
                    Destination.PERSONAL -> ActionableScreen(app, FolderScope.PERSONAL, destination.label, completing::tap)
                    Destination.WORK -> ActionableScreen(app, FolderScope.WORK, destination.label, completing::tap)
                    Destination.TAGS -> TagsScreen(app, completing::tap)
                }
            }
        }
    }
}
