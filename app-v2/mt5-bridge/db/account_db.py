"""
account_db.py — Sole owner of per-account SQLite databases under Data/accounts/<folder>/.

Manages:
- sources.sqlite (account_profile, data_sources, import_operations)
- assets.sqlite (symbol_groups, symbols, symbol_metadata, coverage_segments)
- OHLCV/<timeframe_id>.sqlite (ohlcv_partition_meta, ohlcv_candles, ohlcv_staging, promoted_imports)

Enforces folder isolation, collision detection, existing-data preservation,
staged atomic promotion, and crash-safe import reconciliation.
"""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

DEFAULT_CHART_WINDOW_BARS = 5000

from .database_utils import (
    AccountFolderCollisionError,
    DatabaseError,
    DatabaseIntegrityError,
    ForeignKeyViolationError,
    InvalidIdentityError,
    MissingDatabaseError,
    SymbolNotFoundError,
    apply_migrations,
    db_transaction,
    now_ms,
    open_connection,
    resolve_data_root,
    verify_full_integrity,
    verify_lightweight,
)
from .ids import (
    IdentityValidationError,
    make_account_folder,
    make_account_id,
    make_database_id,
    make_import_id,
    make_segment_id,
    make_source_id,
    make_symbol_id,
    normalize_login,
    normalize_server,
    normalize_symbol_name,
    normalize_timeframe_id,
)
from .schemas import (
    ASSETS_EXPECTED_INDEXES,
    ASSETS_EXPECTED_TABLES,
    ASSETS_MIGRATIONS,
    ASSETS_SCHEMA_VERSION,
    OHLCV_EXPECTED_INDEXES,
    OHLCV_EXPECTED_TABLES,
    OHLCV_MIGRATIONS,
    OHLCV_SCHEMA_VERSION,
    SOURCES_EXPECTED_INDEXES,
    SOURCES_EXPECTED_TABLES,
    SOURCES_MIGRATIONS,
    SOURCES_SCHEMA_VERSION,
)


