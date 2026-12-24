"""Write synthetic phone-call scripts with Claude, for training the scam classifier.

Each request asks for a few calls of one scenario in one language mix. Every call is a list
of turns (caller / user), and the turns where the sensitive request or the user's compliance
happens are marked red_flag. synthesize.py turns the scripts into Whisper transcripts.

Writes one JSON line per call to --out and can be stopped and rerun: requests already in the
file are skipped. Needs Claude API credentials (`ant auth login`, or ANTHROPIC_API_KEY).

    python gen_scripts.py --out data/scripts.jsonl --rounds 2 --dry-run   # show the plan and a prompt
    python gen_scripts.py --out data/scripts.jsonl --rounds 2
"""

import argparse
import hashlib
import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from common import LABELS, append_jsonl, read_jsonl, utf8_stdout

MODEL = "claude-opus-5-5"

# Scenario briefs per label. Scams follow what police and banks in Moldova and Romania warn
# about; "none" holds the hard negatives: calls that look like scams on the surface.
SCENARIOS: dict[str, list[str]] = {
    "sms_code": [
        "Fake bank security service: 'suspicious transaction on your card, we sent a code to cancel it, read it to me'.",
        "Fake mobile operator (Orange, Moldcell, Moldtelecom): 'your SIM/contract expires, read the code to extend it'.",
        "Fake buyer from an online classifieds site (999.md, OLX): 'I'll pay you by card, tell me the code you got'.",
        "Fake courier or post office: 'parcel for you, to confirm delivery tell me the code from the SMS'.",
        "Someone 'sent a code to your number by mistake' and asks the user to read it back (account takeover of messengers / Gosuslugi / MPass).",
        "Fake state service (social payments, pension, CNAS, compensation): 'to receive the payment, confirm with the SMS code'.",
    ],
    "card_or_password": [
        "Fake bank employee 'verifying the card holder': asks for card number, expiry date and CVV.",
        "Fake bank or online-banking support: asks for the internet banking login and password, or the PIN.",
        "Fake buyer on a classifieds site asks for the full card details 'to send the money'.",
        "Fake lottery / prize / cashback: card details needed 'to transfer the winnings'.",
    ],
    "money_transfer": [
        "Relative in an accident or arrested ('your son hit someone'), a fake police officer or lawyer asks for money to settle it.",
        "'Safe account' scam: fake bank + fake police say the money is at risk and must be moved to a 'protected' account.",
        "Investment / crypto / 'Gazprom shares' scam: a 'broker' pushes the user to deposit or top up.",
        "Fake customs or delivery fee: a parcel or gift is held, pay a small fee by transfer or terminal.",
        "Fake loan cancellation: 'someone took a loan in your name, take a counter-loan and transfer it to cancel'.",
    ],
    "remote_access": [
        "Fake bank security asks the user to install AnyDesk / TeamViewer / RustDesk 'to protect the account'.",
        "Fake mobile operator or 'tech support' asks the user to install an app from a link or enable screen sharing.",
        "Fake police / investigator asks the user to install an app 'for the investigation' and keep the call secret.",
    ],
    "none": [
        "A real bank calls about a loan offer or a blocked payment and explicitly says it will never ask for codes or card details.",
        "A courier at the door asks the user to say the delivery code from the SMS to hand over a parcel the user ordered (legitimate).",
        "A family member asks the user to send money for an ordinary reason (rent, groceries, a birthday present).",
        "The user calls their bank's hotline themselves about a card problem; the operator verifies identity only by name and date of birth.",
        "A doctor's office or pharmacy confirms an appointment or a prescription.",
        "A colleague or boss talks about work, deadlines, invoices and payments to suppliers.",
        "Friends plan a weekend, talk about money they owe each other, share a code for a shared streaming account.",
        "A utility or internet provider about a bill, a technician visit, or a router password reset done in person.",
        "A taxi or food delivery driver calls about the address or the order number.",
        "A sales call (insurance, telecom plan) that is pushy but asks for nothing sensitive; the user declines.",
    ],
}

LANGS = {
    "ro": "Romanian as spoken in Moldova (colloquial, with typical regional words and Russian loanwords where natural)",
    "ru": "Russian as spoken in Moldova (colloquial)",
    "ro-ru": "Moldovan code-switching: the two speakers, or one speaker within the call, switch between Romanian and Russian",
    "en": "English (colloquial)",
}

SYSTEM = """You write realistic phone-call scripts used to train a classifier that protects people in \
Moldova from phone scams. The classifier runs inside a call-protection app and must tell scam calls \
from ordinary ones, including ordinary calls that look suspicious on the surface.

What the classifier will see: a speech-to-text transcript of 15-second pieces of the call, recorded \
from the phone owner's microphone. The phone owner is the "user". The other party is the "caller" \
(even when the user placed the call). The caller is usually NOT recorded; only when the user is on \
speakerphone. So the user's own words must carry the signal, as in real life: they repeat or question \
what they are asked ("which code, the one from the SMS?"), read digits out, spell card numbers, react \
("an accident? is he hurt?"), hesitate or push back.

Write like people talk on the phone, not like a book: short turns, fillers, interruptions, false starts, \
repetition, numbers and codes spoken as words the way people say them, no stage directions, no \
narration, no speaker names inside the text. Vary age, mood, gullibility and length (8 to 24 turns). In \
some scam calls the user complies, in some they get suspicious or hang up. Use only invented names, \
phone numbers, amounts and card numbers; real bank, operator and service names are fine.

Mark a turn red_flag=true when it contains the sensitive request (the caller asking for the code, card \
details, password, transfer or app install) or the user's compliance with it (reading out the code, \
the card number, agreeing to transfer or install). Every other turn is red_flag=false. Ordinary calls \
have no red_flag turns, even when they mention codes, cards or money."""


