#!/usr/bin/env python3
"""
mt5_discovery_bridge.py — MT5 Discovery & Account Authentication Bridge for V2.

Reads JSON commands from stdin (preferred, prevents sensitive credentials from
appearing in OS process arguments) or falls back to argv[1] for CLI checks.

Commands:
- {"cmd": "discover_environment"}
- {"cmd": "inspect_terminal", "exe_path": "...", "data_path": "..."}
- {"cmd": "authenticate_account", "exe_path": "...", "login": 123, "server": "...", "password": "..."}
- {"cmd": "detect_active_chart", "exe_path": "...", "expected_login": 123, "expected_server": "..."}

Never persists passwords, never logs credentials, never accesses SQLite OHLCV storage.
"""

import json
import os
import sys

BRIDGE_DIR = os.path.dirname(os.path.abspath(__file__))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from account_discovery import (
    authenticate_terminal_account,
    inspect_terminal_and_accounts,
)
from chart_inspector import detect_active_chart_for_terminal
from terminal_discovery import discover_installations_and_terminals


def handle_discover_environment():
    arch = "x64" if sys.maxsize > 2**32 else "x86"
    python_version = (
        f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro} ({arch})"
    )

    mt5_installed = False
    mt5_version = None
    try:
        import MetaTrader5 as mt5

        mt5_installed = True
        ver = getattr(mt5, "__version__", None)
        mt5_version = f"v{ver}" if ver else "Installed"
    except Exception:
        pass

    installations, terminals = discover_installations_and_terminals()

    return {
        "success": True,
        "python_installed": True,
        "python_version": python_version,
        "mt5_library_installed": mt5_installed,
        "mt5_library_version": mt5_version,
        "installations": installations,
        "installations_count": len(installations),
        "terminals": terminals,
        "terminals_count": len(terminals),
    }


def _read_request_payload() -> dict:
    if len(sys.argv) > 1 and sys.argv[1].strip().startswith("{"):
        return json.loads(sys.argv[1].strip())
    if not sys.stdin.isatty():
        raw_stdin = sys.stdin.read().strip()
        if raw_stdin.startswith("{"):
            return json.loads(raw_stdin)
    return {}


def main():
    try:
        req = _read_request_payload()
        cmd = req.get("cmd", "discover_environment")

        if cmd == "discover_environment":
            result = handle_discover_environment()
        elif cmd == "inspect_terminal":
            result = inspect_terminal_and_accounts(
                target_exe=req.get("exe_path", ""),
                data_path=req.get("data_path"),
            )
        elif cmd == "authenticate_account":
            result = authenticate_terminal_account(
                target_exe=req.get("exe_path", ""),
                login=req.get("login"),
                server=req.get("server", ""),
                password=req.get("password"),
                data_path=req.get("data_path"),
            )
        elif cmd == "detect_active_chart":
            result = detect_active_chart_for_terminal(
                target_exe=req.get("exe_path", ""),
                expected_login=req.get("expected_login"),
                expected_server=req.get("expected_server"),
            )
        else:
            result = {"success": False, "error": f"Unknown discovery command: {cmd}"}

        print(json.dumps(result), flush=True)
    except Exception as exc:
        print(
            json.dumps({"success": False, "error": f"Discovery bridge failure: {exc}"}),
            flush=True,
        )


if __name__ == "__main__":
    main()
