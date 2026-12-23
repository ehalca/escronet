"""Shared bits of the scam-classifier tools: labels, paths, JSONL helpers."""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
TRANSCRIBER = REPO / "apps" / "transcriber"
FIXTURES = REPO / "packages" / "shared" / "src" / "analyzer" / "scam-patterns.fixtures.json"
CASES = HERE / "cases.json"
HELDOUT = HERE / "cases-heldout.json"

# Same categories the worker's classifier reports (apps/transcriber/transcriber/classifier.py).
# "none" first: the scam score is 1 - p(none).
LABELS = ["none", "sms_code", "card_or_password", "money_transfer", "remote_access"]

# What the phone uploads (docs/server-transcription.md): 15 s chunks, AAC-LC 16 kHz mono 48 kbps.
CHUNK_SECONDS = 15.0
SAMPLE_RATE = 16000
AAC_BITRATE = 48000

# The worker skips shorter transcripts (classifier.MIN_WORDS); train and test on the same.
MIN_WORDS = 3


def utf8_stdout() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def append_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


RO_WORDS = {"și", "este", "nu", "da", "codul", "cod", "vă", "rog", "bună", "ziua", "pentru", "aveți", "cardul", "sunt", "că"}


def guess_lang(text: str) -> str:
    if any("\u0400" <= ch <= "\u04ff" for ch in text):
        return "ru"
    words = set(text.lower().replace(",", " ").replace(".", " ").split())
    if any(ch in text.lower() for ch in "ăâîșțşţ") or words & RO_WORDS:
        return "ro"
    return "en"


def handwritten_test_set(langs: tuple[str, ...] = ("ru", "ro")) -> list[dict]:
    """The hand-written transcripts: cases.json plus the regex fixtures. Binary labels only.

    Never train on these: they are the only test written independently of the generator.
    """
    rows = []
    for c in json.loads(CASES.read_text(encoding="utf-8"))["cases"]:
        rows.append({"source": "cases", "lang": c["lang"], "scam": bool(c["scam"]), "text": c["text"]})
    for c in json.loads(FIXTURES.read_text(encoding="utf-8"))["cases"]:
        # category null means the regex doesn't flag it, not that it's ordinary: the fixtures also
        # list scams the regex misses, marked by a note ("known gap", "Whisper mishearing").
        note = c.get("note", "").lower()
        scam = c["category"] is not None or "gap" in note or "mishearing" in note
        rows.append({"source": "fixtures", "lang": c.get("lang") or guess_lang(c["text"]), "scam": scam, "text": c["text"]})
    return [r for r in rows if len(r["text"].split()) >= MIN_WORDS and r["lang"] in langs]


def heldout_test_set(langs: tuple[str, ...] = ("ru", "ro")) -> list[dict]:
    """cases-heldout.json: written after step 6's review and before the v2 scripts.

    Kept apart from handwritten_test_set, whose misses were read and steered the v2 scripts;
    this set wasn't, so it's the fairer check of whether v2 helped.
    """
    rows = [{"source": "heldout", "lang": c["lang"], "scam": bool(c["scam"]), "text": c["text"]} for c in json.loads(HELDOUT.read_text(encoding="utf-8"))["cases"]]
    return [r for r in rows if len(r["text"].split()) >= MIN_WORDS and r["lang"] in langs]


def relabel(rows: list[dict], mode: str) -> list[dict]:
    """Chunk labels under a labelling rule.

    flag:    as synthesize.py wrote them: a chunk is scam when it overlaps an audible red-flag turn.
    pretext: in a scam call, every chunk up to and including the last flagged one takes the call's
             category, so the scammer's opening (bank security, accident, prize) counts as scam.
             Chunks after the last flagged one (goodbyes) stay "none". Ordinary calls are unchanged.
    heard:   pretext, but only where the caller is in the audio (mode leak/speaker). In handset
             chunks only the user is heard, and their early replies ("Bring the kids too.") carry
             no sign of the scam: those keep their flag label. pretext taught the model that any
             short reply in a family-sounding call is a scam (live test, 2026-12-23).
    """
    if mode == "flag":
        return rows
    if mode not in ("pretext", "heard"):
        raise ValueError(f"unknown label mode {mode}")
    last: dict[str, int] = {}
    for r in rows:
        if r["label"] != "none":
            last[r["call_id"]] = max(last.get(r["call_id"], -1), r["chunk"])
    out = []
    for r in rows:
        if mode == "heard" and r.get("mode") == "handset":
            out.append(r)
            continue
        if r["call_label"] != "none" and r["chunk"] <= last.get(r["call_id"], -1):
            r = {**r, "label": r["call_label"]}
        out.append(r)
    return out
