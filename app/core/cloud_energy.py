"""Tesla Cloud lifetime energy aggregation and aggregate overlay.

The Tesla Cloud lifetime endpoint returns a time series of energy buckets, not
a ready-made lifetime total. This module sums the buckets into the Wh values
used by the existing meter aggregate sections, and overlays a section only
when all of its known lifetime counters are present. Power, voltage and
current values are deliberately left untouched.
"""

from __future__ import annotations

import math
from typing import Any, Dict, Optional

CLOUD_ENERGY_FIELDS = {
    "grid_import": "site.energy_imported",
    "grid_export": "site.energy_exported",
    "solar_generation": "solar.energy_exported",
    "battery_charge": "battery.energy_imported",
    "battery_discharge": "battery.energy_exported",
    "home_usage": "load.energy_imported",
}

# A section is only overlaid when all of its lifetime counters are present.
# This keeps local and Cloud counters from being mixed within one section.
CLOUD_ENERGY_SECTIONS = {
    "site": ("grid_import", "grid_export"),
    "battery": ("battery_charge", "battery_discharge"),
    "solar": ("solar_generation",),
    "load": ("home_usage",),
}

CLOUD_ENERGY_DISCLAIMER = "energy from Tesla Cloud"


def _update_disclaimer(section: Dict[str, Any]) -> None:
    """Correct a section's provenance note when its energy is overlaid."""
    disclaimer = section.get("disclaimer")
    if not isinstance(disclaimer, str) or not disclaimer:
        return
    if CLOUD_ENERGY_DISCLAIMER in disclaimer:
        return
    if "energy from gateway local API" in disclaimer:
        section["disclaimer"] = disclaimer.replace(
            "energy from gateway local API", CLOUD_ENERGY_DISCLAIMER
        )


class CloudEnergyError(RuntimeError):
    """Raised when Tesla Cloud lifetime energy cannot be read."""


