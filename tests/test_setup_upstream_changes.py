"""Cloud Energy, authorized-client and network-status setup integration."""

import json
import socket
from pathlib import Path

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


class _ClosableTedapi:
    def __init__(self, calls):
        self.calls = calls

    def close_session(self):
        self.calls.append(("close",))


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


def test_authorized_clients_reuse_one_read_only_connection(monkeypatch, v1r_gateway):
    payload = {
        "clients": [
            {
                "fingerprint": "a" * 64,
                "current_key": True,
                "description": "private name",
            }
        ],
        "enable_line_switch_off": False,
    }
    created = []

    def factory(**kwargs):
        fake = _FakePowerwall(payload=payload)
        created.append(fake)
        return fake

    monkeypatch.setattr(pypowerwall, "Powerwall", factory)

    first = setup_core.v1r_authorized_clients(v1r_gateway, details=False)
    second = setup_core.v1r_authorized_clients(v1r_gateway, details=True)

    assert len(created) == 1
    assert created[0].calls == [("list", False, True), ("list", True, True)]
    assert "description" not in first.clients[0]
    assert second.clients[0]["description"] == "private name"


def test_authorized_clients_cache_expires(monkeypatch, v1r_gateway):
    created = []

    def factory(**kwargs):
        fake = _FakePowerwall()
        created.append(fake)
        return fake

    monkeypatch.setattr(pypowerwall, "Powerwall", factory)
    monkeypatch.setattr(setup_core, "_AUTHORIZED_CLIENTS_CACHE_TTL", 0.0)

    setup_core.v1r_authorized_clients(v1r_gateway, details=False)
    setup_core.v1r_authorized_clients(v1r_gateway, details=False)

    assert len(created) == 2


def test_authorized_clients_cache_is_invalidated_by_removal(monkeypatch, v1r_gateway):
    payload = {
        "clients": [
            {"fingerprint": "a" * 64, "current_key": True},
            {"fingerprint": "b" * 64, "current_key": False},
        ],
        "enable_line_switch_off": False,
    }
    created = []

    def factory(**kwargs):
        fake = _FakePowerwall(payload=payload)
        created.append(fake)
        return fake

    monkeypatch.setattr(pypowerwall, "Powerwall", factory)

    setup_core.v1r_authorized_clients(v1r_gateway, details=False)
    setup_core.v1r_remove_authorized_client(
        SetupRemoveAuthorizedClientRequest(
            **v1r_gateway.model_dump(exclude_none=True),
            public_key="b" * 8,
        )
    )
    setup_core.v1r_authorized_clients(v1r_gateway, details=False)

    assert len(created) == 3


def test_setting_dependencies_describe_control_mqtt_and_cloud(v1r_gateway, tmp_path):
    result, _, _ = _validate(
        [v1r_gateway.model_dump(exclude_none=True)],
        {
            "battery_dispatch": True,
            "mqtt_controls": 63,
            "cloud_energy": True,
            "cloud_read_fallback": True,
            "wifi_v1r_fallback": True,
            "local_first": True,
            "failover": True,
        },
    )
    dependencies = {item.setting: item for item in result.dependencies}
    assert result.valid is True

    battery = {item.key: item for item in dependencies["battery_dispatch"].requirements}
    assert battery["control_secret"].satisfied is False
    assert battery["v1r_gateway"].satisfied is True

    mqtt = {item.key: item for item in dependencies["mqtt_controls"].requirements}
    assert mqtt["v1r_gateway"].satisfied is True
    assert mqtt["battery_dispatch"].satisfied is True
    assert mqtt["mqtt_host"].satisfied is False
    assert mqtt["mqtt_username"].satisfied is False
    assert mqtt["mqtt_password"].satisfied is False

    cloud = {item.key: item for item in dependencies["cloud_energy"].requirements}
    assert cloud["cloud_auth"].satisfied is False

    fallback = {
        item.key: item for item in dependencies["cloud_read_fallback"].requirements
    }
    assert fallback["cloud_auth"].satisfied is False
    assert fallback["failover"].satisfied is True

    wifi = {item.key: item for item in dependencies["wifi_v1r_fallback"].requirements}
    assert wifi["v1r_wifi"].satisfied is False

    local = {item.key: item for item in dependencies["local_first"].requirements}
    assert local["v1r_hybrid"].satisfied is True

    assert dependencies["cloud_energy_refresh"].level == "info"
    assert dependencies["cloud_energy_timeout"].level == "info"


