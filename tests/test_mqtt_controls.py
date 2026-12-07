"""
Tests for MQTT controls (opt-in MQTT_CONTROLS bitmask, broker trust).

Every safety guard has a test that fails when the guard is removed. The
control loop runs against aiomqtt's real MessagesIterator, and discovery runs
through publish_gateway() with real Gateway/GatewayStatus objects, so
capability checks are exercised end to end rather than passed in as flags.
"""
import asyncio
import contextlib
import json
import logging
import sys
import time
import types
from unittest.mock import AsyncMock, MagicMock

import pytest
from aiomqtt import Message
from aiomqtt.client import MessagesIterator

from app.config import settings
from app.core.gateway_manager import IslandingCommandInProgressError, gateway_manager
from app.models.gateway import Gateway, GatewayStatus, PowerwallData
from app.mqtt.ha_discovery import build_discovery_payloads, control_config_topics
from app.mqtt.publisher import CONTROL_COALESCE_WINDOW_S, MqttPublisher

LOGGER = "app.mqtt.publisher"


@pytest.fixture(autouse=True)
def _battery_dispatch_opted_in(monkeypatch):
    """Dispatch tests run opted in; the opt-in tests below turn it off."""
    monkeypatch.setattr(settings, "battery_dispatch", True)

# Gateway id -> (Gateway kwargs, tedapi_mode). "hybrid" is bound to the
# shared cloud connection; "full" (TEDAPI full) can't write anything.
GATEWAYS = {
    "cloud": ({"cloud_mode": True}, "Cloud"),
    "fleet": ({"fleetapi": True}, "FleetAPI"),
    "hybrid": ({"host": "10.0.0.2"}, "full"),
    "v1r": ({"host": "10.0.0.3", "rsa_key_configured": True}, "v1r"),
    "full": ({"host": "10.0.0.4"}, "full"),
}
VALUE_CONTROLS = [
    "grid_charging_control",
    "grid_export_control",
    "mode_control",
    "reserve_control",
    "reserve_hold",
]
ISLANDING = ["go_off_grid", "reconnect_grid"]
DISPATCH = ["dispatch", "dispatch_duration", "dispatch_power", "resume"]


def _status(gateway, tedapi_mode):
    data = PowerwallData(
        tedapi_mode=tedapi_mode, mode="self_consumption", reserve=20.0,
        grid_charging=True, grid_export="pv_only", grid_status="UP",
    )
    return GatewayStatus(gateway=gateway, data=data, online=True, last_updated=time.time())


@pytest.fixture
def env(monkeypatch):
    """Controls fully enabled (all bits, broker credentials, secret)."""
    for name, value in {
        "mqtt_host": "localhost",
        "mqtt_username": "pypowerwall",
        "mqtt_password": "secret",
        "control_secret": "secret",
        "mqtt_controls": 31,
        "mqtt_topic_prefix": "pypowerwall",
        "mqtt_ha_prefix": "homeassistant",
        "mqtt_ha_discovery": True,
    }.items():
        monkeypatch.setattr(settings, name, value)
    return settings


@pytest.fixture
def gm(monkeypatch):
    """gateway_manager with the five GATEWAYS and recording control mocks."""
    monkeypatch.setattr(gateway_manager, "gateways", {})
    monkeypatch.setattr(gateway_manager, "cache", {})
    for gid, (kwargs, mode) in GATEWAYS.items():
        gw = Gateway(id=gid, name=gid, online=True, **kwargs)
        gateway_manager.gateways[gid] = gw
        gateway_manager.cache[gid] = _status(gw, mode)
    monkeypatch.setattr(gateway_manager, "_cloud_control", object())
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", "hybrid")
    monkeypatch.setattr(gateway_manager, "local_control", AsyncMock(return_value={"ok": True}))
    monkeypatch.setattr(gateway_manager, "cloud_control", AsyncMock(return_value={"ok": True}))
    return gateway_manager


class FakeClient:
    """aiomqtt.Client stand-in: aiomqtt's real MessagesIterator over a queue."""

    def __init__(self):
        self._loop = asyncio.get_running_loop()
        self._queue = asyncio.Queue()
        self._disconnected = self._loop.create_future()
        self.messages = MessagesIterator(self)
        self.published = []

    async def publish(self, topic, payload=None, qos=0, retain=False):
        self.published.append((topic, payload, retain))

    async def subscribe(self, *args, **kwargs):
        pass

    def deliver(self, topic, payload, retain=False):
        if isinstance(payload, (dict, list)):
            payload = json.dumps(payload)
        if isinstance(payload, str):
            payload = payload.encode()
        self._queue.put_nowait(Message(topic, payload, 1, retain, 1, None))


async def run_commands(*messages):
    """Deliver (topic, payload[, retain]) messages, run the loop until handled."""
    pub = MqttPublisher()
    client = FakeClient()
    for message in messages:
        client.deliver(*message)
    task = asyncio.create_task(pub._control_message_loop(client))
    for _ in range(100):
        await asyncio.sleep(0.02)
        if client._queue.empty():
            break
    await asyncio.sleep(CONTROL_COALESCE_WINDOW_S + 0.1)
    pub._shutdown = True
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
    return client


def cmd(gateway, control, payload, retain=False):
    return (f"pypowerwall/{gateway}/control/{control}/set", payload, retain)


def calls(mock):
    return [(c.args, c.kwargs) for c in mock.call_args_list]


# --- Configuration -----------------------------------------------------------


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("15", 15),
        (" 31 ", 31),
        ("0", 0),
        ("", 0),
        ("32", 32),
        ("48", 48),
        ("63", 63),
        ("reserve,mode", 0),
        ("80", 0),
        ("64", 0),
        ("-1", 0),
        ("3.5", 0),
    ],
)
def test_mqtt_controls_fails_closed(monkeypatch, caplog, raw, expected):
    """Unknown bits fail closed without stopping monitoring (80 includes 64)."""
    from app.config import Settings

    monkeypatch.setenv("MQTT_CONTROLS", raw)
    with caplog.at_level(logging.ERROR, logger="app.config"):
        assert Settings().mqtt_controls == expected
    invalid = raw.strip() not in ("", "0") and expected == 0
    assert any("Invalid MQTT_CONTROLS" in r.getMessage() for r in caplog.records) == invalid


@pytest.mark.parametrize("missing", ["mqtt_username", "mqtt_password", "control_secret", "mqtt_controls"])
def test_controls_need_credentials_secret_and_bits(env, monkeypatch, missing):
    assert settings.mqtt_controls_available
    monkeypatch.setattr(settings, missing, 0 if missing == "mqtt_controls" else None)
    assert not settings.mqtt_controls_available


def test_control_names(env, monkeypatch):
    monkeypatch.setattr(settings, "mqtt_controls", 17)
    assert settings.mqtt_control_names() == ["reserve", "islanding"]
    assert settings.mqtt_control_allowed("islanding")
    assert not settings.mqtt_control_allowed("mode")


# --- Discovery -----------------------------------------------------------------


def _announced(**kwargs):
    payloads = build_discovery_payloads("home", "Home", "pypowerwall", "homeassistant", **kwargs)
    return sorted(
        json.loads(p)["unique_id"].split("home_", 1)[1]
        for _, p in payloads
        if "/control/" in json.loads(p).get("command_topic", "")
    )


