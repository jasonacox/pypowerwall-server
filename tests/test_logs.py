"""Server log viewer: log buffer, admin-token gate, API and page contract."""

import json
import logging
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, Iterator, Optional, Tuple

import pytest
from fastapi.testclient import TestClient

from app import main as main_module
from app.api import auth
from app.config import settings
from app.core.log_buffer import (
    LogBufferHandler,
    install_log_capture,
    get_log_handler,
    reset_log_buffer,
)


def make_record(
    name: str = "app.test",
    level: int = logging.INFO,
    message: str = "hello",
    args: Tuple[Any, ...] = (),
    exc_info: Optional[Any] = None,
) -> logging.LogRecord:
    return logging.LogRecord(name, level, __file__, 1, message, args, exc_info)


@pytest.fixture(autouse=True)
def clean_logs(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Every test starts with an empty buffer and no bootstrap token."""
    install_log_capture()
    reset_log_buffer()
    monkeypatch.setattr(auth, "_LOGS_TOKEN", None)
    # The TestClient uses httpx, whose INFO request lines would otherwise be
    # captured by the root handler and shift the sequence numbers under test.
    httpx_logger = logging.getLogger("httpx")
    httpcore_logger = logging.getLogger("httpcore")
    old_httpx_level = httpx_logger.level
    old_httpcore_level = httpcore_logger.level
    httpx_logger.setLevel(logging.WARNING)
    httpcore_logger.setLevel(logging.WARNING)
    yield
    httpx_logger.setLevel(old_httpx_level)
    httpcore_logger.setLevel(old_httpcore_level)
    reset_log_buffer()
    monkeypatch.setattr(auth, "_LOGS_TOKEN", None)


@pytest.fixture
def admin_token(monkeypatch: pytest.MonkeyPatch) -> str:
    token = "test-admin-token"
    monkeypatch.setattr(settings, "control_secret", token)
    return token


class TestLogBuffer:
    def test_bounds_and_cursor(self) -> None:
        handler = LogBufferHandler(maxlen=3)
        for i in range(5):
            handler.emit(make_record(message=f"line-{i}"))

        first = handler.get_entries()
        assert [e["message"] for e in first["entries"]] == [
            "line-2",
            "line-3",
            "line-4",
        ]
        assert [e["seq"] for e in first["entries"]] == [3, 4, 5]
        assert first["reset"] is True
        assert first["next_seq"] == 5
        assert first["oldest_seq"] == 3
        assert first["latest_seq"] == 5
        assert first["buffered"] == 3
        assert first["buffer_size"] == 3
        assert first["pid"] > 0
        assert re.fullmatch(r"[0-9a-f]{16}", first["process_id"])

        inc = handler.get_entries(since=3)
        assert [e["seq"] for e in inc["entries"]] == [4, 5]
        assert inc["reset"] is False
        assert inc["dropped"] == 0
        assert inc["process_id"] == first["process_id"]

        # Cursor before the oldest retained record: old records were dropped.
        old = handler.get_entries(since=0)
        assert [e["seq"] for e in old["entries"]] == [3, 4, 5]
        assert old["reset"] is True
        assert old["dropped"] == 2

        # Cursor ahead of the buffer (process restart / worker switch).
        future = handler.get_entries(since=99)
        assert [e["seq"] for e in future["entries"]] == [3, 4, 5]
        assert future["reset"] is True
        assert future["dropped"] == 0

        empty = handler.get_entries(since=5)
        assert empty["entries"] == []
        assert empty["reset"] is False
        assert empty["next_seq"] == 5

    def test_process_id_changes_on_restart_even_when_old_cursor_fits(self) -> None:
        old = LogBufferHandler(maxlen=100)
        for i in range(20):
            old.emit(make_record(message=f"old-{i}"))
        before = old.get_entries()
        assert before["next_seq"] == 20

        # A new handler models a restart: sequence starts at 1 again. With 60
        # startup lines, the old cursor 20 still fits the new range, so the
        # sequence-only response is not a reset and starts at line 21. The
        # random process_id is what lets the page notice and reload all lines.
        new = LogBufferHandler(maxlen=100)
        assert new.process_id != old.process_id
        for i in range(60):
            new.emit(make_record(message=f"startup-{i}"))
        after = new.get_entries(since=before["next_seq"])
        assert after["reset"] is False
        assert after["dropped"] == 0
        assert [e["seq"] for e in after["entries"]] == list(range(21, 61))
        assert after["process_id"] != before["process_id"]

        # Sending the previous process_id makes the server reject the stale
        # cursor and return the complete new buffer in one response.
        full = new.get_entries(
            since=before["next_seq"],
            client_process_id=before["process_id"],
        )
        assert full["reset"] is True
        assert full["dropped"] == 0
        assert [e["seq"] for e in full["entries"]] == list(range(1, 61))
        assert full["next_seq"] == 60
        assert full["process_id"] == new.process_id

        matching = new.get_entries(
            since=before["next_seq"],
            client_process_id=new.process_id,
        )
        assert matching["reset"] is False
        assert [e["seq"] for e in matching["entries"]] == list(range(21, 61))

    def test_level_filter_and_limit(self) -> None:
        handler = LogBufferHandler(maxlen=10)
        for level in (
            logging.DEBUG,
            logging.INFO,
            logging.WARNING,
            logging.ERROR,
            logging.CRITICAL,
        ):
            handler.emit(make_record(level=level, message=logging.getLevelName(level)))

        all_entries = handler.get_entries(limit=10)["entries"]
        assert [e["level"] for e in all_entries] == [
            "DEBUG",
            "INFO",
            "WARNING",
            "ERROR",
            "CRITICAL",
        ]
        warnings = handler.get_entries(level="WARNING")["entries"]
        assert [e["level"] for e in warnings] == ["WARNING", "ERROR", "CRITICAL"]

        latest_two = handler.get_entries(limit=2)
        assert [e["seq"] for e in latest_two["entries"]] == [4, 5]
        assert latest_two["next_seq"] == 5

        # An incremental level filter advances past ignored records instead of
        # leaving the cursor pinned on them.
        only_errors = handler.get_entries(since=0, level="ERROR")
        assert [e["level"] for e in only_errors["entries"]] == ["ERROR", "CRITICAL"]
        assert only_errors["next_seq"] == 5

        # If a batch exceeds the limit, the cursor stops at the last returned
        # record so a follow-up poll can catch up without skipping entries.
        batch = handler.get_entries(since=1, limit=2)
        assert [e["seq"] for e in batch["entries"]] == [2, 3]
        assert batch["next_seq"] == 3
        rest = handler.get_entries(since=batch["next_seq"], limit=2)
        assert [e["seq"] for e in rest["entries"]] == [4, 5]

    def test_message_and_exception_truncation(self) -> None:
        handler = LogBufferHandler(maxlen=5)
        handler.emit(make_record(message="x" * 9000))
        try:
            raise ValueError("boom")
        except ValueError:
            exc_info = sys.exc_info()
        handler.emit(make_record(message="failed", exc_info=exc_info))

        entries = handler.get_entries()["entries"]
        assert entries[0]["message"].endswith("\n... [truncated]")
        assert len(entries[0]["message"]) < 9000
        assert entries[1]["message"] == "failed"
        assert "ValueError: boom" in entries[1]["exc"]
        assert "Traceback" in entries[1]["exc"]

    def test_logger_name_truncation(self) -> None:
        handler = LogBufferHandler(maxlen=5)
        handler.emit(make_record(name="x" * 506, message="long-name"))
        handler.emit(make_record(name="app.short", message="short-name"))

        entries = handler.get_entries()["entries"]
        assert entries[0]["logger"].endswith("\n... [truncated]")
        assert len(entries[0]["logger"]) < 506
        assert entries[1]["logger"] == "app.short"

    def test_unpaired_surrogates_do_not_break_json(self) -> None:
        handler = LogBufferHandler(maxlen=5)
        handler.emit(make_record(message="bad\udcff"))
        handler.emit(make_record(name="app\udcfe", message="ok"))
        entries = handler.get_entries()["entries"]
        # Must serialize cleanly to UTF-8 JSON for the API response.
        json.dumps(entries, ensure_ascii=False).encode("utf-8")
        assert "\udcff" not in entries[0]["message"]
        assert "\udcfe" not in entries[1]["logger"]

    def test_token_lines_and_own_poll_are_filtered(self) -> None:
        handler = LogBufferHandler(maxlen=10)
        handler.emit(
            make_record(
                "app.api.auth", logging.WARNING, "Logs page access token: secret-token"
            )
        )
        handler.emit(
            make_record(
                "uvicorn.access",
                logging.INFO,
                '%s - "%s %s HTTP/%s" %d',
                ("127.0.0.1:1", "GET", "/api/logs?limit=10", "1.1", 200),
            )
        )
        handler.emit(
            make_record(
                "uvicorn.access",
                logging.INFO,
                '%s - "%s %s HTTP/%s" %d',
                ("127.0.0.1:1", "GET", "/pws/api/logs?since=1", "1.1", 200),
            )
        )
        handler.emit(
            make_record(
                "uvicorn.access",
                logging.INFO,
                '%s - "%s %s HTTP/%s" %d',
                ("127.0.0.1:1", "GET", "/api/logs", "1.1", 200),
            )
        )
        handler.emit(
            make_record(
                "uvicorn.access",
                logging.INFO,
                '%s - "%s %s HTTP/%s" %d',
                ("127.0.0.1:1", "GET", "/api/logs_viewer", "1.1", 200),
            )
        )
        handler.emit(
            make_record(
                "uvicorn.access",
                logging.INFO,
                '%s - "%s %s HTTP/%s" %d',
                ("127.0.0.1:1", "GET", "/console", "1.1", 200),
            )
        )
        entries = handler.get_entries()["entries"]
        messages = [entry["message"] for entry in entries]
        assert len(entries) == 2
        assert any("/api/logs_viewer" in message for message in messages)
        assert any("/console" in message for message in messages)

    def test_thread_safety(self) -> None:
        handler = LogBufferHandler(maxlen=1000)

        def worker(tag: str) -> None:
            for i in range(50):
                handler.emit(make_record(message=f"{tag}-{i}"))

        threads = [threading.Thread(target=worker, args=(f"t{n}",)) for n in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        entries = handler.get_entries(limit=1000)["entries"]
        assert len(entries) == 200
        assert sorted(e["seq"] for e in entries) == list(range(1, 201))

    def test_install_is_idempotent(self) -> None:
        install_log_capture()
        install_log_capture()
        logging.getLogger("app.test.idempotent").warning("one-copy")
        entries = [
            e
            for e in get_log_handler().get_entries(limit=1000)["entries"]
            if e["message"] == "one-copy"
        ]
        assert len(entries) == 1


class TestLogsApi:
    def test_requires_admin_token(self, client: TestClient) -> None:
        assert client.get("/api/logs").status_code == 401
        assert (
            client.get("/api/logs", headers={"X-PW-Admin-Token": "wrong"}).status_code
            == 401
        )

    @pytest.mark.parametrize(
        "header",
        [
            {"X-PW-Admin-Token": "test-admin-token"},
            {"Authorization": "Bearer test-admin-token"},
        ],
    )
    def test_accepts_admin_headers_no_store(
        self,
        client: TestClient,
        admin_token: str,
        header: Dict[str, str],
    ) -> None:
        get_log_handler().emit(make_record(message="header-check"))
        response = client.get("/api/logs", headers=header)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        body = response.json()
        assert any(e["message"] == "header-check" for e in body["entries"])
        assert body["pid"] > 0
        assert re.fullmatch(r"[0-9a-f]{16}", body["process_id"])
        assert body["next_seq"] == body["latest_seq"]

    def test_control_secret_skips_bootstrap_token(self, admin_token: str) -> None:
        auth._LOGS_TOKEN = "stale-token"
        auth.initialize_logs_auth()
        assert auth._LOGS_TOKEN is None
        assert auth.logs_auth_token() is None
        assert auth.verify_logs_token(admin_token) is True
        assert auth.verify_logs_token("wrong") is False

    def test_initialize_and_getter_share_one_token(
        self,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        monkeypatch.setattr(settings, "control_secret", None)
        with caplog.at_level(logging.WARNING, logger="app.api.auth"):
            auth.initialize_logs_auth()
            token = auth.logs_auth_token()
            assert token
            assert auth.logs_auth_token() == token
        messages = [
            r.message
            for r in caplog.records
            if r.name == "app.api.auth" and "Logs page access token:" in r.message
        ]
        assert len(messages) == 1

    def test_bootstrap_token_when_no_control_secret(
        self,
        client: TestClient,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        monkeypatch.setattr(settings, "control_secret", None)
        auth.initialize_logs_auth()
        token = auth._LOGS_TOKEN
        assert token

        # The bootstrap token is printed to the container log, but not copied
        # into the in-app buffer.
        entries = get_log_handler().get_entries(limit=1000)["entries"]
        assert all(token not in e["message"] for e in entries)

        ok = client.get("/api/logs", headers={"X-PW-Admin-Token": token})
        assert ok.status_code == 200
        bad = client.get("/api/logs", headers={"X-PW-Admin-Token": "nope"})
        assert bad.status_code == 401

    def test_level_filter_cursor_and_limit(
        self, client: TestClient, admin_token: str
    ) -> None:
        for level in (logging.INFO, logging.WARNING, logging.ERROR):
            get_log_handler().emit(
                make_record(level=level, message=logging.getLevelName(level))
            )
        headers = {"X-PW-Admin-Token": admin_token}

        body = client.get("/api/logs?since=1", headers=headers).json()
        assert [e["seq"] for e in body["entries"]] == [2, 3]
        assert body["reset"] is False

        errors = client.get("/api/logs?since=1&level=ERROR", headers=headers).json()
        assert [e["seq"] for e in errors["entries"]] == [3]
        assert errors["next_seq"] == 3

        latest_two = client.get("/api/logs?limit=2", headers=headers).json()
        assert [e["seq"] for e in latest_two["entries"]] == [2, 3]
        assert latest_two["reset"] is True

        invalid = client.get("/api/logs?level=LOUD", headers=headers)
        assert invalid.status_code == 400

    def test_process_id_mismatch_returns_full_snapshot(
        self, client: TestClient, admin_token: str
    ) -> None:
        handler = get_log_handler()
        for i in range(5):
            handler.emit(make_record(message=f"entry-{i}"))
        headers = {"X-PW-Admin-Token": admin_token}

        stale = client.get(
            "/api/logs?since=3&process_id=0000000000000000",
            headers=headers,
        ).json()
        assert stale["reset"] is True
        assert [e["seq"] for e in stale["entries"]] == [1, 2, 3, 4, 5]
        assert stale["next_seq"] == 5
        assert stale["process_id"] == handler.process_id

        current = client.get(
            f"/api/logs?since=3&process_id={handler.process_id}",
            headers=headers,
        ).json()
        assert current["reset"] is False
        assert [e["seq"] for e in current["entries"]] == [4, 5]

    def test_reset_after_buffer_restart(
        self, client: TestClient, admin_token: str
    ) -> None:
        for i in range(3):
            get_log_handler().emit(make_record(message=f"old-{i}"))
        headers = {"X-PW-Admin-Token": admin_token}
        assert client.get("/api/logs?since=2", headers=headers).json()["reset"] is False

        reset_log_buffer()
        get_log_handler().emit(make_record(message="new"))
        body = client.get("/api/logs?since=2", headers=headers).json()
        assert body["reset"] is True
        assert [e["message"] for e in body["entries"]] == ["new"]
        assert body["next_seq"] == 1


class TestLogsPage:
    def test_page_has_logs_nav_and_admin_gate(self, client: TestClient) -> None:
        response = client.get("/logs")
        assert response.status_code == 200
        html = response.text
        assert '<a href="/logs" aria-current="page">Logs</a>' in html
        assert 'id="logs-token-form"' in html
        assert 'id="logs-view"' in html
        assert "/static/js/logs.js" in html
        assert "/static/css/logs.css" in html
        assert "{PROXY_BASE}" not in html
        assert "{PYPOWERWALL_VERSION}" not in html
        assert "PyPowerwall: v" in html
        assert "Logs page access token" in html

    def test_gate_wording_and_shared_controls(self, client: TestClient) -> None:
        logs = client.get("/logs").text
        for marker in (
            "Remember my token on this device",
            'class="control-remember"',
            "<code>PW_CONTROL_SECRET</code>",
            'class="field-row"',
            '<button type="submit" class="btn btn-primary">Connect</button>',
            "Docker: <code>docker logs pypowerwall-server</code>",
        ):
            assert marker in logs, marker
        assert "Logs API access" in logs
        assert "Control or logs token" in logs
        assert "temporary logs token from the server startup log" in logs
        assert "Logs page access token" in logs
        assert 'title="About Control or logs token"' in logs
        assert 'id="logs-token-info-dialog"' in logs
        assert "Paste your admin token" not in logs
        assert "Authorization Token" not in logs
        assert "Remember this token" not in logs

    def test_logs_page_uses_shared_page_css(self, client: TestClient) -> None:
        html = client.get("/logs").text
        assert "/static/css/page.css" in html
        page_css = client.get("/static/css/page.css").text
        logs_css = client.get("/static/css/logs.css").text
        logs_js = client.get("/static/js/logs.js").text
        for rule in (
            "footer {",
            ".confirm-dialog {",
            ".control-btn {",
            ".container {",
            "--bg-secondary:",
        ):
            assert rule in page_css, rule
        for page in ("/console", "/history"):
            page_html = client.get(page).text
            assert "/static/css/page.css" in page_html, page
            for rule in (
                "footer {",
                ".confirm-dialog {",
                ".control-btn {",
                "--bg-secondary:",
            ):
                assert rule not in page_html, (page, rule)
        for rule in (
            r"^footer \{",
            r"^\.confirm-dialog \{",
            r"^\.control-btn \{",
            r"^\.btn \{",
            r"--pw-scrollbar-gutter",
            r"scrollbar-gutter:",
        ):
            assert not re.search(rule, logs_css, re.M), rule
        assert re.search(
            r"\.confirm-dialog:not\(\[open\]\)\s*\{\s*display:\s*none;",
            logs_css,
        )
        assert "syncScrollbarGutter" not in logs_js

    def test_log_time_wrapping_css_contract(self, client: TestClient) -> None:
        css = client.get("/static/css/logs.css").text
        time_cell = re.search(r"\.logs-table \.col-time\s*\{([^}]*)\}", css)
        assert time_cell and re.search(r"width:\s*128px;", time_cell.group(1))
        log_time = re.search(r"\.log-time\s*\{([^}]*)\}", css)
        assert log_time and re.search(r"white-space:\s*pre-line;", log_time.group(1))

    def test_mobile_logger_highlight_contrast_css_contract(
        self, client: TestClient
    ) -> None:
        page_css = client.get("/static/css/page.css").text
        logs_css = client.get("/static/css/logs.css").text
        tokens = dict(re.findall(r"(--[\w-]+):\s*([^;]+);", page_css))
        mobile = re.search(r"@media \(max-width: 900px\)\s*\{(.*?)\n\}", logs_css, re.S)
        assert mobile
        logger = re.search(
            r"\.logs-table tbody td\.log-logger\s*\{([^}]*)\}", mobile.group(1)
        )
        assert logger
        assert "overflow-wrap: anywhere" in logger.group(1)
        color_decl = re.search(r"color:\s*([^;]+);", logger.group(1))
        assert color_decl
        color_value = color_decl.group(1).strip()
        var_ref = re.fullmatch(r"var\((--[\w-]+)\)", color_value)
        if var_ref:
            color_value = tokens[var_ref.group(1)].strip()

        def parse_rgb(value: str) -> tuple[float, float, float]:
            value = value.strip()
            if value.startswith("#"):
                return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))
            parts = [float(p) for p in re.findall(r"[\d.]+", value)]
            return (parts[0], parts[1], parts[2])

        def luminance(rgb: tuple[float, float, float]) -> float:
            channels = []
            for channel in rgb:
                c = channel / 255.0
                channels.append(
                    c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
                )
            return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]

        card = [float(p) for p in re.findall(r"[\d.]+", tokens["--bg-card"])]
        body_stop = (26.0, 35.0, 50.0)
        effective_bg = tuple(
            card[3] * card[i] + (1 - card[3]) * body_stop[i] for i in range(3)
        )
        foreground = parse_rgb(color_value)
        l1 = luminance(foreground)
        l2 = luminance(effective_bg)
        contrast = (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
        assert contrast >= 4.5, f"mobile logger contrast {contrast:.2f}"

        logger_match = re.search(
            r"\.logs-table tbody td\.log-logger \.log-match\s*\{([^}]*)\}",
            mobile.group(1),
        )
        assert logger_match
        assert "background: transparent" in logger_match.group(1)
        assert "text-decoration: underline" in logger_match.group(1)

    def test_console_and_history_link_logs(self, client: TestClient) -> None:
        for page in ("/console", "/history"):
            html = client.get(page).text
            assert '<a href="/logs">Logs</a>' in html

    def test_header_menu_stays_consistent_across_pages(
        self, client: TestClient
    ) -> None:
        expected = [
            "Console",
            "History",
            "Logs",
            "API Docs",
            "Gateways API",
            "GitHub",
            "Cards",
            "Kiosk",
        ]
        for path, current in (
            ("/console", "Console"),
            ("/history", "History"),
            ("/logs", "Logs"),
        ):
            html = client.get(path).text
            block = re.search(
                r'<nav class="header-links" aria-label="Pages">(.*?)</nav>',
                html,
                re.S,
            ).group(1)
            links = re.findall(r"<a ([^>]*)>([^<]*)</a>", block)
            assert [label for _, label in links] == expected, path
            assert [
                label for attrs, label in links if 'aria-current="page"' in attrs
            ] == [current], path

    def test_proxy_base_is_applied(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(main_module, "_proxy_base", "/pws")
        html = client.get("/logs").text
        assert "/pws/static/js/logs.js" in html
        assert "/pws/static/css/logs.css" in html
        assert '<a href="/pws/logs" aria-current="page">Logs</a>' in html
        assert 'var _BASE = "/pws";' in html
        assert "{PROXY_BASE" not in html
        for page in ("/console", "/history"):
            assert '<a href="/pws/logs">Logs</a>' in client.get(page).text

    def test_ui_pages_read_html_as_utf8(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Windows defaults to cp1252 for read_text(); the UI pages contain
        # UTF-8 characters, so every page route must pass encoding="utf-8".
        read_calls = []
        original = Path.read_text

        def read_text(self, *args: Any, **kwargs: Any) -> str:
            if self.suffix == ".html":
                encoding = kwargs.get("encoding", args[0] if args else None)
                read_calls.append((self.name, encoding))
            return original(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
        for page in ("/console", "/history", "/logs", "/example"):
            assert client.get(page).status_code == 200
        names = {name for name, _ in read_calls}
        assert {"index.html", "history.html", "logs.html", "example.html"} <= names
        assert all(encoding == "utf-8" for _, encoding in read_calls)

    def test_log_renderer_never_uses_inner_html(self, client: TestClient) -> None:
        js = client.get("/static/js/logs.js").text
        assert "innerHTML" not in js

    def test_remember_control_markup_contract(self, client: TestClient) -> None:
        # Remember/logout/single-flight behavior is covered by logs_ui.cjs;
        # keep only the stable page hooks and accessible error container here.
        html = client.get("/logs").text
        assert (
            '<label class="control-remember"><input type="checkbox" '
            'id="logs-remember"> Remember my token on this device</label>'
        ) in html
        assert (
            '<p id="logs-gate-error" class="hint error" role="alert" hidden></p>'
        ) in html
        assert 'id="logs-token-form"' in html
        assert "novalidate" in html

    def test_log_viewer_improvement_controls_exist(self, client: TestClient) -> None:
        html = client.get("/logs").text
        for marker in (
            'id="logs-copy"',
            'id="logs-download"',
            ">Copy view</button>",
            ">Download view</button>",
            'id="logs-filter-builder"',
            'id="logs-reset-filters"',
            ">Reset filters</button>",
            'id="logs-new"',
            "AND/OR/NOT",
            'id="logs-filter-dialog"',
            'class="confirm-dialog info filter-dialog"',
            'class="confirm-dialog-body filter-dialog-body"',
            'aria-controls="logs-filter-dialog"',
            "Show log entries that match the included terms",
            'id="logs-filter-match"',
            ">All (AND)</option>",
            ">Any (OR)</option>",
            'id="logs-filter-include"',
            "Include terms",
            'id="logs-filter-exclude"',
            "Exclude terms (optional)",
            'id="logs-filter-preview"',
            'aria-live="polite" aria-atomic="true"',
            "No filter (clears the Filter field)",
            ">Apply filter</button>",
            '<th scope="col">Time</th>',
            "server buffer is unchanged",
        ):
            assert marker in html, marker

    def test_router_route_documented_in_openapi(self, client: TestClient) -> None:
        paths = client.get("/openapi.json").json()["paths"]
        assert "/api/logs" in paths
        assert "/logs" in paths


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_logs_ui_behavior() -> None:
    suite = Path(__file__).with_name("logs_ui.cjs")
    result = subprocess.run(
        [shutil.which("node") or "node", "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