def test_mqtt_control_bits_only_require_v1r_for_islanding_and_dispatch(v1r_gateway):
    result, _, _ = _validate(
        [v1r_gateway.model_dump(exclude_none=True)],
        {"mqtt_controls": 1},
    )
    mqtt = next(item for item in result.dependencies if item.setting == "mqtt_controls")
    keys = {item.key for item in mqtt.requirements}
    assert "v1r_gateway" not in keys
    assert "battery_dispatch" not in keys
    assert {"control_secret", "mqtt_host", "mqtt_username", "mqtt_password"} <= keys


def test_cloud_auth_dependency_targets_the_missing_credential():
    gateway = {
        "id": "home",
        "mode": "tedapi",
        "host": "192.168.91.1",
        "gw_pwd": "secret",
    }
    result, _, _ = _validate([gateway], {"cloud_energy": True})
    cloud = next(item for item in result.dependencies if item.setting == "cloud_energy")
    assert {item.key: item for item in cloud.requirements}["cloud_auth"].field == (
        "email"
    )

    result, _, _ = _validate(
        [{**gateway, "email": "owner@example.com"}], {"cloud_energy": True}
    )
    cloud = next(item for item in result.dependencies if item.setting == "cloud_energy")
    assert {item.key: item for item in cloud.requirements}["cloud_auth"].field == (
        "authpath"
    )


def test_wifi_fallback_dependency_targets_the_missing_part(v1r_gateway):
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
            }
        ],
        {"wifi_v1r_fallback": True},
    )
    wifi = next(
        item for item in result.dependencies if item.setting == "wifi_v1r_fallback"
    )
    assert {item.key: item for item in wifi.requirements}["v1r_wifi"].field == (
        "rsa_key_path"
    )

    result, _, _ = _validate(
        [v1r_gateway.model_dump(exclude_none=True)], {"wifi_v1r_fallback": True}
    )
    wifi = next(
        item for item in result.dependencies if item.setting == "wifi_v1r_fallback"
    )
    assert {item.key: item for item in wifi.requirements}["v1r_wifi"].field == (
        "wifi_host"
    )


def test_cloud_and_wifi_warnings_name_the_enabled_setting():
    gateway = {
        "id": "home",
        "mode": "tedapi",
        "host": "192.168.91.1",
        "gw_pwd": "secret",
    }

    result, _, _ = _validate([gateway], {"cloud_read_fallback": True})
    warning = next(item for item in result.warnings if item.field == "options.cloud")
    assert warning.message == (
        "Cloud read fallback requires Cloud/FleetAPI auth or a local gateway "
        "with a Tesla email and auth path."
    )

    result, _, _ = _validate(
        [gateway],
        {"cloud_read_fallback": True, "cloud_energy": True},
    )
    warning = next(
        item for item in result.warnings if item.field == "options.cloud_energy"
    )
    assert warning.message == (
        "Cloud read fallback and Cloud lifetime energy require Cloud/FleetAPI "
        "auth or a local gateway with a Tesla email and auth path."
    )

    result, _, _ = _validate([gateway], {"wifi_v1r_fallback": True})
    warning = next(
        item for item in result.warnings if item.field == "options.wifi_v1r_fallback"
    )
    assert warning.message == (
        "WiFi v1r fallback requires a v1r gateway with a WiFi host."
    )


