"""Command-line interface for pypowerwall-server.

Kept separate from app.main so CLI arguments and --config are applied before
the FastAPI app and its module-level middleware/settings are constructed.
"""

import os

from app.config import SERVER_VERSION


def cli():
    """Command-line interface for pypowerwall-server.

    Supports environment variables and command-line arguments for configuration.
    Command-line arguments override environment variables.

    Examples:
        pypowerwall-server
        pypowerwall-server --host 192.168.91.1 --gw-pwd mypassword
        pypowerwall-server --port 8080 --debug
        pypowerwall-server --config /path/to/gateways.yaml
    """
    import argparse
    import sys

    parser = argparse.ArgumentParser(
        description="PyPowerwall Server - Monitor and manage Tesla Powerwall systems",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Environment Variables:
  PW_HOST            Powerwall gateway IP (e.g. 192.168.91.1)
  PW_GW_PWD          Gateway Wi-Fi password (required for TEDAPI)
  PW_EMAIL           Tesla account email (for Cloud/FleetAPI)
  PW_PASSWORD        Customer password for local API (PW2 local / PW3 Basic LAN)
  PW_AUTH_PATH       Path to store authentication files
  PW_STYLE           Theme style (default: clear)
  PW_SITEID          Specific site ID (for multiple sites)
  PW_CACHE_EXPIRE    Polling interval in seconds (default: 5)
  PW_TIMEOUT         Local gateway request timeout in seconds (default: 10)
  PW_DEBUG           Enable debug logging (default: false)
  PW_PORT            Server port (default: 8675)
  PW_BIND_ADDRESS    Server bind address (default: 0.0.0.0)
  PW_HTTPS           Also serve HTTPS on PW_HTTPS_PORT (default: no)
  PW_HTTPS_PORT      HTTPS port (default: 8775)
  PW_CONFIG          Path to YAML/JSON configuration file
  PW_RATE_LIMIT_ENABLED         Enable per-IP rate limiting (default: false)
  PW_RATE_LIMIT_MAX_REQUESTS    Requests per window per IP (default: 1000)
  PW_RATE_LIMIT_WINDOW_SECONDS  Rate limit window in seconds (default: 60)
  PW_RATE_LIMIT_MAX_BUCKETS     Max tracked client IPs before pruning (default: 10000)

For more information, visit: https://github.com/jasonacox/pypowerwall-server
        """,
    )

    parser.add_argument(
        "--version", action="version", version=f"pypowerwall-server {SERVER_VERSION}"
    )
    parser.add_argument(
        "--setup", action="store_true", help="Run Tesla Cloud authentication setup"
    )
    parser.add_argument("--host", help="Powerwall gateway IP address")
    parser.add_argument("--gw-pwd", dest="gw_pwd", help="Gateway Wi-Fi password")
    parser.add_argument("--email", help="Tesla account email")
    parser.add_argument("--password", help="Tesla account password (deprecated)")
    parser.add_argument("--authpath", help="Path to authentication files")
    parser.add_argument("--style", help="UI theme style")
    parser.add_argument("--siteid", help="Specific site ID")
    parser.add_argument("--cache-expire", type=int, help="Polling interval in seconds")
    parser.add_argument(
        "--timeout",
        type=int,
        help="Local gateway request timeout in seconds (default: 10)",
    )
    parser.add_argument("--port", type=int, help="Server port (default: 8675)")
    parser.add_argument(
        "--bind-address",
        dest="bind_address",
        help="Server bind address (default: 0.0.0.0)",
    )
    parser.add_argument("--debug", action="store_true", help="Enable debug logging")
    parser.add_argument("--config", help="Path to YAML/JSON configuration file")
    parser.add_argument(
        "--reload", action="store_true", help="Enable auto-reload for development"
    )
    parser.add_argument(
        "--rate-limit",
        dest="rate_limit",
        action="store_true",
        help="Enable per-IP request rate limiting (default: disabled)",
    )
    parser.add_argument(
        "--rate-limit-max-requests",
        dest="rate_limit_max_requests",
        type=int,
        help="Requests per window per client IP (default: 1000)",
    )
    parser.add_argument(
        "--rate-limit-window",
        dest="rate_limit_window",
        type=int,
        help="Rate limit window in seconds (default: 60)",
    )

    args = parser.parse_args()

    # Handle setup mode
    if args.setup:
        print(f"PyPowerwall Server v{SERVER_VERSION} - Cloud Authentication Setup")
        print()
        print("This will authenticate with Tesla Cloud and generate auth token files.")
        print()
        try:
            import subprocess

            # Call python -m pypowerwall setup
            result = subprocess.run(
                [sys.executable, "-m", "pypowerwall", "setup"], check=True
            )
            print()
            print("✓ Setup complete!")
            print()
            print("Auth files created. You can now use PW_EMAIL and PW_AUTH_PATH")
            print("to enable Cloud mode control operations.")
            sys.exit(result.returncode)
        except subprocess.CalledProcessError as e:
            print()
            print(f"✗ Setup failed with exit code {e.returncode}")
            sys.exit(e.returncode)
        except Exception as e:
            print()
            print(f"✗ Setup failed: {e}")
            sys.exit(1)

    # Override environment variables with command-line arguments
    if args.host:
        os.environ["PW_HOST"] = args.host
    if args.gw_pwd:
        os.environ["PW_GW_PWD"] = args.gw_pwd
    if args.email:
        os.environ["PW_EMAIL"] = args.email
    if args.password:
        os.environ["PW_PASSWORD"] = args.password
    if args.authpath:
        os.environ["PW_AUTH_PATH"] = args.authpath
    if args.style:
        os.environ["PW_STYLE"] = args.style
    if args.siteid:
        os.environ["PW_SITEID"] = args.siteid
    if args.cache_expire:
        os.environ["PW_CACHE_EXPIRE"] = str(args.cache_expire)
    if args.timeout:
        os.environ["PW_TIMEOUT"] = str(args.timeout)
    if args.port:
        os.environ["PW_PORT"] = str(args.port)
    if args.bind_address:
        os.environ["PW_BIND_ADDRESS"] = args.bind_address
    if args.debug:
        os.environ["PW_DEBUG"] = "true"
    if args.config:
        os.environ["PW_CONFIG"] = args.config
    if args.rate_limit:
        os.environ["PW_RATE_LIMIT_ENABLED"] = "true"
    if args.rate_limit_max_requests:
        os.environ["PW_RATE_LIMIT_MAX_REQUESTS"] = str(args.rate_limit_max_requests)
    if args.rate_limit_window:
        os.environ["PW_RATE_LIMIT_WINDOW_SECONDS"] = str(args.rate_limit_window)

    # Reload settings to pick up CLI overrides
    from app.config import settings

    settings.__init__()

    # Start server
    import uvicorn

    print(f"Starting PyPowerwall Server v{SERVER_VERSION}")
    print(f"Server will listen on http://{settings.server_host}:{settings.server_port}")
    print(f"Console UI: http://{settings.server_host}:{settings.server_port}/console")
    print(f"History:    http://{settings.server_host}:{settings.server_port}/history")
    print(f"Logs:       http://{settings.server_host}:{settings.server_port}/logs")
    print(f"API Docs: http://{settings.server_host}:{settings.server_port}/docs")
    if settings.https_mode:
        print(f"HTTPS:    https://{settings.server_host}:{settings.https_port}/console")
    print()

    try:
        uvicorn.run(
            "app.main:app",
            host=settings.server_host,
            port=settings.server_port,
            reload=args.reload,
            # Suppress HTTP access logs ("GET /soe 200 OK") unless debug is
            # enabled. uvicorn.run() applies its default logging config which
            # resets logger levels set at import time, so passing
            # access_log=settings.debug (False unless debug) is the reliable
            # switch here (see discussion #86).
            access_log=settings.debug,
        )
    except KeyboardInterrupt:
        print("\nShutting down...")
        sys.exit(0)