def test_discovery_follows_bits_and_capability():
    assert _announced(controls=0, writable=True, is_v1r=True) == []
    assert _announced(controls=31, writable=True, is_v1r=True) == sorted(VALUE_CONTROLS + ISLANDING)
    # Islanding needs its own bit, even on v1r
    assert _announced(controls=15, writable=True, is_v1r=True) == VALUE_CONTROLS
    # Value controls need a gateway that can write them
    assert _announced(controls=31, writable=False, is_v1r=False) == []
    assert _announced(controls=1, writable=True) == ["reserve_control", "reserve_hold"]
    assert _announced(controls=2, writable=True) == ["mode_control"]
    assert _announced(controls=4, writable=True) == ["grid_charging_control"]
    assert _announced(controls=8, writable=True) == ["grid_export_control"]
    assert _announced(controls=16, writable=True, is_v1r=False) == []


def test_control_config_topics_cover_every_control_entity():
    payloads = build_discovery_payloads(
        "home",
        "Home",
        "pypowerwall",
        "homeassistant",
        controls=63,
        writable=True,
        is_v1r=True,
        can_dispatch=True,
    )
    control_topics = {t for t, p in payloads if "/control/" in json.loads(p).get("command_topic", "")}
    assert control_topics == set(control_config_topics("home", "homeassistant"))


def test_reserve_entity_payload():
    payloads = dict(build_discovery_payloads(
        "home", "Home", "pypowerwall", "homeassistant", controls=1, writable=True
    ))
    entity = json.loads(payloads["homeassistant/number/pypowerwall_home_reserve_control/config"])
    assert entity["command_topic"] == "pypowerwall/home/control/reserve/set"
    assert entity["state_topic"] == "pypowerwall/home/reserve"
    assert (entity["min"], entity["max"], entity["step"]) == (0, 100, 1)


async def _discover(gateway_ids):
    """publish_gateway() per gateway; returns ({gw: announced}, {gw: cleared})."""
    pub = MqttPublisher()
    pub._client = AsyncMock()
    pub._connected = True
    sent = []

    async def record(self, topic, payload, retain, qos):
        sent.append((topic, payload))

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(MqttPublisher, "_safe_publish", record)
        for gid in gateway_ids:
            await pub.publish_gateway(gid, gateway_manager.get_gateway(gid))
    announced, cleared = {}, {}
    for topic, payload in sent:
        if topic not in sum((control_config_topics(g, "homeassistant") for g in gateway_ids), []):
            continue
        gid, suffix = topic.split("/")[2].split("pypowerwall_", 1)[1].split("_", 1)
        (announced if payload else cleared).setdefault(gid, []).append(suffix)
    return ({g: sorted(v) for g, v in announced.items()}, {g: sorted(v) for g, v in cleared.items()})


@pytest.mark.asyncio
async def test_discovery_per_gateway_type(env, gm):
    """Through publish_gateway(): only controls the gateway can run."""
    announced, _ = await _discover(GATEWAYS)
    assert announced == {
        "cloud": VALUE_CONTROLS,
        "fleet": VALUE_CONTROLS,
        "hybrid": VALUE_CONTROLS,
        "v1r": sorted(VALUE_CONTROLS + ISLANDING),
    }  # "full" (TEDAPI full) can't write anything


@pytest.mark.asyncio
async def test_unbound_hybrid_cloud_announces_nothing(env, gm, monkeypatch):
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", None)
    announced, _ = await _discover(["hybrid"])
    assert announced == {}


@pytest.mark.asyncio
async def test_unknown_transport_mode_is_not_v1r(env, gm):
    """Fail closed: a v1r gateway whose mode isn't known yet (cold start,
    cloud failover) gets no islanding buttons and no value controls."""
    gw = gateway_manager.gateways["v1r"]
    gateway_manager.cache["v1r"] = _status(gw, None)
    announced, _ = await _discover(["v1r"])
    assert announced == {}


@pytest.mark.asyncio
async def test_discovery_clears_controls_it_does_not_announce(env, gm, monkeypatch):
    """Stateless: a fresh process (e.g. restarted with MQTT_CONTROLS=0)
    clears every control entity, so none survive a restart."""
    monkeypatch.setattr(settings, "mqtt_controls", 0)
    announced, cleared = await _discover(["v1r"])
    assert announced == {}
    assert cleared == {"v1r": sorted(VALUE_CONTROLS + ISLANDING + DISPATCH)}


@pytest.mark.asyncio
async def test_discovery_refires_when_v1r_resolves(env, gm):
    pub = MqttPublisher()
    pub._client = AsyncMock()
    pub._connected = True
    gw = gateway_manager.gateways["v1r"]
    gateway_manager.cache["v1r"] = _status(gw, None)
    with pytest.MonkeyPatch.context() as mp:
        sent = []

        async def record(self, topic, payload, retain, qos):
            sent.append((topic, payload))

        mp.setattr(MqttPublisher, "_safe_publish", record)
        await pub.publish_gateway("v1r", gateway_manager.get_gateway("v1r"))
        sent.clear()
        gateway_manager.cache["v1r"] = _status(gw, "v1r")
        await pub.publish_gateway("v1r", gateway_manager.get_gateway("v1r"))
    assert "homeassistant/button/pypowerwall_v1r_go_off_grid/config" in {
        t for t, p in sent if p
    }


# --- Dispatch --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_routing_one_path_per_gateway(env, gm):
    """Each command runs on exactly one connection; the shared cloud only for
    the gateway it is bound to; gateways that can't write get no call."""
    await run_commands(*(cmd(g, "reserve", {"value": 30}) for g in GATEWAYS))
    assert calls(gm.cloud_control) == [(("set_reserve", 30), {"timeout": 10.0})]
    assert sorted(calls(gm.local_control)) == sorted(
        ((g, "set_reserve", 30), {"timeout": 10.0}) for g in ("cloud", "fleet", "v1r")
    )


@pytest.mark.asyncio
async def test_no_retry_after_a_failed_write(env, gm):
    gm.cloud_control.return_value = None  # e.g. timeout
    await run_commands(cmd("hybrid", "mode", {"value": "backup"}))
    assert gm.cloud_control.await_count == 1
    assert gm.local_control.await_count == 0


@pytest.mark.asyncio
async def test_unbound_shared_cloud_is_never_used(env, gm, monkeypatch, caplog):
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", "cloud")
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("hybrid", "reserve", {"value": 30}))
    assert gm.cloud_control.await_count == 0 and gm.local_control.await_count == 0
    assert "can't write it" in caplog.text


# --- PW_LOCAL_FIRST (opt-in local-first control writes, issue #149) -----------


def _connection(lan_failed=False):
    """Stand-in for a gateway's pypowerwall connection object."""
    return MagicMock(tedapi=MagicMock(lan_failed=lan_failed))


def bind_hybrid_v1r(monkeypatch, flag=True, lan_failed=False, connection=True):
    """The shared cloud bound to the v1r gateway (hybrid setup)."""
    monkeypatch.setattr(settings, "local_first", flag)
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", "v1r")
    monkeypatch.setattr(
        gateway_manager,
        "connections",
        {"v1r": _connection(lan_failed)} if connection else {},
    )


@pytest.mark.asyncio
async def test_local_first_takes_the_write_on_v1r(env, gm, monkeypatch, caplog):
    """Flag on with LAN up: the v1r gateway writes locally even though the
    shared cloud connection is bound to it - the flag's whole point."""
    bind_hybrid_v1r(monkeypatch)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "mode", {"value": "backup"}))
    assert calls(gm.local_control) == [
        (("v1r", "set_mode", "backup"), {"timeout": 10.0})
    ]
    assert gm.cloud_control.await_count == 0
    assert "applied (value='backup' via local v1r)" in caplog.text


