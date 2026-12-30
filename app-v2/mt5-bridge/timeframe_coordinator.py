"""
FX Freeplay V2 — TimeframeSwitchCoordinator

Coordinates standard MT5 timeframe switching over the authoritative SQLite
architecture and MT5 bridge without duplicating import, validation, staging,
or refresh logic:
- Scenario A: Locate & verify existing OHLCV partition DB, verify symbol/coverage/
  candle integrity, persist active chart configuration, and return verified local
  candles for immediate rendering (followed by existing Phase 1 RefreshCoordinator).
- Scenario B: When target timeframe dataset is missing/empty, resolve active
  account & terminal context from Environment DB and delegate to ImportCoordinator
  with pre-fetch OHLCV DB creation/registration/readiness verification and strict
  non-empty history enforcement so active config is never corrupted on failure.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
import os
from typing import Any, Callable, Dict, Optional, Sequence

from data_manager import DataManager, NormalizedCandle
from db.account_db import DEFAULT_CHART_WINDOW_BARS, AccountDatabaseManager
from db.database_utils import DatabaseError, open_connection
from db.environment_db import DEFAULT_LAYOUT_ID, EnvironmentDatabaseManager
from db.ids import (
    IdentityValidationError,
    make_account_id,
    make_import_id,
    normalize_fs_path,
    normalize_symbol_name,
    normalize_timeframe_id,
)
from db.restoration import _validate_restored_candles
from import_coordinator import (
    _GLOBAL_CONCURRENCY_REGISTRY,
    CancellationToken,
    ChartDatasetHandoff,
    ImportCoordinator,
    ImportProgressEvent,
    ImportRequest,
    ProgressCallback,
    _ImportConcurrencyRegistry,
)
from mt5_data_handler import (
    DEFAULT_CHUNK_SIZE,
    DEFAULT_INITIAL_IMPORT_MAX_BARS,
    DEFAULT_MAX_CHUNKS,
    MAX_CHUNK_SIZE,
)
from ohlcv_aggregator import (
    aggregate_ohlcv_candles,
    estimate_source_multiplier,
    select_optimal_source_timeframe,
)
from timeframes import InvalidTimeframeError, TimeframeService


class TimeframeSwitchError(Exception):
    """Typed timeframe switching error carrying failing stage and actionable code."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        stage: str,
        switch_id: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.stage = stage
        self.switch_id = switch_id
        self.details = dict(details or {})

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "stage": self.stage,
            "switch_id": self.switch_id,
            "details": dict(self.details),
        }


