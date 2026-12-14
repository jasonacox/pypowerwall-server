"""Static and syntax checks for the setup wizard UI."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest


def test_setup_page_uses_shared_assets_and_placeholders():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    assert "{PROXY_BASE_SCRIPT}" in html
    assert "{PROXY_BASE}" in html
    assert "{SERVER_VERSION}" in html
    assert "{PYPOWERWALL_VERSION}" in html
    assert "{SETUP_ASSET_VERSION}" in html
    assert "/static/css/setup.css" in html
    assert "/static/js/setup.js" in html
    assert "setup-token" in html
    assert "/api/setup" not in html


def test_setup_page_heading_hierarchy_matches_the_console():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    assert html.count("<h1>") == 1
    assert '<h2 id="setup-title">' in html


def test_setup_header_leaves_version_badge_behavior_to_console_styles():
    """Setup must not hide the version badge; /console wraps the title at 320."""
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert '<span class="version-badge">v{SERVER_VERSION}</span>' in html
    assert "version-badge" not in css


def test_setup_controls_match_console_arial_font():
    """Setup controls follow the Console without changing the Console."""
    root = Path(__file__).resolve().parent.parent
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    for selector in (
        "\n.btn {",
        "\n.control-btn {",
        "\n.dependency-chip {",
        "\ninput,\nselect {",
    ):
        start = css.index(selector) + 1
        block = css[start : css.index("}", start)]
        assert "font-family: Arial, sans-serif;" in block


def test_setup_card_field_and_badge_metrics_match_the_console():
    """The setup page uses the Console's card, field and badge scale."""
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")

    def block(selector):
        start = css.index(selector)
        return css[start : css.index("}", start)]

    assert 'class="setup-form field"' in html
    assert "flex: 1 0 auto;" in block(".container {")
    assert "display: flex;" in block("body {")
    assert (
        "background: linear-gradient(135deg, #0d1117 0%, #161b22 50%, "
        "#1a2332 100%);" in block("body {")
    )
    assert "background-attachment: fixed;" not in block("body {")
    assert "background-size: cover;" not in block("body {")
    assert "background-color: #1a2332;" in block("body {")
    assert "background-repeat: no-repeat;" in block("body {")
    assert "background-size: 100% 3140px;" in block("body {")
    assert "min-height: 23px;" in block(".status-pill {")
    assert "line-height: 1;" in block(".status-pill {")
    assert "min-height: 35px;" in block(".btn {")
    assert "min-height: 35px;" in block(".control-btn {")
    assert "min-height: 36px;" in block(".setup-card > h2,")
    assert "margin-bottom: 0;" in block(".card-heading h2,")
    assert "font-size: 0.75em;" in block(".gateway-index {")
    assert "min-height: 20px;" in block(".settings-group-badge {")
    assert "font-size: 1em;" in block(".settings-group-badge {")
    assert "min-height: 60px;" in block(".settings-group > summary {")
    assert "border-radius: 12px;" in block(".dependency-chip {")
    assert "font-size: 1em;" in block(".dependency-chip {")
    assert "font-size: 1em;" in block(".dialog-hint {")
    assert "font-size: 0.9em;" in block(".status-list dd {")
    assert "font-size: 0.8rem;" in block(".review-json {")
    assert "padding: 12px 14px;" in block(".review-json {")


def test_setup_layout_uses_focused_cards_and_grouped_actions():
    """Single-card steps stay centered and review actions stay together."""
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")

    def block(selector):
        start = css.index(selector)
        return css[start : css.index("}", start)]

    assert "grid-template-columns: minmax(0, 686px);" in block(".panel-grid {")
    assert "justify-content: center;" in block(".panel-grid {")
    assert "align-items: stretch;" in block(".panel-grid {")
    assert "height: 100%;" in block(".setup-card {")
    assert "min-height: 60px;" in block(".section-heading {")
    assert "padding: 0 20px;" in block(".section-heading {")
    assert "grid-template-columns: repeat(2, minmax(0, 1fr));" in block(
        ".panel-grid.has-status {"
    )
    assert 'classList.add("has-status")' in js
    assert "max-width: 820px;" in block('[data-step-panel="5"] > .setup-card {')
    assert "margin: 0 auto;" in block('[data-step-panel="5"] > .setup-card {')
    assert "justify-content: space-between;" in block(
        '[data-step-panel="5"] > .setup-card > .button-row {'
    )
    assert "margin-left: auto;" in block(".review-actions #validate-config {")
    assert (
        ".dependency-requirements {\n        display: grid;\n"
        "        grid-template-columns: 1fr;" in css
    )
    assert (
        ".dependency-chip {\n        width: 100%;\n        min-height: 30px;\n"
        "        padding: 6px 9px;\n        text-align: left;" in css
    )
    assert "font-size: 0.9em;" in block(".setup-card > p {")
    assert "line-height: 1.5;" in block(".setup-card > p {")
    assert "line-height: 1.5;" in block(".setup-security-note {")
    assert "white-space: pre-line;" in block(".notice {")
    assert "white-space: pre-line;" in block(".setup-alert {")
    assert "WARNING — USE AT YOUR OWN RISK" in js
    assert "WARNING — USE AT YOUR OWN RISK. IT COULD VOID YOUR WARRANTY." in js
    assert "function statusPillKind(" in js
    assert 'if (state === "configured") return "ok";' in js
    assert 'state === "env_managed"' in js
    assert 'state === "unreachable"' in js


