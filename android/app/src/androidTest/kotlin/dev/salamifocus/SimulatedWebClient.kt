package dev.salamifocus

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.Instant
import java.util.UUID

/**
 * Another signed-in client, standing in for the desktop web client, that
 * writes through the real upload endpoint exactly as its sync queue would.
 */
class SimulatedWebClient private constructor(private val serverUrl: String, private val token: String) {
    /** Renames a task and returns the server's outcome ("applied" or "rejected"). */
    fun rename(taskId: String, title: String): String = write("rename_task", "PATCH", "tasks", taskId, mapOf("title" to title))

    /** One operation writing one row, returning the server's outcome. */
    fun write(operation: String, method: String, table: String, id: String, data: Map<String, String>): String {
        val metadata = buildJsonObject {
            put("op_id", UUID.randomUUID().toString())
            put("op", operation)
        }.toString()
        val body = buildJsonObject {
            put("entries", buildJsonArray {
                add(buildJsonObject {
                    put("op", method)
                    put("table", table)
                    put("id", id)
                    putJsonObject("data") { data.forEach { (column, value) -> put(column, value) } }
                    put("metadata", metadata)
                })
            })
        }
        val response = post(serverUrl, "/api/sync/upload", body.toString(), token)
        return Json.parseToJsonElement(response).jsonObject["results"]!!.jsonArray[0].jsonObject["outcome"]!!.jsonPrimitive.content
    }

    /** Creates a tag, beneath [parentId] if given, and returns its id. */
    fun createTag(name: String, parentId: String? = null): String =
        create("create_tag", "tags", mapOf("name" to name, "position" to "a0") + ofNotNull("parent_id" to parentId))

    fun createFolder(name: String, parentId: String? = null): String =
        create("create_folder", "folders", mapOf("name" to name, "position" to "a0") + ofNotNull("parent_id" to parentId))

    fun createProject(name: String, folderId: String? = null): String =
        create("create_project", "projects", mapOf("name" to name, "kind" to "project", "position" to "a0") + ofNotNull("folder_id" to folderId))

    /** Creates a task in a project, beneath [parentId] if given, carrying these tags, and returns its id. */
    fun createTask(title: String, projectId: String, vararg tagIds: String, parentId: String? = null): String {
        val data = mapOf("title" to title, "project_id" to projectId, "position" to "a0", "created_at" to Instant.now().toString())
        val taskId = create("create_task", "tasks", data + ofNotNull("parent_id" to parentId))
        for (tagId in tagIds) create("tag_task", "task_tags", mapOf("task_id" to taskId, "tag_id" to tagId))
        return taskId
    }

    /** Changes one row, which the server must accept. */
    fun change(operation: String, table: String, id: String, vararg data: Pair<String, String>) =
        check(write(operation, "PATCH", table, id, data.toMap()) == "applied") { "The server refused $operation" }

    private fun create(operation: String, table: String, data: Map<String, String>): String {
        val id = UUID.randomUUID().toString()
        check(write(operation, "PUT", table, id, data) == "applied") { "The server refused $operation" }
        return id
    }

    private fun ofNotNull(entry: Pair<String, String?>): Map<String, String> = entry.second?.let { mapOf(entry.first to it) }.orEmpty()

    /** A voice capture's recording as the server serves it, or null if it has not been uploaded. */
    fun recording(captureId: String): ByteArray? {
        val request = Request.Builder().url("$serverUrl/api/recordings/$captureId").header("Authorization", "Bearer $token").build()
        http.newCall(request).execute().use { response ->
            if (response.code == 404) return null
            check(response.isSuccessful) { "Fetching the recording failed with ${response.code}" }
            return response.body.bytes()
        }
    }

    /** Appends to the part of a recording the server holds, as an earlier upload from the phone would have. */
    fun appendToRecording(captureId: String, offset: Long, bytes: ByteArray) {
        val request = Request.Builder()
            .url("$serverUrl/api/recordings/$captureId/upload")
            .header("Authorization", "Bearer $token")
            .header("Upload-Offset", offset.toString())
            .patch(bytes.toRequestBody("application/offset+octet-stream".toMediaType()))
            .build()
        http.newCall(request).execute().use { response -> check(response.isSuccessful) { "Appending failed with ${response.code}" } }
    }

    companion object {
        private val http = OkHttpClient()

        fun signIn(serverUrl: String, password: String): SimulatedWebClient {
            val body = buildJsonObject {
                put("password", password)
                put("client", "web-simulated")
            }
            val response = post(serverUrl, "/api/auth/sign-in", body.toString(), null)
            return SimulatedWebClient(serverUrl, Json.parseToJsonElement(response).jsonObject["token"]!!.jsonPrimitive.content)
        }

        private fun post(serverUrl: String, path: String, json: String, token: String?): String {
            val request = Request.Builder()
                .url(serverUrl + path)
                .post(json.toRequestBody("application/json".toMediaType()))
                .apply { if (token != null) header("Authorization", "Bearer $token") }
                .build()
            http.newCall(request).execute().use { response ->
                check(response.isSuccessful) { "$path failed with ${response.code}" }
                return response.body.string()
            }
        }
    }
}
