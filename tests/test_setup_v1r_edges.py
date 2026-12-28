"""v1r registration and status edge paths without Tesla credentials."""

import hashlib
import json
import threading
import time
from pathlib import Path

import pytest

from app.config import settings
from app.core import setup as setup_core
from app.models.setup import (
    SetupCloudAuthCompleteRequest,
    SetupFleetKeyRequest,
    SetupV1rRegisterRequest,
    SetupV1rSite,
    SetupV1rStatusRequest,
)


@pytest.fixture
def v1r_env(monkeypatch, tmp_path):
    authpath = tmp_path / "auth"
    authpath.mkdir()
    old_gateways = settings.gateways
    old_control = settings.control_secret
    old_private = dict(settings.__pydantic_private__)
    monkeypatch.setattr(settings, "gateways", [])
    monkeypatch.setattr(settings, "control_secret", None)
    monkeypatch.setattr(settings, "pw_authpath", str(authpath), raising=False)
    settings.__pydantic_private__.update(
        {
            "_config_source": "none",
            "_config_path": None,
            "_config_error": None,
            "_config_warnings": [],
            "_config_revision": None,
            "_config_partial": False,
        }
    )
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(
        register_module, "generate_rsa_key", lambda path: (None, b"public-der")
    )
    monkeypatch.setattr(
        register_module, "_check_key_state", lambda response, pubkey_der=None: 1
    )
    try:
        yield authpath
    finally:
        settings.gateways = old_gateways
        settings.control_secret = old_control
        settings.__pydantic_private__.update(old_private)


def _auth(root, expires_at=None):
    (root / ".pypowerwall.auth").write_text(
        json.dumps(
            {
                "owner@example.com": {
                    "sso": {
                        "access_token": "owner-token",
                        "refresh_token": "owner-refresh",
                        "expires_at": int(
                            time.time() + 3600 if expires_at is None else expires_at
                        ),
                    }
                }
            }
        ),
        encoding="utf-8",
    )


def _fleet(root, **overrides):
    config = {
        "CLIENT_ID": "client-id",
        "CLIENT_SECRET": "client-secret",
        "DOMAIN": "example.com",
        "REDIRECT_URI": "https://example.com/access",
        "AUDIENCE": "https://fleet-api.example.com",
        "access_token": "fleet-at",
        "refresh_token": "fleet-rt",
        "site_id": None,
    }
    config.update(overrides)
    (root / ".pypowerwall.fleetapi").write_text(json.dumps(config), encoding="utf-8")
    return config


def _site(siteid="123"):
    return SetupV1rSite(siteid=siteid, name="Home")


def _write_key(root):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    (root / "tedapi_rsa_private.pem").write_bytes(
        private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    public_der = private_key.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.PKCS1,
    )
    (root / "tedapi_rsa_public.der").write_bytes(public_der)
    return public_der


def test_v1r_sites_no_sites_response(v1r_env, monkeypatch):
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(
        register_module,
        "api_call",
        lambda *args, **kwargs: (200, {"response": []}),
    )
    with pytest.raises(ValueError, match="no Tesla energy sites"):
        setup_core._v1r_sites("token")


def test_v1r_path_rejects_file_path(v1r_env):
    with pytest.raises(ValueError, match="not a directory"):
        setup_core._v1r_path(str(Path.cwd() / "README.md"))


def test_v1r_auth_file_skips_non_dict_accounts(v1r_env):
    result = setup_core.v1r_auth_file(
        setup_core.SetupV1rAuthFileRequest(
            authpath=str(v1r_env),
            content=json.dumps(
                {
                    "bad@example.com": "not-a-dict",
                    "owner@example.com": {"sso": {"access_token": "token"}},
                }
            ),
        )
    )
    assert result.email == "owner@example.com"


def test_v1r_register_selected_site_not_available(v1r_env, monkeypatch):
    _auth(v1r_env)
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None: ("token", "owner@example.com"),
    )
    monkeypatch.setattr(setup_core, "_v1r_sites", lambda token: [_site("123")])
    with pytest.raises(ValueError, match="selected site"):
        setup_core.v1r_register(
            SetupV1rRegisterRequest(authpath=str(v1r_env), siteid="999")
        )