def test_setup_polish_matches_console_cross_links_footer_and_actions():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    core = (root / "app" / "core" / "setup.py").read_text(encoding="utf-8")
    main = (root / "app" / "main.py").read_text(encoding="utf-8")

    def block(selector):
        start = css.index(selector)
        return css[start : css.index("}", start)]

    assert 'class="nav-cross-link"' not in html
    assert "nav-cross-link" not in css
    assert 'aria-label="Open Console cards (leaves Setup)"' in html
    assert 'aria-label="Open Console in kiosk mode (leaves Setup)"' in html
    assert '<a href="{PROXY_BASE}/console" title="Open Console cards"' in html
    assert (
        '<a href="{PROXY_BASE}/console?kiosk=1" title="Open Console in kiosk mode"'
        in html
    )
    assert 'data-back="4"' in html
    assert "openStep(Number(button.dataset.back))" in js
    assert "Server: v{SERVER_VERSION} | PyPowerwall: v{PYPOWERWALL_VERSION}" in html
    assert '<a href="{PROXY_BASE}/setup" aria-current="page">Setup</a>' in html
    footer = html[html.index('<footer class="setup-footer">') : html.index("</footer>")]
    assert ">Setup</a>" not in footer
    assert ">API Documentation</a>" in footer
    assert ">GitHub</a>" in footer
    assert "text-align: center;" in block(".setup-footer {")
    assert "display: flex;" not in block(".setup-footer {")
    assert '"{PYPOWERWALL_VERSION}"' in main
    assert '"{SETUP_ASSET_VERSION}"' in main
    assert "getattr(pypowerwall" in main
    assert "https://your-domain/" in html
    assert "{DOMAIN}" not in html
    assert "{DOMAIN}" not in core
    assert '["gw_pwd", "password"].includes(' in js
    assert "state.status.restart_required && !replaceMalformed" in js
    assert 'phase.className = "status-pill" + (clients.length ? " ok" : "");' in js
    assert 'phase.textContent = "Loaded";' not in js
    assert "padding: 16px;" in block(".cloud-auth,")
    assert "border-radius: 10px;" in block(".cloud-auth,")
    assert "padding: 16px;" in block(".authorized-clients {")
    assert "border-radius: 10px;" in block(".authorized-clients {")
    assert "border-left: 3px solid rgba(88, 166, 255, 0.65)" not in css
    assert re.search(
        r"@media \(max-width: 600px\) \{.*?\.setup-card \{\s*padding: 16px;",
        css,
        re.S,
    )
    assert re.search(
        r"@media \(max-width: 600px\) \{.*?\.section-heading > div:first-child "
        r"\{\s*min-height: 0;",
        css,
        re.S,
    )
    assert re.search(
        r"@media \(max-width: 900px\) \{.*?\.stepper small \{\s*display: none;",
        css,
        re.S,
    )
    assert re.search(
        r"@media \(max-width: 750px\) \{.*?\.stepper-step-text \{\s*display: none;",
        css,
        re.S,
    )


def test_setup_activate_links_to_console_only():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    assert 'href="{PROXY_BASE}/console">Open Console</a>' in html
    assert "Open History" not in html


def test_setup_javascript_uses_local_token_storage_and_token_header():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "localStorage" in js
    assert "sessionStorage" in js
    assert "SETUP_TOKEN_KEY" in js
    assert "SETUP_REMEMBER_KEY" in js
    assert "pw_setup_token" in js
    assert "pw_setup_remember" in js
    assert "initSetupTokenStorage" in js
    assert "clearStoredSetupToken" in js
    assert "X-PW-Setup-Token" in js
    assert '"/control/' not in js
    assert 'fetch("/control' not in js
    assert "/api/setup" in js


def test_setup_token_remember_control_matches_console_wording():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert 'id="setup-remember"' in html
    assert "Remember my token on this device" in html
    assert ".control-remember" in css
    start = css.index('.control-remember input[type="checkbox"] {')
    block = css[start : css.index("}", start)]
    assert "color-scheme: light;" in block
    assert "accent-color: var(--accent-green);" in block


def test_setup_secret_fields_use_console_show_hide_controls():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert 'data-secret-label="token"' in html
    assert "enhanceSecretInputs" in js
    assert "querySelectorAll('input[type=\"password\"]')" in js
    assert 'button.className = "control-btn control-icon-btn"' in js
    assert "SECRET_EYE_OPEN" in js
    assert "SECRET_EYE_CLOSED" in js
    assert ".control-token-row" in css
    assert ".control-icon-btn" in css


