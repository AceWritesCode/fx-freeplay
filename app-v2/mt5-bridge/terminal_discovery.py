"""
terminal_discovery.py — Read-only Windows MetaTrader 5 installation & terminal discovery.

Discovers MT5 executables and terminal data directories across:
1. Windows Uninstall Registry keys (HKCU, HKLM, WOW6432Node)
2. Standard program installation folders
3. %APPDATA%\\MetaQuotes\\Terminal\\*\\origin.txt mappings (including custom drives)
4. Currently running terminal64.exe / terminal.exe processes
"""

import hashlib
import os
import sys
from typing import Any, Dict, List, Optional, Tuple


def _norm(p: str) -> str:
    return os.path.normpath(os.path.abspath(p))


def _make_terminal_id(exe_path: str, data_path: Optional[str]) -> str:
    key = f"{exe_path.lower()}|{(data_path or '').lower()}"
    return hashlib.sha1(key.encode("utf-8", errors="ignore")).hexdigest()[:12]


def _get_running_terminal_processes() -> Dict[str, List[int]]:
    """Returns mapping of normalized lowercase exe_path -> list of active PIDs."""
    running: Dict[str, List[int]] = {}
    if sys.platform != "win32":
        return running

    try:
        import ctypes
        from ctypes import wintypes

        TH32CS_SNAPPROCESS = 0x00000002
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", wintypes.LONG),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        kernel32 = ctypes.windll.kernel32
        snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap == wintypes.HANDLE(-1).value:
            return running

        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                exe_name = (entry.szExeFile or "").lower()
                if exe_name in ("terminal64.exe", "terminal.exe"):
                    pid = int(entry.th32ProcessID)
                    h_proc = kernel32.OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION, False, pid
                    )
                    if h_proc:
                        try:
                            buf = ctypes.create_unicode_buffer(1024)
                            sz = wintypes.DWORD(1024)
                            if kernel32.QueryFullProcessImageNameW(
                                h_proc, 0, buf, ctypes.byref(sz)
                            ):
                                norm_exe = _norm(buf.value).lower()
                                running.setdefault(norm_exe, []).append(pid)
                        finally:
                            kernel32.CloseHandle(h_proc)
                ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            kernel32.CloseHandle(snap)
    except Exception:
        pass

    return running


def _scan_appdata_profiles() -> Dict[str, List[str]]:
    """
    Scans %APPDATA%\\MetaQuotes\\Terminal\\*\\origin.txt and returns:
    normalized lowercase install_dir -> list of terminal profile data_path directories.
    """
    mapping: Dict[str, List[str]] = {}
    base = os.path.expandvars(r"%APPDATA%\MetaQuotes\Terminal")
    if not os.path.isdir(base):
        return mapping

    try:
        for folder in os.listdir(base):
            profile_dir = os.path.join(base, folder)
            if not os.path.isdir(profile_dir):
                continue
            origin_file = os.path.join(profile_dir, "origin.txt")
            if not os.path.isfile(origin_file):
                continue
            try:
                raw = ""
                for enc in ("utf-16", "utf-8", "latin-1"):
                    try:
                        with open(origin_file, "r", encoding=enc) as fp:
                            raw = fp.read().strip()
                        if raw:
                            break
                    except Exception:
                        continue
                if raw:
                    norm_origin = _norm(raw)
                    # origin.txt normally stores installation directory
                    origin_dir = (
                        os.path.dirname(norm_origin)
                        if norm_origin.lower().endswith(".exe")
                        else norm_origin
                    )
                    key = origin_dir.lower()
                    mapping.setdefault(key, []).append(_norm(profile_dir))
            except Exception:
                continue
    except Exception:
        pass

    return mapping


def _find_exe_in_dir(directory: str) -> Optional[str]:
    for candidate in ("terminal64.exe", "terminal.exe"):
        exe = os.path.join(directory, candidate)
        if os.path.isfile(exe):
            return _norm(exe)
    return None


def _derive_display_name(directory: str, registry_name: Optional[str] = None) -> str:
    if registry_name and registry_name.strip():
        return registry_name.strip()
    folder_name = os.path.basename(_norm(directory)) or directory
    low = folder_name.lower()
    if "metatrader" in low or "mt5" in low:
        return folder_name
    return f"{folder_name} (MT5)"


