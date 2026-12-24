package com.escronet

import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.util.Log
import android.app.NotificationManager
import android.app.ActivityManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.ContactsContract
import android.provider.Settings
import android.provider.Telephony
import android.telephony.PhoneStateListener
import android.telephony.TelephonyManager
import android.view.Gravity
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import android.Manifest
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.core.app.NotificationCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class CallDetectionForegroundService : Service() {

    private val handler = Handler(Looper.getMainLooper())
    private var alertRunnable: Runnable? = null
    private var guardianRunnable: Runnable? = null
    private var pendingNumber: String? = null

    // Set to true while monitoring a call from an unsaved contact
    private var isMonitoringCall = false
    private var callStartedAt: String? = null
    private var smsReceiver: BroadcastReceiver? = null
    private var debugReceiver: BroadcastReceiver? = null

    // Retry state for the call_ended event — the React context may be null when the
    // call ends (app backgrounded). We keep retrying on the main thread until the
    // context is available or until MAX_CALL_END_RETRIES is exhausted.
    private var callEndedPending = false
    private var callEndedRetryCount = 0
    private val callEndedRetry: Runnable = object : Runnable {
        override fun run() {
            if (!callEndedPending) return
            callEndedRetryCount++
            if (callEndedRetryCount > MAX_CALL_END_RETRIES) {
                callEndedPending = false
                Log.w(TAG, "call_ended retry exhausted after $MAX_CALL_END_RETRIES attempts")
                return
            }
            if (emitEvent(EVENT_CALL_ENDED, null)) {
                Log.d(TAG, "call_ended emitted on retry attempt $callEndedRetryCount")
                callEndedPending = false
                callEndedRetryCount = 0
            } else {
                handler.postDelayed(this, CALL_END_RETRY_MS)
            }
        }
    }

    // Audio analysis loop
    private var audioAnalysisThread: Thread? = null
    @Volatile private var audioAnalysisRunning = false
    // Set by the first transcript match of a call; later matches are ignored so the
    // alert is escalated (and guardians notified) once. Reset when a new call starts.
    private val transcriptEscalated = AtomicBoolean(false)
    // whisper.cpp's context is not thread-safe, and on slow CPUs a chunk can take longer
    // to transcribe than to record — so chunks are queued and transcribed one at a time.
    private val transcribeExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "escronet-transcribe").apply { isDaemon = true }
    }

    // ── Server transcription (docs/server-transcription.md) ──
    /** Server transcription session of one monitored call. */
    private class ServerSession(val id: String, val call: CallContext) {
        @Volatile var accepted = false   // backend accepted the session (else on-device mode)
        @Volatile var stopped = false    // 403/404/409 on upload: no more uploads this call
        @Volatile var escalated = false  // the backend reported a match
        @Volatile var endedAtMs = 0L     // set when the call ends
        @Volatile var lastUploadAtMs = 0L
        val pendingUploads = AtomicInteger(0)
    }
    private val serverClient by lazy { ServerTranscriptionClient() }
    // Session calls and uploads run here one at a time, so chunks reach the backend in
    // order and /end always follows the call's last upload.
    private val serverExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "escronet-server-tx").apply { isDaemon = true }
    }
    /** Server session of the current call; null → chunks are transcribed on-device. */
    @Volatile private var serverSession: ServerSession? = null
    // Debug builds: WAV files to use instead of the mic, one per chunk (DEBUG_FEED_WAV).
    private val debugFeed = ConcurrentLinkedQueue<File>()

    // Entry-point recording state — shared between the call loop and debug commands
    private var activeRecorder: AudioChunkRecorder? = null
    /** The call loop's continuous recording (see CallAudioStream); debug commands use activeRecorder. */
    @Volatile private var callStream: CallAudioStream? = null
    private var recordingThread: Thread? = null
    @Volatile private var isRecording = false
    private var debugLastWavPath: String? = null

    // System-level overlay shown over any foreground app
    private var overlayView: android.view.View? = null
    private var overlayAnimator: ValueAnimator? = null

    @Suppress("DEPRECATION")
    private val phoneStateListener = object : PhoneStateListener() {
        @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
        override fun onCallStateChanged(state: Int, phoneNumber: String?) {
            when (state) {
                TelephonyManager.CALL_STATE_RINGING -> onRinging(phoneNumber.orEmpty())
                TelephonyManager.CALL_STATE_OFFHOOK -> onAnswered()
                TelephonyManager.CALL_STATE_IDLE -> onIdle()
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        TranscriptAnalyzer.init(applicationContext)
        createChannels()
        // Start with specialUse only. The microphone type is added in startAudioAnalysis()
        // right before AudioRecord is opened, after RECORD_AUDIO has been granted at runtime.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FOREGROUND_NOTIF_ID, buildIdleNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(FOREGROUND_NOTIF_ID, buildIdleNotification())
        }
        registerListener()
        if (BuildConfig.DEBUG) registerDebugReceiver()
        recoverStalledMonitoring()
    }

    // If the service was killed while monitoring a call, the call_monitoring_active flag
    // is still set in SharedPreferences but the call has long since ended. Detect this on
    // restart: if TelephonyManager is IDLE but the flag says we were monitoring, write the
    // pending-end flag so JS picks it up on next foreground.
    private fun recoverStalledMonitoring() {
        val prefs = getSharedPreferences(AnalyzerControlModule.PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(AnalyzerControlModule.KEY_CALL_MONITORING, false)) return
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        @Suppress("DEPRECATION")
        if (tm.callState == TelephonyManager.CALL_STATE_IDLE) {
            Log.d(TAG, "recoverStalledMonitoring: call ended while service was down — setting pending flag")
            prefs.edit()
                .remove(AnalyzerControlModule.KEY_CALL_MONITORING)
                .putBoolean(AnalyzerControlModule.KEY_CALL_END_PENDING, true)
                .apply()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        super.onDestroy()
        cancelAlert()
        handler.removeCallbacks(callEndedRetry)
        callEndedPending = false
        unregisterSmsReceiver()
        if (BuildConfig.DEBUG) unregisterDebugReceiver()
        hideOtpOverlay()
        unregisterListener()
        transcribeExecutor.shutdownNow()
        serverExecutor.shutdownNow()
    }

    private fun registerListener() {
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        @Suppress("DEPRECATION")
        tm.listen(phoneStateListener, PhoneStateListener.LISTEN_CALL_STATE)
    }

    private fun unregisterListener() {
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        @Suppress("DEPRECATION")
        tm.listen(phoneStateListener, PhoneStateListener.LISTEN_NONE)
    }

    private fun onRinging(phoneNumber: String) {
        Log.d(TAG, "onRinging: number=$phoneNumber")
        pendingNumber = phoneNumber
        cancelAlert()
        val label = phoneNumber.ifEmpty { getString(R.string.notification_unknown_number) }
        updateForegroundNotification(getString(R.string.notification_incoming_call, label))
    }

    private fun onAnswered() {
        val number = pendingNumber ?: return
        val contactName = lookupContactName(number)
        Log.d(TAG, "onAnswered: number=$number contactName=$contactName")
        if (contactName == null) {
            isMonitoringCall = true
            callStartedAt = nowIso()
            transcriptEscalated.set(false)
            registerSmsReceiver()
            // Persist monitoring state so recoverStalledMonitoring() can detect a missed end.
            getSharedPreferences(AnalyzerControlModule.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(AnalyzerControlModule.KEY_CALL_MONITORING, true)
                .remove(AnalyzerControlModule.KEY_CALL_END_PENDING)
                .apply()

            alertRunnable = Runnable { postAlert(number) }
            handler.postDelayed(alertRunnable!!, ALERT_DELAY_MS)

            guardianRunnable = Runnable { emitGuardianThreshold(number) }
            handler.postDelayed(guardianRunnable!!, GUARDIAN_THRESHOLD_MS)
        }
    }

    private fun onIdle() {
        Log.d(TAG, "onIdle: isMonitoringCall=$isMonitoringCall")
        if (isMonitoringCall) {
            isMonitoringCall = false
            callStartedAt = null
            unregisterSmsReceiver()
            // A running audio loop cuts and uploads the final chunk, then closes the server
            // session itself (endServerSession is queued after the uploads).
            val loopRunning = audioAnalysisThread?.isAlive == true
            stopAudioAnalysis()
            if (!loopRunning) endServerSession()
            hideOtpOverlay()
            // Write the pending-end flag to SharedPreferences synchronously so JS can
            // consume it on next foreground even if the React context is unavailable now.
            getSharedPreferences(AnalyzerControlModule.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(AnalyzerControlModule.KEY_CALL_MONITORING)
                .putBoolean(AnalyzerControlModule.KEY_CALL_END_PENDING, true)
                .apply()
            // Emit immediately — works whenever the React context is available.
            // Only if that fails (context null, app backgrounded) start the retry loop;
            // otherwise JS would receive call_ended twice.
            handler.removeCallbacks(callEndedRetry)
            callEndedRetryCount = 0
            callEndedPending = !emitEvent(EVENT_CALL_ENDED, null)
            if (callEndedPending) {
                handler.postDelayed(callEndedRetry, CALL_END_RETRY_MS)
            }
        }
        cancelAlert()
        pendingNumber = null
        updateForegroundNotification(null)
    }

    private fun cancelAlert() {
        alertRunnable?.let { handler.removeCallbacks(it) }
        alertRunnable = null
        guardianRunnable?.let { handler.removeCallbacks(it) }
        guardianRunnable = null
    }

    private fun postAlert(phoneNumber: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(
            ALERT_NOTIF_ID,
            NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.notification_alert_title))
                .setContentText(getString(R.string.notification_alert_body, phoneNumber))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .build()
        )
    }

    private fun postScamDetectedNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(
            SCAM_NOTIF_ID,
            NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.scam_detected_title))
                .setContentText(getString(R.string.scam_detected_body))
                .setStyle(NotificationCompat.BigTextStyle().bigText(getString(R.string.scam_detected_body)))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                // Readable on the lock screen: it's a warning, not private content.
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .apply {
                    // Fallback for when the service may not start an activity: on a locked
                    // phone Android opens the warning screen from the notification itself.
                    // Only during the call; a late result after hang-up stays a notification.
                    if (isMonitoringCall) {
                        val pi = PendingIntent.getActivity(
                            this@CallDetectionForegroundService, SCAM_NOTIF_ID,
                            ScamWarningActivity.intent(this@CallDetectionForegroundService, R.string.scam_detected_title, R.string.scam_detected_body),
                            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                        )
                        setFullScreenIntent(pi, true)
                    }
                }
                .build()
        )
    }

    private fun emitGuardianThreshold(phoneNumber: String) {
        val call = CallContext(hashPhoneNumber(phoneNumber), callStartedAt ?: nowIso())
        // Server transcription: one session per call, its id shared with the alert JS
        // creates (callSessionId), so a backend escalation lands on that alert.
        val session = if (AnalyzerControlModule.isServerTranscriptionEnabled(this) && hasRecordAudioPermission())
            ServerSession(UUID.randomUUID().toString(), call) else null
        serverSession = session
        val params = Arguments.createMap().apply {
            putString("callerHash", call.callerHash)
            putInt("callDuration", GUARDIAN_THRESHOLD_SECONDS)
            putString("detectedAt", nowIso())
            putString("callStartedAt", call.callStartedAt)
            session?.let { putString("callSessionId", it.id) }
        }
        emitEvent(EVENT_CALL_THRESHOLD, params)
        session?.let { openServerSession(it) }
        startAudioAnalysis(phoneNumber)
    }

    // ── Audio recording / transcription entry points ───────────────────────────
    //
    // These three methods are the single source of truth for the audio pipeline.
    // They are called by both the normal call loop (startAudioAnalysis) and the
    // debug broadcast commands so the emulator test flow uses identical code paths.

    /** Starts capturing audio from the mic into a new WAV in the background. Non-blocking. */
    private fun startRecording(chunkIndex: Int) {
        if (isRecording) {
            Log.w(TAG, "startRecording: already recording — ignoring")
            return
        }
        // Without RECORD_AUDIO, starting the FGS with the microphone type throws a
        // SecurityException on Android 14+, so check before touching anything.
        if (!hasRecordAudioPermission()) {
            Log.w(TAG, "startRecording: RECORD_AUDIO not granted — skipping")
            return
        }
        isRecording = true
        upgradeToMicrophoneForeground()

        val recorder = AudioChunkRecorder(cacheDir, applicationContext)
        activeRecorder = recorder
        recordingThread = Thread {
            recorder.record(MAX_SINGLE_RECORDING_SECONDS, chunkIndex)
            isRecording = false
        }.also { it.name = "escronet-recording-$chunkIndex"; it.isDaemon = true; it.start() }
    }

    /** Upgrades the FGS type to include microphone; required before opening AudioRecord. */
    private fun upgradeToMicrophoneForeground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                FOREGROUND_NOTIF_ID,
                buildMonitorNotification(null),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            )
        }
    }

    /** Opens the call's continuous recording if it isn't running yet. False if it can't. */
    private fun ensureCallStream(): Boolean {
        if (callStream != null) return true
        if (isRecording) {
            Log.w(TAG, "ensureCallStream: a debug recording holds the mic — skipping")
            return false
        }
        if (!hasRecordAudioPermission()) return false
        upgradeToMicrophoneForeground()
        val stream = CallAudioStream(cacheDir)
        if (!stream.start()) return false
        isRecording = true
        callStream = stream
        return true
    }

    private fun stopCallStream() {
        val stream = callStream ?: return
        callStream = null
        stream.stop()
        isRecording = false
    }

    /**
     * Signals the active recording to stop, waits for the WAV to be flushed, then
     * returns the path. Returns null if no recording was active or if it failed.
     */
    private fun stopRecording(): String? {
        activeRecorder?.stop()
        try {
            recordingThread?.join(5_000)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            Log.w(TAG, "stopRecording: interrupted while waiting for the WAV to flush")
        }
        isRecording = false
        val path = activeRecorder?.lastWavPath
        activeRecorder = null
        recordingThread = null
        return path
    }

    /** Transcribes the WAV at [wavPath] with Whisper and runs keyword detection. Non-blocking. */
    /** Identity of the call a chunk was recorded in — captured at queue time, because a slow
     *  CPU can finish transcribing after hang-up, when the live call fields are already reset. */
    internal data class CallContext(val callerHash: String, val callStartedAt: String)

    private fun currentCallContext() =
        CallContext(hashPhoneNumber(pendingNumber ?: ""), callStartedAt ?: nowIso())

    private fun transcribeAndAnalyze(wavPath: String, chunkIndex: Int, call: CallContext = currentCallContext()) {
        transcribeExecutor.execute {
            if (!WhisperTranscriber.init(applicationContext)) {
                Log.e(TAG, "transcribeAndAnalyze: Whisper init failed for chunk $chunkIndex")
                return@execute
            }
            val startedAt = System.currentTimeMillis()
            val transcript = WhisperTranscriber.transcribe(wavPath)
            val tookMs = System.currentTimeMillis() - startedAt
            File(wavPath).delete()
            if (transcript.isNotBlank()) {
                Log.i(TAG, "Transcript chunk $chunkIndex (${tookMs} ms): \"$transcript\"")
                analyzeTranscript(transcript, chunkIndex, call)
            } else {
                Log.d(TAG, "Transcript chunk $chunkIndex (${tookMs} ms): (empty)")
            }
        }
    }

    // ── Audio analysis loop ─────────────────────────────────────────────────────

    private fun hasRecordAudioPermission(): Boolean =
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun startAudioAnalysis(@Suppress("UNUSED_PARAMETER") phoneNumber: String) {
        if (audioAnalysisRunning) return
        if (!hasRecordAudioPermission()) {
            Log.w(TAG, "RECORD_AUDIO not granted — audio analysis disabled for this call")
            return
        }
        audioAnalysisRunning = true

        audioAnalysisThread = Thread {
            Log.d(TAG, "Audio analysis loop started")

            // Server mode loads the model only if a chunk has to fall back to on-device,
            // which saves seconds and ~200 MB on exactly the phones that need server mode.
            if (serverSession == null && !WhisperTranscriber.init(applicationContext)) {
                Log.e(TAG, "Whisper init failed — audio analysis disabled for this call")
                audioAnalysisRunning = false
                return@Thread
            }

            var chunkIndex = 0
            val loopCallStartedAt = callStartedAt
            try {
                while (audioAnalysisRunning && isMonitoringCall) {
                    val recordedAt = nowIso()
                    // Captured while the call is live: after hang-up the call fields are reset.
                    val call = currentCallContext()
                    val fed = if (BuildConfig.DEBUG) debugFeed.poll() else null
                    // One recording for the whole call, cut every CHUNK_DURATION_SECONDS with
                    // an overlap (CallAudioStream); debug-fed WAVs replace it while they last.
                    if (fed == null) ensureCallStream()

                    // Wait up to CHUNK_DURATION_SECONDS, bailing early if the call ends.
                    val deadline = System.currentTimeMillis() + CHUNK_DURATION_SECONDS * 1_000L
                    while (audioAnalysisRunning && isMonitoringCall && System.currentTimeMillis() < deadline) {
                        Thread.sleep(200)
                    }

                    val callEnded = !isMonitoringCall
                    val wavPath = if (fed != null) {
                        fed.copyTo(File(cacheDir, "audio_chunk_$chunkIndex.wav"), overwrite = true).absolutePath
                    } else {
                        // The last chunk of a call is analysed too: reading out the code is often
                        // the last thing said before hanging up. Too little new audio is dropped.
                        callStream?.cut(chunkIndex, minNewSeconds = if (callEnded) MIN_FINAL_CHUNK_SECONDS else 0)
                    }
                    when {
                        wavPath == null ->
                            if (!callEnded) Log.e(TAG, "Recording failed for chunk $chunkIndex — skipping")
                            else Log.d(TAG, "Final chunk $chunkIndex: under ${MIN_FINAL_CHUNK_SECONDS}s of new audio — dropped")
                        // Already escalated: nothing more to find.
                        transcriptEscalated.get() -> File(wavPath).delete()
                        else -> {
                            // After hang-up the result can't warn the phone any more, but the
                            // backend still updates the alert and pushes the guardian.
                            if (callEnded) Log.i(TAG, "Final chunk $chunkIndex: analysing after hang-up")
                            processChunk(wavPath, chunkIndex, call, recordedAt)
                        }
                    }
                    chunkIndex++
                }
            } catch (e: InterruptedException) {
                Log.d(TAG, "Audio analysis loop interrupted")
            } finally {
                // Make sure the mic is released even if the loop exits early.
                stopCallStream()
                // The call ended while this loop ran: onIdle left the server session to us so the
                // final chunk's upload is queued before the session is closed.
                if (!isMonitoringCall) endServerSession(forCallStartedAt = loopCallStartedAt)
            }

            Log.d(TAG, "Audio analysis loop stopped after $chunkIndex chunk(s)")
            audioAnalysisRunning = false
        }.also {
            it.name = "escronet-audio-analysis"
            it.isDaemon = true
            it.start()
        }
    }

    // Runs on the main thread (from onIdle). Only signals: the loop thread notices within
    // ~200 ms, stops the recorder itself and exits. Blocking here (join) or interrupting
    // the loop previously crashed the app with an uncaught InterruptedException.
    private fun stopAudioAnalysis() {
        audioAnalysisRunning = false
        activeRecorder?.stop()
        audioAnalysisThread = null
    }

    // ── Transcript keyword analysis (called by audio loop once Whisper is integrated) ──

    /**
     * Runs keyword detection on a Whisper transcript and, if a scam phrase is found,
     * escalates risk to HIGH and emits [EVENT_RISK_ESCALATED].
     *
     * Call this from the audio recording coroutine / thread inside the foreground service.
     * Never call it from JS — the whole point is that it runs without a React context.
     */
    internal fun analyzeTranscript(transcript: String, chunkIndex: Int, call: CallContext = currentCallContext()) {
        val result = TranscriptAnalyzer.analyze(transcript)
        Log.d(TAG, "analyzeTranscript chunk=$chunkIndex isScam=${result.isScam} category=${result.category} keyword=${result.matchedKeyword}")
        if (!result.isScam) return
        onScamDetected(call, chunkIndex, result.category, result.score.toDouble(), result.excerpt, SOURCE_DEVICE)
    }

    /**
     * A transcript matched — on this phone ([SOURCE_DEVICE]) or on the server
     * ([SOURCE_SERVER], already escalated on the backend; JS then only refreshes).
     */
    private fun onScamDetected(
        call: CallContext,
        chunkIndex: Int,
        category: String?,
        score: Double,
        snippet: String?,
        source: String,
    ) {
        // A queued chunk from an earlier call must not consume the current call's flag.
        val sameCall = call.callStartedAt == callStartedAt
        // Escalate once per call. Debug injections (DEBUG_CHUNK_INDEX) always emit.
        if (chunkIndex != DEBUG_CHUNK_INDEX && sameCall && !transcriptEscalated.compareAndSet(false, true)) {
            Log.d(TAG, "analyzeTranscript chunk=$chunkIndex: already escalated this call — not re-emitting")
            return
        }
        // HIGH reached: stop recording further chunks (Analyzer stop condition). The SMS
        // OTP monitor keeps running because it can still escalate to HIGHEST.
        if (chunkIndex != DEBUG_CHUNK_INDEX && sameCall) audioAnalysisRunning = false

        // Warn the user on their own phone (Guardian service HIGH = BANNER_LOCAL + notification).
        // Shown even if the app is foregrounded — the RN banner only reacts to OTP SMS on Android.
        // On a slow CPU the match can arrive after hang-up (queued chunk): then only notify —
        // an overlay would stay on screen with no call to clear it.
        handler.post {
            if (isMonitoringCall && sameCall) {
                showWarningOverlay(R.string.scam_detected_title, R.string.scam_detected_body, skipIfForegrounded = false)
            }
            postScamDetectedNotification()
        }

        val params = Arguments.createMap().apply {
            putString("riskLevel", "high")
            putString("callerHash", call.callerHash)
            putString("callStartedAt", call.callStartedAt)
            putString("detectedAt", nowIso())
            putString("category", category)
            putDouble("score", score)
            putString("transcriptSnippet", snippet)
            putInt("chunkIndex", chunkIndex)
            putString("source", source)
        }
        emitEvent(EVENT_RISK_ESCALATED, params)
    }

    // ── Server transcription ────────────────────────────────────────────────────
    //
    // Opt-in mode for phones too slow to transcribe in time (docs/server-transcription.md).
    // Every failure falls back to transcribeAndAnalyze() for that chunk, so protection
    // degrades to the on-device behaviour and never stops.

    private fun openServerSession(session: ServerSession) {
        serverExecutor.execute {
            val result = serverClient.openSession(
                session.id, session.call.callerHash, session.call.callStartedAt, Locale.getDefault().language,
            )
            if (result is ServerTranscriptionClient.OpenResult.Accepted) {
                session.accepted = true
                Log.i(TAG, "[server] session ${session.id} accepted")
                startServerPoll(session)
            } else {
                Log.i(TAG, "[server] session ${session.id} refused ($result) — on-device for this call")
            }
        }
    }

    /** Routes a recorded chunk to the server session of its call, or to on-device Whisper. */
    private fun processChunk(wavPath: String, chunkIndex: Int, call: CallContext, recordedAt: String) {
        val session = serverSession
        if (session == null || session.call.callStartedAt != call.callStartedAt) {
            transcribeAndAnalyze(wavPath, chunkIndex, call)
            return
        }
        session.pendingUploads.incrementAndGet()
        serverExecutor.execute {
            try {
                uploadChunk(session, wavPath, chunkIndex, call, recordedAt)
            } finally {
                session.pendingUploads.decrementAndGet()
            }
        }
    }

    private fun uploadChunk(session: ServerSession, wavPath: String, chunkIndex: Int, call: CallContext, recordedAt: String) {
        val wav = File(wavPath)
        if (session.escalated) { wav.delete(); return }
        if (!session.accepted || session.stopped) {
            transcribeAndAnalyze(wavPath, chunkIndex, call)
            return
        }
        val m4a = File(cacheDir, "audio_chunk_$chunkIndex.m4a")
        val startedAt = System.currentTimeMillis()
        if (!AacChunkEncoder.encode(wav, m4a)) {
            transcribeAndAnalyze(wavPath, chunkIndex, call)
            return
        }
        val encodedAt = System.currentTimeMillis()
        val durationMs = (wav.length() - 44).coerceAtLeast(0) * 1_000 / (AudioChunkRecorder.SAMPLE_RATE * 2)
        // The backend refuses chunks closer than TRANSCRIBE_MIN_CHUNK_INTERVAL_MS (8 s). Chunks
        // come every 15 s, but the one cut at hang-up can follow the previous one by a second:
        // wait out the rest instead of falling back to on-device Whisper for it.
        val wait = session.lastUploadAtMs + MIN_UPLOAD_SPACING_MS - System.currentTimeMillis()
        if (session.lastUploadAtMs > 0 && wait > 0) {
            Log.d(TAG, "[server] chunk $chunkIndex: waiting ${wait} ms for the backend's chunk spacing")
            Thread.sleep(wait)
        }
        session.lastUploadAtMs = System.currentTimeMillis()
        val result = serverClient.uploadChunk(session.id, chunkIndex, m4a, recordedAt, durationMs)
        val encodeMs = encodedAt - startedAt
        val uploadMs = System.currentTimeMillis() - encodedAt
        val bytes = m4a.length()
        // Debug builds keep a copy to inspect: adb pull /sdcard/Android/data/com.escronet/cache/
        if (BuildConfig.DEBUG) externalCacheDir?.let { runCatching { m4a.copyTo(File(it, m4a.name), overwrite = true) } }
        m4a.delete()
        when (result) {
            is ServerTranscriptionClient.UploadResult.Accepted -> {
                Log.i(TAG, "[server] chunk $chunkIndex uploaded ($bytes B AAC, encode ${encodeMs} ms, upload ${uploadMs} ms) job=${result.jobId}")
                wav.delete()
            }
            is ServerTranscriptionClient.UploadResult.Stop -> {
                session.stopped = true
                if (result.reason == "escalated") {
                    // The poll picks up the escalation within a few seconds.
                    Log.i(TAG, "[server] chunk $chunkIndex: session already escalated")
                    wav.delete()
                } else {
                    Log.w(TAG, "[server] chunk $chunkIndex: stop (${result.code} ${result.reason}) — on-device from now on")
                    transcribeAndAnalyze(wavPath, chunkIndex, call)
                }
            }
            is ServerTranscriptionClient.UploadResult.Fallback -> {
                Log.w(TAG, "[server] chunk $chunkIndex: upload failed (${result.code}) — transcribing on-device")
                transcribeAndAnalyze(wavPath, chunkIndex, call)
            }
        }
    }

    /**
     * Polls the session every [SERVER_POLL_MS] from acceptance until it escalates, or until
     * the call has ended and every chunk is done (capped at [SERVER_POLL_AFTER_END_MS]).
     * A match after hang-up still produces the notification; the backend has already
     * updated the alert.
     */
    private fun startServerPoll(session: ServerSession) {
        Thread {
            try {
                while (true) {
                    Thread.sleep(SERVER_POLL_MS)
                    val state = serverClient.getSession(session.id)
                    if (state?.escalated == true) {
                        session.escalated = true
                        Log.i(TAG, "[server] session ${session.id} escalated: ${state.category} (lag ${state.lagSeconds}s)")
                        onScamDetected(session.call, -1, state.category, state.score ?: 1.0, state.transcriptSnippet, SOURCE_SERVER)
                        break
                    }
                    val endedAt = session.endedAtMs
                    if (endedAt > 0) {
                        val drained = state != null && state.lagSeconds == 0.0 && session.pendingUploads.get() == 0
                        if (drained || System.currentTimeMillis() - endedAt > SERVER_POLL_AFTER_END_MS) break
                    }
                    if (session.stopped && endedAt == 0L && state?.status == "ended") break
                }
            } catch (_: InterruptedException) {
            }
            Log.d(TAG, "[server] poll stopped for ${session.id}")
        }.also { it.name = "escronet-server-poll"; it.isDaemon = true; it.start() }
    }

    /**
     * Called when the call ends: from onIdle(), or by the audio loop after it queued the final
     * chunk. Queued after the call's last upload, so no chunk is cut off. [forCallStartedAt]:
     * only if the session still belongs to that call (a new call may have opened its own).
     */
    @Synchronized
    private fun endServerSession(forCallStartedAt: String? = null) {
        val session = serverSession ?: return
        if (forCallStartedAt != null && session.call.callStartedAt != forCallStartedAt) return
        serverSession = null
        session.endedAtMs = System.currentTimeMillis()
        serverExecutor.execute {
            if (session.accepted) serverClient.endSession(session.id)
        }
    }

    // ── SMS OTP detection ───────────────────────────────────────────────────────

    private fun registerSmsReceiver() {
        Log.d(TAG, "registerSmsReceiver: registering")
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                Log.d(TAG, "SMS BroadcastReceiver.onReceive isMonitoringCall=$isMonitoringCall")
                if (!isMonitoringCall) return
                val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
                for (msg in messages) {
                    val body = msg.messageBody ?: continue
                    val isOtp = isOtpMessage(body)
                    Log.d(TAG, "SMS body='$body' isOtp=$isOtp")
                    if (isOtp) {
                        emitEvent(EVENT_SMS_OTP, null)
                        val riskParams = Arguments.createMap().apply {
                            putString("riskLevel", "highest")
                            putString("callerHash", hashPhoneNumber(pendingNumber ?: ""))
                            putString("callStartedAt", callStartedAt ?: nowIso())
                            putString("detectedAt", nowIso())
                        }
                        emitEvent(EVENT_RISK_ESCALATED, riskParams)
                        showOtpOverlay()
                        break
                    }
                }
            }
        }
        smsReceiver = receiver
        val filter = IntentFilter(Telephony.Sms.Intents.SMS_RECEIVED_ACTION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receiver, filter, RECEIVER_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(receiver, filter)
        }
    }

    private fun unregisterSmsReceiver() {
        smsReceiver?.let {
            try { unregisterReceiver(it) } catch (_: Exception) {}
            smsReceiver = null
        }
    }

    private fun isOtpMessage(body: String): Boolean {
        if (body.length > 500) return false

        // 4–8 consecutive digits, or two 3-digit groups split by space/dash (e.g. "123 456", "123-456")
        val hasCode = Regex("""\b\d{4,8}\b|\b\d{3}[\s\-]\d{3}\b""").containsMatchIn(body)
        if (!hasCode) return false

        // Latin / Romanian keywords — word-boundary anchored
        val latinKeywords = Regex(
            """(?i)\b(""" +
            // generic OTP terms
            """otp|opt|one.?time|passcode|passkey|passwd|password|secret|""" +
            // action words
            """verif\w*|auth\w*|confirm\w*|activat\w*|""" +
            // descriptor words
            """security|access|token|temp\w*|code|pin|""" +
            // Romanian
            """cod\w*|parola|verificare|acces|temporar|cheie|secret""" +
            """)\b"""
        )

        // Cyrillic keywords — no \b (ASCII word boundary doesn't apply to Cyrillic)
        val cyrillicKeywords = Regex(
            """(?i)(код|пин|пароль|ключ|пароль|секрет|одноразов\w*|подтвержд\w*|активац\w*|доступ|токен)"""
        )

        return latinKeywords.containsMatchIn(body) || cyrillicKeywords.containsMatchIn(body)
    }

    // ── System overlay (shown over any foreground app) ──────────────────────────

    private fun isAppForegrounded(): Boolean {
        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.runningAppProcesses?.any {
            it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND &&
                    it.processName == packageName
        } ?: false
    }

    private fun showOtpOverlay() {
        // Foregrounded: the RN SmsOtpBanner shows instead (it listens for sms_otp_during_call).
        showWarningOverlay(R.string.notification_otp_warning, R.string.notification_otp_body, skipIfForegrounded = true)
    }

    /**
     * Red warning card drawn over any app (incl. the dialer) via SYSTEM_ALERT_WINDOW.
     * Stays until the call ends (hideOtpOverlay() in onIdle). Main thread only.
     */
    private fun showWarningOverlay(titleRes: Int, bodyRes: Int, skipIfForegrounded: Boolean) {
        val canDraw = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) Settings.canDrawOverlays(this) else true
        val foregrounded = isAppForegrounded()
        Log.d(TAG, "showWarningOverlay: overlayView=${overlayView != null} canDrawOverlays=$canDraw foregrounded=$foregrounded")
        if (overlayView != null) return
        if (!canDraw || (skipIfForegrounded && foregrounded)) return
        // Overlay windows are never drawn above the lock screen, and a call answered from
        // the lock screen stays locked: show the warning as an activity allowed there instead.
        if (ScamWarningActivity.isLocked(this)) {
            val shown = ScamWarningActivity.show(this, titleRes, bodyRes)
            Log.d(TAG, "showWarningOverlay: phone locked — warning activity started=$shown")
            return
        }

        val dp = resources.displayMetrics.density
        val dm = resources.displayMetrics
        val cardWidth = (dm.widthPixels * 0.85f).toInt()
        val cardHeight = (dm.heightPixels * 0.50f).toInt()
        val cornerRadius = 20 * dp
        val pad = (28 * dp).toInt()

        // Card container — centered, rounded, vertical
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#B71C1C"))
                this.cornerRadius = cornerRadius
                setStroke((2 * dp).toInt(), Color.parseColor("#FF1744"))
            }
        }

        root.addView(TextView(this).apply {
            text = "⚠"
            textSize = 48f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        })

        root.addView(TextView(this).apply {
            text = getString(titleRes)
            textSize = 18f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.12f
            gravity = Gravity.CENTER
            setPadding(0, (16 * dp).toInt(), 0, 0)
        })

        root.addView(TextView(this).apply {
            text = getString(bodyRes)
            textSize = 14f
            setTextColor(Color.parseColor("#FFCDD2"))
            gravity = Gravity.CENTER
            setLineSpacing(0f, 1.4f)
            setPadding(0, (12 * dp).toInt(), 0, 0)
        })

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            cardWidth,
            cardHeight,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.CENTER
        }

        try {
            (getSystemService(Context.WINDOW_SERVICE) as WindowManager).addView(root, params)
            overlayView = root
            startOverlayPulse()
        } catch (_: Exception) {}
    }

    private fun hideOtpOverlay() {
        ScamWarningActivity.dismiss()
        stopOverlayPulse()
        overlayView?.let {
            try {
                (getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(it)
            } catch (_: Exception) {}
            overlayView = null
        }
    }

    private fun startOverlayPulse() {
        val view = overlayView ?: return
        overlayAnimator = ValueAnimator.ofFloat(1f, 0.45f).apply {
            duration = 600
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { view.alpha = it.animatedValue as Float }
            start()
        }
    }

    private fun stopOverlayPulse() {
        overlayAnimator?.cancel()
        overlayAnimator = null
        overlayView?.alpha = 1f
    }

    // ── Debug helpers (debug builds only) ─────────────────────────────────────

    private fun registerDebugReceiver() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    DEBUG_ACTION_ANALYZE -> {
                        // Inject a transcript directly — skips audio recording and Whisper.
                        // adb shell am broadcast -a com.escronet.DEBUG_ANALYZE \
                        //   --es transcript "please give me your OTP code" -p com.escronet
                        val transcript = intent.getStringExtra("transcript") ?: return
                        Log.d(TAG, "DEBUG_ANALYZE: transcript=\"$transcript\"")
                        analyzeTranscript(transcript, DEBUG_CHUNK_INDEX)
                    }
                    DEBUG_ACTION_SIMULATE_CALL -> {
                        // Pretend a call just passed the guardian threshold so the audio
                        // loop starts immediately — no need to wait 30 s.
                        // adb shell am broadcast -a com.escronet.DEBUG_SIMULATE_CALL -p com.escronet
                        Log.d(TAG, "DEBUG_SIMULATE_CALL: starting audio analysis now")
                        if (!isMonitoringCall) {
                            isMonitoringCall = true
                            callStartedAt = nowIso()
                            transcriptEscalated.set(false)
                        }
                        emitGuardianThreshold(pendingNumber ?: "debug-number")
                    }
                    DEBUG_ACTION_START_RECORDING -> {
                        // Step 1 of the manual test flow: open the mic and start capturing.
                        // adb shell am broadcast -a com.escronet.DEBUG_START_RECORDING -p com.escronet
                        val chunkIndex = intent.getIntExtra("chunkIndex", 0)
                        Log.i(TAG, "DEBUG_START_RECORDING: mic open, speak now (chunk $chunkIndex)...")
                        startRecording(chunkIndex)
                    }
                    DEBUG_ACTION_STOP_RECORDING -> {
                        // Step 2: stop the mic and save the WAV.
                        // adb shell am broadcast -a com.escronet.DEBUG_STOP_RECORDING -p com.escronet
                        Log.i(TAG, "DEBUG_STOP_RECORDING: stopping recording...")
                        Thread {
                            val path = stopRecording()
                            debugLastWavPath = path
                            Log.i(TAG, "DEBUG_STOP_RECORDING: WAV saved at ${path ?: "(failed)"}")
                        }.also { it.name = "debug-stop-recording"; it.isDaemon = true; it.start() }
                    }
                    DEBUG_ACTION_FEED_WAV -> {
                        // Use WAV files (16 kHz mono PCM16) instead of the mic, one per chunk, in
                        // name order — tests the full pipeline on an emulator without speaking.
                        // adb push samples/. /sdcard/Android/data/com.escronet/files/feed/
                        // adb shell am broadcast -a com.escronet.DEBUG_FEED_WAV -p com.escronet
                        val dir = intent.getStringExtra("dir")?.let { File(it) }
                            ?: File(getExternalFilesDir(null), "feed")
                        val files = dir.listFiles { f -> f.extension == "wav" }?.sortedBy { it.name }.orEmpty()
                        debugFeed.clear()
                        debugFeed.addAll(files)
                        Log.i(TAG, "DEBUG_FEED_WAV: ${files.size} file(s) from $dir: ${files.joinToString { it.name }}")
                    }
                    DEBUG_ACTION_SERVER_TRANSCRIPTION -> {
                        // adb shell am broadcast -a com.escronet.DEBUG_SERVER_TRANSCRIPTION --ez enabled true -p com.escronet
                        val enabled = intent.getBooleanExtra("enabled", true)
                        getSharedPreferences(AnalyzerControlModule.PREFS_NAME, Context.MODE_PRIVATE).edit()
                            .putBoolean(AnalyzerControlModule.KEY_SERVER_TRANSCRIPTION, enabled).apply()
                        Log.i(TAG, "DEBUG_SERVER_TRANSCRIPTION: enabled=$enabled")
                    }
                    DEBUG_ACTION_BENCHMARK -> {
                        // Re-run the Whisper speed benchmark and log the tier (stored for the app too).
                        // adb shell am broadcast -a com.escronet.DEBUG_BENCHMARK -p com.escronet
                        Thread {
                            val outcome = DevicePerformance.run(applicationContext, force = true)
                            Log.i(TAG, "DEBUG_BENCHMARK: $outcome")
                        }.also { it.name = "debug-benchmark"; it.isDaemon = true; it.start() }
                    }
                    DEBUG_ACTION_TRANSCRIBE -> {
                        // Step 3: run Whisper on the last saved WAV and log the transcript.
                        // adb shell am broadcast -a com.escronet.DEBUG_TRANSCRIBE -p com.escronet
                        val path = debugLastWavPath
                        if (path == null) {
                            Log.e(TAG, "DEBUG_TRANSCRIBE: no WAV available — run DEBUG_STOP_RECORDING first")
                            return
                        }
                        Log.i(TAG, "DEBUG_TRANSCRIBE: transcribing $path...")
                        transcribeAndAnalyze(path, 0)
                    }
                }
            }
        }
        debugReceiver = receiver
        val filter = IntentFilter().apply {
            addAction(DEBUG_ACTION_ANALYZE)
            addAction(DEBUG_ACTION_SIMULATE_CALL)
            addAction(DEBUG_ACTION_START_RECORDING)
            addAction(DEBUG_ACTION_STOP_RECORDING)
            addAction(DEBUG_ACTION_TRANSCRIBE)
            addAction(DEBUG_ACTION_FEED_WAV)
            addAction(DEBUG_ACTION_SERVER_TRANSCRIPTION)
            addAction(DEBUG_ACTION_BENCHMARK)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receiver, filter, RECEIVER_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(receiver, filter)
        }
        Log.d(TAG, "Debug broadcast receiver registered")
    }

    private fun unregisterDebugReceiver() {
        debugReceiver?.let {
            try { unregisterReceiver(it) } catch (_: Exception) {}
            debugReceiver = null
        }
    }

    // ── shared event emission ───────────────────────────────────────────────────

    /** Returns true if a React context was available and the event was handed to JS. */
    private fun emitEvent(name: String, params: WritableMap?): Boolean {
        val reactContext = (applicationContext as? ReactApplication)
            ?.reactNativeHost
            ?.reactInstanceManager
            ?.currentReactContext ?: return false
        val emitter = reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?: return false
        emitter.emit(name, params)
        return true
    }

    // ── helpers ─────────────────────────────────────────────────────────────────

    private fun hashPhoneNumber(phoneNumber: String): String {
        val normalized = phoneNumber.replace(Regex("[^+\\d]"), "")
        val bytes = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray())
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun nowIso(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(Date())

    private fun lookupContactName(phoneNumber: String): String? {
        if (phoneNumber.isEmpty()) return null
        val uri = Uri.withAppendedPath(
            ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
            Uri.encode(phoneNumber)
        )
        return contentResolver
            .query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)
            ?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    }

    private fun buildIdleNotification(): Notification = buildMonitorNotification(null)

    private fun updateForegroundNotification(callText: String?) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(FOREGROUND_NOTIF_ID, buildMonitorNotification(callText))
    }

    private fun buildMonitorNotification(callText: String?): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pi = PendingIntent.getActivity(
            this, 0, launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, MONITOR_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (callText != null) getString(R.string.notification_monitoring_active_title) else getString(R.string.notification_monitoring_idle_title))
            .setContentText(callText ?: getString(R.string.notification_monitoring_idle_body))
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(
                NotificationChannel(MONITOR_CHANNEL_ID, getString(R.string.notification_channel_monitoring_name), NotificationManager.IMPORTANCE_MIN)
            )
            nm.createNotificationChannel(
                NotificationChannel(ALERT_CHANNEL_ID, getString(R.string.notification_channel_alerts_name), NotificationManager.IMPORTANCE_HIGH)
            )
        }
    }

    companion object {
        const val TAG = "CallDetectionSvc"
        const val FOREGROUND_NOTIF_ID = 1001
        const val ALERT_NOTIF_ID = 1002
        const val SCAM_NOTIF_ID = 1003
        const val MONITOR_CHANNEL_ID = "call_monitoring"
        const val ALERT_CHANNEL_ID = "call_alerts"
        const val ALERT_TRIGGER_SECONDS = 7
        const val ALERT_DELAY_MS = ALERT_TRIGGER_SECONDS * 1000L
        const val GUARDIAN_THRESHOLD_SECONDS = 30
        const val GUARDIAN_THRESHOLD_MS = GUARDIAN_THRESHOLD_SECONDS * 1000L
        const val EVENT_CALL_THRESHOLD = "call_threshold_reached"
        const val EVENT_SMS_OTP = "sms_otp_during_call"
        const val EVENT_RISK_ESCALATED = "risk_escalated"
        const val EVENT_CALL_ENDED = "call_ended"
        const val CHUNK_DURATION_SECONDS = 15
        const val MIN_FINAL_CHUNK_SECONDS = 2   // new audio a chunk cut at hang-up needs to be analysed
        const val DEBUG_CHUNK_INDEX = -99      // chunkIndex used by DEBUG_ANALYZE injections
        const val MAX_SINGLE_RECORDING_SECONDS = 120  // cap for open-ended debug recording (2 min)
        const val CALL_END_RETRY_MS = 2_000L   // retry interval when React context is unavailable
        const val MAX_CALL_END_RETRIES = 90     // give up after ~3 minutes
        const val DEBUG_ACTION_ANALYZE = "com.escronet.DEBUG_ANALYZE"
        const val DEBUG_ACTION_SIMULATE_CALL = "com.escronet.DEBUG_SIMULATE_CALL"
        // Step-by-step debug commands for emulator testing:
        //   DEBUG_START_RECORDING → speak → DEBUG_STOP_RECORDING → DEBUG_TRANSCRIBE
        const val DEBUG_ACTION_START_RECORDING = "com.escronet.DEBUG_START_RECORDING"
        const val DEBUG_ACTION_STOP_RECORDING = "com.escronet.DEBUG_STOP_RECORDING"
        const val DEBUG_ACTION_TRANSCRIBE = "com.escronet.DEBUG_TRANSCRIBE"
        const val DEBUG_ACTION_FEED_WAV = "com.escronet.DEBUG_FEED_WAV"
        const val DEBUG_ACTION_SERVER_TRANSCRIPTION = "com.escronet.DEBUG_SERVER_TRANSCRIPTION"
        const val DEBUG_ACTION_BENCHMARK = "com.escronet.DEBUG_BENCHMARK"
        const val SOURCE_DEVICE = "device"
        const val SOURCE_SERVER = "server"
        const val SERVER_POLL_MS = 3_000L
        const val SERVER_POLL_AFTER_END_MS = 60_000L
        const val MIN_UPLOAD_SPACING_MS = 8_500L   // backend TRANSCRIBE_MIN_CHUNK_INTERVAL_MS (8 s) plus margin
    }
}
