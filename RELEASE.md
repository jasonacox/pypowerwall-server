# Release Notes

## Version History

### [0.19.2] - Upcoming

**Changed:**
- **`PWn_p_out` is now in watts in TEDAPI mode** - `/pod`, `/freq` and the battery blocks
  in `/api/system_status` had each Powerwall's power in kW in TEDAPI (full and v1r) mode
  and in watts in local and hybrid mode. It is now in watts in every mode, like the
  gateway's own API. If you use these values in TEDAPI mode, they are 1000 times larger
  than before. `/vitals` still has `PINV_Pout` in kW.

**Fixed:**
- **Power unit in the console's Powerwall table** - in local mode each Powerwall's power
  is in watts but was labelled kW, so a battery discharging at 930 W read as 930.00 kW.
  The table now shows watts in every mode.
### [0.20.0] - Upcoming

**Added:**
- **TEDAPI bearer login for solar-only gateways** - a Tesla inverter without a
  Powerwall can now be read over the wired LAN: set `PW_TEDAPI_AUTH_MODE=bearer` and
  `PW_TEDAPI_API_VERSION=V2026_06`, or `tedapi_auth_mode` and `tedapi_api_version` for
  one gateway. The proxy already had both variables; the server ignored them, so remove
  `bearer` from your settings if you moved a Powerwall 2 or 3 over from the proxy with
  it. `/stats` shows what each gateway uses, and the defaults are unchanged. Thanks
  @Nexarian, and @kentsimon50 for testing it with a Powerwall 2 and an inverter on one
  server! (#109, #248)

### [0.19.1] - 2026-12-29

Brings back missing Powerwall 2 values on gateways with older firmware, and moves to
pypowerwall 0.28.5.

**Changed:**
- **pypowerwall 0.28.5** - its changes are for TEDAPI bearer login, which the server
  doesn't use yet, and for the library's FleetAPI setup scripts. Existing setups work as
  before.

**Fixed:**
- **Powerwall 2 pod and inverter values in local mode** - `/pod` left the pod status
  flags, available charge and discharge power and energy to be charged empty, and
  `/freq` the split voltages. The gateway lists the Powerwall's serial number, but the
  pod and the inverter inside have their own, so the server never matched them. It now
  matches them through the Powerwall they belong to. This affects gateways whose
  firmware still has the local vitals API; TEDAPI mode was not affected.
- **`/pod` without a battery list** - when the gateway doesn't send one, `/pod` now
  returns the values that vitals have, as the proxy does, instead of none. Each
  Powerwall keeps the number it had in the last list.

### [0.19.0] - 2026-12-27

A reliability release: a gateway that stops answering no longer affects the others, and
history starts recording again by itself after its file is damaged. There is also a new
page for reading the server log in the browser.

**Added:**
- **Server log viewer** - an admin-token-protected `/logs` page linked from the
  Console/History header. Shows recent app, uvicorn and pypowerwall log records
  from a bounded per-process in-memory buffer (latest 1000), with minimum-level
  filter, multi-term text search (AND; quoted phrases), pause, autoscroll and
  incremental refresh. Logs still go to the normal container output; the
  viewer resets on restart and each worker has its own buffer. Requires
  `PW_CONTROL_SECRET` or the per-process bootstrap token printed in the
  startup log. Thanks @erikgieseler! (#229)

**Changed:**
- **Cloud energy refresh log includes all lifetime counters** - the periodic
  `Cloud energy refreshed` INFO line now reports lifetime solar generation,
  battery charge/discharge and home usage in addition to grid import/export;
  missing counters are shown as `n/a`. Thanks @erikgieseler! (#231)

**Fixed:**
- **History recovers from a damaged database** - when a power cut or failing disk
  damaged `timeseries.db`, nothing was recorded until the file was removed by hand,
  even after a restart. The server now keeps the damaged file as
  `timeseries.db.damaged-<date>` and starts a new one. Earlier history isn't copied over. (#241)
- **History follows a replaced database file** - after `timeseries.db` was deleted, moved
  or restored from a backup while the server ran, or replaced by another server process
  using the same file, new samples went into the old file until a restart. The server now
  notices within a minute, also when only the `.db` file is replaced. (#244)
- **One unresponsive gateway no longer affects the others** - all gateways shared
  10 threads, and a gateway that stopped answering could hold them for up to 90
  seconds per read, taking healthy gateways offline too. Each gateway now has its
  own threads. (#240)
- **A settings change waiting on a hung gateway no longer delays the others** - it
  held up changes to every gateway even after it timed out. It is now dropped at once. (#242)
- **A clock correction no longer delays reconnecting** - when the system clock was set
  back while a gateway was offline, the server waited that much longer to retry it. (#240)
- **`/stats` lists at most 1000 paths** - requests for made-up paths under
  `/api/gateways/{id}/api/` could grow the list, and memory use, without limit. (#240)
- **Fewer FleetAPI requests in hybrid mode** - with local monitoring and a
  FleetAPI connection for control, every poll asked Tesla for the mode, reserve
  or grid settings that the local connection can't provide: about 8,600 requests
  a day at `PW_CACHE_EXPIRE=10`. Polls now read them at most every 30 seconds.
  Local data keeps its normal pace, and changes made through the server still
  show on the next polls. A change made in the Tesla app can take up to 30
  seconds plus one poll to show. Thanks @need-tech-support for the report! (#207, #239)

### [0.18.2] - 2026-12-18

Solar strings, inverter power and per-Powerwall power and voltage are back on gateway
firmware 27.2.0. Thanks @DMBlakeley and @youzer-name, whose gateway output showed
that the data was still there!

**Changed:**
- **pypowerwall 0.28.4** - firmware 27.2.0 no longer sends the block these values came
  from, so the library requests them another way, only when that block is missing.
  Other firmware is unchanged. Checked on a Powerwall 3 with the block removed from a
  live reply, not yet on a 27.2.0 gateway; if you run it, please tell us how it looks
  in pypowerwall#503. Still missing there: device alerts that came with that block, and
  site voltage and current in `/api/meters/aggregates`.

### [0.18.1] - 2026-12-18

Fixes for gateway firmware 26.42.2 and 27.2.0. Thanks @rtho782, @youzer-name and
@jakekeeys, whose reports and logs from live gateways pinned these down, and
@jasonacox-sam for the fixes!

**Changed:**
- **pypowerwall 0.28.3** - Powerwall 3 vitals survive a blank solar string reading
  (seen on 26.42.2), the grid status during an outage is read again on 27.2.0, and
  after the gateway rate-limits v1r logins, the server waits instead of logging in
  again with every request (pypowerwall#495, pypowerwall#498, pypowerwall#501).
  Solar strings and inverter power are still missing on 27.2.0; a fix is being
  tested (pypowerwall#503).

**Fixed:**
- **Per-Powerwall energy fields no longer blank on firmware 27.2.0** - null
  TEPOD vitals `POD_nom_*` values were overwriting the good
  `system_status.battery_blocks` values in `/pod`, leaving
  `PW{idx}_POD_nom_energy_remaining` / `PW{idx}_POD_nom_full_pack_energy` null.
  A non-null vitals value still wins, as before. Thanks @youzer-name for the
  clear report and the exact cause (#226)!

### [0.18.0] - 2026-12-13

Opt-in lifetime energy counters from Tesla Cloud, a hybrid cloud connection that
recovers from a failed site lookup, and pypowerwall 0.28.2, so a Wi-Fi host that
doesn't answer no longer takes a gateway offline. Thanks @erikgieseler for the
cloud energy overlay, @ChrisJ60 for the startup report, @youzer-name and
@DMBlakeley for the firmware 27.2.0 reports, and @jasonacox-sam for the diagnosis
and PR reviews!

**Added:**
- **Cloud lifetime energy overlay (`PW_CLOUD_ENERGY`)** - opt-in (`no` by
  default). Local power, voltage and current reads stay local, while the
  lifetime grid import/export, battery charge/discharge, solar generation and
  home usage counters are summed from Tesla Cloud's
  `CALENDAR_HISTORY_DATA` lifetime series and overlaid on the meter
  aggregates. This targets sites whose local gateway lifetime counters are
  higher than the Tesla Cloud values. Local and Cloud gateways need
  `PW_EMAIL` and cloud auth; local gateways also need an unambiguous site
  (`PW_SITEID`, `.pypowerwall.site`, or a single-site account). FleetAPI uses
  its FleetAPI auth. The lifetime series is refreshed every
  `PW_CLOUD_ENERGY_REFRESH` seconds (default `3600`, minimum `900`; lower
  values are clamped with a warning) rather than on every poll. Fully overlaid
  meter sections are marked with `cloud_energy_active=true`; partial sections
  stay local. The last totals and timestamp are persisted in
  `cloud_energy.json` in the data directory and loaded before the first poll,
  so restarts keep the Cloud baseline. A failed state save is reported in
  `last_error`, and the restart guarantee needs a writable persistent data
  volume. Refreshes merge per key and never lower a published lifetime counter;
  lower or missing values keep the previous value and are reported in
  `last_error`. A section can step down once when it first becomes complete;
  with the default refresh, counters move in hourly steps. Stop the server,
  delete `cloud_energy.json`, and restart to accept a deliberate reset or site
  replacement. `/health` exposes the state and `/stats` adds the last totals.
  The lifetime history request uses `PW_CLOUD_ENERGY_TIMEOUT` (default `15`
  seconds, minimum `1`; lower values are clamped with a warning) as a per-call
  timeout on the existing shared Cloud/FleetAPI connection; no second Tesla
  login is created. The connection itself and `PW_TIMEOUT` stay unchanged.
  Cloud and FleetAPI gateways now get real lifetime counters instead of 0. The
  Cloud history path requires the public `get_calendar_history()` with the
  per-call `timeout` argument from pypowerwall 0.27.0 or newer. (#209)

**Changed:**
- **pypowerwall upgraded to 0.28.2** (from 0.28.0; `requirements.txt` pin and
  `pyproject.toml` minimum).
  - A v1r gateway whose `PW_WIFI_HOST` doesn't answer now connects over the wired
    LAN and stays online. Before, the library's Wi-Fi check held up the
    connection past the server's timeout, so the gateway was marked failed on
    every retry. On systems with follower Powerwalls, the first data can take
    about 20 seconds while that host is down. (#221, #223,
    jasonacox/pypowerwall#489, jasonacox/pypowerwall#492) Thanks @ChrisJ60 for
    the report and logs.
  - Gateway firmware 27.2.0 no longer sends the `esCan.bus` data. Powerwall 2
    temperatures, most vitals and the off-grid status now come from another part
    of the gateway's reply. Solar strings and per-Powerwall energy, power and
    voltage are still missing there. Not yet tested on a 27.2.0 gateway.
    (jasonacox/pypowerwall#493)
- **CI actions on Node.js 24** - `checkout`, `setup-python` and `upload-artifact`
  move to v7 and `github-script` to v9, so workflow runs no longer warn that
  Node.js 20 actions are being forced onto Node.js 24. No workflow behavior
  changes. (#222)

**Fixed:**
- **Cloud site binding recovers from a failed site lookup** - when the hybrid
  cloud connection starts and the Tesla site lookup fails (error or timeout),
  the server now retries it in the background, backing off from 60 seconds to
  5 minutes, and binds the connection once the lookup succeeds. Before, the
  connection stayed unbound until a restart, so MQTT controls, the cloud read
  fallback and the cloud energy overlay couldn't use it, even on a single-site
  account. An account with more than one site still needs `PW_SITEID` and is
  not retried. Setups whose binding already works are unchanged. (#219)

### [0.17.0] - 2026-12-06

MQTT global availability that heals itself, battery SoC with two decimals, and
pypowerwall 0.28.0. Thanks @tredger and @ChrisJ60 for the reports,
@jasonacox-sam for the availability fix, and @erikgieseler for the SoC
precision change!

**Changed:**
- **pypowerwall upgraded to 0.28.0** (from 0.25.0; `requirements.txt` pin and
  `pyproject.toml` minimum; #217). Library changes that reach server users,
  both in v1r mode:
  - A request the gateway answers with a request-level fault (busy, timeout,
    unsupported command and similar) no longer counts toward the LAN to Wi-Fi
    failover, so one refused request can't move a healthy LAN to the Wi-Fi
    host. Key, signature and clock faults still count
    (jasonacox/pypowerwall#477).
  - A reply whose data contains the text of the "authorization not verified"
    key error, such as a Wi-Fi SSID, is no longer taken for a key error
    (jasonacox/pypowerwall#477).
- **MQTT battery SoC has two decimals** - `battery` and `battery_raw` now
  publish two decimal places (`79.64` instead of `79.6`), so automations see
  smaller changes. Home Assistant discovery suggests one decimal, so the
  default display doesn't change; set the entity's display precision to `2` to
  show both. Thanks @ChrisJ60 for the report. (#213, #214)

**Fixed:**
- **MQTT global availability can stay `offline` forever** — the retained
  `online` on `pypowerwall/availability` was published exactly once per broker
  connection, so a retained `offline` that arrived after it (for example the
  LWT of a duplicate connection using the same topic prefix) was never
  corrected while telemetry kept flowing and the per-gateway availability
  stayed `online`. The server now re-asserts the global `online` every 60 s
  while connected, so any stale retained `offline` heals within a minute.
  (#211, #212)

### [0.16.1] - 2026-11-12

Honest `/pod` status flags, and Power Flow and Console layout fixes for narrow
screens. Thanks @erikgieseler for the layout work, and @clonea1 for spotting
the `/pod` flags!

**Fixed:**
- **`/pod` status flags are `null` when the gateway has no value**, instead of
  `0`. TEDAPI vitals have no source for `POD_ActiveHeating`,
  `POD_ChargeComplete`, `POD_ChargeRequest`, `POD_DischargeComplete`,
  `POD_PermanentlyFaulted`, `POD_PersistentlyFaulted` or `POD_enable_line`, so
  the `0` read like a measured "not faulted". Values the gateway reports are
  unchanged. Telegraf skips `null` fields, and no Powerwall-Dashboard panel
  uses these flags. Same fix as proxy t115 (#206, pypowerwall#179)
- **Power Flow battery percentage at low state of charge** - the SoE label is
  bottom-aligned inside the battery graphic when it would otherwise overflow,
  so values such as `4%` are no longer cut off at the bottom of the Power Flow
  card. (#205)
- **Power Flow grid and home labels stay above their icons on narrow cards** -
  the labels were anchored to the edges of the diagram, so the right-hand label
  could run past the card. They are now centered over the respective icons, and
  the two circles move closer together on narrow iframes instead of running
  outside the card. (#205)
- **Gateway firmware stays readable on narrow Console cards** - the mode and
  firmware badges no longer split across lines or squeeze the connection
  status; the status sits with the host/IP line, and gateway cards stay wide
  enough when multiple gateways share a row. (#205)
- **Console MQTT and control status pills are optically centered** - the
  `Connected` and `Control enabled` labels use a centered flex line box instead
  of sitting slightly low inside the pill; gateway mode/firmware tags and the
  active header link use the same optical alignment. (#205)

### [0.16.0] - 2026-11-10

MQTT and Home Assistant battery dispatch, off by default. It needs both
`MQTT_CONTROLS` bit `32` and `PW_BATTERY_DISPATCH=yes`. Thanks @longzheng!

**Added:**
- **MQTT battery dispatch and resume** with a separate `MQTT_CONTROLS` bit `32`.
  Home Assistant gets prepared power/duration inputs and Start/Resume buttons,
  and automations can send an atomic power/duration command. **Use at your own
  risk: battery dispatch could void or limit your Tesla Powerwall warranty.**
  Dispatch also needs `PW_BATTERY_DISPATCH=yes` (resume doesn't), requires
  `confirm:true`, uses the gateway's live local v1r connection and shares the
  HTTP write lock, including across timeouts. Existing masks are unchanged;
  `63` enables all controls. Retained commands are ignored and cleared. Thanks
  @longzheng, and @BJReplay for the early test run! (#184)

### [0.15.1] - 2026-11-09

pypowerwall 0.25.0 (a generator section in aggregates, and gateway uptime on
Powerwall 2 sites) and two Console fixes. Thanks @clonea1 for both library
changes!

**Changed:**
- **pypowerwall upgraded to 0.25.0** (from 0.24.0; `requirements.txt` pin and
  `pyproject.toml` minimum). Library changes that reach server users, both in
  TEDAPI/v1r modes:
  - `/aggregates` and `/api/meters/aggregates` include a `generator` section
    when the gateway config declares a generator meter, so generator data
    no longer disappears after switching from local mode. Other sites are
    unchanged (jasonacox/pypowerwall#473).
  - `/api/status` reports `start_time` and `up_time_seconds` on gateways that
    leave `SYNC_Uptime` null, such as a Backup Gateway 2 with Powerwall 2s
    (jasonacox/pypowerwall#474).

**Fixed:**
- **Console HTML escaping** - gateway names, hosts, modes, firmware, errors,
  alerts, string names and section headers now render as text. A gateway
  error or config value containing markup could inject HTML or script into
  the Console. (#199)
- **Console and History headers no longer show a Power Flow link**, which only
  reloaded the Console: opened directly, `/` redirects to `/console`. `/` is
  unchanged, so existing iframe embeds keep working; `/example.html` shows how
  to embed it. (#201)

### [0.15.0] - 2026-11-08

Opt-in cloud read fallback and signed WiFi-v1r, MQTT active alerts, cleanup of
stale retained MQTT topics, and pypowerwall 0.24.0. Read **Changed** if you use
MQTT or Home Assistant.

**Changed:**
- **Retained MQTT topics that stop being published are now cleared.** When a
  retained topic stops being published while the gateway stays online (say, a
  mode without that value, or a removed battery or string), the server deletes
  it from the broker after 3 consecutive publishes without it, so Home
  Assistant stops showing the last value as live. Nothing is cleared while the
  gateway is offline or with `MQTT_RETAIN=no`, and topics from before a server
  restart aren't tracked. Thanks @kochj23! (#197, #101)
- **pypowerwall upgraded to 0.24.0** (from 0.22.2; `requirements.txt` pin and
  `pyproject.toml` minimum). Library changes that reach server users:
  - Lifetime `energy_imported` / `energy_exported` in `/api/meters/aggregates`
    (and the MQTT grid energy sensors) no longer drop to 0 for one poll when a
    fetch of the gateway's local API fails. Home Assistant read the dip as a
    meter reset (jasonacox/pypowerwall#463).
  - A TEDAPI read that times out waiting for its API lock serves cached data
    only while it is recent (60 s with default settings), then fails. A
    stalled gateway now shows as failed polls, so the server's backoff and
    fallback can act, instead of frozen values (jasonacox/pypowerwall#468).
  - The final connection error says why the configured mode failed
    (jasonacox/pypowerwall#457), and Tesla auth on macOS uses TLS 1.2, which
    fixes a `403` at site discovery (jasonacox/pypowerwall#455).

**Added:**
- **Cloud read fallback (`PW_CLOUD_READ_FALLBACK`)** - opt-in (`no` by
  default). After three consecutive failed local polls, a local gateway reads
  the Cloud-Mode data set from its bound Cloud/FleetAPI connection, every
  `PW_CACHE_EXPIRE` (5 s default; at least 30 s for FleetAPI). Cloud reads run
  on their own schedule, so a slow local retry doesn't pause them; local
  retries keep their backoff. Needs `PW_EMAIL` and cloud auth, an unambiguous site
  (`PW_SITEID`, `.pypowerwall.site`, a single-site account or a live FleetAPI
  connection) and `PW_FAILOVER=yes`. The flag starts the cloud connection
  but adds no cloud calls while local polls succeed. Read-only:
  writes are unchanged. `online` stays true so Home Assistant keeps the
  values; check `data_source`/`local_online` for where they come from.
  Fallback reads count toward the cloud link health in `/stats` and the
  Console.
  Validated on a Powerwall 2 with Tesla cloud. Thanks @erikgieseler! (#187)
- **`data_source` and `local_online`** on each gateway status (`/api/gateways`,
  `/health`, `/stats`): `local`, `cloud` or `cache`, and whether the local link
  is up, with or without the flag. With the flag on, `/health` reports
  `degraded` (still HTTP 200) while a local gateway is served from cloud;
  without it, `/health` is unchanged.
- **Signed WiFi-v1r transport (`PW_WIFI_V1R_FALLBACK`)** - opt-in (`no` by
  default), independent of `PW_LOCAL_FIRST`. After the library's v1r LAN
  failover trips, a gateway with `PW_WIFI_HOST` and an RSA key uses signed
  WiFi-v1r as its only leader route: reads, and reserve/mode/grid, max backup
  and islanding writes, with no fallback to legacy WiFi TEDAPI. Each write
  first runs a read-only probe; if it fails, value controls use their
  historical path (cloud, which during a LAN outage may accept a write without
  applying it, #149) and max backup/islanding return `503`. A dispatched write
  stays final. No change without the flag. Reserve writes validated on a
  Powerwall 2 over an ESP32 bridge, and read-only cold failover on 2x
  Powerwall 3 (@jasonacox-sam); max backup and islanding were not exercised on
  hardware. Thanks @erikgieseler! (#186)
- **`/json` `soe_scaled`** - the Tesla-app-scaled battery level, the same value
  as `/api/system_status/soe`, next to the raw `soe`/`soe_raw`, which are
  unchanged. Thanks @erikgieseler! (#192)
- **MQTT active alerts** - `{prefix}/{gw}/alerts` (a sorted JSON list of the
  active alert names, the same list `/alerts` serves) and
  `{prefix}/{gw}/alert_count`, plus a Home Assistant "Active Alerts"
  diagnostic sensor: the count is its state, the names its `alerts`
  attribute. Skipped when alerts couldn't be fetched, so a failed fetch never
  reads as "no alerts". Thanks @kochj23! (#196, #178)

**Fixed:**
- **`/pod`, `/freq` and `/pw/battery_blocks` no longer return HTTP 500** when
  `battery_blocks` is null or holds a null entry, or a config block has a null
  `vin` (pypowerwall allows these). They're treated as empty or skipped, and
  Powerwalls keep their PW numbers. Thanks @kochj23! (#198)
- **MQTT controls no longer bind to the wrong Tesla site** after a configured
  FleetAPI connection fails over to Cloud on a multi-site account. The
  FleetAPI exemption now checks the live connection; the Cloud client would
  use the account's first site. Set `PW_SITEID` in that case. (#187)
- **Console Authorization Token spacing** - the collapsed token panel keeps
  equal top and bottom padding; the expanded layout is unchanged. Thanks
  @erikgieseler! (#193)
- **Console narrow-screen layout** - the Daily Energy table compacts at
  380 px instead of spilling out of its card; long alert names wrap and the
  mobile alert card grows with its content; the Operating Mode / Battery
  panels fit at 320 px. (#194)
- **Multi-gateway Console separators** - section headers use the defined
  `--border-color` token instead of the undefined `--border`, so they show
  again. Thanks @erikgieseler! (#194)

### [0.14.0] - 2026-10-28

Optional HTTPS on port 8775, and battery dispatch now warns that it could void
or limit your Tesla warranty. Nothing changes unless you set `PW_HTTPS=yes`.

**Added:**
- **HTTPS (optional): `PW_HTTPS=yes` also serves HTTPS on port 8775**
  (`PW_HTTPS_PORT`), next to HTTP on 8675, so existing clients and health checks
  are unchanged. The server generates a self-signed certificate once, unique to
  this install, in `/data/tls` (else `data/tls`), or uses `PW_HTTPS_CERT` /
  `PW_HTTPS_KEY`. Over HTTPS the power-flow cookies are `SameSite=None; Secure`
  so the page works in an HTTPS iframe. `/stats` reports `PW_HTTPS_PORT`. (#188)

**Changed:**
- **Battery dispatch now boldly warns that it could void or limit your Tesla
  Powerwall warranty.** The Powerwall warranty quoted in
  [pypowerwall#450](https://github.com/jasonacox/pypowerwall/issues/450) gives
  unlimited cycles only for solar self-consumption, time-based control and
  backup; any other use is limited to 37.8 MWh of total energy throughput.
  Added to the README and API.md warnings, the Console caution line, info popup
  and confirmations, the 403 message and the startup warning. Thanks
  @longzheng for spotting this and @BJReplay for working out what the limit
  means in daily use. (#190)

**Fixed:**
- **`PW_HTTPS` did nothing.** The server accepted it and reported it in `/stats`
  but always served plain HTTP; `PW_HTTPS=yes` now starts the HTTPS listener. (#188)

### [0.13.1] - 2026-10-27

Battery dispatch becomes a separate opt-in, with a clear "use at your own risk"
warning, plus pypowerwall 0.22.2. Read **Changed** if you use battery dispatch.

**Changed:**
- **Battery dispatch is now opt-in: `PW_BATTERY_DISPATCH=yes`.** This is a
  behavior change from 0.13.0. With only `PW_CONTROL_SECRET` set, the Console's
  Battery Dispatch panel is hidden and `POST /control/dispatch` returns 403.
  Set `PW_BATTERY_DISPATCH=yes` to turn it back on, **at your own risk**: a
  dispatch overrides the backup reserve and grid export settings, and we have
  no idea whether incorrect use could damage your home, your Powerwall system
  or the grid. `POST /control/resume` works without it, so turning it off never
  strands a running dispatch. The server logs a warning at startup when it's
  on, and `/stats` reports it under `config`. (#185)
- **pypowerwall upgraded to 0.22.2** (from 0.22.1; `requirements.txt` pin and
  `pyproject.toml` minimum). Each accepted battery dispatch is now logged at
  WARNING (action, watts, duration), and the library documents dispatch as use
  at your own risk (jasonacox/pypowerwall#446).

**Added:**
- **Battery dispatch safeguards in the Console.** Every dispatch (charge,
  discharge or 0 W) asks for confirmation, showing its risks, and the result
  says when it is expected to end. Console durations are capped at 4 hours
  (the API still accepts up to 86400 seconds). The panel shows one caution
  line, with the full risks behind an info icon. (#185)
- **"Use at your own risk" warning** for battery dispatch in README and API.md. (#185)

**Fixed:**
- **Battery dispatch success needs the gateway's acknowledgement for that
  command** (matching power and duration, or `resume_battery_operation:
  true`). Any other non-error reply was reported as success. (#185)

### [0.13.0] - 2026-10-26

Local battery dispatch from the API and the Console, a FleetAPI HTTP/1.1
setting, MQTT grid voltage and current, and pypowerwall 0.22.1. No existing
behavior changes.

**Added:**
- **Local battery dispatch** - authenticated `POST /control/dispatch`
  (`power_watts`, `duration_seconds`) and `POST /control/resume`, JSON or the
  proxy's form fields, for timed battery power over the local v1r connection.
  Positive watts discharge, negative watts charge; durations are 1-86400
  seconds, and the gateway returns to its configured mode when one ends. Always
  local, even in hybrid cloud mode, and serialized with every other write
  under the gateway write lock, including across timeouts. `/control/status`
  gains `battery_dispatch` (the default gateway's live v1r connection, no
  gateway I/O). The Console's Control card gets a **Battery Dispatch** panel
  that asks for confirmation before a discharge. **A dispatch overrides the
  backup reserve and the export setting:** on a Powerwall 2 (Backup Gateway 1)
  a discharge with the reserve at 100% and export `pv_only`/`never` still ran
  and exported. Validated on Powerwall 2 through this server (discharge,
  charge throttling, `0` W hold, resume) and on Powerwall 3 through
  pypowerwall; README/API.md list what isn't verified yet. Thanks
  @longzheng, tested by @BJReplay. (#180)
- **`PW_FLEETAPI_HTTP` setting** - `1.1` forces HTTP/1.1 for all Tesla
  FleetAPI requests (default: HTTP/2), an escape hatch for the intermittent
  HTTP/2 connection-reuse errors (`COMPRESSION_ERROR`, h2 state errors) seen on
  some sites (jasonacox/pypowerwall#436). `/stats` reports it under `config`,
  as the proxy does. Thanks @jasonacox-sam. (#181)
- **MQTT grid voltage and current** - `{prefix}/{gw}/grid_voltage` (V) and
  `{prefix}/{gw}/grid_current` (A) from the site CT averages in
  `/api/meters/aggregates`, also in the `status` JSON, with Home Assistant
  Grid Voltage and Grid Current sensors. No new gateway requests. A gateway
  that doesn't report a value gets neither the topic nor the entity. On TEDAPI
  the current is grid power divided by voltage, so it is signed like grid power
  (negative = exporting); the Powerwall 2 local API passes through the
  gateway's value. Thanks @jasonacox-sam, requested by @ChrisJ60. (#179, #177)

**Changed:**
- **pypowerwall upgraded to 0.22.1** (from 0.21.0; `requirements.txt` pin and
  `pyproject.toml` minimum). Library changes that reach server users:
  - The battery dispatch methods the endpoints above use
    (jasonacox/pypowerwall#440).
  - TEDAPI `/api/system_status` on Powerwall 2 fills
    `instantaneous_max_charge_power` and `instantaneous_max_discharge_power`,
    which were `0`, and `/vitals` `TEPOD--` blocks carry
    `POD_available_charge_power` and `POD_available_dischg_power`
    (jasonacox/pypowerwall#429).
  - FleetAPI: concurrent identical requests share one in-flight request, and
    Tesla's 429 retry guidance opens a shared backoff window instead of a
    request storm (jasonacox/pypowerwall#436).

### [0.12.0] - 2026-10-19

The server now answers the legacy proxy's API the way the proxy does, so a
proxy client such as Powerwall-Dashboard can switch to it unchanged
(jasonacox/Powerwall-Dashboard#878). Four changes are visible to existing
server users; read **Changed** before upgrading: FleetAPI selection from the
auth files, the `/soe` level and `/freq` syncing value, the `PW_NEG_SOLAR`
default, and when the hybrid cloud login starts.

**Added:**
- **The proxy's control API** — `GET /control/reserve`, `/control/mode`,
  `/control/grid_charging`, `/control/grid_export` and `/control/max_backup`
  read the current settings without a token, and `POST /control/<name>`
  takes the proxy's form-encoded `value=...&token=...` (plus the `mode` and
  `level` companions; an empty `value` reads), with the proxy's
  `{"error": ...}` / `{"unauthorized": ...}` responses. Clients written for
  the proxy, such as Powerwall-Dashboard's `tools/switch-mode`, work
  unchanged. The JSON API takes the same bodies as before; a body that isn't a
  JSON object still gets FastAPI's `422`. (#172)
- **Max backup (storm watch) control** — `POST /control/max_backup` with a
  duration (60 to 4294967295 seconds) or `cancel` schedules or cancels a manual
  backup event, and `GET /control/max_backup` lists backup events (cached 30
  seconds), as
  in the proxy. Needs the TEDAPI v1r transport. All max_backup operations are
  serialized, and the writes share the gateway write lock. (#172)

**Changed:**
- **Behavior change: with no `PW_HOST`, a `.pypowerwall.fleetapi` file in
  `PW_AUTH_PATH` selects FleetAPI**, as the proxy does, even when `PW_EMAIL`
  is set and `.pypowerwall.auth` is also there. Those setups used to run Cloud
  mode (the owner API); FleetAPI is a different API with its own rate limits.
  The startup log says which file chose the mode. To stay on Cloud, remove the
  FleetAPI file or configure the gateway in `PW_GATEWAYS` with
  `"fleetapi": false`. (#170)
- **Behavior change: legacy endpoints return what the proxy returns**, so
  proxy clients such as Powerwall-Dashboard's Telegraf can switch to the
  server unchanged (#167):
  - `/soe` `percentage` and `/json` `soe` are the raw gateway battery level,
    as in the proxy. They were the Tesla app scaled level. `raw_percentage`
    and `soe_raw` are unchanged, and the scaled level stays at
    `/api/system_status/soe`. Clients that read the scaled value from `/soe`
    should use `/api/system_status/soe`.
  - `/freq` `grid_status` is `-1` while the grid is syncing and `null` when
    unknown (it was `0`, which reads as a grid outage).
- **Behavior change: `PW_NEG_SOLAR` now defaults to `yes`**, the proxy's
  default, so `/aggregates`, `/csv`, `/json`, MQTT and the Console report the
  meter's solar and home values as the proxy does. With the old default
  (`no`), negative solar (a few tens of watts overnight while the inverters
  idle) was set to 0 and added to home load. If you didn't set
  `PW_NEG_SOLAR`, you may now see small negative solar readings at night and
  slightly lower home load. Daily solar totals in the history are unchanged
  (they already ignore negative solar). Set `PW_NEG_SOLAR=no` to keep the old
  behavior. (#167)
- **Behavior change: the hybrid cloud connection starts only when it is
  wanted**, like the proxy: with `PW_CONTROL_SECRET` (writes need it) or the new
  `PW_CLOUD_HYBRID=yes`. It used to start for any local gateway with
  `PW_EMAIL`, so Powerwall 2 local setups, whose login needs an email, opened
  a Tesla cloud session and logged retry warnings they never asked for. If you
  run Basic LAN with `PW_EMAIL` and no control secret to see the
  cloud-sourced mode and reserve, set `PW_CLOUD_HYBRID=yes`. Control setups
  (`PW_CONTROL_SECRET` set), Cloud and FleetAPI are unchanged. `/stats`
  reports the setting under `config`. (#169)

**Fixed:**
- **Powerwall 2 with both passwords on a LAN address no longer falls into
  SolarOnly fallback** — `PW_HOST` (not `192.168.91.1`) + `PW_PASSWORD` +
  `PW_GW_PWD` has no TEDAPI client (pypowerwall's local client only starts
  TEDAPI at the gateway's WiFi address), but the TEDAPI probe counted that as
  a lost connection: the gateway showed fallback mode and was rebuilt every
  1–5 minutes, opening a new login each time. The probe now runs only for
  gateways that get TEDAPI (an RSA key, a gateway password without a customer
  password, or both at `192.168.91.1`), and `/stats` reports `tedapi` the same
  way before the first poll. (#173)
- **`PW_SITEID` works for local gateways that fail over to the cloud** — it
  was passed as a string on the local path, so the cloud client couldn't find
  the site; it's an integer on all three connection paths now. (#173)
- `/stats` reports `PW_LOCAL_FIRST` under `config`; `/pw/version` reports
  `vint` 0 (not null) for an unparseable firmware version; the connect log
  names the live connection when failover lands elsewhere; the cloud-control
  retry logs once per round. (#173)
- **The Console and `/stats` show the connection in use** — pypowerwall's
  failover can move a connection off its configured mode (FleetAPI to Cloud,
  local to Cloud), but the Console and `/stats` (`mode`, `fleetapi`,
  `cloudmode`, `tedapi`, `basiclan`) kept reporting the configuration. They
  now report the live connection, recorded on every poll; `/api/gateways/`
  has it as `data.connection_mode`. Before the first poll they show the
  configuration. (#170)
- **FleetAPI works with the single-gateway settings**, as in the proxy: with
  no `PW_HOST`, `.pypowerwall.fleetapi` in `PW_AUTH_PATH` selects FleetAPI
  (before Cloud), and `.pypowerwall.auth` selects Cloud, supplying the email
  when `PW_EMAIL` is empty. FleetAPI used to need a `PW_GATEWAYS` entry; a
  proxy-style FleetAPI setup tried the owner Cloud API and never connected.
  (#170)
- **Powerwall 2 local mode gets the full local API** — `PW_HOST` +
  `PW_PASSWORD` without a gateway password was always treated as Powerwall 3
  Basic LAN, which skipped vitals, alerts, status, firmware, site name,
  mode, reserve and system status (so `/pod` lost pack energy and reserve).
  The server now tells them apart on connect: a gateway that answers
  `/api/status` is polled in full, like the proxy's local mode; one that
  doesn't is Basic LAN as before. That decision is re-checked (after 5
  minutes, then doubling up to every 6 hours) so a Powerwall 2 whose status
  request failed once still gets full polling. The TEDAPI probe runs only for
  gateways configured for TEDAPI, and `/stats` reports `tedapi: false` for
  local and Basic LAN gateways. (#170, #173)
- **A proxy `pypowerwall.env` no longer stops the server from starting** —
  boolean and integer settings that the proxy took now parse instead of
  failing startup with a validation error: an empty value (`PW_DEBUG=`,
  `PW_CACHE_EXPIRE=`) means the default, surrounding spaces and an inline
  ` # comment` are ignored (plain `docker run --env-file` passes comments
  through), `t`/`f` and whole-number decimals (`8675.0`) parse as before,
  `PW_HTTPS=http` is accepted (and reads as `no`: this server serves plain
  HTTP), and an unrecognized value logs a warning and uses the default.
  String settings such as passwords are used exactly as given. (#171, #173)
- **`PW_NEG_SOLAR=no` no longer crashes on a missing reading** — a solar or
  load meter reporting `instant_power: null` raised a `TypeError` on every
  poll and marked the gateway offline. The multi-gateway totals
  (`/api/aggregate/*`, the Console's live stream) count a missing reading as 0.
  Reported by @Stephen2615 (#72, #167)
- **`/csv`, `/csv/v2` and `/json` treat missing power readings as 0**, as
  the proxy does, instead of returning HTTP 500. `/csv/v2` truncates the
  reserve like the proxy (19.9 → 19). `/battery` and `/pw/power` no longer
  return HTTP 500 when a meter block is missing, and the `/pw/<meter>` routes
  return `{}` for it. (#167)
- **Control writes never overlap** — a write that timed out, or whose request
  was cancelled, kept running in its worker thread but released the write
  lock, so the next write could reach the site while it was still in flight.
  Every write (local, cloud, MQTT) now holds the lock until the library call
  finishes; only islanding and max backup did after a timeout. A write sent
  while a timed-out one is still running waits for it within its own
  timeout, and is not sent if that runs out first. (#174)
- **`PW_LOCAL_FIRST` skips the local write when the gateway's last poll
  failed** (or before the first poll): the write takes the usual path (cloud
  first when configured) instead of a LAN write that would time out. Before,
  only a tripped WiFi failover did this. (#174)
- **History writes no longer hold up polling** — the poll queues each sample
  and moves on; it used to wait up to 5 seconds per sample for the database
  write. (#174)
- **MQTT discovery keeps each battery on its own Home Assistant device** when
  a snapshot omits the battery's serial, using the serial last reported for
  it. (#153, #174)

### [0.11.1] - 2026-10-18

**Fixed:**
- **`/version` matches the proxy** — `vint` now uses pypowerwall's
  `parse_version`, as the proxy does: firmware `26.26.11` gives `262611`
  (it was `2626`, dropping the patch level, and `23.44.0` gave `2344` instead
  of `234400`). With no firmware version, `/version` returns
  `{"version": "SolarOnly", "vint": 0}` like the proxy (it returned
  `"Unknown"`). `/pw/version` gets the same `vint` fix and keeps `"Unknown"`.
  Found comparing the server with the proxy for the Powerwall-Dashboard
  switch (jasonacox/Powerwall-Dashboard#878).

### [0.11.0] - 2026-10-18

**Added:**
- **`PW_FAILOVER` setting** — exposes pypowerwall's `failover` option
  (default `yes`). Set `PW_FAILOVER=no` to pin the configured transports: the
  v1r leader stays on the wired LAN instead of switching to `PW_WIFI_HOST`, a
  failed request returns no data instead of being rerouted, and a local
  connection never falls back to FleetAPI or Cloud mode. `/stats` reports it
  under `config`. Requested by @BJReplay (jasonacox/pypowerwall#402).
- **Home Assistant: one device per Powerwall** — each battery's entities
  (capacity, charge, per-unit temperature and fan sensors) are now grouped
  under their own HA device named `Powerwall {serial}` and keyed by serial,
  linked to the gateway device via `via_device`. Entity `unique_id`s and
  state topics are unchanged, so existing entities keep their entity IDs
  and history. Their display names change to follow the new device, e.g.
  "Default Gateway Battery 1 Capacity" becomes "Powerwall TG… Capacity".
  (#153)
- **Cloud-control retry with backoff** — when the hybrid cloud-control
  connection cannot be established at startup (Tesla cloud unreachable,
  first-setup token exchange failing), the server now retries with
  exponential backoff (60 s doubling up to 300 s) instead of leaving
  control unavailable until a restart. An attempt counts only when it
  yields a connected cloud or FleetAPI connection. (#156)
- **`PW_LOCAL_FIRST` (opt-in, default `no`)** — with `PW_LOCAL_FIRST=yes`, reserve/mode/grid control writes (HTTP and MQTT) try a confirmed local v1r transport first while its LAN is up and a local connection exists — so the LAN-up / internet-down case keeps working, where local writes are the only path observed to confirm synchronously. Otherwise the write runs unchanged through the normal dispatch (cloud first when configured). Any dispatched local attempt — success, timeout or library error — is final and never followed by a second write, since a timed-out write may still have been applied. Default `no` keeps the historical behavior. Islanding is untouched (always local v1r). (issue #149)

**Docs:**
- **API reference (`API.md`)** — one reference for every environment variable,
  config file field and route: defaults, the connection modes each setting
  applies to, proxy-compatible names, auth requirements, the control write path
  and islanding, and safe-default behavior. It also lists the proxy variables
  the server accepts but ignores. A test fails when a setting or route is added
  without an API.md entry. The README's endpoint list now points to it.

**Fixed:**
- **History samples survive storage wait timeouts** — Slow SQLite writes no longer lose accepted power, temperature or fan records when polling's five-second wait expires. Accepted writes finish in order, with up to ten seconds to drain on shutdown. Storage status reports pending and rejected writes.
- **TEDAPI recovery no longer misses a connection that drifted to cloud
  reads** — a recovery `connect()` that timed out during a gateway reboot
  could leave pypowerwall's failover active: the connection stayed on cloud reads
  (`pw.tedapi` unset, mode "cloud") while the TEDAPI probe skipped it
  silently, holding a gateway on cloud data for hours after a
  firmware-update reboot. The probe now runs for every local TEDAPI
  gateway (PW3 Basic LAN stays exempt — it has no TEDAPI client), counts
  a connection that left TEDAPI mode as a failed probe with a warning
  naming the mode, and enters SolarOnly fallback after the usual
  threshold. Recovery builds a fresh connection the same way startup
  does and swaps it in only when it comes up in TEDAPI mode and reports
  a version — the drifted object cannot recover via `connect()`, since
  pypowerwall restores the configured mode only when every mode fails
  (jasonacox/pypowerwall#366) — and the existing connection keeps
  serving until a replacement is verified. (#156)
- **Docs: v1r follower Powerwalls need `PW_WIFI_HOST`** — the README said `PW_WIFI_HOST` defaults to `192.168.91.1`; it isn't set by default, and without it v1r shows only the leader Powerwall. The README now says to set it to the gateway's WiFi access point for multi-Powerwall sites, and its v1r examples use the wired LAN IP (`10.42.1.x`) for `PW_HOST` instead of the WiFi address. The startup warning names `192.168.91.1` instead of `<gateway-ip>` (#157).
- **`/stats` reports the real `PW_NEG_SOLAR`** — `config.PW_NEG_SOLAR` was always `true`; it now shows the setting (default `no`).
- **`/stats` masks the top-level `siteid` and `cf`** — `config` already masked `PW_SITEID` and `PW_CACHE_FILE`, but the proxy-compatible top-level `siteid` and `cf` (the cache file path under `PW_AUTH_PATH`) were readable on this unauthenticated route. Both keys stay, masked the same way.
- **`PW_SITEID` applies to Cloud and FleetAPI gateways** — it was passed to local and hybrid connections only, so a Cloud or FleetAPI gateway on a multi-site account used the site saved by `pypowerwall setup` (or the first site) instead.

**Changed:**
- **pypowerwall upgraded to 0.21.0** (from 0.20.0; `requirements.txt` pin and `pyproject.toml` minimum). Library changes that reach server users:
  - Powerwall 2 per-Powerwall vitals: lifetime charged and discharged energy, inverter state and heatsink temperature, `THC_State` and the `SYNC_*` values, which were `null` (jasonacox/pypowerwall#416). Powerwall 3 sites with a SYNC device report `SYNC_ExternallyPowered` / `SYNC_SiteSwitchEnabled` as `false` instead of `null`.
  - TEDAPI `/api/system_status` fills `max_charge_power`, `max_discharge_power` and `max_apparent_power` the way the gateway's local API reports them, and `inverter_nominal_usable_power` where the inverters report it (jasonacox/pypowerwall#423).
  - `Powerwall.connect()` starts from the configured mode after a failover, so a reconnect tries local again first (jasonacox/pypowerwall#425).

### [0.10.0] - 2026-10-11

**Added:**
- **Reserve hold (`reserve_hold`) — set backup reserve to the current SoC without a prior read:** `POST /control/reserve_hold` with `{}` (authenticated like the other control routes, default gateway like `reserve`) reads the SoC from a live poll and calls `set_reserve()` with the value rounded down; unknown or stale SoC fails closed with 503 (never 0). MQTT: `pypowerwall/{gw}/control/reserve_hold/set` with `{}` plus a Home Assistant `Hold Battery` button — shares Bit `1` with reserve, so anyone with that bit gets the new button on upgrade and `31` still means all. To release a hold, set the reserve back with `POST /control/reserve` or the Backup Reserve number. Tesla caps the backup reserve at 80%, so a hold above 80% charge sets 80%.
- **MQTT: per-battery capacity and charge** — each battery block now publishes `{prefix}/{gw}/batteries/{n}/capacity` and `{prefix}/{gw}/batteries/{n}/charge` (Wh) plus a `{prefix}/{gw}/batteries` JSON summary, with matching Home Assistant sensors, so individual battery degradation can be tracked instead of just the site aggregate. Battery numbering follows the gateway's block order and survives a block temporarily going silent, and only measurements the gateway actually reports are announced. (#150)
- **Gateway uptime and Installed, Commissioned and Restarted dates on the Console** — the System Health card shows the gateway's uptime next to the server's, and when the system was installed (cloud/FleetAPI), the batteries commissioned (TEDAPI) and the gateway last restarted (TEDAPI with a Backup Gateway), as plain dates (hover over Restarted for the exact time). Each appears only when the gateway reports it. `/api/status` passes through the library's `battery_commission_date` / `installation_date`.

**Fixed:**
- **`/api/site_info` returns real values** — it was built from `/api/system_status` keys that don't exist there, so energy/power ratings, meter limits, panel current and the grid code were always `null`, and the timezone came from the server's settings. It now returns pypowerwall's `/api/site_info` (the gateway's own response, or built from its config), refreshed every 5 minutes, falling back to the old response when that isn't available.

**Changed:**
- **pypowerwall upgraded to 0.20.0** (from 0.19.0; `requirements.txt` pin and `pyproject.toml` minimum). Library changes that reach server users:
  - Powerwall 3 battery health in vitals: lifetime kWh discharged, capacity average, cycle counters, and rapid-shutdown and battery-aggregate detail (jasonacox/pypowerwall#421).
  - `/api/status` `start_time` and `up_time_seconds` now say when the gateway last started (TEDAPI sites with a Backup Gateway), or `null` where that isn't known; `git_hash` is filled (jasonacox/pypowerwall#419).
  - TEDAPI `/api/site_info` is filled (jasonacox/pypowerwall#420), and `/vitals` PVAC blocks no longer pick up `PVS_String*_Connected` after a `/strings` call (jasonacox/pypowerwall#414).
  - Interactive Tesla login and Fleet API setup no longer print tokens to the console (jasonacox/pypowerwall#417).

### [0.9.1] - 2026-10-10

**Fixed:**
- **Power Flow works behind HTTPS proxies that rewrite forwarded headers** — the Power Flow page built its API address from the `X-Forwarded-*` headers. Behind Cloudflare Tunnel or Zero Trust in front of nginx (`X-Forwarded-Proto $scheme`), an `https://` page got an `http://` address, the browser blocked every data call and the animation stayed blank. The address is now a path (`/api`, or `{PROXY_BASE_URL}/api`), so the browser uses the same scheme, host and port it loaded the page with, as the pypowerwall proxy does. Existing proxy setups keep working. Thanks @Nexarian (#140)
- **Console status no longer flashes red when you come back from the API docs** — going Back restored the page as you left it, including the live connection the browser had closed, so the status banner showed disconnected until it reconnected. The Console now closes that connection quietly when you leave and reconnects as soon as you return; a real disconnect still shows red. Thanks @erikgieseler (#142)

**Changed:**
- **pypowerwall upgraded to 0.19.0** (from 0.18.2; `requirements.txt` pin and `pyproject.toml` minimum). Docker images now ship pypowerwall 0.19.0. The server uses only the library's public API and keeps its default `failover=True`, so behavior changes only where the library fixed something. Library changes that reach server users:
  - Wi-Fi Tesla Remote Meter (`trm_wifi`) sites are recognized, and `/api/meters/aggregates` holds the last solar reading through short `SolarMeterComms` dropouts instead of dropping solar to 0 (jasonacox/pypowerwall#400).
  - A poll no longer fails when the gateway reports a voltage but no power for a location, or returns config with `meters`/`vin` null right after a restart. A failed poll looked like a dead link and triggered reconnects (jasonacox/pypowerwall#400, jasonacox/pypowerwall#412).
  - v1r with a WiFi fallback host: after the LAN recovers, the gateway's native API (lifetime energy counters) goes back to the LAN instead of staying on WiFi (jasonacox/pypowerwall#401).
  - Solar-only gateways: `get_reserve()` returns no value instead of raising, so the poll still collects time remaining (jasonacox/pypowerwall#406).
  - The library's protobufs are namespaced, so it can be imported in the same Python process as other Tesla protobuf libraries such as Home Assistant's Teslemetry integration (jasonacox/pypowerwall#410).

### [0.9.0] - 2026-10-04

**Added:**
- **MQTT: Home Assistant controls (opt-in)** — set `MQTT_CONTROLS` to let Home Assistant (or any authorized MQTT client) change backup reserve (`1`), operating mode (`2`), grid charging (`4`) and grid export (`8`), and take the system off grid or reconnect it (`16`, v1r only, needs its own bit: `15` enables everything else). Commands go to `{prefix}/{gw}/control/{control}/set` and the matching entities are auto-discovered, but only those the gateway can run (cloud, FleetAPI, the hybrid cloud connection or v1r). Each command runs on exactly one connection, islanding counts only when the gateway acknowledges it, bursts collapse to the latest value, retained commands are never replayed, and every applied command is logged with gateway, value and connection. The default `0` keeps MQTT monitoring-only (a value outside `0`-`31` is logged as an error and treated as `0`), and controls also need `PW_CONTROL_SECRET` plus `MQTT_USERNAME`/`MQTT_PASSWORD`. `PW_CONTROL_SECRET` is never sent over MQTT, so the broker must reject anonymous clients and restrict the control topics; MQTT.md has a Mosquitto example. Thanks @erikgieseler (#115)

**Fixed:**
- **Hybrid cloud connection honors `PW_SITEID`** — the shared cloud connection used for control writes alongside a TEDAPI gateway now uses the configured site on multi-site Tesla accounts instead of the account's first site. (#115)
- **Console Control card spacing** — the Authorization Token panel no longer touches the Operating Mode and Battery panels below it. Thanks @erikgieseler (#115)
- **Console no longer zooms out on phones** — since the Temp and Fans columns (0.7.0, #119), the Powerwall Status table was about 800px wide, so phone browsers widened the whole page to fit it and showed the Console zoomed out. At 900px and below the table now scrolls sideways inside its card, with slightly tighter cells and each value on one line; the page itself fits the screen at 320–430px. The Temp/Fans detail cards still open on tap or hover below their cell and stay on screen, including for a cell partly scrolled out of view. Applies to both the single-gateway and multi-gateway views. Wider screens are unchanged and the same data is shown. (#135)

### [0.8.0] - 2026-10-03

**Added:**
- **History page (`/history`)** — look up daily energy for any date range (1 hour to all stored history): range totals (solar, best solar day, home, battery in/out, grid import/export, self-powered %), a per-day chart with series toggles, a table and CSV download; on the 1h/6h/24h ranges it shows the console's Energy Trend chart instead (solar, home, battery and grid kW plus battery level % on a right axis). It opens at 24h, or at the last range preset picked in that browser. The range, gateway, selected Powerwall (`pw=`) and switched-off series (`hide=`) are kept in the URL for bookmarking. It has the Console's header, including **Cards** (show or hide the energy card and each chart card, saved per browser) and **Kiosk** (`?kiosk=1`), shared by both pages in `app/static/js/page.js` / `app/static/css/page.css`. Linked from the console header and the Daily Energy card. Charts are drawn on canvas with no external libraries, so the page works without internet access. (#130)
- **Powerwall temperature and fan history** — the time-series store now records each Powerwall's battery pack max/min, shunt and inverter ambient temperatures (Powerwall 2 ambient too) and inverter fan speed (rpm) and duty cycle (%) (Powerwall 2/+: fan actual and target rpm) once a minute by default, from data each poll already fetches. Signals are stored as generic per-device series named by the shared registry in `app/core/signals.py` (the same metric ids as the MQTT sensors), so adding one needs no schema change, with a daily low/average/high kept long-term. New settings `PW_TIMESERIES_SIGNAL_RETENTION` (default `30d`; `-1` stops recording) and `PW_TIMESERIES_SIGNAL_INTERVAL` (default `60s`; minimum `30s`). The History page draws one chart card per signal group from the catalog (a new metric or group needs no page change), each with a Powerwall selector (All / PW1 / PW2 …, one unit at a time to cut clutter), 1h/6h ranges for fine detail (steps down to the sample interval), a °C/°F switch and low/average/high for the range. `PCH_heatsinkTemp` is not recorded since it reads a constant on current firmware. (#130)
- **Time-series API** — `GET /api/timeseries/daily` accepts `start`/`end` (`YYYY-MM-DD`) for any range of days; new `GET /api/timeseries/signals` and `GET /api/timeseries/signal_trend`; `/api/timeseries/status` reports signal sample counts and settings. History reads run on their own read-only SQLite connection, so a long query never delays recording. (#130)
- **MQTT: per-unit Powerwall temperature and fan sensors** — each Powerwall unit's temperature and fan readings are published over MQTT keyed by unit serial, with matching Home Assistant auto-discovery sensors: `devices/{serial}/temperature/{pack_max,pack_min,shunt,ambient,controller}` (°C) and `devices/{serial}/fan/{a,b}/{rpm,duty}` (PW3) or `devices/{serial}/fan/{rpm,target_rpm}` (PW2/2+), plus a full per-unit JSON topic. Only signals each unit actually reports are discovered (no unavailable entities for missing hardware). Sources are the existing `vitals` poll plus the `get_fan_speeds()` cache — no new gateway calls. Signal names, ids and extraction live in a new shared registry, `app/core/signals.py`, so MQTT and the history store (upcoming) use one vocabulary. Available in TEDAPI modes (Basic LAN skips vitals); absent in cloud-only mode. (#133, #134)

**Fixed:**
- **One header for the Console and History** — both pages share the same menu (Console, History, Power Flow, API Docs, Gateways API, GitHub, Cards, Kiosk), version badge, page width and scrollbar, from shared `app/static/js/page.js` and `app/static/css/page.css`, so nothing moves when switching pages. The Console's card visibility, kiosk mode and URL parameters work as before. (#130)
- **Console Energy Trend: shared chart code** — the chart now lives in `app/static/js/charts.js` (with `app/static/css/charts.css`), shared with the History page; tick labels fall on the hour, legend buttons report their state to screen readers, it also gains sharper rendering on high-DPI screens and tap-to-inspect on touch screens. (#130)
- **Console Energy Trend: overlapping axis labels** — when battery or grid power goes negative, the kW label nearest the zero line no longer prints on top of the "0" label. (#130)

**Upgrade note:**
- Temperature and fan recording is on by default. At the default 60s interval and 30-day retention it grows the time-series database by about 12 MB per Powerwall 3 (energy history alone is about 1.5 MB). Set `PW_TIMESERIES_SIGNAL_RETENTION=-1` to turn it off; existing samples still age out. (#130)

### [0.7.1] - 2026-09-27

**Fixed:**
- **Cloud-control fallback no longer logs grid-getter errors** — when the hybrid cloud-control connection (cloud auth + FleetAPI both failing) degrades to pypowerwall's local client, `get_grid_charging()`/`get_grid_export()` are unsupported stubs that logged an ERROR on every poll cycle. All four cloud-control grid-getter call sites (including the Basic LAN supplementary reads) are now gated on the grid-controls support check, silencing the repeat of the #114 log spam via the cloud-control path. (#114, #129; follow-up to #117)

### [0.7.0] - 2026-09-26

**Added:**
- **MQTT: grid and backup sensors** — four new Home Assistant auto-discovery entities, published under `{prefix}/{gw}/` and included in the `status` summary JSON: `grid_connected` (binary sensor, `connectivity`, derived from `grid_status == "UP"`), `grid_charging` (binary sensor, generic On/Off), `grid_export` (`battery_ok`/`pv_only`/`never`, text sensor) and `time_remaining` (hours, `duration`). Like the existing optional topics, each is published only while its value is available, and the retained value persists until the gateway's `availability` goes offline. Existing topics, payloads and entity IDs are unchanged. Thanks @erikgieseler (#113)
- **Powerwall temperatures in the console** — the Powerwall Status table gains a **Temp** column showing each battery's hottest pack reading. Hovering, tapping or keyboard-focusing it opens a card with the full breakdown: pack max, pack min, current shunt, and inverter enclosure ambient (expansion packs show the three pack readings; they have no inverter). A warning line appears only when the battery reports over-temperature events. Powerwall 2 rows show the thermal-controller ambient. Works in both the single-gateway and multi-gateway views, matched to rows by battery serial like `/pod`. The inverter heatsink signal is deliberately not shown: it reads a constant on current firmware. (#119)
- Powerwall 3 temperatures come from pypowerwall 0.17.4 and later (jasonacox/pypowerwall#390; pinned 0.18.2 since 0.6.7). In cloud or basic-LAN modes, or on firmware without the signals, the column is simply hidden; a failed `/vitals` fetch never affects the rest of the panel. No API changes: the single-gateway view reads the existing `/vitals` alongside `/pod`.
- **Powerwall fans in the console** — the Powerwall Status table gains a **Fans** column next to **Temp**. It shows each unit's fastest fan in rpm, and hovering, tapping or keyboard-focusing it opens a card with every fan: Powerwall 3 shows fans A and B with measured rpm and drive duty cycle (%), and Powerwall 2 shows the fan's actual and target rpm. Expansion packs have no inverter, so they show `--`. The data comes from the same `/vitals` read as the Temp column (no new request), matched to rows by battery serial, in both the single-gateway and multi-gateway views. The column is hidden when no unit reports a fan reading (cloud or basic-LAN modes, or firmware without the signals; PW3 fans need pypowerwall 0.18.2, pinned since 0.6.7). The Temp and Fans cells share one hover-card style (`.pw-detail`). (#119)
- **MQTT: Tesla Remote Meter data** — wireless CT remote meters (config.json meter type `trm_mb`, surfaced by pypowerwall as `TRM--<din>` vitals blocks) are published per CT as `{prefix}/{gw}/meters/remote/{din}/ct{n}/{voltage,current,power,energy_imported,energy_exported}` (lifetime energy in whole Wh, converted from Tesla's watt-seconds) plus a full per-CT JSON topic, with matching Home Assistant auto-discovery sensors (`entity_category: diagnostic`). Needs a TEDAPI mode (Basic LAN skips vitals); absent when no remote meter is configured. Thanks @dailow (#118)
- **Tesla tariff API** — `GET /api/tesla/tariff_rate` reads the site's utility tariff from the Tesla cloud (cached for 5 minutes, last good value served if a refresh fails), and authenticated `POST /api/tesla/time_of_use_settings` updates the Time-of-Use tariff (body `{"tou_settings": {...}}` with Tesla's v2 `tariff_content_v2`; only `tou_settings` is sent to Tesla). Works in hybrid mode (cloud control) and on cloud or FleetAPI gateways; other modes return 503. Uses pypowerwall's `get_tariff()`/`set_tariff()` (jasonacox/pypowerwall#382, in the 0.18.2 pin), and writes are serialized with the other control writes. These routes are server-only: the pypowerwall proxy doesn't have them. Thanks @nesys (#110)
- **Console card visibility and kiosk mode** — a **Cards** menu in the console header shows or hides each card; the remaining cards in a row widen to fill it. **Kiosk** hides the header and the status banner (the banner stays visible while disconnected, so a wall display never shows frozen data without a warning) and tightens the margins; faint **Cards** / **Exit kiosk** buttons in the top-right corner appear on hover, tap or keyboard focus, and Esc exits (unless a dialog is open). Choices are saved per browser (`pw_console_hidden_cards`, `pw_console_kiosk`). URL parameters configure a kiosk browser without saving anything: `/console?kiosk=1&hide=alerts,gateways,mqtt`. Thanks @KC333555888 (#121, discussion #90)

**Fixed:**
- The Powerwall Status card now stacks above the cards below it, so a popover near its bottom edge isn't painted underneath the next card (each card's `backdrop-filter` creates its own stacking context). (#119)
- **MQTT: late-reported sensors are discovered** — Home Assistant discovery used to be sent once per connection from the first poll, so solar-string sensors (and now remote-meter sensors) were never discovered if that poll lacked the data, e.g. when its vitals or strings fetch timed out. Discovery is now re-sent when a poll reports strings or remote-meter CTs not announced yet, and never re-sent for data that only goes missing. (#118)

### [0.6.7] - 2026-09-26

**Added:**
- **Powerwall 3 fans in `/fans/pw`** — ported from pypowerwall proxy t104 (jasonacox/pypowerwall#398) with the same keys and order. Each Powerwall 3 inverter reports two fans (A and B), numbered after any Powerwall 2/+ fans, leader first (as in `/pod`). `FANn_actual` is the measured RPM (`PCH_FanSpeed_A`/`_B`). `FANn_target` is `null` because PW3 has no target-RPM signal, and the new `FANn_duty` is the fan drive duty cycle in percent (`PCH_FanDuty_A`/`_B`). This ships with the pypowerwall 0.18.2 upgrade below, which adds PW3 fans to `get_fan_speeds()`; the upgrade alone would have made a PW3 system return all-null `FANn_actual`/`FANn_target` in follower-first order instead of `{}`. `/fans` passes the new `TEPINV--<din>` objects through unchanged. Powerwall 2/+ output is byte-identical.

**Fixed:**
- **Islanding "in progress" race on Python 3.13** — a completed islanding command could still be reported as in progress for one event-loop iteration after `local_control()` returned. The in-flight marker was cleared by a done-callback, which asyncio runs on a later loop iteration, and on Python 3.13 the call returns before that. An immediate follow-up command could then be refused with "An islanding command is still in progress" (with the cooldown disabled via `PW_ISLANDING_COOLDOWN=0`), and `tests/test_islanding.py::test_local_control_raises_cooldown_error` failed on 3.13. "In progress" now means the dispatched command hasn't finished (`not future.done()`), independent of callback timing. New regression tests build the exact 3.13 state directly, so they catch it on every Python version. Docker images (Python 3.12) were not affected.
- **Grid charging/export polling no longer spams ERROR logs on plain local connections** — the poll loop now skips `get_grid_charging()` / `get_grid_export()` for connection modes where those getters are unimplemented local stubs that log an ERROR on every call (e.g. local-only setups after upgrading to 0.6.6). Cloud/FleetAPI and TEDAPI v1r/full connections still poll and cache the values, and hybrid setups keep the cloud fallback. `GET /api/operation` output is unchanged (null when there is no source; hybrid falls back to cloud). (#114)
- **Powerwall 2 on v1r no longer shown as Powerwall 3** — the Console's Health card showed `TEDAPI v1r (PW3)` (and powerflow the PW3 image) for Powerwall 2 systems paired over v1r, because the library's `pw3` flag describes the v1r transport, not the hardware. `pw3` is now derived from the TEDAPI config's battery blocks (type `Powerwall3*`/`LFPV`, or a `1707000` part number) in every TEDAPI mode, remembered per gateway so a failed config read doesn't reset it, and the Health card shows `TEDAPI v1r (PW2)` or `(PW3)`. `/stats` `pw3` stays a bool, except `null` while a v1r gateway's hardware isn't known yet (the first poll), when the label reads plain `TEDAPI v1r`. The islanding control is unchanged: it depends on the v1r transport, which the library supports on Powerwall 2 and 3. Thanks @erikgieseler (#112)

**Changed:**
- **pypowerwall upgraded to 0.18.2** (from 0.17.3; `requirements.txt` pin and `pyproject.toml` minimum). Docker images now ship pypowerwall 0.18.2. The server keeps the library's default `failover=True`, so connection behavior only changes where the library fixed it. Library changes that reach server users:
  - Powerwall 3 temperatures (jasonacox/pypowerwall#390) and fan signals (jasonacox/pypowerwall#398) in `/vitals`, `/temps`, `/temps/pw`, `/fans` and `/fans/pw` on TEDAPI (V2024_06 query set), and `/temps/pw` numbering that stays aligned with `/pod` when a battery has no reading.
  - Per-instance TEDAPI API locks (jasonacox/pypowerwall#381), so multiple gateways no longer serialize behind one another's fetches.
  - v1r: LAN-down failover to the WiFi host (`PW_WIFI_HOST`) now actually happens, recovery probing is race-free, and several TEDAPI hardening fixes (jasonacox/pypowerwall#394, #395).
  - Cloud: automatic recovery when Tesla re-provisions a site (jasonacox/pypowerwall#382).
  - PW3 `get_battery_block()` fix for basic/WiFi TEDAPI mode (jasonacox/pypowerwall#396), `python -m pypowerwall register` honoring `-authpath` (jasonacox/pypowerwall#383), and the 0.18.0 packaging changes.
- **Python 3.13 in CI** — the `pytest` and simulator workflows now test Python 3.10–3.13 (previously 3.10–3.12, which is why the race went unnoticed), and `pyproject.toml` lists the 3.13 classifier. `requires-python = ">=3.10"` already allowed 3.13 installs.

### [0.6.6] - 2026-09-13

**Added:**
- **Console grid charging control** — the Powerwall Control card gains a Grid Charging toggle (not a dropdown, since it is a boolean) wired to the existing `POST /control/grid_charging` API. The current value comes from `GET /api/operation` (new `grid_charging` field, `null` when unavailable e.g. TEDAPI-only without cloud, with hybrid cloud fallback and stale marking like mode/reserve) and is saved via the card's single Save button with the same dirty-check, token and 401 hygiene as mode/reserve. Grid charging is sent as a separate call after mode/reserve, so a partial save names the completed steps instead of looking like a full one. Enabling grid charging requires a confirmation dialog (utility eligibility + U.S. ITC note) with an info icon for reference.
- **Console grid export control** — the same card gains a Grid Export radio group labeled to match the Tesla app (Everything/Solar/Never; API values stay `battery_ok`/`pv_only`/`never`). This adds the missing `POST /control/grid_export` route (strict allowlist `battery_ok`/`pv_only`/`never`, routed via cloud or local like the other controls; previously such a POST fell into the raw-POST fallback unchecked), a new `grid_export` field on `GET /api/operation` with the same unavailable/stale contract, and a second separate save call whose partial-failure message lists all completed steps. A reported-but-unknown mode/export value locks its control (raw value still shown) so a no-edit Save can never silently overwrite it. Moving export from Never to an exporting option requires a PTO (Permission to Operate) confirmation dialog; an info icon on the label explains the requirement.
- **Console grid controls hardening** — unknown-but-reported mode/export values are matched with own-property lookups (an odd firmware string like `constructor` can no longer masquerade as a known option and unlock a locked control), an unavailable grid-charging toggle shows an explicit unavailable state instead of retaining the last `Enabled`/`Disabled` label, a transport-level failure during a grid save still names the already-completed steps in the error message, and TEDAPI cloud-sourced grid values are never served as fresh after the cloud link drops (the data pre-fill was removed so the timestamped last-known cloud fallback serves them stale-marked, matching the mode/reserve contract; covered by a new regression test). The README eligibility note and the Grid Charging info popup now also state jurisdiction responsibility explicitly (rules differ by country/region, e.g. EU Member States): pypowerwall-server does not determine or enforce regulatory compliance.
- **Islanding section auto-hides** — the Grid Islanding panel is hidden entirely on gateways without a local PW3 v1r/TEDAPI connection instead of showing a disabled button.
- **Grid refresh button moved** — the Refresh Grid Status button now sits next to the Grid state (instead of inside the islanding section), so it stays available when islanding is hidden.
- **Powerwall Control card simplified** — Mode and Grid Export are now single-select radio-button groups instead of dropdowns, so only one option can ever be shown as selected and an unconfirmed/unknown value no longer masquerades as a real choice. The "Now: ..." hint text under each control is gone — the control itself always shows the live state, and any control the user just changed is highlighted until the next poll confirms the gateway actually applied it (the highlight survives a successful Save, since a write can take a few seconds to take effect). Mode, Backup Reserve and Token gained the same (ⓘ) info icon already used by Grid Charging/Grid Export, so every field in the card now has a consistent label row and layout.
- **Powerwall Control card reorganized into bordered sub-panels** — instead of one flat row of unrelated fields, the card is now grouped into labeled, bordered sections: **Authorization Token** (its own panel at the top), **Operating Mode** and **Battery** (Mode radios and the Backup Reserve slider, side by side), and **Grid** (grid status, Grid Charging, Grid Export, and the Go Off Grid/Reconnect Grid action all in one row — the islanding control keeps its own highlighted border to flag it as the one destructive control in the row). Every info/refresh icon now sits directly beside its label at the same vertical center instead of being right-justified and top-aligned, so it reads as part of the control instead of a disconnected button. The Mode/Backup Reserve/Token info icons open a neutral blue "info" dialog (distinct from the yellow warning icon used by the Grid Charging/Export eligibility notices), since they're reference text rather than a caution.
- **Authorization Token is now collapsible** — a disclosure chevron on the section header lets you collapse the Token panel out of the way; the choice is remembered per-browser (`localStorage`) across sessions, defaulting to expanded.
- **Go Off Grid button centers vertically** — in the Grid row, the action button now centers in the available height instead of sitting right under the "Grid Islanding" label, so it doesn't look stranded when its row siblings are taller.

### [0.6.5] - 2026-09-12

**Added:**
- **Authenticated local PW3 v1r islanding control** — `POST /control/islanding` routes `off_grid` (with explicit `confirm: true`) and `on_grid` to the released pypowerwall library methods, using the existing write lock and timeout handling. Unacknowledged or failed commands return HTTP errors; callers must verify grid status. A server-enforced per-gateway cooldown (`PW_ISLANDING_COOLDOWN`, default 30s) rate-limits contactor commands for all clients — repeat commands inside the window return HTTP 429 with `Retry-After`, and a command still in flight returns HTTP 409. Updates pypowerwall to 0.17.3. (#103)
- **Console islanding controls** — the authenticated Powerwall Control card shows the grid state (connected/islanded) and offers a single action button matching it (Go Off Grid or Reconnect Grid) behind a styled confirmation dialog, plus a refresh control for grid status. The control locks for one minute after every request, including failures, and directs the user to verify grid status rather than treating acknowledgement as success. (#103)

### [0.6.4] - 2026-09-07

**Added:**
- **Faster initial dashboard load** — the Console now polls alerts, strings, stats, and the other secondary endpoints every 3 seconds until every gateway completes its first successful poll, then settles into the standard 30-second cycle (30-second failsafe so an offline gateway can't keep the fast cadence running). All these endpoints are served from the server's poll cache, so this adds no traffic to the Powerwall gateway itself. (#102)

**Fixed:**
- **Alerts card no longer reports "No active alerts" before data has loaded** — the card now shows "Loading data..." until the first alerts fetch completes ("No active alerts" only appears once actual — possibly empty — alert data has arrived), and a fetch error shows "Alerts unavailable" instead of a false all-clear. (#102)
- **Hide empty Solar Strings card** — the Console now hides the whole Solar Strings card when no string data is reported instead of showing a "No string data available" placeholder; Alerts and System Health then share the row evenly, the card reappears automatically if strings show up later, and fetch errors stay visible. (#102)

### [0.6.3] - 2026-09-06

**Added:**
- **Powerwall 3 expansion packs shown under their leader** — the Console's Powerwall Status table now nests PW3 battery expansions beneath their leader unit (indented `↳` row, model shown as `Powerwall 3 (Expansion)`) instead of listing them as separate Powerwalls. The leader/expansion relationship comes from the cached TEDAPI config and is exposed in `/pod` as `PW{n}_attached_to` (e.g. `"PW1"`) plus `PW{n}_PackageSerialNumber`. Works in both single- and multi-gateway views. (#98)
- **MQTT battery capacity and charge topics** — the MQTT publisher now emits `{prefix}/{gw}/total_capacity` and `{prefix}/{gw}/current_charge` (whole-system Wh, from cached `system_status`; falls back to summing `battery_blocks` when the top-level totals are absent), includes both in the `status` summary JSON, and adds matching Home Assistant auto-discovery sensors (`device_class: energy_storage`). The mqtt-tools monitor GUI shows the new Capacity/Charge values. (#97)

### [0.6.2] - 2026-09-05

**Added:**
- **Web Console Powerwall Control card (`PW_CONTROL_SECRET`)** — the Console gains a Powerwall Control card (shown after System Health when a control secret is configured) with mode select (Self-Consumption/Backup/Time-Based), reserve slider + number (0–100), and a token field kept client-side (session-only by default, optional "Remember my token on this device" via `localStorage`). Mode + reserve changes go through the existing `POST /control/*` API with `Authorization: Bearer <token>`; a mode change together with reserve 0 is auto-split into two calls to avoid the Tesla cloud API quirk that can silently drop the mode change. Card availability is exposed by a new unauthenticated `GET /control/status` returning only `{"enabled": bool}`. (#94)

### [0.6.1] - 2026-09-04

**Added:**
- **Firmware version logging** — gateway firmware is logged at first successful poll and on every change (`Gateway <id> firmware changed: X -> Y`), so `docker logs` answers "when did my firmware update?" (#92, Powerwall-Dashboard #854)

**Changed:**
- **Bumped pypowerwall dependency to 0.17.1** — picks up the cloud `set_operation()` fixes validated on PW3 hardware during hybrid-mode testing (#79, #85). Docker images now ship pypowerwall 0.17.1.

**Fixed:**
- **Uvicorn HTTP access logs are no longer emitted when debug mode is disabled** — the server previously logged every request line (`INFO: 192.168.1.3 - "GET /soe HTTP/1.1" 200 OK`) even without `PW_DEBUG`, because `uvicorn.run()` applies its default logging config and resets logger levels set at import time. Access logs are now disabled at the source via `access_log=settings.debug`. (#86)

### [0.6.0] - 2026-08-30

**Added:**
- **Powerwall 3 Basic LAN support (`PW_HOST` + `PW_PASSWORD`)** — you can now connect a PW3 gateway using only its local address and Basic password (the one printed on the gateway QR card / in the Tesla app), with no Tesla cloud credentials and no `PW_EMAIL`/`PW_TOKEN`. Uses the gateway's local TEDAPI via the pypowerwall library's Basic auth mode; poll-only (no cloud control), consistent with local v1r connections. Connection mode is reported in the Console gateway card.
- **Hybrid mode: Basic LAN monitoring + cloud control** — add `PW_EMAIL` (with `PW_AUTH_PATH`/token as usual) alongside `PW_HOST` + `PW_PASSWORD` and the server keeps all monitoring on the local Basic LAN connection while routing control writes (`/control/reserve`, `/control/mode`, `/control/grid_charging`) through the Tesla cloud connection — the same hybrid split already used for v1r/TEDAPI gateways. Monitoring stays independent of internet availability; control needs cloud reachability. (#79)
- **`PW_TIMESERIES_PATH` usability** — if the configured path is a directory, the default timeseries database filename is appended automatically instead of failing to open.
- **Trend panel legend toggle + hover tooltip** — click the legend to show/hide each series (Solar/Home/Battery/Grid/Battery Level); hovering the chart shows a tooltip with values at the cursor. Legend keys are keyboard-accessible, and the tooltip clears when there is no data. (#81)
- **README updates** — clarified Energy panel functionality, refreshed console/trend screenshots, and documented the connection mode selection options.
- **Per-link hybrid health in the Console and `/stats` (issue #87)** — with hybrid mode (local reads + cloud control) the Console's Connection card now shows the two links as separate sub-rows (`Local: Healthy / Cloud: Unavailable`) instead of tracking the local link only, and the overall Connection indicator is degraded when either link is down (non-hybrid setups keep the previous local-only semantics). `/stats` gains a `cloud_control` section (`configured`, `connected`, `state`, `consecutive_failures`, `last_success_time`, last-known mode/reserve with fetch times) plus `connection_health.local_healthy` / `cloud_healthy`. When the cloud link drops after having been up, `/api/operation` serves the last known cloud value explicitly marked `stale: true` (with `last_updated`) instead of silently freezing it — the Console renders e.g. `Self-Consumption (stale)`; with no cloud value ever seen it stays `--`.

**Fixed:**
- **Local control writes in local-only mode (`v1r`/TEDAPI without cloud credentials)** — `POST /control/reserve`, `/control/mode`, and `/control/grid_charging` previously fell through to a raw `POST /api/mode` against the gateway's local API, which the gateway rejects — every write returned `{"ERROR":"Unknown API: /api/mode"}` while monitoring kept working. Local writes are now routed through the pypowerwall library's `set_reserve()` / `set_mode()` / `set_grid_charging()` / `set_operation()` methods (new `GatewayManager.local_control()`), using the same write-serialization and timeout protection as cloud control. Cloud/hybrid behavior is unchanged. Verified against live `v1r` hardware. (#82, #83)

### [0.5.0] - 2026-08-23

**Added:**
- **Persistent time-series energy stats (TimeSeriesStore)** — new SQLite-backed store that records raw power samples (solar, home, battery, grid, battery charge level) every poll cycle, and downsamples them into persistent daily energy totals (kWh imported/exported/charged/discharged) per gateway. Data survives restarts — daily totals resume from persisted values and keep accruing with no reset or double counting. Storage is bounded: raw samples are kept for a configurable retention window (battery charge level is raw-only, never downsampled), daily aggregates are kept indefinitely.
- **Daily Energy panel** — new dashboard panel showing today's Solar, Home, Battery Charged/Discharged, and Grid Import/Export totals, using the standard Energy Summary color palette (solar yellow, home blue, battery green, grid gray) via the same CSS variables.
- **Energy Summary ↔ Energy Trend flip panel** — click the Energy Summary card to flip it in place into an Energy Trend panel (same footprint, no layout shift — panels below never move). The trend chart plots the last 24 hours of raw data with Solar/Home/Battery/Grid kW on the shared left axis (translucent fill to zero) and Battery Level % as a dashed line on the right axis, in standard colors. Time scale options: 30m · 1hr · 3hr · 6hr · 12hr · 24hr (rolling), full local day 0:00–23:59 (default), Day, and "Fit" (all retained data). Click again ("click for summary") to flip back.
- **Time-series API endpoints:**
  - `GET /api/timeseries/samples` — raw sample rows (includes `soe` battery level)
  - `GET /api/timeseries/daily` — persisted daily energy totals
  - `GET /api/timeseries/trend` — chart-ready bucket aggregation for the trend panel (~360 points regardless of span; supports `hours`, `start`/`end`, `fit`, per-gateway sums for multi-gateway fleets)
  - `GET /api/timeseries/status` — store health: row counts, retention, `write_failures` counter, DB filename (full path masked)

**Fixed:**
- **Timezone-correct daily buckets** — daily rows are keyed by local day, so evening local-day samples west of UTC are no longer split into the wrong day row.
- **Poll-loop resilience** — sample writes run in a dedicated worker thread with a 5s `asyncio.wait_for` guard, so a hung SQLite write (e.g. full disk on an SBC) can never stall gateway polling. Write failures log a rate-limited warning (once per 5 min) and increment the visible `write_failures` counter.
- **Clean shutdown** — executor shutdown uses `cancel_futures=True` so queued writes can't reopen the DB after close; a clean SIGTERM checkpoints the WAL.

### [0.4.3] - 2026-08-16

**Added:**
- **Lifetime energy MQTT topics + Home Assistant sensors** — six lifetime energy accumulators (Wh) from `/api/meters/aggregates` are now published as scalar MQTT topics and exposed as HA auto-discovery sensors (`device_class: energy`, `state_class: total_increasing`): `grid_energy_imported`, `grid_energy_exported`, `home_energy_imported`, `solar_energy_exported`, `battery_energy_imported`, `battery_energy_exported`. Topic names follow the existing scalar convention (aggregates `site` → `grid`, `load` → `home`). With `state_class: total_increasing` the HA Energy dashboard charts them directly — daily stats are derived by delta, the same semantics as PW2's lifetime counters. Gateways whose firmware lacks the endpoint keep reporting `0`, mirroring the HTTP API.

**Changed:**
- **Bumped `pypowerwall` dependency to `0.16.5`** (from `0.16.2`). On PW3/TEDAPI this release overlays the lifetime `energy_imported` / `energy_exported` accumulators onto `/api/meters/aggregates` using the gateway's native local API (customer login), with thread-safety hardening (bounded lock acquisition, double-checked cache, host affinity) — see pypowerwall PR #372. This is what populates the new energy topics on PW3; PW2/local mode has always carried these fields.

**Fixed:**
- **Corrected battery sign convention in the `/api/aggregate/power` docstring** — it stated the convention backwards (+ charging, - discharging); actual behavior, consistent with `/api/aggregate/battery` and the rest of the codebase, is positive = discharging, negative = charging. Thanks to @tassieKev for catching the typo (#76).

### [0.4.2] - 2026-07-19

**Changed:**
- **Gateway site name now shown on successful connection** — the startup/reconnect log line appends the Tesla-reported site name (e.g. `Successfully connected to gateway default (10.0.1.40) - Site: My Powerwall`) for easier multi-gateway identification. Falls back to the original message when `site_name` is unavailable.
- **Sanitized external input in log output** — `site_name` (sourced from the gateway) is stripped of control characters before logging to prevent log forging.

**Fixed:**
- **Removed unused `aiohttp` dependency** — resolved all 29 open Dependabot alerts by eliminating the vestigial package entirely (was not referenced anywhere in `app/`, `tests/`, or `mqtt-tools/`).

### [0.4.1] - 2026-07-19

**Changed:**
- **Bumped `pypowerwall` dependency to `0.16.2`** (from `0.15.12`). Key upstream changes across the four intermediate releases:
  - **v0.15.13**: Fleet API transport upgraded to HTTP/2 + TLS 1.3; fix for TEDAPI WiFi backoff race condition in multi-threaded deployments; Docker base image switched from Alpine to Debian-slim to avoid musl libc TLS fingerprint rejection by Tesla after long-running token expiry.
  - **v0.16.0**: Full codebase review sweep — 101 new regression tests, critical bug fixes (`set_operation` reserve scale, FleetAPI token refresh wedge, TEDAPI `available_blocks` always 0), security hardening (query-string bypass, open proxy, CSRF), 19 crash-on-None fixes, native lock-timeout performance improvements.
  - **v0.16.1**: Windows TLS fix — caps TLS to 1.2 on Windows where OpenSSL TLS 1.3 fingerprint is rejected by Tesla during PKCE code exchange; Linux/macOS retain TLS 1.3 pinning.
  - **v0.16.2**: TEDAPI SolarOnly fallback mode (`PW_TEDAPI_RECOVERY=yes`) — automatic fallback to solar-only data on TEDAPI connectivity loss with exponential-backoff recovery; v1r `PENDING_VERIFICATION`/`UNKNOWN_KEY_ID` auth warnings now surfaced at normal log level; v1r WiFi-fallback response normalization (fixes blank firmware version on LAN→WiFi failover).
- **TEDAPI connection mode logged at startup** — the connect message now states the exact mode being used (`TEDAPI full (WiFi)`, `TEDAPI v1r`, `TEDAPI v1r + WiFi`, `Cloud`, `FleetAPI`) so users can immediately see which code path pypowerwall is taking.
- **Warning when `PW_RSA_KEY_PATH` + `PW_GW_PWD` are set together without `PW_WIFI_HOST`** — this combination activates TEDAPI v1r mode without a WiFi fallback path, causing follower Powerwall data to appear as `null`. The warning names both remedies: add `PW_WIFI_HOST=<gateway-ip>` to keep v1r with WiFi follower fallback, or remove `PW_RSA_KEY_PATH` to switch to TEDAPI full mode.

**Added:**
- **TEDAPI SolarOnly fallback tracking and auto-recovery** — per-gateway background probe monitors TEDAPI health and detects SolarOnly fallback (when TEDAPI drops but solar data continues). After 3 consecutive failed probes, enters fallback mode and attempts `pw.connect()` recovery with exponential backoff (60s → max 300s). No restart, no data gap — the gateway keeps serving whatever data is available. Exposed via `fallback_mode` in `/health` and `/stats`, plus `POST /health/reset` to clear state. Config: `PW_TEDAPI_RECOVERY` (default: `yes`), `PW_TEDAPI_PROBE_INTERVAL` (default: `30`).
- **`POST /health/reset` now requires `PW_CONTROL_SECRET`** — the endpoint mutates server state and is now gated by the same bearer token as `/control/*` endpoints, preventing unauthorised resets on exposed servers.
- **12 missing API compatibility endpoints** — `regression_test.py` identified gaps vs the old pypowerwall proxy server ALLOWLIST. All are now implemented as cache-backed or static-stub endpoints so pypowerwall-server is a complete drop-in replacement:
  - `/api/meters/site` — on-demand pypowerwall passthrough returning the synchrometer CT config (like `/tedapi/*` diagnostics)
  - `/api/meters/solar` — returns the solar slice of cached aggregates as a list
  - `/api/meters` — returns cached meter hardware config (empty list in TEDAPI mode)
  - `/api/meters/readings` — stub `{}` (CT readings not available in TEDAPI/local mode)
  - `/api/solars` and `/api/solars/brands` — cached inverter list + static brand list
  - `/api/customer` — `{"registered": true}`
  - `/api/installer` — Tesla installer stub (full old-proxy key set)
  - `/api/system/update/status` — static "update_succeeded" stub with current cached firmware version
  - `/api/site_info/grid_codes` — empty list (grid code enumeration not available in TEDAPI mode)
  - `/api/synchrometer/ct_voltage_references` — static Phase1/Phase2 CT reference stub
  - `/api/solar_powerwall` — cached solar_powerwall data or `{}`
- **`regression_test.py`** — A/B endpoint comparison tool for hardware verification against the old proxy. Compares all ~76 non-control endpoints between two running instances, with structural-drift FAILs, value-drift WARNs, and volatile-field filtering. Usage: `python3 regression_test.py --old http://old-proxy:8675 --new http://localhost:8675`.

**Fixed (live-hardware A/B verification against proxy t95):**
- **`/pod` POD vitals fields were `null` on PW3** — the TEPOD serial matcher only looked for a `serialNumber` field inside vitals data, but live PW3 TEDAPI vitals carry the serial only in the device key (`TEPOD--{part}--{serial}`). Now falls back to the key-embedded serial, restoring `POD_ActiveHeating`, `POD_ChargeRequest`, `POD_nom_energy_to_be_charged`, etc.
- **8 `/pw/*` endpoints returned invented shapes** — now byte-compatible with the old proxy's `pw.*` library mappings:
  - `/pw/level` → `{"level": <raw soe>}` (was `{"percentage", "raw_percentage"}`)
  - `/pw/battery` → full battery meter block from aggregates (was `{"power": N}`)
  - `/pw/battery_blocks` → dict keyed by serial + TETHC temperature merge (was a list)
  - `/pw/strings` → verbose PVAC-device format with PVS string injection (was simplified letter format)
  - `/pw/status` → full `/api/status` payload (was `{"status": ...}`)
  - `/pw/grid_status` → raw API payload with `grid_services_active` (was simplified `UP`/`DOWN`)
  - `/pw/alerts` → `{"alerts": [...]}` wrapper (was bare list)
  - `/pw/get_time_remaining` → key `time_remaining` (was `time_remaining_hours`)
- **`/api/sitemaster`** — added missing `power_supply_mode` and `can_reboot` keys
- **`/api/customer/registration`** — now returns the old proxy's disabled response (`{"status": "404 Response - API Disabled"}`) instead of mock PII fields
- A/B regression vs live proxy t95: 21 structural failures → 8, all remaining diffs are intentional improvements (real data where the old proxy returns `null`/`TIMEOUT!` sentinels) or by-design server differences (`/stats`, `/health`)

### [0.4.0] - 2026-07-01

**Security:**
- **Unauthenticated write proxy closed** — `POST /api/gateways/{id}/api/{path}` proxied arbitrary POSTs to the gateway with no authentication, allowing anyone with network access to change operating mode or backup reserve even when control features were disabled. The endpoint now requires the same `PW_CONTROL_SECRET` bearer token as `/control/*`. `verify_control_token` moved to shared `app/api/auth.py` and now uses a constant-time comparison.
- **Gateway credentials removed from API responses** — the `Gateway` model serialized `gw_pwd` (gateway Wi-Fi password) and `email` (Tesla account) in `/api/gateways/`, `/api/aggregate/`, and WebSocket streams. Both fields are now excluded from serialization.
- **CORS no longer reflects arbitrary origins with credentials** — the wildcard default sent `Access-Control-Allow-Credentials: true` with the caller's origin reflected, letting any website make credentialed cross-origin requests. Wildcard mode now uses plain `*` without credentials; explicit `CORS_ORIGINS` lists still allow credentialed access.
- **/stats masks PII** — Tesla account email, site ID, and filesystem paths are now masked in the unauthenticated `/stats` endpoint.
- `gateways.yaml` ships as `gateways.yaml.example` and the real file is gitignored (it holds gateway passwords).

**Fixed:**
- **Dead gateways were never detected** — pypowerwall signals connection failure by returning `None` rather than raising, so a dead gateway stayed "online" with empty data, reset its backoff, and overwrote the last-known-good snapshot used for graceful degradation. `None`/`ERROR` aggregates now count as poll failures.
- **`/control/reserve` with an empty body silently set reserve to 0** (and `/control/mode` silently set `self_consumption`). Both now require a validated `value` and return HTTP 400 otherwise, matching the existing `grid_charging` validation.
- **`/api/status` returned HTTP 500** whenever the cached DIN was absent (attribute error on a non-existent `Gateway.din` field); now falls back to `PowerwallData.din`.
- **Per-gateway MQTT availability never went offline** — `publish_gateway()` published `"online"` unconditionally, so HA kept showing stale retained sensor values as live after a gateway dropped. Availability now tracks the gateway state, and shutdown flushes `"offline"` to all per-gateway topics before disconnecting.
- **Aggregate battery percent diluted by solar-only inverters** — the average divided by all online gateways instead of the gateways that reported SOE. Aggregates also now apply graceful degradation (with a new `num_degraded` field) and derive grid status from the primary configured gateway instead of the hardcoded id `"default"`.
- **Generic environment variables leaked into gateway config** — `GatewayConfig` was a `BaseSettings` with an empty env prefix, so `PORT`, `EMAIL`, `NAME`, `HOST` (ubiquitous on container platforms) silently populated gateway fields. It is now a plain model constructed only from explicit config, and `name` defaults to `id`.
- **One bad `PW_GATEWAYS` entry discarded the whole list** and silently fell back to legacy single-gateway mode; entries are now validated individually.
- **Write lock bypassed on the v1r/cloud-mode control fallback** — raw `post` calls now hold the same write lock as `set_*` methods.

**Performance:**
- **Per-gateway polling tasks** — each gateway polls on its own independent fixed tick, so a slow or degraded gateway no longer stalls data freshness for healthy ones. The whole per-gateway fetch is also capped by an overall budget (previously ~22 sequential timeouts could stretch a cycle to ~2 minutes without ever triggering backoff).
- **Timeout alignment** — per-step timeouts are derived from `PW_TIMEOUT + 2s` so pypowerwall's internal timeout fires first; abandoned executor threads were holding the library's per-function API lock and starving the worker pool. `pwcacheexpire` is now passed to pypowerwall (matching the poll interval) so its internal cache doesn't expire mid-cycle.
- **MQTT publish coalescing** — at most one in-flight publish task per gateway (latest-wins) with strong task references; slow brokers previously accumulated unbounded fire-and-forget tasks that were also eligible for garbage collection mid-publish.
- **WebSocket serialize-once** — streamed payloads are serialized at most once per second and shared across all connected clients (previously each client re-serialized the full multi-hundred-KB snapshot every second).
- **Non-blocking startup** — the hybrid cloud-control connection is established in a background task instead of blocking server startup for up to 15 seconds.

**Added:**
- **`PW_CONFIG` / `--config` file loading implemented** — the documented YAML/JSON configuration file (server section + gateways list) is now actually read, with per-entry validation. Previously the flag and README section existed but no code consumed the file. `pyyaml` added as an explicit dependency.

**Changed:**
- README and docker-compose now document the real control variable (`PW_CONTROL_SECRET`); the previously documented `CONTROL_ENABLED`/`CONTROL_TOKEN` variables were never read by the code.

### [0.3.7] - 2026-06-28

**Added:**
- **HA MQTT discovery for solar string sensors** — `ha_discovery.py` now publishes Home Assistant auto-discovery configs for all solar string MPPT metrics added in v0.3.5. Per-string sensors (voltage, current, power for strings A–F) and paired-rollup sensors (AB, CD, EF) are auto-discovered in HA when string data is present on the gateway. Multi-PW3 setups with numbered strings (A1–F2, etc.) are also supported. Previously, the string MQTT topics were publishing correctly but HA never received discovery payloads for them (#57, #59).

**Fixed:**
- **Fan speeds not fetched from TEDAPI** — `pw.vitals()` fan speed fields were silently dropped because the TEDAPI client lacked the `get_fan_speeds()` call path. Fan RPM is now included in vitals data for PW3 systems on TEDAPI (#58).
- **v1r local mode write routing** — control endpoints (`reserve`, `mode`, `grid_charging`) were skipped entirely when no cloud credentials were configured, even in v1r local mode. The `cloud_control_map` check is now split from the `_cloud_control` availability check so that mapped paths fall through to a direct `call_api` POST for local v1r control. Thanks @wabbitro (#60).

### [0.3.6] - 2026-06-27

**Changed:**
- Bumped `pypowerwall` dependency to `0.15.12` — brings in HTTP/2 support for Tesla Owner API calls (v0.15.11, required by Tesla for `auth.tesla.com` and `owner-api.teslamotors.com` endpoints) and remote setup / cloud auth improvements including headless setup 403 fix, `cloudcheck` diagnostics command, and `authtoken` dual-token output (v0.15.12).
- Minimum `pypowerwall` version in `pyproject.toml` raised from `>=0.14.0` to `>=0.15.12`.
- **`mqtt-tools/monitor.py` — refreshed dark palette** with a brighter modern dark theme and adjusted color assignments for better readability.

### [0.3.5] - 2026-06-19

**Added:**
- **MQTT solar string topics + PW3 paired rollups** — per-string solar data is now published to MQTT under `{prefix}/{gw}/strings/{A-F}/` (voltage, current, power, and full JSON). For PW3 dual-inverter setups, paired rollup topics (`AB`, `CD`, `EF`) are also published when both strings in a pair are present. Multi-gateway aware; graceful degradation when string data is unavailable (#48, #49).
- **Combined reserve+mode control endpoints** — `POST /control/reserve` and `POST /control/mode` now accept optional companion parameters (`mode=` and `level=` respectively) to update both reserve and mode in a single `set_operation()` call, avoiding duplicate Tesla audit-log entries. Fully backward compatible — omitting the companion parameter preserves original behavior. Ported from pypowerwall PR #308 (#52).
  - `POST /control/reserve` accepts optional `mode=<self_consumption|backup|autonomous>`
  - `POST /control/mode` accepts optional `level=<int>`
  - Invalid companion values return HTTP 400 without making any Powerwall call

**Fixed:**
- **Serialize concurrent write operations** — concurrent `/control/reserve` + `/control/mode` requests could race on the poll cache. A per-`GatewayManager` write lock now serializes all write calls through `call_api`, preventing corrupted state under concurrent load. Thanks @wabbitro (#55, #56).

### [0.3.4] - 2026-06-07

**Fixed:**
- **Multi-Powerwall visibility in TEDAPI full mode** — in WiFi-only TEDAPI mode (no v1r RSA key), follower Powerwalls were invisible in the `/freq` endpoint because their TEDAPI endpoints are unreachable without a WiFi session. The endpoint now uses `tedapi_config` (from gateway `config.json`, which always lists all registered units) as the authoritative Powerwall list and matches per-Powerwall data by serial number rather than sequential index. Follower units now appear with whatever data is available; fields not reachable without v1r are `null` (#47).
- **MQTT entities stuck "unavailable" on broker reconnect** — the global `{prefix}/availability` topic was never published as `"online"` after (re)connecting to the broker. Home Assistant entities therefore remained unavailable even while data was flowing. Fixed by publishing `"online"` (retained) to the global availability topic immediately after each successful connection (#33).
- **Orphan "Unknown Device" in Home Assistant** — HA discovery payloads included a `via_device: "pypowerwall-server"` field that referenced a device never registered with HA, creating a phantom device entry. Removed the field entirely (#34).
- **`grid_charging` control accepts only explicit booleans** — `POST /control/grid_charging` now returns HTTP 400 if `value` is absent or not a boolean, preventing silent state changes from malformed payloads (#29).

**Changed:**
- **Transient multi-PW TEDAPI snapshot guard** — if a single poll cycle drops follower vitals or `battery_blocks` (e.g., a momentary TEDAPI timeout), the cache layer now preserves the previous complete multi-Powerwall snapshot rather than replacing it with a degraded single-Powerwall view. Applies to all cache consumers (MQTT, WebSocket, `/pod`, `/freq`, etc.).

### [0.3.3] - 2026-05-26

**Added:**
- **`/pw/*` convenience endpoints** — 25 legacy proxy-compatible shorthand endpoints for backward compatibility with the original pypowerwall proxy. All endpoints are read-only, cache-backed (non-blocking), and thread-safe. Includes full test coverage (#13).
- **`din` and `uptime` polling** — `pw.din()` and `pw.uptime()` are now polled in the background poller alongside `pw.version()`, so the `/pw/din` and `/pw/uptime` endpoints return live data.

**Endpoint list:** `/pw/status`, `/pw/soe`, `/pw/battery`, `/pw/grid`, `/pw/home`, `/pw/solar`, `/pw/vitals`, `/pw/pods`, `/pw/strings`, `/pw/power`, `/pw/short`, `/pw/din`, `/pw/uptime`, `/pw/version`, `/pw/temp`, `/pw/alerts`, `/pw/site`, `/pw/status_aggregates`, `/pw/imei`, `/pw/fwupdate`, `/pw/solars`, `/pw/meters`, `/pw/orig`, `/pw/customer`, `/pw/networks`

### [0.3.2] - 2026-05-24

**Fixed:**
- **Battery percentage now Tesla-scaled** in API, MQTT, Home Assistant discovery, aggregate endpoints, and WebSocket outputs. Each surface now exposes both raw SOE and Tesla-app-scaled battery percentage. Previously, MQTT/HA consumers saw the raw SOE value (~4% higher than Tesla app) while the web dashboard happened to rescale client-side (#42). CSV outputs (`/csv`, `/csv/v2`) remain unchanged — they continue to publish raw SOE for backwards compatibility with Telegraf/InfluxDB. Thanks @sphen13 for the thorough diagnostics!
- **`PW_AUTH_PATH` env var** — fixed mismatched env var name (`PW_AUTHPATH` → `PW_AUTH_PATH`) in CLI argument processing so the documented variable name works everywhere (#41).

**Added:**
- Regression tests covering raw vs. scaled SOE across API, aggregate, MQTT publisher, and HA discovery surfaces.

### [0.3.1] - 2026-05-11

**Fixed:**
- **Fixed-tick polling cadence** — the background polling loop now uses fixed-tick scheduling instead of sleep-after-poll, so the effective cache refresh interval matches the configured `PW_CACHE_EXPIRE` value. Previously, poll duration + sleep time meant actual intervals were ~8–9 s instead of the configured 5 s (#38). Thanks @sphen13 for thorough testing across 5 s, 10 s, and 15 s intervals!
- Replaced deprecated `asyncio.get_event_loop()` with `asyncio.get_running_loop()` in the polling loop.
- Corrected docstring: `loop.time()` is a monotonic clock, not wall-clock time.

### [0.3.0] - 2026-04-18

**Added:**
- **MQTT Integration** — publish live Powerwall telemetry to any MQTT broker. Set `MQTT_HOST` to enable. All sensor values are published under `{MQTT_TOPIC_PREFIX}/{gateway_id}/` with LWT (`offline`) and `availability` topics for clean broker state.
- **Home Assistant auto-discovery** — on connect, discovery payloads are published for all sensors so they appear automatically under a single HA device card, requiring zero manual HA configuration (#21).
- **`mqtt-tools/` folder** — `README.md` broker setup guide with CLI monitoring, HA integration steps, and live GUI instructions; `monitor.py` dark-theme tkinter GUI that subscribes to the broker and displays real-time Powerwall metrics for all gateways.
- **Console MQTT Broker panel** — new card on the management dashboard (`/`) showing broker connectivity, topic prefix, HA discovery, QoS, retain, and TLS status. Fetched from the new `GET /api/mqtt/status` endpoint.
- **`{prefix}/{gw}/name` topic** — friendly gateway name (from `gateways.yaml`) is published so the monitor GUI card title matches the configured name.
- **`MqttPublisher.connected` property** — safe public accessor for broker connection state (replaces internal `_connected` access).
- Exponential backoff reconnect in `MqttPublisher._connection_loop()` (2 s → 4 s → … → 60 s cap).
- TLS/SSL support via `MQTT_TLS`, `MQTT_TLS_CA_CERT`, and `MQTT_TLS_INSECURE` environment variables.
- 37 new tests: `tests/test_mqtt_publisher.py` (18) and `tests/test_mqtt_ha_discovery.py` (19), all with mock broker (no live MQTT dependency).

**Changed:**
- MQTT env variables added to `docker-compose.yml` as commented-out block for easy opt-in.

### [0.2.2] - 2026-03-04

**Added:**
- `PW_RSA_KEY_PATH` environment variable — path to an RSA-4096 private key PEM file for TEDAPI v1r LAN access (new pypowerwall authentication mode). Supported in single-gateway env-var config and `gateways.yaml` multi-gateway config.
- Console **Connect Mode** and **Connected Gateways** panels now display `TEDAPI v1r` when `rsa_key_path` is configured, or `TEDAPI` otherwise (previously always showed `TEDAPI`).
- `Dockerfile.beta` — alternative Dockerfile for beta builds that installs the production `requirements.txt` (for all transitive deps) then shadows the installed `pypowerwall` package with the local source tree via `PYTHONPATH=/app`. Used by `upload.sh` when building a beta release tag.
- Hybrid TEDAPI + cloud control for write operations — when TEDAPI is available, control commands (charge limit, operation mode) fall back to cloud if the TEDAPI write fails, ensuring reliable control across LAN and cloud paths (#19). Thanks @lemassykoi!

**Fixed:**
- Poll operation mode on every background cycle so the cached value stays current; corrected Docker healthcheck to use the correct endpoint (#14, #15). Thanks @jasonacox-sam!
- `pwModel()` incorrectly identified part number 3012170 as Powerwall 3 — corrected to Powerwall 2/2+ (#25). Thanks @jasonacox-sam!
- `rsa_key_path` excluded from API responses to prevent path disclosure; a safe boolean `rsa_key_configured` is exposed instead (#17).
- `upload.sh` trap used `-d` to test for the `pypowerwall_symlink` cleanup target — changed to `-L` so it correctly detects a symlink even if its target is temporarily missing (#17).
- `upload.sh` now checks that the `pypowerwall/` source tree exists before attempting a beta build, exiting with a clear error message if it is absent (#17).

### [0.2.0] - 2026-02-22

**Added:**
- `PROXY_BASE_URL` environment variable — serve pypowerwall-server under a sub-path (e.g. `/pypowerwall`) when hosted behind a reverse proxy alongside other services such as Grafana. All UI pages, asset references, API base URLs, redirects, and console links are rewritten at serve time to include the configured prefix.
- Fetch monkey-patch injected into both the powerflow UI and the management console when `PROXY_BASE_URL` is set, so `app.js` root-relative calls (e.g. `/stats`, `/version`, `/api/...`) are automatically prefixed without modifying the vendored JavaScript bundle.
- README: new **Reverse Proxy / HTTPS Proxy** section with a complete nginx configuration example showing how to co-host pypowerwall and Grafana on one HTTPS virtual host, explaining the `proxy_pass` trailing-slash prefix-stripping pattern and the `PROXY_BASE_URL` URL-generation role.

**Fixed:**
- **Static file 404 with Starlette 0.46+** — setting `root_path=_proxy_base` on the FastAPI app caused Starlette's `Mount.matches()` to update the child `root_path`, which `StaticFiles.get_path()` then used to double-prefix the file path (e.g. looking for `app/static/static/powerflow/app.css`). Removed `root_path` from the FastAPI constructor; path stripping is handled by the existing `strip_proxy_prefix` middleware instead.
- **`app.js` calling `/stats` without proxy prefix** — `app.js` uses root-relative fetch calls that bypass `window.apiBaseUrl`. Fixed by injecting a `window.fetch` monkey-patch into the powerflow `index.html` head (same pattern already used in the console) that prepends `PROXY_BASE_URL` to any root-relative URL.
- **`example.html` jQuery 404** — `<script src="/static/powerflow/jquery.min.js">` was hardcoded without the proxy base; changed to `{PROXY_BASE}/static/powerflow/jquery.min.js`.
- **`example.html` version URL broken on HTTPS** — old code used `window.location.hostname + ":" + window.location.port` which produces `lab.lan:` (empty port) on standard HTTPS; replaced with `window.location.host` (includes port only when non-standard) and added `{PROXY_BASE}` prefix.
- **Console iframe loading Grafana instead of Power Flow** — `<iframe src="/?style=clear">` resolved to Grafana's `location /`; changed to `{PROXY_BASE}/?style=clear`.
- **Console nav and footer links missing proxy base** — header links to `/`, `/docs`, `/api/gateways` and footer link to `/docs` all now use `{PROXY_BASE}/` so they resolve correctly when mounted under a sub-path.
- **CORS duplicate header** — both nginx `add_header` and pypowerwall's CORSMiddleware were setting `Access-Control-Allow-Origin`, causing browsers to reject credentialed iframe requests. Resolved with `proxy_hide_header` in nginx (documented in README).
- **CORS credentialed iframe** — `allow_origins=["*"]` is forbidden with `allow_credentials=True`; switched to `allow_origin_regex=".*"` so Starlette reflects the actual request `Origin` header, satisfying browsers for credentialed cross-origin requests.
- **HTTPS Mixed Content / wrong scheme** — API base URL now honours `X-Forwarded-Proto` and `X-Forwarded-Host` headers so the injected `window.apiBaseUrl` uses the correct `https://` scheme and host when running behind an HTTPS reverse proxy.
- **Stray `}` syntax errors** in all six theme files (`black.js`, `dakboard.js`, `grafana.js`, `grafana-dark.js`, `white.js`, `solar.js`) that caused `SyntaxError` in the browser console.
- **`$ is not defined` in theme files** — theme scripts ran before jQuery was globally available. Fixed by explicitly loading `jquery.min.js` after `app.js` in `powerflow/index.html` so `$` is available when themes execute.

### [0.1.13] - 2026-06-26

**Added:**
- Gateway `type` field (`"powerwall"` | `"inverter"`) — inverter-only sites can now be declared explicitly so the console skips battery panels for them (pypowerwall/issues#254)
- Gateway `port` field — non-standard HTTPS ports (e.g. behind a travel router on `:8443`) are now supported; `pypowerwall/__init__.py` updated to strip the port suffix before IP/hostname regex validation (pypowerwall/issues#254)
- New aggregate API endpoints for multi-gateway disambiguation (pypowerwall/issues#254):
  - `GET /api/aggregate/strings` — per-gateway solar string data keyed by gateway ID
  - `GET /api/aggregate/alerts` — per-gateway alert lists keyed by gateway ID
  - `GET /api/aggregate/vitals` — per-gateway vitals dicts keyed by gateway ID
- Console multi-gateway support — Alerts, Solar Strings, and Powerwall Status panels now detect multiple gateways and render per-gateway labeled sections with gateway names as section headers (pypowerwall/issues#254)
- `gateways.yaml` examples for inverter-type and travel-router-port configurations

**Changed:**
- Console initialization wrapped in async IIFE so gateway metadata (`/api/gateways/`) is fetched before all data panels load, enabling correct single-vs-multi branching on page load

### [0.1.12] - 2026-02-21

**Fixed:**
- Fix powerflow animation showing login screen after a few hours or browser restart (#7)
  - Added `POST /api/login/Basic` fake-login endpoint that the Tesla Gateway web app calls when re-authenticating
  - Added middleware to inject `AuthCookie` and `UserRecord` cookies (10-year expiry) on every successful response, matching the original pypowerwall proxy behavior
  - Patched `isAuthenticated` in the bundled `app/static/powerflow/app.js` so the login screen is never shown regardless of cookie or localStorage state
- Fix Powerwall capacity spec comparison using wrong rated capacity (12.5 kWh → 13.5 kWh per Powerwall unit) (#9)
- Added missing `GET /api/system_status` endpoint (parent route for existing `/soe`, `/grid_status`, `/grid_faults` sub-routes)

**Added:**
- Console System Health panel: **Powerwall Mode** item showing current operating mode (Self-Consumption, Backup, Time-Based, Off-Grid), per feature request (#1)
- Console System Health panel: **Firmware** item displaying gateway firmware version, per feature request (#1)
- Renamed "Uptime" label to **"Server Uptime"** for clarity

**Changed:**
- Suppress verbose uvicorn access log spam: `GET /api/...` lines now only appear at WARNING level and above
- Suppress websocket connection noise (`connection open`, `connection closed`, `WebSocket ... [accepted]`) from logs unless running in debug mode

### [0.1.11] - 2026-02-03

**Fixed:**
- Bug Fix: Refactor POD data extraction to handle missing values gracefully and ensure energy values always overwrite system status - resolves Internal Server Error on `/pod` endpoint (#5)
- Fixed issue where `/pod` endpoint would fail with Internal Server Error when extended info was not available
- POD data extraction now properly handles None values and missing battery block data
- Energy values from battery blocks now correctly populate the vitals section

### [0.1.10] - 2026-01-24

**Fixed:**
- Corrected Backup Reserve display on the console by removing duplicate frontend scaling. The server now returns the Tesla-scaled reserve and the console displays it directly.

**Added:**
- Segmented vertical battery graphic for **Total Capacity** (blue) and **Current Charge** (green) on the `/console` dashboard.
- Gray segmented indicator for **Backup Reserve** in the backup panel.
- Time Remaining clock infographic: an SVG pie-sector that scales its total (12 → 24 → 48…) until the remaining hours fit, with a thicker outline and inset fill.

**Changed:**
- Bumped package version to 0.1.10 and synchronized `SERVER_VERSION` in configuration.
- Removed redundant percent label elements from the console UI and removed the center clock dot for a cleaner look.


### [0.1.9] - 2026-01-23

**Fixed:**
- **Critical:** Grid down error in TEDAPI mode when grid breakers are turned off
  - Fixed `compute_LL_voltage()` function in pypowerwall TEDAPI module
  - Error: "TypeError: unsupported operand type(s) for +: 'float' and 'NoneType'"
  - When no active voltages (all below 100V threshold), function now safely handles None values: `(v1n or 0) + (v2n or 0) + (v3n or 0)`
  - Powerwall API returns None for voltage readings when grid breakers are off
  - Fix allows `/api/meters/aggregates` and other endpoints to work correctly during grid outages
- Pydantic serialization warning for gateway status field
  - Changed `status` field type from `Optional[str]` to `Optional[Union[str, Dict[str, Any]]]` in GatewayData model
  - Allows storing full status dict from `pw.status()` API call without type validation warnings

**Changed:**
- Updated pypowerwall dependency from 0.14.8 to 0.14.9 (includes grid down fix)
- None values from Powerwall API now preserved to indicate missing/unavailable data

---
### [0.1.8] - 2026-01-22

**Fixed:**
- Battery percentage scaling now consistently uses Tesla App formula across all endpoints:
  - `/api/system_status/soe` now applies Tesla scaling: `(raw / 0.95) - (5 / 0.95)` instead of old proxy's `raw * 0.95`
  - Console dashboard battery charge and backup reserve displays use Tesla scaling
  - Scaling properly reserves bottom 5%: raw 5% → 0% displayed, raw 100% → 100% displayed
  - All battery percentage displays now match Tesla App behavior
- Grid status display on console dashboard:
  - Shows "Grid Down" with orange X (✕) when grid is down
  - Grid status checked from cached `grid_status` field before power-based fallback
  - Real-time grid status updates via background polling
- Legacy API endpoint compatibility improvements:
  - `/api/status` returns all required fields (din, git_hash, commission_count, device_type, teg_type, sync_type, cellular_disabled, can_reboot)
  - `/api/site_info` includes complete grid_code structure and energy/power capacity fields
  - `/api/site_info/site_name` returns null instead of fake default
  - `/api/operation` added with direct API call to return raw (unscaled) backup_reserve_percent
  - `/pod` endpoint properly matches TEPOD vitals to battery blocks by serial number
  - `/api/system_status/grid_status` serves from cached grid_status_detail with full API response

**Changed:**
- Background polling now calls `pw.get_reserve(scale=False)` to store raw reserve percentage
- Reserve percentage from API remains unscaled (0-100), only display values are scaled
- Grid status polling enhanced to capture both simplified status and detailed API response

---
### [0.1.7] - 2026-01-18

**Added:**
- Powerwall 3 (PW3) detection support:
  - Cached `pw3` status from pypowerwall TEDAPI connection during polling cycle
  - `/stats` endpoint now correctly reports `pw3: true` for Powerwall 3 systems
  - Console dashboard mode display now indicates PW3 hardware (e.g., "Local (TEDAPI PW3)")
- TEDAPI mode caching for improved performance:
  - `tedapi_mode` cached during polling cycle alongside other gateway metrics
  - Eliminates redundant connection object access in API endpoints

**Fixed:**
- PW3 detection now correctly accesses `pw.tedapi.pw3` attribute (was incorrectly checking `pw.pw3`)
- Console dashboard mode display restructured to show clear connection types:
  - Local, Local (TEDAPI), Local (TEDAPI PW3)
  - Cloud, Cloud (PW3), Cloud (FleetAPI), Cloud (FleetAPI PW3)

**Changed:**
- `sync.sh` deployment script now uses `--copy-links` flag to copy symlink contents instead of just the link
- Updated pypowerwall dependency to newer version with PW3 power reporting bug fix

---
### [0.1.6] - 2026-01-17

**Added:**
- Enhanced console dashboard (`/console`) with comprehensive monitoring panels:
  - Powerwall Status panel with individual Powerwall metrics (capacity, voltage, power, frequency)
  - Power direction indicators (↑ charging, ↓ discharging) on Powerwall power values
  - Total energy storage metrics: capacity, current charge, time remaining, backup reserve
  - Tesla App percentage display alongside actual charge percentage
  - Capacity comparison to spec (12.5 kWh per Powerwall) with color-coded indicators *(corrected to 13.5 kWh in v0.1.12, see #9)*
  - System Health panel with site name, mode, gateways, connection status, uptime, and resource metrics
- Alert sorting by priority (notice → info → warning) in console dashboard

**Fixed:**
- Site name endpoints now return actual Powerwall site name instead of gateway configuration name
  - `/api/site_info/site_name` now includes both site_name and timezone
  - `/api/site_info` returns actual site name from Powerwall
  - `/stats` includes actual site name in response
  - Site name fetched during polling cycle for thread-safe cached access
- Power values in Powerwall Status panel correctly converted to kW units

---
### [0.1.5] - 2026-01-17

**Fixed:**
- `/freq` endpoint now returns comprehensive frequency, current, voltage, and grid status data
  - Returns detailed device data from `system_status` (battery_blocks) and `vitals` (TEPINV, TESYNC, TEMSA)
  - Includes PW device names, frequencies, voltages, package part/serial numbers
  - Includes power output metrics (p_out, q_out, v_out, f_out, i_out)
  - Includes ISLAND and METER metrics from Backup Gateway/Switch
  - Grid status now returns numeric format (1 = UP, 0 = DOWN) matching old proxy behavior
  - Fallback to simple freq value when detailed data unavailable (e.g., Cloud Mode)
  - Note: Full device data requires Local/TEDAPI mode; Cloud Mode has limited data

---
### [0.1.5] - 2026-01-17

**Fixed:**
- `/freq` endpoint now returns comprehensive frequency, current, voltage, and grid status data
  - Returns detailed device data from `system_status` (battery_blocks) and `vitals` (TEPINV, TESYNC, TEMSA)
  - Includes PW device names, frequencies, voltages, package part/serial numbers
  - Includes power output metrics (p_out, q_out, v_out, f_out, i_out)
  - Includes ISLAND and METER metrics from Backup Gateway/Switch
  - Grid status now returns numeric format (1 = UP, 0 = DOWN) matching old proxy behavior
  - Fallback to simple freq value when detailed data unavailable (e.g., Cloud Mode)
  - Note: Full device data requires Local/TEDAPI mode; Cloud Mode has limited data

---

### [0.1.4] - 2026-01-17

**Added:**
- Comprehensive DESIGN.md documentation with Mermaid architecture diagrams
- `/json` endpoint for combined metrics (grid, home, solar, battery, soe, grid_status, reserve, time_remaining, energy data, strings)
- `PW_NEG_SOLAR` environment variable support for negative solar correction

**Improved:**
- Centralized negative solar correction at fetch time in gateway_manager
  - Eliminates duplicate code across `/aggregates`, `/csv`, `/csv/v2`, `/json` endpoints
  - Removes unnecessary `deepcopy` on every request
  - All endpoints now automatically get consistent corrected data
- Moved inline `import json` statements to module-level imports in gateway_manager

---

### [0.1.3] - 2026-01-17

**Added:**
- Color-coded alert categorization in console UI
  - Notice alerts (green ✓): FWUpdateSucceeded, SystemConnectedToGrid, GridCodesWrite, PodCommissionTime
  - Info alerts (blue ℹ): ScheduledIslandContactorOpen, SelfTest
  - Warning alerts (yellow ⚠️): All other alerts
- Improved alert panel scrolling to fill available height

**Fixed:**
- Alert list scroll area now properly fills the panel height

---

### [0.1.2] - 2026-01-17

**Fixed:**
- Alerts panel scroll behavior corrected to use full card height

---

### [0.1.1] - 2026-01-17

**Added:**
- PyPI package support with `pip install pypowerwall-server`
- CLI command `pypowerwall-server` with full argument support
- `--setup` flag for Tesla Cloud authentication setup
- Static files now included in Python package distribution

**Fixed:**
- Package structure to include app/static/* files in distribution
- Authentication setup now uses subprocess to call pypowerwall correctly

---

### [0.1.0] - Initial Release

Initial release of PyPowerwall Server as next-generation evolution of pypowerwall proxy.

**Core Features:**
- Multi-gateway support for monitoring multiple Powerwall installations
- Background polling with intelligent caching (5-second default interval)
- Graceful degradation when gateways are temporarily offline
- WebSocket streaming for real-time updates (1-second intervals)
- Full backward compatibility with pypowerwall proxy endpoints
- TEDAPI, Cloud Mode, and FleetAPI connection support
- Tesla Power Flow animation UI with real-time updates
- Management console for gateway status
- Auto-generated API documentation (Swagger UI and ReDoc)
- Health monitoring endpoint: `/health`
- Comprehensive test suite with pytest
- Docker and docker-compose support
- Configuration via environment variables or YAML file

**API Endpoints:**
- Legacy proxy endpoints (backward compatible): `/vitals`, `/aggregates`, `/soe`, `/csv`, etc.
- Multi-gateway endpoints: `/api/gateways/*`
- Aggregate data endpoints: `/api/aggregate/*`
- WebSocket endpoints: `/ws/gateway/{id}` and `/ws/aggregate`

**Architecture:**
- FastAPI-based async server with sync pypowerwall integration
- ThreadPoolExecutor for non-blocking pypowerwall calls
- Exponential backoff for failed gateway connections
- Lazy initialization of pypowerwall connections
- Stateless server design (historical data in browser localStorage)
- Cached responses for instant API access
- Concurrent gateway polling using asyncio
- Dynamic thread pool sizing: max(10, num_gateways * 3)
- Automatic cleanup of dead WebSocket connections

**Connection Modes:**
- TEDAPI (local gateway access)
- Cloud Mode (remote access)
- FleetAPI support

**Deployment:**
- Docker and docker-compose
- Environment variable configuration
- YAML configuration file support

---

## Planned Features

### Future Releases

**MQTT Integration**
- Publish metrics to MQTT brokers
- Home Assistant MQTT discovery
- Configurable topic patterns and message formats

**Enhanced UI**
- Historical data visualization
- Multi-gateway dashboard
- Gateway comparison views
- Dark/light theme switching

**Performance**
- Configurable polling intervals per gateway
- Advanced caching strategies
- Metrics and monitoring

**Control Features**
- Enhanced control operations
- Batch control across multiple gateways
- Scheduling and automation

---

## Migration Notes

### From pypowerwall proxy

PyPowerwall Server is a drop-in replacement:
- All proxy API endpoints work unchanged
- Same environment variables supported
- No changes needed to Telegraf/Grafana integrations
- Simply change Docker image name

### Breaking Changes

None - Full backward compatibility maintained.

---

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for development guidelines and how to submit changes.

## Support

- **Issues:** https://github.com/jasonacox/pypowerwall-server/issues
- **Discussions:** https://github.com/jasonacox/pypowerwall-server/discussions
- **Wiki:** https://github.com/jasonacox/pypowerwall-server/wiki
