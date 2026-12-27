"""
FX Freeplay V2 — RefreshCoordinator

Orchestrates active-chart database refresh operations:
1. Resolves active account, terminal, symbol, and timeframe from Environment DB + persisted state
2. Verifies database readiness and reconciles interrupted operations
3. Connects to MT5 and strictly verifies (login, server) identity
4. Probes MT5 pos=0 (forming) & pos=1 (latest closed) to detect up-to-date vs behind
5. Runs incremental overlap copy_rates_range() OR safe atomic full-history replacement
6. Coalesces verified coverage, syncs Environment DB, reads back verified candles, and returns typed handoff
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
import json
import os
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from data_manager import (
    CoverageGapReport,
    DataManager,
    DataManagerError,
    NormalizedCandle,
)
from db.account_db import DEFAULT_CHART_WINDOW_BARS, AccountDatabaseManager
from db.database_utils import DatabaseError
from db.environment_db import EnvironmentDatabaseManager
from db.ids import (
    IdentityValidationError,
    make_account_folder,
    make_account_id,
    make_import_id,
    make_source_id,
    normalize_fs_path,
    normalize_login,
    normalize_server,
    normalize_symbol_name,
    normalize_timeframe_id,
)
from import_coordinator import (
    _GLOBAL_CONCURRENCY_REGISTRY,
    CancellationToken,
    ChartDatasetHandoff,
    ImportProgressEvent,
    ProgressCallback,
    _ImportConcurrencyRegistry,
)
from mt5_data_handler import (
    DEFAULT_CHUNK_SIZE,
    DEFAULT_INITIAL_IMPORT_MAX_BARS,
    DEFAULT_MAX_CHUNKS,
    MAX_CHUNK_SIZE,
    AccountIdentity,
    LatestBarsProbe,
    MT5DataError,
    MT5DataHandler,
    SymbolMetadata,
)
from timeframes import InvalidTimeframeError, TimeframeService

DEFAULT_OVERLAP_BARS = 5
DEFAULT_MAX_INCREMENTAL_BARS = 50_000


class RefreshCoordinatorError(Exception):
    """Typed refresh workflow error carrying failing stage and recoverable classification."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        stage: str,
        refresh_id: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.stage = stage
        self.refresh_id = refresh_id
        self.details = dict(details or {})

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "stage": self.stage,
            "refresh_id": self.refresh_id,
            "details": dict(self.details),
        }


class RefreshCancelledError(RefreshCoordinatorError):
    """Raised cleanly when cooperative cancellation is triggered."""