def test_setting_dependencies_accept_cloud_auth(tmp_path):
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
    cloud = next(item for item in result.dependencies if item.setting == "cloud_energy")
    assert {item.key: item for item in cloud.requirements}["cloud_auth"].satisfied


def test_setting_dependencies_target_the_matching_gateway(tmp_path):
    key = tmp_path / "key.pem"
    key.write_text("fake-key", encoding="utf-8")
    result, _, _ = _validate(
        [
            {
                "id": "cloud",
                "mode": "cloud",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            },
            {
                "id": "local",
                "mode": "tedapi_v1r",
                "host": "192.168.91.1",
                "gw_pwd": "gateway-secret",
                "rsa_key_path": str(key),
                "wifi_host": "192.168.91.2",
            },
        ],
        {
            "battery_dispatch": True,
            "mqtt_controls": 16,
            "cloud_energy": True,
            "wifi_v1r_fallback": True,
            "local_first": True,
        },
    )
    dependencies = {item.setting: item for item in result.dependencies}

    def requirement(setting, key):
        return next(
            item for item in dependencies[setting].requirements if item.key == key
        )

    cloud_energy = next(
        item
        for item in result.dependencies
        if item.setting == "cloud_energy" and item.label == "Cloud lifetime energy"
    )
    assert requirement("battery_dispatch", "v1r_gateway").gateway_id == "local"
    assert requirement("mqtt_controls", "v1r_gateway").gateway_id == "local"
    assert {item.key: item for item in cloud_energy.requirements}[
        "cloud_auth"
    ].gateway_id == "cloud"
    assert requirement("wifi_v1r_fallback", "v1r_wifi").gateway_id == "local"
    assert requirement("local_first", "v1r_hybrid").gateway_id == "local"


def test_setting_dependencies_without_gateways_have_no_gateway_target():
    result, _, _ = _validate([], {"battery_dispatch": True})
    battery = next(
        item for item in result.dependencies if item.setting == "battery_dispatch"
    )
    v1r = next(item for item in battery.requirements if item.key == "v1r_gateway")
    assert v1r.gateway_id is None


@pytest.mark.parametrize(
    "mask,expected,unexpected",
    [
        (16, "Islanding also needs a v1r gateway.", "Battery dispatch"),
        (32, "Battery dispatch also needs a v1r gateway.", "Islanding"),
        (
            48,
            "Islanding and battery dispatch also need a v1r gateway.",
            None,
        ),
    ],
)
def test_mqtt_dependency_message_matches_enabled_bits(
    v1r_gateway, mask, expected, unexpected
):
    result, _, _ = _validate(
        [v1r_gateway.model_dump(exclude_none=True)],
        {"mqtt_controls": mask},
    )
    mqtt = next(item for item in result.dependencies if item.setting == "mqtt_controls")
    assert expected in mqtt.message
    if unexpected:
        assert unexpected not in mqtt.message


def test_site_id_hint_is_optional_and_uses_auth_files(tmp_path):
    gateway = {
        "id": "cloud",
        "mode": "cloud",
        "email": "owner@example.com",
        "authpath": str(tmp_path),
    }
    result, _, _ = _validate([gateway], {"cloud_energy": True})
    site = next(item for item in result.dependencies if item.label == "Site ID")
    requirement = site.requirements[0]
    assert requirement.optional is True
    assert requirement.satisfied is False

    (tmp_path / ".pypowerwall.site").write_text("12345", encoding="utf-8")
    result, _, _ = _validate([gateway], {"cloud_energy": True})
    assert not any(item.label == "Site ID" for item in result.dependencies)


def test_site_id_hint_accepts_the_global_siteid(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "siteid", "12345", raising=False)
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
    assert not any(item.label == "Site ID" for item in result.dependencies)


