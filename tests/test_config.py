"""Tests for configuration."""
import pytest

from app.config import Settings, GatewayConfig


def test_settings_defaults():
    """Test default settings values."""
    settings = Settings()
    assert settings.server_host == "0.0.0.0"
    assert settings.server_port == 8675  # Matches pypowerwall proxy default


def test_settings_from_env(monkeypatch):
    """Test loading settings from environment variables."""
    # Use PW_* aliases which are the primary env var names
    monkeypatch.setenv("PW_BIND_ADDRESS", "127.0.0.1")
    monkeypatch.setenv("PW_PORT", "9000")
    
    # Create new Settings instance to pick up env vars
    settings = Settings()
    assert settings.server_host == "127.0.0.1"
    assert settings.server_port == 9000


def test_local_first_yes_no(monkeypatch):
    """PW_LOCAL_FIRST follows the PW_* yes/no convention (issue #149)."""
    monkeypatch.setenv("PW_LOCAL_FIRST", "yes")
    assert Settings().local_first is True
    monkeypatch.setenv("PW_LOCAL_FIRST", "no")
    assert Settings().local_first is False


def test_wifi_v1r_fallback_yes_no(monkeypatch):
    """PW_WIFI_V1R_FALLBACK follows the PW_* yes/no convention."""
    monkeypatch.setenv("PW_WIFI_V1R_FALLBACK", "yes")
    assert Settings().wifi_v1r_fallback is True
    monkeypatch.setenv("PW_WIFI_V1R_FALLBACK", "no")
    assert Settings().wifi_v1r_fallback is False


def test_gateway_config_validation():
    """Test gateway config validation."""
    config = GatewayConfig(
        id="test",
        name="Test Gateway",
        host="192.168.1.100",
        gw_pwd="password"
    )
    
    assert config.id == "test"
    assert config.name == "Test Gateway"
    assert config.host == "192.168.1.100"
    assert config.gw_pwd == "password"


def test_gateway_config_cloud_mode():
    """Test gateway config for cloud mode."""
    config = GatewayConfig(
        id="cloud-test",
        name="Cloud Gateway",
        email="test@example.com",
        authpath="/path/to/auth",
        cloud_mode=True
    )
    
    assert config.cloud_mode is True
    assert config.email == "test@example.com"
    assert config.authpath == "/path/to/auth"


def test_settings_rsa_key_path(monkeypatch):
    """Test that PW_RSA_KEY_PATH is loaded from environment."""
    monkeypatch.setenv("PW_RSA_KEY_PATH", "/keys/tedapi_rsa_private.pem")
    settings = Settings()
    assert settings.pw_rsa_key_path == "/keys/tedapi_rsa_private.pem"


def test_gateway_config_rsa_key_path():
    """Test GatewayConfig accepts rsa_key_path for TEDAPI v1r mode."""
    config = GatewayConfig(
        id="v1r-test",
        name="TEDAPI v1r Gateway",
        host="192.168.91.1",
        rsa_key_path="/keys/tedapi_rsa_private.pem",
    )
    assert config.rsa_key_path == "/keys/tedapi_rsa_private.pem"
    assert config.gw_pwd is None


def test_rate_limit_defaults():
    """Rate limiting is disabled by default with dashboard-friendly limits."""
    settings = Settings()
    assert settings.rate_limit_enabled is False
    assert settings.rate_limit_max_requests == 1000
    assert settings.rate_limit_window_seconds == 60
    assert settings.rate_limit_max_buckets == 10000


def test_rate_limit_from_env(monkeypatch):
    """Test loading rate limit settings from PW_RATE_LIMIT_* environment variables."""
    monkeypatch.setenv("PW_RATE_LIMIT_ENABLED", "true")
    monkeypatch.setenv("PW_RATE_LIMIT_MAX_REQUESTS", "500")
    monkeypatch.setenv("PW_RATE_LIMIT_WINDOW_SECONDS", "30")
    monkeypatch.setenv("PW_RATE_LIMIT_MAX_BUCKETS", "5000")

    settings = Settings()
    assert settings.rate_limit_enabled is True
    assert settings.rate_limit_max_requests == 500
    assert settings.rate_limit_window_seconds == 30
    assert settings.rate_limit_max_buckets == 5000


def test_cloud_energy_defaults():
    settings = Settings()
    assert settings.cloud_energy is False
    assert settings.cloud_energy_refresh == 3600
    assert settings.cloud_energy_timeout == 15
    assert settings.timeout == 10


def test_cloud_energy_from_env(monkeypatch):
    monkeypatch.setenv("PW_CLOUD_ENERGY", "yes")
    monkeypatch.setenv("PW_CLOUD_ENERGY_REFRESH", "3600")
    monkeypatch.setenv("PW_CLOUD_ENERGY_TIMEOUT", "45")

    settings = Settings()
    assert settings.cloud_energy is True
    assert settings.cloud_energy_refresh == 3600
    assert settings.cloud_energy_timeout == 45


def test_cloud_energy_refresh_is_clamped(monkeypatch, caplog):
    monkeypatch.setenv("PW_CLOUD_ENERGY_REFRESH", "60")

    settings = Settings()

    assert settings.cloud_energy_refresh == 900
    assert "below the 900s minimum" in caplog.text


@pytest.mark.parametrize("value", ["0", "-1"])
def test_cloud_energy_timeout_is_clamped(monkeypatch, caplog, value):
    monkeypatch.setenv("PW_CLOUD_ENERGY_TIMEOUT", value)

    settings = Settings()

    assert settings.cloud_energy_timeout == 1
    assert "below the 1s minimum" in caplog.text
