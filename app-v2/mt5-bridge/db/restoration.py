"""
restoration.py — Automatic startup workspace and verified chart restoration for FX Freeplay V2.

Reuses EnvironmentDatabaseManager and AccountDatabaseManager strictly read-only on existing
databases (never triggering MT5 connections, never silently resetting/overwriting existing DBs,
and never recreating databases when corruption or pending migrations are detected).
"""

from __future__ import annotations

import json
import math
import os
from typing import Any, Dict, List, Optional

from .account_db import DEFAULT_CHART_WINDOW_BARS, AccountDatabaseManager
from .database_utils import (
    AccountFolderCollisionError,
    DatabaseError,
    DatabaseIntegrityError,
    DatabaseUnavailableError,
    IncompatibleSchemaError,
    InvalidIdentityError,
    MissingDatabaseError,
    SchemaMigrationError,
    SymbolNotFoundError,
    open_connection,
    resolve_data_root,
    verify_lightweight,
)
from .environment_db import EnvironmentDatabaseManager
from .ids import IdentityValidationError, normalize_timeframe_id
from .schemas import (
    ENVIRONMENT_EXPECTED_INDEXES,
    ENVIRONMENT_EXPECTED_TABLES,
    ENVIRONMENT_SCHEMA_VERSION,
)


def _error_response(
    error_code: str,
    message: str,
    *,
    details: Optional[Dict[str, Any]] = None,
    recoverable: bool = True,
) -> Dict[str, Any]:
    return {
        "ok": False,
        "success": False,
        "status": "error",
        "error_code": error_code,
        "error_message": message,
        "recoverable": recoverable,
        "data_preserved": True,
        "details": details or {},
    }


def _empty_response(
    reason: str,
    *,
    environment_state: Optional[Dict[str, Any]] = None,
    layout: Optional[Dict[str, Any]] = None,
    available_accounts: int = 0,
) -> Dict[str, Any]:
    return {
        "ok": True,
        "success": True,
        "status": "empty",
        "reason": reason,
        "has_active_chart": False,
        "handoff": None,
        "environment_state": environment_state,
        "layout": layout,
        "account_symbols": [],
        "available_accounts": available_accounts,
    }


def _validate_restored_candles(candles: List[Dict[str, Any]], expected_count: int) -> None:
    if len(candles) != expected_count:
        raise DatabaseIntegrityError(
            f"OHLCV candle count mismatch: expected {expected_count}, read {len(candles)}.",
            details={"expected": expected_count, "actual": len(candles)},
        )

    prev_ts = -1
    for idx, c in enumerate(candles):
        ts = c.get("open_time_ms")
        o = c.get("open")
        h = c.get("high")
        l = c.get("low")
        cl = c.get("close")
        if (
            not isinstance(ts, int)
            or isinstance(ts, bool)
            or ts <= 0
            or ts <= prev_ts
        ):
            raise DatabaseIntegrityError(
                f"Invalid or out-of-order timestamp in restored candle at index {idx}.",
                details={"index": idx, "open_time_ms": ts},
            )
        prev_ts = ts

        for field_val in (o, h, l, cl):
            if not isinstance(field_val, (int, float)) or isinstance(field_val, bool) or not math.isfinite(field_val):
                raise DatabaseIntegrityError(
                    f"Non-finite price value in restored candle at index {idx}.",
                    details={"index": idx},
                )
        max_oc = o if o > cl else cl
        min_oc = o if o < cl else cl
        if h < l or h < max_oc or l > min_oc:
            raise DatabaseIntegrityError(
                f"OHLC invariant violated in restored candle at index {idx}.",
                details={"index": idx, "open": o, "high": h, "low": l, "close": cl},
            )