def test_v1r_register_retries_rejected_site_lookup(v1r_env, monkeypatch):
    _auth(v1r_env)
    calls = []
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None: ("old-token", "owner@example.com"),
    )
    monkeypatch.setattr(
        setup_core,
        "_v1r_refresh_auth",
        lambda root, email=None: ("new-token", "owner@example.com"),
    )
    monkeypatch.setattr(
        setup_core,
        "_v1r_sites",
        lambda token: (
            (_ for _ in ()).throw(ValueError("401 rejected"))
            if token == "old-token"
            else [_site("123")]
        ),
    )
    import pypowerwall.v1r_register as register_module

    def fake_api(*args, **kwargs):
        calls.append(kwargs.get("token"))
        return 200, {"ok": True}

    monkeypatch.setattr(register_module, "api_call", fake_api)
    result = setup_core.v1r_register(
        SetupV1rRegisterRequest(authpath=str(v1r_env), siteid="123")
    )
    assert result.siteid == "123"
    assert calls == ["new-token"]


def test_v1r_register_retries_post_401_once(v1r_env, monkeypatch):
    _auth(v1r_env)
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None: ("old-token", "owner@example.com"),
    )
    monkeypatch.setattr(setup_core, "_v1r_sites", lambda token: [_site("123")])
    monkeypatch.setattr(
        setup_core,
        "_v1r_refresh_auth",
        lambda root, email=None: ("new-token", "owner@example.com"),
    )
    import pypowerwall.v1r_register as register_module

    calls = []
    responses = [(401, {}), (200, {"ok": True})]

    def fake_api(*args, **kwargs):
        calls.append(kwargs.get("token"))
        return responses.pop(0)

    monkeypatch.setattr(register_module, "api_call", fake_api)
    result = setup_core.v1r_register(
        SetupV1rRegisterRequest(authpath=str(v1r_env), siteid="123")
    )
    assert result.siteid == "123"
    assert calls == ["old-token", "new-token"]


def test_v1r_register_rejects_double_401_and_non_200(v1r_env, monkeypatch):
    _auth(v1r_env)
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None: ("token", "owner@example.com"),
    )
    monkeypatch.setattr(setup_core, "_v1r_sites", lambda token: [_site("123")])
    monkeypatch.setattr(
        setup_core,
        "_v1r_refresh_auth",
        lambda root, email=None: ("new-token", "owner@example.com"),
    )
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (403, {}))
    with pytest.raises(ValueError, match="rejected the access token"):
        setup_core.v1r_register(
            SetupV1rRegisterRequest(authpath=str(v1r_env), siteid="123")
        )
    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (500, {}))
    with pytest.raises(ValueError, match="registration failed"):
        setup_core.v1r_register(
            SetupV1rRegisterRequest(authpath=str(v1r_env), siteid="123")
        )


def test_v1r_register_owner_requires_site_selection(v1r_env, monkeypatch):
    _auth(v1r_env)
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None: ("token", "owner@example.com"),
    )
    monkeypatch.setattr(
        setup_core,
        "_v1r_sites",
        lambda token: [_site("123"), _site("456")],
    )
    result = setup_core.v1r_register(SetupV1rRegisterRequest(authpath=str(v1r_env)))
    assert result.needs_site is True
    assert [site.siteid for site in result.sites] == ["123", "456"]


def test_v1r_register_fleet_requires_site_selection(v1r_env, monkeypatch):
    _fleet(v1r_env)
    monkeypatch.setattr(
        setup_core,
        "_fleet_sites_with_refresh",
        lambda root, config: [_site("123"), _site("456")],
    )
    result = setup_core.v1r_register(
        SetupV1rRegisterRequest(authpath=str(v1r_env), method="fleetapi")
    )
    assert result.needs_site is True
    assert len(result.sites) == 2


def test_v1r_register_fleet_refreshes_and_selects_single_site(v1r_env, monkeypatch):
    _fleet(v1r_env, access_token="", refresh_token="refresh")
    calls = []
    monkeypatch.setattr(
        setup_core,
        "_fleet_v1r_refresh",
        lambda root, config: {**config, "access_token": "refreshed"},
    )
    monkeypatch.setattr(
        setup_core,
        "_fleet_sites_with_refresh",
        lambda root, config: [_site("123")],
    )

    def fake_command(root, siteid, payload):
        calls.append((root, siteid))
        return {"ok": True}

    monkeypatch.setattr(setup_core, "_fleet_v1r_command", fake_command)
    result = setup_core.v1r_register(
        SetupV1rRegisterRequest(authpath=str(v1r_env), method="fleetapi")
    )
    assert result.siteid == "123"
    assert calls == [(v1r_env, "123")]