@pytest.mark.asyncio
async def test_local_first_lan_failed_falls_back_to_cloud(env, gm, monkeypatch, caplog):
    """Flag on but the library tripped its LAN failover: the helper declines
    and the historical hybrid dispatch writes via the cloud connection."""
    bind_hybrid_v1r(monkeypatch, lan_failed=True)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "mode", {"value": "backup"}))
    assert gm.local_control.await_count == 0
    assert calls(gm.cloud_control) == [(("set_mode", "backup"), {"timeout": 10.0})]
    assert "applied (value='backup' via hybrid cloud)" in caplog.text


@pytest.mark.asyncio
async def test_local_first_no_local_connection_falls_back_to_cloud(
    env, gm, monkeypatch
):
    """Flag on but no local connection object: the helper declines and the
    historical dispatch runs (cloud, for a bound hybrid gateway)."""
    bind_hybrid_v1r(monkeypatch, connection=False)
    await run_commands(cmd("v1r", "reserve", {"value": 30}))
    assert gm.local_control.await_count == 0
    assert calls(gm.cloud_control) == [(("set_reserve", 30), {"timeout": 10.0})]


@pytest.mark.asyncio
async def test_local_first_ignores_non_v1r_gateways(env, gm, monkeypatch, caplog):
    """Flag on but TEDAPI full: the helper declines and the bound cloud
    writes exactly as it does without the flag."""
    monkeypatch.setattr(settings, "local_first", True)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("hybrid", "mode", {"value": "backup"}))
    assert gm.local_control.await_count == 0
    assert calls(gm.cloud_control) == [(("set_mode", "backup"), {"timeout": 10.0})]
    assert "via hybrid cloud" in caplog.text


@pytest.mark.asyncio
async def test_local_first_off_keeps_the_historical_cloud_path(
    env, gm, monkeypatch, caplog
):
    """Default off: with the very same live v1r setup the cloud-bound gateway
    writes via the cloud exactly as before the flag existed."""
    bind_hybrid_v1r(monkeypatch, flag=False)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "reserve", {"value": 30}))
    assert gm.local_control.await_count == 0
    assert calls(gm.cloud_control) == [(("set_reserve", 30), {"timeout": 10.0})]
    assert "applied (value=30 via hybrid cloud)" in caplog.text


@pytest.mark.asyncio
async def test_local_first_no_cloud_retry_after_a_failed_local_write(
    env, gm, monkeypatch, caplog
):
    """Flag on: a timed-out local v1r write is final - the cloud is never
    tried afterwards (it could double-apply)."""
    bind_hybrid_v1r(monkeypatch)
    gm.local_control.return_value = None
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "reserve", {"value": 30}))
    assert gm.local_control.await_count == 1
    assert gm.cloud_control.await_count == 0
    assert "failed (value=30 via local v1r)" in caplog.text


# --- PW_WIFI_V1R_FALLBACK (signed WiFi-v1r after LAN failover) -----------------


def bind_hybrid_wifi(monkeypatch, preflight=True):
    """Hybrid v1r gateway with the opt-in WiFi write transport configured."""
    monkeypatch.setattr(settings, "local_first", False)
    monkeypatch.setattr(settings, "wifi_v1r_fallback", True)
    monkeypatch.setattr(settings, "failover", True)
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", "v1r")
    conn = _connection(lan_failed=True)
    conn.tedapi.v1r = True
    conn.tedapi.wifi_v1r_transport = object()
    conn.wifi_v1r_ready = MagicMock(return_value=True)
    monkeypatch.setattr(gateway_manager, "connections", {"v1r": conn})
    monkeypatch.setattr(
        gateway_manager,
        "wifi_v1r_write_allowed",
        AsyncMock(return_value=preflight),
    )


@pytest.mark.asyncio
async def test_wifi_v1r_fallback_mqtt_takes_write(env, gm, monkeypatch, caplog):
    bind_hybrid_wifi(monkeypatch)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "mode", {"value": "backup"}))
    assert calls(gm.local_control) == [
        (("v1r", "set_mode", "backup"), {"timeout": 10.0})
    ]
    assert gm.cloud_control.await_count == 0
    assert "applied (value='backup' via local v1r (wifi))" in caplog.text


@pytest.mark.asyncio
async def test_wifi_v1r_fallback_probe_false_falls_back_to_cloud(
    env, gm, monkeypatch, caplog
):
    bind_hybrid_wifi(monkeypatch, preflight=False)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "mode", {"value": "backup"}))
    assert gm.local_control.await_count == 0
    assert calls(gm.cloud_control) == [(("set_mode", "backup"), {"timeout": 10.0})]
    assert "applied (value='backup' via hybrid cloud)" in caplog.text


@pytest.mark.asyncio
async def test_wifi_v1r_probe_false_warns_before_historical_path(
    env, monkeypatch, caplog
):
    """A failed probe sends the write to the historical path; say so."""
    bind_hybrid_wifi(monkeypatch, preflight=False)
    with caplog.at_level(logging.WARNING):
        assert await gateway_manager.control_write("v1r", "set_mode", "backup") == (
            None,
            None,
        )
    assert "WiFi v1r probe failed; using the historical write path" in caplog.text


@pytest.mark.asyncio
async def test_wifi_v1r_fallback_islanding_probe_false_rejected(
    env, gm, monkeypatch, caplog
):
    bind_hybrid_wifi(monkeypatch, preflight=False)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(
            cmd("v1r", "islanding", {"action": "off_grid", "confirm": True})
        )
    assert gm.local_control.await_count == 0
    assert "WiFi v1r unavailable for islanding" in caplog.text


@pytest.mark.asyncio
async def test_wifi_v1r_mqtt_islanding_checks_safety_before_probe(
    env, gm, monkeypatch, caplog
):
    bind_hybrid_wifi(monkeypatch)
    monkeypatch.setattr(
        gateway_manager,
        "check_islanding_safety",
        MagicMock(side_effect=IslandingCommandInProgressError("still running")),
    )
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(
            cmd("v1r", "islanding", {"action": "off_grid", "confirm": True})
        )
    assert gm.local_control.await_count == 0
    gateway_manager.wifi_v1r_write_allowed.assert_not_awaited()
    assert "failed" in caplog.text


@pytest.mark.asyncio
async def test_wifi_v1r_fallback_islanding_probe_true_dispatches(
    env, gm, monkeypatch, caplog
):
    bind_hybrid_wifi(monkeypatch)
    gm.local_control.return_value = {"result": 1}
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(
            cmd("v1r", "islanding", {"action": "off_grid", "confirm": True})
        )
    assert gm.local_control.await_count == 1
    assert gm.cloud_control.await_count == 0
    assert "applied (action=off_grid via local v1r (wifi))" in caplog.text


@pytest.mark.parametrize("control, value, ok", [
    ("reserve", 0, True), ("reserve", 100, True), ("reserve", 101, False),
    ("reserve", -1, False), ("reserve", True, False), ("reserve", "30", False),
    ("reserve", 30.5, False), ("reserve", 40.0, False), ("reserve", None, False),
    ("mode", "autonomous", True), ("mode", "eco", False), ("mode", ["backup"], False),
    ("grid_charging", False, True), ("grid_charging", "true", False), ("grid_charging", 1, False),
    ("grid_export", "pv_only", True), ("grid_export", "always", False), ("grid_export", True, False),
])
@pytest.mark.asyncio
async def test_value_checks(env, gm, caplog, control, value, ok):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("cloud", control, {"value": value}))
    assert (gm.local_control.await_count == 1) == ok
    if not ok:
        # The rejection says what is accepted (e.g. 30.5 for reserve)
        hint = {"reserve": "a whole number from 0 to 100", "mode": "self_consumption",
                "grid_charging": "true or false", "grid_export": "battery_ok"}[control]
        assert hint in caplog.text


