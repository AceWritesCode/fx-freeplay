"""
chart_inspector.py — Read-only Win32 GUI window inspection for active MT5 chart detection.

Strictly matches the selected terminal executable path via process image path, and
verifies connected account continuity when `expected_login` / `expected_server`
are provided. Never guesses from Market Watch ordering, default EURUSD, or chart01.chr.
"""

import os
import re
import sys
from typing import Any, Dict, Optional


def _normalize_timeframe(tf_raw: str) -> str:
    tf = tf_raw.strip().upper()
    aliases = {
        "DAILY": "D1",
        "DAY": "D1",
        "D": "D1",
        "WEEKLY": "W1",
        "WEEK": "W1",
        "W": "W1",
        "MONTHLY": "MN1",
        "MONTH": "MN1",
        "MN": "MN1",
    }
    if tf in aliases:
        return aliases[tf]
    return tf


def _parse_chart_title(title: str) -> Optional[Dict[str, str]]:
    if not title:
        return None
    m = re.search(r"\[([A-Za-z0-9._#-]+),\s*([A-Za-z0-9 ]+)\]", title)
    if not m:
        m = re.match(r"^([A-Za-z0-9._#-]+),\s*([A-Za-z0-9 ]+)$", title.strip())

    if not m:
        return None

    symbol = m.group(1).strip()
    tf = _normalize_timeframe(m.group(2))
    if not symbol or not tf:
        return None

    return {
        "symbol": symbol,
        "timeframe": tf,
    }


def _verify_connected_account(
    target_exe: str,
    expected_login: Optional[int],
    expected_server: Optional[str],
) -> Optional[str]:
    """
    Re-verifies that the terminal is still connected on the expected account
    before active-chart inspection completes. Returns None on success or an error string.
    """
    if expected_login is None and not expected_server:
        return None

    try:
        import MetaTrader5 as mt5
        from mt5_window_utils import initialize_mt5_minimized
    except Exception:
        return "MetaTrader5 Python package is unavailable."

    initialized = False
    try:
        initialized = bool(initialize_mt5_minimized(mt5, path=target_exe, timeout=8000))
        if not initialized:
            return "Selected MT5 terminal could not be reached for account verification."

        t_info = mt5.terminal_info()
        a_info = mt5.account_info()
        if not t_info or not getattr(t_info, "connected", False) or not a_info:
            return "The selected MT5 account disconnected from the broker server."

        actual_login = int(getattr(a_info, "login", 0) or 0)
        actual_server = str(getattr(a_info, "server", "") or "").strip()

        if expected_login is not None and actual_login != int(expected_login):
            return (
                f"Active terminal account changed to #{actual_login} "
                f"(expected verified account #{expected_login}). Please re-verify your account."
            )

        if expected_server:
            exp_low = expected_server.strip().lower()
            act_low = actual_server.lower()
            if exp_low not in act_low and act_low not in exp_low:
                return (
                    f"Active terminal server changed to '{actual_server}' "
                    f"(expected '{expected_server}'). Please re-verify your account."
                )
        return None
    except Exception as exc:
        return f"Account continuity check failed: {exc}"
    finally:
        if initialized:
            try:
                mt5.shutdown()
            except Exception:
                pass


def detect_active_chart_for_terminal(
    target_exe: str,
    expected_login: Optional[int] = None,
    expected_server: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inspects running Win32 GUI windows belonging strictly to `target_exe`
    and returns the active chart symbol and timeframe when reliably present.
    """
    if not target_exe or not os.path.isfile(target_exe):
        return {
            "detected": False,
            "status": "unavailable",
            "account_disconnected": False,
            "reason": "Selected terminal executable does not exist on disk.",
            "chart": None,
        }

    # Verify authenticated account continuity before active chart inspection
    disconnect_err = _verify_connected_account(target_exe, expected_login, expected_server)
    if disconnect_err:
        return {
            "detected": False,
            "status": "disconnected",
            "account_disconnected": True,
            "reason": disconnect_err,
            "chart": None,
        }

    if sys.platform != "win32":
        return {
            "detected": False,
            "status": "unavailable",
            "account_disconnected": False,
            "reason": "Active MT5 chart GUI detection requires Windows.",
            "chart": None,
        }

    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        norm_target = os.path.normpath(os.path.abspath(target_exe)).lower()

        hdesk = user32.OpenInputDesktop(0, False, 0x0100)
        if not hdesk:
            hdesk = user32.GetThreadDesktop(kernel32.GetCurrentThreadId())

        def get_text(hwnd: int) -> str:
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return ""
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            return buf.value

        def get_proc_exe(pid: int) -> Optional[str]:
            h_proc = kernel32.OpenProcess(0x1000, False, pid)
            if not h_proc:
                return None
            try:
                buf = ctypes.create_unicode_buffer(1024)
                sz = wintypes.DWORD(1024)
                if kernel32.QueryFullProcessImageNameW(h_proc, 0, buf, ctypes.byref(sz)):
                    return buf.value
            finally:
                kernel32.CloseHandle(h_proc)
            return None

        matched_hwnd_count = 0
        detected_chart: Optional[Dict[str, str]] = None
        detection_method: Optional[str] = None

        def enum_top(hwnd: int, _lparam: int) -> bool:
            nonlocal matched_hwnd_count, detected_chart, detection_method
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            exe = get_proc_exe(int(pid.value))
            if not exe:
                return True
            if os.path.normpath(os.path.abspath(exe)).lower() != norm_target:
                return True

            matched_hwnd_count += 1
            top_title = get_text(hwnd)

            parsed_top = _parse_chart_title(top_title)
            if parsed_top:
                detected_chart = parsed_top
                detection_method = "win32_main_title"
                return False

            def enum_child(chwnd: int, _clparam: int) -> bool:
                nonlocal detected_chart, detection_method
                if not user32.IsWindowVisible(chwnd):
                    return True
                c_title = get_text(chwnd)
                parsed_child = _parse_chart_title(c_title)
                if parsed_child:
                    detected_chart = parsed_child
                    detection_method = "win32_mdi_child"
                    return False
                return True

            child_cb = ctypes.WINFUNCTYPE(
                ctypes.c_bool, wintypes.HWND, wintypes.LPARAM
            )(enum_child)
            user32.EnumChildWindows(hwnd, child_cb, 0)
            if detected_chart:
                return False

            return True

        top_cb = ctypes.WINFUNCTYPE(
            ctypes.c_bool, wintypes.HWND, wintypes.LPARAM
        )(enum_top)
        if hdesk:
            user32.EnumDesktopWindows(hdesk, top_cb, 0)
        else:
            user32.EnumWindows(top_cb, 0)

        if detected_chart:
            return {
                "detected": True,
                "status": "detected",
                "account_disconnected": False,
                "method": detection_method,
                "reason": None,
                "chart": detected_chart,
            }

        if matched_hwnd_count == 0:
            reason = (
                "No visible MT5 desktop GUI window is currently open for the selected terminal. "
                "Open MetaTrader 5, display a chart, and click Refresh."
            )
        else:
            reason = (
                "The selected MT5 terminal window is open, but no active chart window title "
                "could be read. Ensure a chart is focused inside MT5 and click Refresh."
            )

        return {
            "detected": False,
            "status": "unavailable",
            "account_disconnected": False,
            "method": None,
            "reason": reason,
            "chart": None,
        }
    except Exception as exc:
        return {
            "detected": False,
            "status": "unavailable",
            "account_disconnected": False,
            "method": None,
            "reason": f"Window inspection error: {exc}",
            "chart": None,
        }
