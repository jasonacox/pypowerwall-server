"""Setup wizard API endpoints.

This is an explicit admin/configuration surface, not a cache-first monitoring
path. Read-only diagnostics (test-connection, network-status, v1r/clients and
v1r/register/status) may make live, bounded gateway or Tesla Cloud calls because
they verify credentials, connectivity or on-demand key state. They run through
``run_in_threadpool`` with the setup-core timeouts and gateway serialization, and
must not issue control, MQTT or key-removal commands. All monitoring endpoints
remain cache-first.
"""

import logging
import threading
import time
from typing import Any, Dict, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers

from app.api.auth import bearer_token
from app.core.setup import (
    apply_setup_request,
    get_setup_schema,
    get_setup_status,
    load_existing_config,
    test_gateway_connection,
    validate_setup_request,
    verify_setup_token,
    auth_status,
    cloud_auth_complete,
    cloud_auth_site,
    cloud_auth_start,
    cloud_auth_use,
    delete_setup_config,
    env_import_activate,
    env_import_preview,
    import_auth_file,
    import_auth_tokens,
    fleet_generate_key,
    fleet_setup_complete,
    fleet_setup_site,
    fleet_setup_start,
    gateway_network_status,
    scan_gateways,
    write_setup_yaml,
    v1r_authorized_clients,
    v1r_auth_file,
    v1r_key,
    v1r_register,
    v1r_registration_status,
    v1r_remove_authorized_client,
)
from app.models.setup import (
    SetupAuthFileRequest,
    SetupAuthFileResult,
    SetupAuthTokensRequest,
    SetupAuthTokensResult,
    SetupAuthRequest,
    SetupAuthorizedClientsResult,
    SetupCloudAuthCompleteRequest,
    SetupCloudAuthCompleteResult,
    SetupCloudAuthStartRequest,
    SetupCloudAuthStartResult,
    SetupCloudAuthUseRequest,
    SetupCloudSiteRequest,
    SetupCloudSiteResult,
    SetupConfigureRequest,
    SetupConfigureResult,
    SetupDeleteConfigRequest,
    SetupDeleteConfigResult,
    SetupDiagnosticResult,
    SetupEnvImportRequest,
    SetupEnvImportResult,
    SetupFleetCompleteRequest,
    SetupFleetCompleteResult,
    SetupFleetKeyRequest,
    SetupFleetKeyResult,
    SetupFleetSiteRequest,
    SetupFleetSiteResult,
    SetupFleetStartRequest,
    SetupFleetStartResult,
    SetupGatewayInput,
    SetupKeyRequest,
    SetupNetworkStatusResult,
    SetupRemoveAuthorizedClientRequest,
    SetupRemoveAuthorizedClientResult,
    SetupScanRequest,
    SetupScanResult,
    SetupStatus,
    SetupV1rAuthFileRequest,
    SetupV1rAuthFileResult,
    SetupV1rRegisterRequest,
    SetupV1rResult,
    SetupV1rStatusRequest,
    SetupValidationResult,
)

logger = logging.getLogger(__name__)

_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: Dict[str, tuple[float, int]] = {}
_RATE_LIMIT = 120
_RATE_WINDOW = 60.0
# JSON escaping can expand the 256 KiB auth-file content limit; keep enough
# room for that payload while still bounding unauthenticated/administrative
# request bodies.
_MAX_SETUP_BODY_BYTES = 2 * 1024 * 1024


def _check_rate_host(host: str, key: Optional[str] = None) -> None:
    if key is None:
        key = host or "unknown"
    now = time.monotonic()
    with _RATE_LOCK:
        start, count = _RATE_BUCKETS.get(key, (now, 0))
        if now - start >= _RATE_WINDOW:
            start, count = now, 0
        count += 1
        _RATE_BUCKETS[key] = (start, count)
        if len(_RATE_BUCKETS) > 1024:
            for old_key, (old_start, _) in list(_RATE_BUCKETS.items()):
                if now - old_start >= _RATE_WINDOW:
                    _RATE_BUCKETS.pop(old_key, None)
            excess = len(_RATE_BUCKETS) - 1024
            if excess > 0:
                oldest = sorted(
                    _RATE_BUCKETS,
                    key=lambda bucket_key: _RATE_BUCKETS[bucket_key][0],
                )
                for old_key in oldest[:excess]:
                    _RATE_BUCKETS.pop(old_key, None)
    if count > _RATE_LIMIT:
        raise HTTPException(status_code=429, detail="Setup rate limit exceeded")


