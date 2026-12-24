"""A gateway that stops answering, or a clock change, must not hold up polling."""

import asyncio
import sys
import threading
import time
from datetime import datetime
from unittest.mock import Mock

import pytest
import pytest_asyncio

from app.config import GatewayConfig
from app.core.gateway_manager import _POOL_WORKERS, gateway_manager as gm
from app.models.gateway import Gateway, GatewayStatus, PowerwallData
from app.utils.stats_tracker import _MAX_URIS, StatsTracker


@pytest_asyncio.fixture
async def two_gateways(monkeypatch):
    """Two registered gateways, no poll tasks; "hung" blocks until released."""
    monkeypatch.setattr(gm, "_poll_gateway_loop", lambda _gid: asyncio.sleep(0))
    await gm.initialize(
        [GatewayConfig(id=g, host="192.0.2.1", gw_pwd="x") for g in ("hung", "good")]
    )
    release = threading.Event()
    for gateway_id in ("hung", "good"):
        gm.cache[gateway_id] = GatewayStatus(
            gateway=gm.gateways[gateway_id], online=True
        )
    hung, good = Mock(), Mock()
    for method in ("poll", "set_reserve"):
        getattr(hung, method).side_effect = lambda *_a: release.wait(10)
        getattr(good, method).return_value = {"ok": True}
    hung.tedapi.get_config.side_effect = lambda: release.wait(10)
    good.tedapi.get_config.return_value = {"ok": True}
    gm.connections.update(hung=hung, good=good)
    yield
    release.set()
    await gm.shutdown()


async def _hang_every_worker():
    calls = [
        gm.call_api("hung", "poll", "/x", timeout=0.1)
        for _ in range(_POOL_WORKERS + 5)
    ]
    assert await asyncio.gather(*calls) == [None] * len(calls)


@pytest.mark.asyncio
async def test_hung_gateway_does_not_block_another(two_gateways):
    await _hang_every_worker()
    assert await gm.call_api("good", "poll", "/x", timeout=1) == {"ok": True}
    assert await gm.call_tedapi("good", "get_config", timeout=1) == {"ok": True}
    assert await gm.local_control("good", "set_reserve", 20, timeout=1) == {"ok": True}


@pytest.mark.asyncio
async def test_hung_gateway_does_not_block_cloud_calls(two_gateways):
    await _hang_every_worker()
    gm._cloud_control = Mock(get_mode=Mock(return_value="autonomous"))
    assert await gm.cloud_control("get_mode", timeout=1) == "autonomous"


@pytest.mark.asyncio
async def test_shutdown_stops_every_pool(two_gateways):
    pools = [gm._executor, *gm._gateway_executors.values()]
    assert len(pools) == 3
    await gm.shutdown()
    for pool in pools:
        with pytest.raises(RuntimeError):
            pool.submit(int)


@pytest.mark.asyncio
async def test_clock_set_back_does_not_stop_retries(monkeypatch):
    """The wall clock moves back an hour while the gateway is in backoff."""
    offset = [0.0]
    monotonic, wall = time.monotonic, time.time
    elapsed = [0.0]

    class ShiftedDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(wall() + offset[0], tz)

    monkeypatch.setattr(sys.modules[type(gm).__module__], "datetime", ShiftedDatetime)
    monkeypatch.setattr(time, "time", lambda: wall() + offset[0])
    monkeypatch.setattr(time, "monotonic", lambda: monotonic() + elapsed[0])
    polls = []

    async def fetch(gateway_id, _pw):
        polls.append(gateway_id)
        if len(polls) == 1:
            raise ConnectionError("network not up yet")
        return PowerwallData(aggregates={"site": {}}, timestamp=time.time())

    monkeypatch.setattr(gm, "_fetch_gateway_data", fetch)
    gm.gateways["g"] = Gateway(id="g", name="g", host="h")
    gm.connections["g"] = Mock()

    await gm._poll_gateway("g")
    offset[0] = -3600.0
    await gm._poll_gateway("g")
    assert len(polls) == 1  # still backing off
    elapsed[0] = 6.0
    await gm._poll_gateway("g")
    assert len(polls) == 2 and gm.gateways["g"].online


def test_stats_paths_are_capped():
    tracker = StatsTracker()
    tracker.record_request("GET", "/vitals")
    for i in range(_MAX_URIS + 50):
        tracker.record_request("GET", f"/api/gateways/g/api/made-up-{i}")
    tracker.record_request("GET", "/vitals")
    stats = tracker.get_stats()
    assert len(stats["uri"]) == _MAX_URIS
    assert stats["uri"]["/vitals"] == 2
    assert stats["gets"] == _MAX_URIS + 52
