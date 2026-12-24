"""Turn call scripts into labelled Whisper transcripts, the way the server would see them.

For each call in --scripts (from gen_scripts.py, or hand-written in the same format):
  1. Every turn is read aloud by a local Piper voice (one voice per speaker and language).
  2. The audio is mixed as the phone's microphone would hear it. The user is always heard; the
     caller is silent ("handset"), faint ("leak", earpiece picked up by the mic) or on
     speakerphone ("speaker", telephone band, quieter, with room noise).
  3. Background noise, then 15 s chunks encoded as AAC 48 kbps, as the phone uploads them.
  4. Each chunk is transcribed by the worker's own Engine (apps/transcriber): same model
     settings, same language detection (auto until a chunk detects confidently, then forced to it).
  5. A chunk is labelled with the call's category when an audible red-flag turn falls in it,
     otherwise "none".

Writes one JSON line per non-empty chunk to --out; no audio is kept unless --keep-audio.
Calls already in --out are skipped, so it can be stopped and rerun.

    python synthesize.py --scripts scripts.sample.jsonl --out data/sample-dataset.jsonl
"""

import argparse
import io
import random
import sys
import time
from dataclasses import replace
from pathlib import Path

import av
import numpy as np

from common import AAC_BITRATE, CHUNK_SECONDS, SAMPLE_RATE, TRANSCRIBER, append_jsonl, read_jsonl, utf8_stdout

# Piper voices (https://huggingface.co/rhasspy/piper-voices). Romanian has only one.
VOICES = {
    "ro": ["ro_RO-mihai-medium"],
    "ru": ["ru_RU-denis-medium", "ru_RU-dmitri-medium", "ru_RU-irina-medium", "ru_RU-ruslan-medium"],
    "en": ["en_US-amy-medium", "en_US-ryan-medium", "en_US-joe-medium", "en_US-kristin-medium", "en_GB-alan-medium"],
}

# How the caller reaches the user's microphone, and how often.
MODES = [("handset", 0.5), ("leak", 0.2), ("speaker", 0.3)]
CALLER_GAIN_DB = {"handset": None, "leak": (-34, -26), "speaker": (-16, -8)}
# A red-flag turn counts for a chunk when at least this much of it is inside the chunk.
MIN_OVERLAP_S = 1.5


class Voices:
    def __init__(self, voice_dir: Path) -> None:
        from piper_tts import PiperVoice
        from piper_tts.download_voices import download_voice

        self._load = PiperVoice.load
        self._download = download_voice
        self.dir = voice_dir
        self.cache = {}

    def get(self, name: str):
        if name not in self.cache:
            model = self.dir / f"{name}.onnx"
            if not model.exists():
                print(f"downloading voice {name}", flush=True)
                self.dir.mkdir(parents=True, exist_ok=True)
                self._download(name, self.dir)
            self.cache[name] = self._load(model)
        return self.cache[name]

    def speak(self, name: str, text: str, rng: random.Random) -> np.ndarray:
        from piper_tts import SynthesisConfig

        cfg = SynthesisConfig(
            length_scale=rng.uniform(0.9, 1.2),  # speaking rate
            noise_scale=rng.uniform(0.5, 0.8),
            noise_w_scale=rng.uniform(0.6, 0.9),
        )
        parts, rate = [], SAMPLE_RATE
        for chunk in self.get(name).synthesize(text, cfg):
            parts.append(chunk.audio_float_array)
            rate = chunk.sample_rate
        audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
        return resample(audio, rate, SAMPLE_RATE)


def resample(x: np.ndarray, src: int, dst: int) -> np.ndarray:
    if src == dst or len(x) == 0:
        return x.astype(np.float32)
    n = int(round(len(x) * dst / src))
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def band(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(len(x), 1 / SAMPLE_RATE)
    spec[(freqs < lo) | (freqs > hi)] = 0
    return np.fft.irfft(spec, n=len(x)).astype(np.float32)


def db(gain: float) -> float:
    return 10 ** (gain / 20)


def noise(n: int, rng: np.random.Generator) -> np.ndarray:
    """Mostly low-frequency background (street, room, fan), plus some hiss."""
    white = rng.standard_normal(n).astype(np.float32)
    brown = np.cumsum(white)
    brown -= np.convolve(brown, np.ones(800) / 800, mode="same")  # remove drift
    brown /= np.abs(brown).max() + 1e-9
    return 0.8 * brown + 0.2 * white / 3


def build_call(call: dict, voices: Voices, rng: random.Random) -> tuple[np.ndarray, list[tuple[float, float, bool]], str, dict]:
    """Returns the mixed audio, the (start, end, flagged) span of every audible turn, the mode and the voices."""
    mode = rng.choices([m for m, _ in MODES], weights=[w for _, w in MODES])[0]
    chosen = {}
    for speaker in ("user", "caller"):
        for lang, names in VOICES.items():
            chosen[(speaker, lang)] = rng.choice(names)
    # Give the two speakers different voices where the language has more than one.
    for lang, names in VOICES.items():
        if len(names) > 1 and chosen[("user", lang)] == chosen[("caller", lang)]:
            chosen[("caller", lang)] = rng.choice([n for n in names if n != chosen[("user", lang)]])

    pieces, spans = [], []
    pieces.append(np.zeros(int(rng.uniform(0.2, 4.0) * SAMPLE_RATE), dtype=np.float32))  # chunk boundaries vary
    t = len(pieces[0]) / SAMPLE_RATE
    for turn in call["turns"]:
        audio = voices.speak(chosen[(turn["speaker"], turn["lang"])], turn["text"], rng)
        audible = True
        if turn["speaker"] == "caller":
            if mode == "handset":
                audio = np.zeros_like(audio)
                audible = False
            else:
                audio = band(audio, 300, 3400) * db(rng.uniform(*CALLER_GAIN_DB[mode]))
                audible = mode == "speaker"  # a faint leak is not counted on for the label
        else:
            audio = audio * db(rng.uniform(-6, 0))
        if audible and len(audio):
            spans.append((t, t + len(audio) / SAMPLE_RATE, bool(turn["red_flag"])))
        pieces.append(audio)
        gap = np.zeros(int(rng.uniform(0.15, 0.9) * SAMPLE_RATE), dtype=np.float32)
        pieces.append(gap)
        t += (len(audio) + len(gap)) / SAMPLE_RATE

    mix = np.concatenate(pieces)
    nprng = np.random.default_rng(rng.randrange(2**32))
    speech_rms = np.sqrt(np.mean(mix[np.abs(mix) > 1e-4] ** 2)) if np.any(np.abs(mix) > 1e-4) else 0.1
    snr = rng.uniform(12, 35) if mode != "speaker" else rng.uniform(10, 25)
    bg = noise(len(mix), nprng)
    bg *= speech_rms / (np.sqrt(np.mean(bg**2)) + 1e-9) * db(-snr)
    mix = mix + bg
    mix *= 0.9 / (np.abs(mix).max() + 1e-9) * db(rng.uniform(-10, 0))
    used = sorted({chosen[(t_["speaker"], t_["lang"])] for t_ in call["turns"]})
    return np.clip(mix, -1, 1), spans, mode, {"voices": used, "snr_db": round(snr, 1)}


def encode_aac(pcm: np.ndarray) -> bytes:
    """AAC-LC, 16 kHz mono, 48 kbps, in .m4a: what the phone uploads."""
    buf = io.BytesIO()
    with av.open(buf, "w", format="mp4") as out:
        stream = out.add_stream("aac", rate=SAMPLE_RATE, layout="mono")
        stream.bit_rate = AAC_BITRATE
        frame = av.AudioFrame.from_ndarray((pcm * 32767).astype(np.int16)[None, :], format="s16", layout="mono")
        frame.sample_rate = SAMPLE_RATE
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)
    return buf.getvalue()


