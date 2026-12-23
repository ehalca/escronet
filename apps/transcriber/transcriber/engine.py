"""faster-whisper wrapper. Never logs transcript text."""

import io
import logging
import time
from dataclasses import dataclass

import ctranslate2
import numpy as np
from faster_whisper import WhisperModel, decode_audio

from .config import Config

log = logging.getLogger(__name__)

# Below this mean segment log-probability a language-hinted result is likely wrong
# (the caller speaks another language than the app UI); retry once with auto-detect.
LOW_LOGPROB = -1.0

# Whisper's well-known hallucinations on noise/silence (subtitle credits from its training
# data). A chunk whose whole transcript is one of these is treated as empty.
HALLUCINATIONS = {
    "thank you for watching",
    "thanks for watching",
    "thank you",
    "see you next time",
    "subscribe to the channel",
    "продолжение следует",
    "спасибо за просмотр",
    "субтитры сделал dimatorzok",
    "субтитры создавал dimatorzok",
    "редактор субтитров а.семкин корректор а.егорова",
    "mulțumesc pentru vizionare",
    "abonează-te",
}


@dataclass(frozen=True)
class Result:
    text: str
    language: str  # the language Whisper decoded in
    language_probability: float  # detection confidence; 1.0 when the language was given
    avg_logprob: float
    speech_seconds: float
    detected: bool  # language detection ran (job language "auto", or hint looked wrong)


def _normalize(text: str) -> str:
    return " ".join(text.lower().strip(" .!?…\"'").split())


class Engine:
    def __init__(self, cfg: Config) -> None:
        device = cfg.device
        if device == "auto":
            device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
        compute_type = cfg.compute_type
        if compute_type == "auto":
            compute_type = "int8_float32" if device == "cuda" else "int8"

        started = time.perf_counter()
        self.model = WhisperModel(
            cfg.model,
            device=device,
            compute_type=compute_type,
            cpu_threads=cfg.cpu_threads,
            download_root=cfg.model_dir,
        )
        self.beam_size = cfg.beam_size
        self.languages = cfg.languages
        self.description = f"{cfg.model} on {device} ({compute_type})"
        log.info("model loaded: %s in %.1fs", self.description, time.perf_counter() - started)

    def _detect(self, audio: np.ndarray) -> tuple[str, float]:
        """Detect the language, choosing only among the supported ones.

        Never let Whisper pick freely: a misdetection (e.g. Ukrainian for Russian) or a
        forced wrong language makes it *translate* instead of transcribe, and the scam
        patterns only exist for the supported languages.
        """
        _, _, probs = self.model.detect_language(audio, vad_filter=True)
        allowed = [(lang, p) for lang, p in probs if lang in self.languages]
        if not allowed:
            return self.languages[0], 0.0
        return max(allowed, key=lambda lp: lp[1])

    def _run(self, audio: np.ndarray, language: str):
        segments, info = self.model.transcribe(
            audio,
            language=language,
            beam_size=self.beam_size,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        segs = list(segments)  # generator: decoding happens here
        text = " ".join(s.text.strip() for s in segs).strip()
        if _normalize(text) in HALLUCINATIONS:
            text = ""
        logprob = sum(s.avg_logprob for s in segs) / len(segs) if segs else float("-inf")
        return text, info, logprob

    def transcribe(self, audio_bytes: bytes, language: str) -> Result:
        """`language` is "auto" (detect among the supported languages) or a code to force.

        The backend sends "auto" until a chunk reports a settled language (`result_language`,
        set by the worker only for a confident detection), then forces that language.
        """
        audio = decode_audio(io.BytesIO(audio_bytes), sampling_rate=16000)
        detected = language == "auto" or language not in self.languages
        lang, prob = self._detect(audio) if detected else (language, 1.0)
        text, info, logprob = self._run(audio, lang)

        # Safety net for a wrong forced language: garbage or nothing despite speech.
        has_speech = (info.duration_after_vad or 0) > 0.5
        if not detected and has_speech and (not text or logprob < LOW_LOGPROB):
            lang2, prob2 = self._detect(audio)
            detected = True
            if lang2 != lang:
                text2, info2, logprob2 = self._run(audio, lang2)
                if text2 and (not text or logprob2 > logprob):
                    text, info, logprob, lang, prob = text2, info2, logprob2, lang2, prob2

        return Result(
            text=text,
            language=lang,
            language_probability=float(prob),
            avg_logprob=logprob,
            speech_seconds=float(info.duration_after_vad or 0),
            detected=detected,
        )
