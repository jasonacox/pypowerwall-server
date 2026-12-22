"""Tests for the opt-in Tesla Cloud lifetime energy overlay."""

import asyncio
import importlib
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.config import settings
from app.core.cloud_energy import (
    CloudEnergyError,
    apply_cloud_energy,
    fetch_cloud_energy,
    summarize_cloud_energy,
)
from app.core.gateway_manager import GatewayManager
from app.models.gateway import Gateway, GatewayStatus, PowerwallData


def _series():
    return [
        {
            "grid_energy_imported": 1000,
            "grid_energy_exported_from_solar": 400,
            "grid_energy_exported_from_battery": 10,
            "solar_energy_exported": 800,
            "battery_energy_imported_from_grid": 100,
            "battery_energy_imported_from_solar": 200,
            "battery_energy_imported_from_generator": 0,
            "battery_energy_exported": 50,
            "total_home_usage": 700,
        },
        {
            "grid_energy_imported": 2000,
            "grid_energy_exported_from_solar": 600,
            "grid_energy_exported_from_battery": 20,
            "solar_energy_exported": 1200,
            "battery_energy_imported_from_grid": 150,
            "battery_energy_imported_from_solar": 250,
            "battery_energy_imported_from_generator": 0,
            "battery_energy_exported": 75,
            "total_home_usage": 900,
        },
    ]


def test_summarize_cloud_energy():
    totals = summarize_cloud_energy({"time_series": _series()})

    assert totals == {
        "grid_import": 3000.0,
        "grid_export": 1030.0,
        "solar_generation": 2000.0,
        "battery_charge": 700.0,
        "battery_discharge": 125.0,
        "home_usage": 1600.0,
    }


def test_summarize_falls_back_to_total_fields():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "grid_energy_imported": 1,
                    "total_grid_energy_exported": 2.5,
                    "total_solar_generation": 3,
                    "total_battery_charge": 4,
                    "total_battery_discharge": 5,
                    "total_home_usage": 6,
                }
            ]
        }
    )

    assert totals["grid_export"] == 2.5
    assert totals["solar_generation"] == 3.0
    assert totals["battery_charge"] == 4.0
    assert totals["battery_discharge"] == 5.0


def test_summarize_falls_back_when_a_component_is_invalid():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "grid_energy_imported": 1,
                    "grid_energy_exported_from_solar": 2,
                    "grid_energy_exported_from_battery": float("nan"),
                    "grid_energy_exported_from_generator": 4,
                    "total_grid_energy_exported": 10,
                    "battery_energy_imported_from_grid": 5,
                    "battery_energy_imported_from_solar": float("inf"),
                    "battery_energy_imported_from_generator": 0,
                    "total_battery_charge": 7,
                    "solar_energy_exported": 8,
                    "battery_energy_exported": 9,
                    "total_home_usage": 11,
                }
            ]
        }
    )

    assert totals["grid_export"] == 10.0
    assert totals["battery_charge"] == 7.0


def test_summarize_prefers_component_fields_over_total_fields():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "grid_energy_imported": 1,
                    "grid_energy_exported_from_solar": 2,
                    "grid_energy_exported_from_battery": 3,
                    "grid_energy_exported_from_generator": 4,
                    "total_grid_energy_exported": 999,
                    "solar_energy_exported": 5,
                    "total_solar_generation": 999,
                    "battery_energy_imported_from_grid": 6,
                    "battery_energy_imported_from_solar": 7,
                    "battery_energy_imported_from_generator": 8,
                    "total_battery_charge": 999,
                    "battery_energy_exported": 9,
                    "total_battery_discharge": 999,
                    "total_home_usage": 10,
                }
            ]
        }
    )

    assert totals["grid_export"] == 9.0
    assert totals["solar_generation"] == 5.0
    assert totals["battery_charge"] == 21.0
    assert totals["battery_discharge"] == 9.0
    assert totals["home_usage"] == 10.0


def test_summarize_rejects_all_zero_series():
    with pytest.raises(RuntimeError):
        summarize_cloud_energy(
            {"time_series": [{"grid_energy_imported": 0, "solar_energy_exported": 0}]}
        )


def test_summarize_ignores_non_finite_values():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "grid_energy_imported": float("nan"),
                    "solar_energy_exported": 1,
                }
            ]
        }
    )

    assert "grid_import" not in totals
    assert totals["solar_generation"] == 1.0


@pytest.mark.parametrize(
    ("rows", "missing_key", "present_key"),
    [
        (
            [
                {"grid_energy_imported": 100, "solar_energy_exported": 1},
                {"grid_energy_imported": None, "solar_energy_exported": 2},
            ],
            "grid_import",
            "solar_generation",
        ),
        (
            [
                {
                    "grid_energy_exported_from_solar": 20,
                    "solar_energy_exported": 1,
                },
                {
                    "grid_energy_exported_from_solar": None,
                    "solar_energy_exported": 2,
                },
            ],
            "grid_export",
            "solar_generation",
        ),
        (
            [
                {"solar_energy_exported": 1, "grid_energy_imported": 100},
                {"solar_energy_exported": None, "grid_energy_imported": 200},
            ],
            "solar_generation",
            "grid_import",
        ),
        (
            [
                {
                    "battery_energy_imported_from_grid": 5,
                    "solar_energy_exported": 1,
                },
                {
                    "battery_energy_imported_from_grid": None,
                    "solar_energy_exported": 2,
                },
            ],
            "battery_charge",
            "solar_generation",
        ),
        (
            [
                {"battery_energy_exported": 9, "solar_energy_exported": 1},
                {"battery_energy_exported": None, "solar_energy_exported": 2},
            ],
            "battery_discharge",
            "solar_generation",
        ),
        (
            [
                {"total_home_usage": 6, "solar_energy_exported": 1},
                {"total_home_usage": None, "solar_energy_exported": 2},
            ],
            "home_usage",
            "solar_generation",
        ),
    ],
)
def test_summarize_omits_counter_with_invalid_bucket(
    rows, missing_key, present_key
):
    totals = summarize_cloud_energy({"time_series": rows})

    assert missing_key not in totals
    assert present_key in totals


