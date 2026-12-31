"""Every Powerwall's p_out is in watts, whichever source the library reads (#253)."""

from copy import deepcopy
from typing import Any

import pytest

from app.core.gateway_manager import _battery_blocks_in_watts, gateway_manager
from app.models.gateway import Gateway, GatewayStatus
from tests.test_v1r_hardware import PW2_CONFIG, _connection

GATEWAY_ID = "power-unit"


def _system_status(*p_outs: Any) -> dict:
    return {
        "nominal_full_pack_energy": 26000,
        "battery_blocks": [
            {"PackageSerialNumber": f"TG{n}", "p_out": p_out, "v_out": 240.0}
            for n, p_out in enumerate(p_outs, 1)
        ],
    }


async def _fetch_blocks(tedapi_mode: str, system_status: dict) -> list:
    """Fetch twice, as polling does, and return the battery blocks."""
    gateway_manager.gateways[GATEWAY_ID] = Gateway(
        id=GATEWAY_ID, name=GATEWAY_ID, host="10.0.0.1", gw_pwd="x"
    )
    pw = _connection(tedapi_mode, False, PW2_CONFIG)
    pw.system_status.return_value = system_status
    await gateway_manager._fetch_gateway_data(GATEWAY_ID, pw)
    data = await gateway_manager._fetch_gateway_data(GATEWAY_ID, pw)
    return data.system_status["battery_blocks"]


@pytest.mark.asyncio
@pytest.mark.parametrize("tedapi_mode", ["v1r", "full"])
async def test_tedapi_kilowatts_become_watts(tedapi_mode):
    blocks = await _fetch_blocks(tedapi_mode, _system_status(-0.04, -0.16))
    assert [b["p_out"] for b in blocks] == [-40, -160]
    assert blocks[0]["v_out"] == 240.0


@pytest.mark.asyncio
@pytest.mark.parametrize("tedapi_mode", ["hybrid", "off"])
async def test_gateway_watts_stay_as_they_are(tedapi_mode):
    blocks = await _fetch_blocks(tedapi_mode, _system_status(1820, 850, 5))
    assert [b["p_out"] for b in blocks] == [1820, 850, 5]


def test_missing_readings_and_odd_payloads():
    pw = _connection("v1r", False, PW2_CONFIG)
    status = _system_status(None, 0, 1.4)
    status["battery_blocks"].append("junk")
    before = deepcopy(status)
    blocks = _battery_blocks_in_watts(pw, status)["battery_blocks"]
    assert [b["p_out"] for b in blocks[:3]] == [None, 0, 1400]
    assert blocks[3] == "junk"
    assert status == before
    for payload in (None, {}, {"battery_blocks": None}):
        assert _battery_blocks_in_watts(pw, payload) == payload


@pytest.mark.asyncio
async def test_pod_and_freq_return_watts(client):
    gateway = Gateway(id=GATEWAY_ID, name=GATEWAY_ID, host="10.0.0.1", gw_pwd="x")
    pw = _connection("v1r", False, {})
    pw.get_time_remaining.return_value = None
    pw.system_status.return_value = _system_status(0.06, 0.03)
    gateway_manager.gateways[GATEWAY_ID] = gateway
    data = await gateway_manager._fetch_gateway_data(GATEWAY_ID, pw)
    gateway_manager.cache[GATEWAY_ID] = GatewayStatus(
        gateway=gateway, data=data, online=True, last_updated=1.0
    )
    for path in ("/pod", "/freq"):
        body = client.get(path).json()
        assert (body["PW1_p_out"], body["PW2_p_out"]) == (60, 30), path
