#!/usr/bin/env python3
"""
Institutional MetaTrader 5 Offline Auto-Sync & Multi-Terminal Discovery Engine
QuantEdge Analytics Platform
"""

import sys
import os
import json
import argparse
import datetime
import winreg
from typing import List, Dict, Any, Optional
from mt5_window_utils import initialize_mt5_minimized

try:
    import MetaTrader5 as mt5
except ImportError:
    mt5 = None


def get_installed_terminals() -> List[Dict[str, Any]]:
    """
    Scans the Windows Registry and standard installation paths
    to detect all installed MetaTrader 5 terminal instances.
    """
    detected: Dict[str, Dict[str, Any]] = {}

    def add_terminal(path: str, label_hint: str = "", source: str = "detected"):
        clean_path = os.path.normpath(path)
        if not os.path.isfile(clean_path):
            return
        if not clean_path.lower().endswith("terminal64.exe"):
            return
        if clean_path in detected:
            return

        # Derive friendly name based on parent folder name
        dir_name = os.path.basename(os.path.dirname(clean_path))
        label = dir_name or label_hint or "MetaTrader 5"

        is_stock = (clean_path.lower() == r"c:\program files\metatrader 5\terminal64.exe")
        if "exness" in dir_name.lower():
            label = "MetaTrader 5 EXNESS"
        elif "vt markets" in dir_name.lower():
            label = "VT Markets MT5"

        detected[clean_path] = {
            "id": f"term-{abs(hash(clean_path)) % 10000000}",
            "label": label,
            "path": clean_path,
            "isPrimary": is_stock,
            "source": source
        }

    # 1. Check Standard Program Files Locations
    candidate_dirs = [
        r"C:\Program Files\MetaTrader 5",
        r"C:\Program Files\MetaTrader 5 EXNESS",
        r"C:\Program Files\VT Markets (Pty) MT5 Terminal",
        os.path.expandvars(r"%LOCALAPPDATA%\Programs"),
        r"C:\Program Files",
        r"C:\Program Files (x86)"
    ]

    for base in candidate_dirs:
        if not os.path.isdir(base):
            continue

        # Direct terminal64 check
        direct_exe = os.path.join(base, "terminal64.exe")
        if os.path.isfile(direct_exe):
            add_terminal(direct_exe, os.path.basename(base), "standard_dir")

        # Subdirectory scan for MT5 terminals
        try:
            for item in os.listdir(base):
                sub = os.path.join(base, item)
                if os.path.isdir(sub) and ("metatrader" in item.lower() or "mt5" in item.lower() or "terminal" in item.lower()):
                    sub_exe = os.path.join(sub, "terminal64.exe")
                    if os.path.isfile(sub_exe):
                        add_terminal(sub_exe, item, "sub_dir")
        except Exception:
            pass

    # 2. Check Windows Uninstall Registry Keys
    reg_roots = [
        (winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall")
    ]

    for root, subkey in reg_roots:
        try:
            with winreg.OpenKey(root, subkey) as key:
                for i in range(winreg.QueryInfoKey(key)[0]):
                    try:
                        kname = winreg.EnumKey(key, i)
                        with winreg.OpenKey(key, kname) as app_key:
                            dname, _ = winreg.QueryValueEx(app_key, "DisplayName")
                            if "metatrader" in str(dname).lower() or "mt5" in str(dname).lower():
                                try:
                                    iloc, _ = winreg.QueryValueEx(app_key, "InstallLocation")
                                    if iloc:
                                        exe_path = os.path.join(iloc, "terminal64.exe")
                                        if os.path.isfile(exe_path):
                                            add_terminal(exe_path, str(dname), "registry")
                                except Exception:
                                    pass
                    except Exception:
                        continue
        except Exception:
            pass

    # Ensure at least one terminal is primary if detected
    terminal_list = list(detected.values())
    has_primary = any(t.get("isPrimary") for t in terminal_list)
    if terminal_list and not has_primary:
        terminal_list[0]["isPrimary"] = True

    return terminal_list


def inspect_terminal_info(path: str) -> Dict[str, Any]:
    """
    Connects to the specified terminal path and retrieves live account status.
    """
    if mt5 is None:
        return {"success": False, "error": "MetaTrader5 Python package is not installed."}

    clean_path = os.path.normpath(path)
    if not os.path.isfile(clean_path):
        return {"success": False, "error": f"Terminal executable not found at: {clean_path}"}

    init_ok = initialize_mt5_minimized(mt5, path=clean_path)
    if not init_ok:
        err = mt5.last_error()
        return {
            "success": False,
            "error": f"Failed to initialize terminal. Error: {err}. Please ensure the terminal is running or accessible."
        }

    try:
        info = mt5.account_info()
        if info is None:
            err = mt5.last_error()
            return {
                "success": False,
                "error": f"No active account logged in or terminal is initializing. Error: {err}"
            }

        total_deals = mt5.history_deals_total(datetime.datetime(2000, 1, 1), datetime.datetime.now())
        if total_deals is None:
            total_deals = 0

        # Construct sanitized broker name and account label
        broker_clean = info.company.strip()
        account_id = f"{broker_clean} - {info.login}"

        return {
            "success": True,
            "account": {
                "login": info.login,
                "name": info.name,
                "company": info.company,
                "server": info.server,
                "currency": info.currency,
                "balance": float(info.balance),
                "equity": float(info.equity),
                "leverage": int(info.leverage),
                "accountId": account_id
            },
            "totalDeals": total_deals,
            "terminalPath": clean_path
        }
    finally:
        mt5.shutdown()


def sync_trade_history(path: str, since_ts: Optional[str] = None, full_sync: bool = False) -> Dict[str, Any]:
    """
    Extracts deal history from the terminal, reconstructs closed positions
    by pairing entry and exit deals, and outputs normalized trades.
    """
    if mt5 is None:
        return {"success": False, "error": "MetaTrader5 package not installed."}

    clean_path = os.path.normpath(path)
    if not os.path.isfile(clean_path):
        return {"success": False, "error": f"Terminal executable not found: {clean_path}"}

    init_ok = initialize_mt5_minimized(mt5, path=clean_path)
    if not init_ok:
        return {"success": False, "error": f"Failed to initialize MT5 at {clean_path}: {mt5.last_error()}"}

    try:
        acc_info = mt5.account_info()
        if acc_info is None:
            return {"success": False, "error": f"Terminal is not logged into an active account: {mt5.last_error()}"}

        # Date range determination:
        # MT5 local SQLite queries take ~1.6 ms. We query from inception (2000-01-01) so all historical
        # balance operations (deposits/withdrawals) and full position lifecycles are always captured.
        from_date = datetime.datetime(2000, 1, 1)
        to_date = datetime.datetime.now() + datetime.timedelta(days=1)
        deals = mt5.history_deals_get(from_date, to_date)

        if deals is None:
            return {
                "success": True,
                "account": {
                    "login": acc_info.login,
                    "company": acc_info.company,
                    "server": acc_info.server,
                    "currency": acc_info.currency,
                    "balance": float(acc_info.balance),
                    "equity": float(acc_info.equity),
                    "accountId": f"{acc_info.company.strip()} - {acc_info.login}"
                },
                "trades": [],
                "count": 0
            }

        # Reconstruct closed trades by grouping deals by position_id
        # In MT5:
        # DEAL_ENTRY_IN (0): Position Open
        # DEAL_ENTRY_OUT (1): Position Close
        # DEAL_ENTRY_INOUT (2): Position Reverse
        # DEAL_ENTRY_OUT_BY (3): Closed by opposite
        positions_in: Dict[int, Any] = {}
        reconstructed_trades = []
        balance_operations = []

        for d in deals:
            deal_type = getattr(d, 'type', 0)
            is_balance_deal = (d.position_id == 0) or (deal_type == getattr(mt5, 'DEAL_TYPE_BALANCE', 2)) or (deal_type == getattr(mt5, 'DEAL_TYPE_CREDIT', 3))

            if is_balance_deal:
                profit_val = round(float(d.profit), 2)
                comm_val = round(float(getattr(d, 'commission', 0.0)), 2)
                net_val = profit_val + comm_val
                if net_val != 0.0:
                    deal_time_dt = datetime.datetime.fromtimestamp(d.time)
                    op_type = "DEPOSIT" if net_val >= 0 else "WITHDRAWAL"
                    clean_comment = (d.comment or "").replace(",", ";")
                    balance_operations.append({
                        "Ticket": str(d.ticket),
                        "DealTicket": str(d.ticket),
                        "PositionId": f"BAL-{d.ticket}",
                        "Symbol": "BALANCE",
                        "Type": op_type,
                        "Lots": 0.0,
                        "OpenTime": deal_time_dt.strftime("%Y-%m-%d %H:%M:%S"),
                        "CloseTime": deal_time_dt.strftime("%Y-%m-%d %H:%M:%S"),
                        "OpenPrice": 0.0,
                        "ClosePrice": 0.0,
                        "SL": 0.0,
                        "TP": 0.0,
                        "Commission": 0.0,
                        "Swap": 0.0,
                        "Profit": net_val,
                        "Comment": clean_comment or op_type.capitalize(),
                        "isBalanceOperation": True
                    })
                continue

            pos_id = d.position_id
            entry_type = d.entry
            if entry_type == mt5.DEAL_ENTRY_IN:
                # Save entry deal for this position
                if pos_id not in positions_in:
                    positions_in[pos_id] = d
                else:
                    pass
            elif entry_type in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, getattr(mt5, 'DEAL_ENTRY_OUT_BY', 3)):
                # Exit deal! Pair with entry
                in_deal = positions_in.get(pos_id)

                if in_deal is not None:
                    open_time_dt = datetime.datetime.fromtimestamp(in_deal.time)
                    open_price = float(in_deal.price)
                    in_vol = float(in_deal.volume)
                    out_vol = float(d.volume)
                    # Allocate proportional share of entry commission to this partial exit
                    entry_comm_share = (float(in_deal.commission) * (out_vol / in_vol)) if in_vol > 0 else 0.0
                    comm = entry_comm_share + float(d.commission)
                    direction = "BUY" if in_deal.type == mt5.DEAL_TYPE_BUY else "SELL"
                else:
                    # Fallback if entry was outside the query window: query deals for this specific position
                    pos_deals = mt5.history_deals_get(position=pos_id)
                    found_in = None
                    if pos_deals:
                        for pd in pos_deals:
                            if pd.entry == mt5.DEAL_ENTRY_IN:
                                found_in = pd
                                break
                    if found_in is not None:
                        open_time_dt = datetime.datetime.fromtimestamp(found_in.time)
                        open_price = float(found_in.price)
                        in_vol = float(found_in.volume)
                        out_vol = float(d.volume)
                        entry_comm_share = (float(found_in.commission) * (out_vol / in_vol)) if in_vol > 0 else 0.0
                        comm = entry_comm_share + float(d.commission)
                        direction = "BUY" if found_in.type == mt5.DEAL_TYPE_BUY else "SELL"
                    else:
                        open_time_dt = datetime.datetime.fromtimestamp(d.time)
                        open_price = float(d.price)
                        comm = float(d.commission)
                        direction = "SELL" if d.type == mt5.DEAL_TYPE_BUY else "BUY"

                close_time_dt = datetime.datetime.fromtimestamp(d.time)

                clean_comment = (d.comment or "").replace(",", ";")

                reconstructed_trades.append({
                    "Ticket": str(pos_id),
                    "DealTicket": str(d.ticket),
                    "PositionId": str(pos_id),
                    "Symbol": str(d.symbol).upper(),
                    "Type": direction,
                    "Lots": round(float(d.volume), 2),
                    "OpenTime": open_time_dt.strftime("%Y-%m-%d %H:%M:%S"),
                    "CloseTime": close_time_dt.strftime("%Y-%m-%d %H:%M:%S"),
                    "OpenPrice": open_price,
                    "ClosePrice": float(d.price),
                    "SL": float(d.sl) if hasattr(d, 'sl') else 0.0,
                    "TP": float(d.tp) if hasattr(d, 'tp') else 0.0,
                    "Commission": round(comm, 2),
                    "Swap": round(float(d.swap), 2),
                    "Profit": round(float(d.profit), 2),
                    "Comment": clean_comment,
                    "isBalanceOperation": False
                })

        # Sort trades chronologically by CloseTime
        reconstructed_trades.sort(key=lambda t: t["CloseTime"])
        balance_operations.sort(key=lambda b: b["CloseTime"])

        # Calculate trades net P&L and balance operations net
        trades_net_pnl = sum(t["Profit"] + t["Commission"] + t["Swap"] for t in reconstructed_trades)
        balance_ops_net = sum(b["Profit"] for b in balance_operations)
        calculated_pre_history_balance = round(float(acc_info.balance) - (trades_net_pnl + balance_ops_net), 2)

        # Starting balance resolution:
        # If the history begins with an initial deposit (calculated_pre_history_balance near 0),
        # that initial deposit is the funded starting balance.
        # Otherwise, if history was pruned before recorded deals, the calculated pre-history balance is the starting balance.
        initial_deposit = balance_operations[0]["Profit"] if (balance_operations and balance_operations[0]["Type"] == "DEPOSIT") else 0.0
        if calculated_pre_history_balance <= 0.01 and initial_deposit > 0:
            resolved_starting_balance = round(initial_deposit, 2)
        elif calculated_pre_history_balance > 0.01:
            resolved_starting_balance = calculated_pre_history_balance
        else:
            resolved_starting_balance = round(float(acc_info.balance), 2)

        return {
            "success": True,
            "account": {
                "login": acc_info.login,
                "name": acc_info.name,
                "company": acc_info.company,
                "server": acc_info.server,
                "currency": acc_info.currency,
                "balance": float(acc_info.balance),
                "equity": float(acc_info.equity),
                "startingBalance": resolved_starting_balance,
                "accountId": f"{acc_info.company.strip()} - {acc_info.login}"
            },
            "trades": reconstructed_trades,
            "balanceOperations": balance_operations,
            "count": len(reconstructed_trades),
            "balanceOpsCount": len(balance_operations)
        }
    finally:
        mt5.shutdown()


def main():
    parser = argparse.ArgumentParser(description="QuantEdge MT5 Sync Engine")
    parser.add_argument("--action", required=True, choices=["scan", "info", "sync"], help="Action to execute")
    parser.add_argument("--path", default="", help="Path to terminal64.exe")
    parser.add_argument("--since", default="", help="Timestamp filter for incremental delta sync (YYYY-MM-DD HH:MM:SS)")
    parser.add_argument("--full", action="store_true", help="Perform full historical rebuild")

    args = parser.parse_args()

    if args.action == "scan":
        terminals = get_installed_terminals()
        print(json.dumps({"success": True, "terminals": terminals}))
    elif args.action == "info":
        if not args.path:
            print(json.dumps({"success": False, "error": "Terminal executable --path is required for info action."}))
            sys.exit(1)
        res = inspect_terminal_info(args.path)
        print(json.dumps(res))
    elif args.action == "sync":
        if not args.path:
            print(json.dumps({"success": False, "error": "Terminal executable --path is required for sync action."}))
            sys.exit(1)
        res = sync_trade_history(args.path, args.since, args.full)
        print(json.dumps(res))


if __name__ == "__main__":
    main()