def test_v1r_status_rejects_invalid_siteid(v1r_env):
    with pytest.raises(ValueError, match="numeric"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(authpath=str(v1r_env), siteid="invalid")
        )


def test_v1r_key_generation_is_serialized(v1r_env, monkeypatch):
    import pypowerwall.v1r_register as register_module

    state = {"active": 0, "max_active": 0}
    guard = threading.Lock()

    def slow_generate(path):
        with guard:
            state["active"] += 1
            state["max_active"] = max(state["max_active"], state["active"])
        time.sleep(0.05)
        try:
            return (None, b"public-der")
        finally:
            with guard:
                state["active"] -= 1

    monkeypatch.setattr(register_module, "generate_rsa_key", slow_generate)
    results = []
    errors = []
    gate = threading.Barrier(2)

    def run():
        try:
            gate.wait()
            results.append(setup_core.v1r_key(str(v1r_env)))
        except Exception as exc:  # pragma: no cover - failure diagnostics
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert len(results) == 2
    assert state["max_active"] == 1
    assert all(
        result["fingerprint"] == hashlib.sha256(b"public-der").hexdigest()
        for result in results
    )


def test_v1r_status_and_register_use_authpath_action_lock(v1r_env, monkeypatch):
    _write_key(v1r_env)

    class TrackingLock:
        def __init__(self):
            self.entered = 0
            self.exited = 0
            self.paths = []

        def __enter__(self):
            self.entered += 1
            return self

        def __exit__(self, *exc_info):
            self.exited += 1
            return False

    lock = TrackingLock()

    def tracking_lock(authpath):
        lock.paths.append(Path(authpath))
        return lock

    monkeypatch.setattr(setup_core, "_authpath_action_lock", tracking_lock)
    monkeypatch.setattr(
        setup_core,
        "_fleet_v1r_command",
        lambda root, siteid, payload, allow_refresh=True: {"ok": True},
    )
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env), siteid="123", method="fleetapi"
        )
    )
    assert result.siteid == "123"
    assert lock.entered == 1
    assert lock.exited == 1

    sentinel = object()
    calls = []

    def fake_register_locked(request, root):
        calls.append(root)
        return sentinel

    monkeypatch.setattr(setup_core, "_v1r_register_locked", fake_register_locked)
    assert (
        setup_core.v1r_register(SetupV1rRegisterRequest(authpath=str(v1r_env)))
        is sentinel
    )
    assert lock.entered == 2
    assert lock.exited == 2
    assert lock.paths == [v1r_env, v1r_env]
    assert calls == [v1r_env]


def test_v1r_status_fleet_mode(v1r_env, monkeypatch):
    _write_key(v1r_env)
    calls = []

    def fake_command(root, siteid, payload, allow_refresh=True):
        calls.append(allow_refresh)
        return {"ok": True}

    monkeypatch.setattr(setup_core, "_fleet_v1r_command", fake_command)
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123", method="fleetapi")
    )
    assert result.siteid == "123"
    assert result.verified is False
    assert calls == [False]


def test_v1r_status_reads_existing_key_without_generating(v1r_env, monkeypatch):
    public_der = _write_key(v1r_env)
    import pypowerwall.v1r_register as register_module

    def fail_generate(path):
        raise AssertionError("status must not generate an RSA key")

    monkeypatch.setattr(register_module, "generate_rsa_key", fail_generate)
    monkeypatch.setattr(
        setup_core,
        "_fleet_v1r_command",
        lambda root, siteid, payload, allow_refresh=True: {"ok": True},
    )

    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123", method="fleetapi")
    )

    assert result.siteid == "123"
    assert result.private_key_path.endswith("tedapi_rsa_private.pem")
    assert result.fingerprint == hashlib.sha256(public_der).hexdigest()


