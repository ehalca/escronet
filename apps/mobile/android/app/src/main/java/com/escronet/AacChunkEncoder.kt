package com.escronet

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Encodes a 16 kHz mono PCM16 WAV (as written by [AudioChunkRecorder]) to AAC-LC in an
 * `.m4a` container, for upload to server transcription.
 *
 * 15 s of audio is ~480 KB as WAV and ~95 KB as 48 kbps AAC; the backend refuses chunks
 * over 256 KB. Uses the platform codec ([MediaCodec] + [MediaMuxer]), so it adds nothing
 * to the APK.
 *
 * Not thread-safe per call site; each call creates and releases its own codec.
 */
object AacChunkEncoder {
    private const val TAG = "AacChunkEncoder"
    private const val MIME = MediaFormat.MIMETYPE_AUDIO_AAC
    private const val WAV_HEADER_BYTES = 44
    // 48 kbps, not 32: at 32 kbps the platform encoder lost enough that Whisper heard
    // "назовите кот" instead of "назовите код" on a test sample (and missed the match).
    // ~95 KB per 15 s chunk, well under the backend's 256 KB limit.
    private const val BIT_RATE = 48_000
    private const val TIMEOUT_US = 10_000L

    /**
     * Encodes [wav] to [out]. Returns true on success. On failure [out] is deleted and the
     * caller should fall back to on-device transcription of the WAV.
     */
    fun encode(wav: File, out: File): Boolean {
        val pcm = try {
            readPcm(wav)
        } catch (e: Exception) {
            Log.e(TAG, "encode: can't read ${wav.name}", e)
            return false
        }
        if (pcm.isEmpty()) return false

        var codec: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        return try {
            val format = MediaFormat.createAudioFormat(MIME, AudioChunkRecorder.SAMPLE_RATE, 1).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, BIT_RATE)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16 * 1024)
            }
            codec = MediaCodec.createEncoderByType(MIME).apply {
                configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                start()
            }
            muxer = MediaMuxer(out.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            val info = MediaCodec.BufferInfo()
            var track = -1
            var offset = 0
            var inputDone = false
            var outputDone = false
            val bytesPerSecond = AudioChunkRecorder.SAMPLE_RATE * 2L

            // Feed every free input buffer and drain every ready output without blocking;
            // wait (briefly) only when neither side moved. Blocking on each small input
            // buffer made a 15 s chunk take 2.5 s to encode on the emulator.
            while (!outputDone) {
                var progressed = false
                while (!inputDone) {
                    val inIndex = codec.dequeueInputBuffer(0)
                    if (inIndex < 0) break
                    val buf = codec.getInputBuffer(inIndex)!!
                    buf.clear()
                    val n = minOf(buf.remaining(), pcm.size - offset)
                    val ptsUs = offset * 1_000_000L / bytesPerSecond
                    if (n <= 0) {
                        codec.queueInputBuffer(inIndex, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        inputDone = true
                    } else {
                        buf.put(pcm, offset, n)
                        codec.queueInputBuffer(inIndex, 0, n, ptsUs, 0)
                        offset += n
                    }
                    progressed = true
                }

                while (!outputDone) {
                    val outIndex = codec.dequeueOutputBuffer(info, if (progressed) 0 else TIMEOUT_US)
                    if (outIndex == MediaCodec.INFO_TRY_AGAIN_LATER) break
                    progressed = true
                    when {
                        outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            // Carries the codec-specific data (csd-0) the muxer needs.
                            track = muxer.addTrack(codec.outputFormat)
                            muxer.start()
                            muxerStarted = true
                        }
                        outIndex >= 0 -> {
                            val buf: ByteBuffer = codec.getOutputBuffer(outIndex)!!
                            val isConfig = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                            if (!isConfig && info.size > 0 && muxerStarted) {
                                buf.position(info.offset)
                                buf.limit(info.offset + info.size)
                                muxer.writeSampleData(track, buf, info)
                            }
                            codec.releaseOutputBuffer(outIndex, false)
                            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                        }
                    }
                }
            }
            muxerStarted
        } catch (e: Exception) {
            Log.e(TAG, "encode failed for ${wav.name}", e)
            false
        } finally {
            try { codec?.stop() } catch (_: Exception) {}
            try { codec?.release() } catch (_: Exception) {}
            try { if (muxerStarted) muxer?.stop() } catch (_: Exception) {}
            try { muxer?.release() } catch (_: Exception) {}
        }.also { ok -> if (!ok) out.delete() }
    }

    /** PCM bytes (little-endian 16-bit) after the canonical 44-byte header. */
    private fun readPcm(wav: File): ByteArray {
        RandomAccessFile(wav, "r").use { f ->
            val header = ByteArray(WAV_HEADER_BYTES)
            f.readFully(header)
            val hb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
            val channels = hb.getShort(22).toInt()
            val rate = hb.getInt(24)
            val bits = hb.getShort(34).toInt()
            require(channels == 1 && rate == AudioChunkRecorder.SAMPLE_RATE && bits == 16) {
                "unexpected WAV format: $channels ch, $rate Hz, $bits bit"
            }
            val data = ByteArray((f.length() - WAV_HEADER_BYTES).toInt())
            f.readFully(data)
            return data
        }
    }
}
