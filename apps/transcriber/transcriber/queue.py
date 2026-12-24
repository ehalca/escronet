"""Postgres queue operations on `transcription_jobs` (see docs/server-transcription.md).

Claiming uses `FOR UPDATE SKIP LOCKED`, so any number of workers can drain the same table.
Every write is guarded by `locked_by = <this worker> AND status = 'processing'`: if the
lease was taken back (reaper) or the row deleted (user opted out), the result is dropped.
"""

from dataclasses import dataclass

import psycopg
from psycopg.rows import dict_row

CLAIM_SQL = """
WITH next AS (
    SELECT id FROM transcription_jobs
    WHERE status = 'queued' AND deadline_at > now()
    ORDER BY priority DESC, enqueued_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
UPDATE transcription_jobs j
SET status = 'processing',
    attempts = j.attempts + 1,
    locked_by = %(worker)s,
    started_at = now(),
    updated_at = now(),
    lease_expires_at = now() + make_interval(secs => %(lease)s)
FROM next
WHERE j.id = next.id
RETURNING j.id::text AS id, j.session_id::text AS session_id, j.chunk_index, j.audio,
          j.audio_format, j.language, j.attempts,
          extract(epoch FROM now() - j.enqueued_at)::float AS waited_s
"""

COMPLETE_SQL = """
UPDATE transcription_jobs
SET status = 'transcribed', transcript = %(text)s, result_language = %(lang)s,
    classifier_score = %(cscore)s, classifier_category = %(ccat)s, classifier_model = %(cmodel)s,
    audio = NULL, error = NULL,
    lease_expires_at = NULL, finished_at = now(), updated_at = now()
WHERE id = %(id)s AND locked_by = %(worker)s AND status = 'processing'
"""

# Retry while attempts remain; on the last attempt give up and drop the audio.
FAIL_SQL = """
UPDATE transcription_jobs
SET status      = CASE WHEN attempts >= %(max)s OR %(permanent)s THEN 'failed' ELSE 'queued' END,
    audio       = CASE WHEN attempts >= %(max)s OR %(permanent)s THEN NULL ELSE audio END,
    finished_at = CASE WHEN attempts >= %(max)s OR %(permanent)s THEN now() ELSE NULL END,
    locked_by = NULL, lease_expires_at = NULL, error = %(error)s, updated_at = now()
WHERE id = %(id)s AND locked_by = %(worker)s AND status = 'processing'
RETURNING status
"""


@dataclass(frozen=True)
class Job:
    id: str
    session_id: str
    chunk_index: int
    audio: bytes | None
    audio_format: str
    language: str
    attempts: int
    waited_s: float


class Queue:
    def __init__(self, dsn: str, worker_id: str, lease_seconds: int, max_attempts: int) -> None:
        self.dsn = dsn
        self.worker_id = worker_id
        self.lease_seconds = lease_seconds
        self.max_attempts = max_attempts
        self._conn: psycopg.Connection | None = None
        self._listen: psycopg.Connection | None = None

    # ── connections ──────────────────────────────────────────────────────────

    def connect(self) -> None:
        # Autocommit: each statement (claim, complete, fail) is its own transaction.
        self._conn = psycopg.connect(self.dsn, autocommit=True, row_factory=dict_row)
        self._listen = psycopg.connect(self.dsn, autocommit=True)
        self._listen.execute("LISTEN transcription_jobs")

    def close(self) -> None:
        for conn in (self._conn, self._listen):
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
        self._conn = self._listen = None

    @property
    def connected(self) -> bool:
        return self._conn is not None and not self._conn.closed and self._listen is not None and not self._listen.closed

    # ── queue operations ─────────────────────────────────────────────────────

    def claim(self) -> Job | None:
        assert self._conn is not None
        row = self._conn.execute(CLAIM_SQL, {"worker": self.worker_id, "lease": self.lease_seconds}).fetchone()
        if row is None:
            return None
        audio = row["audio"]
        return Job(
            id=row["id"],
            session_id=row["session_id"],
            chunk_index=row["chunk_index"],
            audio=bytes(audio) if audio is not None else None,
            audio_format=row["audio_format"],
            language=row["language"],
            attempts=row["attempts"],
            waited_s=row["waited_s"],
        )

    def complete(
        self, job: Job, text: str, language: str | None,  # None: language not settled, see main.py
        verdict: tuple[float, str, str] | None = None,  # (score, category, model), shadow classifier
    ) -> bool:
        assert self._conn is not None
        score, category, model = verdict or (None, None, None)
        cur = self._conn.execute(
            COMPLETE_SQL,
            {"id": job.id, "worker": self.worker_id, "text": text, "lang": language,
             "cscore": score, "ccat": category, "cmodel": model},
        )
        return cur.rowcount == 1

    def fail(self, job: Job, error: str, permanent: bool = False) -> str | None:
        """Returns the new status ('queued' = will retry, 'failed'), or None if the lease was lost."""
        assert self._conn is not None
        row = self._conn.execute(
            FAIL_SQL,
            {"id": job.id, "worker": self.worker_id, "max": self.max_attempts,
             "permanent": permanent, "error": error[:500]},
        ).fetchone()
        return row["status"] if row else None

    def wait_for_jobs(self, timeout: float) -> None:
        """Block until a `transcription_jobs` NOTIFY arrives or the timeout passes."""
        assert self._listen is not None
        for _ in self._listen.notifies(timeout=timeout, stop_after=1):
            pass
