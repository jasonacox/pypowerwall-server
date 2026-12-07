"""Cloud Energy, authorized-client and network-status setup integration."""

import pypowerwall
import pytest

from app.api import setup as setup_api
from app.config import settings
from app.core import setup as setup_core
from app.models.setup import (
    SetupAuthorizedClientsResult,
    SetupConfigureRequest,
    SetupGatewayInput,
    SetupNetworkStatusResult,
    SetupRemoveAuthorizedClientRequest,
)


@pytest.fixture(autouse=True)
def _clean_settings(monkeypatch):
    for name in (
        "pw_authpath",
        "pw_email",
        "pw_gw_pwd",
        "pw_password",
        "pw_rsa_key_path",
        "pw_wifi_host",
        "siteid",
    ):
        monkeypatch.setattr(settings, name, None, raising=False)
    for name in ("cloud_energy", "cloud_read_fallback"):
        monkeypatch.setattr(settings, name, False, raising=False)
    monkeypatch.setattr(settings, "control_secret", None, raising=False)
    monkeypatch.setattr(settings, "gateways", [], raising=False)


def _validate(gateways, options=None):
    return setup_core.validate_setup_request(
        SetupConfigureRequest(gateways=gateways, options=options or {}),
        {},
    )


def test_schema_exposes_cloud_energy_fields():
    fields = {field["name"] for field in setup_core.get_setup_schema()["settings"]}
    assert {
        "cloud_energy",
        "cloud_energy_refresh",
        "cloud_energy_timeout",
    } <= fields


@pytest.mark.parametrize(
    "name,value",
    [("cloud_energy_refresh", 60), ("cloud_energy_timeout", 0)],
)
def test_cloud_energy_numeric_bounds_are_enforced(name, value):
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
            }
        ],
        {name: value},
    )
    assert result.valid is False
    assert any(issue.field == f"options.{name}" for issue in result.errors)


def test_cloud_energy_warns_without_cloud_capable_gateway():
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
            }
        ],
        {"cloud_energy": True},
    )
    assert any(
        issue.field == "options.cloud_energy" and issue.severity == "warning"
        for issue in result.warnings
    )


def test_cloud_energy_accepts_a_cloud_gateway(tmp_path):
    result, _, _ = _validate(
        [
            {
                "id": "cloud",
                "mode": "cloud",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            }
        ],
        {"cloud_energy": True},
    )
    assert not [
        issue for issue in result.warnings if issue.field == "options.cloud_energy"
    ]


def test_cloud_energy_accepts_local_email_with_authpath(tmp_path):
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            }
        ],
        {"cloud_energy": True},
    )
    assert not [
        issue for issue in result.warnings if issue.field == "options.cloud_energy"
    ]


def test_cloud_energy_accepts_hybrid_fleetapi(tmp_path):
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "hybrid_fleetapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            }
        ],
        {"cloud_energy": True},
    )
    assert not [
        issue for issue in result.warnings if issue.field == "options.cloud_energy"
    ]


class _FakePowerwall:
    def __init__(
        self,
        payload=None,
        status=None,
        remove_result=True,
        fail_relists=False,
    ):
        self.payload = payload or {"clients": [], "enable_line_switch_off": False}
        self.status = status
        self.remove_result = remove_result
        self.fail_relists = fail_relists
        self.calls = []
        self.kwargs = {}

    def connect(self):
        return True

    def authorized_clients(self, details=False, force=False):
        self.calls.append(("list", details, force))
        if self.fail_relists and any(call[0] == "remove" for call in self.calls):
            raise RuntimeError("re-list failed")
        return self.payload

    def remove_authorized_client(self, public_key, allow_current_key=False):
        self.calls.append(("remove", public_key, allow_current_key))
        return self.remove_result

    def network_status(self, details=False, force=False):
        self.calls.append(("network", details, force))
        return self.status


@pytest.fixture
def v1r_gateway(tmp_path):
    key = tmp_path / "key.pem"
    key.write_text("fake-key", encoding="utf-8")
    return SetupGatewayInput(
        id="home",
        mode="tedapi_v1r",
        host="192.168.91.1",
        gw_pwd="gateway-secret",
        rsa_key_path=str(key),
    )


