package dev.salamifocus.ui

import android.media.MediaPlayer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import java.io.File

/** Plays one recording at a time. */
@Stable
class Playback {
    var playing by mutableStateOf<File?>(null)
        private set
    var failed by mutableStateOf<File?>(null)
        private set
    private var player: MediaPlayer? = null

    fun play(recording: File) {
        stop()
        failed = null
        val next = MediaPlayer()
        try {
            next.setDataSource(recording.path)
            next.setOnCompletionListener { stop() }
            next.setOnErrorListener { _, _, _ ->
                stop()
                failed = recording
                true
            }
            next.prepare()
            next.start()
            player = next
            playing = recording
        } catch (e: Exception) {
            next.release()
            failed = recording
        }
    }

    fun stop() {
        player?.release()
        player = null
        playing = null
    }
}

/** Playback that ends when the screen is left. */
@Composable
fun rememberPlayback(): Playback {
    val playback = remember { Playback() }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { playback.stop() }
    DisposableEffect(playback) { onDispose { playback.stop() } }
    return playback
}

@Composable
fun PlayButton(playback: Playback, recording: File, modifier: Modifier = Modifier) {
    val playing = playback.playing == recording
    if (playback.failed == recording) Text("Could not play the recording", color = MaterialTheme.colorScheme.error)
    TextButton(onClick = { if (playing) playback.stop() else playback.play(recording) }, modifier = modifier.testTag("play")) {
        Text(if (playing) "Stop playing" else "Play")
    }
}
