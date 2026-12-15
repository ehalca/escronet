package com.escronet

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.content.ContextCompat

// Primary call detection is handled by the service's own PhoneStateListener once the user
// opens the app (which starts the service). This receiver covers two cases:
//   1. BOOT_COMPLETED — restart after device reboot (exempt from Android 15 FGS restrictions)
//   2. PHONE_STATE   — attempt to restart if the service was killed mid-call (best-effort;
//                       Android 15 may deny this if the app hasn't been in the foreground recently)
class CallStateBroadcastReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED -> {
                if (!AnalyzerControlModule.isEnabled(context)) return
                Log.i(TAG, "BOOT_COMPLETED: starting CallDetectionForegroundService")
                startService(context)
            }
            TelephonyManager.ACTION_PHONE_STATE_CHANGED -> {
                if (!AnalyzerControlModule.isEnabled(context)) return
                // Best-effort restart if service was killed. On Android 15 this will be denied
                // if the app hasn't been opened recently — that's acceptable; the service will
                // resume on next app launch.
                startService(context)
            }
        }
    }

    private fun startService(context: Context) {
        try {
            ContextCompat.startForegroundService(
                context,
                Intent(context, CallDetectionForegroundService::class.java)
            )
        } catch (e: Exception) {
            Log.w(TAG, "Could not start service from background (Android 15 restriction). Open the app to activate call detection.", e)
        }
    }

    companion object {
        private const val TAG = "CallStateBroadcastRcvr"
    }
}