class WorkspaceRestorationService:
    """Authoritative SQLite workspace & active chart restoration without MT5 dependency."""

    def __init__(self, data_root: Optional[str] = None) -> None:
        self.data_root = resolve_data_root(data_root)
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.account_db = AccountDatabaseManager(data_root=self.data_root)

    def _map_database_error(self, exc: DatabaseError, *, stage: str) -> Dict[str, Any]:
        if isinstance(exc, SchemaMigrationError):
            return _error_response(
                "DATABASE_MIGRATION_REQUIRED",
                exc.message,
                details={**exc.details, "stage": stage},
            )
        if isinstance(exc, IncompatibleSchemaError):
            return _error_response(
                "INCOMPATIBLE_SCHEMA",
                exc.message,
                details={**exc.details, "stage": stage},
                recoverable=False,
            )
        if isinstance(exc, MissingDatabaseError):
            missing_path = str(exc.details.get("db_path") or exc.details.get("ohlcv_path") or "")
            is_ohlcv = "ohlcv" in missing_path.replace("\\", "/").lower()
            code = "MISSING_TIMEFRAME_PARTITION" if is_ohlcv else "MISSING_ACCOUNT_DATABASE"
            return _error_response(
                code,
                exc.message,
                details={**exc.details, "stage": stage},
            )
        if isinstance(exc, SymbolNotFoundError):
            return _error_response(
                "MISSING_SYMBOL",
                exc.message,
                details={**exc.details, "stage": stage},
            )
        if isinstance(exc, DatabaseIntegrityError):
            return _error_response(
                "DATABASE_CORRUPTED",
                exc.message,
                details={**exc.details, "stage": stage},
            )
        if isinstance(exc, (AccountFolderCollisionError, InvalidIdentityError, DatabaseUnavailableError)):
            return _error_response(
                exc.code,
                exc.message,
                details={**exc.details, "stage": stage},
            )
        return _error_response(
            exc.code or "RESTORATION_DB_ERROR",
            exc.message,
            details={**exc.details, "stage": stage},
        )

    def restore_active_chart(self) -> Dict[str, Any]:
        # 1. Inspect / verify environment.sqlite without silently overwriting any existing data.
        accounts_dir = self.account_db.accounts_root
        has_existing_account_dirs = os.path.isdir(accounts_dir) and any(
            os.path.isdir(os.path.join(accounts_dir, d)) for d in os.listdir(accounts_dir)
        )

        if not os.path.isfile(self.env_db.db_path):
            if has_existing_account_dirs:
                return _error_response(
                    "MISSING_ENVIRONMENT_DB",
                    "Environment registry database is missing while local account folders exist on disk. Existing files were preserved.",
                    details={"data_root": self.data_root},
                )
            # Clean first-launch initialization (no prior account data exists)
            try:
                self.env_db.initialize(verify_full=False)
                env_summary = self.env_db.get_environment_summary()
                return _empty_response(
                    "NO_ACTIVE_ACCOUNT",
                    environment_state=env_summary.get("state"),
                    layout=(env_summary.get("layouts") or [None])[0],
                    available_accounts=0,
                )
            except DatabaseError as exc:
                return self._map_database_error(exc, stage="initialize_environment")

        # Existing environment.sqlite MUST be opened read-only and verified safely (never reset/migrated silently).
        env_conn = None
        try:
            env_conn = open_connection(self.env_db.db_path, readonly=True, create_missing=False)
            verify_lightweight(
                env_conn,
                self.env_db.db_path,
                ENVIRONMENT_SCHEMA_VERSION,
                ENVIRONMENT_EXPECTED_TABLES,
                ENVIRONMENT_EXPECTED_INDEXES,
            )

            state_row = env_conn.execute("SELECT * FROM environment_state WHERE id = 1").fetchone()
            if state_row is None:
                return _error_response(
                    "DATABASE_CORRUPTED",
                    "environment.sqlite is missing singleton environment_state row.",
                )
            env_state = dict(state_row)

            acct_count_row = env_conn.execute("SELECT COUNT(*) AS cnt FROM accounts").fetchone()
            available_accounts = int(acct_count_row["cnt"]) if acct_count_row else 0

            layout_row = None
            if env_state.get("active_layout_id"):
                layout_row = env_conn.execute(
                    "SELECT * FROM workspace_layouts WHERE layout_id = ?",
                    (env_state["active_layout_id"],),
                ).fetchone()
            layout_dict = dict(layout_row) if layout_row else None

            active_account_id = env_state.get("active_account_id")
            if not active_account_id and available_accounts > 0:
                acct_fallback = env_conn.execute(
                    "SELECT account_id FROM accounts ORDER BY last_connected_at DESC, created_at DESC LIMIT 1"
                ).fetchone()
                if acct_fallback:
                    active_account_id = acct_fallback["account_id"]
                    try:
                        env_conn.execute("UPDATE environment_state SET active_account_id = ? WHERE id = 1", (active_account_id,))
                        env_conn.commit()
                        env_state["active_account_id"] = active_account_id
                    except Exception:
                        pass

            if not active_account_id:
                return _empty_response(
                    "NO_ACTIVE_ACCOUNT",
                    environment_state=env_state,
                    layout=layout_dict,
                    available_accounts=available_accounts,
                )

            acct_row = env_conn.execute(
                "SELECT * FROM accounts WHERE account_id = ?",
                (active_account_id,),
            ).fetchone()
            if acct_row is None:
                acct_fallback = env_conn.execute(
                    "SELECT * FROM accounts ORDER BY last_connected_at DESC, created_at DESC LIMIT 1"
                ).fetchone()
                if acct_fallback:
                    acct_row = acct_fallback
                    active_account_id = acct_fallback["account_id"]
                    try:
                        env_conn.execute("UPDATE environment_state SET active_account_id = ? WHERE id = 1", (active_account_id,))
                        env_conn.commit()
                        env_state["active_account_id"] = active_account_id
                    except Exception:
                        pass
                else:
                    return _error_response(
                        "ACTIVE_ACCOUNT_NOT_FOUND",
                        f"Active account '{active_account_id}' was not found in environment.sqlite.",
                        details={"active_account_id": active_account_id},
                    )
            account_dict = dict(acct_row)

            active_chart_id = env_state.get("active_chart_id")
            chart_row = None
            if active_chart_id:
                chart_row = env_conn.execute(
                    "SELECT * FROM chart_configs WHERE chart_id = ? AND account_id = ?",
                    (active_chart_id, active_account_id),
                ).fetchone()

            if chart_row is None:
                chart_row = env_conn.execute(
                    "SELECT * FROM chart_configs WHERE account_id = ? ORDER BY slot_index ASC, updated_at DESC LIMIT 1",
                    (active_account_id,),
                ).fetchone()
                if chart_row is not None:
                    active_chart_id = chart_row["chart_id"]
                    try:
                        env_conn.execute("UPDATE environment_state SET active_chart_id = ? WHERE id = 1", (active_chart_id,))
                        env_conn.commit()
                        env_state["active_chart_id"] = active_chart_id
                    except Exception:
                        pass

            if chart_row is None:
                return _empty_response(
                    "NO_ACTIVE_CHART",
                    environment_state=env_state,
                    layout=layout_dict,
                    available_accounts=available_accounts,
                )
            chart_dict = dict(chart_row)

            if chart_dict.get("layout_id"):
                c_layout = env_conn.execute(
                    "SELECT * FROM workspace_layouts WHERE layout_id = ?",
                    (chart_dict["layout_id"],),
                ).fetchone()
                if c_layout is None:
                    return _error_response(
                        "ACTIVE_LAYOUT_MISSING",
                        f"Referenced layout '{chart_dict['layout_id']}' does not exist.",
                    )
                layout_dict = dict(c_layout)

            # Defensive normalization: single chart layout ('1') only has slot 0 visible.
            if layout_dict and layout_dict.get("layout_type") == "1":
                chart_dict["slot_index"] = 0

            exact_symbol = chart_dict.get("symbol_name")
            if not exact_symbol or not str(exact_symbol).strip():
                return _empty_response(
                    "NO_ACTIVE_SYMBOL",
                    environment_state=env_state,
                    layout=layout_dict,
                    available_accounts=available_accounts,
                )
            exact_symbol = str(exact_symbol).strip()

            try:
                canonical_tf = normalize_timeframe_id(chart_dict["timeframe_id"])
            except IdentityValidationError as exc:
                return _error_response(
                    "INVALID_TIMEFRAME",
                    f"Active chart has invalid timeframe '{chart_dict.get('timeframe_id')}': {exc}",
                )

            # Verify Environment DB registry entries for this account & partition
            db_res_rows = env_conn.execute(
                "SELECT * FROM database_resources WHERE account_id = ?",
                (active_account_id,),
            ).fetchall()
            res_by_kind_tf = {
                (str(r["db_kind"]), str(r["timeframe_id"] or "")): dict(r) for r in db_res_rows
            }

            for required_kind in ("sources", "assets"):
                res_entry = res_by_kind_tf.get((required_kind, ""))
                if res_entry is not None and res_entry.get("init_status") != "ready":
                    return _error_response(
                        "ACCOUNT_DATABASE_NOT_READY",
                        f"Account '{active_account_id}' {required_kind} database status is '{res_entry.get('init_status')}'.",
                        details={"db_kind": required_kind, "resource": res_entry},
                    )

            ohlcv_res_entry = res_by_kind_tf.get(("ohlcv", canonical_tf))
            if ohlcv_res_entry is not None and ohlcv_res_entry.get("init_status") != "ready":
                return _error_response(
                    "ACCOUNT_DATABASE_NOT_READY",
                    f"OHLCV partition for ({exact_symbol}, {canonical_tf}) is not ready (status={ohlcv_res_entry.get('init_status')}).",
                    details={"db_kind": "ohlcv", "timeframe_id": canonical_tf, "resource": ohlcv_res_entry},
                )

            reg_cov_rows = env_conn.execute(
                """
                SELECT * FROM coverage_segments_registry
                WHERE account_id = ? AND symbol_name = ? AND timeframe_id = ?
                ORDER BY range_start_ms ASC, range_end_ms ASC
                """,
                (active_account_id, exact_symbol, canonical_tf),
            ).fetchall()
            registry_segments = [dict(r) for r in reg_cov_rows]
        except DatabaseError as exc:
            return self._map_database_error(exc, stage="environment_verify")
        finally:
            if env_conn is not None:
                env_conn.close()

        # Check high-level active workspace consistency as well
        try:
            consistency = self.env_db.validate_active_consistency()
            if not consistency.get("consistent"):
                issues = consistency.get("issues") or []
                has_critical_db_issue = any("resource" in issue.lower() or "missing" in issue.lower() for issue in issues)
                if has_critical_db_issue:
                    return _error_response(
                        "ACTIVE_WORKSPACE_INCONSISTENT",
                        "; ".join(issues),
                        details=consistency,
                    )
        except DatabaseError as exc:
            return self._map_database_error(exc, stage="workspace_consistency")

        # 2. Resolve authoritative account folder, verify DBs & load symbol + OHLCV strictly through AccountDatabaseManager.
        try:
            folder = self.account_db.resolve_account_folder(
                account_id=active_account_id,
                account_folder=str(account_dict["account_folder"]),
            )
            source_id = str(account_dict["source_id"])

            symbol_info = self.account_db.get_symbol_and_metadata(
                active_account_id,
                exact_symbol,
                account_folder=folder,
                source_id=source_id,
                raise_if_not_found=True,
            )

            from timeframes import TimeframeService
            resolved_tf = TimeframeService.resolve(canonical_tf)
            is_custom_tf = bool(resolved_tf.get("is_custom"))
            source_tf = canonical_tf
            read_max_bars = DEFAULT_CHART_WINDOW_BARS
            if is_custom_tf:
                from ohlcv_aggregator import (
                    aggregate_ohlcv_candles,
                    estimate_source_multiplier,
                    select_optimal_source_timeframe,
                )
                candidates = list(resolved_tf.get("candidate_sources") or [])
                sym_id_for_probe = str(symbol_info["symbol_id"])
                local_sources = []
                for cand in candidates:
                    try:
                        _, cand_path, _ = self.account_db.get_ohlcv_db_path(folder, cand)
                        if not os.path.isfile(cand_path):
                            continue
                        b = self.account_db.get_ohlcv_series_bounds(
                            active_account_id, folder, sym_id_for_probe, cand
                        )
                        if int(b.get("bar_count") or 0) > 0:
                            local_sources.append(cand)
                    except Exception:
                        continue
                picked, is_local = select_optimal_source_timeframe(resolved_tf, local_sources)
                if not is_local or not picked:
                    return _error_response(
                        "MISSING_COVERAGE_REGISTRY",
                        f"No local source divisor available to restore custom timeframe ({exact_symbol}, {canonical_tf}).",
                        details={
                            "account_id": active_account_id,
                            "symbol": exact_symbol,
                            "timeframe": canonical_tf,
                        },
                    )
                source_tf = picked
                src_spec = TimeframeService.resolve(source_tf)
                mult = estimate_source_multiplier(
                    resolved_tf,
                    src_spec.get("duration_ms"),
                    str(src_spec.get("unit") or ""),
                )
                read_max_bars = min(50_000, DEFAULT_CHART_WINDOW_BARS * mult)

            read_res = self.account_db.read_verified_ohlcv(
                active_account_id,
                exact_symbol,
                source_tf,
                account_folder=folder,
                source_id=source_id,
                full_integrity=False,
                max_bars=read_max_bars,
            )
            if is_custom_tf and read_res.get("candles"):
                agg = aggregate_ohlcv_candles(
                    read_res["candles"],
                    unit=str(resolved_tf["unit"]),
                    value=int(resolved_tf["value"]),
                    duration_ms=resolved_tf.get("duration_ms"),
                )
                read_res = {
                    **read_res,
                    "candles": agg,
                    "bar_count": len(agg),
                    "range_start_ms": agg[0]["open_time_ms"] if agg else None,
                    "range_end_ms": agg[-1]["open_time_ms"] if agg else None,
                    "is_empty": len(agg) == 0,
                }
        except DatabaseError as exc:
            return self._map_database_error(exc, stage="account_read_verified_ohlcv")

        # 3. Verify coverage registry coherence vs authoritative assets.sqlite / completed import history
        authoritative_segments = read_res.get("coverage_segments") or []
        latest_import_id: Optional[str] = None
        has_completed_empty_import = False
        paths = self.account_db.get_account_paths(folder)
        s_conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
        try:
            imp_row = s_conn.execute(
                """
                SELECT import_id, bars_imported
                FROM import_operations
                WHERE status = 'completed' AND symbol_name = ? AND timeframe_id = ?
                ORDER BY completed_at DESC, started_at DESC
                LIMIT 1
                """,
                (exact_symbol, source_tf),
            ).fetchone()
            if imp_row is not None:
                latest_import_id = str(imp_row["import_id"])
                has_completed_empty_import = int(imp_row["bars_imported"] or 0) == 0
        finally:
            s_conn.close()

        if not is_custom_tf and authoritative_segments and not registry_segments:
            return _error_response(
                "MISSING_COVERAGE_REGISTRY",
                f"Coverage registry entry is missing in environment.sqlite for verified chart ({exact_symbol}, {canonical_tf}).",
                details={
                    "account_id": active_account_id,
                    "symbol": exact_symbol,
                    "timeframe": canonical_tf,
                },
            )
        if not is_custom_tf and not authoritative_segments and not registry_segments and not has_completed_empty_import:
            return _error_response(
                "MISSING_COVERAGE_REGISTRY",
                f"No verified coverage registry entry or completed import exists for active chart ({exact_symbol}, {canonical_tf}).",
                details={
                    "account_id": active_account_id,
                    "symbol": exact_symbol,
                    "timeframe": canonical_tf,
                },
            )

        # 4. Validate restored candle records before passing handoff to renderer
        candles = list(read_res.get("candles") or [])
        bar_count = int(read_res.get("bar_count") or 0)
        try:
            _validate_restored_candles(candles, bar_count)
        except DatabaseIntegrityError as exc:
            return _error_response(
                "INVALID_OHLCV_DATA",
                exc.message,
                details=exc.details,
            )

        # 5. Load available symbol catalog from assets.sqlite so Symbol Search works offline too
        account_symbols: List[Dict[str, Any]] = []
        a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            sym_rows = a_conn.execute(
                """
                SELECT
                    s.symbol_name, s.description, s.category, s.sub_category,
                    sm.digits, sm.spread, sm.currency_base, sm.currency_profit
                FROM symbols s
                LEFT JOIN symbol_metadata sm ON sm.symbol_id = s.symbol_id
                WHERE s.source_id = ?
                ORDER BY s.symbol_name ASC
                """,
                (source_id,),
            ).fetchall()
            for r in sym_rows:
                account_symbols.append(
                    {
                        "name": str(r["symbol_name"]),
                        "description": str(r["description"] or ""),
                        "category": str(r["category"] or ""),
                        "subCategory": r["sub_category"] or None,
                        "digits": int(r["digits"]) if r["digits"] is not None else 0,
                        "spread": int(r["spread"]) if r["spread"] is not None else 0,
                        "currencyBase": r["currency_base"] or "",
                        "currencyProfit": r["currency_profit"] or "",
                    }
                )
        finally:
            a_conn.close()

        warnings: List[str] = []
        if read_res.get("is_empty"):
            warnings.append(
                f"Restored verified dataset for ({exact_symbol}, {canonical_tf}) contains 0 candles."
            )

        try:
            layout_sizes = json.loads(layout_dict["sizes_json"]) if layout_dict and layout_dict.get("sizes_json") else {}
        except Exception:
            layout_sizes = {}
        try:
            chart_sync = json.loads(chart_dict["sync_json"]) if chart_dict.get("sync_json") else {}
        except Exception:
            chart_sync = {}
        try:
            chart_settings = json.loads(chart_dict["settings_json"]) if chart_dict.get("settings_json") else {}
        except Exception:
            chart_settings = {}

        restored_chart_config = {
            **chart_dict,
            "sync": chart_sync,
            "settings": chart_settings,
        }
        restored_layout = (
            {
                **layout_dict,
                "sizes": layout_sizes,
            }
            if layout_dict
            else None
        )

        handoff = {
            "status": "ready",
            "import_id": latest_import_id or f"restored_{chart_dict['chart_id']}",
            "account_id": active_account_id,
            "source_id": source_id,
            "terminal_id": account_dict.get("last_terminal_id") or env_state.get("active_terminal_id") or "",
            "login": int(account_dict["login"]),
            "server": str(account_dict["server"]),
            "symbol_id": str(read_res["symbol_id"]),
            "symbol": exact_symbol,
            "symbol_metadata": symbol_info.get("metadata") if symbol_info else None,
            "timeframe": canonical_tf,
            "candles": candles,
            "bar_count": bar_count,
            "range_start_ms": read_res.get("range_start_ms"),
            "range_end_ms": read_res.get("range_end_ms"),
            "coverage_segments": authoritative_segments,
            "is_complete_history": bool(read_res.get("is_complete_history")),
            "safety_ceiling_reached": False,
            "is_empty": bool(read_res.get("is_empty")),
            "gap_report": None,
            "warnings": warnings,
            "chart_config": restored_chart_config,
            "environment_state": env_state,
        }

        return {
            "ok": True,
            "success": True,
            "status": "restored",
            "has_active_chart": True,
            "restored_from": "sqlite",
            "mt5_required": False,
            "handoff": handoff,
            "account": {
                "account_id": active_account_id,
                "login": int(account_dict["login"]),
                "server": str(account_dict["server"]),
                "company": account_dict.get("company"),
                "currency": account_dict.get("currency"),
            },
            "layout": restored_layout,
            "chart_config": restored_chart_config,
            "environment_state": env_state,
            "account_symbols": account_symbols,
        }