@pytest.mark.parametrize("value, message", [
    (40.0, "rejected: 40.0 has a decimal point, send 40 (a whole number from 0 to 100)"),
    (150.0, "rejected: invalid value 150.0 (must be a whole number from 0 to 100)"),
    (40.5, "rejected: invalid value 40.5 (must be a whole number from 0 to 100)"),
])
@pytest.mark.asyncio
async def test_reserve_decimal_nudge(env, gm, caplog, value, message):
    """A whole-number float reads as valid, so name the decimal point."""
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("cloud", "reserve", {"value": value}))
    assert gm.local_control.await_count == 0
    assert message in caplog.text


@pytest.mark.asyncio
async def test_disabled_bit_is_rejected(env, gm, monkeypatch, caplog):
    monkeypatch.setattr(settings, "mqtt_controls", 15)  # everything but islanding
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", "islanding", {"action": "off_grid", "confirm": True}))
    assert gm.local_control.await_count == 0
    assert "bit not set" in caplog.text


@pytest.mark.parametrize("topic, payload, reason", [
    ("pypowerwall/nope/control/reserve/set", {"value": 30}, "unknown gateway"),
    ("pypowerwall/cloud/control/charge/set", {"value": 30}, "unknown control"),
    ("pypowerwall/cloud/control/reserve/set/x", {"value": 30}, "malformed topic"),
    ("pypowerwall/cloud/control/reserve/set", "not json", "not a JSON object"),
    ("pypowerwall/cloud/control/reserve/set", [30], "not a JSON object"),
    ("pypowerwall/cloud/control/reserve/set",
     json.dumps({"value": 30, "pad": "x" * 2000}), "byte cap"),
])
@pytest.mark.asyncio
async def test_bad_commands_are_rejected(env, gm, caplog, topic, payload, reason):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands((topic, payload))
    assert gm.local_control.await_count == 0
    assert reason in caplog.text


@pytest.mark.asyncio
async def test_multi_level_topic_prefix(env, gm, monkeypatch):
    monkeypatch.setattr(settings, "mqtt_topic_prefix", "home/powerwall")
    await run_commands(("home/powerwall/cloud/control/reserve/set", {"value": 30}),
                       ("pypowerwall/cloud/control/reserve/set", {"value": 40}))
    assert calls(gm.local_control) == [(("cloud", "set_reserve", 30), {"timeout": 10.0})]


@pytest.mark.parametrize("payload", [
    {"action": "off_grid"},
    {"action": "off_grid", "confirm": False},
    {"action": "off_grid", "confirm": "true"},
    {"action": "island", "confirm": True},
])
@pytest.mark.asyncio
async def test_islanding_needs_action_and_confirm(env, gm, caplog, payload):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", "islanding", payload))
    assert gm.local_control.await_count == 0
    assert "confirm:true" in caplog.text


@pytest.mark.parametrize("gateway", ["cloud", "hybrid", "full"])
@pytest.mark.asyncio
async def test_islanding_only_on_v1r(env, gm, caplog, gateway):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd(gateway, "islanding", {"action": "off_grid", "confirm": True}))
    assert gm.local_control.await_count == 0 and gm.cloud_control.await_count == 0
    assert "no confirmed v1r transport" in caplog.text


@pytest.mark.asyncio
async def test_islanding_rejected_while_mode_unknown(env, gm):
    gateway_manager.cache["v1r"] = _status(gateway_manager.gateways["v1r"], None)
    await run_commands(cmd("v1r", "islanding", {"action": "off_grid", "confirm": True}))
    assert gm.local_control.await_count == 0


@pytest.mark.asyncio
async def test_islanding_dispatch(env, gm):
    gm.local_control.return_value = {"result": 1}
    await run_commands(cmd("v1r", "islanding", {"action": "off_grid", "confirm": True}))
    await run_commands(cmd("v1r", "islanding", {"action": "on_grid", "confirm": True}))
    assert calls(gm.local_control) == [
        (("v1r", "go_off_grid"), {"timeout": 10.0, "confirm": True}),
        (("v1r", "reconnect_grid"), {"timeout": 10.0}),
    ]


@pytest.mark.parametrize("result, applied", [
    ({"result": 1}, True), ({"result": 0}, False), ({"result": True}, False),
    ({"result": "1"}, False), ({"error": "x", "result": 1}, False), (None, False),
])
@pytest.mark.asyncio
async def test_islanding_needs_hardware_ack(env, gm, caplog, result, applied):
    gm.local_control.return_value = result
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "islanding", {"action": "off_grid", "confirm": True}))
    assert ("applied" in caplog.text) == applied
    assert ("failed" in caplog.text) == (not applied)


@pytest.mark.asyncio
async def test_islanding_cooldown_does_not_stop_the_loop(env, gm, caplog):
    gm.local_control.side_effect = [RuntimeError("rate limited"), {"ok": True}]
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(
            cmd("v1r", "islanding", {"action": "off_grid", "confirm": True}),
        )
        await run_commands(cmd("v1r", "reserve", {"value": 25}))
    assert "rate limited" in caplog.text
    assert gm.local_control.await_count == 2


@pytest.mark.parametrize("result", [None, {"error": "Failed to write config"}, {"ERROR": "x"}])
@pytest.mark.asyncio
async def test_failed_writes_are_not_reported_as_applied(env, gm, caplog, result):
    gm.local_control.return_value = result
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("cloud", "reserve", {"value": 30}))
    assert "applied" not in caplog.text and "failed" in caplog.text


@pytest.mark.asyncio
async def test_audit_log_names_gateway_value_and_path(env, gm, caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("hybrid", "mode", {"value": "backup"}),
                           cmd("fleet", "reserve", {"value": 40}))
    assert "'mode' for 'hybrid' applied (value='backup' via hybrid cloud)" in caplog.text
    assert "'reserve' for 'fleet' applied (value=40 via fleetapi)" in caplog.text


@pytest.mark.asyncio
async def test_received_text_is_escaped_in_logs(env, gm, caplog):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("cloud", "mode", {"value": "x\nINFO forged line"}))
    assert "\nINFO forged line" not in caplog.text
    assert "'x\\nINFO forged line'" in caplog.text


@pytest.mark.asyncio
async def test_unexpected_error_is_contained(env, gm, caplog):
    gm.local_control.side_effect = [ValueError("boom"), {"ok": True}]
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("cloud", "reserve", {"value": 10}),
                           cmd("fleet", "reserve", {"value": 20}))
    assert gm.local_control.await_count == 2
    assert "boom" in caplog.text


# --- Control loop: bursts, retained commands, message safety -------------------


@pytest.fixture
def dispatch_env(env, gm, monkeypatch):
    """Enable only dispatch, with independent live and cached transports."""
    monkeypatch.setattr(settings, "mqtt_controls", 32)
    for gateway_id, (_, mode) in GATEWAYS.items():
        gm.connections[gateway_id] = MagicMock(tedapi_mode=mode)
    return env


def test_dispatch_bit_names_and_legacy_masks(env, monkeypatch) -> None:
    for mask in (0, 15, 31):
        monkeypatch.setattr(settings, "mqtt_controls", mask)
        assert all(not settings.mqtt_control_allowed(name) for name in DISPATCH)
    monkeypatch.setattr(settings, "mqtt_controls", 32)
    assert settings.mqtt_control_names() == ["dispatch"]
    assert all(settings.mqtt_control_allowed(name) for name in DISPATCH)
    assert not settings.mqtt_control_allowed("reserve")


