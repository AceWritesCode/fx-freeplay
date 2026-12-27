"""
account_discovery.py — Read-only account enumeration and explicit authentication.

Uses MetaTrader5.initialize(path=target_exe) for the live authenticated account
and reads non-sensitive local terminal metadata (common.ini and bases/<server>).

Security rules:
- Never saves, writes, decrypts, logs, or returns account passwords.
- Holds optional password argument in memory strictly during authenticate_account().
- Verifies actual returned login ID and broker server after every login call.
"""

import os
import re
import threading
from typing import Any, Dict, List, Optional, Set, Tuple
from mt5_window_utils import initialize_mt5_minimized

IGNORE_SERVER_FOLDERS = {"default", "custom", "chats", "signals"}


def _read_common_ini(data_path: str) -> Tuple[Optional[int], Optional[str]]:
    common_ini = os.path.join(data_path, "config", "common.ini")
    if not os.path.isfile(common_ini):
        return None, None

    login: Optional[int] = None
    server: Optional[str] = None
    try:
        with open(common_ini, "r", encoding="utf-16", errors="ignore") as fp:
            for line in fp:
                stripped = line.strip()
                if stripped.startswith("Login="):
                    val = stripped.split("=", 1)[1].strip()
                    if val.isdigit():
                        login = int(val)
                elif stripped.startswith("Server="):
                    val = stripped.split("=", 1)[1].strip()
                    if val:
                        server = val
    except Exception:
        pass
    return login, server


def _scan_bases_accounts(data_path: str) -> Tuple[Set[Tuple[int, str]], List[str]]:
    bases_dir = os.path.join(data_path, "bases")
    discovered: Set[Tuple[int, str]] = set()
    servers: List[str] = []
    if not os.path.isdir(bases_dir):
        return discovered, servers

    try:
        for item in os.listdir(bases_dir):
            server_path = os.path.join(bases_dir, item)
            if not os.path.isdir(server_path) or item.lower() in IGNORE_SERVER_FOLDERS:
                continue

            servers.append(item)

            mail_dir = os.path.join(server_path, "mail")
            if os.path.isdir(mail_dir):
                try:
                    for mf in os.listdir(mail_dir):
                        m = re.match(r"mail-(\d+)\.dat$", mf, re.IGNORECASE)
                        if m:
                            discovered.add((int(m.group(1)), item))
                except Exception:
                    pass

            trades_dir = os.path.join(server_path, "trades")
            if os.path.isdir(trades_dir):
                try:
                    for tf in os.listdir(trades_dir):
                        if tf.isdigit():
                            discovered.add((int(tf), item))
                except Exception:
                    pass
    except Exception:
        pass

    return discovered, sorted(servers)


def _format_live_account(a_info: Any, broker_connected: bool) -> Dict[str, Any]:
    trade_mode_val = getattr(a_info, "trade_mode", None)
    if trade_mode_val == 2:
        trade_mode = "Real"
    elif trade_mode_val == 0:
        trade_mode = "Demo"
    elif trade_mode_val == 1:
        trade_mode = "Contest"
    else:
        trade_mode = None

    return {
        "login": int(a_info.login),
        "server": str(getattr(a_info, "server", "") or ""),
        "company": getattr(a_info, "company", None),
        "name": getattr(a_info, "name", None),
        "currency": getattr(a_info, "currency", None),
        "leverage": getattr(a_info, "leverage", None),
        "trade_mode": trade_mode,
        "is_connected": bool(broker_connected),
        "is_authenticated": bool(broker_connected),
        "source": "live_mt5_api",
    }