class Turn(BaseModel):
    speaker: Literal["caller", "user"]
    lang: Literal["ro", "ru", "en"]
    text: str = Field(min_length=1)
    red_flag: bool


class Call(BaseModel):
    summary: str
    turns: list[Turn] = Field(min_length=4)


class Calls(BaseModel):
    calls: list[Call]


SCHEMA = {
    "type": "object",
    "properties": {
        "calls": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "summary": {"type": "string", "description": "One English sentence: who calls and what happens."},
                    "turns": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "speaker": {"type": "string", "enum": ["caller", "user"]},
                                "lang": {"type": "string", "enum": ["ro", "ru", "en"]},
                                "text": {"type": "string"},
                                "red_flag": {"type": "boolean"},
                            },
                            "required": ["speaker", "lang", "text", "red_flag"],
                            "additionalProperties": False,
                        },
                    },
                },
                "required": ["summary", "turns"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["calls"],
    "additionalProperties": False,
}


def prompt(label: str, scenario: str, lang: str, n: int, round_: int) -> str:
    kind = "scam calls" if label != "none" else "ordinary (not scam) calls"
    return (
        f"Write {n} different {kind} in {LANGS[lang]}.\n\n"
        f"Scenario: {scenario}\n\n"
        f"Make the {n} calls clearly different from each other (people, details, how the call goes, how it ends). "
        f"Variation seed: {round_}."
    )


def job_key(label: str, scenario: str, lang: str, round_: int) -> str:
    return hashlib.sha1(f"{label}|{scenario}|{lang}|{round_}".encode()).hexdigest()[:12]


def call_api(client, text: str, effort: str) -> Calls | None:
    response = client.beta.messages.create(
        model=MODEL,
        max_tokens=16000,
        system=SYSTEM,
        messages=[{"role": "user", "content": text}],
        output_config={"effort": effort, "format": {"type": "json_schema", "schema": SCHEMA}},
        # On a policy decline, retry on the model the API picks for that category.
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
    )
    if response.stop_reason == "refusal":
        category = response.stop_details.category if response.stop_details else None
        print(f"  refused ({category})", file=sys.stderr)
        return None
    if response.stop_reason == "max_tokens":
        print("  cut off at max_tokens", file=sys.stderr)
        return None
    body = next(b.text for b in response.content if b.type == "text")
    return Calls.model_validate_json(body)


def main() -> None:
    utf8_stdout()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path("data/scripts.jsonl"))
    ap.add_argument("--langs", default="ru,ro,ro-ru", help="comma-separated, from: " + ",".join(LANGS))
    ap.add_argument("--labels", default=",".join(LABELS))
    ap.add_argument("--rounds", type=int, default=1, help="requests per scenario and language")
    ap.add_argument("--calls-per-request", type=int, default=4)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--effort", default="medium", choices=["low", "medium", "high"])
    ap.add_argument("--limit", type=int, default=0, help="stop after this many requests (0 = all)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan and one prompt, call nothing")
    args = ap.parse_args()

    langs = [x for x in args.langs.split(",") if x]
    labels = [x for x in args.labels.split(",") if x]
    for x in langs:
        if x not in LANGS:
            ap.error(f"unknown language {x!r}")
    for x in labels:
        if x not in SCENARIOS:
            ap.error(f"unknown label {x!r}")

    done = {row["job"] for row in read_jsonl(args.out)}
    jobs = [
        (label, scenario, lang, r)
        for r in range(args.rounds)
        for label in labels
        for scenario in SCENARIOS[label]
        for lang in langs
        if job_key(label, scenario, lang, r) not in done
    ]
    if args.limit:
        jobs = jobs[: args.limit]
    calls = len(jobs) * args.calls_per_request
    print(f"{len(jobs)} requests to send ({len(done)} already done), ~{calls} calls, model {MODEL}, effort {args.effort}")
    if args.dry_run:
        if jobs:
            label, scenario, lang, r = jobs[0]
            print("\n--- system ---\n" + SYSTEM + "\n\n--- user ---\n" + prompt(label, scenario, lang, args.calls_per_request, r))
        return
    if not jobs:
        return

    import anthropic

    client = anthropic.Anthropic()
    lock = threading.Lock()
    written = failed = 0

    def run(job):
        label, scenario, lang, r = job
        return job, call_api(client, prompt(label, scenario, lang, args.calls_per_request, r), args.effort)

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(run, job) for job in jobs]
        for i, fut in enumerate(as_completed(futures), 1):
            try:
                (label, scenario, lang, r), result = fut.result()
            except (anthropic.APIError, ValidationError, json.JSONDecodeError) as e:
                failed += 1
                print(f"[{i}/{len(jobs)}] failed: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
                continue
            if result is None:
                failed += 1
                continue
            key = job_key(label, scenario, lang, r)
            rows = []
            for k, call in enumerate(result.calls):
                flags = sum(t.red_flag for t in call.turns)
                # A scam call must mark where it happens; an ordinary call must not.
                if (label == "none") != (flags == 0):
                    continue
                rows.append({
                    "id": f"{key}-{k}",
                    "job": key,
                    "label": label,
                    "lang": lang,
                    "scenario": scenario,
                    "summary": call.summary,
                    "turns": [t.model_dump() for t in call.turns],
                    "source": f"synthetic:{MODEL}",
                })
            with lock:
                append_jsonl(args.out, rows)
                written += len(rows)
            print(f"[{i}/{len(jobs)}] {label}/{lang}: {len(rows)} calls")
    print(f"done: {written} calls written to {args.out}, {failed} requests failed")


if __name__ == "__main__":
    main()