class AccountDatabaseManager:
    """Exclusive manager for isolated per-account SQLite databases."""

    def __init__(self, data_root: Optional[str] = None) -> None:
        self.data_root = resolve_data_root(data_root)
        self.accounts_root = os.path.join(self.data_root, "accounts")

    # -----------------------------------------------------------------------
    # Path & Folder Resolution
    # -----------------------------------------------------------------------

    def resolve_account_folder(
        self,
        *,
        server: Optional[str] = None,
        login: Optional[int | str] = None,
        account_id: Optional[str] = None,
        account_folder: Optional[str] = None,
    ) -> str:
        if account_folder and str(account_folder).strip():
            return str(account_folder).strip()
        if server is not None and login is not None:
            try:
                return make_account_folder(server, login)
            except IdentityValidationError as exc:
                raise InvalidIdentityError(str(exc)) from exc
        if account_id:
            found = self._find_folder_by_account_id(account_id)
            if found:
                return found
            raise MissingDatabaseError(
                f"No account directory found for account_id '{account_id}'.",
                details={"account_id": account_id},
            )
        raise InvalidIdentityError(
            "Either (server, login), account_folder, or account_id is required to resolve account directory."
        )

    def _find_folder_by_account_id(self, account_id: str) -> Optional[str]:
        if not os.path.isdir(self.accounts_root):
            return None
        for entry in sorted(os.listdir(self.accounts_root)):
            sources_path = os.path.join(self.accounts_root, entry, "sources.sqlite")
            if not os.path.isfile(sources_path):
                continue
            try:
                conn = open_connection(sources_path, readonly=True, create_missing=False)
                try:
                    row = conn.execute(
                        "SELECT account_id FROM account_profile WHERE account_id = ?",
                        (account_id,),
                    ).fetchone()
                    if row is not None:
                        return entry
                finally:
                    conn.close()
            except DatabaseError:
                continue
        return None

    def get_account_paths(self, account_folder: str) -> Dict[str, str]:
        acc_dir = os.path.join(self.accounts_root, account_folder)
        ohlcv_dir = os.path.join(acc_dir, "OHLCV")
        return {
            "account_dir": acc_dir,
            "sources_db": os.path.join(acc_dir, "sources.sqlite"),
            "assets_db": os.path.join(acc_dir, "assets.sqlite"),
            "ohlcv_dir": ohlcv_dir,
            "sources_rel": os.path.join("accounts", account_folder, "sources.sqlite"),
            "assets_rel": os.path.join("accounts", account_folder, "assets.sqlite"),
        }

    def get_ohlcv_db_path(self, account_folder: str, timeframe_id: str) -> Tuple[str, str, str]:
        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc
        paths = self.get_account_paths(account_folder)
        abs_path = os.path.join(paths["ohlcv_dir"], f"{canonical_tf}.sqlite")
        rel_path = os.path.join("accounts", account_folder, "OHLCV", f"{canonical_tf}.sqlite")
        return canonical_tf, abs_path, rel_path

    # -----------------------------------------------------------------------
    # Initialization & Collision Verification
    # -----------------------------------------------------------------------

    def initialize_account_databases(
        self,
        server: str,
        login: int | str,
        *,
        company: Optional[str] = None,
        account_name: Optional[str] = None,
        currency: Optional[str] = None,
        leverage: Optional[int] = None,
        trade_mode: Optional[str] = None,
        is_read_only: bool = False,
        terminal_id: Optional[str] = None,
        exe_path: Optional[str] = None,
        data_path: Optional[str] = None,
        verify_full: bool = False,
    ) -> Dict[str, Any]:
        try:
            srv_clean = (server or "").strip()
            srv_norm = normalize_server(srv_clean)
            login_int = normalize_login(login)
            account_id = make_account_id(srv_clean, login_int)
            source_id = make_source_id(account_id, "mt5")
            account_folder = make_account_folder(srv_clean, login_int)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        paths = self.get_account_paths(account_folder)
        existed_before = os.path.isfile(paths["sources_db"]) and os.path.isfile(paths["assets_db"])
        os.makedirs(paths["ohlcv_dir"], exist_ok=True)

        # 1. Initialize & migrate sources.sqlite, verifying identity before any write
        s_conn = open_connection(paths["sources_db"], create_missing=True)
        try:
            s_mig = apply_migrations(
                s_conn,
                paths["sources_db"],
                SOURCES_MIGRATIONS,
                SOURCES_EXPECTED_TABLES,
                SOURCES_EXPECTED_INDEXES,
            )
            if verify_full and s_mig["check_level"] != "full_ok":
                s_verify = verify_full_integrity(
                    s_conn,
                    paths["sources_db"],
                    SOURCES_SCHEMA_VERSION,
                    SOURCES_EXPECTED_TABLES,
                    SOURCES_EXPECTED_INDEXES,
                )
                s_integrity = s_verify["check_level"]
            else:
                s_integrity = s_mig["check_level"]

            ts = now_ms()
            ro_int = 1 if is_read_only else 0
            with db_transaction(s_conn, paths["sources_db"]):
                existing_profiles = s_conn.execute("SELECT * FROM account_profile").fetchall()
                if existing_profiles:
                    prof = existing_profiles[0]
                    if (
                        prof["account_id"] != account_id
                        or prof["server_norm"] != srv_norm
                        or int(prof["login"]) != login_int
                    ):
                        raise AccountFolderCollisionError(
                            f"Account folder '{account_folder}' belongs to account "
                            f"({prof['server']}, {prof['login']}), not ({srv_clean}, {login_int}).",
                            details={
                                "account_folder": account_folder,
                                "existing_account_id": prof["account_id"],
                                "requested_account_id": account_id,
                            },
                        )

                s_conn.execute(
                    """
                    INSERT INTO account_profile (
                        account_id, source_id, login, server, server_norm, company,
                        account_name, currency, leverage, trade_mode, is_read_only,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(account_id) DO UPDATE SET
                        server = excluded.server,
                        company = COALESCE(excluded.company, account_profile.company),
                        account_name = COALESCE(excluded.account_name, account_profile.account_name),
                        currency = COALESCE(excluded.currency, account_profile.currency),
                        leverage = COALESCE(excluded.leverage, account_profile.leverage),
                        trade_mode = COALESCE(excluded.trade_mode, account_profile.trade_mode),
                        is_read_only = excluded.is_read_only,
                        updated_at = excluded.updated_at
                    """,
                    (
                        account_id,
                        source_id,
                        login_int,
                        srv_clean,
                        srv_norm,
                        company,
                        account_name,
                        currency,
                        leverage,
                        trade_mode,
                        ro_int,
                        ts,
                        ts,
                    ),
                )
                s_conn.execute(
                    """
                    INSERT INTO data_sources (
                        source_id, account_id, source_type, last_terminal_id,
                        last_exe_path, last_data_path, status, created_at, last_used_at
                    ) VALUES (?, ?, 'mt5', ?, ?, ?, 'registered', ?, ?)
                    ON CONFLICT(source_id) DO UPDATE SET
                        last_terminal_id = COALESCE(excluded.last_terminal_id, data_sources.last_terminal_id),
                        last_exe_path = COALESCE(excluded.last_exe_path, data_sources.last_exe_path),
                        last_data_path = COALESCE(excluded.last_data_path, data_sources.last_data_path),
                        last_used_at = excluded.last_used_at
                    """,
                    (source_id, account_id, terminal_id, exe_path, data_path, ts, ts),
                )
        finally:
            s_conn.close()

        # 2. Initialize & migrate assets.sqlite (preserving all existing symbols/metadata/coverage)
        a_conn = open_connection(paths["assets_db"], create_missing=True)
        try:
            a_mig = apply_migrations(
                a_conn,
                paths["assets_db"],
                ASSETS_MIGRATIONS,
                ASSETS_EXPECTED_TABLES,
                ASSETS_EXPECTED_INDEXES,
            )
            if verify_full and a_mig["check_level"] != "full_ok":
                a_verify = verify_full_integrity(
                    a_conn,
                    paths["assets_db"],
                    ASSETS_SCHEMA_VERSION,
                    ASSETS_EXPECTED_TABLES,
                    ASSETS_EXPECTED_INDEXES,
                )
                a_integrity = a_verify["check_level"]
            else:
                a_integrity = a_mig["check_level"]
        finally:
            a_conn.close()

        return {
            "ok": True,
            "account_id": account_id,
            "source_id": source_id,
            "account_folder": account_folder,
            "is_new_account": not existed_before,
            "paths": paths,
            "sources": {
                "schema_version": SOURCES_SCHEMA_VERSION,
                "applied_migrations": s_mig["applied_migrations"],
                "integrity_status": s_integrity,
            },
            "assets": {
                "schema_version": ASSETS_SCHEMA_VERSION,
                "applied_migrations": a_mig["applied_migrations"],
                "integrity_status": a_integrity,
            },
        }

    def ensure_ohlcv_db(
        self,
        account_id: str,
        account_folder: str,
        timeframe_id: str,
        *,
        verify_full: bool = False,
    ) -> Dict[str, Any]:
        canonical_tf, abs_path, rel_path = self.get_ohlcv_db_path(account_folder, timeframe_id)
        db_id = make_database_id("ohlcv", account_id=account_id, timeframe_id=canonical_tf)

        conn = open_connection(abs_path, create_missing=True)
        try:
            mig = apply_migrations(
                conn,
                abs_path,
                OHLCV_MIGRATIONS,
                OHLCV_EXPECTED_TABLES,
                OHLCV_EXPECTED_INDEXES,
            )
            if verify_full and mig["check_level"] != "full_ok":
                ver = verify_full_integrity(
                    conn,
                    abs_path,
                    OHLCV_SCHEMA_VERSION,
                    OHLCV_EXPECTED_TABLES,
                    OHLCV_EXPECTED_INDEXES,
                )
                integrity = ver["check_level"]
            else:
                integrity = mig["check_level"]

            ts = now_ms()
            with db_transaction(conn, abs_path):
                meta = conn.execute("SELECT * FROM ohlcv_partition_meta WHERE id = 1").fetchone()
                if meta is not None:
                    if meta["account_id"] != account_id or meta["timeframe_id"] != canonical_tf:
                        raise AccountFolderCollisionError(
                            f"OHLCV partition '{abs_path}' belongs to ({meta['account_id']}, {meta['timeframe_id']}), "
                            f"not ({account_id}, {canonical_tf})."
                        )
                else:
                    conn.execute(
                        """
                        INSERT INTO ohlcv_partition_meta (id, database_id, account_id, timeframe_id, created_at)
                        VALUES (1, ?, ?, ?, ?)
                        """,
                        (db_id, account_id, canonical_tf, ts),
                    )
            return {
                "ok": True,
                "database_id": db_id,
                "account_id": account_id,
                "timeframe_id": canonical_tf,
                "db_path": abs_path,
                "rel_path": rel_path,
                "schema_version": OHLCV_SCHEMA_VERSION,
                "applied_migrations": mig["applied_migrations"],
                "integrity_status": integrity,
            }
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # Readiness & Verification Checks
    # -----------------------------------------------------------------------

    def check_account_readiness(
        self,
        *,
        server: Optional[str] = None,
        login: Optional[int | str] = None,
        account_id: Optional[str] = None,
        account_folder: Optional[str] = None,
        timeframe_id: Optional[str] = None,
        full_integrity: bool = False,
    ) -> Dict[str, Any]:
        folder = self.resolve_account_folder(
            server=server,
            login=login,
            account_id=account_id,
            account_folder=account_folder,
        )
        paths = self.get_account_paths(folder)
        db_reports: Dict[str, Dict[str, Any]] = {}
        interrupted_imports: List[Dict[str, Any]] = []
        all_ready = True

        specs = [
            ("sources", paths["sources_db"], paths["sources_rel"], SOURCES_SCHEMA_VERSION, SOURCES_EXPECTED_TABLES, SOURCES_EXPECTED_INDEXES),
            ("assets", paths["assets_db"], paths["assets_rel"], ASSETS_SCHEMA_VERSION, ASSETS_EXPECTED_TABLES, ASSETS_EXPECTED_INDEXES),
        ]
        if timeframe_id:
            tf_norm, ohlcv_abs, ohlcv_rel = self.get_ohlcv_db_path(folder, timeframe_id)
            specs.append(
                (f"ohlcv:{tf_norm}", ohlcv_abs, ohlcv_rel, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES)
            )

        for key, abs_p, rel_p, exp_ver, exp_tbls, exp_idxs in specs:
            try:
                conn = open_connection(abs_p, readonly=True, create_missing=False)
                try:
                    ver = (
                        verify_full_integrity(conn, abs_p, exp_ver, exp_tbls, exp_idxs)
                        if full_integrity
                        else verify_lightweight(conn, abs_p, exp_ver, exp_tbls, exp_idxs)
                    )
                    db_reports[key] = {
                        "status": "ready",
                        "integrity_status": ver["check_level"],
                        "schema_version": ver["schema_version"],
                        "rel_path": rel_p,
                        "db_path": abs_p,
                    }
                    if key == "sources":
                        rows = conn.execute(
                            "SELECT * FROM import_operations WHERE status = 'started' ORDER BY started_at ASC"
                        ).fetchall()
                        interrupted_imports = [dict(r) for r in rows]
                finally:
                    conn.close()
            except MissingDatabaseError as exc:
                all_ready = False
                db_reports[key] = {
                    "status": "missing",
                    "integrity_status": "unknown",
                    "schema_version": 0,
                    "rel_path": rel_p,
                    "db_path": abs_p,
                    "error": exc.message,
                    "error_code": exc.code,
                }
            except DatabaseError as exc:
                all_ready = False
                if exc.code == "INCOMPATIBLE_SCHEMA":
                    status = "incompatible"
                elif exc.code == "SCHEMA_MIGRATION_FAILED":
                    status = "pending"
                else:
                    status = "corrupted"
                db_reports[key] = {
                    "status": status,
                    "integrity_status": "failed" if status == "corrupted" else "unknown",
                    "schema_version": exc.details.get("current_version", 0),
                    "rel_path": rel_p,
                    "db_path": abs_p,
                    "error": exc.message,
                    "error_code": exc.code,
                }

        return {
            "ready": all_ready and len(interrupted_imports) == 0,
            "account_folder": folder,
            "databases": db_reports,
            "interrupted_imports": interrupted_imports,
        }

    # -----------------------------------------------------------------------
    # Crash-Safe Staging, Atomic Promotion & Recovery Primitives
    # -----------------------------------------------------------------------

    def begin_import_operation(
        self,
        account_folder: str,
        source_id: str,
        operation_type: str,
        *,
        symbol_id: Optional[str] = None,
        symbol_name: Optional[str] = None,
        timeframe_id: Optional[str] = None,
        import_id: Optional[str] = None,
    ) -> str:
        paths = self.get_account_paths(account_folder)
        imp_id = import_id or make_import_id()
        tf_norm = normalize_timeframe_id(timeframe_id) if timeframe_id else None
        ts = now_ms()

        conn = open_connection(paths["sources_db"], create_missing=False)
        try:
            verify_lightweight(
                conn,
                paths["sources_db"],
                SOURCES_SCHEMA_VERSION,
                SOURCES_EXPECTED_TABLES,
                SOURCES_EXPECTED_INDEXES,
            )
            with db_transaction(conn, paths["sources_db"]):
                existing = conn.execute(
                    "SELECT * FROM import_operations WHERE import_id = ?",
                    (imp_id,),
                ).fetchone()
                if existing is not None:
                    status = str(existing["status"])
                    if status in ("failed", "interrupted", "cancelled"):
                        conn.execute(
                            """
                            UPDATE import_operations
                            SET source_id = ?,
                                symbol_id = ?,
                                symbol_name = ?,
                                timeframe_id = ?,
                                operation_type = ?,
                                status = 'started',
                                checkpoint = 'init',
                                is_complete_history = 0,
                                bars_imported = 0,
                                range_start_ms = NULL,
                                range_end_ms = NULL,
                                error_code = NULL,
                                error_message = NULL,
                                started_at = ?,
                                completed_at = NULL
                            WHERE import_id = ?
                            """,
                            (source_id, symbol_id, symbol_name, tf_norm, operation_type, ts, imp_id),
                        )
                    else:
                        raise DatabaseIntegrityError(
                            f"Cannot start import '{imp_id}': already exists with status '{status}'."
                        )
                else:
                    conn.execute(
                        """
                        INSERT INTO import_operations (
                            import_id, source_id, symbol_id, symbol_name, timeframe_id,
                            operation_type, status, checkpoint, is_complete_history,
                            bars_imported, started_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'started', 'init', 0, 0, ?)
                        """,
                        (imp_id, source_id, symbol_id, symbol_name, tf_norm, operation_type, ts),
                    )
            return imp_id
        finally:
            conn.close()

    def stage_ohlcv_candles(
        self,
        account_id: str,
        account_folder: str,
        timeframe_id: str,
        import_id: str,
        symbol_id: str,
        candles: Sequence[Dict[str, Any]],
    ) -> int:
        if not candles:
            return 0
        part = self.ensure_ohlcv_db(account_id, account_folder, timeframe_id)
        db_path = part["db_path"]
        tf_norm = part["timeframe_id"]

        conn = open_connection(db_path, create_missing=False)
        try:
            with db_transaction(conn, db_path):
                conn.executemany(
                    """
                    INSERT INTO ohlcv_staging (
                        import_id, account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(import_id, open_time_ms) DO UPDATE SET
                        open = excluded.open,
                        high = excluded.high,
                        low = excluded.low,
                        close = excluded.close,
                        tick_volume = excluded.tick_volume,
                        real_volume = excluded.real_volume,
                        spread = excluded.spread
                    """,
                    [
                        (
                            import_id,
                            account_id,
                            symbol_id,
                            tf_norm,
                            int(c["open_time_ms"]),
                            float(c["open"]),
                            float(c["high"]),
                            float(c["low"]),
                            float(c["close"]),
                            int(c.get("tick_volume", 0)),
                            int(c.get("real_volume", 0)),
                            int(c.get("spread", 0)),
                        )
                        for c in candles
                    ],
                )
            return len(candles)
        finally:
            conn.close()

    def promote_staged_ohlcv(
        self,
        account_id: str,
        account_folder: str,
        timeframe_id: str,
        import_id: str,
        symbol_id: str,
        *,
        is_complete_history: bool,
    ) -> Dict[str, Any]:
        """
        Atomically promotes verified rows from ohlcv_staging -> ohlcv_candles,
        verifies every single staged key exists in ohlcv_candles BEFORE deleting staging,
        records staged/inserted/preexisting counts in promoted_imports, and clears staging.
        Preserves all previously verified candles via ON CONFLICT DO NOTHING.
        """
        tf_norm, db_path, _ = self.get_ohlcv_db_path(account_folder, timeframe_id)
        conn = open_connection(db_path, create_missing=False)
        try:
            verify_lightweight(
                conn, db_path, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
            )
            ts = now_ms()
            with db_transaction(conn, db_path):
                agg = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                    FROM ohlcv_staging
                    WHERE import_id = ? AND account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (import_id, account_id, symbol_id, tf_norm),
                ).fetchone()
                staged_count = int(agg["cnt"]) if agg else 0
                if staged_count == 0:
                    raise DatabaseIntegrityError(
                        f"Cannot promote import '{import_id}': no staged candles found."
                    )

                total_for_import = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM ohlcv_staging WHERE import_id = ?",
                    (import_id,),
                ).fetchone()
                if int(total_for_import["cnt"]) != staged_count:
                    raise DatabaseIntegrityError(
                        f"Staged rows for '{import_id}' contain mismatched account/symbol/timeframe ownership."
                    )

                range_start = int(agg["min_ts"])
                range_end = int(agg["max_ts"])

                # Count keys already present in authoritative ohlcv_candles BEFORE promotion
                pre_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM ohlcv_staging s
                    JOIN ohlcv_candles c
                      ON c.account_id = s.account_id
                     AND c.symbol_id = s.symbol_id
                     AND c.timeframe_id = s.timeframe_id
                     AND c.open_time_ms = s.open_time_ms
                    WHERE s.import_id = ?
                    """,
                    (import_id,),
                ).fetchone()
                preexisting_count = int(pre_row["cnt"]) if pre_row else 0

                cur = conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    )
                    SELECT account_id, symbol_id, timeframe_id, open_time_ms,
                           open, high, low, close, tick_volume, real_volume, spread, import_id
                    FROM ohlcv_staging
                    WHERE import_id = ?
                    ON CONFLICT(account_id, symbol_id, timeframe_id, open_time_ms) DO NOTHING
                    """,
                    (import_id,),
                )
                rowcount_inserted = int(cur.rowcount) if cur.rowcount is not None and cur.rowcount >= 0 else None

                # Verify EVERY staged key now exists in authoritative ohlcv_candles BEFORE deleting staging
                missing_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM ohlcv_staging s
                    LEFT JOIN ohlcv_candles c
                      ON c.account_id = s.account_id
                     AND c.symbol_id = s.symbol_id
                     AND c.timeframe_id = s.timeframe_id
                     AND c.open_time_ms = s.open_time_ms
                    WHERE s.import_id = ?
                      AND c.open_time_ms IS NULL
                    """,
                    (import_id,),
                ).fetchone()
                missing_count = int(missing_row["cnt"]) if missing_row else staged_count
                if missing_count != 0:
                    raise DatabaseIntegrityError(
                        f"Promotion verification failed for '{import_id}': {missing_count} staged candle key(s) missing from authoritative ohlcv_candles."
                    )

                owned_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM ohlcv_staging s
                    JOIN ohlcv_candles c
                      ON c.account_id = s.account_id
                     AND c.symbol_id = s.symbol_id
                     AND c.timeframe_id = s.timeframe_id
                     AND c.open_time_ms = s.open_time_ms
                    WHERE s.import_id = ?
                      AND c.import_id = ?
                    """,
                    (import_id, import_id),
                ).fetchone()
                inserted_count = int(owned_row["cnt"]) if owned_row else 0

                if rowcount_inserted is not None and rowcount_inserted != inserted_count:
                    raise DatabaseIntegrityError(
                        f"Promotion count mismatch for '{import_id}': rowcount={rowcount_inserted}, verified_inserted={inserted_count}."
                    )
                if inserted_count + preexisting_count != staged_count:
                    raise DatabaseIntegrityError(
                        f"Promotion reconciliation failed for '{import_id}': staged={staged_count}, inserted={inserted_count}, preexisting={preexisting_count}."
                    )

                conn.execute(
                    """
                    INSERT INTO promoted_imports (
                        import_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, staged_count,
                        inserted_count, preexisting_count, accounting_verified,
                        is_complete_history, promoted_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                    """,
                    (
                        import_id,
                        account_id,
                        symbol_id,
                        tf_norm,
                        range_start,
                        range_end,
                        staged_count,
                        inserted_count,
                        preexisting_count,
                        1 if is_complete_history else 0,
                        ts,
                    ),
                )
                conn.execute("DELETE FROM ohlcv_staging WHERE import_id = ?", (import_id,))

            verify_row = conn.execute(
                """
                SELECT COUNT(*) AS cnt
                FROM ohlcv_candles
                WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                  AND open_time_ms BETWEEN ? AND ?
                """,
                (account_id, symbol_id, tf_norm, range_start, range_end),
            ).fetchone()
            persisted_in_range = int(verify_row["cnt"]) if verify_row else 0

            return {
                "ok": True,
                "import_id": import_id,
                "staged_count": staged_count,
                "inserted_count": inserted_count,
                "preexisting_count": preexisting_count,
                "persisted_in_range": persisted_in_range,
                "range_start_ms": range_start,
                "range_end_ms": range_end,
                "is_complete_history": is_complete_history,
            }
        finally:
            conn.close()

    def get_ohlcv_series_bounds(
        self,
        account_id: str,
        account_folder: str,
        symbol_id: str,
        timeframe_id: str,
    ) -> Dict[str, Any]:
        """
        Read-only summary of authoritative ohlcv_candles count and earliest/latest
        timestamps for (account_id, symbol_id, timeframe_id).
        """
        tf_norm, db_path, rel_path = self.get_ohlcv_db_path(account_folder, timeframe_id)
        if not os.path.isfile(db_path):
            return {
                "exists": False,
                "db_path": db_path,
                "rel_path": rel_path,
                "timeframe_id": tf_norm,
                "bar_count": 0,
                "earliest_ms": None,
                "latest_ms": None,
            }

        conn = open_connection(db_path, readonly=True, create_missing=False)
        try:
            verify_lightweight(
                conn, db_path, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
            )
            agg = conn.execute(
                """
                SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                FROM ohlcv_candles
                WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                """,
                (account_id, symbol_id, tf_norm),
            ).fetchone()
            cnt = int(agg["cnt"]) if agg else 0
            return {
                "exists": True,
                "db_path": db_path,
                "rel_path": rel_path,
                "timeframe_id": tf_norm,
                "bar_count": cnt,
                "earliest_ms": int(agg["min_ts"]) if agg and agg["min_ts"] is not None else None,
                "latest_ms": int(agg["max_ts"]) if agg and agg["max_ts"] is not None else None,
            }
        finally:
            conn.close()

    def replace_ohlcv_from_staging(
        self,
        account_id: str,
        account_folder: str,
        timeframe_id: str,
        import_id: str,
        symbol_id: str,
        *,
        is_complete_history: bool,
    ) -> Dict[str, Any]:
        """
        Atomically replaces all authoritative candles for (account_id, symbol_id, timeframe_id)
        with already-staged replacement rows in a single BEGIN IMMEDIATE transaction.
        Never deletes prior authoritative candles unless validated staged rows exist.
        Preserves all unrelated symbols stored in the same OHLCV partition DB.
        """
        tf_norm, db_path, _ = self.get_ohlcv_db_path(account_folder, timeframe_id)
        conn = open_connection(db_path, create_missing=False)
        try:
            verify_lightweight(
                conn, db_path, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
            )
            ts = now_ms()
            with db_transaction(conn, db_path):
                agg = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                    FROM ohlcv_staging
                    WHERE import_id = ? AND account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (import_id, account_id, symbol_id, tf_norm),
                ).fetchone()
                staged_count = int(agg["cnt"]) if agg else 0
                if staged_count <= 0:
                    raise DatabaseIntegrityError(
                        f"Refusing replacement for '{import_id}': no staged replacement candles exist."
                    )

                total_for_import = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM ohlcv_staging WHERE import_id = ?",
                    (import_id,),
                ).fetchone()
                if int(total_for_import["cnt"]) != staged_count:
                    raise DatabaseIntegrityError(
                        f"Staged replacement rows for '{import_id}' contain mismatched ownership."
                    )

                range_start = int(agg["min_ts"])
                range_end = int(agg["max_ts"])

                prev_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM ohlcv_candles
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, symbol_id, tf_norm),
                ).fetchone()
                replaced_previous_count = int(prev_row["cnt"]) if prev_row else 0

                # Clear only the target (account_id, symbol_id, timeframe_id) inside atomic tx
                conn.execute(
                    """
                    DELETE FROM ohlcv_candles
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, symbol_id, tf_norm),
                )
                conn.execute(
                    """
                    DELETE FROM promoted_imports
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, symbol_id, tf_norm),
                )

                cur = conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    )
                    SELECT account_id, symbol_id, timeframe_id, open_time_ms,
                           open, high, low, close, tick_volume, real_volume, spread, import_id
                    FROM ohlcv_staging
                    WHERE import_id = ?
                    """,
                    (import_id,),
                )
                inserted_count = int(cur.rowcount) if cur.rowcount is not None and cur.rowcount >= 0 else staged_count

                after_agg = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                    FROM ohlcv_candles
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, symbol_id, tf_norm),
                ).fetchone()
                actual_count = int(after_agg["cnt"]) if after_agg else 0
                if (
                    actual_count != staged_count
                    or inserted_count != staged_count
                    or int(after_agg["min_ts"]) != range_start
                    or int(after_agg["max_ts"]) != range_end
                ):
                    raise DatabaseIntegrityError(
                        f"Atomic replacement verification failed for '{import_id}': staged={staged_count}, actual={actual_count}."
                    )

                conn.execute(
                    """
                    INSERT INTO promoted_imports (
                        import_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, staged_count,
                        inserted_count, preexisting_count, accounting_verified,
                        is_complete_history, promoted_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
                    """,
                    (
                        import_id,
                        account_id,
                        symbol_id,
                        tf_norm,
                        range_start,
                        range_end,
                        staged_count,
                        staged_count,
                        1 if is_complete_history else 0,
                        ts,
                    ),
                )
                conn.execute("DELETE FROM ohlcv_staging WHERE import_id = ?", (import_id,))

            return {
                "ok": True,
                "import_id": import_id,
                "staged_count": staged_count,
                "inserted_count": staged_count,
                "preexisting_count": 0,
                "replaced_previous_count": replaced_previous_count,
                "range_start_ms": range_start,
                "range_end_ms": range_end,
                "is_complete_history": is_complete_history,
            }
        finally:
            conn.close()

    def coalesce_verified_coverage(
        self,
        account_id: str,
        account_folder: str,
        symbol_id: str,
        timeframe_id: str,
        *,
        is_complete_history: bool,
        import_id: str,
    ) -> Dict[str, Any]:
        """
        Reconciles verified coverage_segments in assets.sqlite into one continuous
        segment matching the true authoritative bounds & candle count in OHLCV/<tf>.sqlite.
        Prevents weekend/closure incremental updates from fragmenting coverage segments.
        """
        bounds = self.get_ohlcv_series_bounds(account_id, account_folder, symbol_id, timeframe_id)
        tf_norm = bounds["timeframe_id"]
        if not bounds["exists"] or bounds["bar_count"] <= 0 or bounds["earliest_ms"] is None or bounds["latest_ms"] is None:
            raise DatabaseIntegrityError(
                f"Cannot update verified coverage for ({account_id}, {symbol_id}, {tf_norm}): no authoritative candles exist."
            )

        min_ts = int(bounds["earliest_ms"])
        max_ts = int(bounds["latest_ms"])
        actual_count = int(bounds["bar_count"])

        paths = self.get_account_paths(account_folder)
        seg_id = make_segment_id(account_id, symbol_id, tf_norm, min_ts, max_ts)
        ts = now_ms()
        a_conn = open_connection(paths["assets_db"], create_missing=False)
        try:
            with db_transaction(a_conn, paths["assets_db"]):
                a_conn.execute(
                    """
                    DELETE FROM coverage_segments
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, symbol_id, tf_norm),
                )
                a_conn.execute(
                    """
                    INSERT INTO coverage_segments (
                        segment_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, bar_count, is_complete_history,
                        last_import_id, verified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        seg_id,
                        account_id,
                        symbol_id,
                        tf_norm,
                        min_ts,
                        max_ts,
                        actual_count,
                        1 if is_complete_history else 0,
                        import_id,
                        ts,
                    ),
                )
                row = a_conn.execute(
                    "SELECT * FROM coverage_segments WHERE segment_id = ?", (seg_id,)
                ).fetchone()
                return dict(row)
        finally:
            a_conn.close()

    def record_verified_coverage(
        self,
        account_id: str,
        account_folder: str,
        symbol_id: str,
        timeframe_id: str,
        range_start_ms: int,
        range_end_ms: int,
        bar_count: int,
        *,
        is_complete_history: bool,
        import_id: str,
    ) -> Dict[str, Any]:
        """
        Records a verified coverage segment in assets.sqlite ONLY after verifying
        authoritative candles exist in OHLCV/<tf>.sqlite.
        """
        tf_norm, ohlcv_path, _ = self.get_ohlcv_db_path(account_folder, timeframe_id)
        o_conn = open_connection(ohlcv_path, readonly=True, create_missing=False)
        try:
            cnt_row = o_conn.execute(
                """
                SELECT COUNT(*) AS cnt
                FROM ohlcv_candles
                WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                  AND open_time_ms BETWEEN ? AND ?
                """,
                (account_id, symbol_id, tf_norm, range_start_ms, range_end_ms),
            ).fetchone()
            actual_count = int(cnt_row["cnt"]) if cnt_row else 0
            if actual_count <= 0:
                raise DatabaseIntegrityError(
                    f"Refusing to mark coverage verified: no candles exist in '{ohlcv_path}' for [{range_start_ms}, {range_end_ms}]."
                )
        finally:
            o_conn.close()

        paths = self.get_account_paths(account_folder)
        seg_id = make_segment_id(account_id, symbol_id, tf_norm, range_start_ms, range_end_ms)
        ts = now_ms()
        a_conn = open_connection(paths["assets_db"], create_missing=False)
        try:
            with db_transaction(a_conn, paths["assets_db"]):
                a_conn.execute(
                    """
                    INSERT INTO coverage_segments (
                        segment_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, bar_count, is_complete_history,
                        last_import_id, verified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(symbol_id, timeframe_id, range_start_ms, range_end_ms) DO UPDATE SET
                        bar_count = excluded.bar_count,
                        is_complete_history = excluded.is_complete_history,
                        last_import_id = excluded.last_import_id,
                        verified_at = excluded.verified_at
                    """,
                    (
                        seg_id,
                        account_id,
                        symbol_id,
                        tf_norm,
                        range_start_ms,
                        range_end_ms,
                        bar_count,
                        1 if is_complete_history else 0,
                        import_id,
                        ts,
                    ),
                )
                row = a_conn.execute(
                    "SELECT * FROM coverage_segments WHERE segment_id = ?", (seg_id,)
                ).fetchone()
                return dict(row)
        finally:
            a_conn.close()

    def complete_import_operation(
        self,
        account_folder: str,
        import_id: str,
        *,
        bars_imported: int,
        range_start_ms: Optional[int],
        range_end_ms: Optional[int],
        is_complete_history: bool,
    ) -> None:
        paths = self.get_account_paths(account_folder)
        ts = now_ms()
        conn = open_connection(paths["sources_db"], create_missing=False)
        try:
            with db_transaction(conn, paths["sources_db"]):
                conn.execute(
                    """
                    UPDATE import_operations
                    SET status = 'completed',
                        checkpoint = 'done',
                        is_complete_history = ?,
                        bars_imported = ?,
                        range_start_ms = ?,
                        range_end_ms = ?,
                        completed_at = ?
                    WHERE import_id = ?
                    """,
                    (1 if is_complete_history else 0, bars_imported, range_start_ms, range_end_ms, ts, import_id),
                )
        finally:
            conn.close()

    def reconcile_account(self, account_id: str, account_folder: str) -> Dict[str, Any]:
        """
        Crash-safe recovery for interrupted imports:
        - Never deletes from authoritative ohlcv_candles.
        - Cleans unpromoted ohlcv_staging rows and marks import_operations='interrupted'.
        - If atomic promotion already committed (present in promoted_imports), verifies
          and finishes coverage_segments + completed status without losing history.
        """
        paths = self.get_account_paths(account_folder)
        s_conn = open_connection(paths["sources_db"], create_missing=False)
        recovered: List[Dict[str, Any]] = []
        try:
            verify_full_integrity(
                s_conn, paths["sources_db"], SOURCES_SCHEMA_VERSION, SOURCES_EXPECTED_TABLES, SOURCES_EXPECTED_INDEXES
            )
            stale_ops = s_conn.execute(
                "SELECT * FROM import_operations WHERE status = 'started' ORDER BY started_at ASC"
            ).fetchall()
            if not stale_ops:
                return {"ok": True, "reconciled": [], "clean": True}

            a_conn = open_connection(paths["assets_db"], create_missing=False)
            try:
                verify_full_integrity(
                    a_conn, paths["assets_db"], ASSETS_SCHEMA_VERSION, ASSETS_EXPECTED_TABLES, ASSETS_EXPECTED_INDEXES
                )

                for op in stale_ops:
                    imp_id = op["import_id"]
                    tf_id = op["timeframe_id"]
                    sym_id = op["symbol_id"]
                    if not tf_id:
                        with db_transaction(s_conn, paths["sources_db"]):
                            s_conn.execute(
                                """
                                UPDATE import_operations
                                SET status = 'interrupted', error_code = 'INTERRUPTED_IMPORT',
                                    error_message = 'Import interrupted before staging.', completed_at = ?
                                WHERE import_id = ?
                                """,
                                (now_ms(), imp_id),
                            )
                        recovered.append({"import_id": imp_id, "action": "marked_interrupted"})
                        continue

                    _, ohlcv_path, _ = self.get_ohlcv_db_path(account_folder, tf_id)
                    if not os.path.isfile(ohlcv_path):
                        with db_transaction(s_conn, paths["sources_db"]):
                            s_conn.execute(
                                """
                                UPDATE import_operations
                                SET status = 'interrupted', error_code = 'INTERRUPTED_IMPORT',
                                    error_message = 'Import interrupted before OHLCV staging creation.', completed_at = ?
                                WHERE import_id = ?
                                """,
                                (now_ms(), imp_id),
                            )
                        recovered.append({"import_id": imp_id, "action": "marked_interrupted_no_ohlcv"})
                        continue

                    o_conn = open_connection(ohlcv_path, create_missing=False)
                    try:
                        apply_migrations(
                            o_conn, ohlcv_path, OHLCV_MIGRATIONS, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
                        )
                        verify_full_integrity(
                            o_conn, ohlcv_path, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
                        )
                        promo = o_conn.execute(
                            "SELECT * FROM promoted_imports WHERE import_id = ?",
                            (imp_id,),
                        ).fetchone()

                        if promo is None:
                            # Crash occurred BEFORE atomic promotion: safe to drop unpromoted staging only
                            with db_transaction(o_conn, ohlcv_path):
                                o_conn.execute("DELETE FROM ohlcv_staging WHERE import_id = ?", (imp_id,))
                            with db_transaction(s_conn, paths["sources_db"]):
                                s_conn.execute(
                                    """
                                    UPDATE import_operations
                                    SET status = 'interrupted',
                                        error_code = 'INTERRUPTED_IMPORT',
                                        error_message = 'Import interrupted prior to atomic promotion; staging cleaned.',
                                        completed_at = ?
                                    WHERE import_id = ?
                                    """,
                                    (now_ms(), imp_id),
                                )
                            recovered.append({"import_id": imp_id, "action": "cleaned_staging_marked_interrupted"})
                        else:
                            # Atomic promotion DID commit: verify counts, empty staging, & candle ownership
                            staged_cnt = int(promo["staged_count"])
                            accounting_verified = int(promo["accounting_verified"])

                            rem_staging = o_conn.execute(
                                "SELECT COUNT(*) AS cnt FROM ohlcv_staging WHERE import_id = ?",
                                (imp_id,),
                            ).fetchone()
                            if rem_staging and int(rem_staging["cnt"]) != 0:
                                raise DatabaseIntegrityError(
                                    f"Promoted import '{imp_id}' still has {rem_staging['cnt']} uncleaned staging rows."
                                )

                            cnt = o_conn.execute(
                                """
                                SELECT COUNT(*) AS cnt FROM ohlcv_candles
                                WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                  AND open_time_ms BETWEEN ? AND ?
                                """,
                                (account_id, sym_id, tf_id, promo["range_start_ms"], promo["range_end_ms"]),
                            ).fetchone()
                            actual_cnt = int(cnt["cnt"]) if cnt else 0
                            if actual_cnt < staged_cnt:
                                raise DatabaseIntegrityError(
                                    f"Promoted import '{imp_id}' failed candle range verification during recovery."
                                )

                            if accounting_verified == 1:
                                if promo["inserted_count"] is None or promo["preexisting_count"] is None:
                                    raise DatabaseIntegrityError(
                                        f"Promoted import '{imp_id}' marked accounting_verified=1 with NULL counts."
                                    )
                                inserted_cnt = int(promo["inserted_count"])
                                preexisting_cnt = int(promo["preexisting_count"])
                                if staged_cnt != inserted_cnt + preexisting_cnt:
                                    raise DatabaseIntegrityError(
                                        f"Promoted import '{imp_id}' has inconsistent counts: "
                                        f"staged={staged_cnt}, inserted={inserted_cnt}, preexisting={preexisting_cnt}."
                                    )

                                owned_row = o_conn.execute(
                                    """
                                    SELECT COUNT(*) AS cnt FROM ohlcv_candles
                                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                      AND import_id = ?
                                    """,
                                    (account_id, sym_id, tf_id, imp_id),
                                ).fetchone()
                                actual_owned = int(owned_row["cnt"]) if owned_row else 0
                                if actual_owned != inserted_cnt:
                                    raise DatabaseIntegrityError(
                                        f"Promoted import '{imp_id}' ownership count mismatch: "
                                        f"expected {inserted_cnt}, found {actual_owned}."
                                    )
                            else:
                                # Legacy v1 promotion record without split accounting
                                if promo["inserted_count"] is not None or promo["preexisting_count"] is not None:
                                    raise DatabaseIntegrityError(
                                        f"Promoted import '{imp_id}' marked accounting_verified=0 with non-NULL counts."
                                    )

                            op_type = str(op["operation_type"] or "")
                            if op_type in ("refresh_full_replacement", "refresh_incremental"):
                                bounds_agg = o_conn.execute(
                                    """
                                    SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                                    FROM ohlcv_candles
                                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                    """,
                                    (account_id, sym_id, tf_id),
                                ).fetchone()
                                full_cnt = int(bounds_agg["cnt"]) if bounds_agg else actual_cnt
                                full_start = int(bounds_agg["min_ts"]) if bounds_agg and bounds_agg["min_ts"] is not None else int(promo["range_start_ms"])
                                full_end = int(bounds_agg["max_ts"]) if bounds_agg and bounds_agg["max_ts"] is not None else int(promo["range_end_ms"])
                                full_seg_id = make_segment_id(account_id, sym_id, tf_id, full_start, full_end)
                                with db_transaction(a_conn, paths["assets_db"]):
                                    if op_type == "refresh_full_replacement":
                                        a_conn.execute(
                                            """
                                            DELETE FROM coverage_segments
                                            WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                            """,
                                            (account_id, sym_id, tf_id),
                                        )
                                    else:
                                        # Incremental refresh coalesces prior segments safely into the verified full span
                                        a_conn.execute(
                                            """
                                            DELETE FROM coverage_segments
                                            WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                            """,
                                            (account_id, sym_id, tf_id),
                                        )
                                    a_conn.execute(
                                        """
                                        INSERT INTO coverage_segments (
                                            segment_id, account_id, symbol_id, timeframe_id,
                                            range_start_ms, range_end_ms, bar_count, is_complete_history,
                                            last_import_id, verified_at
                                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                        """,
                                        (
                                            full_seg_id,
                                            account_id,
                                            sym_id,
                                            tf_id,
                                            full_start,
                                            full_end,
                                            full_cnt,
                                            int(promo["is_complete_history"]),
                                            imp_id,
                                            now_ms(),
                                        ),
                                    )
                            else:
                                seg_id = make_segment_id(
                                    account_id, sym_id, tf_id, int(promo["range_start_ms"]), int(promo["range_end_ms"])
                                )
                                with db_transaction(a_conn, paths["assets_db"]):
                                    a_conn.execute(
                                        """
                                        INSERT INTO coverage_segments (
                                            segment_id, account_id, symbol_id, timeframe_id,
                                            range_start_ms, range_end_ms, bar_count, is_complete_history,
                                            last_import_id, verified_at
                                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                        ON CONFLICT(symbol_id, timeframe_id, range_start_ms, range_end_ms) DO UPDATE SET
                                            bar_count = excluded.bar_count,
                                            is_complete_history = excluded.is_complete_history,
                                            last_import_id = excluded.last_import_id,
                                            verified_at = excluded.verified_at
                                        """,
                                        (
                                            seg_id,
                                            account_id,
                                            sym_id,
                                            tf_id,
                                            int(promo["range_start_ms"]),
                                            int(promo["range_end_ms"]),
                                            actual_cnt,
                                            int(promo["is_complete_history"]),
                                            imp_id,
                                            now_ms(),
                                        ),
                                    )
                            with db_transaction(s_conn, paths["sources_db"]):
                                s_conn.execute(
                                    """
                                    UPDATE import_operations
                                    SET status = 'completed',
                                        checkpoint = 'done',
                                        is_complete_history = ?,
                                        bars_imported = ?,
                                        range_start_ms = ?,
                                        range_end_ms = ?,
                                        completed_at = ?
                                    WHERE import_id = ?
                                    """,
                                    (
                                        int(promo["is_complete_history"]),
                                        int(promo["staged_count"]),
                                        int(promo["range_start_ms"]),
                                        int(promo["range_end_ms"]),
                                        now_ms(),
                                        imp_id,
                                    ),
                                )
                            recovered.append({"import_id": imp_id, "action": "finalized_promoted_import"})
                    finally:
                        o_conn.close()
            finally:
                a_conn.close()

            return {"ok": True, "reconciled": recovered, "clean": False}
        finally:
            s_conn.close()

    # -----------------------------------------------------------------------
    # Authoritative Readers (for Registry Sync & Verification)
    # -----------------------------------------------------------------------

    def get_authoritative_coverage_segments(
        self, account_id: str, account_folder: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            verify_lightweight(
                conn, paths["assets_db"], ASSETS_SCHEMA_VERSION, ASSETS_EXPECTED_TABLES, ASSETS_EXPECTED_INDEXES
            )
            rows = conn.execute(
                """
                SELECT cs.*, s.symbol_name
                FROM coverage_segments cs
                JOIN symbols s ON s.symbol_id = cs.symbol_id
                WHERE cs.account_id = ?
                ORDER BY s.symbol_name, cs.timeframe_id, cs.range_start_ms
                """,
                (account_id,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def list_ohlcv_partitions(
        self, account_id: str, account_folder: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        ohlcv_dir = paths["ohlcv_dir"]
        if not os.path.isdir(ohlcv_dir):
            return []

        results: List[Dict[str, Any]] = []
        for fname in sorted(os.listdir(ohlcv_dir)):
            if not fname.endswith(".sqlite"):
                continue
            tf_raw = fname[:-7]
            abs_p = os.path.join(ohlcv_dir, fname)
            rel_p = os.path.join("accounts", folder, "OHLCV", fname)
            try:
                tf_norm = normalize_timeframe_id(tf_raw)
                conn = open_connection(abs_p, readonly=True, create_missing=False)
                try:
                    ver = verify_lightweight(
                        conn, abs_p, OHLCV_SCHEMA_VERSION, OHLCV_EXPECTED_TABLES, OHLCV_EXPECTED_INDEXES
                    )
                    results.append(
                        {
                            "timeframe_id": tf_norm,
                            "db_path": abs_p,
                            "rel_path": rel_p,
                            "status": "ready",
                            "schema_version": ver["schema_version"],
                            "integrity_status": ver["check_level"],
                        }
                    )
                finally:
                    conn.close()
            except DatabaseError as exc:
                if exc.code == "INCOMPATIBLE_SCHEMA":
                    status = "incompatible"
                elif exc.code == "SCHEMA_MIGRATION_FAILED":
                    status = "pending"
                else:
                    status = "corrupted"
                results.append(
                    {
                        "timeframe_id": tf_raw,
                        "db_path": abs_p,
                        "rel_path": rel_p,
                        "status": status,
                        "schema_version": exc.details.get("current_version", 0),
                        "integrity_status": "failed" if status == "corrupted" else "unknown",
                        "error": exc.message,
                    }
                )
        return results

    # -----------------------------------------------------------------------
    # Import Operation Checkpoints & Terminal States
    # -----------------------------------------------------------------------

    def update_import_checkpoint(
        self,
        account_folder: str,
        import_id: str,
        checkpoint: str,
        *,
        symbol_id: Optional[str] = None,
        symbol_name: Optional[str] = None,
        timeframe_id: Optional[str] = None,
        is_complete_history: Optional[bool] = None,
    ) -> None:
        if checkpoint not in ("init", "fetching", "staging", "promoted", "coverage_updated", "done"):
            raise InvalidIdentityError(f"Unsupported import checkpoint: {checkpoint!r}")

        paths = self.get_account_paths(account_folder)
        tf_norm = normalize_timeframe_id(timeframe_id) if timeframe_id else None
        clean_sym = normalize_symbol_name(symbol_name) if symbol_name else None
        complete_int = (1 if is_complete_history else 0) if is_complete_history is not None else None

        conn = open_connection(paths["sources_db"], create_missing=False)
        try:
            verify_lightweight(
                conn,
                paths["sources_db"],
                SOURCES_SCHEMA_VERSION,
                SOURCES_EXPECTED_TABLES,
                SOURCES_EXPECTED_INDEXES,
            )
            with db_transaction(conn, paths["sources_db"]):
                cur = conn.execute(
                    """
                    UPDATE import_operations
                    SET checkpoint = ?,
                        symbol_id = COALESCE(?, symbol_id),
                        symbol_name = COALESCE(?, symbol_name),
                        timeframe_id = COALESCE(?, timeframe_id),
                        is_complete_history = COALESCE(?, is_complete_history)
                    WHERE import_id = ?
                    """,
                    (checkpoint, symbol_id, clean_sym, tf_norm, complete_int, import_id),
                )
                if cur.rowcount == 0:
                    raise DatabaseIntegrityError(f"Import operation '{import_id}' does not exist.")
        finally:
            conn.close()

    def fail_import_operation(
        self,
        account_folder: str,
        import_id: str,
        *,
        error_code: str,
        error_message: str,
        status: str = "failed",
    ) -> None:
        if status not in ("failed", "cancelled", "interrupted"):
            raise InvalidIdentityError(f"Invalid failure status: {status!r}")

        paths = self.get_account_paths(account_folder)
        ts = now_ms()
        conn = open_connection(paths["sources_db"], create_missing=False)
        try:
            verify_lightweight(
                conn,
                paths["sources_db"],
                SOURCES_SCHEMA_VERSION,
                SOURCES_EXPECTED_TABLES,
                SOURCES_EXPECTED_INDEXES,
            )
            with db_transaction(conn, paths["sources_db"]):
                conn.execute(
                    """
                    UPDATE import_operations
                    SET status = ?,
                        error_code = ?,
                        error_message = ?,
                        completed_at = ?
                    WHERE import_id = ? AND status = 'started'
                    """,
                    (status, error_code, error_message, ts, import_id),
                )
        finally:
            conn.close()

    def cleanup_unpromoted_staging(
        self,
        account_folder: str,
        timeframe_id: str,
        import_id: str,
    ) -> int:
        """
        Safely drops unpromoted ohlcv_staging rows for import_id only when
        promoted_imports has no record for that import_id.
        """
        _, db_path, _ = self.get_ohlcv_db_path(account_folder, timeframe_id)
        if not os.path.isfile(db_path):
            return 0
        conn = open_connection(db_path, create_missing=False)
        try:
            verify_lightweight(
                conn,
                db_path,
                OHLCV_SCHEMA_VERSION,
                OHLCV_EXPECTED_TABLES,
                OHLCV_EXPECTED_INDEXES,
            )
            with db_transaction(conn, db_path):
                promo = conn.execute(
                    "SELECT 1 FROM promoted_imports WHERE import_id = ?",
                    (import_id,),
                ).fetchone()
                if promo is not None:
                    return 0
                cur = conn.execute(
                    "DELETE FROM ohlcv_staging WHERE import_id = ?",
                    (import_id,),
                )
                return int(cur.rowcount or 0)
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # Symbol Discovery & Metadata Persistence (Phase 2B)
    # -----------------------------------------------------------------------

    @staticmethod
    def _read_field(obj: Any, *names: str) -> Any:
        if obj is None:
            return None
        if isinstance(obj, dict):
            for name in names:
                if name in obj:
                    return obj[name]
            return None
        for name in names:
            if hasattr(obj, name):
                return getattr(obj, name)
        return None

    @staticmethod
    def _make_group_id(account_id: str, source_id: str, group_path: str) -> str:
        digest = hashlib.sha256(
            f"v2:group:{account_id}:{source_id}:{group_path}".encode("utf-8")
        ).hexdigest()[:24]
        return f"grp_{digest}"

    def _upsert_symbol_group_path(
        self,
        conn: Any,
        account_id: str,
        source_id: str,
        raw_path: Optional[str],
        ts: int,
    ) -> Optional[str]:
        if not raw_path or not str(raw_path).strip():
            return None
        parts = [p.strip() for p in str(raw_path).replace("/", "\\").split("\\") if p.strip()]
        if not parts:
            return None

        parent_id: Optional[str] = None
        current_path_parts: List[str] = []
        last_group_id: Optional[str] = None

        for part in parts:
            current_path_parts.append(part)
            seg_path = "\\".join(current_path_parts)
            candidate_id = self._make_group_id(account_id, source_id, seg_path)
            conn.execute(
                """
                INSERT INTO symbol_groups (
                    group_id, source_id, group_path, name, parent_group_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(source_id, group_path) DO UPDATE SET
                    name = excluded.name,
                    parent_group_id = COALESCE(excluded.parent_group_id, symbol_groups.parent_group_id)
                """,
                (candidate_id, source_id, seg_path, part, parent_id, ts),
            )
            row = conn.execute(
                "SELECT group_id FROM symbol_groups WHERE source_id = ? AND group_path = ?",
                (source_id, seg_path),
            ).fetchone()
            last_group_id = row["group_id"] if row is not None else candidate_id
            parent_id = last_group_id

        return last_group_id

    @classmethod
    def _serialize_metadata_payload(cls, meta: Any) -> Optional[Dict[str, Any]]:
        if meta is None:
            return None
        if hasattr(meta, "to_dict") and callable(meta.to_dict):
            raw_dict = dict(meta.to_dict())
        elif isinstance(meta, dict):
            raw_dict = dict(meta)
        else:
            raw_dict = {}

        digits_raw = cls._read_field(meta, "digits")
        point_raw = cls._read_field(meta, "point")
        if digits_raw is None or point_raw is None:
            return None

        spread_raw = cls._read_field(meta, "spread")
        session_schedule = cls._read_field(meta, "session_schedule")
        session_schedule_json = (
            json.dumps(session_schedule) if isinstance(session_schedule, dict) else None
        )

        return {
            "digits": int(digits_raw),
            "point": float(point_raw),
            "tick_size": float(v) if (v := cls._read_field(meta, "tick_size", "trade_tick_size")) is not None else None,
            "tick_value": float(v) if (v := cls._read_field(meta, "tick_value", "trade_tick_value")) is not None else None,
            "contract_size": float(v) if (v := cls._read_field(meta, "contract_size", "trade_contract_size")) is not None else None,
            "spread": int(spread_raw) if spread_raw is not None else None,
            "currency_base": cls._read_field(meta, "currency_base"),
            "currency_profit": cls._read_field(meta, "currency_profit"),
            "currency_margin": cls._read_field(meta, "currency_margin"),
            "volume_min": float(v) if (v := cls._read_field(meta, "volume_min")) is not None else None,
            "volume_max": float(v) if (v := cls._read_field(meta, "volume_max")) is not None else None,
            "volume_step": float(v) if (v := cls._read_field(meta, "volume_step")) is not None else None,
            "stops_level": int(v) if (v := cls._read_field(meta, "stops_level", "trade_stops_level")) is not None else None,
            "session_schedule_json": session_schedule_json,
            "raw_json": json.dumps(raw_dict) if raw_dict else None,
        }

    def upsert_symbols_and_metadata(
        self,
        account_id: str,
        account_folder: str,
        source_id: str,
        symbols: Sequence[Any],
        *,
        metadata_by_symbol: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Safely registers or updates discovered broker symbols, group hierarchies,
        and available metadata inside assets.sqlite without touching unrelated
        symbols or coverage segments, and without fabricating missing fields.
        """
        paths = self.get_account_paths(account_folder)

        # Verify (account_id, source_id) ownership in sources.sqlite before writing assets.
        s_conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
        try:
            verify_lightweight(
                s_conn,
                paths["sources_db"],
                SOURCES_SCHEMA_VERSION,
                SOURCES_EXPECTED_TABLES,
                SOURCES_EXPECTED_INDEXES,
            )
            src_row = s_conn.execute(
                "SELECT source_id, account_id FROM data_sources WHERE source_id = ? AND account_id = ?",
                (source_id, account_id),
            ).fetchone()
            if src_row is None:
                raise ForeignKeyViolationError(
                    f"Data source '{source_id}' is not registered for account '{account_id}'."
                )
        finally:
            s_conn.close()

        meta_lookup: Dict[str, Any] = dict(metadata_by_symbol or {})
        symbol_ids: Dict[str, str] = {}
        upserted_symbols = 0
        upserted_metadata = 0
        ts = now_ms()

        a_conn = open_connection(paths["assets_db"], create_missing=False)
        try:
            verify_lightweight(
                a_conn,
                paths["assets_db"],
                ASSETS_SCHEMA_VERSION,
                ASSETS_EXPECTED_TABLES,
                ASSETS_EXPECTED_INDEXES,
            )
            with db_transaction(a_conn, paths["assets_db"]):
                for sym_item in symbols:
                    raw_name = self._read_field(sym_item, "name", "symbol_name")
                    if raw_name is None:
                        raise InvalidIdentityError("Discovered symbol record is missing 'name'.")
                    try:
                        exact_name = normalize_symbol_name(str(raw_name))
                        sym_id = make_symbol_id(account_id, source_id, exact_name)
                    except IdentityValidationError as exc:
                        raise InvalidIdentityError(str(exc)) from exc

                    group_path = self._read_field(sym_item, "path", "group_path")
                    group_id = self._upsert_symbol_group_path(
                        a_conn, account_id, source_id, group_path, ts
                    )
                    category = self._read_field(sym_item, "category")
                    sub_category = self._read_field(sym_item, "sub_category")
                    description = self._read_field(sym_item, "description")
                    trade_mode = self._read_field(sym_item, "trade_mode")
                    is_tradable = 0 if trade_mode == 0 else 1

                    a_conn.execute(
                        """
                        INSERT INTO symbols (
                            symbol_id, source_id, symbol_name, group_id,
                            category, sub_category, description,
                            is_tradable, is_active, discovered_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                        ON CONFLICT(symbol_id) DO UPDATE SET
                            group_id = COALESCE(excluded.group_id, symbols.group_id),
                            category = COALESCE(excluded.category, symbols.category),
                            sub_category = COALESCE(excluded.sub_category, symbols.sub_category),
                            description = COALESCE(excluded.description, symbols.description),
                            is_tradable = excluded.is_tradable,
                            is_active = 1,
                            updated_at = excluded.updated_at
                        """,
                        (
                            sym_id,
                            source_id,
                            exact_name,
                            group_id,
                            category,
                            sub_category,
                            description,
                            is_tradable,
                            ts,
                            ts,
                        ),
                    )
                    symbol_ids[exact_name] = sym_id
                    upserted_symbols += 1

                    meta_source = meta_lookup.get(exact_name)
                    if meta_source is None and (
                        self._read_field(sym_item, "digits") is not None
                        and self._read_field(sym_item, "point") is not None
                    ):
                        meta_source = sym_item

                    meta_payload = self._serialize_metadata_payload(meta_source)
                    if meta_payload is not None:
                        if meta_payload["spread"] is not None:
                            a_conn.execute(
                                """
                                INSERT INTO symbol_metadata (
                                    symbol_id, digits, point, tick_size, tick_value, contract_size,
                                    spread, currency_base, currency_profit, currency_margin,
                                    volume_min, volume_max, volume_step, stops_level,
                                    session_schedule_json, raw_json, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                ON CONFLICT(symbol_id) DO UPDATE SET
                                    digits = excluded.digits,
                                    point = excluded.point,
                                    tick_size = COALESCE(excluded.tick_size, symbol_metadata.tick_size),
                                    tick_value = COALESCE(excluded.tick_value, symbol_metadata.tick_value),
                                    contract_size = COALESCE(excluded.contract_size, symbol_metadata.contract_size),
                                    spread = excluded.spread,
                                    currency_base = COALESCE(excluded.currency_base, symbol_metadata.currency_base),
                                    currency_profit = COALESCE(excluded.currency_profit, symbol_metadata.currency_profit),
                                    currency_margin = COALESCE(excluded.currency_margin, symbol_metadata.currency_margin),
                                    volume_min = COALESCE(excluded.volume_min, symbol_metadata.volume_min),
                                    volume_max = COALESCE(excluded.volume_max, symbol_metadata.volume_max),
                                    volume_step = COALESCE(excluded.volume_step, symbol_metadata.volume_step),
                                    stops_level = COALESCE(excluded.stops_level, symbol_metadata.stops_level),
                                    session_schedule_json = COALESCE(excluded.session_schedule_json, symbol_metadata.session_schedule_json),
                                    raw_json = COALESCE(excluded.raw_json, symbol_metadata.raw_json),
                                    updated_at = excluded.updated_at
                                """,
                                (
                                    sym_id,
                                    meta_payload["digits"],
                                    meta_payload["point"],
                                    meta_payload["tick_size"],
                                    meta_payload["tick_value"],
                                    meta_payload["contract_size"],
                                    meta_payload["spread"],
                                    meta_payload["currency_base"],
                                    meta_payload["currency_profit"],
                                    meta_payload["currency_margin"],
                                    meta_payload["volume_min"],
                                    meta_payload["volume_max"],
                                    meta_payload["volume_step"],
                                    meta_payload["stops_level"],
                                    meta_payload["session_schedule_json"],
                                    meta_payload["raw_json"],
                                    ts,
                                ),
                            )
                        else:
                            # Spread absent: omit on initial insert so schema default handles NOT NULL
                            # without overwriting any existing spread on conflict.
                            a_conn.execute(
                                """
                                INSERT INTO symbol_metadata (
                                    symbol_id, digits, point, tick_size, tick_value, contract_size,
                                    currency_base, currency_profit, currency_margin,
                                    volume_min, volume_max, volume_step, stops_level,
                                    session_schedule_json, raw_json, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                ON CONFLICT(symbol_id) DO UPDATE SET
                                    digits = excluded.digits,
                                    point = excluded.point,
                                    tick_size = COALESCE(excluded.tick_size, symbol_metadata.tick_size),
                                    tick_value = COALESCE(excluded.tick_value, symbol_metadata.tick_value),
                                    contract_size = COALESCE(excluded.contract_size, symbol_metadata.contract_size),
                                    currency_base = COALESCE(excluded.currency_base, symbol_metadata.currency_base),
                                    currency_profit = COALESCE(excluded.currency_profit, symbol_metadata.currency_profit),
                                    currency_margin = COALESCE(excluded.currency_margin, symbol_metadata.currency_margin),
                                    volume_min = COALESCE(excluded.volume_min, symbol_metadata.volume_min),
                                    volume_max = COALESCE(excluded.volume_max, symbol_metadata.volume_max),
                                    volume_step = COALESCE(excluded.volume_step, symbol_metadata.volume_step),
                                    stops_level = COALESCE(excluded.stops_level, symbol_metadata.stops_level),
                                    session_schedule_json = COALESCE(excluded.session_schedule_json, symbol_metadata.session_schedule_json),
                                    raw_json = COALESCE(excluded.raw_json, symbol_metadata.raw_json),
                                    updated_at = excluded.updated_at
                                """,
                                (
                                    sym_id,
                                    meta_payload["digits"],
                                    meta_payload["point"],
                                    meta_payload["tick_size"],
                                    meta_payload["tick_value"],
                                    meta_payload["contract_size"],
                                    meta_payload["currency_base"],
                                    meta_payload["currency_profit"],
                                    meta_payload["currency_margin"],
                                    meta_payload["volume_min"],
                                    meta_payload["volume_max"],
                                    meta_payload["volume_step"],
                                    meta_payload["stops_level"],
                                    meta_payload["session_schedule_json"],
                                    meta_payload["raw_json"],
                                    ts,
                                ),
                            )
                        upserted_metadata += 1

            return {
                "ok": True,
                "account_id": account_id,
                "source_id": source_id,
                "upserted_symbols": upserted_symbols,
                "upserted_metadata": upserted_metadata,
                "symbol_ids": symbol_ids,
            }
        finally:
            a_conn.close()

    def get_symbol_and_metadata(
        self,
        account_id: str,
        symbol_name: str,
        *,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
        raise_if_not_found: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """
        Retrieve an exact broker symbol and its metadata (never substituting
        similarly named symbols). Returns None or raises SymbolNotFoundError.
        """
        try:
            exact_symbol = normalize_symbol_name(symbol_name)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        src_id = source_id or make_source_id(account_id, "mt5")
        sym_id = make_symbol_id(account_id, src_id, exact_symbol)

        a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            verify_lightweight(
                a_conn,
                paths["assets_db"],
                ASSETS_SCHEMA_VERSION,
                ASSETS_EXPECTED_TABLES,
                ASSETS_EXPECTED_INDEXES,
            )
            row = a_conn.execute(
                """
                SELECT
                    s.symbol_id, s.source_id, s.symbol_name, s.group_id,
                    s.category, s.sub_category, s.description,
                    s.is_tradable, s.is_active, s.discovered_at, s.updated_at,
                    sg.group_path, sg.name AS group_name,
                    sm.digits, sm.point, sm.tick_size, sm.tick_value, sm.contract_size,
                    sm.spread, sm.currency_base, sm.currency_profit, sm.currency_margin,
                    sm.volume_min, sm.volume_max, sm.volume_step, sm.stops_level,
                    sm.session_schedule_json, sm.raw_json, sm.updated_at AS metadata_updated_at
                FROM symbols s
                LEFT JOIN symbol_groups sg ON sg.group_id = s.group_id
                LEFT JOIN symbol_metadata sm ON sm.symbol_id = s.symbol_id
                WHERE s.symbol_id = ?
                  AND s.source_id = ?
                  AND s.symbol_name = ?
                """,
                (sym_id, src_id, exact_symbol),
            ).fetchone()

            if row is None:
                if raise_if_not_found:
                    raise SymbolNotFoundError(
                        f"Exact symbol '{exact_symbol}' was not found for account '{account_id}'.",
                        details={"account_id": account_id, "symbol_name": exact_symbol},
                    )
                return None

            row_dict = dict(row)
            metadata: Optional[Dict[str, Any]] = None
            if row_dict["digits"] is not None and row_dict["point"] is not None:
                raw_json_parsed = (
                    json.loads(row_dict["raw_json"]) if row_dict["raw_json"] else None
                )
                session_schedule_parsed = (
                    json.loads(row_dict["session_schedule_json"])
                    if row_dict["session_schedule_json"]
                    else None
                )
                spread_val = row_dict["spread"]
                if isinstance(raw_json_parsed, dict) and raw_json_parsed.get("spread") is None:
                    spread_val = None
                metadata = {
                    "symbol_id": row_dict["symbol_id"],
                    "digits": row_dict["digits"],
                    "point": row_dict["point"],
                    "tick_size": row_dict["tick_size"],
                    "tick_value": row_dict["tick_value"],
                    "contract_size": row_dict["contract_size"],
                    "spread": spread_val,
                    "currency_base": row_dict["currency_base"],
                    "currency_profit": row_dict["currency_profit"],
                    "currency_margin": row_dict["currency_margin"],
                    "volume_min": row_dict["volume_min"],
                    "volume_max": row_dict["volume_max"],
                    "volume_step": row_dict["volume_step"],
                    "stops_level": row_dict["stops_level"],
                    "session_schedule": session_schedule_parsed,
                    "raw": raw_json_parsed,
                    "updated_at": row_dict["metadata_updated_at"],
                }

            return {
                "symbol_id": row_dict["symbol_id"],
                "account_id": account_id,
                "source_id": row_dict["source_id"],
                "symbol_name": row_dict["symbol_name"],
                "group_id": row_dict["group_id"],
                "group_path": row_dict["group_path"],
                "group_name": row_dict["group_name"],
                "category": row_dict["category"],
                "sub_category": row_dict["sub_category"],
                "description": row_dict["description"],
                "is_tradable": bool(row_dict["is_tradable"]),
                "is_active": bool(row_dict["is_active"]),
                "discovered_at": row_dict["discovered_at"],
                "updated_at": row_dict["updated_at"],
                "metadata": metadata,
            }
        finally:
            a_conn.close()

    def list_symbol_catalog(
        self,
        account_id: str,
        *,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
        query: Optional[str] = None,
        category: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Query the locally persisted symbol catalog in assets.sqlite without touching MT5
        or OHLCV history partitions. Supports partial, case-insensitive name/description search.
        """
        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        if not os.path.isfile(paths["assets_db"]):
            return []

        src_id = source_id or make_source_id(account_id, "mt5")
        q_norm = str(query or "").strip().lower()
        cat_norm = str(category or "").strip()
        filter_cat = cat_norm if cat_norm and cat_norm.lower() != "all" else None

        a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            verify_lightweight(
                a_conn,
                paths["assets_db"],
                ASSETS_SCHEMA_VERSION,
                ASSETS_EXPECTED_TABLES,
                ASSETS_EXPECTED_INDEXES,
            )
            rows = a_conn.execute(
                """
                SELECT
                    s.symbol_name,
                    s.description,
                    s.category,
                    s.sub_category,
                    s.is_tradable,
                    sg.group_path,
                    sm.digits,
                    sm.spread,
                    sm.currency_base,
                    sm.currency_profit,
                    sm.currency_margin
                FROM symbols s
                LEFT JOIN symbol_groups sg ON sg.group_id = s.group_id
                LEFT JOIN symbol_metadata sm ON sm.symbol_id = s.symbol_id
                WHERE s.source_id = ?
                ORDER BY s.symbol_name ASC
                """,
                (src_id,),
            ).fetchall()

            seen: set[str] = set()
            results: List[Dict[str, Any]] = []
            for r in rows:
                sym_name = str(r["symbol_name"] or "").strip()
                if not sym_name or sym_name in seen:
                    continue
                seen.add(sym_name)

                sym_cat = str(r["category"] or "").strip()
                if filter_cat and sym_cat != filter_cat:
                    continue

                sym_desc = str(r["description"] or "").strip()
                if q_norm and (q_norm not in sym_name.lower() and q_norm not in sym_desc.lower()):
                    continue

                results.append(
                    {
                        "name": sym_name,
                        "description": sym_desc,
                        "category": sym_cat,
                        "subCategory": r["sub_category"] or None,
                        "groupPath": r["group_path"] or None,
                        "digits": int(r["digits"]) if r["digits"] is not None else 0,
                        "spread": int(r["spread"]) if r["spread"] is not None else 0,
                        "currencyBase": r["currency_base"] or "",
                        "currencyProfit": r["currency_profit"] or "",
                        "currencyMargin": r["currency_margin"] or "",
                        "isTradable": bool(r["is_tradable"]),
                    }
                )
            return results
        finally:
            a_conn.close()

    def read_verified_ohlcv(
        self,
        account_id: str,
        symbol_name: str,
        timeframe_id: str,
        *,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
        full_integrity: bool = False,
        max_bars: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Read chart-ready OHLCV candles exclusively from authoritative ohlcv_candles
        (never ohlcv_staging), after verifying account DB readiness, symbol
        ownership, and coverage consistency. Cleanly distinguishes an empty
        dataset from database or readiness failures.
        """
        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
            exact_symbol = normalize_symbol_name(symbol_name)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        src_id = source_id or make_source_id(account_id, "mt5")
        sym_id = make_symbol_id(account_id, src_id, exact_symbol)

        # 1. Verify sources.sqlite identity, readiness, and clean import state.
        s_conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
        try:
            if full_integrity:
                verify_full_integrity(
                    s_conn,
                    paths["sources_db"],
                    SOURCES_SCHEMA_VERSION,
                    SOURCES_EXPECTED_TABLES,
                    SOURCES_EXPECTED_INDEXES,
                )
            else:
                verify_lightweight(
                    s_conn,
                    paths["sources_db"],
                    SOURCES_SCHEMA_VERSION,
                    SOURCES_EXPECTED_TABLES,
                    SOURCES_EXPECTED_INDEXES,
                )
            prof = s_conn.execute(
                "SELECT account_id, source_id FROM account_profile WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if prof is None:
                raise InvalidIdentityError(
                    f"Account '{account_id}' does not match account_profile in '{paths['sources_db']}'."
                )
            in_flight = s_conn.execute(
                "SELECT COUNT(*) AS cnt FROM import_operations WHERE status = 'started'"
            ).fetchone()
            if in_flight and int(in_flight["cnt"]) > 0:
                raise DatabaseIntegrityError(
                    f"Account '{account_id}' has un-reconciled interrupted/active import operations.",
                    details={"in_flight_count": int(in_flight["cnt"])},
                )
        finally:
            s_conn.close()

        # 2. Verify assets.sqlite readiness, exact symbol existence, and coverage segments.
        a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
        try:
            if full_integrity:
                verify_full_integrity(
                    a_conn,
                    paths["assets_db"],
                    ASSETS_SCHEMA_VERSION,
                    ASSETS_EXPECTED_TABLES,
                    ASSETS_EXPECTED_INDEXES,
                )
            else:
                verify_lightweight(
                    a_conn,
                    paths["assets_db"],
                    ASSETS_SCHEMA_VERSION,
                    ASSETS_EXPECTED_TABLES,
                    ASSETS_EXPECTED_INDEXES,
                )
            sym_row = a_conn.execute(
                """
                SELECT symbol_id FROM symbols
                WHERE symbol_id = ? AND source_id = ? AND symbol_name = ?
                """,
                (sym_id, src_id, exact_symbol),
            ).fetchone()
            if sym_row is None:
                raise SymbolNotFoundError(
                    f"Exact symbol '{exact_symbol}' does not exist in '{paths['assets_db']}'.",
                    details={"account_id": account_id, "symbol_name": exact_symbol},
                )

            seg_rows = a_conn.execute(
                """
                SELECT cs.*, ? AS symbol_name
                FROM coverage_segments cs
                WHERE cs.account_id = ? AND cs.symbol_id = ? AND cs.timeframe_id = ?
                ORDER BY cs.range_start_ms ASC, cs.range_end_ms ASC
                """,
                (exact_symbol, account_id, sym_id, canonical_tf),
            ).fetchall()
            segments = [dict(r) for r in seg_rows]
        finally:
            a_conn.close()

        _, ohlcv_path, _ = self.get_ohlcv_db_path(folder, canonical_tf)
        if not os.path.isfile(ohlcv_path):
            if segments:
                raise MissingDatabaseError(
                    f"Verified coverage exists for ({exact_symbol}, {canonical_tf}) but OHLCV partition is missing: '{ohlcv_path}'.",
                    details={"ohlcv_path": ohlcv_path, "segment_count": len(segments)},
                )
            return {
                "ok": True,
                "account_id": account_id,
                "source_id": src_id,
                "symbol_id": sym_id,
                "symbol_name": exact_symbol,
                "timeframe_id": canonical_tf,
                "is_empty": True,
                "bar_count": 0,
                "total_bar_count": 0,
                "range_start_ms": None,
                "range_end_ms": None,
                "total_range_start_ms": None,
                "total_range_end_ms": None,
                "is_windowed": False,
                "candles": [],
                "coverage_segments": [],
                "is_complete_history": False,
                "db_ready": True,
            }

        # 3. Verify OHLCV partition and read authoritative ohlcv_candles ONLY.
        o_conn = open_connection(ohlcv_path, readonly=True, create_missing=False)
        try:
            if full_integrity:
                verify_full_integrity(
                    o_conn,
                    ohlcv_path,
                    OHLCV_SCHEMA_VERSION,
                    OHLCV_EXPECTED_TABLES,
                    OHLCV_EXPECTED_INDEXES,
                )
            else:
                verify_lightweight(
                    o_conn,
                    ohlcv_path,
                    OHLCV_SCHEMA_VERSION,
                    OHLCV_EXPECTED_TABLES,
                    OHLCV_EXPECTED_INDEXES,
                )

            meta = o_conn.execute("SELECT * FROM ohlcv_partition_meta WHERE id = 1").fetchone()
            if meta is None or meta["account_id"] != account_id or meta["timeframe_id"] != canonical_tf:
                raise DatabaseIntegrityError(
                    f"OHLCV partition '{ohlcv_path}' identity mismatch for ({account_id}, {canonical_tf})."
                )

            # Ensure every verified coverage segment is backed by authoritative candles.
            for seg in segments:
                chk = o_conn.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM ohlcv_candles
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                      AND open_time_ms BETWEEN ? AND ?
                    """,
                    (
                        account_id,
                        sym_id,
                        canonical_tf,
                        int(seg["range_start_ms"]),
                        int(seg["range_end_ms"]),
                    ),
                ).fetchone()
                actual_seg_bars = int(chk["cnt"]) if chk else 0
                if actual_seg_bars <= 0:
                    raise DatabaseIntegrityError(
                        f"Verified coverage segment '{seg['segment_id']}' has no backing candles in authoritative ohlcv_candles."
                    )

            clauses = ["account_id = ?", "symbol_id = ?", "timeframe_id = ?"]
            params: List[Any] = [account_id, sym_id, canonical_tf]
            if start_ms is not None:
                clauses.append("open_time_ms >= ?")
                params.append(int(start_ms))
            if end_ms is not None:
                clauses.append("open_time_ms <= ?")
                params.append(int(end_ms))

            where_sql = " AND ".join(clauses)
            bounds_row = o_conn.execute(
                f"""
                SELECT COUNT(*) AS cnt, MIN(open_time_ms) AS min_ts, MAX(open_time_ms) AS max_ts
                FROM ohlcv_candles
                WHERE {where_sql}
                """,
                tuple(params),
            ).fetchone()
            total_bar_count = int(bounds_row["cnt"]) if bounds_row and bounds_row["cnt"] is not None else 0
            total_range_start_ms = int(bounds_row["min_ts"]) if bounds_row and bounds_row["min_ts"] is not None else None
            total_range_end_ms = int(bounds_row["max_ts"]) if bounds_row and bounds_row["max_ts"] is not None else None

            if max_bars is not None and int(max_bars) > 0 and total_bar_count > int(max_bars):
                rows = o_conn.execute(
                    f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms DESC
                    LIMIT ?
                    """,
                    tuple(params) + (int(max_bars),),
                ).fetchall()
                rows = list(reversed(rows))
            else:
                rows = o_conn.execute(
                    f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms ASC
                    """,
                    tuple(params),
                ).fetchall()

            deduped: List[Dict[str, Any]] = []
            seen_ts = set()
            for r in rows:
                ts_val = int(r["open_time_ms"])
                if ts_val in seen_ts:
                    continue
                seen_ts.add(ts_val)
                deduped.append(
                    {
                        "open_time_ms": ts_val,
                        "open": float(r["open"]),
                        "high": float(r["high"]),
                        "low": float(r["low"]),
                        "close": float(r["close"]),
                        "tick_volume": int(r["tick_volume"]),
                        "real_volume": int(r["real_volume"]),
                        "spread": int(r["spread"]),
                    }
                )

            is_complete = bool(
                segments and any(bool(s["is_complete_history"]) for s in segments)
            )
            return {
                "ok": True,
                "account_id": account_id,
                "source_id": src_id,
                "symbol_id": sym_id,
                "symbol_name": exact_symbol,
                "timeframe_id": canonical_tf,
                "is_empty": len(deduped) == 0,
                "bar_count": len(deduped),
                "total_bar_count": total_bar_count,
                "range_start_ms": deduped[0]["open_time_ms"] if deduped else None,
                "range_end_ms": deduped[-1]["open_time_ms"] if deduped else None,
                "total_range_start_ms": total_range_start_ms,
                "total_range_end_ms": total_range_end_ms,
                "is_windowed": total_bar_count > len(deduped),
                "candles": deduped,
                "coverage_segments": segments,
                "is_complete_history": is_complete,
                "db_ready": True,
            }
        finally:
            o_conn.close()

    def query_candle_range(
        self,
        account_id: str,
        symbol_name: str,
        timeframe_id: str,
        *,
        before_ms: Optional[int] = None,
        after_ms: Optional[int] = None,
        limit: int = 1000,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Indexed keyset pagination query for historical candles.
        Guarantees strictly ascending candle order and bounded result size.
        Does not perform expensive full-table COUNT or segment validations.
        """
        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
            exact_symbol = normalize_symbol_name(symbol_name)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        if not isinstance(limit, int) or limit < 1:
            raise ValueError(f"limit must be a positive integer >= 1, got {limit}")
        safe_limit = min(limit, 100000)

        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        paths = self.get_account_paths(folder)
        src_id = source_id or make_source_id(account_id, "mt5")
        sym_id = make_symbol_id(account_id, src_id, exact_symbol)

        _, ohlcv_path, _ = self.get_ohlcv_db_path(folder, canonical_tf)
        if not os.path.isfile(ohlcv_path):
            return {
                "ok": True,
                "success": True,
                "account_id": account_id,
                "symbol": exact_symbol,
                "timeframe": canonical_tf,
                "candles": [],
                "bar_count": 0,
                "range_start_ms": None,
                "range_end_ms": None,
                "has_more": False,
            }

        o_conn = open_connection(ohlcv_path, readonly=True, create_missing=False)
        try:
            clauses = ["account_id = ?", "symbol_id = ?", "timeframe_id = ?"]
            params: List[Any] = [account_id, sym_id, canonical_tf]

            if before_ms is not None and after_ms is not None:
                # Bounded window: between after_ms and before_ms
                clauses.append("open_time_ms > ?")
                params.append(int(after_ms))
                clauses.append("open_time_ms < ?")
                params.append(int(before_ms))
                # Fetch ASC up to safe_limit + 1 to check has_more
                where_sql = " AND ".join(clauses)
                sql = f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms ASC
                    LIMIT ?
                """
                params.append(safe_limit + 1)
                rows = o_conn.execute(sql, tuple(params)).fetchall()
                has_more = len(rows) > safe_limit
                if has_more:
                    rows = rows[:safe_limit]
                ordered_rows = rows
            elif before_ms is not None:
                # Older page query: walk backward from before_ms
                clauses.append("open_time_ms < ?")
                params.append(int(before_ms))
                where_sql = " AND ".join(clauses)
                sql = f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms DESC
                    LIMIT ?
                """
                params.append(safe_limit + 1)
                rows = o_conn.execute(sql, tuple(params)).fetchall()
                has_more = len(rows) > safe_limit
                if has_more:
                    rows = rows[:safe_limit]
                # Re-order to strictly ascending
                ordered_rows = list(reversed(rows))
            elif after_ms is not None:
                # Newer page query: walk forward from after_ms
                clauses.append("open_time_ms > ?")
                params.append(int(after_ms))
                where_sql = " AND ".join(clauses)
                sql = f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms ASC
                    LIMIT ?
                """
                params.append(safe_limit + 1)
                rows = o_conn.execute(sql, tuple(params)).fetchall()
                has_more = len(rows) > safe_limit
                if has_more:
                    rows = rows[:safe_limit]
                ordered_rows = rows
            else:
                # Recent N candles
                where_sql = " AND ".join(clauses)
                sql = f"""
                    SELECT open_time_ms, open, high, low, close, tick_volume, real_volume, spread
                    FROM ohlcv_candles
                    WHERE {where_sql}
                    ORDER BY open_time_ms DESC
                    LIMIT ?
                """
                params.append(safe_limit + 1)
                rows = o_conn.execute(sql, tuple(params)).fetchall()
                has_more = len(rows) > safe_limit
                if has_more:
                    rows = rows[:safe_limit]
                # Re-order to strictly ascending
                ordered_rows = list(reversed(rows))

            candles: List[Dict[str, Any]] = [
                {
                    "open_time_ms": int(r["open_time_ms"]),
                    "open": float(r["open"]),
                    "high": float(r["high"]),
                    "low": float(r["low"]),
                    "close": float(r["close"]),
                    "tick_volume": int(r["tick_volume"]),
                    "real_volume": int(r["real_volume"]),
                    "spread": int(r["spread"]),
                }
                for r in ordered_rows
            ]

            return {
                "ok": True,
                "success": True,
                "account_id": account_id,
                "symbol": exact_symbol,
                "timeframe": canonical_tf,
                "candles": candles,
                "bar_count": len(candles),
                "range_start_ms": candles[0]["open_time_ms"] if candles else None,
                "range_end_ms": candles[-1]["open_time_ms"] if candles else None,
                "has_more": has_more,
            }
        finally:
            o_conn.close()

    def upsert_live_closed_candle(
        self,
        account_id: str,
        symbol_name: str,
        timeframe_id: str,
        candle: Dict[str, Any],
        *,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Persist a single finalized live-closed candle into ohlcv_candles safely:
        - Never overwrites verified historical or previously closed candles.
        - Reconciles an existing 'live_forming' row if present.
        - Updates assets.sqlite coverage_segments while preserving is_complete_history.
        """
        import math
        from timeframes import TimeframeService

        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
            exact_symbol = normalize_symbol_name(symbol_name)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        if not isinstance(candle, dict):
            raise ValueError("candle must be a dict.")

        raw_ts = candle.get("open_time_ms", candle.get("time"))
        if raw_ts is None or isinstance(raw_ts, bool):
            raise ValueError("candle.open_time_ms is required.")
        open_time_ms = int(raw_ts)
        if open_time_ms <= 0:
            raise ValueError(f"candle.open_time_ms must be > 0, got {open_time_ms}.")

        o = float(candle["open"])
        h = float(candle["high"])
        l = float(candle["low"])
        c = float(candle["close"])
        if not all(math.isfinite(v) for v in (o, h, l, c)):
            raise ValueError("candle OHLC values must be finite numbers.")
        if h < max(o, c) or l > min(o, c) or h < l:
            raise ValueError(f"candle OHLC invariant violated: O={o}, H={h}, L={l}, C={c}.")

        tick_vol = max(0, int(candle.get("tick_volume", candle.get("volume", 0)) or 0))
        real_vol = max(0, int(candle.get("real_volume", 0) or 0))
        spread = max(0, int(candle.get("spread", 0) or 0))

        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        src_id = source_id or make_source_id(account_id, "mt5")
        sym_id = make_symbol_id(account_id, src_id, exact_symbol)

        self.ensure_ohlcv_db(account_id, folder, canonical_tf)
        prev_bounds = self.get_ohlcv_series_bounds(account_id, folder, sym_id, canonical_tf)
        prev_latest_ms = prev_bounds.get("latest_ms") if prev_bounds.get("exists") else None
        tf_info = TimeframeService.resolve(canonical_tf)
        tf_duration_ms = tf_info.get("duration_ms") if isinstance(tf_info, dict) else None

        _, ohlcv_path, _ = self.get_ohlcv_db_path(folder, canonical_tf)
        o_conn = open_connection(ohlcv_path, create_missing=False)
        try:
            with db_transaction(o_conn, ohlcv_path):
                cur = o_conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live_closed')
                    ON CONFLICT(account_id, symbol_id, timeframe_id, open_time_ms) DO UPDATE SET
                        open = excluded.open,
                        high = excluded.high,
                        low = excluded.low,
                        close = excluded.close,
                        tick_volume = excluded.tick_volume,
                        real_volume = excluded.real_volume,
                        spread = excluded.spread,
                        import_id = 'live_closed'
                    WHERE ohlcv_candles.import_id = 'live_forming'
                    """,
                    (
                        account_id,
                        sym_id,
                        canonical_tf,
                        open_time_ms,
                        o,
                        h,
                        l,
                        c,
                        tick_vol,
                        real_vol,
                        spread,
                    ),
                )
                changed = (cur.rowcount or 0) > 0
        finally:
            o_conn.close()

        # Preserve existing coverage_segments.is_complete_history invariant
        existing_complete = False
        paths = self.get_account_paths(folder)
        if os.path.isfile(paths["assets_db"]):
            a_conn = open_connection(paths["assets_db"], readonly=True, create_missing=False)
            try:
                cov_row = a_conn.execute(
                    """
                    SELECT MAX(is_complete_history) AS is_complete
                    FROM coverage_segments
                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                    """,
                    (account_id, sym_id, canonical_tf),
                ).fetchone()
                if cov_row and cov_row["is_complete"]:
                    existing_complete = True
            finally:
                a_conn.close()

        has_gap_before_live = (
            prev_latest_ms is not None
            and isinstance(tf_duration_ms, int)
            and tf_duration_ms > 0
            and open_time_ms - int(prev_latest_ms) > tf_duration_ms
        )

        if has_gap_before_live:
            # Preserve the gap in coverage_segments so RefreshCoordinator detects and backfills it
            self.record_verified_coverage(
                account_id,
                folder,
                sym_id,
                canonical_tf,
                open_time_ms,
                open_time_ms,
                1,
                is_complete_history=False,
                import_id="live_closed",
            )
            post_bounds = self.get_ohlcv_series_bounds(account_id, folder, sym_id, canonical_tf)
            return {
                "ok": True,
                "success": True,
                "account_id": account_id,
                "symbol": exact_symbol,
                "timeframe": canonical_tf,
                "open_time_ms": open_time_ms,
                "inserted": changed,
                "preexisting": not changed,
                "bar_count": int(post_bounds.get("bar_count") or 0),
                "range_start_ms": post_bounds.get("earliest_ms"),
                "range_end_ms": post_bounds.get("latest_ms"),
            }

        cov = self.coalesce_verified_coverage(
            account_id,
            folder,
            sym_id,
            canonical_tf,
            is_complete_history=existing_complete,
            import_id="live_closed",
        )

        return {
            "ok": True,
            "success": True,
            "account_id": account_id,
            "symbol": exact_symbol,
            "timeframe": canonical_tf,
            "open_time_ms": open_time_ms,
            "inserted": changed,
            "preexisting": not changed,
            "bar_count": cov["bar_count"],
            "range_start_ms": cov["range_start_ms"],
            "range_end_ms": cov["range_end_ms"],
        }

    def upsert_historical_candles(
        self,
        account_id: str,
        symbol_name: str,
        timeframe_id: str,
        candles: Sequence[Any],
        *,
        account_folder: Optional[str] = None,
        source_id: Optional[str] = None,
        import_id: str = "backfill_older",
        is_complete_history: bool = False,
    ) -> Dict[str, Any]:
        """
        Persist a batch of older historical candles into ohlcv_candles safely
        using INSERT OR IGNORE (never overwriting existing bars) and coalesce
        coverage_segments cleanly.
        """
        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
            exact_symbol = normalize_symbol_name(symbol_name)
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        folder = self.resolve_account_folder(account_id=account_id, account_folder=account_folder)
        src_id = source_id or make_source_id(account_id, "mt5")
        sym_id = make_symbol_id(account_id, src_id, exact_symbol)

        self.ensure_ohlcv_db(account_id, folder, canonical_tf)
        _, ohlcv_path, _ = self.get_ohlcv_db_path(folder, canonical_tf)

        rows_to_insert: List[Tuple[Any, ...]] = []
        for c in candles:
            if isinstance(c, dict):
                ts = int(c.get("open_time_ms") or c.get("time_ms") or (int(c["time"]) * 1000))
                o = float(c["open"])
                h = float(c["high"])
                l = float(c["low"])
                cl = float(c["close"])
                tv = int(c.get("tick_volume", c.get("volume", 0)) or 0)
                rv = int(c.get("real_volume", 0) or 0)
                sp = int(c.get("spread", 0) or 0)
            else:
                ts = int(getattr(c, "open_time_ms"))
                o = float(getattr(c, "open"))
                h = float(getattr(c, "high"))
                l = float(getattr(c, "low"))
                cl = float(getattr(c, "close"))
                tv = int(getattr(c, "tick_volume", 0) or 0)
                rv = int(getattr(c, "real_volume", 0) or 0)
                sp = int(getattr(c, "spread", 0) or 0)
            rows_to_insert.append(
                (account_id, sym_id, canonical_tf, ts, o, h, l, cl, max(0, tv), max(0, rv), max(0, sp), import_id)
            )

        inserted_count = 0
        if rows_to_insert:
            o_conn = open_connection(ohlcv_path, create_missing=False)
            try:
                with db_transaction(o_conn, ohlcv_path):
                    before_changes = o_conn.total_changes
                    o_conn.executemany(
                        """
                        INSERT OR IGNORE INTO ohlcv_candles (
                            account_id, symbol_id, timeframe_id, open_time_ms,
                            open, high, low, close, tick_volume, real_volume, spread, import_id
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        rows_to_insert,
                    )
                    inserted_count = o_conn.total_changes - before_changes
            finally:
                o_conn.close()

        cov = self.coalesce_verified_coverage(
            account_id,
            folder,
            sym_id,
            canonical_tf,
            is_complete_history=is_complete_history,
            import_id=import_id,
        )
        return {
            "ok": True,
            "success": True,
            "inserted_count": inserted_count,
            "bar_count": cov["bar_count"],
            "range_start_ms": cov["range_start_ms"],
            "range_end_ms": cov["range_end_ms"],
        }
