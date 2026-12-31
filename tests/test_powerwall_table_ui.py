"""The console's Powerwall table labels each Powerwall's power correctly."""

from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(
    shutil.which("node") is None, reason="Node.js is needed for UI behavior tests"
)
def test_powerwall_table_power_unit():
    suite = Path(__file__).with_name("powerwall_table_ui.cjs")
    result = subprocess.run(
        [shutil.which("node"), "--test", str(suite)],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
