"""Worker configuration, read from the environment (same DB_* names as the backend)."""

import os
import socket
from dataclasses import dataclass

from psycopg.conninfo import make_conninfo


def _env(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


@dataclass(frozen=True)
class Config:
    dsn: str
    worker_id: str
    model: str
    device: str  # "auto" | "cuda" | "cpu"
    compute_type: str  # "auto" picks int8_float32 on CUDA, int8 on CPU
    cpu_threads: int
    beam_size: int
    languages: tuple[str, ...]  # detection is restricted to these, first = fallback
    lease_seconds: int
    max_attempts: int
    poll_seconds: float
    model_dir: str | None
    log_level: str


def load() -> Config:
    dsn = os.environ.get("DATABASE_URL") or make_conninfo(
        host=_env("DB_HOST", "localhost"),
        port=_env("DB_PORT", "5432"),
        user=_env("DB_USER", "escronet"),
        password=_env("DB_PASSWORD", "escronet"),
        dbname=_env("DB_NAME", "escronet"),
        application_name="escronet-transcriber",
    )
    return Config(
        dsn=dsn,
        worker_id=_env("WORKER_ID", f"{socket.gethostname()}-{os.getpid()}")[:64],
        model=_env("WHISPER_MODEL", "small"),
        device=_env("WHISPER_DEVICE", "auto"),
        compute_type=_env("WHISPER_COMPUTE_TYPE", "auto"),
        cpu_threads=int(_env("WHISPER_CPU_THREADS", str(os.cpu_count() or 4))),
        beam_size=int(_env("WHISPER_BEAM_SIZE", "1")),
        languages=tuple(x.strip() for x in _env("WHISPER_LANGUAGES", "ru,ro,en").split(",") if x.strip()),
        lease_seconds=int(_env("JOB_LEASE_SECONDS", "60")),
        max_attempts=int(_env("JOB_MAX_ATTEMPTS", "2")),
        poll_seconds=float(_env("QUEUE_POLL_SECONDS", "2")),
        model_dir=os.environ.get("WHISPER_MODEL_DIR") or None,
        log_level=_env("LOG_LEVEL", "INFO"),
    )