def test_dispatch_discovery_payloads() -> None:
    assert _announced(controls=32, is_v1r=True) == []
    assert _announced(controls=31, can_dispatch=True, writable=True) == VALUE_CONTROLS
    assert _announced(controls=32, can_dispatch=True) == DISPATCH
    payloads = dict(
        build_discovery_payloads(
            "home", "Home", "custom/powerwall", "ha", controls=32, can_dispatch=True
        )
    )
    for suffix, minimum, maximum, unit in (
        ("dispatch_power", -100000, 100000, "W"),
        ("dispatch_duration", 1, 86400, "s"),
    ):
        entity = json.loads(payloads[f"ha/number/pypowerwall_home_{suffix}/config"])
        assert entity["command_topic"] == f"custom/powerwall/home/control/{suffix}/set"
        assert entity["state_topic"] == f"custom/powerwall/home/{suffix}"
        assert (entity["min"], entity["max"], entity["step"]) == (minimum, maximum, 1)
        assert entity["unit_of_measurement"] == unit
        assert entity["mode"] == "box"
        assert not entity.get("retain", False)
    start = json.loads(payloads["ha/button/pypowerwall_home_dispatch/config"])
    resume = json.loads(payloads["ha/button/pypowerwall_home_resume/config"])
    assert json.loads(start["payload_press"]) == {"confirm": True}
    assert json.loads(resume["payload_press"]) == {}
    assert start["availability_mode"] == "all" and len(start["availability"]) == 2


@pytest.mark.asyncio
async def test_dispatch_discovery_tracks_live_connection(dispatch_env, gm) -> None:
    # Cached v1r alone is insufficient; live v1r works even with a stale cache.
    gm.connections["v1r"].tedapi_mode = "full"
    gm.connections["hybrid"].tedapi_mode = "v1r"
    announced, _ = await _discover(GATEWAYS)
    assert announced == {"hybrid": DISPATCH}
    gm.connections.clear()
    announced, _ = await _discover(GATEWAYS)
    assert announced == {}


@pytest.mark.asyncio
async def test_dispatch_discovery_refires_and_clears_on_capability_loss(
    dispatch_env, gm
) -> None:
    pub = MqttPublisher()
    pub._client = AsyncMock()
    pub._connected = True
    connection = gm.connections["v1r"]
    for mode, present in (("full", False), ("v1r", True), (None, False)):
        pub._client.reset_mock()
        connection.tedapi_mode = mode
        await pub.publish_gateway("v1r", gm.get_gateway("v1r"))
        topic = "homeassistant/button/pypowerwall_v1r_dispatch/config"
        published = [
            c.args[1] for c in pub._client.publish.call_args_list if c.args[0] == topic
        ]
        assert len(published) == 1 and bool(published[0]) is present
    pub._client.reset_mock()
    connection.tedapi_mode = "v1r"
    await pub.publish_gateway("v1r", gm.get_gateway("v1r"))
    states = {c.args[0]: c.args[1] for c in pub._client.publish.call_args_list}
    assert states["pypowerwall/v1r/dispatch_power"] == "-500"
    assert states["pypowerwall/v1r/dispatch_duration"] == "30"


@pytest.mark.parametrize(
    "watts,seconds", [(-500, 30), (500, 1), (0, 86400), (12.5, 60)]
)
@pytest.mark.asyncio
async def test_mqtt_dispatch_and_resume_stay_local(
    dispatch_env, gm, monkeypatch, watts, seconds, caplog
) -> None:
    # A bound hybrid cloud connection and local-first policy cannot reroute it.
    monkeypatch.setattr(settings, "local_first", True)
    monkeypatch.setattr(settings, "timeout", 12)
    gm.connections["hybrid"].tedapi_mode = "v1r"
    # Replies as the library sends them, so both log as acknowledged
    gm.local_control.side_effect = [
        {"power_watts": watts, "duration_seconds": seconds},
        {"resume_battery_operation": True},
    ]
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(
            cmd(
                "hybrid",
                "dispatch",
                {
                    "power_watts": watts,
                    "duration_seconds": seconds,
                    "confirm": True,
                },
            ),
            cmd("hybrid", "resume", {}),
        )
    assert calls(gm.local_control) == [
        (("hybrid", "dispatch_battery_power", watts, seconds), {"timeout": 17.0}),
        (("hybrid", "resume_battery_operation"), {"timeout": 17.0}),
    ]
    gm.cloud_control.assert_not_awaited()
    assert "acknowledged" in caplog.text and "check actual battery power" in caplog.text
    assert "applied" not in caplog.text


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"confirm": False},
        {"confirm": "true"},
        {"confirm": True, "power_watts": 500},
        {"confirm": True, "duration_seconds": 30},
        {"confirm": True, "power_watts": "500", "duration_seconds": 30},
        {"confirm": True, "power_watts": True, "duration_seconds": 30},
        {"confirm": True, "power_watts": float("nan"), "duration_seconds": 30},
        {"confirm": True, "power_watts": float("inf"), "duration_seconds": 30},
        {"confirm": True, "power_watts": 10**400, "duration_seconds": 30},
        {"confirm": True, "power_watts": 0, "duration_seconds": True},
        {"confirm": True, "power_watts": 0, "duration_seconds": 30.0},
        {"confirm": True, "power_watts": 0, "duration_seconds": "30"},
        {"confirm": True, "power_watts": 0, "duration_seconds": 0},
        {"confirm": True, "power_watts": 0, "duration_seconds": 86401},
        {"confirm": True, "duration": 30},
    ],
)
@pytest.mark.asyncio
async def test_mqtt_dispatch_rejects_invalid_parameters(
    dispatch_env, gm, payload, caplog
) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", "dispatch", payload))
    gm.local_control.assert_not_awaited()
    assert "rejected:" in caplog.text


@pytest.mark.parametrize(
    "control,payload",
    [
        ("dispatch", {"confirm": True}),
        ("resume", {}),
        ("dispatch_power", {"value": 500}),
        ("dispatch_duration", {"value": 60}),
    ],
)
@pytest.mark.parametrize("mode", [None, "full", "cloud", "missing"])
@pytest.mark.asyncio
async def test_mqtt_dispatch_requires_live_v1r(
    dispatch_env, gm, control, payload, mode, caplog
) -> None:
    if mode == "missing":
        del gm.connections["v1r"]
    else:
        gm.connections["v1r"].tedapi_mode = mode
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", control, payload))
    gm.local_control.assert_not_awaited()
    gm.cloud_control.assert_not_awaited()
    assert "no confirmed live v1r transport" in caplog.text


@pytest.mark.parametrize(
    "control,payload",
    [
        ("dispatch", {"confirm": True}),
        ("resume", {}),
        ("dispatch_power", {"value": 500}),
        ("dispatch_duration", {"value": 60}),
    ],
)
@pytest.mark.asyncio
async def test_mqtt_dispatch_requires_its_own_bit(
    env, gm, control, payload, caplog
) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", control, payload))
    gm.local_control.assert_not_awaited()
    assert "bit not set" in caplog.text


