package com.escronet

import android.content.Context
import android.os.PowerManager
import android.os.SystemClock
import android.telephony.TelephonyManager
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Measures how fast this phone runs the on-device Whisper model and classifies it into a
 * tier (docs/server-transcription.md → Device performance tiers). The tier decides
 * whether the app offers cloud transcription.
 *
 * The benchmark transcribes one bundled 15 s chunk (the same length the call service
 * records) [RUNS] times and keeps the slower run: RTF = transcription time ÷ audio length.
 * The result is stored in SharedPreferences [PREFS_NAME] and re-measured when the model
 * changes or after [MAX_AGE_MS].
 *
 * The clip is whisper.cpp's public-domain JFK sample (11 s of English speech, padded with
 * silence to 15 s). Russian decodes into more tokens than English, so real Russian calls
 * run somewhat slower than this measure; the thresholds are starting values to tune with
 * beta telemetry.
 */
object DevicePerformance {

    const val TAG = "DevicePerformance"
    const val PREFS_NAME = "escronet_perf"

    private const val KEY_TIER = "tier"
    private const val KEY_RTF = "rtf"
    private const val KEY_MODEL_ID = "modelId"
    private const val KEY_MEASURED_AT = "measuredAt"

    private const val BENCH_ASSET = "bench/jfk_15s.wav"
    private const val BENCH_CACHE_FILE = "bench_jfk_15s.wav"
    private const val WAV_HEADER_BYTES = 44
    private const val BYTES_PER_SECOND = 16_000 * 2 // 16 kHz mono PCM16

    private const val RUNS = 2
    const val HIGH_MAX_RTF = 0.30
    const val MEDIUM_MAX_RTF = 0.80
    private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000

    const val TIER_HIGH = "high"
    const val TIER_MEDIUM = "medium"
    const val TIER_LOW = "low"

    /** Not measured now; try again on a later launch. */
    const val SKIP_CALL_ACTIVE = "CALL_ACTIVE"
    const val SKIP_POWER_SAVE = "POWER_SAVE"
    const val SKIP_BUSY = "BUSY"

    data class Result(
        val tier: String,
        val rtf: Double,
        val modelId: String,
        val measuredAtMs: Long,
    ) {
        val measuredAtIso: String
            get() = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
                .apply { timeZone = TimeZone.getTimeZone("UTC") }
                .format(Date(measuredAtMs))
    }

    sealed class Outcome {
        /** Just measured. */
        data class Measured(val result: Result, val runsMs: List<Long>) : Outcome()
        /** A fresh stored result exists; nothing was run. */
        data class Cached(val result: Result) : Outcome()
        /** Conditions were wrong for a fair measurement; nothing stored. */
        data class Skipped(val reason: String) : Outcome()
        data class Failed(val reason: String) : Outcome()
    }

    private val running = AtomicBoolean(false)

    fun tierFor(rtf: Double): String = when {
        rtf <= HIGH_MAX_RTF -> TIER_HIGH
        rtf <= MEDIUM_MAX_RTF -> TIER_MEDIUM
        else -> TIER_LOW
    }

    fun stored(context: Context): Result? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val tier = prefs.getString(KEY_TIER, null) ?: return null
        val modelId = prefs.getString(KEY_MODEL_ID, null) ?: return null
        return Result(
            tier = tier,
            rtf = prefs.getFloat(KEY_RTF, 0f).toDouble(),
            modelId = modelId,
            measuredAtMs = prefs.getLong(KEY_MEASURED_AT, 0L),
        )
    }

    /** Same model, and measured within [MAX_AGE_MS]. */
    fun isFresh(result: Result, nowMs: Long = System.currentTimeMillis()): Boolean =
        result.modelId == WhisperTranscriber.MODEL_ID && nowMs - result.measuredAtMs in 0..MAX_AGE_MS

    /**
     * Runs the benchmark unless a fresh result is stored (or [force]). Blocks for the
     * length of [RUNS] transcriptions, from about a second on a fast phone to a minute on
     * a slow one: call it from a background thread.
     */
    fun run(context: Context, force: Boolean): Outcome {
        val app = context.applicationContext
        if (!force) stored(app)?.takeIf { isFresh(it) }?.let { return Outcome.Cached(it) }
        skipReason(app)?.let { return Outcome.Skipped(it) }
        if (!running.compareAndSet(false, true)) return Outcome.Skipped(SKIP_BUSY)
        try {
            val wav = extractClip(app) ?: return Outcome.Failed("benchmark clip missing")
            val audioSeconds = (wav.length() - WAV_HEADER_BYTES).toDouble() / BYTES_PER_SECOND

            // Only free the model afterwards if we were the ones who loaded it.
            val wasLoaded = WhisperTranscriber.isInitialized
            if (!WhisperTranscriber.init(app)) return Outcome.Failed("whisper init failed")

            val runsMs = mutableListOf<Long>()
            try {
                for (i in 0 until RUNS) {
                    // A call that starts mid-benchmark needs the CPU, and would skew the result.
                    skipReason(app)?.let { return Outcome.Skipped(it) }
                    val t0 = SystemClock.elapsedRealtime()
                    val text = WhisperTranscriber.transcribe(wav.absolutePath)
                    runsMs += SystemClock.elapsedRealtime() - t0
                    if (text.isEmpty()) return Outcome.Failed("empty transcript")
                }
            } finally {
                if (!wasLoaded && isCallIdle(app)) WhisperTranscriber.free()
            }

            val rtf = runsMs.max() / 1000.0 / audioSeconds
            val result = Result(tierFor(rtf), rtf, WhisperTranscriber.MODEL_ID, System.currentTimeMillis())
            save(app, result)
            Log.i(TAG, "tier=${result.tier} rtf=${"%.2f".format(Locale.US, rtf)} runs=$runsMs ms " +
                "audio=${audioSeconds}s model=${result.modelId}")
            return Outcome.Measured(result, runsMs)
        } finally {
            running.set(false)
        }
    }

    private fun save(context: Context, result: Result) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(KEY_TIER, result.tier)
            .putFloat(KEY_RTF, result.rtf.toFloat())
            .putString(KEY_MODEL_ID, result.modelId)
            .putLong(KEY_MEASURED_AT, result.measuredAtMs)
            .apply()
    }

    private fun skipReason(context: Context): String? {
        if (!isCallIdle(context)) return SKIP_CALL_ACTIVE
        // Battery saver caps the CPU: the phone would look slower than it is.
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isPowerSaveMode) return SKIP_POWER_SAVE
        return null
    }

    private fun isCallIdle(context: Context): Boolean = try {
        val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        @Suppress("DEPRECATION")
        tm.callState == TelephonyManager.CALL_STATE_IDLE
    } catch (e: SecurityException) {
        true // READ_PHONE_STATE not granted yet: no call detection either, so nothing to compete with.
    }

    /** whisper.cpp reads from a file path, so copy the asset out of the APK once. */
    private fun extractClip(context: Context): File? {
        val dest = File(context.cacheDir, BENCH_CACHE_FILE)
        if (dest.exists() && dest.length() > WAV_HEADER_BYTES) return dest
        return try {
            context.assets.open(BENCH_ASSET).use { inp -> FileOutputStream(dest).use { inp.copyTo(it) } }
            dest
        } catch (e: Exception) {
            Log.e(TAG, "Failed to extract assets/$BENCH_ASSET", e)
            dest.delete()
            null
        }
    }
}