def test_v1r_status_without_key_does_not_create_one(v1r_env, monkeypatch):
    import pypowerwall.v1r_register as register_module

    def fail_generate(path):
        raise AssertionError("status must not generate an RSA key")

    monkeypatch.setattr(register_module, "generate_rsa_key", fail_generate)

    with pytest.raises(ValueError, match="no v1r RSA key"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123")
        )
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()
    assert not (v1r_env / "tedapi_rsa_public.der").exists()


def test_v1r_status_is_read_only_and_handles_errors(v1r_env, monkeypatch):
    _write_key(v1r_env)
    _auth(v1r_env)
    token_calls = []

    def fake_token(root, email=None, allow_refresh=True):
        token_calls.append(allow_refresh)
        return "old-token", "owner@example.com"

    monkeypatch.setattr(setup_core, "_v1r_auth_token", fake_token)

    def fail_refresh(root, email=None):
        raise AssertionError("status must not refresh auth tokens")

    monkeypatch.setattr(setup_core, "_v1r_refresh_auth", fail_refresh)
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (401, {}))
    with pytest.raises(ValueError, match="rejected the access token"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123")
        )

    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (500, {}))
    with pytest.raises(ValueError, match="status check failed"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123")
        )
    assert token_calls == [False, False]


def test_v1r_status_expired_token_does_not_refresh(v1r_env, monkeypatch):
    _write_key(v1r_env)
    _auth(v1r_env, expires_at=time.time() - 10)

    def fail_refresh(root, email=None):
        raise AssertionError("status must not refresh auth tokens")

    monkeypatch.setattr(setup_core, "_v1r_refresh_auth", fail_refresh)
    with pytest.raises(ValueError, match="expired"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(authpath=str(v1r_env), siteid="123")
        )


def test_v1r_status_uses_configured_rsa_key_path(v1r_env, tmp_path, monkeypatch):
    custom = tmp_path / "custom-keys"
    custom.mkdir()
    public_der = _write_key(custom)
    monkeypatch.setattr(
        setup_core,
        "_fleet_v1r_command",
        lambda root, siteid, payload, allow_refresh=True: {"ok": True},
    )
    key_path = custom / "tedapi_rsa_private.pem"
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env),
            siteid="123",
            method="fleetapi",
            rsa_key_path=str(key_path),
        )
    )
    assert result.private_key_path == str(key_path)
    assert result.public_key_path == str(custom / "tedapi_rsa_public.der")
    assert result.fingerprint == hashlib.sha256(public_der).hexdigest()
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()


def test_v1r_status_explicit_key_path_does_not_fall_back_to_authpath(
    v1r_env, tmp_path, monkeypatch
):
    _write_key(v1r_env)
    missing = tmp_path / "missing" / "tedapi_rsa_private.pem"
    monkeypatch.setattr(
        setup_core,
        "_fleet_v1r_command",
        lambda root, siteid, payload, allow_refresh=True: {"ok": True},
    )
    with pytest.raises(ValueError, match="no v1r RSA key"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(
                authpath=str(v1r_env),
                siteid="123",
                method="fleetapi",
                rsa_key_path=str(missing),
            )
        )


def test_v1r_register_uses_configured_rsa_key_path(v1r_env, tmp_path, monkeypatch):
    _auth(v1r_env)
    custom = tmp_path / "custom-keys"
    custom.mkdir()
    public_der = _write_key(custom)
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None, allow_refresh=True: ("token", "owner@example.com"),
    )
    monkeypatch.setattr(setup_core, "_v1r_sites", lambda token: [_site("123")])
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (200, {"ok": True}))
    monkeypatch.setattr(
        register_module,
        "_check_key_state",
        lambda response, pubkey_der=None: 3,
    )
    key_path = custom / "tedapi_rsa_private.pem"
    result = setup_core.v1r_register(
        SetupV1rRegisterRequest(
            authpath=str(v1r_env),
            siteid="123",
            rsa_key_path=str(key_path),
        )
    )
    assert result.private_key_path == str(key_path)
    assert result.fingerprint == hashlib.sha256(public_der).hexdigest()
    assert result.verified is True
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()


