#!/usr/bin/env python3
"""
Integration test for pypowerwall-server using pwsimulator.

This test expects the pwsimulator to be running at https://localhost, or at
SIMULATOR_HOST (host or host:port) when that is set
(typically as a GitHub Actions service or local Docker container).

It will:
1. Configure pypowerwall-server to connect to the simulator
2. Start the server in the background
3. Test key endpoints
4. Clean up

It does so in TEDAPI mode and in local mode.
"""

import os
import sys
import time
import subprocess
import signal
import requests

def wait_for_url(url, timeout=60, verify=True):
    """Wait for a URL to respond with 200 OK."""
    end_time = time.time() + timeout
    while time.time() < end_time:
        try:
            response = requests.get(url, timeout=5, verify=verify)
            if response.status_code == 200:
                print(f"✓ {url} is ready")
                return response
        except Exception as e:
            pass
        time.sleep(1)
    raise TimeoutError(f"Timeout waiting for {url}")

def wait_for_healthy(url, timeout=60):
    """Wait for server health endpoint to report healthy status."""
    end_time = time.time() + timeout
    print(f"Waiting for server to be healthy at {url}...")
    while time.time() < end_time:
        try:
            response = requests.get(url, timeout=5)
            if response.status_code == 200:
                data = response.json()
                status = data.get('status')
                if status in ('healthy', 'degraded'):
                    print(f"✓ Server is {status}")
                    return response
                else:
                    print(f"  Server status: {status}, waiting...")
        except Exception as e:
            pass
        time.sleep(2)
    raise TimeoutError(f"Timeout waiting for server to be healthy at {url}")

def get_json(path):
    """Fetch a server endpoint; anything but a 200 with JSON fails the test."""
    response = requests.get(f"http://127.0.0.1:8675{path}", timeout=10)
    response.raise_for_status()
    return response.json()


def check(passed, message):
    """Print the result of one check, and fail the test if it didn't pass."""
    print(f"{'✓' if passed else '✗'} {message}")
    if not passed:
        raise AssertionError(message)


# Credentials per connection mode
MODES = {
    "TEDAPI": {"PW_GW_PWD": "ABCDEFGHIJ"},
    "local": {"PW_EMAIL": "me@example.com", "PW_PASSWORD": "password"},
}


def check_local():
    """Each of the two Powerwall 2s gets its own pod and inverter values."""
    pod = get_json("/pod")
    freq = get_json("/freq")
    check(pod.get("PW1_name") != pod.get("PW2_name"), "/pod: two different pods")
    for pw in ("PW1", "PW2"):
        power = pod.get(f"{pw}_POD_available_charge_power")
        check(power is not None, f"/pod {pw} available charge power: {power} W")
        volts = freq.get(f"{pw}_PINV_VSplit1")
        check(volts is not None, f"/freq {pw} split voltage: {volts} V")


def main():
    # Step 1: Wait for simulator to be healthy
    simulator = os.getenv("SIMULATOR_HOST", "localhost")
    print(f"Waiting for pwsimulator at https://{simulator}/test...")
    wait_for_url(f"https://{simulator}/test", verify=False)
    return max([run(simulator, mode) for mode in MODES])


def run(simulator, mode):
    """Test the server in one connection mode. Returns 0 when all checks pass."""
    # Step 2: Configure environment for pypowerwall-server
    print(f"\n######## {mode} mode")
    env = os.environ.copy()
    env.update({
        "PW_HOST": simulator,
        **MODES[mode],
        "PW_HTTPS": "yes",
        "PW_BIND_ADDRESS": "127.0.0.1",
        "PW_PORT": "8675",
        "PW_CACHE_EXPIRE": "5",
        "PW_TIMEOUT": "10",
        "PW_DEBUG": "yes",
        # Disable SSL verification for simulator's self-signed cert
        "PYTHONHTTPSVERIFY": "0",
        "CURL_CA_BUNDLE": "",
        "REQUESTS_CA_BUNDLE": "",
    })
    
    # Step 3: Start pypowerwall-server
    print("\nStarting pypowerwall-server...")
    print("=" * 80)
    server_process = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", 
         "--host", "127.0.0.1", "--port", "8675"],
        env=env,
        stdout=None,  # Let output go to terminal for debugging
        stderr=None,
        text=True,
    )
    print("=" * 80)
    
    try:
        # Step 4: Wait for server to be ready and healthy
        health_response = wait_for_healthy("http://127.0.0.1:8675/health", timeout=60)
        health_data = health_response.json()
        print(f"✓ Server version: {health_data.get('version')}")
        print(f"  Gateways: {health_data.get('gateways', 0)}")
        print(f"  Online: {health_data.get('gateways_online', 0)}")
        
        # Step 5: Test key endpoints
        print("\nTesting endpoints...")
        aggregates = get_json("/aggregates")
        for meter in ("site", "battery", "load", "solar"):
            power = aggregates[meter]["instant_power"]
            check(isinstance(power, (int, float)), f"/aggregates {meter}: {power} W")

        percentage = get_json("/soe")["percentage"]
        check(0 <= percentage <= 100, f"/soe: {percentage}%")

        vitals = get_json("/vitals")
        check(len(vitals) > 0, f"/vitals: {len(vitals)} devices")

        gateways = get_json("/api/gateways")
        check(len(gateways) == 1, f"/api/gateways: {len(gateways)} gateway")
        check(all(g["online"] for g in gateways.values()), "gateway is online")

        if mode == "local":
            check_local()

        print(f"\n✅ All {mode} tests completed successfully!")
        return 0
        
    except Exception as e:
        print(f"\n❌ Test failed: {e}")
        import traceback
        traceback.print_exc()
        return 1
        
    finally:
        # Step 6: Cleanup - stop the server
        print("\nStopping server...")
        try:
            server_process.terminate()
            server_process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server_process.kill()
            server_process.wait()
        print("✓ Server stopped")

if __name__ == "__main__":
    sys.exit(main())
