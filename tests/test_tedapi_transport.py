"""TEDAPI login (basic/bearer) and query set: PW_TEDAPI_AUTH_MODE,
PW_TEDAPI_API_VERSION and the per-gateway overrides."""

import json
import logging
import sys
from importlib.util import find_spec
from types import SimpleNamespace
from unittest.mock import Mock

import pypowerwall
import pytest

from app.config import GatewayConfig, Settings
from app.core.gateway_manager import (
    _connection_mode_label,
    _tedapi_transport,
    gateway_manager,
)

BEARER = {"tedapi_auth_mode": "bearer", "tedapi_api_version": "V2026_06"}
DEFAULTS = ("basic", "V2024_06")


def _settings(**overrides):
    values = {
        "tedapi_auth_mode": "basic",
        "tedapi_api_version": "V2024_06",
        "pw_password": None,
    }
    return SimpleNamespace(**{**values, **overrides})


def _config(**overrides):
    return GatewayConfig(
        **{"id": "gw", "host": "192.0.2.10", "gw_pwd": "pw", **overrides}
    )


@pytest.fixture(autouse=True)
def v2026_modules(monkeypatch):
    """Stand-in for loading the V2026_06 protobufs, which need protobuf 6.33.6:
    the other tests here don't depend on the installed version."""
    # app.core re-exports the singleton under the module's name
    module = sys.modules["app.core.gateway_manager"]
    load = Mock()
    monkeypatch.setattr(module, "import_module", load)
    return load


@pytest.fixture
def register(monkeypatch, mock_pypowerwall):
    """Register gateways without starting the poll loops; returns the
    pypowerwall.Powerwall() spy."""
    spy = Mock(return_value=mock_pypowerwall)
    monkeypatch.setattr(pypowerwall, "Powerwall", spy)

    async def _register(*configs):
        await gateway_manager.initialize(list(configs), poll_interval=5)
        await gateway_manager.shutdown()
        spy.reset_mock()
        return spy

    return _register


def test_settings_defaults_and_env(monkeypatch):
    monkeypatch.delenv("PW_TEDAPI_AUTH_MODE", raising=False)
    monkeypatch.delenv("PW_TEDAPI_API_VERSION", raising=False)
    settings = Settings()
    assert (settings.tedapi_auth_mode, settings.tedapi_api_version) == DEFAULTS

    monkeypatch.setenv("PW_TEDAPI_AUTH_MODE", "bearer")
    monkeypatch.setenv("PW_TEDAPI_API_VERSION", "V2026_06")
    settings = Settings()
    assert settings.tedapi_auth_mode == "bearer"
    assert settings.tedapi_api_version == "V2026_06"


def test_pw_gateways_fields(monkeypatch):
    monkeypatch.delenv("PW_CONFIG", raising=False)
    entry = {"id": "a", "host": "192.0.2.10", "gw_pwd": "pw"}
    monkeypatch.setenv("PW_GATEWAYS", json.dumps([entry, {**entry, "id": "b", **BEARER}]))
    a, b = Settings().gateways
    assert (a.tedapi_auth_mode, a.tedapi_api_version) == (None, None)
    assert (b.tedapi_auth_mode, b.tedapi_api_version) == ("bearer", "V2026_06")


@pytest.mark.parametrize(
    "config,settings,expected",
    [
        ({}, {}, DEFAULTS),
        ({}, BEARER, ("bearer", "V2026_06")),
        (BEARER, {}, ("bearer", "V2026_06")),
        ({"tedapi_auth_mode": "basic", "tedapi_api_version": "V2024_06"}, BEARER, DEFAULTS),
        ({"tedapi_auth_mode": " Bearer "}, {"tedapi_api_version": " v2026_06 "}, ("bearer", "V2026_06")),
        ({}, {"tedapi_auth_mode": "", "tedapi_api_version": ""}, DEFAULTS),
        ({"rsa_key_path": "/k.pem", "tedapi_api_version": "V2026_06"}, {}, ("basic", "V2026_06")),
        # Hybrid via wifi_host (e.g. a bridge) is TEDAPI with the defaults
        ({"host": "10.0.1.2", "password": "p", "wifi_host": "192.168.180.32"}, {}, DEFAULTS),
        # No TEDAPI: nothing to report
        ({"gw_pwd": None, "password": "p"}, {}, (None, None)),
        ({"host": None, "gw_pwd": None, "email": "e", "cloud_mode": True}, {}, (None, None)),
    ],
)
def test_transport_without_warnings(config, settings, expected, caplog):
    with caplog.at_level(logging.WARNING):
        assert _tedapi_transport(_config(**config), _settings(**settings)) == expected
    assert not caplog.records


