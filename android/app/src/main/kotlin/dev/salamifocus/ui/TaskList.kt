package dev.salamifocus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.salamifocus.data.ListedTask
import dev.salamifocus.data.PlacedTag
import dev.salamifocus.data.TaskGroup
import dev.salamifocus.data.UNTAGGED
import dev.salamifocus.data.Unavailable

/** Tasks under headings that show each tag's full path and stay in view while its tasks scroll. Tapping one completes it. */
@Composable
fun TaskList(groups: List<TaskGroup>, onComplete: (ListedTask) -> Unit) {
    LazyColumn(modifier = Modifier.fillMaxWidth().testTag("tasks")) {
        groups.forEach { (tag, tasks) ->
            val group = tag?.id ?: UNTAGGED
            stickyHeader(key = group) {
                Text(
                    tag?.path?.joinToString(" : ") ?: "Untagged",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(top = 16.dp, bottom = 4.dp).semantics { heading() },
                )
            }
            items(tasks, key = { "$group/${it.id}" }) { task ->
                TaskRow(task, tag, onComplete, modifier = Modifier.animateItem())
            }
        }
    }
}

@Composable
private fun TaskRow(task: ListedTask, under: PlacedTag?, onComplete: (ListedTask) -> Unit, modifier: Modifier) {
    Column(modifier = modifier) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth().toggleable(value = false, role = Role.Checkbox) { onComplete(task) }.padding(vertical = 8.dp),
        ) {
            Checkbox(checked = false, onCheckedChange = null)
            Column {
                val muted = MaterialTheme.colorScheme.onSurfaceVariant
                Text(task.title, color = if (task.unavailable.isEmpty()) MaterialTheme.colorScheme.onSurface else muted)
                val details = details(task, under)
                if (details.isNotEmpty()) Text(details, style = MaterialTheme.typography.bodySmall, color = muted)
            }
        }
        HorizontalDivider()
    }
}

/** A task's project, so that it lines up from row to row, its tags besides the one it is listed under, what holds it back and its dates. */
@Composable
private fun details(task: ListedTask, under: PlacedTag?): AnnotatedString {
    val overdue = SpanStyle(color = MaterialTheme.colorScheme.error)
    val parts = buildList {
        task.projectName?.let { add(AnnotatedString(it)) }
        val others = task.tags.filter { it.id != under?.id }
        if (others.isNotEmpty()) add(AnnotatedString(others.joinToString { it.name }))
        task.unavailable.forEach { reason ->
            when (reason) {
                Unavailable.BLOCKED -> add(AnnotatedString("Blocked"))
                Unavailable.DEFERRED -> task.deferredUntil?.let { add(AnnotatedString("Deferred until ${describeDeferral(it)}")) }
                Unavailable.PAUSED -> add(AnnotatedString("Project paused"))
            }
        }
        task.dueBy?.let {
            val due = "Due ${describeDue(it)}"
            add(if (task.overdue) buildAnnotatedString { withStyle(overdue) { append(due) } } else AnnotatedString(due))
        }
        if (task.repeats) add(AnnotatedString("Repeats monthly"))
    }
    return buildAnnotatedString {
        parts.forEachIndexed { index, part ->
            if (index > 0) append(" · ")
            append(part)
        }
    }
}
