package com.escronet

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import java.io.File
import java.io.IOException

/**
 * One microphone recording for the whole call, cut into chunks that overlap.
 *
 * Restarting AudioRecord for every chunk lost the words spoken during the switch («тут
 * написано» vanished between «Пришло сообщение» and «…нельзя сообщать»), and a sentence
 * split by the boundary was only ever seen in halves. Here a reader thread fills a buffer
 * without pause, and each [cut] returns everything since the previous cut plus the
 * previous chunk's last [overlapSeconds]: no gap, and a sentence up to that long at the
 * boundary is seen whole in one chunk.
 *
 * Same audio as [AudioChunkRecorder]: 16 kHz mono 16-bit PCM, VOICE_RECOGNITION on a
 * device (only the phone holder's voice reaches it during a call), MIC on the emulator.
 */
class CallAudioStream(
    private val outputDir: File,
    private val overlapSeconds: Int = OVERLAP_SECONDS,
    /** Ceiling on buffered audio if cuts stop coming (the oldest audio is dropped). */
    maxBufferedSeconds: Int = 60,
) {
    companion object {
        private const val TAG = "CallAudioStream"
        const val OVERLAP_SECONDS = 2
        private const val SAMPLE_RATE = AudioChunkRecorder.SAMPLE_RATE
        private const val READ_SAMPLES = SAMPLE_RATE / 10   // 100 ms per read
    }

    private val lock = Object()
    private val buffer = ShortArray(SAMPLE_RATE * maxBufferedSeconds)
    private var size = 0            // samples in buffer
    private var carried = 0         // of those, the overlap kept from the previous chunk
    @Volatile private var running = false
    private var recorder: AudioRecord? = null
    private var reader: Thread? = null

    /** Opens the microphone and starts buffering. False if it couldn't (permission, device busy). */
    @SuppressLint("MissingPermission") // the caller checks RECORD_AUDIO first
    fun start(): Boolean {
        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuf <= 0) {
            Log.e(TAG, "getMinBufferSize failed: $minBuf")
            return false
        }
        val emulator = Build.FINGERPRINT.contains("generic") || Build.FINGERPRINT.contains("emulator")
        val source = if (emulator) MediaRecorder.AudioSource.MIC else MediaRecorder.AudioSource.VOICE_RECOGNITION
        val rec = try {
            // 2 s of headroom inside AudioRecord, so a busy reader thread doesn't overrun it.
            AudioRecord(source, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, SAMPLE_RATE * 4))
        } catch (e: SecurityException) {
            Log.e(TAG, "RECORD_AUDIO permission not granted", e)
            return false
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            Log.e(TAG, "AudioRecord failed to initialize")
            rec.release()
            return false
        }
        recorder = rec
        running = true
        rec.startRecording()
        reader = Thread {
            val block = ShortArray(READ_SAMPLES)
            while (running) {
                val n = rec.read(block, 0, block.size)
                if (n <= 0) {
                    Log.w(TAG, "read returned $n — stopping")
                    break
                }
                append(block, n)
            }
        }.also { it.name = "escronet-call-audio"; it.isDaemon = true; it.start() }
        Log.i(TAG, ">>> CALL RECORDING STARTED (continuous, ${overlapSeconds}s overlap) <<<")
        return true
    }

    private fun append(block: ShortArray, n: Int) = synchronized(lock) {
        if (size + n > buffer.size) {
            // Cuts stopped coming: drop the oldest audio, keep the newest.
            val drop = size + n - buffer.size
            System.arraycopy(buffer, drop, buffer, 0, size - drop)
            size -= drop
            carried = maxOf(0, carried - drop)
        }
        System.arraycopy(block, 0, buffer, size, n)
        size += n
    }

    /**
     * Writes everything buffered (the previous chunk's overlap plus the audio since the
     * last cut) to `audio_chunk_<chunkIndex>.wav` and keeps the last [overlapSeconds] for
     * the next chunk. Returns the WAV path, or null if less than [minNewSeconds] of new audio
     * arrived (always null with none).
     */
    fun cut(chunkIndex: Int, minNewSeconds: Int = 0): String? {
        val pcm: ShortArray
        val head: Int
        synchronized(lock) {
            val fresh = size - carried
            if (fresh <= 0 || fresh < SAMPLE_RATE * minNewSeconds) return null
            pcm = buffer.copyOf(size)
            head = carried
            val keep = minOf(size, SAMPLE_RATE * overlapSeconds)
            System.arraycopy(buffer, size - keep, buffer, 0, keep)
            size = keep
            carried = keep
        }
        val out = File(outputDir, "audio_chunk_$chunkIndex.wav")
        return try {
            AudioChunkRecorder.writeWav(out, pcm, pcm.size)
            Log.e(TAG, "<<< CHUNK CUT — chunk $chunkIndex, ${pcm.size / SAMPLE_RATE}s (${head / SAMPLE_RATE}s overlap) >>>")
            out.absolutePath
        } catch (e: IOException) {
            Log.e(TAG, "Failed to write WAV for chunk $chunkIndex", e)
            null
        }
    }

    /** Stops the microphone. Buffered audio that wasn't cut is discarded. */
    fun stop() {
        running = false
        try {
            reader?.join(1_000)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        recorder?.let {
            try { it.stop() } catch (e: IllegalStateException) { Log.w(TAG, "stop: ${e.message}") }
            it.release()
        }
        recorder = null
        reader = null
        synchronized(lock) { size = 0; carried = 0 }
        Log.i(TAG, "Call recording stopped")
    }
}
