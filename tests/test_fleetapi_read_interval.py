"""Hybrid polls read a FleetAPI connection at most every 30 seconds (#207)."""

import asyncio
import sys
import threading
import time
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.core.gateway_manager import gateway_manager
from app.models.gateway import Gateway

gm_module = sys.modules["app.core.gateway_manager"]

pytestmark = pytest.mark.asyncio


class Clock:
    """Clock that only moves when a test (or a fake read) moves it."""

    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now

    def time(self) -> float:
        return 1_700_000_000.0 + self.now


class FakeSite:
    """Cloud client whose settings all come from one briefly cached request."""

    CACHE_SECONDS = 5.0

    def __init__(self, clock: Clock, fleetapi: bool = True) -> None:
        self.clock = clock
        self.fleetapi = fleetapi
        self.cloudmode = True
        self.mode = "fleetapi" if fleetapi else "cloud"
        self.requests = 0
        self.fail = False
        self.site = {
            "mode": "autonomous",
            "reserve": 20.0,
            "grid_charging": True,
            "grid_export": "pv_only",
        }
        self._cached = None
        self._cached_at = None

    def _read(self, name: str):
        self.clock.now += 0.1  # reads take time, so values arrive one by one
        if (
            self._cached_at is None
            or self.clock.now - self._cached_at >= self.CACHE_SECONDS
        ):
            self.requests += 1
            if self.fail:
                raise ConnectionError("WAN down")
            self._cached = dict(self.site)
            self._cached_at = self.clock.now
        return self._cached[name]

    def get_mode(self):
        return self._read("mode")

    def get_reserve(self, scale=True):
        return self._read("reserve")

    def get_grid_charging(self):
        return self._read("grid_charging")

    def get_grid_export(self):
        return self._read("grid_export")

    def set_mode(self, mode):
        self._cached_at = None  # the library drops its cache on a write
        return {"result": "accepted"}


@pytest.fixture
def clock(monkeypatch) -> Clock:
    fake = Clock()
    monkeypatch.setattr(
        gm_module,
        "time",
        SimpleNamespace(monotonic=fake.monotonic, time=fake.time),
    )
    return fake


@pytest.fixture
def poll(mock_gateway_manager, mock_pypowerwall, clock):
    """Poll a Basic LAN gateway once, then move to the next poll."""
    mock_pypowerwall.tedapi = None
    gateway_manager.gateways["gw"] = Gateway(
        id="gw", name="PW3", host="10.42.1.44", basic_lan=True
    )
    gateway_manager.connections["gw"] = mock_pypowerwall

    async def _poll(interval: float = 10.0):
        due = clock.now + interval
        data = await gateway_manager._fetch_gateway_data("gw", mock_pypowerwall)
        clock.now = max(clock.now, due)
        return data

    return _poll


async def test_fleetapi_is_read_at_most_every_30_seconds(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    for _ in range(60):  # 10 minutes
        data = await poll()
        assert data.mode == "autonomous"
        assert data.reserve == 20.0
        assert data.grid_charging is True
        assert data.grid_export == "pv_only"
    assert cloud.requests == 20


async def test_plain_cloud_connection_is_still_read_on_every_poll(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock, fleetapi=False)
    for _ in range(12):
        await poll()
    assert cloud.requests == 12


async def test_slower_polls_still_read_every_time(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    for _ in range(5):
        await poll(interval=60.0)
    assert cloud.requests == 5


async def test_tesla_app_change_shows_after_the_interval(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    await poll()
    fetched = gateway_manager._cloud_mode_time
    cloud.site["mode"] = "backup"
    assert (await poll()).mode == "autonomous"
    # A reused value keeps the time it was really read
    assert gateway_manager._cloud_mode_time == fetched
    await poll()
    assert (await poll()).mode == "backup"


async def test_failed_read_is_retried_on_the_next_poll(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    cloud.fail = True
    data = await poll()
    assert data.mode is None
    assert gateway_manager._cloud_failures == 2
    cloud.fail = False
    data = await poll()
    assert data.mode == "autonomous"
    assert gateway_manager._cloud_failures == 0


async def test_held_values_are_dropped_once_the_link_is_down(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    await poll()
    cloud.fail = True
    assert (await poll()).mode == "autonomous"
    await poll()
    assert (await poll()).mode is None


async def test_write_shows_even_when_tesla_applies_it_late(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    await poll()
    await gateway_manager.cloud_control("set_mode", "backup")
    # Tesla accepted the write but still reports the old mode
    assert (await poll()).mode == "autonomous"
    cloud.site["mode"] = "backup"
    assert (await poll()).mode == "backup"
    # Once settled, the limit applies again
    for _ in range(3):
        await poll()
    before = cloud.requests
    for _ in range(6):
        await poll()
    assert cloud.requests - before == 2


async def test_write_that_ends_after_its_timeout_still_counts(poll, clock):
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    release = threading.Event()

    def slow_set_mode(mode):
        release.wait(10)
        cloud.site["mode"] = mode
        cloud._cached_at = None
        return {"result": "accepted"}

    cloud.set_mode = slow_set_mode
    result = await gateway_manager.cloud_control("set_mode", "backup", timeout=0.05)
    assert result is None  # timed out, but the write is still running
    await poll()  # holds the old mode until the write ends
    assert gateway_manager._hybrid_held["mode"] == "autonomous"
    release.set()
    async with gateway_manager._write_lock:  # released when the write ends
        await asyncio.sleep(0)
    assert gateway_manager._hybrid_held == {}
    assert (await poll()).mode == "backup"


async def test_read_that_overlaps_a_write_is_not_held(
    mock_gateway_manager, clock
):
    cloud = gateway_manager._cloud_control = FakeSite(clock)

    def get_mode():
        # The write ends while this read is on its way
        clock.now += 1.0
        gateway_manager._hybrid_write_finished()
        return "autonomous"

    cloud.get_mode = get_mode
    assert await gateway_manager._hybrid_cloud_value("mode", 5.0) == "autonomous"
    assert gateway_manager._hybrid_held == {}


async def test_tedapi_gateway_grid_settings_use_the_same_limit(
    mock_gateway_manager, mock_pypowerwall, clock
):
    """The setup from #207: local TEDAPI monitoring, FleetAPI for control."""
    mock_pypowerwall.cloudmode = False
    mock_pypowerwall.fleetapi = False
    mock_pypowerwall.tedapi_mode = "hybrid"
    gateway_manager.gateways["gw"] = Gateway(id="gw", name="PW2", host="192.168.91.1")
    gateway_manager.connections["gw"] = mock_pypowerwall
    cloud = gateway_manager._cloud_control = FakeSite(clock)
    cloud.get_mode = Mock()
    for _ in range(12):  # 2 minutes
        due = clock.now + 10.0
        data = await gateway_manager._fetch_gateway_data("gw", mock_pypowerwall)
        assert data.grid_charging is True
        assert data.grid_export == "pv_only"
        clock.now = due
    assert cloud.requests == 4
    cloud.get_mode.assert_not_called()  # mode is read locally
    assert gateway_manager._cloud_failures == 0
