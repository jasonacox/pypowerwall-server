"""Pydantic validator edge cases for setup request models."""

import pytest

from app.models.setup import (
    SetupCloudAuthCompleteRequest,
    SetupCloudSiteRequest,
    SetupFleetSiteRequest,
    SetupGatewayInput,
    SetupKeyRequest,
    SetupV1rRegisterRequest,
    SetupV1rStatusRequest,
)


def _gateway(**overrides):
    values = {
        "id": "home",
        "mode": "tedapi",
        "host": "192.168.91.1",
        "gw_pwd": "secret",
    }
    values.update(overrides)
    return SetupGatewayInput(**values)


def test_gateway_id_is_trimmed_and_required():
    assert _gateway(id="  home-1_2  ").id == "home-1_2"
    assert _gateway(id="Existing Gateway").id == "Existing Gateway"
    with pytest.raises(ValueError, match="required"):
        _gateway(id="   ")


def test_hybrid_fleetapi_mode_is_accepted():
    assert _gateway(mode="hybrid_fleetapi").mode == "hybrid_fleetapi"


def test_gateway_siteid_is_optional_and_numeric():
    assert _gateway(siteid=" 12345 ").siteid == "12345"
    assert _gateway(siteid=None).siteid is None
    with pytest.raises(ValueError, match="numeric"):
        _gateway(siteid="not-a-site")


def test_gateway_type_is_normalized_and_validated():
    assert _gateway(type=" Inverter ").type == "inverter"
    assert _gateway(type="POWERWALL").type == "powerwall"
    with pytest.raises(ValueError, match="powerwall.*inverter"):
        _gateway(type="meter")


def test_site_id_fields_are_numeric_and_trimmed():
    assert SetupV1rRegisterRequest(siteid=" 123 ").siteid == "123"
    assert SetupV1rStatusRequest(siteid="123").siteid == "123"
    assert (
        SetupV1rRegisterRequest(siteid="123", rsa_key_path="/keys/k.pem").rsa_key_path
        == "/keys/k.pem"
    )
    assert (
        SetupV1rStatusRequest(siteid="123", rsa_key_path="/keys/k.pem").rsa_key_path
        == "/keys/k.pem"
    )
    assert SetupV1rStatusRequest(siteid="123", method="auto").method == "auto"
    assert SetupKeyRequest(rsa_key_path="/keys/k.pem").rsa_key_path == "/keys/k.pem"
    assert SetupFleetSiteRequest(siteid="123").siteid == "123"
    assert (
        SetupCloudSiteRequest(
            email="owner@example.com", authpath="/auth", siteid="123"
        ).siteid
        == "123"
    )
    assert (
        SetupCloudAuthCompleteRequest(
            callback_url="https://x/?code=a&state=b",
            siteid="123",
            authpath="/auth",
            email="owner@example.com",
        ).siteid
        == "123"
    )
    complete = SetupCloudAuthCompleteRequest(
        callback_url="https://x/?code=a&state=b",
        authpath="/auth",
        email="owner@example.com",
    )
    assert complete.authpath == "/auth"
    assert complete.email == "owner@example.com"

    for model, kwargs in (
        (SetupV1rRegisterRequest, {"siteid": "not-a-site"}),
        (SetupV1rStatusRequest, {"siteid": "not-a-site"}),
        (SetupFleetSiteRequest, {"siteid": "not-a-site"}),
        (
            SetupCloudSiteRequest,
            {"email": "owner@example.com", "authpath": "/auth", "siteid": "x"},
        ),
        (
            SetupCloudAuthCompleteRequest,
            {"callback_url": "https://x/?code=a&state=b", "siteid": "x"},
        ),
    ):
        with pytest.raises(ValueError, match="numeric"):
            model(**kwargs)

    for model, kwargs in (
        (SetupV1rStatusRequest, {"siteid": ""}),
        (SetupFleetSiteRequest, {"siteid": "   "}),
        (
            SetupCloudSiteRequest,
            {"email": "owner@example.com", "authpath": "/auth", "siteid": ""},
        ),
    ):
        with pytest.raises(ValueError, match="required and must be numeric"):
            model(**kwargs)


def test_gateway_email_normalization_and_validation():
    assert _gateway(email=None).email is None
    assert _gateway(email="   ").email is None
    assert _gateway(email=" owner@example.com ").email == "owner@example.com"
    with pytest.raises(ValueError, match="valid Tesla email"):
        _gateway(email="not-an-email")
    with pytest.raises(ValueError, match="valid Tesla email"):
        _gateway(email="owner@example.com with-space")
    with pytest.raises(ValueError, match="valid Tesla email"):
        _gateway(email="owner@example")
