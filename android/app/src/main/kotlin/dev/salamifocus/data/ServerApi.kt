package dev.salamifocus.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class SessionEndedException : IOException("The server no longer accepts this session.")

/** The server turned the sign-in down, for example for a wrong password; the message says why. */
class SignInRefusedException(message: String) : IOException(message)

/** The server has no voice capture with that id: its row has not reached the server yet, or the server predates recordings. */
class CaptureNotOnServerException : IOException("The server does not have this voice capture yet.")

/** The server holds a different amount of the recording than was assumed, and the upload should carry on from [offset]. */
class UploadOffsetException(val offset: Long) : IOException("The server holds $offset bytes of the recording.")

/** The server refuses the recording, and trying again will not change that. */
class RecordingRefusedException(message: String) : IOException(message)

/** How much of a recording the server holds, and whether it has recorded receiving all of it. */
data class RecordingUploadState(val offset: Long, val received: Boolean)

/** The app server's HTTP endpoints. Sync itself goes through the PowerSync SDK. */
class ServerApi(
    private val http: OkHttpClient =
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build(),
) {
    suspend fun signIn(serverUrl: String, password: String): Session {
        val body = buildJsonObject {
            put("password", password)
            put("client", "android")
        }
        val response = post(serverUrl, "/api/auth/sign-in", body.toString(), token = null)
        val token = Json.parseToJsonElement(response).jsonObject["token"]!!.jsonPrimitive.content
        return Session(serverUrl, token)
    }

    suspend fun signOut(session: Session) {
        runCatching { post(session.serverUrl, "/api/auth/sign-out", "{}", session.token) }
    }

    suspend fun syncToken(session: Session): String {
        val response = post(session.serverUrl, "/api/sync/token", "{}", session.token)
        return Json.parseToJsonElement(response).jsonObject["token"]!!.jsonPrimitive.content
    }

    suspend fun upload(session: Session, entries: JsonArray) {
        val body = buildJsonObject { put("entries", entries) }
        post(session.serverUrl, "/api/sync/upload", body.toString(), session.token)
    }

    suspend fun recordingUploadState(session: Session, captureId: String): RecordingUploadState {
        val body = recordingCall(session, "/api/recordings/$captureId/upload", "GET", null)
        return RecordingUploadState(body.long("offset") ?: 0L, body["received"]?.jsonPrimitive?.booleanOrNull ?: false)
    }

    /** Appends [bytes] to the recording held by the server, which must already hold [offset] bytes. Returns how many it then holds. */
    suspend fun appendToRecording(session: Session, captureId: String, offset: Long, bytes: ByteArray): Long {
        val body = recordingCall(
            session,
            "/api/recordings/$captureId/upload",
            "PATCH",
            bytes.toRequestBody("application/offset+octet-stream".toMediaType()),
            headers = mapOf("Upload-Offset" to offset.toString()),
        )
        return body.long("offset") ?: throw IOException("The server did not say how much of the recording it holds.")
    }

    /** Asks the server to check what it holds against the whole recording and keep it. */
    suspend fun finishRecording(session: Session, captureId: String, size: Long, sha256: String) {
        val json = buildJsonObject {
            put("size", size)
            put("sha256", sha256)
        }
        recordingCall(session, "/api/recordings/$captureId/upload/complete", "POST", json.toString().toRequestBody(JSON))
    }

    private suspend fun recordingCall(
        session: Session,
        path: String,
        method: String,
        body: RequestBody?,
        headers: Map<String, String> = emptyMap(),
    ): JsonObject = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(session.serverUrl.trimEnd('/') + path)
            .method(method, body)
            .header("Authorization", "Bearer ${session.token}")
            .apply { headers.forEach { (name, value) -> header(name, value) } }
            .build()
        http.newCall(request).execute().use { response ->
            val json = runCatching { Json.parseToJsonElement(response.body.string()).jsonObject }.getOrDefault(JsonObject(emptyMap()))
            when {
                response.isSuccessful -> json
                response.code == 401 -> throw SessionEndedException()
                response.code == 404 -> throw CaptureNotOnServerException()
                response.code == 409 -> json.long("offset")?.let { throw UploadOffsetException(it) }
                    ?: throw RecordingRefusedException(json.error() ?: "The server refused the recording.")
                response.code == 413 -> throw RecordingRefusedException(json.error() ?: "The recording is too large for the server.")
                else -> throw IOException("The server answered ${response.code}.")
            }
        }
    }

    private suspend fun post(serverUrl: String, path: String, json: String, token: String?): String =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(serverUrl.trimEnd('/') + path)
                .post(json.toRequestBody(JSON))
                .apply { if (token != null) header("Authorization", "Bearer $token") }
                .build()
            http.newCall(request).execute().use { response ->
                when {
                    response.code in setOf(401, 429) && token == null -> throw SignInRefusedException(errorMessage(response.body.string()))
                    response.code == 401 -> throw SessionEndedException()
                    !response.isSuccessful -> throw IOException("$path failed with ${response.code}")
                    else -> response.body.string()
                }
            }
        }

    private fun errorMessage(body: String): String =
        runCatching { Json.parseToJsonElement(body).jsonObject.error()!! }.getOrDefault("That password is not right.")

    private companion object {
        val JSON = "application/json".toMediaType()

        fun JsonObject.long(key: String): Long? = this[key]?.jsonPrimitive?.longOrNull

        fun JsonObject.error(): String? = this["error"]?.jsonPrimitive?.content
    }
}