def _check_rate(request: Request, key: Optional[str] = None) -> None:
    host = request.client.host if request.client else "unknown"
    _check_rate_host(host, key)


async def require_setup_auth(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_pw_setup_token: Optional[str] = Header(None),
) -> bool:
    """Compatibility dependency; normal requests are guarded by middleware."""
    token = x_pw_setup_token or bearer_token(authorization)
    if not verify_setup_token(token):
        host = request.client.host if request.client else "unknown"
        _check_rate(request, key=f"failed|{host}")
        raise HTTPException(status_code=401, detail="Valid setup token required")
    _check_rate(request)
    return True


def _scope_route_path(scope: Dict[str, Any]) -> str:
    """Return the routed path with an ASGI root_path prefix removed."""
    path = str(scope.get("path", ""))
    root_path = str(scope.get("root_path", "") or "")
    if root_path and root_path != "/":
        prefix = root_path.rstrip("/")
        if path == prefix:
            return "/"
        if path.startswith(prefix + "/"):
            return path[len(prefix):]
    return path


def is_setup_api_scope(scope: Dict[str, Any]) -> bool:
    """True when an ASGI scope addresses the /api/setup router."""
    path = _scope_route_path(scope)
    return path == "/api/setup" or path.startswith("/api/setup/")


class SetupGuardMiddleware:
    """Authenticate setup API requests before FastAPI reads/parses bodies.

    Router dependencies run after request-body parsing, so an unauthenticated
    caller could otherwise make the server allocate and JSON-decode large
    setup request bodies (and malformed JSON bypassed the failed-auth rate
    limit entirely). This pure ASGI middleware rejects bad tokens first,
    bounds valid bodies, and marks every setup response as non-cacheable.
    """

    def __init__(self, app):
        self.app = app

    @staticmethod
    async def _respond(scope, receive, send, status_code: int, detail: str):
        response = JSONResponse(
            {"detail": detail},
            status_code=status_code,
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )
        await response(scope, receive, send)

    @staticmethod
    async def _read_limited_body(receive, limit: int):
        chunks = []
        total = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return None, False
            if message["type"] != "http.request":
                continue
            chunk = message.get("body", b"") or b""
            total += len(chunk)
            if total > limit:
                return b"", True
            chunks.append(chunk)
            if not message.get("more_body", False):
                return b"".join(chunks), False

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or not is_setup_api_scope(scope):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        token = headers.get("x-pw-setup-token") or bearer_token(
            headers.get("authorization")
        )
        client = scope.get("client")
        host = client[0] if client else "unknown"
        if not verify_setup_token(token):
            try:
                _check_rate_host(host, key=f"failed|{host}")
            except HTTPException as exc:
                await self._respond(
                    scope, receive, send, exc.status_code, str(exc.detail)
                )
                return
            await self._respond(
                scope, receive, send, 401, "Valid setup token required"
            )
            return
        try:
            _check_rate_host(host)
        except HTTPException as exc:
            await self._respond(scope, receive, send, exc.status_code, str(exc.detail))
            return
        content_length = headers.get("content-length")
        if content_length is not None:
            try:
                declared = int(content_length)
            except ValueError:
                declared = None
            if declared is not None and declared > _MAX_SETUP_BODY_BYTES:
                await self._respond(
                    scope, receive, send, 413, "Setup request body too large"
                )
                return
        body, too_large = await self._read_limited_body(
            receive, _MAX_SETUP_BODY_BYTES
        )
        if too_large:
            await self._respond(
                scope, receive, send, 413, "Setup request body too large"
            )
            return
        if body is None:
            return
        body_sent = False

        async def replay_receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {
                    "type": "http.request",
                    "body": body,
                    "more_body": False,
                }
            return await receive()

        response_started = False

        async def send_no_store(message):
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
                filtered = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() not in (b"cache-control", b"pragma")
                ]
                filtered.append((b"cache-control", b"no-store"))
                filtered.append((b"pragma", b"no-cache"))
                message = {**message, "headers": filtered}
            await send(message)

        try:
            await self.app(scope, replay_receive, send_no_store)
        except Exception:
            if response_started:
                raise
            logger.exception("Unhandled error in setup API")
            await self._respond(
                scope, receive, send, 500, "Internal Server Error"
            )