def test_summarize_invalid_primary_uses_valid_alias():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "solar_energy_exported": None,
                    "total_solar_generation": 5,
                    "battery_energy_exported": None,
                    "total_battery_discharge": 7,
                }
            ]
        }
    )

    assert totals["solar_generation"] == 5.0
    assert totals["battery_discharge"] == 7.0


def test_summarize_ignores_booleans_and_uses_total_fallback():
    totals = summarize_cloud_energy(
        {
            "time_series": [
                {
                    "grid_energy_imported": True,
                    "grid_energy_exported_from_solar": True,
                    "grid_energy_exported_from_battery": False,
                    "total_grid_energy_exported": 2,
                    "solar_energy_exported": True,
                    "total_solar_generation": 3,
                    "battery_energy_imported_from_grid": True,
                    "battery_energy_imported_from_solar": False,
                    "total_battery_charge": 4,
                    "battery_energy_exported": True,
                    "total_battery_discharge": 5,
                    "total_home_usage": 6,
                }
            ]
        }
    )

    assert "grid_import" not in totals
    assert totals["grid_export"] == 2.0
    assert totals["solar_generation"] == 3.0
    assert totals["battery_charge"] == 4.0
    assert totals["battery_discharge"] == 5.0
    assert totals["home_usage"] == 6.0


def test_summarize_rejects_no_usable_counters():
    with pytest.raises(CloudEnergyError, match="no usable finite"):
        summarize_cloud_energy(
            {"time_series": [{"grid_energy_imported": float("nan")}]}
        )


@pytest.mark.parametrize("bad_row", [None, "not a row", 5])
def test_summarize_rejects_malformed_bucket(bad_row):
    # One unusable bucket would leave every counter short; keep the old values.
    with pytest.raises(CloudEnergyError, match="malformed bucket"):
        summarize_cloud_energy(
            {
                "time_series": [
                    {"grid_energy_imported": 100, "solar_energy_exported": 20},
                    bad_row,
                ]
            }
        )


def test_summarize_rejects_missing_series():
    with pytest.raises(RuntimeError):
        summarize_cloud_energy({})


def test_summarize_rejects_non_object():
    with pytest.raises(CloudEnergyError, match="not an object"):
        summarize_cloud_energy([])


def test_fetch_cloud_energy_uses_public_cloud_history():
    calls = []

    class Client:
        def get_calendar_history(self, **kwargs):
            calls.append(kwargs)
            return {"time_series": _series()}

    totals = fetch_cloud_energy(SimpleNamespace(client=Client()))

    assert totals["grid_import"] == 3000.0
    assert calls == [{"kind": "energy", "duration": "lifetime"}]


def test_fetch_cloud_energy_public_none_is_an_error():
    class Client:
        def get_calendar_history(self, **_kwargs):
            return None

    with pytest.raises(CloudEnergyError, match="no lifetime energy"):
        fetch_cloud_energy(SimpleNamespace(client=Client()))


def test_fetch_cloud_energy_public_error_is_wrapped():
    class Client:
        def get_calendar_history(self, **_kwargs):
            raise RuntimeError("cloud down")

    with pytest.raises(CloudEnergyError, match="request failed: cloud down"):
        fetch_cloud_energy(SimpleNamespace(client=Client()))


def test_fetch_cloud_energy_wrapped_error_uses_type_when_empty():
    class Client:
        def get_calendar_history(self, **_kwargs):
            raise RuntimeError()

    with pytest.raises(CloudEnergyError, match="request failed: RuntimeError"):
        fetch_cloud_energy(SimpleNamespace(client=Client()))


def test_fetch_cloud_energy_requires_public_method():
    class Client:
        pass

    with pytest.raises(CloudEnergyError, match="public get_calendar_history"):
        fetch_cloud_energy(SimpleNamespace(client=Client()))


def test_fetch_cloud_energy_uses_fleetapi_history():
    calls = []

    class Fleet:
        def get_calendar_history(self, **kwargs):
            calls.append(kwargs)
            return {"time_series": _series()}

    cloud = SimpleNamespace(client=SimpleNamespace(fleet=Fleet()))

    totals = fetch_cloud_energy(cloud)

    assert totals["grid_import"] == 3000.0
    assert calls == [{"kind": "energy", "duration": "lifetime"}]


def test_fetch_cloud_energy_passes_timeout_to_cloud_history():
    calls = []

    class Client:
        def get_calendar_history(self, **kwargs):
            calls.append(kwargs)
            return {"time_series": _series()}

    totals = fetch_cloud_energy(SimpleNamespace(client=Client()), timeout=42)

    assert totals["grid_import"] == 3000.0
    assert calls == [
        {"kind": "energy", "duration": "lifetime", "timeout": 42}
    ]


def test_fetch_cloud_energy_passes_timeout_to_fleetapi_history():
    calls = []

    class Fleet:
        def get_calendar_history(self, **kwargs):
            calls.append(kwargs)
            return {"time_series": _series()}

    cloud = SimpleNamespace(client=SimpleNamespace(fleet=Fleet()))

    totals = fetch_cloud_energy(cloud, timeout=42)

    assert totals["grid_import"] == 3000.0
    assert calls == [
        {"kind": "energy", "duration": "lifetime", "timeout": 42}
    ]


