"""Dev tool: enqueue audio files as transcription jobs and wait for the worker's results.

Creates a throwaway session for an existing user (the first one, or --user), inserts one
job per file, waits on LISTEN transcription_done, prints each transcript, then deletes the
session (cascade deletes its jobs). Never point this at production.

    python scripts/enqueue_test.py samples/ru_read_code.wav samples/ro_bank_code.wav --language ru
"""

import argparse
import os
import time
import uuid
from pathlib import Path

import psycopg
from psycopg.conninfo import make_conninfo


def dsn() -> str:
    return os.environ.get("DATABASE_URL") or make_conninfo(
        host=os.environ.get("DB_HOST", "localhost"),
        port=os.environ.get("DB_PORT", "5432"),
        user=os.environ.get("DB_USER", "escronet"),
        password=os.environ.get("DB_PASSWORD", "escronet"),
        dbname=os.environ.get("DB_NAME", "escronet"),
    )


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("files", nargs="+", type=Path)
    p.add_argument("--language", default="auto")
    p.add_argument("--user", help="user id (default: first user)")
    p.add_argument("--timeout", type=float, default=120)
    p.add_argument("--keep", action="store_true", help="keep the session and jobs afterwards")
    args = p.parse_args()

    # Two connections: psycopg only yields notifications on a connection that is idle in
    # notifies(); ones that arrive while it runs another query are not queued for it.
    with psycopg.connect(dsn(), autocommit=True) as conn, psycopg.connect(dsn(), autocommit=True) as listen:
        listen.execute("LISTEN transcription_done")
        user_id = args.user or conn.execute("SELECT id FROM users ORDER BY created_at LIMIT 1").fetchone()[0]
        session_id = str(uuid.uuid4())
        conn.execute(
            """INSERT INTO transcription_sessions (id, user_id, caller_hash, call_started_at, language)
               VALUES (%s, %s, 'test', now(), %s)""",
            (session_id, user_id, args.language),
        )
        pending: dict[str, Path] = {}
        started = time.perf_counter()
        for i, f in enumerate(args.files):
            fmt = "wav-pcm16" if f.suffix.lower() == ".wav" else "m4a-aac"
            job_id = conn.execute(
                """INSERT INTO transcription_jobs (session_id, chunk_index, audio, audio_format, language, deadline_at)
                   VALUES (%s, %s, %s, %s, %s, now() + interval '120 seconds') RETURNING id::text""",
                (session_id, i, f.read_bytes(), fmt, args.language),
            ).fetchone()[0]
            pending[job_id] = f
        print(f"session {session_id}: enqueued {len(pending)} job(s)")

        try:
            deadline = time.monotonic() + args.timeout
            while pending and time.monotonic() < deadline:
                # Failures don't NOTIFY: stop waiting for jobs that already ended badly.
                ended = conn.execute(
                    "SELECT id::text FROM transcription_jobs WHERE id = ANY(%s::uuid[]) AND status IN ('failed','expired')",
                    (list(pending),),
                ).fetchall()
                if len(ended) == len(pending):
                    break
                for n in listen.notifies(timeout=1.0, stop_after=1):
                    f = pending.pop(n.payload, None)
                    if f is None:
                        continue
                    row = conn.execute(
                        """SELECT status, transcript, audio IS NULL AS audio_cleared, result_language, locked_by,
                                  extract(epoch FROM finished_at - started_at)::float AS took,
                                  extract(epoch FROM started_at - enqueued_at)::float AS waited,
                                  classifier_score, classifier_category
                           FROM transcription_jobs WHERE id = %s""",
                        (n.payload,),
                    ).fetchone()
                    status, text, cleared, lang, worker, took, waited, cscore, ccat = row
                    verdict = f" classifier={cscore:.2f}/{ccat}" if cscore is not None else ""
                    print(f"  {f.name:18s} {status:11s} {worker:6s} lang={lang} waited={waited:5.2f}s "
                          f"took={took:5.2f}s audio_cleared={cleared}{verdict}  «{text}»")
            for job_id, f in pending.items():
                status, error = conn.execute(
                    "SELECT status, error FROM transcription_jobs WHERE id = %s", (job_id,)
                ).fetchone()
                print(f"  {f.name:22s} {status:11s} (no result) {error or ''}")
            print(f"total {time.perf_counter() - started:.1f}s")
        finally:
            if not args.keep:
                conn.execute("DELETE FROM transcription_sessions WHERE id = %s", (session_id,))


if __name__ == "__main__":
    main()