def test_site_id_hint_uses_the_global_auth_path(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "pw_authpath", str(tmp_path), raising=False)
    (tmp_path / ".pypowerwall.site").write_text("12345", encoding="utf-8")
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "secret",
                "email": "owner@example.com",
            }
        ],
        {"cloud_energy": True},
    )
    assert not any(item.label == "Site ID" for item in result.dependencies)


def test_site_id_hint_uses_the_fleetapi_site(tmp_path):
    (tmp_path / ".pypowerwall.fleetapi").write_text(
        json.dumps({"site_id": 67890}), encoding="utf-8"
    )
    result, _, _ = _validate(
        [
            {
                "id": "cloud",
                "mode": "fleetapi",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            }
        ],
        {"cloud_energy": True},
    )
    assert not any(item.label == "Site ID" for item in result.dependencies)


def test_setting_dependencies_use_environment_defaults(monkeypatch, tmp_path):
    key = tmp_path / "key.pem"
    key.write_text("fake-key", encoding="utf-8")
    monkeypatch.setattr(settings, "control_secret", "env-token", raising=False)
    monkeypatch.setattr(settings, "pw_rsa_key_path", str(key), raising=False)
    monkeypatch.setattr(settings, "pw_wifi_host", "192.168.91.2", raising=False)
    monkeypatch.setattr(settings, "mqtt_host", "broker.local", raising=False)
    monkeypatch.setattr(settings, "mqtt_username", "mqtt-user", raising=False)
    monkeypatch.setattr(settings, "mqtt_password", "mqtt-pass", raising=False)
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi_v1r",
                "host": "192.168.91.1",
                "gw_pwd": "gateway-secret",
            }
        ],
        {
            "battery_dispatch": True,
            "mqtt_controls": 1,
            "wifi_v1r_fallback": True,
        },
    )
    dependencies = {item.setting: item for item in result.dependencies}

    battery = {item.key: item for item in dependencies["battery_dispatch"].requirements}
    assert battery["control_secret"].satisfied is True
    assert battery["v1r_gateway"].satisfied is True

    mqtt = {item.key: item for item in dependencies["mqtt_controls"].requirements}
    assert mqtt["control_secret"].satisfied is True
    assert mqtt["mqtt_host"].satisfied is True
    assert mqtt["mqtt_username"].satisfied is True
    assert mqtt["mqtt_password"].satisfied is True

    wifi = {item.key: item for item in dependencies["wifi_v1r_fallback"].requirements}
    assert wifi["v1r_wifi"].satisfied is True


def test_setting_dependencies_use_environment_cloud_auth(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "pw_email", "owner@example.com", raising=False)
    monkeypatch.setattr(settings, "pw_authpath", str(tmp_path), raising=False)
    result, _, _ = _validate(
        [
            {
                "id": "home",
                "mode": "tedapi",
                "host": "192.168.91.1",
                "gw_pwd": "gateway-secret",
            }
        ],
        {"cloud_energy": True},
    )
    cloud = next(item for item in result.dependencies if item.setting == "cloud_energy")
    assert {item.key: item for item in cloud.requirements}["cloud_auth"].satisfied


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