def load_engine(model: str, device: str):
    sys.path.insert(0, str(TRANSCRIBER))
    from transcriber import config as tconfig
    from transcriber.engine import Engine

    cfg = replace(tconfig.load(), model=model, device=device)
    return Engine(cfg), cfg


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scripts", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--voices", type=Path, default=Path("data/voices"))
    ap.add_argument("--whisper-model", default="small", help="as in production (WHISPER_MODEL)")
    ap.add_argument("--device", default="auto", help="auto | cuda | cpu")
    ap.add_argument("--variants", type=int, default=1, help="renderings per script (other voices, mode, noise)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--limit", type=int, default=0, help="stop after this many calls (0 = all)")
    ap.add_argument("--keep-audio", type=Path, help="also save each chunk's .m4a here, to listen to")
    args = ap.parse_args()

    scripts = read_jsonl(args.scripts)
    done = {row["call_id"] for row in read_jsonl(args.out)}
    todo = [(s, v) for s in scripts for v in range(args.variants) if f"{s['id']}~{v}" not in done]
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(todo)} calls to render ({len(done)} already in {args.out})", flush=True)
    if not todo:
        return

    voices = Voices(args.voices)
    engine, cfg = load_engine(args.whisper_model, args.device)
    print(f"whisper: {engine.description}, languages {cfg.languages}", flush=True)

    for i, (script, variant) in enumerate(todo, 1):
        call_id = f"{script['id']}~{variant}"
        rng = random.Random(f"{args.seed}|{call_id}")
        started = time.perf_counter()
        audio, spans, mode, meta = build_call(script, voices, rng)

        size = int(CHUNK_SECONDS * SAMPLE_RATE)
        language, rows = "auto", []
        for c, start in enumerate(range(0, len(audio), size)):
            pcm = audio[start : start + size]
            if len(pcm) < SAMPLE_RATE:  # the phone doesn't upload a sub-second tail
                break
            m4a = encode_aac(pcm)
            if args.keep_audio:
                args.keep_audio.mkdir(parents=True, exist_ok=True)
                (args.keep_audio / f"{call_id}_{c}.m4a").write_bytes(m4a)
            result = engine.transcribe(m4a, language)
            # As in production (transcriber/main.py): the session keeps a language only once a
            # chunk detects it confidently; until then every chunk is detected again.
            if language == "auto" and result.text and result.language_probability >= cfg.lock_probability \
                    and result.speech_seconds >= cfg.lock_speech_seconds:
                language = result.language
            if not result.text:
                continue
            t0, t1 = start / SAMPLE_RATE, (start + len(pcm)) / SAMPLE_RATE
            flagged = any(f and min(t1, e) - max(t0, s) >= min(MIN_OVERLAP_S, (e - s) / 2) for s, e, f in spans)
            rows.append({
                "id": f"{call_id}#{c}",
                "call_id": call_id,
                "script_id": script["id"],
                "chunk": c,
                "label": script["label"] if flagged else "none",
                "call_label": script["label"],
                "lang": script["lang"],
                "whisper_lang": result.language,
                "mode": mode,
                "text": result.text,
                "source": script.get("source", "?"),
                **meta,
            })
        append_jsonl(args.out, rows)
        took = time.perf_counter() - started
        flagged = sum(r["label"] != "none" for r in rows)
        print(f"[{i}/{len(todo)}] {call_id} {script['label']}/{script['lang']} {mode}: "
              f"{len(audio) / SAMPLE_RATE:.0f}s audio, {len(rows)} chunks ({flagged} flagged) in {took:.1f}s", flush=True)


if __name__ == "__main__":
    main()
