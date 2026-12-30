"""
FX Freeplay V2 — ImportCoordinator (Phase 2B)

Coordinates the end-to-end MT5 historical import workflow across:
- Phase 1 managers (`EnvironmentDatabaseManager`, `AccountDatabaseManager`)
- Phase 2A modules (`MT5DataHandler`, `DataManager`, `TimeframeService`)

Sequential stages:
1. checking_account
2. checking_databases
3. discovering_symbols
4. requesting_history
5. validating_data
6. saving_data
7. verifying_data

Scope (Phase 2B):
- Does NOT implement NDJSON streaming or Electron IPC (Step 2C)
- Does NOT implement import UI, chart rendering, live updates, or replay (Steps 2D+)
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from data_manager import (
    CoverageGapReport,
    DataManager,
    DataManagerError,
    NormalizedCandle,
)
from db.account_db import DEFAULT_CHART_WINDOW_BARS, AccountDatabaseManager
from db.database_utils import DatabaseError, MissingDatabaseError
from db.environment_db import EnvironmentDatabaseManager
from db.ids import (
    DEFAULT_LAYOUT_ID,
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
from mt5_data_handler import (
    DEFAULT_CHUNK_SIZE,
    DEFAULT_INITIAL_IMPORT_MAX_BARS,
    DEFAULT_MAX_CHUNKS,
    MAX_CHUNK_SIZE,
    AccountIdentity,
    MT5DataError,
    MT5DataHandler,
    SymbolMetadata,
)
from timeframes import InvalidTimeframeError, TimeframeService


IMPORT_STAGES: Tuple[str, ...] = (
    "checking_account",
    "checking_databases",
    "discovering_symbols",
    "requesting_history",
    "validating_data",
    "saving_data",
    "verifying_data",
)


class ImportCoordinatorError(Exception):
    """Base typed exception carrying the exact failing stage and actionable code."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        stage: str,
        import_id: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.stage = stage
        self.import_id = import_id
        self.details = dict(details or {})

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "stage": self.stage,
            "import_id": self.import_id,
            "details": dict(self.details),
        }


class InvalidImportRequestError(ImportCoordinatorError):
    """Raised before accessing MT5 or databases when an import request is invalid."""


class ConcurrentImportError(ImportCoordinatorError):
    """Raised when a duplicate import for the same (account, symbol, timeframe) is active."""


class ImportCancelledError(ImportCoordinatorError):
    """Raised cleanly when a cancellation boundary is triggered."""


class CancellationToken:
    """Thread-safe cooperative cancellation token compatible with Step 2C."""

    def __init__(self) -> None:
        self._event = threading.Event()

    def cancel(self) -> None:
        self._event.set()

    def is_cancelled(self) -> bool:
        return self._event.is_set()


@dataclass(frozen=True)
class ImportProgressEvent:
    """Structured IPC-ready progress payload."""

    import_id: str
    stage: str
    percentage: int
    message: str
    account_id: Optional[str] = None
    symbol: Optional[str] = None
    timeframe: Optional[str] = None
    elapsed_ms: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


ProgressCallback = Callable[[ImportProgressEvent], None]


