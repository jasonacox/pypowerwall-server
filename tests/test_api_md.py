"""
Keep API.md honest: every setting and every route must be documented.

API.md is the reference for all environment variables and URI routes. These
tests fail when a new Settings field or route is added without an API.md
entry, or when API.md names an environment variable the server doesn't have.
"""

import re
from pathlib import Path

from fastapi import routing

from app.config import Settings
from app.main import app

API_MD = (Path(__file__).resolve().parent.parent / "API.md").read_text()

# Read with os.getenv in app/config.py rather than declared on Settings
EXTRA_ENV_VARS = {"PW_CONFIG", "PW_GATEWAYS"}

# Legacy proxy variables API.md names as not read by the server
PROXY_ONLY_ENV_VARS = {
    "PW_FIRMWARE_CHECK_INTERVAL",
    "PW_SITE_ZERO_THRESHOLD",
    "PW_TEDAPI_API_VERSION",
    "PW_TEDAPI_AUTH_MODE",
}


def _setting_names():
    """Environment variable name of every Settings field that has one."""
    return {f.alias for f in Settings.model_fields.values() if f.alias}


def _route_paths():
    """Every registered path, with `{name:path}` converters shown as `{name}`.

    FastAPI 0.137.0+ keeps each included router as one `app.routes` entry with
    no `path`; `_iter_routes_with_context` expands it into route contexts. A
    context's own `path` is blank for WebSocket routes in some releases, so the
    prefixed path is read from its `starlette_route` when it has one. The
    public `iter_route_contexts` (0.137.2+) has the same WebSocket gap in its
    early releases, so it is only the fallback if the private helper goes away.
    """
    if hasattr(routing, "_iter_routes_with_context"):
        paths = [
            (getattr(ctx, "starlette_route", None) or ctx or route).path
            for route, ctx in routing._iter_routes_with_context(app.routes)
        ]
    elif hasattr(routing, "iter_route_contexts"):
        paths = [ctx.path for ctx in routing.iter_route_contexts(app.routes)]
    else:
        paths = [route.path for route in app.routes]
    # A blank path means this FastAPI changed shape again: fail, don't skip.
    assert all(path.startswith("/") for path in paths), f"Bad route paths: {paths}"
    return {re.sub(r"\{(\w+):\w+\}", r"{\1}", path) for path in paths}


def test_every_setting_documented():
    """Each Settings alias and extra env var appears in API.md in backticks."""
    missing = sorted(
        name for name in _setting_names() | EXTRA_ENV_VARS if f"`{name}`" not in API_MD
    )
    assert not missing, f"Settings missing from API.md: {missing}"


def test_every_route_documented():
    """Each registered route path appears in API.md in backticks."""
    missing = sorted(path for path in _route_paths() if f"`{path}`" not in API_MD)
    assert not missing, f"Routes missing from API.md: {missing}"


def test_no_unknown_env_vars_documented():
    """API.md names no PW_/MQTT_ variable the server doesn't know about."""
    documented = set(re.findall(r"`((?:PW|MQTT)_[A-Z0-9_]+)`", API_MD))
    known = _setting_names() | EXTRA_ENV_VARS | PROXY_ONLY_ENV_VARS
    unknown = sorted(documented - known)
    assert not unknown, f"API.md documents unknown variables: {unknown}"