def test_apply_cloud_energy_overlays_complete_sections():
    aggregates = {
        "site": {"energy_imported": 1, "energy_exported": 2, "instant_power": 3},
        "solar": {"energy_exported": 4, "instant_power": 5},
        "battery": {"energy_imported": 6, "energy_exported": 7},
        "load": {"energy_imported": 8},
    }
    totals = {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "solar_generation": 300.0,
        "battery_charge": 400.0,
        "battery_discharge": 500.0,
        "home_usage": 600.0,
    }

    apply_cloud_energy(aggregates, totals)

    assert aggregates["site"] == {
        "energy_imported": 100.0,
        "energy_exported": 200.0,
        "instant_power": 3,
        "cloud_energy_active": True,
    }
    assert aggregates["solar"]["energy_exported"] == 300.0
    assert aggregates["solar"]["cloud_energy_active"] is True
    assert aggregates["battery"]["energy_imported"] == 400.0
    assert aggregates["battery"]["energy_exported"] == 500.0
    assert aggregates["battery"]["cloud_energy_active"] is True
    assert aggregates["load"]["energy_imported"] == 600.0
    assert aggregates["load"]["cloud_energy_active"] is True
    assert "cloud_energy" not in aggregates


def test_apply_cloud_energy_updates_section_disclaimers():
    aggregates = {
        "site": {
            "energy_imported": 1,
            "energy_exported": 2,
            "disclaimer": (
                "site: voltage/current from Meter X; "
                "energy from gateway local API"
            ),
        },
        "battery": {
            "energy_imported": 6,
            "energy_exported": 7,
            "disclaimer": (
                "battery: voltage from PINV, calculated current from power; "
                "energy from gateway local API"
            ),
        },
        "solar": {
            "energy_exported": 4,
            "disclaimer": (
                "solar: voltage from Meter Y, current from Meter Y; "
                "energy from gateway local API"
            ),
        },
        "load": {
            "energy_imported": 8,
            "disclaimer": (
                "load: voltage from ISLAND_AcMeasurements, current calculated "
                "from power; energy from gateway local API"
            ),
        },
    }
    totals = {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 400.0,
        "battery_discharge": 500.0,
        "solar_generation": 300.0,
        "home_usage": 600.0,
    }

    apply_cloud_energy(aggregates, totals)

    assert aggregates["site"]["disclaimer"] == (
        "site: voltage/current from Meter X; energy from Tesla Cloud"
    )
    assert aggregates["battery"]["disclaimer"] == (
        "battery: voltage from PINV, calculated current from power; "
        "energy from Tesla Cloud"
    )
    assert aggregates["solar"]["disclaimer"] == (
        "solar: voltage from Meter Y, current from Meter Y; "
        "energy from Tesla Cloud"
    )
    assert aggregates["load"]["disclaimer"] == (
        "load: voltage from ISLAND_AcMeasurements, current calculated from "
        "power; energy from Tesla Cloud"
    )
    assert aggregates["site"]["cloud_energy_active"] is True
    assert aggregates["battery"]["cloud_energy_active"] is True
    assert aggregates["solar"]["cloud_energy_active"] is True
    assert aggregates["load"]["cloud_energy_active"] is True


def test_apply_cloud_energy_keeps_an_existing_cloud_disclaimer():
    aggregates = {
        "site": {
            "energy_imported": 1,
            "energy_exported": 2,
            "disclaimer": "site: energy from Tesla Cloud",
        }
    }

    apply_cloud_energy(
        aggregates,
        {"grid_import": 100.0, "grid_export": 200.0},
    )

    assert aggregates["site"]["disclaimer"] == "site: energy from Tesla Cloud"
    assert aggregates["site"]["cloud_energy_active"] is True


def test_apply_cloud_energy_keeps_unmapped_directions_local():
    aggregates = {
        "site": {"energy_imported": 1, "energy_exported": 2},
        "battery": {"energy_imported": 6, "energy_exported": 7},
        "solar": {"energy_imported": 223075.7, "energy_exported": 4},
        "load": {"energy_imported": 8, "energy_exported": 0},
    }
    totals = {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 400.0,
        "battery_discharge": 500.0,
        "solar_generation": 300.0,
        "home_usage": 600.0,
    }

    apply_cloud_energy(aggregates, totals)

    assert aggregates["solar"]["energy_imported"] == 223075.7
    assert aggregates["solar"]["energy_exported"] == 300.0
    assert aggregates["load"]["energy_imported"] == 600.0
    assert aggregates["load"]["energy_exported"] == 0
    assert aggregates["solar"]["cloud_energy_active"] is True
    assert aggregates["load"]["cloud_energy_active"] is True


def test_apply_cloud_energy_leaves_partial_sections_local():
    aggregates = {
        "site": {"energy_imported": 1, "energy_exported": 2},
        "battery": {"energy_imported": 6, "energy_exported": 7},
        "solar": {"energy_exported": 4},
        "load": {"energy_imported": 8},
    }
    totals = {
        "grid_import": 100.0,  # grid_export missing
        "battery_charge": 400.0,  # battery_discharge missing
        "solar_generation": 300.0,
        "home_usage": 600.0,
    }

    apply_cloud_energy(aggregates, totals)

    assert aggregates["site"] == {"energy_imported": 1, "energy_exported": 2}
    assert aggregates["battery"] == {"energy_imported": 6, "energy_exported": 7}
    assert "cloud_energy_active" not in aggregates["site"]
    assert "cloud_energy_active" not in aggregates["battery"]
    assert aggregates["solar"] == {
        "energy_exported": 300.0,
        "cloud_energy_active": True,
    }
    assert aggregates["load"] == {
        "energy_imported": 600.0,
        "cloud_energy_active": True,
    }
    assert "cloud_energy" not in aggregates


def test_apply_cloud_energy_rejects_non_finite_section_values():
    aggregates = {
        "site": {"energy_imported": 1, "energy_exported": 2},
        "battery": {"energy_imported": 6, "energy_exported": 7},
    }
    totals = {
        "grid_import": float("nan"),
        "grid_export": 200.0,
        "battery_charge": True,
        "battery_discharge": 500.0,
    }

    apply_cloud_energy(aggregates, totals)

    assert aggregates["site"] == {"energy_imported": 1, "energy_exported": 2}
    assert aggregates["battery"] == {"energy_imported": 6, "energy_exported": 7}
    assert "cloud_energy_active" not in aggregates["site"]
    assert "cloud_energy_active" not in aggregates["battery"]


