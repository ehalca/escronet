# Android native layer

All call detection and in-call audio analysis on Android runs in Kotlin inside a foreground service. JS only receives events and talks to the backend. That way detection keeps working while the app is backgrounded or the JS runtime isn't loaded.

Source: `apps/mobile/android/app/src/main/java/com/escronet/`

| File | Role |
| --- | --- |
| `CallDetectionForegroundService.kt` | Long-running service: call state listener, alert timers, audio analysis loop, SMS OTP monitor, event emission to JS |
| `CallStateBroadcastReceiver.kt` | Restarts the service on `BOOT_COMPLETED` and (best-effort) on `PHONE_STATE` |
| `AudioChunkRecorder.kt` | Records the microphone to 16 kHz mono 16-bit PCM WAV |
| `WhisperTranscriber.kt` | Kotlin wrapper around the whisper.cpp JNI library |
| `TranscriptAnalyzer.kt` | Keyword/regex scam detection on transcripts |
| `PhoneStateModule.kt` | RN module: `isCallActive()`, `consumePendingCallEnd()` |
| `AnalyzerControlModule.kt` | RN module: `setEnabled()`; owns the SharedPreferences keys |
| `src/main/cpp/` | `whisper_jni.cpp`, `CMakeLists.txt`, and `whisper.cpp/` (git submodule, pinned to v1.9.1) |
| `src/main/assets/models/ggml-tiny.bin` | Whisper tiny multilingual model (~75 MB). Downloaded by Gradle, gitignored |

---

## Call lifecycle

```
PhoneStateListener (in service)
  RINGING → remember number
  OFFHOOK (answered), number not in contacts
    ├─ isMonitoringCall = true, save call_monitoring_active
    ├─ register SMS receiver (OTP monitor, see sms-otp-banner.md)
    ├─ 7s  → "Unknown caller" local notification
    └─ 30s → emit call_threshold_reached ─────────► JS creates alert (LOW)
             └─ startAudioAnalysis()
                  loop every CHUNK_DURATION_SECONDS (15s):
                    record → WAV → Whisper → TranscriptAnalyzer
                    match → emit risk_escalated (riskLevel=high) ► JS escalates alert

  IDLE
    ├─ stopAudioAnalysis(), unregister SMS receiver
    ├─ save call_end_pending, clear call_monitoring_active
    └─ emit call_ended ───────────────────────────► JS marks alert hung
       (if JS unreachable → retry loop, see below)
```

Call detection is native-only. Don't add a JS call detection layer or use notifee's `asForegroundService: true`.

---

## Audio analysis pipeline

### Recording — `AudioChunkRecorder`

- Format: 16 kHz, mono, 16-bit PCM WAV, which is what whisper.cpp expects. Files are written to `cacheDir/audio_chunk_<n>.wav` and deleted after transcription.
- Source: `VOICE_RECOGNITION` on devices, `MIC` on emulators (detected via `Build.FINGERPRINT`), because the emulator doesn't route the host mic to `VOICE_RECOGNITION`.
- **Only the user's side of the call is captured.** Android doesn't give third-party apps the far-end (caller) audio. So detection works on what the user says, for example reading out an OTP or a card number, not on what the scammer says.
- `record()` blocks until `maxDurationSeconds` is reached or `stop()` is called. The service always calls it on a background thread.

### Transcription — `WhisperTranscriber`

- `init(context)` copies the model from APK assets to `cacheDir/whisper_ggml_tiny.bin` on first run, then loads it with `nativeInit`. Calling it again is a no-op.
- `transcribe(wavPath, language = "auto")` returns the transcript or `""` on failure. Whisper auto-detects the language. Pass `"ro"`, `"ru"` or `"en"` to force one.
- Native side (`whisper_jni.cpp`): greedy sampling, `n_threads = 1`.

### Analysis — `TranscriptAnalyzer`

A deterministic keyword matcher, not an ML classifier. Each category has one regex covering English, Romanian and Russian phrases. The first matching category wins, with `score = 1.0`. No match gives `isScam = false`, `score = 0.0`.

| Category | Examples of what matches |
| --- | --- |
| `SMS_CODE_REQUEST` | "OTP", "verification code", "give me the code", "codul de verificare", "скажите код" |
| `CREDENTIAL_REQUEST` | "password", "PIN", "parola", "пароль" |
| `BANK_IMPERSONATION` | "card number", "CVV", "IBAN", "send the money", "номер карты" |
| `TECH_SUPPORT` | "remote access", "AnyDesk", "TeamViewer", "удаленный доступ" |
| `FAKE_TICKET` | "you've won", "claim your prize", "câștigat premiu" |
| `FAKE_DELIVERY` | "confirm your address", "taxă vamală", "таможенный сбор" |

