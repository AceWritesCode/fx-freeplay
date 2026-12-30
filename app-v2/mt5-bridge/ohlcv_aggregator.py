"""
ohlcv_aggregator.py — Pure, deterministic OHLCV aggregation and coarsest-divisor
source selection for custom timeframes (e.g., 45m, 5h, 2D, 3W).

Zero database or MT5 I/O so it can be unit-tested independently and shared across
timeframe switching, local restoration, and historical pagination.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

MS_PER_DAY = 86_400_000
MS_PER_WEEK = 7 * MS_PER_DAY


def compute_bucket_start_ms(
    open_time_ms: int,
    *,
    unit: str,
    value: int,
    duration_ms: Optional[int] = None,
) -> int:
    """
    Compute the canonical bucket open timestamp (in broker epoch ms) for a source
    candle belonging to a custom timeframe.

    - Fixed intervals ('m', 'h'): floor(open_time_ms / duration_ms) * duration_ms
    - Multi-day ('D'): UTC calendar day grouped into n-day blocks from epoch day
    - Multi-week ('W'): Sunday-aligned FX week grouped into n-week blocks
    """
    if value < 1:
        raise ValueError(f"Timeframe value must be >= 1, got {value}.")

    if unit in ("m", "h"):
        step = duration_ms if isinstance(duration_ms, int) and duration_ms > 0 else (
            value * 60_000 if unit == "m" else value * 3_600_000
        )
        # Anchor intraday buckets to UTC midnight so intervals like 5h/7h/9h align cleanly per day
        if step < MS_PER_DAY:
            day_start_ms = (open_time_ms // MS_PER_DAY) * MS_PER_DAY
            offset = open_time_ms - day_start_ms
            return day_start_ms + (offset // step) * step
        return (open_time_ms // step) * step

    if isinstance(duration_ms, int) and duration_ms > 0:
        return (open_time_ms // duration_ms) * duration_ms

    if unit == "D":
        dt = datetime.fromtimestamp(open_time_ms / 1000.0, tz=timezone.utc)
        day_start = datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc)
        day_index = int(day_start.timestamp() * 1000) // MS_PER_DAY
        bucket_day_index = (day_index // value) * value
        return bucket_day_index * MS_PER_DAY

    if unit == "W":
        dt = datetime.fromtimestamp(open_time_ms / 1000.0, tz=timezone.utc)
        # Python weekday(): Monday=0..Sunday=6. MT5 FX weeks open Sunday 00:00 broker time.
        days_since_sunday = (dt.weekday() + 1) % 7
        week_start_ms = (
            int(datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc).timestamp() * 1000)
            - days_since_sunday * MS_PER_DAY
        )
        # Anchor to first Sunday after Unix epoch (1970-01-04 00:00:00 UTC = 3 * MS_PER_DAY)
        anchor_sunday = 3 * MS_PER_DAY
        week_index = (week_start_ms - anchor_sunday) // MS_PER_WEEK
        bucket_week_index = (week_index // value) * value
        return anchor_sunday + bucket_week_index * MS_PER_WEEK

    raise ValueError(f"Unsupported aggregation unit '{unit}'.")


def _extract_time_ms(bar: Dict[str, Any]) -> int:
    raw = bar.get("open_time_ms")
    if raw is None:
        raw = bar.get("time_ms")
    if raw is None:
        raw = bar.get("time")
    return int(raw)


def aggregate_ohlcv_candles(
    candles: Iterable[Dict[str, Any]],
    *,
    unit: str,
    value: int,
    duration_ms: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """
    Aggregate chronological source OHLCV bars into target custom timeframe bars.
    Handles both dict-shaped SQLite rows (`open_time_ms`, `tick_volume`, `real_volume`,
    `spread`) and minimal OHLCV dicts safely.
    """
    sorted_bars = sorted(candles, key=_extract_time_ms)
    if not sorted_bars:
        return []

    buckets: List[Dict[str, Any]] = []
    cur_bucket_ms: Optional[int] = None
    cur: Optional[Dict[str, Any]] = None

    for bar in sorted_bars:
        t_ms = _extract_time_ms(bar)
        bucket_ms = compute_bucket_start_ms(
            t_ms, unit=unit, value=value, duration_ms=duration_ms
        )
        o = float(bar["open"])
        h = float(bar["high"])
        l = float(bar["low"])
        c = float(bar["close"])
        tv = int(bar.get("tick_volume") or bar.get("volume") or 0)
        rv = int(bar.get("real_volume") or 0)
        sp = int(bar.get("spread") or 0)

        if cur is None or bucket_ms != cur_bucket_ms:
            cur_bucket_ms = bucket_ms
            cur = {
                "open_time_ms": bucket_ms,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "tick_volume": tv,
                "real_volume": rv,
                "spread": sp,
            }
            buckets.append(cur)
        else:
            if h > cur["high"]:
                cur["high"] = h
            if l < cur["low"]:
                cur["low"] = l
            cur["close"] = c
            cur["tick_volume"] += tv
            cur["real_volume"] += rv
            if sp > 0:
                cur["spread"] = sp

    return buckets


def select_optimal_source_timeframe(
    resolved_tf: Dict[str, Any],
    local_available_tfs: Sequence[str],
) -> Tuple[Optional[str], bool]:
    """
    Choose the most efficient MT5-native divisor for a custom timeframe.

    Returns `(source_tf, is_local)`:
    1. Coarsest exact divisor already stored in local SQLite (`is_local=True`)
    2. Otherwise coarsest MT5-native exact divisor from `candidate_sources` (`is_local=False`)
       so the importer fetches e.g. `1h` for `5h`, `D` for `2D`, `15m` for `45m`, and only
       falls back to `1m` when no coarser divisor divides the target interval.
    """
    candidates = list(resolved_tf.get("candidate_sources") or [])
    if not candidates:
        return None, False

    local_set = set(local_available_tfs)
    for cand in candidates:
        if cand in local_set:
            return cand, True

    return candidates[0], False


def estimate_source_multiplier(
    resolved_target: Dict[str, Any],
    source_duration_ms: Optional[int],
    source_unit: str,
) -> int:
    """
    Estimate how many source candles are needed per target custom candle so initial
    chart window queries return roughly the right number of bars.
    """
    target_dur = resolved_target.get("duration_ms")
    if (
        isinstance(target_dur, int)
        and target_dur > 0
        and isinstance(source_duration_ms, int)
        and source_duration_ms > 0
    ):
        return max(1, (target_dur + source_duration_ms - 1) // source_duration_ms)

    unit = str(resolved_target.get("unit") or "")
    value = int(resolved_target.get("value") or 1)
    if unit == "D":
        if source_unit == "D":
            return max(1, value)
        if isinstance(source_duration_ms, int) and source_duration_ms > 0:
            return max(1, int((value * MS_PER_DAY) // source_duration_ms))
    if unit == "W":
        if source_unit == "W":
            return max(1, value)
        if source_unit == "D":
            return max(1, value * 7)
        if isinstance(source_duration_ms, int) and source_duration_ms > 0:
            return max(1, int((value * MS_PER_WEEK) // source_duration_ms))
    return 1
