"""
FX Freeplay V2 — MT5DataHandler (Phase 2A)

Owns MT5 terminal connection lifecycle, strict (login, server) identity
verification before every data operation, symbol discovery & metadata
extraction (preserving exact broker symbol names without fabricating missing
attributes), TimeframeService -> MT5 enum mapping strictly at the bridge
boundary, and chunked backward historical candle retrieval starting at
position 1.

Scope (Phase 2A):
- Does NOT write to Account databases (Step 2B)
- Does NOT coordinate NDJSON streaming or UI imports (Steps 2B-2D)
- Does NOT import or delegate to archive/legacy-v1/
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import math
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from db.ids import normalize_login, normalize_server, normalize_symbol_name
from timeframes import InvalidTimeframeError, TimeframeService
from mt5_window_utils import initialize_mt5_minimized


DEFAULT_CHUNK_SIZE = 10_000
MAX_CHUNK_SIZE = 50_000
DEFAULT_MAX_CHUNKS = 500
DEFAULT_INITIAL_IMPORT_MAX_BARS = 10_000
DEFAULT_CONNECT_TIMEOUT_MS = 15_000


class MT5DataError(Exception):
    """Base typed exception for MT5 data handler failures."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        details: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = dict(details or {})

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "details": dict(self.details),
        }


class MT5UnavailableError(MT5DataError):
    """Raised when the MetaTrader5 Python package is unavailable."""


class MT5ConnectionError(MT5DataError):
    """Raised when MetaTrader5 initialization or connection fails."""


class MT5TerminalDisconnectedError(MT5DataError):
    """Raised when the target MT5 terminal is not connected to a broker server."""


class MT5AccountMismatchError(MT5DataError):
    """Raised when the active MT5 account differs from expected (login, server)."""


class MT5SymbolError(MT5DataError):
    """Raised when symbol discovery, Market Watch selection, or metadata lookup fails."""


class MT5RateRetrievalError(MT5DataError):
    """Raised when historical rate retrieval fails or aborts unexpectedly."""


@dataclass(frozen=True)
class AccountIdentity:
    """Expected MT5 account identity for strict request verification."""

    login: int
    server: str
    exe_path: Optional[str] = None

    def __post_init__(self) -> None:
        normalized_login = normalize_login(self.login)
        normalized_server = normalize_server(self.server)
        object.__setattr__(self, "login", normalized_login)
        object.__setattr__(self, "server", normalized_server)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class DiscoveredSymbol:
    """Discovered MT5 broker symbol entry preserving exact symbol naming."""

    name: str
    path: Optional[str] = None
    description: Optional[str] = None
    category: Optional[str] = None
    sub_category: Optional[str] = None
    visible: Optional[bool] = None
    select: Optional[bool] = None
    digits: Optional[int] = None
    currency_base: Optional[str] = None
    currency_profit: Optional[str] = None
    currency_margin: Optional[str] = None
    trade_mode: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class SymbolMetadata:
    """Authoritative MT5 symbol metadata with None preserved for missing values."""

    name: str
    path: Optional[str] = None
    description: Optional[str] = None
    category: Optional[str] = None
    sub_category: Optional[str] = None
    digits: Optional[int] = None
    point: Optional[float] = None
    tick_size: Optional[float] = None
    tick_value: Optional[float] = None
    contract_size: Optional[float] = None
    spread: Optional[int] = None
    spread_float: Optional[bool] = None
    currency_base: Optional[str] = None
    currency_profit: Optional[str] = None
    currency_margin: Optional[str] = None
    volume_min: Optional[float] = None
    volume_max: Optional[float] = None
    volume_step: Optional[float] = None
    stops_level: Optional[int] = None
    freeze_level: Optional[int] = None
    trade_mode: Optional[int] = None
    visible: Optional[bool] = None
    select: Optional[bool] = None
    session_deals: Optional[int] = None
    session_quotes: Optional[int] = None
    session_schedule: Optional[Dict[str, Any]] = None
    fetched_at: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class RawMT5Candle:
    """Typed candle record returned verbatim from MT5 before normalization."""

    time: int
    open: float
    high: float
    low: float
    close: float
    tick_volume: Optional[int] = None
    real_volume: Optional[int] = None
    spread: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class HistoricalRetrievalResult:
    """Structured result of chunked backward MT5 history retrieval."""

    symbol: str
    canonical_timeframe: str
    mt5_enum: int
    candles: Tuple[RawMT5Candle, ...]
    chunks_fetched: int
    raw_bars_read: int
    duplicate_bars_skipped: int
    is_complete_history: bool
    safety_ceiling_reached: bool
    end_reason: str
    incomplete_reason: Optional[str] = None
    account_login: Optional[int] = None
    account_server: Optional[str] = None
    retrieved_at: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["candles"] = [c.to_dict() for c in self.candles]
        return payload


