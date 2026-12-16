package com.escronet

import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.firebase.auth.FirebaseAuth
import org.json.JSONObject
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * REST client for server transcription (docs/server-transcription.md → API).
 *
 * Runs in the foreground service, never in JS, so it keeps working while the app is
 * backgrounded. Authenticates with the same Firebase account as the JS side: RN Firebase
 * wraps the native Android SDK, so [FirebaseAuth.getInstance] sees the signed-in user.
 *
 * Every call blocks: run it on a background thread. No call throws; failures come back
 * as results the caller turns into the on-device fallback.
 */
class ServerTranscriptionClient(private val baseUrl: String = defaultBaseUrl()) {

    sealed class OpenResult {
        object Accepted : OpenResult()
        /** Refused (403 no consent, 429, 503 over capacity or feature off) or unreachable. */
        data class Refused(val code: Int) : OpenResult()
    }

    sealed class UploadResult {
        data class Accepted(val jobId: String) : UploadResult()
        /** 409 (escalated/ended) or 403 (consent revoked): stop uploading for this call. */
        data class Stop(val code: Int, val reason: String?) : UploadResult()
        /** Anything else (timeout, 429, 503, 5xx, no network): transcribe this chunk on-device. */
        data class Fallback(val code: Int) : UploadResult()
    }

    data class SessionState(
        val status: String,
        val escalated: Boolean,
        val category: String?,
        val score: Double?,
        val transcriptSnippet: String?,
        val chunksDone: Int,
        val lagSeconds: Double,
    )

    fun openSession(sessionId: String, callerHash: String, callStartedAt: String, language: String): OpenResult {
        val body = JSONObject()
            .put("sessionId", sessionId)
            .put("callerHash", callerHash)
            .put("callStartedAt", callStartedAt)
            .put("language", language)
        val res = request("POST", "/v1/transcription/sessions", json = body, readTimeoutMs = 5_000)
        return if (res.code in 200..299) OpenResult.Accepted else OpenResult.Refused(res.code)
    }

    fun uploadChunk(sessionId: String, chunkIndex: Int, audio: File, recordedAt: String, durationMs: Long): UploadResult {
        val fields = linkedMapOf(
            "chunkIndex" to chunkIndex.toString(),
            "recordedAt" to recordedAt,
            "durationMs" to durationMs.toString(),
            "audioFormat" to "m4a-aac",
        )
        val res = request(
            "POST", "/v1/transcription/sessions/$sessionId/chunks",
            multipart = Multipart(fields, "audio", audio, "audio/mp4"),
            readTimeoutMs = UPLOAD_TIMEOUT_MS,
        )
        return when (res.code) {
            in 200..299 -> UploadResult.Accepted(res.json?.optString("jobId").orEmpty())
            403, 404, 409 -> UploadResult.Stop(res.code, res.json?.optString("reason")?.ifEmpty { null })
            else -> UploadResult.Fallback(res.code)
        }
    }

    /** Null when unreachable or not ours; the caller just polls again. */
    fun getSession(sessionId: String): SessionState? {
        val res = request("GET", "/v1/transcription/sessions/$sessionId", readTimeoutMs = 3_000)
        val j = res.json ?: return null
        if (res.code !in 200..299) return null
        return SessionState(
            status = j.optString("status"),
            escalated = j.optBoolean("escalated"),
            category = j.optString("category").ifEmpty { null },
            score = if (j.has("score")) j.optDouble("score") else null,
            transcriptSnippet = j.optString("transcriptSnippet").ifEmpty { null },
            chunksDone = j.optInt("chunksDone"),
            lagSeconds = j.optDouble("lagSeconds", 0.0),
        )
    }

    fun endSession(sessionId: String): Boolean =
        request("POST", "/v1/transcription/sessions/$sessionId/end", readTimeoutMs = 5_000).code in 200..299

    // ── HTTP ────────────────────────────────────────────────────────────────────

    private class Multipart(val fields: Map<String, String>, val fileField: String, val file: File, val contentType: String)
    private class Response(val code: Int, val json: JSONObject?)

    private fun request(
        method: String,
        path: String,
        json: JSONObject? = null,
        multipart: Multipart? = null,
        readTimeoutMs: Int,
    ): Response {
        val token = idToken() ?: return Response(CODE_NO_AUTH, null)
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(baseUrl + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = readTimeoutMs
                useCaches = false
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Accept", "application/json")
            }
            when {
                json != null -> {
                    val bytes = json.toString().toByteArray(Charsets.UTF_8)
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    conn.setFixedLengthStreamingMode(bytes.size)
                    conn.outputStream.use { it.write(bytes) }
                }
                multipart != null -> writeMultipart(conn, multipart)
                method == "POST" -> {
                    conn.doOutput = true
                    conn.setFixedLengthStreamingMode(0)
                    conn.outputStream.close()
                }
            }
            val code = conn.responseCode
            val stream = if (code >= 400) conn.errorStream else conn.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            val parsed = if (text.isNotBlank()) runCatching { JSONObject(text) }.getOrNull() else null
            if (code >= 400) Log.w(TAG, "$method $path → $code ${text.take(200)}")
            Response(code, parsed)
        } catch (e: IOException) {
            // Timeout or no network — the caller falls back to on-device.
            Log.w(TAG, "$method $path failed: ${e.javaClass.simpleName}: ${e.message}")
            Response(CODE_NETWORK_ERROR, null)
        } finally {
            conn?.disconnect()
        }
    }

    private fun writeMultipart(conn: HttpURLConnection, m: Multipart) {
        val boundary = "escronet-" + UUID.randomUUID().toString()
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        conn.setChunkedStreamingMode(0)
        DataOutputStream(conn.outputStream).use { out ->
            for ((name, value) in m.fields) {
                out.writeBytes("--$boundary\r\n")
                out.writeBytes("Content-Disposition: form-data; name=\"$name\"\r\n\r\n")
                out.write(value.toByteArray(Charsets.UTF_8))
                out.writeBytes("\r\n")
            }
            out.writeBytes("--$boundary\r\n")
            out.writeBytes("Content-Disposition: form-data; name=\"${m.fileField}\"; filename=\"${m.file.name}\"\r\n")
            out.writeBytes("Content-Type: ${m.contentType}\r\n\r\n")
            m.file.inputStream().use { it.copyTo(out) }
            out.writeBytes("\r\n--$boundary--\r\n")
        }
    }

    /** Cached Firebase ID token (refreshed by the SDK when near expiry), or null if signed out. */
    private fun idToken(): String? {
        return try {
            val user = FirebaseAuth.getInstance().currentUser ?: return null
            Tasks.await(user.getIdToken(false), TOKEN_TIMEOUT_S, TimeUnit.SECONDS).token
        } catch (e: Exception) {
            Log.w(TAG, "idToken: ${e.javaClass.simpleName}: ${e.message}")
            null
        }
    }

    companion object {
        private const val TAG = "ServerTranscription"
        private const val CONNECT_TIMEOUT_MS = 3_000
        const val UPLOAD_TIMEOUT_MS = 5_000
        private const val TOKEN_TIMEOUT_S = 5L
        /** Pseudo status codes for failures that never got an HTTP response. */
        const val CODE_NETWORK_ERROR = -1
        const val CODE_NO_AUTH = -2

        // Same hosts as apps/mobile/src/api/api.ts. Dev: localhost is forwarded to the
        // machine running the backend with `adb reverse tcp:3010 tcp:3010`.
        fun defaultBaseUrl(): String =
            if (BuildConfig.DEBUG) "http://localhost:3010/api" else "https://api.escronet.com/api"
    }
}
