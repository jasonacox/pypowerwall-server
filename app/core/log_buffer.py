"""Bounded in-memory ring buffer for the browser log viewer.

The server's authoritative logs stay on stderr/stdout, where Docker or the
service manager collects them.  This module adds a *second*, read-only sink:
a logging handler that keeps the most recent records in memory so the /logs
page can show them without shelling out to ``docker logs``.

Design notes:

- Per-process and volatile: the buffer belongs to one Python process and is
  lost on restart.  With several uvicorn/Gunicorn workers, each worker has
  its own buffer, so a browser poll can see only the worker that served it.
- Bounded: at most ``maxlen`` entries and capped message/traceback sizes keep
  memory use predictable even under a log flood.
- Passive: it never replaces the existing stderr handlers, never writes to
  disk and never raises into the logging pipeline.
- Admin-sensitive: records can contain email addresses, site IDs, gateway
  hosts and tracebacks.  The /api/logs endpoint gates access with the admin
  token (see app.api.auth).
"""

from __future__ import annotations

import logging
import os
import re
import secrets
import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Optional

BUFFER_MAX_ENTRIES = 1000
MAX_LOGGER_CHARS = 256
MAX_MESSAGE_CHARS = 8192
MAX_EXC_CHARS = 16384
LEVEL_RANK = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARNING": logging.WARNING,
    "ERROR": logging.ERROR,
    "CRITICAL": logging.CRITICAL,
}
# Bootstrap-token lines are intentionally printed to the container log so an
# operator can sign in once.  Never mirror them into the in-app buffer: a
# log viewer token should not be readable from inside the log viewer itself.
_TOKEN_LINE_PREFIXES = (
    "Logs page access token:",
    "Setup wizard access token:",
)


def _safe_text(text: str) -> str:
    """Replace unpaired surrogates so the JSON response always encodes."""
    try:
        return text.encode("utf-8", "replace").decode("utf-8")
    except Exception:
        return str(text)