def _collect_accounts_and_servers(
    live_account: Optional[Dict[str, Any]],
    resolved_data_path: Optional[str],
) -> Tuple[List[Dict[str, Any]], List[str]]:
    accounts: List[Dict[str, Any]] = []
    seen: Set[Tuple[int, str]] = set()
    servers_set: Set[str] = set()

    if live_account:
        accounts.append(live_account)
        seen.add((live_account["login"], live_account["server"]))
        if live_account.get("server"):
            servers_set.add(live_account["server"])

    if resolved_data_path and os.path.isdir(resolved_data_path):
        ini_login, ini_server = _read_common_ini(resolved_data_path)
        if ini_server:
            servers_set.add(ini_server)
        if ini_login and ini_server and (ini_login, ini_server) not in seen:
            accounts.append(
                {
                    "login": ini_login,
                    "server": ini_server,
                    "company": None,
                    "name": None,
                    "currency": None,
                    "leverage": None,
                    "trade_mode": None,
                    "is_connected": False,
                    "is_authenticated": False,
                    "source": "common_ini",
                }
            )
            seen.add((ini_login, ini_server))

        discovered_pairs, base_servers = _scan_bases_accounts(resolved_data_path)
        for srv in base_servers:
            servers_set.add(srv)

        for hist_login, hist_server in sorted(
            discovered_pairs, key=lambda x: (x[1], x[0])
        ):
            if (hist_login, hist_server) not in seen:
                accounts.append(
                    {
                        "login": hist_login,
                        "server": hist_server,
                        "company": None,
                        "name": None,
                        "currency": None,
                        "leverage": None,
                        "trade_mode": None,
                        "is_connected": False,
                        "is_authenticated": False,
                        "source": "local_metadata",
                    }
                )
                seen.add((hist_login, hist_server))

    return accounts, sorted(servers_set)


def inspect_terminal_and_accounts(
    target_exe: str, data_path: Optional[str] = None
) -> Dict[str, Any]:
    """
    Verifies a specific MT5 terminal executable and inspects its currently
    authenticated live account plus non-sensitive local terminal metadata.
    """
    if not target_exe or not os.path.isfile(target_exe):
        return {
            "success": False,
            "error": "Selected terminal executable was not found.",
            "terminal_verified": False,
            "broker_connected": False,
            "data_path": data_path,
            "accounts": [],
            "active_account": None,
            "known_servers": [],
        }

    try:
        import MetaTrader5 as mt5
    except Exception as imp_err:
        return {
            "success": False,
            "error": f"MetaTrader5 Python library is unavailable: {imp_err}",
            "terminal_verified": False,
            "broker_connected": False,
            "data_path": data_path,
            "accounts": [],
            "active_account": None,
            "known_servers": [],
        }

    terminal_verified = False
    broker_connected = False
    resolved_data_path = data_path
    init_error: Optional[str] = None
    live_account: Optional[Dict[str, Any]] = None

    initialized = False
    try:
        initialized = bool(initialize_mt5_minimized(mt5, path=target_exe, timeout=10000))
        if not initialized:
            err_code, err_desc = mt5.last_error()
            init_error = f"MT5 initialize failed ({err_code}): {err_desc}"
        else:
            terminal_verified = True
            t_info = mt5.terminal_info()
            a_info = mt5.account_info()

            if t_info:
                if getattr(t_info, "data_path", None):
                    resolved_data_path = t_info.data_path
                broker_connected = bool(getattr(t_info, "connected", False))

            if a_info and getattr(a_info, "login", None) and broker_connected:
                live_account = _format_live_account(a_info, broker_connected)
            elif terminal_verified and not init_error:
                init_error = (
                    "Terminal initialized, but no active broker account is currently connected."
                )
    except Exception as exc:
        init_error = f"Failed verifying MT5 terminal: {exc}"
    finally:
        if initialized:
            try:
                mt5.shutdown()
            except Exception:
                pass

    accounts, known_servers = _collect_accounts_and_servers(
        live_account, resolved_data_path
    )

    return {
        "success": terminal_verified and live_account is not None,
        "error": init_error if not live_account else None,
        "terminal_verified": terminal_verified,
        "broker_connected": broker_connected,
        "data_path": resolved_data_path,
        "accounts": accounts,
        "active_account": live_account,
        "known_servers": known_servers,
    }


def _map_mt5_auth_error(code: int, desc: str, has_password: bool) -> Tuple[str, str, bool]:
    desc_lower = (desc or "").lower()

    if code == -6 or "auth" in desc_lower or "authorization failed" in desc_lower:
        if not has_password:
            return (
                "PASSWORD_REQUIRED",
                "Credentials are required to activate this account. Enter your trading password.",
                True,
            )
        return (
            "INVALID_PASSWORD",
            "Authentication rejected by the broker server. Check the login ID, server, and password.",
            True,
        )

    if code == -10004 or "ipc connect failed" in desc_lower or "no connection" in desc_lower:
        return (
            "SERVER_UNAVAILABLE",
            "Unable to reach the broker trading server. Ensure the server name is valid and internet is active.",
            False,
        )

    if code == -10005 or "timeout" in desc_lower:
        return (
            "NETWORK_TIMEOUT",
            "Timed out waiting for the MT5 terminal and broker server to respond.",
            False,
        )

    if "disabled" in desc_lower or "closed" in desc_lower:
        return (
            "ACCOUNT_DISABLED",
            "This trading account appears to be disabled or closed by the broker.",
            False,
        )

    if code == -2 or "invalid params" in desc_lower:
        return (
            "INVALID_PARAMS",
            "Invalid login ID or broker server parameter provided.",
            False,
        )

    return (
        "AUTH_FAILED",
        f"Authentication failed: {desc or 'Unknown MT5 error'} (code {code})",
        not has_password,
    )


