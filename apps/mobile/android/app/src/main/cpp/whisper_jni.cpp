#include <jni.h>
#include <string>
#include <vector>
#include <cstdio>
#include <algorithm>
#include <thread>
#include <android/log.h>
#include "whisper.h"

#define LOG_TAG "WhisperJNI"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO,  LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

static whisper_context* g_ctx = nullptr;

// Read a WAV file written by AudioChunkRecorder (44-byte header, int16 PCM, 16 kHz mono).
// Returns false if the file cannot be opened or is empty.
static bool read_wav(const char* path, std::vector<float>& pcmf32) {
    FILE* f = fopen(path, "rb");
    if (!f) { LOGE("read_wav: cannot open %s", path); return false; }

    fseek(f, 44, SEEK_SET); // skip standard WAV header

    std::vector<int16_t> pcm16;
    int16_t s;
    while (fread(&s, sizeof(int16_t), 1, f) == 1) pcm16.push_back(s);
    fclose(f);

    if (pcm16.empty()) { LOGE("read_wav: no samples in %s", path); return false; }

    pcmf32.resize(pcm16.size());
    for (size_t i = 0; i < pcm16.size(); i++)
        pcmf32[i] = static_cast<float>(pcm16[i]) / 32768.0f;

    return true;
}

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_escronet_WhisperTranscriber_nativeInit(JNIEnv* env, jobject, jstring modelPath) {
    const char* path = env->GetStringUTFChars(modelPath, nullptr);
    LOGI("nativeInit: loading model from %s", path);

    if (g_ctx) { whisper_free(g_ctx); g_ctx = nullptr; }

    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = false;
    g_ctx = whisper_init_from_file_with_params(path, cparams);
    env->ReleaseStringUTFChars(modelPath, path);

    if (!g_ctx) { LOGE("nativeInit: failed to load model"); return JNI_FALSE; }
    LOGI("nativeInit: model loaded");
    return JNI_TRUE;
}

JNIEXPORT jstring JNICALL
Java_com_escronet_WhisperTranscriber_nativeTranscribe(
        JNIEnv* env, jobject, jstring wavPath, jstring languageStr) {

    if (!g_ctx) { LOGE("nativeTranscribe: context not initialized"); return env->NewStringUTF(""); }

    const char* path = env->GetStringUTFChars(wavPath, nullptr);
    const char* lang = env->GetStringUTFChars(languageStr, nullptr);

    std::vector<float> pcmf32;
    bool ok = read_wav(path, pcmf32);
    env->ReleaseStringUTFChars(wavPath, path);

    std::string result;
    if (ok) {
        whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.print_progress   = false;
        params.print_special    = false;
        params.print_realtime   = false;
        params.print_timestamps = false;
        params.translate        = false;
        params.language         = lang;  // "auto", "ro", "ru", "en"
        // Use up to 4 threads: typical phones have 4 "big" cores; more threads land on
        // little cores and slow the whole decode down.
        params.n_threads        = (int)std::min(4u, std::max(1u, std::thread::hardware_concurrency()));
        params.no_context       = true;
        params.single_segment   = false;

        if (whisper_full(g_ctx, params, pcmf32.data(), (int)pcmf32.size()) == 0) {
            int n = whisper_full_n_segments(g_ctx);
            for (int i = 0; i < n; i++) {
                const char* txt = whisper_full_get_segment_text(g_ctx, i);
                if (txt) result += txt;
            }
            LOGI("nativeTranscribe: %d segments -> \"%s\"", n, result.c_str());
        } else {
            LOGE("nativeTranscribe: whisper_full() failed");
        }
    }

    env->ReleaseStringUTFChars(languageStr, lang);
    return env->NewStringUTF(result.c_str());
}

JNIEXPORT void JNICALL
Java_com_escronet_WhisperTranscriber_nativeFree(JNIEnv*, jobject) {
    if (g_ctx) { whisper_free(g_ctx); g_ctx = nullptr; }
    LOGI("nativeFree: context released");
}

} // extern "C"
