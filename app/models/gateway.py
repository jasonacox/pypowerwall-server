"""Pydantic models for gateway configuration and data."""
from typing import Optional, Dict, Any, List, Union
from pydantic import BaseModel, Field  # pylint: disable=no-name-in-module


class Gateway(BaseModel):
    """Represents a Powerwall gateway configuration.

    This model defines connection parameters for a single Powerwall gateway.
    It supports multiple authentication modes:

    TEDAPI Mode (Local):
        - Requires: host, gw_pwd
        - Fastest, most reliable
        - Example: Gateway(id="home", host="192.168.91.1", gw_pwd="password")

    Basic LAN Mode (Powerwall 3):
        - Requires: host + customer password (supplied via gateway config /
          PW_PASSWORD; not stored on this model)
        - Core metrics (power flows, battery SoC, grid status) over the
          Powerwall's wired LAN interface - no RSA key or gateway password
        - Example: Gateway(id="pw3", host="10.42.1.44", basic_lan=True)
          (password is provided via GatewayConfig(password=...) / PW_PASSWORD)

    Cloud Mode:
        - Requires: email, cloud_mode=True
        - Remote access from anywhere
        - Example: Gateway(id="remote", email="user@example.com", cloud_mode=True)

    FleetAPI Mode:
        - Requires: email, fleetapi=True
        - Official Tesla API
        - Example: Gateway(id="fleet", email="user@example.com", fleetapi=True)

    Attributes:
        id: Unique identifier for the gateway (used in URLs)
        name: Human-readable display name
        host: IP address or hostname (TEDAPI mode only); may include :port suffix
        port: Optional non-standard HTTPS port (e.g. 8443 when behind a travel router)
        gw_pwd: Gateway WiFi password for local access (TEDAPI mode only)
        email: Tesla account email (Cloud/FleetAPI modes)
        basic_lan: True when connecting via PW3 Basic LAN (host + password,
            no gw_pwd/RSA key); server skips endpoints this mode does not serve
        timezone: Local timezone for timestamp conversion
        cloud_mode: Enable Tesla Cloud API access
        fleetapi: Enable Tesla FleetAPI access
        type: Gateway device type - "powerwall" (has batteries) or "inverter" (solar only)
        online: Current connection status (updated by gateway_manager)
        last_error: Most recent error message if connection failed
    """

    id: str
    name: str
    host: Optional[str] = None
    port: Optional[int] = Field(default=None, ge=1, le=65535)  # Non-standard HTTPS port (e.g. 8443 via travel router)
    gw_pwd: Optional[str] = Field(default=None, exclude=True)  # Gateway Wi-Fi password (internal only; never serialized in API responses)
    rsa_key_path: Optional[str] = Field(default=None, exclude=True)  # RSA-4096 private key PEM path (internal only; not serialized in API responses)
    rsa_key_configured: bool = False
    wifi_host: Optional[str] = None  # True when rsa_key_path is set; safe to expose in API responses
    email: Optional[str] = Field(default=None, exclude=True)  # Tesla account email (internal only; never serialized in API responses)
    site_id: Optional[str] = None  # Tesla Site ID (populated after connection)
    timezone: str = "America/Los_Angeles"
    basic_lan: bool = False  # PW3 Basic LAN mode (host + password, no gw_pwd/RSA)
    # pypowerwall will run TEDAPI for this configuration (v1r, full, or hybrid
    # at the gateway's WiFi address or with wifi_host): gates the TEDAPI probe and /stats tedapi
    tedapi_expected: bool = False
    # TEDAPI login and query set this gateway uses; None when it doesn't use TEDAPI
    tedapi_auth_mode: Optional[str] = None  # "basic" | "bearer"
    tedapi_api_version: Optional[str] = None  # "V2024_06" | "V2026_06"
    cloud_mode: bool = False
    fleetapi: bool = False
    type: str = "powerwall"  # "powerwall" | "inverter" (solar-only, no batteries)
    online: bool = False
    last_error: Optional[str] = None