def test_authorized_clients_strips_private_details_by_default(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(
        payload={
            "clients": [
                {
                    "fingerprint": "a" * 64,
                    "state": "VERIFIED",
                    "description": "private name",
                    "public_key": "private-key",
                }
            ],
            "enable_line_switch_off": False,
        }
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.v1r_authorized_clients(v1r_gateway, details=False)

    assert fake.calls[0] == ("list", False, True)
    assert result.details is False
    assert result.clients == [{"fingerprint": "a" * 64, "state": "VERIFIED"}]


def test_authorized_clients_details_are_opt_in(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(
        payload={
            "clients": [
                {
                    "fingerprint": "a" * 64,
                    "description": "private name",
                    "public_key": "private-key",
                }
            ]
        }
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.v1r_authorized_clients(v1r_gateway, details=True)

    assert fake.calls[0] == ("list", True, True)
    assert result.details is True
    assert result.clients[0]["description"] == "private name"


def test_remove_uses_full_fingerprint_and_refuses_current_key(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(
        payload={
            "clients": [
                {"fingerprint": "a" * 64, "current_key": True},
                {"fingerprint": "b" * 64, "current_key": False},
            ],
            "enable_line_switch_off": False,
        }
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    with pytest.raises(ValueError, match="Refusing"):
        setup_core.v1r_remove_authorized_client(
            SetupRemoveAuthorizedClientRequest(
                **v1r_gateway.model_dump(exclude_none=True),
                public_key="a" * 8,
            )
        )
    assert not [call for call in fake.calls if call[0] == "remove"]

    result = setup_core.v1r_remove_authorized_client(
        SetupRemoveAuthorizedClientRequest(
            **v1r_gateway.model_dump(exclude_none=True),
            public_key="b" * 8,
        )
    )
    assert fake.calls[-2] == ("remove", "b" * 64, False)
    assert result.removed is True


def test_explicit_self_removal_is_passed_through(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(
        payload={"clients": [{"fingerprint": "a" * 64, "current_key": True}]}
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.v1r_remove_authorized_client(
        SetupRemoveAuthorizedClientRequest(
            **v1r_gateway.model_dump(exclude_none=True),
            public_key="a" * 8,
            allow_current_key=True,
        )
    )

    assert fake.calls[-2] == ("remove", "a" * 64, True)
    assert result.removed is True


def test_remove_success_with_failed_relist_is_not_a_definite_failure(
    monkeypatch, v1r_gateway
):
    fake = _FakePowerwall(
        payload={"clients": [{"fingerprint": "b" * 64, "current_key": False}]},
        fail_relists=True,
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.v1r_remove_authorized_client(
        SetupRemoveAuthorizedClientRequest(
            **v1r_gateway.model_dump(exclude_none=True),
            public_key="b" * 8,
        )
    )

    assert result.removed is True
    assert result.clients == []
    assert "could not be read" in result.message
    assert "before retrying" in result.message


def test_remove_rejects_an_ambiguous_prefix(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(
        payload={
            "clients": [
                {"fingerprint": "abcdef12" + "1" * 56},
                {"fingerprint": "abcdef12" + "2" * 56},
            ]
        }
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    with pytest.raises(ValueError, match="more than one"):
        setup_core.v1r_remove_authorized_client(
            SetupRemoveAuthorizedClientRequest(
                **v1r_gateway.model_dump(exclude_none=True),
                public_key="abcdef12",
            )
        )
    assert not [call for call in fake.calls if call[0] == "remove"]


def test_network_status_is_read_only_and_never_requests_details(
    monkeypatch, v1r_gateway
):
    fake = _FakePowerwall(
        status={
            "wifi": {
                "enabled": True,
                "active_route": True,
                "signal_strength_percent": 58,
            },
            "eth": None,
        }
    )
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.gateway_network_status(v1r_gateway)

    assert fake.calls == [("network", False, True)]
    assert result.available is True
    assert result.status["wifi"]["signal_strength_percent"] == 58


def test_network_status_unavailable_is_not_an_error(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(status=None)
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.gateway_network_status(v1r_gateway)

    assert result.available is False
    assert "did not return network status" in result.message


def test_authorized_clients_endpoint_requires_setup_token(client):
    response = client.post(
        "/api/setup/v1r/clients",
        json={"id": "home", "mode": "tedapi_v1r", "host": "192.168.91.1"},
    )
    assert response.status_code == 401


def test_authorized_clients_endpoint_returns_the_model(client, monkeypatch):
    monkeypatch.setattr(settings, "control_secret", "setup-token", raising=False)
    monkeypatch.setattr(
        setup_api,
        "v1r_authorized_clients",
        lambda gateway, details, existing: SetupAuthorizedClientsResult(
            clients=[{"fingerprint": "a" * 64, "current_key": True}],
            details=details,
        ),
    )

    response = client.post(
        "/api/setup/v1r/clients?details=true",
        headers={"X-PW-Setup-Token": "setup-token"},
        json={"id": "home", "mode": "tedapi_v1r", "host": "192.168.91.1"},
    )

    assert response.status_code == 200
    assert response.json()["details"] is True
    assert response.json()["clients"][0]["current_key"] is True


def test_network_status_endpoint_returns_the_model(client, monkeypatch):
    monkeypatch.setattr(settings, "control_secret", "setup-token", raising=False)
    monkeypatch.setattr(
        setup_api,
        "gateway_network_status",
        lambda gateway, existing: SetupNetworkStatusResult(
            available=True,
            status={"wifi": {"signal_strength_percent": 58}},
        ),
    )

    response = client.post(
        "/api/setup/network-status",
        headers={"X-PW-Setup-Token": "setup-token"},
        json={"id": "home", "mode": "tedapi_v1r", "host": "192.168.91.1"},
    )

    assert response.status_code == 200
    assert response.json()["available"] is True
    assert response.json()["status"]["wifi"]["signal_strength_percent"] == 58
