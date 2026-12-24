"""Score what runs today on the same test as train.py: the regex patterns and laya zero-shot.

    python baseline.py                                  # hand-written ru/ro transcripts
    python baseline.py --data data/dataset.jsonl        # also a synthesized set (chunk labels)

The regex is the shared TypeScript analyzer (packages/shared/dist, build it with
`corepack pnpm --filter @escronet/shared build:types` if missing), run through node.
laya uses the worker's own questions (apps/transcriber/transcriber/classifier.py).
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

from common import MIN_WORDS, REPO, TRANSCRIBER, handwritten_test_set, read_jsonl, utf8_stdout
from train import THRESHOLDS, binary_report

NODE = """
const { analyzeTranscript } = require(process.argv[1]);
const texts = JSON.parse(require("fs").readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(texts.map((t) => analyzeTranscript(t).isScam)));
"""


def regex_verdicts(texts: list[str]) -> np.ndarray:
    dist = REPO / "packages" / "shared" / "dist" / "analyzer" / "scam-analyzer.js"
    out = subprocess.run(["node", "-e", NODE, str(dist)], input=json.dumps(texts), capture_output=True, text=True, encoding="utf-8", check=True)
    return np.array(json.loads(out.stdout), dtype=float)


def laya_scores(texts: list[str]) -> np.ndarray:
    import torch

    torch.set_num_threads(8)
    sys.path.insert(0, str(TRANSCRIBER))
    import laya
    from transcriber.classifier import QUESTIONS

    agent = laya.Agent("convaiinnovations/laya-multilingual")
    return np.array([float(agent.predict(t, QUESTIONS)["answers"]["scam"]["noul"]) for t in texts])


def show(name: str, scores: np.ndarray, gold: list[bool], thresholds=THRESHOLDS) -> None:
    rep = binary_report(scores, gold)
    print(f"  {name}:")
    for t in thresholds:
        r = rep[f"@{t}"]
        print(f"    ≥{t}: caught {r['caught']}, false alarms {r['false_alarms']}")


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, nargs="*", default=[])
    ap.add_argument("--no-laya", action="store_true")
    args = ap.parse_args()

    sets = [("hand-written ru/ro", [(r["text"], r["scam"]) for r in handwritten_test_set()])]
    for path in args.data:
        rows = [r for r in read_jsonl(path) if len(r["text"].split()) >= MIN_WORDS]
        sets.append((f"{path.name} (chunks)", [(r["text"], r["label"] != "none") for r in rows]))

    for name, items in sets:
        texts, gold = [t for t, _ in items], [g for _, g in items]
        print(f"{name}: {len(items)} texts, {sum(gold)} scam")
        show("regex", regex_verdicts(texts), gold, thresholds=(0.5,))
        if not args.no_laya:
            show("laya zero-shot", laya_scores(texts), gold)


if __name__ == "__main__":
    main()