def _truncate(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + "\n... [truncated]"


def _format_exception(record: logging.LogRecord) -> Optional[str]:
    parts: List[str] = []
    if record.exc_info:
        try:
            parts.append(logging.Formatter().formatException(record.exc_info))
        except Exception:
            pass
    if record.stack_info:
        try:
            parts.append(logging.Formatter().formatStack(record.stack_info))
        except Exception:
            pass
    if not parts:
        return None
    return _truncate(_safe_text("\n".join(parts)), MAX_EXC_CHARS)


class LogBufferHandler(logging.Handler):
    """Keep recent log records in a bounded, thread-safe deque."""

    def __init__(self, maxlen: int = BUFFER_MAX_ENTRIES) -> None:
        super().__init__()
        self.maxlen = maxlen
        # Random per-handler identity. A container restart often keeps the
        # same OS PID, so clients must use this id to notice a new process and
        # reload the whole buffer instead of continuing with an old cursor.
        self.process_id = secrets.token_hex(8)
        self._entries: Deque[Dict[str, Any]] = deque(maxlen=maxlen)
        self._lock = threading.Lock()
        self._next_seq = 1

    def emit(self, record: logging.LogRecord) -> None:
        """Copy one log record into the ring buffer, ignoring capture errors."""
        try:
            try:
                message = record.getMessage()
            except Exception:
                message = str(record.msg)

            if message.startswith(_TOKEN_LINE_PREFIXES):
                return
            # Debug HTTP access logs would otherwise show the viewer's own
            # polling request every two seconds.
            if record.name == "uvicorn.access" and re.search(
                r"/api/logs(?=[?/\s]|$)", message
            ):
                return

            entry = {
                "seq": 0,
                "time": datetime.fromtimestamp(
                    record.created, tz=timezone.utc
                ).isoformat(timespec="milliseconds"),
                "level": _safe_text(record.levelname),
                "logger": _truncate(_safe_text(record.name), MAX_LOGGER_CHARS),
                "message": _truncate(_safe_text(message), MAX_MESSAGE_CHARS),
                "exc": _format_exception(record),
            }
            with self._lock:
                entry["seq"] = self._next_seq
                self._next_seq += 1
                self._entries.append(entry)
        except Exception:
            # A broken log capture must never break the application or cause
            # logging to print a traceback into the real container log.
            pass

    def clear(self) -> None:
        """Drop all buffered records and reset the sequence counter."""
        with self._lock:
            self._entries.clear()
            self._next_seq = 1

    def get_entries(
        self,
        since: Optional[int] = None,
        limit: int = 200,
        level: Optional[str] = None,
        client_process_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Return a snapshot plus a cursor for the next poll.

        Args:
            since: Last sequence number the client saw, or None for the latest.
            limit: Maximum number of records to return.
            level: Minimum level name (DEBUG..CRITICAL), or None for all.
            client_process_id: Process ID from the client's previous response.
                A mismatch means the buffer restarted and forces a full
                snapshot with reset=True, even when the old cursor still fits
                the new sequence range.

        Returns:
            Dict with entries, next/oldest/latest sequence numbers, reset and
            dropped counters, buffer metadata, worker PID and the random
            per-handler process_id.
        """
        with self._lock:
            entries = list(self._entries)
            latest_seq = self._next_seq - 1
        oldest_seq = entries[0]["seq"] if entries else 0
        threshold = LEVEL_RANK.get((level or "").upper()) if level else None

        def matches(entry: Dict[str, Any]) -> bool:
            if threshold is None:
                return True
            return LEVEL_RANK.get(entry["level"], 0) >= threshold

        reset = False
        dropped = 0
        process_mismatch = (
            bool(client_process_id) and client_process_id != self.process_id
        )
        if since is None or process_mismatch:
            reset = True
            matched = [entry for entry in entries if matches(entry)]
            selected = matched[-limit:]
            next_seq = latest_seq
        elif since > latest_seq or (entries and since < oldest_seq - 1):
            reset = True
            if entries and since <= latest_seq and since < oldest_seq - 1:
                dropped = oldest_seq - since - 1
            matched = [entry for entry in entries if matches(entry)]
            selected = matched[-limit:]
            next_seq = latest_seq
        else:
            pending = [entry for entry in entries if entry["seq"] > since]
            matched = [entry for entry in pending if matches(entry)]
            if len(matched) > limit:
                selected = matched[:limit]
                next_seq = selected[-1]["seq"]
            else:
                selected = matched
                # Advance past non-matching records too, otherwise a filter
                # would leave the cursor stuck on the same ignored entries.
                next_seq = latest_seq

        return {
            "entries": [dict(entry) for entry in selected],
            "next_seq": next_seq,
            "oldest_seq": oldest_seq,
            "latest_seq": latest_seq,
            "reset": reset,
            "dropped": dropped,
            "buffered": len(entries),
            "buffer_size": self.maxlen,
            "pid": os.getpid(),
            "process_id": self.process_id,
        }


# Process-wide singleton and installation helper.  Uvicorn's own loggers do
# not propagate to the root logger, so they need the handler directly.  In
# uvicorn's default config, "uvicorn.error" propagates into "uvicorn", which
# owns the stderr handler; attaching to "uvicorn" captures both once.
_handler = LogBufferHandler()
_install_lock = threading.Lock()


def get_log_handler() -> LogBufferHandler:
    """Return the process-wide handler (mainly for tests)."""
    return _handler


def reset_log_buffer() -> None:
    """Clear buffered records (used by tests)."""
    _handler.clear()


def install_log_capture() -> None:
    """Attach the ring-buffer handler idempotently.

    Called at import time and again during lifespan startup: ``uvicorn.run()``
    applies its logging config after importing the app and can replace the
    handlers on the uvicorn loggers.  Existing stderr handlers are untouched.
    """
    with _install_lock:
        loggers = (
            logging.getLogger(),
            logging.getLogger("uvicorn"),
            logging.getLogger("uvicorn.access"),
        )
        for logger in loggers:
            if _handler not in logger.handlers:
                logger.addHandler(_handler)
