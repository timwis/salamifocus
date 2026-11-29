package dev.salamifocus.data

import android.content.Context
import java.io.File
import java.io.FileInputStream

/** The type of audio this phone records: AAC in ADTS frames. */
const val RECORDING_TYPE = "audio/aac"

/**
 * The recordings of voice captures, each named after its capture. They are kept
 * in the app's files, not its cache, so nothing but the app removes them.
 */
class Recordings(context: Context) {
    private val directory = File(context.filesDir, "recordings")

    fun file(captureId: String): File = File(directory.apply { mkdirs() }, "$captureId.aac")

    /** Returns once the recording's bytes would survive the phone losing power. */
    fun flush(file: File) = FileInputStream(file).use { it.fd.sync() }
}
