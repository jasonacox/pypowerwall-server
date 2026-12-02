"""Persistent state for the opt-in Cloud lifetime energy overlay.

The overlay must not publish a lower lifetime counter after a restart or a
partial/lower Cloud refresh. This module keeps the last persisted snapshot in
the data directory and provides the monotonic per-key merge used by the
gateway manager.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from typing import Any, Dict, List, Optional, Tuple

from app.core.cloud_energy import CLOUD_ENERGY_FIELDS, finite_number

logger = logging.getLogger(__name__)

STATE_VERSION = 1
STATE_FILENAME = "cloud_energy.json"

# Serializes atomic snapshot writes from the per-gateway refresh tasks.
_save_lock = threading.Lock()


def default_data_dir() -> str:
    """Persistent data directory: /data when mounted, else ./data."""
    return "/data" if os.path.isdir("/data") else "data"


def state_file_path(path: Optional[str] = None) -> str:
    """Path to the persisted Cloud-energy snapshot."""
    return path or os.path.join(default_data_dir(), STATE_FILENAME)


def merge_cloud_energy_totals(
    previous: Dict[str, float], incoming: Dict[str, float]
) -> Tuple[Dict[str, float], List[str]]:
    """Merge a Cloud refresh into the persisted totals without lowering keys.

    A key that is missing from the refresh, or lower than the previous value,
    keeps its previous value and is returned in ``rejected``. New keys are
    accepted. The caller records ``rejected`` in ``last_error``.
    """
    merged = dict(previous)
    rejected: List[str] = []

    for key in CLOUD_ENERGY_FIELDS:
        value = finite_number(incoming.get(key))
        if value is None:
            if key in previous:
                rejected.append(key)
            continue

        previous_value = previous.get(key)
        if previous_value is not None and value < previous_value:
            rejected.append(key)
            continue

        merged[key] = value

    return merged, rejected


def _clean_totals(value: Any) -> Dict[str, float]:
    """Validate the totals object from the state file."""
    if not isinstance(value, dict):
        return {}
    totals: Dict[str, float] = {}
    for key in CLOUD_ENERGY_FIELDS:
        number = finite_number(value.get(key))
        if number is not None:
            totals[key] = number
    return totals


def load_cloud_energy_state(
    path: Optional[str] = None,
) -> Dict[str, Dict[str, Any]]:
    """Load the persisted per-gateway totals.

    Missing files are normal. Corrupt files, unknown versions, and invalid
    gateway entries are ignored with a warning so a bad state file can never
    prevent startup.
    """
    path = state_file_path(path)
    try:
        with open(path, encoding="utf-8") as file:
            document = json.load(file)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as exc:
        logger.warning("Cloud energy state %s could not be read: %s", path, exc)
        return {}

    if not isinstance(document, dict) or document.get("version") != STATE_VERSION:
        logger.warning(
            "Cloud energy state %s has an unsupported shape/version; ignoring it",
            path,
        )
        return {}

    gateways = document.get("gateways")
    if not isinstance(gateways, dict):
        logger.warning(
            "Cloud energy state %s has no gateway map; ignoring it", path
        )
        return {}

    states: Dict[str, Dict[str, Any]] = {}
    for gateway_id, value in gateways.items():
        if not isinstance(gateway_id, str) or not gateway_id:
            continue
        if not isinstance(value, dict):
            continue
        totals = _clean_totals(value.get("totals_wh"))
        updated = finite_number(value.get("updated"))
        if not totals or updated is None or updated <= 0:
            continue
        states[gateway_id] = {"totals_wh": totals, "updated": updated}

    return states


def save_cloud_energy_state(
    states: Dict[str, Dict[str, Any]], path: Optional[str] = None
) -> None:
    """Atomically persist the current per-gateway totals.

    Writes a temporary file in the target directory, fsyncs it, and replaces
    the previous snapshot. A failed write leaves the previous snapshot intact.
    """
    path = state_file_path(path)
    gateways: Dict[str, Dict[str, Any]] = {}
    for gateway_id, value in states.items():
        if not isinstance(gateway_id, str) or not gateway_id:
            continue
        if not isinstance(value, dict):
            continue
        totals = _clean_totals(value.get("totals_wh"))
        updated = finite_number(value.get("updated"))
        if not totals or updated is None or updated <= 0:
            continue
        gateways[gateway_id] = {"totals_wh": totals, "updated": updated}

    if not gateways:
        return

    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)

    with _save_lock:
        existing: Dict[str, Dict[str, Any]] = {}
        try:
            with open(path, encoding="utf-8") as file:
                document = json.load(file)
        except FileNotFoundError:
            document = None
        except (OSError, ValueError) as exc:
            logger.warning(
                "Cloud energy state %s could not be read before saving: %s",
                path,
                exc,
            )
            document = None

        if isinstance(document, dict):
            version = document.get("version")
            if isinstance(version, int) and version > STATE_VERSION:
                raise RuntimeError(
                    f"Cloud energy state {path} has newer version {version}; "
                    "refusing to overwrite it"
                )
            if version == STATE_VERSION:
                old_gateways = document.get("gateways")
                if isinstance(old_gateways, dict):
                    for gateway_id, value in old_gateways.items():
                        if not isinstance(gateway_id, str) or not gateway_id:
                            continue
                        if not isinstance(value, dict):
                            continue
                        totals = _clean_totals(value.get("totals_wh"))
                        updated = finite_number(value.get("updated"))
                        if not totals or updated is None or updated <= 0:
                            continue
                        existing[gateway_id] = {
                            "totals_wh": totals,
                            "updated": updated,
                        }

        gateways = {**existing, **gateways}
        document = {
            "version": STATE_VERSION,
            "gateways": dict(sorted(gateways.items())),
        }

        fd, temporary = tempfile.mkstemp(
            prefix=".cloud-energy-", suffix=".tmp", dir=directory
        )
        try:
            try:
                os.chmod(temporary, 0o600)
            except OSError:
                pass
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                json.dump(document, file, indent=2)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, path)
        except Exception:
            if os.path.exists(temporary):
                try:
                    os.unlink(temporary)
                except OSError:
                    pass
            raise