def test_network_status_resolves_secrets_from_the_config_document(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Verify read-only actions resolve secrets from the matching gateway."""
    key = tmp_path / "key.pem"
    key.write_text("fake-key", encoding="utf-8")
    existing = {
        "gateways": [
            {
                "id": "home",
                "host": "192.168.91.1",
                "gw_pwd": "gateway-secret",
                "rsa_key_path": str(key),
                "wifi_host": "192.168.91.2",
                "email": "owner@example.com",
                "authpath": str(tmp_path),
            }
        ]
    }
    monkeypatch.setattr(setup_core, "load_existing_config", lambda: existing)
    fake = _FakePowerwall(status={"wifi": {"enabled": True}})
    captured = {}

    def factory(**kwargs):
        captured.update(kwargs)
        return fake

    monkeypatch.setattr(pypowerwall, "Powerwall", factory)
    item = SetupGatewayInput(
        id="home",
        mode="hybrid",
        host="192.168.91.1",
        email="owner@example.com",
        authpath=str(tmp_path),
        rsa_key_path=str(key),
        wifi_host="192.168.91.2",
    )

    result = setup_core.gateway_network_status(item)

    assert result.available is True
    assert captured["gw_pwd"] == "gateway-secret"


def test_network_status_unavailable_is_not_an_error(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(status=None)
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    result = setup_core.gateway_network_status(v1r_gateway)

    assert result.available is False
    assert "did not return network status" in result.message


def test_network_status_closes_the_setup_session(monkeypatch, v1r_gateway):
    fake = _FakePowerwall(status={"wifi": {"enabled": True}})
    fake.tedapi = _ClosableTedapi(fake.calls)
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)

    setup_core.gateway_network_status(v1r_gateway)

    assert ("close",) in fake.calls


def test_network_status_does_not_reconnect_after_constructor(
    monkeypatch, v1r_gateway
):
    created = []

    class AutoConnectPowerwall:
        def __init__(self, **kwargs):
            self.client = object()
            self.tedapi = self
            self.connect_calls = 0
            self.close_calls = 0
            self.connect()
            created.append(self)

        def connect(self):
            self.connect_calls += 1
            return True

        def network_status(self, details=False, force=False):
            return {"wifi": {"enabled": True}}

        def close_session(self):
            self.close_calls += 1

    monkeypatch.setattr(pypowerwall, "Powerwall", AutoConnectPowerwall)

    result = setup_core.gateway_network_status(v1r_gateway)

    assert result.available is True
    assert len(created) == 1
    assert created[0].connect_calls == 1
    assert created[0].close_calls == 1


def test_open_gateway_powerwall_does_not_retry_failed_constructor(
    monkeypatch, v1r_gateway
):
    created = []

    class FailedConstructorPowerwall:
        def __init__(self, **kwargs):
            self.client = None
            self.connect_calls = 0
            self.connect()
            created.append(self)

        def connect(self):
            self.connect_calls += 1
            return False

    monkeypatch.setattr(pypowerwall, "Powerwall", FailedConstructorPowerwall)

    with pytest.raises(ValueError, match="Unable to connect"):
        setup_core.gateway_network_status(v1r_gateway)
    assert created[0].connect_calls == 1


def test_open_gateway_powerwall_rejects_unauthenticated_client(
    monkeypatch, v1r_gateway
):
    created = []

    class UnauthenticatedPowerwall:
        def __init__(self, **kwargs):
            self.client = object()
            self.connect_calls = 0
            self.probe_calls = 0
            created.append(self)

        def connect(self):
            self.connect_calls += 1
            return True

        def is_connected(self):
            self.probe_calls += 1
            return False

    monkeypatch.setattr(pypowerwall, "Powerwall", UnauthenticatedPowerwall)

    with pytest.raises(ValueError, match="Unable to connect"):
        setup_core.gateway_network_status(v1r_gateway)
    assert created[0].connect_calls == 0
    assert created[0].probe_calls == 1


def test_connection_test_closes_the_setup_session(monkeypatch):
    fake = _FakePowerwall()
    fake.tedapi = _ClosableTedapi(fake.calls)
    fake.is_connected = lambda: True
    fake.poll = lambda *args, **kwargs: {"site": {}}
    fake.version = lambda: "26.42.2"
    fake.site_name = lambda: "Home"
    monkeypatch.setattr(pypowerwall, "Powerwall", lambda **kwargs: fake)
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *args, **kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        ],
    )

    class _Connection:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    monkeypatch.setattr(
        socket, "create_connection", lambda *args, **kwargs: _Connection()
    )

    result = setup_core.test_gateway_connection(
        SetupGatewayInput(
            id="home",
            mode="tedapi",
            host="127.0.0.1",
            gw_pwd="secret",
        ),
        {},
    )

    assert result.ok is True
    assert ("close",) in fake.calls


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