def test_apply_cloud_energy_clears_stale_section_flags():
    aggregates = {
        "site": {
            "energy_imported": 1,
            "energy_exported": 2,
            "cloud_energy_active": True,
        },
        "battery": {
            "energy_imported": 6,
            "energy_exported": 7,
            "cloud_energy_active": True,
        },
    }

    apply_cloud_energy(aggregates, {})

    assert aggregates["site"] == {"energy_imported": 1, "energy_exported": 2}
    assert aggregates["battery"] == {"energy_imported": 6, "energy_exported": 7}


@pytest.mark.asyncio
async def test_refresh_cloud_energy_caches_totals(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    totals = {
        "grid_import": 1.0,
        "grid_export": 2.0,
        "solar_generation": 3.0,
        "battery_charge": 4.0,
        "battery_discharge": 5.0,
        "home_usage": 6.0,
    }
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module, "fetch_cloud_energy", lambda cloud, timeout=None: totals
    )

    try:
        assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert gm._cloud_energy_totals["gw"] == totals
    assert gm._cloud_energy_updated["gw"] > 0
    assert gm._cloud_energy_failures["gw"] == 0


@pytest.mark.asyncio
async def test_refresh_cloud_energy_logs_all_totals(monkeypatch, caplog):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    totals = {
        "grid_import": 11100.0,
        "grid_export": 22200.0,
        "solar_generation": 33300.0,
        "battery_charge": 44400.0,
        "battery_discharge": 55500.0,
        "home_usage": 66600.0,
    }
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module, "fetch_cloud_energy", lambda cloud, timeout=None: totals
    )

    try:
        with caplog.at_level("INFO"):
            assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert (
        "Cloud energy refreshed for gw: lifetime grid import 11.1 kWh, "
        "lifetime grid export 22.2 kWh, lifetime solar generation 33.3 kWh, "
        "lifetime battery charge 44.4 kWh, lifetime battery discharge 55.5 kWh, "
        "lifetime home usage 66.6 kWh"
    ) in caplog.text


@pytest.mark.asyncio
async def test_refresh_cloud_energy_logs_missing_totals_as_na(monkeypatch, caplog):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    totals = {
        "grid_import": 11100.0,
        "grid_export": 22200.0,
        "battery_charge": 44400.0,
        "battery_discharge": 55500.0,
        "home_usage": 66600.0,
    }
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module, "fetch_cloud_energy", lambda cloud, timeout=None: totals
    )

    try:
        with caplog.at_level("INFO"):
            assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert (
        "Cloud energy refreshed for gw: lifetime grid import 11.1 kWh, "
        "lifetime grid export 22.2 kWh, lifetime solar generation n/a, "
        "lifetime battery charge 44.4 kWh, lifetime battery discharge 55.5 kWh, "
        "lifetime home usage 66.6 kWh"
    ) in caplog.text


@pytest.mark.asyncio
async def test_refresh_cloud_energy_logs_retained_totals(monkeypatch, caplog):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm._cloud_energy_totals["gw"] = {"solar_generation": 99900.0}
    gm._cloud_energy_updated["gw"] = 1.0
    totals = {
        "grid_import": 11100.0,
        "grid_export": 22200.0,
        "battery_charge": 44400.0,
        "battery_discharge": 55500.0,
        "home_usage": 66600.0,
    }
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module, "fetch_cloud_energy", lambda cloud, timeout=None: totals
    )
    monkeypatch.setattr(settings, "cloud_energy", False)

    try:
        with caplog.at_level("INFO"):
            assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert gm._cloud_energy_totals["gw"]["solar_generation"] == 99900.0
    assert (
        "Cloud energy refreshed for gw: lifetime grid import 11.1 kWh, "
        "lifetime grid export 22.2 kWh, lifetime solar generation 99.9 kWh, "
        "lifetime battery charge 44.4 kWh, lifetime battery discharge 55.5 kWh, "
        "lifetime home usage 66.6 kWh"
    ) in caplog.text
    assert "lifetime solar generation n/a" not in caplog.text