def authenticate_terminal_account(
    target_exe: str,
    login: int,
    server: str,
    password: Optional[str] = None,
    data_path: Optional[str] = None,
    timeout: float = 15.0,
) -> Dict[str, Any]:
    """
    Authenticates a specific MT5 account on `target_exe` using MT5 Python API.
    Password (if supplied) is kept solely in memory during the call and never logged.
    """
    if not target_exe or not os.path.isfile(target_exe):
        return {
            "success": False,
            "error_code": "TERMINAL_NOT_FOUND",
            "error_message": "Selected MetaTrader 5 terminal executable was not found.",
            "requires_password": False,
        }

    try:
        login_id = int(login)
        if login_id <= 0:
            raise ValueError("Login must be positive")
    except (TypeError, ValueError):
        return {
            "success": False,
            "error_code": "INVALID_PARAMS",
            "error_message": "Account login ID must be a positive numeric value.",
            "requires_password": False,
        }

    server_clean = (server or "").strip()
    if not server_clean:
        return {
            "success": False,
            "error_code": "INVALID_SERVER",
            "error_message": "Please specify a valid broker server name.",
            "requires_password": False,
        }

    try:
        import MetaTrader5 as mt5
    except Exception as imp_err:
        return {
            "success": False,
            "error_code": "MT5_PACKAGE_MISSING",
            "error_message": f"MetaTrader5 Python library is unavailable: {imp_err}",
            "requires_password": False,
        }

    has_password = bool(password and password.strip())
    result_box: Dict[str, Any] = {
        "success": False,
        "a_info": None,
        "t_info": None,
        "last_error": None,
        "exception": None,
        "restored_live": None,
        "restored_data_path": data_path,
    }

    def auth_worker() -> None:
        initialized = False
        prev_session: Optional[Tuple[int, str]] = None
        try:
            # First attach to inspect whether a session is already active or preserved
            attached = bool(mt5.initialize(path=target_exe, timeout=8000))
            if attached:
                initialized = True
                cur_t = mt5.terminal_info()
                cur_a = mt5.account_info()
                if cur_t and getattr(cur_t, "data_path", None):
                    result_box["restored_data_path"] = cur_t.data_path
                if (
                    cur_t
                    and cur_a
                    and bool(getattr(cur_t, "connected", False))
                    and int(getattr(cur_a, "login", 0) or 0) > 0
                ):
                    cur_login = int(getattr(cur_a, "login", 0) or 0)
                    cur_server = str(getattr(cur_a, "server", "") or "").strip()
                    prev_session = (cur_login, cur_server)

                    # Already authenticated & connected to requested account; no reconnect needed
                    if (
                        not has_password
                        and cur_login == login_id
                        and (
                            server_clean.lower() in cur_server.lower()
                            or cur_server.lower() in server_clean.lower()
                        )
                    ):
                        result_box["t_info"] = cur_t
                        result_box["a_info"] = cur_a
                        result_box["last_error"] = (1, "Success")
                        result_box["success"] = True
                        return

                if has_password:
                    login_ok = bool(
                        mt5.login(
                            login=login_id, password=password, server=server_clean, timeout=10000
                        )
                    )
                else:
                    login_ok = bool(
                        mt5.login(login=login_id, server=server_clean, timeout=10000)
                    )
            else:
                if has_password:
                    initialized = bool(
                        mt5.initialize(
                            path=target_exe,
                            login=login_id,
                            password=password,
                            server=server_clean,
                            timeout=10000,
                        )
                    )
                else:
                    initialized = bool(
                        mt5.initialize(
                            path=target_exe,
                            login=login_id,
                            server=server_clean,
                            timeout=10000,
                        )
                    )
                login_ok = initialized

            result_box["last_error"] = mt5.last_error()
            if login_ok:
                result_box["t_info"] = mt5.terminal_info()
                result_box["a_info"] = mt5.account_info()
                result_box["success"] = result_box["a_info"] is not None
                return

            # Attempt failed: if we switched away from a different prior live session,
            # best-effort restore it cleanly using MT5 cached session state so we do not
            # strand the terminal disconnected due to a failed switch/typo.
            if prev_session and prev_session[0] != login_id:
                try:
                    restored = bool(
                        mt5.initialize(
                            path=target_exe,
                            login=prev_session[0],
                            server=prev_session[1],
                            timeout=6000,
                        )
                    )
                    if not restored:
                        mt5.login(login=prev_session[0], server=prev_session[1], timeout=6000)
                    r_t = mt5.terminal_info()
                    r_a = mt5.account_info()
                    if r_t and r_a and bool(getattr(r_t, "connected", False)):
                        result_box["restored_live"] = _format_live_account(r_a, True)
                        if getattr(r_t, "data_path", None):
                            result_box["restored_data_path"] = r_t.data_path
                except Exception:
                    pass
        except Exception as exc:
            result_box["exception"] = str(exc)
        finally:
            if initialized:
                try:
                    mt5.shutdown()
                except Exception:
                    pass

    worker = threading.Thread(target=auth_worker, daemon=True)
    worker.start()
    worker.join(timeout=timeout)

    if worker.is_alive():
        return {
            "success": False,
            "error_code": "NETWORK_TIMEOUT",
            "error_message": "Authentication timed out waiting for the broker trading server.",
            "requires_password": False,
        }

    if result_box["exception"]:
        return {
            "success": False,
            "error_code": "INTERNAL_ERROR",
            "error_message": f"Authentication error: {result_box['exception']}",
            "requires_password": False,
        }

    a_info = result_box["a_info"]
    t_info = result_box["t_info"]
    if not result_box["success"] or a_info is None:
        code, desc = result_box["last_error"] or (-1, "Authentication failed")
        err_code, err_msg, req_pwd = _map_mt5_auth_error(code, str(desc), has_password)
        restored_live = result_box.get("restored_live")
        restored_path = result_box.get("restored_data_path") or data_path
        accounts, known_servers = _collect_accounts_and_servers(restored_live, restored_path)
        return {
            "success": False,
            "error_code": err_code,
            "error_message": err_msg,
            "requires_password": req_pwd,
            "broker_connected": restored_live is not None,
            "accounts": accounts,
            "known_servers": known_servers,
        }

    # Strict identity & connection verification against requested login + server
    returned_login = int(getattr(a_info, "login", 0) or 0)
    returned_server = str(getattr(a_info, "server", "") or "").strip()
    is_connected = bool(t_info and getattr(t_info, "connected", False))

    if returned_login != login_id:
        return {
            "success": False,
            "error_code": "IDENTITY_MISMATCH_LOGIN",
            "error_message": (
                f"Account verification mismatch: terminal reported login {returned_login} "
                f"instead of requested {login_id}."
            ),
            "requires_password": not has_password,
        }

    ret_low = returned_server.lower()
    req_low = server_clean.lower()
    if req_low not in ret_low and ret_low not in req_low:
        return {
            "success": False,
            "error_code": "IDENTITY_MISMATCH_SERVER",
            "error_message": (
                f"Server verification mismatch: terminal connected to '{returned_server}' "
                f"instead of '{server_clean}'."
            ),
            "requires_password": False,
        }

    if not is_connected:
        return {
            "success": False,
            "error_code": "BROKER_DISCONNECTED",
            "error_message": "MT5 account matched, but the terminal is not connected to the broker server.",
            "requires_password": False,
        }

    verified_account = _format_live_account(a_info, True)
    resolved_data_path = getattr(t_info, "data_path", None) or data_path
    accounts, known_servers = _collect_accounts_and_servers(
        verified_account, resolved_data_path
    )

    return {
        "success": True,
        "error_code": None,
        "error_message": None,
        "requires_password": False,
        "terminal_verified": True,
        "broker_connected": True,
        "data_path": resolved_data_path,
        "verified_account": verified_account,
        "accounts": accounts,
        "known_servers": known_servers,
    }
