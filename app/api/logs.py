"""Server log viewer API.

Routes prefixed with ``/api/logs``.

- ``GET /api/logs`` returns recent in-memory log records captured by
  :mod:`app.core.log_buffer`, plus a cursor for incremental polling.

Authentication is the admin token: ``PW_CONTROL_SECRET`` when configured,
otherwise the per-process ``Logs page access token`` printed once in the
server startup log.  Clients send it as ``X-PW-Admin-Token``,
``X-PW-Setup-Token`` or ``Authorization: Bearer <token>``.  Logs can contain
sensitive data, so this surface is never unauthenticated.

This endpoint is read-only.  It only exposes the bounded in-memory buffer of
the worker that served the request; it does not read files or the Docker
socket and does not persist anything.
"""

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response

from app.api.auth import bearer_token, verify_logs_token
from app.core.log_buffer import LEVEL_RANK, get_log_handler

router = APIRouter()


async def require_logs_auth(
    authorization: Optional[str] = Header(None),
    x_pw_admin_token: Optional[str] = Header(None),
    x_pw_setup_token: Optional[str] = Header(None),
) -> bool:
    """Require the admin token for every log viewer request."""
    token = x_pw_admin_token or x_pw_setup_token or bearer_token(authorization)
    if not verify_logs_token(token):
        raise HTTPException(status_code=401, detail="Valid admin token required")
    return True


@router.get("", dependencies=[Depends(require_logs_auth)])
async def get_logs(
    response: Response,
    since: Optional[int] = Query(
        None,
        ge=0,
        description="Last sequence number already seen; omit for the latest entries.",
    ),
    limit: int = Query(200, ge=1, le=1000),
    level: Optional[str] = Query(
        None, description="Minimum level: DEBUG, INFO, WARNING, ERROR or CRITICAL."
    ),
    process_id: Optional[str] = Query(
        None,
        max_length=64,
        description=(
            "Process ID from the previous response; a mismatch returns a full "
            "snapshot with reset=true."
        ),
    ),
) -> Dict[str, Any]:
    """Return buffered server logs and the next polling cursor.

    Args:
        response: FastAPI response used to set no-store caching.
        since: Last sequence number the client saw; omit for the latest records.
        limit: Maximum number of records to return (1-1000).
        level: Optional minimum level name.
        process_id: Previous response's process_id; mismatch forces a reset.

    Returns:
        Dict with entries, cursor fields, reset/dropped counters, worker
        metadata and a random per-process id for restart detection.

    ``reset`` is true when the client had no cursor, its cursor no longer
    fits the buffer, or its ``process_id`` differs from this process
    (entries dropped, process restarted, or a different worker answered).
    ``dropped`` reports how many older records fell out of the buffer before
    this response.  The buffer is per-process and resets on restart.
    """
    level_name = level.strip().upper() if level else None
    if level_name == "":
        level_name = None
    if level_name is not None and level_name not in LEVEL_RANK:
        raise HTTPException(
            status_code=400,
            detail="Invalid level; use DEBUG, INFO, WARNING, ERROR or CRITICAL",
        )
    response.headers["Cache-Control"] = "no-store"
    return get_log_handler().get_entries(
        since=since,
        limit=limit,
        level=level_name,
        client_process_id=process_id,
    )
