"""
environment_db.py — Sole owner of %APPDATA%\\FX Freeplay\\Data\\environment.sqlite.

Responsibilities:
- Create, migrate, verify, and recover environment.sqlite.
- Manage terminals (with immutable UUID IDs and in-place profile promotion).
- Manage accounts, account-terminal links, layouts, chart configs, and active state.
- Enforce cross-entity workspace consistency invariants.
- Act as the derived resource & coverage registry synchronized from authoritative account DBs.
"""

from __future__ import annotations

import json
import os
import shutil
from typing import Any, Dict, List, Optional, TYPE_CHECKING

from .database_utils import (
    AccountFolderCollisionError,
    AmbiguousTerminalProfileError,
    DatabaseError,
    DatabaseIntegrityError,
    ForeignKeyViolationError,
    InvalidIdentityError,
    MissingDatabaseError,
    apply_migrations,
    db_transaction,
    now_ms,
    open_connection,
    resolve_data_root,
    verify_full_integrity,
    verify_lightweight,
)
from .ids import (
    DEFAULT_LAYOUT_ID,
    IdentityValidationError,
    make_account_folder,
    make_account_id,
    make_chart_id,
    make_database_id,
    make_layout_id,
    make_source_id,
    make_terminal_id,
    normalize_fs_path,
    normalize_login,
    normalize_server,
    normalize_symbol_name,
    normalize_timeframe_id,
)
from .schemas import (
    ENVIRONMENT_EXPECTED_INDEXES,
    ENVIRONMENT_EXPECTED_TABLES,
    ENVIRONMENT_MIGRATIONS,
    ENVIRONMENT_SCHEMA_VERSION,
)

if TYPE_CHECKING:
    from .account_db import AccountDatabaseManager


