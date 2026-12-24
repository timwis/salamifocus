package dev.salamifocus.ui

import androidx.activity.compose.BackHandler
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.FolderScope
import dev.salamifocus.data.ListedTask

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
    val completing = rememberCompleting(app)
    CompletingQuestion(completing)
    val onComplete = { task: ListedTask -> completing.complete(task) }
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
                    Destination.INBOX -> InboxScreen(app)
                    Destination.PERSONAL -> ActionableScreen(app, FolderScope.PERSONAL, destination.label, onComplete)
                    Destination.WORK -> ActionableScreen(app, FolderScope.WORK, destination.label, onComplete)
                    Destination.TAGS -> TagsScreen(app, onComplete)
                }
            }
        }
    }
}
