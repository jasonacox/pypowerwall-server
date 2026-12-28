# PyPowerwall Server API Reference

This is the reference for every pypowerwall-server setting and HTTP/WebSocket
route. For installation and quick start see [README.md](README.md); for MQTT
topics and payloads see [MQTT.md](MQTT.md).

Jump to: [Configuration](#configuration) | [Routes](#routes) |
[Control and security](#control-and-security) | [Errors and safe defaults](#errors-and-safe-defaults)

**Base URL:** `http://<host>:8675/` (`PW_PORT`). Behind a reverse proxy with
`PROXY_BASE_URL=/pypowerwall`, every route below is also served under that
prefix. Interactive docs generated from the code are at `/docs` (Swagger UI)
and `/redoc`.

---

## Configuration

Settings come from environment variables. Names are case-insensitive, except
`PW_CONFIG` and `PW_GATEWAYS`, which must be uppercase. Command
line flags (`pypowerwall-server --help`) override the matching variables.
Booleans accept `yes`/`no`, `true`/`false`, `t`/`f`, `1`/`0` or `on`/`off`, and integers also take a whole-number decimal such as `8675.0`. For boolean
and integer settings, surrounding spaces and an inline ` # comment` are ignored,
an empty value means the default, and an unrecognized value logs a warning and
uses the default, so a proxy `pypowerwall.env` can't stop the server from
starting. String settings, such as passwords, are used exactly as given.

`/stats` echoes many of the effective settings under `config`, with passwords,
the control secret, the email, the site id and paths masked.

**Proxy column:** ✓ means the variable has the same name as in the legacy
[pypowerwall proxy](https://github.com/jasonacox/pypowerwall/tree/main/proxy),
so an existing proxy environment can be reused. Differences in meaning or
default are noted in the description.

### Connection modes

The mode is chosen per gateway from the settings it has:

| Mode | Settings | Notes |
|------|----------|-------|
| TEDAPI | `PW_HOST` + `PW_GW_PWD` | Local data over the gateway WiFi (normally `192.168.91.1`). Read-only unless hybrid. |
| TEDAPI v1r | `PW_HOST` + `PW_GW_PWD` + `PW_RSA_KEY_PATH` (or `PW_PASSWORD`) | Local data over the wired LAN with a registered RSA key. With `PW_CONTROL_SECRET`, can write settings and island locally. |
| Local | `PW_HOST` + `PW_PASSWORD`, no gateway password or RSA key | Powerwall 2 local API, like the proxy's local mode. Detected on connect: the gateway answers `/api/status`. Read-only; use Hybrid for cloud control. |
| Basic LAN | `PW_HOST` + `PW_PASSWORD`, no gateway password or RSA key | Powerwall 3 wired LAN, detected on connect when `/api/status` isn't served (re-checked after 5 minutes, then doubling up to 6 hours). Core metrics only: aggregates, battery level, grid status. |
| Cloud | `PW_EMAIL` without `PW_HOST`, or `.pypowerwall.auth` in `PW_AUTH_PATH` (its account fills a missing `PW_EMAIL`) | Tesla cloud. Run `pypowerwall-server --setup` once to create the auth files. Control writes with `PW_CONTROL_SECRET`. |
| FleetAPI | `.pypowerwall.fleetapi` in `PW_AUTH_PATH` without `PW_HOST` (picked before Cloud, as the proxy does), or `fleetapi: true` on a gateway in `PW_GATEWAYS` or the config file | Tesla Fleet API. Control writes with `PW_CONTROL_SECRET`. |
| Hybrid | Any local mode plus `PW_EMAIL`, and `PW_CONTROL_SECRET` or `PW_CLOUD_HYBRID=yes` | Reads stay local; control writes use a Tesla cloud connection, which also fills values the local API lacks (Basic LAN mode and reserve). Grid charging/export read locally in TEDAPI/v1r mode; v1r also writes them. |
| Hybrid FleetAPI | Any local mode plus `PW_EMAIL` + `PW_AUTH_PATH` holding `.pypowerwall.fleetapi`, or `fleetapi: true` with a local `host` in `PW_GATEWAYS`/the config file | Reads stay local; control writes use Tesla Fleet API with `PW_CONTROL_SECRET`. |
| Hybrid TEDAPI | `PW_HOST` + `PW_PASSWORD` + `PW_GW_PWD` | Local customer login plus embedded TEDAPI; normally at the gateway WiFi address. Add `PW_EMAIL` + `PW_AUTH_PATH` + `PW_CONTROL_SECRET` for cloud control. |

In the tables, **Local** means TEDAPI, TEDAPI v1r, the Powerwall 2 local API and Basic LAN.

### Gateway configuration sources

The server uses the first of these that is set:

1. **Config file:** `PW_CONFIG=/path/to/gateways.yaml` (or `--config`). YAML or
   JSON with an optional `server` block (`host`, `port`, `cors_origins`), a
   `gateways` list, and an optional `settings` block containing writable
   `Settings` field names (for example `failover`, `mqtt_host`,
   `timeseries_retention`). Values in this block apply only when the matching
   environment/CLI value is not set, so the documented CLI > ENV > file
   precedence is preserved. The separate `server` block (host, port and
   `cors_origins`) is applied after the environment, as before. The setup
   wizard writes this format. A missing
   `PW_CONFIG` file is treated as an empty, unconfigured target so the wizard can
   create it; if the file exists but is unreadable, no gateways are configured
   (the server never falls back to another source). See
   [gateways.yaml.example](gateways.yaml.example).
2. **`PW_GATEWAYS`:** a JSON array of gateway objects. Invalid entries are
   skipped and logged; invalid JSON configures no gateways.
3. **Single gateway:** `PW_HOST`, `PW_GW_PWD`, `PW_PASSWORD`,
   `PW_RSA_KEY_PATH`, `PW_WIFI_HOST`, `PW_EMAIL`, `PW_AUTH_PATH` and
   `PW_TIMEZONE` build one gateway with id `default`. Cloud mode is selected
   when `PW_EMAIL` is set without `PW_HOST`.
4. **Default wizard file:** `/data/gateways.yaml` (or
   `data/gateways.yaml` outside Docker) when no explicit source is set. It is
   checked before the implicit `.pypowerwall.fleetapi`/`.pypowerwall.auth`
   auto-detection in `PW_AUTH_PATH`.

| Variable | Default | Description |
|----------|---------|-------------|
| `PW_CONFIG` | none | Path to the gateway config file (above). |
| `PW_GATEWAYS` | none | JSON array of gateway objects (above). |

Gateway object fields (`GatewayConfig`), used by `PW_GATEWAYS` and the config
file:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | str | required | Unique id, used in `/api/gateways/{gateway_id}` and MQTT topics. |
| `name` | str | `id` | Display name. |
| `host` | str | none | Gateway or Powerwall IP for local modes. |
| `port` | int | none | Non-standard HTTPS port (1-65535), e.g. a travel router forwarding to `192.168.91.1:443`. |
| `gw_pwd` | str | none | Gateway WiFi password (TEDAPI, v1r). |
| `password` | str | none | Customer password for Basic LAN or PW2 local mode. Falls back to `PW_PASSWORD`. |
| `rsa_key_path` | str | none | RSA-4096 private key PEM for TEDAPI v1r. |
| `wifi_host` | str | none | Gateway WiFi address for v1r follower Powerwalls and LAN fallback. |
| `email` | str | none | Tesla account email (required for Cloud and Hybrid; optional for FleetAPI, whose auth file carries the account). |
| `authpath` | str | none | Directory holding the `.pypowerwall.auth` and `.pypowerwall.site` files. |
| `timezone` | str | `America/Los_Angeles` | Gateway time zone; daily energy totals reset at its midnight. |
| `cloud_mode` | bool | `false` | Use the Tesla cloud. Set automatically when `email` is given without `host`. |
| `fleetapi` | bool | `false` | Use the Tesla Fleet API. |
| `type` | str | `powerwall` | `powerwall`, or `inverter` for a solar-only gateway (the Console hides battery panels). |

```bash
PW_GATEWAYS='[
  {"id": "home", "host": "192.168.91.1", "gw_pwd": "pass1"},
  {"id": "remote", "email": "user@example.com", "authpath": "/auth"}
]'
```

### Server

| Variable | Default | Proxy | Description |
|----------|---------|:-----:|-------------|
| `PW_BIND_ADDRESS` | `0.0.0.0` | ✓ | Address to listen on. Also `server.host` in the config file. |
| `PW_PORT` | `8675` | ✓ | Port to listen on. Also `server.port` in the config file. |
| `PW_HTTPS` | `no` | ✓ | `yes` also serves HTTPS on `PW_HTTPS_PORT`; HTTP on `PW_PORT` keeps working for existing clients and health checks. Unlike the proxy (which switches its one port to HTTPS), the server adds a second port. The proxy's `http` reads as `no`: cookies follow each request's scheme. See [HTTPS](README.md#https-optional). |
| `PW_HTTPS_PORT` | `8775` | | HTTPS port when `PW_HTTPS=yes`. Not 8676, which Powerwall-Dashboard's weather service uses. |
| `PW_HTTPS_CERT` | none | | Path to a PEM certificate file for HTTPS, with `PW_HTTPS_KEY` (both or neither). Without them the server generates a self-signed certificate once, unique to this install, in `/data/tls` (else `data/tls`), and reuses it. |
| `PW_HTTPS_KEY` | none | | Path to the PEM private key file for `PW_HTTPS_CERT` (unencrypted). |

`PW_BIND_ADDRESS` and `PW_PORT` apply when the server is started with the
`pypowerwall-server` command. The Docker image starts uvicorn directly on
`0.0.0.0:8675`, so map a different host port instead.

| Variable | Default | Proxy | Description |
|----------|---------|:-----:|-------------|
| `PROXY_BASE_URL` | `/` | ✓ | Sub-path when served behind a reverse proxy, e.g. `/pypowerwall`. The prefix is stripped from incoming paths and added to URLs in the UI pages. |
| `CORS_ORIGINS` | `["*"]` | | JSON array of allowed CORS origins. `*` allows any origin without credentials; an explicit list allows credentials. Also `server.cors_origins` in the config file. |
| `PW_STYLE` | `clear` | ✓ | Power Flow theme at `/`: `clear`, `black`, `white`, `grafana`, `grafana-dark`, `solar` or `dakboard`. `/?style=` overrides it per request. |

### Connection

| Variable | Default | Applies to | Proxy | Description |
|----------|---------|------------|:-----:|-------------|
| `PW_HOST` | none | Local | ✓ | Gateway or Powerwall IP (single-gateway form). |
| `PW_GW_PWD` | none | TEDAPI, v1r | ✓ | Gateway WiFi password (single-gateway form). |
| `PW_PASSWORD` | none | Basic LAN | ✓ | Customer password for the local API (Powerwall 3 Basic LAN or PW2 local mode), usually the last 5 characters of the gateway password. Also the default `password` for every gateway. |
| `PW_RSA_KEY_PATH` | none | v1r | ✓ | RSA-4096 private key PEM; selects TEDAPI v1r (single-gateway form). |
| `PW_WIFI_HOST` | none | v1r | ✓ | Gateway WiFi address used for follower Powerwalls and as the fallback when the wired LAN fails (single-gateway form). |
| `PW_EMAIL` | none | Cloud, Hybrid | ✓ | Tesla account email (single-gateway form). |
| `PW_AUTH_PATH` | none | Cloud, Hybrid | ✓ | Directory with the Tesla auth files (single-gateway form). Also the default auth directory for the hybrid cloud connection. |
| `PW_SITEID` | none | Cloud, FleetAPI, Hybrid, Local | ✓ | Numeric Tesla energy site id on accounts with several sites; picks the site for Cloud and FleetAPI gateways and the site the hybrid cloud connection controls. |
| `PW_TIMEZONE` | `America/Los_Angeles` | All | ✓ | Gateway time zone (single-gateway form). |
| `PW_FAILOVER` | `yes` | All | ✓ | pypowerwall transport failover. `no` pins the configured transports: the v1r leader stays on the wired LAN, failed requests are not rerouted, and a local connection never falls back to Cloud or FleetAPI. |
| `PW_FLEETAPI_HTTP` | unset | FleetAPI | ✓ | `1.1` forces HTTP/1.1 for all Tesla FleetAPI requests (default: HTTP/2), including a hybrid cloud connection that uses FleetAPI. Escape hatch for intermittent HTTP/2 connection-reuse errors (`COMPRESSION_ERROR`, h2 state errors) on some sites; reported in `/stats` under `config`. |

### Auth and control

| Variable | Default | Applies to | Proxy | Description |
|----------|---------|------------|:-----:|-------------|
| `PW_CONTROL_SECRET` | none | All | ✓ | Enables all write routes; clients send it as the control token (see [Control and security](#control-and-security)). Unset means read-only. The proxy's form-encoded `token` requests work too. |
| `PW_ISLANDING_COOLDOWN` | `30` | v1r | | Minimum seconds between islanding commands per gateway; `0` disables the cooldown. |
| `PW_BATTERY_DISPATCH` | `no` | v1r | | `yes` enables timed battery dispatch (`POST /control/dispatch` and the Console panel). Needs `PW_CONTROL_SECRET`. **Use at your own risk; it could void your warranty. Read the [warning](#timed-battery-dispatch-post-controldispatch-and-post-controlresume) first.** `POST /control/resume` works without it. |
| `PW_CLOUD_HYBRID` | `no` | Local with `PW_EMAIL` | | `yes` starts the hybrid cloud connection without `PW_CONTROL_SECRET`, for its read-only values (Basic LAN mode and reserve, grid charging/export settings). With `PW_CONTROL_SECRET` set it starts anyway. Over FleetAPI, polls read these values at most every 30 seconds. Like the proxy, `PW_EMAIL` alone doesn't start it. |
| `PW_CLOUD_READ_FALLBACK` | `no` | Local with `PW_EMAIL` and Cloud/FleetAPI auth | | `yes` reads the Cloud-Mode data set from the bound Cloud/FleetAPI connection after three consecutive failed local polls. Needs an unambiguous site (`PW_SITEID`, `.pypowerwall.site`, a single-site account or a live FleetAPI connection); `PW_FAILOVER=no` disables it. Data is marked `data_source=cloud`, `local_online=false`, and `online` stays true, so check `data_source`/`local_online` to tell it from local data. Cloud reads run every `PW_CACHE_EXPIRE` (at least 30 s for FleetAPI) on their own schedule; local retries keep their backoff (5, 10, 30, 60, then 120 s). |
| `PW_CLOUD_ENERGY` | `no` | Local or Cloud with `PW_EMAIL` and cloud auth; FleetAPI with FleetAPI auth | | `yes` overlays Tesla Cloud lifetime energy counters onto meter aggregates. Grid import/export, battery charge/discharge, solar generation and home usage are summed from the Cloud `CALENDAR_HISTORY_DATA` lifetime series and refreshed by `PW_CLOUD_ENERGY_REFRESH`; local power, voltage and current values stay local. Fully overlaid meter sections are marked `cloud_energy_active=true`. Needs an unambiguous site for a local gateway (`PW_SITEID`, `.pypowerwall.site`, or a single-site account). Cloud values may lag behind the live power values. |
| `PW_CLOUD_ENERGY_REFRESH` | `3600` | `PW_CLOUD_ENERGY` | | Seconds between Cloud lifetime energy refreshes. Values below the 900-second minimum are clamped with a warning. |
| `PW_CLOUD_ENERGY_TIMEOUT` | `15` | `PW_CLOUD_ENERGY` | | Per-call timeout in seconds for the lifetime history request on the shared Cloud/FleetAPI connection. Values below the 1-second minimum are clamped with a warning. The connection itself and `PW_TIMEOUT` are unchanged. |
| `PW_LOCAL_FIRST` | `no` | v1r, Hybrid | | `yes` sends reserve, mode and grid writes over a confirmed local v1r connection first, even when a hybrid cloud connection exists (see [write path](#post-controlpath)). |
| `PW_WIFI_V1R_FALLBACK` | `no` | v1r with `PW_WIFI_HOST` | | `yes` makes signed WiFi-v1r the only leader route after the library's LAN failover trips, for reads and for reserve/mode/grid, max backup and islanding writes; there is no legacy WiFi TEDAPI fallback. Independent of `PW_LOCAL_FIRST`. See [write path](#post-controlpath). |

#### Cloud lifetime energy overlay

`PW_CLOUD_ENERGY=yes` replaces only the lifetime energy counters in
`/api/meters/aggregates` with values summed from Tesla Cloud's
`CALENDAR_HISTORY_DATA` lifetime series. Power, voltage and current fields stay
local. The Cloud response is a time series, so the server sums it once per
`PW_CLOUD_ENERGY_REFRESH` interval (default `3600` seconds, minimum `900`)
instead of on every meter poll. Lower intervals are clamped with a warning.
The lifetime history request uses `PW_CLOUD_ENERGY_TIMEOUT` (default `15`
seconds) as a per-call timeout on the shared Cloud/FleetAPI connection, because
the response is much larger than a normal Cloud read and would hit the
connection's normal timeout. The connection itself and `PW_TIMEOUT` are
unchanged.

A local gateway needs Cloud access (`PW_EMAIL` + auth) and an unambiguous site
(`PW_SITEID`, `.pypowerwall.site`, or a single-site account). Cloud gateways
use `PW_EMAIL`; FleetAPI gateways use their FleetAPI auth. Only one local
gateway can use the shared cloud connection; a second local gateway with
`PW_EMAIL` reports that the connection is bound to another gateway. The Cloud
history path requires the public `get_calendar_history()` with the per-call
`timeout` argument from pypowerwall 0.27.0 or newer. A response with no usable
finite counters, with only
zeros, or with a malformed bucket is rejected; a broken component value is
ignored or replaced by its
complete total alias. A failed refresh keeps the last successful totals, and
no persisted or successful snapshot means the local values remain unchanged.

The last successful totals and timestamp are persisted in
`cloud_energy.json` in the data directory (`/data` when mounted, otherwise
`data`) and loaded before the first poll. After a restart, the overlaid values
and section flags are therefore available from the first response. Totals are
merged per key: a lower or missing Cloud counter keeps its previous value and
is reported in `last_error`. A state save is attempted before the new totals
are used, and a save failure is
reported in `last_error` while the new values remain active. The restart
guarantee requires a writable persistent data directory/volume; without one,
a restart can step down again.
When a section first becomes complete, it can step down once from the higher
local counters to the Cloud values; a section that gains a missing counter
later can step down at that point. With the default `3600` second refresh,
counters move in hourly steps. After the persisted baseline, further drops are
prevented. To accept a deliberate counter reset or site replacement, stop the
server, delete `cloud_energy.json`, and start it again. The file is versioned
and contains a `gateways` map; each gateway has `totals_wh` and `updated` as an
epoch-seconds timestamp. A newer state version, or a file that can't be read,
is left untouched rather than overwritten, and the save failure is reported in
`last_error`; a corrupt file is replaced.

A meter section is overlaid only when all of its known lifetime counters are
present. A fully overlaid section gets `cloud_energy_active=true`; a partial
section keeps its local values and gets no flag. This keeps local and Cloud
counters from being mixed within one section. The flag means all Cloud
lifetime counters known for that section are overlaid; fields the Cloud series
doesn't provide (for example `solar.energy_imported`) keep their local values.
For overlaid sections, an existing `disclaimer` provenance note changes from
`energy from gateway local API` to `energy from Tesla Cloud`. The flag is
additive inside the existing `site`, `battery`, `solar` and `load` objects;
there is no separate `cloud_energy` object in `/api/meters/aggregates`.

`totals_wh` keys map to the aggregate fields like this:

| `totals_wh` key | Aggregate field |
|-----------------|-----------------|
| `grid_import` | `site.energy_imported` |
| `grid_export` | `site.energy_exported` |
| `battery_charge` | `battery.energy_imported` |
| `battery_discharge` | `battery.energy_exported` |
| `solar_generation` | `solar.energy_exported` |
| `home_usage` | `load.energy_imported` |

The aggregation uses the continuous component fields where Tesla provides
them: grid export is the sum of the present
`grid_energy_exported_from_solar`, `grid_energy_exported_from_battery` and
`grid_energy_exported_from_generator` fields; battery charge is the sum of the
present `battery_energy_imported_from_grid`,
`battery_energy_imported_from_solar` and
`battery_energy_imported_from_generator` fields. A present but invalid
component invalidates the component sum, so the complete total alias is used
instead. `solar_energy_exported` is preferred over the sparse
`total_solar_generation`, and `battery_energy_exported` over
`total_battery_discharge`. `total_grid_energy_exported` and
`total_battery_charge` are fallbacks for responses whose component fields are
absent or invalid. Home usage uses `total_home_usage`.

The other energy direction fields (`solar.energy_imported` and
`load.energy_exported`) are not part of the Cloud lifetime series and stay
local. `/health` and `/stats`
expose `cloud_energy` as a per-gateway map, like `cloud_read_fallback`; each
state has `enabled`, `refresh_seconds`, `active`, the actual last refresh
timestamp in `updated`, refresh age, failures and `last_error`. `/stats`
additionally exposes `totals_wh`. Cloud lifetime values can lag behind the live
local power values.

`MQTT_CONTROLS` (below) separately enables control over MQTT.

### MQTT

MQTT publishing is on when `MQTT_HOST` is set. Topics, payloads, Home Assistant
discovery and broker security are documented in [MQTT.md](MQTT.md).

| Variable | Default | Description |
|----------|---------|-------------|
| `MQTT_HOST` | none | Broker host or IP. Required to enable MQTT. |
| `MQTT_PORT` | `1883` | Broker port. |
| `MQTT_USERNAME` | none | Broker username. |
| `MQTT_PASSWORD` | none | Broker password. |
| `MQTT_TLS` | `false` | Connect with TLS. |
| `MQTT_TLS_CA_CERT` | none | CA certificate path for TLS. |
| `MQTT_TLS_INSECURE` | `false` | Skip broker certificate verification (testing only). |
| `MQTT_TOPIC_PREFIX` | `pypowerwall` | Root topic prefix. |
| `MQTT_RETAIN` | `true` | Publish retained messages. |
| `MQTT_QOS` | `1` | QoS level (0, 1 or 2). |
| `MQTT_HA_DISCOVERY` | `true` | Publish Home Assistant discovery payloads. |
| `MQTT_HA_PREFIX` | `homeassistant` | Home Assistant discovery prefix. |
| `MQTT_CLIENT_ID` | `pypowerwall-server` | MQTT client id. |
| `MQTT_KEEPALIVE` | `60` | Keepalive in seconds. |
| `MQTT_CONTROLS` | `0` | Bitmask of MQTT controls: `1` reserve (and reserve hold), `2` mode, `4` grid charging, `8` grid export, `16` islanding, `32` battery dispatch/resume; `63` = all. Existing `15` and `31` masks do not enable dispatch. Anything other than an integer 0-63 means `0` (monitoring only). Controls also need `PW_CONTROL_SECRET`, `MQTT_USERNAME` and `MQTT_PASSWORD`. **Read the warning in [MQTT.md](MQTT.md#control-command-topics-opt-in-mqtt_controls) first.** |

### Time-series and history

Durations accept a number of seconds or a suffix: `90s`, `30m`, `48h`, `7d`,
`2w`.

| Variable | Default | Description |
|----------|---------|-------------|
| `PW_TIMESERIES_RETENTION` | `24h` | Raw power sample retention. `0` = unlimited; `-1` disables the whole subsystem (no SQLite file, no `/history` data). |
| `PW_TIMESERIES_DAILY_RETENTION` | `0` | Retention of daily kWh totals and daily temperature/fan rollups. `0` = unlimited. |
| `PW_TIMESERIES_SIGNAL_RETENTION` | `30d` | Raw Powerwall temperature/fan sample retention. `0` = unlimited; `-1` stops recording them. |
| `PW_TIMESERIES_SIGNAL_INTERVAL` | `60s` | Seconds between temperature/fan samples per gateway; values below `30s` are raised to `30s`. |
| `PW_TIMESERIES_PATH` | `/data/timeseries.db` if `/data` exists, else `data/timeseries.db` | SQLite database path. A damaged file (e.g. after a power cut) is renamed to `<name>.damaged-<date>` next to it, never deleted, and history starts again in a new file. With three such copies already there, it logs an error and stops recording instead. To restore a backup, stop the server, put the backup in place, delete any `-wal` and `-shm` files next to it, then start the server. |

### Logging

| Variable | Default | Proxy | Description |
|----------|---------|:-----:|-------------|
| `PW_DEBUG` | `no` | ✓ | Debug logging, including one access log line per HTTP request. |

**Server log viewer (`/logs`).** The Logs page and `GET /api/logs` read a
per-process in-memory ring buffer that mirrors the latest 1000 Python log
records from the app, uvicorn and pypowerwall. Existing stderr/stdout container
logging is unchanged. The buffer resets on restart, and each worker or server
instance has its own buffer (use a single worker for complete logs).

The viewer requires the admin token: `PW_CONTROL_SECRET` when set, otherwise a
per-process **Logs page access token** printed once in the startup log (search
for `Logs page access token`). Send it as `X-PW-Admin-Token` or
`Authorization: Bearer <token>`. Logs can contain email addresses, site IDs,
internal IPs and tracebacks, so the page is never unauthenticated. With
multiple workers or server instances, set `PW_CONTROL_SECRET` so every worker
accepts the same admin token.

### Rate limiting

A per-client-IP fixed-window limit on every HTTP route. Over the limit a
request gets `429 {"detail": "Rate limit exceeded"}`. Behind a reverse proxy all
clients share the proxy's IP.

| Variable | Default | Description |
|----------|---------|-------------|
| `PW_RATE_LIMIT_ENABLED` | `no` | Enable rate limiting. |
| `PW_RATE_LIMIT_MAX_REQUESTS` | `1000` | Requests per window per client IP. |
| `PW_RATE_LIMIT_WINDOW_SECONDS` | `60` | Window length in seconds. |
| `PW_RATE_LIMIT_MAX_BUCKETS` | `10000` | Client IPs tracked before stale or oldest entries are pruned. |

### Advanced: polling and resilience

| Variable | Default | Applies to | Proxy | Description |
|----------|---------|------------|:-----:|-------------|
| `PW_CACHE_EXPIRE` | `5` | All | ✓ | Seconds between background polls. Data routes read from this cache. |
| `PW_TIMEOUT` | `10` | Local | ✓ | HTTP timeout in seconds for local gateway requests. |
| `PW_POOL_MAXSIZE` | `15` | Local | ✓ | pypowerwall HTTP connection pool size. |
| `PW_CACHE_FILE` | `PW_AUTH_PATH/.powerwall`, else `/tmp/.powerwall` | Local | ✓ | pypowerwall auth cache file. |
| `PW_GRACEFUL_DEGRADATION` | `yes` | All | ✓ | While a gateway is offline, keep serving its last good data for up to `PW_CACHE_TTL` seconds. |
| `PW_CACHE_TTL` | `30` | All | ✓ | Maximum age in seconds of the last good data served while offline; after that, data routes return their empty defaults. |
| `PW_TEDAPI_RECOVERY` | `yes` | Local | ✓ | Probe local gateways and reconnect when the connection drops to SolarOnly fallback. State shows in `/health` and `/stats`. |
| `PW_TEDAPI_PROBE_INTERVAL` | `30` | Local | ✓ | Seconds between those probes. |
| `PW_NEG_SOLAR` | `yes` | All | ✓ | Allow negative solar power, as in the proxy. With `no`, negative solar is set to 0 and added to home load. |

### Accepted but not used

These proxy variables are accepted (and some echoed in `/stats`) so an existing
proxy environment starts cleanly, but they change nothing in the server:
`PW_BROWSER_CACHE` (default `0`), `PW_AUTH_MODE` (`cookie`),
`PW_SUPPRESS_NETWORK_ERRORS` (`no`), `PW_NETWORK_ERROR_RATE_LIMIT` (`5`),
`PW_FAIL_FAST` (`no`) and `PW_HEALTH_CHECK` (`yes`).

The server does not read the proxy's `PW_FIRMWARE_CHECK_INTERVAL`,
`PW_SITE_ZERO_THRESHOLD`, `PW_TEDAPI_API_VERSION` or `PW_TEDAPI_AUTH_MODE`.

---

## Routes

All routes return JSON unless noted. **Auth** is blank for open routes,
**token** for routes that need the control token, and **admin** for routes
that need the admin token (`PW_CONTROL_SECRET` or the logs bootstrap token).
Legacy, `/pw` and control routes serve the **default gateway**: the one with
id `default`, otherwise the first configured. Unless marked on demand, data
comes from the poll cache, so a request never waits on the gateway.

### Legacy proxy-compatible

Same paths and response shapes as the pypowerwall proxy, so existing
dashboards, Telegraf and Home Assistant configurations keep working.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/aggregates` | | Site, battery, load and solar meter data. With `PW_CLOUD_ENERGY=yes`, fully overlaid sections include `cloud_energy_active=true`; partial or inactive sections stay local without it. |
| GET | `/soe` | | `{"percentage", "raw_percentage"}`: raw gateway battery level in both, as in the proxy. The Tesla app scaled level is at `/api/system_status/soe`. |
| GET | `/vitals` | | Device vitals keyed by device. |
| GET | `/strings` | | Solar string data. |
| GET | `/temps` | | Powerwall temperatures (°C) keyed by device. |
| GET | `/temps/pw` | | Temperatures as `PWn_temp`. |
| GET | `/alerts` | | Active alerts (array). |
| GET | `/alerts/pw` | | Active alerts as `{"<alert>": 1}`. |
| GET | `/fans` | | Fan data keyed by device. |
| GET | `/fans/pw` | | `FANn_actual` / `FANn_target` RPM; Powerwall 3 fans add `FANn_duty` (%) and have a null target. |
| GET | `/freq` | | Per-Powerwall frequency, voltage and power, island/meter readings and `grid_status` (1 up, 0 down, -1 syncing, `null` unknown). |
| GET | `/pod` | | Per-Powerwall battery data (`PWn_*`), pack energy, time remaining and reserve. |
| GET | `/json` | | Power flows, battery level, grid status, reserve, time remaining, pack energy and strings in one object. `soe`/`soe_raw` are the gateway's raw level; `soe_scaled` is the Tesla App scale, as in `/api/system_status/soe`. |
| GET | `/battery` | | `{"power"}`: battery power (W). |
| GET | `/csv` | | Text: `Grid,Home,Solar,Battery,BatteryLevel`. Missing readings are 0. Add `?headers` for a header row. |
| GET | `/csv/v2` | | Text: adds `GridStatus,Reserve`. Add `?headers` for a header row. |
| GET | `/version` | | `{"version", "vint"}`: gateway firmware; `vint` is the version as an integer (`26.26.11` → `262611`). `"SolarOnly"` with `vint` 0 when there is no firmware version. |
| GET | `/tedapi` | | Lists the `/tedapi/*` routes (also `/tedapi/`). |
| GET | `/tedapi/` | | Same as `/tedapi`. |
| GET | `/tedapi/config` | | Gateway configuration. On demand, TEDAPI only. |
| GET | `/tedapi/status` | | Gateway status. On demand, TEDAPI only. |
| GET | `/tedapi/components` | | Component data. On demand, TEDAPI only. |
| GET | `/tedapi/battery` | | Battery blocks. On demand, TEDAPI only. |
| GET | `/tedapi/controller` | | Device controller data. On demand, TEDAPI only. |
| GET | `/api/meters/aggregates` | | Same data as `/aggregates`. With `PW_CLOUD_ENERGY=yes` and a loaded cloud total, fully overlaid meter sections include `cloud_energy_active=true`; partial or inactive sections keep their local values and no flag. |
| GET | `/api/meters/site` | | Site meter CT configuration. On demand; `[]` when offline. |
| GET | `/api/meters/solar` | | Solar meter data (array). |
| GET | `/api/meters` | | Meter list; `[]` where the mode doesn't provide it. |
| GET | `/api/meters/readings` | | Always `{}`. |
| GET | `/api/system_status` | | Full system status (battery blocks, capacity). |
| GET | `/api/system_status/soe` | | `{"percentage", "raw_percentage"}`: the Tesla app scaled battery level in `percentage`, as in the proxy (the Power Flow animation reads it), and the raw level in `raw_percentage`. `/soe` is the raw level. |
| GET | `/api/system_status/grid_status` | | `{"grid_status", "grid_services_active"}`. |
| GET | `/api/system_status/grid_faults` | | Always `[]`. |
| GET | `/api/status` | | Gateway din, firmware, uptime and device type. |
| GET | `/api/site_info` | | Site information (also `HEAD`). |
| GET | `/api/site_info/site_name` | | `{"site_name", "timezone"}`. |
| GET | `/api/site_info/grid_codes` | | Always `[]`. |
| GET | `/api/operation` | | `{"real_mode", "backup_reserve_percent", "grid_charging", "grid_export", "stale", "last_updated"}`. Values the cache lacks are filled from the hybrid cloud connection and marked `stale`; unknown values are `null`. |
| GET | `/api/sitemaster` | | Sitemaster status; `connected_to_tesla` reflects the gateway connection. |
| GET | `/api/powerwalls` | | Powerwall list. |
| GET | `/api/networks` | | Network configuration. |
| GET | `/api/system/networks` | | Same as `/api/networks`. |
| GET | `/api/solars` | | Solar inverter list. |
| GET | `/api/solars/brands` | | Static list of inverter brands. |
| GET | `/api/solar_powerwall` | | Solar and Powerwall data where available. |
| GET | `/api/system/update/status` | | Firmware update status (reports the current version). |
| GET | `/api/synchrometer/ct_voltage_references` | | Static CT voltage references. |
| GET | `/api/customer` | | Static `{"registered": true}`. |
| GET | `/api/customer/registration` | | Disabled: `{"status": "404 Response - API Disabled"}`, as in the proxy. |
| GET | `/api/installer` | | Static installer record. |
| GET | `/api/troubleshooting/problems` | | Always `{"problems": []}`. |
| GET | `/api/auth/toggle/supported` | | Always `{"toggle_auth_supported": false}`. |
| POST | `/api/login/Basic` | | Login stub for the Power Flow app: sets the `AuthCookie` and `UserRecord` cookies. Checks no credentials. |

Like the proxy, `/soe`, `/json` (`soe`) and `/csv` report the raw gateway
battery level; `/api/system_status/soe` reports the Tesla app scaled level.

### Convenience `/pw`

Shortcuts named after pypowerwall library calls.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/pw/level` | | `{"level"}`: raw battery level (%). |
| GET | `/pw/power` | | `{"site", "solar", "battery", "load"}` in W. |
| GET | `/pw/site` | | Site meter block. |
| GET | `/pw/grid` | | Site meter block (same as `/pw/site`). |
| GET | `/pw/solar` | | Solar meter block. |
| GET | `/pw/battery` | | Battery meter block. |
| GET | `/pw/load` | | Load meter block. |
| GET | `/pw/home` | | Load meter block (same as `/pw/load`). |
| GET | `/pw/battery_blocks` | | Battery blocks keyed by serial, with temperature and state from vitals. |
| GET | `/pw/aggregates` | | Same as `/aggregates`. |
| GET | `/pw/vitals` | | Same as `/vitals`. |
| GET | `/pw/temps` | | Same as `/temps`. |
| GET | `/pw/strings` | | Per-inverter string detail. |
| GET | `/pw/alerts` | | `{"alerts": [...]}`. |
| GET | `/pw/din` | | `{"din"}`. |
| GET | `/pw/uptime` | | `{"uptime"}`. |
| GET | `/pw/version` | | `{"version", "vint"}`. |
| GET | `/pw/status` | | Same as `/api/status`. |
| GET | `/pw/system_status` | | Same as `/api/system_status`. |
| GET | `/pw/grid_status` | | Same as `/api/system_status/grid_status`. |
| GET | `/pw/site_name` | | `{"site_name"}`. |
| GET | `/pw/is_connected` | | `{"is_connected"}`: whether the gateway is online. |
| GET | `/pw/get_reserve` | | `{"reserve"}`: backup reserve (%). |
| GET | `/pw/get_mode` | | `{"mode"}`: operating mode. |
| GET | `/pw/get_time_remaining` | | `{"time_remaining"}`: estimated backup hours. |

### Control

Writes go to the default gateway. See [Control and security](#control-and-security)
for the request format and write path.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/control/status` | | `{"enabled": bool, "battery_dispatch": bool}`: whether `PW_CONTROL_SECRET` is set, and whether battery dispatch is opted in (`PW_BATTERY_DISPATCH`) and available on the default gateway's live v1r connection. Both fields are booleans; no credentials or gateway identifiers are exposed. |
| GET | `/control/reserve` | | `{"reserve"}`, as in the proxy. Error when control is off. |
| GET | `/control/mode` | | `{"mode"}` (`"unknown"` when not known), as in the proxy. |
| GET | `/control/grid_charging` | | `{"grid_charging": true \| false}`, as in the proxy. |
| GET | `/control/grid_export` | | `{"grid_export"}` (`"unknown"` when not known), as in the proxy. |
| GET | `/control/max_backup` | | Current backup events (TEDAPI v1r), as in the proxy, cached 30 seconds. With a valid token (the `Authorization` header, preferred, or `?token=`, which can end up in access logs), an expired manual backup event is cancelled, decided on fresh data. |
| POST | `/control/{path}` | token | Set `reserve`, `mode`, `grid_charging`, `grid_export`, `reserve_hold` or `max_backup`; returns the library result. Also takes the proxy's form-encoded requests (below). |
| POST | `/control/islanding` | token | Go off grid or reconnect (TEDAPI v1r only). |
| POST | `/control/dispatch` | token | Timed local battery power setpoint (TEDAPI v1r only). Off unless `PW_BATTERY_DISPATCH=yes`; **use at your own risk; could void your warranty**. |
| POST | `/control/resume` | token | Release a local battery dispatch. Works without `PW_BATTERY_DISPATCH`. |
| GET | `/api/tesla/tariff_rate` | | The site's Tesla tariff from the cloud. Cached 5 minutes; the last good value is served if a refresh fails. |
| POST | `/api/tesla/time_of_use_settings` | token | Update the Time-of-Use tariff. Body `{"tou_settings": {..., "tariff_content_v2": {...}}}`; only `tou_settings` is sent to Tesla. |

The tariff routes need a Tesla cloud connection (hybrid, Cloud or FleetAPI):
otherwise `503`; a Tesla error is `502`. `tariff_content_v2` uses Tesla's v2
tariff schema, which differs from what the GET returns, so a read result can't
be posted back unchanged. Current settings are read with
`/api/operation`, `/pw/get_reserve`, `/pw/get_mode` or the proxy's
`GET /control/<name>` routes. Those come from the poll cache; like the proxy,
they need control enabled but no token, and like the proxy they always answer
HTTP `200`, with an `{"error": ...}` body when they can't.

### Gateways (multi-gateway)

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/api/gateways/` | | Status of every gateway, keyed by id: `gateway` (config without secrets), `data`, `online`, `data_source`, `local_online`, `last_updated`, `error`. `data.connection_mode` is the connection in use (`TEDAPI v1r`, `TEDAPI`, `Local`, `Basic LAN`, `Cloud`, `FleetAPI`), which failover can move off the configured mode. |
| GET | `/api/gateways/{gateway_id}` | | That gateway's status. |
| GET | `/api/gateways/{gateway_id}/vitals` | | That gateway's vitals. |
| GET | `/api/gateways/{gateway_id}/strings` | | That gateway's strings. |
| GET | `/api/gateways/{gateway_id}/aggregates` | | That gateway's aggregates. |
| GET | `/api/gateways/{gateway_id}/api/{path}` | | On demand: pypowerwall `poll("/api/{path}")` on that gateway. `503` if it fails. |
| POST | `/api/gateways/{gateway_id}/api/{path}` | token | On demand: raw POST of the JSON body to `/api/{path}` on that gateway. `503` if it fails. |

An unknown `gateway_id` returns `404`.

### Setup wizard

Setup API requests are authenticated before the request body is read, responses
are marked `Cache-Control: no-store`, and request bodies over 2 MiB are rejected
with `413`. The setup API is authenticated with `PW_CONTROL_SECRET` or, when that is
unset, with the process-local bootstrap token printed once in the server log.
The bootstrap token is a 43-character URL-safe random string and changes when
the process restarts. It is **process-local**: multi-worker or multi-instance
deployments must set `PW_CONTROL_SECRET`, otherwise each process has a different
token. Send it as `Authorization: Bearer <token>` or
`X-PW-Setup-Token: <token>`. Configuration saves are atomic and require a
restart to activate.

Cloud and FleetAPI OAuth login state is **process-local** too: the
`/api/setup/auth/cloud/start` and `/api/setup/fleetapi/start` endpoints store
pending state in memory, so the matching `/complete` request must reach the same
process. Multi-worker or multi-instance deployments should use one worker or one
instance for OAuth logins (or sticky sessions for that flow only); sticky
sessions are not a general guarantee across instances or worker restarts.
`PW_CONTROL_SECRET` does not share OAuth state.

Auth files and private keys live under `PW_AUTH_PATH` and the v1r/FleetAPI key
paths. In Docker, mount those directories if they are outside `/data`; the
wizard's `/auth` and `/keys` placeholders are examples. The server writes auth
files and private keys with owner-only permissions (`0600`), so keep the mounted
directories private and writable by the container user. The default `/data`
mount is sufficient when those files are stored under `/data`.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/api/setup/status` | setup | Masked setup state, config source/path, writable/revision state, `can_write`/`can_test`, `can_write_yaml`/`write_yaml_path` for environment-managed setups, gateway status, `effective_siteid`, `restart_required`, `control_enabled`, writable settings keys, `setup_recommended` and `env_migration_available`. |
| GET | `/api/setup/schema` | setup | Supported connection modes, writable settings fields with defaults, and the server's sorted IANA time zones. |
| POST | `/api/setup/validate` | setup | Validate a full gateway/options snapshot without writing. Also returns advisory setting dependencies for Battery dispatch, MQTT controls, Cloud Energy/read fallback, WiFi-v1r fallback and Local-first, with the target setting or gateway field/ID and optional Site ID hints. Hidden gateway fields fall back to the Connection mode target. |
| POST | `/api/setup/test-connection` | setup | DNS/TCP/auth/data check for one gateway. It makes live, bounded, read-only gateway calls; Cloud/FleetAPI token refresh may update the auth cache. |
| POST | `/api/setup/auth/status` | setup | Report Cloud/FleetAPI auth files and the existing CLI command. Without an auth path it reports `ready=false` and does not inspect the working directory. |
| POST | `/api/setup/auth/file` | setup | Validate and import a browser-selected Cloud `.pypowerwall.auth` or FleetAPI `.pypowerwall.fleetapi` file into the selected auth path. |
| POST | `/api/setup/auth/tokens` | setup | Save a Refresh Token and optional Access Token from a headless Tesla login as `.pypowerwall.auth`. |
| POST | `/api/setup/scan` | setup | Scan a private IPv4 network (`/24` or smaller) for Tesla gateways. |
| GET | `/api/setup/import-env` | setup | Masked YAML preview of the effective environment/`PW_GATEWAYS` configuration, target path and file revision. Available for env-managed setups; file-managed setups need environment/CLI overrides. |
| POST | `/api/setup/import-env` | setup | Write the effective configuration to the managed YAML file with a backup and revision check; gateway/settings environment values still take precedence until removed (the `server` block is applied after the environment and takes effect on restart). Refused when no environment-managed source exists. `replace_malformed=true` replaces a file that became unreadable after preview. |
| POST | `/api/setup/auth/cloud/start` | setup | Build a Tesla PKCE login URL using pypowerwall's existing auth helper; `region` is `us` or `cn`. |
| POST | `/api/setup/auth/cloud/use` | setup | Reuse an existing Cloud auth file, connect to Tesla Cloud and select its site. |
| POST | `/api/setup/auth/cloud/complete` | setup | Exchange the pasted callback URL, save auth files and use the optional numeric `siteid` (or select a site if unambiguous). |
| POST | `/api/setup/auth/cloud/site` | setup | Persist a site selection after a multi-site login. |
| POST | `/api/setup/v1r/key` | setup | Explicitly generate or inspect the v1r RSA key; uses the configured `rsa_key_path` when supplied, otherwise the canonical key in the auth path. |
| POST | `/api/setup/v1r/auth-file` | setup | Validate and import a browser-selected `.pypowerwall.auth` file into the selected auth path with owner-only permissions. |
| POST | `/api/setup/v1r/register` | setup | Register the public key using the Owner API login or the saved FleetAPI config; uses the configured `rsa_key_path` when supplied, otherwise the canonical key in the auth path. Returns the site list if a site must be selected, otherwise the key state and physical-proof guidance. |
| POST | `/api/setup/v1r/register/status` | setup | Live, bounded, read-only verification check for an existing v1r key (`rsa_key_path` when supplied, otherwise the canonical key in the auth path). `method=auto` tries the available Owner and FleetAPI auth files in order. It does not generate a key, refresh a token or write auth files; a missing key or expired token returns an error. |
| POST | `/api/setup/v1r/clients` | setup | List the gateway's authorized keys; `?details=true` adds descriptions, identifiers and public keys. Live, bounded, read-only; needs TEDAPI/v1r. |
| POST | `/api/setup/v1r/clients/remove` | setup | Remove one authorized key by fingerprint prefix over signed v1r; refuses the current server key unless explicitly allowed. |
| POST | `/api/setup/network-status` | setup | Live, bounded, read-only Wi-Fi/Ethernet/cellular status and signal strength; MAC, IPv4 and SSID are not requested. |
| POST | `/api/setup/fleetapi/key` | setup | Generate or reuse the EC key pair for FleetAPI app public-key hosting; the private key is written with owner-only permissions and never returned. |
| POST | `/api/setup/fleetapi/start` | setup | Verify the FleetAPI public-key URL, register the partner account, save the app configuration and return the Tesla login URL. |
| POST | `/api/setup/fleetapi/complete` | setup | Exchange the FleetAPI callback code, save `.pypowerwall.fleetapi`, list the account's energy sites and select the only site when unambiguous. |
| POST | `/api/setup/fleetapi/site` | setup | Verify and persist the selected FleetAPI energy site. |
| POST | `/api/setup/configure` | setup | Validate and atomically save the snapshot; returns `restart_required`. Set `replace_malformed=true` to replace an existing file that is unreadable, including one that became malformed after startup; a backup is written. |
| POST | `/api/setup/write-yaml` | setup | Write form values to the default YAML while environment-managed: merges the current environment configuration with the form overrides, writes a backup, and returns `written=true`. Gateway/settings environment values still take precedence until they are removed and the server restarts; `server` host/port/CORS in the file apply on restart. `replace_malformed=true` replaces an unreadable target. |
| POST | `/api/setup/delete-config` | setup | Delete the default wizard config file with a `.bak` backup; refuses `PW_CONFIG` and environment-managed configurations. |

### Aggregates (all gateways)

Combined data from every gateway with data: power is summed and battery levels
averaged. With `PW_GRACEFUL_DEGRADATION`, an offline gateway still contributes
its last good data for up to `PW_CACHE_TTL` seconds and is counted in
`num_degraded`, not `num_online`. Battery capacity is not collected yet, so
the capacity fields are always `0`.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/api/aggregate/` | | All totals: battery level (scaled and raw), capacity, site/battery/load/solar/grid power, primary `grid_status`, `num_gateways`, `num_online`, `num_degraded`, `timestamp`, and each gateway's status under `gateways`. |
| GET | `/api/aggregate/power` | | `{"site", "battery", "load", "solar", "grid", "timestamp"}` in W. |
| GET | `/api/aggregate/soe` | | `{"percentage", "raw_percentage", "num_gateways", "timestamp"}`; `num_gateways` is the online count. |
| GET | `/api/aggregate/battery` | | Capacity, battery level, battery power and gateway counts. |
| GET | `/api/aggregate/strings` | | Strings keyed by gateway id. |
| GET | `/api/aggregate/alerts` | | Alerts keyed by gateway id. |
| GET | `/api/aggregate/vitals` | | Vitals keyed by gateway id. |

### Time-series and history

Read from the local SQLite store. When the subsystem is disabled
(`PW_TIMESERIES_RETENTION=-1`) they answer `{"enabled": false, ...}`. Invalid
query values return `422`.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/api/timeseries/today` | | Today's running kWh totals per gateway, in each gateway's time zone. |
| GET | `/api/timeseries/daily` | | Daily kWh totals per gateway and category, newest first. Query: `days` (1-366, default 7), `gateway`, or `start`/`end` (`YYYY-MM-DD`) for a range. |
| GET | `/api/timeseries/trend` | | About 360 bucketed points of solar/home/battery/grid kW and battery level. Query: `hours` (1-168, default 24), `gateway`, `start`/`end` (epoch seconds), `fit`. |
| GET | `/api/timeseries/samples` | | Raw power samples. Query: `gateway`, `start`, `end`, `limit` (1-10000, default 500). |
| GET | `/api/timeseries/status` | | Retention settings, database size, row counts and gateway names. |
| GET | `/api/timeseries/signals` | | Recorded temperature/fan series with their time ranges and `powerwall` labels, plus the metric and chart-group catalog. Query: `gateway` (one id). |
| GET | `/api/timeseries/signal_trend` | | Temperature/fan history (avg/min/max/count per point). Query: `metrics` and `devices` (comma lists), `gateway` (one id), `start`/`end` (epoch seconds up to 2100-01-01), `hours`, `resolution` (`auto`, `raw` or `daily`). |

### Logs

Read the per-process in-memory log buffer described under **Logging** above.
Records may contain sensitive data; every request needs the admin token in
`X-PW-Admin-Token` or `Authorization: Bearer <token>`. Missing or invalid
tokens return `401`. The buffer resets on restart and is per-worker; `pid` is
the OS process ID (which can repeat across container restarts), while
`process_id` is a random per-process identifier that changes on every restart.
Send the last `process_id` back with incremental polls; a mismatch makes the
server return a full snapshot with `reset=true` instead of accepting an old
cursor against the new buffer.

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/api/logs` | admin | Recent records oldest first: `entries` (`seq`, `time`, `level`, `logger`, `message`, `exc`), `next_seq`, `oldest_seq`, `latest_seq`, `reset`, `dropped`, `buffered`, `buffer_size`, `pid`, `process_id`. Query: `since` (last sequence seen; omit for the latest records), `limit` (1-1000, default 200), `level` (minimum level `DEBUG`, `INFO`, `WARNING`, `ERROR` or `CRITICAL`; invalid returns `400`), `process_id` (last response's `process_id`; a mismatch returns a full snapshot with `reset=true`). `reset` is true when `since` was omitted, older than the buffer, ahead of it, or `process_id` does not match (for example after a restart or worker switch); `dropped` counts older records lost before this response. Compare `process_id` between responses to detect a new server process even when a container restart keeps the same `pid` and the old cursor still fits the new buffer. |

### WebSockets

Each pushes one JSON message per second.

| Path | Message |
|------|---------|
| `/ws/aggregate` | The `/api/aggregate/` object (including each gateway's status). |
| `/ws/gateway/{gateway_id}` | That gateway's status (as `/api/gateways/{gateway_id}`), or `{"error": "Gateway not found"}`. |

### Health and stats

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/health` | | `status` (`healthy`, `degraded`, `unhealthy` or `no_gateways`), server version, online/offline counts, per-gateway errors, `data_source`/`local_online`, SolarOnly/cloud-read fallback state and per-gateway `cloud_energy` overlay state (`enabled`, `active`, age, last error). Also `HEAD`. |
| POST | `/health/reset` | token | Clears the SolarOnly fallback state for all gateways. |
| GET | `/stats` | | Proxy-style server stats: versions, mode (the live connection once polled), request counters, uptime, memory, connection flags, masked `config`, connection health, hybrid cloud link, cloud-read fallback state, per-gateway `cloud_energy` overlay state including totals, per-gateway status including `data_source`/`local_online`. |
| GET | `/api/mqtt/status` | | MQTT enabled/connected state and broker settings (no credentials). |

### UI pages and static files

| Method | Path | Response |
|--------|------|----------|
| GET | `/` | Power Flow animation (HTML). Query: `style` overrides `PW_STYLE`. |
| GET | `/console` | Management console (HTML). |
| GET | `/setup` | Graphical setup and reconfiguration wizard (HTML, no-store). |
| GET | `/history` | Daily energy and temperature/fan history (HTML). |
| GET | `/logs` | Server log viewer (HTML shell; records come from the admin-token-protected `/api/logs`). |
| GET | `/example` | Power Flow iframe example (HTML). |
| GET | `/example.html` | Same as `/example`. |
| GET | `/docs` | Swagger UI. |
| GET | `/docs/oauth2-redirect` | Swagger UI helper. |
| GET | `/redoc` | ReDoc. |
| GET | `/openapi.json` | OpenAPI schema. |
| GET | `/static` | Static assets (`/static/...`). |
| GET | `/favicon.ico` | Favicon. |
| GET | `/favicon-16x16.png` | Favicon. |
| GET | `/favicon-32x32.png` | Favicon. |
| GET | `/[object Object]` | Returns `{}` for a malformed URL the Power Flow bundle requests (also `/%5Bobject%20Object%5D`). |
| GET | `/%5Bobject%20Object%5D` | Same as above. |

### What each mode serves

- **Basic LAN** polls only aggregates, battery level and grid status. Routes
  built from other data (vitals, strings, temps, fans, alerts, `/freq`,
  `/pod`, `/api/status`, `/api/system_status`, `/api/site_info`,
  `/api/networks`, `/api/powerwalls`) return their empty defaults. With hybrid
  cloud control, mode and reserve come from the cloud.
- **`/tedapi/*`** and fan data need a TEDAPI connection.
- **Cloud and FleetAPI** report less device-level detail than TEDAPI.

---

## Control and security

Control is off until `PW_CONTROL_SECRET` is set. Every write route then needs
the secret in the `Authorization` header, either `Bearer <secret>` or the bare
secret. Bodies are JSON objects.

```bash
curl -X POST http://localhost:8675/control/reserve \
  -H "Authorization: Bearer $PW_CONTROL_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"value": 20}'
```

**Proxy format.** A form-encoded POST, as the proxy takes it, also works:

```bash
curl -X POST -d "value=20&token=$PW_CONTROL_SECRET" http://localhost:8675/control/reserve
```

The `token` field (or the `Authorization` header) carries the secret, `value`
the new setting, and the optional `mode`/`level` companions work as above. An
empty `value` returns the current setting. The same validation and write path
apply, and responses use the proxy's shape: `{"error": ...}` with `400`,
`{"unauthorized": ...}` with `401`, `{"grid_charging"|"grid_export": "Set
Successfully"}` and otherwise the library result. As in the proxy, a body
sent without a `Content-Type` is read as a form unless it's JSON.

### `POST /control/{path}`

| `path` | Body | Notes |
|--------|------|-------|
| `reserve` | `{"value": 0-100}` | Integer backup reserve (%). Optional `"mode"` sets both in one call. |
| `mode` | `{"value": "self_consumption" \| "backup" \| "autonomous"}` | Optional integer `"level"` sets both in one call. |
| `grid_charging` | `{"value": true \| false}` | Must be a JSON boolean. |
| `grid_export` | `{"value": "battery_ok" \| "pv_only" \| "never"}` | |
| `reserve_hold` | `{}` | Sets the reserve to the current battery level (rounded down). `503` if the level is unknown. |
| `max_backup` | `{"value": seconds \| "cancel"}` | Schedules (60 to 4294967295 seconds, the gateway's range) or cancels a manual backup event (storm watch). Needs the TEDAPI v1r transport, else `503`. |

Any other `path` is sent as a raw POST of the body to the default gateway's
`/api/{path}`.

**Write path.** When a hybrid cloud connection is up (a local gateway with
`PW_EMAIL` and `PW_CONTROL_SECRET`), writes go through it. Otherwise they use the default gateway's own
connection, which can write in Cloud, FleetAPI and TEDAPI v1r modes. A failed
or unsupported write returns `503`. The hybrid connection is shared: on a Tesla
account with several sites, set `PW_SITEID`.

With `PW_LOCAL_FIRST=yes`, a gateway confirmed on TEDAPI v1r, with its wired LAN
up and a local connection, writes over that local connection first, even when
a hybrid cloud connection exists. A write that was sent is final: there's no
second attempt through the cloud, even after a timeout, since it may already
have been applied. When the LAN is down (the library's LAN failover tripped, or the last poll failed) or there's no local connection, the
path above applies. With `PW_LOCAL_FIRST=yes` alone, islanding is unaffected.

With `PW_WIFI_V1R_FALLBACK=yes`, a gateway with `PW_WIFI_HOST` and an RSA key
uses signed WiFi-v1r as its only leader transport after the LAN failover trips.
A failed read is a normal poll failure (backoff, cached data); there is no
legacy WiFi TEDAPI retry. Before each write, the server makes one read-only
signed config read over WiFi. If it succeeds, reserve/mode/grid, max backup and
islanding writes go over signed WiFi-v1r. If it fails, value controls use the
write path above (cloud, which during a LAN outage may accept a write without
applying it, #149) and max backup and islanding return `503`. A dispatched write
is final and never retried.

### Timed battery dispatch: `POST /control/dispatch` and `POST /control/resume`

> **⚠️ WARNING: USE AT YOUR OWN RISK. IT COULD VOID YOUR WARRANTY.**
>
> Battery dispatch takes direct control of your Powerwall's battery through an
> undocumented Tesla command. It is meant only for people who know what they
> are doing.
>
> **Battery dispatch could void or limit your Tesla Powerwall warranty.** The
> Powerwall warranty quoted in [pypowerwall#450](https://github.com/jasonacox/pypowerwall/issues/450) gives unlimited
> cycles only for solar self-consumption, time-based control and backup; any
> other use is limited to 37.8 MWh of total energy throughput. Check your
> warranty first.
>
> - A **discharge** overrides the backup reserve and the grid export setting.
>   It can drain the battery below your reserve, leaving you **without backup
>   power** if the grid goes down, and it can **export to the grid** even with
>   export set to `pv_only` or `never`, which may conflict with your utility
>   agreement.
> - A **charge** can draw power from the grid at your current rate, and may
>   ignore the grid charging setting (not yet verified).
> - Behavior during a grid outage, and on firmware we haven't tested, is
>   unknown, and any Tesla firmware update could change it.
>
> **We have no idea whether incorrect use could damage your home, your
> Powerwall system or the grid.** This software is provided "as is", without
> warranty of any kind (see the [MIT license](LICENSE)), and is not made or
> supported by Tesla. Battery dispatch is off unless you set
> `PW_BATTERY_DISPATCH=yes`. **By setting it, you accept these risks and full
> responsibility for the results.**

Dispatch is off unless `PW_BATTERY_DISPATCH=yes` (with `PW_CONTROL_SECRET`).
Without it, `POST /control/dispatch` returns 403 (forms: the proxy's
`{"error": ...}`), `/control/status` reports `battery_dispatch: false`, and the
Console hides the panel. `POST /control/resume` works either way, so turning
the opt-in off never strands a running dispatch.

MQTT clients can use the same local operations with `MQTT_CONTROLS` bit `32`,
which also needs `PW_BATTERY_DISPATCH=yes`. Home Assistant discovers prepared
power/duration inputs and Start/Resume buttons. See [MQTT battery
dispatch](MQTT.md#battery-dispatch-bit-32) for command topics, atomic payloads
and the required acknowledgement of dispatch risks.

The Console's **Powerwall Control → Battery Dispatch** panel provides charge /
discharge selection, power in watts, a duration of up to 4 hours, **Start
dispatch** and **Resume normal operation**. It appears when dispatch is opted
in and the default gateway uses local v1r, and uses the shared authorization
token. Its availability follows `battery_dispatch` from `/control/status`,
refreshed as live connections change, independently of other gateways' modes
in `/stats`. These actions are independent of Save. The UI validates power and
duration, prevents duplicate requests while a command is pending, and reports
acknowledgements with an estimated end time; the power flow shows actual
battery power. Every dispatch, including 0 W, opens a confirmation with its
risks. A success needs the method-specific acknowledgement (matching power and
duration, or `"resume_battery_operation": true`); anything else returns 503
"not confirmed", since the gateway may still have applied it.

Dispatch takes `{"power_watts": -500, "duration_seconds": 30}` and an
`Authorization: Bearer <PW_CONTROL_SECRET>` header. Resume takes `{}` with the
same header. Both also accept the proxy's form encoding, using `token` plus
`power_watts` and `duration_seconds` for dispatch. They require the local
paired RSA v1r connection, even with hybrid cloud control configured, and
share the gateway write lock so resume waits for an in-progress dispatch.

```bash
curl -X POST -H 'Authorization: Bearer <secret>' -H 'Content-Type: application/json' \
  -d '{"power_watts":-500,"duration_seconds":30}' http://localhost:8675/control/dispatch
curl -X POST -d 'token=<secret>' http://localhost:8675/control/resume
```

Positive watts discharge, negative watts charge; zero requests zero battery
power. Power must be a finite number (not a boolean), and duration an integer
from 1 to 86400 seconds. A new dispatch replaces power and timer. At expiry,
or on resume, the gateway returns to its configured mode. Use short durations
and renew as needed. These commands do not change reserve, tariff or gateway
configuration, or cancel manual backup events. Firmware support and gateway
limits apply.

Success returns `{"power_watts": -500.0, "duration_seconds": 30}` or
`{"resume_battery_operation": true}`. An acknowledgement confirms acceptance;
observe the polled `/aggregates` to check battery power. Bad input returns
400; an unsupported connection, a missing or wrong acknowledgement, or a
timeout returns 503 (outcome unknown: check battery power before retrying).
JSON errors use `{"detail": ...}`; forms use the proxy's `{"error": ...}`
and status 400. Both require `PW_CONTROL_SECRET`; an invalid token returns 401.
Requires pypowerwall 0.22.0 or later. An older library returns a command failure without
falling back to cloud.

On Powerwall 2 with Backup Gateway 1 (firmware 26.34.0), a discharge ran with
the reserve at 100% and export set to `pv_only` or `never`, exported the excess,
and raised `BackfeedLimited` and `BatteryUnexpectedPower` alerts. Don't rely on
those settings to prevent export or protect backup energy during a dispatch. The
Console asks for confirmation before every dispatch; API clients must account
for this behavior themselves.

Observed on Powerwall 3 (firmware 26.26.4, v1r LAN, export `battery_ok`):
discharge beyond the home load exports to the grid, `0` W holds the battery
idle while the home draws from the grid, and requests above 10,000 W are
rejected (status code 11). Mode, reserve, grid-charging and export settings
remain unchanged afterwards; unchanged settings do not mean dispatch obeys
them. Charging from the grid (-1000 W, grid charging enabled) was validated
on 2x Powerwall 3 (firmware 26.26.11). Through this server on Powerwall 2 with
Backup Gateway 1, a -2000 W dispatch cut charging from 5,000 W to about 2,000 W
until resumed, and `0` W held the battery near idle while solar exported. Not
yet verified: behavior during a grid outage or with grid charging disabled, and
reserve/export overrides on Powerwall 3. Use short durations and check actual
battery and grid power.

### Islanding: `POST /control/islanding`

Physically opens or closes the grid contactor of the default gateway. It needs
a local TEDAPI v1r connection and never uses the cloud, even in hybrid mode.

> ⚠️ **WARNING — Grid island control physically operates your home's grid
> contactor. Use with extreme care.** Going off-grid can interrupt power and
> temporarily interrupt solar production. While islanded, Powerwall may raise
> the home's electrical frequency to limit or stop solar production,
> particularly when the battery is near full or available charging capacity is
> limited. This can cause lights to flicker and affect frequency-sensitive
> equipment.
>
> Your home depends on available battery and solar power while disconnected
> from the grid; if those cannot support the load, your home can lose power. Do
> not assume that a nearly full battery guarantees a seamless transition.
>
> Do not automate these commands without understanding the failure modes; test
> only when someone is present. An acknowledgement is not confirmation that the
> home changed grid state: check `GET /api/system_status/grid_status` after the
> transition, allowing for the configured polling interval. After an error or
> timeout, the outcome may be unknown and the command may still complete; do
> not automatically retry or send the opposite command.

| Body | Action |
|------|--------|
| `{"value": "off_grid", "confirm": true}` | Go off grid (`confirm` must be JSON `true`). |
| `{"value": "on_grid"}` | Reconnect to the grid. |

Success is `200` with the library's response when the gateway acknowledges
(`result: 1`). Other results: `502` not acknowledged (library response in
`detail.response`), `503` no response or v1r unavailable, `409` a command is
still in progress, `429` with `Retry-After` inside the `PW_ISLANDING_COOLDOWN`
window. The cooldown counts failed and timed-out commands too.

### Security notes

- Read routes, `/stats` and `/console` need no authentication. Bind to a
  trusted network (`PW_BIND_ADDRESS`) and terminate TLS at a reverse proxy if
  the server is reachable from elsewhere.
- `/stats` masks passwords, the control secret, the Tesla email, the site id
  and file paths.
- The `gateway` object in `/api/gateways/` and `/api/gateways/{gateway_id}`
  omits gateway passwords, RSA key paths and emails. The raw
  `/api/gateways/{gateway_id}/api/{path}` route returns the gateway's response
  unchanged and is open for GET.
- `PW_RATE_LIMIT_*` throttles per client IP, but it is not a substitute for a
  reverse proxy's limits on an internet-facing server.

---

## Errors and safe defaults

Data routes don't fail when data is missing (startup, gateway offline longer
than `PW_CACHE_TTL`, or a mode that doesn't provide it). They return an empty
default instead: `{}`, `[]`, an object with `null` values, or zeros for
`/csv`. Exceptions:

| Case | Response |
|------|----------|
| No gateways configured | `503` on routes that use the default gateway. |
| Unknown `gateway_id` | `404` on `/api/gateways/{gateway_id}...`. |
| `/tedapi/*` offline or unsupported | `200` with `{"error": "..."}`. |
| On-demand raw gateway calls fail | `503`. |
| Control disabled | `403` `{"detail": "Control features not enabled"}`. The proxy-format routes answer `{"error": "Control Commands Disabled - Set PW_CONTROL_SECRET to enable"}` instead: `400` for a form POST, `200` for a `GET /control/<name>`, as in the proxy. |
| Missing or wrong token | `401`. |
| Invalid control value | `400` with the reason in `detail`. |
| Body not a JSON object, or bad query value | `422`. |
| Rate limit exceeded | `429`. |
