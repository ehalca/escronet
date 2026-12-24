package com.escronet

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * Records a fixed-duration audio chunk from the device microphone.
 *
 * Output: 16 kHz, mono, 16-bit signed PCM WAV — the exact format whisper.cpp expects.
 *
 * During an active phone call, Android only allows capturing the near-end (user's voice)
 * via VOICE_RECOGNITION. The caller's voice is not accessible to third-party apps.
 * This is still useful: if the user is reading back an OTP or password, we catch it.
 */
class AudioChunkRecorder(private val outputDir: File, private val context: Context? = null) {

    @Volatile private var stopRequested = false

    /** Path to the WAV written by the most recent [record] call; null if none yet or if recording failed. */
    var lastWavPath: String? = null
        private set

    /** Signal the active [record] call to stop early and save whatever audio was captured so far. */
    fun stop() { stopRequested = true }

    companion object {
        const val TAG = "AudioChunkRecorder"
        const val SAMPLE_RATE = 16_000
        private const val CHANNEL = AudioFormat.CHANNEL_IN_MONO
        private const val ENCODING = AudioFormat.ENCODING_PCM_16BIT

        /** 16 kHz mono 16-bit PCM WAV, the format whisper.cpp and the AAC encoder read. */
        internal fun writeWav(file: File, pcm: ShortArray, numSamples: Int) {
            val dataSize = numSamples * 2 // 16-bit = 2 bytes per sample
            FileOutputStream(file).use { out ->
                // RIFF header
                out.write("RIFF".toByteArray())
                out.writeLE32(36 + dataSize)
                out.write("WAVE".toByteArray())
                // fmt chunk
                out.write("fmt ".toByteArray())
                out.writeLE32(16)
                out.writeLE16(1)                              // PCM
                out.writeLE16(1)                              // mono
                out.writeLE32(SAMPLE_RATE)
                out.writeLE32(SAMPLE_RATE * 2)               // byte rate
                out.writeLE16(2)                              // block align
                out.writeLE16(16)                             // bits per sample
                // data chunk
                out.write("data".toByteArray())
                out.writeLE32(dataSize)
                val bytes = ByteArray(dataSize)
                for (i in 0 until numSamples) {
                    bytes[i * 2]     = (pcm[i].toInt() and 0xFF).toByte()
                    bytes[i * 2 + 1] = ((pcm[i].toInt() shr 8) and 0xFF).toByte()
                }
                out.write(bytes)
            }
        }

        private fun FileOutputStream.writeLE32(v: Int) {
            write(v and 0xFF); write((v shr 8) and 0xFF)
            write((v shr 16) and 0xFF); write((v shr 24) and 0xFF)
        }

        private fun FileOutputStream.writeLE16(v: Int) {
            write(v and 0xFF); write((v shr 8) and 0xFF)
        }
    }

    /**
     * Records up to [maxDurationSeconds] of audio, or until [stop] is called.
     * Blocks the calling thread. Must be called from a background thread.
     *
     * @return absolute path to the WAV file, or null on error.
     */
    fun record(maxDurationSeconds: Int, chunkIndex: Int): String? {
        stopRequested = false
        lastWavPath = null

        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL, ENCODING)
        if (minBuf <= 0) {
            Log.e(TAG, "getMinBufferSize failed: $minBuf")
            return null
        }
        val bufSize = maxOf(minBuf, SAMPLE_RATE * 2)

        val recorder = try {
            // VOICE_RECOGNITION is the correct source for call audio on real devices.
            // Fall back to MIC on emulator since VOICE_RECOGNITION gets no host mic routing.
            val audioSource = if (android.os.Build.FINGERPRINT.contains("generic") || android.os.Build.FINGERPRINT.contains("emulator"))
                MediaRecorder.AudioSource.MIC
            else
                MediaRecorder.AudioSource.VOICE_RECOGNITION
            AudioRecord(audioSource, SAMPLE_RATE, CHANNEL, ENCODING, bufSize)
        } catch (e: SecurityException) {
            Log.e(TAG, "RECORD_AUDIO permission not granted", e)
            return null
        }

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            Log.e(TAG, "AudioRecord failed to initialize")
            recorder.release()
            return null
        }

        val totalSamples = SAMPLE_RATE * maxDurationSeconds
        val pcm = ShortArray(totalSamples)
        var written = 0

        recorder.startRecording()
        Log.i(TAG, ">>> RECORDING STARTED — chunk $chunkIndex, max ${maxDurationSeconds}s, speak now <<<")

        val readBuf = ShortArray(bufSize / 2)
        while (written < totalSamples && !stopRequested) {
            val toRead = minOf(readBuf.size, totalSamples - written)
            val n = recorder.read(readBuf, 0, toRead)
            if (n <= 0) break
            System.arraycopy(readBuf, 0, pcm, written, n)
            written += n
        }

        recorder.stop()
        recorder.release()

        if (written == 0) {
            Log.e(TAG, "No samples recorded for chunk $chunkIndex")
            return null
        }

        val outFile = File(outputDir, "audio_chunk_$chunkIndex.wav")
        return try {
            writeWav(outFile, pcm, written)
            Log.e(TAG, "<<< RECORDING DONE — chunk $chunkIndex, $written samples (${written / SAMPLE_RATE}s) >>>")
            if (BuildConfig.DEBUG) exportToExternalCache(outFile, chunkIndex)
            lastWavPath = outFile.absolutePath
            outFile.absolutePath
        } catch (e: IOException) {
            Log.e(TAG, "Failed to write WAV for chunk $chunkIndex", e)
            null
        }
    }

    private fun exportToExternalCache(src: File, chunkIndex: Int) {
        // Always log the exec-out pull command — works without external storage
        Log.i(TAG, ">>> PULL COMMAND chunk $chunkIndex (run in PowerShell):")
        Log.i(TAG, "adb -s emulator-5556 exec-out \"run-as com.escronet cat ${src.absolutePath}\" | Set-Content -Encoding Byte \"\$env:USERPROFILE\\Desktop\\${src.name}\"")

        // Also try to copy to /sdcard/Android/data/com.escronet/cache/ for direct pull
        val extCache = context?.externalCacheDir
        if (extCache == null) {
            Log.w(TAG, "externalCacheDir null — use exec-out command above")
            return
        }
        try {
            val dst = File(extCache, src.name)
            src.copyTo(dst, overwrite = true)
            Log.i(TAG, ">>> OR direct pull:")
            Log.i(TAG, "adb -s emulator-5556 pull /sdcard/Android/data/com.escronet/cache/${src.name} \"\$env:USERPROFILE\\Desktop\\${src.name}\"")
        } catch (e: IOException) {
            Log.w(TAG, "External cache copy failed — use exec-out command above", e)
        }
    }
}
