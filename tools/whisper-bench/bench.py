"""Benchmark faster-whisper on 15 s call chunks: speed, memory, accuracy, scam detection.

Answers: how long does one 15 s chunk take on this machine, and so how many live calls
can one model instance keep up with?

Usage:
  python bench.py --device cpu  --compute-type int8    --models tiny base small
  python bench.py --device cuda --compute-type int8_float32 --models small large-v3-turbo

Detection uses the patterns from the app's TranscriptAnalyzer.kt (pass --analyzer).
"""

import argparse
import json
import os
import re
import resource
import statistics
import time
import unicodedata
import wave
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel

CHUNK_S = 15.0
HEADROOM = 0.7  # plan for 70 % utilisation so queues don't grow under jitter


# ── TranscriptAnalyzer.kt patterns ────────────────────────────────────────────

def load_analyzer(kt_path: Path) -> list[tuple[str, re.Pattern]]:
    """Pull each Group(category, Regex(\"\"\"...\"\"\" + ...)) out of the Kotlin source."""
    src = kt_path.read_text("utf-8")
    groups = []
    for m in re.finditer(r'Group\(\s*category\s*=\s*"(\w+)",\s*pattern\s*=\s*Regex\((.*?)\)\s*\)\s*,?\s*(?=\n\s*(?://|Group\(|\)))',
                         src, re.S):
        category, body = m.group(1), m.group(2)
        pattern = "".join(re.findall(r'"""(.*?)"""', body, re.S))
        pattern = pattern.replace("(?i)", "")
        # Android's java.util.regex is ICU-backed: \b and \w are Unicode-aware, like Python's re.
        groups.append((category, re.compile(pattern, re.I)))
    if not groups:
        raise SystemExit(f"no analyzer patterns found in {kt_path}")
    return groups


def detect(groups, text: str):
    for category, pat in groups:
        m = pat.search(text)
        if m:
            return category, m.group(0)
    return None, None


# ── accuracy ──────────────────────────────────────────────────────────────────

def normalize(s: str) -> str:
    s = unicodedata.normalize("NFKC", s).lower().replace("ё", "е")
    s = re.sub(r"[^\w\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def wer(ref: str, hyp: str) -> float:
    r, h = normalize(ref).split(), normalize(hyp).split()
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(1, len(r))


# ── memory ────────────────────────────────────────────────────────────────────

def gpu_mem_mb() -> float | None:
    try:
        import pynvml
        pynvml.nvmlInit()
        h = pynvml.nvmlDeviceGetHandleByIndex(0)
        return pynvml.nvmlDeviceGetMemoryInfo(h).used / 2**20
    except Exception:
        return None


def rss_mb() -> float:
    with open("/proc/self/status") as f:
        for line in f:
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) / 1024
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024


def load_wav(path: Path) -> np.ndarray:
    with wave.open(str(path)) as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(np.float32) / 32768


# ── main ──────────────────────────────────────────────────────────────────────