@pytest.mark.parametrize(
    "config,settings,expected,ignored",
    [
        # v1r has its own login, but takes the query set
        ({"rsa_key_path": "/k.pem"}, {}, ("basic", "V2026_06"), ["bearer"]),
        # Hybrid (both passwords, at the gateway's WiFi address or via wifi_host) takes neither
        ({"host": "192.168.91.1", "password": "p"}, {}, DEFAULTS, ["bearer", "V2026_06"]),
        ({"host": "192.168.91.1"}, {"pw_password": "p"}, DEFAULTS, ["bearer", "V2026_06"]),
        (
            {"host": "10.0.1.2", "password": "p", "wifi_host": "192.168.180.32"},
            {},
            DEFAULTS,
            ["bearer", "V2026_06"],
        ),
        ({"gw_pwd": None, "password": "p"}, {}, (None, None), ["bearer", "V2026_06"]),
        ({"host": None, "gw_pwd": None, "email": "e", "cloud_mode": True}, {}, (None, None), ["bearer", "V2026_06"]),
    ],
    ids=["v1r", "hybrid", "hybrid-default-password", "hybrid-wifi-host", "basic-lan", "cloud"],
)
def test_ignored_settings_are_reported(config, settings, expected, ignored, caplog):
    with caplog.at_level(logging.WARNING):
        result = _tedapi_transport(_config(**BEARER, **config), _settings(**settings))
    assert result == expected
    messages = [r.getMessage() for r in caplog.records]
    assert len(messages) == len(ignored), messages
    for message, value in zip(messages, ignored):
        assert "Gateway gw" in message and value in message and "ignored" in message


@pytest.mark.parametrize(
    "cloud",
    [
        {"host": None, "gw_pwd": None, "email": "e", "cloud_mode": True},
        {"cloud_mode": True},
        {"fleetapi": True},
    ],
)
def test_defaults_are_not_reported_for_a_cloud_gateway(cloud, caplog):
    """PW_TEDAPI_* set for an inverter shouldn't warn about the cloud gateway."""
    with caplog.at_level(logging.WARNING):
        assert _tedapi_transport(_config(**cloud), _settings(**BEARER)) == (None, None)
    assert not caplog.records


def test_password_default_is_named_as_the_cause(caplog):
    """PW_PASSWORD set for a Powerwall also turns bearer off for an inverter."""
    with caplog.at_level(logging.WARNING):
        result = _tedapi_transport(_config(), _settings(pw_password="p", **BEARER))
    assert result == (None, None)
    assert len(caplog.records) == 2
    assert all("PW_PASSWORD" in m for m in caplog.messages)


def test_typo_falls_back_with_a_warning(caplog):
    config = _config(tedapi_auth_mode="bearr", tedapi_api_version="V2030_01")
    with caplog.at_level(logging.WARNING):
        assert _tedapi_transport(config, _settings()) == DEFAULTS
    text = caplog.text
    assert "bearr" in text and "V2030_01" in text


def test_missing_protobuf_support_is_reported(v2026_modules, caplog):
    v2026_modules.side_effect = ImportError("runtime too old")
    with caplog.at_level(logging.ERROR):
        assert _tedapi_transport(_config(**BEARER), _settings()) == ("bearer", "V2026_06")
        assert "protobuf 6.33.6" in caplog.text and "runtime too old" in caplog.text
        # The module it tries exists in the installed library
        assert find_spec(v2026_modules.call_args.args[0]) is not None
        caplog.clear()
        _tedapi_transport(_config(), _settings())
    assert not caplog.records  # the default query set doesn't need it


@pytest.mark.asyncio
async def test_each_gateway_connects_with_its_own_transport(register):
    """A Powerwall on v1r and an inverter on bearer on one server."""
    v1r = _config(id="powerwall", rsa_key_path="/k.pem")
    inverter = _config(id="inverter", type="inverter", **BEARER)
    spy = await register(v1r, inverter)

    # The path both the first connection and TEDAPI recovery take
    for config, expected in ((v1r, DEFAULTS), (inverter, ("bearer", "V2026_06"))):
        kwargs = gateway_manager._local_connection_kwargs(config)
        assert (kwargs["tedapi_auth_mode"], kwargs["tedapi_api_version"]) == expected
    assert not spy.called


@pytest.mark.asyncio
async def test_non_tedapi_gateway_connects_as_before(register):
    config = _config(gw_pwd=None, password="p")
    await register(config)
    kwargs = gateway_manager._local_connection_kwargs(config)
    assert not [key for key in kwargs if key.startswith("tedapi")]


