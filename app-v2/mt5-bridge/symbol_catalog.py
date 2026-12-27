"""
FX Freeplay V2 — MT5 Symbol Catalog Sync & Local SQLite Search

Manages the one-time import of the complete broker symbol catalog from MT5 into
assets.sqlite and executes all subsequent symbol searches against the local
SQLite catalog without repeatedly querying MT5 or downloading candle history.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional

from db.account_db import AccountDatabaseManager
from db.database_utils import DatabaseError
from db.environment_db import EnvironmentDatabaseManager
from mt5_data_handler import AccountIdentity, MT5DataError, MT5DataHandler
from timeframe_coordinator import TimeframeSwitchError, resolve_account_terminal_context


class SymbolCatalogService:
    """One-time MT5 catalog import + local SQLite symbol catalog queries."""

    def __init__(
        self,
        *,
        data_root: Optional[str] = None,
        environment_db: Optional[EnvironmentDatabaseManager] = None,
        account_db: Optional[AccountDatabaseManager] = None,
        mt5_module: Optional[Any] = None,
        mt5_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self.env_db = environment_db or EnvironmentDatabaseManager(data_root=data_root)
        self.account_db = account_db or AccountDatabaseManager(data_root=self.env_db.data_root)
        self._mt5_module = mt5_module
        self._mt5_factory = mt5_factory

    def sync_symbol_catalog(
        self,
        *,
        account_id: Optional[str] = None,
        terminal_id: Optional[str] = None,
        exe_path: Optional[str] = None,
        login: Optional[int] = None,
        server: Optional[str] = None,
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        """
        Ensure the active account's assets.sqlite contains the broker symbol catalog.
        Returns immediately from SQLite when already populated unless `force_refresh=True`.
        Never downloads OHLCV candle data.
        """
        try:
            ctx = resolve_account_terminal_context(
                self.env_db,
                account_id=account_id,
                server=server,
                login=login,
                terminal_id=terminal_id,
                exe_path=exe_path,
                require_terminal=False,
            )
            resolved_account_id = ctx["account_id"]
            source_id = ctx["source_id"]
            account_folder = ctx["account_folder"]

            self.account_db.reconcile_account(resolved_account_id, account_folder)
            existing = self.account_db.list_symbol_catalog(
                resolved_account_id,
                account_folder=account_folder,
                source_id=source_id,
            )
            if existing and not force_refresh:
                return {
                    "ok": True,
                    "success": True,
                    "source": "sqlite",
                    "synced": False,
                    "account_id": resolved_account_id,
                    "symbols": existing,
                }

            mt5_ctx = resolve_account_terminal_context(
                self.env_db,
                account_id=resolved_account_id,
                server=server,
                login=login,
                terminal_id=terminal_id,
                exe_path=exe_path,
                require_terminal=True,
            )
            expected_identity = AccountIdentity(
                login=int(mt5_ctx["login"]),
                server=str(mt5_ctx["server"]),
                exe_path=str(mt5_ctx["exe_path"]),
            )
            handler = MT5DataHandler(
                expected_identity,
                exe_path=str(mt5_ctx["exe_path"]),
                mt5_module=self._mt5_module,
                mt5_factory=self._mt5_factory,
            )
            with handler:
                discovered = handler.discover_symbols()

            self.account_db.upsert_symbols_and_metadata(
                resolved_account_id,
                account_folder,
                source_id,
                discovered,
            )
            self.env_db.sync_account_from_authoritative(resolved_account_id, self.account_db)
            persisted = self.account_db.list_symbol_catalog(
                resolved_account_id,
                account_folder=account_folder,
                source_id=source_id,
            )
            return {
                "ok": True,
                "success": True,
                "source": "mt5",
                "synced": True,
                "account_id": resolved_account_id,
                "symbols": persisted,
            }
        except TimeframeSwitchError as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": exc.code,
                "error_message": exc.message,
                "recoverable": True,
                "details": exc.details,
            }
        except MT5DataError as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": exc.code,
                "error_message": exc.message,
                "recoverable": True,
                "details": exc.details,
            }
        except DatabaseError as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": exc.code,
                "error_message": exc.message,
                "recoverable": True,
                "details": exc.details,
            }

    def search_symbol_catalog(
        self,
        *,
        account_id: Optional[str] = None,
        query: Optional[str] = None,
        category: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Search the local SQLite symbol catalog without querying MT5."""
        try:
            ctx = resolve_account_terminal_context(
                self.env_db,
                account_id=account_id,
                require_terminal=False,
            )
            resolved_account_id = ctx["account_id"]
            results = self.account_db.list_symbol_catalog(
                resolved_account_id,
                account_folder=ctx["account_folder"],
                source_id=ctx["source_id"],
                query=query,
                category=category,
            )
            return {
                "ok": True,
                "success": True,
                "source": "sqlite",
                "account_id": resolved_account_id,
                "symbols": results,
            }
        except TimeframeSwitchError as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": exc.code,
                "error_message": exc.message,
                "recoverable": True,
                "details": exc.details,
            }
        except DatabaseError as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": exc.code,
                "error_message": exc.message,
                "recoverable": True,
                "details": exc.details,
            }
