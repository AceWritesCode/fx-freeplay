"""
data_management.py — Safe database inspection, deletion, and factory reset for FX Freeplay V2.

Operates strictly within the resolved V2 data_root (%APPDATA%\\FX Freeplay\\Data or explicit test
override), preserving all Phase 1 identity, collision protection, and registry consistency guarantees.
"""

from __future__ import annotations

import gc
import os
import shutil
import time
from typing import Any, Dict, List, Optional, Tuple

from .account_db import AccountDatabaseManager
from .database_utils import (
    DatabaseError,
    InvalidIdentityError,
    MissingDatabaseError,
    SymbolNotFoundError,
    db_transaction,
    now_ms,
    open_connection,
    resolve_data_root,
    verify_lightweight,
)
from .environment_db import EnvironmentDatabaseManager
from .ids import IdentityValidationError, normalize_timeframe_id
from .schemas import (
    ASSETS_EXPECTED_INDEXES,
    ASSETS_EXPECTED_TABLES,
    ASSETS_SCHEMA_VERSION,
    ENVIRONMENT_EXPECTED_INDEXES,
    ENVIRONMENT_EXPECTED_TABLES,
    ENVIRONMENT_SCHEMA_VERSION,
    OHLCV_EXPECTED_INDEXES,
    OHLCV_EXPECTED_TABLES,
    OHLCV_SCHEMA_VERSION,
    SOURCES_EXPECTED_INDEXES,
    SOURCES_EXPECTED_TABLES,
    SOURCES_SCHEMA_VERSION,
)

SQLITE_SIDECAR_SUFFIXES = ("-wal", "-shm", "-journal")


def _validate_data_root_safety(data_root: str) -> str:
    if not data_root or not str(data_root).strip():
        raise DatabaseError("Data directory path cannot be empty.", code="SAFETY_VALIDATION_FAILED")

    real_root = os.path.normpath(os.path.realpath(os.path.abspath(data_root)))
    parent = os.path.dirname(real_root)
    if not real_root or parent == real_root:
        raise DatabaseError(
            f"Refusing destructive operation on filesystem root: '{real_root}'.",
            code="SAFETY_VALIDATION_FAILED",
        )

    low = real_root.lower().replace("\\", "/")
    forbidden_exact = (
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
        "c:/users",
        "/usr",
        "/bin",
        "/etc",
        "/var",
        "/home",
        "/",
    )
    if low.rstrip("/") in forbidden_exact:
        raise DatabaseError(
            f"Refusing destructive operation on protected system path: '{real_root}'.",
            code="SAFETY_VALIDATION_FAILED",
        )
    return real_root


def _safe_resolve_within(root_dir: str, candidate: str, *, allow_root: bool = False) -> str:
    safe_root = _validate_data_root_safety(root_dir)
    cand_raw = str(candidate or "").strip()
    if not cand_raw or "\x00" in cand_raw:
        raise DatabaseError("Invalid empty or malformed filesystem path.", code="PATH_TRAVERSAL")

    if os.path.isabs(cand_raw):
        target = os.path.normpath(os.path.realpath(cand_raw))
    else:
        target = os.path.normpath(os.path.realpath(os.path.join(safe_root, cand_raw)))

    try:
        common = os.path.commonpath([safe_root, target])
    except ValueError as exc:
        raise DatabaseError("Path resolves outside FX Freeplay Data directory.", code="PATH_TRAVERSAL") from exc

    if common != safe_root or (not allow_root and target == safe_root):
        raise DatabaseError(
            f"Access denied: target '{cand_raw}' escapes validated data root.",
            code="PATH_TRAVERSAL",
            details={"data_root": safe_root, "candidate": cand_raw},
        )
    return target


def _safe_resolve_account_dir(data_root: str, account_folder: str) -> str:
    folder = str(account_folder or "").strip()
    if not folder or "/" in folder or "\\" in folder or ".." in folder or folder in (".", ".."):
        raise InvalidIdentityError(
            f"Invalid account_folder name rejected: {account_folder!r}",
            details={"account_folder": account_folder},
        )
    accounts_root = os.path.normpath(os.path.realpath(os.path.join(_validate_data_root_safety(data_root), "accounts")))
    acc_dir = _safe_resolve_within(accounts_root, folder, allow_root=False)
    if os.path.dirname(acc_dir) != accounts_root:
        raise DatabaseError("Account directory must reside directly under data_root/accounts.", code="PATH_TRAVERSAL")
    return acc_dir


def _sqlite_size_with_sidecars(db_path: str) -> int:
    total = 0
    for suffix in ("", *SQLITE_SIDECAR_SUFFIXES):
        p = f"{db_path}{suffix}"
        if os.path.isfile(p):
            try:
                total += os.path.getsize(p)
            except OSError:
                pass
    return total


def _checkpoint_and_close_best_effort(db_path: str) -> None:
    if not os.path.isfile(db_path):
        return
    try:
        conn = open_connection(db_path, readonly=False, create_missing=False)
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()
    except Exception:
        pass


def _delete_sqlite_with_sidecars(db_path: str, allowed_root: str) -> Dict[str, Any]:
    safe_db = _safe_resolve_within(allowed_root, db_path, allow_root=False)
    _checkpoint_and_close_best_effort(safe_db)
    gc.collect()

    targets = [f"{safe_db}{suffix}" for suffix in ("", *SQLITE_SIDECAR_SUFFIXES)]
    deleted: List[str] = []
    errors: List[str] = []

    for attempt in range(5):
        errors.clear()
        for t in targets:
            if not os.path.exists(t):
                continue
            try:
                os.remove(t)
                if t not in deleted:
                    deleted.append(t)
            except OSError as exc:
                errors.append(f"{t}: {exc}")
        if not errors:
            break
        gc.collect()
        time.sleep(0.08 * (attempt + 1))

    remaining = [t for t in targets if os.path.exists(t)]
    if remaining:
        raise DatabaseError(
            f"Failed deleting SQLite file(s): {'; '.join(errors) or ', '.join(remaining)}",
            code="DATABASE_DELETE_FAILED",
            details={"db_path": safe_db, "remaining_files": remaining},
        )
    return {"deleted_files": deleted}


