"""
Configuration Management for PyPowerwall Server

This module handles all server configuration through environment variables and provides
100% backward compatibility with the original pypowerwall proxy server settings.

The full reference for every setting is API.md (tests/test_api_md.py checks
that each Settings field is documented there).

Configuration Methods:

    1. Multi-Gateway Configuration (recommended for multiple Powerwalls):
        export PW_GATEWAYS='[
          {
            "id": "home",
            "name": "Home Powerwall",
            "host": "192.168.91.1",
            "gw_pwd": "gateway_wifi_password",
            "timezone": "America/Los_Angeles"
          },
          {
            "id": "cabin",
            "name": "Cabin Powerwall",
            "host": "192.168.92.1",
            "gw_pwd": "different_password",
            "timezone": "America/Denver"
          }
        ]'

    2. Single Gateway Configuration (legacy compatibility):
        export PW_HOST=192.168.91.1
        export PW_GW_PWD=gateway_wifi_password
        export PW_TIMEZONE=America/Los_Angeles

Environment Variables (Proxy Compatible):

    Core Connection Settings:
        PW_HOST              - Powerwall IP address (default: none, e.g., 192.168.91.1)
        PW_GW_PWD            - Gateway WiFi password for TEDAPI (default: none)
        PW_PASSWORD          - Customer password for local API access - PW2 local
                               mode or PW3 Basic LAN mode, typically the last 5
                               characters of the gateway password (default: none)
        PW_EMAIL             - Tesla account email for cloud mode (default: none)
        PW_TIMEZONE          - Local timezone (default: "America/Los_Angeles")
        PW_AUTH_PATH         - Path to auth token files (default: none)

    Server Settings:
        PW_BIND_ADDRESS      - Server bind address (default: "0.0.0.0")
        PW_PORT              - Server port (default: 8675)
        PW_DEBUG             - Enable debug logging "yes"/"no" (default: "no")
        PW_HTTPS             - "yes" also serves HTTPS on PW_HTTPS_PORT; HTTP on
                               PW_PORT is unchanged (default: "no")
        PW_HTTPS_PORT        - HTTPS port when PW_HTTPS=yes (default: 8775)
        PW_HTTPS_CERT        - Path to a PEM certificate file for HTTPS (default: a
                               self-signed one generated once in the data dir)
        PW_HTTPS_KEY         - Path to the PEM private key file for PW_HTTPS_CERT (unencrypted)

    Performance Settings:
        PW_CACHE_EXPIRE      - Polling frequency in seconds (default: 5)
        PW_BROWSER_CACHE     - Browser cache time in seconds (default: 0)
        PW_TIMEOUT           - Pypowerwall timeout in seconds (default: 10)
        PW_POOL_MAXSIZE      - Connection pool size (default: 15)

    Network Robustness:
        PW_SUPPRESS_NETWORK_ERRORS  - Suppress error logs (default: "no")
        PW_NETWORK_ERROR_RATE_LIMIT - Errors per minute limit (default: 5)
        PW_FAIL_FAST                - Return immediately on degraded connection (default: "no")
        PW_GRACEFUL_DEGRADATION     - Use cached data when unavailable (default: "yes")
        PW_HEALTH_CHECK             - Enable health monitoring (default: "yes")
        PW_CACHE_TTL                - Max cached data age in seconds (default: 30)
        PW_TEDAPI_RECOVERY          - Auto-recover TEDAPI SolarOnly fallback (default: "yes")
        PW_TEDAPI_PROBE_INTERVAL    - Seconds between TEDAPI health probes (default: 30)

    Rate Limiting (disabled by default; see README "Rate Limiting" section):
        PW_RATE_LIMIT_ENABLED         - Enable per-IP request rate limiting (default: "no")
        PW_RATE_LIMIT_MAX_REQUESTS    - Requests per window per client IP (default: 1000)
        PW_RATE_LIMIT_WINDOW_SECONDS  - Rate limit window in seconds (default: 60)
        PW_RATE_LIMIT_MAX_BUCKETS     - Max tracked client IPs before pruning (default: 10000)

    UI and Advanced:
        PW_STYLE             - UI style: clear/black/white/grafana/grafana-dark/
                               solar/dakboard (default: "clear")
        PW_AUTH_MODE         - Auth mode: cookie/token (default: "cookie")
        PW_CACHE_FILE        - Cache file path (default: auto - uses PW_AUTH_PATH/.powerwall or /tmp/.powerwall)
        PW_SITEID            - Tesla site ID for multi-site accounts (default: none)
        PW_CONTROL_SECRET    - Enable control commands (default: none/disabled)
        PW_ISLANDING_COOLDOWN - Seconds between islanding commands per gateway
                               (default: 30; 0 disables)
        PW_BATTERY_DISPATCH  - Enable battery dispatch "yes"/"no" (default: "no");
                               use at your own risk (could void your warranty)
        PW_LOCAL_FIRST       - Prefer local v1r writes "yes"/"no" (default: "no")
        PW_WIFI_V1R_FALLBACK
                             - Use signed WiFi-v1r for reads and writes after the
                               v1r LAN failover trips "yes"/"no" (default: "no")
        PW_CLOUD_HYBRID      - Start the hybrid cloud connection for a local gateway
                               with PW_EMAIL even without PW_CONTROL_SECRET, for its
                               read-only values "yes"/"no" (default: "no")
        PW_CLOUD_READ_FALLBACK
                             - When a local gateway's polling fails, read the same
                               dataset from the bound Cloud/FleetAPI connection
                               "yes"/"no" (default: "no")
        PW_CLOUD_ENERGY      - Overlay lifetime meter energy from Tesla Cloud
                               onto local reads "yes"/"no" (default: "no")
        PW_CLOUD_ENERGY_REFRESH
                             - Seconds between Cloud lifetime energy refreshes
                               (default: 3600, minimum: 900)
        PW_CLOUD_ENERGY_TIMEOUT
                             - Per-call timeout in seconds for the lifetime
                               history request (default: 15, minimum: 1)
        PW_NEG_SOLAR         - Allow negative solar values "yes"/"no" (default: "yes")
        PW_RSA_KEY_PATH      - Path to RSA-4096 private key PEM for TEDAPI v1r LAN access (default: none)
        PW_WIFI_HOST         - WiFi host IP for TEDAPI v1r WiFi fallback (default: none)
        PW_FAILOVER          - Transport/mode failover "yes"/"no" (default: "yes")
        PW_FLEETAPI_HTTP     - "1.1" forces HTTP/1.1 for FleetAPI requests (default: HTTP/2)
        PROXY_BASE_URL       - Base URL for reverse proxy (default: "/")
        CORS_ORIGINS         - JSON array of allowed CORS origins (default: ["*"])
        PW_CONFIG            - Gateway config file path (YAML/JSON; overrides
                               PW_GATEWAYS and the single-gateway variables)

    MQTT (MQTT_HOST enables publishing; all MQTT_* settings are in API.md)

    Time-Series Storage (Daily Energy Stats):
        PW_TIMESERIES_RETENTION       - Raw 5s sample retention, e.g. "24h" (default), "7d",
                                        "30d", "365d"; "0" = unlimited, "-1" = disable
                                        the subsystem entirely (headless proxy, no SQLite,
                                        no daily stats UI/API)
        PW_TIMESERIES_DAILY_RETENTION - Daily kWh aggregate retention (default: "0" =
                                        unlimited; one tiny row per gateway per day)
        PW_TIMESERIES_SIGNAL_RETENTION - Powerwall temperature/fan sample retention
                                        (default: "30d"; "0" = unlimited, "-1" = do
                                        not record device signals). Daily min/avg/max
                                        rollups follow PW_TIMESERIES_DAILY_RETENTION.
        PW_TIMESERIES_SIGNAL_INTERVAL - Seconds between temperature/fan samples per
                                        gateway (default: "60s"; minimum "30s")
        PW_TIMESERIES_PATH            - SQLite database path (default: /data/timeseries.db
                                        when /data exists, else data/timeseries.db).
                                        If pointed at a directory instead of a file,
                                        "timeseries.db" is appended automatically.

Connection Modes:

    TEDAPI (Local Gateway Access):
        • Fastest, most reliable
        • Requires direct connection to gateway WiFi or local network
        • Configuration: PW_HOST + PW_GW_PWD  (password-based)
        •            OR: PW_HOST + PW_GW_PWD + PW_RSA_KEY_PATH  (RSA key + v1r mode)
        • Example: 192.168.91.1 with gateway password (optionally with RSA PEM key for v1r mode)

    Cloud Mode:
        • Remote access from anywhere
        • Requires Tesla account authentication
        • Configuration: PW_EMAIL + PW_AUTH_PATH
        • Setup: Run `python3 -m pypowerwall setup` first

    FleetAPI Mode:
        • Official Tesla API
        • Requires app registration with Tesla
        • Configuration: a PW_GATEWAYS / PW_CONFIG entry with email + authpath
          + fleetapi: true

Gateway Configuration Priority:

    1. PW_GATEWAYS JSON (highest priority)
       - Supports multiple gateways with independent settings
       - Each gateway can have different connection modes

    2. Legacy environment variables (fallback)
       - Single gateway using PW_HOST, PW_GW_PWD, etc.
       - Automatically creates "default" gateway
       - 100% compatible with proxy server

Examples:

    # Single gateway (TEDAPI local access)
    PW_HOST=192.168.91.1
    PW_GW_PWD=MyGatewayPassword
    PW_CACHE_EXPIRE=10
    PW_DEBUG=yes

    # Single gateway (Cloud mode)
    PW_EMAIL=user@example.com
    PW_AUTH_PATH=/home/user/.pypowerwall
    PW_CACHE_EXPIRE=30

    # Multiple gateways (mixed modes)
    PW_GATEWAYS='[
      {"id": "home", "host": "192.168.91.1", "gw_pwd": "pass1"},
      {"id": "remote", "email": "user@example.com", "authpath": "/path", "cloud_mode": true}
    ]'
    PW_CACHE_EXPIRE=15

Architecture:

    Settings Class (Pydantic BaseSettings):
        • Automatically loads from environment variables
        • Type validation and conversion
        • Default values for all settings
        • Computed properties (e.g., control_enabled)

    GatewayConfig Class:
        • Defines single gateway configuration
        • Supports TEDAPI, Cloud, and FleetAPI modes
        • Used in both PW_GATEWAYS and legacy modes

    Initialization Flow:
        1. Settings() loads all environment variables
        2. _initialize_gateways() called automatically
        3. Try PW_GATEWAYS first (multi-gateway JSON)
        4. Fall back to legacy PW_HOST/PW_EMAIL (single gateway)
        5. Gateway list stored in settings.gateways

Adding New Settings:

    1. Add field to Settings class with Field() and alias:
        new_setting: int = Field(default=42, alias="PW_NEW_SETTING")

    2. Document in this module docstring

    3. Use in code via settings.new_setting

    4. Document it in API.md (tests/test_api_md.py enforces this)

Accessing Configuration:

    from app.config import settings

    # Access settings
    port = settings.server_port
    gateways = settings.gateways
    debug_enabled = settings.debug

    # Check features
    if settings.control_enabled:
        # Control commands available
        pass
"""

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from typing import Annotated, List, Optional, Union, get_args, get_origin
from pydantic import (
    BaseModel,
    Field,
    PrivateAttr,
    TypeAdapter,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings
from pypowerwall.cloud.pypowerwall_cloud import AUTHFILE as CLOUD_AUTH_FILE
from pypowerwall.fleetapi.fleetapi import CONFIGFILE as FLEETAPI_FILE

logger = logging.getLogger(__name__)

# Set when PW_FLEETAPI_HTTP was derived from a PW_CONFIG settings block rather
# than the process environment. The library reads the env var, but it must not
# look like a user override or leak into a later Settings() initialisation.
_FLEETAPI_HTTP_SYNTHETIC: Optional[str] = None


def fleetapi_http_env_is_synthetic() -> bool:
    """True when PW_FLEETAPI_HTTP was set from a config file, not by the user."""
    return (
        _FLEETAPI_HTTP_SYNTHETIC is not None
        and os.environ.get("PW_FLEETAPI_HTTP") == _FLEETAPI_HTTP_SYNTHETIC
    )


def _first_auth_email(path: str) -> Optional[str]:
    """First account email in a pypowerwall cloud auth file, or None."""
    try:
        with open(path, "r") as file:
            accounts = json.load(file)
        return next(iter(accounts), None) if isinstance(accounts, dict) else None
    except (OSError, ValueError):
        return None


_TRUE_WORDS = {"yes", "y", "true", "t", "on", "1"}
_FALSE_WORDS = {"no", "n", "false", "f", "off", "0"}
_INLINE_COMMENT = re.compile(r"\s+#.*$")
_WHOLE_DECIMAL = re.compile(r"[+-]?\d+\.0+")


def _scalar_kind(annotation):
    """bool or int for a bool/int (or Optional of one) annotation, else None."""
    if get_origin(annotation) is Union:
        args = [a for a in get_args(annotation) if a is not type(None)]
        annotation = args[0] if len(args) == 1 else None
    if annotation is bool:
        return bool
    if annotation is int:
        return int
    return None


# Server version
SERVER_VERSION = "0.18.2"

# MQTT control bitmask values for MQTT_CONTROLS (bits only, no names).
# Default 0 keeps MQTT monitoring-only, exactly as before controls existed.
# Islanding (physical grid contactor!) needs its own explicit opt-in bit.
MQTT_CONTROL_RESERVE = 1
MQTT_CONTROL_MODE = 2
MQTT_CONTROL_GRID_CHARGING = 4
MQTT_CONTROL_GRID_EXPORT = 8
MQTT_CONTROL_ISLANDING = 16
MQTT_CONTROL_DISPATCH = 32
MQTT_CONTROLS_ALL = 63
MQTT_CONTROL_BITS = {
    "reserve": MQTT_CONTROL_RESERVE,
    "reserve_hold": MQTT_CONTROL_RESERVE,
    "mode": MQTT_CONTROL_MODE,
    "grid_charging": MQTT_CONTROL_GRID_CHARGING,
    "grid_export": MQTT_CONTROL_GRID_EXPORT,
    "islanding": MQTT_CONTROL_ISLANDING,
    "dispatch": MQTT_CONTROL_DISPATCH,
    "dispatch_power": MQTT_CONTROL_DISPATCH,
    "dispatch_duration": MQTT_CONTROL_DISPATCH,
    "resume": MQTT_CONTROL_DISPATCH,
}
# Each bit logs once, even when it enables several commands/entities.
_MQTT_CONTROL_NAMES = {
    bit: name
    for name, bit in MQTT_CONTROL_BITS.items()
    if name not in ("reserve_hold", "dispatch_power", "dispatch_duration", "resume")
}


def default_config_path() -> str:
    """Lowest-priority gateway config path used by the setup wizard."""
    if os.path.isdir("/data"):
        return "/data/gateways.yaml"
    return os.path.join("data", "gateways.yaml")


# Settings that are represented by gateway entries, the legacy single-gateway
# fields, or the existing server block. The optional PW_CONFIG "settings"
# block must not duplicate them.
_SETTINGS_BLOCK_EXCLUDED = {
    "gateways",
    "pw_host",
    "pw_gw_pwd",
    "pw_password",
    "pw_email",
    "pw_timezone",
    "pw_rsa_key_path",
    "pw_wifi_host",
    "server_host",
    "server_port",
    "cors_origins",
}


class GatewayConfig(BaseModel):
    """Configuration for a single Powerwall gateway.

    Auth modes:
    - TEDAPI: host + gw_pwd (local gateway access via 192.168.91.1)
    - Basic LAN: host + password (PW3 wired LAN core metrics, no RSA key needed)
    - Cloud: email + authpath (uses .pypowerwall.auth and .pypowerwall.site files)

    NOTE: Deliberately a plain BaseModel, not BaseSettings — it is only ever
    constructed from explicit kwargs / PW_GATEWAYS JSON.  As a BaseSettings
    with an empty env_prefix, generic environment variables (PORT, EMAIL,
    NAME, HOST — ubiquitous on container platforms) silently populated any
    field not passed explicitly.
    """

    id: str
    name: Optional[str] = None  # Defaults to id when omitted
    host: Optional[str] = None
    port: Optional[int] = Field(
        default=None, ge=1, le=65535
    )  # Non-standard HTTPS port (e.g. 8443 via travel router)
    gw_pwd: Optional[str] = None  # Gateway Wi-Fi password for TEDAPI mode
    password: Optional[str] = (
        None  # Customer password for local API (PW3 Basic LAN / PW2 local)
    )
    rsa_key_path: Optional[str] = (
        None  # Path to RSA-4096 private key PEM for v1r LAN TEDAPI access
    )
    wifi_host: Optional[str] = None  # WiFi host IP for TEDAPI v1r WiFi fallback
    email: Optional[str] = None
    authpath: Optional[str] = (
        None  # Path to .pypowerwall.auth and .pypowerwall.site files
    )
    timezone: str = "America/Los_Angeles"
    cloud_mode: bool = False
    fleetapi: bool = False
    type: str = "powerwall"  # "powerwall" | "inverter" (solar-only, no batteries)

    @model_validator(mode="after")
    def _default_name_to_id(self):
        if not self.name:
            self.name = self.id
        return self


class Settings(BaseSettings):
    """Application settings - Compatible with pypowerwall proxy environment variables."""

    # Server configuration (maps to proxy settings)
    server_host: str = Field(default="0.0.0.0", alias="PW_BIND_ADDRESS")
    server_port: int = Field(default=8675, alias="PW_PORT")
    debug: bool = Field(default=False, alias="PW_DEBUG")

    # Powerwall connection settings
    pw_host: Optional[str] = Field(default=None, alias="PW_HOST")
    pw_gw_pwd: Optional[str] = Field(default=None, alias="PW_GW_PWD")
    pw_password: Optional[str] = Field(
        default=None, alias="PW_PASSWORD"
    )  # Legacy PW2 local access
    pw_email: Optional[str] = Field(default=None, alias="PW_EMAIL")
    pw_timezone: str = Field(default="America/Los_Angeles", alias="PW_TIMEZONE")

    # Proxy settings
    cache_expire: int = Field(
        default=5, alias="PW_CACHE_EXPIRE"
    )  # Polling frequency in seconds
    browser_cache: int = Field(
        default=0, alias="PW_BROWSER_CACHE"
    )  # Browser cache time in seconds
    timeout: int = Field(
        default=10, alias="PW_TIMEOUT"
    )  # Pypowerwall timeout in seconds
    pool_maxsize: int = Field(
        default=15, alias="PW_POOL_MAXSIZE"
    )  # Connection pool size
    https_mode: bool = Field(default=False, alias="PW_HTTPS")
    https_port: int = Field(default=8775, alias="PW_HTTPS_PORT")
    https_cert: Optional[str] = Field(
        default=None, alias="PW_HTTPS_CERT"
    )  # Path to a PEM certificate file
    https_key: Optional[str] = Field(
        default=None, alias="PW_HTTPS_KEY"
    )  # Path to the PEM private key file (unencrypted)

    # Network robustness settings
    suppress_network_errors: bool = Field(
        default=False, alias="PW_SUPPRESS_NETWORK_ERRORS"
    )
    network_error_rate_limit: int = Field(
        default=5, alias="PW_NETWORK_ERROR_RATE_LIMIT"
    )
    fail_fast: bool = Field(default=False, alias="PW_FAIL_FAST")
    graceful_degradation: bool = Field(default=True, alias="PW_GRACEFUL_DEGRADATION")
    health_check: bool = Field(default=True, alias="PW_HEALTH_CHECK")
    cache_ttl: int = Field(default=30, alias="PW_CACHE_TTL")  # Max age for cached data

    # Rate limiting (disabled by default; see README "Rate Limiting" section)
    rate_limit_enabled: bool = Field(default=False, alias="PW_RATE_LIMIT_ENABLED")
    rate_limit_max_requests: int = Field(
        default=1000, alias="PW_RATE_LIMIT_MAX_REQUESTS"
    )  # Requests per window, per client IP
    rate_limit_window_seconds: int = Field(
        default=60, alias="PW_RATE_LIMIT_WINDOW_SECONDS"
    )
    rate_limit_max_buckets: int = Field(
        default=10000, alias="PW_RATE_LIMIT_MAX_BUCKETS"
    )  # Cap on tracked client IPs before stale/oldest buckets are pruned

    # TEDAPI SolarOnly fallback recovery
    tedapi_recovery: bool = Field(
        default=True, alias="PW_TEDAPI_RECOVERY"
    )  # Auto-recover TEDAPI connection when SolarOnly fallback is detected
    tedapi_probe_interval: int = Field(
        default=30, alias="PW_TEDAPI_PROBE_INTERVAL"
    )  # Seconds between TEDAPI health probes

    # UI and advanced settings
    style: str = Field(default="clear", alias="PW_STYLE")
    pw_authpath: Optional[str] = Field(default=None, alias="PW_AUTH_PATH")
    auth_mode: str = Field(default="cookie", alias="PW_AUTH_MODE")
    cache_file: Optional[str] = Field(default=None, alias="PW_CACHE_FILE")
    siteid: Optional[str] = Field(default=None, alias="PW_SITEID")
    control_secret: Optional[str] = Field(default=None, alias="PW_CONTROL_SECRET")
    cloud_hybrid: bool = Field(
        default=False, alias="PW_CLOUD_HYBRID"
    )  # Hybrid cloud connection without PW_CONTROL_SECRET (read-only values)
    cloud_read_fallback: bool = Field(
        default=False, alias="PW_CLOUD_READ_FALLBACK"
    )  # Use the bound cloud connection for reads after local poll failures
    cloud_energy: bool = Field(
        default=False, alias="PW_CLOUD_ENERGY"
    )  # Overlay Tesla Cloud lifetime meter energy onto local reads
    cloud_energy_refresh: int = Field(
        default=3600, alias="PW_CLOUD_ENERGY_REFRESH"
    )  # Seconds between cloud lifetime energy refreshes
    cloud_energy_timeout: int = Field(
        default=15, alias="PW_CLOUD_ENERGY_TIMEOUT"
    )  # Per-call timeout for the lifetime history request
    local_first: bool = Field(
        default=False, alias="PW_LOCAL_FIRST"
    )  # Try local v1r writes before cloud (default: no = cloud first)
    wifi_v1r_fallback: bool = Field(
        default=False, alias="PW_WIFI_V1R_FALLBACK"
    )  # Use signed WiFi v1r after the LAN failover (default: no)
    islanding_cooldown: int = Field(
        default=30, alias="PW_ISLANDING_COOLDOWN"
    )  # Server-enforced seconds between islanding commands per gateway (0 disables)
    battery_dispatch: bool = Field(
        default=False, alias="PW_BATTERY_DISPATCH"
    )  # Battery dispatch opt-in (also needs PW_CONTROL_SECRET)
    proxy_base_url: str = Field(default="/", alias="PROXY_BASE_URL")
    pw_rsa_key_path: Optional[str] = Field(
        default=None, alias="PW_RSA_KEY_PATH"
    )  # RSA-4096 private key PEM path for TEDAPI v1r LAN access
    pw_wifi_host: Optional[str] = Field(
        default=None, alias="PW_WIFI_HOST"
    )  # WiFi host IP for TEDAPI v1r WiFi fallback
    failover: bool = Field(
        default=True, alias="PW_FAILOVER"
    )  # pypowerwall failover; false pins the configured transports
    fleetapi_http: Optional[str] = Field(
        default=None, alias="PW_FLEETAPI_HTTP"
    )  # "1.1" forces HTTP/1.1 for all FleetAPI requests (HTTP/2 default)
    neg_solar: bool = Field(
        default=True, alias="PW_NEG_SOLAR"
    )  # Allow negative solar values (default: yes, as in the proxy)

    # CORS configuration
    cors_origins: List[str] = Field(default=["*"], alias="CORS_ORIGINS")

    # Time-series storage (TimeSeriesStore — daily energy stats, see app/core/timeseries.py)
    timeseries_retention: str = Field(
        default="24h", alias="PW_TIMESERIES_RETENTION"
    )  # Raw sample retention; "-1" disables the subsystem, "0" = unlimited
    timeseries_daily_retention: str = Field(
        default="0", alias="PW_TIMESERIES_DAILY_RETENTION"
    )  # Daily aggregate retention; "0" = unlimited (default)
    timeseries_signal_retention: str = Field(
        default="30d", alias="PW_TIMESERIES_SIGNAL_RETENTION"
    )  # Temperature/fan sample retention; "-1" = don't record, "0" = unlimited
    timeseries_signal_interval: str = Field(
        default="60s", alias="PW_TIMESERIES_SIGNAL_INTERVAL"
    )  # Minimum seconds between temperature/fan samples per gateway
    timeseries_path: Optional[str] = Field(
        default=None, alias="PW_TIMESERIES_PATH"
    )  # SQLite file path; resolved in __init__ (/data aware)

    # MQTT settings
    # Set MQTT_HOST to enable MQTT publishing. All other MQTT_ variables are optional.
    mqtt_host: Optional[str] = Field(default=None, alias="MQTT_HOST")
    mqtt_port: int = Field(default=1883, alias="MQTT_PORT")
    mqtt_username: Optional[str] = Field(default=None, alias="MQTT_USERNAME")
    mqtt_password: Optional[str] = Field(default=None, alias="MQTT_PASSWORD")
    mqtt_tls: bool = Field(default=False, alias="MQTT_TLS")
    mqtt_tls_ca_cert: Optional[str] = Field(default=None, alias="MQTT_TLS_CA_CERT")
    mqtt_tls_insecure: bool = Field(default=False, alias="MQTT_TLS_INSECURE")
    mqtt_topic_prefix: str = Field(default="pypowerwall", alias="MQTT_TOPIC_PREFIX")
    mqtt_retain: bool = Field(default=True, alias="MQTT_RETAIN")
    mqtt_qos: int = Field(default=1, alias="MQTT_QOS")
    mqtt_ha_discovery: bool = Field(default=True, alias="MQTT_HA_DISCOVERY")
    mqtt_ha_prefix: str = Field(default="homeassistant", alias="MQTT_HA_PREFIX")
    mqtt_client_id: str = Field(default="pypowerwall-server", alias="MQTT_CLIENT_ID")
    mqtt_keepalive: int = Field(default=60, alias="MQTT_KEEPALIVE")
    mqtt_controls: int = Field(
        default=0, alias="MQTT_CONTROLS"
    )  # Bitmask opt-in for MQTT controls (0 = monitoring only; 1 reserve,
    # 2 mode, 4 grid_charging, 8 grid_export, 16 islanding, 32 dispatch;
    # 15 = value controls, 31 = value controls + islanding, 63 = all).
    # Islanding and battery dispatch each need their own explicit bit.

    @field_validator("siteid", mode="before")
    @classmethod
    def _normalize_siteid(cls, v):
        if v is None:
            return None
        text = str(v).strip()
        if text and not text.isdigit():
            raise ValueError("PW_SITEID must be numeric")
        return text or None

    @field_validator("*", mode="before")
    @classmethod
    def _lenient_bool_and_int(cls, v, info):
        """Take bool and int values the proxy took instead of failing startup.

        Surrounding spaces and an inline " # comment" are ignored (plain
        `docker run --env-file` passes comments through), an empty value
        means the default, and an unrecognized value logs a warning and uses
        the default. PW_HTTPS also takes the proxy's "http". String settings
        (passwords, hosts) are left as given; MQTT_CONTROLS has its own
        fail-closed parsing below.
        """
        if not isinstance(v, str) or info.field_name == "mqtt_controls":
            return v
        field = cls.model_fields[info.field_name]
        kind = _scalar_kind(field.annotation)
        if kind is None:
            return v
        text = _INLINE_COMMENT.sub("", v.strip())
        if text == "":
            return field.default
        if kind is bool:
            word = text.lower()
            if word in _TRUE_WORDS:
                return True
            # The proxy's PW_HTTPS=http (Secure cookies behind a TLS proxy)
            # means no HTTPS listener here: cookies follow the request scheme
            proxy_http = info.field_name == "https_mode" and word == "http"
            if word in _FALSE_WORDS or proxy_http:
                return False
        else:
            try:
                return int(text)
            except ValueError:
                # pydantic took a whole-number decimal ("8675.0"); match the
                # text exactly so "1e-400" or "6.0000000000000001" can't round
                if _WHOLE_DECIMAL.fullmatch(text):
                    return int(text.split(".")[0])
        logger.warning(
            f"Invalid {field.alias or info.field_name}={v!r}; using the default ({field.default!r})"
        )
        return field.default

    @field_validator("mqtt_controls", mode="before")
    @classmethod
    def _parse_control_bits(cls, v) -> int:
        """Fail closed: anything but an integer 0-63 means monitoring only.

        An invalid value must neither stop the server (monitoring keeps
        running) nor enable controls the user didn't spell out.
        """
        text = str(v).strip()
        if text == "":
            return 0  # unset, e.g. MQTT_CONTROLS= in a compose file
        if text.isdigit() and 0 <= int(text) <= MQTT_CONTROLS_ALL:
            return int(text)
        logger.error(
            f"Invalid MQTT_CONTROLS={text!r}: must be an integer from 0 to "
            f"{MQTT_CONTROLS_ALL}; MQTT controls stay off (monitoring only)"
        )
        return 0

    def mqtt_control_names(self) -> List[str]:
        """Names of the enabled MQTT controls, for startup logging."""
        return [
            _MQTT_CONTROL_NAMES[bit]
            for bit in sorted(_MQTT_CONTROL_NAMES)
            if self.mqtt_controls & bit
        ]

    def mqtt_control_allowed(self, control: str) -> bool:
        """True when the MQTT_CONTROLS bitmask enables this control."""
        return bool(self.mqtt_controls & MQTT_CONTROL_BITS.get(control, 0))

    @property
    def mqtt_enabled(self) -> bool:
        """MQTT publishing is enabled when MQTT_HOST is set."""
        return bool(self.mqtt_host)

    @property
    def mqtt_controls_available(self) -> bool:
        """MQTT controls are on: bits set, PW_CONTROL_SECRET set, and we
        connect with MQTT_USERNAME/MQTT_PASSWORD.

        This only checks our own credentials. It can't tell whether the
        broker rejects anonymous clients or enforces the control-topic ACL;
        the broker must do both (see MQTT.md)."""
        return bool(
            self.mqtt_host
            and self.mqtt_username
            and self.mqtt_password
            and self.mqtt_controls != 0
            and self.control_secret
        )

    # Gateway configuration
    gateways: List[GatewayConfig] = Field(default_factory=list)
    # How the single-gateway settings picked FleetAPI/Cloud from auth files
    # (logged at startup); None when PW_HOST or PW_EMAIL decided
    _mode_source: Optional[str] = PrivateAttr(default=None)
    # Read-only diagnostics for the setup wizard. These are runtime metadata,
    # not Settings fields, so they never appear in API.md/env documentation.
    _config_source: Optional[str] = PrivateAttr(default=None)
    _config_path: Optional[str] = PrivateAttr(default=None)
    _config_error: Optional[str] = PrivateAttr(default=None)
    _config_warnings: List[str] = PrivateAttr(default_factory=list)
    _config_revision: Optional[str] = PrivateAttr(default=None)
    _config_partial: bool = PrivateAttr(default=False)

    # Computed properties
    @property
    def control_enabled(self) -> bool:
        """Control features enabled if PW_CONTROL_SECRET is set."""
        return bool(self.control_secret)

    @property
    def config_source(self) -> Optional[str]:
        """Where gateways were loaded from (setup wizard diagnostics)."""
        return self._config_source

    @property
    def config_path(self) -> Optional[str]:
        """Resolved gateway config path, if one was used."""
        return self._config_path

    @property
    def config_error(self) -> Optional[str]:
        """Sanitized config load error, if any."""
        return self._config_error

    @property
    def config_warnings(self) -> List[str]:
        """Sanitized non-fatal config warnings."""
        return list(self._config_warnings)

    @property
    def config_revision(self) -> Optional[str]:
        """SHA-256 of the loaded config file (None for env-only configs)."""
        return self._config_revision

    @property
    def config_partial(self) -> bool:
        """True when a config file had at least one invalid gateway entry."""
        return self._config_partial

    model_config = {"env_prefix": "", "case_sensitive": False}

    def __init__(self, **kwargs):
        global _FLEETAPI_HTTP_SYNTHETIC
        previous_synthetic = _FLEETAPI_HTTP_SYNTHETIC
        original_env_value = os.environ.get("PW_FLEETAPI_HTTP")
        if (
            previous_synthetic is not None
            and original_env_value == previous_synthetic
        ):
            # Do not let a value we injected for the library look like a user
            # environment override on the next Settings() load.
            os.environ.pop("PW_FLEETAPI_HTTP", None)
        try:
            super().__init__(**kwargs)
            fleetapi_http_from_input = "fleetapi_http" in self.model_fields_set
            # Load gateways/settings first so a PW_CONFIG settings block can
            # influence the defaults below.
            self._initialize_gateways()
            if self.cloud_energy_refresh < 900:
                logger.warning(
                    "PW_CLOUD_ENERGY_REFRESH=%s is below the 900s minimum; using 900",
                    self.cloud_energy_refresh,
                )
                self.cloud_energy_refresh = 900
            if self.cloud_energy_timeout < 1:
                logger.warning(
                    "PW_CLOUD_ENERGY_TIMEOUT=%s is below the 1s minimum; using 1",
                    self.cloud_energy_timeout,
                )
                self.cloud_energy_timeout = 1
            # Set default cache_file based on auth path if not explicitly provided
            if self.cache_file is None:
                if self.pw_authpath:
                    # Use auth directory for cache file if it's set
                    self.cache_file = os.path.join(self.pw_authpath, ".powerwall")
                else:
                    # Fall back to /tmp if no auth path
                    self.cache_file = "/tmp/.powerwall"
            # Set default time-series database path: prefer a /data volume mount
            # (the Docker image creates /data) so daily energy history survives
            # container restarts; otherwise keep it local to the working dir.
            if self.timeseries_path is None:
                self.timeseries_path = (
                    "/data/timeseries.db"
                    if os.path.isdir("/data")
                    else "data/timeseries.db"
                )
            # pypowerwall reads PW_FLEETAPI_HTTP from the process environment,
            # uppercase only, while settings are case-insensitive: pass the
            # resolved value on, so /stats reports what the library uses.
            if self.fleetapi_http:
                os.environ["PW_FLEETAPI_HTTP"] = self.fleetapi_http
                _FLEETAPI_HTTP_SYNTHETIC = (
                    None if fleetapi_http_from_input else self.fleetapi_http
                )
            else:
                os.environ.pop("PW_FLEETAPI_HTTP", None)
                _FLEETAPI_HTTP_SYNTHETIC = None
        except Exception:
            os.environ.pop("PW_FLEETAPI_HTTP", None)
            if original_env_value is not None:
                os.environ["PW_FLEETAPI_HTTP"] = original_env_value
            _FLEETAPI_HTTP_SYNTHETIC = previous_synthetic
            raise

    def _reset_config_metadata(self) -> None:
        self.gateways = []
        self._config_source = None
        self._config_path = None
        self._config_error = None
        self._config_warnings = []
        self._config_revision = None
        self._config_partial = False

    def _coerce_setting(self, name: str, value):
        """Validate one value from the optional PW_CONFIG settings block."""
        field = type(self).model_fields[name]
        if name == "mqtt_controls":
            return self._parse_control_bits(value)
        if name == "siteid":
            if value is None:
                return None
            text = str(value).strip()
            if text and not text.isdigit():
                raise ValueError("siteid must be numeric")
            return text or None
        if (
            name == "https_mode"
            and isinstance(value, str)
            and value.strip().lower() == "http"
        ):
            return False
        kind = _scalar_kind(field.annotation)
        if kind in (bool, int) and isinstance(value, str):
            text = _INLINE_COMMENT.sub("", value.strip())
            if text == "":
                return field.default
            if kind is bool:
                word = text.lower()
                if word in _TRUE_WORDS:
                    return True
                if word in _FALSE_WORDS:
                    return False
                raise ValueError(f"invalid boolean for {name}")
            try:
                return int(text)
            except ValueError:
                if _WHOLE_DECIMAL.fullmatch(text):
                    return int(text.split(".")[0])
                raise
        annotation = field.annotation
        if field.metadata:
            annotation = Annotated[(field.annotation, *field.metadata)]
        return TypeAdapter(annotation).validate_python(value)

    def _apply_settings_block(self, doc: dict, config_path: str) -> None:
        """Apply the optional settings block, preserving env/default values.

        The block uses Settings field names (snake_case). Unknown, excluded,
        or invalid entries are reported as warnings and ignored so a damaged
        optional section cannot prevent monitoring from starting.
        """
        block = doc.get("settings")
        if block is None:
            return
        if not isinstance(block, dict):
            self._config_warnings.append(
                f"{config_path}: 'settings' must be a mapping; ignored"
            )
            return
        for key, value in block.items():
            name = str(key)
            if name not in type(self).model_fields:
                self._config_warnings.append(
                    f"{config_path}: unknown settings key {name!r}; ignored"
                )
                continue
            if name in _SETTINGS_BLOCK_EXCLUDED:
                self._config_warnings.append(
                    f"{config_path}: settings.{name} is controlled by gateways "
                    "or the server block; ignored"
                )
                continue
            if name in self.model_fields_set:
                self._config_warnings.append(
                    f"{config_path}: settings.{name} is set by the environment "
                    "or command line; ignored"
                )
                continue
            try:
                setattr(self, name, self._coerce_setting(name, value))
            except Exception:
                self._config_warnings.append(
                    f"{config_path}: invalid settings.{name}; ignored"
                )

    def _load_config_file(self, config_path: str, source: str) -> bool:
        """Load gateway (and optional server) config from a PW_CONFIG file.

        Supports the YAML format documented in the README (JSON works too —
        it is a subset of YAML).  Expected structure:

            server:            # optional
              host: 0.0.0.0
              port: 8675
              cors_origins: [...]
            gateways:
              - id: home
                host: 192.168.91.1
                gw_pwd: ...

        `config_path` is the explicit PW_CONFIG path or the lowest-priority
        default file. A broken file never falls through to a different
        source; the caller decides whether the source is usable.
        """
        self._config_source = source
        self._config_path = os.path.abspath(config_path)
        self._config_error = None
        self._config_warnings = []
        self._config_revision = None
        self._config_partial = False
        self.gateways = []

        try:
            raw = Path(config_path).read_bytes()
            self._config_revision = hashlib.sha256(raw).hexdigest()
            import yaml

            doc = yaml.safe_load(raw)
        except FileNotFoundError:
            # A missing file is the normal first-run state for a new
            # PW_CONFIG path; the setup wizard will create it on save.
            logger.info(
                f"Config file {config_path} does not exist yet - "
                "no gateways configured"
            )
            return True
        except Exception as e:
            self._config_error = f"Unable to read config file ({type(e).__name__})"
            logger.error(
                f"Failed to read config file {config_path} "
                f"({type(e).__name__}) - no gateways configured"
            )
            return True

        if not isinstance(doc, dict):
            self._config_error = "Config file must contain a mapping"
            logger.error(
                f"Config file {config_path} must contain a mapping with a "
                "'gateways' list - no gateways configured"
            )
            return True

        server = doc.get("server")
        if isinstance(server, dict):
            # Parse defensively: a malformed value (e.g. port: "eight")
            # should log an error and keep the default, not crash startup.
            if "host" in server:
                self.server_host = str(server["host"])
            if "port" in server:
                try:
                    port = int(server["port"])
                    if not 1 <= port <= 65535:
                        raise ValueError(f"port out of range: {port}")
                    self.server_port = port
                except (TypeError, ValueError) as e:
                    self._config_warnings.append(
                        f"Invalid server.port ({e}); keeping {self.server_port}"
                    )
                    logger.error(
                        f"Invalid server.port in {config_path} ({e}) - "
                        f"keeping {self.server_port}"
                    )
            if isinstance(server.get("cors_origins"), list):
                self.cors_origins = [str(o) for o in server["cors_origins"]]

        self._apply_settings_block(doc, config_path)

        entries = doc.get("gateways")
        if not isinstance(entries, list):
            self._config_error = "Config file has no 'gateways' list"
            logger.error(
                f"Config file {config_path} has no 'gateways' list - "
                "no gateways configured"
            )
            return True

        if not entries:
            # An explicitly empty list is the wizard's decommissioned state.
            logger.info(
                f"Config file {config_path} has no gateway entries - "
                "monitoring is disabled"
            )
            return True

        for idx, gw in enumerate(entries):
            try:
                self.gateways.append(GatewayConfig(**gw))
            except Exception as e:
                self._config_partial = True
                self._config_warnings.append(
                    f"Invalid gateway entry {idx}; skipped ({type(e).__name__})"
                )
                logger.error(
                    f"Skipping invalid gateway entry {idx} in {config_path} "
                    f"(id={gw.get('id', '?') if isinstance(gw, dict) else '?'}): "
                    f"{type(e).__name__}"
                )
        if not self.gateways:
            self._config_error = "Config file contained no valid gateway entries"
            logger.error(
                f"Config file {config_path} contained no valid gateway entries"
            )
        return True

    def _initialize_gateways(self):
        """Initialize gateways from file, JSON env, legacy env, or default file."""
        self._reset_config_metadata()

        # Config file (--config / PW_CONFIG) takes precedence. A missing or
        # broken file intentionally does not fall through to another source.
        config_path = os.getenv("PW_CONFIG")
        if config_path:
            self._load_config_file(config_path, "pw_config")
            return

        # Try to load from PW_GATEWAYS JSON
        gateways_json = os.getenv("PW_GATEWAYS")
        if gateways_json:
            # When PW_GATEWAYS is set, never silently fall back to legacy
            # single-gateway mode: a typo in a 5-gateway config used to
            # discard the whole list and quietly reconfigure the server.
            # Validate each entry individually so one bad entry doesn't
            # take out the rest.
            self._config_source = "pw_gateways"
            self.gateways = []
            try:
                gateways_data = json.loads(gateways_json)
            except Exception as e:
                self._config_error = f"PW_GATEWAYS is not valid JSON: {e}"
                logger.error(
                    f"PW_GATEWAYS is not valid JSON ({e}) - " "no gateways configured"
                )
                return
            if not isinstance(gateways_data, list):
                self._config_error = "PW_GATEWAYS must be a JSON array"
                logger.error(
                    "PW_GATEWAYS must be a JSON array of gateway objects - "
                    "no gateways configured"
                )
                return
            for idx, gw in enumerate(gateways_data):
                try:
                    self.gateways.append(GatewayConfig(**gw))
                except Exception as e:
                    self._config_partial = True
                    self._config_warnings.append(
                        f"Invalid PW_GATEWAYS entry {idx}; skipped "
                        f"({type(e).__name__})"
                    )
                    logger.error(
                        f"Skipping invalid PW_GATEWAYS entry {idx} "
                        f"(id={gw.get('id', '?') if isinstance(gw, dict) else '?'}): "
                        f"{type(e).__name__}"
                    )
            if not self.gateways:
                self._config_error = (
                    "PW_GATEWAYS was set but contained no valid gateway entries"
                )
                logger.error(
                    "PW_GATEWAYS was set but contained no valid gateway entries"
                )
            return

        # A wizard-managed default file outranks the implicit auth-file
        # auto-detection below. Explicit PW_HOST/PW_EMAIL still win.
        if not (self.pw_host or self.pw_email):
            default_path = default_config_path()
            if os.path.exists(default_path):
                self._load_config_file(default_path, "default_file")
                return

        # Fall back to single gateway mode (legacy compatibility). With no
        # PW_HOST, pick FleetAPI or Cloud from the auth files the way the
        # proxy's pypowerwall auto_select does: .pypowerwall.fleetapi first,
        # then .pypowerwall.auth, whose first account fills a missing PW_EMAIL.
        email = self.pw_email
        fleetapi = False
        if not self.pw_host:
            # pypowerwall expands "~" in authpath; look where it will
            authpath = os.path.expanduser(self.pw_authpath or "")
            if os.path.exists(os.path.join(authpath, FLEETAPI_FILE)):
                fleetapi = True
                self._mode_source = f"{FLEETAPI_FILE} in PW_AUTH_PATH selected FleetAPI"
            elif not email:
                email = _first_auth_email(os.path.join(authpath, CLOUD_AUTH_FILE))
                if email:
                    self._mode_source = (
                        f"{CLOUD_AUTH_FILE} in PW_AUTH_PATH selected Cloud"
                    )
        if self.pw_host or email or fleetapi:
            self._config_source = "legacy_env"
            self.gateways = [
                GatewayConfig(
                    id="default",
                    name="Default Gateway",
                    host=self.pw_host,
                    gw_pwd=self.pw_gw_pwd,
                    password=self.pw_password,
                    rsa_key_path=self.pw_rsa_key_path,
                    wifi_host=self.pw_wifi_host,
                    email=email,
                    authpath=self.pw_authpath,
                    timezone=self.pw_timezone,
                    cloud_mode=bool((email or fleetapi) and not self.pw_host),
                    fleetapi=fleetapi,
                )
            ]
            return

        self._config_source = "none"


# Global settings instance
settings = Settings()