@pytest.mark.asyncio
async def test_dispatch_prepared_inputs_are_isolated_and_only_start_on_command(
    dispatch_env, gm
) -> None:
    pub = MqttPublisher()
    pub._connected = True
    pub._client = AsyncMock()

    async def send(gateway: str, control: str, payload: dict) -> None:
        topic, data, _ = cmd(gateway, control, payload)
        await pub._handle_control_message(topic, json.dumps(data).encode())

    gm.connections["hybrid"].tedapi_mode = "v1r"
    await send("v1r", "dispatch_power", {"value": 1200})
    await send("v1r", "dispatch_duration", {"value": 120})
    gm.local_control.assert_not_awaited()
    pub._discovery_sent.clear()  # A broker reconnect must not reset prepared inputs.
    await send("v1r", "dispatch", {"confirm": True})
    await send("hybrid", "dispatch", {"confirm": True})
    assert [c.args for c in gm.local_control.call_args_list] == [
        ("v1r", "dispatch_battery_power", 1200, 120),
        ("hybrid", "dispatch_battery_power", -500, 30),
    ]
    states = {c.args[0]: c.args[1] for c in pub._client.publish.call_args_list}
    assert states["pypowerwall/v1r/dispatch_power"] == "1200"
    assert states["pypowerwall/v1r/dispatch_duration"] == "120"
    assert MqttPublisher()._dispatch_parameters == {}  # Restart resets the inputs.


@pytest.mark.parametrize(
    "control,value",
    [
        ("dispatch_power", True),
        ("dispatch_power", "500"),
        ("dispatch_power", float("inf")),
        ("dispatch_power", None),
        ("dispatch_duration", 0),
        ("dispatch_duration", 86401),
        ("dispatch_duration", True),
        ("dispatch_duration", 30.0),
    ],
)
@pytest.mark.asyncio
async def test_invalid_dispatch_inputs_do_not_change_prepared_values(
    dispatch_env, gm, control, value
) -> None:
    pub = MqttPublisher()
    topic, data, _ = cmd("v1r", control, {"value": value})
    await pub._handle_control_message(topic, json.dumps(data).encode())
    assert pub._dispatch_parameters == {}
    gm.local_control.assert_not_awaited()


@pytest.mark.parametrize(
    "result", [None, False, {}, [], {"error": "x"}, {"ERROR": "x"}]
)
@pytest.mark.asyncio
async def test_dispatch_failure_is_not_acknowledged(
    dispatch_env, gm, result, caplog
) -> None:
    gm.local_control.return_value = result
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", "dispatch", {"confirm": True}))
    assert gm.local_control.await_count == 1
    gm.cloud_control.assert_not_awaited()
    assert "failed" in caplog.text and "acknowledged" not in caplog.text


@pytest.mark.parametrize(
    "control,payload,result",
    [
        # Copilot on #184: these were logged as acknowledged
        ("resume", {}, {"resume_battery_operation": False}),
        ("dispatch", {"confirm": True}, {"power_watts": 400, "duration_seconds": 30}),
        ("dispatch", {"confirm": True}, {"power_watts": -500, "duration_seconds": 60}),
        # bool is an int in Python (False == 0, True == 1): not an ack
        (
            "dispatch",
            {"confirm": True, "power_watts": 0, "duration_seconds": 1},
            {"power_watts": False, "duration_seconds": True},
        ),
    ],
)
@pytest.mark.asyncio
async def test_mismatched_or_false_ack_is_not_acknowledged(
    dispatch_env, gm, caplog, control, payload, result
) -> None:
    gm.local_control.return_value = result
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", control, payload))
    assert gm.local_control.await_count == 1
    assert "failed" in caplog.text and "acknowledged" not in caplog.text


@pytest.mark.parametrize(
    "control,payload,result",
    [
        ("resume", {}, {"resume_battery_operation": True}),
        ("dispatch", {"confirm": True}, {"power_watts": -500, "duration_seconds": 30}),
    ],
)
@pytest.mark.asyncio
async def test_matching_ack_is_acknowledged(
    dispatch_env, gm, caplog, control, payload, result
) -> None:
    gm.local_control.return_value = result
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await run_commands(cmd("v1r", control, payload))
    assert "acknowledged" in caplog.text and "failed" not in caplog.text


@pytest.mark.asyncio
async def test_dispatch_retained_messages_and_bursts(dispatch_env, gm) -> None:
    # Dispatch and resume are barriers: each runs, in the order sent.
    await run_commands(
        cmd(
            "v1r",
            "dispatch",
            {"confirm": True, "power_watts": 500, "duration_seconds": 1},
        ),
        cmd("v1r", "resume", {}),
        cmd(
            "v1r",
            "dispatch",
            {"confirm": True, "power_watts": -500, "duration_seconds": 30},
        ),
    )
    assert [c.args for c in gm.local_control.call_args_list] == [
        ("v1r", "dispatch_battery_power", 500, 1),
        ("v1r", "resume_battery_operation"),
        ("v1r", "dispatch_battery_power", -500, 30),
    ]
    gm.local_control.reset_mock()
    client = await run_commands(
        cmd("v1r", "dispatch", {"confirm": True}, retain=True),
        cmd("v1r", "resume", {}, retain=True),
        cmd("v1r", "dispatch_power", {"value": 500}, retain=True),
    )
    gm.local_control.assert_not_awaited()
    assert len(client.published) == 3
    assert all(payload == b"" and retained for _, payload, retained in client.published)


@pytest.mark.asyncio
async def test_dispatch_invalid_resume_and_worker_failure_do_not_stop_loop(
    dispatch_env, gm, caplog
) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", "resume", {"value": "resume"}))
        gm.local_control.assert_not_awaited()
        gm.local_control.side_effect = [RuntimeError("worker failed"), {"ok": True}]
        await run_commands(
            cmd("v1r", "dispatch", {"confirm": True}), cmd("v1r", "resume", {})
        )
    assert gm.local_control.await_count == 2
    assert "worker failed" in caplog.text
    assert "resume requires an empty JSON object" in caplog.text


@pytest.mark.asyncio
async def test_burst_collapses_to_latest_per_topic(env, gm):
    await run_commands(*(cmd("cloud", "reserve", {"value": v}) for v in range(50)))
    assert calls(gm.local_control) == [(("cloud", "set_reserve", 49), {"timeout": 10.0})]


@pytest.mark.asyncio
async def test_burst_keeps_the_order_of_latest_commands(env, gm):
    await run_commands(cmd("cloud", "mode", {"value": "backup"}),
                       cmd("cloud", "reserve", {"value": 30}),
                       cmd("cloud", "mode", {"value": "autonomous"}))
    assert [c[0][1:] for c in calls(gm.local_control)] == [
        ("set_reserve", 30), ("set_mode", "autonomous")
    ]


@pytest.mark.asyncio
async def test_retained_replay_is_not_executed(env, gm, caplog):
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        client = await run_commands(cmd("cloud", "reserve", {"value": 30}, retain=True))
    assert gm.local_control.await_count == 0
    assert "retained commands are not executed" in caplog.text
    assert ("pypowerwall/cloud/control/reserve/set", b"", True) in client.published


@pytest.mark.asyncio
async def test_every_command_topic_is_cleared(env, gm):
    """A command published retained while we're connected arrives with
    retain=0, so after running it the retained copy must be deleted."""
    client = await run_commands(cmd("cloud", "reserve", {"value": 30}))
    assert gm.local_control.await_count == 1
    assert client.published == [("pypowerwall/cloud/control/reserve/set", b"", True)]


@pytest.mark.asyncio
async def test_empty_payload_is_ignored_quietly(env, gm, caplog):
    """The echo of a retained clear is an empty message: nothing to run,
    nothing to warn about, no clear of its own."""
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        client = await run_commands(cmd("cloud", "reserve", b""))
    assert gm.local_control.await_count == 0
    assert caplog.text == ""
    assert client.published == []