@pytest.mark.asyncio
async def test_refresh_cloud_energy_wrapper_timeout_tracks_history_timeout(
    monkeypatch,
):
    gm_module = importlib.import_module("app.core.gateway_manager")

    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    captured = {}
    real_wait_for = asyncio.wait_for

    async def capture_timeout(awaitable, timeout):
        captured["timeout"] = timeout
        return await real_wait_for(awaitable, timeout)

    monkeypatch.setattr(gm_module.asyncio, "wait_for", capture_timeout)
    monkeypatch.setattr(settings, "cloud_energy_timeout", 120)
    monkeypatch.setattr(settings, "cloud_energy", False)

    def fetch(_cloud, timeout=None):
        captured["history_timeout"] = timeout
        return {"grid_import": 1.0}

    monkeypatch.setattr(gm_module, "fetch_cloud_energy", fetch)

    try:
        assert await gm._refresh_cloud_energy("gw", object()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert captured["timeout"] == 125.0
    assert captured["history_timeout"] == 120


@pytest.mark.asyncio
async def test_refresh_cloud_energy_records_failure(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)

    def fail(cloud, timeout=None):
        raise RuntimeError("cloud unavailable")

    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(gm_module, "fetch_cloud_energy", fail)

    try:
        assert await gm._refresh_cloud_energy("gw", Mock()) is False
    finally:
        gm._executor.shutdown(wait=True)

    assert gm._cloud_energy_failures["gw"] == 1
    assert gm._cloud_energy_last_error["gw"] == "cloud unavailable"
    assert "gw" not in gm._cloud_energy_totals


@pytest.mark.asyncio
async def test_persisted_state_survives_restart(monkeypatch, tmp_path):
    import app.core.cloud_energy_state as state_module

    monkeypatch.setattr(state_module, "default_data_dir", lambda: str(tmp_path))
    monkeypatch.setattr(settings, "cloud_energy", True)

    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm._cloud_energy_gateway_ids = {"home"}
    gm._cloud_energy_totals["home"] = {
        "grid_import": 100.0,
        "grid_export": 200.0,
    }
    try:
        await gm._commit_cloud_energy_totals(
            "home",
            {"grid_import": 100.0, "grid_export": 200.0},
            123.0,
        )
    finally:
        gm._executor.shutdown(wait=True)

    assert (tmp_path / "cloud_energy.json").exists()

    restored = GatewayManager()
    restored._cloud_energy_gateway_ids = {"home"}
    restored._load_cloud_energy_state()

    assert restored._cloud_energy_totals["home"] == {
        "grid_import": 100.0,
        "grid_export": 200.0,
    }
    assert restored._cloud_energy_updated["home"] == 123.0

    data = PowerwallData(
        aggregates={"site": {"energy_imported": 1, "energy_exported": 2}}
    )
    restored._apply_cloud_energy("home", data)
    assert data.aggregates["site"] == {
        "energy_imported": 100.0,
        "energy_exported": 200.0,
        "cloud_energy_active": True,
    }


@pytest.mark.asyncio
async def test_refresh_merges_lower_and_missing_values(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm._cloud_energy_totals["gw"] = {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 300.0,
    }
    gm._cloud_energy_updated["gw"] = 1.0
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module,
        "fetch_cloud_energy",
        lambda cloud, timeout=None: {
            "grid_import": 99.0,
            "battery_charge": 350.0,
        },
    )
    saved = {}

    def save(states):
        # Save-before-swap: the old value is still in memory while saving.
        assert gm._cloud_energy_totals["gw"]["grid_import"] == 100.0
        saved.update(states)

    monkeypatch.setattr(gm_module, "save_cloud_energy_state", save)
    monkeypatch.setattr(settings, "cloud_energy", True)

    try:
        assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert gm._cloud_energy_totals["gw"] == {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 350.0,
    }
    assert gm._cloud_energy_updated["gw"] > 1.0
    assert gm._cloud_energy_failures["gw"] == 0
    assert gm._cloud_energy_last_error["gw"] == (
        "Cloud energy totals were lower or missing; kept previous values: "
        "grid_export, grid_import"
    )
    assert saved["gw"]["totals_wh"] == {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 350.0,
    }

    # MQTT/HA reads these aggregates; the lower refresh must not reach them.
    data = PowerwallData(
        aggregates={"site": {"energy_imported": 1, "energy_exported": 2}}
    )
    gm._apply_cloud_energy("gw", data)
    assert data.aggregates["site"] == {
        "energy_imported": 100.0,
        "energy_exported": 200.0,
        "cloud_energy_active": True,
    }


@pytest.mark.asyncio
async def test_commit_saves_totals_before_swapping_memory(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm._cloud_energy_totals["gw"] = {"grid_import": 100.0}
    gm._cloud_energy_updated["gw"] = 1.0
    gm_module = importlib.import_module("app.core.gateway_manager")
    observed = {}

    def save(states):
        # Save-before-swap: the old values are still in memory while saving.
        observed["totals"] = dict(gm._cloud_energy_totals["gw"])
        observed["updated"] = gm._cloud_energy_updated["gw"]
        observed["saved"] = states["gw"]

    monkeypatch.setattr(gm_module, "save_cloud_energy_state", save)
    monkeypatch.setattr(settings, "cloud_energy", True)

    try:
        error = await gm._commit_cloud_energy_totals(
            "gw",
            {"grid_import": 200.0},
            123.0,
        )
    finally:
        gm._executor.shutdown(wait=True)

    assert error is None
    assert observed["totals"] == {"grid_import": 100.0}
    assert observed["updated"] == 1.0
    assert observed["saved"] == {
        "totals_wh": {"grid_import": 200.0},
        "updated": 123.0,
    }
    assert gm._cloud_energy_totals["gw"] == {"grid_import": 200.0}
    assert gm._cloud_energy_updated["gw"] == 123.0


@pytest.mark.asyncio
async def test_refresh_records_state_save_failure_but_publishes(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module,
        "fetch_cloud_energy",
        lambda cloud, timeout=None: {"grid_import": 1.0},
    )

    def fail_save(_states):
        raise OSError("disk full")

    monkeypatch.setattr(gm_module, "save_cloud_energy_state", fail_save)
    monkeypatch.setattr(settings, "cloud_energy", True)

    try:
        assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    assert gm._cloud_energy_totals["gw"] == {"grid_import": 1.0}
    assert gm._cloud_energy_updated["gw"] > 0
    assert gm._cloud_energy_failures["gw"] == 0
    assert gm._cloud_energy_last_error["gw"] == (
        "Cloud energy state could not be persisted: disk full"
    )


@pytest.mark.asyncio
async def test_refresh_does_not_persist_when_feature_is_off(monkeypatch):
    gm = GatewayManager()
    gm._executor = ThreadPoolExecutor(max_workers=1)
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module,
        "fetch_cloud_energy",
        lambda cloud, timeout=None: {"grid_import": 1.0},
    )
    save = Mock()
    monkeypatch.setattr(gm_module, "save_cloud_energy_state", save)
    monkeypatch.setattr(settings, "cloud_energy", False)

    try:
        assert await gm._refresh_cloud_energy("gw", Mock()) is True
    finally:
        gm._executor.shutdown(wait=True)

    save.assert_not_called()


def test_loaded_state_is_applied_on_first_poll(monkeypatch):
    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    gm._cloud_energy_gateway_ids = {"home"}
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module,
        "load_cloud_energy_state",
        lambda: {
            "home": {
                "totals_wh": {
                    "grid_import": 100.0,
                    "grid_export": 200.0,
                },
                "updated": 123.0,
            }
        },
    )
    monkeypatch.setattr(settings, "cloud_energy", True)

    gm._load_cloud_energy_state()
    data = PowerwallData(
        aggregates={"site": {"energy_imported": 1, "energy_exported": 2}}
    )
    gm._apply_cloud_energy("home", data)

    assert gm._cloud_energy_totals["home"]["grid_import"] == 100.0
    assert gm._cloud_energy_updated["home"] == 123.0
    assert data.aggregates["site"] == {
        "energy_imported": 100.0,
        "energy_exported": 200.0,
        "cloud_energy_active": True,
    }