@dataclass(frozen=True)
class RefreshRequest:
    """Validated specification for refreshing one stored (account, symbol, timeframe) chart."""

    symbol: str
    timeframe: str
    account_id: Optional[str] = None
    terminal_id: Optional[str] = None
    exe_path: Optional[str] = None
    login: Optional[int] = None
    server: Optional[str] = None
    refresh_id: Optional[str] = None
    chunk_size: int = DEFAULT_CHUNK_SIZE
    max_chunks: int = DEFAULT_MAX_CHUNKS
    max_replacement_bars: int = DEFAULT_INITIAL_IMPORT_MAX_BARS
    max_incremental_bars: int = DEFAULT_MAX_INCREMENTAL_BARS
    overlap_bars: int = DEFAULT_OVERLAP_BARS
    strict_validation: bool = False

    def __post_init__(self) -> None:
        try:
            clean_symbol = normalize_symbol_name(self.symbol)
        except IdentityValidationError as exc:
            raise RefreshCoordinatorError(
                "INVALID_SYMBOL",
                str(exc),
                stage="validating_request",
            ) from exc
        object.__setattr__(self, "symbol", clean_symbol)

        try:
            canonical_tf = normalize_timeframe_id(self.timeframe)
            TimeframeService.to_mt5_enum(canonical_tf)
        except (IdentityValidationError, InvalidTimeframeError) as exc:
            raise RefreshCoordinatorError(
                "INVALID_TIMEFRAME",
                str(exc),
                stage="validating_request",
            ) from exc
        object.__setattr__(self, "timeframe", canonical_tf)

        if self.login is not None:
            try:
                object.__setattr__(self, "login", normalize_login(self.login))
            except IdentityValidationError as exc:
                raise RefreshCoordinatorError(
                    "INVALID_ACCOUNT_OR_SYMBOL", str(exc), stage="validating_request"
                ) from exc

        if self.server is not None and str(self.server).strip():
            try:
                clean_srv = str(self.server).strip()
                normalize_server(clean_srv)
                object.__setattr__(self, "server", clean_srv)
            except IdentityValidationError as exc:
                raise RefreshCoordinatorError(
                    "INVALID_ACCOUNT_OR_SYMBOL", str(exc), stage="validating_request"
                ) from exc

        if isinstance(self.chunk_size, bool) or not (1 <= int(self.chunk_size) <= MAX_CHUNK_SIZE):
            raise RefreshCoordinatorError(
                "INVALID_CHUNK_SIZE",
                f"chunk_size must be between 1 and {MAX_CHUNK_SIZE}.",
                stage="validating_request",
            )
        if isinstance(self.max_chunks, bool) or int(self.max_chunks) < 1:
            raise RefreshCoordinatorError(
                "INVALID_MAX_CHUNKS",
                "max_chunks must be >= 1.",
                stage="validating_request",
            )
        if (
            isinstance(self.max_replacement_bars, bool)
            or int(self.max_replacement_bars) < 1
            or int(self.max_replacement_bars) > DEFAULT_INITIAL_IMPORT_MAX_BARS
        ):
            raise RefreshCoordinatorError(
                "INVALID_MAX_REPLACEMENT_BARS",
                f"max_replacement_bars must be between 1 and {DEFAULT_INITIAL_IMPORT_MAX_BARS}.",
                stage="validating_request",
            )
        if isinstance(self.max_incremental_bars, bool) or int(self.max_incremental_bars) < 1:
            raise RefreshCoordinatorError(
                "INVALID_MAX_INCREMENTAL_BARS",
                "max_incremental_bars must be >= 1.",
                stage="validating_request",
            )
        if isinstance(self.overlap_bars, bool) or int(self.overlap_bars) < 1:
            raise RefreshCoordinatorError(
                "INVALID_OVERLAP_BARS",
                "overlap_bars must be >= 1.",
                stage="validating_request",
            )

        rid = (
            str(self.refresh_id).strip()
            if self.refresh_id and str(self.refresh_id).strip()
            else make_import_id().replace("imp_", "ref_")
        )
        object.__setattr__(self, "refresh_id", rid)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class RefreshResult:
    """Structured outcome returned to Electron/React after refresh completes."""

    status: str  # "up_to_date" | "incremental" | "full_replacement"
    refresh_id: str
    updated: bool
    account_id: str
    symbol: str
    timeframe: str
    added_bars: int
    replaced_bars: int
    total_bars: int
    range_start_ms: Optional[int]
    range_end_ms: Optional[int]
    handoff: Optional[ChartDatasetHandoff]
    warnings: Tuple[str, ...]
    decision_reason: str

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["handoff"] = self.handoff.to_dict() if self.handoff else None
        payload["warnings"] = list(self.warnings)
        return payload


def _estimate_approx_tf_ms(canonical_tf: str) -> int:
    spec = TimeframeService.get_by_id(canonical_tf)
    if spec and spec.get("duration_ms"):
        return int(spec["duration_ms"])
    return {"D": 86_400_000, "W": 604_800_000, "M": 2_678_400_000}.get(canonical_tf, 86_400_000)