@pytest.mark.asyncio
async def test_no_message_lost_at_the_window_deadline(env, gm):
    """Regression: wait_for() around __anext__() could drop a message that
    arrived just as the coalesce window closed. Deliver the second command at
    many offsets around the deadline; it must always run."""
    pub = MqttPublisher()
    loop = asyncio.get_running_loop()
    for i in range(-50, 51):
        client = FakeClient()
        messages = client.messages.__aiter__()
        client.deliver(*cmd("cloud", "reserve", {"value": 1}))
        first = await messages.__anext__()
        loop.call_at(
            loop.time() + CONTROL_COALESCE_WINDOW_S + i * 40e-6,
            client.deliver, *cmd("fleet", "reserve", {"value": 2}),
        )
        batch = await pub._collect_control_burst(messages, first)
        await asyncio.sleep(0.005)
        assert len(batch) + client._queue.qsize() == 2, f"lost at offset {i * 40} us"


@pytest.mark.asyncio
async def test_loop_end_forces_reconnect(env, gm, caplog):
    pub = MqttPublisher()
    pub._connected = True
    client = FakeClient()
    client._disconnected.set_exception(RuntimeError("broker gone"))
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await asyncio.wait_for(pub._control_message_loop(client), timeout=5)
    assert pub._connected is False
    assert "forcing reconnect" in caplog.text


# --- Connection loop: startup logging and the control task --------------------


def _fake_aiomqtt(monkeypatch, enter):
    """Replace aiomqtt with a stub whose Client context runs `enter`."""

    class FakeCM:
        async def __aenter__(self):
            return enter()

        async def __aexit__(self, *args):
            return False

    module = types.ModuleType("aiomqtt")
    module.Client = lambda **kwargs: FakeCM()
    module.Will = lambda **kwargs: object()
    monkeypatch.setitem(sys.modules, "aiomqtt", module)
    monkeypatch.setattr(MqttPublisher, "_safe_publish", AsyncMock())


@pytest.mark.parametrize("missing", ["mqtt_username", "mqtt_password", "control_secret"])
@pytest.mark.asyncio
async def test_says_why_controls_are_off(env, monkeypatch, caplog, missing):
    monkeypatch.setattr(settings, missing, None)
    pub = MqttPublisher()

    def enter():
        pub._shutdown = True  # one pass
        return AsyncMock()

    _fake_aiomqtt(monkeypatch, enter)
    env_name = {"mqtt_username": "MQTT_USERNAME", "mqtt_password": "MQTT_PASSWORD",
                "control_secret": "PW_CONTROL_SECRET"}[missing]
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await asyncio.wait_for(pub._connection_loop(), timeout=5)
        pub._shutdown = False
        await asyncio.wait_for(pub._connection_loop(), timeout=5)  # reconnect
    warnings = [r.getMessage() for r in caplog.records if "but disabled" in r.getMessage()]
    assert len(warnings) == 1 and warnings[0].endswith(f"set {env_name}")


@pytest.mark.parametrize(
    "mask,names,warning",
    [
        (31, "reserve, mode, grid_charging, grid_export, islanding", "MQTT ISLANDING"),
        (32, "dispatch", "MQTT BATTERY DISPATCH"),
        (32, "dispatch", "could void your Tesla warranty"),
    ],
)
@pytest.mark.asyncio
async def test_startup_names_enabled_controls_and_warns_on_islanding(
    env, monkeypatch, caplog, mask, names, warning
):
    monkeypatch.setattr(settings, "mqtt_controls", mask)
    monkeypatch.setattr(settings, "mqtt_topic_prefix", "home")
    pub = MqttPublisher()

    def enter():
        pub._shutdown = True
        return MagicMock(subscribe=AsyncMock(), messages=MagicMock())

    _fake_aiomqtt(monkeypatch, enter)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await asyncio.wait_for(pub._connection_loop(), timeout=5)
    assert f"enabled: {names}" in caplog.text
    assert warning in caplog.text
    assert "ACL home/+/control/#" in caplog.text


@pytest.mark.asyncio
async def test_subscribe_error_reconnects_and_retries(env, monkeypatch, caplog):
    """A failed control subscribe must not leave the connection up without
    controls: reconnect (after the backoff) and subscribe again."""
    pub = MqttPublisher()
    clients = []

    def enter():
        client = MagicMock(messages=MagicMock())
        if not clients:
            client.subscribe = AsyncMock(side_effect=RuntimeError("timeout"))
        else:
            client.subscribe = AsyncMock(return_value=(1,))
            pub._shutdown = True
        clients.append(client)
        return client

    _fake_aiomqtt(monkeypatch, enter)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await asyncio.wait_for(pub._connection_loop(), timeout=10)
    assert len(clients) == 2
    assert "control subscribe failed: timeout" in caplog.text
    assert "MQTT controls subscribed" in caplog.text


@pytest.mark.asyncio
async def test_refused_subscribe_is_an_error_not_a_reconnect_loop(env, monkeypatch, caplog):
    """A broker that refuses the subscription (0x80, e.g. its ACL) doesn't
    raise: say so, run no control task, keep the connection for monitoring."""
    pub = MqttPublisher()
    clients = []

    def enter():
        pub._shutdown = True
        client = MagicMock(messages=MagicMock(), subscribe=AsyncMock(return_value=(0x80,)))
        clients.append(client)
        return client

    _fake_aiomqtt(monkeypatch, enter)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await asyncio.wait_for(pub._connection_loop(), timeout=5)
    assert len(clients) == 1
    assert "refused the subscription to pypowerwall/+/control/+/set" in caplog.text
    assert "MQTT controls subscribed" not in caplog.text
    assert not [t for t in asyncio.all_tasks() if t.get_name() == "mqtt-control-handler"]


@pytest.mark.asyncio
async def test_dead_control_task_triggers_reconnect(env, monkeypatch, caplog):
    pub = MqttPublisher()
    connects = []

    def enter():
        connects.append(1)
        if len(connects) > 1:
            pub._shutdown = True  # stop after the reconnect
        return FakeClient()

    _fake_aiomqtt(monkeypatch, enter)

    async def kill_control_task():
        for _ in range(100):
            await asyncio.sleep(0.05)
            for task in asyncio.all_tasks():
                if task.get_name() == "mqtt-control-handler":
                    task.cancel()
                    return
        raise AssertionError("control task never started")

    loop_task = asyncio.create_task(pub._connection_loop())
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await asyncio.wait_for(kill_control_task(), timeout=10)
        await asyncio.wait_for(loop_task, timeout=30)
    assert "ended unexpectedly" in caplog.text
    assert len(connects) >= 2


# --- Shared cloud connection: bound only to an unambiguous site ----------------


class _CloudClient:
    def __init__(self, sites, sitefile=None):
        self._sites, self.sitefile = sites, sitefile

    def getsites(self):
        return self._sites


@pytest.mark.asyncio
async def test_no_site_check_without_mqtt_controls(env, monkeypatch, caplog):
    """The binding is only for MQTT controls: with them off, no cloud call
    and no warning, even on an ambiguous multi-site account."""
    monkeypatch.setattr(settings, "mqtt_controls", 0)
    monkeypatch.setattr(settings, "cloud_read_fallback", False)
    monkeypatch.setattr(settings, "siteid", None)
    client = MagicMock(sitefile=None)
    monkeypatch.setattr(gateway_manager, "_cloud_control", MagicMock(client=client))
    with caplog.at_level(logging.WARNING, logger="app.core.gateway_manager"):
        assert await gateway_manager._cloud_site_unambiguous() is False
    client.getsites.assert_not_called()
    assert caplog.text == ""