def finite_number(value: Any) -> float | None:
    """Return a finite numeric value, rejecting booleans and other types."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    value = float(value)
    return value if math.isfinite(value) else None


def _first_finite(
    row: Dict[str, Any], keys: tuple[str, ...]
) -> tuple[Optional[float], bool]:
    """Return the first finite alias value and whether a present value failed.

    Missing keys are treated as absent. A present but invalid value falls
    through to the next alias; ``invalid`` is only true when no alias produced
    a finite value.
    """
    invalid = False
    for key in keys:
        if key not in row:
            continue
        value = finite_number(row[key])
        if value is not None:
            return value, False
        invalid = True
    return None, invalid


def _component_sum_status(
    row: Dict[str, Any], keys: tuple[str, ...]
) -> tuple[Optional[float], bool]:
    """Sum present component fields and report whether any present one failed.

    A missing key is treated as an absent component. A present but non-finite
    (or boolean) value invalidates the component sum, so the caller can use a
    complete total alias instead of publishing a partial sum. The boolean
    reports whether a present component was invalid even when another
    component supplied a value.
    """
    total = 0.0
    seen = False
    invalid = False
    for key in keys:
        if key not in row:
            continue
        value = finite_number(row[key])
        if value is None:
            invalid = True
            continue
        total += value
        seen = True
    if invalid:
        return None, True
    return (total if seen else None), False


def summarize_cloud_energy(payload: Any) -> Dict[str, float]:
    """Sum the lifetime time series into meter energy counters.

    Returns only counters that had a finite value in every bucket where the
    counter was present. A counter with an invalid bucket and no usable alias
    is omitted, so a partial section stays local instead of establishing an
    incomplete Cloud baseline. A response with no usable counters, or with
    only zeros, is rejected so a broken Cloud response can never reset an
    already valid lifetime counter.
    """
    if not isinstance(payload, dict):
        raise CloudEnergyError("Tesla Cloud energy response is not an object")
    series = payload.get("time_series")
    if not isinstance(series, list) or not series:
        raise CloudEnergyError("Tesla Cloud energy response has no time series")

    totals = {key: 0.0 for key in CLOUD_ENERGY_FIELDS}
    present = set()
    invalid = set()
    for row in series:
        # A malformed bucket would leave every counter short by its energy,
        # so reject the refresh rather than publish an incomplete baseline.
        if not isinstance(row, dict):
            raise CloudEnergyError(
                "Tesla Cloud energy response has a malformed bucket"
            )
        # Lifetime buckets normally expose component fields; total_* are
        # sparse Tesla aliases. Prefer components and never sum both.
        grid_import, bad = _first_finite(row, ("grid_energy_imported",))
        if grid_import is not None:
            present.add("grid_import")
            totals["grid_import"] += grid_import
        elif bad:
            invalid.add("grid_import")

        export_sum, component_invalid = _component_sum_status(
            row,
            (
                "grid_energy_exported_from_solar",
                "grid_energy_exported_from_battery",
                "grid_energy_exported_from_generator",
            ),
        )
        if export_sum is not None:
            present.add("grid_export")
            totals["grid_export"] += export_sum
        else:
            grid_export, total_invalid = _first_finite(
                row, ("total_grid_energy_exported",)
            )
            if grid_export is not None:
                present.add("grid_export")
                totals["grid_export"] += grid_export
            elif component_invalid or total_invalid:
                invalid.add("grid_export")

        solar, bad = _first_finite(
            row, ("solar_energy_exported", "total_solar_generation")
        )
        if solar is not None:
            present.add("solar_generation")
            totals["solar_generation"] += solar
        elif bad:
            invalid.add("solar_generation")

        charge_sum, component_invalid = _component_sum_status(
            row,
            (
                "battery_energy_imported_from_grid",
                "battery_energy_imported_from_solar",
                "battery_energy_imported_from_generator",
            ),
        )
        if charge_sum is not None:
            present.add("battery_charge")
            totals["battery_charge"] += charge_sum
        else:
            battery_charge, total_invalid = _first_finite(
                row, ("total_battery_charge",)
            )
            if battery_charge is not None:
                present.add("battery_charge")
                totals["battery_charge"] += battery_charge
            elif component_invalid or total_invalid:
                invalid.add("battery_charge")

        battery_discharge, bad = _first_finite(
            row, ("battery_energy_exported", "total_battery_discharge")
        )
        if battery_discharge is not None:
            present.add("battery_discharge")
            totals["battery_discharge"] += battery_discharge
        elif bad:
            invalid.add("battery_discharge")

        home_usage, bad = _first_finite(row, ("total_home_usage",))
        if home_usage is not None:
            present.add("home_usage")
            totals["home_usage"] += home_usage
        elif bad:
            invalid.add("home_usage")

    for key in invalid:
        present.discard(key)
        totals.pop(key, None)

    if not present:
        raise CloudEnergyError(
            "Tesla Cloud energy response has no usable finite counters"
        )
    if not any(totals[key] > 0 for key in present):
        raise CloudEnergyError("Tesla Cloud energy response contains only zeros")
    return {key: totals[key] for key in present}


def fetch_cloud_energy(
    cloud: Any, timeout: Optional[float] = None
) -> Dict[str, float]:
    """Fetch and aggregate lifetime energy from a pypowerwall cloud client.

    Requires the public ``get_calendar_history`` method on the Cloud client or
    the FleetAPI client, including the per-call ``timeout`` argument
    (pypowerwall 0.27.0+). Callers must run this blocking helper in the
    executor, never directly on the event loop.
    """
    client = getattr(cloud, "client", None)

    history = getattr(client, "get_calendar_history", None)
    if not callable(history):
        fleet = getattr(client, "fleet", None)
        history = getattr(fleet, "get_calendar_history", None)

    if not callable(history):
        raise CloudEnergyError(
            "pypowerwall does not expose public get_calendar_history(); "
            "install pypowerwall 0.27.0 or newer"
        )

    request = {"kind": "energy", "duration": "lifetime"}
    if timeout is not None:
        request["timeout"] = timeout
    try:
        response = history(**request)
    except Exception as exc:
        detail = str(exc) or type(exc).__name__
        raise CloudEnergyError(
            f"pypowerwall calendar history request failed: {detail}"
        ) from exc
    if response is None:
        raise CloudEnergyError(
            "pypowerwall calendar history returned no lifetime energy"
        )
    return summarize_cloud_energy(response)


def apply_cloud_energy(aggregates: Dict[str, Any], totals: Dict[str, float]) -> None:
    """Overlay complete cloud lifetime sections onto meter aggregates.

    A section is overlaid only when every lifetime counter known for it is
    present and finite. Partial sections keep their local values and get no
    ``cloud_energy_active`` flag, so consumers never mix local and Cloud
    counters within one section. Existing power and other non-energy fields
    are never modified.
    """
    for section_name, total_keys in CLOUD_ENERGY_SECTIONS.items():
        section = aggregates.get(section_name)
        if not isinstance(section, dict):
            continue

        # Drop a stale flag before deciding whether this section is complete.
        section.pop("cloud_energy_active", None)
        values = {key: finite_number(totals.get(key)) for key in total_keys}
        if any(value is None for value in values.values()):
            continue

        for total_key, value in values.items():
            target_section, field_name = CLOUD_ENERGY_FIELDS[total_key].split(".", 1)
            if target_section == section_name:
                section[field_name] = float(value)
        section["cloud_energy_active"] = True
        _update_disclaimer(section)
