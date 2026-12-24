"""Check call-script files (gen_scripts.py's format) before synthesizing them.

    python check_scripts.py scripts/*.jsonl

Fails on: bad JSON or fields, duplicate ids, an unknown label, a scam call without red-flag
turns or an ordinary call with one. Warns when a scam call's red flags are all on the caller's
side: with the caller not recorded (the usual case), nothing in the audio shows the scam.
"""

import json
import sys
from collections import Counter
from pathlib import Path

from pydantic import ValidationError

from common import LABELS, utf8_stdout
from gen_scripts import Turn

LANGS = {"ru", "ro", "ro-ru"}


def main() -> int:
    utf8_stdout()
    seen, errors, warnings = set(), [], []
    labels, langs, turns = Counter(), Counter(), 0
    for path in map(Path, sys.argv[1:]):
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            where = f"{path.name}:{n}"
            try:
                row = json.loads(line)
                calls = [Turn.model_validate(t) for t in row["turns"]]
                cid, label, lang = row["id"], row["label"], row["lang"]
            except (json.JSONDecodeError, KeyError, TypeError, ValidationError) as e:
                errors.append(f"{where}: {type(e).__name__}: {str(e)[:160]}")
                continue
            if cid in seen:
                errors.append(f"{where}: duplicate id {cid}")
            seen.add(cid)
            if label not in LABELS:
                errors.append(f"{where}: unknown label {label}")
            if lang not in LANGS:
                errors.append(f"{where}: unknown lang {lang}")
            if any(t.lang not in ("ru", "ro") for t in calls):
                errors.append(f"{where}: a turn not in ru/ro")
            if len(calls) < 4:
                errors.append(f"{where}: only {len(calls)} turns")
            flags = [t for t in calls if t.red_flag]
            if label == "none" and flags:
                errors.append(f"{where}: ordinary call with red-flag turns")
            if label != "none" and not flags:
                errors.append(f"{where}: scam call without red-flag turns")
            if label != "none" and flags and not any(t.speaker == "user" for t in flags):
                warnings.append(f"{where}: {cid}: red flags only on the caller's side")
            labels[label] += 1
            langs[lang] += 1
            turns += len(calls)
    for w in warnings:
        print("warning:", w)
    for e in errors:
        print("ERROR:", e)
    print(f"{len(seen)} calls, {turns} turns; labels {dict(labels)}; langs {dict(langs)}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