@pytest.mark.parametrize("siteid, fleetapi, mode, sitefile, sites, bound", [
    ("123", False, "cloud", False, [1, 2], True),    # PW_SITEID picks the site
    (None, True, "fleetapi", False, [1, 2], True),   # FleetAPI: site from its own setup
    # Configured FleetAPI that failed over to Cloud: the Cloud client picks
    # the account's first site, so the FleetAPI exemption must not apply
    (None, True, "cloud", False, [1, 2], False),
    (None, False, "cloud", True, [1, 2], True),      # site chosen with pypowerwall setup
    (None, False, "cloud", False, [1], True),        # single-site account
    (None, False, "cloud", False, [1, 2], False),    # ambiguous: would default to sites[0]
    (None, False, "cloud", False, None, False),      # unknown
])
@pytest.mark.asyncio
async def test_shared_cloud_binds_only_to_an_unambiguous_site(
    env, monkeypatch, tmp_path, caplog, siteid, fleetapi, mode, sitefile, sites, bound
):
    from app.config import GatewayConfig
    gm_module = sys.modules["app.core.gateway_manager"]

    path = tmp_path / ".pypowerwall.site"
    if sitefile:
        path.write_text("2")
    created = {}

    def fake_powerwall(**kwargs):
        created.update(kwargs)
        return types.SimpleNamespace(
            client=_CloudClient(sites, str(path)),
            cloudmode=True,
            mode=mode,
            is_connected=lambda: True,
        )

    monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", fake_powerwall)
    monkeypatch.setattr(settings, "siteid", siteid)
    monkeypatch.setattr(gateway_manager, "_cloud_control", None)
    monkeypatch.setattr(gateway_manager, "_cloud_control_gateway_id", None)
    config = GatewayConfig(id="home", host="10.0.0.2", email="a@b.c", fleetapi=fleetapi)
    with caplog.at_level(logging.WARNING, logger="app.core.gateway_manager"):
        await gateway_manager._init_cloud_control([config])
    retry = gateway_manager._cloud_site_bind_task
    # Only a failed lookup (sites None) schedules a retry
    assert (retry is not None) == (sites is None)
    if retry is not None:
        retry.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await retry
    assert gateway_manager._cloud_control_gateway_id == ("home" if bound else None)
    assert ("PW_SITEID" in caplog.text) == (not bound)
    # PW_SITEID reaches the cloud client as the integer it compares with
    assert created.get("siteid") == (123 if siteid else None)


# --- Dispatch: burst ordering, prepared-input publishing, opt-in (#184) -------


def _message(topic, payload, retain=False):
    return Message(
        topic,
        json.dumps(payload).encode(),
        qos=1,
        retain=retain,
        mid=1,
        properties=None,
    )


def test_latest_commands_treats_start_and_resume_as_barriers() -> None:
    power = "pypowerwall/v1r/control/dispatch_power/set"
    start = "pypowerwall/v1r/control/dispatch/set"
    resume = "pypowerwall/v1r/control/resume/set"
    batch = [
        _message(power, {"value": 100}),
        _message(power, {"value": 500}),  # coalesced with the 100 before it
        _message(start, {"confirm": True}),
        _message(start, {"confirm": True}),  # a second press: collapsed
        _message(power, {"value": -1000}),
        _message(resume, {}),
    ]
    commands = MqttPublisher._latest_commands(batch)
    assert [(t, json.loads(p)) for t, p, _ in commands] == [
        (power, {"value": 500}),
        (start, {"confirm": True}),
        (power, {"value": -1000}),
        (resume, {}),
    ]


@pytest.mark.asyncio
async def test_start_uses_inputs_sent_before_it_in_a_burst(dispatch_env, gm) -> None:
    # Copilot on #184: power 500, Start, power -1000 in one burst used the old
    # prepared power, because coalescing moved Start ahead of both inputs.
    await run_commands(
        cmd("v1r", "dispatch_power", {"value": 500}),
        cmd("v1r", "dispatch", {"confirm": True}),
        cmd("v1r", "dispatch_power", {"value": -1000}),
    )
    assert [c.args for c in gm.local_control.call_args_list] == [
        ("v1r", "dispatch_battery_power", 500, 30),
    ]


@pytest.mark.asyncio
async def test_concurrent_publish_cannot_overwrite_a_newer_input() -> None:
    # Copilot on #184: a poll snapshots duration 30 and pauses mid-publish; an
    # input sets 120 and publishes. The poll must not publish 30 last.
    pub = MqttPublisher()
    published, paused, resume = [], asyncio.Event(), asyncio.Event()

    async def safe_publish(topic, value, *_args):
        published.append((topic.rsplit("/", 1)[-1], value))
        if len(published) == 1:  # the poll's first topic
            paused.set()
            await resume.wait()

    pub._safe_publish = safe_publish
    poll = asyncio.create_task(pub._publish_dispatch_parameters("v1r"))
    await paused.wait()
    pub._dispatch_parameters["v1r"] = (-500, 120)  # an accepted input
    command = asyncio.create_task(pub._publish_dispatch_parameters("v1r"))
    await asyncio.sleep(0.01)
    resume.set()
    await asyncio.gather(poll, command)
    last = {}
    for name, value in published:
        last[name] = value
    assert last == {"dispatch_power": "-500", "dispatch_duration": "120"}


@pytest.mark.parametrize(
    "control,payload",
    [
        ("dispatch", {"confirm": True}),
        ("dispatch", {"confirm": True, "power_watts": 500, "duration_seconds": 30}),
        ("dispatch_power", {"value": 500}),
        ("dispatch_duration", {"value": 60}),
    ],
)
@pytest.mark.asyncio
async def test_dispatch_needs_the_opt_in(
    dispatch_env, gm, monkeypatch, caplog, control, payload
) -> None:
    monkeypatch.setattr(settings, "battery_dispatch", False)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await run_commands(cmd("v1r", control, payload))
    gm.local_control.assert_not_awaited()
    assert "PW_BATTERY_DISPATCH=yes" in caplog.text
    assert "could void your warranty" in caplog.text


@pytest.mark.asyncio
async def test_resume_works_without_the_opt_in(dispatch_env, gm, monkeypatch) -> None:
    # Like HTTP: turning the opt-in off must never strand a running dispatch.
    monkeypatch.setattr(settings, "battery_dispatch", False)
    await run_commands(cmd("v1r", "resume", {}))
    assert [c.args for c in gm.local_control.call_args_list] == [
        ("v1r", "resume_battery_operation"),
    ]


@pytest.mark.asyncio
async def test_dispatch_entities_need_the_opt_in(dispatch_env, gm, monkeypatch) -> None:
    announced, _ = await _discover(GATEWAYS)
    assert announced.get("v1r") == DISPATCH
    monkeypatch.setattr(settings, "battery_dispatch", False)
    announced, _ = await _discover(GATEWAYS)
    assert "v1r" not in announced


@pytest.mark.asyncio
async def test_startup_says_bit_32_needs_the_opt_in(env, monkeypatch, caplog):
    monkeypatch.setattr(settings, "mqtt_controls", 32)
    monkeypatch.setattr(settings, "battery_dispatch", False)
    pub = MqttPublisher()

    def enter():
        pub._shutdown = True
        return MagicMock(subscribe=AsyncMock(), messages=MagicMock())

    _fake_aiomqtt(monkeypatch, enter)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        await asyncio.wait_for(pub._connection_loop(), timeout=5)
    assert "PW_BATTERY_DISPATCH is off" in caplog.text
    assert "MQTT BATTERY DISPATCH control is enabled" not in caplog.text