@dataclass(frozen=True)
class ImportRequest:
    """Validated specification for a single account/symbol/timeframe import."""

    exe_path: str
    login: int
    server: str
    symbol: str
    timeframe: str
    terminal_id: Optional[str] = None
    data_path: Optional[str] = None
    terminal_name: Optional[str] = None
    is_portable: bool = False
    max_chunks: int = DEFAULT_MAX_CHUNKS
    chunk_size: int = DEFAULT_CHUNK_SIZE
    max_bars: Optional[int] = DEFAULT_INITIAL_IMPORT_MAX_BARS
    import_id: Optional[str] = None
    layout_id: str = DEFAULT_LAYOUT_ID
    slot_index: int = 0
    chart_style: str = "candles"
    active_mode: str = "chart"
    chart_sync: Optional[Dict[str, Any]] = None
    chart_settings: Optional[Dict[str, Any]] = None
    now_ms: Optional[int] = None
    strict_validation: bool = False
    create_ohlcv_if_missing: bool = False
    allow_empty_history: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.exe_path, str) or not self.exe_path.strip():
            raise InvalidImportRequestError(
                "INVALID_EXE_PATH",
                "Selected terminal executable path is required.",
                stage="validating_request",
            )
        object.__setattr__(self, "exe_path", self.exe_path.strip())

        try:
            clean_login = normalize_login(self.login)
            clean_server = (self.server or "").strip() if isinstance(self.server, str) else ""
            normalize_server(clean_server)
            clean_symbol = normalize_symbol_name(self.symbol)
        except IdentityValidationError as exc:
            raise InvalidImportRequestError(
                "INVALID_ACCOUNT_OR_SYMBOL",
                str(exc),
                stage="validating_request",
            ) from exc

        object.__setattr__(self, "login", clean_login)
        object.__setattr__(self, "server", clean_server)
        object.__setattr__(self, "symbol", clean_symbol)

        try:
            canonical_tf = normalize_timeframe_id(self.timeframe)
            TimeframeService.to_mt5_enum(canonical_tf)
        except (IdentityValidationError, InvalidTimeframeError) as exc:
            raise InvalidImportRequestError(
                "INVALID_TIMEFRAME",
                str(exc),
                stage="validating_request",
            ) from exc
        object.__setattr__(self, "timeframe", canonical_tf)

        if isinstance(self.chunk_size, bool) or not (1 <= int(self.chunk_size) <= MAX_CHUNK_SIZE):
            raise InvalidImportRequestError(
                "INVALID_CHUNK_SIZE",
                f"chunk_size must be between 1 and {MAX_CHUNK_SIZE}.",
                stage="validating_request",
            )
        if isinstance(self.max_chunks, bool) or int(self.max_chunks) < 1:
            raise InvalidImportRequestError(
                "INVALID_MAX_CHUNKS",
                "max_chunks safety ceiling must be >= 1.",
                stage="validating_request",
            )
        if self.max_bars is not None and (isinstance(self.max_bars, bool) or int(self.max_bars) < 1):
            raise InvalidImportRequestError(
                "INVALID_MAX_BARS",
                "max_bars must be >= 1 when specified.",
                stage="validating_request",
            )
        if isinstance(self.slot_index, bool) or int(self.slot_index) < 0:
            raise InvalidImportRequestError(
                "INVALID_SLOT_INDEX",
                "slot_index must be >= 0.",
                stage="validating_request",
            )
        if self.active_mode not in ("chart", "replay"):
            raise InvalidImportRequestError(
                "INVALID_ACTIVE_MODE",
                f"Unsupported active_mode: {self.active_mode!r}",
                stage="validating_request",
            )

        imp_id = self.import_id.strip() if isinstance(self.import_id, str) and self.import_id.strip() else make_import_id()
        object.__setattr__(self, "import_id", imp_id)


@dataclass(frozen=True)
class ChartDatasetHandoff:
    """Verified Phase 2B dataset handoff ready for later Phase 3 consumption."""

    status: str  # "ready"
    import_id: str
    account_id: str
    source_id: str
    terminal_id: str
    login: int
    server: str
    symbol_id: str
    symbol: str
    symbol_metadata: Optional[Dict[str, Any]]
    timeframe: str
    candles: Tuple[NormalizedCandle, ...]
    bar_count: int
    range_start_ms: Optional[int]
    range_end_ms: Optional[int]
    coverage_segments: Tuple[Dict[str, Any], ...]
    is_complete_history: bool
    safety_ceiling_reached: bool
    is_empty: bool
    gap_report: Optional[CoverageGapReport]
    warnings: Tuple[str, ...]
    chart_config: Dict[str, Any]
    environment_state: Dict[str, Any]
    source_timeframe: Optional[str] = None
    is_custom_timeframe: bool = False

    def to_vela_ohlcv(self) -> List[Dict[str, Any]]:
        return DataManager.to_vela_ohlcv(self.candles)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "import_id": self.import_id,
            "account_id": self.account_id,
            "source_id": self.source_id,
            "terminal_id": self.terminal_id,
            "login": self.login,
            "server": self.server,
            "symbol_id": self.symbol_id,
            "symbol": self.symbol,
            "symbol_metadata": self.symbol_metadata,
            "timeframe": self.timeframe,
            "candles": [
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
                for c in self.candles
            ],
            "bar_count": self.bar_count,
            "range_start_ms": self.range_start_ms,
            "range_end_ms": self.range_end_ms,
            "coverage_segments": list(self.coverage_segments),
            "is_complete_history": self.is_complete_history,
            "safety_ceiling_reached": self.safety_ceiling_reached,
            "is_empty": self.is_empty,
            "gap_report": self.gap_report.to_dict() if self.gap_report is not None else None,
            "warnings": list(self.warnings),
            "chart_config": self.chart_config,
            "environment_state": self.environment_state,
            "source_timeframe": self.source_timeframe,
            "is_custom_timeframe": self.is_custom_timeframe,
        }


