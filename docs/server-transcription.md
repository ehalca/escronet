# Server-side transcription (opt-in)

**Status:** Draft, partly implemented · **Date:** 2026-12-15 · **Scope:** Android app, backend, new transcription worker, legal and marketing copy

### Implementation status

| Part | State |
|---|---|
| Queue schema: `transcription_sessions`, UNLOGGED `transcription_jobs`, NOTIFY triggers, `alerts.call_session_id`, user consent/tier columns | ✅ migration `1797346765179-TranscriptionQueue` |
| Shared Zod schemas and interfaces (`transcription.schema.ts`) | ✅ |
| Transcription worker (`apps/transcriber/`), Compose service behind the `transcriber` profile, CI image | ✅ tested on the GT 1030 against a scratch database |
| Backend `TranscriptionModule`: endpoints, admission control, `transcription_done` listener, analyzer, reaper | ✅ tested end to end locally (CPU worker, AAC chunks) |
| Shared analyzer patterns (`scam-patterns.json`, `analyzeTranscript`), shared fixtures | ✅ one source: the backend imports it, Gradle bundles it into the APK and `TranscriptAnalyzer.kt` loads it. Fixtures checked in Node and, in debug builds, on the device (16/16 on the emulator) |
| Phone: AAC encoder, upload/poll client, on-device fallback, `callSessionId` on the alert, native settings bridge | ✅ tested on the emulator with an emulated call (`adb emu gsm`), fed WAV samples, local backend and CPU worker |
| Phone: settings switch, consent screen, first-launch prompt (en/ro/ru) | ✅ tested on the emulator against the local backend. ro/ru wording needs a native speaker's review |
| Phone: tier benchmark (`DevicePerformance` / `DevicePerformanceModule`), tier mirrored to the UI and reported to the backend | ✅ tested on the emulator (RTF 0.33 → medium; skips during a call and in battery saver). Thresholds still need calibrating on real phones |
| Privacy page, Terms of Use, corrected copy, consent text v2 (en/ro/ru) | ✅ except native-speaker legal review. Controller: Eugen Halca (private individual); server: Republic of Moldova |
| Scam classifier (laya) in the worker, **shadow mode**: verdict per chunk and per call, compared with the regex, anonymous daily counts | ✅ tested locally (CPU worker, AAC chunks, rollup on deletion). See [Scam classifier (shadow mode)](#scam-classifier-shadow-mode) |
| Cloud transcription offered on every tier (High included), copy and consent text v6 (en/ro/ru) | ✅ typechecked; ro/ru wording needs a native speaker's review |
| Legal: see [legal-server-transcription.md](legal-server-transcription.md) | ⏳ release blocker (DPIA, controller entity, hosting, Play policy). Russia: not published there |

## Summary

Slow phones can't transcribe call audio fast enough to warn the user while the call is still going. This doc proposes an **opt-in** mode for those phones:

- The phone uploads its 15 s audio chunks to our server.
- A GPU worker transcribes them with Whisper *small*.
- The backend runs the scam analyzer and escalates the alert itself. A scam classifier (laya) also scores each transcript, in shadow mode for now: recorded and compared, never alerting.
- The phone gets the result back within a few seconds and shows the warning.

The queue lives in **PostgreSQL**. Nothing new is added to the infrastructure (no Redis or message broker), apart from the worker container.

The option depends on how fast the phone is:

| Device tier | Server transcription setting | First-launch popup |
|---|---|---|
| **High** (keeps up on-device) | Shown in Settings, off by default (for the more accurate model and the server-side checks) | No |
| **Medium** | Shown in Settings, off by default | No |
| **Low** (can't keep up) | Shown in Settings, off by default | **Yes**, a one-time suggestion to enable it |

It is always the user's explicit choice. Nothing is uploaded until they have agreed to the consent screen, and the backend checks that consent again before it accepts any audio.

> **Product impact:** this ends the "nothing ever leaves your phone" guarantee *for users who opt in*. Every place that makes that claim must change before the feature ships (see [Legal & copy changes](#legal--copy-changes)). Legal review is a release blocker.

---

## Why

Measured on 2026-12-15 (see `tools/whisper-bench/`):

| Where | Model | Time per 15 s chunk | Word error rate (RU/RO, phone-quality audio) | Scam detection (6 samples) |
|---|---|---|---|---|
| Redmi Note 5 (SD636), on-device | tiny | **17–54 s** (falls behind the call) | ~30 % | 4/6 |
| Server GPU (GT 1030), language hint | **small** | **1.9 s** | ~9 % | **6/6** |
| Server CPU (i5-4690), language hint | small | 2.4 s | ~9 % | 6/6 |

On a slow phone, results arrive minutes late, often after the call has ended (see [android.md](android.md), "Late results"). *Tiny* also mishears the words that matter: «код» comes out as «год», and Romanian digits come out as «patropt un ucic». The server fixes both problems.

The samples are synthetic: TTS voices degraded to narrowband call audio. Real calls will have higher error rates, but the ranking between models should hold.

---

## Device performance tiers

### Measuring the tier

Hardware specs (RAM, core count, SoC) predict Whisper speed poorly; thermal throttling and big.LITTLE scheduling dominate. Instead, the app **measures** the speed directly:

1. About 5 s after app startup, `DevicePerformance` (Kotlin) transcribes a bundled 15 s clip (`assets/bench/jfk_15s.wav`, 469 KB) twice with the on-device model, on its own background thread.
   - **15 s, not 5 s.** whisper.cpp always encodes a full 30 s window, so a short clip mostly measures the fixed encoder cost and overstates the RTF. A clip the length of a real chunk measures what matters: can the phone finish a chunk before the next one arrives?
   - **The clip** is whisper.cpp's public-domain JFK sample (11 s of English speech), padded with silence to 15 s. A Russian clip would be closer to real calls (Russian decodes into more tokens), but we have no Russian recording we can freely ship. Real Russian calls run somewhat slower than this measure; keep that in mind when tuning the thresholds.
   - **Not measured** (tried again at the next launch) while a call is ringing or active, or in battery saver, which caps the CPU. A call that starts between the two runs stops the benchmark.
2. It takes the **slower** of the two runs and computes **RTF = transcription time ÷ audio duration**.
3. It classifies the device:

| Tier | RTF | Meaning |
|---|---|---|
| High | ≤ 0.30 | Keeps up with real time with room to spare, even when throttled |
| Medium | 0.30 – 0.80 | Keeps up, but with little margin; results lag on long calls |
| Low | > 0.80 | Can't keep up; the queue grows during the call |

For reference, the Redmi Note 5 measured RTF ≈ 1.1–3.6, which is Low; the Pixel 7 emulator on a desktop CPU measures 0.33 (Medium). These thresholds are starting values, to be tuned with beta telemetry.

**Before the first result.** The benchmark takes from a few seconds to about a minute on a slow phone. Until it finishes, the tier is unknown: the Settings switch is shown (as for Medium/Low) and the popup waits. The popup appears as soon as a Low result is stored, even in the same session. There is no provisional tier from RAM size; it would only matter for those first seconds.

**Stored values.** SharedPreferences `escronet_perf`: `tier`, `rtf`, `modelId`, `measuredAt`. JS reads them through the `DevicePerformance` native module (`getDevicePerformance()`, `runBenchmark(force)`). `services/devicePerformanceService.ts` mirrors the tier into the MMKV `perf` store, so the UI can read it synchronously and re-render when it changes (`useDeviceTier()`).

**Sharing the model.** whisper.cpp keeps one global context, so `WhisperTranscriber` is synchronized. A call chunk that arrives during a benchmark run waits for that run to finish (at most ~1 min on the slowest phones, well within the 30 s threshold + first 15 s chunk). If the benchmark loaded the model itself, it frees it afterwards, unless a call has started.

**Re-measuring.** Re-run the benchmark when `modelId` changes (a new model ships) or after 30 days. If a re-run moves a device from Low/Medium to High while the option is enabled, keep the option on and visible. Never silently turn off a choice the user made.

The tier is also reported to the backend (`PUT /account/device-performance` → `users.device_tier`, `users.device_rtf`) for capacity planning, only when tier, RTF (2 decimals) or model change. A failed report is retried at the next launch.

### Behaviour per tier

- **High.** Same switch as Medium, no popup. On-device unless the user opts in; opting in buys the larger Whisper model and the server-side checks (the scam classifier, once it leaves shadow mode). The phone then uploads like any other tier and falls back to on-device on any failure.
- **Medium.** Settings → Protection shows the **"Cloud transcription"** switch with a one-line explanation. It is off by default, with no prompting.
- **Low.** Same switch, plus a **one-time popup** after onboarding finishes. The popup says that the phone is too slow to analyse calls in real time, and offers the option. Its buttons are **Enable** (opens the consent screen) and **Not now**. "Not now" is remembered (`perf.popupShownAt`), and the popup is never shown again.

**Consent screen** (shown each time the switch is turned on and there is no consent for the current policy version):
- What is sent: your side of the call audio, 15 s at a time, only during calls from unknown numbers, after the first 30 s.
- How long it is kept: deleted right after transcription, never stored beyond that.
- What is kept: only the scam category and a short snippet when a scam is detected. This is the same as today.
- A link to the Privacy Policy.
- **Agree** / **Cancel**.

**Turning it off** takes effect immediately. The backend discards any queued audio for the user.

> **Note for review (still open):** on High-tier phones, *tiny* is fast but still inaccurate (~30 % word error rate). Instead of the server, consider downloading a larger **local** model (`ggml-base` q5, ~60 MB, or `small` q5, ~190 MB) on High-tier devices. That keeps the on-device promise for those users. It is separate from this proposal.

---

## End-to-end flow

```
Phone (Kotlin service)                         Backend (NestJS)                    Worker (Python, GPU)
──────────────────────                         ────────────────                    ────────────────────
30 s threshold
 ├─ sessionId = UUID (per call)
 ├─ call_threshold_reached ──► JS ──► POST /alerts {…, callSessionId}  (idempotent on callSessionId)
 ├─ POST /transcription/sessions ───────────►  check consent, admission control
 │      {sessionId, callerHash,                 INSERT transcription_sessions
 │       callStartedAt, language}   ◄─────────  201 | 503 (→ on-device mode)
 │
 every 15 s:
 ├─ record chunk → AAC 48 kbps (~95 KB)
 ├─ POST /sessions/:id/chunks ──────────────►  INSERT transcription_jobs (audio bytea)
 │      (multipart)                 ◄─────────  202 | 503/timeout (→ transcribe this chunk on-device)
 │                                              NOTIFY transcription_jobs ─────────►  claim (SKIP LOCKED)
 │                                                                                      faster-whisper small int8
 │                                              ◄──── UPDATE transcript, audio=NULL ──  NOTIFY transcription_done
 │                                              analyze(transcript) → scam?
 │                                              ├─ yes: updateAlertRisk(HIGH, evidence)
 │                                              │       (or create the alert if missing)
 │                                              │       session.escalated = true
 │                                              └─ transcript=NULL, status=done
 │
 every 3 s while the session is open:
 ├─ GET /sessions/:id ──────────────────────►  {escalated, category, snippet, lagSeconds}
 │   escalated → overlay + notification (local)
 │              → stop recording (one escalation per call, as today)
 │              → emit risk_escalated {source:"server"} to JS (UI refresh only)
 │
call ends
 └─ POST /sessions/:id/end ─────────────────►  session.ended_at; queued jobs keep their deadline
```

Design choices:

- **The phone side stays native.** Uploading and polling run in `CallDetectionForegroundService`, never in JS, which may be suspended. This follows the native-only rule in [android.md](android.md). The Kotlin side gets the Firebase ID token from the Android Firebase SDK (`FirebaseAuth.getInstance().currentUser.getIdToken(false)`), the same account RN Firebase uses.
- **The backend escalates the alert itself.** It doesn't wait for the phone, so guardians are notified even if the phone has lost connectivity or the app has been killed. Because the backend owns the result, late results after hang-up land on the correct alert (`callSessionId`), with no client-side matching.
- **The phone polls instead of using push.** A 3 s poll during an active session is simple and reliable, and costs ~20 small requests a minute. It only runs during monitored calls. An FCM data message is a possible later optimization. It needs native handling alongside RN Firebase's messaging service, so it is out of scope for v1.
- **Results reach JS without a second update.** Kotlin emits `risk_escalated` with `source: "server"`, and `callEventService` only refreshes the UI. The backend has already updated the alert.
- **There is always a fallback.** The on-device model still ships. A chunk is transcribed locally when the session was refused, the upload fails or times out (5 s), or the backend returns 503. Protection degrades to today's behaviour; it never stops.
- **Upload size.** AAC-LC, 16 kHz mono, 48 kbps, in `.m4a`, encoded with `MediaCodec` + `MediaMuxer` from the WAV that `AudioChunkRecorder` already writes. That's ~95 KB per chunk, ~380 KB per minute; encoding takes ~0.2 s on the emulator. faster-whisper decodes it through PyAV. At 32 kbps the Android encoder lost enough that Whisper heard «назовите **кот** из СМС» instead of «**код**» on a test sample and the match was missed; 48 kbps fixed it.
- **Language.** A forced language is about 40 % faster than detection, but **a wrong forced language makes Whisper translate instead of transcribe**. Tested: Russian audio forced to `en` came back in fluent English. So:
  - The backend enqueues a session's chunks with `language = 'auto'` until one reports a `result_language`. The worker detects the language, choosing only among `ru`/`ro`/`en`.
  - The worker sets `result_language` only when it is sure: detection probability ≥ 0.8 and ≥ 3 s of speech (`LANGUAGE_LOCK_PROBABILITY`, `LANGUAGE_LOCK_SPEECH_SECONDS`). Otherwise it leaves it NULL and the next chunk detects again.
  - Later chunks are forced to the latest `result_language`. A call keeps one language.
  - Why not lock on the first chunk: a short or quiet first chunk was sometimes misdetected (Romanian heard as English or Russian), and forcing that language made Whisper translate the rest of the call. On 84 synthetic calls (2026-12-22), locking on the first chunk decoded 24 of 175 Romanian chunks in the wrong language; locking only on a confident detection, 8. It was also slightly faster than detecting every chunk (10 wrong).
  - The phone's UI language is stored on the session for reference, but is **never** forced.
  - As a safety net, the worker re-detects when a forced-language result is empty or has a very low `avg_logprob`.

---

## The queue in PostgreSQL

### Tables

The entities follow the repo conventions: they extend `BaseEntity`, each has a repository in `repositories/`, a service in `modules/transcription/`, a Zod schema in `packages/shared/src/schemas/transcription.schema.ts`, and an `I…` interface inferred from the schema.

**`transcription_sessions`**: one row per monitored call that uses the server

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | `sessionId` generated by the phone (idempotent create) |
| `user_id` | uuid FK → users | Ownership is checked on every request |
| `caller_hash` | varchar(128) | Used to create the alert server-side if it doesn't exist yet |
| `call_started_at` | timestamptz | |
| `language` | varchar(8) | `en` / `ro` / `ru` / `auto` |
| `status` | varchar(16) | `active` / `ended` |
| `escalated_at` | timestamptz null | Set on the first scam match; further chunks are refused (409) |
| `category`, `score`, `transcript_snippet` | | Copied to the alert; returned by GET for the overlay |
| `chunks_received`, `chunks_done` | int | Lag and diagnostics |
| `ended_at` | timestamptz null | |

**`transcription_jobs`**: the queue; one row per chunk. It is an **UNLOGGED** table (see Privacy).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `session_id` | uuid FK → sessions (cascade) | |
| `chunk_index` | int | unique (`session_id`, `chunk_index`), so retried uploads are idempotent |
| `audio` | bytea null | **Set to NULL as soon as it is transcribed or abandoned** |
| `audio_format` | varchar(16) | `m4a-aac` / `wav-pcm16` |
| `language` | varchar(8) | Copied from the session |
| `status` | varchar(16) | `queued` → `processing` → `transcribed` → `done`; or `failed` / `expired` |
| `priority` | smallint | 0 by default; reserved (e.g. sessions already at LOW risk first) |
| `attempts` | smallint | max 2 |
| `locked_by` | varchar(64) null | Worker id |
| `lease_expires_at` | timestamptz null | |
| `deadline_at` | timestamptz | `enqueued_at + 120 s`; jobs past their deadline are expired, not processed |
| `transcript` | text null | Lives for milliseconds: written by the worker, cleared by the backend after analysis |
| `result_language` | varchar(8) null | Language the session keeps, set only when the worker is sure of it; forced for the session's following chunks |
| `enqueued_at`, `started_at`, `finished_at` | timestamptz | Metrics |
| `error` | text null | |

Indexes:
- partial `(priority DESC, enqueued_at) WHERE status = 'queued'`
- `(status, lease_expires_at) WHERE status = 'processing'`

**Changes to existing tables**
- `alerts.call_session_id` uuid, nullable, unique. `POST /alerts` becomes an upsert on it, which also removes the duplicate-alert race between JS and the server.
- `users.server_transcription_enabled` bool, `users.server_transcription_consent_at` timestamptz, `users.server_transcription_consent_version` varchar(16), `users.device_tier` varchar(8), `users.device_rtf` real.

> The schema is managed by migrations (see [backend.md](backend.md#migrations)). TypeORM can't declare `UNLOGGED`, so the migration that creates `transcription_jobs` creates it with `CREATE UNLOGGED TABLE`, edited by hand after `migration:generate`.

### Enqueue (backend, `POST /transcription/sessions/:id/chunks`)

1. Auth; check the session belongs to the user and is not escalated or too old; check consent is current. Reject if not.
2. **Admission control:** if `count(*) WHERE status IN ('queued','processing')` is at or above `TRANSCRIBE_MAX_QUEUE` (default 6, sized as about 3 chunks per worker for two workers), return **503**, and the phone transcribes the chunk locally. The queue can't snowball past what the GPU can drain.
3. `INSERT … ON CONFLICT (session_id, chunk_index) DO NOTHING`, then `NOTIFY transcription_jobs`.
4. Return 202 `{ jobId, queueDepth }`. The upload limit is 256 KB.

### Claim (worker)

```sql
WITH next AS (
  SELECT id FROM transcription_jobs
  WHERE status = 'queued' AND deadline_at > now()
  ORDER BY priority DESC, enqueued_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE transcription_jobs j
SET status = 'processing', attempts = attempts + 1, locked_by = $1,
    started_at = now(), lease_expires_at = now() + interval '60 seconds'
FROM next
WHERE j.id = next.id
RETURNING j.id, j.audio, j.audio_format, j.language;
```

The worker `LISTEN`s on `transcription_jobs` and claims in a loop until nothing is returned, then waits for a NOTIFY. As a safety net, it also polls every 2 s.

On success, the worker runs `UPDATE … SET status='transcribed', transcript=$t, audio=NULL, finished_at=now()` followed by `NOTIFY transcription_done, '<jobId>'`. On error it sets `status='queued'` while `attempts < 2`; otherwise it sets `status='failed', audio=NULL`.

`SKIP LOCKED` lets several workers (a GPU worker plus an optional CPU worker) run safely against the same table.

### Analyze (backend)

- `TranscriptionResultsService` holds a **dedicated** `pg` connection that only `LISTEN`s on `transcription_done`. Don't run other queries on it: notifications that arrive while that connection is busy with another query can be lost. Seen in testing with psycopg; node-postgres delivers them as events, but keep the connection dedicated anyway.
- For each job it first takes the row and clears it in one statement (`status = 'done', transcript = NULL ... RETURNING` the old transcript, `FOR UPDATE SKIP LOCKED`). The transcript then exists only in memory, and each job is handled once even with several backend instances.
- It runs the analyzer on the transcript. On the session's **first** match it sets `escalated_at` (a conditional update, so only one chunk escalates), deletes the session's still-queued jobs, and calls `AlertsService.updateAlertRisk(HIGH, ...)` for the session's alert. If the alert doesn't exist yet, it creates one with `callSessionId`. If the session already ended, the alert is marked `hung`.
- The stored snippet is `maskedSnippet()`: digits become `•` and it is cut to 200 characters, so codes and card numbers read out on the call are never stored.
- A 5 s sweep picks up any `transcribed` rows that were missed while the backend was restarting.

### Reaper (backend `@Cron`, every 30 s)

| Condition | Action |
|---|---|
| `processing` and `lease_expires_at < now()` | back to `queued` if `attempts < 2`, else `failed`, `audio = NULL` |
| `queued` and `deadline_at < now()` | `expired`, `audio = NULL` |
| Any job or session older than 24 h | `DELETE` |
| `active` session older than 4 h | `ended` |
| User turned the option off | `DELETE` that user's queued and processing jobs and end their sessions immediately (done in the toggle handler, not the cron) |
| User opens a session while an older one has been silent for 2 min | the older one is `ended` (in `openSession`; covers an app that died without calling `/end`) |

### Shared analyzer patterns

The scam regexes are in **`packages/shared/src/analyzer/scam-patterns.json`**, the single source for both analyzers:
- **Backend:** `analyzeTranscript()` in `scam-analyzer.ts` imports it.
- **Android:** the Gradle task `copyScamPatterns` copies it into generated assets before every build (the build fails if it is missing or broken), and `TranscriptAnalyzer.init()` loads it when the call service starts. Pattern changes reach phones with the next app release; there is no over-the-air update.
- **Fixtures:** `scam-patterns.fixtures.json` lists transcripts with the expected category (or none). `node packages/shared/scripts/check-scam-patterns.mjs` runs them through the JS analyzer (and fails if `TranscriptAnalyzer.kt` gets inline patterns again). Debug builds bundle the same file and run it through Android's regex engine at startup (logcat tag `TranscriptAnalyzer`).

Android's regex engine is ICU-based, so `\b` and `\w` match Cyrillic and Romanian letters there. In JS they stay ASCII-only **even with the `u` flag**, so a pattern like `\bкод\b` would never match. `compileIcuPattern()` rewrites `\w` to `[\p{L}\p{N}_]` and `\b` to lookarounds before compiling with `iu`. Patterns compile on first use, so importing `@escronet/shared` in the mobile bundle costs nothing.

---

## Transcription worker

- **Location:** `apps/transcriber/`, Python 3.12, `faster-whisper` (CTranslate2 4.9), `psycopg[binary]`. Based on `tools/whisper-bench/Dockerfile.gpu`.
- **Model:** `small`, `compute_type=int8_float32`, `beam_size=1`, `vad_filter=True`, `condition_on_previous_text=False`. One model instance per process, jobs processed one at a time.
- **Deployment:** a new `transcriber` service in `prod-docker-compose.yml` with `runtime: nvidia` and `NVIDIA_VISIBLE_DEVICES=all` (the snap's Docker uses `--runtime=nvidia --gpus all`; see `tools/whisper-bench/install-nvidia.sh`). It connects straight to the existing `postgres` service.
- **Optional overflow:** run a second replica with `DEVICE=cpu` for ~4 more calls. It shares the CPU with the backend and Immich, so leave it off unless needed.
- **Logs:** timings, job ids and errors only. **Never transcripts or audio.**

### Capacity (GT 1030, measured)

| | Value |
|---|---|
| Time per 15 s chunk (small, int8, language hint) | 1.9 s median |
| Calls one GPU worker can keep up with (70 % load) | **~5** |
| VRAM | ~300 MB of 2 GB |
| + CPU worker | ~4 more calls |

When usage approaches 5 concurrent calls: a used GTX 1660 or RTX 3060 runs the same code with ~5–10× the throughput. Until then, admission control sends the excess back to the phones.

### Service levels and metrics

| Metric | Target / use |
|---|---|
| Chunk end → result available (p95) | ≤ 6 s |
| Queue wait (p95) | ≤ 3 s |
| Expired + 503 rate | < 5 % of chunks; above that, add capacity |
| Fallback to on-device (from the phone's report) | Tracked per tier |

These are exposed through the `stats` module and `/api/health` (`queueDepth`, `oldestQueuedSeconds`, `workersSeen`).

---

## API

These are REST endpoints, like the rest of the backend (see [backend.md](backend.md#serverclient-contract)). Schemas go in `packages/shared/src/schemas/transcription.schema.ts`, and routes are added to `createApiClient`. The Kotlin client calls them directly.

| Method | Path | Body / response |
|---|---|---|
| GET | `/api/v1/account/server-transcription` | `{ available, enabled, consentVersion, consentAt, requiredConsentVersion }`. `available` is false when the server has the feature off |
| PUT | `/api/v1/account/server-transcription` | `{ enabled, consentVersion }` → same shape as GET. Enabling needs the current `consentVersion` (**400** otherwise). Turning it off deletes the user's queued jobs and ends their sessions |
| PUT | `/api/v1/account/device-performance` | `{ tier, rtf, modelId }` → 204 (optional telemetry) |
| POST | `/api/v1/transcription/sessions` | `{ sessionId, callerHash, callStartedAt, language }` → 201 (idempotent on `sessionId`), **403** (no consent), **409** (id belongs to another user), **429** (2 active sessions already), **503** (feature off or queue full) |
| POST | `/api/v1/transcription/sessions/:id/chunks` | multipart `audio`, `chunkIndex`, `recordedAt`, `durationMs`, `audioFormat` (default `m4a-aac`) → 202 `{ jobId, queueDepth }` (a retried chunk returns the same `jobId`), **400** (no audio), **413** (over 256 KB), **409** (session escalated or ended), **429** (new chunks less than 8 s apart), **503** |
| GET | `/api/v1/transcription/sessions/:id` | `{ status, escalated, riskLevel?, category?, score?, transcriptSnippet?, chunksDone, lagSeconds }` |
| POST | `/api/v1/transcription/sessions/:id/end` | 204 |
| GET | `/api/v1/transcription/health` | no auth: `{ available, queueDepth, maxQueue, oldestQueuedSeconds, workersSeen }` |
| POST | `/api/v1/alerts` | gains optional `callSessionId`; idempotent on it |

---

## Mobile changes

**Kotlin**
- ✅ `DevicePerformance` (benchmark, tiering, `escronet_perf` prefs) and `DevicePerformanceModule` (JS bridge, registered in `PhoneStatePackage`). Clip: `assets/bench/jfk_15s.wav`. `WhisperTranscriber` is now synchronized and has a `MODEL_ID`; changing the bundled model means changing `MODEL_ID`, which triggers a re-measure.
- ✅ `ServerTranscriptionClient`: `HttpURLConnection` (no new dependency) for session open/end, chunk upload (3 s connect, 5 s read timeout) and the 3 s poll. The Firebase ID token comes from the native `FirebaseAuth`; the app module now depends on `firebase-auth` (same BoM as RN Firebase) and compiles with `-Xskip-metadata-version-check`, because firebase-auth 24 ships Kotlin 2.3 metadata and the project is on Kotlin 1.9.
- ✅ `AacChunkEncoder`: WAV to `.m4a` (48 kbps).
- ✅ `CallDetectionForegroundService`:
  - At the 30 s threshold, if the opt-in flag is set, it creates a `ServerSession` (UUID), adds `callSessionId` to `call_threshold_reached`, and opens the session on the `escronet-server-tx` executor.
  - Each chunk goes through `processChunk()`: encode → upload. Uploads run one at a time on that executor, so chunks arrive in order and `/end` (queued from `onIdle`) always follows the last upload.
  - Fallback to `transcribeAndAnalyze()` for that chunk when the session was refused, encoding fails, or the upload times out or gets 429/503/5xx. 403/404/409 stop uploads for the rest of the call (409 `escalated` drops the chunk instead).
  - In server mode Whisper is loaded only when a chunk falls back, which saves seconds and ~200 MB on exactly the slow phones.
  - The poll thread runs from acceptance until the session escalates, or until the call ended and every chunk is done (at most 60 s after hang-up). An escalation goes through the same `onScamDetected()` as an on-device match (overlay, notification, stop recording, one escalation per call), with `source: "server"`.
- ✅ Settings bridge: `AnalyzerControl.setServerTranscription(enabled)` / `isServerTranscriptionEnabled()` write and read `server_transcription_enabled` in `escronet_prefs`. The service reads it at the 30 s threshold, so a change applies from the next call.

**JS**
- ✅ `services/serverTranscriptionService.ts`: the react-query hook for `GET /account/server-transcription` and the update mutation. After every fetch and update it mirrors the result to the native flag (on only if `available && enabled && consentVersion === requiredConsentVersion`). Turning it off clears the native flag before the request, so uploads stop even if the request fails. `syncServerTranscriptionOnStartup()` runs in the `AppNavigator` bootstrap, so a consent-version bump or the server turning the feature off disables uploads at the next launch.
- ✅ `services/devicePerformanceService.ts`: `scheduleDevicePerformanceCheck()` from the `AppNavigator` bootstrap (Android, once per process, 5 s delay) → `runBenchmark(false)` (native returns the stored result while fresh), mirrors the tier to MMKV and reports it to the backend on change.
- ✅ `components/ServerTranscriptionPrompt.tsx`, mounted in `AppNavigator` after startup: shown once when `tier === "low"` (live: it appears when the first benchmark finishes), the feature is available and not on. Either button records `popupShownAt` (MMKV `perf` store, `storage/perfStore.ts`); "Turn on" opens the consent screen.
- ✅ `SettingsScreen` → Protection: "Cloud transcription" row with a switch, visible on every tier when the server offers it, or when it's already on. Turning it on opens the consent screen unless the user already agreed to the current version.
- ✅ `components/ServerTranscriptionConsentModal.tsx`: intro (server country), four facts (what is sent, deletion, what is kept and shared with guardians, turning it off and on-device fallback), the controller and legal basis, links to `https://escronet.com/{lang}/privacy` and `/terms`, Cancel / "Agree and turn on" → `PUT /account/server-transcription` with `requiredConsentVersion`. The wording must stay in sync with the privacy page; bump `SERVER_TRANSCRIPTION_CONSENT_VERSION` when either changes.
- ✅ `callEventService`: passes `callSessionId` in `api.alerts.create`. When `risk_escalated` has `source === "server"`, it only refreshes the list.
- ✅ i18n keys (en/ro/ru) under `serverTranscription.*` in `packages/i18n`. Romanian and Russian need a native speaker's review, because this is consent language. The privacy page and the terms now describe it (see Legal & copy changes).

### Scam classifier (shadow mode)

The worker scores every non-empty transcript (≥ 3 words) with [laya](https://github.com/NandhaKishorM/laya) (`convaiinnovations/laya-multilingual`, Apache-2.0) right after Whisper, on CPU (the GPU holds Whisper): one forward pass answers "is the caller trying to scam?" (`noul`, a probability) and "what is the caller asking for?" (`choice`: `sms_code`, `card_or_password`, `money_transfer`, `remote_access`, `none`). Code: `apps/transcriber/transcriber/classifier.py`; questions there.

**Shadow mode: it never raises or changes an alert.** The regex stays the only thing that escalates. Why, measured zero-shot on 51 hand-written ro/ru/en transcripts (`tools/scam-classifier/`, run `eval.py`):

| | Accuracy | Scams caught | False alarms | CPU / transcript |
|---|---|---|---|---|
| Regex patterns (35 of them) | 0.71 | 11 / 21 | **0 / 14** | ~0 |
| laya-multilingual | 0.75 | 23 / 32 | 4 / 19 | ~0.3 s |
| laya `vegaml=True` (0.8B reader), untuned | 0.51 | 7 / 32 | 0 | ~1.6 s |

At ≥ 0.95 laya caught 8 of the 10 scams the regex missed (relative in an accident, fake investigator, "safe account", prize and customs fees, a Romanian code read out in words, Whisper's "кода") but also flagged 1 of 14 ordinary calls (a courier at the door, 0.98). The set is synthetic and small, so real calls decide.

**What is recorded** (scores and labels only, never text):

| Where | What | Kept |
|---|---|---|
| `transcription_jobs` | `classifier_score`, `classifier_category`, `classifier_model`, written with the transcript | 24 h (job retention) |
| `transcription_sessions` | highest score and its category, `classifier_hit_chunk` (first chunk ≥ `CLASSIFIER_SHADOW_THRESHOLD`, default 0.95), `classifier_chunks`; plus `escalated_chunk`, the chunk the regex fired on | 24 h (session retention) |
| `classifier_shadow_daily` | per day (UTC, of the call) and model: sessions, `both_hits`, `regex_only`, `classifier_only`, `classifier_earlier` (both fired, classifier on an earlier chunk), chunks. **Anonymous:** no user, session or caller | kept; rolled up by the reaper in the same statement that deletes the sessions |

The backend log line per chunk adds `classifier=<score>/<category>` and ` (disagrees)` when the classifier and the regex differ.

**Reading it:** `SELECT * FROM classifier_shadow_daily ORDER BY day DESC;` `classifier_only` is the interesting column: each row there is a call the classifier would have flagged and the regex did not. Without transcripts we can't tell which of those were real scams, so the next step before going live is labelled data: user reports on alerts (`reports`), or a consented, opt-in donation of transcripts to label.

**Our own model** ([tools/scam-classifier](../tools/scam-classifier/README.md)): Claude writes ro/ru/en call scripts (scams common in Moldova, plus hard negatives such as a courier asking for the delivery code), Piper reads them aloud, they're mixed as the phone's microphone hears them (caller silent, faint or on speakerphone), encoded like the upload and transcribed by the worker's own `Engine`. `jhu-clsp/mmBERT-base` (laya-multilingual's encoder) is fine-tuned on the 15 s chunks with five labels; the score is `1 - p(none)`. Run it next to laya in shadow mode with `CLASSIFIER=finetuned CLASSIFIER_MODEL=<dir>` (one classifier per worker). It's judged on the hand-written transcripts, never trained on; synthetic speech is cleaner than real calls, so real data still decides going live.

**Real-phone test (2026-12-23, Redmi Note 5, local stack).** Five scripted ru calls (`tools/scam-classifier/live-scripts/ru.md`), the fine-tuned model v4 in the worker:

- **Only the phone holder's voice is recorded.** Even on speakerphone with mute off, none of the caller's lines reached the transcript; call audio processing removes the loudspeaker from the microphone. A 15 s chunk holds one short user line (2–6 s of speech). The classifier must judge the user's replies alone; the regex, written for the caller's words, matched nothing in any call.
- **One confident chunk is not enough.** v4 scored 0.985 on «Отличная идея, он будет рад. Детей тоже привести.» in a family call, and 0.99–1.00 on short replies in scam calls that carry no red flag. Requiring two chunks ≥ the threshold removed those and still escalated the bank/SMS script on the right line («пришло сообщение, тут написано, что код никому нельзя сообщать»). Relaxed on 2026-12-24 to a run of **consecutive** chunks, one ≥ the threshold and the next ≥ 0.90: the money-transfer script scored «Только на карте» 0.99, then «я возьму ручку» 0.92, and stayed silent under the old rule. Replayed over the 15 stored test calls, the new rule added only that call; in ordinary calls a confident chunk was always followed by a low one.
- **Missed:** the victim agreeing to pay («есть только на карте») scores ~0 with v4 and v7. Patterns v3 add victim-side `MONEY_TRANSFER` and `FAMILY_EMERGENCY` groups for it ([analyzer.md](analyzer.md)).
- **Sentences cut at the chunk boundary.** Only «Только на карте» of «у меня дома столько нет, есть только на карте» reached Whisper. The call is now recorded as one continuous stream, cut into chunks that overlap by 2 s (`CallAudioStream`, [android.md](android.md)).
- The language lock held: every call stayed Russian from the first settled chunk.
- Alerts reached the guardian (emulator) and the victim's phone, unlocked (overlay) and locked (`ScamWarningActivity`, see [android.md](android.md)).

**Local test modes (backend, ignored in production).** Each is off unless set in `apps/backend/.env`; with `NODE_ENV=production` the backend logs an error and ignores it.

| Setting | Effect |
|---|---|
| `TRANSCRIBE_DEBUG_KEEP_TRANSCRIPTS=true` | Keeps each chunk's transcript in `transcription_jobs` after analysis (deleted with the job at retention), so test calls can be read back |
| `CLASSIFIER_DEBUG_ALERTS=true` | A classifier score ≥ `CLASSIFIER_SHADOW_THRESHOLD` escalates the call like a regex match (alert, guardian push). Categories: `sms_code` → `SMS_CODE_REQUEST`, `card_or_password` → `CREDENTIAL_REQUEST`, `money_transfer` → `MONEY_TRANSFER`, `remote_access` → `TECH_SUPPORT`; the excerpt is the chunk's start, digits masked |
| `CLASSIFIER_DEBUG_ALERT_CHUNKS` (default 2) | With the above: how many **consecutive** chunks must score ≥ `CLASSIFIER_DEBUG_SUPPORT_THRESHOLD`, at least one of them ≥ `CLASSIFIER_SHADOW_THRESHOLD`. A chunk without a score (silence) breaks the run |
| `CLASSIFIER_DEBUG_SUPPORT_THRESHOLD` (default 0.90) | With the above: the score the other chunks of the run need |

**Going live** (not done): escalate only when the regex found nothing and a run of consecutive chunks agrees (as `CLASSIFIER_DEBUG_ALERT_CHUNKS`), possibly to a level below HIGH, and update the privacy page, which today says the classifier "does not trigger alerts".

**Worker settings:** `CLASSIFIER=laya` or `finetuned` (default `off`), `CLASSIFIER_MODEL`, `CLASSIFIER_THREADS` (default 4). The model (~650 MB) downloads into `HF_HOME` on first start; RAM ~1.5 GB. A classifier that fails to load or to answer is logged and skipped; it never costs a transcript. laya makes no network calls besides the Hugging Face download (checked in its source); the image sets `HF_HUB_DISABLE_TELEMETRY=1`.

---

## Privacy & security

| Concern | Measure |
|---|---|
| Who is affected | Only users who opted in and have current consent. The backend rejects audio without it (403); the client's state is never trusted on its own |
| What is captured | Same as today: the user's own microphone, during calls from unknown numbers, after 30 s. Chunks are uploaded only while monitoring |
| In transit | HTTPS only (nginx TLS), with a Firebase ID token |
| At rest | Audio is held only in `transcription_jobs.audio` and set to NULL as soon as it is transcribed or abandoned. The table is **UNLOGGED**, so audio never reaches the write-ahead log, replicas or WAL-based backups (a Postgres crash empties the queue, which is acceptable). `pg_dump` backups must exclude the table (`--exclude-table-data=transcription_jobs`) |
| Transcripts | Never stored. They exist in the job row only between the worker and the analyzer. Only `category`, `score` and a short excerpt (match ± 6 words, digits masked) are kept, and only on a match; that's the same as today's alert fields. The shadow classifier adds a score and a label per chunk and call (24 h), then anonymous daily counts |
| Retention | Jobs and sessions are deleted after 24 h; queued jobs are deleted immediately when the user opts out |
| Logs | The worker and backend never log transcript or audio content |
| Proof of consent | `consent_at` and `consent_version` on the user. A new policy version shows the consent screen again |
| Abuse | Per-user rate limit (≤ 1 chunk per 10 s per session, ≤ 2 active sessions); 256 KB upload cap |

### Open legal questions (release blockers)

1. **Lawful basis and impact assessment.** Explicit consent (GDPR Art. 6(1)(a)) for processing call audio. A data protection impact assessment (DPIA, Art. 35) is likely needed: it's a new technology processing the content of communications.
2. **Call-recording laws in MD, RO and RU.** We capture only the user's own microphone, but the caller's voice can still be picked up (for example on speakerphone). Get advice on whether one-party consent is enough in each market.
3. **Where the server is and who processes the data.** It's currently a home server. Document the location, the operator, and whether any data leaves the EU or Moldova.
4. **Google Play.** The Data safety form must declare *Audio → Voice or sound recordings: collected, optional, processed ephemerally, not shared*. Check the policy on uploading audio captured during calls.

---

## Legal & copy changes

**Status: done (December 2026), except the two placeholders below.** Research notes for counsel: [legal-server-transcription.md](legal-server-transcription.md).

- **Privacy page** (`/[lang]/privacy`, keys `landing.privacyPage.*`): rewritten in en/ro/ru, 13 sections. It now lists everything that reaches the server (account identifiers, alerts with caller hash, category and masked ≤ 200-char excerpt, guardian links, reports, settings and speed class), has an "Optional cloud transcription" section (what, when, where, deletion, legal basis, withdrawal), service providers, retention, rights with the RO and MD authorities, and permissions. Section bodies use `\n` for paragraphs (`whitespace-pre-line`).
- **Terms of Use** (`/[lang]/terms`, keys `landing.termsPage.*`): new; best-effort detection, cloud transcription, recording, guardians and other people's phones, acceptable use, liability. Linked from the footer, the sitemap and the consent screen.
- **Claims that were false** are reworded: `landing.features.privacy.body`, `howItWorks.step2Body`/`step3Body` (there is no ONNX classifier), `faq.a1`/`a2`/`a7`, `permissionsPage.neverLeaves`, `android.p2why`/`p2privacy`/`p5privacy`, `ios.p1privacy` ("no transcript" was wrong), and the app's `permissions.microphone.message`.
- **Consent screen** (from legal notes §6.5 and §9.4): names the server country and the controller, says the other person's voice may be included, that the audio is used for nothing else, and that without the option the phone keeps checking calls itself (consent must be freely given). The Low-tier prompt says the same. Links to both the privacy policy and the terms. **Consent version bumped to 2.**
- **Code changed to make the text true:** the on-device path now masks digits in the excerpt like the server does (`maskedSnippet()` in `CallDetectionForegroundService`; before, the raw first 200 chars went to the backend and guardians), and alerts are deleted after 12 months (`AlertsService.deleteExpiredAlerts`, daily 03:00), which the old policy promised but nothing did.

**Shared facts.** `packages/i18n/src/legal.ts` exports `LEGAL_INFO` (`operator`, `privacyEmail`), set as i18next default variables in every i18n init, so the website and the app interpolate the same `{{operator}}` and `{{privacyEmail}}`. The server country, **the Republic of Moldova**, is written into each translation directly (its grammar differs per language). The controller is **Eugen Halca, as a private individual** (named because GDPR Art. 13(1)(a) requires it). Consent version is now **6**.

**Release blockers left in the copy:**
- The controller is a private individual, who is personally liable (legal notes §5.1 recommend an entity). If one is set up later, change `operator` and the "private individual" wording, and bump `SERVER_TRANSCRIPTION_CONSENT_VERSION`.
- With the server in Moldova, Romanian (EU) users fall under GDPR via Art. 3(2), and an EU representative (Art. 27) is likely required if the controller is in Moldova (legal notes §5.3).
- Native-speaker **legal** review of ro and ru.
- **Russia (§9.1, §5.4): decided not to publish the app in Russia.** Russian is offered as a UI language for Moldova, so no Russia-specific gating or copy.

**Done after the first pass (legal notes §9.3 item 7, §9.4 item 9b):**
- **Shorter excerpt:** the matched phrase ± 6 words, digits masked, ≤ 200 chars, computed the same way on the phone and the server (`excerptAround()`), checked by the shared fixtures in Node and in the debug self-test. Existing stored excerpts had their digits masked by the `GuardianExcerptConsent` migration.
- **Separate consent for guardians to see excerpts**, off by default: see [guardian.md](guardian.md#excerpt-sharing-separate-consent). The privacy page, terms, FAQ, permissions page and cloud consent text say so. **Consent version bumped to 3.**

**Classifier and every tier (consent v6):** the setting is offered on every phone, so the copy no longer says it is only for slow phones: `settingSublabel`, `consentIntro` (more accurate model, phrase rules and an AI classifier on the same server), `features.privacy.body`, `howItWorks.step2Body`, `faq.a2`, privacy `s3b` (the classifier reads only text, is being tested, does not trigger alerts; score and suggested type kept 24 h, then anonymous daily counts), `s4b` (speed class decides whether to *suggest* the option), `s8b` (retention of classifier scores) and terms `t3b`. **Consent version bumped to 6.**

Keep the privacy page, the terms, the consent screen and the prompt in sync, and bump the consent version whenever the facts change.

---

## Rollout

1. **Backend and worker** behind `SERVER_TRANSCRIPTION_ENABLED=false`, plus migrations (UNLOGGED table). Test internally with the debug build.
2. **Shared analyzer patterns** (`scam-patterns.json`) and the parity test. This is worth doing on its own.
3. **Phone:** tier benchmark and telemetry only (no UI) in a beta build, to calibrate the thresholds on real devices.
4. **Legal:** DPIA, privacy policy section, terms page, Play Data safety form. *These must be published before step 5.*
5. **UI:** settings switch, consent screen, Low-tier popup, behind a remote flag. Closed beta.
6. Watch queue wait, the 503 rate and fallback rates. Add GPU capacity or tune `TRANSCRIBE_MAX_QUEUE` as needed.

## Alternatives considered

| Option | Why not (for now) |
|---|---|
| Redis / BullMQ queue | A new stateful service to run and back up. Postgres with `SKIP LOCKED` + `LISTEN/NOTIFY` easily handles this volume (≤ a few jobs per second) |
| Streaming audio over WebSocket | Lower latency, but harder to make reliable on mobile networks during a call, and it gains little: we analyze in 15 s windows anyway |
| Worker in Node (whisper.cpp bindings) | faster-whisper is benchmarked and fastest on this GPU; Python is isolated in its own container |
| Server mode for everyone by default | Gives up the on-device privacy promise for users who don't need it. High-tier phones get the switch (off by default, no popup), so it stays each user's choice |
| FCM push for results | Saves the poll, but needs native FCM handling alongside RN Firebase. Possible later |
