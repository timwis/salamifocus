package dev.salamifocus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.ListedTask
import dev.salamifocus.data.PlacedTag

/** The tag hierarchy. Opening a tag shows the unfinished tasks carrying it or any tag beneath it. */
@Composable
fun TagsScreen(app: SalamifocusApp, onComplete: (ListedTask) -> Unit) {
    val tags by remember { app.lists.tags() }.collectAsStateWithLifecycle(initialValue = null)
    var opened by rememberSaveable { mutableStateOf<String?>(null) }
    // A tag deleted on another device while it is open goes back to the hierarchy.
    val tag = tags?.find { it.id == opened }
    BackHandler(enabled = tag != null) { opened = null }
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        if (tag == null) {
            ScreenHeader(app, "Tags")
            TagHierarchy(tags, onOpen = { opened = it.id })
        } else {
            ScreenHeader(app, tag.name, onBack = { opened = null })
            val groups by remember(tag.id) { app.lists.tagged(tag.id) }.collectAsStateWithLifecycle(initialValue = null)
            groups?.let { if (it.isEmpty()) Notice("Nothing left to do here.") else TaskList(it, onComplete) }
        }
    }
}

@Composable
private fun TagHierarchy(tags: List<PlacedTag>?, onOpen: (PlacedTag) -> Unit) {
    if (tags?.isEmpty() == true) Notice("No tags yet. Create them on the desktop.")
    LazyColumn(modifier = Modifier.fillMaxWidth().testTag("tags")) {
        items(tags.orEmpty(), key = { it.id }) { tag ->
            Column(modifier = Modifier.fillMaxWidth().clickable { onOpen(tag) }) {
                Text(tag.name, modifier = Modifier.padding(start = 20.dp * (tag.depth - 1), top = 12.dp, bottom = 12.dp))
                HorizontalDivider()
            }
        }
    }
}

/** Said in place of a list with nothing in it. */
@Composable
fun Notice(text: String) {
    Text(text, modifier = Modifier.padding(vertical = 24.dp).testTag("notice"))
}