router = APIRouter()


@router.get("/status", response_model=SetupStatus)
async def status() -> SetupStatus:
    return await run_in_threadpool(get_setup_status)


@router.get("/schema")
async def schema() -> Dict[str, Any]:
    return await run_in_threadpool(get_setup_schema)


@router.post("/validate", response_model=SetupValidationResult)
async def validate(request: SetupConfigureRequest) -> SetupValidationResult:
    existing = await run_in_threadpool(load_existing_config)
    result, _, _ = await run_in_threadpool(validate_setup_request, request, existing)
    return result


@router.post("/auth/status")
async def auth_status_endpoint(request: SetupAuthRequest):
    return await run_in_threadpool(auth_status, request.mode, request.authpath)


@router.post("/auth/tokens", response_model=SetupAuthTokensResult)
async def auth_tokens_endpoint(request: SetupAuthTokensRequest):
    try:
        return await run_in_threadpool(import_auth_tokens, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"unable to save the pasted tokens ({type(exc).__name__})",
        ) from exc


@router.post("/auth/file", response_model=SetupAuthFileResult)
async def auth_file_endpoint(request: SetupAuthFileRequest):
    try:
        return await run_in_threadpool(import_auth_file, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"auth file import failed ({type(exc).__name__})",
        ) from exc


@router.post("/auth/cloud/start", response_model=SetupCloudAuthStartResult)
async def cloud_auth_start_endpoint(request: SetupCloudAuthStartRequest):
    try:
        return await run_in_threadpool(
            cloud_auth_start, request.email, request.authpath, request.region
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/auth/cloud/complete", response_model=SetupCloudAuthCompleteResult)
async def cloud_auth_complete_endpoint(request: SetupCloudAuthCompleteRequest):
    try:
        return await run_in_threadpool(cloud_auth_complete, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Tesla authentication failed ({type(exc).__name__})",
        ) from exc


@router.post("/auth/cloud/use", response_model=SetupCloudAuthCompleteResult)
async def cloud_auth_use_endpoint(request: SetupCloudAuthUseRequest):
    try:
        return await run_in_threadpool(cloud_auth_use, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Tesla Cloud auth check failed ({type(exc).__name__})",
        ) from exc


@router.post("/auth/cloud/site", response_model=SetupCloudSiteResult)
async def cloud_auth_site_endpoint(request: SetupCloudSiteRequest):
    try:
        return await run_in_threadpool(
            cloud_auth_site, request.email, request.authpath, request.siteid
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Cloud site selection failed ({type(exc).__name__})",
        ) from exc


@router.post("/scan", response_model=SetupScanResult)
async def scan_endpoint(request: SetupScanRequest):
    try:
        return await run_in_threadpool(scan_gateways, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"gateway scan failed ({type(exc).__name__})",
        ) from exc


@router.get("/import-env")
async def import_env_endpoint():
    try:
        return await run_in_threadpool(env_import_preview)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"environment configuration preview failed ({type(exc).__name__})",
        ) from exc


@router.post("/import-env", response_model=SetupEnvImportResult)
async def import_env_activate_endpoint(request: SetupEnvImportRequest):
    try:
        return await run_in_threadpool(env_import_activate, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=(
                "environment configuration could not be written "
                f"({type(exc).__name__})"
            ),
        ) from exc


@router.post("/v1r/key")
async def v1r_key_endpoint(request: SetupKeyRequest):
    try:
        return await run_in_threadpool(
            v1r_key, request.authpath, request.rsa_key_path
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500, detail=f"key generation failed: {type(exc).__name__}"
        ) from exc


@router.post("/v1r/auth-file", response_model=SetupV1rAuthFileResult)
async def v1r_auth_file_endpoint(request: SetupV1rAuthFileRequest):
    try:
        return await run_in_threadpool(v1r_auth_file, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"auth file import failed ({type(exc).__name__})",
        ) from exc


@router.post("/v1r/register", response_model=SetupV1rResult)
async def v1r_register_endpoint(request: SetupV1rRegisterRequest):
    try:
        return await run_in_threadpool(v1r_register, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"v1r key registration failed ({type(exc).__name__})",
        ) from exc


