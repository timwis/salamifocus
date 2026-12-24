package dev.salamifocus.ui

import android.os.SystemClock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import dev.salamifocus.SalamifocusApp
import dev.salamifocus.data.Inside
import dev.salamifocus.data.ListedTask
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

/** A tap this soon after another is taken for the end of a double tap. */
const val DOUBLE_TAP_MILLIS = 500L

/**
 * Completes the tasks tapped in a list. One with unfinished tasks beneath it is asked about first; any other is
 * completed at once, with a moment to undo it, since a tap is easily made by accident.
 */
@Stable
class Completing(private val app: SalamifocusApp, private val screen: CoroutineScope) {
    data class Question(val task: ListedTask, val inside: Inside)

    val messages = SnackbarHostState()
    var question by mutableStateOf<Question?>(null)
        private set

    private var lastTap = 0L

    /** Completes a tapped task. The list closes up over it, so the second tap of a double tap lands on the next one and is ignored. */
    fun tap(task: ListedTask) {
        val now = SystemClock.uptimeMillis()
        val doubleTap = now - lastTap < DOUBLE_TAP_MILLIS
        lastTap = now
        if (!doubleTap) complete(task)
    }

    fun complete(task: ListedTask, confirmed: Boolean = false) {
        question = null
        attempt("Could not complete “${task.title}”", { app.completion.complete(task.id, confirmed) }) { inside ->
            when {
                inside != null -> question = Question(task, inside)
                // Undoing reopens only the task itself, so it is not offered for tasks completed together.
                confirmed -> say("Completed “${task.title}” and the tasks beneath it")
                say("Completed “${task.title}”", undo = true) == SnackbarResult.ActionPerformed ->
                    attempt("Could not undo completing “${task.title}”", { app.completion.undo(task.id) }) {}
            }
        }
    }

    fun cancel() {
        question = null
    }

    /** Runs a write to its end even if the screen closes, then [done] with its result, or says why it failed. */
    private fun <T> attempt(failure: String, write: suspend () -> T, done: suspend (T) -> Unit) {
        screen.launch {
            val result = try {
                app.scope.async { write() }.await()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say("$failure: ${e.message ?: e.javaClass.simpleName}")
                return@launch
            }
            done(result)
        }
    }

    private suspend fun say(message: String, undo: Boolean = false): SnackbarResult {
        messages.currentSnackbarData?.dismiss()
        return messages.showSnackbar(message, actionLabel = if (undo) "Undo" else null, duration = SnackbarDuration.Long)
    }
}

@Composable
fun rememberCompleting(app: SalamifocusApp): Completing {
    val scope = rememberCoroutineScope()
    return remember { Completing(app, scope) }
}

@Composable
fun CompletingQuestion(completing: Completing) {
    val (task, inside) = completing.question ?: return
    val beneath = if (inside.unfinished == 1) "1 unfinished task" else "${inside.unfinished} unfinished tasks"
    val stopping = when (inside.repeating) {
        0 -> ""
        1 -> " 1 repeating task among them will stop repeating."
        else -> " ${inside.repeating} repeating tasks among them will stop repeating."
    }
    AlertDialog(
        onDismissRequest = completing::cancel,
        text = { Text("Complete “${task.title}” and $beneath beneath it?$stopping") },
        confirmButton = { TextButton(onClick = { completing.complete(task, confirmed = true) }) { Text("Complete all") } },
        dismissButton = { TextButton(onClick = completing::cancel) { Text("Cancel") } },
    )
}