def test_setup_uses_dropdowns_for_documented_enumerations():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    for value in (
        "clear",
        "black",
        "white",
        "grafana",
        "grafana-dark",
        "solar",
        "dakboard",
    ):
        assert value in js
    assert "mqtt_qos" in js
    assert "mqtt_controls" in js
    assert "MQTT_CONTROL_CHOICES = [" in js
    assert "length: 64" not in js
    assert 'value: "47"' in js
    assert 'value: "63"' in js
    assert "Monitoring only" in js
    assert "fleetapi_http" in js
    assert 'value: "1.1"' in js
    assert 'auth_mode: [{ value: "cookie", label: "cookie" }]' in js
    assert "settingDefaultHint" in js
    assert "Server default:" in js
    assert 'typeof current === "boolean" ? current : Boolean(field.default)' in js


def test_setup_field_hints_use_info_dialog():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert 'id="setup-info-dialog"' in html
    assert "data-info-field" in html
    assert "enhanceFieldHints" in js
    assert "openFieldInfo" in js
    assert "INFO_ICON" in js
    assert "button.dataset.infoTitle = labelText" in js
    assert "hint.hidden = true" in js
    assert ".control-label-row" in css
    assert ".confirm-dialog" in css


def test_setup_settings_are_collapsed_and_ordered():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "details.open = false" in js
    assert "const SETTING_GROUP_ORDER" in js
    assert "const SETTING_ORDER" in js
    assert '"Local and WiFi fallback"' in js
    assert '"Cloud and failover"' in js
    assert 'Port <span class="optional">(optional)</span>' in html
    assert 'Site ID <span class="optional">(optional)</span>' in html
    assert 'WiFi host <span class="optional">(optional)</span>' in html
    assert "settingIsOptional" in js
    assert 'optional.textContent = " (optional)"' in js


def test_setup_auth_file_import_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "cloud-auth-file" in html
    assert "fleet-auth-file" in html
    assert "Import auth file" in html
    assert "Import Cloud auth file" in html
    assert "Import FleetAPI config" in html
    assert html.count("Complete Tesla login") == 3
    assert "uploadAuthFile" in js
    assert 'api("/auth/file"' in js


def test_setup_network_scan_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'id="scan-cidr"' in html
    assert 'id="scan-gateways"' in html
    assert 'id="scan-output"' in html
    assert 'id="scan-results"' in html
    assert 'class="scan-field"' in html
    assert '<div class="scan-section collapsed" id="scan-output">' in html
    assert 'id="scan-output-toggle"' in html
    assert 'aria-expanded="false"' in html
    assert "Network scan" in html
    assert "scan-output-toggle" in js
    assert "scanNetwork" in js
    assert 'api("/scan"' in js
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    start = css.index(".scan-toggle {")
    block = css[start : css.index("}", start)]
    assert "min-height: 20px;" in block
    start = css.index(".settings-group > summary {")
    block = css[start : css.index("}", start)]
    assert "min-height: 60px;" in block
    assert "padding: 20px;" in block


def test_setup_timezone_input_uses_server_datalist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'list="timezone-options"' in html
    assert '<datalist id="timezone-options">' in html
    assert "state.schema.timezones" in js
    assert "populateTimezones" in js


def test_setup_v1r_registration_is_in_gui():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "data-v1r-registration" in html
    assert "Tesla key registration" in html
    assert "v1r-register" in html
    assert "v1r/register/status" in js
    assert "Open Tesla login" in html
    assert "v1r-login-result" in html
    assert "v1r-auth-status" in html
    assert "v1r-step-title" in html
    assert "physical proof on the powerwall" in html.lower()
    assert "v1r-auth-file" in html
    assert "use an existing tesla login" in html.lower()
    assert "Choose .pypowerwall.auth" in html
    assert "No file selected" in html
    assert "Import auth file" in html
    assert "404 error; this is expected" in html
    assert "uploadV1rAuthFile" in js
    assert "v1r/auth-file" in js


def test_setup_gui_does_not_require_cli_setup_commands():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    gui = html + "\n" + js
    for command in (
        "python -m pypowerwall setup",
        "python3 -m pypowerwall setup",
        "pypowerwall setup",
        "pypowerwall register",
        "pypowerwall-server --setup",
        "setup -fleetapi",
    ):
        assert command not in gui
    assert "docker logs pypowerwall-server" in html


def test_setup_fleetapi_setup_is_in_gui():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "data-fleet-registration" in html
    assert "FleetAPI setup" in html
    assert "fleet-client-id" in html
    assert "fleet-client-secret" in html
    assert "fleet-key" in html
    assert "Copy public key" in html
    assert "fleet-start" in html
    assert "fleet-complete" in html
    assert "fleetapi/key" in js
    assert "fleetapi/start" in js
    assert "fleetapi/complete" in js
    assert "fleetapi/site" in js


