# Scam classifier tools

These tools build, train and test the scam classifier that the transcription worker runs in shadow mode. For what the worker does with it, see [docs/server-transcription.md](../../docs/server-transcription.md#scam-classifier-shadow-mode). None of this is shipped. The tools run on a developer machine, and no user data goes in.

```
gen_scripts.py   Claude writes call scripts      → data/scripts.jsonl
synthesize.py    Piper TTS → phone mic → AAC → Whisper (the worker's Engine) → data/dataset.jsonl
train.py         fine-tune mmBERT-base on the chunks → models/<name>/ (+ metrics.json)
baseline.py      regex + laya zero-shot on the hand-written set (what runs today)
compare.py       regex vs laya vs a fine-tuned model: hand-written, validation chunks and calls, misses
eval.py          laya zero-shot on the hand-written set (older baseline)
cases.json       hand-written transcripts: the test set, never trained on
```

## Setup

You need Python 3.12.

```bash
python -m venv .venv && .venv/Scripts/activate      # Windows; source .venv/bin/activate elsewhere
pip install -r requirements.txt
ant auth login        # or set ANTHROPIC_API_KEY; gen_scripts.py only
```

If Claude Code warns that its own `/login` is expiring, run `/login` before you continue. Otherwise Claude Code may switch to this sign-in without asking.

## 1. Write scripts (`gen_scripts.py`)

```bash
python gen_scripts.py --out data/scripts.jsonl --rounds 3 --dry-run    # plan + one prompt, no calls
python gen_scripts.py --out data/scripts.jsonl --rounds 3
```

- **What one round is:** one request per scenario and language mix (ro, ru, ro-ru code-switching, en). That's 28 scenarios × 4 = 112 requests and about 450 calls. Scenarios are in `SCENARIOS`.
- **Negatives:** the `none` label holds hard negatives, ordinary calls that look like scams. Examples: a courier asking for the delivery code, a real bank call, a family member asking for money.
- **Model and fallbacks:** it uses `claude-opus-5-5` with structured output. Server-side fallbacks are on (`fallbacks: "default"`), so a request the model declines is retried on another model; requests that still fail are logged and skipped.
- **Cost:** check with a small `--limit` first, then estimate the full run.
- **Rerunning:** the script resumes, so a rerun only sends the missing requests.
- **What one script looks like:** a list of turns (`caller` / `user`, language, text, `red_flag`). A red-flag turn holds the sensitive ask or the user complying with it. See `scripts.sample.jsonl`; hand-written scripts in that format work too.

## 2. Make transcripts (`synthesize.py`)

```bash
python synthesize.py --scripts data/scripts.jsonl --out data/dataset.jsonl --variants 2
```

The phone records only its own microphone, so the transcript is mostly what the user says. The script reproduces that as follows:

- **Voices:** each turn is read by a local Piper voice. Romanian has only one voice (`ro_RO-mihai-medium`), so rate and noise are varied per call to make up for it.
- **Caller audio:** the caller is either not recorded (`handset`, 50%), faint (`leak`, 20%), or on speakerphone (`speaker`, 30%, telephone band, quieter).
- **Noise and encoding:** background noise at 10–35 dB SNR is added. The audio is then cut into 15 s chunks and encoded as AAC 48 kbps, like the upload.
- **Transcription:** `apps/transcriber`'s `Engine` transcribes each chunk with the production settings. Language detection runs on the first chunk, and later chunks are forced to that language.
- **Labels:** a chunk gets the call's category when an audible red-flag turn overlaps it by at least 1.5 s (or half the turn); otherwise it is `none`. In `handset` mode the caller's red flags don't count, because they aren't in the audio.
- **Variants:** `--variants` renders each script again with other voices, mode and noise.
- **Speed:** about 10 s per call on CPU with Whisper `small`. Use `--device cuda` on a GPU.
- **Listening:** `--keep-audio DIR` saves the chunks so you can listen to them.

## 3. Train (`train.py`)

```bash
python train.py --data data/dataset.jsonl --out models/scam-mmbert
```

- **Model:** fine-tunes `jhu-clsp/mmBERT-base`, the encoder laya-multilingual is built on. It has one 5-class head (`none`, `sms_code`, `card_or_password`, `money_transfer`, `remote_access`). The scam score is `1 - p(none)`.
- **Labels (`--label`):** `flag` (default) marks a chunk as scam only when it overlaps a red-flag turn. `pretext` also marks every earlier chunk of a scam call, so the scammer's opening (bank security, accident, prize) counts as scam. `pretext` caught far more hand-written scams in testing, and needs ordinary calls that open the same way (`scripts/v3-none-*.jsonl`) to keep false alarms down.
- **Held-out test:** `cases-heldout.json` is a second hand-written set, scored separately by `compare.py`.
- **Validation:** the split is by script, so a call never has chunks in both train and validation.
- **Hand-written test:** after training, the best model is scored on `cases.json` plus the regex fixtures. This is the number to trust, because synthetic validation flatters a model trained on the same generator.
- **Output:** `metrics.json` holds the per-class and per-language results and every hand-written miss.
- **Hardware:** a 32-core CPU does ~2.5 s per batch of 16, so 4 epochs over ~1,600 chunks take ~15 minutes and ~7 GB RAM. A GPU is only needed for much larger sets.

Then compare against what runs today:

```bash
python compare.py --model models/scam-mmbert --data data/dataset.jsonl
```

It re-makes train.py's validation split (same `--val-frac` and `--seed`) and also scores per call: a call counts as flagged when any of its chunks is.

## 4. Compare in shadow mode

Point the worker at the model directory. Each verdict is stored with the model's short name, so `classifier_shadow_daily` keeps it apart from laya:

```
CLASSIFIER=finetuned
CLASSIFIER_MODEL=/models/scam-mmbert     # a mounted directory
```

Baseline for comparison: `python eval.py cases.json ../../packages/shared/src/analyzer/scam-patterns.fixtures.json multi` (laya zero-shot).

## Limits

- **Synthetic speech is cleaner than a real phone:** one Romanian TTS voice, no real accents, no crosstalk. Real calls decide whether this model goes live. Until then, the hand-written test is the honest check.
- **Label noise:** if Whisper drops the words of a red-flag turn, the chunk is labelled scam without the evidence. Use `--keep-audio` to spot-check.
- **Licence:** `piper-tts` is GPL-3.0. It is used here as a local tool only and must never go into the app or the worker image.
