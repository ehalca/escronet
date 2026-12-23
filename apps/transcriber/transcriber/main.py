"""Worker loop: claim → transcribe → write result; sleep on LISTEN when the queue is empty."""

import logging
import signal
import time

import psycopg

from . import config
from .classifier import Classifier
from .engine import Engine
from .queue import Job, Queue

log = logging.getLogger("transcriber")


class Worker:
    def __init__(self, cfg: config.Config, engine: Engine, classifier: Classifier | None = None) -> None:
        self.cfg = cfg
        self.engine = engine
        self.classifier = classifier
        self.queue = Queue(cfg.dsn, cfg.worker_id, cfg.lease_seconds, cfg.max_attempts)
        self.stopping = False

    def stop(self, *_args) -> None:
        if not self.stopping:
            log.info("stop requested — finishing the current job")
        self.stopping = True

    def run(self) -> None:
        backoff = 1.0
        while not self.stopping:
            try:
                if not self.queue.connected:
                    self.queue.connect()
                    log.info("connected; worker_id=%s", self.cfg.worker_id)
                    backoff = 1.0

                job = self.queue.claim()
                if job is None:
                    self.queue.wait_for_jobs(self.cfg.poll_seconds)
                    continue
                self.process(job)

            except psycopg.errors.UndefinedTable:
                log.warning("transcription_jobs does not exist yet (migrations pending?) — retrying in 10s")
                self.queue.close()
                self._sleep(10)
            except psycopg.OperationalError as e:
                log.warning("database unavailable (%s) — reconnecting in %.0fs", type(e).__name__, backoff)
                self.queue.close()
                self._sleep(backoff)
                backoff = min(backoff * 2, 30)
        self.queue.close()
        log.info("stopped")

    def process(self, job: Job) -> None:
        if not job.audio:
            self.queue.fail(job, "no audio", permanent=True)
            log.warning("job=%s chunk=%d has no audio — failed", job.id, job.chunk_index)
            return

        started = time.perf_counter()
        try:
            result = self.engine.transcribe(job.audio, job.language)
        except Exception as e:  # decoding error, CUDA error, …
            status = self.queue.fail(job, f"{type(e).__name__}: {e}")
            log.exception("job=%s chunk=%d attempt=%d failed → %s", job.id, job.chunk_index, job.attempts, status)
            return
        took = time.perf_counter() - started

        verdict = self.classifier.classify(result.text) if self.classifier and result.text else None
        # result_language is what the backend forces on the session's next chunks, and a wrong
        # forced language makes Whisper translate. So report a detected language only when the
        # detection is sure: a short or quiet first chunk (Romanian heard as English, say) would
        # otherwise spoil the rest of the call. Unsure → NULL → the next chunk detects again.
        settled = not result.detected or (
            bool(result.text)
            and result.language_probability >= self.cfg.lock_probability
            and result.speech_seconds >= self.cfg.lock_speech_seconds
        )
        if not self.queue.complete(
            job, result.text, result.language if settled else None,
            (verdict.score, verdict.category, self.classifier.model) if verdict else None,
        ):
            log.warning("job=%s lease lost (requeued or deleted) — result dropped", job.id)
            return
        # Never log transcript content: only sizes and timings.
        log.info(
            "job=%s session=%s chunk=%d waited=%.1fs took=%.2fs lang=%s(%.2f)%s speech=%.1fs chars=%d%s",
            job.id, job.session_id, job.chunk_index, job.waited_s, took,
            result.language, result.language_probability,
            (" detected" if settled else " detected unsure") if result.detected else "",
            result.speech_seconds, len(result.text),
            f" classifier={verdict.score:.2f}/{verdict.category} in {verdict.ms}ms" if verdict else "",
        )

    def _sleep(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while not self.stopping and time.monotonic() < deadline:
            time.sleep(0.2)


def main() -> None:
    cfg = config.load()
    logging.basicConfig(
        level=cfg.log_level,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    # faster-whisper logs at INFO per call (VAD stats, detected language); keep it quiet.
    for noisy in ("faster_whisper", "httpx", "httpx2", "huggingface_hub", "transformers", "laya", "vegaml"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    engine = Engine(cfg)
    worker = Worker(cfg, engine, Classifier.load(cfg))
    signal.signal(signal.SIGTERM, worker.stop)
    signal.signal(signal.SIGINT, worker.stop)
    worker.run()
