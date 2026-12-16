"""
Shared authentication helpers for API routers.

Control (write) operations across all routers are gated by PW_CONTROL_SECRET.
Keeping the check in one place ensures every write surface enforces the same
rules — see the "no unauthenticated writes" principle in AGENTS.md.
"""
import hmac
import logging
import secrets
from typing import Optional

from fastapi import Header, HTTPException

from app.config import settings

logger = logging.getLogger(__name__)

# Per-process bootstrap token for the read-only /logs page when no persistent
# admin token (PW_CONTROL_SECRET) is configured.  Mirrors the setup wizard's
# admin-token model; the two can share one token once the setup branch lands.
_LOGS_TOKEN: Optional[str] = None


def initialize_logs_auth() -> None:
    """Generate the per-process logs token once when no control secret exists."""
    global _LOGS_TOKEN
    if settings.control_secret:
        _LOGS_TOKEN = None
        return
    if _LOGS_TOKEN is None:
        _LOGS_TOKEN = secrets.token_urlsafe(32)
        logger.warning(
            "Logs page access token: %s (set PW_CONTROL_SECRET to use a "
            "persistent admin token instead)",
            _LOGS_TOKEN,
        )


def logs_auth_token() -> Optional[str]:
    """Current logs bootstrap token, if PW_CONTROL_SECRET is not configured."""
    global _LOGS_TOKEN
    if settings.control_secret:
        return None
    if _LOGS_TOKEN is None:
        _LOGS_TOKEN = secrets.token_urlsafe(32)
        logger.warning(
            "Logs page access token: %s (set PW_CONTROL_SECRET to use a "
            "persistent admin token instead)",
            _LOGS_TOKEN,
        )
    return _LOGS_TOKEN


def verify_logs_token(token: Optional[str]) -> bool:
    """Constant-time check against PW_CONTROL_SECRET or the logs bootstrap token."""
    if not token:
        return False
    expected = settings.control_secret or logs_auth_token()
    if not expected:
        return False
    return hmac.compare_digest(token.encode("utf-8"), expected.encode("utf-8"))


def bearer_token(authorization: Optional[str]) -> Optional[str]:
    """The token in an Authorization header: "Bearer <token>" or the bare token."""
    if not authorization:
        return None
    if authorization.startswith("Bearer "):
        return authorization[len("Bearer "):]
    return authorization


def token_matches(token: Optional[str]) -> bool:
    """Constant-time check of a control token against PW_CONTROL_SECRET.

    Compares bytes: hmac.compare_digest raises TypeError on non-ASCII str,
    which would turn a bad token into an HTTP 500.
    """
    secret = settings.control_secret
    if not token or not secret:
        return False
    return hmac.compare_digest(token.encode("utf-8"), secret.encode("utf-8"))


def verify_control_token(authorization: Optional[str] = Header(None)):
    """Verify control token for authenticated operations."""
    if not settings.control_enabled or not settings.control_secret:
        raise HTTPException(status_code=403, detail="Control features not enabled")

    if not authorization:
        raise HTTPException(status_code=401, detail="Authorization header required")

    if not token_matches(bearer_token(authorization)):
        raise HTTPException(status_code=401, detail="Invalid control token")

    return True
