"""Lightweight centralized logging, global error aggregation, and per-job log persistence."""
from __future__ import annotations

from contextlib import contextmanager
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import sys
import threading
import time
from typing import Any, Iterator

LOG_FORMAT = "%(asctime)s | %(levelname)-7s | pid=%(process)d | %(name)s | %(message)s"
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"
_NOISY_LOGGERS = ("httpx", "httpcore", "urllib3", "asyncio", "ezdxf")
_HOOKS_INSTALLED = False


class _SafeRotatingFileHandler(RotatingFileHandler):
    """RotatingFileHandler that tolerates Windows cross-process rollover locks."""

    def doRollover(self) -> None:
        try:
            super().doRollover()
        except OSError:
            pass


def resolve_log_dir(log_dir: Path | str | None = None) -> Path:
    """Resolve global log directory: explicit arg > FLOWCHIP_LOG_DIR > <FLOWCHIP_DATA>/logs > ./logs."""
    if log_dir is not None:
        return Path(log_dir)
    env_dir = os.getenv("FLOWCHIP_LOG_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    try:
        from backend.storage import root

        return root() / "logs"
    except Exception:
        return Path("logs")


def _parse_level(level: str | int | None) -> int:
    if isinstance(level, int):
        return level
    raw = (level or os.getenv("FLOWCHIP_LOG_LEVEL") or "INFO").strip().upper()
    return getattr(logging, raw, logging.INFO)


def install_exception_hooks() -> None:
    """Capture uncaught main-thread and worker-thread exceptions into logging."""
    global _HOOKS_INSTALLED
    if _HOOKS_INSTALLED:
        return
    _HOOKS_INSTALLED = True

    orig_sys_hook = sys.excepthook

    def _sys_excepthook(exc_type, exc_value, exc_tb):
        if issubclass(exc_type, KeyboardInterrupt):
            orig_sys_hook(exc_type, exc_value, exc_tb)
            return
        logging.getLogger("flowchip.uncaught").critical(
            "Uncaught exception", exc_info=(exc_type, exc_value, exc_tb)
        )
        orig_sys_hook(exc_type, exc_value, exc_tb)

    sys.excepthook = _sys_excepthook

    if hasattr(threading, "excepthook"):
        orig_thread_hook = threading.excepthook

        def _thread_excepthook(args):
            if issubclass(args.exc_type, KeyboardInterrupt):
                orig_thread_hook(args)
                return
            logging.getLogger("flowchip.uncaught").critical(
                "Uncaught exception in thread %s",
                getattr(args.thread, "name", "unknown"),
                exc_info=(args.exc_type, args.exc_value, args.exc_traceback),
            )
            orig_thread_hook(args)

        threading.excepthook = _thread_excepthook


def setup_logging(
    service: str = "flowchip",
    *,
    log_dir: Path | str | None = None,
    level: str | int | None = None,
    max_bytes: int = 10 * 1024 * 1024,
    backup_count: int = 5,
    error_log_name: str = "errors.log",
    quiet_third_party: bool = True,
) -> Path:
    """Configure stderr console + rotating service log + centralized ERROR-only log."""
    target_dir = resolve_log_dir(log_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    log_path = target_dir / f"{service}.log"
    error_path = target_dir / error_log_name

    log_level = _parse_level(level)
    formatter = logging.Formatter(LOG_FORMAT, datefmt=DATE_FORMAT)

    root_logger = logging.getLogger()
    root_logger.setLevel(log_level)

    for handler in list(root_logger.handlers):
        root_logger.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass

    console_handler = logging.StreamHandler(sys.stderr)
    console_handler.setLevel(log_level)
    console_handler.setFormatter(formatter)

    service_handler = _SafeRotatingFileHandler(
        log_path,
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    service_handler.setLevel(log_level)
    service_handler.setFormatter(formatter)

    error_handler = _SafeRotatingFileHandler(
        error_path,
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    error_handler.setLevel(logging.ERROR)
    error_handler.setFormatter(formatter)

    root_logger.addHandler(console_handler)
    root_logger.addHandler(service_handler)
    root_logger.addHandler(error_handler)

    for framework_logger in ("uvicorn.error", "fastapi"):
        fl = logging.getLogger(framework_logger)
        fl.propagate = True

    if quiet_third_party and log_level > logging.DEBUG:
        for name in _NOISY_LOGGERS:
            logging.getLogger(name).setLevel(logging.WARNING)

    install_exception_hooks()
    return log_path


def install_fastapi_error_logging(app: Any) -> None:
    """Attach HTTP error & unhandled exception logging middleware to a FastAPI app."""
    api_log = logging.getLogger("flowchip.http")

    @app.middleware("http")
    async def _log_http_errors(request, call_next):
        start = time.monotonic()
        try:
            response = await call_next(request)
        except Exception:
            elapsed_ms = (time.monotonic() - start) * 1000
            api_log.exception(
                "Unhandled HTTP exception: %s %s (%.1fms)",
                request.method,
                request.url.path,
                elapsed_ms,
            )
            raise

        elapsed_ms = (time.monotonic() - start) * 1000
        if response.status_code >= 500:
            api_log.error(
                "HTTP %s: %s %s (%.1fms)",
                response.status_code,
                request.method,
                request.url.path,
                elapsed_ms,
            )
        elif response.status_code >= 400:
            log_fn = api_log.error if request.url.path.startswith("/api/compute") else api_log.warning
            log_fn(
                "HTTP %s: %s %s (%.1fms)",
                response.status_code,
                request.method,
                request.url.path,
                elapsed_ms,
            )
        return response


@contextmanager
def job_log_context(job_dir: Path, filename: str = "job.log") -> Iterator[Path]:
    """Attach an exclusive per-job FileHandler for the duration of a single job."""
    job_dir.mkdir(parents=True, exist_ok=True)
    log_path = job_dir / filename
    handler = logging.FileHandler(log_path, mode="a", encoding="utf-8")
    handler.setLevel(logging.DEBUG)
    handler.setFormatter(logging.Formatter(LOG_FORMAT, datefmt=DATE_FORMAT))

    root_logger = logging.getLogger()
    root_logger.addHandler(handler)
    try:
        yield log_path
    finally:
        root_logger.removeHandler(handler)
        try:
            handler.flush()
            handler.close()
        except Exception:
            pass


def tail_text(path: Path, *, max_lines: int = 60, max_chars: int = 2500) -> str:
    """Safely read the tail of a log file (e.g. solver.log) for diagnostics."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size <= 0:
            return ""
        content = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""
    lines = [line.rstrip() for line in content.splitlines() if line.strip()]
    if not lines:
        return ""
    snippet = "\n".join(lines[-max_lines:])
    return snippet[-max_chars:]