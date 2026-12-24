"""Look at a synthesized dataset before training on it.

    python inspect_data.py data/ds-*.jsonl [--samples 3]

Prints chunk counts per label, language and mode, how often Whisper picked another language
than the script's (it then translates instead of transcribing), scam calls where no chunk got
flagged, and a few random transcripts per label.
"""

import argparse
import random
from collections import Counter, defaultdict
from pathlib import Path

from common import LABELS, MIN_WORDS, read_jsonl, utf8_stdout


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", type=Path, nargs="+")
    ap.add_argument("--samples", type=int, default=3)
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()

    rows = [r for f in args.files for r in read_jsonl(f)]
    short = [r for r in rows if len(r["text"].split()) < MIN_WORDS]
    rows = [r for r in rows if len(r["text"].split()) >= MIN_WORDS]
    calls = defaultdict(list)
    for r in rows:
        calls[r["call_id"]].append(r)

    print(f"{len(rows)} chunks from {len(calls)} calls ({len(short)} chunks under {MIN_WORDS} words dropped)\n")
    print("chunks per label × script language:")
    table = Counter((r["label"], r["lang"]) for r in rows)
    langs = sorted({r["lang"] for r in rows})
    print("  " + "label".ljust(18) + "".join(l.rjust(8) for l in langs) + "total".rjust(8))
    for label in LABELS:
        n = [table[(label, l)] for l in langs]
        print("  " + label.ljust(18) + "".join(str(x).rjust(8) for x in n) + str(sum(n)).rjust(8))

    print("\nchunks per caller mode:", dict(Counter(r["mode"] for r in rows)))
    words = sorted(len(r["text"].split()) for r in rows)
    print(f"words per chunk: median {words[len(words) // 2]}, 10% {words[len(words) // 10]}, 90% {words[9 * len(words) // 10]}")

    expected = {"ru": {"ru"}, "ro": {"ro"}, "ro-ru": {"ro", "ru"}}
    wrong = [r for r in rows if r["whisper_lang"] not in expected.get(r["lang"], {r["lang"]})]
    print(f"\nWhisper decoded in another language than the script's: {len(wrong)} chunks "
          f"in {len({r['call_id'] for r in wrong})} calls; {dict(Counter((r['lang'], r['whisper_lang']) for r in wrong))}")

    scam_calls = [c for c in calls.values() if c[0]["call_label"] != "none"]
    unflagged = [c for c in scam_calls if all(r["label"] == "none" for r in c)]
    by_mode = Counter(c[0]["mode"] for c in unflagged)
    print(f"scam calls with no flagged chunk: {len(unflagged)} of {len(scam_calls)} {dict(by_mode)}")

    rng = random.Random(args.seed)
    for label in LABELS:
        pool = [r for r in rows if r["label"] == label]
        print(f"\n--- {label} ({len(pool)}) ---")
        for r in rng.sample(pool, min(args.samples, len(pool))):
            print(f"  [{r['id']} {r['whisper_lang']} {r['mode']}] {r['text']}")
    if wrong:
        print("\n--- decoded in another language ---")
        for r in rng.sample(wrong, min(args.samples, len(wrong))):
            print(f"  [{r['id']} script {r['lang']} → {r['whisper_lang']}] {r['text']}")


if __name__ == "__main__":
    main()