Detection is deliberately broad: a single match flags the call. False positives are tolerated because the result is an alert, not a block.

### Loop — `CallDetectionForegroundService`

- `startAudioAnalysis()` runs once the 30s threshold is reached (`emitGuardianThreshold`). It runs on the `escronet-audio-analysis` thread until the call ends.
- Each iteration: `startRecording(n)`, wait up to 15s (checking every 200 ms for the call ending), `stopRecording()`, then `transcribeAndAnalyze(wav, n)` on a separate thread so the next chunk records while the previous one is transcribed.
- `startRecording` / `stopRecording` / `transcribeAndAnalyze` are the only entry points to the pipeline. The debug commands below use them too.
- On a match, `analyzeTranscript()` emits `risk_escalated`:

| Field | Value |
| --- | --- |
| `riskLevel` | `"high"` |
| `callerHash` | SHA-256 of the normalised number |
| `callStartedAt`, `detectedAt` | ISO timestamps |
| `category` | `TranscriptAnalyzer` category |
| `score` | `1.0` |
| `transcriptSnippet` | First 200 chars of the chunk transcript |
| `chunkIndex` | Chunk number (`DEBUG_CHUNK_INDEX = -99` for `DEBUG_ANALYZE`) |

**One escalation per call.** The first match sets `transcriptEscalated` (reset when a new monitored call starts) and stops the audio loop. Later matches, including from chunks already being transcribed, are logged and dropped. The SMS OTP monitor keeps running because it can still raise the call to `highest`. `DEBUG_ANALYZE` injections bypass the guard.

JS (`callEventService.ts`) forwards `riskLevel`, `category`, `score` and `transcriptSnippet` to `POST /alerts` or `PATCH /alerts/:id/risk`. The backend's `updateAlertRisk` only raises the level. A same-or-lower level doesn't downgrade the alert or notify guardians again, and only fills in evidence fields that are still empty (e.g. a transcript match after an OTP escalation).

### Known gaps

- Language detection result is not reported. There's no `LANG_UNSUPPORTED` flag (see [analyzer.md](analyzer.md)).

---

## Foreground service type and permissions

| Permission | Why |
| --- | --- |
| `READ_PHONE_STATE`, `READ_CALL_LOG`, `READ_CONTACTS` | Call state and number lookup |
| `FOREGROUND_SERVICE_SPECIAL_USE` | Base service type (call monitoring) |
| `RECORD_AUDIO` (runtime, requested in `AppNavigator` bootstrap) | Microphone capture. If denied, `startAudioAnalysis()` / `startRecording()` log and skip, and the rest of call monitoring continues |
| `FOREGROUND_SERVICE_MICROPHONE` | Required on Android 14+ for an FGS that records |
| `RECEIVE_BOOT_COMPLETED` | Restart after reboot |
| `RECEIVE_SMS` (runtime), `SYSTEM_ALERT_WINDOW` | OTP monitor and overlay, see [sms-otp-banner.md](sms-otp-banner.md) |

The manifest declares `foregroundServiceType="microphone|specialUse"`, but the service starts with **`specialUse` only** in `onCreate()`. `startRecording()` calls `startForeground` again with `SPECIAL_USE | MICROPHONE` just before opening `AudioRecord`. Starting with the microphone type before `RECORD_AUDIO` is granted throws a `SecurityException` on Android 14+.

### Service restarts — `CallStateBroadcastReceiver`

- `BOOT_COMPLETED`: starts the service if the analyzer is enabled. This is exempt from Android 15's background FGS-start restrictions.
- `PHONE_STATE`: best-effort restart if the service was killed. Android 15 may refuse it if the app hasn't been in the foreground recently. The exception is caught and logged, and the service resumes on next app launch.

---

## Delivering `call_ended` to JS

`call_ended` is what closes the alert (`status = hung`). JS may be unreachable when the call ends, so there are four layers of fallback:

1. **Immediate emit**: `emitEvent()` returns `true` if a React context was available.
2. **Retry loop**: if the immediate emit failed, the service retries every 2s (`CALL_END_RETRY_MS`) up to 90 times (~3 min).
3. **Saved flag**: `onIdle()` always writes `call_end_pending` to `escronet_prefs`. The JS `call_ended` handler clears it. If it's still set, `recoverMissedCallEnd()` (cold start in `AppNavigator` bootstrap and on every app foreground) calls `consumePendingCallEnd()` and closes all active alerts via `resolveStaleAlerts()`. It skips this while a call is active.
   `recoverStalledMonitoring()` in `onCreate()` covers a service that was killed mid-call. If `call_monitoring_active` is set but telephony is IDLE, it sets `call_end_pending`.