def test_v1r_register_missing_explicit_key_does_not_generate(v1r_env, tmp_path):
    _auth(v1r_env)
    missing = tmp_path / "missing" / "tedapi_rsa_private.pem"
    with pytest.raises(ValueError, match="no v1r RSA key"):
        setup_core.v1r_register(
            SetupV1rRegisterRequest(
                authpath=str(v1r_env),
                siteid="123",
                rsa_key_path=str(missing),
            )
        )
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()


def test_v1r_key_uses_configured_rsa_key_path(v1r_env, tmp_path, monkeypatch):
    custom = tmp_path / "custom-keys"
    custom.mkdir()
    public_der = _write_key(custom)
    key_path = custom / "tedapi_rsa_private.pem"
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(
        register_module,
        "generate_rsa_key",
        lambda path: (_ for _ in ()).throw(AssertionError("inspect must not generate")),
    )
    result = setup_core.v1r_key(str(v1r_env), str(key_path))
    assert result["created"] is False
    assert result["private_key_path"] == str(key_path)
    assert result["public_key_path"] == str(custom / "tedapi_rsa_public.der")
    assert result["fingerprint"] == hashlib.sha256(public_der).hexdigest()
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()


def test_v1r_key_generates_explicit_key_path(v1r_env, tmp_path):
    custom = tmp_path / "generated-keys" / "nested" / "custom.pem"
    result = setup_core.v1r_key(str(v1r_env), str(custom))
    assert result["created"] is True
    assert result["private_key_path"] == str(custom)
    assert custom.is_file()
    assert (custom.parent / "tedapi_rsa_public.der").is_file()
    assert len(result["fingerprint"]) == 64
    assert not (v1r_env / "tedapi_rsa_private.pem").exists()
    again = setup_core.v1r_key(str(v1r_env), str(custom))
    assert again["created"] is False
    assert again["fingerprint"] == result["fingerprint"]


def test_v1r_key_explicit_path_write_error_is_reported(v1r_env, tmp_path, monkeypatch):
    key_path = tmp_path / "unwritable.pem"

    def fail_generate(private_key_path, public_key_path):
        raise OSError("disk full")

    monkeypatch.setattr(setup_core, "_v1r_generate_key_file", fail_generate)
    with pytest.raises(ValueError, match="could not be written"):
        setup_core.v1r_key(str(v1r_env), str(key_path))


def test_explicit_v1r_key_path_is_serialized_across_authpaths(
    v1r_env, tmp_path, monkeypatch
):
    auth2 = tmp_path / "auth2"
    auth2.mkdir()
    key_path = tmp_path / "shared-keys" / "custom.pem"
    guard = threading.Lock()
    state = {"active": 0, "max_active": 0}

    def slow_generate(private_key_path, public_key_path):
        with guard:
            state["active"] += 1
            state["max_active"] = max(state["max_active"], state["active"])
        time.sleep(0.05)
        try:
            return b"public-der"
        finally:
            with guard:
                state["active"] -= 1

    monkeypatch.setattr(setup_core, "_v1r_generate_key_file", slow_generate)
    results = []
    errors = []
    gate = threading.Barrier(2)

    def run(authpath):
        try:
            gate.wait()
            results.append(setup_core.v1r_key(str(authpath), str(key_path)))
        except Exception as exc:  # pragma: no cover - failure diagnostics
            errors.append(exc)

    threads = [
        threading.Thread(target=run, args=(v1r_env,)),
        threading.Thread(target=run, args=(auth2,)),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert len(results) == 2
    assert state["max_active"] == 1
    assert all(
        result["fingerprint"] == hashlib.sha256(b"public-der").hexdigest()
        for result in results
    )


def test_v1r_status_auto_uses_fleetapi_when_only_fleet_config_exists(
    v1r_env, monkeypatch
):
    _write_key(v1r_env)
    _fleet(v1r_env)
    calls = []

    def fake_command(root, siteid, payload, allow_refresh=True):
        calls.append(allow_refresh)
        return {"ok": True}

    monkeypatch.setattr(setup_core, "_fleet_v1r_command", fake_command)
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env), siteid="123", method="auto"
        )
    )
    assert result.siteid == "123"
    assert calls == [False]


