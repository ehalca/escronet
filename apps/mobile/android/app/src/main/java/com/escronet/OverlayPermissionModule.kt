package com.escronet

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class OverlayPermissionModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

    override fun getName(): String = "OverlayPermission"

    @ReactMethod
    fun isGranted(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            promise.resolve(true)
            return
        }
        promise.resolve(Settings.canDrawOverlays(reactApplicationContext))
    }

    @ReactMethod
    fun requestPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        if (Settings.canDrawOverlays(reactApplicationContext)) return
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${reactApplicationContext.packageName}")
        ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        try { reactApplicationContext.startActivity(intent) } catch (_: Exception) {}
    }

    /**
     * Full-screen intent: opens the scam warning over the lock screen during a call.
     * From Android 14, Play grants it up front only to calling and alarm apps, so on
     * Play installs it starts off and the warning falls back to a heads-up notification.
     */
    @ReactMethod
    fun isFullScreenIntentGranted(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            promise.resolve(true)
            return
        }
        val nm = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        promise.resolve(nm.canUseFullScreenIntent())
    }

    @ReactMethod
    fun requestFullScreenIntent() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return
        val pkg = Uri.parse("package:${reactApplicationContext.packageName}")
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            reactApplicationContext.startActivity(intent)
        } catch (_: Exception) {
            // Some OEM builds lack that screen: fall back to the app's details page.
            val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { reactApplicationContext.startActivity(details) } catch (_: Exception) {}
        }
    }
}
