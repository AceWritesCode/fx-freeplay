"""
mt5_window_utils.py — Windows-safe helper to launch & keep MetaTrader 5 terminals
minimized (without stealing focus or blocking FX Freeplay's window).
"""

from __future__ import annotations

import ctypes
import os
import subprocess
import time
from typing import Any, Optional, Set

SW_MINIMIZE = 6
SW_SHOWMINNOACTIVE = 7
STARTF_USESHOWWINDOW = 0x00000001
DETACHED_PROCESS = 0x00000008
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


def _norm_exe(path: Optional[str]) -> str:
    if not path or not isinstance(path, str):
        return ""
    return os.path.normcase(os.path.abspath(path.strip()))


def _get_process_exe_path(pid: int) -> str:
    if os.name != "nt" or pid <= 0:
        return ""
    try:
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return ""
        try:
            buf_len = ctypes.c_ulong(1024)
            buf = ctypes.create_unicode_buffer(1024)
            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(buf_len)):
                return _norm_exe(buf.value)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        pass
    return ""


def _find_pids_for_exe(exe_path: str) -> Set[int]:
    """Return PIDs of running processes whose image path matches `exe_path`."""
    pids: Set[int] = set()
    if os.name != "nt":
        return pids
    target = _norm_exe(exe_path)
    if not target:
        return pids
    try:
        user32 = ctypes.windll.user32
        enum_cb_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def _cb(hwnd: int, _lparam: int) -> bool:
            pid_c = ctypes.c_ulong(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_c))
            pid = int(pid_c.value)
            if pid > 0 and pid not in pids:
                if _get_process_exe_path(pid) == target:
                    pids.add(pid)
            return True

        user32.EnumWindows(enum_cb_type(_cb), 0)
    except Exception:
        pass
    return pids


def minimize_mt5_windows(exe_path: Optional[str] = None) -> int:
    """
    Minimize visible top-level windows belonging to the MT5 terminal executable
    (or any `terminal64.exe` / `terminal.exe` if `exe_path` is omitted).
    Returns the number of windows minimized.
    """
    if os.name != "nt":
        return 0
    target = _norm_exe(exe_path)
    minimized = 0
    try:
        user32 = ctypes.windll.user32
        enum_cb_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def _cb(hwnd: int, _lparam: int) -> bool:
            nonlocal minimized
            if not user32.IsWindowVisible(hwnd):
                return True
            pid_c = ctypes.c_ulong(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_c))
            pid = int(pid_c.value)
            if pid <= 0:
                return True
            proc_exe = _get_process_exe_path(pid)
            if not proc_exe:
                return True
            if target:
                matches = proc_exe == target
            else:
                base = os.path.basename(proc_exe).lower()
                matches = base in ("terminal64.exe", "terminal.exe")
            if matches and not user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, SW_SHOWMINNOACTIVE)
                user32.ShowWindow(hwnd, SW_MINIMIZE)
                minimized += 1
            return True

        user32.EnumWindows(enum_cb_type(_cb), 0)
    except Exception:
        pass
    return minimized


def _prelaunch_minimized(exe_path: str) -> bool:
    """
    If `exe_path` is a real executable on disk and is not yet running, start it
    with `SW_SHOWMINNOACTIVE` so Windows creates its window already minimized
    without stealing focus or flashing over FX Freeplay.
    Returns True if a new process was pre-launched.
    """
    if os.name != "nt" or not exe_path or not os.path.isfile(exe_path):
        return False
    if _find_pids_for_exe(exe_path):
        return False
    try:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= STARTF_USESHOWWINDOW
        si.wShowWindow = SW_SHOWMINNOACTIVE
        subprocess.Popen(
            [exe_path],
            startupinfo=si,
            creationflags=DETACHED_PROCESS,
            close_fds=True,
        )
        # Brief yield so the terminal registers its IPC pipe before mt5.initialize()
        time.sleep(0.35)
        return True
    except Exception:
        return False


def initialize_mt5_minimized(mt5_module: Any, *, path: Optional[str] = None, **kwargs: Any) -> bool:
    """
    Drop-in wrapper around `mt5.initialize(path=..., **kwargs)` that ensures
    any newly launched MT5 terminal starts minimized and does not cover the app.
    """
    prelaunched = False
    if path and isinstance(path, str) and path.strip():
        prelaunched = _prelaunch_minimized(path.strip())
        ok = bool(mt5_module.initialize(path=path, **kwargs))
    else:
        ok = bool(mt5_module.initialize(**kwargs))

    if ok and os.name == "nt":
        minimize_mt5_windows(path)
        if prelaunched:
            # MT5 can show its main frame slightly after IPC handshake; sweep once more
            time.sleep(0.15)
            minimize_mt5_windows(path)
    return ok