def test_unbound_error_is_exposed_in_health_state(monkeypatch):
    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    gm._cloud_energy_last_error["home"] = (
        "cloud connection not bound to this gateway; set PW_SITEID"
    )
    monkeypatch.setattr(settings, "cloud_energy", True)

    state = gm.get_all_cloud_energy_states()["home"]

    assert state["active"] is False
    assert "set PW_SITEID" in state["last_error"]


def test_unbound_gateway_reports_siteid_error():
    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    gm._cloud_control = Mock()
    gm._cloud_control_gateway_id = None

    assert (
        gm._cloud_energy_unbound_error("home")
        == "cloud connection not bound to this gateway; set PW_SITEID"
    )

    gm._cloud_control_gateway_id = "other"
    assert gm._cloud_energy_unbound_error("home") == (
        "cloud connection is bound to another gateway; only that gateway "
        "can use cloud energy"
    )

    gm._cloud_control_gateway_id = "home"
    assert gm._cloud_energy_unbound_error("home") == "waiting for cloud connection"


@pytest.mark.asyncio
async def test_poll_gateway_applies_cloud_energy(monkeypatch):
    gm = GatewayManager()
    gateway = Gateway(id="home", name="home", host="10.0.0.2")
    gm.gateways["home"] = gateway
    gm.cache["home"] = Mock()
    gm.connections["home"] = Mock()
    gm._cloud_energy_totals["home"] = {
        "grid_import": 123.0,
        "grid_export": 45.0,
    }
    gm._cloud_energy_updated["home"] = 123.0
    data = PowerwallData(
        aggregates={
            "site": {
                "energy_imported": 1,
                "energy_exported": 2,
                "instant_power": 500,
            }
        },
        timestamp=1.0,
    )

    async def fake_fetch(_gateway_id, _pw, **_kwargs):
        return data

    gm._fetch_gateway_data = fake_fetch
    gm._record_timeseries_sample = Mock()
    gm._record_signal_sample = Mock()
    gm._schedule_mqtt_publish = Mock()
    monkeypatch.setattr(settings, "cloud_energy", True)

    await gm._poll_gateway("home")

    site = gm.cache["home"].data.aggregates["site"]
    assert site["energy_imported"] == 123.0
    assert site["energy_exported"] == 45.0
    assert site["instant_power"] == 500
    assert site["cloud_energy_active"] is True
    assert "cloud_energy" not in gm.cache["home"].data.aggregates


@pytest.mark.asyncio
async def test_health_reports_cloud_energy_state(monkeypatch):
    import time

    import app.main as main

    gm = GatewayManager()
    gateway = Gateway(id="home", name="home", host="10.0.0.2")
    gm.gateways["home"] = gateway
    gm.cache["home"] = GatewayStatus(
        gateway=gateway,
        online=True,
        data=PowerwallData(
            aggregates={"site": {"energy_imported": 1}},
            timestamp=time.time(),
        ),
    )
    gm._cloud_energy_totals["home"] = {
        "grid_import": 123.0,
        "grid_export": 45.0,
    }
    gm._cloud_energy_updated["home"] = time.time()
    monkeypatch.setattr(settings, "cloud_energy", True)
    monkeypatch.setattr(main, "gateway_manager", gm)

    result = await main.health_check()

    state = result["cloud_energy"]["home"]
    assert state["enabled"] is True
    assert state["refresh_seconds"] == settings.cloud_energy_refresh
    assert state["active"] is True
    assert "totals_wh" not in state
    assert state["failures"] == 0
    assert state["last_error"] is None


def test_cloud_energy_status_includes_totals_for_stats(monkeypatch):
    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    gm._cloud_energy_totals["home"] = {"grid_import": 123.0}
    gm._cloud_energy_updated["home"] = 123.0
    monkeypatch.setattr(settings, "cloud_energy", True)

    state = gm.get_all_cloud_energy_states()["home"]

    assert state["active"] is True
    assert state["totals_wh"]["grid_import"] == 123.0


@pytest.mark.asyncio
async def test_health_reports_cloud_energy_disabled(monkeypatch):
    import app.main as main

    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    monkeypatch.setattr(settings, "cloud_energy", False)
    monkeypatch.setattr(main, "gateway_manager", gm)

    result = await main.health_check()

    assert result["cloud_energy"] == {}


def test_apply_cloud_energy_respects_flag(monkeypatch):
    gm = GatewayManager()
    gm._cloud_energy_totals["gw"] = {
        "grid_import": 99.0,
        "grid_export": 88.0,
    }
    data = PowerwallData(
        aggregates={"site": {"energy_imported": 1, "energy_exported": 2}}
    )
    monkeypatch.setattr(settings, "cloud_energy", False)

    gm._apply_cloud_energy("gw", data)
    assert data.aggregates["site"] == {"energy_imported": 1, "energy_exported": 2}
    assert "cloud_energy_active" not in data.aggregates["site"]

    monkeypatch.setattr(settings, "cloud_energy", True)
    gm._apply_cloud_energy("gw", data)
    assert data.aggregates["site"] == {
        "energy_imported": 99.0,
        "energy_exported": 88.0,
        "cloud_energy_active": True,
    }
    assert "cloud_energy" not in data.aggregates