def discover_installations_and_terminals() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Discovers all MT5 installations and terminal profile instances on Windows.
    Returns (installations, terminals).
    """
    records_by_exe: Dict[str, Dict[str, Any]] = {}

    def register_exe(exe_path: str, source: str, display_name: Optional[str] = None) -> None:
        norm_exe = _norm(exe_path)
        key = norm_exe.lower()
        install_dir = os.path.dirname(norm_exe)
        if key not in records_by_exe:
            records_by_exe[key] = {
                "exe_path": norm_exe,
                "install_dir": install_dir,
                "name": _derive_display_name(install_dir, display_name),
                "sources": [source],
            }
        else:
            if source not in records_by_exe[key]["sources"]:
                records_by_exe[key]["sources"].append(source)
            if display_name and display_name.strip():
                records_by_exe[key]["name"] = display_name.strip()

    # 1. Windows Uninstall Registry Scan
    if sys.platform == "win32":
        try:
            import winreg

            roots = [
                (winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
                (winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
                (
                    winreg.HKEY_LOCAL_MACHINE,
                    r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
                ),
            ]
            for hkey, sub in roots:
                try:
                    k = winreg.OpenKey(hkey, sub)
                    count = winreg.QueryInfoKey(k)[0]
                    for i in range(count):
                        try:
                            sk_name = winreg.EnumKey(k, i)
                            sk = winreg.OpenKey(k, sk_name)
                            dname, _ = winreg.QueryValueEx(sk, "DisplayName")
                            if "metatrader" not in dname.lower() and "mt5" not in dname.lower():
                                continue
                            loc = None
                            try:
                                loc, _ = winreg.QueryValueEx(sk, "InstallLocation")
                            except Exception:
                                pass
                            if not loc:
                                try:
                                    icon_val, _ = winreg.QueryValueEx(sk, "DisplayIcon")
                                    icon_clean = str(icon_val).split(",")[0].strip().strip('"')
                                    if icon_clean.lower().endswith(".exe"):
                                        loc = os.path.dirname(icon_clean)
                                except Exception:
                                    pass
                            if loc and os.path.isdir(loc):
                                exe = _find_exe_in_dir(loc)
                                if exe:
                                    register_exe(exe, "registry", dname)
                        except Exception:
                            continue
                except Exception:
                    continue
        except Exception:
            pass

    # 2. Standard Program Directories
    candidate_dirs = [
        r"C:\Program Files",
        r"C:\Program Files (x86)",
        os.path.expandvars(r"%LOCALAPPDATA%\Programs"),
    ]
    for base_dir in candidate_dirs:
        if not os.path.isdir(base_dir):
            continue
        try:
            for folder in os.listdir(base_dir):
                fp = os.path.join(base_dir, folder)
                if os.path.isdir(fp):
                    exe = _find_exe_in_dir(fp)
                    if exe:
                        register_exe(exe, "program_dirs")
        except Exception:
            continue

    # 3. %APPDATA%\MetaQuotes\Terminal\*\origin.txt Mappings (catches custom paths like D:\Exness)
    appdata_profiles = _scan_appdata_profiles()
    for origin_dir_lower, _profile_dirs in appdata_profiles.items():
        if os.path.isdir(origin_dir_lower):
            exe = _find_exe_in_dir(origin_dir_lower)
            if exe:
                register_exe(exe, "appdata_origin")

    # 4. Currently Running MT5 Processes
    running_map = _get_running_terminal_processes()
    for exe_lower in running_map.keys():
        if os.path.isfile(exe_lower):
            register_exe(exe_lower, "running_process")

    # Build normalized installations + terminal instances list
    installations: List[Dict[str, Any]] = []
    terminals: List[Dict[str, Any]] = []

    for exe_lower in sorted(records_by_exe.keys(), key=lambda k: records_by_exe[k]["name"].lower()):
        rec = records_by_exe[exe_lower]
        install_dir = rec["install_dir"]
        pids = running_map.get(exe_lower, [])
        is_running = len(pids) > 0

        profile_dirs = appdata_profiles.get(install_dir.lower(), [])
        portable_mql = os.path.isdir(os.path.join(install_dir, "MQL5"))
        portable_ini = os.path.isfile(os.path.join(install_dir, "config", "common.ini"))
        is_portable_dir = portable_mql and portable_ini

        installations.append(
            {
                "name": rec["name"],
                "install_dir": install_dir,
                "exe_path": rec["exe_path"],
                "profile_count": len(profile_dirs) + (1 if is_portable_dir and not profile_dirs else 0),
                "is_running": is_running,
                "sources": rec["sources"],
            }
        )

        if profile_dirs:
            for idx, data_dir in enumerate(profile_dirs):
                suffix = f" ({os.path.basename(data_dir)[:8]})" if len(profile_dirs) > 1 else ""
                terminals.append(
                    {
                        "id": _make_terminal_id(rec["exe_path"], data_dir),
                        "name": f"{rec['name']}{suffix}",
                        "installation_name": rec["name"],
                        "install_dir": install_dir,
                        "exe_path": rec["exe_path"],
                        "data_path": data_dir,
                        "is_portable": False,
                        "is_running": is_running,
                        "pids": pids,
                        "profile_index": idx,
                        "sources": rec["sources"],
                    }
                )
        elif is_portable_dir:
            terminals.append(
                {
                    "id": _make_terminal_id(rec["exe_path"], install_dir),
                    "name": f"{rec['name']} [Portable]",
                    "installation_name": rec["name"],
                    "install_dir": install_dir,
                    "exe_path": rec["exe_path"],
                    "data_path": install_dir,
                    "is_portable": True,
                    "is_running": is_running,
                    "pids": pids,
                    "profile_index": 0,
                    "sources": rec["sources"],
                }
            )
        else:
            terminals.append(
                {
                    "id": _make_terminal_id(rec["exe_path"], None),
                    "name": rec["name"],
                    "installation_name": rec["name"],
                    "install_dir": install_dir,
                    "exe_path": rec["exe_path"],
                    "data_path": None,
                    "is_portable": False,
                    "is_running": is_running,
                    "pids": pids,
                    "profile_index": 0,
                    "sources": rec["sources"],
                }
            )

    return installations, terminals
