(function () {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const PROXY_BASE = typeof window._BASE === "string" ? window._BASE : "";
    const STORAGE_SUFFIX = PROXY_BASE ? `:${PROXY_BASE}` : "";
    const SETUP_TOKEN_KEY = `pw_setup_token${STORAGE_SUFFIX}`;
    const SETUP_REMEMBER_KEY = `pw_setup_remember${STORAGE_SUFFIX}`;
    const REQUEST_TIMEOUT_MS = 15000;
    // Long endpoints need room for pypowerwall's 30s per-transport timeouts
    // (httpx + urllib/requests fallback), FleetAPI's 60s token refresh and
    // v1r registration's refresh/site/command retry sequence.
    const NETWORK_REQUEST_TIMEOUT_MS = 180000;
    const OAUTH_REQUEST_TIMEOUT_MS = 300000;
    const V1R_REGISTER_TIMEOUT_MS = 600000;
    const state = {
        token: "",
        status: null,
        schema: null,
        gatewaySeq: 0,
        step: 1,
        initialSettings: {},
        validated: false,
        saved: false,
        savedSnapshot: null,
        gatewaysRendered: false,
        settingsRendered: false,
        dependencies: [],
        dependencySeq: 0,
        dependencyTimer: null,
        envRevision: null,
        envTarget: null,
        statusRefreshTimer: null,
        statusRefreshSeq: 0,
        statusSeq: 0,
        sessionSeq: 0,
        validationSeq: 0,
        configActionBusy: false,
        configActionSeq: 0,
        scanSeq: 0,
    };

    function motionBehavior() {
        return window.matchMedia &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth";
    }

    function escapeHtml(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function message(text, kind) {
        const box = $("global-message");
        if (!text) {
            box.hidden = true;
            box.textContent = "";
            box.className = "setup-alert";
            return;
        }
        box.hidden = false;
        box.textContent = text;
        box.className = "setup-alert " + (kind || "");
    }

    function updateReviewJson() {
        const reviewJson = $("review-json");
        if (!reviewJson) return;
        reviewJson.textContent = JSON.stringify(
            maskedRequest(buildRequest()),
            null,
            2
        );
    }

    function setValidationWarning(text) {
        const summary = $("validation-summary");
        if (!summary) return;
        summary.className = "notice warning";
        summary.textContent = text;
    }

    function markDirty() {
        state.validationSeq += 1;
        state.validated = false;
        const saveButton = $("save-config");
        if (saveButton) saveButton.disabled = true;
        if (state.step === 4) {
            updateReviewJson();
            setValidationWarning("The configuration changed. Validate again.");
        } else if (state.step === 5) {
            updateReviewJson();
            setValidationWarning(
                "Configuration changed since it was saved. Validate and save again."
            );
            if ($("setup-intro")) {
                setStep(4);
            } else {
                state.step = 4;
            }
            message(
                "Configuration changed since it was saved. Validate and save again.",
                "warning"
            );
        }
        if (!state.saved) return;
        state.saved = false;
        state.savedSnapshot = null;
        const pill = $("save-status");
        if (pill) {
            pill.textContent = "Not saved";
            pill.className = "status-pill";
        }
        const result = $("save-result");
        if (result) {
            result.className = "notice";
            result.textContent = "";
        }
    }

    function recordProgrammaticFieldChange(card) {
        markDirty();
        scheduleDependencyRefresh();
        if (card) invalidateStaleLoginContext(card);
    }

    function formSnapshot() {
        const gatewayFields = Array.from(
            document.querySelectorAll(".gateway-card")
        ).map((card) =>
            Array.from(card.querySelectorAll("[data-field]")).map((input) => [
                input.dataset.field,
                input.type === "checkbox" ? input.checked : input.value,
                input.dataset.secretCleared === "true" ? "cleared" : "",
            ])
        );
        const settings = Array.from(
            document.querySelectorAll("[data-setting]")
        ).map((input) => [
            input.dataset.setting,
            input.type === "checkbox" ? input.checked : input.value,
            input.dataset.secretCleared === "true" ? "cleared" : "",
        ]);
        return JSON.stringify({ gateways: gatewayFields, settings });
    }

    function configurationChangedSinceSave() {
        if (!state.saved || !state.savedSnapshot) return true;
        return formSnapshot() !== state.savedSnapshot;
    }

    function resetMigrationView() {
        state.envRevision = null;
        state.envTarget = null;
        const box = $("env-preview");
        if (box) {
            box.hidden = true;
            box.textContent = "";
        }
        const help = $("env-import-help");
        if (help) {
            help.hidden = true;
            help.textContent = "";
        }
        const status = $("env-import-status");
        if (status) {
            status.textContent = "";
            status.className = "hint migration-status";
        }
        const activate = $("activate-env");
        if (activate) activate.hidden = true;
    }

    function resetScanView() {
        state.scanSeq += 1;
        const results = $("scan-results");
        if (results) results.innerHTML = "";
        const status = $("scan-status");
        if (status) {
            status.textContent = "";
            status.className = "hint";
        }
        const cidr = $("scan-cidr");
        if (cidr) cidr.value = "";
        const section = $("scan-output");
        if (section) section.classList.add("collapsed");
        const toggle = $("scan-output-toggle");
        if (toggle) toggle.setAttribute("aria-expanded", "false");
    }

    function resetSetupSession() {
        state.sessionSeq += 1;
        state.statusSeq += 1;
        state.validationSeq += 1;
        state.configActionBusy = false;
        state.configActionSeq += 1;
        closeActiveDialog();
        clearStatusRefresh();
        if (state.dependencyTimer && typeof window.clearTimeout === "function") {
            window.clearTimeout(state.dependencyTimer);
        }
        state.token = "";
        state.status = null;
        state.schema = null;
        state.gatewaySeq = 0;
        state.step = 1;
        state.initialSettings = {};
        state.validated = false;
        state.saved = false;
        state.savedSnapshot = null;
        state.gatewaysRendered = false;
        state.settingsRendered = false;
        state.dependencies = [];
        state.dependencySeq += 1;
        state.dependencyTimer = null;
        resetMigrationView();
        resetScanView();

        const statusCard = $("status-card");
        if (statusCard) {
            const panelGrid =
                typeof statusCard.closest === "function"
                    ? statusCard.closest(".panel-grid")
                    : null;
            if (panelGrid) panelGrid.classList.remove("has-status");
            statusCard.hidden = true;
        }
        const gatewayList = $("gateway-list");
        if (gatewayList) gatewayList.innerHTML = "";
        const settingsRoot = $("settings-groups");
        if (settingsRoot) settingsRoot.innerHTML = "";
        const reviewJson = $("review-json");
        if (reviewJson) reviewJson.textContent = "";
        const validationSummary = $("validation-summary");
        if (validationSummary) {
            validationSummary.className = "notice";
            validationSummary.textContent = "";
        }
        const saveStatus = $("save-status");
        if (saveStatus) {
            saveStatus.textContent = "Ready";
            saveStatus.className = "status-pill ok";
        }
        const saveResult = $("save-result");
        if (saveResult) {
            saveResult.className = "notice";
            saveResult.textContent = "";
        }
        const readonlyPanel = $("config-readonly-panel");
        if (readonlyPanel) readonlyPanel.hidden = true;
        const readonlyActions = $("config-readonly-actions");
        if (readonlyActions) readonlyActions.hidden = true;
        resetConfigActionControls();
        if ($("setup-intro")) {
            setStep(1);
        } else {
            renderReadOnlyWarning();
        }
    }

    function resetConfigActionControls() {
        const writeButton = $("write-yaml-config");
        if (writeButton) {
            writeButton.disabled = false;
            writeButton.textContent = "Write to YAML";
        }
        const validateButton = $("validate-config");
        if (validateButton) validateButton.disabled = false;
        const saveButton = $("save-config");
        if (saveButton) {
            saveButton.disabled = true;
            saveButton.textContent = "Save configuration";
        }
        const previewButton = $("preview-env");
        if (previewButton) previewButton.disabled = false;
        const deleteButton = $("delete-config");
        if (deleteButton) deleteButton.disabled = false;
        const scanButton = $("scan-gateways");
        if (scanButton) {
            scanButton.disabled = false;
            scanButton.textContent = "Scan network";
        }
    }

    function beginConfigAction() {
        if (state.configActionBusy) return null;
        state.configActionSeq += 1;
        state.configActionBusy = true;
        return { id: state.configActionSeq, sessionSeq: state.sessionSeq };
    }

    function configActionCurrent(action) {
        return Boolean(
            action &&
                state.configActionBusy &&
                action.id === state.configActionSeq &&
                action.sessionSeq === state.sessionSeq
        );
    }

    function endConfigAction(action) {
        if (action && action.id === state.configActionSeq) {
            state.configActionBusy = false;
            return true;
        }
        return false;
    }

    function rememberSavedGatewayIds(gateways, cards) {
        const savedIds = (gateways || []).map((gateway) =>
            gateway && gateway.id ? String(gateway.id) : ""
        );
        const targets = cards || Array.from(document.querySelectorAll(".gateway-card"));
        targets.forEach((card, index) => {
            const input = card.querySelector('[data-field="id"]');
            const id = savedIds[index] || (input ? input.value.trim() : "");
            if (id) card.dataset.originalId = id;
        });
    }

    function markSavedValues(gateways) {
        document.querySelectorAll("[data-field]").forEach((input) => {
            if (["gw_pwd", "password"].includes(input.dataset.field)) return;
            input.dataset.initial = String(input.value);
        });
        document.querySelectorAll("[data-setting]").forEach((input) => {
            if (input.dataset.secretLabel) return;
            input.dataset.initial =
                input.type === "checkbox"
                    ? String(input.checked)
                    : String(input.value);
        });
        rememberSavedGatewayIds(gateways);
    }

    function propagateSiteId(value, origin) {
        const text = String(value == null ? "" : value).trim();
        document
            .querySelectorAll('[data-field="siteid"], [data-setting="siteid"]')
            .forEach((input) => {
                if (input !== origin && input.value !== text) {
                    input.value = text;
                }
                if (
                    text &&
                    input.dataset &&
                    input.dataset.field === "siteid"
                ) {
                    const card =
                        typeof input.closest === "function"
                            ? input.closest(".gateway-card")
                            : null;
                    if (card) {
                        if (card.dataset) delete card.dataset.v1rNeedsSite;
                        if (typeof card.querySelector === "function") {
                            updateV1rCheckVisibility(card);
                        }
                    }
                }
            });
    }

    function syncGatewayEmail(card, email) {
        if (!email) return false;
        const input = card.querySelector('[data-field="email"]');
        if (!input) return false;
        const next = String(email).trim();
        const changed = input.value !== next;
        if (changed) input.value = next;
        return changed;
    }

    function syncV1rEmail(card, email, options) {
        if (!email) return false;
        const next = String(email).trim();
        const v1rInput = card.querySelector(".v1r-email");
        if (v1rInput) v1rInput.value = next;
        let changed = false;
        if (options && options.gatewayIfEmpty) {
            const gateway = card.querySelector('[data-field="email"]');
            if (gateway && !gateway.value.trim() && next) {
                gateway.value = next;
                changed = true;
            }
        }
        return changed;
    }

    function syncSiteIdFields(siteid, card) {
        if (!siteid) return false;
        const next = String(siteid).trim();
        const elements = [];
        const add = (input) => {
            if (input && !elements.includes(input)) elements.push(input);
        };
        if (card) add(card.querySelector('[data-field="siteid"]'));
        const setting = document.querySelector('[data-setting="siteid"]');
        if (setting) add(setting);
        const all = document.querySelectorAll(
            '[data-field="siteid"], [data-setting="siteid"]'
        );
        if (all && typeof all.forEach === "function") {
            all.forEach((input) => add(input));
        } else if (all) {
            Array.from(all).forEach((input) => add(input));
        }
        const changed = elements.some((input) => input.value !== next);
        propagateSiteId(next, null);
        return changed;
    }

    function apiErrorText(detail) {
        if (typeof detail === "string") return detail;
        if (Array.isArray(detail)) {
            return (
                detail
                    .map((item) => {
                        if (typeof item === "string") return item;
                        if (item && typeof item === "object") {
                            return String(
                                item.msg || item.message || item.detail || ""
                            )
                                .replace(/^Value error,\s*/i, "")
                                .trim();
                        }
                        return "";
                    })
                    .filter(Boolean)
                    .join("\n") || "The request was rejected."
            );
        }
        if (detail && typeof detail === "object") {
            const message = detail.msg || detail.message || detail.detail;
            if (message) {
                return String(message).replace(/^Value error,\s*/i, "").trim();
            }
        }
        return detail ? JSON.stringify(detail) : "";
    }

    async function api(path, options) {
        const opts = Object.assign({}, options || {});
        const timeoutMs =
            typeof opts.timeoutMs === "number" && opts.timeoutMs > 0
                ? opts.timeoutMs
                : REQUEST_TIMEOUT_MS;
        delete opts.timeoutMs;
        opts.headers = Object.assign(
            {
                "Content-Type": "application/json",
                "X-PW-Setup-Token": state.token,
            },
            opts.headers || {}
        );
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        opts.signal = controller.signal;
        try {
            let response;
            let text;
            try {
                response = await fetch(`${PROXY_BASE}/api/setup${path}`, opts);
                text = await response.text();
            } catch (err) {
                const error = new Error(
                    controller.signal.aborted
                        ? "Request timed out."
                        : "Server unreachable."
                );
                error.status = 0;
                throw error;
            }
            let body = null;
            try {
                body = text ? JSON.parse(text) : null;
            } catch {
                body = text;
            }
            if (!response.ok) {
                const detail = body && body.detail ? body.detail : text;
                const error = new Error(
                    apiErrorText(detail) || ("HTTP " + response.status)
                );
                error.status = response.status;
                throw error;
            }
            return body;
        } finally {
            clearTimeout(timer);
        }
    }

    const MODE_DESCRIPTIONS = {
        tedapi:
            "Local data over the gateway WiFi (normally 192.168.91.1). Read-only locally. Adding Tesla email and auth path saves this as Hybrid: local reads, with Tesla Cloud control when a control secret is set.",
        tedapi_v1r:
            "Local data over the LAN, with the optional WiFi host for follower Powerwall data and LAN fallback, using a registered RSA key. With a control secret, reserve, mode, grid charging/export, max backup and islanding can be written locally; timed battery dispatch is a separate opt-in. Adding Tesla email and auth path saves this as Hybrid: local reads, with Tesla Cloud control when a control secret is set.",
        local:
            "Powerwall 2 local API, like the proxy's local mode. Detected on connect: the gateway answers /api/status. Read-only; cloud fields are not used, so choose Hybrid for cloud control.",
        basic_lan:
            "Powerwall 3 wired LAN, detected on connect when /api/status isn't served (re-checked after 5 minutes, then doubling up to 6 hours). Core metrics only: aggregates, battery level, grid status. Adding Tesla email and auth path saves this as Hybrid: local reads, with Tesla Cloud control when a control secret is set.",
        hybrid_tedapi:
            "Local customer login plus embedded TEDAPI; normally at the gateway WiFi address. Add Tesla email and auth path, and set a control secret, for cloud control.",
        cloud:
            "Tesla Cloud. Use the Cloud login panel below to create the auth files. Control writes require a control secret.",
        fleetapi:
            "Tesla FleetAPI. Uses a FleetAPI auth file, or the FleetAPI setup panel below. The Tesla account email is optional. Control writes require a control secret.",
        hybrid:
            "Reads stay local via TEDAPI v1r, TEDAPI, Local or Basic LAN. With a control secret, control writes use a Tesla Cloud connection; PW_CLOUD_HYBRID starts the cloud connection read-only. The cloud connection also fills values the local API lacks (Basic LAN mode and reserve). Grid charging/export reads are local in TEDAPI/v1r mode; v1r can write them locally.",
        hybrid_fleetapi:
            "Reads stay local; control writes use Tesla FleetAPI when a control secret is set. Requires a local credential, Tesla account email, auth path and FleetAPI login.",
    };

    const SETTING_LABELS = {
        siteid: "Site ID",
        server_host: "Bind address",
        pw_authpath: "Auth path",
        auth_mode: "Auth mode",
        cache_expire: "Polling interval",
        cache_ttl: "Cache TTL",
        tedapi_recovery: "TEDAPI recovery",
        tedapi_probe_interval: "TEDAPI probe interval",
        mqtt_qos: "MQTT QoS",
        proxy_base_url: "Proxy base URL",
        cors_origins: "CORS origins",
        local_first: "Local-first",
        wifi_v1r_fallback: "WiFi v1r fallback",
        neg_solar: "Allow negative solar",
        https_mode: "HTTPS mode",
        https_port: "HTTPS port",
        https_cert: "HTTPS certificate",
        https_key: "HTTPS private key",
        timeseries_retention: "Time-series retention",
        timeseries_daily_retention: "Time-series daily retention",
        timeseries_signal_retention: "Time-series signal retention",
        timeseries_signal_interval: "Time-series signal interval",
        timeseries_path: "Time-series path",
        fleetapi_http: "FleetAPI HTTP mode",
        cloud_energy: "Cloud lifetime energy",
        cloud_energy_refresh: "Cloud energy refresh",
        cloud_energy_timeout: "Cloud energy timeout",
        mqtt_ha_discovery: "MQTT HA discovery",
        mqtt_ha_prefix: "MQTT HA prefix",
        mqtt_topic_prefix: "MQTT topic prefix",
        mqtt_tls_ca_cert: "MQTT TLS CA certificate",
    };

    const SETTING_DESCRIPTIONS = {
        server_host: "Address to listen on. Also server.host in the config file.",
        server_port: "Port to listen on. Also server.port in the config file.",
        debug: "Debug logging, including one access log line per HTTP request.",
        https_mode:
            "Also serves HTTPS on the HTTPS port; HTTP keeps working for existing clients and health checks.",
        https_port:
            "HTTPS port when HTTPS mode is enabled. Not 8676, which Powerwall-Dashboard's weather service uses.",
        https_cert:
            "Path to a PEM certificate file for HTTPS, with the private key (both or neither). Without them the server generates a self-signed certificate once in /data/tls (else data/tls) and reuses it.",
        https_key: "Path to the PEM private key file for the HTTPS certificate (unencrypted).",
        proxy_base_url:
            "Sub-path when served behind a reverse proxy, e.g. /pypowerwall. The prefix is stripped from incoming paths and added to URLs in the UI pages.",
        cors_origins:
            "JSON array of allowed CORS origins. * allows any origin without credentials; an explicit list allows credentials.",
        style:
            "Power Flow theme at /: clear, black, white, grafana, grafana-dark, solar or dakboard. /?style= overrides it per request.",
        cache_expire: "Seconds between background polls. Data routes read from this cache.",
        browser_cache: "Accepted for proxy compatibility; the server does not use it.",
        timeout: "HTTP timeout in seconds for local gateway requests.",
        pool_maxsize: "pypowerwall HTTP connection pool size.",
        suppress_network_errors: "Accepted for proxy compatibility; the server does not use it.",
        network_error_rate_limit: "Accepted for proxy compatibility; the server does not use it.",
        fail_fast: "Accepted for proxy compatibility; the server does not use it.",
        graceful_degradation:
            "While a gateway is offline, keep serving its last good data for up to Cache TTL seconds.",
        health_check: "Accepted for proxy compatibility; the server does not use it.",
        cache_ttl:
            "Maximum age in seconds of the last good data served while offline; after that, data routes return their empty defaults.",
        tedapi_recovery:
            "Probe local gateways and reconnect when the connection drops to SolarOnly fallback. State shows in /health and /stats.",
        tedapi_probe_interval: "Seconds between those probes.",
        neg_solar:
            "Allow negative solar power, as in the proxy. With no, negative solar is set to 0 and added to home load.",
        rate_limit_enabled: "Enable per-client-IP fixed-window rate limiting on every HTTP route.",
        rate_limit_max_requests: "Requests per window per client IP.",
        rate_limit_window_seconds: "Window length in seconds.",
        rate_limit_max_buckets:
            "Client IPs tracked before stale or oldest entries are pruned.",
        siteid:
            "Tesla energy site ID on accounts with several sites; picks the site for Cloud and FleetAPI gateways and the site the hybrid cloud connection controls.",
        control_secret:
            "Enables all write routes; clients send it as the control token. Unset means read-only. The setup API also accepts it as the admin token.",
        islanding_cooldown:
            "Minimum seconds between TEDAPI v1r islanding commands per gateway; 0 disables the cooldown.",
        battery_dispatch:
            "Yes enables timed battery dispatch (POST /control/dispatch and the Console panel). Needs PW_CONTROL_SECRET and a local TEDAPI v1r connection. POST /control/resume works without it.",
        cloud_hybrid:
            "Starts the hybrid cloud connection without PW_CONTROL_SECRET, for its read-only values where the local transport cannot provide them (for example Basic LAN mode and reserve). TEDAPI/v1r read grid charging/export locally; v1r also writes them. With PW_CONTROL_SECRET set it starts anyway. PW_EMAIL alone does not start it.",
        cloud_read_fallback:
            "Reads the Cloud-mode data set from the bound Cloud/FleetAPI connection after three consecutive failed local polls. Needs an unambiguous site (PW_SITEID, .pypowerwall.site, a single-site account or a live FleetAPI connection); PW_FAILOVER=no disables it.",
        cloud_energy:
            "Overlays Tesla Cloud lifetime energy counters (grid import/export, battery charge/discharge, solar generation and home usage) on the meter aggregates. Local power, voltage and current stay local. Needs existing Cloud/FleetAPI auth and an unambiguous site. The first complete refresh can step a counter down once; after that, lower or missing Cloud values keep the previous counter.",
        cloud_energy_refresh:
            "Seconds between Cloud lifetime energy refreshes. Default 3600; minimum 900. Lower values are clamped at startup.",
        cloud_energy_timeout:
            "Per-call timeout in seconds for the lifetime history request. Default 15; minimum 1. It applies to the shared Cloud/FleetAPI connection; PW_TIMEOUT and the connection itself are unchanged.",
        local_first:
            "Sends reserve, mode and grid writes over a confirmed local v1r connection first, even when a hybrid cloud connection exists. Needs a v1r or hybrid gateway.",
        wifi_v1r_fallback:
            "Makes signed WiFi-v1r the only leader route after the library's LAN failover trips, for reads and for reserve/mode/grid, max backup and islanding writes; there is no legacy WiFi TEDAPI fallback. Needs PW_WIFI_HOST and an RSA key.",
        failover:
            "pypowerwall transport failover. No pins the configured transports: the v1r leader stays on the wired LAN, failed requests are not rerouted, and a local connection never falls back to Cloud or FleetAPI.",
        fleetapi_http:
            "1.1 forces HTTP/1.1 for all Tesla FleetAPI requests (default: HTTP/2), including a hybrid cloud connection that uses FleetAPI. Escape hatch for intermittent HTTP/2 connection-reuse errors (COMPRESSION_ERROR, h2 state errors) on some sites; reported in /stats under config.",
        pw_authpath:
            "Directory with the Tesla auth files. Also the default auth directory for the hybrid cloud connection. FleetAPI uses .pypowerwall.fleetapi.",
        auth_mode: "Accepted for proxy compatibility; the server does not use it.",
        cache_file:
            "pypowerwall auth cache file. Defaults to PW_AUTH_PATH/.powerwall, else /tmp/.powerwall.",
        timeseries_retention:
            "Raw power sample retention. 0 = unlimited; -1 disables the whole subsystem (no SQLite file, no /history data).",
        timeseries_daily_retention:
            "Retention of daily kWh totals and daily temperature/fan rollups. 0 = unlimited.",
        timeseries_signal_retention:
            "Raw Powerwall temperature/fan sample retention. 0 = unlimited; -1 stops recording them.",
        timeseries_signal_interval:
            "Seconds between temperature/fan samples per gateway; values below 30s are raised to 30s.",
        timeseries_path:
            "SQLite database path. Defaults to /data/timeseries.db if /data exists, else data/timeseries.db.",
        mqtt_host: "Broker host or IP. Required to enable MQTT.",
        mqtt_port: "Broker port.",
        mqtt_username: "Broker username.",
        mqtt_password: "Broker password.",
        mqtt_tls: "Connect with TLS.",
        mqtt_tls_ca_cert: "CA certificate path for TLS.",
        mqtt_tls_insecure: "Skip broker certificate verification. Testing only.",
        mqtt_topic_prefix: "Root topic prefix.",
        mqtt_retain: "Publish retained messages.",
        mqtt_qos: "QoS level (0, 1 or 2).",
        mqtt_ha_discovery: "Publish Home Assistant discovery payloads.",
        mqtt_ha_prefix: "Home Assistant discovery prefix.",
        mqtt_client_id: "MQTT client identifier.",
        mqtt_keepalive: "Keepalive in seconds.",
        mqtt_controls:
            "Opt-in bitmask for Home Assistant controls (needs PW_CONTROL_SECRET and MQTT_USERNAME/MQTT_PASSWORD): 1 reserve (incl. reserve_hold), 2 mode, 4 grid_charging, 8 grid_export, 16 islanding, 32 battery dispatch/resume. 15 = value controls, 31 = value controls + islanding, 63 = all, 0 = monitoring only. Existing 15/31 masks do not enable dispatch. Islanding and dispatch need v1r; dispatch also needs PW_BATTERY_DISPATCH=yes. Anything other than an integer 0-63 is logged as an error and treated as 0.",
    };

    const MQTT_CONTROL_CHOICES = [
        { value: "0", label: "0 — Monitoring only" },
        { value: "1", label: "1 — Backup reserve" },
        { value: "2", label: "2 — Operating mode" },
        { value: "4", label: "4 — Grid charging" },
        { value: "8", label: "8 — Grid export" },
        { value: "15", label: "15 — Backup reserve, mode, grid charging and grid export" },
        { value: "16", label: "16 — Islanding" },
        { value: "31", label: "31 — Backup reserve, mode, grid charging, grid export and islanding" },
        { value: "32", label: "32 — Battery dispatch/resume" },
        { value: "47", label: "47 — Backup reserve, mode, grid charging, grid export and battery dispatch/resume" },
        { value: "63", label: "63 — All controls" },
    ];

    const SETTING_MINIMUMS = {
        cloud_energy_refresh: 900,
        cloud_energy_timeout: 1,
    };

    const SETTING_CHOICES = {
        style: [
            { value: "clear", label: "Clear" },
            { value: "black", label: "Black" },
            { value: "white", label: "White" },
            { value: "grafana", label: "Grafana" },
            { value: "grafana-dark", label: "Grafana Dark" },
            { value: "solar", label: "Solar" },
            { value: "dakboard", label: "Dakboard" },
        ],
        auth_mode: [{ value: "cookie", label: "cookie" }],
        fleetapi_http: [
            { value: "", label: "Default (HTTP/2)" },
            { value: "1.1", label: "1.1 (HTTP/1.1)" },
        ],
        mqtt_qos: [
            { value: "0", label: "0" },
            { value: "1", label: "1" },
            { value: "2", label: "2" },
        ],
        mqtt_controls: MQTT_CONTROL_CHOICES,
    };

    const MQTT_CONTROLS_WARNING = [
        "<strong>⚠️ WARNING — USE AT YOUR OWN RISK</strong>",
        "<p>MQTT controls let anything allowed to publish to the control topics on your MQTT broker (<code>{MQTT_TOPIC_PREFIX}/+/control/+/set</code>; on a broker without an ACL, that's every client) change how your Powerwall runs: the backup reserve, the operating mode, grid charging and grid export, and (with <code>16</code>) disconnecting your home from the grid. A misconfigured or compromised broker, a hacked smart-home device, a buggy automation or a simple mistake could:</p>",
        "<ul><li>cause a <strong>power outage</strong> in your home,</li><li>leave you <strong>without backup power</strong> when the grid goes down (for example, a reserve set to 0),</li><li><strong>damage</strong> equipment or appliances, or</li><li>raise your energy costs or conflict with your utility agreement.</li></ul>",
        '<p>This software is provided "as is", without warranty of any kind (see the MIT license), and is not made or supported by Tesla. <strong>By setting <code>MQTT_CONTROLS</code> to anything other than <code>0</code>, you acknowledge these risks and accept full responsibility for the results.</strong> Think twice before turning this on: enable only the controls you need, leave going off grid (<code>16</code>) off unless you truly need it, and secure your broker first.</p>',
    ].join("");

    const BATTERY_DISPATCH_WARNING = [
        "<strong>⚠️ WARNING — USE AT YOUR OWN RISK. IT COULD VOID YOUR WARRANTY.</strong>",
        "<p>Battery dispatch takes direct control of your Powerwall's battery through an undocumented Tesla command. It is meant only for people who know what they are doing.</p>",
        "<p><strong>Battery dispatch could void or limit your Tesla Powerwall warranty.</strong> The Powerwall warranty quoted in pypowerwall#450 gives unlimited cycles only for solar self-consumption, time-based control and backup; any other use is limited to 37.8 MWh of total energy throughput. Check your warranty first.</p>",
        "<ul><li>A <strong>discharge</strong> overrides the backup reserve and the grid export setting. It can drain the battery below your reserve, leaving you <strong>without backup power</strong> if the grid goes down, and it can <strong>export to the grid</strong> even with export set to <code>pv_only</code> or <code>never</code>, which may conflict with your utility agreement.</li><li>A <strong>charge</strong> can draw power from the grid at your current rate, and may ignore the grid charging setting (not yet verified).</li><li>Behavior during a grid outage, and on firmware we haven't tested, is unknown, and any Tesla firmware update could change it.</li></ul>",
        "<p><strong>We have no idea whether incorrect use could damage your home, your Powerwall system or the grid.</strong> This software is provided \"as is\", without warranty of any kind (see the MIT license), and is not made or supported by Tesla. Battery dispatch is off unless you set <code>PW_BATTERY_DISPATCH=yes</code>. <strong>By setting it, you accept these risks and full responsibility for the results.</strong></p>",
    ].join("");

    const ISLANDING_WARNING = [
        "<strong>⚠️ WARNING — Grid island control physically operates your home's grid contactor. Use with extreme care.</strong>",
        "<p>Going off-grid can interrupt power and temporarily interrupt solar production. While islanded, Powerwall may raise the home's electrical frequency to limit or stop solar production, particularly when the battery is near full or available charging capacity is limited. This can cause lights to flicker and affect frequency-sensitive equipment.</p>",
        "<p>Your home depends on available battery and solar power while disconnected from the grid; if those cannot support the load, your home can lose power. Do not assume that a nearly full battery guarantees a seamless transition.</p>",
        "<p>Do not automate these commands without understanding the failure modes; test only when someone is present. An acknowledgement is not confirmation that the home changed grid state: check <code>GET /api/system_status/grid_status</code> after the transition, allowing for the configured polling interval. After an error or timeout, the outcome may be unknown and the command may still complete; do not automatically retry or send the opposite command.</p>",
    ].join("");

    const SETTING_WARNINGS = {
        battery_dispatch: BATTERY_DISPATCH_WARNING,
        mqtt_controls: MQTT_CONTROLS_WARNING,
        islanding_cooldown: ISLANDING_WARNING,
    };

    function settingWarningHtml(name) {
        const html = SETTING_WARNINGS[name];
        if (!html) return "";
        if (name !== "mqtt_controls") return html;
        const input = document.querySelector(
            '[data-setting="mqtt_topic_prefix"]'
        );
        const configured = input
            ? input.value
            : state.initialSettings.mqtt_topic_prefix;
        const prefix = String(configured || "pypowerwall").trim() || "pypowerwall";
        return html.replace("{MQTT_TOPIC_PREFIX}", escapeHtml(prefix));
    }

    const SETTING_GROUP_ORDER = [
        "Server, HTTPS and UI",
        "Performance and robustness",
        "Rate limiting",
        "Local and WiFi fallback",
        "Cloud and failover",
        "Control and safety",
        "MQTT and Home Assistant",
        "Time series",
        "Files and legacy",
        "Advanced",
    ];

    const SETTING_ORDER = [
        "server_host",
        "server_port",
        "proxy_base_url",
        "cors_origins",
        "debug",
        "style",
        "https_mode",
        "https_port",
        "https_cert",
        "https_key",
        "cache_expire",
        "timeout",
        "pool_maxsize",
        "cache_ttl",
        "graceful_degradation",
        "tedapi_recovery",
        "tedapi_probe_interval",
        "neg_solar",
        "browser_cache",
        "suppress_network_errors",
        "network_error_rate_limit",
        "fail_fast",
        "health_check",
        "rate_limit_enabled",
        "rate_limit_max_requests",
        "rate_limit_window_seconds",
        "rate_limit_max_buckets",
        "local_first",
        "wifi_v1r_fallback",
        "siteid",
        "failover",
        "fleetapi_http",
        "cloud_hybrid",
        "cloud_read_fallback",
        "cloud_energy",
        "cloud_energy_refresh",
        "cloud_energy_timeout",
        "control_secret",
        "islanding_cooldown",
        "battery_dispatch",
        "mqtt_host",
        "mqtt_port",
        "mqtt_username",
        "mqtt_password",
        "mqtt_tls",
        "mqtt_tls_ca_cert",
        "mqtt_tls_insecure",
        "mqtt_topic_prefix",
        "mqtt_retain",
        "mqtt_qos",
        "mqtt_ha_discovery",
        "mqtt_ha_prefix",
        "mqtt_client_id",
        "mqtt_keepalive",
        "mqtt_controls",
        "timeseries_retention",
        "timeseries_daily_retention",
        "timeseries_signal_retention",
        "timeseries_signal_interval",
        "timeseries_path",
        "pw_authpath",
        "auth_mode",
        "cache_file",
    ];

    const SECRET_EYE_OPEN =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    const SECRET_EYE_CLOSED =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
    const INFO_ICON =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
    const WARN_ICON =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

    function settingLabel(name) {
        let text = SETTING_LABELS[name];
        if (!text) {
            text = name.replace(/_/g, " ");
            text = text.replace(/\b(https|mqtt|ha|cors|url|id|tls|ca|fleetapi|api)\b/gi, (word) =>
                word.toLowerCase() === "fleetapi"
                    ? "FleetAPI"
                    : word.toUpperCase()
            );
            text = text.charAt(0).toUpperCase() + text.slice(1);
        }
        return text;
    }

    function settingIsOptional(field) {
        return Boolean(field && String(field.type || "").includes("Optional"));
    }

    function enhanceSecretInputs(root) {
        const scope = root || document;
        scope.querySelectorAll('input[type="password"]').forEach((input) => {
            if (input.dataset.secretEnhanced === "true" || input.closest(".control-token-row")) {
                return;
            }
            input.dataset.secretEnhanced = "true";
            const row = document.createElement("div");
            row.className = "control-token-row";
            if (input.id === "setting-control_secret") {
                row.classList.add("has-secret-actions");
            }
            input.parentNode.insertBefore(row, input);
            row.appendChild(input);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "control-btn control-icon-btn";
            button.innerHTML = SECRET_EYE_OPEN;
            const noun = input.dataset.secretLabel || "password";
            button.title = "Show " + noun;
            button.setAttribute("aria-label", "Show " + noun);
            if (input.id) button.setAttribute("aria-controls", input.id);
            button.addEventListener("click", () => {
                const show = input.type === "password";
                input.type = show ? "text" : "password";
                button.innerHTML = show ? SECRET_EYE_CLOSED : SECRET_EYE_OPEN;
                button.title = (show ? "Hide " : "Show ") + noun;
                button.setAttribute("aria-label", button.title);
            });
            row.appendChild(button);
            const isSettingSecret = input.id && input.id.startsWith("setting-");
            const isGatewaySecret = ["gw_pwd", "password"].includes(
                input.dataset.field
            );
            if (isSettingSecret || isGatewaySecret) {
                const clear = document.createElement("button");
                clear.type = "button";
                clear.className = "control-btn";
                clear.textContent = "Clear";
                clear.title = "Clear the stored secret";
                clear.setAttribute("aria-label", "Clear the stored secret");
                clear.addEventListener("click", () => {
                    input.value = "";
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    input.dataset.secretCleared = "true";
                });
                row.appendChild(clear);
                input.addEventListener("input", () => {
                    delete input.dataset.secretCleared;
                });
            }
            if (input.id === "setting-control_secret") {
                const generate = document.createElement("button");
                generate.type = "button";
                generate.className = "control-btn";
                generate.textContent = "Generate";
                generate.title = "Generate a random control token";
                generate.setAttribute("aria-label", "Generate a random control token");
                generate.addEventListener("click", () => {
                    const bytes = new Uint8Array(32);
                    crypto.getRandomValues(bytes);
                    input.type = "text";
                    input.value = Array.from(bytes, (byte) =>
                        byte.toString(16).padStart(2, "0")
                    ).join("");
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    button.innerHTML = SECRET_EYE_CLOSED;
                    button.title = "Hide token";
                    button.setAttribute("aria-label", "Hide token");
                });
                row.appendChild(generate);
            }
        });
    }

    function isRememberedSetupToken() {
        return $("setup-remember") && $("setup-remember").checked === true;
    }

    function clearStoredSetupToken() {
        try {
            localStorage.removeItem(SETUP_TOKEN_KEY);
            sessionStorage.removeItem(SETUP_TOKEN_KEY);
        } catch {}
    }

    function storeSetupToken(value) {
        const token = String(value || "").trim();
        try {
            if (!token) {
                clearStoredSetupToken();
                return;
            }
            if (isRememberedSetupToken()) {
                localStorage.setItem(SETUP_TOKEN_KEY, token);
                sessionStorage.removeItem(SETUP_TOKEN_KEY);
            } else {
                sessionStorage.setItem(SETUP_TOKEN_KEY, token);
                localStorage.removeItem(SETUP_TOKEN_KEY);
            }
        } catch {}
    }

    function initSetupTokenStorage() {
        const input = $("setup-token");
        const rememberBox = $("setup-remember");
        let saved = "";
        try {
            saved = localStorage.getItem(SETUP_TOKEN_KEY) || "";
            const remember = !!saved || localStorage.getItem(SETUP_REMEMBER_KEY) === "1";
            if (rememberBox) rememberBox.checked = remember;
            if (!saved) saved = sessionStorage.getItem(SETUP_TOKEN_KEY) || "";
        } catch {
            saved = "";
        }
        if (saved && input) input.value = saved;
        if (input) {
            input.addEventListener("input", () => storeSetupToken(input.value));
        }
        if (rememberBox) {
            rememberBox.addEventListener("change", () => {
                try {
                    localStorage.setItem(SETUP_REMEMBER_KEY, rememberBox.checked ? "1" : "0");
                } catch {}
                storeSetupToken(input ? input.value : "");
            });
        }
        if (typeof window.addEventListener === "function") {
            window.addEventListener("storage", (event) => {
                if (!event || event.key !== SETUP_TOKEN_KEY || event.newValue !== null) {
                    return;
                }
                if (input) input.value = "";
                if (rememberBox) rememberBox.checked = false;
                if (state.token) {
                    resetSetupSession();
                    message(
                        "The setup token was cleared in another tab. Enter it again to reconnect.",
                        "warning"
                    );
                }
            });
        }
    }

    function fieldLabel(field) {
        const isFieldLabel = (child) =>
            child.tagName === "LABEL" &&
            !child.classList.contains("control-remember") &&
            !child.classList.contains("control-toggle");
        const direct = Array.from(field.children).find(isFieldLabel);
        if (direct) return direct;
        const row = Array.from(field.children).find(
            (child) => child.classList && child.classList.contains("control-label-row")
        );
        return row
            ? row.querySelector("label:not(.control-remember):not(.control-toggle)")
            : null;
    }

    function fieldHints(field) {
        return Array.from(field.children).filter(
            (child) => child.classList && child.classList.contains("hint")
        );
    }

    function fieldLabelText(label) {
        const clone = label.cloneNode(true);
        clone.querySelectorAll(".optional").forEach((node) => node.remove());
        return clone.textContent.replace(/\s+/g, " ").trim();
    }

    let activeDialogFinish = null;

    function closeActiveDialog() {
        if (activeDialogFinish) activeDialogFinish(false);
    }

    function openDialog(options) {
        const config = Object.assign(
            { mode: "info", okLabel: "Close", showCancel: false },
            options || {}
        );
        const dialog = $("setup-info-dialog");
        const plainBody =
            config.body ||
            (config.bodyNodes
                ? config.bodyNodes
                      .map((node) => node.textContent.replace(/\s+/g, " ").trim())
                      .filter(Boolean)
                      .join("\n\n")
                : "");
        if (!dialog || typeof dialog.showModal !== "function") {
            if (!config.showCancel) {
                window.alert(config.title + (plainBody ? "\n\n" + plainBody : ""));
                return Promise.resolve(true);
            }
            return Promise.resolve(
                window.confirm(config.title + (plainBody ? "\n\n" + plainBody : ""))
            );
        }
        if (activeDialogFinish) {
            activeDialogFinish(false);
        }

        const ok = $("setup-info-ok");
        const cancel = $("setup-info-cancel");
        const body = $("setup-info-body");
        dialog.className = "confirm-dialog " + config.mode;
        $("setup-info-icon").innerHTML = config.mode === "info" ? INFO_ICON : WARN_ICON;
        $("setup-info-title").textContent = config.title;
        body.replaceChildren();
        if (config.bodyNodes && config.bodyNodes.length) {
            config.bodyNodes.forEach((node) => body.appendChild(node));
        } else {
            body.textContent = plainBody;
        }
        ok.textContent = config.okLabel;
        ok.className =
            "control-btn " + (config.mode === "danger" ? "confirm-danger" : "confirm-proceed");
        cancel.hidden = !config.showCancel;
        cancel.textContent = config.cancelLabel || "Cancel";

        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                cleanup();
                if (activeDialogFinish === finish) activeDialogFinish = null;
                if (dialog.open) dialog.close();
                resolve(value);
            };
            const onOk = () => finish(true);
            const onCancel = () => finish(false);
            const onDialogCancel = (event) => {
                event.preventDefault();
                finish(false);
            };
            const onClose = () => finish(false);
            const onBackdrop = (event) => {
                if (event.target === dialog) finish(false);
            };
            function cleanup() {
                ok.removeEventListener("click", onOk);
                cancel.removeEventListener("click", onCancel);
                dialog.removeEventListener("cancel", onDialogCancel);
                dialog.removeEventListener("close", onClose);
                dialog.removeEventListener("click", onBackdrop);
            }
            activeDialogFinish = finish;
            ok.addEventListener("click", onOk);
            cancel.addEventListener("click", onCancel);
            dialog.addEventListener("cancel", onDialogCancel);
            dialog.addEventListener("close", onClose);
            dialog.addEventListener("click", onBackdrop);
            dialog.showModal();
            (config.showCancel ? cancel : ok).focus();
        });
    }

    function confirmAction(title, body, options) {
        return openDialog(
            Object.assign(
                {
                    mode: "caution",
                    title: title,
                    body: body,
                    okLabel: "Continue",
                    showCancel: true,
                },
                options || {}
            )
        );
    }

    function openFieldInfo(button) {
        const field = button.closest("[data-info-field], .field, .settings-field");
        if (!field) return;
        const label = fieldLabel(field);
        const title = button.dataset.infoTitle || (label ? fieldLabelText(label) : "Field information");
        const nodes = fieldHints(field)
            .map((hint) => {
                const clone = hint.cloneNode(true);
                clone.hidden = false;
                clone.classList.remove("hint");
                clone.classList.add("dialog-hint");
                return clone;
            })
            .filter((node) => node.textContent.trim());
        openDialog({
            mode: "info",
            title: title,
            bodyNodes: nodes,
            okLabel: "Close",
            showCancel: false,
        });
    }

    function enhanceFieldHints(root) {
        const scope = root || document;
        scope.querySelectorAll("[data-info-field], .field, .settings-field").forEach((field) => {
            if (field.dataset.infoEnhanced === "true") return;
            const label = fieldLabel(field);
            if (!label) return;
            const hints = fieldHints(field).filter((hint) => hint.textContent.trim());
            if (!hints.length) return;
            field.dataset.infoEnhanced = "true";
            const row = document.createElement("div");
            row.className = "control-label-row";
            label.parentNode.insertBefore(row, label);
            row.appendChild(label);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "control-btn control-icon-btn control-info-btn";
            button.innerHTML = INFO_ICON;
            const labelText = fieldLabelText(label);
            button.dataset.infoTitle = labelText;
            button.title = "About " + labelText;
            button.setAttribute("aria-label", "About " + labelText);
            button.setAttribute("aria-haspopup", "dialog");
            button.setAttribute("aria-controls", "setup-info-dialog");
            button.addEventListener("click", () => openFieldInfo(button));
            row.appendChild(button);
            hints.forEach((hint) => {
                hint.hidden = true;
            });
        });
    }

    function setStep(step) {
        state.step = step;
        $("setup-intro").hidden = step > 1;
        if (step > 1 && !$("global-message").classList.contains("error")) {
            message("");
        }
        document.querySelectorAll(".wizard-step").forEach((panel) => {
            panel.classList.toggle("active", Number(panel.dataset.stepPanel) === step);
        });
        document.querySelectorAll("#stepper li").forEach((item) => {
            const value = Number(item.dataset.step);
            item.classList.toggle("active", value === step);
            item.classList.toggle("done", value < step);
            const button = item.querySelector(".stepper-step");
            if (button) {
                if (value === step) {
                    button.setAttribute("aria-current", "step");
                } else {
                    button.removeAttribute("aria-current");
                }
            }
        });
        if (step === 2 || step === 3) {
            scheduleDependencyRefresh(0);
        } else if (state.dependencyTimer) {
            window.clearTimeout(state.dependencyTimer);
            state.dependencyTimer = null;
        }
        renderReadOnlyWarning();
        window.scrollTo({ top: 0, behavior: motionBehavior() });
    }

    function blockConfigActionNavigation() {
        if (!state.configActionBusy) return false;
        message(
            "A configuration action is still running. Wait for it to finish.",
            "warning"
        );
        return true;
    }

    function openStep(step) {
        if (!Number.isInteger(step)) return;
        if (blockConfigActionNavigation()) return;
        if (step > 1 && !state.status) {
            message("Connect with the setup token first.", "warning");
            return;
        }
        if (step === 5) {
            if (!state.saved) {
                if (state.status && state.status.can_write === false) {
                    message("");
                    const panel = $("config-readonly-panel");
                    if (panel && !panel.hidden) {
                        panel.scrollIntoView({
                            block: "center",
                            behavior: motionBehavior(),
                        });
                    } else {
                        const warnings = $("status-warnings");
                        if (warnings) {
                            warnings.scrollIntoView({
                                block: "center",
                                behavior: motionBehavior(),
                            });
                        }
                    }
                    return;
                }
                message("Save the configuration first.", "warning");
                return;
            }
            if (configurationChangedSinceSave()) {
                markDirty();
                message(
                    "The configuration changed since it was saved. Save it again before activating.",
                    "warning"
                );
                return;
            }
        }
        if (step === 4) {
            renderReview();
            return;
        }
        setStep(step);
    }

    function statusLabel(value) {
        const labels = {
            unconfigured: "Not configured",
            configured: "Configured",
            partial: "Partially configured",
            invalid: "Invalid configuration",
            unreachable: "Gateway unreachable",
            auth_failed: "Authentication failed",
            env_managed: "Managed by environment",
            restart_required: "Restart required",
            none: "None",
            pw_config: "PW_CONFIG",
            pw_gateways: "PW_GATEWAYS",
            legacy_env: "Legacy environment",
            default_file: "Default file",
        };
        const key = String(value || "").toLowerCase();
        return labels[key] || (value ? String(value) : "Unknown");
    }

    function statusPillKind(value) {
        const state = String(value || "").toLowerCase();
        if (state === "configured") return "ok";
        if (state === "partial" || state === "env_managed" || state === "restart_required") {
            return "warning";
        }
        if (state === "invalid" || state === "unreachable" || state === "auth_failed") {
            return "error";
        }
        return "";
    }

    function renderStatus() {
        const status = state.status;
        $("status-card").hidden = false;
        const panelGrid = $("status-card").closest(".panel-grid");
        if (panelGrid) panelGrid.classList.add("has-status");
        const pillKind = statusPillKind(status.state);
        $("status-pill").className = "status-pill" + (pillKind ? " " + pillKind : "");
        $("status-pill").textContent = statusLabel(status.state);
        $("status-source").textContent = statusLabel(status.config_source);
        $("status-path").textContent = status.config_path || "—";
        $("status-gateways").textContent = String(status.gateway_count);
        $("status-writable").textContent = status.can_write ? "Yes" : "No";
        const warnings = $("status-warnings");
        const items = (status.warnings || []).slice();
        if (status.config_error) {
            items.unshift(status.config_error);
        }
        if (!status.can_write) {
            items.unshift(readOnlySaveNote().trim());
        }
        if (items.length) {
            warnings.hidden = false;
            warnings.className = "notice warning";
            warnings.innerHTML = items.map((item) => "<div>" + escapeHtml(item) + "</div>").join("");
        } else {
            warnings.hidden = true;
        }
        $("continue-to-gateways").disabled = false;
        $("delete-config").hidden = !(
            status.can_write &&
            status.config_source === "default_file" &&
            status.config_file_revision
        );
        const migration = $("migration-section");
        if (migration) {
            migration.hidden = !status.env_migration_available;
            if (migration.hidden) {
                resetMigrationView();
            }
        }
        state.initialSettings = Object.assign({}, status.settings || {});
        renderReadOnlyWarning();
    }

    function loadGateways() {
        const list = $("gateway-list");
        list.innerHTML = "";
        state.gatewaySeq = 0;
        const configs = (state.status && state.status.gateway_configs) || [];
        const fallbackSiteId =
            (state.status &&
                state.status.settings &&
                state.status.settings.siteid) ||
            (state.status && state.status.effective_siteid) ||
            "";
        if (!configs.length) {
            addGateway({ siteid: fallbackSiteId });
        } else {
            configs.forEach((config) =>
                addGateway(
                    fallbackSiteId
                        ? Object.assign({}, config, { siteid: fallbackSiteId })
                        : config
                )
            );
        }
    }

    function addGateway(config) {
        markDirty();
        const template = $("gateway-template");
        const fragment = template.content.cloneNode(true);
        const card = fragment.querySelector(".gateway-card");
        const index = state.gatewaySeq++;
        card.dataset.originalId = config.id || "";
        card.querySelector(".gateway-index").textContent = "Gateway " + (index + 1);
        card.querySelector(".gateway-title").textContent = config.name || config.id || "New gateway";
        const set = (field, value) => {
            const input = card.querySelector('[data-field="' + field + '"]');
            if (input && value !== undefined && value !== null) {
                input.value = value;
                input.dataset.initial = String(value);
            }
        };
        [
            "id",
            "name",
            "mode",
            "type",
            "host",
            "port",
            "timezone",
            "rsa_key_path",
            "wifi_host",
            "email",
            "authpath",
            "siteid",
        ].forEach((field) => set(field, config[field]));
        if (!config.mode) {
            card.querySelector('[data-field="mode"]').value = "tedapi";
        }
        if (!config.timezone) {
            const defaults =
                (state.schema && state.schema.gateway_defaults) || {};
            card.querySelector('[data-field="timezone"]').value =
                defaults.timezone || "America/Los_Angeles";
        }
        card.querySelectorAll("[data-field]").forEach((input) => {
            input.id = "gateway-" + index + "-" + input.dataset.field;
            const field = input.closest(".field");
            const label = field ? field.querySelector("label") : null;
            if (label) label.htmlFor = input.id;
        });
        const siteInput = card.querySelector('[data-field="siteid"]');
        if (siteInput) {
            siteInput.addEventListener("input", () => {
                propagateSiteId(siteInput.value, siteInput);
            });
        }
        const mode = card.querySelector('[data-field="mode"]');
        mode.addEventListener("change", () => updateModeFields(card));
        card.addEventListener("input", () => {
            updateV1rFormChange(card);
        });
        card.addEventListener("change", () => {
            updateV1rFormChange(card);
        });
        const refreshTitle = () => {
            const name = card.querySelector('[data-field="name"]').value.trim();
            const id = card.querySelector('[data-field="id"]').value.trim();
            card.querySelector(".gateway-title").textContent =
                name || id || "New gateway";
        };
        card.querySelector('[data-field="id"]').addEventListener("input", refreshTitle);
        card.querySelector('[data-field="name"]').addEventListener("input", refreshTitle);
        card.querySelector(".remove-gateway").addEventListener("click", async () => {
            if (cardActionBusy(card)) return;
            const sessionSeq = state.sessionSeq;
            const name = card.querySelector(".gateway-title").textContent.trim() || "this gateway";
            const fields = [
                "id",
                "name",
                "host",
                "gw_pwd",
                "password",
                "email",
                "authpath",
                "rsa_key_path",
                "wifi_host",
                "siteid",
            ];
            const hasData = fields.some((field) => {
                const input = card.querySelector('[data-field="' + field + '"]');
                return input && String(input.value || "").trim() !== "";
            });
            if (hasData) {
                const confirmed = await confirmAction(
                    "Remove gateway?",
                    "Remove " +
                        name +
                        " from this form? Nothing is saved until you save the configuration.",
                    { mode: "danger", okLabel: "Remove" }
                );
                if (!confirmed) return;
            }
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            card.remove();
            markDirty();
            renumberGateways();
            scheduleDependencyRefresh(0);
        });
        card.querySelector(".test-gateway").addEventListener("click", () => testGateway(card));
        card.querySelector(".network-status").addEventListener("click", () => readNetworkStatus(card));
        card.querySelector(".authorized-clients-refresh").addEventListener("click", () =>
            refreshAuthorizedClients(card, card.querySelector(".authorized-clients-details").checked)
        );
        card.querySelector(".authorized-clients-details").addEventListener("change", (event) => {
            if (!card.querySelector("[data-authorized-clients]").hidden) {
                refreshAuthorizedClients(card, event.target.checked);
            }
        });
        card.querySelector(".authorized-clients-list").addEventListener("click", (event) => {
            const button = event.target.closest(".authorized-client-remove");
            if (button) removeAuthorizedClient(card, button.dataset.fingerprint);
        });
        card.querySelector(".generate-key").addEventListener("click", () => generateKey(card));
        card.querySelector(".check-auth").addEventListener("click", () => checkAuth(card));
        card.querySelector(".cloud-start").addEventListener("click", () => startCloudAuth(card));
        card.querySelector(".cloud-use-existing").addEventListener("click", () => useCloudAuth(card));
        card.querySelector(".cloud-complete").addEventListener("click", () => completeCloudAuth(card));
        card.querySelector(".v1r-login").addEventListener("click", () => startV1rLogin(card));
        card.querySelector(".v1r-complete").addEventListener("click", () => completeV1rLogin(card));
        card.querySelector(".v1r-auth-upload").addEventListener("click", () => uploadV1rAuthFile(card));
        card.querySelector(".v1r-auth-file-button").addEventListener("click", () => {
            card.querySelector(".v1r-auth-file").click();
        });
        card.querySelector(".v1r-auth-file").addEventListener("change", () => {
            updateV1rFileSelection(card);
        });
        card.querySelector(".v1r-register").addEventListener("click", () => registerV1rKey(card, "owner"));
        card.querySelector(".v1r-register-fleet").addEventListener("click", () => registerV1rKey(card, "fleetapi"));
        card.querySelector(".v1r-check").addEventListener("click", () => checkV1rKey(card));
        card.querySelector(".cloud-auth-file-button").addEventListener("click", () => {
            card.querySelector(".cloud-auth-file").click();
        });
        card.querySelector(".cloud-auth-file").addEventListener("change", () => {
            updateAuthFileSelection(card, ".cloud-auth-file", "[data-cloud-file-name]", ".cloud-auth-upload");
        });
        card.querySelector(".cloud-auth-upload").addEventListener("click", () => uploadAuthFile(card, "cloud"));
        card.querySelector(".cloud-token-import").addEventListener("click", () => importCloudTokens(card));
        card.querySelector(".fleet-auth-file-button").addEventListener("click", () => {
            card.querySelector(".fleet-auth-file").click();
        });
        card.querySelector(".fleet-auth-file").addEventListener("change", () => {
            updateAuthFileSelection(card, ".fleet-auth-file", "[data-fleet-file-name]", ".fleet-auth-upload");
        });
        card.querySelector(".fleet-auth-upload").addEventListener("click", () => uploadAuthFile(card, "fleetapi"));
        card.querySelector(".fleet-key").addEventListener("click", () => generateFleetKey(card));
        card.querySelector(".fleet-copy-key").addEventListener("click", () => copyFleetKey(card));
        card.querySelector(".fleet-start").addEventListener("click", () => startFleetSetup(card));
        card.querySelector(".fleet-complete").addEventListener("click", () => completeFleetSetup(card));
        updateModeFields(card);
        enhanceFieldHints(card);
        enhanceSecretInputs(card);
        $("gateway-list").appendChild(fragment);
        scheduleDependencyRefresh();
    }

    function renumberGateways() {
        document.querySelectorAll(".gateway-card").forEach((card, index) => {
            card.querySelector(".gateway-index").textContent = "Gateway " + (index + 1);
        });
    }

    function effectiveModeNote(mode, email, authpath, localCredential) {
        if (!["tedapi", "tedapi_v1r", "basic_lan"].includes(mode)) return "";
        if (!email || !authpath || !localCredential) return "";
        const source =
            mode === "tedapi_v1r"
                ? "local TEDAPI v1r"
                : mode === "basic_lan"
                  ? "local Basic LAN"
                  : "local TEDAPI";
        return "Saved as Hybrid: " + source + " reads + Tesla Cloud control.";
    }

    function updateEffectiveModeNote(card) {
        const note = card.querySelector("[data-mode-effective]");
        if (!note) return;
        const value = (field) => {
            const input = card.querySelector('[data-field="' + field + '"]');
            return input ? input.value.trim() : "";
        };
        const mode = value("mode");
        const localCredential =
            mode === "tedapi_v1r"
                ? value("rsa_key_path")
                : mode === "tedapi"
                  ? value("gw_pwd")
                  : mode === "basic_lan"
                    ? value("password")
                    : "";
        const text = effectiveModeNote(
            mode,
            value("email"),
            value("authpath"),
            localCredential
        );
        note.textContent = text;
        note.hidden = !text;
    }

    function updateV1rCheckVisibility(card) {
        const button = card.querySelector(".v1r-check");
        if (!button) return;
        const modeInput = card.querySelector('[data-field="mode"]');
        const keyInput = card.querySelector('[data-field="rsa_key_path"]');
        const mode = modeInput ? modeInput.value : "";
        const hasKey = Boolean(keyInput && keyInput.value.trim());
        const needsSite = Boolean(
            card.dataset && card.dataset.v1rNeedsSite === "true"
        );
        const v1rModes = ["tedapi_v1r", "hybrid", "hybrid_fleetapi"];
        button.hidden = !(v1rModes.includes(mode) && hasKey) || needsSite;
    }

    function updateV1rMethodContext(card) {
        const fieldValue = (selector) => {
            const input = card.querySelector(selector);
            return input ? input.value.trim() : "";
        };
        const context = [
            fieldValue('[data-field="mode"]'),
            fieldValue('[data-field="authpath"]'),
            fieldValue('[data-field="email"]'),
            fieldValue(".v1r-email"),
            fieldValue('[data-field="rsa_key_path"]'),
        ].join("|");
        if (
            card._v1rMethodContext !== undefined &&
            card._v1rMethodContext !== context &&
            card.dataset
        ) {
            delete card.dataset.v1rMethod;
        }
        card._v1rMethodContext = context;
    }

    function updateV1rFormChange(card) {
        const siteInput = card.querySelector('[data-field="siteid"]');
        if (siteInput && siteInput.value.trim() && card.dataset) {
            delete card.dataset.v1rNeedsSite;
        }
        updateV1rMethodContext(card);
        updateEffectiveModeNote(card);
        updateV1rCheckVisibility(card);
        const cloudFlags = updateCloudAuthVisibility(card);
        updateCloudHybridHelp(card, cloudFlags);
        invalidateStaleLoginContext(card);
    }

    function hasCloudHybridFields(card, mode) {
        const field = (name) => {
            const input = card.querySelector('[data-field="' + name + '"]');
            return input ? input.value.trim() : "";
        };
        if (!field("email") || !field("authpath")) return false;
        if (mode === "tedapi") return Boolean(field("gw_pwd"));
        if (mode === "tedapi_v1r") return Boolean(field("rsa_key_path"));
        if (mode === "basic_lan") return Boolean(field("password"));
        return false;
    }

    function updateCloudAuthVisibility(card) {
        const modeInput = card.querySelector('[data-field="mode"]');
        const mode = modeInput ? modeInput.value : "";
        const cloudControlModes = ["cloud", "hybrid", "hybrid_tedapi"];
        const localCloudModes = ["tedapi", "tedapi_v1r", "basic_lan"];
        const authModes = ["cloud", "fleetapi", "hybrid", "hybrid_tedapi", "hybrid_fleetapi"];
        const effectiveCloud =
            localCloudModes.includes(mode) && hasCloudHybridFields(card, mode);
        const showCloud = cloudControlModes.includes(mode) || effectiveCloud;
        const cloudAuth = card.querySelector("[data-cloud-auth]");
        if (cloudAuth) cloudAuth.hidden = !showCloud;
        const authButton = card.querySelector(".check-auth");
        if (authButton) {
            authButton.hidden = !(authModes.includes(mode) || effectiveCloud);
        }
        return { mode, effectiveCloud, showCloud };
    }

    function updateCloudHybridHelp(card, flags) {
        if (!["tedapi", "tedapi_v1r", "basic_lan"].includes(flags.mode)) {
            return;
        }
        const help = card.querySelector("[data-mode-help]");
        if (!help) return;
        if (flags.effectiveCloud) {
            help.hidden = false;
            help.textContent =
                "Email and auth path are set; use Start Tesla login in the Cloud login panel below to create the auth files, then test the connection.";
        } else {
            help.hidden = true;
            help.textContent = "";
        }
    }

    function resetAuthorizedClients(card) {
        card._authorizedClientsSeq = (card._authorizedClientsSeq || 0) + 1;
        const list = card.querySelector(".authorized-clients-list");
        if (list) {
            list.innerHTML =
                '<div class="hint">Refresh to read the gateway\'s authorized keys.</div>';
        }
        const status = card.querySelector(".authorized-clients-status");
        if (status) {
            status.className = "authorized-clients-status";
            status.textContent = "";
        }
        const phase = card.querySelector("[data-authorized-clients-phase]");
        if (phase) {
            phase.className = "status-pill";
            phase.textContent = "Not loaded";
        }
        const warning = card.querySelector("[data-authorized-clients-warning]");
        if (warning) {
            warning.hidden = true;
            warning.textContent = "";
        }
        const details = card.querySelector(".authorized-clients-details");
        if (details) details.checked = false;
    }

    function updateModeFields(card) {
        const mode = card.querySelector('[data-field="mode"]').value;
        if (card._lastMode && card._lastMode !== mode) {
            card._authActionSeq = (card._authActionSeq || 0) + 1;
        }
        card._lastMode = mode;
        updateV1rMethodContext(card);
        const description = card.querySelector("[data-mode-description]");
        if (description) {
            description.textContent = MODE_DESCRIPTIONS[mode] || "";
        }
        const show = {
            gw_pwd: ["tedapi", "tedapi_v1r", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"],
            password: ["tedapi_v1r", "local", "basic_lan", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"],
            rsa_key_path: ["tedapi_v1r", "hybrid", "hybrid_fleetapi"],
            wifi_host: ["tedapi_v1r", "hybrid", "hybrid_fleetapi"],
            email: [
                "tedapi",
                "tedapi_v1r",
                "basic_lan",
                "hybrid_tedapi",
                "cloud",
                "fleetapi",
                "hybrid",
                "hybrid_fleetapi",
            ],
            authpath: [
                "tedapi",
                "tedapi_v1r",
                "basic_lan",
                "hybrid_tedapi",
                "cloud",
                "fleetapi",
                "hybrid",
                "hybrid_fleetapi",
            ],
        };
        card.querySelectorAll("[data-mode-field]").forEach((field) => {
            const key = field.dataset.modeField;
            field.hidden = !(show[key] || []).includes(mode);
        });
        const host = card.querySelector('[data-field="host"]');
        const port = card.querySelector('[data-field="port"]');
        const cloudOnly = mode === "cloud" || mode === "fleetapi";
        host.closest(".field").hidden = cloudOnly;
        port.closest(".field").hidden = cloudOnly;
        const v1rModes = ["tedapi_v1r", "hybrid", "hybrid_fleetapi"];
        const fleetControlModes = ["fleetapi", "hybrid_fleetapi"];
        const tedapiModes = ["tedapi", "tedapi_v1r", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"];
        const keyButton = card.querySelector(".generate-key");
        keyButton.hidden = !v1rModes.includes(mode);
        const networkButton = card.querySelector(".network-status");
        if (networkButton) networkButton.hidden = !tedapiModes.includes(mode);
        const authorizedClients = card.querySelector("[data-authorized-clients]");
        if (authorizedClients) {
            authorizedClients.hidden = !tedapiModes.includes(mode);
            resetAuthorizedClients(card);
        }
        const cloudFlags = updateCloudAuthVisibility(card);
        const v1rRegistration = card.querySelector("[data-v1r-registration]");
        if (v1rRegistration) v1rRegistration.hidden = !v1rModes.includes(mode);
        updateV1rCheckVisibility(card);
        const fleetRegistration = card.querySelector("[data-fleet-registration]");
        if (fleetRegistration) {
            fleetRegistration.hidden = !(
                fleetControlModes.includes(mode) || v1rModes.includes(mode)
            );
        }
        const help = card.querySelector("[data-mode-help]");
        if (cloudFlags.showCloud) {
            help.hidden = false;
            help.textContent = cloudFlags.effectiveCloud
                ? "Email and auth path are set; use Start Tesla login in the Cloud login panel below to create the auth files, then test the connection."
                : "Use Start Tesla login in the Cloud login panel below to create the auth files, then test the connection.";
        } else if (fleetControlModes.includes(mode)) {
            help.hidden = false;
            help.textContent =
                "Use the FleetAPI setup panel below; it verifies the app/public key and creates .pypowerwall.fleetapi.";
        } else {
            help.hidden = true;
            help.textContent = "";
        }
        updateEffectiveModeNote(card);
    }

    function setStatusElement(element, baseClass, text, kind) {
        element.className = baseClass + (kind ? " " + kind : "");
        element.textContent = text;
    }

    function setCloudPhase(card, text, kind) {
        const phase = card.querySelector("[data-cloud-phase]");
        if (!phase) return;
        setStatusElement(phase, "status-pill", text, kind);
    }

    function clearCloudLoginUi(card) {
        const link = card.querySelector(".cloud-link");
        if (link) link.innerHTML = "";
        const result = card.querySelector(".cloud-login-result");
        if (result) result.hidden = true;
        delete card._cloudLoginContext;
    }

    function clearFleetLoginUi(card) {
        const result = card.querySelector(".fleet-login-result");
        if (result) result.hidden = true;
        const link = card.querySelector(".fleet-login-link");
        if (link) link.hidden = true;
        delete card._fleetLoginContext;
    }

    function clearV1rLoginUi(card) {
        const result = card.querySelector(".v1r-login-result");
        if (result) result.hidden = true;
        const link = card.querySelector(".v1r-login-link");
        if (link) link.hidden = true;
        delete card._v1rLoginContext;
    }

    function captureCloudLoginContext(card) {
        const value = (selector) => {
            const input = card.querySelector(selector);
            return input ? String(input.value == null ? "" : input.value).trim() : "";
        };
        const region = card.querySelector(".cloud-region");
        return {
            email: value('[data-field="email"]'),
            authpath: value('[data-field="authpath"]'),
            region: region ? region.value : "",
        };
    }

    function captureV1rLoginContext(card) {
        const authpath = card.querySelector('[data-field="authpath"]');
        const region = card.querySelector(".v1r-region");
        return {
            email: v1rEmailValue(card),
            authpath: authpath ? String(authpath.value || "").trim() : "",
            region: region ? region.value : "",
        };
    }

    function captureFleetLoginContext(card) {
        const value = (selector) => {
            const input = card.querySelector(selector);
            return input ? String(input.value == null ? "" : input.value).trim() : "";
        };
        const region = card.querySelector(".fleet-region");
        return {
            authpath: value('[data-field="authpath"]'),
            clientId: value(".fleet-client-id"),
            clientSecret: value(".fleet-client-secret"),
            domain: value(".fleet-domain"),
            redirect: value(".fleet-redirect"),
            region: region ? region.value : "",
        };
    }

    function loginContextMatches(current, stored) {
        if (!stored) return false;
        return Object.keys(stored).every(
            (key) => current[key] === stored[key]
        );
    }

    function invalidateStaleLoginContext(card) {
        if (
            card._cloudLoginContext &&
            !loginContextMatches(captureCloudLoginContext(card), card._cloudLoginContext)
        ) {
            clearCloudLoginUi(card);
            setCloudPhase(card, "Action required", "error");
            const container = card.querySelector(".cloud-messages");
            if (container) {
                container.innerHTML =
                    '<div class="notice warning">Connection settings changed since starting the Tesla login. Run Start Tesla login again.</div>';
            }
        }
        if (
            card._v1rLoginContext &&
            !loginContextMatches(captureV1rLoginContext(card), card._v1rLoginContext)
        ) {
            clearV1rLoginUi(card);
            setV1rAuthStatus(
                card,
                "Connection settings changed since starting the Tesla login. Run Start Tesla login again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
        }
        if (
            card._fleetLoginContext &&
            !loginContextMatches(captureFleetLoginContext(card), card._fleetLoginContext)
        ) {
            clearFleetLoginUi(card);
            setFleetAuthStatus(
                card,
                "FleetAPI settings changed since starting the Tesla login. Run Verify and start setup again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
        }
    }

    async function startCloudAuth(card) {
        const container = card.querySelector(".cloud-messages");
        const email = card.querySelector('[data-field="email"]').value.trim();
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const region = card.querySelector(".cloud-region").value;
        clearCloudLoginUi(card);
        if (!email || !authpath) {
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">Tesla account email and auth path are required.</div>';
            return;
        }
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            ".cloud-region",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML =
                '<div class="notice warning">Connection settings changed while starting the Tesla login. Run Start Tesla login again.</div>';
            return true;
        };
        try {
            try {
                const existing = await api("/auth/status", {
                    method: "POST",
                    body: JSON.stringify({ mode: "cloud", authpath: authpath || null }),
                });
                if (authActionResult(card, action) === "stale") return;
                if (contextChanged()) return;
                if (existing.files && existing.files.auth) {
                    const overwrite = await confirmAction(
                        "Overwrite existing Cloud auth?",
                        "A Cloud auth file already exists in the selected auth path. Starting a new Tesla login replaces it.",
                        { mode: "caution", okLabel: "Overwrite" }
                    );
                    if (authActionResult(card, action) === "stale") return;
                    if (contextChanged()) return;
                    if (!overwrite) {
                        setCloudPhase(card, "Existing auth kept", "warning");
                        container.innerHTML = '<div class="notice warning">Existing auth kept. Use "Use existing Cloud auth" to select its site.</div>';
                        return;
                    }
                }
            } catch {
                if (authActionResult(card, action) === "stale") return;
                if (contextChanged()) return;
                // The start endpoint still performs its own auth-file handling.
            }
            container.innerHTML = '<div class="notice">Building the Tesla login URL…</div>';
            try {
                const result = await api("/auth/cloud/start", {
                    method: "POST",
                    body: JSON.stringify({ email: email, authpath: authpath, region: region }),
                });
                if (authActionResult(card, action) === "stale") return;
                if (contextChanged()) return;
                card.querySelector(".cloud-link").innerHTML =
                    'Open this link, sign in, then copy the resulting callback URL:<br><a href="' +
                    escapeHtml(result.auth_url) +
                    '" target="_blank" rel="noopener noreferrer">Tesla login</a>';
                const resultBox = card.querySelector(".cloud-login-result");
                if (resultBox) resultBox.hidden = false;
                card._cloudLoginContext = { email, authpath, region };
                setCloudPhase(card, "Login ready", "ok");
                container.innerHTML = "";
            } catch (err) {
                if (authActionResult(card, action) === "stale") return;
                if (contextChanged()) return;
                setCloudPhase(card, "Action required", "error");
                container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
            }
        } finally {
            endAuthAction(card, action);
        }
    }

    async function useCloudAuth(card) {
        const container = card.querySelector(".cloud-messages");
        const email = card.querySelector('[data-field="email"]').value.trim();
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        if (!authpath) {
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">Auth path is required.</div>';
            return;
        }
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            '[data-field="siteid"]',
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML =
                '<div class="notice warning">Connection settings changed while checking the existing Tesla auth file. Run Use existing Cloud auth again.</div>';
            return true;
        };
        container.innerHTML = '<div class="notice">Checking the existing Tesla auth file…</div>';
        try {
            const result = await api("/auth/cloud/use", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({ email: email || null, authpath: authpath }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            let changed = false;
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (result.email && syncGatewayEmail(card, result.email)) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
            const sites = (result.sites || [])
                .map((site) => {
                    const selected = String(result.siteid) === String(site.siteid);
                    return (
                        '<button type="button" class="btn btn-small btn-secondary select-site" data-siteid="' +
                        escapeHtml(site.siteid) +
                        '">' +
                        escapeHtml((site.name || site.siteid) + (selected ? " (selected)" : "")) +
                        "</button>"
                    );
                })
                .join("");
            container.innerHTML =
                '<div class="notice ' +
                (result.needs_site ? "warning" : "success") +
                '">' +
                escapeHtml(result.notes && result.notes[0] ? result.notes[0] : "Existing Cloud auth loaded.") +
                (result.needs_site ? " Select an energy site:" : " Site: " + escapeHtml(result.siteid || "")) +
                '</div><div class="cloud-sites">' +
                sites +
                "</div>";
            setCloudPhase(
                card,
                result.needs_site ? "Site needed" : "Auth loaded",
                result.needs_site ? "warning" : "ok"
            );
            clearCloudLoginUi(card);
            container.querySelectorAll(".select-site").forEach((button) => {
                button.addEventListener("click", () => selectCloudSite(card, button.dataset.siteid));
            });
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            endAuthAction(card, action);
        }
    }

    async function completeCloudAuth(card) {
        const container = card.querySelector(".cloud-messages");
        if (
            card._cloudLoginContext &&
            !loginContextMatches(
                captureCloudLoginContext(card),
                card._cloudLoginContext
            )
        ) {
            clearCloudLoginUi(card);
            setCloudPhase(card, "Action required", "error");
            container.innerHTML =
                '<div class="notice warning">Connection settings changed since starting the Tesla login. Run Start Tesla login again.</div>';
            return;
        }
        const callback = card.querySelector(".cloud-callback").value.trim();
        if (!callback) {
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">Paste the callback URL first.</div>';
            return;
        }
        const cloudContext = captureCloudLoginContext(card);
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            ".cloud-callback",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML =
                '<div class="notice warning">Connection settings changed while completing the Tesla login. Run Complete Tesla login again.</div>';
            return true;
        };
        container.innerHTML = '<div class="notice">Exchanging the Tesla authorization code…</div>';
        try {
            const result = await api("/auth/cloud/complete", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    callback_url: callback,
                    siteid:
                        card.querySelector('[data-field="siteid"]').value.trim() ||
                        null,
                    authpath: cloudContext.authpath,
                    email: cloudContext.email,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            card.querySelector(".cloud-callback").value = "";
            let changed = false;
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (result.email && syncGatewayEmail(card, result.email)) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
            const sites = (result.sites || [])
                .map((site) => {
                    const selected = String(result.siteid) === String(site.siteid);
                    return (
                        '<button type="button" class="btn btn-small btn-secondary select-site" data-siteid="' +
                        escapeHtml(site.siteid) +
                        '">' +
                        escapeHtml((site.name || site.siteid) + (selected ? " (selected)" : "")) +
                        "</button>"
                    );
                })
                .join("");
            container.innerHTML =
                '<div class="notice ' +
                (result.needs_site ? "warning" : "success") +
                '">Tesla authentication saved.' +
                (result.needs_site ? " Select an energy site:" : " Site: " + escapeHtml(result.siteid || "")) +
                '</div><div class="cloud-sites">' +
                sites +
                "</div>";
            setCloudPhase(
                card,
                result.needs_site ? "Site needed" : "Signed in",
                result.needs_site ? "warning" : "ok"
            );
            clearCloudLoginUi(card);
            card.querySelectorAll(".select-site").forEach((button) => {
                button.addEventListener("click", () => selectCloudSite(card, button.dataset.siteid));
            });
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            endAuthAction(card, action);
        }
    }

    async function selectCloudSite(card, siteid) {
        const container = card.querySelector(".cloud-messages");
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            '[data-field="siteid"]',
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML =
                '<div class="notice warning">Connection settings changed while selecting the site. Select the site again.</div>';
            return true;
        };
        try {
            await api("/auth/cloud/site", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    email: card.querySelector('[data-field="email"]').value.trim(),
                    authpath: card.querySelector('[data-field="authpath"]').value.trim(),
                    siteid: siteid,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            if (syncSiteIdFields(siteid, card)) recordProgrammaticFieldChange(card);
            setCloudPhase(card, "Site selected", "ok");
            container.innerHTML = '<div class="notice success">Site ' + escapeHtml(siteid) + " selected.</div>";
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setCloudPhase(card, "Action required", "error");
            container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            endAuthAction(card, action);
        }
    }

    function setFleetAuthStatus(card, text, kind) {
        const box = card.querySelector(".fleet-auth-status");
        setStatusElement(box, "v1r-auth-status fleet-auth-status", text || "", kind);
    }

    function setFleetCompleteStatus(card, text, kind) {
        const box = card.querySelector(".fleet-complete-status");
        setStatusElement(box, "v1r-auth-status fleet-complete-status", text || "", kind);
    }

    function setFleetStatus(card, text, kind) {
        const box = card.querySelector(".fleet-status");
        setStatusElement(box, "v1r-register-status fleet-status", text || "", kind);
    }

    function setFleetPhase(card, text, kind) {
        const pill = card.querySelector("[data-fleet-phase]");
        setStatusElement(pill, "status-pill", text, kind);
    }

    async function generateFleetKey(card) {
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const button = card.querySelector(".fleet-key");
        const action = beginAuthAction(card, ['[data-field="authpath"]']);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setFleetAuthStatus(
                card,
                "Auth path changed while generating the FleetAPI key. Run Generate PEM key again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Generating…");
        setFleetAuthStatus(card, "Generating the FleetAPI EC key pair…", "");
        try {
            const result = await api("/fleetapi/key", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({ authpath: authpath || null }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            const box = card.querySelector(".fleet-key-result");
            box.hidden = false;
            card.querySelector("[data-fleet-public-key]").textContent = result.public_key_pem;
            setFleetAuthStatus(
                card,
                result.message +
                "\nPrivate key: " + result.private_key_path +
                "\nPublic key file: " + result.public_key_path,
                result.created ? "success" : "warning"
            );
            setFleetPhase(card, "Key ready", result.created ? "ok" : "warning");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setFleetAuthStatus(card, err.message, "error");
            setFleetPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    async function copyFleetKey(card) {
        const text = card.querySelector("[data-fleet-public-key]").textContent;
        if (!text) {
            setFleetAuthStatus(card, "Generate the PEM key first.", "error");
            return;
        }
        const sessionSeq = state.sessionSeq;
        const authpathInput = card.querySelector('[data-field="authpath"]');
        const authpathAtStart = authpathInput ? authpathInput.value.trim() : "";
        const contextChanged = () => {
            const currentAuthpathInput = card.querySelector('[data-field="authpath"]');
            const currentAuthpath = currentAuthpathInput
                ? currentAuthpathInput.value.trim()
                : "";
            const currentKey = card.querySelector("[data-fleet-public-key]").textContent;
            return currentAuthpath !== authpathAtStart || currentKey !== text;
        };
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const range = document.createRange();
                range.selectNodeContents(card.querySelector("[data-fleet-public-key]"));
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                document.execCommand("copy");
            }
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (contextChanged()) {
                setFleetAuthStatus(
                    card,
                    "FleetAPI settings changed while copying the public key. Copy it again.",
                    "warning"
                );
                return;
            }
            setFleetAuthStatus(card, "Public key copied to the clipboard.", "success");
        } catch {
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (contextChanged()) {
                setFleetAuthStatus(
                    card,
                    "FleetAPI settings changed while copying the public key. Copy it again.",
                    "warning"
                );
                return;
            }
            setFleetAuthStatus(card, "Copy failed; select the public key text and copy it manually.", "warning");
        }
    }

    async function startFleetSetup(card) {
        const clientId = card.querySelector(".fleet-client-id").value.trim();
        const clientSecret = card.querySelector(".fleet-client-secret").value.trim();
        const domain = card.querySelector(".fleet-domain").value.trim();
        const redirect = card.querySelector(".fleet-redirect").value.trim();
        const region = card.querySelector(".fleet-region").value;
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        clearFleetLoginUi(card);
        if (!clientId || !clientSecret || !domain) {
            setFleetAuthStatus(card, "Client ID, Client Secret and Domain are required.", "error");
            setFleetPhase(card, "Action required", "error");
            return;
        }
        const button = card.querySelector(".fleet-start");
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            ".fleet-client-id",
            ".fleet-client-secret",
            ".fleet-domain",
            ".fleet-redirect",
            ".fleet-region",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setFleetAuthStatus(
                card,
                "FleetAPI settings changed while starting setup. Run Verify and start setup again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Verifying…");
        setFleetAuthStatus(card, "Verifying the public key and registering the partner account…", "");
        setFleetPhase(card, "Partner setup", "");
        try {
            const result = await api("/fleetapi/start", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    authpath: authpath || null,
                    client_id: clientId,
                    client_secret: clientSecret,
                    domain: domain,
                    redirect_uri: redirect || null,
                    region: region,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            const link = card.querySelector(".fleet-login-link");
            link.href = result.auth_url;
            link.hidden = false;
            card.querySelector(".fleet-login-result").hidden = false;
            card._fleetLoginContext = {
                authpath,
                clientId,
                clientSecret,
                domain,
                redirect,
                region,
            };
            setFleetAuthStatus(
                card,
                result.message + " Open the Tesla login, then paste the full callback URL below.",
                "warning"
            );
            setFleetPhase(card, "Tesla sign-in", "warning");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setFleetAuthStatus(card, err.message, "error");
            setFleetPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    async function completeFleetSetup(card) {
        if (
            card._fleetLoginContext &&
            !loginContextMatches(
                captureFleetLoginContext(card),
                card._fleetLoginContext
            )
        ) {
            clearFleetLoginUi(card);
            setFleetCompleteStatus(
                card,
                "FleetAPI settings changed since starting the Tesla login. Run Verify and start setup again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
            return;
        }
        const callback = card.querySelector(".fleet-callback").value.trim();
        if (!callback) {
            setFleetCompleteStatus(card, "Paste the full Tesla callback URL first.", "error");
            return;
        }
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const button = card.querySelector(".fleet-complete");
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            ".fleet-callback",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setFleetCompleteStatus(
                card,
                "FleetAPI settings changed while completing login. Run Complete Tesla login again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Completing…");
        setFleetCompleteStatus(card, "Exchanging the FleetAPI authorization code…", "");
        try {
            const result = await api("/fleetapi/complete", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    authpath: authpath || null,
                    callback_url: callback,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            card.querySelector(".fleet-callback").value = "";
            clearFleetLoginUi(card);
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                recordProgrammaticFieldChange(card);
            }
            renderFleetSites(card, result.sites || []);
            setFleetCompleteStatus(card, result.message, result.needs_site ? "warning" : "success");
            setFleetStatus(card, result.message, result.needs_site ? "warning" : "success");
            setFleetPhase(card, result.needs_site ? "Select site" : "Ready", result.needs_site ? "warning" : "ok");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setFleetCompleteStatus(card, err.message, "error");
            setFleetPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    function renderFleetSites(card, sites) {
        const container = card.querySelector(".fleet-sites");
        container.innerHTML = "";
        if (!sites || !sites.length) return;
        const siteidInput = card.querySelector('[data-field="siteid"]');
        sites.forEach((site) => {
            const selected = String(siteidInput.value) === String(site.siteid);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn btn-small " + (selected ? "btn-primary" : "btn-secondary");
            button.textContent = (site.name || site.siteid) + (selected ? " (selected)" : "");
            button.addEventListener("click", () => selectFleetSite(card, site.siteid, sites));
            container.appendChild(button);
        });
    }

    async function selectFleetSite(card, siteid, sites) {
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="siteid"]',
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setFleetStatus(
                card,
                "Connection settings changed while selecting the FleetAPI site. Select the site again.",
                "warning"
            );
            setFleetPhase(card, "Action required", "error");
            return true;
        };
        setFleetStatus(card, "Saving the FleetAPI site selection…", "");
        try {
            const result = await api("/fleetapi/site", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({ authpath: authpath || null, siteid: siteid }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            if (syncSiteIdFields(siteid, card)) recordProgrammaticFieldChange(card);
            renderFleetSites(card, sites);
            setFleetStatus(card, result.message, "success");
            setFleetPhase(card, "Site selected", "ok");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setFleetStatus(card, err.message, "error");
            setFleetPhase(card, "Action required", "error");
        } finally {
            endAuthAction(card, action);
        }
    }

    function setV1rStatus(card, text, kind) {
        const box = card.querySelector(".v1r-status");
        setStatusElement(box, "v1r-status", text || "", kind);
    }

    function setV1rAuthStatus(card, text, kind) {
        const box = card.querySelector(".v1r-auth-status");
        setStatusElement(box, "v1r-auth-status", text || "", kind);
    }

    function setV1rRegisterStatus(card, text, kind) {
        const box = card.querySelector(".v1r-register-status");
        setStatusElement(box, "v1r-register-status", text || "", kind);
    }

    function setV1rPhase(card, text, kind) {
        const pill = card.querySelector("[data-v1r-phase]");
        setStatusElement(pill, "status-pill", text, kind);
    }

    function setV1rButtonBusy(button, busy, label) {
        if (!button) return;
        if (busy) {
            if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent;
            button.textContent = label;
            button.disabled = true;
        } else {
            button.disabled = false;
            if (button.dataset.idleLabel) {
                button.textContent = button.dataset.idleLabel;
                delete button.dataset.idleLabel;
            }
        }
    }

    const GATEWAY_ACTION_SELECTOR = [
        ".remove-gateway",
        ".test-gateway",
        ".network-status",
        ".authorized-clients-refresh",
        ".authorized-clients-details",
        ".authorized-client-remove",
        ".generate-key",
        ".check-auth",
    ].join(", ");

    const AUTH_ACTION_SELECTOR = [
        ".cloud-start",
        ".cloud-use-existing",
        ".cloud-complete",
        ".cloud-auth-file-button",
        ".cloud-auth-upload",
        ".cloud-token-import",
        ".select-site",
        ".fleet-key",
        ".fleet-start",
        ".fleet-complete",
        ".fleet-auth-file-button",
        ".fleet-auth-upload",
        ".fleet-sites button",
        ".v1r-login",
        ".v1r-complete",
        ".v1r-auth-file-button",
        ".v1r-auth-upload",
        ".v1r-register",
        ".v1r-register-fleet",
        ".v1r-check",
        ".v1r-sites button",
    ].join(", ");

    const CARD_ACTION_SELECTOR = [GATEWAY_ACTION_SELECTOR, AUTH_ACTION_SELECTOR].join(", ");

    // The gateway bridge handles one setup connection reliably at a time.
    // Serialize card actions so a second click cannot open a competing TLS
    // session or overwrite the status of another action while it is running.
    function setGatewayActionBusy(card, busy) {
        if (busy) {
            card._gatewayActionBusy = true;
            clearV1rPolling(card);
            cancelV1rCheckPolling(card);
        } else {
            card._gatewayActionBusy = false;
        }
        card.querySelectorAll(CARD_ACTION_SELECTOR).forEach((button) => {
            if (busy) {
                if (!button.disabled) button.dataset.busyWasEnabled = "true";
                button.disabled = true;
            } else if (button.dataset.busyWasEnabled === "true") {
                delete button.dataset.busyWasEnabled;
                button.disabled = false;
            }
        });
    }

    function setAuthActionBusy(card, busy) {
        card._authActionBusy = busy === true;
        card.querySelectorAll(CARD_ACTION_SELECTOR).forEach((button) => {
            if (busy) {
                if (!button.disabled) button.dataset.authBusyWasEnabled = "true";
                button.disabled = true;
            } else if (button.dataset.authBusyWasEnabled === "true") {
                delete button.dataset.authBusyWasEnabled;
                button.disabled = false;
            }
        });
    }

    function authContextSnapshot(card, selectors) {
        if (!selectors || !selectors.length) return null;
        return JSON.stringify(
            selectors.map((selector) => {
                const input = card.querySelector(selector);
                if (!input) return "";
                if (input.files) {
                    return Array.from(input.files)
                        .map(
                            (file) =>
                                file.name + ":" + file.size + ":" + file.lastModified
                        )
                        .join(",");
                }
                return String(input.value == null ? "" : input.value).trim();
            })
        );
    }

    function beginAuthAction(card, selectors) {
        clearV1rPolling(card);
        cancelV1rCheckPolling(card);
        const seq = (card._authActionSeq = (card._authActionSeq || 0) + 1);
        const action = {
            seq,
            sessionSeq: state.sessionSeq,
            selectors: selectors || [],
            snapshot: authContextSnapshot(card, selectors),
        };
        card._authActionBusySeq = seq;
        setAuthActionBusy(card, true);
        return action;
    }

    function isAuthActionCurrent(card, action) {
        return Boolean(
            action &&
                action.sessionSeq === state.sessionSeq &&
                card._authActionSeq === action.seq &&
                document.body.contains(card)
        );
    }

    function authActionResult(card, action) {
        if (!isAuthActionCurrent(card, action)) return "stale";
        if (
            action.selectors &&
            action.selectors.length &&
            authContextSnapshot(card, action.selectors) !== action.snapshot
        ) {
            return "changed";
        }
        return "ok";
    }

    function endAuthAction(card, action) {
        if (action && card._authActionBusySeq === action.seq) {
            setAuthActionBusy(card, false);
            delete card._authActionBusySeq;
        }
    }

    function selectV1rSiteId(siteid, card) {
        if (syncSiteIdFields(siteid, card || null)) {
            recordProgrammaticFieldChange(card || null);
        }
    }

    function renderV1rSites(card, sites) {
        const container = card.querySelector(".v1r-sites");
        container.innerHTML = "";
        if (!sites || !sites.length) return;
        const siteidInput = card.querySelector('[data-field="siteid"]');
        sites.forEach((site) => {
            const selected = String(siteidInput.value) === String(site.siteid);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn btn-small " + (selected ? "btn-primary" : "btn-secondary");
            button.dataset.siteid = site.siteid;
            button.textContent = (site.name || site.siteid) + (selected ? " (selected)" : "");
            button.addEventListener("click", () => {
                selectV1rSiteId(site.siteid, card);
                if (card.dataset) delete card.dataset.v1rNeedsSite;
                renderV1rSites(card, sites);
                updateV1rCheckVisibility(card);
                setV1rRegisterStatus(
                    card,
                    "Site " + site.siteid + " selected. Register the v1r key.",
                    "warning"
                );
                setV1rPhase(card, "Ready to register", "");
            });
            container.appendChild(button);
        });
    }

    function applyV1rResult(card, result, options = {}) {
        const readOnly = Boolean(options && options.readOnly === true);
        if (!readOnly) {
            let changed = false;
            const keyInput = card.querySelector('[data-field="rsa_key_path"]');
            if (
                result.private_key_path &&
                keyInput &&
                keyInput.value !== String(result.private_key_path)
            ) {
                keyInput.value = result.private_key_path;
                changed = true;
            }
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (
                result.email &&
                syncV1rEmail(card, result.email, { gatewayIfEmpty: true })
            ) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
        }
        renderV1rSites(card, result.sites || []);
        const proof = card.querySelector(".v1r-proof");
        proof.hidden = !(result.pending && result.proof_hint);
        proof.textContent = result.proof_hint || "";
        if (card.dataset) {
            if (result.needs_site) {
                card.dataset.v1rNeedsSite = "true";
            } else {
                delete card.dataset.v1rNeedsSite;
            }
        }
        updateV1rCheckVisibility(card);
        if (result.needs_site) {
            setV1rStatus(card, "", "");
            setV1rRegisterStatus(card, result.message || "", "warning");
            setV1rPhase(card, "Select site", "warning");
            return;
        }
        setV1rRegisterStatus(card, "", "");
        const kind = result.verified ? "success" : (result.timed_out || result.removed ? "error" : "warning");
        let message = result.message || "";
        if (result.fingerprint) message += "\nFingerprint: " + result.fingerprint;
        setV1rStatus(card, message, kind);
        if (result.verified) {
            setV1rPhase(card, "Verified", "ok");
        } else if (result.timed_out) {
            setV1rPhase(card, "Verification expired", "error");
        } else if (result.removed) {
            setV1rPhase(card, "Key removed", "error");
        } else if (result.pending) {
            setV1rPhase(card, "Pending verification", "warning");
        } else {
            setV1rPhase(card, "Check status", "warning");
        }
    }

    function v1rEmailValue(card) {
        const input = card.querySelector(".v1r-email");
        const gatewayEmail = card.querySelector('[data-field="email"]');
        return (
            (input && input.value.trim()) ||
            (gatewayEmail && gatewayEmail.value.trim()) ||
            ""
        );
    }

    function v1rMethodForCard(card) {
        if (card.dataset && card.dataset.v1rMethod) {
            return card.dataset.v1rMethod;
        }
        const modeInput = card.querySelector('[data-field="mode"]');
        const mode = modeInput ? modeInput.value : "";
        return mode === "hybrid_fleetapi" || mode === "fleetapi"
            ? "fleetapi"
            : "auto";
    }

    function cardActionBusy(card) {
        return Boolean(card && (card._authActionBusy || card._gatewayActionBusy));
    }

    function updateV1rFileSelection(card) {
        const fileInput = card.querySelector(".v1r-auth-file");
        const file = fileInput.files && fileInput.files[0];
        const name = card.querySelector("[data-v1r-file-name]");
        if (name) name.textContent = file ? file.name : "No file selected";
        const upload = card.querySelector(".v1r-auth-upload");
        if (upload) upload.disabled = !file || cardActionBusy(card);
    }

    async function uploadV1rAuthFile(card) {
        const fileInput = card.querySelector(".v1r-auth-file");
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
            setV1rAuthStatus(card, "Choose a .pypowerwall.auth file first.", "error");
            return;
        }
        if (file.size > 256 * 1024) {
            setV1rAuthStatus(card, "The selected auth file is too large.", "error");
            return;
        }
        const button = card.querySelector(".v1r-auth-upload");
        clearV1rPolling(card);
        clearV1rCheckPolling(card);
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="email"]',
            ".v1r-email",
            ".v1r-auth-file",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setV1rAuthStatus(
                card,
                "Connection settings or the selected file changed while uploading the v1r auth file. Run Import auth file again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Uploading…");
        setV1rAuthStatus(card, "Reading and saving the Tesla login…", "");
        try {
            const authpath = card.querySelector('[data-field="authpath"]').value.trim();
            const content = await file.text();
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            const result = await api("/v1r/auth-file", {
                method: "POST",
                body: JSON.stringify({
                    authpath: authpath || null,
                    content: content,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            fileInput.value = "";
            updateV1rFileSelection(card);
            clearV1rLoginUi(card);
            if (syncV1rEmail(card, result.email, { gatewayIfEmpty: true })) {
                recordProgrammaticFieldChange(card);
            }
            setV1rAuthStatus(card, result.message, "success");
            setV1rRegisterStatus(card, "Tesla login is ready. Register the v1r key.", "success");
            setV1rPhase(card, "Ready to register", "ok");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setV1rAuthStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
            updateV1rFileSelection(card);
        }
    }

    async function startV1rLogin(card) {
        const email = v1rEmailValue(card);
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const region = card.querySelector(".v1r-region").value;
        clearV1rLoginUi(card);
        if (!email || !authpath) {
            setV1rAuthStatus(card, "Tesla account email and auth path are required.", "error");
            setV1rPhase(card, "Action required", "error");
            return;
        }
        const button = card.querySelector(".v1r-login");
        clearV1rPolling(card);
        clearV1rCheckPolling(card);
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="email"]',
            ".v1r-email",
            ".v1r-region",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setV1rAuthStatus(
                card,
                "Connection settings changed while starting the v1r Tesla login. Run Start Tesla login again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Starting…");
        setV1rAuthStatus(card, "Building the Tesla login URL…", "");
        setV1rPhase(card, "Tesla sign-in", "");
        try {
            const result = await api("/auth/cloud/start", {
                method: "POST",
                body: JSON.stringify({
                    email: email,
                    authpath: authpath,
                    region: region,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            const link = card.querySelector(".v1r-login-link");
            link.href = result.auth_url;
            link.hidden = false;
            card.querySelector(".v1r-login-result").hidden = false;
            card._v1rLoginContext = { email, authpath, region };
            setV1rAuthStatus(
                card,
                "Tesla login page ready. Open it, sign in, then paste the callback URL below.",
                "warning"
            );
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setV1rAuthStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    async function completeV1rLogin(card) {
        if (
            card._v1rLoginContext &&
            !loginContextMatches(
                captureV1rLoginContext(card),
                card._v1rLoginContext
            )
        ) {
            clearV1rLoginUi(card);
            setV1rAuthStatus(
                card,
                "Connection settings changed since starting the Tesla login. Run Start Tesla login again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
            return;
        }
        const callback = card.querySelector(".v1r-callback").value.trim();
        if (!callback) {
            setV1rAuthStatus(card, "Paste the Tesla callback URL first.", "error");
            return;
        }
        const loginContext = captureV1rLoginContext(card);
        const button = card.querySelector(".v1r-complete");
        clearV1rPolling(card);
        clearV1rCheckPolling(card);
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            '[data-field="email"]',
            ".v1r-email",
            ".v1r-callback",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setV1rAuthStatus(
                card,
                "Connection settings changed while completing the v1r Tesla login. Run Complete Tesla login again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Completing…");
        setV1rAuthStatus(card, "Exchanging the Tesla authorization code…", "");
        try {
            const result = await api("/auth/cloud/complete", {
     timeoutMs: OAUTH_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    callback_url: callback,
                    siteid:
                        card.querySelector('[data-field="siteid"]').value.trim() ||
                        null,
                    authpath: loginContext.authpath,
                    email: loginContext.email,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            card.querySelector(".v1r-callback").value = "";
            clearV1rLoginUi(card);
            let changed = false;
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (syncV1rEmail(card, result.email, { gatewayIfEmpty: true })) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
            renderV1rSites(card, result.sites || []);
            setV1rAuthStatus(
                card,
                "Tesla login saved" + (result.email ? " for " + result.email : "") + ".",
                "success"
            );
            if (result.needs_site) {
                setV1rRegisterStatus(card, "Select the energy site for this gateway, then register the v1r key.", "warning");
                setV1rPhase(card, "Select site", "warning");
            } else {
                setV1rRegisterStatus(card, "Tesla login is ready. Register the v1r key.", "success");
                setV1rPhase(card, "Ready to register", "ok");
            }
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            setV1rAuthStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    async function registerV1rKey(card, method = "owner") {
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const email = v1rEmailValue(card);
        const siteid = card.querySelector('[data-field="siteid"]').value.trim();
        const keyInput = card.querySelector('[data-field="rsa_key_path"]');
        const rsaKeyPath = keyInput ? keyInput.value.trim() : "";
        const fleet = method === "fleetapi";
        const button = card.querySelector(fleet ? ".v1r-register-fleet" : ".v1r-register");
        const previousMethod = card.dataset ? card.dataset.v1rMethod : undefined;
        clearV1rPolling(card);
        clearV1rCheckPolling(card);
        setV1rButtonBusy(card.querySelector(".v1r-check"), false);
        const action = beginAuthAction(card, [
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            '[data-field="rsa_key_path"]',
            ".v1r-email",
            '[data-field="email"]',
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            setV1rRegisterStatus(
                card,
                "Connection settings changed while registering the v1r key. Run Register again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
            if (card.dataset) delete card.dataset.v1rMethod;
            updateV1rCheckVisibility(card);
            return true;
        };
        card.querySelector(".v1r-proof").hidden = true;
        card.querySelector(".v1r-check").hidden = true;
        setV1rButtonBusy(button, true, "Registering…");
        setV1rRegisterStatus(card, fleet ? "Registering the v1r key with FleetAPI…" : "Registering the v1r key…", "");
        setV1rPhase(card, "Registering", "");
        try {
            const result = await api("/v1r/register", {
     timeoutMs: V1R_REGISTER_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    authpath: authpath || null,
                    email: email || null,
                    siteid: siteid || null,
                    method,
                    rsa_key_path: rsaKeyPath || null,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            if (card.dataset) card.dataset.v1rMethod = method;
            applyV1rResult(card, result);
            if (result.pending) startV1rPolling(card);
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            if (card.dataset) {
                if (previousMethod) {
                    card.dataset.v1rMethod = previousMethod;
                } else {
                    delete card.dataset.v1rMethod;
                }
            }
            setV1rRegisterStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
            updateV1rCheckVisibility(card);
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    function clearV1rPolling(card) {
        card._v1rPollingGeneration = (card._v1rPollingGeneration || 0) + 1;
        if (card._v1rPollTimer) {
            clearTimeout(card._v1rPollTimer);
            delete card._v1rPollTimer;
        }
    }

    function clearV1rCheckPolling(card) {
        card._v1rCheckGeneration = (card._v1rCheckGeneration || 0) + 1;
        if (card._v1rCheckTimer) {
            clearTimeout(card._v1rCheckTimer);
            delete card._v1rCheckTimer;
        }
    }

    function cancelV1rCheckPolling(card) {
        const wasActive = card._v1rCheckActive === true;
        clearV1rCheckPolling(card);
        if (!wasActive) return;
        card._v1rCheckActive = false;
        if (typeof card.querySelector === "function") {
            const button = card.querySelector(".v1r-check");
            if (button) setV1rButtonBusy(button, false);
            if (card.querySelector(".v1r-status")) {
                setV1rStatus(
                    card,
                    "Verification check stopped. Run Check verification again.",
                    "warning"
                );
            }
        }
    }

    function v1rStatusRequest(card) {
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const email = v1rEmailValue(card);
        const siteid = card.querySelector('[data-field="siteid"]').value.trim();
        const keyInput = card.querySelector('[data-field="rsa_key_path"]');
        const rsaKeyPath = keyInput ? keyInput.value.trim() : "";
        const method = v1rMethodForCard(card);
        return api("/v1r/register/status", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
            method: "POST",
            body: JSON.stringify({
                authpath: authpath || null,
                email: email || null,
                siteid: siteid,
                method: method,
                rsa_key_path: rsaKeyPath || null,
            }),
        });
    }

    function v1rStatusContext(card) {
        const fieldValue = (selector) => {
            const input = card.querySelector(selector);
            return input ? input.value.trim() : "";
        };
        return JSON.stringify([
            v1rMethodForCard(card),
            fieldValue('[data-field="authpath"]'),
            v1rEmailValue(card),
            fieldValue('[data-field="siteid"]'),
            fieldValue('[data-field="rsa_key_path"]'),
        ]);
    }

    function startV1rPolling(card) {
        clearV1rPolling(card);
        cancelV1rCheckPolling(card);
        const generation = card._v1rPollingGeneration;
        const sessionSeq = state.sessionSeq;
        const contextSnapshot = v1rStatusContext(card);
        let remaining = 3;
        const current = () =>
            card._v1rPollingGeneration === generation &&
            sessionSeq === state.sessionSeq &&
            document.body.contains(card);
        const contextChanged = () => v1rStatusContext(card) !== contextSnapshot;
        const stopForContext = () => {
            setV1rRegisterStatus(
                card,
                "Automatic status check stopped because connection settings changed. Use Check verification.",
                "warning"
            );
        };
        const tick = async () => {
            if (!current() || remaining <= 0) return;
            if (contextChanged()) {
                stopForContext();
                return;
            }
            remaining -= 1;
            const siteid = card.querySelector('[data-field="siteid"]').value.trim();
            if (!siteid) return;
            const request = v1rStatusRequest(card);
            try {
                const result = await request;
                if (!current()) return;
                if (contextChanged()) {
                    stopForContext();
                    return;
                }
                applyV1rResult(card, result, { readOnly: true });
                if (result.verified || result.timed_out || result.removed || result.needs_site) {
                    return;
                }
            } catch {
                if (!current()) return;
                if (contextChanged()) {
                    stopForContext();
                    return;
                }
                setV1rRegisterStatus(
                    card,
                    "Automatic status check failed; use Check verification.",
                    "warning"
                );
                return;
            }
            if (remaining > 0 && current()) {
                if (contextChanged()) {
                    stopForContext();
                    return;
                }
                card._v1rPollTimer = setTimeout(tick, 5000);
            }
        };
        tick();
    }

    async function checkV1rKey(card) {
        const siteid = card.querySelector('[data-field="siteid"]').value.trim();
        if (!siteid) {
            setV1rRegisterStatus(card, "Select the Tesla energy site first.", "error");
            setV1rPhase(card, "Select site", "warning");
            return;
        }
        clearV1rPolling(card);
        clearV1rCheckPolling(card);
        await pollV1rVerification(
            card,
            Date.now() + 120000,
            true,
            card._v1rCheckGeneration,
            v1rStatusContext(card)
        );
    }

    async function pollV1rVerification(
        card,
        deadline,
        first,
        generation,
        contextSnapshot,
        sessionSeq
    ) {
        if (!document.body.contains(card)) return;
        if (generation === undefined) {
            generation = card._v1rCheckGeneration || 0;
        }
        if (contextSnapshot === undefined) {
            contextSnapshot = v1rStatusContext(card);
        }
        if (sessionSeq === undefined) {
            sessionSeq = state.sessionSeq;
        }
        const current = () =>
            (card._v1rCheckGeneration || 0) === generation &&
            sessionSeq === state.sessionSeq &&
            document.body.contains(card);
        const contextChanged = () => v1rStatusContext(card) !== contextSnapshot;
        const button = card.querySelector(".v1r-check");
        const stopForContext = () => {
            card._v1rCheckActive = false;
            setV1rButtonBusy(button, false);
            setV1rStatus(
                card,
                "Connection settings changed while checking verification. Run Check verification again.",
                "warning"
            );
            setV1rPhase(card, "Action required", "error");
        };
        if (!current()) return;
        if (contextChanged()) {
            stopForContext();
            return;
        }
        card._v1rCheckActive = true;
        const request = v1rStatusRequest(card);
        if (first) {
            setV1rButtonBusy(button, true, "Checking…");
            setV1rStatus(card, "Checking key verification…", "");
        }
        try {
            const result = await request;
            if (!current()) return;
            if (contextChanged()) {
                stopForContext();
                return;
            }
            applyV1rResult(card, result, { readOnly: true });
            if (result.verified || result.timed_out || result.removed || result.needs_site) {
                card._v1rCheckActive = false;
                setV1rButtonBusy(button, false);
                return;
            }
        } catch (err) {
            if (!current()) return;
            if (contextChanged()) {
                stopForContext();
                return;
            }
            card._v1rCheckActive = false;
            setV1rStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
            setV1rButtonBusy(button, false);
            return;
        }
        if (!current()) return;
        if (contextChanged()) {
            stopForContext();
            return;
        }
        if (Date.now() >= deadline) {
            card._v1rCheckActive = false;
            setV1rStatus(
                card,
                "Verification is still pending after 120 seconds. Check again.",
                "warning"
            );
            setV1rButtonBusy(button, false);
            return;
        }
        setV1rStatus(card, "Waiting for verification (up to 120 seconds)…", "warning");
        card._v1rCheckTimer = setTimeout(
            () =>
                pollV1rVerification(
                    card,
                    deadline,
                    false,
                    generation,
                    contextSnapshot,
                    sessionSeq
                ),
            10000
        );
    }

    async function checkAuth(card) {
        const container = card.querySelector(".connection-diagnostics");
        const button = card.querySelector(".check-auth");
        const sessionSeq = state.sessionSeq;
        const gatewayMode = card.querySelector('[data-field="mode"]').value;
        const authpathAtStart = card
            .querySelector('[data-field="authpath"]')
            .value.trim();
        container.innerHTML = '<div class="notice">Checking auth files…</div>';
        setGatewayActionBusy(card, true);
        setV1rButtonBusy(button, true, "Checking…");
        try {
            const authMode =
                gatewayMode === "fleetapi" || gatewayMode === "hybrid_fleetapi"
                    ? "fleetapi"
                    : "cloud";
            const result = await api("/auth/status", {
                method: "POST",
                body: JSON.stringify({
                    mode: authMode,
                    authpath: authpathAtStart || null,
                }),
            });
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (
                card.querySelector('[data-field="mode"]').value !== gatewayMode ||
                card
                    .querySelector('[data-field="authpath"]')
                    .value.trim() !== authpathAtStart
            ) {
                container.innerHTML =
                    '<div class="notice warning">Connection settings changed while checking auth files. Run Check auth files again.</div>';
                return;
            }
            const files = Object.keys(result.files || {})
                .map((key) => key + ": " + (result.files[key] ? "present" : "missing"))
                .join("<br>");
            let nextStep = "All required auth files are present. Test the connection.";
            if (!result.ready && authMode === "fleetapi") {
                nextStep = "Use the FleetAPI setup panel below, then test the connection.";
            } else if (!result.ready) {
                nextStep = "Use Start Tesla login in the Cloud login panel below, then test the connection.";
            }
            container.innerHTML =
                '<div class="notice ' +
                (result.ready ? "success" : "warning") +
                '">' +
                files +
                "<br>" +
                nextStep +
                "</div>";
        } catch (err) {
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (
                card.querySelector('[data-field="mode"]').value !== gatewayMode ||
                card
                    .querySelector('[data-field="authpath"]')
                    .value.trim() !== authpathAtStart
            ) {
                container.innerHTML =
                    '<div class="notice warning">Connection settings changed while checking auth files. Run Check auth files again.</div>';
                return;
            }
            container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            setV1rButtonBusy(button, false);
            setGatewayActionBusy(card, false);
        }
    }

    async function generateKey(card) {
        const container = card.querySelector(".connection-diagnostics");
        const button = card.querySelector(".generate-key");
        const keyInput = card.querySelector('[data-field="rsa_key_path"]');
        const sessionSeq = state.sessionSeq;
        const snapshot = JSON.stringify([
            card.querySelector('[data-field="mode"]').value,
            card.querySelector('[data-field="authpath"]').value.trim(),
            keyInput ? keyInput.value.trim() : "",
        ]);
        const contextChanged = () => {
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return "stale";
            }
            const current = JSON.stringify([
                card.querySelector('[data-field="mode"]').value,
                card.querySelector('[data-field="authpath"]').value.trim(),
                keyInput ? keyInput.value.trim() : "",
            ]);
            return current === snapshot ? "ok" : "changed";
        };
        container.innerHTML = "";
        setGatewayActionBusy(card, true);
        setV1rButtonBusy(button, true, "Generating…");
        setV1rRegisterStatus(card, "Generating an RSA-4096 key…", "");
        try {
            const authpath = card.querySelector('[data-field="authpath"]').value.trim();
            const rsaKeyPath = keyInput ? keyInput.value.trim() : "";
            const result = await api("/v1r/key", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({
                    authpath: authpath || null,
                    rsa_key_path: rsaKeyPath || null,
                }),
            });
            const status = contextChanged();
            if (status === "stale") return;
            if (status === "changed") {
                setV1rRegisterStatus(
                    card,
                    "Connection settings changed while generating the v1r key. Run Generate v1r key again.",
                    "warning"
                );
                setV1rPhase(card, "Action required", "error");
                return;
            }
            if (keyInput && result.private_key_path) {
                const changed =
                    keyInput.value !== String(result.private_key_path);
                keyInput.value = result.private_key_path;
                if (changed) recordProgrammaticFieldChange(card);
            }
            updateV1rCheckVisibility(card);
            setV1rRegisterStatus(
                card,
                "v1r key ready.\nKey: " +
                result.private_key_path +
                "\nFingerprint: " +
                (result.fingerprint || "not reported by the server"),
                "success"
            );
            setV1rPhase(card, "Key ready", "ok");
        } catch (err) {
            const status = contextChanged();
            if (status === "stale") return;
            if (status === "changed") {
                setV1rRegisterStatus(
                    card,
                    "Connection settings changed while generating the v1r key. Run Generate v1r key again.",
                    "warning"
                );
                setV1rPhase(card, "Action required", "error");
                return;
            }
            setV1rRegisterStatus(card, err.message, "error");
            setV1rPhase(card, "Action required", "error");
        } finally {
            setV1rButtonBusy(button, false);
            setGatewayActionBusy(card, false);
        }
    }

    function collectGateway(card) {
        const value = (field) => {
            const input = card.querySelector('[data-field="' + field + '"]');
            return input ? input.value.trim() : "";
        };
        const mode = value("mode");
        const data = {
            id: value("id"),
            name: value("name") || undefined,
            mode: mode,
            type: value("type") || "powerwall",
            timezone:
                value("timezone") ||
                (state.schema &&
                    state.schema.gateway_defaults &&
                    state.schema.gateway_defaults.timezone) ||
                "America/Los_Angeles",
        };
        if (card.dataset.originalId) {
            data.original_id = card.dataset.originalId;
        }
        const hostModes = ["tedapi", "tedapi_v1r", "local", "basic_lan", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"];
        if (hostModes.includes(mode)) {
            data.host = value("host");
            const port = value("port");
            if (port) {
                data.port = Number(port);
            }
        }
        const secretModes = {
            gw_pwd: ["tedapi", "tedapi_v1r", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"],
            password: ["tedapi_v1r", "local", "basic_lan", "hybrid_tedapi", "hybrid", "hybrid_fleetapi"],
            email: [
                "tedapi",
                "tedapi_v1r",
                "basic_lan",
                "hybrid_tedapi",
                "cloud",
                "fleetapi",
                "hybrid",
                "hybrid_fleetapi",
            ],
            authpath: [
                "tedapi",
                "tedapi_v1r",
                "basic_lan",
                "hybrid_tedapi",
                "cloud",
                "fleetapi",
                "hybrid",
                "hybrid_fleetapi",
            ],
            rsa_key_path: ["tedapi_v1r", "hybrid", "hybrid_fleetapi"],
            wifi_host: ["tedapi_v1r", "hybrid", "hybrid_fleetapi"],
        };
        Object.keys(secretModes).forEach((field) => {
            if (!secretModes[field].includes(mode)) {
                return;
            }
            const input = card.querySelector('[data-field="' + field + '"]');
            if (input && input.dataset.secretCleared === "true") {
                data[field] = null;
                return;
            }
            const current = value(field);
            if (current) {
                data[field] = current;
            } else if (input && input.dataset.initial) {
                data[field] = null;
            }
        });
        return data;
    }

    function collectGateways() {
        return Array.from(document.querySelectorAll(".gateway-card")).map(collectGateway);
    }

    function renderDiagnostics(container, result) {
        const steps = (result && result.steps) || [];
        container.innerHTML = steps
            .map(
                (step) =>
                    '<div class="diagnostic-step ' +
                    escapeHtml(step.status) +
                    '"><strong>' +
                    escapeHtml(step.status) +
                    "</strong><span><b>" +
                    escapeHtml(step.label) +
                    "</b>: " +
                    escapeHtml(step.detail || "") +
                    "</span></div>"
            )
            .join("");
        if (result && result.warnings && result.warnings.length) {
            container.innerHTML +=
                '<div class="notice warning">' +
                result.warnings.map(escapeHtml).join("<br>") +
                "</div>";
        }
    }

    function gatewayFormSnapshot(card) {
        const payload = collectGateway(card);
        const siteField = card.querySelector('[data-field="siteid"]');
        const siteid = siteField ? siteField.value.trim() : "";
        if (siteid) payload.siteid = siteid;
        return JSON.stringify(payload);
    }

    async function testGateway(card) {
        const container = card.querySelector(".connection-diagnostics");
        const button = card.querySelector(".test-gateway");
        const sessionSeq = state.sessionSeq;
        let snapshot = "";
        container.innerHTML = '<div class="notice">Testing…</div>';
        setGatewayActionBusy(card, true);
        setV1rButtonBusy(button, true, "Testing…");
        try {
            snapshot = gatewayFormSnapshot(card);
            const result = await api("/test-connection", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: snapshot,
            });
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (gatewayFormSnapshot(card) !== snapshot) {
                container.innerHTML =
                    '<div class="notice warning">Gateway settings changed while testing. Run Test connection again.</div>';
                return;
            }
            renderDiagnostics(container, result);
        } catch (err) {
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (gatewayFormSnapshot(card) !== snapshot) {
                container.innerHTML =
                    '<div class="notice warning">Gateway settings changed while testing. Run Test connection again.</div>';
                return;
            }
            container.innerHTML = '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            setV1rButtonBusy(button, false);
            setGatewayActionBusy(card, false);
        }
    }

    function renderNetworkStatus(container, result) {
        if (!result || !result.available) {
            container.innerHTML =
                '<div class="notice warning">' +
                escapeHtml(
                    (result && result.message) ||
                        "The gateway did not return network status."
                ) +
                "</div>";
            return;
        }
        const labels = { wifi: "WiFi", eth: "Ethernet", gsm: "Cellular" };
        const entries = Object.keys(result.status || {});
        const rows = entries.map((key) => {
            const value = result.status[key];
            const label = labels[key] || key;
            if (!value) {
                return (
                    '<div class="diagnostic-step warning"><strong>' +
                    escapeHtml(label) +
                    "</strong><span>not reported</span></div>"
                );
            }
            const bits = [];
            let state = "success";
            if (typeof value.enabled === "boolean") {
                bits.push(value.enabled ? "enabled" : "disabled");
                if (!value.enabled) state = "warning";
            }
            if (value.active_route) bits.push("active route");
            if (typeof value.connected_physical === "boolean") {
                bits.push(value.connected_physical ? "link up" : "no link");
                if (!value.connected_physical) state = "warning";
            }
            if (typeof value.connected_internet === "boolean") {
                bits.push(value.connected_internet ? "internet" : "no internet");
                if (!value.connected_internet) state = "warning";
            }
            if (typeof value.connected_tesla === "boolean") {
                bits.push(value.connected_tesla ? "Tesla" : "no Tesla");
                if (!value.connected_tesla) state = "warning";
            }
            if (
                (key === "wifi" || key === "gsm") &&
                value.signal_strength_percent != null &&
                value.signal_strength_percent > 0
            ) {
                bits.push(value.signal_strength_percent + "% signal");
            }
            const deviceState = value.device_state ? String(value.device_state) : "";
            if (
                deviceState &&
                deviceState !== "UNKNOWN (0)" &&
                !deviceState.startsWith("NETWORK_DEVICE_STATE_")
            ) {
                bits.push(deviceState);
            }
            return (
                '<div class="diagnostic-step ' +
                state +
                '"><strong>' +
                escapeHtml(label) +
                "</strong><span>" +
                escapeHtml(bits.join(" · ") || "reported") +
                "</span></div>"
            );
        });
        container.innerHTML =
            '<div class="notice success">Read-only gateway network status; MAC, IP and SSID are not requested.</div>' +
            rows.join("");
    }

    async function readNetworkStatus(card) {
        const container = card.querySelector(".connection-diagnostics");
        const button = card.querySelector(".network-status");
        const sessionSeq = state.sessionSeq;
        const snapshot = gatewayFormSnapshot(card);
        container.innerHTML = '<div class="notice">Reading gateway network status…</div>';
        setGatewayActionBusy(card, true);
        setV1rButtonBusy(button, true, "Reading…");
        try {
            const result = await api("/network-status", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: snapshot,
            });
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (gatewayFormSnapshot(card) !== snapshot) {
                container.innerHTML =
                    '<div class="notice warning">Gateway settings changed while reading network status. Run Network status again.</div>';
                return;
            }
            renderNetworkStatus(container, result);
        } catch (err) {
            if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
                return;
            }
            if (gatewayFormSnapshot(card) !== snapshot) {
                container.innerHTML =
                    '<div class="notice warning">Gateway settings changed while reading network status. Run Network status again.</div>';
                return;
            }
            container.innerHTML =
                '<div class="notice error">' + escapeHtml(err.message) + "</div>";
        } finally {
            setV1rButtonBusy(button, false);
            setGatewayActionBusy(card, false);
        }
    }

    function authorizedClientValue(value) {
        if (Array.isArray(value)) return value.join(", ");
        return value == null ? "" : String(value);
    }

    function formatAddedTime(value) {
        const text = authorizedClientValue(value);
        if (!text) return "";
        const date = new Date(text);
        if (Number.isNaN(date.getTime())) return text;
        return date.toLocaleString("en-GB", {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    function humanizeToken(value) {
        const text = authorizedClientValue(value);
        if (!text) return "";
        return text
            .split(", ")
            .map((part) =>
                part
                    .toLowerCase()
                    .replace(/_/g, " ")
                    .replace(/\b\w/g, (letter) => letter.toUpperCase())
            )
            .join(", ");
    }

    function renderAuthorizedClients(card, result) {
        const list = card.querySelector(".authorized-clients-list");
        const status = card.querySelector(".authorized-clients-status");
        const phase = card.querySelector("[data-authorized-clients-phase]");
        const warning = card.querySelector("[data-authorized-clients-warning]");
        const mode = card.querySelector('[data-field="mode"]').value;
        const v1rMode = ["tedapi_v1r", "hybrid", "hybrid_fleetapi"].includes(mode);
        const clients = Array.isArray(result.clients) ? result.clients : [];
        const hasCurrent = clients.some((client) => client && client.current_key === true);
        const details = Boolean(result.details);

        phase.className = "status-pill" + (clients.length ? " ok" : "");
        phase.textContent = clients.length
            ? clients.length + (clients.length === 1 ? " key" : " keys")
            : "No keys";
        if (!clients.length) {
            list.innerHTML =
                '<div class="hint">No authorized keys were returned by the gateway.</div>';
        } else {
            list.innerHTML = clients
                .map((client) => {
                    const fingerprint = authorizedClientValue(client.fingerprint);
                    const short = fingerprint
                        ? fingerprint.slice(0, 24) + (fingerprint.length > 24 ? "…" : "")
                        : "unknown";
                    const fingerprintDisplay = details ? fingerprint : short;
                    const currentKey = client.current_key === true;
                    const removable = v1rMode && hasCurrent && !currentKey;
                    const metadata = [
                        humanizeToken(client.type),
                        humanizeToken(client.roles),
                        humanizeToken(client.state),
                        humanizeToken(client.verification),
                    ]
                        .filter(Boolean)
                        .filter((value, index, values) => values.indexOf(value) === index)
                        .map(escapeHtml)
                        .join(" · ");
                    const added = formatAddedTime(client.added_time);
                    const description = authorizedClientValue(client.description);
                    const identifier = authorizedClientValue(client.identifier);
                    const publicKey = authorizedClientValue(client.public_key);
                    return (
                        '<div class="authorized-client-row' +
                        (currentKey ? " current" : "") +
                        '">' +
                        '<div class="authorized-client-main"><div><code>' +
                        escapeHtml(fingerprintDisplay) +
                        "</code>" +
                        (currentKey
                            ? ' <span class="status-pill ok">Current key</span>'
                            : "") +
                        "</div>" +
                        (metadata
                            ? '<div class="hint">' + metadata + "</div>"
                            : "") +
                        (added
                            ? '<div class="hint">Added: ' + escapeHtml(added) + "</div>"
                            : "") +
                        (details && description
                            ? '<div class="hint">Description: ' +
                              escapeHtml(description) +
                              "</div>"
                            : "") +
                        (details && identifier
                            ? '<div class="hint">Identifier: ' +
                              escapeHtml(identifier) +
                              "</div>"
                            : "") +
                        (details && publicKey
                            ? '<pre class="authorized-client-key">' +
                              escapeHtml(publicKey) +
                              "</pre>"
                            : "") +
                        "</div>" +
                        '<div class="authorized-client-actions">' +
                        (removable
                            ? '<button type="button" class="btn btn-danger btn-small authorized-client-remove" data-fingerprint="' +
                              escapeHtml(fingerprint) +
                              '">Remove</button>'
                            : !v1rMode
                              ? '<span class="hint">List only</span>'
                              : currentKey
                                ? '<span class="hint">Protected</span>'
                                : "") +
                        "</div></div>"
                    );
                })
                .join("");
        }
        if (result.enable_line_switch_off) {
            warning.hidden = false;
            warning.innerHTML =
                "The gateway reports <code>enable_line_switch_off=true</code>. Check the line-switch setting before removing keys.";
        } else if (v1rMode && !hasCurrent) {
            warning.hidden = false;
            warning.textContent =
                "No current v1r key was marked. Removal stays disabled until the gateway identifies this server's key.";
        } else {
            warning.hidden = true;
            warning.textContent = "";
        }
        status.className = "authorized-clients-status";
        status.textContent = details
            ? "Full fingerprints shown. Descriptions and public keys are private metadata."
            : "Showing shortened fingerprints and status only. Enable details to show full fingerprints, descriptions and public keys.";
    }

    async function refreshAuthorizedClients(card, details) {
        const button = card.querySelector(".authorized-clients-refresh");
        const status = card.querySelector(".authorized-clients-status");
        const phase = card.querySelector("[data-authorized-clients-phase]");
        const list = card.querySelector(".authorized-clients-list");
        const detailsToggle = card.querySelector(".authorized-clients-details");
        const sessionSeq = state.sessionSeq;
        const seq = (card._authorizedClientsSeq =
            (card._authorizedClientsSeq || 0) + 1);
        card._authorizedClientsBusySeq = seq;
        if (list) list.innerHTML = "";
        setGatewayActionBusy(card, true);
        if (detailsToggle) detailsToggle.disabled = true;
        setV1rButtonBusy(button, true, "Reading…");
        phase.className = "status-pill";
        phase.textContent = details ? "Reading details" : "Reading";
        status.className = "authorized-clients-status";
        status.textContent = details
            ? "Reading descriptions and public keys…"
            : "Reading authorized keys…";
        const snapshot = gatewayFormSnapshot(card);
        const contextChanged = () => gatewayFormSnapshot(card) !== snapshot;
        const warnContext = () => {
            status.className = "authorized-clients-status warning";
            status.textContent =
                "Gateway settings changed while reading authorized keys. Refresh keys again.";
            phase.className = "status-pill error";
            phase.textContent = "Action required";
        };
        try {
            const result = await api(
                "/v1r/clients?details=" + (details ? "true" : "false"),
                {
                    timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                    method: "POST",
                    body: JSON.stringify(collectGateway(card)),
                }
            );
            if (
                card._authorizedClientsSeq !== seq ||
                !document.body.contains(card) ||
                sessionSeq !== state.sessionSeq
            ) {
                return;
            }
            if (contextChanged()) {
                warnContext();
                return;
            }
            renderAuthorizedClients(card, result);
        } catch (err) {
            if (
                card._authorizedClientsSeq !== seq ||
                !document.body.contains(card) ||
                sessionSeq !== state.sessionSeq
            ) {
                return;
            }
            if (contextChanged()) {
                warnContext();
                return;
            }
            status.className = "authorized-clients-status error";
            status.textContent = err.message;
            phase.className = "status-pill error";
            phase.textContent = "Action required";
        } finally {
            if (card._authorizedClientsBusySeq === seq) {
                setV1rButtonBusy(button, false);
                if (detailsToggle) detailsToggle.disabled = false;
                setGatewayActionBusy(card, false);
                delete card._authorizedClientsBusySeq;
            }
        }
    }

    async function removeAuthorizedClient(card, fingerprint) {
        if (!fingerprint) return;
        const sessionSeq = state.sessionSeq;
        const snapshot = gatewayFormSnapshot(card);
        const short = fingerprint.slice(0, 24) + (fingerprint.length > 24 ? "…" : "");
        const confirmed = await confirmAction(
            "Remove authorized key?",
            "Remove key " +
                short +
                "?\n\nThis is a signed v1r write and cannot be undone. " +
                "The key this server uses is protected and is not offered here.",
            { mode: "danger", okLabel: "Remove" }
        );
        if (!confirmed) {
            return;
        }
        if (sessionSeq !== state.sessionSeq || !document.body.contains(card)) {
            return;
        }
        const status = card.querySelector(".authorized-clients-status");
        const phase = card.querySelector("[data-authorized-clients-phase]");
        const contextChanged = () => gatewayFormSnapshot(card) !== snapshot;
        if (contextChanged()) {
            status.className = "authorized-clients-status warning";
            status.textContent =
                "Gateway settings changed before removing the authorized key. Refresh keys and try again.";
            phase.className = "status-pill error";
            phase.textContent = "Action required";
            return;
        }
        const details = card.querySelector(".authorized-clients-details").checked;
        const seq = card._authorizedClientsSeq || 0;
        setGatewayActionBusy(card, true);
        status.className = "authorized-clients-status";
        status.textContent = "Removing authorized key…";
        try {
            const result = await api("/v1r/clients/remove", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify(
                    Object.assign({}, collectGateway(card), {
                        public_key: fingerprint,
                        allow_current_key: false,
                        details: details,
                    })
                ),
            });
            if (
                (card._authorizedClientsSeq || 0) !== seq ||
                !document.body.contains(card) ||
                sessionSeq !== state.sessionSeq
            ) {
                return;
            }
            if (contextChanged()) {
                status.className = "authorized-clients-status warning";
                status.textContent =
                    "Gateway settings changed while removing the authorized key. Refresh keys to verify the result.";
                phase.className = "status-pill warning";
                phase.textContent = "Unconfirmed";
                return;
            }
            renderAuthorizedClients(card, result);
            status.className =
                "authorized-clients-status " + (result.removed ? "success" : "warning");
            status.textContent =
                result.message ||
                (result.removed
                    ? "Authorized key removed."
                    : "Removal was not confirmed; re-check the list before retrying.");
            phase.className = "status-pill " + (result.removed ? "ok" : "warning");
            phase.textContent = result.removed ? "Removed" : "Unconfirmed";
        } catch (err) {
            if (
                (card._authorizedClientsSeq || 0) !== seq ||
                !document.body.contains(card) ||
                sessionSeq !== state.sessionSeq
            ) {
                return;
            }
            if (contextChanged()) {
                status.className = "authorized-clients-status warning";
                status.textContent =
                    "Gateway settings changed while removing the authorized key. Refresh keys to verify the result.";
                phase.className = "status-pill warning";
                phase.textContent = "Unconfirmed";
                return;
            }
            status.className = "authorized-clients-status error";
            status.textContent = err.message;
        } finally {
            setGatewayActionBusy(card, false);
        }
    }

    function settingsGroup(name) {
        if (name.startsWith("mqtt_")) return "MQTT and Home Assistant";
        if (name.startsWith("timeseries_")) return "Time series";
        if (
            ["server_host", "server_port", "cors_origins", "https_mode", "https_port", "https_cert", "https_key", "proxy_base_url", "style", "debug"].includes(name)
        ) return "Server, HTTPS and UI";
        if (name.startsWith("rate_limit_")) return "Rate limiting";
        if (
            [
                "siteid",
                "failover",
                "fleetapi_http",
                "cloud_hybrid",
                "cloud_read_fallback",
                "cloud_energy",
                "cloud_energy_refresh",
                "cloud_energy_timeout",
            ].includes(name)
        ) return "Cloud and failover";
        if (["local_first", "wifi_v1r_fallback"].includes(name)) return "Local and WiFi fallback";
        if (["control_secret", "islanding_cooldown", "battery_dispatch"].includes(name)) {
            return "Control and safety";
        }
        if (
            [
                "cache_expire",
                "browser_cache",
                "timeout",
                "pool_maxsize",
                "cache_ttl",
                "suppress_network_errors",
                "network_error_rate_limit",
                "fail_fast",
                "graceful_degradation",
                "health_check",
                "tedapi_recovery",
                "tedapi_probe_interval",
                "neg_solar",
            ].includes(name)
        ) return "Performance and robustness";
        if (["pw_authpath", "auth_mode", "cache_file", "timeseries_path"].includes(name)) {
            return "Files and legacy";
        }
        return "Advanced";
    }

    function inputType(field) {
        if (SETTING_CHOICES[field.name]) return "select";
        if (field.secret) return "password";
        if (field.type.includes("bool")) return "checkbox";
        if (field.type.includes("int")) return "number";
        return "text";
    }

    function initialSettingValue(field) {
        const current = state.initialSettings[field.name];
        if (current === "***") return "";
        if (current !== undefined) return formatSettingValue(current);
        return formatSettingValue(field.default);
    }

    function formatSettingValue(value) {
        if (value === null || value === undefined) return "";
        if (Array.isArray(value)) return JSON.stringify(value);
        if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
        return String(value);
    }

    function settingDefaultHint(field) {
        const current = state.initialSettings[field.name];
        if (current === "***" || current === undefined) return "";
        const defaultValue = formatSettingValue(field.default);
        if (!defaultValue || formatSettingValue(current) === defaultValue) return "";
        return "Server default: " + defaultValue;
    }

    function renderSettings() {
        const groups = new Map();
        const fields = (state.schema && state.schema.settings) || [];
        fields.forEach((field) => {
            const group = settingsGroup(field.name);
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(field);
        });
        const root = $("settings-groups");
        root.innerHTML = "";
        const orderedGroups = [...groups.entries()].sort((a, b) => {
            const left = SETTING_GROUP_ORDER.indexOf(a[0]);
            const right = SETTING_GROUP_ORDER.indexOf(b[0]);
            return (left < 0 ? SETTING_GROUP_ORDER.length : left) -
                (right < 0 ? SETTING_GROUP_ORDER.length : right);
        });
        orderedGroups.forEach(([groupName, groupFields]) => {
            groupFields.sort((a, b) => {
                const left = SETTING_ORDER.indexOf(a.name);
                const right = SETTING_ORDER.indexOf(b.name);
                if (left !== right) {
                    return (left < 0 ? SETTING_ORDER.length : left) -
                        (right < 0 ? SETTING_ORDER.length : right);
                }
                return settingLabel(a.name).localeCompare(settingLabel(b.name));
            });
            const details = document.createElement("details");
            details.className = "settings-group";
            details.open = false;
            const summary = document.createElement("summary");
            const title = document.createElement("span");
            title.className = "settings-group-name";
            title.textContent = groupName;
            const badge = document.createElement("span");
            badge.className = "settings-group-badge";
            badge.hidden = true;
            summary.appendChild(title);
            summary.appendChild(badge);
            details.appendChild(summary);
            const body = document.createElement("div");
            body.className = "settings-group-body";
            groupFields.forEach((field) => {
                const wrapper = document.createElement("div");
                wrapper.className = "settings-field";
                const label = document.createElement("label");
                label.textContent = settingLabel(field.name);
                if (settingIsOptional(field)) {
                    const optional = document.createElement("span");
                    optional.className = "optional";
                    optional.textContent = " (optional)";
                    label.appendChild(optional);
                }
                label.htmlFor = "setting-" + field.name;
                const type = inputType(field);
                let input;
                if (type === "checkbox") {
                    input = document.createElement("input");
                    input.type = "checkbox";
                    const current = state.initialSettings[field.name];
                    input.checked = typeof current === "boolean" ? current : Boolean(field.default);
                } else if (type === "select") {
                    input = document.createElement("select");
                    const initial = initialSettingValue(field);
                    (SETTING_CHOICES[field.name] || []).forEach((choice) => {
                        const option = document.createElement("option");
                        option.value = choice.value;
                        option.textContent = choice.label;
                        input.appendChild(option);
                    });
                    input.value = initial;
                    if (input.value !== initial) {
                        const custom = document.createElement("option");
                        custom.value = initial;
                        custom.textContent = initial || "Default";
                        input.appendChild(custom);
                        input.value = initial;
                    }
                } else {
                    input = document.createElement("input");
                    input.type = type;
                    if (type === "number") {
                        input.step = "1";
                        if (SETTING_MINIMUMS[field.name] !== undefined) {
                            input.min = String(SETTING_MINIMUMS[field.name]);
                        }
                    }
                    const initial = initialSettingValue(field);
                    if (field.secret && state.initialSettings[field.name] === "***") {
                        input.placeholder = "Leave blank";
                    } else {
                        input.value = initial;
                    }
                }
                input.id = "setting-" + field.name;
                input.dataset.setting = field.name;
                input.dataset.settingType = field.type;
                input.dataset.initial = type === "checkbox" ? String(input.checked) : String(input.value);
                if (field.type.includes("Optional")) input.dataset.settingNullable = "true";
                if (field.secret) {
                    input.autocomplete = "new-password";
                    input.dataset.secretLabel = field.name === "control_secret" ? "token" : "password";
                }
                wrapper.appendChild(label);
                if (type === "checkbox") {
                    const toggle = document.createElement("label");
                    toggle.className = "control-toggle";
                    const track = document.createElement("span");
                    track.className = "control-toggle-track";
                    const thumb = document.createElement("span");
                    thumb.className = "control-toggle-thumb";
                    track.appendChild(thumb);
                    const toggleText = document.createElement("span");
                    toggleText.className = "control-toggle-text";
                    toggleText.textContent = input.checked ? "Enabled" : "Disabled";
                    input.addEventListener("change", () => {
                        toggleText.textContent = input.checked ? "Enabled" : "Disabled";
                    });
                    toggle.appendChild(input);
                    toggle.appendChild(track);
                    toggle.appendChild(toggleText);
                    wrapper.appendChild(toggle);
                } else {
                    wrapper.appendChild(input);
                }
                if (SETTING_DESCRIPTIONS[field.name]) {
                    const description = document.createElement("span");
                    description.className = "hint";
                    description.textContent = SETTING_DESCRIPTIONS[field.name];
                    wrapper.appendChild(description);
                }
                const defaultHint = settingDefaultHint(field);
                if (defaultHint) {
                    const hint = document.createElement("span");
                    hint.className = "hint setting-default";
                    hint.textContent = defaultHint;
                    wrapper.appendChild(hint);
                }
                if (field.secret) {
                    const hint = document.createElement("span");
                    hint.className = "hint";
                    hint.textContent = "Stored secret; blank keeps the current value.";
                    wrapper.appendChild(hint);
                }
                body.appendChild(wrapper);
                if (SETTING_WARNINGS[field.name]) {
                    const warning = document.createElement("div");
                    warning.className = "notice warning setup-warning";
                    warning.innerHTML = settingWarningHtml(field.name);
                    body.appendChild(warning);
                }
            });
            details.appendChild(body);
            root.appendChild(details);
        });
        enhanceFieldHints(root);
        enhanceSecretInputs(root);
        const cardSite = document.querySelector('.gateway-card [data-field="siteid"]');
        const cardSiteValue = cardSite ? cardSite.value.trim() : "";
        propagateSiteId(
            cardSiteValue || state.initialSettings.siteid || "",
            null
        );
        state.settingsRendered = true;
    }

    function focusSetting(name) {
        if (blockConfigActionNavigation()) return;
        if (!state.schema) return;
        let input = document.querySelector('[data-setting="' + name + '"]');
        if (!input) {
            renderSettings();
            input = document.querySelector('[data-setting="' + name + '"]');
        }
        if (!input) return;
        if (state.step !== 3) setStep(3);
        const group = input.closest(".settings-group");
        if (group) group.open = true;
        input.scrollIntoView({ block: "center", behavior: motionBehavior() });
        input.focus({ preventScroll: true });
    }

    function focusGateway(field, gatewayId) {
        if (blockConfigActionNavigation()) return;
        setStep(2);
        window.setTimeout(() => {
            const cards = Array.from(document.querySelectorAll(".gateway-card"));
            let card = null;
            if (gatewayId) {
                card =
                    cards.find((item) => {
                        const idInput = item.querySelector('[data-field="id"]');
                        return (
                            (idInput && idInput.value.trim() === gatewayId) ||
                            item.dataset.originalId === gatewayId
                        );
                    }) || null;
            }
            if (!card) card = cards[0] || null;
            if (!card) {
                const add = $("add-gateway");
                if (!add) return;
                add.scrollIntoView({ block: "center", behavior: motionBehavior() });
                add.focus({ preventScroll: true });
                return;
            }
            let input = field
                ? card.querySelector('[data-field="' + field + '"]')
                : null;
            const targetField = input ? input.closest(".field") : null;
            if (
                input &&
                (input.hidden || !targetField || targetField.hidden)
            ) {
                input = card.querySelector('[data-field="mode"]');
            }
            const target = input || card;
            target.scrollIntoView({ block: "center", behavior: motionBehavior() });
            if (input) input.focus({ preventScroll: true });
        }, 100);
    }

    function buildDependencyBox(dependency, extraClass, options) {
        const requirements = dependency.requirements || [];
        const gatewayContext = extraClass === "gateway-dependency";
        const infoContext = dependency.level === "info";
        const modeFallbackKeys =
            (options && options.modeFallbackKeys) || new Set();
        const box = document.createElement("div");
        box.className =
            "setting-dependency " +
            (dependency.level || "warning") +
            (extraClass ? " " + extraClass : "");
        const message = document.createElement("div");
        message.className = "setting-dependency-message";
        message.textContent = dependency.message || "Requires:";
        box.appendChild(message);

        const chips = document.createElement("div");
        chips.className = "dependency-requirements";
        requirements.forEach((item) => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className =
                "dependency-chip " +
                (item.satisfied
                    ? "ok"
                    : item.optional
                      ? "optional"
                      : infoContext
                        ? "info"
                        : "missing") +
                (item.target === "gateways" ? " gateway" : "");
            const needsMode =
                gatewayContext &&
                item.target === "gateways" &&
                (item.field === "mode" || modeFallbackKeys.has(item.key));
            chip.textContent =
                item.label +
                (item.satisfied
                    ? " ✓"
                    : item.optional
                      ? " — optional"
                      : needsMode
                        ? " — choose mode"
                        : item.target === "gateways"
                          ? gatewayContext
                              ? " — add"
                              : " — open Gateways"
                          : gatewayContext
                            ? " — open Settings"
                            : infoContext
                              ? " — not enabled"
                              : " — not set");
            chip.title = item.satisfied
                ? item.label + " is set"
                : item.optional
                  ? "Optional for a multi-site account"
                  : needsMode
                    ? "Choose the gateway Connection mode that provides this prerequisite"
                    : item.target === "gateways"
                      ? gatewayContext
                          ? "Add this prerequisite to this gateway"
                          : "Open Gateways to add this prerequisite"
                      : gatewayContext
                        ? "Open Settings to add this prerequisite"
                        : infoContext
                          ? "Enable this setting to use the option"
                          : "Open this setting";
            chip.addEventListener("click", () => {
                if (item.target === "gateways") {
                    focusGateway(item.field, item.gateway_id);
                } else {
                    focusSetting(item.field || item.key);
                }
            });
            chips.appendChild(chip);
        });
        box.appendChild(chips);
        return box;
    }

    function renderDependencies() {
        document
            .querySelectorAll(".settings-field .setting-dependency")
            .forEach((box) => box.remove());
        document
            .querySelectorAll(".settings-group-badge")
            .forEach((badge) => {
                badge.hidden = true;
                badge.textContent = "";
                badge.title = "";
                badge.removeAttribute("aria-label");
            });

        const missingByGroup = new Map();
        (state.dependencies || []).forEach((dependency) => {
            const input = document.querySelector(
                '[data-setting="' + dependency.setting + '"]'
            );
            const field = input ? input.closest(".settings-field") : null;
            if (!field) return;
            const requirements = dependency.requirements || [];
            const missing = requirements.filter((item) => !item.satisfied);
            if (!missing.length) return;

            field.appendChild(buildDependencyBox(dependency));

            if (dependency.level === "warning") {
                const group = field.closest(".settings-group");
                if (group) {
                    if (!missingByGroup.has(group)) missingByGroup.set(group, new Set());
                    const keys = missingByGroup.get(group);
                    missing
                        .filter((item) => !item.optional)
                        .forEach((item) => keys.add(item.key));
                }
            }
        });

        missingByGroup.forEach((keys, group) => {
            const badge = group.querySelector(".settings-group-badge");
            if (!badge || !keys.size) return;
            badge.hidden = false;
            badge.textContent = String(keys.size);
            const missingLabel =
                keys.size +
                (keys.size === 1
                    ? " prerequisite missing"
                    : " prerequisites missing");
            badge.title = missingLabel;
            badge.setAttribute("aria-label", missingLabel);
        });
    }

    function renderGatewayDependencies() {
        document
            .querySelectorAll(".field .gateway-dependency")
            .forEach((box) => box.remove());
        document.querySelectorAll(".gateway-card").forEach((card) => {
            const idInput = card.querySelector('[data-field="id"]');
            const cardIds = [
                idInput ? idInput.value.trim() : "",
                card.dataset.originalId || "",
            ].filter(Boolean);
            (state.dependencies || []).forEach((dependency) => {
                const requirements = dependency.requirements || [];
                const gatewayRequirements = requirements.filter(
                    (item) =>
                        item.target === "gateways" &&
                        item.gateway_id &&
                        cardIds.includes(String(item.gateway_id))
                );
                if (!gatewayRequirements.length) return;
                if (!gatewayRequirements.some((item) => !item.satisfied)) return;

                const fields = new Set();
                const modeFallbackKeys = new Set();
                gatewayRequirements.forEach((item) => {
                    let input = card.querySelector(
                        '[data-field="' + (item.field || "mode") + '"]'
                    );
                    let field = input ? input.closest(".field") : null;
                    if (!input || input.hidden || !field || field.hidden) {
                        if (!item.satisfied) modeFallbackKeys.add(item.key);
                        input = card.querySelector('[data-field="mode"]');
                        field = input ? input.closest(".field") : null;
                    }
                    if (field) fields.add(field);
                });
                fields.forEach((field) => {
                    field.appendChild(
                        buildDependencyBox(dependency, "gateway-dependency", {
                            modeFallbackKeys,
                        })
                    );
                });
            });
        });
    }

    function scheduleDependencyRefresh(delay) {
        if (state.step !== 2 && state.step !== 3) return;
        if (state.dependencyTimer) window.clearTimeout(state.dependencyTimer);
        state.dependencyTimer = window.setTimeout(
            () => {
                state.dependencyTimer = null;
                refreshDependencies();
            },
            delay === undefined ? 700 : delay
        );
    }

    async function refreshDependencies() {
        if ((state.step !== 2 && state.step !== 3) || !state.status) return;
        const sequence = ++state.dependencySeq;
        const sessionSeq = state.sessionSeq;
        const cards = Array.from(document.querySelectorAll(".gateway-card"));
        if (
            cards.some((card) => {
                const idInput = card.querySelector('[data-field="id"]');
                return !idInput || !idInput.value.trim();
            })
        ) {
            // A newly added blank card has no valid required ID yet; skip the
            // advisory validation request until the user fills it in. The
            // sequence bump still discards any response already in flight.
            state.dependencies = [];
            renderDependencies();
            renderGatewayDependencies();
            return;
        }
        const contextSnapshot = JSON.stringify(buildRequest());
        try {
            const result = await api("/validate", {
                method: "POST",
                body: contextSnapshot,
            });
            if (
                sequence !== state.dependencySeq ||
                sessionSeq !== state.sessionSeq ||
                (state.step !== 2 && state.step !== 3) ||
                JSON.stringify(buildRequest()) !== contextSnapshot
            ) {
                return;
            }
            state.dependencies = Array.isArray(result.dependencies)
                ? result.dependencies
                : [];
            renderDependencies();
            renderGatewayDependencies();
        } catch {
            if (
                sequence !== state.dependencySeq ||
                sessionSeq !== state.sessionSeq ||
                JSON.stringify(buildRequest()) !== contextSnapshot
            ) {
                return;
            }
            state.dependencies = [];
            renderDependencies();
            renderGatewayDependencies();
        }
    }

    function collectOptions() {
        const options = {};
        document.querySelectorAll("[data-setting]").forEach((input) => {
            const name = input.dataset.setting;
            const initial = input.dataset.initial;
            if (input.dataset.secretCleared === "true") {
                options[name] = null;
                return;
            }
            const current = input.type === "checkbox" ? String(input.checked) : String(input.value);
            if (current === initial) return;
            if (input.value === "" && initial === "***") return;
            if (input.type === "checkbox") {
                options[name] = input.checked;
            } else if (input.tagName === "SELECT") {
                if (input.value === "") {
                    options[name] = null;
                } else if ((input.dataset.settingType || "").toLowerCase().includes("int")) {
                    options[name] = Number(input.value);
                } else {
                    options[name] = input.value;
                }
            } else if (input.type === "number") {
                if (input.value !== "") options[name] = Number(input.value);
            } else if (input.dataset.settingType && input.dataset.settingType.toLowerCase().includes("list")) {
                try {
                    options[name] = JSON.parse(input.value);
                } catch {
                    options[name] = input.value;
                }
            } else if (input.value !== "") {
                options[name] = input.value;
            } else if (input.dataset.settingNullable === "true") {
                options[name] = null;
            } else if (initial === "***") {
                options[name] = input.value;
            }
        });
        return options;
    }

    function buildRequest() {
        const options = collectOptions();
        if (!options.siteid) {
            const cardSite = document.querySelector(
                '.gateway-card [data-field="siteid"]'
            );
            if (cardSite && cardSite.value.trim()) {
                options.siteid = cardSite.value.trim();
            }
        }
        return {
            gateways: collectGateways(),
            options: options,
            expected_revision: state.status
            ? state.status.config_file_revision || null
            : null,
        };
    }

    function maskedRequest(request) {
        const copy = JSON.parse(JSON.stringify(request));
        (copy.gateways || []).forEach((gateway) => {
            delete gateway.original_id;
            ["gw_pwd", "password"].forEach((key) => {
                if (gateway[key]) gateway[key] = "***";
            });
        });
        if (copy.options) {
            ["control_secret", "mqtt_password"].forEach((key) => {
                if (copy.options[key]) copy.options[key] = "***";
            });
            if (!Object.keys(copy.options).length) delete copy.options;
        }
        delete copy.expected_revision;
        return copy;
    }

    function readOnlySaveNote() {
        const status = state.status;
        if (!status || status.can_write !== false) return "";
        const scope =
            " Read-only applies to the configuration file only; " +
            "token-gated gateway write actions remain separate.";
        if (
            status.config_source === "pw_gateways" ||
            status.config_source === "legacy_env"
        ) {
            return (
                " This configuration is managed by environment variables or " +
                "PW_GATEWAYS. Use Environment configuration migration to write " +
                "the current values to YAML, then remove those variables and " +
                "restart. Saving the active configuration is disabled until then." +
                scope
            );
        }
        if (status.config_writable === false) {
            return (
                " The configuration file is not writable by the server, so " +
                "saving is disabled." +
                scope
            );
        }
        return (
            " The running configuration is read-only, so saving is disabled." +
            scope
        );
    }

    function renderReadOnlyWarning() {
        const panel = $("config-readonly-panel");
        const warning = $("config-readonly-warning");
        const actions = $("config-readonly-actions");
        if (!panel || !warning || !actions) return;
        const note = readOnlySaveNote().trim();
        warning.textContent = note;
        const activePanel = document.querySelector(".wizard-step.active");
        const heading = activePanel
            ? activePanel.querySelector(".section-heading")
            : null;
        if (!note || state.step === 1 || !heading) {
            panel.hidden = true;
            actions.hidden = true;
            return;
        }
        const writeButton = $("write-yaml-config");
        const migrationButton = $("open-migration");
        if (writeButton) {
            writeButton.hidden = !(state.status && state.status.can_write_yaml);
            writeButton.title =
                "Write the current form values to YAML; gateway/settings environment variables still take precedence until restart";
        }
        if (migrationButton) {
            migrationButton.hidden = !(
                state.status && state.status.env_migration_available
            );
        }
        actions.hidden =
            (!writeButton || writeButton.hidden) &&
            (!migrationButton || migrationButton.hidden);
        heading.insertAdjacentElement("afterend", panel);
        panel.hidden = false;
    }

    function openMigration() {
        if (blockConfigActionNavigation()) return;
        if (!state.status) return;
        setStep(1);
        const migration = $("migration-section");
        if (migration && !migration.hidden) {
            migration.scrollIntoView({ block: "center", behavior: motionBehavior() });
        }
    }

    function writeYamlDialog(source) {
        const path =
            (state.status && state.status.write_yaml_path) ||
            state.envTarget ||
            "the YAML file";
        return {
            title: `Write ${source} to YAML?`,
            body:
                `Write the current ${source} to ${path}?\n\n` +
                "Gateway passwords and control secrets are written to the YAML file.\n" +
                "Gateway/settings environment variables still take precedence until " +
                "you remove them and restart; server host, port and CORS from this " +
                "file apply on restart. The running configuration does not change yet.",
        };
    }

    async function writeYamlConfig(replaceMalformed = false) {
        replaceMalformed = replaceMalformed === true;
        if (!state.status || !state.status.can_write_yaml) return;
        const action = beginConfigAction();
        if (!action) return;
        const button = $("write-yaml-config");
        try {
            if (!replaceMalformed) {
                const dialog = writeYamlDialog("form values");
                const confirmed = await confirmAction(dialog.title, dialog.body, {
                    mode: "caution",
                    okLabel: "Write to YAML",
                });
                if (!confirmed || !configActionCurrent(action)) return;
            }
            if (button) {
                button.disabled = true;
                button.textContent = "Writing…";
            }
            const formSnapshotBeforeWrite = formSnapshot();
            try {
                const result = await api("/write-yaml", {
                    method: "POST",
                    body: JSON.stringify(
                        Object.assign({}, buildRequest(), {
                            replace_malformed: replaceMalformed,
                        })
                    ),
                });
                if (!configActionCurrent(action)) return;
                const changedDuringWrite =
                    formSnapshot() !== formSnapshotBeforeWrite;
                if (changedDuringWrite && state.step === 4) {
                    updateReviewJson();
                }
                const writtenMessage =
                    "Configuration written to " +
                    result.config_path +
                    ". Remove gateway/settings environment variables and restart " +
                    "to activate the file." +
                    (result.backup_path
                        ? " Backup: " + result.backup_path
                        : "");
                message(
                    changedDuringWrite
                        ? writtenMessage +
                              " The form changed during the write; validate and save again to write the current form values."
                        : writtenMessage,
                    changedDuringWrite ? "warning" : "success"
                );
                if (state.status) {
                    state.status.write_yaml_path = result.config_path;
                    state.status.config_file_revision = result.revision;
                }
                resetMigrationView();
            } catch (err) {
                if (!configActionCurrent(action)) return;
                if (
                    !replaceMalformed &&
                    /existing configuration cannot be merged/i.test(err.message)
                ) {
                    const confirmed = await confirmAction(
                        "Replace unreadable configuration?",
                        "The existing YAML file could not be parsed. Writing will replace it and keep a backup. Continue?",
                        { mode: "caution", okLabel: "Replace and write" }
                    );
                    if (!configActionCurrent(action)) return;
                    if (confirmed) {
                        if (button) {
                            button.disabled = false;
                            button.textContent = "Write to YAML";
                        }
                        endConfigAction(action);
                        return await writeYamlConfig(true);
                    }
                }
                message(err.message, "error");
            } finally {
                if (button && configActionCurrent(action)) {
                    button.disabled = false;
                    button.textContent = "Write to YAML";
                }
            }
        } finally {
            endConfigAction(action);
        }
    }

    function renderReview() {
        if (state.configActionBusy) return;
        state.validationSeq += 1;
        updateReviewJson();
        const summary = $("validation-summary");
        summary.className = "notice";
        summary.replaceChildren();
        const lead = document.createElement("div");
        lead.textContent = "Review the configuration, then validate.";
        summary.appendChild(lead);
        $("save-config").disabled = true;
        state.validated = false;
        setStep(4);
    }

    function validationFieldLabel(field) {
        if (!field) return "";
        if (field.startsWith("options.")) {
            return settingLabel(field.slice("options.".length));
        }
        const labels = {
            host: "Host",
            timezone: "Time zone",
            gw_pwd: "Gateway WiFi password",
            password: "Customer password",
            rsa_key_path: "RSA key path",
            authpath: "Auth path",
            email: "Tesla account email",
            id: "Gateway ID",
            gateway: "Gateway",
            gateways: "Gateways",
        };
        return labels[field] || field;
    }

    function validationMessage(item) {
        const label = validationFieldLabel(item.field);
        const text = String(item.message || "");
        if (!label) return text;
        if (item.field.startsWith("options.")) {
            return text.toLowerCase().includes(label.toLowerCase())
                ? text
                : label + ": " + text;
        }
        // Gateway validation messages already name their field ("Host is
        // required."). Only prefix the lowercase, field-relative ones.
        return /^[a-z]/.test(text) ? label + ": " + text : text;
    }

    async function validateConfig() {
        const action = beginConfigAction();
        if (!action) return;
        const validationSeq = ++state.validationSeq;
        const summary = $("validation-summary");
        const validateButton = $("validate-config");
        if (validateButton) validateButton.disabled = true;
        summary.className = "notice";
        summary.textContent = "Validating…";
        const stale = () => {
            if (!configActionCurrent(action)) return true;
            if (validationSeq !== state.validationSeq) {
                setValidationWarning(
                    "The configuration changed during validation. Validate again."
                );
                const saveButton = $("save-config");
                if (saveButton) saveButton.disabled = true;
                state.validated = false;
                return true;
            }
            return false;
        };
        try {
            const result = await api("/validate", {
                method: "POST",
                body: JSON.stringify(buildRequest()),
            });
            if (stale()) {
                return;
            }
            if (result.valid) {
                const canWrite = Boolean(state.status && state.status.can_write);
                summary.className = canWrite ? "notice success" : "notice warning";
                summary.replaceChildren();
                const lead = document.createElement("div");
                lead.textContent = "Configuration is valid.";
                summary.appendChild(lead);
                (result.warnings || []).forEach((item) => {
                    const line = document.createElement("div");
                    line.textContent = item.message;
                    summary.appendChild(line);
                });
                $("save-config").disabled = !canWrite;
                state.validated = true;
            } else {
                summary.className = "notice error";
                summary.replaceChildren();
                result.errors.forEach((item) => {
                    const line = document.createElement("div");
                    line.textContent = validationMessage(item);
                    summary.appendChild(line);
                });
                $("save-config").disabled = true;
                state.validated = false;
                summary.scrollIntoView({ block: "center", behavior: motionBehavior() });
            }
        } catch (err) {
            if (stale()) {
                return;
            }
            summary.className = "notice error";
            summary.replaceChildren();
            String(err.message || "")
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean)
                .forEach((line) => {
                    const item = document.createElement("div");
                    item.textContent = line;
                    summary.appendChild(item);
                });
            $("save-config").disabled = true;
            state.validated = false;
            summary.scrollIntoView({ block: "center", behavior: motionBehavior() });
        } finally {
            if (endConfigAction(action) && validateButton) {
                validateButton.disabled = false;
            }
        }
    }

    async function saveConfig(replaceMalformed = false) {
        // The click listener passes its event object; only an explicit
        // boolean true may enable replacing a malformed configuration.
        replaceMalformed = replaceMalformed === true;
        if (!state.validated || state.configActionBusy) return;
        const action = beginConfigAction();
        if (!action) return;
        const validateButton = $("validate-config");
        if (validateButton) validateButton.disabled = true;
        try {
            if (state.status && state.status.restart_required && !replaceMalformed) {
                const overwrite = await confirmAction(
                    "Overwrite changed configuration?",
                    "The configuration file changed since the server started. Overwrite it with this form?",
                    { mode: "caution", okLabel: "Overwrite" }
                );
                if (!overwrite || !configActionCurrent(action)) return;
            }
            let replace = replaceMalformed;
            if (state.status && state.status.config_error && !replace) {
                const confirmed = await confirmAction(
                    "Replace unreadable configuration?",
                    "The existing configuration file could not be parsed. Saving will replace it and write a backup. Continue?",
                    { mode: "caution", okLabel: "Replace and save" }
                );
                if (!confirmed || !configActionCurrent(action)) return;
                replace = true;
            }
            const resultBox = $("save-result");
            const saveButton = $("save-config");
            saveButton.disabled = true;
            saveButton.textContent = "Saving…";
            resultBox.className = "notice";
            resultBox.textContent = "Saving…";
            const savedFormSnapshot = formSnapshot();
            state.saved = false;
            state.savedSnapshot = null;
            try {
                const payload = buildRequest();
                const payloadCards = Array.from(
                    document.querySelectorAll(".gateway-card")
                );
                const result = await api("/configure", {
                    method: "POST",
                    body: JSON.stringify(
                        Object.assign({}, payload, { replace_malformed: replace })
                    ),
                });
                if (!configActionCurrent(action)) return;
                const saved = result.saved === true;
                const changedDuringSave = formSnapshot() !== savedFormSnapshot;
                const warnings = (result.warnings || []).join(" ");
                state.saved = false;
                state.savedSnapshot = null;
                if (!saved) {
                    const summary = $("validation-summary");
                    summary.className = "notice error";
                    summary.textContent =
                        "The configuration was not saved." +
                        (warnings ? " " + warnings : "");
                    saveButton.disabled = false;
                    saveButton.textContent = "Save configuration";
                    $("save-status").textContent = "Not saved";
                    $("save-status").className = "status-pill";
                    summary.scrollIntoView({ block: "center", behavior: motionBehavior() });
                    return;
                }
                if (state.status) {
                    const source =
                        state.status.config_source === "pw_config"
                            ? "pw_config"
                            : "default_file";
                    state.status.config_path = result.config_path;
                    state.status.config_file_revision = result.revision;
                    state.status.restart_required = true;
                    state.status.state = "restart_required";
                    state.status.config_source = source;
                    state.status.settings_source = source;
                    state.status.config_writable = true;
                    state.status.can_write = true;
                    state.status.config_error = null;
                    state.status.config_partial = false;
                    state.status.env_migration_available = false;
                    state.status.gateway_count = payload.gateways.length;
                    state.status.settings_keys = Array.from(
                        new Set([
                            ...(state.status.settings_keys || []),
                            ...Object.keys(payload.options || {}),
                        ])
                    ).sort();
                    const settings = Object.assign({}, state.status.settings);
                    Object.keys(payload.options || {}).forEach((key) => {
                        const value = payload.options[key];
                        settings[key] =
                            ["control_secret", "mqtt_password"].includes(key) && value
                                ? "***"
                                : value;
                    });
                    state.status.settings = settings;
                }
                renderStatus();
                if (changedDuringSave) {
                    rememberSavedGatewayIds(payload.gateways, payloadCards);
                    updateReviewJson();
                    state.validated = false;
                    saveButton.disabled = true;
                    saveButton.textContent = "Save configuration";
                    const summary = $("validation-summary");
                    summary.className = "notice warning";
                    summary.textContent =
                        "Configuration saved, but the form changed during the save. " +
                        "Validate and save again.";
                    $("save-status").textContent = "Not saved";
                    $("save-status").className = "status-pill";
                    summary.scrollIntoView({ block: "center", behavior: motionBehavior() });
                    resultBox.className = "notice warning";
                    resultBox.textContent = summary.textContent;
                    return;
                }
                markSavedValues(payload.gateways);
                state.saved = true;
                state.savedSnapshot = savedFormSnapshot;
                $("save-status").textContent = "Saved";
                $("save-status").className = "status-pill ok";
                resultBox.className = warnings ? "notice warning" : "notice success";
                resultBox.textContent =
                    "Configuration saved to " +
                    result.config_path +
                    (result.backup_path ? " (backup: " + result.backup_path + ")" : "") +
                    "." +
                    (warnings ? " " + warnings : "");
                saveButton.textContent = "Save configuration";
                setStep(5);
            } catch (err) {
                if (!configActionCurrent(action)) return;
                if (!replace && /existing configuration cannot be merged/i.test(err.message)) {
                    const confirmed = await confirmAction(
                        "Replace unreadable configuration?",
                        "The existing configuration file could not be parsed after it changed on disk. Saving will replace it and write a backup. Continue?",
                        { mode: "caution", okLabel: "Replace and save" }
                    );
                    if (!configActionCurrent(action)) return;
                    if (confirmed) {
                        saveButton.disabled = false;
                        saveButton.textContent = "Save configuration";
                        if (endConfigAction(action) && validateButton) {
                            validateButton.disabled = false;
                        }
                        return await saveConfig(true);
                    }
                }
                const summary = $("validation-summary");
                summary.className = "notice error";
                summary.textContent = err.message;
                saveButton.disabled = false;
                saveButton.textContent = "Save configuration";
                $("save-status").textContent = "Not saved";
                $("save-status").className = "status-pill";
                summary.scrollIntoView({ block: "center", behavior: motionBehavior() });
            }
        } finally {
            if (endConfigAction(action) && validateButton) {
                validateButton.disabled = false;
            }
        }
    }

    async function connectWithToken(event) {
        event.preventDefault();
        const input = $("setup-token");
        const token = input.value.trim();
        if (!token) return;
        clearStatusRefresh();
        closeActiveDialog();
        const sessionSeq = ++state.sessionSeq;
        state.statusSeq += 1;
        state.validationSeq += 1;
        state.configActionBusy = false;
        state.configActionSeq += 1;
        state.dependencySeq += 1;
        state.dependencies = [];
        if (state.dependencyTimer && typeof window.clearTimeout === "function") {
            window.clearTimeout(state.dependencyTimer);
        }
        state.dependencyTimer = null;
        resetMigrationView();
        resetScanView();
        resetConfigActionControls();
        state.token = token;
        storeSetupToken(token);
        message("");
        try {
            const [status, schema] = await Promise.all([api("/status"), api("/schema")]);
            if (state.sessionSeq !== sessionSeq) return;
            state.status = status;
            state.schema = schema;
            populateTimezones();
            renderStatus();
            renderGateways();
            renderSettings();
            scheduleStatusRefresh();
            message("Setup API connected.", "success");
        } catch (err) {
            if (state.sessionSeq !== sessionSeq) return;
            const unauthorized = err.status === 401;
            if (unauthorized) clearStoredSetupToken();
            resetSetupSession();
            if (unauthorized) {
                input.value = "";
                input.focus();
            }
            message(err.message, "error");
        }
    }

    async function previewEnv() {
        const action = beginConfigAction();
        if (!action) return;
        const box = $("env-preview");
        const status = $("env-import-status");
        const help = $("env-import-help");
        const button = $("preview-env");
        if (button) button.disabled = true;
        try {
            const result = await api("/import-env");
            if (!configActionCurrent(action)) return;
            state.envRevision = result.revision || null;
            state.envTarget = result.target_path || null;
            box.hidden = false;
            box.textContent = result.yaml;
            $("activate-env").hidden = false;
            help.hidden = false;
            const target =
                (state.status && state.status.write_yaml_path) ||
                result.target_path;
            help.textContent =
                `Nothing has been written yet. The button above writes this ` +
                `environment configuration to ${target}. ` +
                `The server must be restarted afterwards.` +
                (result.requires_removal
                    ? " Gateway/settings environment or CLI values still take precedence until you remove them."
                    : " A backup is created when the file already exists.");
            status.textContent = "";
            status.className = "hint migration-status";
        } catch (err) {
            if (!configActionCurrent(action)) return;
            resetMigrationView();
            status.textContent = err.message;
            status.className = "hint migration-status error";
        } finally {
            if (button && configActionCurrent(action)) button.disabled = false;
            endConfigAction(action);
        }
    }

    async function activateEnv(replaceMalformed = false) {
        // The click listener passes its event object; only an explicit
        // boolean true may skip the write confirmation.
        replaceMalformed = replaceMalformed === true;
        const status = $("env-import-status");
        const help = $("env-import-help");
        if (!state.envTarget) return;
        const action = beginConfigAction();
        if (!action) return;
        try {
            if (!replaceMalformed) {
                const dialog = writeYamlDialog("environment configuration");
                const confirmed = await confirmAction(dialog.title, dialog.body, {
                    mode: "caution",
                    okLabel: "Write to YAML",
                });
                if (!configActionCurrent(action)) return;
                if (!confirmed) {
                    status.textContent = "Migration cancelled.";
                    status.className = "hint migration-status";
                    return;
                }
            }
            status.textContent = "Writing configuration…";
            status.className = "hint migration-status";
            try {
                const result = await api("/import-env", {
                    method: "POST",
                    body: JSON.stringify({
                        expected_revision: state.envRevision || null,
                        replace_malformed: replaceMalformed,
                    }),
                });
                if (!configActionCurrent(action)) return;
                $("activate-env").hidden = true;
                help.hidden = true;
                help.textContent = "";
                if (state.status) {
                    const wasUnconfigured = state.status.config_source === "none";
                    state.status.config_path = result.config_path;
                    state.status.config_file_revision = result.revision;
                    state.status.restart_required = true;
                    state.status.state = "restart_required";
                    state.status.config_error = null;
                    state.status.config_partial = false;
                    if (wasUnconfigured) {
                        state.status.config_source = "default_file";
                        state.status.settings_source = "default_file";
                        state.status.config_writable = true;
                        state.status.can_write = true;
                        state.status.env_migration_available = false;
                    }
                }
                markDirty();
                resetMigrationView();
                renderStatus();
                status.textContent = result.notes.join(" ");
                status.className =
                    "hint migration-status " +
                    (result.requires_removal ? "warning" : "success");
            } catch (err) {
                if (!configActionCurrent(action)) return;
                if (
                    !replaceMalformed &&
                    /existing configuration cannot be merged/i.test(err.message)
                ) {
                    const confirmed = await confirmAction(
                        "Replace unreadable configuration?",
                        "The existing configuration file could not be parsed after it changed on disk. Writing the migration will replace it and keep a backup. Continue?",
                        { mode: "caution", okLabel: "Replace and write" }
                    );
                    if (!configActionCurrent(action)) return;
                    if (confirmed) {
                        endConfigAction(action);
                        return await activateEnv(true);
                    }
                }
                if (
                    /configuration changed|no environment-managed configuration/i.test(
                        err.message
                    )
                ) {
                    resetMigrationView();
                }
                status.textContent = err.message;
                status.className = "hint migration-status error";
            }
        } finally {
            endConfigAction(action);
        }
    }

    async function deleteConfig() {
        if (!state.status || !state.status.config_path) return;
        const action = beginConfigAction();
        if (!action) return;
        const target = state.status.config_path;
        const deleteButton = $("delete-config");
        if (deleteButton) deleteButton.disabled = true;
        try {
            const confirmed = await confirmAction(
                "Delete configuration file?",
                `Delete ${target}? A backup will be written to ${target}.bak. ` +
                    "Restart the server/container afterward.",
                { mode: "danger", okLabel: "Delete" }
            );
            if (!confirmed || !configActionCurrent(action)) return;
            try {
                const result = await api("/delete-config", {
                    method: "POST",
                    body: JSON.stringify({
                        expected_revision: state.status.config_file_revision || null,
                    }),
                });
                if (!configActionCurrent(action)) return;
                state.status.restart_required = true;
                state.status.state = "restart_required";
                state.status.config_source = "none";
                state.status.settings_source = "none";
                state.status.config_file_revision = null;
                state.status.config_error = null;
                resetMigrationView();
                markDirty();
                renderStatus();
                message(
                    result.message +
                        (result.backup_path ? " Backup: " + result.backup_path : ""),
                    "success"
                );
            } catch (err) {
                if (!configActionCurrent(action)) return;
                message(err.message, "error");
            }
        } finally {
            if (deleteButton && configActionCurrent(action)) {
                deleteButton.disabled = false;
            }
            endConfigAction(action);
        }
    }

    function clearStatusRefresh() {
        state.statusRefreshSeq += 1;
        if (state.statusRefreshTimer !== null) {
            clearTimeout(state.statusRefreshTimer);
            state.statusRefreshTimer = null;
        }
    }

    function scheduleStatusRefresh() {
        clearStatusRefresh();
        if (!state.token || !state.status || state.status.state !== "unreachable") {
            return;
        }
        // The first status request can arrive before the gateway manager's lazy
        // connection reports online. Poll briefly instead of leaving a stale
        // "Gateway unreachable" badge until the user clicks Refresh.
        const deadline = Date.now() + 15000;
        const generation = state.statusRefreshSeq;
        const tick = async () => {
            if (generation !== state.statusRefreshSeq) return;
            state.statusRefreshTimer = null;
            if (
                !state.token ||
                !state.status ||
                state.status.state !== "unreachable"
            ) {
                return;
            }
            await refreshStatus({ silent: true });
            if (generation !== state.statusRefreshSeq) return;
            if (
                state.token &&
                state.status &&
                state.status.state === "unreachable" &&
                Date.now() < deadline
            ) {
                state.statusRefreshTimer = setTimeout(tick, 2000);
            }
        };
        state.statusRefreshTimer = setTimeout(tick, 2000);
    }

    async function refreshStatus(options = {}) {
        const silent = options && options.silent === true;
        if (state.configActionBusy) {
            if (!silent) {
                message(
                    "A configuration action is still running. Wait for it to finish.",
                    "warning"
                );
            }
            return false;
        }
        const sessionSeq = state.sessionSeq;
        const actionSeq = state.configActionSeq;
        const statusSeq = ++state.statusSeq;
        const stale = () =>
            sessionSeq !== state.sessionSeq ||
            !state.token ||
            statusSeq !== state.statusSeq ||
            actionSeq !== state.configActionSeq ||
            state.configActionBusy;
        try {
            const status = await api("/status");
            if (stale()) return false;
            const hadMigrationPreview =
                state.envRevision !== null || state.envTarget !== null;
            const previousRevision = state.status
                ? state.status.config_file_revision || null
                : null;
            state.status = status;
            if (
                hadMigrationPreview &&
                (status.config_file_revision || null) !== previousRevision
            ) {
                resetMigrationView();
            }
            renderStatus();
            if (!state.gatewaysRendered) {
                renderGateways();
            }
            if (!state.settingsRendered) {
                renderSettings();
            }
            if (!silent) {
                message("Status refreshed.", "success");
            }
            return true;
        } catch (err) {
            if (stale()) return false;
            if (!silent) {
                message(err.message, "error");
            }
            return false;
        }
    }

    function populateTimezones() {
        const list = $("timezone-options");
        const zones = (state.schema && state.schema.timezones) || [];
        if (!list) return;
        list.innerHTML = "";
        const fragment = document.createDocumentFragment();
        zones.forEach((zone) => {
            const option = document.createElement("option");
            option.value = zone;
            fragment.appendChild(option);
        });
        list.appendChild(fragment);
    }

    function renderScanResults(result) {
        const container = $("scan-results");
        const status = $("scan-status");
        container.innerHTML = "";
        status.className = "hint";
        status.textContent = result.message || "";
        (result.gateways || []).forEach((gateway) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn btn-small btn-secondary";
            button.textContent = gateway.ip +
                (gateway.din ? " — " + gateway.din : "") +
                (gateway.firmware ? " — " + gateway.firmware : "");
            button.addEventListener("click", () => {
                const cards = Array.from(document.querySelectorAll(".gateway-card"));
                let card = cards.find(
                    (item) => !item.querySelector('[data-field="host"]').value.trim()
                );
                if (!card) {
                    addGateway({ mode: "tedapi", host: gateway.ip });
                    const updated = document.querySelectorAll(".gateway-card");
                    card = updated[updated.length - 1];
                } else {
                    card.querySelector('[data-field="host"]').value = gateway.ip;
                    recordProgrammaticFieldChange(card);
                }
                if (card) {
                    card.scrollIntoView({ block: "center", behavior: motionBehavior() });
                }
                status.textContent = "Host set to " + gateway.ip + ". Select a mode and test the connection.";
            });
            container.appendChild(button);
        });
    }

    async function scanNetwork() {
        const button = $("scan-gateways");
        const status = $("scan-status");
        const cidr = $("scan-cidr").value.trim();
        const sessionSeq = state.sessionSeq;
        const seq = (state.scanSeq = (state.scanSeq || 0) + 1);
        setV1rButtonBusy(button, true, "Scanning…");
        status.className = "hint";
        status.textContent = "Scanning the private network…";
        $("scan-results").innerHTML = "";
        try {
            const result = await api("/scan", {
     timeoutMs: NETWORK_REQUEST_TIMEOUT_MS,
                method: "POST",
                body: JSON.stringify({ cidr: cidr || null }),
            });
            if (seq !== state.scanSeq || sessionSeq !== state.sessionSeq) {
                return;
            }
            if ($("scan-cidr").value.trim() !== cidr) {
                status.className = "hint warning";
                status.textContent =
                    "Network scan range changed while scanning. Run Scan network again.";
                return;
            }
            renderScanResults(result);
        } catch (err) {
            if (seq !== state.scanSeq || sessionSeq !== state.sessionSeq) {
                return;
            }
            if ($("scan-cidr").value.trim() !== cidr) {
                status.className = "hint warning";
                status.textContent =
                    "Network scan range changed while scanning. Run Scan network again.";
                return;
            }
            status.className = "hint error";
            status.textContent = err.message;
        } finally {
            if (seq === state.scanSeq) {
                setV1rButtonBusy(button, false);
            }
        }
    }

    function renderGateways() {
        if (state.schema && !$("timezone-options").childElementCount) {
            populateTimezones();
        }
        loadGateways();
        state.gatewaysRendered = true;
        scheduleDependencyRefresh();
        $("continue-to-settings").disabled = false;
    }

    function bind() {
        $("token-form").addEventListener("submit", connectWithToken);
        $("preview-env").addEventListener("click", previewEnv);
        $("activate-env").addEventListener("click", () => activateEnv());
        $("write-yaml-config").addEventListener("click", () => writeYamlConfig());
        $("open-migration").addEventListener("click", openMigration);
        $("refresh-status").addEventListener("click", () => refreshStatus());
        $("delete-config").addEventListener("click", deleteConfig);
        $("add-gateway").addEventListener("click", () => addGateway({}));
        $("scan-output-toggle").addEventListener("click", () => {
            const section = $("scan-output");
            const toggle = $("scan-output-toggle");
            const collapsed = section.classList.toggle("collapsed");
            toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
        });
        $("scan-gateways").addEventListener("click", scanNetwork);
        $("continue-to-gateways").addEventListener("click", () => {
            if (blockConfigActionNavigation()) return;
            if (!state.status) return;
            if (!state.gatewaysRendered) {
                renderGateways();
            }
            setStep(2);
        });
        $("continue-to-settings").addEventListener("click", () => {
            if (blockConfigActionNavigation()) return;
            if (!state.schema) return;
            if (!state.settingsRendered) {
                renderSettings();
            }
            setStep(3);
        });
        const settingsRoot = $("settings-groups");
        if (settingsRoot) {
            const syncSetting = (event) => {
                if (event.target && event.target.dataset.setting === "siteid") {
                    propagateSiteId(event.target.value, event.target);
                }
            };
            settingsRoot.addEventListener("input", (event) => {
                markDirty();
                syncSetting(event);
                scheduleDependencyRefresh();
            });
            settingsRoot.addEventListener("change", (event) => {
                markDirty();
                syncSetting(event);
                scheduleDependencyRefresh();
            });
        }
        const gatewayList = $("gateway-list");
        if (gatewayList) {
            const handleGatewayFieldEdit = (event) => {
                const target = event && event.target;
                if (
                    !target ||
                    typeof target.closest !== "function" ||
                    !target.closest("[data-field]")
                ) {
                    return;
                }
                markDirty();
                scheduleDependencyRefresh();
            };
            gatewayList.addEventListener("input", handleGatewayFieldEdit);
            gatewayList.addEventListener("change", handleGatewayFieldEdit);
        }
        $("continue-to-review").addEventListener("click", () => {
            if (blockConfigActionNavigation()) return;
            renderReview();
        });
        $("validate-config").addEventListener("click", validateConfig);
        $("save-config").addEventListener("click", () => saveConfig());
        document.querySelectorAll("[data-back]").forEach((button) => {
            button.addEventListener("click", () =>
                openStep(Number(button.dataset.back))
            );
        });
        document.querySelectorAll("#stepper li").forEach((item) => {
            const open = () => openStep(Number(item.dataset.step));
            item.addEventListener("click", open);
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        bind();
        enhanceSecretInputs(document);
        enhanceFieldHints(document);
        initSetupTokenStorage();
        setStep(1);
    });
    function updateAuthFileSelection(card, fileSelector, nameSelector, uploadSelector) {
        const fileInput = card.querySelector(fileSelector);
        const file = fileInput.files && fileInput.files[0];
        const name = card.querySelector(nameSelector);
        if (name) name.textContent = file ? file.name : "No file selected";
        const upload = card.querySelector(uploadSelector);
        if (upload) upload.disabled = !file || cardActionBusy(card);
    }

    async function importCloudTokens(card) {
        const email = card.querySelector('[data-field="email"]').value.trim();
        const authpath = card.querySelector('[data-field="authpath"]').value.trim();
        const siteid = card.querySelector('[data-field="siteid"]').value.trim();
        const refresh = card.querySelector(".cloud-refresh-token");
        const access = card.querySelector(".cloud-access-token");
        const status = card.querySelector(".cloud-token-status");
        const button = card.querySelector(".cloud-token-import");
        const showStatus = (text, kind) => {
            status.className = "v1r-auth-status cloud-token-status" + (kind ? " " + kind : "");
            status.textContent = text || "";
        };
        if (!email) {
            showStatus("Set the Tesla email in the gateway form first.", "error");
            return;
        }
        if (!refresh.value.trim()) {
            showStatus("Paste the Refresh Token first.", "error");
            return;
        }
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            ".cloud-refresh-token",
            ".cloud-access-token",
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            showStatus(
                "Tesla login settings or tokens changed while saving the pasted tokens. Paste the tokens again.",
                "warning"
            );
            setCloudPhase(card, "Action required", "error");
            return true;
        };
        setV1rButtonBusy(button, true, "Saving.");
        showStatus("Saving the pasted tokens.", "");
        try {
            const result = await api("/auth/tokens", {
                method: "POST",
                body: JSON.stringify({
                    email: email,
                    authpath: authpath || null,
                    siteid: siteid || null,
                    refresh_token: refresh.value.trim(),
                    access_token: access.value.trim() || null,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            refresh.value = "";
            access.value = "";
            let changed = false;
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (result.email && syncGatewayEmail(card, result.email)) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
            clearCloudLoginUi(card);
            setCloudPhase(card, "Tokens saved", "ok");
            showStatus(result.message, "success");
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            showStatus(err.message, "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
        }
    }

    async function uploadAuthFile(card, mode) {
        const isFleet = mode === "fleetapi";
        const fileInput = card.querySelector(isFleet ? ".fleet-auth-file" : ".cloud-auth-file");
        const file = fileInput.files && fileInput.files[0];
        const button = card.querySelector(isFleet ? ".fleet-auth-upload" : ".cloud-auth-upload");
        const status = isFleet
            ? card.querySelector(".fleet-auth-status")
            : card.querySelector(".cloud-import-status");
        const showStatus = (text, kind) => {
            status.className = "v1r-auth-status " + (isFleet ? "fleet-auth-status" : "cloud-import-status") + (kind ? " " + kind : "");
            status.textContent = text || "";
        };
        if (!file) {
            showStatus("Choose an auth file first.", "error");
            return;
        }
        if (file.size > 256 * 1024) {
            showStatus("The selected auth file is too large.", "error");
            return;
        }
        const fileSelector = isFleet ? ".fleet-auth-file" : ".cloud-auth-file";
        const action = beginAuthAction(card, [
            '[data-field="email"]',
            '[data-field="authpath"]',
            '[data-field="siteid"]',
            fileSelector,
        ]);
        const contextChanged = () => {
            if (authActionResult(card, action) !== "changed") return false;
            showStatus(
                "Connection settings or the selected file changed while importing the auth file. Run Import auth file again.",
                "warning"
            );
            if (isFleet) {
                setFleetPhase(card, "Action required", "error");
            } else {
                setCloudPhase(card, "Action required", "error");
            }
            return true;
        };
        setV1rButtonBusy(button, true, "Importing…");
        showStatus("Importing the auth file…", "");
        try {
            const authpath = card.querySelector('[data-field="authpath"]').value.trim();
            const siteid = card.querySelector('[data-field="siteid"]').value.trim();
            const content = await file.text();
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            const result = await api("/auth/file", {
                method: "POST",
                body: JSON.stringify({
                    mode: mode,
                    authpath: authpath || null,
                    siteid: siteid || null,
                    content: content,
                }),
            });
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            fileInput.value = "";
            updateAuthFileSelection(
                card,
                isFleet ? ".fleet-auth-file" : ".cloud-auth-file",
                isFleet ? "[data-fleet-file-name]" : "[data-cloud-file-name]",
                isFleet ? ".fleet-auth-upload" : ".cloud-auth-upload"
            );
            let changed = false;
            if (result.siteid && syncSiteIdFields(result.siteid, card)) {
                changed = true;
            }
            if (result.email && syncGatewayEmail(card, result.email)) {
                changed = true;
            }
            if (changed) recordProgrammaticFieldChange(card);
            showStatus(result.message, "success");
            if (isFleet) {
                clearFleetLoginUi(card);
                setFleetPhase(card, "Config imported", "ok");
            } else {
                clearCloudLoginUi(card);
                setCloudPhase(card, "Config imported", "ok");
            }
        } catch (err) {
            if (authActionResult(card, action) === "stale") return;
            if (contextChanged()) return;
            showStatus(err.message, "error");
        } finally {
            setV1rButtonBusy(button, false);
            endAuthAction(card, action);
            updateAuthFileSelection(
                card,
                fileSelector,
                isFleet ? "[data-fleet-file-name]" : "[data-cloud-file-name]",
                isFleet ? ".fleet-auth-upload" : ".cloud-auth-upload"
            );
        }
    }
})();