def test_v1r_status_auto_uses_owner_auth(v1r_env, monkeypatch):
    _write_key(v1r_env)
    _auth(v1r_env)
    calls = []

    def fake_token(root, email=None, allow_refresh=True):
        calls.append(allow_refresh)
        return "token", "owner@example.com"

    monkeypatch.setattr(setup_core, "_v1r_auth_token", fake_token)
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(register_module, "api_call", lambda *a, **k: (200, {"ok": True}))
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env), siteid="123", method="auto"
        )
    )
    assert result.siteid == "123"
    assert calls == [False]


def test_v1r_status_auto_falls_back_to_fleetapi(v1r_env, monkeypatch):
    _write_key(v1r_env)
    _auth(v1r_env)
    _fleet(v1r_env)
    attempts = []

    def fail_owner(root, email=None, allow_refresh=True):
        attempts.append("owner")
        raise ValueError("expired")

    def fake_fleet(root, siteid, payload, allow_refresh=True):
        attempts.append("fleetapi")
        return {"ok": True}

    monkeypatch.setattr(setup_core, "_v1r_auth_token", fail_owner)
    monkeypatch.setattr(setup_core, "_fleet_v1r_command", fake_fleet)
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env), siteid="123", method="auto"
        )
    )
    assert result.siteid == "123"
    assert attempts == ["owner", "fleetapi"]


def test_v1r_action_lock_orders_stripes_not_logical_keys(tmp_path, monkeypatch):
    events = []

    class FakeLock:
        def __init__(self, name):
            self.name = name

        def acquire(self):
            events.append(("acquire", self.name))

        def release(self):
            events.append(("release", self.name))

    auth_lock = FakeLock("auth")
    key_lock = FakeLock("key")
    monkeypatch.setattr(
        setup_core,
        "_action_lock_slot",
        lambda key: 1 if key.startswith("authpath:") else 0,
    )
    monkeypatch.setattr(setup_core, "_authpath_action_lock", lambda root: auth_lock)
    monkeypatch.setattr(
        setup_core,
        "_action_lock_for_key",
        lambda key: key_lock if key.startswith("v1r-key:") else auth_lock,
    )

    with setup_core._v1r_action_lock(tmp_path / "auth", str(tmp_path / "k.pem")):
        events.append(("body",))

    assert events == [
        ("acquire", "key"),
        ("acquire", "auth"),
        ("body",),
        ("release", "auth"),
        ("release", "key"),
    ]


def test_action_lock_keys_resolve_symlinks(tmp_path, monkeypatch):
    real_dir = tmp_path / "real-auth"
    alias_dir = tmp_path / "alias-auth"
    real_key = tmp_path / "real.pem"
    alias_key = tmp_path / "alias.pem"
    mapping = {
        str(alias_dir): str(real_dir),
        str(alias_key): str(real_key),
    }
    monkeypatch.setattr(
        setup_core.os.path,
        "realpath",
        lambda value: mapping.get(str(value), str(value)),
    )
    assert setup_core._authpath_action_key(alias_dir) == setup_core._authpath_action_key(
        real_dir
    )
    assert setup_core._v1r_key_action_key(alias_key) == setup_core._v1r_key_action_key(
        real_key
    )


def test_key_generation_uses_atomic_replace(tmp_path, monkeypatch):
    replacements = []
    real_replace = setup_core.os.replace

    def tracking_replace(source, destination):
        replacements.append((Path(source), Path(destination)))
        return real_replace(source, destination)

    monkeypatch.setattr(setup_core.os, "replace", tracking_replace)
    auth = tmp_path / "auth"
    auth.mkdir()
    custom = tmp_path / "keys" / "custom.pem"
    v1r_result = setup_core.v1r_key(str(auth), str(custom))
    destinations = [destination for _, destination in replacements]
    assert Path(v1r_result["private_key_path"]) in destinations
    assert Path(v1r_result["public_key_path"]) in destinations
    assert not [
        entry for entry in custom.parent.iterdir() if entry.name.endswith(".tmp")
    ]

    fleet_root = tmp_path / "fleet"
    fleet_root.mkdir()
    fleet_result = setup_core.fleet_generate_key(
        SetupFleetKeyRequest(authpath=str(fleet_root))
    )
    destinations = [destination for _, destination in replacements]
    assert Path(fleet_result.private_key_path) in destinations
    assert Path(fleet_result.public_key_path) in destinations
    assert not [
        entry for entry in fleet_root.iterdir() if entry.name.endswith(".tmp")
    ]


