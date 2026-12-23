"""Fine-tune a multilingual encoder as the scam classifier, on synthesize.py's chunks.

One head with five classes (common.LABELS); the scam score is 1 - p(none), as the worker
reports it. Base model: jhu-clsp/mmBERT-base, the encoder laya-multilingual is built on.

Splits by call script, so no call has chunks in both train and validation. Reports on:
  - validation: held-out synthetic calls, per class, per language;
  - test: the hand-written transcripts (cases.json + the regex fixtures), never trained on.
    It's the only set written independently of the generator, so it's the number to trust.

    python train.py --data data/dataset.jsonl --out models/scam-mmbert
    python train.py --data data/sample-dataset.jsonl --out models/smoke --epochs 1 --max-steps 5   # smoke test

The output directory loads with transformers' AutoModelForSequenceClassification, and in the
worker with CLASSIFIER=finetuned CLASSIFIER_MODEL=<dir>.
"""

import argparse
import hashlib
import json
import math
import random
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

from common import LABELS, MIN_WORDS, handwritten_test_set, read_jsonl, relabel, utf8_stdout

THRESHOLDS = (0.5, 0.8, 0.9, 0.95)


def split_by_script(rows: list[dict], val_frac: float, seed: int) -> tuple[list[dict], list[dict]]:
    def bucket(script_id: str) -> float:
        return int(hashlib.sha1(f"{seed}|{script_id}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF

    train = [r for r in rows if bucket(r.get("script_id", r["call_id"])) >= val_frac]
    val = [r for r in rows if bucket(r.get("script_id", r["call_id"])) < val_frac]
    return train, val


@torch.no_grad()
def predict(model, tok, texts: list[str], device, max_len: int, batch: int) -> np.ndarray:
    model.eval()
    out = []
    for i in range(0, len(texts), batch):
        enc = tok(texts[i : i + batch], truncation=True, max_length=max_len, padding=True, return_tensors="pt").to(device)
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=device.type == "cuda"):
            logits = model(**enc).logits
        out.append(F.softmax(logits.float(), dim=-1).cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, len(LABELS)))


def binary_report(scores: np.ndarray, gold: list[bool]) -> dict:
    gold_arr = np.array(gold, dtype=bool)
    report = {"n": len(gold), "scams": int(gold_arr.sum()), "ordinary": int((~gold_arr).sum())}
    for t in THRESHOLDS:
        pred = scores >= t
        tp = int((pred & gold_arr).sum())
        fp = int((pred & ~gold_arr).sum())
        report[f"@{t}"] = {
            "caught": f"{tp}/{int(gold_arr.sum())}",
            "recall": round(tp / max(1, gold_arr.sum()), 3),
            "false_alarms": f"{fp}/{int((~gold_arr).sum())}",
            "false_alarm_rate": round(fp / max(1, (~gold_arr).sum()), 3),
        }
    return report