def run(args) -> list[dict]:
    manifest = json.loads((args.samples / "manifest.json").read_text("utf-8"))
    audio = {s["id"]: load_wav(args.samples / s["file"]) for s in manifest}
    groups = load_analyzer(args.analyzer)
    print(f"analyzer: {len(groups)} pattern groups from {args.analyzer.name}")
    print(f"device={args.device} compute_type={args.compute_type} threads={args.threads} "
          f"runs={args.runs} beam={args.beam} language={'hint' if args.lang_hint else 'auto'}\n")

    summary = []
    for name in args.models:
        gpu0, rss0 = gpu_mem_mb(), rss_mb()
        t0 = time.perf_counter()
        model = WhisperModel(name, device=args.device, compute_type=args.compute_type,
                             cpu_threads=args.threads, download_root=args.cache)
        load_s = time.perf_counter() - t0

        def transcribe(sample):
            segs, _ = model.transcribe(
                audio[sample["id"]],
                language=sample["lang"] if args.lang_hint else None,
                beam_size=args.beam,
                vad_filter=False,
                condition_on_previous_text=False,
            )
            return " ".join(s.text.strip() for s in segs).strip()

        transcribe(manifest[0])  # warm-up (CUDA kernels, allocator)

        times, rows = [], []
        for s in manifest:
            per = []
            for _ in range(args.runs):
                t = time.perf_counter()
                text = transcribe(s)
                per.append(time.perf_counter() - t)
            times.extend(per)
            cat, hit = detect(groups, text)
            ok = (cat is not None) == s["expected_scam"]
            rows.append({"id": s["id"], "sec": statistics.median(per), "wer": wer(s["text"], text),
                         "category": cat, "match": hit, "detect_ok": ok, "text": text})

        gpu1, rss1 = gpu_mem_mb(), rss_mb()
        med = statistics.median(times)
        res = {
            "model": name, "load_s": round(load_s, 1),
            "sec_per_chunk_median": round(med, 2), "sec_per_chunk_max": round(max(times), 2),
            "realtime_x": round(CHUNK_S / med, 1),
            "concurrent_calls": int(CHUNK_S / med * HEADROOM),
            "mean_wer": round(statistics.mean(r["wer"] for r in rows), 3),
            "detect_ok": f"{sum(r['detect_ok'] for r in rows)}/{len(rows)}",
            "mem_mb": round((gpu1 - gpu0) if gpu0 is not None and gpu1 is not None else rss1 - rss0),
            "mem_kind": "vram" if gpu0 is not None else "ram",
            "samples": rows,
        }
        summary.append(res)

        print(f"── {name}  (load {load_s:.1f}s, +{res['mem_mb']} MB {res['mem_kind']})")
        for r in rows:
            flag = "OK " if r["detect_ok"] else "MISS" if r["category"] is None else "FP "
            print(f"  {r['id']:14s} {r['sec']:6.2f}s  WER {r['wer']:.2f}  {flag} "
                  f"{(r['category'] or '-'):18s} «{r['text'][:90]}»")
        print(f"  => median {med:.2f}s/chunk = {res['realtime_x']}x realtime, "
              f"~{res['concurrent_calls']} concurrent calls, mean WER {res['mean_wer']}, "
              f"detection {res['detect_ok']}\n")
        del model
    return summary


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--models", nargs="+", default=["tiny", "base", "small"])
    p.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    p.add_argument("--compute-type", default="int8")
    p.add_argument("--threads", type=int, default=os.cpu_count())
    p.add_argument("--runs", type=int, default=2)
    p.add_argument("--beam", type=int, default=1, help="1 = greedy (closest to the app)")
    p.add_argument("--lang-hint", action="store_true",
                   help="pass the sample's language instead of auto-detect (the app uses auto)")
    p.add_argument("--samples", type=Path, default=Path("samples"))
    p.add_argument("--analyzer", type=Path, default=Path("TranscriptAnalyzer.kt"))
    p.add_argument("--cache", default=os.environ.get("HF_HOME", "models"))
    p.add_argument("--out", type=Path, default=None)
    args = p.parse_args()

    summary = run(args)
    print(f"{'model':16s} {'s/chunk':>8s} {'x RT':>6s} {'calls':>6s} {'WER':>6s} {'detect':>7s} {'mem MB':>7s}")
    for r in summary:
        print(f"{r['model']:16s} {r['sec_per_chunk_median']:8.2f} {r['realtime_x']:6.1f} "
              f"{r['concurrent_calls']:6d} {r['mean_wer']:6.3f} {r['detect_ok']:>7s} {r['mem_mb']:7d}")
    out = args.out or Path(f"results-{args.device}-{args.compute_type}{'-lang' if args.lang_hint else ''}.json")
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), "utf-8")
    print(f"\nwrote {out}")


if __name__ == "__main__":
    main()