@dataclass(frozen=True)
class TimeframeSwitchRequest:
    """Validated request for loading or importing a standard MT5 timeframe dataset."""

    symbol: str
    timeframe: str
    account_id: Optional[str] = None
    terminal_id: Optional[str] = None
    exe_path: Optional[str] = None
    login: Optional[int] = None
    server: Optional[str] = None
    switch_id: Optional[str] = None
    layout_id: str = DEFAULT_LAYOUT_ID
    slot_index: int = 0
    chart_style: str = "candles"
    active_mode: str = "chart"
    chart_sync: Optional[Dict[str, Any]] = None
    chart_settings: Optional[Dict[str, Any]] = None
    chunk_size: int = DEFAULT_CHUNK_SIZE
    max_chunks: int = DEFAULT_MAX_CHUNKS
    max_bars: Optional[int] = DEFAULT_INITIAL_IMPORT_MAX_BARS
    strict_validation: bool = False

    def __post_init__(self) -> None:
        try:
            clean_symbol = normalize_symbol_name(self.symbol)
        except IdentityValidationError as exc:
            raise TimeframeSwitchError(
                "INVALID_SYMBOL",
                str(exc),
                stage="validating_request",
            ) from exc
        object.__setattr__(self, "symbol", clean_symbol)

        raw_tf = (self.timeframe or "").strip() if isinstance(self.timeframe, str) else str(self.timeframe or "")
        resolved = TimeframeService.resolve(raw_tf)
        if not resolved.get("valid"):
            raise TimeframeSwitchError(
                str(resolved.get("error_code") or "INVALID_TIMEFRAME"),
                str(resolved.get("error_message") or f"Invalid timeframe '{self.timeframe}'."),
                stage="validating_request",
            )
        is_native_ok = bool(
            resolved.get("mt5_native")
            and resolved.get("chart_engine_supported")
            and resolved.get("selector_supported")
        )
        is_custom_ok = bool(
            resolved.get("is_custom")
            and resolved.get("chart_engine_supported")
            and resolved.get("candidate_sources")
        )
        if not is_native_ok and not is_custom_ok:
            raise TimeframeSwitchError(
                "TIMEFRAME_UNSUPPORTED",
                f"Timeframe '{resolved.get('canonical_id') or raw_tf}' is not supported by the chart engine.",
                stage="validating_request",
                details={"timeframe": raw_tf},
            )
        try:
            canonical_tf = normalize_timeframe_id(str(resolved["canonical_id"]))
            if is_native_ok:
                TimeframeService.to_mt5_enum(canonical_tf)
        except (IdentityValidationError, InvalidTimeframeError) as exc:
            raise TimeframeSwitchError(
                "INVALID_TIMEFRAME",
                str(exc),
                stage="validating_request",
            ) from exc
        object.__setattr__(self, "timeframe", canonical_tf)

        if isinstance(self.chunk_size, bool) or not (1 <= int(self.chunk_size) <= MAX_CHUNK_SIZE):
            raise TimeframeSwitchError(
                "INVALID_CHUNK_SIZE",
                f"chunk_size must be between 1 and {MAX_CHUNK_SIZE}.",
                stage="validating_request",
            )
        if isinstance(self.max_chunks, bool) or int(self.max_chunks) < 1:
            raise TimeframeSwitchError(
                "INVALID_MAX_CHUNKS",
                "max_chunks must be >= 1.",
                stage="validating_request",
            )
        if isinstance(self.slot_index, bool) or int(self.slot_index) < 0:
            raise TimeframeSwitchError(
                "INVALID_SLOT_INDEX",
                "slot_index must be >= 0.",
                stage="validating_request",
            )
        if self.active_mode not in ("chart", "replay"):
            raise TimeframeSwitchError(
                "INVALID_ACTIVE_MODE",
                f"Unsupported active_mode '{self.active_mode}'.",
                stage="validating_request",
            )

        sid = (
            str(self.switch_id).strip()
            if self.switch_id and str(self.switch_id).strip()
            else make_import_id().replace("imp_", "sw_")
        )
        object.__setattr__(self, "switch_id", sid)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def resolve_account_terminal_context(
    env_db: EnvironmentDatabaseManager,
    *,
    account_id: Optional[str] = None,
    server: Optional[str] = None,
    login: Optional[int | str] = None,
    terminal_id: Optional[str] = None,
    exe_path: Optional[str] = None,
    require_terminal: bool = True,
    op_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Shared resolver mapping an active or explicitly identified account & linked MT5
    terminal from EnvironmentDatabaseManager. Reused cleanly across coordinators.
    """
    if not os.path.isfile(env_db.db_path):
        raise TimeframeSwitchError(
            "MISSING_ENVIRONMENT_DB",
            "Environment registry database was not found. Import a chart before switching timeframes.",
            stage="resolving_context",
            switch_id=op_id,
        )

    try:
        env_db.verify_ready()
        summary = env_db.get_environment_summary()
    except DatabaseError as exc:
        raise TimeframeSwitchError(
            exc.code,
            exc.message,
            stage="resolving_context",
            switch_id=op_id,
            details=exc.details,
        ) from exc

    state = summary.get("state") or {}
    resolved_account_id = account_id
    if not resolved_account_id and server and login:
        resolved_account_id = make_account_id(server, login)
    if not resolved_account_id:
        resolved_account_id = state.get("active_account_id")
    if not resolved_account_id:
        raise TimeframeSwitchError(
            "ACTIVE_ACCOUNT_NOT_FOUND",
            "No active trading account is configured in FX Freeplay.",
            stage="resolving_context",
            switch_id=op_id,
        )

    acct_row = env_db.get_account(resolved_account_id)
    if acct_row is None:
        raise TimeframeSwitchError(
            "ACTIVE_ACCOUNT_NOT_FOUND",
            f"Trading account '{resolved_account_id}' was not found in Environment DB.",
            stage="resolving_context",
            switch_id=op_id,
            details={"account_id": resolved_account_id},
        )

    resolved_terminal_id = (
        terminal_id
        or acct_row.get("last_terminal_id")
        or state.get("active_terminal_id")
    )
    resolved_exe_path = exe_path
    data_path: Optional[str] = None
    terminal_name: Optional[str] = None
    is_portable = False

    if not resolved_exe_path and resolved_terminal_id:
        term_row = env_db.get_terminal(str(resolved_terminal_id))
        if term_row:
            resolved_exe_path = term_row.get("exe_path")
            data_path = term_row.get("data_path")
            terminal_name = term_row.get("name")
            is_portable = bool(term_row.get("is_portable"))

    if not resolved_exe_path and acct_row.get("terminals"):
        first_term = acct_row["terminals"][0]
        resolved_terminal_id = first_term.get("terminal_id")
        resolved_exe_path = first_term.get("exe_path")
        data_path = first_term.get("data_path")
        terminal_name = first_term.get("name")
        is_portable = bool(first_term.get("is_portable"))

    if require_terminal and (not resolved_exe_path or not str(resolved_exe_path).strip()):
        raise TimeframeSwitchError(
            "MT5_EXE_PATH_MISSING",
            "No MT5 terminal executable is linked to this account. Connect MT5 via Setup Wizard first.",
            stage="resolving_context",
            switch_id=op_id,
            details={"account_id": resolved_account_id},
        )

    return {
        "account": acct_row,
        "account_id": str(acct_row["account_id"]),
        "source_id": str(acct_row["source_id"]),
        "account_folder": str(acct_row["account_folder"]),
        "login": int(acct_row["login"]),
        "server": str(acct_row["server"]),
        "terminal_id": str(resolved_terminal_id or "") or None,
        "exe_path": str(resolved_exe_path).strip() if resolved_exe_path else None,
        "data_path": data_path,
        "terminal_name": terminal_name,
        "is_portable": is_portable,
    }


class TimeframeSwitchCoordinator:
    """Executes Scenario A local loading/persistence and Scenario B missing-timeframe imports."""

    def __init__(
        self,
        *,
        data_root: Optional[str] = None,
        environment_db: Optional[EnvironmentDatabaseManager] = None,
        account_db: Optional[AccountDatabaseManager] = None,
        data_manager: Optional[DataManager] = None,
        mt5_module: Optional[Any] = None,
        mt5_factory: Optional[Callable[[], Any]] = None,
        concurrency_registry: Optional[_ImportConcurrencyRegistry] = None,
    ) -> None:
        self.env_db = environment_db or EnvironmentDatabaseManager(data_root=data_root)
        self.account_db = account_db or AccountDatabaseManager(data_root=self.env_db.data_root)
        self.data_manager = data_manager or DataManager()
        self._mt5_module = mt5_module
        self._mt5_factory = mt5_factory
        self._concurrency_registry = concurrency_registry or _GLOBAL_CONCURRENCY_REGISTRY

    def _resolve_latest_import_id(
        self,
        account_folder: str,
        symbol: str,
        canonical_tf: str,
        fallback_chart_id: str,
    ) -> str:
        paths = self.account_db.get_account_paths(account_folder)
        s_conn = open_connection(paths["sources_db"], readonly=True, create_missing=False)
        try:
            row = s_conn.execute(
                """
                SELECT import_id
                FROM import_operations
                WHERE status = 'completed' AND symbol_name = ? AND timeframe_id = ?
                ORDER BY completed_at DESC, started_at DESC
                LIMIT 1
                """,
                (symbol, canonical_tf),
            ).fetchone()
            return str(row["import_id"]) if row is not None else f"local_{fallback_chart_id}"
        finally:
            s_conn.close()

    def _list_populated_local_sources(
        self,
        account_id: str,
        account_folder: str,
        symbol_id: str,
        candidate_sources: Sequence[str],
    ) -> list[str]:
        found: list[str] = []
        for cand in candidate_sources:
            try:
                _, cand_path, _ = self.account_db.get_ohlcv_db_path(account_folder, cand)
                if not os.path.isfile(cand_path):
                    continue
                bounds = self.account_db.get_ohlcv_series_bounds(
                    account_id, account_folder, symbol_id, cand
                )
                if int(bounds.get("bar_count") or 0) > 0:
                    found.append(cand)
            except Exception:
                continue
        return found

    def _load_custom_local_dataset(
        self,
        request: TimeframeSwitchRequest,
        resolved_tf: Dict[str, Any],
        ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        account_id = ctx["account_id"]
        source_id = ctx["source_id"]
        account_folder = ctx["account_folder"]
        terminal_id = ctx["terminal_id"]
        login = ctx["login"]
        server = ctx["server"]

        self.account_db.reconcile_account(account_id, account_folder)
        stored_symbol = self.account_db.get_symbol_and_metadata(
            account_id,
            request.symbol,
            account_folder=account_folder,
            source_id=source_id,
            raise_if_not_found=False,
        )
        candidates = list(resolved_tf.get("candidate_sources") or [])
        best_default, _ = select_optimal_source_timeframe(resolved_tf, [])
        if stored_symbol is None:
            return {
                "ok": True,
                "success": True,
                "status": "needs_import",
                "dataset_exists": False,
                "needs_import": True,
                "account_id": account_id,
                "symbol": request.symbol,
                "timeframe": request.timeframe,
                "source_timeframe": best_default,
                "is_custom_timeframe": True,
                "ohlcv_exists": False,
                "reason": "symbol_not_in_account_db",
            }

        symbol_id = str(stored_symbol["symbol_id"])
        local_sources = self._list_populated_local_sources(
            account_id, account_folder, symbol_id, candidates
        )
        selected_source, is_local = select_optimal_source_timeframe(resolved_tf, local_sources)
        if not is_local or not selected_source:
            return {
                "ok": True,
                "success": True,
                "status": "needs_import",
                "dataset_exists": False,
                "needs_import": True,
                "account_id": account_id,
                "symbol": request.symbol,
                "timeframe": request.timeframe,
                "source_timeframe": selected_source,
                "is_custom_timeframe": True,
                "ohlcv_exists": False,
                "reason": "custom_source_missing",
            }

        src_spec = TimeframeService.resolve(selected_source)
        mult = estimate_source_multiplier(
            resolved_tf,
            src_spec.get("duration_ms"),
            str(src_spec.get("unit") or ""),
        )
        read_limit = min(50_000, DEFAULT_CHART_WINDOW_BARS * mult)
        read_back = self.account_db.read_verified_ohlcv(
            account_id,
            request.symbol,
            selected_source,
            account_folder=account_folder,
            source_id=source_id,
            full_integrity=False,
            max_bars=read_limit,
        )
        source_bars = list(read_back.get("candles") or [])
        if not source_bars:
            return {
                "ok": True,
                "success": True,
                "status": "needs_import",
                "dataset_exists": False,
                "needs_import": True,
                "account_id": account_id,
                "symbol": request.symbol,
                "timeframe": request.timeframe,
                "source_timeframe": selected_source,
                "is_custom_timeframe": True,
                "ohlcv_exists": True,
                "reason": "custom_source_empty",
            }

        agg_bars = aggregate_ohlcv_candles(
            source_bars,
            unit=str(resolved_tf["unit"]),
            value=int(resolved_tf["value"]),
            duration_ms=resolved_tf.get("duration_ms"),
        )
        if not agg_bars:
            return {
                "ok": True,
                "success": True,
                "status": "needs_import",
                "dataset_exists": False,
                "needs_import": True,
                "account_id": account_id,
                "symbol": request.symbol,
                "timeframe": request.timeframe,
                "source_timeframe": selected_source,
                "is_custom_timeframe": True,
                "ohlcv_exists": True,
                "reason": "custom_aggregation_empty",
            }

        sync_res = self.env_db.sync_account_from_authoritative(account_id, self.account_db)
        if not sync_res.get("ok"):
            raise TimeframeSwitchError(
                "ENVIRONMENT_SYNC_FAILED",
                "Failed to synchronize Environment DB registry before activating custom timeframe.",
                stage="checking_databases",
                switch_id=request.switch_id,
                details=sync_res,
            )

        chart_config = self.env_db.save_chart_config(
            account_id,
            request.layout_id,
            request.timeframe,
            slot_index=request.slot_index,
            symbol_id=symbol_id,
            symbol_name=request.symbol,
            chart_style=request.chart_style,
            sync=request.chart_sync,
            settings=request.chart_settings,
        )
        env_state = self.env_db.set_active_state(
            active_account_id=account_id,
            active_terminal_id=terminal_id,
            active_layout_id=request.layout_id,
            active_chart_id=chart_config["chart_id"],
            active_mode=request.active_mode,
        )
        latest_import_id = self._resolve_latest_import_id(
            account_folder, request.symbol, selected_source, str(chart_config["chart_id"])
        )
        handoff = ChartDatasetHandoff(
            status="ready",
            import_id=latest_import_id,
            account_id=account_id,
            source_id=source_id,
            terminal_id=str(terminal_id or ""),
            login=login,
            server=server,
            symbol_id=symbol_id,
            symbol=request.symbol,
            symbol_metadata=stored_symbol.get("metadata"),
            timeframe=request.timeframe,
            candles=tuple(
                NormalizedCandle(
                    open_time_ms=c["open_time_ms"],
                    open=c["open"],
                    high=c["high"],
                    low=c["low"],
                    close=c["close"],
                    tick_volume=c["tick_volume"],
                    real_volume=c["real_volume"],
                    spread=c["spread"],
                )
                for c in agg_bars
            ),
            bar_count=len(agg_bars),
            range_start_ms=agg_bars[0]["open_time_ms"],
            range_end_ms=agg_bars[-1]["open_time_ms"],
            coverage_segments=tuple(read_back.get("coverage_segments") or ()),
            is_complete_history=bool(read_back.get("is_complete_history")),
            safety_ceiling_reached=False,
            is_empty=False,
            gap_report=None,
            warnings=(),
            chart_config=chart_config,
            environment_state=env_state,
            source_timeframe=selected_source,
            is_custom_timeframe=True,
        )
        return {
            "ok": True,
            "success": True,
            "status": "ready",
            "dataset_exists": True,
            "needs_import": False,
            "account_id": account_id,
            "symbol": request.symbol,
            "timeframe": request.timeframe,
            "source_timeframe": selected_source,
            "is_custom_timeframe": True,
            "handoff": handoff.to_dict(),
            "chart_config": chart_config,
            "environment_state": env_state,
        }

    def load_local_timeframe_dataset(
        self, request: TimeframeSwitchRequest
    ) -> Dict[str, Any]:
        """
        Scenario A lookup: checks whether a verified populated SQLite dataset exists
        for `(account_id, request.symbol, request.timeframe)`.
        - If populated & valid: persists active chart config and returns ready handoff.
        - If missing or empty/uncovered: leaves active chart config untouched and returns
          `status='needs_import'`.
        - If databases themselves fail integrity/readiness: raises TimeframeSwitchError.
        """
        if not isinstance(request, TimeframeSwitchRequest):
            raise TimeframeSwitchError(
                "INVALID_REQUEST_TYPE",
                "request must be a validated TimeframeSwitchRequest instance.",
                stage="validating_request",
            )

        ctx = resolve_account_terminal_context(
            self.env_db,
            account_id=request.account_id,
            server=request.server,
            login=request.login,
            terminal_id=request.terminal_id,
            exe_path=request.exe_path,
            require_terminal=False,
            op_id=request.switch_id,
        )
        account_id = ctx["account_id"]
        source_id = ctx["source_id"]
        account_folder = ctx["account_folder"]
        terminal_id = ctx["terminal_id"]
        login = ctx["login"]
        server = ctx["server"]

        resolved_tf = TimeframeService.resolve(request.timeframe)
        if resolved_tf.get("is_custom"):
            lock_key_custom = (
                normalize_fs_path(self.env_db.data_root),
                account_id,
                request.symbol,
                request.timeframe,
            )
            if not self._concurrency_registry.try_acquire(lock_key_custom):
                raise TimeframeSwitchError(
                    "DUPLICATE_SWITCH_IN_PROGRESS",
                    f"Another operation is active for ({request.symbol}, {request.timeframe}).",
                    stage="checking_databases",
                    switch_id=request.switch_id,
                    details={"account_id": account_id, "symbol": request.symbol, "timeframe": request.timeframe},
                )
            try:
                return self._load_custom_local_dataset(request, resolved_tf, ctx)
            finally:
                self._concurrency_registry.release(lock_key_custom)

        lock_key = (
            normalize_fs_path(self.env_db.data_root),
            account_id,
            request.symbol,
            request.timeframe,
        )
        if not self._concurrency_registry.try_acquire(lock_key):
            raise TimeframeSwitchError(
                "DUPLICATE_SWITCH_IN_PROGRESS",
                f"Another operation is active for ({request.symbol}, {request.timeframe}).",
                stage="checking_databases",
                switch_id=request.switch_id,
                details={"account_id": account_id, "symbol": request.symbol, "timeframe": request.timeframe},
            )

        try:
            try:
                self.account_db.reconcile_account(account_id, account_folder)
                _, ohlcv_path, _ = self.account_db.get_ohlcv_db_path(
                    account_folder, request.timeframe
                )
                ohlcv_exists = os.path.isfile(ohlcv_path)
                readiness = self.account_db.check_account_readiness(
                    account_id=account_id,
                    account_folder=account_folder,
                    timeframe_id=request.timeframe if ohlcv_exists else None,
                    full_integrity=False,
                )
                if not readiness.get("ready"):
                    raise TimeframeSwitchError(
                        "ACCOUNT_DATABASE_NOT_READY",
                        "Account database readiness verification failed.",
                        stage="checking_databases",
                        switch_id=request.switch_id,
                        details=readiness,
                    )

                stored_symbol = self.account_db.get_symbol_and_metadata(
                    account_id,
                    request.symbol,
                    account_folder=account_folder,
                    source_id=source_id,
                    raise_if_not_found=False,
                )
                if stored_symbol is None:
                    fallback = self._try_load_from_other_account_db(request, account_id)
                    if fallback is not None:
                        return fallback
                    return {
                        "ok": True,
                        "success": True,
                        "status": "needs_import",
                        "dataset_exists": False,
                        "needs_import": True,
                        "account_id": account_id,
                        "symbol": request.symbol,
                        "timeframe": request.timeframe,
                        "ohlcv_exists": ohlcv_exists,
                        "reason": "symbol_not_in_account_db",
                    }

                if not ohlcv_exists:
                    fallback = self._try_load_from_other_account_db(request, account_id)
                    if fallback is not None:
                        return fallback
                    return {
                        "ok": True,
                        "success": True,
                        "status": "needs_import",
                        "dataset_exists": False,
                        "needs_import": True,
                        "account_id": account_id,
                        "symbol": request.symbol,
                        "timeframe": request.timeframe,
                        "ohlcv_exists": False,
                        "reason": "ohlcv_partition_missing",
                    }

                symbol_id = str(stored_symbol["symbol_id"])
                bounds = self.account_db.get_ohlcv_series_bounds(
                    account_id, account_folder, symbol_id, request.timeframe
                )
                if int(bounds.get("bar_count") or 0) <= 0:
                    fallback = self._try_load_from_other_account_db(request, account_id)
                    if fallback is not None:
                        return fallback
                    return {
                        "ok": True,
                        "success": True,
                        "status": "needs_import",
                        "dataset_exists": False,
                        "needs_import": True,
                        "account_id": account_id,
                        "symbol": request.symbol,
                        "timeframe": request.timeframe,
                        "ohlcv_exists": True,
                        "reason": "timeframe_dataset_empty",
                    }

                read_back = self.account_db.read_verified_ohlcv(
                    account_id,
                    request.symbol,
                    request.timeframe,
                    account_folder=account_folder,
                    source_id=source_id,
                    full_integrity=False,
                    max_bars=DEFAULT_CHART_WINDOW_BARS,
                )
                if not read_back.get("coverage_segments") or int(read_back.get("bar_count") or 0) <= 0:
                    fallback = self._try_load_from_other_account_db(request, account_id)
                    if fallback is not None:
                        return fallback
                    return {
                        "ok": True,
                        "success": True,
                        "status": "needs_import",
                        "dataset_exists": False,
                        "needs_import": True,
                        "account_id": account_id,
                        "symbol": request.symbol,
                        "timeframe": request.timeframe,
                        "ohlcv_exists": True,
                        "reason": "missing_verified_coverage",
                    }

                candles_raw = list(read_back.get("candles") or [])
                bar_count = int(read_back.get("bar_count") or 0)
                _validate_restored_candles(candles_raw, bar_count)

                sync_res = self.env_db.sync_account_from_authoritative(account_id, self.account_db)
                if not sync_res.get("ok"):
                    raise TimeframeSwitchError(
                        "ENVIRONMENT_SYNC_FAILED",
                        "Failed to synchronize Environment DB registry before activating timeframe.",
                        stage="checking_databases",
                        switch_id=request.switch_id,
                        details=sync_res,
                    )

                chart_config = self.env_db.save_chart_config(
                    account_id,
                    request.layout_id,
                    request.timeframe,
                    slot_index=request.slot_index,
                    symbol_id=symbol_id,
                    symbol_name=request.symbol,
                    chart_style=request.chart_style,
                    sync=request.chart_sync,
                    settings=request.chart_settings,
                )
                env_state = self.env_db.set_active_state(
                    active_account_id=account_id,
                    active_terminal_id=terminal_id,
                    active_layout_id=request.layout_id,
                    active_chart_id=chart_config["chart_id"],
                    active_mode=request.active_mode,
                )
                consistency = self.env_db.validate_active_consistency()
                if not consistency.get("consistent"):
                    raise TimeframeSwitchError(
                        "ACTIVE_WORKSPACE_INCONSISTENT",
                        "; ".join(consistency.get("issues") or ["Workspace consistency verification failed."]),
                        stage="verifying_data",
                        switch_id=request.switch_id,
                        details=consistency,
                    )

                latest_import_id = self._resolve_latest_import_id(
                    account_folder, request.symbol, request.timeframe, str(chart_config["chart_id"])
                )
            except TimeframeSwitchError:
                raise
            except DatabaseError as exc:
                raise TimeframeSwitchError(
                    exc.code,
                    exc.message,
                    stage="checking_databases",
                    switch_id=request.switch_id,
                    details=exc.details,
                ) from exc

            handoff = ChartDatasetHandoff(
                status="ready",
                import_id=latest_import_id,
                account_id=account_id,
                source_id=source_id,
                terminal_id=str(terminal_id or ""),
                login=login,
                server=server,
                symbol_id=symbol_id,
                symbol=request.symbol,
                symbol_metadata=stored_symbol.get("metadata"),
                timeframe=request.timeframe,
                candles=tuple(
                    NormalizedCandle(
                        open_time_ms=c["open_time_ms"],
                        open=c["open"],
                        high=c["high"],
                        low=c["low"],
                        close=c["close"],
                        tick_volume=c["tick_volume"],
                        real_volume=c["real_volume"],
                        spread=c["spread"],
                    )
                    for c in candles_raw
                ),
                bar_count=bar_count,
                range_start_ms=read_back["range_start_ms"],
                range_end_ms=read_back["range_end_ms"],
                coverage_segments=tuple(read_back["coverage_segments"]),
                is_complete_history=bool(read_back["is_complete_history"]),
                safety_ceiling_reached=False,
                is_empty=bool(read_back["is_empty"]),
                gap_report=None,
                warnings=(),
                chart_config=chart_config,
                environment_state=env_state,
            )

            return {
                "ok": True,
                "success": True,
                "status": "ready",
                "dataset_exists": True,
                "needs_import": False,
                "account_id": account_id,
                "symbol": request.symbol,
                "timeframe": request.timeframe,
                "handoff": handoff.to_dict(),
                "chart_config": chart_config,
                "environment_state": env_state,
            }
        finally:
            self._concurrency_registry.release(lock_key)

    def _try_load_from_other_account_db(
        self, request: TimeframeSwitchRequest, active_account_id: str
    ) -> Optional[Dict[str, Any]]:
        """
        Fallback lookup across other linked accounts' SQLite databases so symbols
        imported under a previous account remain viewable offline without requiring
        switching back to that account.
        """
        try:
            summary = self.env_db.get_environment_summary()
        except Exception:
            return None

        for acc in summary.get("accounts") or []:
            other_id = str(acc.get("account_id") or "").strip()
            other_folder = str(acc.get("account_folder") or "").strip()
            other_source_id = str(acc.get("source_id") or "").strip()
            if not other_id or not other_folder or other_id == active_account_id:
                continue
            try:
                _, ohlcv_path, _ = self.account_db.get_ohlcv_db_path(
                    other_folder, request.timeframe
                )
                if not os.path.isfile(ohlcv_path):
                    continue
                stored_symbol = self.account_db.get_symbol_and_metadata(
                    other_id,
                    request.symbol,
                    account_folder=other_folder,
                    source_id=other_source_id,
                    raise_if_not_found=False,
                )
                if stored_symbol is None:
                    continue
                symbol_id = str(stored_symbol["symbol_id"])
                bounds = self.account_db.get_ohlcv_series_bounds(
                    other_id, other_folder, symbol_id, request.timeframe
                )
                if int(bounds.get("bar_count") or 0) <= 0:
                    continue
                read_back = self.account_db.read_verified_ohlcv(
                    other_id,
                    request.symbol,
                    request.timeframe,
                    account_folder=other_folder,
                    source_id=other_source_id,
                    full_integrity=False,
                    max_bars=DEFAULT_CHART_WINDOW_BARS,
                )
                if not read_back.get("coverage_segments") or int(read_back.get("bar_count") or 0) <= 0:
                    continue
                candles_raw = list(read_back.get("candles") or [])
                bar_count = int(read_back.get("bar_count") or 0)
                _validate_restored_candles(candles_raw, bar_count)

                latest_import_id = self._resolve_latest_import_id(
                    other_folder, request.symbol, request.timeframe, ""
                )
                handoff = ChartDatasetHandoff(
                    status="ready",
                    import_id=latest_import_id,
                    account_id=other_id,
                    source_id=other_source_id,
                    terminal_id=str(acc.get("terminal_id") or ""),
                    login=int(acc.get("login") or 0),
                    server=str(acc.get("server") or ""),
                    symbol_id=symbol_id,
                    symbol=request.symbol,
                    symbol_metadata=stored_symbol.get("metadata"),
                    timeframe=request.timeframe,
                    candles=tuple(
                        NormalizedCandle(
                            open_time_ms=c["open_time_ms"],
                            open=c["open"],
                            high=c["high"],
                            low=c["low"],
                            close=c["close"],
                            tick_volume=c["tick_volume"],
                            real_volume=c["real_volume"],
                            spread=c["spread"],
                        )
                        for c in candles_raw
                    ),
                    bar_count=bar_count,
                    range_start_ms=read_back["range_start_ms"],
                    range_end_ms=read_back["range_end_ms"],
                    coverage_segments=tuple(read_back["coverage_segments"]),
                    is_complete_history=bool(read_back["is_complete_history"]),
                    safety_ceiling_reached=False,
                    is_empty=bool(read_back["is_empty"]),
                    gap_report=None,
                    warnings=(),
                    chart_config=None,
                    environment_state=None,
                )
                return {
                    "ok": True,
                    "success": True,
                    "status": "ready",
                    "dataset_exists": True,
                    "needs_import": False,
                    "from_other_account": True,
                    "account_id": other_id,
                    "symbol": request.symbol,
                    "timeframe": request.timeframe,
                    "handoff": handoff.to_dict(),
                }
            except Exception:
                continue

        return None

    def run_timeframe_switch_import(
        self,
        request: TimeframeSwitchRequest,
        *,
        progress_callback: Optional[ProgressCallback] = None,
        cancellation_token: Optional[CancellationToken] = None,
    ) -> ChartDatasetHandoff:
        """
        Scenario B orchestrator: resolves active account & terminal metadata from
        Environment DB and delegates to ImportCoordinator with eager OHLCV partition
        creation/registration and strict non-empty history enforcement.
        """
        if not isinstance(request, TimeframeSwitchRequest):
            raise TimeframeSwitchError(
                "INVALID_REQUEST_TYPE",
                "request must be a validated TimeframeSwitchRequest instance.",
                stage="validating_request",
            )

        if cancellation_token is not None and cancellation_token.is_cancelled():
            raise TimeframeSwitchError(
                "TIMEFRAME_SWITCH_CANCELLED",
                f"Timeframe switch '{request.switch_id}' cancelled before starting.",
                stage="validating_request",
                switch_id=request.switch_id,
            )

        ctx = resolve_account_terminal_context(
            self.env_db,
            account_id=request.account_id,
            server=request.server,
            login=request.login,
            terminal_id=request.terminal_id,
            exe_path=request.exe_path,
            require_terminal=True,
            op_id=request.switch_id,
        )

        resolved_tf = TimeframeService.resolve(request.timeframe)
        is_custom = bool(resolved_tf.get("is_custom"))
        import_tf = request.timeframe
        effective_max_bars = request.max_bars
        if is_custom:
            best_source, _ = select_optimal_source_timeframe(resolved_tf, [])
            if not best_source:
                raise TimeframeSwitchError(
                    "TIMEFRAME_UNSUPPORTED",
                    f"No MT5 native divisor available to build custom timeframe '{request.timeframe}'.",
                    stage="validating_request",
                    switch_id=request.switch_id,
                )
            import_tf = best_source
            src_spec = TimeframeService.resolve(best_source)
            mult = estimate_source_multiplier(
                resolved_tf,
                src_spec.get("duration_ms"),
                str(src_spec.get("unit") or ""),
            )
            if effective_max_bars is not None:
                effective_max_bars = min(50_000, int(effective_max_bars) * mult)

        if progress_callback is not None:
            progress_callback(
                ImportProgressEvent(
                    import_id=str(request.switch_id),
                    stage="checking_account",
                    percentage=5,
                    message=(
                        f"Preparing MT5 {import_tf} data for custom {request.symbol} ({request.timeframe})..."
                        if is_custom
                        else f"Preparing MT5 import for {request.symbol} ({request.timeframe})..."
                    ),
                    account_id=ctx["account_id"],
                    symbol=request.symbol,
                    timeframe=request.timeframe,
                    elapsed_ms=0,
                )
            )

        import_req = ImportRequest(
            exe_path=str(ctx["exe_path"]),
            login=int(ctx["login"]),
            server=str(ctx["server"]),
            symbol=request.symbol,
            timeframe=import_tf,
            terminal_id=ctx["terminal_id"],
            data_path=ctx["data_path"],
            terminal_name=ctx["terminal_name"],
            is_portable=bool(ctx["is_portable"]),
            max_chunks=request.max_chunks,
            chunk_size=request.chunk_size,
            max_bars=effective_max_bars,
            import_id=request.switch_id,
            layout_id=request.layout_id,
            slot_index=request.slot_index,
            chart_style=request.chart_style,
            active_mode=request.active_mode,
            chart_sync=request.chart_sync,
            chart_settings=request.chart_settings,
            strict_validation=request.strict_validation,
            create_ohlcv_if_missing=True,
            allow_empty_history=False,
        )

        coordinator = ImportCoordinator(
            data_root=self.env_db.data_root,
            environment_db=self.env_db,
            account_db=self.account_db,
            data_manager=self.data_manager,
            mt5_module=self._mt5_module,
            mt5_factory=self._mt5_factory,
            concurrency_registry=self._concurrency_registry,
        )
        source_handoff = coordinator.run_import(
            import_req,
            progress_callback=progress_callback,
            cancellation_token=cancellation_token,
        )
        if not is_custom:
            return source_handoff

        raw_src = [
            {
                "open_time_ms": c.open_time_ms,
                "open": c.open,
                "high": c.high,
                "low": c.low,
                "close": c.close,
                "tick_volume": c.tick_volume,
                "real_volume": c.real_volume,
                "spread": c.spread,
            }
            for c in source_handoff.candles
        ]
        agg_bars = aggregate_ohlcv_candles(
            raw_src,
            unit=str(resolved_tf["unit"]),
            value=int(resolved_tf["value"]),
            duration_ms=resolved_tf.get("duration_ms"),
        )
        if not agg_bars:
            raise TimeframeSwitchError(
                "NO_HISTORICAL_DATA",
                f"Failed to aggregate any candles for custom timeframe '{request.timeframe}' from '{import_tf}'.",
                stage="verifying_data",
                switch_id=request.switch_id,
            )
        return ChartDatasetHandoff(
            status=source_handoff.status,
            import_id=source_handoff.import_id,
            account_id=source_handoff.account_id,
            source_id=source_handoff.source_id,
            terminal_id=source_handoff.terminal_id,
            login=source_handoff.login,
            server=source_handoff.server,
            symbol_id=source_handoff.symbol_id,
            symbol=source_handoff.symbol,
            symbol_metadata=source_handoff.symbol_metadata,
            timeframe=request.timeframe,
            candles=tuple(
                NormalizedCandle(
                    open_time_ms=c["open_time_ms"],
                    open=c["open"],
                    high=c["high"],
                    low=c["low"],
                    close=c["close"],
                    tick_volume=c["tick_volume"],
                    real_volume=c["real_volume"],
                    spread=c["spread"],
                )
                for c in agg_bars
            ),
            bar_count=len(agg_bars),
            range_start_ms=agg_bars[0]["open_time_ms"],
            range_end_ms=agg_bars[-1]["open_time_ms"],
            coverage_segments=source_handoff.coverage_segments,
            is_complete_history=source_handoff.is_complete_history,
            safety_ceiling_reached=source_handoff.safety_ceiling_reached,
            is_empty=False,
            gap_report=source_handoff.gap_report,
            warnings=source_handoff.warnings,
            chart_config=source_handoff.chart_config,
            environment_state=source_handoff.environment_state,
            source_timeframe=import_tf,
            is_custom_timeframe=True,
        )
