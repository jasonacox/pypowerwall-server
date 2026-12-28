"""CLI entry point tests: --config must be applied before app.main is built."""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_console_script_entry_point_targets_app_cli():
    pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert 'pypowerwall-server = "app.cli:cli"' in pyproject


def test_cli_config_applies_before_app_main_import(tmp_path):
    config = tmp_path / "gateways.yaml"
    config.write_text(
        "server:\n"
        "  host: 127.0.0.1\n"
        "  port: 8675\n"
        "settings:\n"
        "  proxy_base_url: /pws\n"
        "  debug: false\n"
        "gateways: []\n",
        encoding="utf-8",
    )
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("PW_", "MQTT_", "CORS_", "PROXY_"))
    }
    env.update(
        {
            "PYTHONPATH": str(ROOT),
            "PYTHONUTF8": "1",
            "PW_TIMESERIES_RETENTION": "-1",
        }
    )
    code = f"""
import sys
import uvicorn

sys.argv = ["pypowerwall-server", "--config", {str(config)!r}]
calls = []
uvicorn.run = lambda *args, **kwargs: calls.append((args, kwargs))
from app.cli import cli
cli()
from app.main import app, _proxy_base, settings

assert calls, "uvicorn.run was not called"
assert settings.proxy_base_url == "/pws"
assert _proxy_base == "/pws"
assert "/pws/openapi.json" in app.openapi_url
assert any(
    getattr(middleware.cls, "__name__", "") == "_StripProxyPrefix"
    for middleware in app.user_middleware
)
print("ok")
"""
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "ok" in result.stdout