def evaluate(model, tok, rows: list[dict], device, args) -> dict:
    if not rows:
        return {}
    probs = predict(model, tok, [r["text"] for r in rows], device, args.max_len, args.batch * 2)
    gold = np.array([LABELS.index(r["label"]) for r in rows])
    pred = probs.argmax(1)
    scores = 1 - probs[:, 0]
    per_class = {}
    f1s = []
    for k, name in enumerate(LABELS):
        tp = int(((pred == k) & (gold == k)).sum())
        p = tp / max(1, (pred == k).sum())
        r = tp / max(1, (gold == k).sum())
        f1 = 2 * p * r / max(1e-9, p + r)
        f1s.append(f1)
        per_class[name] = {"n": int((gold == k).sum()), "precision": round(p, 3), "recall": round(r, 3), "f1": round(f1, 3)}
    by_lang = defaultdict(list)
    for i, r in enumerate(rows):
        by_lang[r["lang"]].append(i)
    return {
        "loss": round(float(F.nll_loss(torch.log(torch.tensor(probs) + 1e-9), torch.tensor(gold))), 4),
        "accuracy": round(float((pred == gold).mean()), 3),
        "macro_f1": round(float(np.mean(f1s)), 3),
        "per_class": per_class,
        "scam_vs_none": binary_report(scores, list(gold != 0)),
        "scam_vs_none_by_lang": {
            lang: binary_report(scores[idx], list(gold[idx] != 0))["@0.9"] for lang, idx in sorted(by_lang.items())
        },
    }


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, nargs="+", required=True, help="synthesize.py output(s)")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--base", default="jhu-clsp/mmBERT-base")
    ap.add_argument("--epochs", type=int, default=3)
    ap.add_argument("--lr", type=float, default=3e-5)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--max-len", type=int, default=256, help="tokens; a 15 s chunk is ~40 words")
    ap.add_argument("--val-frac", type=float, default=0.1)
    ap.add_argument("--max-steps", type=int, default=0, help="stop early (smoke test)")
    ap.add_argument("--log-every", type=int, default=50, help="print the loss every N steps")
    ap.add_argument("--seed", type=int, default=13)
    ap.add_argument("--label", choices=("flag", "pretext", "heard"), default="flag", help="chunk labelling rule, see common.relabel")
    ap.add_argument("--device", default="auto")
    args = ap.parse_args()

    from transformers import AutoModelForSequenceClassification, AutoTokenizer, get_linear_schedule_with_warmup

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device("cuda" if args.device == "auto" and torch.cuda.is_available() else ("cpu" if args.device == "auto" else args.device))

    rows = [r for path in args.data for r in read_jsonl(path)]
    rows = relabel([r for r in rows if r["label"] in LABELS], args.label)
    rows = [r for r in rows if len(r["text"].split()) >= MIN_WORDS]
    train_rows, val_rows = split_by_script(rows, args.val_frac, args.seed)
    if not train_rows:
        raise SystemExit("no training rows")
    counts = Counter(r["label"] for r in train_rows)
    print(f"train {len(train_rows)} chunks, validation {len(val_rows)}; labels {dict(counts)}; device {device}")

    # Inverse-sqrt class weights: "none" dominates the chunks.
    weights = torch.tensor([1 / math.sqrt(max(1, counts[name])) for name in LABELS], dtype=torch.float)
    weights = (weights / weights.mean()).to(device)

    tok = AutoTokenizer.from_pretrained(args.base)
    model = AutoModelForSequenceClassification.from_pretrained(
        args.base,
        num_labels=len(LABELS),
        id2label=dict(enumerate(LABELS)),
        label2id={name: i for i, name in enumerate(LABELS)},
    ).to(device)

    steps_per_epoch = math.ceil(len(train_rows) / args.batch)
    total = steps_per_epoch * args.epochs if not args.max_steps else min(args.max_steps, steps_per_epoch * args.epochs)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    sched = get_linear_schedule_with_warmup(opt, int(0.06 * total), total)

    best, history, step = -1.0, [], 0
    args.out.mkdir(parents=True, exist_ok=True)
    for epoch in range(args.epochs):
        model.train()
        random.shuffle(train_rows)
        started, running = time.perf_counter(), 0.0
        for i in range(0, len(train_rows), args.batch):
            batch = train_rows[i : i + args.batch]
            enc = tok([r["text"] for r in batch], truncation=True, max_length=args.max_len, padding=True, return_tensors="pt").to(device)
            labels = torch.tensor([LABELS.index(r["label"]) for r in batch], device=device)
            with torch.autocast(device.type, dtype=torch.bfloat16, enabled=device.type == "cuda"):
                logits = model(**enc).logits
            loss = F.cross_entropy(logits.float(), labels, weight=weights)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            opt.zero_grad()
            running += loss.item()
            step += 1
            if step % args.log_every == 0:
                print(f"  epoch {epoch + 1} step {step}/{total} loss {running / args.log_every:.4f} ({time.perf_counter() - started:.0f}s)", flush=True)
                running = 0.0
            if args.max_steps and step >= args.max_steps:
                break

        val = evaluate(model, tok, val_rows, device, args)
        score = val.get("macro_f1", 0.0)
        history.append({"epoch": epoch + 1, "steps": step, "val_loss": val.get("loss"), "val_macro_f1": score})
        print(f"epoch {epoch + 1}: validation macro-F1 {score} accuracy {val.get('accuracy')} loss {val.get('loss')}", flush=True)
        if score >= best:
            best = score
            model.save_pretrained(args.out)
            tok.save_pretrained(args.out)
            best_val = val
        if args.max_steps and step >= args.max_steps:
            break

    # Test the saved (best) model on the hand-written transcripts.
    model = AutoModelForSequenceClassification.from_pretrained(args.out).to(device)
    test = handwritten_test_set()
    probs = predict(model, tok, [r["text"] for r in test], device, args.max_len, args.batch * 2)
    scores = 1 - probs[:, 0]
    test_report = binary_report(scores, [r["scam"] for r in test])
    misses = [
        {"lang": r["lang"], "scam": r["scam"], "score": round(float(s), 3), "category": LABELS[int(p.argmax())], "text": r["text"][:90]}
        for r, s, p in zip(test, scores, probs)
        if (s >= 0.9) != r["scam"]
    ]

    metrics = {
        "base": args.base,
        "label_mode": args.label,
        "data": [str(p) for p in args.data],
        "train_chunks": len(train_rows),
        "val_chunks": len(val_rows),
        "train_labels": dict(counts),
        "history": history,
        "validation": best_val,
        "test_handwritten": test_report,
        "test_misses_at_0.9": misses,
    }
    (args.out / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\nhand-written test (scam vs ordinary):")
    for t in THRESHOLDS:
        r = test_report[f"@{t}"]
        print(f"  ≥{t}: caught {r['caught']}, false alarms {r['false_alarms']}")
    print(f"misses at 0.9: {len(misses)}; details in {args.out / 'metrics.json'}")


if __name__ == "__main__":
    main()
