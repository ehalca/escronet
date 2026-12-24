package com.escronet

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference

/**
 * The in-call scam warning when the phone is locked.
 *
 * The normal warning is a system overlay window (CallDetectionForegroundService.showWarningOverlay),
 * and Android never draws overlay windows above the lock screen. A call answered from the lock
 * screen keeps the phone locked for the whole call, so the user saw nothing. This activity is
 * allowed above the lock screen (showWhenLocked) and wakes the screen, without unlocking.
 *
 * Started directly by the service (allowed: the app holds SYSTEM_ALERT_WINDOW) and also set as
 * the scam notification's full-screen intent, as a fallback. Closed when the call ends.
 */
class ScamWarningActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = WeakReference(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(buildView(intent))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setContentView(buildView(intent))
    }

    override fun onDestroy() {
        if (current?.get() === this) current = null
        super.onDestroy()
    }

    private fun buildView(intent: Intent): FrameLayout {
        val dp = resources.displayMetrics.density
        val pad = (28 * dp).toInt()
        val title = intent.getIntExtra(EXTRA_TITLE, R.string.scam_detected_title)
        val body = intent.getIntExtra(EXTRA_BODY, R.string.scam_detected_body)

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#B71C1C"))
                cornerRadius = 20 * dp
                setStroke((2 * dp).toInt(), Color.parseColor("#FF1744"))
            }
        }
        card.addView(TextView(this).apply {
            text = "⚠"
            textSize = 48f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        })
        card.addView(TextView(this).apply {
            text = getString(title)
            textSize = 20f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.12f
            gravity = Gravity.CENTER
            setPadding(0, (16 * dp).toInt(), 0, 0)
        })
        card.addView(TextView(this).apply {
            text = getString(body)
            textSize = 16f
            setTextColor(Color.parseColor("#FFCDD2"))
            gravity = Gravity.CENTER
            setLineSpacing(0f, 1.4f)
            setPadding(0, (12 * dp).toInt(), 0, (20 * dp).toInt())
        })
        // Dismissing returns to the call screen, where the user can hang up.
        card.addView(Button(this).apply {
            text = getString(R.string.scam_warning_dismiss)
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        return FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#CC000000"))
            addView(card, FrameLayout.LayoutParams(
                (resources.displayMetrics.widthPixels * 0.85f).toInt(),
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ))
        }
    }

    companion object {
        const val EXTRA_TITLE = "title"
        const val EXTRA_BODY = "body"
        private var current: WeakReference<ScamWarningActivity>? = null

        fun isLocked(context: Context): Boolean =
            (context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked

        fun intent(context: Context, titleRes: Int, bodyRes: Int): Intent =
            Intent(context, ScamWarningActivity::class.java)
                .putExtra(EXTRA_TITLE, titleRes)
                .putExtra(EXTRA_BODY, bodyRes)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

        /** Main thread only. Returns false if Android refused to start it. */
        fun show(context: Context, titleRes: Int, bodyRes: Int): Boolean = try {
            context.startActivity(intent(context, titleRes, bodyRes))
            true
        } catch (_: Exception) {
            false
        }

        /** Closes the warning when the call ends. Main thread only. */
        fun dismiss() {
            current?.get()?.finish()
            current = null
        }
    }
}
