package com.escronet

import android.content.Context
import android.telephony.TelephonyManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class PhoneStateModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

    override fun getName(): String = "PhoneStateModule"

    @ReactMethod
    fun isCallActive(promise: Promise) {
        val tm = reactApplicationContext
            .getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        @Suppress("DEPRECATION")
        promise.resolve(tm.callState != TelephonyManager.CALL_STATE_IDLE)
    }

    /**
     * Atomically reads and clears the KEY_CALL_END_PENDING flag written by onIdle().
     * Returns true if a call ended without the call_ended event reaching JS.
     * JS should call resolveStaleAlerts() when this returns true.
     */
    @ReactMethod
    fun consumePendingCallEnd(promise: Promise) {
        val prefs = reactApplicationContext
            .getSharedPreferences(AnalyzerControlModule.PREFS_NAME, Context.MODE_PRIVATE)
        val hasPending = prefs.getBoolean(AnalyzerControlModule.KEY_CALL_END_PENDING, false)
        if (hasPending) {
            prefs.edit().remove(AnalyzerControlModule.KEY_CALL_END_PENDING).apply()
        }
        promise.resolve(hasPending)
    }
}
