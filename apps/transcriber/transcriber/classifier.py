"""Scam classifier that scores each transcript in **shadow mode**: laya zero-shot
(CLASSIFIER=laya) or our fine-tuned model (CLASSIFIER=finetuned, tools/scam-classifier).

Its verdict is stored next to the regex result for comparison and never raises an alert:
measured zero-shot on our own ro/ru/en transcripts (tools/scam-classifier) it catches scam types
the patterns miss, but also flags ordinary calls (a courier at the door scored 0.98).
See docs/server-transcription.md#scam-classifier-shadow-mode. Never logs transcript text.

Runs on CPU (the GPU holds Whisper). A classifier that fails to load or to answer is
logged and skipped: it must never cost a transcript.
"""

import logging
import time
from dataclasses import dataclass

from .config import Config

log = logging.getLogger(__name__)

# Shorter transcripts carry no signal and score noisily.
MIN_WORDS = 3
# The text the model reads; a 15 s chunk is ~40 words, well under this.
MAX_CHARS = 2000

QUESTIONS = {
    "scam": {
        "type": "noul",
        "instructions": "This is a transcript of a phone call. Is the caller trying to scam the person, "
        "e.g. asking for an SMS code, card details, passwords, money transfers, or remote access?",
    },
    "kind": {
        "type": "choice",
        "instructions": "What is the caller asking for in this phone call?",
        "criteria": {
            "sms_code": "a verification code received by SMS",
            "card_or_password": "card number, CVV, PIN, password or login",
            "money_transfer": "send or move money, pay a fee, buy gift cards",
            "remote_access": "install an app or give remote access to the phone",
            "none": "an ordinary conversation, nothing suspicious",
        },
    },
}


@dataclass(frozen=True)
class Verdict:
    score: float  # probability that the call is a scam
    category: str  # one of QUESTIONS["kind"]["criteria"]
    ms: int


class Classifier:
    def __init__(self, predict, model: str) -> None:
        self._predict = predict  # text -> (score, category)
        self.model = model

    @staticmethod
    def load(cfg: Config) -> "Classifier | None":
        if cfg.classifier == "off":
            return None
        loaders = {"laya": _load_laya, "finetuned": _load_finetuned}
        if cfg.classifier not in loaders:
            log.warning("unknown CLASSIFIER=%r — classifier off", cfg.classifier)
            return None
        try:
            import torch

            torch.set_num_threads(cfg.classifier_threads)
            try:
                torch.set_num_interop_threads(1)
            except RuntimeError:  # already set in this process
                pass
            started = time.perf_counter()
            predict = loaders[cfg.classifier](cfg.classifier_model)
            predict("warm up")
            log.info("classifier loaded: %s (%s) in %.1fs (shadow mode)", cfg.classifier_model, cfg.classifier, time.perf_counter() - started)
            # The model id is stored with each verdict; keep it short.
            return Classifier(predict, cfg.classifier_model.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1][:32])
        except Exception:
            log.exception("classifier failed to load — transcribing without it")
            return None

    def classify(self, text: str) -> Verdict | None:
        if len(text.split()) < MIN_WORDS:
            return None
        started = time.perf_counter()
        try:
            score, category = self._predict(text[:MAX_CHARS])
        except Exception as e:
            log.warning("classifier failed (%s) — chunk left unscored", type(e).__name__)
            return None
        return Verdict(score=round(score, 4), category=category, ms=int((time.perf_counter() - started) * 1000))


def _load_laya(model: str):
    """laya's zero-shot questions (QUESTIONS above)."""
    import laya

    agent = laya.Agent(model)

    def predict(text: str) -> tuple[float, str]:
        answers = agent.predict(text, QUESTIONS)["answers"]
        return float(answers["scam"]["noul"]), str(answers["kind"]["choice"])

    return predict


def _load_finetuned(model: str):
    """A sequence classifier fine-tuned with tools/scam-classifier/train.py (a directory or HF id).

    Its labels are "none" plus the scam categories; the score is 1 - p(none).
    """
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    tok = AutoTokenizer.from_pretrained(model)
    net = AutoModelForSequenceClassification.from_pretrained(model).eval()
    labels = [net.config.id2label[i] for i in range(net.config.num_labels)]
    none = labels.index("none")

    @torch.inference_mode()
    def predict(text: str) -> tuple[float, str]:
        enc = tok(text, truncation=True, max_length=256, return_tensors="pt")
        probs = torch.softmax(net(**enc).logits[0].float(), dim=-1)
        top = int(probs.argmax())
        return float(1 - probs[none]), labels[top]

    return predict
