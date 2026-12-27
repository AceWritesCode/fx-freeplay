"""
FX Freeplay V2 — DataManager (Phase 2A)

Owns historical candle validation, normalization (MT5 Unix seconds ->
authoritative Unix milliseconds plus Vela-compatible projection), sorting,
deduplication, forming-bar exclusion, read-only coverage planning, and
session-aware gap vs market-closure classification.

Scope (Phase 2A):
- Read-only with respect to AccountDatabaseManager (never writes candles or
  modifies authoritative DB coverage — persistence belongs to Step 2B).
- Never fabricates missing market schedules or marks incomplete history complete.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
import math
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from timeframes import InvalidTimeframeError, TimeframeService


DAY_MS = 86_400_000

_WEEKDAY_ALIASES: Dict[str, int] = {
    "0": 0,
    "mon": 0,
    "monday": 0,
    "1": 1,
    "tue": 1,
    "tuesday": 1,
    "2": 2,
    "wed": 2,
    "wednesday": 2,
    "3": 3,
    "thu": 3,
    "thursday": 3,
    "4": 4,
    "fri": 4,
    "friday": 4,
    "5": 5,
    "sat": 5,
    "saturday": 5,
    "6": 6,
    "sun": 6,
    "sunday": 6,
}


class DataManagerError(Exception):
    """Base typed exception for DataManager errors."""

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


class CandleValidationError(DataManagerError):
    """Raised in strict validation mode when an invalid candle is encountered."""


@dataclass(frozen=True)
class NormalizedCandle:
    """Internal authoritative Phase 2+ candle record (Unix ms timestamps)."""

    open_time_ms: int
    open: float
    high: float
    low: float
    close: float
    tick_volume: Optional[int] = None
    real_volume: Optional[int] = None
    spread: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    def to_vela_dict(self) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "time": self.open_time_ms,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
        }
        volume = _select_vela_volume(self.tick_volume, self.real_volume)
        if volume is not None:
            payload["volume"] = volume
        return payload


@dataclass(frozen=True)
class RejectedCandle:
    """Structured diagnostic for a rejected input candle."""

    index: int
    raw_time: Any
    reason: str
    message: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class CandleNormalizationResult:
    """Result of validating, normalizing, sorting, deduplicating, and closing candles."""

    canonical_timeframe: str
    timeframe_kind: str
    candles: Tuple[NormalizedCandle, ...]
    input_count: int
    valid_count: int
    rejected_count: int
    duplicate_count: int
    forming_excluded_count: int
    future_excluded_count: int
    rejected_samples: Tuple[RejectedCandle, ...]
    now_ms_used: int

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["candles"] = [c.to_dict() for c in self.candles]
        payload["rejected_samples"] = [r.to_dict() for r in self.rejected_samples]
        return payload


@dataclass(frozen=True)
class CoverageSegmentView:
    """Read-only view of an authoritative verified coverage segment."""

    segment_id: Optional[str]
    account_id: Optional[str]
    symbol_id: Optional[str]
    symbol_name: Optional[str]
    timeframe_id: str
    range_start_ms: int
    range_end_ms: int
    bar_count: int
    is_complete_history: bool
    last_import_id: Optional[str] = None
    verified_at: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class MissingRange:
    """Disjoint range missing between or beyond verified coverage segments."""

    range_start_ms: Optional[int]
    range_end_ms: Optional[int]
    reason: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class CoverageRangePlan:
    """Incremental vs full-history fetch plan derived read-only from verified coverage."""

    canonical_timeframe: str
    mode: str  # "full_history" | "incremental_forward" | "up_to_date"
    has_existing_coverage: bool
    covered_earliest_ms: Optional[int]
    covered_latest_ms: Optional[int]
    incremental_boundary_ms: Optional[int]
    fetch_start_ms: Optional[int]
    fetch_end_ms: int
    needs_forward_fetch: bool
    needs_older_history: bool
    is_complete_history: bool
    interior_gaps: Tuple[MissingRange, ...]
    segment_count: int

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["interior_gaps"] = [g.to_dict() for g in self.interior_gaps]
        return payload


@dataclass(frozen=True)
class IncrementalFilterResult:
    """Non-destructive filter separating verified existing candles from new candles."""

    new_candles: Tuple[NormalizedCandle, ...]
    preserved_existing_count: int
    total_input_count: int

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["new_candles"] = [c.to_dict() for c in self.new_candles]
        return payload


@dataclass(frozen=True)
class GapEvent:
    """Classified historical gap between two consecutive closed candles."""

    gap_start_ms: int
    gap_end_ms: int
    previous_candle_ms: int
    next_candle_ms: int
    missing_bars_estimate: Optional[int]
    classification: str  # "known_market_closure" | "unexplained_gap" | "uncertain"
    reason: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class CoverageGapReport:
    """Summary of continuity, market closures, unexplained gaps, and uncertainty."""

    canonical_timeframe: str
    candle_count: int
    earliest_ms: Optional[int]
    latest_ms: Optional[int]
    is_complete_history: bool
    schedule_available: bool
    schedule_status: str  # "available" | "unavailable" | "insufficient"
    known_closure_count: int
    unexplained_gap_count: int
    uncertain_gap_count: int
    gaps: Tuple[GapEvent, ...]

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["gaps"] = [g.to_dict() for g in self.gaps]
        return payload


@dataclass(frozen=True)
class RefreshGapDecision:
    """Classification of stored SQLite dataset vs live MT5 closed head bars."""

    status: str  # "up_to_date" | "incremental" | "large_gap"
    reason: str
    stored_latest_ms: Optional[int]
    mt5_latest_closed_ms: Optional[int]
    forming_open_time_ms: Optional[int]
    new_bars_count: int
    overlap_verified: bool
    has_unexplained_bridge_gap: bool
    warnings: Tuple[str, ...] = ()

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _select_vela_volume(
    tick_volume: Optional[int],
    real_volume: Optional[int],
) -> Optional[int]:
    if real_volume is not None and real_volume > 0:
        return real_volume
    if tick_volume is not None:
        return tick_volume
    if real_volume is not None:
        return real_volume
    return None


def _read_candle_field(record: Any, name: str) -> Any:
    if isinstance(record, dict):
        return record.get(name)
    if hasattr(record, "dtype") and getattr(record.dtype, "names", None):
        if name in record.dtype.names:
            return record[name]
        return None
    if hasattr(record, name):
        return getattr(record, name)
    try:
        return record[name]
    except Exception:
        return None


def _is_finite_number(value: Any) -> bool:
    if value is None or isinstance(value, bool):
        return False
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _parse_positive_open_time_ms(record: Any) -> Tuple[Optional[int], Any, Optional[str]]:
    raw_time_sec = _read_candle_field(record, "time")
    raw_time_ms = _read_candle_field(record, "open_time_ms")

    if raw_time_sec is not None:
        if not _is_finite_number(raw_time_sec):
            return None, raw_time_sec, "Non-finite or invalid Unix seconds timestamp."
        sec_float = float(raw_time_sec)
        if sec_float <= 0:
            return None, raw_time_sec, "Timestamp must be strictly positive."
        if not sec_float.is_integer():
            return None, raw_time_sec, "MT5 Unix seconds timestamp must be an integer."
        open_ms = int(sec_float) * 1000
        if raw_time_ms is not None:
            if not _is_finite_number(raw_time_ms) or int(float(raw_time_ms)) != open_ms:
                return (
                    None,
                    raw_time_sec,
                    "Conflicting time (seconds) and open_time_ms values.",
                )
        return open_ms, raw_time_sec, None

    if raw_time_ms is not None:
        if not _is_finite_number(raw_time_ms):
            return None, raw_time_ms, "Non-finite or invalid open_time_ms timestamp."
        ms_float = float(raw_time_ms)
        if ms_float <= 0:
            return None, raw_time_ms, "open_time_ms must be strictly positive."
        if not ms_float.is_integer():
            return None, raw_time_ms, "open_time_ms must be an integer."
        return int(ms_float), raw_time_ms, None

    return None, None, "Candle is missing 'time' (Unix seconds) or 'open_time_ms'."


def _parse_optional_nonneg_int(
    value: Any,
    field_name: str,
) -> Tuple[Optional[int], Optional[str]]:
    if value is None:
        return None, None
    if isinstance(value, bool):
        return None, f"{field_name} cannot be a boolean."
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None, f"{field_name} is not numeric."
    if not math.isfinite(num):
        return None, f"{field_name} is not finite."
    if num < 0:
        return None, f"{field_name} cannot be negative ({num})."
    return int(num), None


def _next_calendar_close_ms(canonical_tf: str, latest_open_time_ms: int) -> int:
    """
    Earliest timestamp at which the calendar candle immediately following
    latest_open_time_ms can be considered closed.
    """
    latest_dt = datetime.fromtimestamp(latest_open_time_ms / 1000.0, tz=timezone.utc)
    if canonical_tf == "D":
        latest_day = datetime(
            latest_dt.year, latest_dt.month, latest_dt.day, tzinfo=timezone.utc
        )
        return int((latest_day + timedelta(days=2)).timestamp() * 1000)

    if canonical_tf == "W":
        days_since_sunday = (latest_dt.weekday() + 1) % 7
        week_date = latest_dt.date() - timedelta(days=days_since_sunday)
        latest_week = datetime(
            week_date.year, week_date.month, week_date.day, tzinfo=timezone.utc
        )
        return int((latest_week + timedelta(days=14)).timestamp() * 1000)

    if canonical_tf == "M":
        total_months = latest_dt.year * 12 + (latest_dt.month - 1) + 2
        target_year, target_month_zero = divmod(total_months, 12)
        target_dt = datetime(target_year, target_month_zero + 1, 1, tzinfo=timezone.utc)
        return int(target_dt.timestamp() * 1000)

    raise DataManagerError(
        "UNSUPPORTED_CALENDAR_TIMEFRAME",
        f"No calendar close boundary defined for '{canonical_tf}'.",
    )


def _is_calendar_candle_forming(canonical_tf: str, open_time_ms: int, now_ms: int) -> bool:
    """
    Determine whether a calendar-aligned candle (D, W, M) belongs to the
    currently open (unclosed) period at now_ms (MT5 broker clock epoch).
    """
    now_dt = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc)
    if canonical_tf == "D":
        day_start = datetime(now_dt.year, now_dt.month, now_dt.day, tzinfo=timezone.utc)
        return open_time_ms >= int(day_start.timestamp() * 1000)

    if canonical_tf == "W":
        days_since_sunday = (now_dt.weekday() + 1) % 7
        week_date = now_dt.date() - timedelta(days=days_since_sunday)
        week_start = datetime(
            week_date.year, week_date.month, week_date.day, tzinfo=timezone.utc
        )
        return open_time_ms >= int(week_start.timestamp() * 1000)

    if canonical_tf == "M":
        month_start = datetime(now_dt.year, now_dt.month, 1, tzinfo=timezone.utc)
        return open_time_ms >= int(month_start.timestamp() * 1000)

    raise DataManagerError(
        "UNSUPPORTED_CALENDAR_TIMEFRAME",
        f"No calendar forming-bar boundary defined for '{canonical_tf}'.",
    )


def _parse_hhmm_minutes(raw: str) -> Optional[int]:
    text = raw.strip()
    parts = text.split(":")
    if len(parts) != 2:
        return None
    try:
        hours = int(parts[0])
        minutes = int(parts[1])
    except ValueError:
        return None
    if hours == 24 and minutes == 0:
        return 1440
    if 0 <= hours < 24 and 0 <= minutes < 60:
        return hours * 60 + minutes
    return None


@dataclass(frozen=True)
class _ParsedSessionSchedule:
    status: str  # "available" | "unavailable" | "insufficient"
    windows_by_weekday: Dict[int, Tuple[Tuple[int, int], ...]]
    holidays: Set[date]


def _parse_session_schedule(
    session_schedule: Optional[Dict[str, Any]],
) -> _ParsedSessionSchedule:
    if session_schedule is None:
        return _ParsedSessionSchedule("unavailable", {}, set())
    if not isinstance(session_schedule, dict) or not session_schedule:
        return _ParsedSessionSchedule("insufficient", {}, set())

    raw_weekdays = session_schedule.get("sessions_by_weekday")
    if raw_weekdays is None:
        raw_weekdays = session_schedule.get("weekdays")
    if not isinstance(raw_weekdays, dict) or not raw_weekdays:
        return _ParsedSessionSchedule("insufficient", {}, set())

    parsed_windows: Dict[int, Tuple[Tuple[int, int], ...]] = {i: () for i in range(7)}
    has_any_open_window = False
    for raw_day_key, raw_ranges in raw_weekdays.items():
        day_norm = _WEEKDAY_ALIASES.get(str(raw_day_key).strip().lower())
        if day_norm is None or not isinstance(raw_ranges, (list, tuple)):
            return _ParsedSessionSchedule("insufficient", {}, set())

        day_windows: List[Tuple[int, int]] = []
        for entry in raw_ranges:
            if isinstance(entry, (list, tuple)) and len(entry) == 2:
                start_raw, end_raw = entry[0], entry[1]
            elif isinstance(entry, dict):
                start_raw, end_raw = entry.get("start"), entry.get("end")
            else:
                return _ParsedSessionSchedule("insufficient", {}, set())

            if not isinstance(start_raw, str) or not isinstance(end_raw, str):
                return _ParsedSessionSchedule("insufficient", {}, set())
            start_min = _parse_hhmm_minutes(start_raw)
            end_min = _parse_hhmm_minutes(end_raw)
            if start_min is None or end_min is None or end_min <= start_min:
                return _ParsedSessionSchedule("insufficient", {}, set())
            day_windows.append((start_min, end_min))
            has_any_open_window = True

        parsed_windows[day_norm] = tuple(sorted(day_windows))

    if not has_any_open_window:
        return _ParsedSessionSchedule("insufficient", {}, set())

    holidays: Set[date] = set()
    raw_holidays = session_schedule.get("holidays")
    if raw_holidays is not None:
        if not isinstance(raw_holidays, (list, tuple, set)):
            return _ParsedSessionSchedule("insufficient", {}, set())
        for h_item in raw_holidays:
            try:
                holidays.add(date.fromisoformat(str(h_item).strip()))
            except ValueError:
                return _ParsedSessionSchedule("insufficient", {}, set())

    return _ParsedSessionSchedule("available", parsed_windows, holidays)


def _gap_overlaps_open_session(
    gap_start_ms: int,
    gap_end_ms: int,
    schedule: _ParsedSessionSchedule,
) -> bool:
    """
    Determine whether any portion of [gap_start_ms, gap_end_ms) overlaps a
    scheduled trading window on a non-holiday calendar day.
    """
    start_dt = datetime.fromtimestamp(gap_start_ms / 1000.0, tz=timezone.utc)
    # Subtract 1ms so exact midnight boundary gap_end_ms does not pull in next empty day.
    end_dt = datetime.fromtimestamp((gap_end_ms - 1) / 1000.0, tz=timezone.utc)

    current_date = start_dt.date()
    last_date = end_dt.date()

    while current_date <= last_date:
        if current_date not in schedule.holidays:
            day_start_dt = datetime(
                current_date.year, current_date.month, current_date.day, tzinfo=timezone.utc
            )
            day_start_ms = int(day_start_dt.timestamp() * 1000)
            clip_start_ms = max(gap_start_ms, day_start_ms)
            clip_end_ms = min(gap_end_ms, day_start_ms + DAY_MS)

            if clip_end_ms > clip_start_ms:
                windows = schedule.windows_by_weekday.get(current_date.weekday(), ())
                for win_start_min, win_end_min in windows:
                    win_start_ms = day_start_ms + win_start_min * 60_000
                    win_end_ms = day_start_ms + win_end_min * 60_000
                    if max(clip_start_ms, win_start_ms) < min(clip_end_ms, win_end_ms):
                        return True

        current_date += timedelta(days=1)

    return False


def _coerce_coverage_segment(seg: Any) -> CoverageSegmentView:
    if isinstance(seg, CoverageSegmentView):
        return seg
    if isinstance(seg, dict):
        return CoverageSegmentView(
            segment_id=seg.get("segment_id"),
            account_id=seg.get("account_id"),
            symbol_id=seg.get("symbol_id"),
            symbol_name=seg.get("symbol_name"),
            timeframe_id=str(seg["timeframe_id"]),
            range_start_ms=int(seg["range_start_ms"]),
            range_end_ms=int(seg["range_end_ms"]),
            bar_count=int(seg.get("bar_count", 0)),
            is_complete_history=bool(seg.get("is_complete_history", False)),
            last_import_id=seg.get("last_import_id"),
            verified_at=seg.get("verified_at"),
        )
    raise DataManagerError(
        "INVALID_COVERAGE_SEGMENT",
        f"Unsupported coverage segment type: {type(seg).__name__}",
    )


class DataManager:
    """
    Market data normalizer, validator, forming-bar guard, read-only coverage
    planner, and market-closure vs unexplained-gap analyzer.
    """

    def __init__(self, *, max_rejected_samples: int = 25) -> None:
        if max_rejected_samples < 0:
            raise ValueError("max_rejected_samples must be >= 0")
        self.max_rejected_samples = max_rejected_samples

    def normalize_candles(
        self,
        raw_candles: Iterable[Any],
        timeframe: str,
        *,
        now_ms: Optional[int] = None,
        strict: bool = False,
    ) -> CandleNormalizationResult:
        """
        Validate OHLCV records, convert Unix seconds -> open_time_ms, preserve
        exact float prices, sort strictly ascending, deduplicate by open_time_ms,
        and exclude future or unclosed/forming candles.
        """
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )

        canonical_tf = str(resolved_tf["canonical_id"])
        tf_kind = str(resolved_tf["kind"])
        duration_ms = resolved_tf["duration_ms"]
        effective_now_ms = int(now_ms) if now_ms is not None else int(time.time() * 1000)

        input_count = 0
        rejected_count = 0
        rejected_samples: List[RejectedCandle] = []
        valid_by_time: Dict[int, NormalizedCandle] = {}
        duplicate_count = 0
        forming_excluded_count = 0
        future_excluded_count = 0

        def record_rejection(idx: int, raw_ts: Any, reason: str, msg: str) -> None:
            nonlocal rejected_count
            rejected_count += 1
            if strict:
                raise CandleValidationError(
                    reason,
                    f"Candle at index {idx} failed validation: {msg}",
                    details={"index": idx, "raw_time": repr(raw_ts)},
                )
            if len(rejected_samples) < self.max_rejected_samples:
                rejected_samples.append(
                    RejectedCandle(
                        index=idx,
                        raw_time=raw_ts,
                        reason=reason,
                        message=msg,
                    )
                )

        for idx, raw in enumerate(raw_candles):
            input_count += 1
            open_time_ms, raw_ts, ts_err = _parse_positive_open_time_ms(raw)
            if ts_err or open_time_ms is None:
                record_rejection(idx, raw_ts, "INVALID_TIMESTAMP", ts_err or "Bad timestamp")
                continue

            raw_o = _read_candle_field(raw, "open")
            raw_h = _read_candle_field(raw, "high")
            raw_l = _read_candle_field(raw, "low")
            raw_c = _read_candle_field(raw, "close")

            if not all(_is_finite_number(v) for v in (raw_o, raw_h, raw_l, raw_c)):
                record_rejection(
                    idx,
                    raw_ts,
                    "NON_FINITE_OHLC",
                    "OHLC prices must all be finite numeric values.",
                )
                continue

            open_f = float(raw_o)
            high_f = float(raw_h)
            low_f = float(raw_l)
            close_f = float(raw_c)

            if high_f < low_f:
                record_rejection(
                    idx,
                    raw_ts,
                    "INVALID_HIGH_LOW",
                    f"high ({high_f}) is less than low ({low_f}).",
                )
                continue

            if high_f < max(open_f, close_f):
                record_rejection(
                    idx,
                    raw_ts,
                    "INVALID_HIGH_BODY",
                    f"high ({high_f}) is less than max(open={open_f}, close={close_f}).",
                )
                continue

            if low_f > min(open_f, close_f):
                record_rejection(
                    idx,
                    raw_ts,
                    "INVALID_LOW_BODY",
                    f"low ({low_f}) exceeds min(open={open_f}, close={close_f}).",
                )
                continue

            tick_vol, tick_err = _parse_optional_nonneg_int(
                _read_candle_field(raw, "tick_volume"),
                "tick_volume",
            )
            if tick_err:
                record_rejection(idx, raw_ts, "INVALID_TICK_VOLUME", tick_err)
                continue

            real_vol, real_err = _parse_optional_nonneg_int(
                _read_candle_field(raw, "real_volume"),
                "real_volume",
            )
            if real_err:
                record_rejection(idx, raw_ts, "INVALID_REAL_VOLUME", real_err)
                continue

            spread_val, spread_err = _parse_optional_nonneg_int(
                _read_candle_field(raw, "spread"),
                "spread",
            )
            if spread_err:
                record_rejection(idx, raw_ts, "INVALID_SPREAD", spread_err)
                continue

            if open_time_ms > effective_now_ms:
                future_excluded_count += 1
                continue

            is_forming = False
            if tf_kind == "fixed":
                if duration_ms is None:
                    raise DataManagerError(
                        "TIMEFRAME_MISSING_DURATION",
                        f"Fixed timeframe '{canonical_tf}' is missing duration_ms.",
                    )
                if open_time_ms + int(duration_ms) > effective_now_ms:
                    is_forming = True
            else:
                if _is_calendar_candle_forming(canonical_tf, open_time_ms, effective_now_ms):
                    is_forming = True

            if is_forming:
                forming_excluded_count += 1
                continue

            if open_time_ms in valid_by_time:
                duplicate_count += 1
                continue

            valid_by_time[open_time_ms] = NormalizedCandle(
                open_time_ms=open_time_ms,
                open=open_f,
                high=high_f,
                low=low_f,
                close=close_f,
                tick_volume=tick_vol,
                real_volume=real_vol,
                spread=spread_val,
            )

        sorted_candles = tuple(valid_by_time[ts] for ts in sorted(valid_by_time.keys()))

        return CandleNormalizationResult(
            canonical_timeframe=canonical_tf,
            timeframe_kind=tf_kind,
            candles=sorted_candles,
            input_count=input_count,
            valid_count=len(sorted_candles),
            rejected_count=rejected_count,
            duplicate_count=duplicate_count,
            forming_excluded_count=forming_excluded_count,
            future_excluded_count=future_excluded_count,
            rejected_samples=tuple(rejected_samples),
            now_ms_used=effective_now_ms,
        )

    @staticmethod
    def to_vela_ohlcv(candles: Sequence[NormalizedCandle]) -> List[Dict[str, Any]]:
        """
        Convert normalized candles into Vela-compatible {time, open, high, low, close, volume?} dicts.
        """
        return [c.to_vela_dict() for c in candles]

    @staticmethod
    def load_verified_coverage_readonly(
        account_db_manager: Any,
        account_id: str,
        *,
        symbol_id: Optional[str] = None,
        symbol: Optional[str] = None,
        timeframe: Optional[str] = None,
        account_folder: Optional[str] = None,
    ) -> List[CoverageSegmentView]:
        """
        Read existing verified coverage segments strictly read-only from Phase 1
        AccountDatabaseManager without modifying database state. Returns [] when
        assets.sqlite does not exist yet.
        """
        canonical_tf: Optional[str] = None
        if timeframe is not None:
            canonical_tf = TimeframeService.normalize_or_raise(timeframe)

        try:
            raw_segments = account_db_manager.get_authoritative_coverage_segments(
                account_id,
                account_folder=account_folder,
            )
        except FileNotFoundError:
            return []

        filtered: List[CoverageSegmentView] = []
        for raw in raw_segments:
            seg = _coerce_coverage_segment(raw)
            if symbol_id is not None and seg.symbol_id != symbol_id:
                continue
            if symbol is not None and seg.symbol_name != symbol:
                continue
            if canonical_tf is not None and seg.timeframe_id != canonical_tf:
                continue
            filtered.append(seg)

        filtered.sort(key=lambda s: (s.range_start_ms, s.range_end_ms))
        return filtered

    @staticmethod
    def plan_incremental_fetch(
        timeframe: str,
        coverage_segments: Sequence[Any],
        *,
        now_ms: Optional[int] = None,
        session_schedule: Optional[Dict[str, Any]] = None,
    ) -> CoverageRangePlan:
        """
        Compute incremental vs full-history fetch bounds from read-only verified
        coverage segments without altering any existing verified segments.
        Distinguishes closed weekend/holiday intervals from true interior gaps when
        a session schedule is provided.
        """
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )

        canonical_tf = str(resolved_tf["canonical_id"])
        tf_kind = str(resolved_tf["kind"])
        duration_ms = resolved_tf["duration_ms"]
        effective_now_ms = int(now_ms) if now_ms is not None else int(time.time() * 1000)
        parsed_schedule = _parse_session_schedule(session_schedule)

        matching = [
            seg
            for seg in (_coerce_coverage_segment(s) for s in coverage_segments)
            if seg.timeframe_id == canonical_tf
        ]
        matching.sort(key=lambda s: (s.range_start_ms, s.range_end_ms))

        if not matching:
            return CoverageRangePlan(
                canonical_timeframe=canonical_tf,
                mode="full_history",
                has_existing_coverage=False,
                covered_earliest_ms=None,
                covered_latest_ms=None,
                incremental_boundary_ms=None,
                fetch_start_ms=None,
                fetch_end_ms=effective_now_ms,
                needs_forward_fetch=True,
                needs_older_history=True,
                is_complete_history=False,
                interior_gaps=(),
                segment_count=0,
            )

        covered_earliest_ms = min(seg.range_start_ms for seg in matching)
        covered_latest_ms = max(seg.range_end_ms for seg in matching)

        # Merge contiguous segments to detect true interior gaps while respecting closed sessions.
        interior_gaps: List[MissingRange] = []
        merged_end = matching[0].range_end_ms
        step_ms = int(duration_ms) if (tf_kind == "fixed" and duration_ms is not None) else 0
        for seg in matching[1:]:
            if seg.range_start_ms > merged_end + step_ms:
                gap_start = merged_end + step_ms if step_ms > 0 else merged_end + 1
                is_closed_market = (
                    parsed_schedule.status == "available"
                    and gap_start < seg.range_start_ms
                    and not _gap_overlaps_open_session(gap_start, seg.range_start_ms, parsed_schedule)
                )
                if not is_closed_market:
                    interior_gaps.append(
                        MissingRange(
                            range_start_ms=merged_end + step_ms if step_ms > 0 else merged_end,
                            range_end_ms=seg.range_start_ms,
                            reason="coverage_segment_gap",
                        )
                    )
            if seg.range_end_ms > merged_end:
                merged_end = seg.range_end_ms

        earliest_segments = [s for s in matching if s.range_start_ms == covered_earliest_ms]
        earliest_marked_complete = any(s.is_complete_history for s in earliest_segments)
        is_complete_history = bool(earliest_marked_complete and len(interior_gaps) == 0)
        needs_older_history = not earliest_marked_complete

        if tf_kind == "fixed" and duration_ms is not None:
            dur = int(duration_ms)
            next_expected_ms = covered_latest_ms + dur
            needs_forward_fetch = (next_expected_ms + dur) <= effective_now_ms
        else:
            next_expected_ms = covered_latest_ms + 1
            needs_forward_fetch = effective_now_ms >= _next_calendar_close_ms(
                canonical_tf, covered_latest_ms
            )

        mode = "incremental_forward" if needs_forward_fetch else "up_to_date"

        return CoverageRangePlan(
            canonical_timeframe=canonical_tf,
            mode=mode,
            has_existing_coverage=True,
            covered_earliest_ms=covered_earliest_ms,
            covered_latest_ms=covered_latest_ms,
            incremental_boundary_ms=covered_latest_ms,
            fetch_start_ms=next_expected_ms if needs_forward_fetch else None,
            fetch_end_ms=effective_now_ms,
            needs_forward_fetch=needs_forward_fetch,
            needs_older_history=needs_older_history,
            is_complete_history=is_complete_history,
            interior_gaps=tuple(interior_gaps),
            segment_count=len(matching),
        )

    @staticmethod
    def filter_non_overlapping_candles(
        candles: Sequence[NormalizedCandle],
        timeframe: str,
        coverage_segments: Sequence[Any],
    ) -> IncrementalFilterResult:
        """
        Keep only candles that do not overwrite existing verified coverage intervals.
        """
        canonical_tf = TimeframeService.normalize_or_raise(timeframe)
        relevant = [
            seg
            for seg in (_coerce_coverage_segment(s) for s in coverage_segments)
            if seg.timeframe_id == canonical_tf
        ]
        if not relevant:
            return IncrementalFilterResult(
                new_candles=tuple(candles),
                preserved_existing_count=0,
                total_input_count=len(candles),
            )

        new_list: List[NormalizedCandle] = []
        preserved = 0
        for candle in candles:
            covered = any(
                seg.range_start_ms <= candle.open_time_ms <= seg.range_end_ms
                for seg in relevant
            )
            if covered:
                preserved += 1
            else:
                new_list.append(candle)

        return IncrementalFilterResult(
            new_candles=tuple(new_list),
            preserved_existing_count=preserved,
            total_input_count=len(candles),
        )

    @staticmethod
    def analyze_coverage_gaps(
        candles: Sequence[NormalizedCandle],
        timeframe: str,
        *,
        session_schedule: Optional[Dict[str, Any]] = None,
        is_complete_history: bool = False,
    ) -> CoverageGapReport:
        """
        Inspect ordered candles for continuity gaps and distinguish expected
        market closures from unexplained gaps when schedule data is available.
        When session_schedule is unavailable or insufficient, classify gaps as
        'uncertain' rather than inventing trading hours. Never overrides
        is_complete_history=False to True.
        """
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )

        canonical_tf = str(resolved_tf["canonical_id"])
        tf_kind = str(resolved_tf["kind"])
        duration_ms = resolved_tf["duration_ms"]

        parsed_schedule = _parse_session_schedule(session_schedule)
        schedule_available = parsed_schedule.status == "available"

        if not candles:
            return CoverageGapReport(
                canonical_timeframe=canonical_tf,
                candle_count=0,
                earliest_ms=None,
                latest_ms=None,
                is_complete_history=bool(is_complete_history),
                schedule_available=schedule_available,
                schedule_status=parsed_schedule.status,
                known_closure_count=0,
                unexplained_gap_count=0,
                uncertain_gap_count=0,
                gaps=(),
            )

        ordered = sorted(candles, key=lambda c: c.open_time_ms)
        gaps: List[GapEvent] = []
        known_count = 0
        unexplained_count = 0
        uncertain_count = 0

        for prev_c, curr_c in zip(ordered, ordered[1:]):
            if curr_c.open_time_ms <= prev_c.open_time_ms:
                continue

            if tf_kind == "fixed":
                if duration_ms is None:
                    raise DataManagerError(
                        "TIMEFRAME_MISSING_DURATION",
                        f"Fixed timeframe '{canonical_tf}' is missing duration_ms.",
                    )
                dur = int(duration_ms)
                expected_ms = prev_c.open_time_ms + dur
                if curr_c.open_time_ms <= expected_ms:
                    continue
                gap_start_ms = expected_ms
                gap_end_ms = curr_c.open_time_ms
                missing_bars = (gap_end_ms - gap_start_ms) // dur
            else:
                prev_dt = datetime.fromtimestamp(prev_c.open_time_ms / 1000.0, tz=timezone.utc)
                curr_dt = datetime.fromtimestamp(curr_c.open_time_ms / 1000.0, tz=timezone.utc)
                if canonical_tf == "D":
                    expected_dt = datetime(
                        prev_dt.year, prev_dt.month, prev_dt.day, tzinfo=timezone.utc
                    ) + timedelta(days=1)
                    expected_ms = int(expected_dt.timestamp() * 1000)
                    if curr_c.open_time_ms <= expected_ms:
                        continue
                    gap_start_ms = expected_ms
                    gap_end_ms = curr_c.open_time_ms
                    missing_bars = (curr_dt.date() - expected_dt.date()).days
                elif canonical_tf == "W":
                    prev_week_start = prev_dt.date() - timedelta(
                        days=(prev_dt.weekday() + 1) % 7
                    )
                    curr_week_start = curr_dt.date() - timedelta(
                        days=(curr_dt.weekday() + 1) % 7
                    )
                    missing_weeks = ((curr_week_start - prev_week_start).days // 7) - 1
                    if missing_weeks <= 0:
                        continue
                    expected_week_start = prev_week_start + timedelta(days=7)
                    expected_dt = datetime(
                        expected_week_start.year,
                        expected_week_start.month,
                        expected_week_start.day,
                        tzinfo=timezone.utc,
                    )
                    gap_start_ms = int(expected_dt.timestamp() * 1000)
                    gap_end_ms = curr_c.open_time_ms
                    missing_bars = missing_weeks
                elif canonical_tf == "M":
                    month_diff = (curr_dt.year - prev_dt.year) * 12 + (
                        curr_dt.month - prev_dt.month
                    )
                    if month_diff <= 1:
                        continue
                    next_year = prev_dt.year + (1 if prev_dt.month == 12 else 0)
                    next_month = 1 if prev_dt.month == 12 else prev_dt.month + 1
                    expected_dt = datetime(next_year, next_month, 1, tzinfo=timezone.utc)
                    gap_start_ms = int(expected_dt.timestamp() * 1000)
                    gap_end_ms = curr_c.open_time_ms
                    missing_bars = month_diff - 1
                else:
                    raise DataManagerError(
                        "UNSUPPORTED_CALENDAR_TIMEFRAME",
                        f"Unsupported calendar timeframe '{canonical_tf}'.",
                    )

            if not schedule_available:
                classification = "uncertain"
                reason = (
                    "session_schedule_unavailable"
                    if parsed_schedule.status == "unavailable"
                    else "session_schedule_insufficient"
                )
                uncertain_count += 1
            elif _gap_overlaps_open_session(gap_start_ms, gap_end_ms, parsed_schedule):
                classification = "unexplained_gap"
                reason = "missing_bars_during_scheduled_session"
                unexplained_count += 1
            else:
                classification = "known_market_closure"
                reason = "outside_scheduled_trading_sessions"
                known_count += 1

            gaps.append(
                GapEvent(
                    gap_start_ms=gap_start_ms,
                    gap_end_ms=gap_end_ms,
                    previous_candle_ms=prev_c.open_time_ms,
                    next_candle_ms=curr_c.open_time_ms,
                    missing_bars_estimate=missing_bars,
                    classification=classification,
                    reason=reason,
                )
            )

        return CoverageGapReport(
            canonical_timeframe=canonical_tf,
            candle_count=len(ordered),
            earliest_ms=ordered[0].open_time_ms,
            latest_ms=ordered[-1].open_time_ms,
            is_complete_history=bool(is_complete_history),
            schedule_available=schedule_available,
            schedule_status=parsed_schedule.status,
            known_closure_count=known_count,
            unexplained_gap_count=unexplained_count,
            uncertain_gap_count=uncertain_count,
            gaps=tuple(gaps),
        )

    @staticmethod
    def classify_refresh_gap(
        timeframe: str,
        *,
        stored_latest_ms: Optional[int],
        mt5_latest_closed_ms: Optional[int],
        forming_open_time_ms: Optional[int] = None,
        range_candles: Optional[Sequence[NormalizedCandle]] = None,
        max_incremental_bars: int = 50_000,
        session_schedule: Optional[Dict[str, Any]] = None,
        stored_has_interior_gaps: bool = False,
    ) -> RefreshGapDecision:
        """
        Classify whether stored history is up to date, eligible for incremental
        range update, or requires full-history replacement using MT5 closed-bar timestamps
        and actual returned market bars (never misclassifying weekends as gaps).
        """
        resolved_tf = TimeframeService.resolve(timeframe)
        if not resolved_tf["valid"]:
            raise InvalidTimeframeError(
                resolved_tf["error_code"] or "INVALID_TIMEFRAME",
                resolved_tf["error_message"] or f"Invalid timeframe '{timeframe}'.",
            )

        if max_incremental_bars < 1:
            raise ValueError("max_incremental_bars must be >= 1")

        if stored_latest_ms is None:
            return RefreshGapDecision(
                status="large_gap",
                reason="no_stored_history",
                stored_latest_ms=None,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=False,
                has_unexplained_bridge_gap=False,
            )

        if stored_has_interior_gaps:
            return RefreshGapDecision(
                status="large_gap",
                reason="stored_coverage_has_interior_gaps",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=False,
                has_unexplained_bridge_gap=True,
                warnings=("Stored verified coverage contains unresolved interior gaps; running full replacement.",),
            )

        if mt5_latest_closed_ms is None:
            return RefreshGapDecision(
                status="large_gap",
                reason="mt5_closed_head_unavailable",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=None,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=False,
                has_unexplained_bridge_gap=False,
            )

        if mt5_latest_closed_ms <= stored_latest_ms:
            return RefreshGapDecision(
                status="up_to_date",
                reason="stored_head_matches_or_exceeds_mt5_closed",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=True,
                has_unexplained_bridge_gap=False,
            )

        if range_candles is None:
            return RefreshGapDecision(
                status="large_gap",
                reason="range_window_exceeds_incremental_limit",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=False,
                has_unexplained_bridge_gap=False,
            )

        closed_bars = sorted(
            (
                c
                for c in range_candles
                if forming_open_time_ms is None or c.open_time_ms < forming_open_time_ms
            ),
            key=lambda c: c.open_time_ms,
        )
        new_bars = [c for c in closed_bars if c.open_time_ms > stored_latest_ms]
        new_bars_count = len(new_bars)

        if not closed_bars or new_bars_count == 0:
            return RefreshGapDecision(
                status="large_gap",
                reason="range_fetch_returned_no_new_closed_bars",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=0,
                overlap_verified=False,
                has_unexplained_bridge_gap=True,
            )

        if new_bars_count > max_incremental_bars:
            return RefreshGapDecision(
                status="large_gap",
                reason="new_bars_exceed_max_incremental_bars",
                stored_latest_ms=stored_latest_ms,
                mt5_latest_closed_ms=mt5_latest_closed_ms,
                forming_open_time_ms=forming_open_time_ms,
                new_bars_count=new_bars_count,
                overlap_verified=False,
                has_unexplained_bridge_gap=False,
            )

        overlap_verified = any(c.open_time_ms == stored_latest_ms for c in closed_bars)
        warnings_list: List[str] = []

        if not overlap_verified:
            earliest_returned = closed_bars[0].open_time_ms
            if earliest_returned > stored_latest_ms:
                # Bridge gap between stored latest bar and earliest bar returned by MT5 range request.
                parsed_schedule = _parse_session_schedule(session_schedule)
                tf_kind = str(resolved_tf["kind"])
                dur = resolved_tf["duration_ms"]
                step_ms = int(dur) if (tf_kind == "fixed" and dur is not None) else 0
                is_single_next_bar = step_ms > 0 and earliest_returned <= stored_latest_ms + step_ms
                is_closed_session_only = (
                    parsed_schedule.status == "available"
                    and not _gap_overlaps_open_session(
                        stored_latest_ms + (step_ms or 1),
                        earliest_returned,
                        parsed_schedule,
                    )
                )
                if not is_single_next_bar and not is_closed_session_only:
                    return RefreshGapDecision(
                        status="large_gap",
                        reason="overlap_anchor_missing_unbridged_gap",
                        stored_latest_ms=stored_latest_ms,
                        mt5_latest_closed_ms=mt5_latest_closed_ms,
                        forming_open_time_ms=forming_open_time_ms,
                        new_bars_count=new_bars_count,
                        overlap_verified=False,
                        has_unexplained_bridge_gap=True,
                        warnings=(
                            "Incremental range response did not overlap the last stored candle; triggering safe full replacement.",
                        ),
                    )
            overlap_verified = True

        # Inspect continuity inside retrieved range if session schedule is available
        if session_schedule is not None and len(closed_bars) >= 2:
            gap_report = DataManager.analyze_coverage_gaps(
                closed_bars,
                timeframe,
                session_schedule=session_schedule,
                is_complete_history=False,
            )
            if gap_report.unexplained_gap_count > 0:
                return RefreshGapDecision(
                    status="large_gap",
                    reason="unexplained_in_session_gap_in_range",
                    stored_latest_ms=stored_latest_ms,
                    mt5_latest_closed_ms=mt5_latest_closed_ms,
                    forming_open_time_ms=forming_open_time_ms,
                    new_bars_count=new_bars_count,
                    overlap_verified=overlap_verified,
                    has_unexplained_bridge_gap=True,
                    warnings=(
                        f"Detected {gap_report.unexplained_gap_count} in-session gap(s) during incremental fetch; recovering full history.",
                    ),
                )

        if closed_bars[-1].open_time_ms < mt5_latest_closed_ms:
            warnings_list.append(
                "MT5 range response ended slightly prior to probed latest closed bar."
            )

        return RefreshGapDecision(
            status="incremental",
            reason="contiguous_forward_range_ready",
            stored_latest_ms=stored_latest_ms,
            mt5_latest_closed_ms=mt5_latest_closed_ms,
            forming_open_time_ms=forming_open_time_ms,
            new_bars_count=new_bars_count,
            overlap_verified=overlap_verified,
            has_unexplained_bridge_gap=False,
            warnings=tuple(warnings_list),
        )