def test_v1r_status_auto_falls_back_when_owner_reports_no_state(
    v1r_env, monkeypatch
):
    _write_key(v1r_env)
    _auth(v1r_env)
    _fleet(v1r_env)
    fleet_calls = []
    monkeypatch.setattr(
        setup_core,
        "_v1r_auth_token",
        lambda root, email=None, allow_refresh=True: ("token", "owner@example.com"),
    )
    import pypowerwall.v1r_register as register_module

    monkeypatch.setattr(
        register_module, "api_call", lambda *a, **k: (200, {"owner": True})
    )

    def fake_fleet(root, siteid, payload, allow_refresh=True):
        fleet_calls.append(allow_refresh)
        return {"fleet": True}

    def check_state(response, pubkey_der=None):
        return 3 if response.get("fleet") else None

    monkeypatch.setattr(setup_core, "_fleet_v1r_command", fake_fleet)
    monkeypatch.setattr(register_module, "_check_key_state", check_state)
    result = setup_core.v1r_registration_status(
        SetupV1rStatusRequest(
            authpath=str(v1r_env), siteid="123", method="auto"
        )
    )
    assert result.verified is True
    assert result.state == 3
    assert fleet_calls == [False]


def test_v1r_status_auto_without_auth_files_uses_owner_error(v1r_env):
    _write_key(v1r_env)
    with pytest.raises(ValueError, match="Tesla login required"):
        setup_core.v1r_registration_status(
            SetupV1rStatusRequest(
                authpath=str(v1r_env), siteid="123", method="auto"
            )
        )


def test_cloud_complete_rejects_mismatched_login_context(v1r_env, monkeypatch):
    def seed(state):
        setup_core._CLOUD_AUTH_STATES[state] = {
            "verifier": "v",
            "email": "owner@example.com",
            "authpath": str(v1r_env),
            "region": "us",
            "expires": time.monotonic() + 600,
        }

    from pypowerwall import tesla_auth

    def fail_exchange(*args, **kwargs):
        raise AssertionError("exchange must not run for a mismatched login context")

    monkeypatch.setattr(tesla_auth, "_exchange_code", fail_exchange)
    other_auth = v1r_env.parent / "other-auth"
    other_auth.mkdir()

    seed("wrong-path")
    with pytest.raises(ValueError, match="different auth path"):
        setup_core.cloud_auth_complete(
            SetupCloudAuthCompleteRequest(
                callback_url="https://x/access?code=abc&state=wrong-path",
                authpath=str(other_auth),
                email="owner@example.com",
            )
        )
    assert "wrong-path" not in setup_core._CLOUD_AUTH_STATES

    seed("wrong-email")
    with pytest.raises(ValueError, match="different Tesla account email"):
        setup_core.cloud_auth_complete(
            SetupCloudAuthCompleteRequest(
                callback_url="https://x/access?code=abc&state=wrong-email",
                authpath=str(v1r_env),
                email="other@example.com",
            )
        )
    assert "wrong-email" not in setup_core._CLOUD_AUTH_STATES


def test_cloud_complete_uses_explicit_valid_site(v1r_env, monkeypatch):
    setup_core._CLOUD_AUTH_STATES["state"] = {
        "verifier": "v",
        "email": "owner@example.com",
        "authpath": str(v1r_env),
        "region": "us",
        "expires": time.monotonic() + 600,
    }
    from pypowerwall import tesla_auth
    from pypowerwall.cloud.pypowerwall_cloud import PyPowerwallCloud

    monkeypatch.setattr(
        tesla_auth,
        "_exchange_code",
        lambda *args, **kwargs: {"access_token": "at", "refresh_token": "rt"},
    )
    monkeypatch.setattr(PyPowerwallCloud, "connect", lambda self: True)
    monkeypatch.setattr(
        PyPowerwallCloud,
        "getsites",
        lambda self: [{"energy_site_id": 123}, {"energy_site_id": 456}],
    )
    result = setup_core.cloud_auth_complete(
        SetupCloudAuthCompleteRequest(
            callback_url="https://x/access?code=abc&state=state",
            siteid="456",
            authpath=str(v1r_env),
            email="owner@example.com",
        )
    )
    assert result.siteid == "456"
    assert result.needs_site is False