class _ImportConcurrencyRegistry:
    """Process-scoped non-blocking lock registry keyed by (data_root, account, symbol, timeframe)."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._active_keys: Set[Tuple[str, str, str, str]] = set()

    def try_acquire(self, key: Tuple[str, str, str, str]) -> bool:
        with self._guard:
            if key in self._active_keys:
                return False
            self._active_keys.add(key)
            return True

    def release(self, key: Tuple[str, str, str, str]) -> None:
        with self._guard:
            self._active_keys.discard(key)


_GLOBAL_CONCURRENCY_REGISTRY = _ImportConcurrencyRegistry()


def _extract_attr(obj: Any, name: str) -> Any:
    if obj is None:
        return None
    if isinstance(obj, dict):
        return obj.get(name)
    return getattr(obj, name, None)


def _map_mt5_trade_mode(raw_mode: Any) -> Optional[str]:
    if raw_mode is None:
        return None
    if isinstance(raw_mode, str) and raw_mode in ("Real", "Demo", "Contest"):
        return raw_mode
    try:
        num = int(raw_mode)
    except (TypeError, ValueError):
        return None
    # MT5 ENUM_ACCOUNT_TRADE_MODE: 0=DEMO, 1=CONTEST, 2=REAL
    return {0: "Demo", 1: "Contest", 2: "Real"}.get(num)


class ImportCoordinator:
    """
    Executes staged, verified MT5 historical imports without leaking staging data,
    corrupting existing verified coverage, or allowing concurrent duplicate imports.
    """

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

    def run_import(
        self,
        request: ImportRequest,
        *,
        progress_callback: Optional[ProgressCallback] = None,
        cancellation_token: Optional[CancellationToken] = None,
    ) -> ChartDatasetHandoff:
        if not isinstance(request, ImportRequest):
            raise InvalidImportRequestError(
                "INVALID_REQUEST_TYPE",
                "request must be a validated ImportRequest instance.",
                stage="validating_request",
            )

        import_id = str(request.import_id)
        account_id = make_account_id(request.server, request.login)
        source_id = make_source_id(account_id, "mt5")
        account_folder = make_account_folder(request.server, request.login)
        lock_key = (
            normalize_fs_path(self.env_db.data_root),
            account_id,
            request.symbol,
            request.timeframe,
        )

        if not self._concurrency_registry.try_acquire(lock_key):
            raise ConcurrentImportError(
                "DUPLICATE_IMPORT_IN_PROGRESS",
                f"An import is already running for ({request.login}@{request.server}, {request.symbol}, {request.timeframe}).",
                stage="checking_account",
                import_id=import_id,
                details={
                    "account_id": account_id,
                    "symbol": request.symbol,
                    "timeframe": request.timeframe,
                },
            )

        started_monotonic = time.monotonic()
        last_pct = 0
        handler: Optional[MT5DataHandler] = None
        warnings: List[str] = []

        def emit(stage: str, pct: int, message: str) -> None:
            nonlocal last_pct
            if pct < last_pct:
                pct = last_pct
            last_pct = pct
            elapsed_ms = max(0, int((time.monotonic() - started_monotonic) * 1000))
            if progress_callback is not None:
                progress_callback(
                    ImportProgressEvent(
                        import_id=import_id,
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
                raise ImportCancelledError(
                    "IMPORT_CANCELLED",
                    f"Import '{import_id}' was cancelled during stage '{stage}'.",
                    stage=stage,
                    import_id=import_id,
                )

        try:
            # ---------------------------------------------------------------
            # Stage 1: Checking account information
            # ---------------------------------------------------------------
            emit("checking_account", 5, "Connecting to MT5 terminal and verifying account identity...")
            check_cancelled("checking_account")

            expected_identity = AccountIdentity(
                login=request.login,
                server=request.server,
                exe_path=request.exe_path,
            )
            handler = MT5DataHandler(
                expected_identity,
                exe_path=request.exe_path,
                mt5_module=self._mt5_module,
                mt5_factory=self._mt5_factory,
            )

            try:
                verified_identity = handler.connect()
            except MT5DataError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="checking_account",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            mt5_mod = handler._get_mt5()
            raw_term_info = mt5_mod.terminal_info()
            raw_acct_info = mt5_mod.account_info()
            mt5_data_path = request.data_path or _extract_attr(raw_term_info, "data_path")
            company = _extract_attr(raw_acct_info, "company")
            account_name = _extract_attr(raw_acct_info, "name")
            currency = _extract_attr(raw_acct_info, "currency")
            leverage = _extract_attr(raw_acct_info, "leverage")
            trade_mode = _map_mt5_trade_mode(_extract_attr(raw_acct_info, "trade_mode"))

            emit("checking_account", 10, "Resolving environment terminal and account registry...")
            try:
                if os.path.isfile(self.env_db.db_path):
                    self.env_db.verify_ready()
                else:
                    self.env_db.initialize()

                consistency = self.env_db.validate_active_consistency()
                if not consistency.get("consistent"):
                    raise ImportCoordinatorError(
                        "ACTIVE_ACCOUNT_INCONSISTENCY",
                        "Environment active workspace state is inconsistent.",
                        stage="checking_account",
                        import_id=import_id,
                        details={"issues": consistency.get("issues", [])},
                    )

                term_row = self.env_db.register_terminal(
                    request.exe_path,
                    data_path=mt5_data_path,
                    name=request.terminal_name,
                    is_portable=request.is_portable,
                )
                if request.terminal_id and term_row["terminal_id"] != request.terminal_id:
                    raise ImportCoordinatorError(
                        "TERMINAL_IDENTITY_CONFLICT",
                        f"Requested terminal_id '{request.terminal_id}' does not match registered terminal '{term_row['terminal_id']}'.",
                        stage="checking_account",
                        import_id=import_id,
                        details={
                            "requested_terminal_id": request.terminal_id,
                            "resolved_terminal_id": term_row["terminal_id"],
                        },
                    )
                terminal_id = str(term_row["terminal_id"])

                self.env_db.register_account(
                    request.server,
                    request.login,
                    company=company,
                    account_name=account_name,
                    currency=currency,
                    leverage=int(leverage) if leverage is not None else None,
                    trade_mode=trade_mode,
                    terminal_id=terminal_id,
                )
            except ImportCoordinatorError:
                raise
            except DatabaseError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="checking_account",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            emit("checking_account", 15, "Terminal and account identity verified.")

            # ---------------------------------------------------------------
            # Stage 2: Checking databases
            # ---------------------------------------------------------------
            emit("checking_databases", 20, "Checking and reconciling account databases...")
            check_cancelled("checking_databases")

            try:
                self.account_db.initialize_account_databases(
                    request.server,
                    request.login,
                    company=company,
                    account_name=account_name,
                    currency=currency,
                    leverage=int(leverage) if leverage is not None else None,
                    trade_mode=trade_mode,
                    terminal_id=terminal_id,
                    exe_path=request.exe_path,
                    data_path=mt5_data_path,
                )

                _, existing_ohlcv_path, _ = self.account_db.get_ohlcv_db_path(
                    account_folder, request.timeframe
                )
                ohlcv_exists = os.path.isfile(existing_ohlcv_path)
                if ohlcv_exists or request.create_ohlcv_if_missing:
                    self.account_db.ensure_ohlcv_db(
                        account_id,
                        account_folder,
                        request.timeframe,
                        verify_full=bool(request.create_ohlcv_if_missing),
                    )
                    if request.create_ohlcv_if_missing and not ohlcv_exists:
                        reg_sync = self.env_db.sync_account_from_authoritative(
                            account_id, self.account_db
                        )
                        if not reg_sync.get("ok"):
                            raise ImportCoordinatorError(
                                "ENVIRONMENT_SYNC_FAILED",
                                f"Failed to register OHLCV database for ({request.symbol}, {request.timeframe}).",
                                stage="checking_databases",
                                import_id=import_id,
                                details=reg_sync,
                            )
                    ohlcv_exists = True

                self.account_db.reconcile_account(account_id, account_folder)
                readiness = self.account_db.check_account_readiness(
                    account_id=account_id,
                    account_folder=account_folder,
                    timeframe_id=request.timeframe if ohlcv_exists else None,
                    full_integrity=True,
                )
                if not readiness["ready"]:
                    raise ImportCoordinatorError(
                        "ACCOUNT_DATABASE_NOT_READY",
                        "Account database readiness checks failed.",
                        stage="checking_databases",
                        import_id=import_id,
                        details=readiness,
                    )
            except ImportCoordinatorError:
                raise
            except DatabaseError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="checking_databases",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            emit("checking_databases", 30, "Account databases verified and reconciled.")

            # ---------------------------------------------------------------
            # Stage 3: Discovering symbols
            # ---------------------------------------------------------------
            emit("discovering_symbols", 35, "Discovering broker symbols and extracting metadata...")
            check_cancelled("discovering_symbols")

            try:
                discovered_symbols = handler.discover_symbols()
                if not any(s.name == request.symbol for s in discovered_symbols):
                    raise ImportCoordinatorError(
                        "SYMBOL_NOT_FOUND",
                        f"Exact broker symbol '{request.symbol}' does not exist on connected account.",
                        stage="discovering_symbols",
                        import_id=import_id,
                        details={"symbol": request.symbol},
                    )
                symbol_meta: SymbolMetadata = handler.get_symbol_metadata(
                    request.symbol, auto_select=True
                )
            except ImportCoordinatorError:
                raise
            except MT5DataError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="discovering_symbols",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            try:
                self.account_db.upsert_symbols_and_metadata(
                    account_id,
                    account_folder,
                    source_id,
                    discovered_symbols,
                    metadata_by_symbol={request.symbol: symbol_meta},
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
            except DatabaseError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="discovering_symbols",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            emit("discovering_symbols", 45, f"Symbol '{request.symbol}' metadata persisted.")

            # ---------------------------------------------------------------
            # Stage 4: Requesting historical data
            # ---------------------------------------------------------------
            emit("requesting_history", 50, "Checking verified coverage and requesting MT5 history...")
            check_cancelled("requesting_history")

            effective_now_ms = (
                int(request.now_ms) if request.now_ms is not None else int(time.time() * 1000)
            )
            try:
                existing_coverage = DataManager.load_verified_coverage_readonly(
                    self.account_db,
                    account_id,
                    symbol_id=symbol_id,
                    timeframe=request.timeframe,
                    account_folder=account_folder,
                )
                fetch_plan = DataManager.plan_incremental_fetch(
                    request.timeframe,
                    existing_coverage,
                    now_ms=effective_now_ms,
                )
            except (DatabaseError, DataManagerError) as exc:
                raise ImportCoordinatorError(
                    getattr(exc, "code", "COVERAGE_PLAN_ERROR"),
                    str(exc),
                    stage="requesting_history",
                    import_id=import_id,
                ) from exc

            safe_incremental = (
                fetch_plan.has_existing_coverage
                and not fetch_plan.needs_older_history
                and not fetch_plan.interior_gaps
                and fetch_plan.covered_latest_ms is not None
            )

            def on_fetch_progress(chunk_idx: int, total_bars: int) -> None:
                pct = min(64, 50 + min(14, chunk_idx))
                emit(
                    "requesting_history",
                    pct,
                    f"Retrieving {request.symbol} ({request.timeframe}) history (chunk {chunk_idx}, {total_bars:,} bars)...",
                )

            def on_fetch_cancel_check() -> None:
                check_cancelled("requesting_history")

            retrieved_result = None
            fetch_mode: str
            try:
                handler.verify_account_identity()
                if safe_incremental and fetch_plan.mode == "up_to_date":
                    fetch_mode = "up_to_date"
                elif safe_incremental and fetch_plan.mode == "incremental_forward":
                    fetch_mode = "incremental_forward"
                    retrieved_result = handler.fetch_historical_candles(
                        request.symbol,
                        request.timeframe,
                        chunk_size=request.chunk_size,
                        max_chunks=request.max_chunks,
                        oldest_open_time_ms=fetch_plan.covered_latest_ms,
                        auto_select=True,
                        cancel_check=on_fetch_cancel_check,
                        progress_callback=on_fetch_progress,
                    )
                else:
                    fetch_mode = "full_history"
                    retrieved_result = handler.fetch_historical_candles(
                        request.symbol,
                        request.timeframe,
                        chunk_size=request.chunk_size,
                        max_chunks=request.max_chunks,
                        max_bars=request.max_bars,
                        oldest_open_time_ms=None,
                        auto_select=True,
                        cancel_check=on_fetch_cancel_check,
                        progress_callback=on_fetch_progress,
                    )
            except MT5DataError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="requesting_history",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            safety_ceiling_reached = bool(
                retrieved_result is not None and retrieved_result.safety_ceiling_reached
            )
            if safety_ceiling_reached and retrieved_result is not None and retrieved_result.incomplete_reason:
                warnings.append(retrieved_result.incomplete_reason)

            emit("requesting_history", 65, "Historical candle retrieval complete.")

            # ---------------------------------------------------------------
            # Stage 5: Validating received data
            # ---------------------------------------------------------------
            emit("validating_data", 70, "Validating, normalizing, and inspecting history continuity...")
            check_cancelled("validating_data")

            candles_to_stage: Tuple[NormalizedCandle, ...] = ()
            gap_report: Optional[CoverageGapReport] = None
            raw_candles = retrieved_result.candles if retrieved_result is not None else ()

            try:
                norm_res = self.data_manager.normalize_candles(
                    raw_candles,
                    request.timeframe,
                    now_ms=effective_now_ms,
                    strict=request.strict_validation,
                )
            except (DataManagerError, InvalidTimeframeError) as exc:
                raise ImportCoordinatorError(
                    getattr(exc, "code", "CANDLE_VALIDATION_FAILED"),
                    str(exc),
                    stage="validating_data",
                    import_id=import_id,
                ) from exc

            if norm_res.rejected_count > 0:
                if norm_res.valid_count == 0:
                    raise ImportCoordinatorError(
                        "ALL_CANDLES_INVALID",
                        f"All {norm_res.rejected_count} retrieved candle(s) failed validation.",
                        stage="validating_data",
                        import_id=import_id,
                        details={"rejected_count": norm_res.rejected_count},
                    )
                warnings.append(
                    f"Rejected {norm_res.rejected_count} invalid candle(s); history cannot be marked complete."
                )

            if not request.allow_empty_history and norm_res.valid_count == 0:
                raise ImportCoordinatorError(
                    "NO_HISTORICAL_DATA",
                    f"MetaTrader 5 returned no historical candles for '{request.symbol}' ({request.timeframe}).",
                    stage="requesting_history",
                    import_id=import_id,
                    details={
                        "symbol": request.symbol,
                        "timeframe": request.timeframe,
                        "raw_count": len(raw_candles),
                    },
                )

            if fetch_mode == "incremental_forward" and existing_coverage:
                filtered = DataManager.filter_non_overlapping_candles(
                    norm_res.candles,
                    request.timeframe,
                    existing_coverage,
                )
                candles_to_stage = filtered.new_candles
            else:
                candles_to_stage = norm_res.candles

            if fetch_mode == "full_history":
                effective_complete = bool(
                    retrieved_result is not None
                    and retrieved_result.is_complete_history
                    and not safety_ceiling_reached
                    and norm_res.rejected_count == 0
                )
            elif fetch_mode == "incremental_forward":
                clean_boundary_stop = bool(
                    retrieved_result is not None
                    and retrieved_result.end_reason
                    in (
                        "reached_incremental_boundary",
                        "partial_final_chunk",
                        "end_of_history",
                        "no_older_bars",
                        "terminal_cache_exhausted",
                    )
                )
                effective_complete = bool(
                    fetch_plan.is_complete_history
                    and clean_boundary_stop
                    and not safety_ceiling_reached
                    and norm_res.rejected_count == 0
                )
            else:
                effective_complete = bool(fetch_plan.is_complete_history)

            if norm_res.candles:
                gap_report = DataManager.analyze_coverage_gaps(
                    norm_res.candles,
                    request.timeframe,
                    session_schedule=symbol_meta.session_schedule,
                    is_complete_history=effective_complete,
                )
                if gap_report.unexplained_gap_count > 0:
                    warnings.append(
                        f"Detected {gap_report.unexplained_gap_count} unexplained in-session gap(s) in retrieved history."
                    )
                if gap_report.uncertain_gap_count > 0:
                    warnings.append(
                        f"{gap_report.uncertain_gap_count} gap(s) classified as uncertain ({gap_report.schedule_status} broker session schedule)."
                    )

            emit("validating_data", 80, "Candle validation and continuity analysis finished.")

            # ---------------------------------------------------------------
            # Stage 6: Saving data to databases
            # ---------------------------------------------------------------
            emit("saving_data", 85, "Staging, promoting, and synchronizing verified data...")
            check_cancelled("saving_data")

            staged_range_start: Optional[int] = None
            staged_range_end: Optional[int] = None
            staged_count = 0
            promoted_committed = False

            try:
                self.account_db.begin_import_operation(
                    account_folder,
                    source_id,
                    fetch_mode,
                    symbol_id=symbol_id,
                    symbol_name=request.symbol,
                    timeframe_id=request.timeframe,
                    import_id=import_id,
                )
            except DatabaseError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="saving_data",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            try:
                check_cancelled("saving_data")
                self.account_db.update_import_checkpoint(
                    account_folder,
                    import_id,
                    "fetching",
                    symbol_id=symbol_id,
                    symbol_name=request.symbol,
                    timeframe_id=request.timeframe,
                    is_complete_history=effective_complete,
                )

                if candles_to_stage:
                    stage_rows = [c.to_dict() for c in candles_to_stage]
                    for row in stage_rows:
                        if row["tick_volume"] is None:
                            row["tick_volume"] = 0
                        if row["real_volume"] is None:
                            row["real_volume"] = 0
                        if row["spread"] is None:
                            row["spread"] = 0

                    staged_count = self.account_db.stage_ohlcv_candles(
                        account_id,
                        account_folder,
                        request.timeframe,
                        import_id,
                        symbol_id,
                        stage_rows,
                    )
                    self.account_db.update_import_checkpoint(
                        account_folder, import_id, "staging"
                    )
                    check_cancelled("saving_data")

                    promo_res = self.account_db.promote_staged_ohlcv(
                        account_id,
                        account_folder,
                        request.timeframe,
                        import_id,
                        symbol_id,
                        is_complete_history=effective_complete,
                    )
                    promoted_committed = True
                    self.account_db.update_import_checkpoint(
                        account_folder, import_id, "promoted"
                    )

                    staged_range_start = int(promo_res["range_start_ms"])
                    staged_range_end = int(promo_res["range_end_ms"])

                    self.account_db.record_verified_coverage(
                        account_id,
                        account_folder,
                        symbol_id,
                        request.timeframe,
                        staged_range_start,
                        staged_range_end,
                        int(promo_res["staged_count"]),
                        is_complete_history=effective_complete,
                        import_id=import_id,
                    )
                    self.account_db.update_import_checkpoint(
                        account_folder, import_id, "coverage_updated"
                    )

                self.account_db.complete_import_operation(
                    account_folder,
                    import_id,
                    bars_imported=staged_count,
                    range_start_ms=staged_range_start,
                    range_end_ms=staged_range_end,
                    is_complete_history=effective_complete,
                )

                sync_res = self.env_db.sync_account_from_authoritative(
                    account_id, self.account_db
                )
                if not sync_res.get("ok"):
                    raise ImportCoordinatorError(
                        "ENVIRONMENT_SYNC_FAILED",
                        "Failed to synchronize Environment DB from authoritative account databases.",
                        stage="saving_data",
                        import_id=import_id,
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
            except ImportCancelledError as exc:
                if not promoted_committed:
                    try:
                        self.account_db.cleanup_unpromoted_staging(
                            account_folder, request.timeframe, import_id
                        )
                    except DatabaseError:
                        pass
                    self.account_db.fail_import_operation(
                        account_folder,
                        import_id,
                        error_code=exc.code,
                        error_message=exc.message,
                        status="cancelled",
                    )
                raise
            except ImportCoordinatorError as exc:
                if not promoted_committed:
                    try:
                        self.account_db.cleanup_unpromoted_staging(
                            account_folder, request.timeframe, import_id
                        )
                    except DatabaseError:
                        pass
                    self.account_db.fail_import_operation(
                        account_folder,
                        import_id,
                        error_code=exc.code,
                        error_message=exc.message,
                        status="failed",
                    )
                raise
            except DatabaseError as exc:
                if not promoted_committed:
                    try:
                        self.account_db.cleanup_unpromoted_staging(
                            account_folder, request.timeframe, import_id
                        )
                    except DatabaseError:
                        pass
                    self.account_db.fail_import_operation(
                        account_folder,
                        import_id,
                        error_code=exc.code,
                        error_message=exc.message,
                        status="failed",
                    )
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="saving_data",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            emit("saving_data", 92, "Dataset promoted and registry updated.")

            # ---------------------------------------------------------------
            # Stage 7: Verifying stored data
            # ---------------------------------------------------------------
            emit("verifying_data", 95, "Reading back authoritative OHLCV and verifying consistency...")
            check_cancelled("verifying_data")

            try:
                read_back = self.account_db.read_verified_ohlcv(
                    account_id,
                    request.symbol,
                    request.timeframe,
                    account_folder=account_folder,
                    source_id=source_id,
                    full_integrity=True,
                    max_bars=DEFAULT_CHART_WINDOW_BARS,
                )
            except DatabaseError as exc:
                raise ImportCoordinatorError(
                    exc.code,
                    exc.message,
                    stage="verifying_data",
                    import_id=import_id,
                    details=exc.details,
                ) from exc

            if (
                read_back["symbol_name"] != request.symbol
                or read_back["timeframe_id"] != request.timeframe
                or read_back["account_id"] != account_id
            ):
                raise ImportCoordinatorError(
                    "READBACK_IDENTITY_MISMATCH",
                    "Authoritative OHLCV read-back did not match requested identity.",
                    stage="verifying_data",
                    import_id=import_id,
                )

            if staged_count > 0:
                total_bars = int(read_back.get("total_bar_count") or read_back["bar_count"])
                total_start = read_back.get("total_range_start_ms")
                if total_start is None:
                    total_start = read_back["range_start_ms"]
                total_end = read_back.get("total_range_end_ms")
                if total_end is None:
                    total_end = read_back["range_end_ms"]
                if (
                    total_bars < staged_count
                    or total_start is None
                    or total_end is None
                    or (staged_range_start is not None and total_start > staged_range_start)
                    or (staged_range_end is not None and total_end < staged_range_end)
                    or not read_back["coverage_segments"]
                ):
                    raise ImportCoordinatorError(
                        "READBACK_RANGE_VERIFICATION_FAILED",
                        "Authoritative OHLCV read-back failed count or range verification.",
                        stage="verifying_data",
                        import_id=import_id,
                    )

            post_consistency = self.env_db.validate_active_consistency()
            if not post_consistency.get("consistent"):
                raise ImportCoordinatorError(
                    "POST_IMPORT_CONSISTENCY_FAILED",
                    "Post-import environment consistency verification failed.",
                    stage="verifying_data",
                    import_id=import_id,
                    details={"issues": post_consistency.get("issues", [])},
                )

            if read_back["is_empty"]:
                warnings.append(
                    f"Broker returned empty history for ({request.symbol}, {request.timeframe}); dataset is empty."
                )

            final_candles = tuple(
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

            handoff = ChartDatasetHandoff(
                status="ready",
                import_id=import_id,
                account_id=account_id,
                source_id=source_id,
                terminal_id=terminal_id,
                login=verified_identity.login,
                server=verified_identity.server,
                symbol_id=symbol_id,
                symbol=request.symbol,
                symbol_metadata=stored_symbol.get("metadata"),
                timeframe=request.timeframe,
                candles=final_candles,
                bar_count=read_back["bar_count"],
                range_start_ms=read_back["range_start_ms"],
                range_end_ms=read_back["range_end_ms"],
                coverage_segments=tuple(read_back["coverage_segments"]),
                is_complete_history=effective_complete,
                safety_ceiling_reached=safety_ceiling_reached,
                is_empty=bool(read_back["is_empty"]),
                gap_report=gap_report,
                warnings=tuple(warnings),
                chart_config=chart_config,
                environment_state=env_state,
            )

            emit("verifying_data", 100, "Import verified and chart dataset ready.")
            return handoff
        finally:
            if handler is not None:
                handler.shutdown()
            self._concurrency_registry.release(lock_key)
