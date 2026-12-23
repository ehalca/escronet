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
cases-heldout.json  second hand-written set, written before the v2 scripts
cases-live.json  Whisper transcripts of real test calls on a phone (user side only), never trained on
live-scripts/    scripts to read aloud in real test calls (ru.md)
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
- **Labels (`--label`):** `flag` (default) marks a chunk as scam only when it overlaps a red-flag turn. `pretext` also marks every earlier chunk of a scam call, so the scammer's opening (bank security, accident, prize) counts as scam. `pretext` caught far more hand-written scams in testing, and needs ordinary calls that open the same way (`scripts/v3-none-*.jsonl`) to keep false alarms down. `heard` is `pretext` only where the caller is in the audio (`leak`/`speaker`); `handset` chunks keep `flag`. It was meant to stop short user replies in scam calls being labelled scam, but cost too much recall (v5, below).
- **Held-out test:** `cases-heldout.json` is a second hand-written set, scored separately by `compare.py`.
- **Validation:** the split is by script, so a call never has chunks in both train and validation.
- **Hand-written test:** after training, the best model is scored on `cases.json` plus the regex fixtures. This is the number to trust, because synthetic validation flatters a model trained on the same generator.
- **Output:** `metrics.json` holds the per-class and per-language results and every hand-written miss.
- **Hardware:** a 32-core CPU does ~2.5 s per batch of 16, so 4 epochs over ~1,600 chunks take ~15 minutes and ~7 GB RAM. A GPU is only needed for much larger sets.

Then compare against what runs today:

```bash
python compare.py --model models/scam-mmbert --data data/dataset.jsonl
```

It re-makes train.py's validation split (same `--val-frac` and `--seed`) and also scores per call: a call counts as flagged when any of its chunks is. It also scores `cases-live.json` chunk by chunk at 0.95 and marks each `ok` / `WRONG`.

## 4. Compare in shadow mode

Point the worker at the model directory. Each verdict is stored with the model's short name, so `classifier_shadow_daily` keeps it apart from laya:

```
CLASSIFIER=finetuned
CLASSIFIER_MODEL=/models/scam-mmbert     # a mounted directory
```

Baseline for comparison: `python eval.py cases.json ../../packages/shared/src/analyzer/scam-patterns.fixtures.json multi` (laya zero-shot).

## Model history and status (2026-12-23)

Scores at the 0.95 threshold. "Live" is `cases-live.json` (18 real chunks, 4 scam). The validation split changes when data is added, so compare validation rows only within one run.

| Model | Data / labels | Hand-written (30 scam / 13 ord.) | Held-out (16 / 8) | Live (4 / 14) | Notes |
|---|---|---|---|---|---|
| v2, v3 | v2: + 88 scripts, `flag`. v3: same data, `pretext` | at 0.9: v2 20/30; v3 27/30, 1 false | at 0.9: v2 7/16; v3 12/16, 2 false | — | `flag` left the scammer's pretext in `none` chunks; `pretext` fixed that |
| **v4** (in the worker) | + 40 hard negatives (`v3-none-*`), `pretext` | **25/30**, 0 false | **12/16**, 0 false | 2/4, 4 false | False alarms on short user replies; with the two-chunk rule it behaved well in real calls |
| v5 | + 37 family calls (`v5-none-*`), `heard` | 18/30, 0 false | 7/16, 1 false | 1/4, **0 false** | No false alarms, but recall fell; the SMS-warning line dropped to 0.84. Not used. The mean of v4 and v5 was no better |
| v6 | + 32 victim-side scam calls (`v6-scam-*`), `pretext` | not trained yet | | | Victim's own lines carry the red flags (reads the code, «на карточке есть», installs RustDesk/AnyDesk, dictates the card) |

**Finishing v6** (data rendered into `data/ds-v6-scam-{ru,ro}.jsonl`; if missing, re-run synthesize as below):

```bash
HF_HOME=$PWD/data/hf .venv/Scripts/python synthesize.py --scripts scripts/v6-scam-ru.jsonl --out data/ds-v6-scam-ru.jsonl --variants 3 --seed 61 --device cpu
HF_HOME=$PWD/data/hf .venv/Scripts/python synthesize.py --scripts scripts/v6-scam-ro.jsonl --out data/ds-v6-scam-ro.jsonl --variants 3 --seed 62 --device cpu
HF_HOME=$PWD/data/hf .venv/Scripts/python train.py --data data/ds-*.jsonl --out data/models/scam-mmbert-v6 --label pretext --epochs 4
HF_HOME=$PWD/data/hf .venv/Scripts/python compare.py --model data/models/scam-mmbert-v6 --data data/ds-*.jsonl --label pretext --no-laya
```

Training takes ~45 min on the 32-core CPU with ~3,000 chunks. Switch the worker only if v6 keeps v4's recall on the hand-written and held-out sets and catches the live `money_transfer` chunks: `CLASSIFIER_MODEL=.../scam-mmbert-v6`, restart the worker.

**v7 scripts (written, not rendered yet):** `v7-scam-{ru,ro}` (28 calls) and `v7-none-{ru,ro}` (11) fill the gaps found against the Moldovan scam list (police/SIS/BNM, telecom, investment, remote access via accessibility and screen sharing). The scam calls cover:

- telecom: Moldcell/Orange/Moldtelecom contract updates, eSIM transfers, an app from a link;
- police, SIS and BNM: a counter-loan, selling the apartment, cash for a courier, "don't tell the teller";
- investment: gas at "100 € a day", crypto withdrawal tax, a Telegram trading bot;
- screen sharing while opening the bank app, turning off Play Protect, an MPass code, a fake lawyer for a "detained" son.

The `none` calls are their hard negatives: a real operator offer, a real bank reminder, a grandson installing Viber, a family selling an apartment, a district officer, a friend retelling a scam. Render them like v6, with seeds 71–74 and `--variants 3`, then train v7 on all data.

**What the real calls showed** (details in [docs/server-transcription.md](../../docs/server-transcription.md#scam-classifier-shadow-mode)): the phone records only its holder, so every chunk is one short user line; train and judge on that. Add new real chunks to `cases-live.json` (`expect` is a category only when the words themselves are a red flag), never to training data. Live-script lines must not be copied into training scripts: check overlap before rendering.

**Environment:** the venv is `.venv` here (Python 3.12, `requirements.txt`); models and the Hugging Face cache live under `data/` (`HF_HOME=data/hf`), all git-ignored.

## Limits

- **Synthetic speech is cleaner than a real phone:** one Romanian TTS voice, no real accents, no crosstalk. Real calls decide whether this model goes live. Until then, the hand-written test is the honest check.
- **Label noise:** if Whisper drops the words of a red-flag turn, the chunk is labelled scam without the evidence. Use `--keep-audio` to spot-check.
- **Licence:** `piper-tts` is GPL-3.0. It is used here as a local tool only and must never go into the app or the worker image.