def test_setup_contains_repo_warning_text_verbatim():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "WARNING — USE AT YOUR OWN RISK. IT COULD VOID YOUR WARRANTY." in js
    assert "WARNING — USE AT YOUR OWN RISK" in js
    assert (
        "WARNING — Grid island control physically operates your home's grid contactor. Use with extreme care."
        in js
    )
    assert "leave you <strong>without backup power</strong>" in js
    assert "accept full responsibility for the results" in js


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_setup_javascript_syntax():
    root = Path(__file__).resolve().parent.parent
    result = subprocess.run(
        ["node", "--check", str(root / "app" / "static" / "js" / "setup.js")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_setup_mode_ui_behavior():
    suite = Path(__file__).with_name("setup_mode_ui.cjs")
    result = subprocess.run(
        [shutil.which("node"), "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_setup_api_error_ui_behavior():
    suite = Path(__file__).with_name("setup_api_error_ui.cjs")
    result = subprocess.run(
        [shutil.which("node"), "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_setup_authorized_clients_and_network_status_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "data-authorized-clients" in html
    assert "Authorized gateway keys" in html
    assert "authorized-clients-refresh" in html
    assert "Show descriptions and public keys" in html
    assert 'class="btn btn-secondary network-status"' in html
    assert "authorized-client-remove" in js
    assert 'api("/v1r/clients' in js
    assert 'api("/v1r/clients/remove"' in js
    assert 'api("/network-status"' in js
    assert "allow_current_key: false" in js


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_setup_authorized_clients_ui_behavior():
    suite = Path(__file__).with_name("setup_authorized_clients_ui.cjs")
    result = subprocess.run(
        [shutil.which("node"), "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_setup_status_v1r_ui_behavior():
    suite = Path(__file__).with_name("setup_status_v1r_ui.cjs")
    result = subprocess.run(
        [shutil.which("node"), "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_setup_v1r_fleetapi_registration_button_exists():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "v1r-register-fleet" in html
    assert "Register with FleetAPI" in html
    assert 'registerV1rKey(card, "fleetapi")' in js
    assert "method," in js


def test_setup_connection_modes_are_grouped_local_hybrid_cloud():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    start = html.index('<select data-field="mode">')
    end = html.index("</select>", start)
    modes = re.findall(r'<option value="([^"]+)">', html[start:end])
    assert modes == [
        "basic_lan",
        "local",
        "tedapi",
        "tedapi_v1r",
        "hybrid",
        "hybrid_fleetapi",
        "hybrid_tedapi",
        "cloud",
        "fleetapi",
    ]


def test_setup_v1r_description_states_control_and_hybrid_transition():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    start = js.index("tedapi_v1r:")
    block = js[start : js.index("local:", start)]
    assert "With a control secret, reserve, mode, grid charging/export" in block
    assert "timed battery dispatch is a separate opt-in" in block
    assert (
        "saves this as Hybrid: local reads, with Tesla Cloud control when "
        "a control secret is set."
    ) in block
    assert "Add Tesla email and auth path for hybrid cloud control." not in block


def test_setup_connection_modes_are_documented() -> None:
    """Verify README and API document every setup connection mode."""
    root = Path(__file__).resolve().parent.parent
    readme = (root / "README.md").read_text(encoding="utf-8")
    api = (root / "API.md").read_text(encoding="utf-8")
    readme_table = readme[
        readme.index("| Mode | Use when") : readme.index(
            "\n\n", readme.index("| Mode | Use when")
        )
    ]
    api_table = api[
        api.index("| Mode | Settings") : api.index(
            "\n\n", api.index("| Mode | Settings")
        )
    ]
    labels = [
        "TEDAPI",
        "TEDAPI v1r",
        "Local",
        "Basic LAN",
        "Cloud",
        "FleetAPI",
        "Hybrid",
        "Hybrid FleetAPI",
        "Hybrid TEDAPI",
    ]
    readme_rows = readme_table.splitlines()[2:]
    api_rows = api_table.splitlines()[2:]
    assert re.findall(r"^\| \*\*(.+?)\*\*", "\n".join(readme_rows), re.M) == labels
    assert re.findall(r"^\| ([^|]+?) \|", "\n".join(api_rows), re.M) == labels
    for label in labels:
        assert f"| **{label}**" in readme_table
        assert f"| {label} |" in api_table


def test_setup_documentation_covers_current_wizard_behavior() -> None:
    """Verify README, API and release notes cover current wizard behavior."""
    root = Path(__file__).resolve().parent.parent
    readme = " ".join((root / "README.md").read_text(encoding="utf-8").split())
    api = " ".join((root / "API.md").read_text(encoding="utf-8").split())
    release = " ".join((root / "RELEASE.md").read_text(encoding="utf-8").split())
    assert "Environment configuration migration" in readme
    assert "Delete configuration file" in readme
    assert (
        "The Review preview masks gateway passwords, customer passwords, "
        "control secrets and the MQTT password." in readme
    )
    assert "the chip says **choose mode** and focuses Connection mode" in readme
    assert "saves it as **Hybrid**" in readme
    assert "Hidden gateway fields fall back to the Connection mode target." in api
    assert "Graphical setup wizard" in release
    assert "does not offer migration" in readme
    assert "The Site ID is numeric" in readme
    assert "an existing `.pypowerwall.site` or FleetAPI site prefills it" in readme
    assert "Live, bounded, read-only verification check" in api
    assert "env_migration_available" in api
    assert "effective_siteid" in api
    assert "replace_malformed" in api


def test_setup_mode_descriptions_match_control_rules():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "Adding Tesla email and auth path saves this as Hybrid" in js
    assert "Add Tesla email and auth path, and set a control secret" in js
    assert "TEDAPI v1r, TEDAPI, Local or Basic LAN" in js
    assert "PW_CLOUD_HYBRID starts the cloud connection read-only" in js
    assert "control writes use Tesla FleetAPI when a control secret is set" in js


def test_setup_effective_mode_note_is_visible():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert '<option value="hybrid">Hybrid</option>' in html
    assert "data-mode-effective" in html
    assert "function effectiveModeNote(" in js
    assert "Saved as Hybrid: " in js
    assert "updateEffectiveModeNote(card);" in js
    assert ".mode-effective" in css


def test_setup_hybrid_fleetapi_mode_and_auth_panels_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert '<option value="hybrid_fleetapi">Hybrid FleetAPI</option>' in html
    assert "hybrid_fleetapi:" in js
    assert 'const v1rModes = ["tedapi_v1r", "hybrid", "hybrid_fleetapi"]' in js
    assert 'const cloudControlModes = ["cloud", "hybrid", "hybrid_tedapi"]' in js
    assert 'const fleetControlModes = ["fleetapi", "hybrid_fleetapi"]' in js
    assert (
        'const authModes = ["cloud", "fleetapi", "hybrid", "hybrid_tedapi", '
        '"hybrid_fleetapi"]'
    ) in js
    assert 'gatewayMode === "hybrid_fleetapi"' in js


def test_setup_delete_config_and_rename_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'id="delete-config"' in html
    assert "Delete configuration file" in html
    assert 'api("/delete-config"' in js
    assert "async function deleteConfig" in js
    assert "expected_revision: state.status.config_file_revision" in js
    assert "card.dataset.originalId = config.id" in js
    assert "data.original_id = card.dataset.originalId" in js
    assert "const refreshTitle = () => {" in js
    assert 'name || id || "New gateway"' in js
    assert (
        'card.querySelector(\'[data-field="name"]\').addEventListener("input", refreshTitle);'
        in js
    )


def test_setup_gateway_fields_are_labeled():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'input.id = "gateway-" + index + "-" + input.dataset.field;' in js
    assert 'const field = input.closest(".field");' in js
    assert 'const label = field ? field.querySelector("label") : null;' in js
    assert "label.htmlFor = input.id;" in js


def test_setup_malformed_config_confirmation_and_warnings_exist():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "could not be parsed" in js
    assert "Saving will replace it and write a backup" in js
    assert "replace_malformed" in js
    assert "result.warnings" in js


def test_setup_save_and_env_activation_ignore_click_event_arguments():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    # A direct addEventListener(..., saveConfig) passes a MouseEvent as the
    # replaceMalformed flag, which made every normal save a 422 request and
    # skipped the environment-migration confirmation.
    assert js.count("replaceMalformed = replaceMalformed === true;") == 2
    assert '$("save-config").addEventListener("click", () => saveConfig());' in js
    assert '$("activate-env").addEventListener("click", () => activateEnv());' in js
    assert 'addEventListener("click", saveConfig)' not in js
    assert 'addEventListener("click", activateEnv)' not in js


def test_setup_env_import_activation_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "activate-env" in html
    assert "Environment configuration migration" in html
    assert "Write to YAML" in html
    assert "env-import-help" in html
    assert "Nothing has been written yet" in js
    assert "environment configuration to ${target}" in js
    assert "(state.status && state.status.write_yaml_path) ||" in js
    assert "window.confirm(" in js
    assert "control secrets" in js
    assert "async function activateEnv" in js
    assert 'api("/import-env", {' in js


def test_setup_control_secret_generator_exists():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'input.id === "setting-control_secret"' in js
    assert "Generate a random control token" in js
    assert "crypto.getRandomValues" in js


def test_setup_warnings_and_read_only_notes_use_runtime_values():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert "function settingWarningHtml(name)" in js
    assert 'html.replace("{MQTT_TOPIC_PREFIX}", escapeHtml(prefix))' in js
    assert "warning.innerHTML = settingWarningHtml(field.name);" in js
    assert 'id="config-readonly-warning"' in html
    assert "gateway-source-warning" not in html
    assert "gateway-source-warning" not in js
    assert "function renderReadOnlyWarning()" in js
    assert "renderReadOnlyWarning();" in js
    assert 'heading.insertAdjacentElement("afterend", panel);' in js
    assert "if (!note || state.step === 1 || !heading)" in js
    assert "items.unshift(readOnlySaveNote().trim());" in js
    assert 'id="config-readonly-warning"' in html
    assert 'class="notice warning" id="config-readonly-warning"' in html
    assert 'id="config-readonly-panel"' in html
    assert 'id="config-readonly-actions"' in html
    start = css.index(".config-readonly-panel {")
    block = css[start : css.index("}", start)]
    assert "display: grid;" in block
    assert "gap: 8px;" in block
    start = css.index(".config-readonly-actions {")
    block = css[start : css.index("}", start)]
    assert "justify-content: flex-end;" in block
    start = css.index(".config-readonly-panel #config-readonly-warning {")
    block = css[start : css.index("}", start)]
    assert "display: grid;" in block
    assert "gap: 8px;" in block
    assert "margin-bottom: 0;" in block
    start = css.index(".section-heading > div:first-child {")
    block = css[start : css.index("}", start)]
    assert "min-height: 44px;" in block
    assert "not writable by the server" in js
    assert "remove those variables and" in js
    assert "restart. Saving the active configuration" in js
    assert "Read-only applies to the configuration file only" in js
    assert "token-gated gateway write actions remain separate" in js
    assert "Environment configuration migration" in js
    assert "state.status.can_write_yaml" in js
    assert "state.status.write_yaml_path" in js
    assert "async function writeYamlConfig(" in js
    assert "function writeYamlDialog(" in js
    assert 'writeYamlDialog("form values")' in js
    assert 'writeYamlDialog("environment configuration")' in js
    assert "Gateway passwords and control secrets are written to the YAML file." in js
    assert (
        "Environment variables still take precedence until you remove them and restart."
        in js
    )
    assert "Write environment configuration?" not in js
    assert "This writes gateway passwords" not in js
    assert 'api("/write-yaml"' in js
    assert 'id="write-yaml-config"' in html
    assert 'id="open-migration"' in html
    assert 'class="btn btn-secondary" id="write-yaml-config"' in html
    assert 'class="btn btn-secondary" id="open-migration"' in html
    assert (
        '$("write-yaml-config").addEventListener("click", () => writeYamlConfig());'
        in js
    )
    assert '$("open-migration").addEventListener("click", openMigration);' in js
    assert 'okLabel: "Write to YAML"' in js
    assert '"Configuration written to "' in js
    assert "Save form to YAML" not in js
    assert "function openMigration()" in js


def test_setup_migration_hints_keep_consistent_spacing():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")

    def block(selector):
        start = css.index(selector)
        return css[start : css.index("}", start)]

    assert "margin-top: 16px;" in block(".migration-help {")
    assert "margin-top: 16px;" in block(".migration-status {")
    assert ".migration-status:empty" in css
    assert 'status.className = "hint migration-status";' in js
    assert '"hint migration-status error"' in js
    assert '"hint migration-status "' in js
    assert "(state.status && state.status.write_yaml_path) ||" in js
    assert '? "warning" : "success"' in js


def test_setup_async_errors_use_consistent_error_styles():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert (
        'status.className = "hint";\n'
        '        status.textContent = "Scanning the private network…";'
    ) in js
    assert (
        'status.className = "hint error";\n'
        "            status.textContent = err.message;"
    ) in js
    assert 'box.hidden = true;\n            box.textContent = "";' in js
    assert 'status.className = "hint migration-status error";' in js


def test_setup_headless_token_paste_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "cloud-refresh-token" in html
    assert "cloud-access-token" in html
    assert "Save pasted tokens" in html
    assert "importCloudTokens" in js
    assert 'api("/auth/tokens"' in js


def test_setup_documented_placeholder_examples_match_repo_docs():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    docs = "\n".join(
        (root / name).read_text(encoding="utf-8")
        for name in ("README.md", "API.md", "gateways.yaml.example")
    )
    for example in (
        "home",
        "Home System",
        "192.168.91.1",
        "last 5 characters of the gateway password",
        "/keys/tedapi_rsa_private.pem",
        "user@example.com",
        "/auth",
        "example.com",
    ):
        assert f'placeholder="{example}"' in html, example
        assert example in docs, example


def test_setup_ui_specific_placeholders_are_explicit():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    for text in (
        "Private CIDR (optional), e.g. 192.168.1.0/24",
        "Search or select a time zone",
        "123456789",
        "Leave blank",
        "Paste the full tesla://auth/callback URL",
        "Paste the full callback URL",
        "Tesla developer Client ID",
        "Tesla developer Client Secret",
        "https://example.com/access",
        "Paste the Refresh Token",
        "Paste the Access Token (optional)",
    ):
        assert f'placeholder="{text}"' in html, text
    assert 'input.placeholder = "Leave blank";' in js


def test_setup_stored_settings_secrets_can_be_cleared():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "Clear the stored secret" in js
    assert "secretCleared" in js
    assert "options[name] = null;" in js


def test_setup_cloud_region_and_existing_auth_controls_exist():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'class="cloud-region"' in html
    assert "Use existing Cloud auth" in html
    assert 'api("/auth/cloud/use"' in js
    assert "region: region" in js
    assert "Overwrite existing Cloud auth?" in js
    assert "Starting a new Tesla login replaces it." in js
    assert "data-cloud-phase" in html
    assert "cloud-token-grid" in html
    assert "cloud-login-result" in html


def test_setup_confirmations_use_the_styled_dialog():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    assert "function openDialog(" in js
    assert "function confirmAction(" in js
    # Only the no-<dialog> fallback may use the native confirm.
    assert js.count("window.confirm(") == 1
    assert "confirm-danger" in js
    assert "confirm-proceed" in js
    assert "dialog-hint" in js
    assert 'id="setup-info-cancel"' in html
    assert 'id="setup-info-ok"' in html


def test_setup_review_hides_internal_request_fields():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "delete gateway.original_id;" in js
    assert "delete copy.expected_revision;" in js
    assert "Review the configuration, then validate." in js


def test_setup_stepper_steps_are_clickable():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    for step in range(1, 6):
        assert f'data-step="{step}"' in html
    assert html.count('class="stepper-step"') == 5
    assert 'role="button"' not in html
    assert 'aria-label="Step 1: Access"' not in html
    assert 'aria-current="step"' in html
    assert 'class="stepper-step-number"' in html
    assert 'class="stepper-step-text"' in html
    assert 'id="stepper"' in html
    assert "function openStep(" in js
    assert "openStep(Number(item.dataset.step))" in js
    assert 'document.querySelectorAll("#stepper li")' in js
    assert 'event.key === "Enter"' not in js
    assert "Connect with the setup token first." in js
    assert "Save the configuration first." in js
    assert "const saved = result.saved === true;" in js
    assert "state.saved = true;" in js
    assert "The configuration was not saved." in js
    assert 'saveButton.textContent = "Saving' in js
    assert "summary.textContent = err.message;" in js
    assert (
        'summary.scrollIntoView({ block: "center", behavior: motionBehavior() });' in js
    )
    assert "resultBox.textContent = err.message;" not in js
    assert "function readOnlySaveNote(" in js
    assert "The running configuration is read-only, so saving is disabled." in js
    assert 'button.setAttribute("aria-current", "step")' in js
    assert 'button.removeAttribute("aria-current")' in js
    assert ".stepper li:has(.stepper-step:focus-visible)" in css
    assert ".stepper-step:focus-visible" in css
    assert "#continue-to-gateways" in css
    assert "margin-left: auto;" in css


def test_setup_scrolls_respect_reduced_motion():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "function motionBehavior()" in js
    assert 'window.matchMedia("(prefers-reduced-motion: reduce)")' in js
    assert 'behavior: "smooth"' not in js
    assert js.count("behavior: motionBehavior()") >= 13


def test_setup_navigation_preserves_forms_and_saved_state():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "function markDirty(" in js
    assert "function configurationChangedSinceSave(" in js
    assert "function formSnapshot(" in js
    assert "state.savedSnapshot = savedFormSnapshot;" in js
    assert "The configuration changed since it was saved." in js
    assert 'state.status.state = "restart_required";' in js
    assert "state.status.config_error = null;" in js
    assert "state.status.config_source = source;" in js
    assert "state.status.settings_source = source;" in js
    assert "state.status.env_migration_available = false;" in js
    assert "state.gatewaysRendered = true;" in js
    assert "state.settingsRendered = true;" in js
    assert "if (!state.gatewaysRendered) {" in js
    assert "if (!state.settingsRendered) {" in js
    assert 'if (!document.querySelector(".gateway-card")) {' not in js
    assert 'if (!document.querySelector("[data-setting]")) {' not in js
    assert "renderGateways();\n            setStep(2);" not in js
    assert "renderSettings();\n            setStep(3);" not in js
    assert "function rememberSavedGatewayIds(" in js
    assert "const changedDuringSave = formSnapshot() !== savedFormSnapshot;" in js
    assert "form changed during the save" in js
    assert "function selectV1rSiteId(" in js
    assert 'state.status.config_source = "none";' in js
    assert "state.status.config_file_revision = result.revision;" in js
    assert "state.status.restart_required = true;" in js


def test_setup_site_id_and_region_controls_are_persisted():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'class="v1r-region"' in html
    assert '<option value="us">United States / Global</option>' in html
    assert '<option value="cn">China</option>' in html
    assert 'const region = card.querySelector(".v1r-region").value;' in js
    assert "region: region," in js
    assert "function propagateSiteId(" in js
    assert "propagateSiteId(result.siteid, null);" in js
    assert "state.status.effective_siteid" in js
    assert "siteid:" in js
    assert 'pattern="[0-9]*"' in html


def test_setup_auth_fields_have_accessible_names():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    for label in (
        "Tesla account email",
        "Tesla callback URL",
        "Tesla developer Client ID",
        "Tesla developer Client Secret",
        "FleetAPI domain",
        "FleetAPI redirect URI",
        "Tesla FleetAPI region",
    ):
        assert f'aria-label="{label}"' in html
    assert html.count('aria-label="Tesla callback URL"') == 2


def test_setup_env_migration_is_hidden_when_unavailable():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert 'id="migration-section"' in html
    assert "status.env_migration_available" in js
    assert "migration.hidden = !status.env_migration_available;" in js


def test_setup_setting_warnings_span_the_grid():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert "body.appendChild(warning);" in js
    assert "wrapper.appendChild(warning);" not in js
    assert ".settings-group-body > .setup-warning" in css
    assert "grid-column: 1 / -1;" in css


def test_setup_text_fields_use_console_border_focus():
    root = Path(__file__).resolve().parent.parent
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    start = css.index("input:focus,")
    block = css[start : css.index("}", start)]
    assert "outline: none;" in block
    assert "border-color: var(--accent-blue);" in block
    assert "button:focus-visible," not in css
    assert "a:focus-visible {" not in css
    assert ".settings-group > summary:focus-visible" not in css


def test_setup_gateway_actions_are_serialized():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "function setGatewayActionBusy(" in js
    assert "setGatewayActionBusy(card, true);" in js
    assert "setGatewayActionBusy(card, false);" in js
    assert '".test-gateway"' in js
    assert '".network-status"' in js
    assert '".authorized-clients-refresh"' in js


def test_setup_setting_dependency_hints_exist():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert "function renderDependencies(" in js
    assert "function scheduleDependencyRefresh(" in js
    assert "Open Gateways to add this prerequisite" in js
    assert "focusGateway(item.field, item.gateway_id)" in js
    assert 'const add = $("add-gateway");' in js
    assert "Optional for a multi-site account" in js
    assert '" — optional"' in js
    assert 'const infoContext = dependency.level === "info";' in js
    assert '" — not enabled"' in js
    assert '" — not set"' in js
    assert "settings-group-badge" in js
    assert ".setting-dependency" in css
    assert ".settings-group-badge" in css
    assert ".dependency-chip" in css
    assert ".dependency-chip.optional" in css
    assert ".dependency-chip.info" in css
    assert css.index(".dependency-chip:hover") > css.index(".dependency-chip.info")


def test_setup_long_paths_wrap_inside_panels():
    root = Path(__file__).resolve().parent.parent
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")

    def block(selector):
        start = css.index(selector)
        return css[start : css.index("}", start)]

    assert "overflow-wrap: anywhere;" in block(".hint {")
    assert "overflow-wrap: anywhere;" in block(".notice {")
    assert "overflow-wrap: anywhere;" in block(".setup-alert {")
    assert "min-width: 0;" in block(".v1r-registration-head > div {")
    assert "flex: 1 1 320px;" in block(".v1r-registration-head > div {")
    assert "overflow-wrap: anywhere;" in block(".setting-dependency {")
    assert "overflow-wrap: anywhere;" in block(".diagnostic-step {")


def test_setup_api_errors_are_human_readable():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "function apiErrorText(" in js
    assert 'replace(/^Value error,\\s*/i, "")' in js
    assert 'join("\\n") || "The request was rejected."' in js
    assert 'String(err.message || "")' in js
    assert '.split("\\n")' in js
    assert "summary.innerHTML = result.errors" not in js


def test_setup_validation_messages_render_as_separate_lines():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    start = css.index("#validation-summary {")
    assert "display: grid;" in css[start : css.index("}", start)]
    assert "summary.replaceChildren();" in js
    assert "line.textContent = item.message;" in js
    assert "line.textContent = validationMessage(item);" in js
    assert "summary.innerHTML = result.errors" not in js


def test_setup_gateway_dependency_hints_exist():
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert "gateway-dependencies" not in html
    assert "function renderGatewayDependencies(" in js
    assert 'buildDependencyBox(dependency, "gateway-dependency", {' in js
    assert 'input.closest(".field")' in js
    assert "renderGatewayDependencies();" in js
    assert "state.step !== 2 && state.step !== 3" in js
    assert "Open Settings to add this prerequisite" in js
    assert '" — choose mode"' in js
    assert "modeFallbackKeys" in js
    assert "Choose the gateway Connection mode that provides this prerequisite" in js
    assert ".gateway-dependencies" not in css


def test_setup_gateway_mode_help_spacing_matches_diagnostics():
    root = Path(__file__).resolve().parent.parent
    css = (root / "app" / "static" / "css" / "setup.css").read_text(encoding="utf-8")
    assert ".gateway-card > [data-mode-help] {" in css
    start = css.index(".gateway-card > [data-mode-help] {")
    block = css[start : css.index("}", start)]
    assert "margin-top: 12px;" in block


def test_setup_connection_and_cloud_messages_are_separate():
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "setup.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "connection-diagnostics" in html
    assert "cloud-messages" in html
    assert 'class="diagnostics"' not in html
    assert 'card.querySelector(".connection-diagnostics")' in js
    assert 'card.querySelector(".cloud-messages")' in js


def test_setup_status_auto_refreshes_after_startup() -> None:
    """Verify the setup status card schedules an automatic refresh."""
    root = Path(__file__).resolve().parent.parent
    js = (root / "app" / "static" / "js" / "setup.js").read_text(encoding="utf-8")
    assert "statusRefreshTimer: null" in js
    assert "function clearStatusRefresh()" in js
    assert "function scheduleStatusRefresh()" in js
    assert "scheduleStatusRefresh();" in js
    assert "await refreshStatus({ silent: true });" in js
    assert 'addEventListener("click", () => refreshStatus())' in js