class EnvironmentDatabaseManager:
    """Exclusive database manager for environment.sqlite."""

    def __init__(self, data_root: Optional[str] = None) -> None:
        self.data_root = resolve_data_root(data_root)
        self.db_path = os.path.join(self.data_root, "environment.sqlite")

    def initialize(self, *, verify_full: bool = False) -> Dict[str, Any]:
        conn = open_connection(self.db_path, create_missing=True)
        try:
            mig_res = apply_migrations(
                conn,
                self.db_path,
                ENVIRONMENT_MIGRATIONS,
                ENVIRONMENT_EXPECTED_TABLES,
                ENVIRONMENT_EXPECTED_INDEXES,
            )

            integrity_level = mig_res["check_level"]
            if verify_full and integrity_level != "full_ok":
                verify_full_integrity(
                    conn,
                    self.db_path,
                    ENVIRONMENT_SCHEMA_VERSION,
                    ENVIRONMENT_EXPECTED_TABLES,
                    ENVIRONMENT_EXPECTED_INDEXES,
                )
                integrity_level = "full_ok"

            ts = now_ms()
            env_db_id = make_database_id("environment")
            with db_transaction(conn, self.db_path):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO workspace_layouts (
                        layout_id, name, layout_type, sizes_json, is_default, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (DEFAULT_LAYOUT_ID, "Single Chart", "1", "{}", 1, ts, ts),
                )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO environment_state (
                        id, active_account_id, active_terminal_id, active_layout_id,
                        active_chart_id, active_tool, active_mode, updated_at
                    ) VALUES (1, NULL, NULL, ?, NULL, NULL, 'chart', ?)
                    """,
                    (DEFAULT_LAYOUT_ID, ts),
                )
                conn.execute(
                    """
                    INSERT INTO database_resources (
                        database_id, account_id, db_kind, timeframe_id, rel_path,
                        schema_version, init_status, integrity_status, last_verified_at,
                        last_error, created_at, updated_at
                    ) VALUES (?, NULL, 'environment', '', 'environment.sqlite', ?, 'ready', ?, ?, NULL, ?, ?)
                    ON CONFLICT(database_id) DO UPDATE SET
                        schema_version = excluded.schema_version,
                        init_status = 'ready',
                        integrity_status = excluded.integrity_status,
                        last_verified_at = excluded.last_verified_at,
                        last_error = NULL,
                        updated_at = excluded.updated_at
                    """,
                    (env_db_id, ENVIRONMENT_SCHEMA_VERSION, integrity_level, ts, ts, ts),
                )

            return {
                "ok": True,
                "db_path": self.db_path,
                "data_root": self.data_root,
                "schema_version": ENVIRONMENT_SCHEMA_VERSION,
                "applied_migrations": mig_res["applied_migrations"],
                "integrity_status": integrity_level,
            }
        finally:
            conn.close()

    def verify_ready(self, *, full: bool = False) -> Dict[str, Any]:
        conn = open_connection(self.db_path, readonly=True, create_missing=False)
        try:
            if full:
                return verify_full_integrity(
                    conn,
                    self.db_path,
                    ENVIRONMENT_SCHEMA_VERSION,
                    ENVIRONMENT_EXPECTED_TABLES,
                    ENVIRONMENT_EXPECTED_INDEXES,
                )
            return verify_lightweight(
                conn,
                self.db_path,
                ENVIRONMENT_SCHEMA_VERSION,
                ENVIRONMENT_EXPECTED_TABLES,
                ENVIRONMENT_EXPECTED_INDEXES,
            )
        finally:
            conn.close()

    def recover_corrupted_db(self) -> Dict[str, Any]:
        """
        Explicit recovery: quarantines a corrupted/unusable environment.sqlite file
        to a timestamped backup and creates a fresh initialized environment database.
        Never touches any account directories under accounts/.
        """
        quarantined_path: Optional[str] = None
        if os.path.isfile(self.db_path):
            quarantined_path = f"{self.db_path}.corrupt.{now_ms()}"
            shutil.move(self.db_path, quarantined_path)
        init_res = self.initialize(verify_full=True)
        return {
            "ok": True,
            "quarantined_path": quarantined_path,
            "initialized": init_res,
        }

    def _open_verified(self, *, readonly: bool = False) -> Any:
        conn = open_connection(self.db_path, readonly=readonly, create_missing=False)
        try:
            verify_lightweight(
                conn,
                self.db_path,
                ENVIRONMENT_SCHEMA_VERSION,
                ENVIRONMENT_EXPECTED_TABLES,
                ENVIRONMENT_EXPECTED_INDEXES,
            )
            return conn
        except Exception:
            conn.close()
            raise

    # -----------------------------------------------------------------------
    # Terminal Registration & Profile Promotion
    # -----------------------------------------------------------------------

    def register_terminal(
        self,
        exe_path: str,
        data_path: Optional[str] = None,
        *,
        install_dir: Optional[str] = None,
        name: Optional[str] = None,
        is_portable: bool = False,
    ) -> Dict[str, Any]:
        if not exe_path or not str(exe_path).strip():
            raise InvalidIdentityError("Terminal executable path is required.")

        exe_clean = os.path.normpath(os.path.abspath(str(exe_path).strip()))
        exe_norm = normalize_fs_path(exe_clean)
        data_clean = os.path.normpath(os.path.abspath(str(data_path).strip())) if data_path and str(data_path).strip() else None
        data_norm = normalize_fs_path(data_clean)
        install_clean = (
            os.path.normpath(os.path.abspath(str(install_dir).strip()))
            if install_dir and str(install_dir).strip()
            else os.path.dirname(exe_clean)
        )
        display_name = (name or os.path.basename(install_clean) or "MetaTrader 5").strip()
        portable_int = 1 if is_portable else 0
        ts = now_ms()

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                if data_norm:
                    # 1. Exact (exe_path_norm, data_path_norm) match
                    existing = conn.execute(
                        "SELECT * FROM terminals WHERE exe_path_norm = ? AND data_path_norm = ?",
                        (exe_norm, data_norm),
                    ).fetchone()
                    if existing is not None:
                        conn.execute(
                            """
                            UPDATE terminals
                            SET exe_path = ?, data_path = ?, install_dir = ?, name = ?,
                                is_portable = ?, last_seen_at = ?
                            WHERE terminal_id = ?
                            """,
                            (exe_clean, data_clean, install_clean, display_name, portable_int, ts, existing["terminal_id"]),
                        )
                        row = conn.execute(
                            "SELECT * FROM terminals WHERE terminal_id = ?",
                            (existing["terminal_id"],),
                        ).fetchone()
                        return {**dict(row), "promoted": False, "created": False}

                    # 2. Promote unresolved placeholder (exe_path_norm, '') in place without changing terminal_id
                    unresolved = conn.execute(
                        "SELECT * FROM terminals WHERE exe_path_norm = ? AND data_path_norm = ''",
                        (exe_norm,),
                    ).fetchone()
                    if unresolved is not None:
                        conn.execute(
                            """
                            UPDATE terminals
                            SET exe_path = ?, data_path = ?, data_path_norm = ?, install_dir = ?,
                                name = ?, is_portable = ?, last_seen_at = ?
                            WHERE terminal_id = ?
                            """,
                            (
                                exe_clean,
                                data_clean,
                                data_norm,
                                install_clean,
                                display_name,
                                portable_int,
                                ts,
                                unresolved["terminal_id"],
                            ),
                        )
                        row = conn.execute(
                            "SELECT * FROM terminals WHERE terminal_id = ?",
                            (unresolved["terminal_id"],),
                        ).fetchone()
                        return {**dict(row), "promoted": True, "created": False}

                    # 3. New distinct profile for this executable
                    term_id = make_terminal_id()
                    conn.execute(
                        """
                        INSERT INTO terminals (
                            terminal_id, exe_path, exe_path_norm, data_path, data_path_norm,
                            install_dir, name, is_portable, created_at, last_seen_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            term_id,
                            exe_clean,
                            exe_norm,
                            data_clean,
                            data_norm,
                            install_clean,
                            display_name,
                            portable_int,
                            ts,
                            ts,
                        ),
                    )
                    row = conn.execute("SELECT * FROM terminals WHERE terminal_id = ?", (term_id,)).fetchone()
                    return {**dict(row), "promoted": False, "created": True}

                # Case B: data_path is unavailable
                unresolved = conn.execute(
                    "SELECT * FROM terminals WHERE exe_path_norm = ? AND data_path_norm = ''",
                    (exe_norm,),
                ).fetchone()
                if unresolved is not None:
                    conn.execute(
                        "UPDATE terminals SET exe_path = ?, install_dir = ?, name = ?, last_seen_at = ? WHERE terminal_id = ?",
                        (exe_clean, install_clean, display_name, ts, unresolved["terminal_id"]),
                    )
                    row = conn.execute(
                        "SELECT * FROM terminals WHERE terminal_id = ?",
                        (unresolved["terminal_id"],),
                    ).fetchone()
                    return {**dict(row), "promoted": False, "created": False}

                resolved_rows = conn.execute(
                    "SELECT * FROM terminals WHERE exe_path_norm = ? AND data_path_norm != ''",
                    (exe_norm,),
                ).fetchall()

                if len(resolved_rows) == 1:
                    only_row = resolved_rows[0]
                    conn.execute(
                        "UPDATE terminals SET last_seen_at = ? WHERE terminal_id = ?",
                        (ts, only_row["terminal_id"]),
                    )
                    row = conn.execute(
                        "SELECT * FROM terminals WHERE terminal_id = ?",
                        (only_row["terminal_id"],),
                    ).fetchone()
                    return {**dict(row), "promoted": False, "created": False}

                if len(resolved_rows) > 1:
                    candidates = [
                        {"terminal_id": r["terminal_id"], "data_path": r["data_path"]}
                        for r in resolved_rows
                    ]
                    raise AmbiguousTerminalProfileError(
                        f"Multiple profiles exist for '{exe_clean}'; an explicit data_path is required.",
                        details={"exe_path": exe_clean, "candidates": candidates},
                    )

                # Zero rows exist for exe_path_norm: insert unresolved placeholder with immutable UUID
                term_id = make_terminal_id()
                conn.execute(
                    """
                    INSERT INTO terminals (
                        terminal_id, exe_path, exe_path_norm, data_path, data_path_norm,
                        install_dir, name, is_portable, created_at, last_seen_at
                    ) VALUES (?, ?, ?, NULL, '', ?, ?, ?, ?, ?)
                    """,
                    (term_id, exe_clean, exe_norm, install_clean, display_name, portable_int, ts, ts),
                )
                row = conn.execute("SELECT * FROM terminals WHERE terminal_id = ?", (term_id,)).fetchone()
                return {**dict(row), "promoted": False, "created": True}
        finally:
            conn.close()

    def get_terminal(self, terminal_id: str) -> Optional[Dict[str, Any]]:
        conn = self._open_verified(readonly=True)
        try:
            row = conn.execute(
                "SELECT * FROM terminals WHERE terminal_id = ?",
                (terminal_id,),
            ).fetchone()
            return dict(row) if row is not None else None
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # Account & Account-Terminal Registration
    # -----------------------------------------------------------------------

    def register_account(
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

        if trade_mode is not None and trade_mode not in ("Real", "Demo", "Contest"):
            raise InvalidIdentityError(f"Unsupported trade_mode: {trade_mode!r}")

        ts = now_ms()
        ro_int = 1 if is_read_only else 0

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                # Guard against account folder collision
                folder_owner = conn.execute(
                    "SELECT account_id, server_norm, login FROM accounts WHERE account_folder = ?",
                    (account_folder,),
                ).fetchone()
                if folder_owner is not None and (
                    folder_owner["account_id"] != account_id
                    or folder_owner["server_norm"] != srv_norm
                    or int(folder_owner["login"]) != login_int
                ):
                    raise AccountFolderCollisionError(
                        f"Account folder '{account_folder}' already belongs to a different account.",
                        details={"account_folder": account_folder, "existing_account_id": folder_owner["account_id"]},
                    )

                existing = conn.execute(
                    "SELECT * FROM accounts WHERE account_id = ?",
                    (account_id,),
                ).fetchone()

                if existing is None:
                    conn.execute(
                        """
                        INSERT INTO accounts (
                            account_id, source_id, login, server, server_norm,
                            company, account_name, currency, leverage, trade_mode,
                            is_read_only, account_folder, last_terminal_id,
                            created_at, updated_at, last_connected_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                            account_folder,
                            terminal_id,
                            ts,
                            ts,
                            ts if terminal_id else None,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE accounts
                        SET server = ?,
                            company = COALESCE(?, company),
                            account_name = COALESCE(?, account_name),
                            currency = COALESCE(?, currency),
                            leverage = COALESCE(?, leverage),
                            trade_mode = COALESCE(?, trade_mode),
                            is_read_only = ?,
                            last_terminal_id = COALESCE(?, last_terminal_id),
                            updated_at = ?,
                            last_connected_at = CASE WHEN ? IS NOT NULL THEN ? ELSE last_connected_at END
                        WHERE account_id = ?
                        """,
                        (
                            srv_clean,
                            company,
                            account_name,
                            currency,
                            leverage,
                            trade_mode,
                            ro_int,
                            terminal_id,
                            ts,
                            terminal_id,
                            ts,
                            account_id,
                        ),
                    )

                if terminal_id is not None:
                    conn.execute(
                        """
                        INSERT INTO account_terminals (account_id, terminal_id, first_linked_at, last_used_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(account_id, terminal_id) DO UPDATE SET
                            last_used_at = excluded.last_used_at
                        """,
                        (account_id, terminal_id, ts, ts),
                    )

                row = conn.execute(
                    "SELECT * FROM accounts WHERE account_id = ?",
                    (account_id,),
                ).fetchone()
                return dict(row)
        finally:
            conn.close()

    def link_account_terminal(self, account_id: str, terminal_id: str) -> None:
        ts = now_ms()
        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                conn.execute(
                    """
                    INSERT INTO account_terminals (account_id, terminal_id, first_linked_at, last_used_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(account_id, terminal_id) DO UPDATE SET
                        last_used_at = excluded.last_used_at
                    """,
                    (account_id, terminal_id, ts, ts),
                )
                conn.execute(
                    "UPDATE accounts SET last_terminal_id = ?, updated_at = ?, last_connected_at = ? WHERE account_id = ?",
                    (terminal_id, ts, ts, account_id),
                )
        finally:
            conn.close()

    def get_account(self, account_id: str) -> Optional[Dict[str, Any]]:
        conn = self._open_verified(readonly=True)
        try:
            row = conn.execute(
                "SELECT * FROM accounts WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if row is None:
                return None
            terminals = conn.execute(
                """
                SELECT t.*, at.first_linked_at, at.last_used_at
                FROM account_terminals at
                JOIN terminals t ON t.terminal_id = at.terminal_id
                WHERE at.account_id = ?
                ORDER BY at.last_used_at DESC
                """,
                (account_id,),
            ).fetchall()
            data = dict(row)
            data["terminals"] = [dict(t) for t in terminals]
            return data
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # Layouts, Chart Configs & Active Environment State
    # -----------------------------------------------------------------------

    def save_layout(
        self,
        layout_type: str,
        name: str,
        *,
        sizes: Optional[Dict[str, Any]] = None,
        layout_id: Optional[str] = None,
        is_default: bool = False,
    ) -> Dict[str, Any]:
        if not layout_type or not name:
            raise InvalidIdentityError("layout_type and name are required.")
        lid = layout_id or make_layout_id(is_default=is_default)
        sizes_json = json.dumps(sizes or {})
        ts = now_ms()

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                conn.execute(
                    """
                    INSERT INTO workspace_layouts (
                        layout_id, name, layout_type, sizes_json, is_default, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(layout_id) DO UPDATE SET
                        name = excluded.name,
                        layout_type = excluded.layout_type,
                        sizes_json = excluded.sizes_json,
                        is_default = excluded.is_default,
                        updated_at = excluded.updated_at
                    """,
                    (lid, name.strip(), layout_type.strip(), sizes_json, 1 if is_default else 0, ts, ts),
                )
                row = conn.execute(
                    "SELECT * FROM workspace_layouts WHERE layout_id = ?", (lid,)
                ).fetchone()
                return dict(row)
        finally:
            conn.close()

    def save_chart_config(
        self,
        account_id: str,
        layout_id: str,
        timeframe_id: str,
        *,
        slot_index: int = 0,
        symbol_id: Optional[str] = None,
        symbol_name: Optional[str] = None,
        chart_style: str = "candles",
        sync: Optional[Dict[str, Any]] = None,
        settings: Optional[Dict[str, Any]] = None,
        chart_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        try:
            canonical_tf = normalize_timeframe_id(timeframe_id)
            clean_symbol = normalize_symbol_name(symbol_name) if symbol_name is not None else None
        except IdentityValidationError as exc:
            raise InvalidIdentityError(str(exc)) from exc

        cid = chart_id or make_chart_id()
        sync_json = json.dumps(sync or {})
        settings_json = json.dumps(settings or {})
        ts = now_ms()

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                existing = conn.execute(
                    "SELECT chart_id FROM chart_configs WHERE account_id = ? AND layout_id = ? AND slot_index = ?",
                    (account_id, layout_id, slot_index),
                ).fetchone()
                target_id = existing["chart_id"] if existing is not None and chart_id is None else cid

                conn.execute(
                    """
                    INSERT INTO chart_configs (
                        chart_id, account_id, layout_id, slot_index, symbol_id, symbol_name,
                        timeframe_id, chart_style, sync_json, settings_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(account_id, layout_id, slot_index) DO UPDATE SET
                        symbol_id = excluded.symbol_id,
                        symbol_name = excluded.symbol_name,
                        timeframe_id = excluded.timeframe_id,
                        chart_style = excluded.chart_style,
                        sync_json = excluded.sync_json,
                        settings_json = excluded.settings_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        target_id,
                        account_id,
                        layout_id,
                        slot_index,
                        symbol_id,
                        clean_symbol,
                        canonical_tf,
                        chart_style,
                        sync_json,
                        settings_json,
                        ts,
                        ts,
                    ),
                )
                row = conn.execute(
                    "SELECT * FROM chart_configs WHERE account_id = ? AND layout_id = ? AND slot_index = ?",
                    (account_id, layout_id, slot_index),
                ).fetchone()
                return dict(row)
        finally:
            conn.close()

    def set_active_state(
        self,
        *,
        active_account_id: Optional[str] = None,
        active_terminal_id: Optional[str] = None,
        active_layout_id: Optional[str] = DEFAULT_LAYOUT_ID,
        active_chart_id: Optional[str] = None,
        active_tool: Optional[str] = None,
        active_mode: str = "chart",
    ) -> Dict[str, Any]:
        if active_mode not in ("chart", "replay"):
            raise InvalidIdentityError(f"Invalid active_mode: {active_mode!r}")

        ts = now_ms()
        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                if active_chart_id is not None:
                    chart_row = conn.execute(
                        "SELECT account_id, layout_id FROM chart_configs WHERE chart_id = ?",
                        (active_chart_id,),
                    ).fetchone()
                    if chart_row is None:
                        raise ForeignKeyViolationError(
                            f"Active chart_id '{active_chart_id}' does not exist in chart_configs."
                        )
                    if active_account_id is None or chart_row["account_id"] != active_account_id:
                        raise InvalidIdentityError(
                            "Active workspace consistency violation: active_chart_id does not belong to active_account_id.",
                            details={
                                "active_account_id": active_account_id,
                                "chart_account_id": chart_row["account_id"],
                                "active_chart_id": active_chart_id,
                            },
                        )
                    if active_layout_id is not None and chart_row["layout_id"] != active_layout_id:
                        raise InvalidIdentityError(
                            "Active workspace consistency violation: active_chart_id does not belong to active_layout_id.",
                            details={
                                "active_layout_id": active_layout_id,
                                "chart_layout_id": chart_row["layout_id"],
                            },
                        )

                if active_account_id is not None and active_terminal_id is not None:
                    link = conn.execute(
                        "SELECT 1 FROM account_terminals WHERE account_id = ? AND terminal_id = ?",
                        (active_account_id, active_terminal_id),
                    ).fetchone()
                    if link is None:
                        raise InvalidIdentityError(
                            "Active workspace consistency violation: terminal is not linked to active_account_id.",
                            details={"active_account_id": active_account_id, "active_terminal_id": active_terminal_id},
                        )

                conn.execute(
                    """
                    UPDATE environment_state
                    SET active_account_id = ?,
                        active_terminal_id = ?,
                        active_layout_id = ?,
                        active_chart_id = ?,
                        active_tool = ?,
                        active_mode = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (
                        active_account_id,
                        active_terminal_id,
                        active_layout_id,
                        active_chart_id,
                        active_tool,
                        active_mode,
                        ts,
                    ),
                )
                row = conn.execute("SELECT * FROM environment_state WHERE id = 1").fetchone()
                return dict(row)
        finally:
            conn.close()

    def validate_active_consistency(self) -> Dict[str, Any]:
        """
        Verifies intra-DB and filesystem consistency of active account, chart, and database resources.
        """
        conn = self._open_verified(readonly=True)
        try:
            state = conn.execute("SELECT * FROM environment_state WHERE id = 1").fetchone()
            if state is None:
                return {"consistent": False, "issues": ["Missing environment_state singleton row."], "state": None}

            issues: List[str] = []
            state_dict = dict(state)
            acct_id = state_dict["active_account_id"]
            chart_id = state_dict["active_chart_id"]
            term_id = state_dict["active_terminal_id"]
            layout_id = state_dict["active_layout_id"]

            if chart_id is not None:
                chart = conn.execute("SELECT * FROM chart_configs WHERE chart_id = ?", (chart_id,)).fetchone()
                if chart is None:
                    issues.append(f"active_chart_id '{chart_id}' is missing.")
                else:
                    if acct_id is None or chart["account_id"] != acct_id:
                        issues.append("active_chart_id belongs to a different account than active_account_id.")
                    if layout_id is not None and chart["layout_id"] != layout_id:
                        issues.append("active_chart_id layout_id disagrees with active_layout_id.")

            if acct_id is not None:
                if term_id is not None:
                    link = conn.execute(
                        "SELECT 1 FROM account_terminals WHERE account_id = ? AND terminal_id = ?",
                        (acct_id, term_id),
                    ).fetchone()
                    if link is None:
                        issues.append("active_terminal_id is not linked to active_account_id.")

                resources = conn.execute(
                    "SELECT * FROM database_resources WHERE account_id = ?",
                    (acct_id,),
                ).fetchall()
                by_kind = {(r["db_kind"], r["timeframe_id"]): dict(r) for r in resources}
                for req_kind in ("sources", "assets"):
                    res = by_kind.get((req_kind, ""))
                    if res is None:
                        issues.append(f"Account '{acct_id}' has no registered '{req_kind}' database resource.")
                    else:
                        abs_path = os.path.join(self.data_root, res["rel_path"])
                        if res["init_status"] != "ready" or not os.path.isfile(abs_path):
                            issues.append(
                                f"Account '{acct_id}' resource '{req_kind}' is unavailable (status={res['init_status']})."
                            )

            return {
                "consistent": len(issues) == 0,
                "issues": issues,
                "state": state_dict,
            }
        finally:
            conn.close()

    # -----------------------------------------------------------------------
    # Resource & Coverage Registry Synchronization
    # -----------------------------------------------------------------------

    def register_database_resource(
        self,
        *,
        db_kind: str,
        rel_path: str,
        schema_version: int,
        init_status: str,
        integrity_status: str,
        account_id: Optional[str] = None,
        timeframe_id: Optional[str] = None,
        last_error: Optional[str] = None,
    ) -> Dict[str, Any]:
        tf_norm = normalize_timeframe_id(timeframe_id) if timeframe_id else ""
        db_id = make_database_id(db_kind, account_id=account_id, timeframe_id=tf_norm or None)
        ts = now_ms()

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                conn.execute(
                    """
                    INSERT INTO database_resources (
                        database_id, account_id, db_kind, timeframe_id, rel_path,
                        schema_version, init_status, integrity_status, last_verified_at,
                        last_error, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(database_id) DO UPDATE SET
                        rel_path = excluded.rel_path,
                        schema_version = excluded.schema_version,
                        init_status = excluded.init_status,
                        integrity_status = excluded.integrity_status,
                        last_verified_at = excluded.last_verified_at,
                        last_error = excluded.last_error,
                        updated_at = excluded.updated_at
                    """,
                    (
                        db_id,
                        account_id,
                        db_kind,
                        tf_norm,
                        rel_path,
                        schema_version,
                        init_status,
                        integrity_status,
                        ts if init_status == "ready" else None,
                        last_error,
                        ts,
                        ts,
                    ),
                )
                row = conn.execute(
                    "SELECT * FROM database_resources WHERE database_id = ?", (db_id,)
                ).fetchone()
                return dict(row)
        finally:
            conn.close()

    def sync_account_from_authoritative(
        self,
        account_id: str,
        account_db: "AccountDatabaseManager",
    ) -> Dict[str, Any]:
        """
        Reconciles environment.sqlite database_resources and coverage_segments_registry
        strictly from the authoritative account database files on disk.
        """
        readiness = account_db.check_account_readiness(account_id=account_id)
        if not readiness["ready"]:
            # Still mirror degraded/missing resource status truthfully
            for kind, info in readiness["databases"].items():
                self.register_database_resource(
                    account_id=account_id,
                    db_kind=kind,
                    rel_path=info["rel_path"],
                    schema_version=info.get("schema_version", 0),
                    init_status=info["status"],
                    integrity_status=info.get("integrity_status", "unknown"),
                    last_error=info.get("error"),
                )
            return {"ok": False, "account_id": account_id, "readiness": readiness}

        segments = account_db.get_authoritative_coverage_segments(account_id)
        ohlcv_partitions = account_db.list_ohlcv_partitions(account_id)

        conn = self._open_verified()
        try:
            with db_transaction(conn, self.db_path):
                ts = now_ms()
                for kind in ("sources", "assets"):
                    info = readiness["databases"][kind]
                    db_id = make_database_id(kind, account_id=account_id)
                    conn.execute(
                        """
                        INSERT INTO database_resources (
                            database_id, account_id, db_kind, timeframe_id, rel_path,
                            schema_version, init_status, integrity_status, last_verified_at,
                            last_error, created_at, updated_at
                        ) VALUES (?, ?, ?, '', ?, ?, 'ready', ?, ?, NULL, ?, ?)
                        ON CONFLICT(database_id) DO UPDATE SET
                            rel_path = excluded.rel_path,
                            schema_version = excluded.schema_version,
                            init_status = 'ready',
                            integrity_status = excluded.integrity_status,
                            last_verified_at = excluded.last_verified_at,
                            last_error = NULL,
                            updated_at = excluded.updated_at
                        """,
                        (
                            db_id,
                            account_id,
                            kind,
                            info["rel_path"],
                            info["schema_version"],
                            info["integrity_status"],
                            ts,
                            ts,
                            ts,
                        ),
                    )

                ohlcv_db_ids: Dict[str, str] = {}
                for part in ohlcv_partitions:
                    tf_id = part["timeframe_id"]
                    db_id = make_database_id("ohlcv", account_id=account_id, timeframe_id=tf_id)
                    ohlcv_db_ids[tf_id] = db_id
                    conn.execute(
                        """
                        INSERT INTO database_resources (
                            database_id, account_id, db_kind, timeframe_id, rel_path,
                            schema_version, init_status, integrity_status, last_verified_at,
                            last_error, created_at, updated_at
                        ) VALUES (?, ?, 'ohlcv', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(database_id) DO UPDATE SET
                            rel_path = excluded.rel_path,
                            schema_version = excluded.schema_version,
                            init_status = excluded.init_status,
                            integrity_status = excluded.integrity_status,
                            last_verified_at = excluded.last_verified_at,
                            last_error = excluded.last_error,
                            updated_at = excluded.updated_at
                        """,
                        (
                            db_id,
                            account_id,
                            tf_id,
                            part["rel_path"],
                            part["schema_version"],
                            part["status"],
                            part["integrity_status"],
                            ts if part["status"] == "ready" else None,
                            part.get("error"),
                            ts,
                            ts,
                        ),
                    )

                # Rebuild derived coverage summary for this account strictly from authoritative assets.sqlite
                conn.execute(
                    "DELETE FROM coverage_segments_registry WHERE account_id = ?",
                    (account_id,),
                )
                for seg in segments:
                    tf_id = seg["timeframe_id"]
                    part_db_id = ohlcv_db_ids.get(tf_id)
                    if not part_db_id:
                        continue
                    conn.execute(
                        """
                        INSERT INTO coverage_segments_registry (
                            segment_id, account_id, database_id, symbol_id, symbol_name,
                            timeframe_id, range_start_ms, range_end_ms, bar_count,
                            is_complete_history, verified_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            seg["segment_id"],
                            account_id,
                            part_db_id,
                            seg["symbol_id"],
                            seg["symbol_name"],
                            tf_id,
                            seg["range_start_ms"],
                            seg["range_end_ms"],
                            seg["bar_count"],
                            seg["is_complete_history"],
                            seg["verified_at"],
                        ),
                    )
            return {
                "ok": True,
                "account_id": account_id,
                "synced_segments": len(segments),
                "synced_partitions": len(ohlcv_partitions),
            }
        finally:
            conn.close()

    def get_environment_summary(self) -> Dict[str, Any]:
        conn = self._open_verified(readonly=True)
        try:
            state = conn.execute("SELECT * FROM environment_state WHERE id = 1").fetchone()
            accounts = conn.execute("SELECT * FROM accounts ORDER BY last_connected_at DESC, created_at ASC").fetchall()
            terminals = conn.execute("SELECT * FROM terminals ORDER BY last_seen_at DESC").fetchall()
            layouts = conn.execute("SELECT * FROM workspace_layouts ORDER BY is_default DESC, created_at ASC").fetchall()
            resources = conn.execute("SELECT * FROM database_resources ORDER BY db_kind, account_id, timeframe_id").fetchall()
            coverage = conn.execute("SELECT * FROM coverage_segments_registry ORDER BY symbol_name, timeframe_id, range_start_ms").fetchall()
            return {
                "db_path": self.db_path,
                "data_root": self.data_root,
                "state": dict(state) if state else None,
                "accounts": [dict(r) for r in accounts],
                "terminals": [dict(r) for r in terminals],
                "layouts": [dict(r) for r in layouts],
                "database_resources": [dict(r) for r in resources],
                "coverage_segments": [dict(r) for r in coverage],
            }
        finally:
            conn.close()
