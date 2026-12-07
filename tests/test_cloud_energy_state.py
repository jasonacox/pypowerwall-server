"""Tests for persisted Cloud lifetime energy state and monotonic merging."""

import json
import os
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.core.cloud_energy_state import (
    default_data_dir,
    load_cloud_energy_state,
    merge_cloud_energy_totals,
    save_cloud_energy_state,
    state_file_path,
)


def _states():
    return {
        "home": {
            "totals_wh": {
                "grid_import": 1000.0,
                "grid_export": 2000.0,
                "battery_charge": 3000.0,
                "battery_discharge": 4000.0,
            },
            "updated": 123.0,
        },
        "cabin": {
            "totals_wh": {"solar_generation": 5000.0, "home_usage": 6000.0},
            "updated": 456.0,
        },
    }


def test_state_round_trip(tmp_path):
    path = tmp_path / "cloud_energy.json"
    save_cloud_energy_state(_states(), path=str(path))

    loaded = load_cloud_energy_state(str(path))

    assert loaded == _states()
    document = json.loads(path.read_text(encoding="utf-8"))
    assert list(document)[0] == "version"
    assert document["version"] == 1
    assert list(document["gateways"]) == ["cabin", "home"]
    assert "totals_wh" in document["gateways"]["home"]


def test_missing_state_file_is_empty(tmp_path):
    assert load_cloud_energy_state(str(tmp_path / "missing.json")) == {}