class PowerwallData(BaseModel):
    """Powerwall metrics and telemetry data.

    Contains all data collected from a Powerwall gateway during a polling cycle.
    Fields are Optional to handle cases where specific data is unavailable.

    Data Categories:

        Energy Flow (aggregates):
            - site: Grid connection power (positive = importing)
            - battery: Battery power (positive = discharging)
            - solar: Solar production power
            - load: Home consumption power
            All values in watts (W)

        Battery State:
            - soe_raw: Raw State of Energy reported by Tesla (typically 5-100%)
            - soe: Tesla app style displayed State of Energy (0-100%)
            - Battery capacity and reserve settings

        Device Vitals:
            - Temperatures (°C)
            - Voltages (V)
            - Currents (A)
            - Component status

        Solar Strings:
            - Individual string voltages
            - String currents
            - MPPT status

        System Info:
            - Software version
            - Uptime duration
            - Operating status
            - Device type

    Attributes:
        vitals: Device-level telemetry (temps, voltages, currents)
        strings: Solar string data (voltages, currents per string)
        aggregates: Energy flow data (site, battery, solar, load, grid)
        soe_raw: Raw State of Energy percentage from Tesla/pypowerwall
        soe: Tesla-displayed State of Energy percentage (0.0-100.0)
        freq: Grid frequency in Hz (typically 50 or 60)
        din: Device Identification Number
        uptime: System uptime string (e.g., "5d 3h 42m")
        version: Powerwall firmware version
        status: Operating status string (e.g., "Running", "Standby")
        device_type: Device model (e.g., "Gateway", "Powerwall 2")
        timestamp: Unix timestamp when data was collected

    Usage:
        data = PowerwallData(
            soe=85.5,
            aggregates={"site": 1500, "battery": -800, "solar": 2300},
            status="Running"
        )
    """

    vitals: Optional[Dict[str, Any]] = None
    strings: Optional[Dict[str, Any]] = None
    aggregates: Optional[Dict[str, Any]] = None
    alerts: Optional[List[str]] = None  # Active alert codes
    temps: Optional[Dict[str, Any]] = None  # Temperature readings
    grid_status: Optional[str] = None  # "UP", "DOWN", etc.
    grid_status_detail: Optional[Dict[str, Any]] = None  # Full /api/system_status/grid_status response
    reserve: Optional[float] = None  # Backup reserve percentage
    time_remaining: Optional[float] = None  # Hours of backup remaining
    system_status: Optional[Dict[str, Any]] = None  # Full system status for /pod
    fan_speeds: Optional[Dict[str, Any]] = None  # Fan speed data from TEDAPI
    networks: Optional[List[Any]] = None  # Network configuration
    powerwalls: Optional[Dict[str, Any]] = None  # Powerwalls list
    meters: Optional[List[Any]] = None  # Meter hardware config (/api/meters)
    solars: Optional[List[Any]] = None  # Solar inverter list (/api/solars)
    solar_powerwall: Optional[Dict[str, Any]] = None  # Solar+PW data (/api/solar_powerwall)
    soe_raw: Optional[float] = None  # Raw State of Energy from Tesla/pypowerwall
    soe: Optional[float] = None  # Tesla-displayed State of Energy
    freq: Optional[float] = None
    din: Optional[
        Union[str, Dict[str, Any]]
    ] = None  # Device Identification Number (str or dict)
    uptime: Optional[str] = None
    version: Optional[str] = None
    status: Optional[Union[str, Dict[str, Any]]] = None  # Status string or full status dict
    device_type: Optional[str] = None
    site_name: Optional[str] = None  # Site name from Powerwall
    site_info: Optional[Dict[str, Any]] = None  # /api/site_info from pypowerwall
    mode: Optional[str] = None  # Operation mode: "self_consumption", "backup", "autonomous" (time-based)
    # Grid charging enabled (None = unavailable, e.g. TEDAPI-only
    # without cloud).
    grid_charging: Optional[bool] = None
    # Grid export policy: "battery_ok", "pv_only", "never"
    # (None = unavailable).
    grid_export: Optional[str] = None
    pw3: Optional[bool] = None  # True if Powerwall 3 system
    tedapi_mode: Optional[str] = None  # TEDAPI mode (e.g., "FleetAPI")
    # Connection pypowerwall is using now; failover can move it off the
    # configured mode: "TEDAPI v1r", "TEDAPI", "Local", "Basic LAN",
    # "Cloud" or "FleetAPI" (None before the first poll)
    connection_mode: Optional[str] = None
    tedapi_config: Optional[Dict[str, Any]] = None  # Cached /tedapi/config response; battery_blocks[].type used for model detection
    timestamp: Optional[float] = None


