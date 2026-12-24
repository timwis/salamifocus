package dev.salamifocus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.salamifocus.R
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.Actionable
import dev.salamifocus.data.FolderScope
import dev.salamifocus.data.ListedTask
import dev.salamifocus.data.UNTAGGED

/** The tasks that can be worked on now in one part of the user's life, all of them or under one tag. */
@Composable
fun ActionableScreen(app: SalamifocusApp, scope: FolderScope, name: String, onComplete: (ListedTask) -> Unit) {
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    val list by remember(scope, chosen) { app.lists.actionable(scope, chosen) }.collectAsStateWithLifecycle(initialValue = null)
    BackHandler(enabled = chosen != null) { chosen = null }
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        ScreenHeader(app, name)
        val actionable = list ?: return@Column
        when {
            actionable.designated == null -> Notice("Waiting for the first sync.")
            !actionable.designated -> Notice("No $name folder chosen. Choose one in Settings on the desktop.")
            else -> {
                TagChoice(actionable, chosen, onChoose = { chosen = it })
                if (actionable.groups.isEmpty()) Notice("Nothing available.") else TaskList(actionable.groups, onComplete)
            }
        }
    }
}

/** Narrows the list to a tag that has something available, and those beneath it. */
@Composable
private fun TagChoice(actionable: Actionable, chosen: String?, onChoose: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val current = when (chosen) {
        null -> "All tags"
        UNTAGGED -> "Untagged"
        else -> actionable.tags.find { it.id == chosen }?.name ?: "Deleted tag"
    }
    Box {
        FilterChip(
            selected = chosen != null,
            onClick = { open = true },
            label = { Text(current) },
            trailingIcon = { Icon(painterResource(R.drawable.ic_drop_down), contentDescription = null) },
            modifier = Modifier.testTag("choose-tag"),
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            @Composable
            fun choice(name: String, id: String?, depth: Int = 1) = DropdownMenuItem(
                text = { Text(name, modifier = Modifier.padding(start = 20.dp * (depth - 1))) },
                onClick = {
                    onChoose(id)
                    open = false
                },
            )
            choice("All tags", null)
            actionable.tags.forEach { choice(it.name, it.id, it.depth) }
            if (actionable.untagged) choice("Untagged", UNTAGGED)
        }
    }
}