class DataManagementService:
    """Cohesive inspection, deletion, and factory-reset backend for FX Freeplay V2."""

    def __init__(self, data_root: Optional[str] = None) -> None:
        self.data_root = resolve_data_root(data_root)
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.account_db = AccountDatabaseManager(data_root=self.data_root)

    # -----------------------------------------------------------------------
    # 1. Database Inspection
    # -----------------------------------------------------------------------

    def _inspect_environment(self) -> Dict[str, Any]:
        env_path = self.env_db.db_path
        exists = os.path.isfile(env_path)
        size_bytes = _sqlite_size_with_sidecars(env_path) if exists else 0

        report: Dict[str, Any] = {
            "db_path": env_path,
            "data_root": self.data_root,
            "exists": exists,
            "file_size_bytes": size_bytes,
            "schema_version": 0,
            "integrity_status": "missing" if not exists else "unknown",
            "status": "missing" if not exists else "unknown",
            "error": None,
            "state": None,
            "terminals": [],
            "accounts": [],
            "workspace_layouts": [],
            "chart_configs": [],
            "database_resources": [],
            "coverage_segments": [],
        }
        if not exists:
            return report

        try:
            conn = open_connection(env_path, readonly=True, create_missing=False)
            try:
                try:
                    ver = verify_lightweight(
                        conn,
                        env_path,
                        ENVIRONMENT_SCHEMA_VERSION,
                        ENVIRONMENT_EXPECTED_TABLES,
                        ENVIRONMENT_EXPECTED_INDEXES,
                    )
                    report["schema_version"] = ver["schema_version"]
                    report["integrity_status"] = ver["check_level"]
                    report["status"] = "ready"
                except DatabaseError as exc:
                    report["schema_version"] = int(exc.details.get("current_version", 0))
                    report["integrity_status"] = "failed"
                    report["status"] = "corrupted" if exc.code == "DATABASE_INTEGRITY_FAILED" else exc.code.lower()
                    report["error"] = exc.message

                tables = {
                    str(r[0])
                    for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                }
                state_row = (
                    conn.execute("SELECT * FROM environment_state WHERE id = 1").fetchone()
                    if "environment_state" in tables
                    else None
                )
                report["state"] = dict(state_row) if state_row else None
                active_term_id = report["state"]["active_terminal_id"] if report["state"] else None

                accounts = (
                    [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM accounts ORDER BY last_connected_at DESC, created_at ASC"
                        ).fetchall()
                    ]
                    if "accounts" in tables
                    else []
                )
                links = (
                    [dict(r) for r in conn.execute("SELECT account_id, terminal_id FROM account_terminals").fetchall()]
                    if "account_terminals" in tables
                    else []
                )
                terminals_raw = (
                    [dict(r) for r in conn.execute("SELECT * FROM terminals ORDER BY last_seen_at DESC").fetchall()]
                    if "terminals" in tables
                    else []
                )
                layouts = (
                    [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM workspace_layouts ORDER BY is_default DESC, created_at ASC"
                        ).fetchall()
                    ]
                    if "workspace_layouts" in tables
                    else []
                )
                charts = (
                    [dict(r) for r in conn.execute("SELECT * FROM chart_configs ORDER BY updated_at DESC").fetchall()]
                    if "chart_configs" in tables
                    else []
                )
                resources = (
                    [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM database_resources ORDER BY db_kind, account_id, timeframe_id"
                        ).fetchall()
                    ]
                    if "database_resources" in tables
                    else []
                )
                coverage = (
                    [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM coverage_segments_registry ORDER BY symbol_name, timeframe_id, range_start_ms"
                        ).fetchall()
                    ]
                    if "coverage_segments_registry" in tables
                    else []
                )

                term_links_map: Dict[str, List[str]] = {}
                for lk in links:
                    term_links_map.setdefault(str(lk["terminal_id"]), []).append(str(lk["account_id"]))
                for acc in accounts:
                    lt = acc.get("last_terminal_id")
                    if lt and str(acc["account_id"]) not in term_links_map.get(str(lt), []):
                        term_links_map.setdefault(str(lt), []).append(str(acc["account_id"]))

                terminals: List[Dict[str, Any]] = []
                for term in terminals_raw:
                    tid = str(term["terminal_id"])
                    linked_accts = term_links_map.get(tid, [])
                    in_use = len(linked_accts) > 0 or (active_term_id == tid)
                    terminals.append(
                        {
                            **term,
                            "linked_account_ids": linked_accts,
                            "in_use": in_use,
                        }
                    )

                report["accounts"] = accounts
                report["terminals"] = terminals
                report["workspace_layouts"] = layouts
                report["chart_configs"] = charts
                report["database_resources"] = resources
                report["coverage_segments"] = coverage
            finally:
                conn.close()
        except DatabaseError as exc:
            report["integrity_status"] = "failed"
            report["status"] = "corrupted"
            report["error"] = exc.message

        return report

    def _inspect_single_account(self, account_row: Dict[str, Any]) -> Dict[str, Any]:
        account_id = str(account_row["account_id"])
        folder = str(account_row["account_folder"])
        paths = self.account_db.get_account_paths(folder)
        acc_dir = paths["account_dir"]

        sources_report: Dict[str, Any] = {
            "db_path": paths["sources_db"],
            "rel_path": paths["sources_rel"],
            "exists": os.path.isfile(paths["sources_db"]),
            "file_size_bytes": _sqlite_size_with_sidecars(paths["sources_db"]),
            "schema_version": 0,
            "integrity_status": "missing" if not os.path.isfile(paths["sources_db"]) else "unknown",
            "status": "missing" if not os.path.isfile(paths["sources_db"]) else "unknown",
            "error": None,
            "data_sources": [],
            "import_operations": [],
        }

        if sources_report["exists"]:
            try:
                conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
                try:
                    ver = verify_lightweight(
                        conn,
                        paths["sources_db"],
                        SOURCES_SCHEMA_VERSION,
                        SOURCES_EXPECTED_TABLES,
                        SOURCES_EXPECTED_INDEXES,
                    )
                    sources_report["schema_version"] = ver["schema_version"]
                    sources_report["integrity_status"] = ver["check_level"]
                    sources_report["status"] = "ready"
                    sources_report["data_sources"] = [
                        dict(r)
                        for r in conn.execute("SELECT * FROM data_sources ORDER BY last_used_at DESC").fetchall()
                    ]
                    sources_report["import_operations"] = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM import_operations ORDER BY started_at DESC LIMIT 50"
                        ).fetchall()
                    ]
                finally:
                    conn.close()
            except DatabaseError as exc:
                sources_report["schema_version"] = int(exc.details.get("current_version", 0))
                sources_report["integrity_status"] = "failed"
                sources_report["status"] = "corrupted" if exc.code == "DATABASE_INTEGRITY_FAILED" else exc.code.lower()
                sources_report["error"] = exc.message

        assets_report: Dict[str, Any] = {
            "db_path": paths["assets_db"],
            "rel_path": paths["assets_rel"],
            "exists": os.path.isfile(paths["assets_db"]),
            "file_size_bytes": _sqlite_size_with_sidecars(paths["assets_db"]),
            "schema_version": 0,
            "integrity_status": "missing" if not os.path.isfile(paths["assets_db"]) else "unknown",
            "status": "missing" if not os.path.isfile(paths["assets_db"]) else "unknown",
            "error": None,
            "symbol_count": 0,
            "symbols": [],
            "coverage_segments": [],
        }

        symbol_id_to_name: Dict[str, str] = {}
        cov_by_sym_tf: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}

        if assets_report["exists"]:
            try:
                conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
                try:
                    ver = verify_lightweight(
                        conn,
                        paths["assets_db"],
                        ASSETS_SCHEMA_VERSION,
                        ASSETS_EXPECTED_TABLES,
                        ASSETS_EXPECTED_INDEXES,
                    )
                    assets_report["schema_version"] = ver["schema_version"]
                    assets_report["integrity_status"] = ver["check_level"]
                    assets_report["status"] = "ready"

                    sym_rows = conn.execute(
                        """
                        SELECT s.*, m.digits, m.point, m.spread, m.currency_base, m.currency_profit
                        FROM symbols s
                        LEFT JOIN symbol_metadata m ON m.symbol_id = s.symbol_id
                        ORDER BY s.symbol_name ASC
                        """
                    ).fetchall()
                    cov_rows = conn.execute(
                        """
                        SELECT cs.*, s.symbol_name
                        FROM coverage_segments cs
                        LEFT JOIN symbols s ON s.symbol_id = cs.symbol_id
                        WHERE cs.account_id = ?
                        ORDER BY s.symbol_name, cs.timeframe_id, cs.range_start_ms
                        """,
                        (account_id,),
                    ).fetchall()

                    symbols_list = [dict(r) for r in sym_rows]
                    cov_list = [dict(r) for r in cov_rows]
                    for sym in symbols_list:
                        symbol_id_to_name[str(sym["symbol_id"])] = str(sym["symbol_name"])
                    for seg in cov_list:
                        cov_by_sym_tf.setdefault((str(seg["symbol_id"]), str(seg["timeframe_id"])), []).append(seg)

                    assets_report["symbols"] = symbols_list
                    assets_report["symbol_count"] = len(symbols_list)
                    assets_report["coverage_segments"] = cov_list
                finally:
                    conn.close()
            except DatabaseError as exc:
                assets_report["schema_version"] = int(exc.details.get("current_version", 0))
                assets_report["integrity_status"] = "failed"
                assets_report["status"] = "corrupted" if exc.code == "DATABASE_INTEGRITY_FAILED" else exc.code.lower()
                assets_report["error"] = exc.message

        # Inspect OHLCV partitions with real candle queries (counts, min/max timestamps, per-symbol breakdown)
        partitions: List[Dict[str, Any]] = []
        account_total_candles = 0
        ohlcv_dir = paths["ohlcv_dir"]
        symbol_totals_map: Dict[str, Dict[str, Any]] = {}

        if os.path.isdir(ohlcv_dir):
            for fname in sorted(os.listdir(ohlcv_dir)):
                if not fname.endswith(".sqlite"):
                    continue
                tf_raw = fname[:-7]
                abs_p = os.path.join(ohlcv_dir, fname)
                rel_p = os.path.join("accounts", folder, "OHLCV", fname)
                p_size = _sqlite_size_with_sidecars(abs_p)

                part_entry: Dict[str, Any] = {
                    "timeframe_id": tf_raw,
                    "db_path": abs_p,
                    "rel_path": rel_p,
                    "file_size_bytes": p_size,
                    "schema_version": 0,
                    "integrity_status": "unknown",
                    "status": "unknown",
                    "error": None,
                    "candle_count": 0,
                    "earliest_ms": None,
                    "latest_ms": None,
                    "symbols": [],
                }

                try:
                    tf_norm = normalize_timeframe_id(tf_raw)
                    part_entry["timeframe_id"] = tf_norm
                    conn = open_connection(abs_p, readonly=True, create_missing=False)
                    try:
                        ver = verify_lightweight(
                            conn,
                            abs_p,
                            OHLCV_SCHEMA_VERSION,
                            OHLCV_EXPECTED_TABLES,
                            OHLCV_EXPECTED_INDEXES,
                        )
                        part_entry["schema_version"] = ver["schema_version"]
                        part_entry["integrity_status"] = ver["check_level"]
                        part_entry["status"] = "ready"

                        agg = conn.execute(
                            """
                            SELECT
                                symbol_id,
                                COUNT(*) AS candle_count,
                                MIN(open_time_ms) AS earliest_ms,
                                MAX(open_time_ms) AS latest_ms
                            FROM ohlcv_candles
                            WHERE account_id = ? AND timeframe_id = ?
                            GROUP BY symbol_id
                            ORDER BY candle_count DESC, symbol_id ASC
                            """,
                            (account_id, tf_norm),
                        ).fetchall()

                        part_total = 0
                        p_earliest: Optional[int] = None
                        p_latest: Optional[int] = None
                        part_symbols: List[Dict[str, Any]] = []

                        for row in agg:
                            sym_id = str(row["symbol_id"])
                            sym_name = symbol_id_to_name.get(sym_id, sym_id)
                            cnt = int(row["candle_count"])
                            c_min = int(row["earliest_ms"]) if row["earliest_ms"] is not None else None
                            c_max = int(row["latest_ms"]) if row["latest_ms"] is not None else None
                            segs = cov_by_sym_tf.get((sym_id, tf_norm), [])
                            is_complete = bool(segs and any(bool(s["is_complete_history"]) for s in segs))

                            part_total += cnt
                            if c_min is not None:
                                p_earliest = c_min if p_earliest is None else min(p_earliest, c_min)
                            if c_max is not None:
                                p_latest = c_max if p_latest is None else max(p_latest, c_max)

                            part_symbols.append(
                                {
                                    "symbol_id": sym_id,
                                    "symbol_name": sym_name,
                                    "timeframe_id": tf_norm,
                                    "candle_count": cnt,
                                    "earliest_ms": c_min,
                                    "latest_ms": c_max,
                                    "is_complete_history": is_complete,
                                    "coverage_segment_count": len(segs),
                                }
                            )

                            sym_agg = symbol_totals_map.setdefault(
                                sym_name,
                                {
                                    "symbol_id": sym_id,
                                    "symbol_name": sym_name,
                                    "total_candles": 0,
                                    "timeframes": [],
                                    "earliest_ms": None,
                                    "latest_ms": None,
                                },
                            )
                            sym_agg["total_candles"] += cnt
                            if tf_norm not in sym_agg["timeframes"]:
                                sym_agg["timeframes"].append(tf_norm)
                            if c_min is not None:
                                sym_agg["earliest_ms"] = (
                                    c_min if sym_agg["earliest_ms"] is None else min(sym_agg["earliest_ms"], c_min)
                                )
                            if c_max is not None:
                                sym_agg["latest_ms"] = (
                                    c_max if sym_agg["latest_ms"] is None else max(sym_agg["latest_ms"], c_max)
                                )

                        part_entry["candle_count"] = part_total
                        part_entry["earliest_ms"] = p_earliest
                        part_entry["latest_ms"] = p_latest
                        part_entry["symbols"] = part_symbols
                        account_total_candles += part_total
                    finally:
                        conn.close()
                except (DatabaseError, IdentityValidationError) as exc:
                    part_entry["integrity_status"] = "failed"
                    part_entry["status"] = "corrupted"
                    part_entry["error"] = str(exc)

                partitions.append(part_entry)

        total_size = (
            sources_report["file_size_bytes"]
            + assets_report["file_size_bytes"]
            + sum(int(p["file_size_bytes"]) for p in partitions)
        )
        db_count = (
            (1 if sources_report["exists"] else 0)
            + (1 if assets_report["exists"] else 0)
            + len(partitions)
        )

        return {
            "account_id": account_id,
            "source_id": account_row.get("source_id"),
            "login": account_row.get("login"),
            "server": account_row.get("server"),
            "company": account_row.get("company"),
            "account_name": account_row.get("account_name"),
            "currency": account_row.get("currency"),
            "leverage": account_row.get("leverage"),
            "trade_mode": account_row.get("trade_mode"),
            "account_folder": folder,
            "folder_path": acc_dir,
            "total_size_bytes": total_size,
            "database_count": db_count,
            "total_candles": account_total_candles,
            "sources_db": sources_report,
            "assets_db": assets_report,
            "ohlcv_partitions": partitions,
            "symbol_datasets": sorted(symbol_totals_map.values(), key=lambda x: x["symbol_name"]),
        }

    def inspect_data_management(self) -> Dict[str, Any]:
        env_report = self._inspect_environment()
        inspected_accounts: List[Dict[str, Any]] = []
        known_folders = set()

        for acc in env_report.get("accounts", []):
            known_folders.add(str(acc["account_folder"]))
            inspected_accounts.append(self._inspect_single_account(acc))

        total_candles = sum(int(a["total_candles"]) for a in inspected_accounts)
        total_partitions = sum(len(a["ohlcv_partitions"]) for a in inspected_accounts)
        total_symbols = sum(len(a["symbol_datasets"]) for a in inspected_accounts)
        total_dbs = (1 if env_report["exists"] else 0) + sum(
            int(a["database_count"]) for a in inspected_accounts
        )
        total_size = int(env_report["file_size_bytes"]) + sum(
            int(a["total_size_bytes"]) for a in inspected_accounts
        )

        # Include orphaned account folders if any exist on disk without env DB registration
        orphaned_folders: List[str] = []
        accounts_root = self.account_db.accounts_root
        if os.path.isdir(accounts_root):
            for entry in sorted(os.listdir(accounts_root)):
                full_entry = os.path.join(accounts_root, entry)
                if os.path.isdir(full_entry) and entry not in known_folders:
                    orphaned_folders.append(entry)

        return {
            "ok": True,
            "success": True,
            "data_root": self.data_root,
            "environment": env_report,
            "accounts": inspected_accounts,
            "orphaned_folders": orphaned_folders,
            "totals": {
                "total_size_bytes": total_size,
                "database_count": total_dbs,
                "total_candles": total_candles,
                "account_count": len(inspected_accounts),
                "partition_count": total_partitions,
                "symbol_dataset_count": total_symbols,
                "terminal_count": len(env_report.get("terminals", [])),
            },
        }

    def _resolve_target_db_path(
        self,
        db_kind: str,
        account_id: Optional[str] = None,
        timeframe_id: Optional[str] = None,
    ) -> Tuple[str, str]:
        """Resolve absolute and relative path for environment, sources, assets, or ohlcv database."""
        db_kind_clean = (db_kind or "").strip().lower()
        if db_kind_clean == "environment":
            return self.env_db.db_path, "environment.sqlite"
        if not account_id:
            raise InvalidIdentityError("account_id is required for account-scoped databases.")
        acc = self._require_registered_account(account_id)
        folder = str(acc["account_folder"])
        paths = self.account_db.get_account_paths(folder)
        if db_kind_clean == "sources":
            return paths["sources_db"], paths["sources_rel"]
        elif db_kind_clean == "assets":
            return paths["assets_db"], paths["assets_rel"]
        elif db_kind_clean == "ohlcv":
            if not timeframe_id:
                raise InvalidIdentityError("timeframe_id is required for OHLCV partition database.")
            canonical_tf, abs_p, rel_p = self.account_db.get_ohlcv_db_path(folder, timeframe_id)
            return abs_p, rel_p
        else:
            raise InvalidIdentityError(f"Unsupported db_kind '{db_kind}'.")

    def inspect_database_tables(
        self,
        db_kind: str,
        account_id: Optional[str] = None,
        timeframe_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Inspect all tables, columns, indexes, foreign keys, and row counts of a database."""
        abs_p, rel_p = self._resolve_target_db_path(db_kind, account_id, timeframe_id)
        if not os.path.isfile(abs_p):
            return {
                "ok": True,
                "success": True,
                "db_kind": db_kind,
                "account_id": account_id,
                "timeframe_id": timeframe_id,
                "db_path": abs_p,
                "rel_path": rel_p,
                "exists": False,
                "file_size_bytes": 0,
                "schema_version": 0,
                "integrity_status": "missing",
                "tables": [],
            }
        size_bytes = _sqlite_size_with_sidecars(abs_p)
        conn = open_connection(abs_p, readonly=True, create_missing=False)
        try:
            ver_row = conn.execute("PRAGMA user_version").fetchone()
            schema_version = int(ver_row[0]) if ver_row else 0

            integ_row = conn.execute("PRAGMA quick_check(1)").fetchone()
            integ_status = str(integ_row[0]) if integ_row else "unknown"

            table_rows = conn.execute(
                "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
            ).fetchall()

            tables_meta: List[Dict[str, Any]] = []
            for trow in table_rows:
                tname = str(trow["name"])
                ttype = str(trow["type"])

                try:
                    cnt_row = conn.execute(f'SELECT COUNT(*) AS cnt FROM "{tname}"').fetchone()
                    rcnt = int(cnt_row["cnt"]) if cnt_row else 0
                except Exception:
                    rcnt = 0

                cols: List[Dict[str, Any]] = []
                col_rows = conn.execute(f'PRAGMA table_info("{tname}")').fetchall()
                for c in col_rows:
                    cols.append({
                        "name": str(c["name"]),
                        "type": str(c["type"]),
                        "notnull": bool(c["notnull"]),
                        "dflt_value": c["dflt_value"],
                        "pk": int(c["pk"]),
                    })

                indexes: List[Dict[str, Any]] = []
                try:
                    idx_rows = conn.execute(f'PRAGMA index_list("{tname}")').fetchall()
                    for idx in idx_rows:
                        iname = str(idx["name"])
                        iinfo_rows = conn.execute(f'PRAGMA index_info("{iname}")').fetchall()
                        icols = [str(r["name"]) for r in iinfo_rows]
                        indexes.append({
                            "name": iname,
                            "unique": bool(idx["unique"]),
                            "origin": str(idx["origin"]) if "origin" in idx.keys() else "c",
                            "columns": icols,
                        })
                except Exception:
                    pass

                foreign_keys: List[Dict[str, Any]] = []
                try:
                    fk_rows = conn.execute(f'PRAGMA foreign_key_list("{tname}")').fetchall()
                    for fk in fk_rows:
                        foreign_keys.append({
                            "id": fk["id"],
                            "table": str(fk["table"]),
                            "from": str(fk["from"]),
                            "to": str(fk["to"]) if fk["to"] else None,
                            "on_update": str(fk["on_update"]),
                            "on_delete": str(fk["on_delete"]),
                        })
                except Exception:
                    pass

                tables_meta.append({
                    "name": tname,
                    "type": ttype,
                    "row_count": rcnt,
                    "columns": cols,
                    "indexes": indexes,
                    "foreign_keys": foreign_keys,
                    "sql": trow["sql"],
                })

            return {
                "ok": True,
                "success": True,
                "db_kind": db_kind,
                "account_id": account_id,
                "timeframe_id": timeframe_id,
                "db_path": abs_p,
                "rel_path": rel_p,
                "exists": True,
                "file_size_bytes": size_bytes,
                "schema_version": schema_version,
                "integrity_status": integ_status,
                "tables": tables_meta,
            }
        finally:
            conn.close()

    def query_table_records(
        self,
        db_kind: str,
        table_name: str,
        account_id: Optional[str] = None,
        timeframe_id: Optional[str] = None,
        page: int = 1,
        page_size: int = 50,
        search: Optional[str] = None,
        sort_column: Optional[str] = None,
        sort_dir: str = "asc",
        filter_symbol_id: Optional[str] = None,
        filter_timestamp_from_ms: Optional[int] = None,
        filter_timestamp_to_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Safely query paginated, searchable, sorted records from an inspected database table."""
        abs_p, rel_p = self._resolve_target_db_path(db_kind, account_id, timeframe_id)
        if not os.path.isfile(abs_p):
            return {
                "ok": True,
                "success": True,
                "table_name": table_name,
                "total_rows": 0,
                "page": page,
                "page_size": page_size,
                "columns": [],
                "rows": [],
            }
        conn = open_connection(abs_p, readonly=True, create_missing=False)
        try:
            tbl_check = conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?",
                (table_name,),
            ).fetchone()
            if not tbl_check:
                raise DatabaseError(f"Table '{table_name}' does not exist in target database.")

            col_rows = conn.execute(f'PRAGMA table_info("{table_name}")').fetchall()
            col_names = [str(c["name"]) for c in col_rows]
            col_types = {str(c["name"]): str(c["type"]).upper() for c in col_rows}

            where_clauses: List[str] = []
            params: List[Any] = []

            if filter_symbol_id and "symbol_id" in col_names:
                where_clauses.append('"symbol_id" = ?')
                params.append(filter_symbol_id)

            ts_col = "open_time_ms" if "open_time_ms" in col_names else ("created_at" if "created_at" in col_names else None)
            if ts_col:
                if filter_timestamp_from_ms is not None:
                    where_clauses.append(f'"{ts_col}" >= ?')
                    params.append(int(filter_timestamp_from_ms))
                if filter_timestamp_to_ms is not None:
                    where_clauses.append(f'"{ts_col}" <= ?')
                    params.append(int(filter_timestamp_to_ms))

            if search and search.strip():
                clean_search = f"%{search.strip()}%"
                search_clauses: List[str] = []
                for cname in col_names:
                    ctype = col_types.get(cname, "")
                    if "TEXT" in ctype or "CHAR" in ctype or "VARCHAR" in ctype or cname in (
                        "symbol_id", "symbol_name", "login", "server", "name", "account_id", "description"
                    ):
                        search_clauses.append(f'"{cname}" LIKE ?')
                        params.append(clean_search)
                if search_clauses:
                    where_clauses.append(f"({' OR '.join(search_clauses)})")

            where_sql = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

            count_sql = f'SELECT COUNT(*) AS cnt FROM "{table_name}"{where_sql}'
            cnt_row = conn.execute(count_sql, params).fetchone()
            total_rows = int(cnt_row["cnt"]) if cnt_row else 0

            sort_dir_clean = "DESC" if str(sort_dir).lower() == "desc" else "ASC"
            if sort_column and sort_column in col_names:
                order_sql = f' ORDER BY "{sort_column}" {sort_dir_clean}'
            elif "open_time_ms" in col_names:
                order_sql = f' ORDER BY "open_time_ms" {sort_dir_clean}'
            elif "created_at" in col_names:
                order_sql = f' ORDER BY "created_at" {sort_dir_clean}'
            elif "started_at" in col_names:
                order_sql = f' ORDER BY "started_at" {sort_dir_clean}'
            elif "id" in col_names:
                order_sql = f' ORDER BY "id" {sort_dir_clean}'
            else:
                order_sql = ""

            page_num = max(1, int(page))
            p_size = max(1, min(200, int(page_size)))
            offset = (page_num - 1) * p_size

            query_sql = f'SELECT * FROM "{table_name}"{where_sql}{order_sql} LIMIT ? OFFSET ?'
            query_params = list(params) + [p_size, offset]

            rows = [dict(r) for r in conn.execute(query_sql, query_params).fetchall()]

            return {
                "ok": True,
                "success": True,
                "table_name": table_name,
                "total_rows": total_rows,
                "page": page_num,
                "page_size": p_size,
                "columns": [
                    {
                        "name": str(c["name"]),
                        "type": str(c["type"]),
                        "notnull": bool(c["notnull"]),
                        "dflt_value": c["dflt_value"],
                        "pk": int(c["pk"]),
                    }
                    for c in col_rows
                ],
                "rows": rows,
            }
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # 2. Active-Operation Safety Guard
    # -----------------------------------------------------------------------

    def _ensure_no_started_imports(self, account_folder: str) -> None:
        paths = self.account_db.get_account_paths(account_folder)
        if not os.path.isfile(paths["sources_db"]):
            return
        try:
            conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
            try:
                rows = conn.execute(
                    "SELECT import_id, symbol_name, timeframe_id FROM import_operations WHERE status = 'started'"
                ).fetchall()
                if rows:
                    first = dict(rows[0])
                    raise DatabaseError(
                        f"Cannot modify account databases while import '{first['import_id']}' is active.",
                        code="ACTIVE_IMPORT_IN_PROGRESS",
                        details={"active_imports": [dict(r) for r in rows]},
                    )
            finally:
                conn.close()
        except MissingDatabaseError:
            return

    def _require_registered_account(self, account_id: str) -> Dict[str, Any]:
        clean_id = str(account_id or "").strip()
        if not clean_id:
            raise InvalidIdentityError("account_id is required.")
        acc = self.env_db.get_account(clean_id)
        if acc is None:
            raise MissingDatabaseError(
                f"Account '{clean_id}' is not registered in environment.sqlite.",
                details={"account_id": clean_id},
            )
        # Rigorous path validation against tampered folder names
        _safe_resolve_account_dir(self.data_root, str(acc["account_folder"]))
        return acc

    # -----------------------------------------------------------------------
    # 3. Safe Delete Functions
    # -----------------------------------------------------------------------

    def delete_timeframe_dataset(self, account_id: str, timeframe_id: str) -> Dict[str, Any]:
        acc = self._require_registered_account(account_id)
        folder = str(acc["account_folder"])
        self._ensure_no_started_imports(folder)

        try:
            tf_norm, ohlcv_abs, _ohlcv_rel = self.account_db.get_ohlcv_db_path(folder, timeframe_id)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        acc_dir = _safe_resolve_account_dir(self.data_root, folder)
        paths = self.account_db.get_account_paths(folder)

        # Read real candle count before deleting for structured reporting
        deleted_candles = 0
        if os.path.isfile(ohlcv_abs):
            try:
                conn = open_connection(ohlcv_abs, readonly=True, create_missing=False)
                try:
                    row = conn.execute(
                        "SELECT COUNT(*) AS cnt FROM ohlcv_candles WHERE account_id = ? AND timeframe_id = ?",
                        (acc["account_id"], tf_norm),
                    ).fetchone()
                    deleted_candles = int(row["cnt"]) if row else 0
                finally:
                    conn.close()
            except DatabaseError:
                pass

            # 1. Delete partition file + sidecars FIRST. If locked, stop before touching registries.
            _delete_sqlite_with_sidecars(ohlcv_abs, acc_dir)

        # 2. Remove authoritative coverage segments for this timeframe
        deleted_coverage = 0
        if os.path.isfile(paths["assets_db"]):
            a_conn = open_connection(paths["assets_db"], create_missing=False)
            try:
                with db_transaction(a_conn, paths["assets_db"]):
                    cur = a_conn.execute(
                        "DELETE FROM coverage_segments WHERE account_id = ? AND timeframe_id = ?",
                        (acc["account_id"], tf_norm),
                    )
                    deleted_coverage = cur.rowcount or 0
            finally:
                a_conn.close()

        # 3. Synchronize environment DB registry & drop deleted partition resource + chart config references
        e_conn = self.env_db._open_verified(readonly=False)
        try:
            with db_transaction(e_conn, self.env_db.db_path):
                e_conn.execute(
                    """
                    DELETE FROM database_resources
                    WHERE account_id = ? AND db_kind = 'ohlcv' AND timeframe_id = ?
                    """,
                    (acc["account_id"], tf_norm),
                )
                e_conn.execute(
                    """
                    DELETE FROM coverage_segments_registry
                    WHERE account_id = ? AND timeframe_id = ?
                    """,
                    (acc["account_id"], tf_norm),
                )
                affected_charts = e_conn.execute(
                    "SELECT chart_id FROM chart_configs WHERE account_id = ? AND timeframe_id = ?",
                    (acc["account_id"], tf_norm),
                ).fetchall()
                affected_ids = [str(r["chart_id"]) for r in affected_charts]
                if affected_ids:
                    placeholders = ",".join("?" for _ in affected_ids)
                    e_conn.execute(
                        f"UPDATE environment_state SET active_chart_id = NULL, updated_at = ? WHERE id = 1 AND active_chart_id IN ({placeholders})",
                        (now_ms(), *affected_ids),
                    )
                    e_conn.execute(
                        f"DELETE FROM chart_configs WHERE chart_id IN ({placeholders})",
                        tuple(affected_ids),
                    )
        finally:
            e_conn.close()

        self.env_db.sync_account_from_authoritative(acc["account_id"], self.account_db)
        return {
            "ok": True,
            "success": True,
            "account_id": acc["account_id"],
            "timeframe_id": tf_norm,
            "deleted_candles": deleted_candles,
            "deleted_coverage_segments": deleted_coverage,
        }

    def delete_symbol_dataset(
        self,
        account_id: str,
        symbol_name: str,
        *,
        preserve_metadata: bool = False,
    ) -> Dict[str, Any]:
        acc = self._require_registered_account(account_id)
        folder = str(acc["account_folder"])
        exact_symbol = str(symbol_name or "").strip()
        if not exact_symbol:
            raise InvalidIdentityError("symbol_name is required.")
        self._ensure_no_started_imports(folder)

        acc_dir = _safe_resolve_account_dir(self.data_root, folder)
        paths = self.account_db.get_account_paths(folder)
        if not os.path.isfile(paths["assets_db"]):
            raise MissingDatabaseError(f"Assets database missing for account '{account_id}'.")

        a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            sym_row = a_conn.execute(
                "SELECT symbol_id, symbol_name FROM symbols WHERE source_id = ? AND symbol_name = ?",
                (acc["source_id"], exact_symbol),
            ).fetchone()
        finally:
            a_conn.close()

        if sym_row is None:
            raise SymbolNotFoundError(
                f"Symbol '{exact_symbol}' does not exist in account '{account_id}'.",
                details={"account_id": account_id, "symbol_name": exact_symbol},
            )
        sym_id = str(sym_row["symbol_id"])

        deleted_candles = 0
        removed_partitions: List[str] = []
        updated_partitions: List[str] = []

        ohlcv_dir = paths["ohlcv_dir"]
        if os.path.isdir(ohlcv_dir):
            for fname in sorted(os.listdir(ohlcv_dir)):
                if not fname.endswith(".sqlite"):
                    continue
                abs_p = os.path.join(ohlcv_dir, fname)
                tf_norm = normalize_timeframe_id(fname[:-7])

                o_conn = open_connection(abs_p, readonly=False, create_missing=False)
                other_count = 0
                sym_count = 0
                try:
                    row_sym = o_conn.execute(
                        "SELECT COUNT(*) AS cnt FROM ohlcv_candles WHERE account_id = ? AND symbol_id = ?",
                        (acc["account_id"], sym_id),
                    ).fetchone()
                    row_other = o_conn.execute(
                        "SELECT COUNT(*) AS cnt FROM ohlcv_candles WHERE account_id = ? AND symbol_id != ?",
                        (acc["account_id"], sym_id),
                    ).fetchone()
                    sym_count = int(row_sym["cnt"]) if row_sym else 0
                    other_count = int(row_other["cnt"]) if row_other else 0

                    if other_count > 0:
                        with db_transaction(o_conn, abs_p):
                            o_conn.execute(
                                "DELETE FROM ohlcv_candles WHERE account_id = ? AND symbol_id = ?",
                                (acc["account_id"], sym_id),
                            )
                            o_conn.execute(
                                "DELETE FROM ohlcv_staging WHERE account_id = ? AND symbol_id = ?",
                                (acc["account_id"], sym_id),
                            )
                            o_conn.execute(
                                "DELETE FROM promoted_imports WHERE account_id = ? AND symbol_id = ?",
                                (acc["account_id"], sym_id),
                            )
                        o_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                        updated_partitions.append(tf_norm)
                finally:
                    o_conn.close()

                deleted_candles += sym_count
                if other_count == 0:
                    _delete_sqlite_with_sidecars(abs_p, acc_dir)
                    removed_partitions.append(tf_norm)

        # Update assets.sqlite AFTER partition cleanup succeeds
        a_write = open_connection(paths["assets_db"], readonly=False, create_missing=False)
        try:
            with db_transaction(a_write, paths["assets_db"]):
                a_write.execute(
                    "DELETE FROM coverage_segments WHERE account_id = ? AND symbol_id = ?",
                    (acc["account_id"], sym_id),
                )
                if not preserve_metadata:
                    a_write.execute(
                        "DELETE FROM symbols WHERE symbol_id = ?",
                        (sym_id,),
                    )
        finally:
            a_write.close()

        # Sync environment.sqlite: drop deleted partitions + clear chart references to deleted symbol
        e_conn = self.env_db._open_verified(readonly=False)
        try:
            with db_transaction(e_conn, self.env_db.db_path):
                for tf_rem in removed_partitions:
                    e_conn.execute(
                        """
                        DELETE FROM database_resources
                        WHERE account_id = ? AND db_kind = 'ohlcv' AND timeframe_id = ?
                        """,
                        (acc["account_id"], tf_rem),
                    )
                affected_sym_charts = e_conn.execute(
                    "SELECT chart_id FROM chart_configs WHERE account_id = ? AND symbol_id = ?",
                    (acc["account_id"], sym_id),
                ).fetchall()
                affected_sym_ids = [str(r["chart_id"]) for r in affected_sym_charts]
                if affected_sym_ids:
                    placeholders = ",".join("?" for _ in affected_sym_ids)
                    e_conn.execute(
                        f"UPDATE environment_state SET active_chart_id = NULL, updated_at = ? WHERE id = 1 AND active_chart_id IN ({placeholders})",
                        (now_ms(), *affected_sym_ids),
                    )
                e_conn.execute(
                    """
                    UPDATE chart_configs
                    SET symbol_id = NULL, symbol_name = NULL, updated_at = ?
                    WHERE account_id = ? AND symbol_id = ?
                    """,
                    (now_ms(), acc["account_id"], sym_id),
                )
                e_conn.execute(
                    """
                    DELETE FROM coverage_segments_registry
                    WHERE account_id = ? AND symbol_id = ?
                    """,
                    (acc["account_id"], sym_id),
                )
        finally:
            e_conn.close()

        self.env_db.sync_account_from_authoritative(acc["account_id"], self.account_db)
        return {
            "ok": True,
            "success": True,
            "account_id": acc["account_id"],
            "symbol_id": sym_id,
            "symbol_name": exact_symbol,
            "deleted_candles": deleted_candles,
            "removed_partitions": removed_partitions,
            "updated_partitions": updated_partitions,
            "metadata_preserved": preserve_metadata,
        }

    def delete_account(self, account_id: str) -> Dict[str, Any]:
        acc = self._require_registered_account(account_id)
        folder = str(acc["account_folder"])
        self._ensure_no_started_imports(folder)
        acc_dir = _safe_resolve_account_dir(self.data_root, folder)

        # 1. Close/checkpoint SQLite DBs inside account directory and delete files + folder FIRST.
        if os.path.isdir(acc_dir):
            for root, _, files in os.walk(acc_dir):
                for fname in files:
                    if fname.endswith(".sqlite"):
                        _checkpoint_and_close_best_effort(os.path.join(root, fname))
            gc.collect()

            last_err: Optional[str] = None
            for attempt in range(5):
                try:
                    shutil.rmtree(acc_dir, ignore_errors=False)
                    last_err = None
                    break
                except OSError as exc:
                    last_err = str(exc)
                    gc.collect()
                    time.sleep(0.08 * (attempt + 1))

            if os.path.exists(acc_dir):
                # Re-sync remaining DB state only if assets/sources survived, then report clear failure
                if os.path.isfile(os.path.join(acc_dir, "assets.sqlite")):
                    try:
                        self.env_db.sync_account_from_authoritative(acc["account_id"], self.account_db)
                    except Exception:
                        pass
                raise DatabaseError(
                    f"Failed removing account database directory '{acc_dir}': {last_err}",
                    code="DATABASE_DELETE_FAILED",
                    details={"account_id": acc["account_id"], "account_dir": acc_dir},
                )

        # 2. Remove account + cascades from environment.sqlite only after files are gone
        ts = now_ms()
        e_conn = self.env_db._open_verified(readonly=False)
        try:
            with db_transaction(e_conn, self.env_db.db_path):
                e_conn.execute(
                    """
                    UPDATE environment_state
                    SET active_account_id = NULL,
                        active_chart_id = NULL,
                        updated_at = ?
                    WHERE id = 1 AND active_account_id = ?
                    """,
                    (ts, acc["account_id"]),
                )
                e_conn.execute(
                    "DELETE FROM accounts WHERE account_id = ?",
                    (acc["account_id"],),
                )
        finally:
            e_conn.close()

        return {
            "ok": True,
            "success": True,
            "deleted_account_id": acc["account_id"],
            "deleted_folder": folder,
            "login": acc["login"],
            "server": acc["server"],
        }

    def delete_terminal(self, terminal_id: str) -> Dict[str, Any]:
        clean_id = str(terminal_id or "").strip()
        if not clean_id:
            raise InvalidIdentityError("terminal_id is required.")

        e_conn = self.env_db._open_verified(readonly=False)
        try:
            term = e_conn.execute(
                "SELECT * FROM terminals WHERE terminal_id = ?",
                (clean_id,),
            ).fetchone()
            if term is None:
                raise MissingDatabaseError(
                    f"Terminal '{clean_id}' is not registered.",
                    details={"terminal_id": clean_id},
                )

            links = e_conn.execute(
                "SELECT account_id FROM account_terminals WHERE terminal_id = ?",
                (clean_id,),
            ).fetchall()
            ref_accounts = e_conn.execute(
                "SELECT account_id FROM accounts WHERE last_terminal_id = ?",
                (clean_id,),
            ).fetchall()
            active_state = e_conn.execute(
                "SELECT active_terminal_id FROM environment_state WHERE id = 1"
            ).fetchone()

            is_active_term = bool(active_state and active_state["active_terminal_id"] == clean_id)
            if links or ref_accounts or is_active_term:
                raise DatabaseError(
                    f"Terminal '{clean_id}' cannot be deleted because it is still referenced by registered accounts or active workspace state.",
                    code="TERMINAL_IN_USE",
                    details={
                        "terminal_id": clean_id,
                        "linked_accounts": [str(r["account_id"]) for r in links],
                        "last_terminal_accounts": [str(r["account_id"]) for r in ref_accounts],
                        "active_terminal": is_active_term,
                    },
                )

            with db_transaction(e_conn, self.env_db.db_path):
                e_conn.execute("DELETE FROM terminals WHERE terminal_id = ?", (clean_id,))
        finally:
            e_conn.close()

        return {
            "ok": True,
            "success": True,
            "deleted_terminal_id": clean_id,
            "exe_path": term["exe_path"],
        }

    # -----------------------------------------------------------------------
    # 4. Factory Reset (Strictly Bounded to data_root)
    # -----------------------------------------------------------------------

    def factory_reset(self) -> Dict[str, Any]:
        safe_root = _validate_data_root_safety(self.data_root)
        if not os.path.isdir(safe_root):
            init_res = self.env_db.initialize(verify_full=True)
            return {
                "ok": True,
                "success": True,
                "data_root": safe_root,
                "deleted_accounts": 0,
                "deleted_files": 0,
                "reinitialized": bool(init_res.get("ok")),
            }

        # Check active imports across any existing accounts before deleting anything
        accounts_root = os.path.join(safe_root, "accounts")
        deleted_account_folders: List[str] = []
        if os.path.isdir(accounts_root):
            for entry in sorted(os.listdir(accounts_root)):
                full_entry = os.path.join(accounts_root, entry)
                if os.path.isdir(full_entry):
                    self._ensure_no_started_imports(entry)

        # Checkpoint all SQLite DBs within safe_root so WAL/SHM journals flush cleanly
        deleted_file_count = 0
        for root, _, files in os.walk(safe_root):
            for fname in files:
                full_p = os.path.join(root, fname)
                if fname.endswith(".sqlite"):
                    _checkpoint_and_close_best_effort(full_p)
                deleted_file_count += 1
        gc.collect()

        # Remove every account directory under accounts/
        errors: List[str] = []
        if os.path.isdir(accounts_root):
            for entry in sorted(os.listdir(accounts_root)):
                target_entry = _safe_resolve_within(accounts_root, entry, allow_root=False)
                for attempt in range(5):
                    try:
                        if os.path.isdir(target_entry):
                            shutil.rmtree(target_entry, ignore_errors=False)
                            if entry not in deleted_account_folders:
                                deleted_account_folders.append(entry)
                        elif os.path.exists(target_entry):
                            os.remove(target_entry)
                        break
                    except OSError as exc:
                        if attempt == 4:
                            errors.append(f"{target_entry}: {exc}")
                        gc.collect()
                        time.sleep(0.08 * (attempt + 1))

        # Remove environment.sqlite (+ WAL/SHM/journal) and any stale .sqlite/trash inside safe_root
        if os.path.isfile(self.env_db.db_path) or any(
            os.path.exists(f"{self.env_db.db_path}{s}") for s in SQLITE_SIDECAR_SUFFIXES
        ):
            try:
                _delete_sqlite_with_sidecars(self.env_db.db_path, safe_root)
            except DatabaseError as exc:
                errors.append(exc.message)

        for entry in sorted(os.listdir(safe_root)):
            full_entry = _safe_resolve_within(safe_root, entry, allow_root=False)
            if entry == "accounts":
                continue
            if (
                entry.endswith((".sqlite", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal"))
                or ".corrupted_" in entry
                or entry == "OHLCV"
                or "_trash_" in entry
            ):
                try:
                    if os.path.isdir(full_entry):
                        shutil.rmtree(full_entry, ignore_errors=False)
                    elif os.path.exists(full_entry):
                        os.remove(full_entry)
                except OSError as exc:
                    errors.append(f"{full_entry}: {exc}")

        if errors:
            raise DatabaseError(
                f"Factory reset encountered file lock or removal error(s): {'; '.join(errors)}",
                code="FACTORY_RESET_FAILED",
                details={"errors": errors, "data_root": safe_root},
            )

        # Re-initialize fresh clean environment.sqlite ready for immediate reuse
        os.makedirs(accounts_root, exist_ok=True)
        init_res = self.env_db.initialize(verify_full=True)
        return {
            "ok": True,
            "success": True,
            "data_root": safe_root,
            "deleted_accounts": len(deleted_account_folders),
            "deleted_account_folders": deleted_account_folders,
            "deleted_files": deleted_file_count,
            "reinitialized": bool(init_res.get("ok")),
            "schema_version": init_res.get("schema_version"),
        }