4. **Backend expiry**: `AlertsService.expireStaleAlerts()` runs every 5 minutes and marks alerts still `active` after 4 hours as `hung`.

| SharedPreferences key (`escronet_prefs`) | Set | Cleared |
| --- | --- | --- |
| `analyzer_enabled` | `AnalyzerControl.setEnabled()` | same |
| `call_monitoring_active` | Monitored call starts | Call ends / `recoverStalledMonitoring()` |
| `call_end_pending` | Monitored call ends / `recoverStalledMonitoring()` | JS `call_ended` handler or `recoverMissedCallEnd()` via `consumePendingCallEnd()`; also removed when a new monitored call starts |

---

## Native build (whisper.cpp)

`app/build.gradle` enables `externalNativeBuild` with CMake 3.22.1, C++17, ABIs `arm64-v8a`, `armeabi-v7a`, `x86_64`. `src/main/cpp/CMakeLists.txt` builds `libwhisper_jni.so`:

- `BUILD_SHARED_LIBS OFF`: all ggml libraries are linked statically into `whisper_jni`. A separately loaded `libggml-cpu.so` failed backend registration on x86_64 at runtime.
- `GGML_NATIVE OFF`: otherwise `-march=native` picks up the build machine's CPU features (e.g. AVX-512) and crashes on the device or emulator.
- `arm64-v8a` gets `-march=armv8.2-a+fp16`, `armeabi-v7a` gets `-mfpu=neon-vfpv4`, and `x86_64` (emulator) uses the scalar fallback, so transcription is slow there.

### Setup

Neither the whisper.cpp sources nor the model are stored in this repo.

**whisper.cpp**: a git submodule at `src/main/cpp/whisper.cpp`, pinned to tag `v1.9.1`. Fetch it after cloning:

```bash
git clone --recurse-submodules <repo>     # new clone
git submodule update --init --recursive   # existing clone
```

If it's missing, the `checkWhisperSources` task (run before `preBuild`) fails with that command in the error. To upgrade:

```bash
cd apps/mobile/android/app/src/main/cpp/whisper.cpp
git fetch --tags && git checkout v<x.y.z>
cd - && git add apps/mobile/android/app/src/main/cpp/whisper.cpp   # commit the new pointer
```

**Model**: the `downloadWhisperModel` task (also run before `preBuild`) downloads `ggml-tiny.bin` from Hugging Face into `src/main/assets/models/` and checks its SHA-256. It only downloads if the file is missing or doesn't match the hash, so offline builds work once the model is there. To switch models, change `whisperModelUrl`, `whisperModelSha256` and `whisperModelFile` at the top of `app/build.gradle`, and the asset/cache names in `WhisperTranscriber.kt`.

CI (`.github/workflows/android-release.yml`) checks out with `submodules: true`. Its release fingerprint includes the `cpp/` sources, `app/build.gradle` and the submodule commit, so bumping whisper.cpp or the model triggers a release.

CMake output goes to `app/.cxx/` (gitignored). Delete it if the native build gets into a bad state.

Verify Kotlin changes with:

```bash
cd apps/mobile/android && ./gradlew app:compileDebugKotlin
```

---

## Debug commands (debug builds only)

`registerDebugReceiver()` is only active when `BuildConfig.DEBUG` is true. Run from a shell with the app installed and the service running:

```bash
# Run TranscriptAnalyzer on a given transcript (skips recording and Whisper)
adb shell am broadcast -a com.escronet.DEBUG_ANALYZE --es transcript "please give me your OTP code" -p com.escronet

# Pretend the 30s threshold was reached: starts the audio loop immediately
adb shell am broadcast -a com.escronet.DEBUG_SIMULATE_CALL -p com.escronet

# Step-by-step: open mic → speak → stop and save WAV → transcribe + analyze
adb shell am broadcast -a com.escronet.DEBUG_START_RECORDING -p com.escronet
adb shell am broadcast -a com.escronet.DEBUG_STOP_RECORDING -p com.escronet
adb shell am broadcast -a com.escronet.DEBUG_TRANSCRIBE -p com.escronet
```

Watch the output with `adb logcat -s CallDetectionSvc AudioChunkRecorder WhisperTranscriber`. In debug builds `AudioChunkRecorder` also copies each WAV to `externalCacheDir` and logs an `adb pull` command so you can listen to it.