class GatewayStatus(BaseModel):
    """Complete status snapshot for a single gateway.

    Combines gateway configuration, current data, and connection status into
    a single object. This is the primary response model for gateway endpoints.

    Lifecycle:
        1. Gateway created from configuration (GatewayConfig)
        2. Background polling attempts connection
        3. On success: online=True, data populated, last_updated set
        4. On failure: online=False, data=None, error message set
        5. Status returned by API endpoints and WebSocket streams

    Attributes:
        gateway: Gateway configuration and settings
        data: Latest metrics from the gateway (None if offline/failed)
        online: Whether gateway is currently reachable
        last_updated: Unix timestamp of last successful data collection
        error: Error message from last connection attempt (None if successful)

    Usage:
        # Check if data is available before accessing
        status = gateway_manager.get_gateway("home")
        if status.online and status.data:
            battery_level = status.data.soe
            print(f"Battery at {battery_level}%")
        else:
            print(f"Gateway offline: {status.error}")

    Thread Safety:
        This is an immutable snapshot. Gateway manager creates new instances
        on each update. Safe to pass between threads.
    """

    gateway: Gateway
    data: Optional[PowerwallData] = None
    online: bool
    last_updated: Optional[float] = None
    error: Optional[str] = None
    data_source: Optional[str] = None  # local, cloud or cache
    local_online: Optional[bool] = None  # local link up; None for Cloud/FleetAPI gateways


class AggregateData(BaseModel):
    """Aggregated metrics from all configured gateways.

    Provides a unified view across multiple Powerwall systems, useful for:
    - Total energy production/consumption across properties
    - Combined battery capacity and state of charge
    - System-wide monitoring dashboards
    - Fleet management and analytics

    Aggregation Logic:
        - Only online gateways with valid data are included
        - Power values are summed (watts)
        - Battery percentage is averaged across all systems
        - Each gateway's individual status is preserved in gateways dict

    Power Values:
        - Positive battery_power = discharging (powering home)
        - Negative battery_power = charging (storing energy)
        - Positive site_power = importing from grid
        - Negative site_power = exporting to grid

    Attributes:
        total_battery_percent_raw: Average raw state of charge across batteries
        total_battery_percent: Average Tesla-displayed state of charge (0-100%)
        total_battery_capacity: Combined battery capacity in Wh
        total_site_power: Total grid power in watts (+ import, - export)
        total_battery_power: Total battery power in watts (+ discharge, - charge)
        total_load_power: Total home consumption in watts
        total_solar_power: Total solar production in watts
        total_grid_power: Total grid power (same as site_power, for compatibility)
        num_gateways: Total number of configured gateways
        num_online: Number of currently connected gateways
        gateways: Individual status for each gateway by ID
        timestamp: Unix timestamp when aggregation was performed

    Usage:
        aggregate = gateway_manager.get_aggregate_data()
        print(f"Total solar: {aggregate.total_solar_power}W")
        print(f"{aggregate.num_online}/{aggregate.num_gateways} systems online")

        # Access individual gateway data
        for gw_id, status in aggregate.gateways.items():
            if status.online:
                print(f"{status.gateway.name}: {status.data.soe}%")

    API Endpoints:
        GET /api/aggregate/       - Complete aggregate data
        GET /api/aggregate/power  - Power flows only
        GET /api/aggregate/soe    - Battery levels only
        WS  /ws/aggregate         - Real-time streaming
    """

    total_battery_percent_raw: float = 0.0
    total_battery_percent: float = 0.0
    total_battery_capacity: float = 0.0
    total_site_power: float = 0.0
    total_battery_power: float = 0.0
    total_load_power: float = 0.0
    total_solar_power: float = 0.0
    total_grid_power: float = 0.0
    grid_status: Optional[str] = None  # "UP", "DOWN", etc. from primary gateway
    num_gateways: int = 0
    num_online: int = 0
    num_degraded: int = 0  # Offline gateways contributing stale data within PW_CACHE_TTL
    gateways: Dict[str, GatewayStatus] = Field(default_factory=dict)
    timestamp: float = 0.0