def _compute_mt5_closed_ceiling_ms(canonical_tf: str, probe: LatestBarsProbe) -> int:
    """
    Compute the closed-bar upper cutoff strictly from MT5 timestamps (never local PC clock).
    """
    if probe.forming_open_time_ms is not None:
        return int(probe.forming_open_time_ms)

    spec = TimeframeService.get_by_id(canonical_tf)
    assert probe.latest_closed_open_time_ms is not None
    latest_ms = int(probe.latest_closed_open_time_ms)
    if spec and spec.get("duration_ms"):
        return latest_ms + int(spec["duration_ms"])

    latest_dt = datetime.fromtimestamp(latest_ms / 1000.0, tz=timezone.utc)
    if canonical_tf == "D":
        next_dt = datetime(latest_dt.year, latest_dt.month, latest_dt.day, tzinfo=timezone.utc) + timedelta(days=1)
        return int(next_dt.timestamp() * 1000)
    if canonical_tf == "W":
        days_since_sun = (latest_dt.weekday() + 1) % 7
        wk = latest_dt.date() - timedelta(days=days_since_sun) + timedelta(days=7)
        return int(datetime(wk.year, wk.month, wk.day, tzinfo=timezone.utc).timestamp() * 1000)
    if canonical_tf == "M":
        total_m = latest_dt.year * 12 + (latest_dt.month - 1) + 1
        y, mz = divmod(total_m, 12)
        return int(datetime(y, mz + 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    return latest_ms + 1


class RefreshCoordinator:
    """Executes non-destructive refresh detection, incremental updates, and safe replacements."""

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

    def _resolve_target_context(
        self, request: RefreshRequest, refresh_id: str
    ) -> Dict[str, Any]:
        if not os.path.isfile(self.env_db.db_path):
            raise RefreshCoordinatorError(
                "MISSING_ENVIRONMENT_DB",
                "Environment registry database was not found. Import a chart before refreshing.",
                stage="resolving_context",
                refresh_id=refresh_id,
            )

        try:
            self.env_db.verify_ready()
            summary = self.env_db.get_environment_summary()
        except DatabaseError as exc:
            raise RefreshCoordinatorError(
                exc.code,
                exc.message,
                stage="resolving_context",
                refresh_id=refresh_id,
                details=exc.details,
            ) from exc

        state = summary.get("state") or {}
        account_id = request.account_id
        if not account_id and request.server and request.login:
            account_id = make_account_id(request.server, request.login)
        if not account_id:
            account_id = state.get("active_account_id")
        if not account_id:
            raise RefreshCoordinatorError(
                "ACTIVE_ACCOUNT_NOT_FOUND",
                "No active trading account is configured for chart refresh.",
                stage="resolving_context",
                refresh_id=refresh_id,
            )

        acct_row = self.env_db.get_account(account_id)
        if acct_row is None:
            raise RefreshCoordinatorError(
                "ACTIVE_ACCOUNT_NOT_FOUND",
                f"Trading account '{account_id}' was not found in Environment DB.",
                stage="resolving_context",
                refresh_id=refresh_id,
                details={"account_id": account_id},
            )

        terminal_id = (
            request.terminal_id
            or acct_row.get("last_terminal_id")
            or state.get("active_terminal_id")
        )
        exe_path = request.exe_path
        data_path: Optional[str] = None

        if not exe_path and terminal_id:
            term_row = self.env_db.get_terminal(str(terminal_id))
            if term_row:
                exe_path = term_row.get("exe_path")
                data_path = term_row.get("data_path")

        if not exe_path and acct_row.get("terminals"):
            first_term = acct_row["terminals"][0]
            terminal_id = first_term.get("terminal_id")
            exe_path = first_term.get("exe_path")
            data_path = first_term.get("data_path")

        if not exe_path or not str(exe_path).strip():
            raise RefreshCoordinatorError(
                "MT5_EXE_PATH_MISSING",
                "No MT5 terminal executable is linked to this account. Open Connect MT5 Wizard to re-link MT5.",
                stage="resolving_context",
                refresh_id=refresh_id,
                details={"account_id": account_id},
            )

        return {
            "account": acct_row,
            "account_id": str(acct_row["account_id"]),
            "source_id": str(acct_row["source_id"]),
            "account_folder": str(acct_row["account_folder"]),
            "login": int(acct_row["login"]),
            "server": str(acct_row["server"]),
            "terminal_id": str(terminal_id or ""),
            "exe_path": str(exe_path).strip(),
            "data_path": data_path,
            "state": state,
        }

    def run_refresh(
        self,
        request: RefreshRequest,
        *,
        progress_callback: Optional[ProgressCallback] = None,
        cancellation_token: Optional[CancellationToken] = None,
    ) -> RefreshResult:
        if not isinstance(request, RefreshRequest):
            raise RefreshCoordinatorError(
                "INVALID_REQUEST_TYPE",
                "request must be a validated RefreshRequest instance.",
                stage="validating_request",
            )

        refresh_id = str(request.refresh_id)
        ctx = self._resolve_target_context(request, refresh_id)
        account_id = ctx["account_id"]
        source_id = ctx["source_id"]
        account_folder = ctx["account_folder"]
        login = ctx["login"]
        server = ctx["server"]
        exe_path = ctx["exe_path"]
        terminal_id = ctx["terminal_id"]

        lock_key = (
            normalize_fs_path(self.env_db.data_root),
            account_id,
            request.symbol,
            request.timeframe,
        )
        if not self._concurrency_registry.try_acquire(lock_key):
            raise RefreshCoordinatorError(
                "DUPLICATE_REFRESH_IN_PROGRESS",
                f"Another import or refresh is already active for ({request.symbol}, {request.timeframe}).",
                stage="resolving_context",
                refresh_id=refresh_id,
                details={
                    "account_id": account_id,
                    "symbol": request.symbol,
                    "timeframe": request.timeframe,
                },
            )

        started_mono = time.monotonic()
        last_pct = 0
        handler: Optional[MT5DataHandler] = None
        warnings: List[str] = []

        def emit(stage: str, pct: int, message: str) -> None:
            nonlocal last_pct
            if pct < last_pct:
                pct = last_pct
            last_pct = pct
            elapsed_ms = max(0, int((time.monotonic() - started_mono) * 1000))
            if progress_callback is not None:
                progress_callback(
                    ImportProgressEvent(
                        import_id=refresh_id,
                        stage=stage,
                        percentage=pct,
                        message=message,
                        account_id=account_id,
                        symbol=request.symbol,
                        timeframe=request.timeframe,
                        elapsed_ms=elapsed_ms,
                    )
                )

        def check_cancelled(stage: str) -> None:
            if cancellation_token is not None and cancellation_token.is_cancelled():
                raise RefreshCancelledError(
                    "REFRESH_CANCELLED",
                    f"Refresh '{refresh_id}' cancelled during stage '{stage}'.",
                    stage=stage,
                    refresh_id=refresh_id,
                )

        try:
            emit("checking_databases", 10, "Verifying local SQLite databases and stored coverage...")
            check_cancelled("checking_databases")

            try:
                self.account_db.reconcile_account(account_id, account_folder)
                _, existing_ohlcv_path, _ = self.account_db.get_ohlcv_db_path(
                    account_folder, request.timeframe
                )
                ohlcv_exists = os.path.isfile(existing_ohlcv_path)
                readiness = self.account_db.check_account_readiness(
                    account_id=account_id,
                    account_folder=account_folder,
                    timeframe_id=request.timeframe if ohlcv_exists else None,
                    full_integrity=False,
                )
                if not readiness.get("ready"):
                    raise RefreshCoordinatorError(
                        "ACCOUNT_DATABASE_NOT_READY",
                        "Account database readiness verification failed.",
                        stage="checking_databases",
                        refresh_id=refresh_id,
                        details=readiness,
                    )

                stored_symbol = self.account_db.get_symbol_and_metadata(
                    account_id,
                    request.symbol,
                    account_folder=account_folder,
                    source_id=source_id,
                    raise_if_not_found=True,
                )
                assert stored_symbol is not None
                symbol_id = str(stored_symbol["symbol_id"])

                stored_bounds = self.account_db.get_ohlcv_series_bounds(
                    account_id, account_folder, symbol_id, request.timeframe
                )
                existing_coverage = DataManager.load_verified_coverage_readonly(
                    self.account_db,
                    account_id,
                    symbol_id=symbol_id,
                    timeframe=request.timeframe,
                    account_folder=account_folder,
                )
            except RefreshCoordinatorError:
                raise
            except DatabaseError as exc:
                raise RefreshCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="checking_databases",
                    refresh_id=refresh_id,
                    details=exc.details,
                ) from exc

            # Check whether stored coverage itself contains interior gaps prior to probing
            stored_meta = stored_symbol.get("metadata") or {}
            stored_schedule = (
                stored_meta.get("session_schedule")
                if isinstance(stored_meta, dict)
                else None
            )
            cov_plan = DataManager.plan_incremental_fetch(
                request.timeframe,
                existing_coverage,
                session_schedule=stored_schedule,
            )
            stored_has_interior_gaps = len(cov_plan.interior_gaps) > 0

            # ---------------------------------------------------------------
            # Connect to MT5 terminal & verify account identity
            # ---------------------------------------------------------------
            emit("connecting_mt5", 25, "Connecting to MetaTrader 5 and verifying account...")
            check_cancelled("connecting_mt5")

            handler = MT5DataHandler(
                AccountIdentity(login=login, server=server, exe_path=exe_path),
                exe_path=exe_path,
                mt5_module=self._mt5_module,
                mt5_factory=self._mt5_factory,
            )

            try:
                handler.connect()
                live_meta: SymbolMetadata = handler.get_symbol_metadata(request.symbol, auto_select=True)
                emit("probing_mt5", 35, f"Checking latest closed {request.symbol} ({request.timeframe}) bars on MT5...")
                check_cancelled("probing_mt5")
                probe = handler.probe_latest_bars(request.symbol, request.timeframe, auto_select=False)
            except RefreshCancelledError:
                raise
            except MT5DataError as exc:
                raise RefreshCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="probing_mt5",
                    refresh_id=refresh_id,
                    details=exc.details,
                ) from exc

            if probe.latest_closed_open_time_ms is None:
                raise RefreshCoordinatorError(
                    "MT5_HISTORY_UNAVAILABLE",
                    f"MT5 returned no closed candles for '{request.symbol}' ({request.timeframe}). Existing stored data was preserved.",
                    stage="probing_mt5",
                    refresh_id=refresh_id,
                )

            stored_latest_ms = stored_bounds.get("latest_ms")
            stored_count = int(stored_bounds.get("bar_count") or 0)
            approx_tf_ms = _estimate_approx_tf_ms(request.timeframe)

            # Detect any gap immediately before 'live_closed' rows (even if coverage was coalesced)
            live_gap_anchor_ms: Optional[int] = None
            if stored_count >= 2:
                try:
                    _, ohlcv_path, _ = self.account_db.get_ohlcv_db_path(account_folder, request.timeframe)
                    if os.path.isfile(ohlcv_path):
                        from db.database_utils import open_connection as _open_conn
                        _conn = _open_conn(ohlcv_path, readonly=True, create_missing=False)
                        try:
                            first_live = _conn.execute(
                                """
                                SELECT MIN(open_time_ms) AS ts
                                FROM ohlcv_candles
                                WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                  AND import_id = 'live_closed'
                                """,
                                (account_id, symbol_id, request.timeframe),
                            ).fetchone()
                            first_live_ms = int(first_live["ts"]) if first_live and first_live["ts"] is not None else None
                            if first_live_ms is not None:
                                prev_hist = _conn.execute(
                                    """
                                    SELECT MAX(open_time_ms) AS ts
                                    FROM ohlcv_candles
                                    WHERE account_id = ? AND symbol_id = ? AND timeframe_id = ?
                                      AND open_time_ms < ?
                                      AND import_id != 'live_closed'
                                    """,
                                    (account_id, symbol_id, request.timeframe, first_live_ms),
                                ).fetchone()
                                prev_hist_ms = int(prev_hist["ts"]) if prev_hist and prev_hist["ts"] is not None else None
                                if prev_hist_ms is not None and first_live_ms - prev_hist_ms > approx_tf_ms:
                                    live_gap_anchor_ms = prev_hist_ms
                        finally:
                            _conn.close()
                except Exception:
                    live_gap_anchor_ms = None

            # Fast path: Already up to date -> NO DB writes, NO Vela remount!
            if (
                stored_count > 0
                and stored_latest_ms is not None
                and not stored_has_interior_gaps
                and live_gap_anchor_ms is None
                and probe.latest_closed_open_time_ms <= stored_latest_ms
            ):
                emit("verifying_data", 100, f"{request.symbol} ({request.timeframe}) is already up to date.")
                return RefreshResult(
                    status="up_to_date",
                    refresh_id=refresh_id,
                    updated=False,
                    account_id=account_id,
                    symbol=request.symbol,
                    timeframe=request.timeframe,
                    added_bars=0,
                    replaced_bars=0,
                    total_bars=stored_count,
                    range_start_ms=stored_bounds.get("earliest_ms"),
                    range_end_ms=stored_latest_ms,
                    handoff=None,
                    warnings=tuple(warnings),
                    decision_reason="stored_head_matches_or_exceeds_mt5_closed",
                )

            effective_schedule = live_meta.session_schedule or stored_schedule
            mt5_closed_now_ms = _compute_mt5_closed_ceiling_ms(request.timeframe, probe)
            incremental_anchor_ms = live_gap_anchor_ms if live_gap_anchor_ms is not None else stored_latest_ms

            # Determine whether range probe is eligible or gap is clearly beyond incremental window
            range_candles_norm: Optional[Tuple[NormalizedCandle, ...]] = None

            if (
                stored_count > 0
                and incremental_anchor_ms is not None
                and not stored_has_interior_gaps
            ):
                delta_ms = max(0, probe.latest_closed_open_time_ms - incremental_anchor_ms)
                worst_case_bars = delta_ms // max(1, approx_tf_ms)
                # Allow 4x multiplier over max_incremental_bars so weekend/holiday closures still probe copy_rates_range
                if worst_case_bars <= request.max_incremental_bars * 4:
                    emit("fetching_updates", 45, "Retrieving recent candles from MT5 with overlap...")
                    check_cancelled("fetching_updates")
                    overlap_ms = max(1, request.overlap_bars) * approx_tf_ms
                    date_from_ms = max(1_000, incremental_anchor_ms - overlap_ms)
                    date_to_ms = max(date_from_ms, probe.latest_closed_open_time_ms)
                    try:
                        range_ret = handler.fetch_rates_range(
                            request.symbol,
                            request.timeframe,
                            date_from_ms,
                            date_to_ms,
                            auto_select=False,
                        )
                    except MT5DataError as exc:
                        raise RefreshCoordinatorError(
                            exc.code,
                            exc.message,
                            stage="fetching_updates",
                            refresh_id=refresh_id,
                            details=exc.details,
                        ) from exc

                    norm_range = self.data_manager.normalize_candles(
                        range_ret.candles,
                        request.timeframe,
                        now_ms=mt5_closed_now_ms,
                        strict=request.strict_validation,
                    )
                    if norm_range.rejected_count > 0:
                        if norm_range.valid_count == 0:
                            raise RefreshCoordinatorError(
                                "ALL_CANDLES_INVALID",
                                f"All {norm_range.rejected_count} retrieved candle(s) failed OHLCV validation.",
                                stage="validating_data",
                                refresh_id=refresh_id,
                                details={"rejected_count": norm_range.rejected_count},
                            )
                        warnings.append(
                            f"Rejected {norm_range.rejected_count} malformed candle(s) returned by MT5."
                        )
                    range_candles_norm = norm_range.candles

            decision = DataManager.classify_refresh_gap(
                request.timeframe,
                stored_latest_ms=incremental_anchor_ms if stored_count > 0 else None,
                mt5_latest_closed_ms=probe.latest_closed_open_time_ms,
                forming_open_time_ms=probe.forming_open_time_ms,
                range_candles=range_candles_norm,
                max_incremental_bars=request.max_incremental_bars,
                session_schedule=effective_schedule,
                stored_has_interior_gaps=stored_has_interior_gaps,
            )
            warnings.extend(decision.warnings)

            # ---------------------------------------------------------------
            # Branch 1: Safe Incremental Update
            # ---------------------------------------------------------------
            if decision.status == "incremental" and range_candles_norm is not None and incremental_anchor_ms is not None:
                stage_candidates = [
                    c for c in range_candles_norm if c.open_time_ms >= incremental_anchor_ms
                ]
                if not stage_candidates:
                    emit("verifying_data", 100, f"{request.symbol} ({request.timeframe}) is up to date.")
                    return RefreshResult(
                        status="up_to_date",
                        refresh_id=refresh_id,
                        updated=False,
                        account_id=account_id,
                        symbol=request.symbol,
                        timeframe=request.timeframe,
                        added_bars=0,
                        replaced_bars=0,
                        total_bars=stored_count,
                        range_start_ms=stored_bounds.get("earliest_ms"),
                        range_end_ms=stored_latest_ms,
                        handoff=None,
                        warnings=tuple(warnings),
                        decision_reason="no_new_closed_candles_to_stage",
                    )

                emit("saving_data", 70, f"Staging & verifying {decision.new_bars_count} new candle(s)...")
                check_cancelled("saving_data")

                stage_rows = [
                    {
                        **c.to_dict(),
                        "tick_volume": 0 if c.tick_volume is None else c.tick_volume,
                        "real_volume": 0 if c.real_volume is None else c.real_volume,
                        "spread": 0 if c.spread is None else c.spread,
                    }
                    for c in stage_candidates
                ]

                self.account_db.begin_import_operation(
                    account_folder,
                    source_id,
                    "refresh_incremental",
                    symbol_id=symbol_id,
                    symbol_name=request.symbol,
                    timeframe_id=request.timeframe,
                    import_id=refresh_id,
                )
                promoted_committed = False
                try:
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "staging")
                    self.account_db.stage_ohlcv_candles(
                        account_id, account_folder, request.timeframe, refresh_id, symbol_id, stage_rows
                    )
                    check_cancelled("saving_data")
                    promo = self.account_db.promote_staged_ohlcv(
                        account_id,
                        account_folder,
                        request.timeframe,
                        refresh_id,
                        symbol_id,
                        is_complete_history=bool(cov_plan.is_complete_history),
                    )
                    promoted_committed = True
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "promoted")

                    self.account_db.coalesce_verified_coverage(
                        account_id,
                        account_folder,
                        symbol_id,
                        request.timeframe,
                        is_complete_history=bool(cov_plan.is_complete_history),
                        import_id=refresh_id,
                    )
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "coverage_updated")
                    self.account_db.complete_import_operation(
                        account_folder,
                        refresh_id,
                        bars_imported=int(promo["inserted_count"]),
                        range_start_ms=int(promo["range_start_ms"]),
                        range_end_ms=int(promo["range_end_ms"]),
                        is_complete_history=bool(cov_plan.is_complete_history),
                    )
                except RefreshCancelledError as exc:
                    if not promoted_committed:
                        self.account_db.cleanup_unpromoted_staging(account_folder, request.timeframe, refresh_id)
                        self.account_db.fail_import_operation(
                            account_folder, refresh_id, error_code=exc.code, error_message=exc.message, status="cancelled"
                        )
                    raise
                except DatabaseError as exc:
                    if not promoted_committed:
                        try:
                            self.account_db.cleanup_unpromoted_staging(account_folder, request.timeframe, refresh_id)
                        except DatabaseError:
                            pass
                        self.account_db.fail_import_operation(
                            account_folder, refresh_id, error_code=exc.code, error_message=exc.message, status="failed"
                        )
                    raise RefreshCoordinatorError(
                        exc.code, exc.message, stage="saving_data", refresh_id=refresh_id, details=exc.details
                    ) from exc

                added_bars = int(promo["inserted_count"])
                replaced_bars = 0
                result_status = "incremental"

            # ---------------------------------------------------------------
            # Branch 2: Considerable-Gap Safe Full-History Replacement
            # ---------------------------------------------------------------
            else:
                if stored_count > request.max_replacement_bars:
                    raise RefreshCoordinatorError(
                        "REPLACEMENT_WOULD_TRUNCATE_HISTORY",
                        (
                            f"Considerable gap detected ({decision.reason}), but replacing the existing "
                            f"{stored_count:,}-bar dataset with a bounded {request.max_replacement_bars:,}-bar "
                            f"window would truncate older verified history. Existing data was preserved."
                        ),
                        stage="fetching_updates",
                        refresh_id=refresh_id,
                        details={
                            "stored_bar_count": stored_count,
                            "max_replacement_bars": request.max_replacement_bars,
                            "decision_reason": decision.reason,
                        },
                    )

                emit(
                    "fetching_updates",
                    50,
                    f"Considerable gap detected ({decision.reason}); retrieving latest available MT5 history window...",
                )
                check_cancelled("fetching_updates")

                try:
                    full_ret = handler.fetch_historical_candles(
                        request.symbol,
                        request.timeframe,
                        chunk_size=request.chunk_size,
                        max_chunks=request.max_chunks,
                        max_bars=request.max_replacement_bars,
                        start_pos=1,
                        oldest_open_time_ms=None,
                        auto_select=False,
                    )
                except MT5DataError as exc:
                    raise RefreshCoordinatorError(
                        exc.code,
                        exc.message,
                        stage="fetching_updates",
                        refresh_id=refresh_id,
                        details=exc.details,
                    ) from exc

                check_cancelled("validating_data")
                emit("validating_data", 65, "Validating retrieved historical window before database swap...")

                try:
                    norm_full = self.data_manager.normalize_candles(
                        full_ret.candles,
                        request.timeframe,
                        now_ms=mt5_closed_now_ms,
                        strict=request.strict_validation,
                    )
                except (DataManagerError, InvalidTimeframeError) as exc:
                    raise RefreshCoordinatorError(
                        getattr(exc, "code", "CANDLE_VALIDATION_FAILED"),
                        str(exc),
                        stage="validating_data",
                        refresh_id=refresh_id,
                    ) from exc

                if norm_full.rejected_count > 0:
                    if norm_full.valid_count == 0:
                        raise RefreshCoordinatorError(
                            "ALL_CANDLES_INVALID",
                            f"All {norm_full.rejected_count} replacement candle(s) failed OHLCV validation. Existing data was preserved.",
                            stage="validating_data",
                            refresh_id=refresh_id,
                            details={"rejected_count": norm_full.rejected_count},
                        )
                    warnings.append(
                        f"Excluded {norm_full.rejected_count} invalid candle(s) during replacement."
                    )

                if not norm_full.candles:
                    raise RefreshCoordinatorError(
                        "MT5_REPLACEMENT_EMPTY",
                        f"MT5 returned 0 valid closed bars for '{request.symbol}' ({request.timeframe}); existing stored history was preserved.",
                        stage="validating_data",
                        refresh_id=refresh_id,
                    )

                effective_complete = bool(
                    full_ret.is_complete_history
                    and not full_ret.safety_ceiling_reached
                    and norm_full.rejected_count == 0
                )
                if full_ret.safety_ceiling_reached and full_ret.incomplete_reason:
                    warnings.append(full_ret.incomplete_reason)

                gap_report: CoverageGapReport = DataManager.analyze_coverage_gaps(
                    norm_full.candles,
                    request.timeframe,
                    session_schedule=effective_schedule,
                    is_complete_history=effective_complete,
                )
                if gap_report.unexplained_gap_count > 0:
                    warnings.append(
                        f"Replacement history contains {gap_report.unexplained_gap_count} unexplained in-session gap(s)."
                    )

                emit("saving_data", 78, f"Staging {len(norm_full.candles)} replacement candles cleanly before atomic swap...")
                check_cancelled("saving_data")

                stage_rows = [
                    {
                        **c.to_dict(),
                        "tick_volume": 0 if c.tick_volume is None else c.tick_volume,
                        "real_volume": 0 if c.real_volume is None else c.real_volume,
                        "spread": 0 if c.spread is None else c.spread,
                    }
                    for c in norm_full.candles
                ]

                self.account_db.begin_import_operation(
                    account_folder,
                    source_id,
                    "refresh_full_replacement",
                    symbol_id=symbol_id,
                    symbol_name=request.symbol,
                    timeframe_id=request.timeframe,
                    import_id=refresh_id,
                )
                swapped_committed = False
                try:
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "staging")
                    self.account_db.stage_ohlcv_candles(
                        account_id, account_folder, request.timeframe, refresh_id, symbol_id, stage_rows
                    )
                    check_cancelled("saving_data")

                    rep_res = self.account_db.replace_ohlcv_from_staging(
                        account_id,
                        account_folder,
                        request.timeframe,
                        refresh_id,
                        symbol_id,
                        is_complete_history=effective_complete,
                    )
                    swapped_committed = True
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "promoted")

                    self.account_db.coalesce_verified_coverage(
                        account_id,
                        account_folder,
                        symbol_id,
                        request.timeframe,
                        is_complete_history=effective_complete,
                        import_id=refresh_id,
                    )
                    self.account_db.update_import_checkpoint(account_folder, refresh_id, "coverage_updated")
                    self.account_db.complete_import_operation(
                        account_folder,
                        refresh_id,
                        bars_imported=int(rep_res["staged_count"]),
                        range_start_ms=int(rep_res["range_start_ms"]),
                        range_end_ms=int(rep_res["range_end_ms"]),
                        is_complete_history=effective_complete,
                    )
                except RefreshCancelledError as exc:
                    if not swapped_committed:
                        self.account_db.cleanup_unpromoted_staging(account_folder, request.timeframe, refresh_id)
                        self.account_db.fail_import_operation(
                            account_folder, refresh_id, error_code=exc.code, error_message=exc.message, status="cancelled"
                        )
                    raise
                except DatabaseError as exc:
                    if not swapped_committed:
                        try:
                            self.account_db.cleanup_unpromoted_staging(account_folder, request.timeframe, refresh_id)
                        except DatabaseError:
                            pass
                        self.account_db.fail_import_operation(
                            account_folder, refresh_id, error_code=exc.code, error_message=exc.message, status="failed"
                        )
                    raise RefreshCoordinatorError(
                        exc.code, exc.message, stage="saving_data", refresh_id=refresh_id, details=exc.details
                    ) from exc

                added_bars = int(rep_res["inserted_count"])
                replaced_bars = int(rep_res["replaced_previous_count"])
                result_status = "full_replacement"

            # ---------------------------------------------------------------
            # Sync Environment DB + Authoritative Read-Back Verification
            # ---------------------------------------------------------------
            emit("verifying_data", 92, "Synchronizing registry and reading back verified chart dataset...")
            check_cancelled("verifying_data")

            try:
                sync_res = self.env_db.sync_account_from_authoritative(account_id, self.account_db)
                if not sync_res.get("ok"):
                    raise RefreshCoordinatorError(
                        "ENVIRONMENT_SYNC_FAILED",
                        "Failed synchronizing Environment DB registry after refresh.",
                        stage="verifying_data",
                        refresh_id=refresh_id,
                        details=sync_res,
                    )

                read_back = self.account_db.read_verified_ohlcv(
                    account_id,
                    request.symbol,
                    request.timeframe,
                    account_folder=account_folder,
                    source_id=source_id,
                    full_integrity=False,
                    max_bars=DEFAULT_CHART_WINDOW_BARS,
                )
            except RefreshCoordinatorError:
                raise
            except DatabaseError as exc:
                raise RefreshCoordinatorError(
                    exc.code, exc.message, stage="verifying_data", refresh_id=refresh_id, details=exc.details
                ) from exc

            handoff_candles = tuple(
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
                for c in read_back["candles"]
            )
            env_summary = self.env_db.get_environment_summary()
            handoff = ChartDatasetHandoff(
                status="ready",
                import_id=refresh_id,
                account_id=account_id,
                source_id=source_id,
                terminal_id=terminal_id,
                login=login,
                server=server,
                symbol_id=symbol_id,
                symbol=request.symbol,
                symbol_metadata=stored_symbol.get("metadata"),
                timeframe=request.timeframe,
                candles=handoff_candles,
                bar_count=int(read_back["bar_count"]),
                range_start_ms=read_back["range_start_ms"],
                range_end_ms=read_back["range_end_ms"],
                coverage_segments=tuple(read_back["coverage_segments"]),
                is_complete_history=bool(read_back["is_complete_history"]),
                safety_ceiling_reached=False,
                is_empty=bool(read_back["is_empty"]),
                gap_report=None,
                warnings=tuple(warnings),
                chart_config={},
                environment_state=env_summary.get("state") or {},
            )

            emit("verifying_data", 100, "Verified refresh dataset ready.")
            return RefreshResult(
                status=result_status,
                refresh_id=refresh_id,
                updated=True,
                account_id=account_id,
                symbol=request.symbol,
                timeframe=request.timeframe,
                added_bars=added_bars,
                replaced_bars=replaced_bars,
                total_bars=int(read_back.get("total_bar_count", read_back["bar_count"])),
                range_start_ms=read_back["range_start_ms"],
                range_end_ms=read_back["range_end_ms"],
                handoff=handoff,
                warnings=tuple(warnings),
                decision_reason=decision.reason,
            )
        finally:
            if handler is not None:
                handler.shutdown()
            self._concurrency_registry.release(lock_key)