@pytest.mark.asyncio
async def test_initialize_starts_cloud_energy_for_local_gateway(monkeypatch):
    from unittest.mock import AsyncMock

    from app.config import GatewayConfig

    gm = GatewayManager()
    config = GatewayConfig(
        id="v1r",
        name="v1r",
        host="10.0.0.2",
        gw_pwd="pw",
        email="user@example.com",
        authpath="/auth",
    )
    monkeypatch.setattr(settings, "cloud_energy", True)
    monkeypatch.setattr(settings, "cloud_hybrid", False)
    monkeypatch.setattr(settings, "cloud_read_fallback", False)
    monkeypatch.setattr(settings, "control_secret", None)
    monkeypatch.setattr(settings, "tedapi_recovery", False)
    monkeypatch.setattr(gm, "_poll_gateway_loop", AsyncMock())
    monkeypatch.setattr(gm, "_init_cloud_control", AsyncMock())
    monkeypatch.setattr(gm, "_cloud_energy_loop", AsyncMock())
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(
        gm_module,
        "load_cloud_energy_state",
        lambda: {
            "v1r": {
                "totals_wh": {"grid_import": 123.0},
                "updated": 456.0,
            }
        },
    )

    try:
        await gm.initialize([config], poll_interval=4)
        assert gm._cloud_control_configured is True
        assert gm._cloud_control_task is not None
        assert "v1r" in gm._cloud_energy_tasks
        assert gm._cloud_for_energy_only is True
        assert gm._cloud_energy_totals["v1r"]["grid_import"] == 123.0
        assert gm._cloud_energy_updated["v1r"] == 456.0
    finally:
        await gm.shutdown()


@pytest.mark.asyncio
async def test_initialize_skips_cloud_energy_for_local_fleetapi_without_email(
    monkeypatch, caplog
):
    # A local gateway with fleetapi=True but no PW_EMAIL has no cloud link to
    # use, so no refresh task should wait on one forever.
    from unittest.mock import AsyncMock

    from app.config import GatewayConfig

    gm = GatewayManager()
    config = GatewayConfig(
        id="hybrid", name="hybrid", host="10.0.0.2", gw_pwd="pw", fleetapi=True
    )
    monkeypatch.setattr(settings, "cloud_energy", True)
    monkeypatch.setattr(settings, "cloud_hybrid", False)
    monkeypatch.setattr(settings, "cloud_read_fallback", False)
    monkeypatch.setattr(settings, "control_secret", None)
    monkeypatch.setattr(settings, "tedapi_recovery", False)
    monkeypatch.setattr(gm, "_poll_gateway_loop", AsyncMock())
    monkeypatch.setattr(gm, "_cloud_energy_loop", AsyncMock())
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(gm_module, "load_cloud_energy_state", lambda: {})

    try:
        with caplog.at_level("WARNING"):
            await gm.initialize([config], poll_interval=4)
        assert gm._cloud_energy_tasks == {}
        assert "PW_CLOUD_ENERGY is set but no gateway" in caplog.text
    finally:
        await gm.shutdown()


@pytest.mark.asyncio
async def test_cloud_energy_skips_multisite_without_selection(monkeypatch, tmp_path):
    gm = GatewayManager()
    gm._cloud_control = SimpleNamespace(
        client=SimpleNamespace(
            sitefile=str(tmp_path / "missing.site"),
            getsites=lambda: [{"energy_site_id": 1}, {"energy_site_id": 2}],
        ),
        cloudmode=True,
        fleetapi=False,
        mode="cloud",
    )
    monkeypatch.setattr(settings, "cloud_energy", True)
    monkeypatch.setattr(settings, "cloud_read_fallback", False)
    monkeypatch.setattr(settings, "mqtt_controls", 0)
    monkeypatch.setattr(settings, "mqtt_host", None)
    monkeypatch.setattr(settings, "mqtt_username", None)
    monkeypatch.setattr(settings, "mqtt_password", None)
    monkeypatch.setattr(settings, "control_secret", None)
    monkeypatch.setattr(settings, "siteid", None)

    assert await gm._cloud_site_unambiguous() is False
    assert gm._cloud_energy_client("home") is None


def test_unbound_cloud_energy_client_is_not_used():
    gm = GatewayManager()
    gm._cloud_control = Mock()
    gm._cloud_control_gateway_id = None
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")

    assert gm._cloud_energy_client("home") is None


@pytest.mark.asyncio
async def test_cloud_energy_binds_site_without_mqtt(monkeypatch, tmp_path):
    gm = GatewayManager()
    site = tmp_path / ".pypowerwall.site"
    site.write_text("123")
    gm._cloud_control = SimpleNamespace(
        client=SimpleNamespace(sitefile=str(site)),
        cloudmode=True,
        fleetapi=False,
        mode="cloud",
    )
    monkeypatch.setattr(settings, "cloud_energy", True)
    monkeypatch.setattr(settings, "cloud_read_fallback", False)
    monkeypatch.setattr(settings, "mqtt_controls", 0)
    monkeypatch.setattr(settings, "mqtt_host", None)
    monkeypatch.setattr(settings, "mqtt_username", None)
    monkeypatch.setattr(settings, "mqtt_password", None)
    monkeypatch.setattr(settings, "control_secret", None)
    monkeypatch.setattr(settings, "siteid", None)

    assert await gm._cloud_site_unambiguous() is True


def test_energy_only_cloud_connection_skips_hybrid_reads():
    gm = GatewayManager()
    gm._cloud_control = Mock()
    gm._cloud_for_energy_only = True

    assert gm._hybrid_reads_enabled() is False


def test_cloud_energy_client_uses_bound_shared_connection():
    gm = GatewayManager()
    shared = Mock()
    gm._cloud_control = shared
    gm._cloud_control_gateway_id = "home"

    assert gm._cloud_energy_client("home") is shared


