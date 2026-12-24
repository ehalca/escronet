package com.escronet

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class AnalyzerControlModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

    override fun getName(): String = "AnalyzerControl"

    @ReactMethod
    fun setEnabled(enabled: Boolean, promise: Promise) {
        val ctx = reactApplicationContext
        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, enabled)
            .apply()

        if (enabled) {
            ContextCompat.startForegroundService(
                ctx,
                Intent(ctx, CallDetectionForegroundService::class.java)
            )
        } else {
            ctx.stopService(Intent(ctx, CallDetectionForegroundService::class.java))
        }
        promise.resolve(null)
    }

    /**
     * Mirrors the user's server transcription opt-in (set in JS after the backend accepted
     * the consent) into SharedPreferences. The service reads it when a monitored call
     * reaches the 30 s threshold, so a change applies from the next call.
     */
    @ReactMethod
    fun setServerTranscription(enabled: Boolean, promise: Promise) {
        reactApplicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_SERVER_TRANSCRIPTION, enabled)
            .apply()
        promise.resolve(null)
    }

    @ReactMethod
    fun isServerTranscriptionEnabled(promise: Promise) {
        promise.resolve(isServerTranscriptionEnabled(reactApplicationContext))
    }

    companion object {
        const val PREFS_NAME = "escronet_prefs"
        const val KEY_ENABLED = "analyzer_enabled"
        // Set true while a monitored call is in progress; cleared when call ends.
        const val KEY_CALL_MONITORING = "call_monitoring_active"
        // Set true by onIdle() when the call_ended event couldn't reach JS immediately.
        // JS reads and atomically clears this via consumePendingCallEnd().
        const val KEY_CALL_END_PENDING = "call_end_pending"

        // User opted in to server transcription (docs/server-transcription.md).
        const val KEY_SERVER_TRANSCRIPTION = "server_transcription_enabled"

        fun isServerTranscriptionEnabled(context: Context): Boolean =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_SERVER_TRANSCRIPTION, false)

        fun isEnabled(context: Context): Boolean =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_ENABLED, true)
    }
}