@dataclass(frozen=True)
class LatestBarsProbe:
    """Authoritative MT5 head probe separating forming bar (pos=0) from latest closed bar (pos=1)."""

    symbol: str
    canonical_timeframe: str
    mt5_enum: int
    forming_candle: Optional[RawMT5Candle]
    latest_closed_candle: Optional[RawMT5Candle]
    forming_open_time_ms: Optional[int]
    latest_closed_open_time_ms: Optional[int]
    account_login: int
    account_server: str
    probed_at: str

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["forming_candle"] = self.forming_candle.to_dict() if self.forming_candle else None
        payload["latest_closed_candle"] = (
            self.latest_closed_candle.to_dict() if self.latest_closed_candle else None
        )
        return payload


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _load_default_mt5_module() -> Any:
    try:
        import MetaTrader5 as mt5  # type: ignore

        return mt5
    except ImportError as exc:
        raise MT5UnavailableError(
            "MT5_PACKAGE_UNAVAILABLE",
            "MetaTrader5 Python package is not installed in this environment.",
            details={"import_error": str(exc)},
        ) from exc


def _opt_str(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text if text != "" else None


def _opt_bool(value: Any) -> Optional[bool]:
    if value is None:
        return None
    return bool(value)


def _opt_int(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    return int(num)


def _opt_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    return num


def _read_attr(obj: Any, *names: str) -> Any:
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


def _split_symbol_path(path_value: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    if not path_value:
        return None, None
    parts = [p.strip() for p in path_value.replace("/", "\\").split("\\") if p.strip()]
    if len(parts) <= 1:
        return (parts[0] if parts else None), None
    category = parts[0]
    sub_category = parts[1] if len(parts) >= 3 else None
    return category, sub_category


def _extract_last_error(mt5_module: Any) -> Tuple[Optional[int], Optional[str]]:
    last_error_fn = getattr(mt5_module, "last_error", None)
    if not callable(last_error_fn):
        return None, None
    try:
        err = last_error_fn()
    except Exception as exc:
        return None, str(exc)
    if isinstance(err, (tuple, list)) and len(err) >= 2:
        return _opt_int(err[0]), _opt_str(err[1])
    if isinstance(err, (tuple, list)) and len(err) == 1:
        return _opt_int(err[0]), None
    if err is None:
        return None, None
    return None, str(err)


def _is_transient_initial_rates_error(err_code: Optional[int], err_msg: Optional[str]) -> bool:
    """
    Detect transient MT5 errors on chunk 1 when a cold timeframe has not yet
    finished downloading history from the broker server (generic fail, IPC
    timeout, or history-sync delay). Excludes hard failures like auth errors.
    """
    if err_code in (None, -1, -2, -10005):
        return True
    if err_msg:
        low = err_msg.lower()
        if any(token in low for token in ("timeout", "call failed", "ipc", "history")):
            return True
    return False


def _is_terminal_cache_exhaustion(err_code: Optional[int], err_msg: Optional[str]) -> bool:
    """
    MT5 C-API quirk on chunks after chunk 1: when terminal history cache runs
    out, copy_rates_from_pos returns None with last_error() code in (-1, 0, 1)
    or a 'Call failed' generic status while the terminal remains connected.
    """
    if err_code is None and err_msg is None:
        return True
    if err_code in (-1, 0, 1):
        return True
    if err_msg and "call failed" in err_msg.lower():
        return True
    return False


def _extract_rate_field(row: Any, field: str, index: int) -> Any:
    if isinstance(row, dict):
        return row.get(field)
    if hasattr(row, "dtype") and getattr(row.dtype, "names", None):
        if field in row.dtype.names:
            return row[field]
        return None
    if hasattr(row, field):
        return getattr(row, field)
    if isinstance(row, (tuple, list)):
        if 0 <= index < len(row):
            return row[index]
        return None
    try:
        return row[field]
    except Exception:
        return None


def _coerce_raw_candle(row: Any) -> RawMT5Candle:
    raw_time = _extract_rate_field(row, "time", 0)
    raw_open = _extract_rate_field(row, "open", 1)
    raw_high = _extract_rate_field(row, "high", 2)
    raw_low = _extract_rate_field(row, "low", 3)
    raw_close = _extract_rate_field(row, "close", 4)
    raw_tick_vol = _extract_rate_field(row, "tick_volume", 5)
    raw_spread = _extract_rate_field(row, "spread", 6)
    raw_real_vol = _extract_rate_field(row, "real_volume", 7)

    try:
        ts_val = int(raw_time)
    except (TypeError, ValueError) as exc:
        raise MT5RateRetrievalError(
            "MT5_MALFORMED_RATE",
            "MT5 returned a rate record with an invalid timestamp.",
            details={"raw_time": repr(raw_time)},
        ) from exc

    try:
        open_f = float(raw_open)
        high_f = float(raw_high)
        low_f = float(raw_low)
        close_f = float(raw_close)
    except (TypeError, ValueError) as exc:
        raise MT5RateRetrievalError(
            "MT5_MALFORMED_RATE",
            "MT5 returned a rate record with non-numeric OHLC values.",
            details={"time": ts_val},
        ) from exc

    return RawMT5Candle(
        time=ts_val,
        open=open_f,
        high=high_f,
        low=low_f,
        close=close_f,
        tick_volume=_opt_int(raw_tick_vol),
        real_volume=_opt_int(raw_real_vol),
        spread=_opt_int(raw_spread),
    )


class MT5DataHandler:
    """
    MT5 terminal data adapter with strict identity verification and safe
    chunked historical retrieval.
    """

    def __init__(
        self,
        expected_account: AccountIdentity,
        *,
        exe_path: Optional[str] = None,
        timeout_ms: Optional[int] = DEFAULT_CONNECT_TIMEOUT_MS,
        mt5_module: Optional[Any] = None,
        mt5_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self.expected_account = expected_account
        self.exe_path = exe_path if exe_path is not None else expected_account.exe_path
        self.timeout_ms = timeout_ms
        self._mt5_module = mt5_module
        self._mt5_factory = mt5_factory or _load_default_mt5_module
        self._initialized = False

    def __enter__(self) -> "MT5DataHandler":
        self.connect()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.shutdown()

    @property
    def is_initialized(self) -> bool:
        return self._initialized

    def _get_mt5(self) -> Any:
        if self._mt5_module is None:
            self._mt5_module = self._mt5_factory()
        return self._mt5_module

    def connect(self) -> AccountIdentity:
        """
        Initialize the target MT5 terminal and immediately verify terminal
        connectivity and exact (login, server) identity.
        """
        if not self.exe_path or not str(self.exe_path).strip():
            raise MT5ConnectionError(
                "MT5_EXE_PATH_MISSING",
                "MT5 executable path is required to initialize the terminal.",
            )

        mt5 = self._get_mt5()
        init_kwargs: Dict[str, Any] = {"path": str(self.exe_path)}
        if self.timeout_ms is not None:
            init_kwargs["timeout"] = int(self.timeout_ms)

        try:
            ok = initialize_mt5_minimized(mt5, **init_kwargs)
        except Exception as exc:
            raise MT5ConnectionError(
                "MT5_INITIALIZE_EXCEPTION",
                f"MetaTrader5.initialize failed: {exc}",
                details={"exe_path": str(self.exe_path)},
            ) from exc

        if not ok:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5ConnectionError(
                "MT5_INITIALIZE_FAILED",
                f"Failed to initialize MT5 terminal at '{self.exe_path}'.",
                details={
                    "exe_path": str(self.exe_path),
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )

        self._initialized = True
        try:
            return self.verify_account_identity()
        except Exception:
            self.shutdown()
            raise

    def shutdown(self) -> None:
        """Cleanly shut down MT5 connection if initialized."""
        if not self._initialized or self._mt5_module is None:
            self._initialized = False
            return
        try:
            shutdown_fn = getattr(self._mt5_module, "shutdown", None)
            if callable(shutdown_fn):
                shutdown_fn()
        finally:
            self._initialized = False

    def verify_account_identity(self) -> AccountIdentity:
        """
        Verify before every data request that the terminal is initialized,
        connected, and logged into the exact expected (login, server).
        """
        if not self._initialized:
            raise MT5ConnectionError(
                "MT5_NOT_INITIALIZED",
                "MT5DataHandler is not initialized. Call connect() first.",
            )

        mt5 = self._get_mt5()
        term_info = mt5.terminal_info()
        if term_info is None:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5TerminalDisconnectedError(
                "MT5_TERMINAL_INFO_UNAVAILABLE",
                "MT5 terminal_info() returned None; terminal may have closed.",
                details={"mt5_error_code": err_code, "mt5_error_message": err_msg},
            )

        connected = _read_attr(term_info, "connected")
        if connected is not True:
            raise MT5TerminalDisconnectedError(
                "MT5_TERMINAL_DISCONNECTED",
                "Selected MT5 terminal is not connected to a broker server.",
                details={"exe_path": self.exe_path},
            )

        acct_info = mt5.account_info()
        if acct_info is None:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5TerminalDisconnectedError(
                "MT5_ACCOUNT_INFO_UNAVAILABLE",
                "MT5 account_info() returned None; no active trading account is logged in.",
                details={"mt5_error_code": err_code, "mt5_error_message": err_msg},
            )

        actual_login_raw = _read_attr(acct_info, "login")
        actual_server_raw = _read_attr(acct_info, "server")
        if actual_login_raw is None or not _opt_str(actual_server_raw):
            raise MT5AccountMismatchError(
                "MT5_ACCOUNT_IDENTITY_INCOMPLETE",
                "Connected MT5 account metadata is missing login or server.",
                details={
                    "expected_login": self.expected_account.login,
                    "expected_server": self.expected_account.server,
                    "actual_login": actual_login_raw,
                    "actual_server": actual_server_raw,
                },
            )

        actual_login = normalize_login(actual_login_raw)
        actual_server = normalize_server(str(actual_server_raw))

        if (
            actual_login != self.expected_account.login
            or actual_server != self.expected_account.server
        ):
            raise MT5AccountMismatchError(
                "MT5_ACCOUNT_MISMATCH",
                (
                    f"Connected MT5 account ({actual_login}@{actual_server}) does not match "
                    f"selected account ({self.expected_account.login}@{self.expected_account.server})."
                ),
                details={
                    "expected_login": self.expected_account.login,
                    "expected_server": self.expected_account.server,
                    "actual_login": actual_login,
                    "actual_server": actual_server,
                },
            )

        return AccountIdentity(
            login=actual_login,
            server=str(actual_server_raw).strip(),
            exe_path=self.exe_path,
        )

    def discover_symbols(self) -> List[DiscoveredSymbol]:
        """Discover all broker symbols while preserving exact names and suffixes."""
        self.verify_account_identity()
        mt5 = self._get_mt5()

        raw_symbols = mt5.symbols_get()
        if raw_symbols is None:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5SymbolError(
                "MT5_SYMBOLS_GET_FAILED",
                "Failed to query available symbols from MT5 terminal.",
                details={"mt5_error_code": err_code, "mt5_error_message": err_msg},
            )

        discovered: List[DiscoveredSymbol] = []
        for sym in raw_symbols:
            raw_name = _read_attr(sym, "name")
            if raw_name is None or not str(raw_name).strip():
                continue
            exact_name = normalize_symbol_name(str(raw_name))
            path_val = _opt_str(_read_attr(sym, "path"))
            category_fallback, sub_fallback = _split_symbol_path(path_val)
            category = _opt_str(_read_attr(sym, "category")) or category_fallback
            sub_category = _opt_str(_read_attr(sym, "sub_category")) or sub_fallback

            discovered.append(
                DiscoveredSymbol(
                    name=exact_name,
                    path=path_val,
                    description=_opt_str(_read_attr(sym, "description")),
                    category=category,
                    sub_category=sub_category,
                    visible=_opt_bool(_read_attr(sym, "visible")),
                    select=_opt_bool(_read_attr(sym, "select")),
                    digits=_opt_int(_read_attr(sym, "digits")),
                    currency_base=_opt_str(_read_attr(sym, "currency_base")),
                    currency_profit=_opt_str(_read_attr(sym, "currency_profit")),
                    currency_margin=_opt_str(_read_attr(sym, "currency_margin")),
                    trade_mode=_opt_int(_read_attr(sym, "trade_mode")),
                )
            )
        return discovered

    def select_symbol(self, symbol: str) -> str:
        """Ensure exact symbol is enabled in Market Watch before metadata/history access."""
        self.verify_account_identity()
        exact_symbol = normalize_symbol_name(symbol)
        mt5 = self._get_mt5()

        selected = mt5.symbol_select(exact_symbol, True)
        if not selected:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5SymbolError(
                "MT5_SYMBOL_SELECT_FAILED",
                f"Failed to select symbol '{exact_symbol}' in MT5 Market Watch.",
                details={
                    "symbol": exact_symbol,
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )
        return exact_symbol

    def get_symbol_metadata(
        self,
        symbol: str,
        *,
        auto_select: bool = True,
    ) -> SymbolMetadata:
        """
        Select (by default) and extract broker symbol metadata cleanly without
        fabricating missing attributes.
        """
        if auto_select:
            exact_symbol = self.select_symbol(symbol)
        else:
            self.verify_account_identity()
            exact_symbol = normalize_symbol_name(symbol)

        mt5 = self._get_mt5()
        info = mt5.symbol_info(exact_symbol)
        if info is None:
            err_code, err_msg = _extract_last_error(mt5)
            raise MT5SymbolError(
                "MT5_SYMBOL_INFO_UNAVAILABLE",
                f"MT5 symbol_info('{exact_symbol}') returned None.",
                details={
                    "symbol": exact_symbol,
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )

        info_name = _read_attr(info, "name")
        resolved_name = (
            normalize_symbol_name(str(info_name))
            if info_name is not None and str(info_name).strip()
            else exact_symbol
        )
        path_val = _opt_str(_read_attr(info, "path"))
        category_fallback, sub_fallback = _split_symbol_path(path_val)
        category = _opt_str(_read_attr(info, "category")) or category_fallback
        sub_category = _opt_str(_read_attr(info, "sub_category")) or sub_fallback

        raw_schedule = _read_attr(info, "session_schedule")
        schedule_dict = dict(raw_schedule) if isinstance(raw_schedule, dict) else None

        return SymbolMetadata(
            name=resolved_name,
            path=path_val,
            description=_opt_str(_read_attr(info, "description")),
            category=category,
            sub_category=sub_category,
            digits=_opt_int(_read_attr(info, "digits")),
            point=_opt_float(_read_attr(info, "point")),
            tick_size=_opt_float(_read_attr(info, "trade_tick_size", "tick_size")),
            tick_value=_opt_float(_read_attr(info, "trade_tick_value", "tick_value")),
            contract_size=_opt_float(_read_attr(info, "trade_contract_size", "contract_size")),
            spread=_opt_int(_read_attr(info, "spread")),
            spread_float=_opt_bool(_read_attr(info, "spread_float")),
            currency_base=_opt_str(_read_attr(info, "currency_base")),
            currency_profit=_opt_str(_read_attr(info, "currency_profit")),
            currency_margin=_opt_str(_read_attr(info, "currency_margin")),
            volume_min=_opt_float(_read_attr(info, "volume_min")),
            volume_max=_opt_float(_read_attr(info, "volume_max")),
            volume_step=_opt_float(_read_attr(info, "volume_step")),
            stops_level=_opt_int(_read_attr(info, "trade_stops_level", "stops_level")),
            freeze_level=_opt_int(_read_attr(info, "trade_freeze_level", "freeze_level")),
            trade_mode=_opt_int(_read_attr(info, "trade_mode")),
            visible=_opt_bool(_read_attr(info, "visible")),
            select=_opt_bool(_read_attr(info, "select")),
            session_deals=_opt_int(_read_attr(info, "session_deals")),
            session_quotes=_opt_int(_read_attr(info, "session_quotes")),
            session_schedule=schedule_dict,
            fetched_at=_utc_now_iso(),
        )

    def fetch_historical_candles(
        self,
        symbol: str,
        timeframe: str,
        *,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        max_chunks: int = DEFAULT_MAX_CHUNKS,
        max_bars: Optional[int] = None,
        start_pos: int = 1,
        oldest_open_time_ms: Optional[int] = None,
        auto_select: bool = True,
        cancel_check: Optional[Callable[[], None]] = None,
        progress_callback: Optional[Callable[[int, int], None]] = None,
        initial_chunk_retries: int = 2,
        initial_retry_delay_s: float = 0.75,
    ) -> HistoricalRetrievalResult:
        """
        Retrieve closed historical candles backwards in chunks using
        copy_rates_from_pos starting at position 1 (never position 0).

        - Validates timeframe via TimeframeService strictly before calling MT5.
        - Stops safely when chunk < chunk_size, no new bars are returned, or
          subsequent chunk returns None due to terminal cache exhaustion.
        - Stops with is_complete_history=False if max_chunks ceiling is reached
          or stops at incremental oldest_open_time_ms boundary.
        - Raises MT5RateRetrievalError if chunk 1 fails or terminal disconnects /
          errors mid-retrieval.
        """
        if chunk_size < 1 or chunk_size > MAX_CHUNK_SIZE:
            raise ValueError(
                f"chunk_size must be between 1 and {MAX_CHUNK_SIZE}, got {chunk_size}"
            )
        if max_chunks < 1:
            raise ValueError(f"max_chunks must be >= 1, got {max_chunks}")
        if max_bars is not None and max_bars < 1:
            raise ValueError(f"max_bars must be >= 1 when specified, got {max_bars}")
        if start_pos < 1:
            raise ValueError(
                "start_pos must be >= 1 so the active forming candle at position 0 is excluded."
            )

        # Resolve and map timeframe strictly at bridge boundary before MT5 calls.
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )
        mt5_enum = TimeframeService.to_mt5_enum(resolved_tf["canonical_id"])
        canonical_tf = str(resolved_tf["canonical_id"])

        verified_account = self.verify_account_identity()
        if auto_select:
            exact_symbol = self.select_symbol(symbol)
        else:
            exact_symbol = normalize_symbol_name(symbol)

        mt5 = self._get_mt5()
        seen_times: Set[int] = set()
        collected: List[RawMT5Candle] = []
        current_pos = start_pos
        chunks_fetched = 0
        raw_bars_read = 0
        duplicate_bars_skipped = 0
        is_complete_history = False
        safety_ceiling_reached = False
        end_reason = "incomplete"
        incomplete_reason: Optional[str] = None

        while chunks_fetched < max_chunks:
            if cancel_check is not None:
                cancel_check()
            self.verify_account_identity()
            fetch_count = chunk_size
            if max_bars is not None:
                remaining = int(max_bars) - len(collected)
                if remaining <= 0:
                    is_complete_history = False
                    end_reason = "bounded_import_limit_reached"
                    incomplete_reason = (
                        f"Stopped at bounded initial import limit ({max_bars} closed candles); older history may exist on broker server."
                    )
                    break
                fetch_count = min(chunk_size, remaining)
            chunk_index = chunks_fetched + 1
            rates = mt5.copy_rates_from_pos(exact_symbol, mt5_enum, current_pos, fetch_count)
            attempts = 1

            if rates is None and chunk_index == 1:
                err_code, err_msg = _extract_last_error(mt5)
                max_attempts = 1 + max(0, int(initial_chunk_retries))
                while (
                    rates is None
                    and attempts < max_attempts
                    and _is_transient_initial_rates_error(err_code, err_msg)
                ):
                    if cancel_check is not None:
                        cancel_check()
                    delay_s = max(0.0, float(initial_retry_delay_s)) * attempts
                    if delay_s > 0:
                        if cancel_check is not None:
                            remaining_s = delay_s
                            while remaining_s > 0:
                                step_s = min(0.1, remaining_s)
                                time.sleep(step_s)
                                remaining_s -= step_s
                                cancel_check()
                        else:
                            time.sleep(delay_s)
                    self.verify_account_identity()
                    attempts += 1
                    rates = mt5.copy_rates_from_pos(exact_symbol, mt5_enum, current_pos, fetch_count)
                    if rates is None:
                        err_code, err_msg = _extract_last_error(mt5)

            if rates is None:
                err_code, err_msg = _extract_last_error(mt5)
                if chunk_index == 1:
                    raise MT5RateRetrievalError(
                        "MT5_INITIAL_RATES_FAILED",
                        f"MT5 copy_rates_from_pos failed on initial chunk for '{exact_symbol}' ({canonical_tf}).",
                        details={
                            "symbol": exact_symbol,
                            "timeframe": canonical_tf,
                            "mt5_enum": mt5_enum,
                            "mt5_error_code": err_code,
                            "mt5_error_message": err_msg,
                            "attempts": attempts,
                        },
                    )

                # Re-verify terminal stays connected & account matches before concluding cache exhaustion.
                self.verify_account_identity()
                if _is_terminal_cache_exhaustion(err_code, err_msg):
                    is_complete_history = True
                    end_reason = "terminal_cache_exhausted"
                    break

                raise MT5RateRetrievalError(
                    "MT5_CHUNK_RATES_FAILED",
                    f"MT5 copy_rates_from_pos failed at chunk {chunk_index} for '{exact_symbol}' ({canonical_tf}).",
                    details={
                        "symbol": exact_symbol,
                        "timeframe": canonical_tf,
                        "chunk_index": chunk_index,
                        "start_pos": current_pos,
                        "mt5_error_code": err_code,
                        "mt5_error_message": err_msg,
                    },
                )

            batch = list(rates)
            if max_bars is not None and len(batch) > fetch_count:
                batch = batch[-fetch_count:]
            batch_len = len(batch)
            if batch_len == 0:
                is_complete_history = True
                end_reason = "no_history_available" if chunk_index == 1 else "end_of_history"
                break

            chunks_fetched = chunk_index
            raw_bars_read += batch_len
            if progress_callback is not None:
                progress_callback(chunks_fetched, raw_bars_read)

            new_in_chunk = 0
            chunk_min_time_ms: Optional[int] = None
            for row in batch:
                candle = _coerce_raw_candle(row)
                candle_ms = candle.time * 1000
                if chunk_min_time_ms is None or candle_ms < chunk_min_time_ms:
                    chunk_min_time_ms = candle_ms
                if candle.time in seen_times:
                    duplicate_bars_skipped += 1
                    continue
                seen_times.add(candle.time)
                collected.append(candle)
                new_in_chunk += 1

            if new_in_chunk == 0:
                is_complete_history = True
                end_reason = "no_older_bars"
                break

            if (
                oldest_open_time_ms is not None
                and chunk_min_time_ms is not None
                and chunk_min_time_ms <= oldest_open_time_ms
            ):
                is_complete_history = False
                end_reason = "reached_incremental_boundary"
                incomplete_reason = (
                    "Stopped at caller-specified incremental boundary oldest_open_time_ms."
                )
                break

            if batch_len < fetch_count:
                is_complete_history = True
                end_reason = "partial_final_chunk"
                break

            if max_bars is not None and len(collected) >= int(max_bars):
                is_complete_history = False
                end_reason = "bounded_import_limit_reached"
                incomplete_reason = (
                    f"Stopped at bounded initial import limit ({max_bars} closed candles); older history may exist on broker server."
                )
                break

            current_pos += batch_len
        else:
            is_complete_history = False
            safety_ceiling_reached = True
            end_reason = "safety_ceiling_reached"
            incomplete_reason = (
                f"Reached max_chunks safety ceiling ({max_chunks}); older history may exist on broker server."
            )

        collected.sort(key=lambda c: c.time)

        return HistoricalRetrievalResult(
            symbol=exact_symbol,
            canonical_timeframe=canonical_tf,
            mt5_enum=mt5_enum,
            candles=tuple(collected),
            chunks_fetched=chunks_fetched,
            raw_bars_read=raw_bars_read,
            duplicate_bars_skipped=duplicate_bars_skipped,
            is_complete_history=is_complete_history,
            safety_ceiling_reached=safety_ceiling_reached,
            end_reason=end_reason,
            incomplete_reason=incomplete_reason,
            account_login=verified_account.login,
            account_server=verified_account.server,
            retrieved_at=_utc_now_iso(),
        )

    def probe_latest_bars(
        self,
        symbol: str,
        timeframe: str,
        *,
        auto_select: bool = True,
    ) -> LatestBarsProbe:
        """
        Probe MT5 head bars using copy_rates_from_pos at position 0 (active forming bar)
        and position 1 (latest closed bar), immune to local PC clock skew.
        """
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )
        mt5_enum = TimeframeService.to_mt5_enum(resolved_tf["canonical_id"])
        canonical_tf = str(resolved_tf["canonical_id"])

        verified_account = self.verify_account_identity()
        exact_symbol = self.select_symbol(symbol) if auto_select else normalize_symbol_name(symbol)
        mt5 = self._get_mt5()

        self.verify_account_identity()
        raw_pos1 = mt5.copy_rates_from_pos(exact_symbol, mt5_enum, 1, 1)
        if raw_pos1 is None:
            err_code, err_msg = _extract_last_error(mt5)
            self.verify_account_identity()
            raise MT5RateRetrievalError(
                "MT5_HISTORY_UNAVAILABLE",
                f"MT5 copy_rates_from_pos(pos=1) failed for '{exact_symbol}' ({canonical_tf}).",
                details={
                    "symbol": exact_symbol,
                    "timeframe": canonical_tf,
                    "mt5_enum": mt5_enum,
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )

        closed_list = list(raw_pos1)
        latest_closed = _coerce_raw_candle(closed_list[0]) if closed_list else None
        latest_closed_ms = latest_closed.time * 1000 if latest_closed is not None else None

        raw_pos0 = mt5.copy_rates_from_pos(exact_symbol, mt5_enum, 0, 1)
        forming_candle: Optional[RawMT5Candle] = None
        forming_ms: Optional[int] = None
        if raw_pos0 is not None:
            forming_list = list(raw_pos0)
            if forming_list:
                candidate = _coerce_raw_candle(forming_list[0])
                cand_ms = candidate.time * 1000
                # If terminal returned a newer bar at pos=0 than pos=1, treat >= forming_ms as forming.
                if latest_closed_ms is None or cand_ms > latest_closed_ms:
                    forming_candle = candidate
                    forming_ms = cand_ms

        return LatestBarsProbe(
            symbol=exact_symbol,
            canonical_timeframe=canonical_tf,
            mt5_enum=mt5_enum,
            forming_candle=forming_candle,
            latest_closed_candle=latest_closed,
            forming_open_time_ms=forming_ms,
            latest_closed_open_time_ms=latest_closed_ms,
            account_login=verified_account.login,
            account_server=verified_account.server,
            probed_at=_utc_now_iso(),
        )

    def fetch_rates_range(
        self,
        symbol: str,
        timeframe: str,
        date_from_ms: int,
        date_to_ms: int,
        *,
        auto_select: bool = True,
    ) -> HistoricalRetrievalResult:
        """
        Retrieve historical bars over an inclusive UTC timestamp window via MT5
        copy_rates_range(), verifying exact account identity and deduplicating rows.
        """
        if date_from_ms <= 0 or date_to_ms < date_from_ms:
            raise ValueError(
                f"Invalid range bounds: date_from_ms={date_from_ms}, date_to_ms={date_to_ms}"
            )

        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )
        mt5_enum = TimeframeService.to_mt5_enum(resolved_tf["canonical_id"])
        canonical_tf = str(resolved_tf["canonical_id"])

        verified_account = self.verify_account_identity()
        exact_symbol = self.select_symbol(symbol) if auto_select else normalize_symbol_name(symbol)
        mt5 = self._get_mt5()

        dt_from = datetime.fromtimestamp(date_from_ms / 1000.0, tz=timezone.utc)
        dt_to = datetime.fromtimestamp(date_to_ms / 1000.0, tz=timezone.utc)

        self.verify_account_identity()
        rates = mt5.copy_rates_range(exact_symbol, mt5_enum, dt_from, dt_to)
        if rates is None:
            err_code, err_msg = _extract_last_error(mt5)
            self.verify_account_identity()
            raise MT5RateRetrievalError(
                "MT5_RANGE_RATES_FAILED",
                f"MT5 copy_rates_range failed for '{exact_symbol}' ({canonical_tf}).",
                details={
                    "symbol": exact_symbol,
                    "timeframe": canonical_tf,
                    "date_from_ms": date_from_ms,
                    "date_to_ms": date_to_ms,
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )

        seen_times: Set[int] = set()
        collected: List[RawMT5Candle] = []
        raw_list = list(rates)
        duplicates = 0
        for row in raw_list:
            candle = _coerce_raw_candle(row)
            if candle.time in seen_times:
                duplicates += 1
                continue
            seen_times.add(candle.time)
            collected.append(candle)

        collected.sort(key=lambda c: c.time)
        return HistoricalRetrievalResult(
            symbol=exact_symbol,
            canonical_timeframe=canonical_tf,
            mt5_enum=mt5_enum,
            candles=tuple(collected),
            chunks_fetched=1,
            raw_bars_read=len(raw_list),
            duplicate_bars_skipped=duplicates,
            is_complete_history=False,
            safety_ceiling_reached=False,
            end_reason="range_retrieved" if collected else "range_empty",
            account_login=verified_account.login,
            account_server=verified_account.server,
            retrieved_at=_utc_now_iso(),
        )

    def retrieve_older_candles(
        self,
        symbol: str,
        timeframe: str,
        before_ms: int,
        count: int = 3000,
        *,
        auto_select: bool = True,
    ) -> HistoricalRetrievalResult:
        """
        Retrieve up to `count` closed historical bars strictly older than `before_ms`
        via MT5 copy_rates_from(), verifying account identity and deduplicating rows.
        """
        if before_ms <= 0:
            raise ValueError(f"before_ms must be > 0, got {before_ms}")
        if count < 1 or count > MAX_CHUNK_SIZE:
            raise ValueError(f"count must be between 1 and {MAX_CHUNK_SIZE}, got {count}")

        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )
        mt5_enum = TimeframeService.to_mt5_enum(resolved_tf["canonical_id"])
        canonical_tf = str(resolved_tf["canonical_id"])

        verified_account = self.verify_account_identity()
        exact_symbol = self.select_symbol(symbol) if auto_select else normalize_symbol_name(symbol)
        mt5 = self._get_mt5()

        dt_before = datetime.fromtimestamp(before_ms / 1000.0, tz=timezone.utc)
        self.verify_account_identity()
        rates = mt5.copy_rates_from(exact_symbol, mt5_enum, dt_before, int(count))

        if rates is None:
            err_code, err_msg = _extract_last_error(mt5)
            self.verify_account_identity()
            if _is_terminal_cache_exhaustion(err_code, err_msg):
                return HistoricalRetrievalResult(
                    symbol=exact_symbol,
                    canonical_timeframe=canonical_tf,
                    mt5_enum=mt5_enum,
                    candles=(),
                    chunks_fetched=1,
                    raw_bars_read=0,
                    duplicate_bars_skipped=0,
                    is_complete_history=True,
                    safety_ceiling_reached=False,
                    end_reason="terminal_cache_exhausted",
                    account_login=verified_account.login,
                    account_server=verified_account.server,
                    retrieved_at=_utc_now_iso(),
                )
            raise MT5RateRetrievalError(
                "MT5_OLDER_RATES_FAILED",
                f"MT5 copy_rates_from failed for '{exact_symbol}' ({canonical_tf}).",
                details={
                    "symbol": exact_symbol,
                    "timeframe": canonical_tf,
                    "before_ms": before_ms,
                    "mt5_error_code": err_code,
                    "mt5_error_message": err_msg,
                },
            )

        before_s = before_ms / 1000.0
        seen_times: Set[int] = set()
        collected: List[RawMT5Candle] = []
        raw_list = list(rates)
        duplicates = 0
        for row in raw_list:
            candle = _coerce_raw_candle(row)
            if float(candle.time) >= before_s:
                continue
            if candle.time in seen_times:
                duplicates += 1
                continue
            seen_times.add(candle.time)
            collected.append(candle)

        collected.sort(key=lambda c: c.time)
        exhausted = len(collected) == 0
        return HistoricalRetrievalResult(
            symbol=exact_symbol,
            canonical_timeframe=canonical_tf,
            mt5_enum=mt5_enum,
            candles=tuple(collected),
            chunks_fetched=1,
            raw_bars_read=len(raw_list),
            duplicate_bars_skipped=duplicates,
            is_complete_history=exhausted,
            safety_ceiling_reached=False,
            end_reason="end_of_history" if exhausted else "older_chunk_retrieved",
            account_login=verified_account.login,
            account_server=verified_account.server,
            retrieved_at=_utc_now_iso(),
        )