def test_cloud_energy_client_uses_cloud_gateway_connection():
    gm = GatewayManager()
    own = Mock()
    gm.gateways["remote"] = Gateway(
        id="remote", name="remote", email="test@example.com", cloud_mode=True
    )
    gm.connections["remote"] = own

    assert gm._cloud_energy_client("remote") is own


def test_cloud_energy_client_skips_local_fleetapi_hybrid():
    gm = GatewayManager()
    local = Mock()
    gm.gateways["hybrid"] = Gateway(
        id="hybrid", name="hybrid", host="10.0.0.2", fleetapi=True
    )
    gm.connections["hybrid"] = local

    assert gm._cloud_energy_client("hybrid") is None


def test_unbound_local_fleetapi_hybrid_reports_binding_error():
    gm = GatewayManager()
    gm._cloud_control = Mock()
    gm._cloud_control_gateway_id = "other"
    gm.gateways["hybrid"] = Gateway(
        id="hybrid", name="hybrid", host="10.0.0.2", fleetapi=True
    )

    assert gm._cloud_energy_unbound_error("hybrid") == (
        "cloud connection is bound to another gateway; only that gateway can "
        "use cloud energy"
    )


@pytest.mark.asyncio
async def test_cloud_energy_loop_records_unbound_error(monkeypatch):
    gm = GatewayManager()
    gm.gateways["home"] = Gateway(id="home", name="home", host="10.0.0.2")
    gm._cloud_control = Mock()
    gm._cloud_control_gateway_id = None
    gm._refresh_cloud_energy = AsyncMock()
    gm_module = importlib.import_module("app.core.gateway_manager")

    async def sleep(_delay):
        raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("home")

    assert gm._cloud_energy_last_error["home"] == (
        "cloud connection not bound to this gateway; set PW_SITEID"
    )
    gm._refresh_cloud_energy.assert_not_awaited()


@pytest.mark.asyncio
async def test_cloud_energy_loop_backs_off_refresh_failures(monkeypatch):
    gm = GatewayManager()
    gm._cloud_energy_client = Mock(return_value=object())
    gm._refresh_cloud_energy = AsyncMock(return_value=False)
    monkeypatch.setattr(settings, "cloud_energy_refresh", 3600)
    gm_module = importlib.import_module("app.core.gateway_manager")
    delays = []

    async def sleep(delay):
        delays.append(delay)
        if len(delays) == 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("gw")

    assert delays == [60.0, 120.0, 240.0]
    assert gm._refresh_cloud_energy.await_count == 3


@pytest.mark.asyncio
async def test_cloud_energy_loop_backs_off_refresh_exceptions(monkeypatch):
    gm = GatewayManager()
    gm._cloud_energy_client = Mock(return_value=object())
    gm._refresh_cloud_energy = AsyncMock(
        side_effect=ConnectionError("history failed")
    )
    monkeypatch.setattr(settings, "cloud_energy_refresh", 3600)
    gm_module = importlib.import_module("app.core.gateway_manager")
    delays = []

    async def sleep(delay):
        delays.append(delay)
        if len(delays) == 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("gw")

    assert delays == [60.0, 120.0, 240.0]
    assert gm._cloud_energy_last_error["gw"] == "history failed"
    assert gm._refresh_cloud_energy.await_count == 3


def test_cloud_energy_retry_delay_is_bounded():
    gm_module = importlib.import_module("app.core.gateway_manager")

    assert gm_module._cloud_energy_retry_delay(1, 3600) == 60.0
    assert gm_module._cloud_energy_retry_delay(2, 3600) == 120.0
    assert gm_module._cloud_energy_retry_delay(10**6, 900) == 900.0


@pytest.mark.asyncio
async def test_cloud_energy_loop_survives_prolonged_failures(monkeypatch):
    gm = GatewayManager()
    gm._cloud_energy_client = Mock(return_value=object())
    gm._refresh_cloud_energy = AsyncMock(return_value=False)
    monkeypatch.setattr(settings, "cloud_energy_refresh", 900)
    gm_module = importlib.import_module("app.core.gateway_manager")
    delays = []

    async def sleep(delay):
        delays.append(delay)
        if len(delays) >= 1026:
            raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("gw")

    assert len(delays) == 1026
    assert max(delays) == 900.0


@pytest.mark.asyncio
async def test_cloud_energy_loop_survives_prolonged_exceptions(monkeypatch):
    gm = GatewayManager()
    gm._cloud_energy_client = Mock(return_value=object())
    gm._refresh_cloud_energy = AsyncMock(
        side_effect=ConnectionError("history failed")
    )
    monkeypatch.setattr(settings, "cloud_energy_refresh", 900)
    gm_module = importlib.import_module("app.core.gateway_manager")
    monkeypatch.setattr(gm_module.logger, "error", Mock())
    delays = []

    async def sleep(delay):
        delays.append(delay)
        if len(delays) >= 1026:
            raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("gw")

    assert len(delays) == 1026
    assert max(delays) == 900.0


@pytest.mark.asyncio
async def test_cloud_energy_loop_uses_shared_client(monkeypatch):
    gm = GatewayManager()
    client = object()
    gm._cloud_energy_client = Mock(return_value=client)
    gm._refresh_cloud_energy = AsyncMock(return_value=True)
    monkeypatch.setattr(settings, "cloud_energy_refresh", 900)
    gm_module = importlib.import_module("app.core.gateway_manager")
    delays = []

    async def sleep(delay):
        delays.append(delay)
        raise asyncio.CancelledError

    monkeypatch.setattr(gm_module.asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        await gm._cloud_energy_loop("gw")

    gm._cloud_energy_client.assert_called_once_with("gw")
    gm._refresh_cloud_energy.assert_awaited_once_with("gw", client)
    assert delays == [900.0]
