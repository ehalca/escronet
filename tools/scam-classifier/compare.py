"""Compare the regex, laya zero-shot and a fine-tuned model side by side.

    python compare.py --model data/models/scam-mmbert --data data/ds-*.jsonl

Sets:
  - hand-written ru/ro transcripts (common.handwritten_test_set), never trained on;
  - the held-out set (cases-heldout.json), written before the v2 scripts;
  - the validation split of --data, re-made exactly as train.py makes it (same --val-frac
    and --seed), scored per chunk and per call (a call is flagged when any chunk is).

Prints the hand-written and held-out texts the fine-tuned model misses, with every detector's verdict.
"""

import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch

from baseline import laya_scores, regex_verdicts
from common import LABELS, MIN_WORDS, handwritten_test_set, heldout_test_set, read_jsonl, relabel, utf8_stdout
from train import THRESHOLDS, binary_report, predict, split_by_script

LIVE = Path(__file__).parent / "cases-live.json"


def line(name: str, scores: np.ndarray, gold: list[bool], thresholds=THRESHOLDS) -> None:
    rep = binary_report(scores, gold)
    cells = "   ".join(f"≥{t}: {rep[f'@{t}']['caught']} caught, {rep[f'@{t}']['false_alarms']} false" for t in thresholds)
    print(f"  {name:<12} {cells}")


def per_call(rows: list[dict], scores: np.ndarray) -> tuple[np.ndarray, list[bool]]:
    best: dict[str, float] = defaultdict(float)
    gold: dict[str, bool] = {}
    for r, s in zip(rows, scores):
        best[r["call_id"]] = max(best[r["call_id"]], float(s))
        gold[r["call_id"]] = r["call_label"] != "none"
    ids = sorted(best)
    return np.array([best[i] for i in ids]), [gold[i] for i in ids]


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--data", type=Path, nargs="*", default=[])
    ap.add_argument("--val-frac", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=13)
    ap.add_argument("--label", choices=("flag", "pretext", "heard"), default="flag", help="chunk labels for validation, as in train.py")
    ap.add_argument("--no-laya", action="store_true")
    ap.add_argument("--miss-threshold", type=float, default=0.9)
    args = ap.parse_args()

    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    torch.set_num_threads(8)
    tok = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForSequenceClassification.from_pretrained(args.model)
    device = torch.device("cpu")

    def ours(texts: list[str]) -> np.ndarray:
        return predict(model, tok, texts, device, 256, 32)

    # Hand-written sets
    for set_name, hw in (("hand-written ru/ro", handwritten_test_set()), ("held-out ru/ro (cases-heldout.json)", heldout_test_set())):
        texts, gold = [r["text"] for r in hw], [r["scam"] for r in hw]
        probs = ours(texts)
        mine = 1 - probs[:, 0]
        rx = regex_verdicts(texts)
        ly = None if args.no_laya else laya_scores(texts)
        print(f"\n{set_name}: {len(hw)} texts, {sum(gold)} scam")
        line("regex", rx, gold, (0.5,))
        if ly is not None:
            line("laya", ly, gold)
        line("fine-tuned", mine, gold)
        for lang in ("ru", "ro"):
            idx = [i for i, r in enumerate(hw) if r["lang"] == lang]
            g = [gold[i] for i in idx]
            print(f"  {lang}: {len(idx)} texts, {sum(g)} scam")
            line("  regex", rx[idx], g, (0.5,))
            if ly is not None:
                line("  laya", ly[idx], g, (0.5, 0.9))
            line("  fine-tuned", mine[idx], g, (0.5, 0.9))
        t = args.miss_threshold
        print(f"  scams the fine-tuned model misses at {t}:")
        for i, r in enumerate(hw):
            if r["scam"] and mine[i] < t:
                cat = LABELS[int(np.argmax(probs[i]))]
                others = f"regex {'yes' if rx[i] else 'no'}" + ("" if ly is None else f", laya {ly[i]:.2f}")
                print(f"  - [{r['lang']}, {r['source']}] score {mine[i]:.2f} ({cat}); {others}\n    {r['text']}")
        fa = [i for i, r in enumerate(hw) if not r["scam"] and mine[i] >= 0.5]
        print(f"  ordinary texts scored ≥0.5: {len(fa)}")
        for i in fa:
            print(f"  - [{hw[i]['lang']}] {mine[i]:.2f}: {hw[i]['text']}")

    # Real test calls (cases-live.json): user side only, short chunks
    live = json.loads(LIVE.read_text(encoding="utf-8"))["cases"]
    lprobs = ours([c["text"] for c in live])
    print(f"\nlive calls (cases-live.json): {len(live)} chunks, {sum(c['expect'] != 'none' for c in live)} scam")
    for c, p in zip(live, lprobs):
        score, cat = 1 - p[0], LABELS[int(np.argmax(p[1:])) + 1]
        wrong = (score >= 0.95) != (c["expect"] != "none")
        print(f"  {'WRONG' if wrong else 'ok   '} {score:.2f} {cat:<16} expect {c['expect']:<10} {c['text']}")

    # Validation split
    if args.data:
        rows = [r for p in args.data for r in read_jsonl(p)]
        rows = relabel([r for r in rows if r["label"] in LABELS], args.label)
        rows = [r for r in rows if len(r["text"].split()) >= MIN_WORDS]
        _, val = split_by_script(rows, args.val_frac, args.seed)
        vtexts = [r["text"] for r in val]
        vgold = [r["label"] != "none" for r in val]
        vmine = 1 - ours(vtexts)[:, 0]
        vrx = regex_verdicts(vtexts)
        vly = None if args.no_laya else laya_scores(vtexts)
        print(f"\nvalidation chunks: {len(val)}, {sum(vgold)} scam")
        line("regex", vrx, vgold, (0.5,))
        if vly is not None:
            line("laya", vly, vgold)
        line("fine-tuned", vmine, vgold)
        cs, cg = per_call(val, vmine)
        print(f"\nvalidation calls: {len(cg)}, {sum(cg)} scam (flagged if any chunk is)")
        line("regex", per_call(val, vrx)[0], cg, (0.5,))
        if vly is not None:
            line("laya", per_call(val, vly)[0], cg)
        line("fine-tuned", cs, cg)
        by_lang: dict[str, list[int]] = defaultdict(list)
        calls = sorted({r["call_id"]: r["lang"] for r in val}.items())
        for i, (_, lang) in enumerate(calls):
            by_lang[lang].append(i)
        for lang, idx in sorted(by_lang.items()):
            g = [cg[i] for i in idx]
            print(f"  {lang}: {len(idx)} calls, {sum(g)} scam")
            line("  fine-tuned", cs[idx], g, (0.5, 0.9))


if __name__ == "__main__":
    main()