@router.post("/v1r/register/status", response_model=SetupV1rResult)
async def v1r_register_status_endpoint(request: SetupV1rStatusRequest):
    try:
        return await run_in_threadpool(v1r_registration_status, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"v1r key status check failed ({type(exc).__name__})",
        ) from exc


@router.post("/v1r/clients", response_model=SetupAuthorizedClientsResult)
async def v1r_clients_endpoint(gateway: SetupGatewayInput, details: bool = False):
    try:
        existing = await run_in_threadpool(load_existing_config)
        return await run_in_threadpool(
            v1r_authorized_clients,
            gateway,
            details,
            existing,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"authorized keys check failed ({type(exc).__name__})",
        ) from exc


@router.post("/v1r/clients/remove", response_model=SetupRemoveAuthorizedClientResult)
async def v1r_clients_remove_endpoint(request: SetupRemoveAuthorizedClientRequest):
    try:
        existing = await run_in_threadpool(load_existing_config)
        return await run_in_threadpool(
            v1r_remove_authorized_client,
            request,
            existing,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"authorized key removal failed ({type(exc).__name__})",
        ) from exc


@router.post("/network-status", response_model=SetupNetworkStatusResult)
async def network_status_endpoint(gateway: SetupGatewayInput):
    try:
        existing = await run_in_threadpool(load_existing_config)
        return await run_in_threadpool(
            gateway_network_status,
            gateway,
            existing,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"network status check failed ({type(exc).__name__})",
        ) from exc


@router.post("/fleetapi/key", response_model=SetupFleetKeyResult)
async def fleetapi_key_endpoint(request: SetupFleetKeyRequest):
    try:
        return await run_in_threadpool(fleet_generate_key, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"FleetAPI key generation failed ({type(exc).__name__})",
        ) from exc


@router.post("/fleetapi/start", response_model=SetupFleetStartResult)
async def fleetapi_start_endpoint(request: SetupFleetStartRequest):
    try:
        return await run_in_threadpool(fleet_setup_start, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"FleetAPI setup failed ({type(exc).__name__})",
        ) from exc


@router.post("/fleetapi/complete", response_model=SetupFleetCompleteResult)
async def fleetapi_complete_endpoint(request: SetupFleetCompleteRequest):
    try:
        return await run_in_threadpool(fleet_setup_complete, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"FleetAPI login failed ({type(exc).__name__})",
        ) from exc


@router.post("/fleetapi/site", response_model=SetupFleetSiteResult)
async def fleetapi_site_endpoint(request: SetupFleetSiteRequest):
    try:
        return await run_in_threadpool(fleet_setup_site, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"FleetAPI site selection failed ({type(exc).__name__})",
        ) from exc


@router.post("/test-connection", response_model=SetupDiagnosticResult)
async def test_connection(gateway: SetupGatewayInput) -> SetupDiagnosticResult:
    try:
        existing = await run_in_threadpool(load_existing_config)
        entries = existing.get("gateways", [])
        if not isinstance(entries, list):
            entries = []
        lookup_id = gateway.original_id or gateway.id
        match = next(
            (
                item
                for item in entries
                if isinstance(item, dict) and item.get("id") == lookup_id
            ),
            {},
        )
        if not match and gateway.original_id:
            match = next(
                (
                    item
                    for item in entries
                    if isinstance(item, dict) and item.get("id") == gateway.id
                ),
                {},
            )
        return await run_in_threadpool(test_gateway_connection, gateway, match)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/configure", response_model=SetupConfigureResult)
async def configure(request: SetupConfigureRequest) -> SetupConfigureResult:
    try:
        return await run_in_threadpool(apply_setup_request, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"configuration could not be saved ({type(exc).__name__})",
        ) from exc


@router.post("/write-yaml", response_model=SetupConfigureResult)
async def write_yaml(request: SetupConfigureRequest) -> SetupConfigureResult:
    try:
        return await run_in_threadpool(write_setup_yaml, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"configuration could not be written ({type(exc).__name__})",
        ) from exc


@router.post("/delete-config", response_model=SetupDeleteConfigResult)
async def delete_config_endpoint(request: SetupDeleteConfigRequest):
    try:
        return await run_in_threadpool(delete_setup_config, request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=(
                "configuration file could not be deleted " f"({type(exc).__name__})"
            ),
        ) from exc