def test_corrupt_state_file_is_ignored(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text("{not json", encoding="utf-8")

    assert load_cloud_energy_state(str(path)) == {}


def test_missing_gateway_map_is_ignored(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text(json.dumps({"version": 1}), encoding="utf-8")

    assert load_cloud_energy_state(str(path)) == {}


def test_unknown_versions_and_bad_gateways_are_ignored(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text(
        json.dumps(
            {
                "version": 99,
                "gateways": {"home": {"totals_wh": {"grid_import": 1}, "updated": 1}},
            }
        ),
        encoding="utf-8",
    )
    assert load_cloud_energy_state(str(path)) == {}

    path.write_text(
        json.dumps(
            {
                "version": 1,
                "gateways": {
                    "": {"totals_wh": {"grid_import": 1}, "updated": 1},
                    "bad": {"totals_wh": "nope", "updated": 1},
                    "nan": {
                        "totals_wh": {"grid_import": float("nan")},
                        "updated": 1,
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    assert load_cloud_energy_state(str(path)) == {}


def test_merge_accepts_new_higher_and_equal_values():
    previous = {"grid_import": 100.0, "grid_export": 200.0}
    incoming = {"grid_import": 100.0, "grid_export": 250.0, "solar_generation": 10.0}

    merged, rejected = merge_cloud_energy_totals(previous, incoming)

    assert merged == {
        "grid_import": 100.0,
        "grid_export": 250.0,
        "solar_generation": 10.0,
    }
    assert rejected == []


def test_merge_first_enable_accepts_the_initial_values():
    merged, rejected = merge_cloud_energy_totals(
        {}, {"grid_import": 1.0, "grid_export": 2.0}
    )

    assert merged == {"grid_import": 1.0, "grid_export": 2.0}
    assert rejected == []


def test_merge_keeps_lower_and_missing_values():
    previous = {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 300.0,
    }
    incoming = {"grid_import": 99.0, "battery_charge": 350.0}

    merged, rejected = merge_cloud_energy_totals(previous, incoming)

    assert merged == {
        "grid_import": 100.0,
        "grid_export": 200.0,
        "battery_charge": 350.0,
    }
    assert sorted(rejected) == ["grid_export", "grid_import"]


def test_merge_rejects_bool_and_non_finite_values():
    previous = {"grid_import": 100.0, "grid_export": 200.0}
    incoming = {"grid_import": True, "grid_export": float("nan")}

    merged, rejected = merge_cloud_energy_totals(previous, incoming)

    assert merged == previous
    assert sorted(rejected) == ["grid_export", "grid_import"]


def test_save_failure_keeps_previous_snapshot(tmp_path, monkeypatch):
    path = tmp_path / "cloud_energy.json"
    save_cloud_energy_state(_states(), path=str(path))
    before = path.read_text(encoding="utf-8")

    def fail_replace(source, target):
        raise OSError("replace failed")

    monkeypatch.setattr("app.core.cloud_energy_state.os.replace", fail_replace)

    with pytest.raises(OSError):
        save_cloud_energy_state(
            {"home": {"totals_wh": {"grid_import": 999.0}, "updated": 999.0}},
            path=str(path),
        )

    assert path.read_text(encoding="utf-8") == before


def test_save_preserves_gateways_not_in_snapshot(tmp_path):
    path = tmp_path / "cloud_energy.json"
    save_cloud_energy_state(_states(), path=str(path))

    save_cloud_energy_state(
        {
            "home": {
                "totals_wh": {"grid_import": 1500.0},
                "updated": 999.0,
            }
        },
        path=str(path),
    )

    loaded = load_cloud_energy_state(str(path))
    assert loaded["home"]["totals_wh"]["grid_import"] == 1500.0
    assert loaded["home"]["updated"] == 999.0
    assert loaded["cabin"] == _states()["cabin"]


def test_save_replaces_corrupt_existing_file(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text("{not json", encoding="utf-8")

    save_cloud_energy_state(_states(), path=str(path))

    assert load_cloud_energy_state(str(path)) == _states()


def test_save_leaves_unreadable_existing_file_untouched(tmp_path, monkeypatch):
    import app.core.cloud_energy_state as state_module

    path = tmp_path / "cloud_energy.json"
    original = json.dumps({"version": 2, "gateways": {}})
    path.write_text(original, encoding="utf-8")

    def unreadable(*_args, **_kwargs):
        raise PermissionError("permission denied")

    monkeypatch.setattr(state_module, "open", unreadable, raising=False)

    with pytest.raises(PermissionError):
        save_cloud_energy_state(_states(), path=str(path))

    monkeypatch.undo()
    assert path.read_text(encoding="utf-8") == original
    assert [p.name for p in tmp_path.iterdir()] == ["cloud_energy.json"]


def test_save_ignores_invalid_entries_in_existing_file(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "gateways": {
                    "": {"totals_wh": {"grid_import": 1}, "updated": 1},
                    "bad": "nope",
                    "missing-totals": {"totals_wh": {}, "updated": 1},
                    "missing-updated": {"totals_wh": {"grid_import": 2}},
                    "ok": {"totals_wh": {"grid_import": 3}, "updated": 3},
                },
            }
        ),
        encoding="utf-8",
    )

    save_cloud_energy_state(
        {
            "new": {
                "totals_wh": {"grid_import": 4.0},
                "updated": 4.0,
            }
        },
        path=str(path),
    )

    loaded = load_cloud_energy_state(str(path))
    assert loaded["ok"]["totals_wh"]["grid_import"] == 3.0
    assert loaded["new"]["totals_wh"]["grid_import"] == 4.0
    assert set(loaded) == {"ok", "new"}


def test_save_refuses_to_overwrite_newer_state_version(tmp_path):
    path = tmp_path / "cloud_energy.json"
    newer = {
        "version": 2,
        "gateways": {
            "home": {"totals_wh": {"grid_import": 100.0}, "updated": 1.0}
        },
    }
    path.write_text(json.dumps(newer), encoding="utf-8")
    before = path.read_text(encoding="utf-8")

    with pytest.raises(RuntimeError, match="newer version"):
        save_cloud_energy_state(_states(), path=str(path))

    assert path.read_text(encoding="utf-8") == before


def test_save_ignores_invalid_gateway_entries(tmp_path):
    path = tmp_path / "cloud_energy.json"
    states = {
        "": {"totals_wh": {"grid_import": 1.0}, "updated": 1.0},
        "not-a-dict": "nope",
        "missing-totals": {"totals_wh": {}, "updated": 1.0},
        "missing-updated": {"totals_wh": {"grid_import": 2.0}},
        "valid": {"totals_wh": {"grid_import": 3.0}, "updated": 3.0},
    }

    save_cloud_energy_state(states, path=str(path))

    assert load_cloud_energy_state(str(path)) == {
        "valid": {"totals_wh": {"grid_import": 3.0}, "updated": 3.0}
    }


def test_save_survives_chmod_error(tmp_path, monkeypatch):
    path = tmp_path / "cloud_energy.json"

    def fail_chmod(_path, _mode):
        raise OSError("chmod failed")

    monkeypatch.setattr(
        "app.core.cloud_energy_state.os.chmod",
        fail_chmod,
    )

    save_cloud_energy_state(_states(), path=str(path))

    assert load_cloud_energy_state(str(path)) == _states()


def test_save_contains_cleanup_error(tmp_path, monkeypatch):
    path = tmp_path / "cloud_energy.json"
    real_unlink = os.unlink

    def fail_replace(_source, _target):
        raise OSError("replace failed")

    def fail_unlink(_path):
        raise OSError("unlink failed")

    monkeypatch.setattr(
        "app.core.cloud_energy_state.os.replace",
        fail_replace,
    )
    monkeypatch.setattr(
        "app.core.cloud_energy_state.os.unlink",
        fail_unlink,
    )

    with pytest.raises(OSError, match="replace failed"):
        save_cloud_energy_state(
            {"home": {"totals_wh": {"grid_import": 1.0}, "updated": 1.0}},
            path=str(path),
        )

    for temporary in tmp_path.glob(".cloud-energy-*.tmp"):
        real_unlink(temporary)


def test_empty_state_is_not_written(tmp_path):
    path = tmp_path / "cloud_energy.json"
    save_cloud_energy_state({}, path=str(path))
    assert not path.exists()


def test_state_file_path_uses_explicit_path(tmp_path):
    path = tmp_path / "custom.json"
    assert state_file_path(str(path)) == str(path)


def test_default_data_dir_and_state_path(monkeypatch):
    monkeypatch.setattr(os.path, "isdir", lambda path: path == "/data")
    assert default_data_dir() == "/data"
    assert state_file_path() == os.path.join("/data", "cloud_energy.json")

    monkeypatch.setattr(os.path, "isdir", lambda path: False)
    assert default_data_dir() == "data"
    assert state_file_path() == os.path.join("data", "cloud_energy.json")


def test_save_creates_missing_directory(tmp_path):
    path = tmp_path / "nested" / "state" / "cloud_energy.json"

    save_cloud_energy_state(_states(), path=str(path))

    assert path.exists()
    assert load_cloud_energy_state(str(path)) == _states()


def test_concurrent_saves_leave_a_valid_snapshot(tmp_path):
    path = tmp_path / "cloud_energy.json"

    def save(index):
        save_cloud_energy_state(
            {
                "home": {
                    "totals_wh": {"grid_import": float(index + 1)},
                    "updated": float(index + 1),
                }
            },
            path=str(path),
        )

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(save, range(20)))

    loaded = load_cloud_energy_state(str(path))
    assert loaded["home"]["totals_wh"]["grid_import"] in {
        float(index + 1) for index in range(20)
    }
    assert not list(tmp_path.glob(".cloud-energy-*.tmp"))


def test_invalid_gateway_entries_and_timestamps_are_ignored(tmp_path):
    path = tmp_path / "cloud_energy.json"
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "gateways": {
                    "not-a-dict": "nope",
                    "zero": {
                        "totals_wh": {"grid_import": 1},
                        "updated": 0,
                    },
                    "negative": {
                        "totals_wh": {"grid_import": 1},
                        "updated": -1,
                    },
                    "ok": {
                        "totals_wh": {"grid_import": 1},
                        "updated": 1,
                    },
                },
            }
        ),
        encoding="utf-8",
    )

    assert load_cloud_energy_state(str(path)) == {
        "ok": {"totals_wh": {"grid_import": 1.0}, "updated": 1.0}
    }