@pytest.mark.asyncio
async def test_hybrid_with_wifi_host_is_tedapi_and_passes_wifi_host(register):
    """Hybrid over a bridge is TEDAPI, gets transport defaults, and passes
    wifi_host to pypowerwall."""
    config = _config(
        id="bridge",
        host="192.168.180.2",
        password="p",
        wifi_host="192.168.180.32",
    )
    await register(config)
    gateway = gateway_manager.gateways["bridge"]
    assert gateway.tedapi_expected is True
    kwargs = gateway_manager._local_connection_kwargs(config)
    assert kwargs["wifi_host"] == "192.168.180.32"
    assert kwargs["password"] == "p"
    assert kwargs["gw_pwd"] == "pw"
    assert (kwargs["tedapi_auth_mode"], kwargs["tedapi_api_version"]) == DEFAULTS
    assert gateway_manager.cache["bridge"].gateway.tedapi_expected is True


def test_pypowerwall_accepts_the_arguments(monkeypatch):
    """The kwargs match the installed library: bearer reaches its TEDAPI client."""
    seen = {}

    def client(gw_pwd, **kwargs):
        seen.update(kwargs)
        raise ConnectionError("no gateway in tests")

    monkeypatch.setattr(pypowerwall, "PyPowerwallTEDAPI", client)
    try:
        pypowerwall.Powerwall(host="192.0.2.10", gw_pwd="pw", failover=False, **BEARER)
    except ConnectionError:
        pass
    assert (seen["auth_mode"], seen["tedapi_api_version"]) == ("bearer", "V2026_06")


@pytest.mark.asyncio
async def test_failed_bearer_connection_says_what_it_needs(monkeypatch, mock_pypowerwall):
    mock_pypowerwall.is_connected.return_value = False
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: mock_pypowerwall)
    config = _config(**BEARER)
    await gateway_manager.initialize([config], poll_interval=5)
    try:
        await gateway_manager._poll_gateway("gw")
        error = gateway_manager.cache["gw"].error
    finally:
        await gateway_manager.shutdown()
    assert "solar-only" in error and "RSA key" in error


@pytest.mark.asyncio
async def test_connected_log_names_bearer(monkeypatch, mock_pypowerwall, caplog):
    mock_pypowerwall.mode, mock_pypowerwall.tedapi_mode = "local", "full"
    mock_pypowerwall.tedapi.auth_mode = "bearer"
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: mock_pypowerwall)
    await gateway_manager.initialize([_config(**BEARER)], poll_interval=5)
    try:
        with caplog.at_level(logging.INFO):
            await gateway_manager._poll_gateway("gw")
    finally:
        await gateway_manager.shutdown()
    connected = [m for m in caplog.messages if m.startswith("Connected to gateway gw")]
    assert connected and "TEDAPI (bearer) mode" in connected[0], connected


@pytest.mark.parametrize(
    "tedapi_mode,auth_mode,expected",
    [
        ("full", "bearer", "TEDAPI (bearer)"),
        ("full", "basic", "TEDAPI"),
        ("hybrid", "basic", "TEDAPI"),
        ("v1r", "basic", "TEDAPI v1r"),
    ],
)
def test_connection_mode_label(tedapi_mode, auth_mode, expected):
    pw = SimpleNamespace(
        mode="local", tedapi_mode=tedapi_mode, tedapi=SimpleNamespace(auth_mode=auth_mode)
    )
    assert _connection_mode_label(pw, False) == expected


def test_stats_and_gateways_report_the_transport(client, connected_gateway):
    stats = client.get("/stats").json()
    assert stats["config"]["PW_TEDAPI_AUTH_MODE"] == "basic"
    assert stats["config"]["PW_TEDAPI_API_VERSION"] == "V2024_06"
    assert (stats["tedapi_auth_mode"], stats["tedapi_api_version"]) == DEFAULTS

    gateway = gateway_manager.gateways["test-gateway"]
    gateway.tedapi_auth_mode, gateway.tedapi_api_version = "bearer", "V2026_06"
    stats = client.get("/stats").json()
    assert (stats["tedapi_auth_mode"], stats["tedapi_api_version"]) == ("bearer", "V2026_06")
    status = stats["gateway_statuses"][0]
    assert (status["tedapi_auth_mode"], status["tedapi_api_version"]) == ("bearer", "V2026_06")

    detail = client.get("/api/gateways/test-gateway").json()["gateway"]
    assert (detail["tedapi_auth_mode"], detail["tedapi_api_version"]) == ("bearer", "V2026_06")
