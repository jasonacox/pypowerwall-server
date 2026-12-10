"""Tests for the cloud-control init retry with exponential backoff.

A Tesla cloud that is unreachable at boot (or during a first-setup token
exchange) must not leave hybrid write control permanently unavailable.
_init_cloud_control now retries in a loop, backing off from
_CLOUD_CONTROL_RETRY_INITIAL up to _CLOUD_CONTROL_RETRY_MAX, and stops
as soon as a connection exists (or one already did).
"""
import asyncio
import sys
from unittest.mock import AsyncMock, Mock

import pytest

from app.config import settings
from app.core.gateway_manager import GatewayManager

# The app.core package exports the singleton as gateway_manager, shadowing
# the module attribute — reach the module itself through sys.modules.
gm_module = sys.modules["app.core.gateway_manager"]

pytestmark = pytest.mark.asyncio


@pytest.fixture
def fast_sleep(monkeypatch):
    """Replace asyncio.sleep with an instant tick, recording delays."""
    real_sleep = asyncio.sleep
    delays = []

    async def _fast(delay, result=None):
        delays.append(delay)
        await real_sleep(0)
        return result

    monkeypatch.setattr(gm_module.asyncio, "sleep", _fast)
    return delays


def _make_gm(monkeypatch):
    """GatewayManager with a mocked Powerwall factory and site lookup."""
    monkeypatch.setattr(settings, "siteid", None)
    gm = GatewayManager()
    monkeypatch.setattr(
        gm, "_cloud_site_unambiguous", AsyncMock(return_value=True)
    )
    return gm


def _config(gid="gw1"):
    return Mock(
        id=gid,
        email="user@example.com",
        authpath="",
        fleetapi=False,
        timezone="America/Los_Angeles",
    )


class TestCloudControlRetry:
    """_init_cloud_control retry behavior."""

    async def test_success_path_terminates(self, fast_sleep, monkeypatch):
        """A successful init returns without any sleep (task must end)."""
        gm = _make_gm(monkeypatch)
        pw = Mock()
        factory = Mock(return_value=pw)
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        assert gm._cloud_control is pw
        assert gm._cloud_control_gateway_id == "gw1"
        assert fast_sleep == []

    async def test_returns_immediately_when_already_connected(
        self, fast_sleep, monkeypatch
    ):
        """An existing connection short-circuits the whole loop."""
        gm = _make_gm(monkeypatch)
        gm._cloud_control = Mock()
        factory = Mock()
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        factory.assert_not_called()
        assert fast_sleep == []

    async def test_retries_until_success_with_backoff(
        self, fast_sleep, monkeypatch
    ):
        """Failures back off 60s then 120s before the retry succeeds."""
        gm = _make_gm(monkeypatch)
        pw = Mock()
        factory = Mock(
            side_effect=[
                ConnectionError("cloud down"),
                ConnectionError("cloud down"),
                pw,
            ]
        )
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        assert gm._cloud_control is pw
        assert fast_sleep == [
            gm._CLOUD_CONTROL_RETRY_INITIAL,
            gm._CLOUD_CONTROL_RETRY_INITIAL * 2,
        ]

    async def test_backoff_is_capped(self, fast_sleep, monkeypatch):
        """Backoff doubles but never exceeds _CLOUD_CONTROL_RETRY_MAX."""
        gm = _make_gm(monkeypatch)
        pw = Mock()
        factory = Mock(
            side_effect=[ConnectionError("x")] * 6 + [pw]
        )
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        cap = gm._CLOUD_CONTROL_RETRY_MAX
        assert gm._cloud_control is pw
        assert fast_sleep == [
            gm._CLOUD_CONTROL_RETRY_INITIAL,  # 60
            gm._CLOUD_CONTROL_RETRY_INITIAL * 2,  # 120
            gm._CLOUD_CONTROL_RETRY_INITIAL * 4,  # 240
            cap,
            cap,
            cap,
        ]

    async def test_every_config_tried_before_backoff_sleep(
        self, fast_sleep, monkeypatch
    ):
        """All hybrid configs are tried once per pass before sleeping."""
        gm = _make_gm(monkeypatch)
        pw = Mock()
        factory = Mock(
            side_effect=[ConnectionError("a"), ConnectionError("b"), pw]
        )
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config("gw1"), _config("gw2")]),
            timeout=2.0,
        )

        assert gm._cloud_control is pw
        assert fast_sleep == [gm._CLOUD_CONTROL_RETRY_INITIAL]
        assert factory.call_count == 3

    async def test_unconnected_object_from_constructor_is_retried(
        self, fast_sleep, monkeypatch
    ):
        """pypowerwall's constructor doesn't raise when the cloud is
        unreachable: it returns an object its failover left in local mode
        with is_connected() False. That must not count as established."""
        gm = _make_gm(monkeypatch)
        dead = Mock(cloudmode=False, fleetapi=False, mode="local")
        dead.is_connected.return_value = False
        pw = Mock(cloudmode=True)
        pw.is_connected.return_value = True
        factory = Mock(side_effect=[dead, pw])
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        assert gm._cloud_control is pw
        assert fast_sleep == [gm._CLOUD_CONTROL_RETRY_INITIAL]

    async def test_cloud_mode_but_not_connected_is_retried(
        self, fast_sleep, monkeypatch
    ):
        gm = _make_gm(monkeypatch)
        stale = Mock(cloudmode=True, mode="cloud")
        stale.is_connected.return_value = False
        pw = Mock(cloudmode=True)
        pw.is_connected.return_value = True
        factory = Mock(side_effect=[stale, pw])
        monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", factory)

        await asyncio.wait_for(
            gm._init_cloud_control([_config()]), timeout=2.0
        )

        assert gm._cloud_control is pw
        assert stale is not gm._cloud_control


