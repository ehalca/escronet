package com.escronet

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileOutputStream

/**
 * On-device speech-to-text using whisper.cpp via JNI.
 *
 * Setup is automatic — see docs/android.md "Native build":
 *   - whisper.cpp sources: git submodule at src/main/cpp/whisper.cpp
 *     (`git submodule update --init --recursive`)
 *   - model: downloaded to src/main/assets/models/ggml-tiny.bin by the
 *     `downloadWhisperModel` Gradle task (SHA-256 verified)
 *
 * The model is extracted from APK assets to the app cache dir on first run.
 *
 * whisper.cpp keeps one global context that is not safe to use from two threads at
 * once, and both the call service and the speed benchmark (DevicePerformanceModule)
 * use it, so every entry point is synchronized.
 */
object WhisperTranscriber {

    const val TAG = "WhisperTranscriber"
    private const val ASSET_PATH = "models/ggml-tiny.bin"
    private const val CACHE_FILE = "whisper_ggml_tiny.bin"

    /** Identifies the bundled model; the speed benchmark is re-run when it changes. */
    const val MODEL_ID = "ggml-tiny"

    @Volatile private var initialized = false

    /**
     * Loads the model. Safe to call multiple times (no-op if already loaded).
     * Must be called from a background thread — blocks while copying the model file.
     */
    @Synchronized
    fun init(context: Context): Boolean {
        if (initialized) return true

        val modelFile = extractModel(context)
        if (modelFile == null) {
            Log.e(TAG, "Model not found in assets at $ASSET_PATH — cannot init Whisper")
            return false
        }

        val ok = nativeInit(modelFile.absolutePath)
        if (ok) {
            initialized = true
            Log.i(TAG, "Whisper initialized")
        } else {
            Log.e(TAG, "nativeInit failed")
        }
        return ok
    }

    /**
     * Transcribes the WAV file at [wavPath].
     * Pass language = "auto" to let whisper detect language automatically,
     * or "ro" / "ru" / "en" to force a specific language.
     *
     * Returns the transcription string, or empty string on failure.
     * Blocks the calling thread (CPU-intensive). Call from a background thread.
     */
    @Synchronized
    fun transcribe(wavPath: String, language: String = "auto"): String {
        if (!initialized) { Log.e(TAG, "Not initialized"); return "" }
        val result = nativeTranscribe(wavPath, language).trim()
        Log.d(TAG, "transcribe($wavPath, $language) -> \"$result\"")
        return result
    }

    val isInitialized: Boolean get() = initialized

    @Synchronized
    fun free() {
        if (initialized) { nativeFree(); initialized = false }
    }

    // ── private ───────────────────────────────────────────────────────────────

    private fun extractModel(context: Context): File? {
        val dest = File(context.cacheDir, CACHE_FILE)
        if (dest.exists() && dest.length() > 0) return dest

        return try {
            context.assets.open(ASSET_PATH).use { inp ->
                FileOutputStream(dest).use { inp.copyTo(it) }
            }
            Log.i(TAG, "Model extracted to ${dest.absolutePath} (${dest.length()} bytes)")
            dest
        } catch (e: Exception) {
            Log.e(TAG, "Failed to extract model from assets/$ASSET_PATH", e)
            dest.delete()
            null
        }
    }

    // JNI — implemented in whisper_jni.cpp
    private external fun nativeInit(modelPath: String): Boolean
    private external fun nativeTranscribe(wavPath: String, language: String): String
    private external fun nativeFree()

    init {
        System.loadLibrary("whisper_jni")
    }
}
