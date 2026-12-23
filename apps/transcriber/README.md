# Transcription worker

Drains the Postgres `transcription_jobs` queue with [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and writes the transcripts back. It's part of opt-in server-side transcription; see [docs/server-transcription.md](../../docs/server-transcription.md) for the design.

It is Python, not part of the pnpm workspace, and talks only to Postgres. It shares no code with the backend.

## What it does

1. Waits on `LISTEN transcription_jobs`, and also polls every 2 s.
2. Claims one job with `FOR UPDATE SKIP LOCKED`: `queued` → `processing`, with `attempts + 1` and a 60 s lease. Jobs past their `deadline_at` are skipped.
3. Decodes the audio (m4a/AAC or WAV) and transcribes it with VAD and greedy decoding. Common Whisper hallucinations on silence are dropped.
4. Writes `status='transcribed'`, `transcript`, `result_language` (only when the language is settled, see below), and sets `audio = NULL`. A trigger NOTIFYs `transcription_done` for the backend.
5. On error the job goes back to `queued` until `JOB_MAX_ATTEMPTS`. After that it becomes `failed` and its audio is dropped.

Every write checks `locked_by = <this worker> AND status = 'processing'`. If the lease was taken back, or the row was deleted because the user opted out, the result is discarded. Any number of workers can run against the same table, for example GPU and CPU together.

**Language.** If the job's `language` is `auto`, the worker detects it, but only chooses among `WHISPER_LANGUAGES`. With a forced code it skips detection, which is about 40% faster. **A forced wrong language makes Whisper translate instead of transcribe** (Russian audio with `en` came out in English). So the backend sends `auto` until a chunk reports a `result_language`, then forces it. The worker reports one only when it is sure: a forced language, or a detection with probability ≥ `LANGUAGE_LOCK_PROBABILITY` and at least `LANGUAGE_LOCK_SPEECH_SECONDS` of speech. Otherwise it writes NULL and the next chunk is detected again, so a short or quiet first chunk misheard as another language can't spoil the whole call. The backend never forwards the phone's UI language as a forced hint.

**Logs** contain ids, timings, the language and character counts. Never transcript text.

## Configuration

| Variable | Default | |
|---|---|---|
| `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` | backend defaults | or `DATABASE_URL` |
| `WHISPER_MODEL` | `small` | any faster-whisper model name |
| `WHISPER_DEVICE` | `auto` | `cuda` if a GPU is visible, else `cpu` |
| `WHISPER_COMPUTE_TYPE` | `auto` | `int8_float32` on CUDA (Pascal GPUs have no fast fp16), `int8` on CPU |
| `WHISPER_CPU_THREADS` | number of cores | |
| `WHISPER_LANGUAGES` | `ru,ro,en` | detection is restricted to these; the first is the fallback |
| `WHISPER_BEAM_SIZE` | `1` | |
| `LANGUAGE_LOCK_PROBABILITY` | `0.8` | a detected language is kept for the session only at or above this probability |
| `LANGUAGE_LOCK_SPEECH_SECONDS` | `3` | ... and with at least this much speech in the chunk |
| `JOB_LEASE_SECONDS` | `60` | |
| `JOB_MAX_ATTEMPTS` | `2` | |
| `CLASSIFIER` | `off` | `laya` (zero-shot) or `finetuned` (our model, [tools/scam-classifier](../../tools/scam-classifier/README.md)): score each transcript with the scam classifier in shadow mode (recorded, never alerts; [docs](../../docs/server-transcription.md#scam-classifier-shadow-mode)) |
| `CLASSIFIER_MODEL` | `convaiinnovations/laya-multilingual` | Hugging Face id or a directory (`finetuned`: the output of `train.py`) |
| `CLASSIFIER_THREADS` | `4` | torch CPU threads for the classifier |
| `QUEUE_POLL_SECONDS` | `2` | fallback when a NOTIFY is missed |
| `WORKER_ID` | `<hostname>-<pid>` | stored in `locked_by` |
| `HF_HOME` | `/models` | model cache; mount a volume |

## Run

```bash
docker build -t escronet-transcriber apps/transcriber

# GPU (host needs the NVIDIA driver; see tools/whisper-bench/install-nvidia.sh)
docker run --runtime=nvidia --gpus all -e DB_HOST=… -e DB_PASSWORD=… \
  -v "$PWD/models:/models" escronet-transcriber

# CPU
docker run -e WHISPER_DEVICE=cpu -e DB_HOST=… -e DB_PASSWORD=… -v "$PWD/models:/models" escronet-transcriber
```

In production it is the `transcriber` service in `prod-docker-compose.yml`, behind the `transcriber` profile (`docker compose --profile transcriber up -d`). CI pushes `ehalca/escronet:transcriber` on every push to `main`.

The `/models` volume must be writable by uid 10001.

## Test against a scratch database

`scripts/enqueue_test.py` creates a throwaway session for the first user, enqueues audio files, waits for the results, prints them, and deletes the session. **Never point it at production.**

```bash
python scripts/enqueue_test.py samples/ru_read_code.wav samples/ro_bank_code.wav --language auto
```

## Measured (GT 1030, `small`, int8_float32, 2026-12-15)

| | Per 15 s chunk |
|---|---|
| Forced language | 1.9–2.4 s |
| `auto` (restricted detection) | 3.1–3.8 s |
| Extra CPU worker (3 threads, i5-4690) alongside | 6.3–6.5 s |
| VRAM | ~340 MB |

The 6 test chunks (RU and RO, phone-quality TTS audio) were all transcribed correctly, including the spoken codes («2-3-4-1», «4815»). With one GPU worker and one CPU worker they drained in 13.8 s, against 19.6 s on the GPU alone.