class _SiteClient:
    """Cloud client whose getsites() gives scripted answers, the last one
    repeating."""

    def __init__(self, *answers):
        self.sitefile = None
        self._answers = list(answers)
        self.calls = 0

    def getsites(self):
        self.calls += 1
        answer = self._answers[min(self.calls, len(self._answers)) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer


def _site_gm(monkeypatch, client):
    """GatewayManager whose cloud connection uses client for site lookups."""
    monkeypatch.setattr(settings, "siteid", None)
    monkeypatch.setattr(settings, "cloud_energy", True)
    gm = GatewayManager()
    pw = Mock(cloudmode=True, mode="cloud", client=client)
    pw.is_connected.return_value = True
    monkeypatch.setattr(gm_module.pypowerwall, "Powerwall", Mock(return_value=pw))
    return gm


class TestCloudSiteBindingRetry:
    """A failed Tesla site lookup is retried; a multi-site answer is not."""

    async def test_transient_lookup_failure_then_success_binds(
        self, fast_sleep, monkeypatch
    ):
        """None (pypowerwall's failure value), then an error, then one site."""
        client = _SiteClient(None, ConnectionError("cloud down"), [{"id": 1}])
        gm = _site_gm(monkeypatch, client)

        await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
        assert gm._cloud_control_gateway_id is None
        await asyncio.wait_for(gm._cloud_site_bind_task, timeout=2.0)

        assert gm._cloud_control_gateway_id == "gw1"
        assert gm._cloud_site_pending_gateway_id is None
        assert client.calls == 3
        assert fast_sleep == [
            gm._CLOUD_CONTROL_RETRY_INITIAL,
            gm._CLOUD_CONTROL_RETRY_INITIAL * 2,
        ]

    async def test_multi_site_account_never_retries_or_binds(
        self, fast_sleep, monkeypatch, caplog
    ):
        client = _SiteClient([{"id": 1}, {"id": 2}])
        gm = _site_gm(monkeypatch, client)

        with caplog.at_level("WARNING", logger="app.core.gateway_manager"):
            await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)

        assert gm._cloud_site_bind_task is None
        assert gm._cloud_control_gateway_id is None
        assert gm._cloud_site_pending_gateway_id is None
        assert client.calls == 1
        assert "the Tesla account has 2 sites" in caplog.text

    async def test_retry_stops_without_binding_on_multi_site_answer(
        self, fast_sleep, monkeypatch
    ):
        client = _SiteClient(None, [{"id": 1}, {"id": 2}])
        gm = _site_gm(monkeypatch, client)

        await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
        await asyncio.wait_for(gm._cloud_site_bind_task, timeout=2.0)

        assert gm._cloud_control_gateway_id is None
        assert gm._cloud_site_pending_gateway_id is None
        assert client.calls == 2
        assert fast_sleep == [gm._CLOUD_CONTROL_RETRY_INITIAL]

    async def test_shutdown_cancels_the_retry(self, monkeypatch):
        """A lookup that keeps failing leaves a retry the shutdown stops."""
        client = _SiteClient(None)
        gm = _site_gm(monkeypatch, client)

        await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
        task = gm._cloud_site_bind_task
        assert task is not None and not task.done()

        await asyncio.wait_for(gm.shutdown(), timeout=5.0)

        assert task.cancelled()
        assert gm._cloud_control_gateway_id is None

    async def test_lookup_finishing_during_shutdown_starts_no_retry(self, monkeypatch):
        """A lookup that fails while shutdown is cancelling the init task
        must not leave a retry running. The lookup ignores cancellation, as
        a getsites() call already running in the executor does."""
        gm = _site_gm(monkeypatch, _SiteClient(None))
        started = asyncio.Event()

        async def lookup():
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                pass
            return None  # lookup failed

        monkeypatch.setattr(gm, "_cloud_site_unambiguous", lookup)
        gm._cloud_control_task = asyncio.create_task(
            gm._init_cloud_control([_config()])
        )
        await asyncio.wait_for(started.wait(), timeout=2.0)

        await asyncio.wait_for(gm.shutdown(), timeout=5.0)

        assert gm._cloud_control_task.done()
        task = gm._cloud_site_bind_task
        assert task is None or task.done()
        # Recorded, so initializing again resumes the lookup
        assert gm._cloud_site_pending_gateway_id == "gw1"

    async def test_initialize_after_shutdown_retries_again(self, monkeypatch):
        """A manager initialized again after shutdown retries failed lookups."""
        gm = _site_gm(monkeypatch, _SiteClient(None))
        await asyncio.wait_for(gm.shutdown(), timeout=5.0)
        await gm.initialize([])
        try:
            await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
            assert gm._cloud_site_bind_task is not None
        finally:
            await asyncio.wait_for(gm.shutdown(), timeout=5.0)
        assert gm._cloud_site_bind_task.cancelled()

    async def test_initialize_after_shutdown_resumes_interrupted_retry(
        self, monkeypatch
    ):
        """Shutdown keeps the cloud connection, so initializing the same
        manager again resumes a site lookup the shutdown interrupted."""
        client = _SiteClient(None)
        gm = _site_gm(monkeypatch, client)
        await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
        first = gm._cloud_site_bind_task
        await asyncio.wait_for(gm.shutdown(), timeout=5.0)
        assert first.cancelled()

        client._answers = [[{"id": 1}]]  # the lookup works now
        monkeypatch.setattr(gm, "_CLOUD_CONTROL_RETRY_INITIAL", 0)
        await gm.initialize([])
        try:
            await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
            second = gm._cloud_site_bind_task
            assert second is not first
            await asyncio.wait_for(second, timeout=2.0)
            assert gm._cloud_control_gateway_id == "gw1"
        finally:
            await asyncio.wait_for(gm.shutdown(), timeout=5.0)

    async def test_init_again_keeps_a_running_retry(self, monkeypatch):
        """A second init while the retry runs starts no duplicate."""
        gm = _site_gm(monkeypatch, _SiteClient(None))
        await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
        first = gm._cloud_site_bind_task
        try:
            await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
            assert gm._cloud_site_bind_task is first
            assert not first.done()
        finally:
            await asyncio.wait_for(gm.shutdown(), timeout=5.0)

    async def test_initialize_after_shutdown_during_first_lookup_binds(
        self, monkeypatch
    ):
        """Shutdown keeps the connection, so a first site lookup it cancels
        resumes when the same manager is initialized again."""
        gm = _site_gm(monkeypatch, _SiteClient([{"id": 1}]))
        started = asyncio.Event()

        async def hanging_lookup():
            started.set()
            await asyncio.Event().wait()  # cancelled by shutdown

        monkeypatch.setattr(gm, "_cloud_site_unambiguous", hanging_lookup)
        gm._cloud_control_task = asyncio.create_task(
            gm._init_cloud_control([_config()])
        )
        await asyncio.wait_for(started.wait(), timeout=2.0)
        await asyncio.wait_for(gm.shutdown(), timeout=5.0)
        assert gm._cloud_control_task.cancelled()

        monkeypatch.delattr(gm, "_cloud_site_unambiguous")  # real lookup
        monkeypatch.setattr(gm, "_CLOUD_CONTROL_RETRY_INITIAL", 0)
        await gm.initialize([])
        try:
            await asyncio.wait_for(gm._init_cloud_control([_config()]), timeout=2.0)
            assert gm._cloud_site_bind_task is not None
            await asyncio.wait_for(gm._cloud_site_bind_task, timeout=2.0)
            assert gm._cloud_control_gateway_id == "gw1"
        finally:
            await asyncio.wait_for(gm.shutdown(), timeout=5.0)
