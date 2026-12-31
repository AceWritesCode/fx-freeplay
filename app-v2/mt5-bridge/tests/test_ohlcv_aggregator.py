import os
import sys
import unittest
from datetime import datetime, timezone

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from ohlcv_aggregator import (
    MS_PER_DAY,
    aggregate_ohlcv_candles,
    compute_bucket_start_ms,
    estimate_source_multiplier,
    select_optimal_source_timeframe,
)
from timeframes import TimeframeService


def _utc_ms(y, m, d, hh=0, mm=0):
    return int(datetime(y, m, d, hh, mm, tzinfo=timezone.utc).timestamp() * 1000)


class TestOhlcvAggregator(unittest.TestCase):
    def test_select_optimal_source_prefers_coarsest_local_then_coarsest_native(self):
        tf_5h = TimeframeService.resolve("5h")
        src, is_local = select_optimal_source_timeframe(tf_5h, [])
        self.assertEqual((src, is_local), ("1h", False))

        src, is_local = select_optimal_source_timeframe(tf_5h, ["1m", "30m"])
        self.assertEqual((src, is_local), ("30m", True))

        tf_45m = TimeframeService.resolve("45m")
        src, is_local = select_optimal_source_timeframe(tf_45m, ["15m", "1m"])
        self.assertEqual((src, is_local), ("15m", True))

        tf_2d = TimeframeService.resolve("2D")
        src, is_local = select_optimal_source_timeframe(tf_2d, ["1h"])
        self.assertEqual((src, is_local), ("1h", True))
        src, is_local = select_optimal_source_timeframe(tf_2d, [])
        self.assertEqual((src, is_local), ("D", False))

        tf_7m = TimeframeService.resolve("7m")
        src, is_local = select_optimal_source_timeframe(tf_7m, [])
        self.assertEqual((src, is_local), ("1m", False))

    def test_aggregate_45m_from_15m_bars(self):
        base = _utc_ms(2026, 5, 1, 0, 0)
        m15 = 15 * 60_000
        source = [
            {"open_time_ms": base + 0 * m15, "open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "tick_volume": 10, "real_volume": 1, "spread": 2},
            {"open_time_ms": base + 1 * m15, "open": 101.0, "high": 105.0, "low": 100.0, "close": 104.0, "tick_volume": 20, "real_volume": 2, "spread": 3},
            {"open_time_ms": base + 2 * m15, "open": 104.0, "high": 104.5, "low": 98.5, "close": 103.0, "tick_volume": 15, "real_volume": 3, "spread": 2},
            {"open_time_ms": base + 3 * m15, "open": 103.0, "high": 106.0, "low": 102.0, "close": 105.0, "tick_volume": 30, "real_volume": 4, "spread": 1},
        ]
        agg = aggregate_ohlcv_candles(source, unit="m", value=45, duration_ms=45 * 60_000)
        self.assertEqual(len(agg), 2)
        self.assertEqual(agg[0]["open_time_ms"], base)
        self.assertEqual(agg[0]["open"], 100.0)
        self.assertEqual(agg[0]["high"], 105.0)
        self.assertEqual(agg[0]["low"], 98.5)
        self.assertEqual(agg[0]["close"], 103.0)
        self.assertEqual(agg[0]["tick_volume"], 45)
        self.assertEqual(agg[0]["real_volume"], 6)
        self.assertEqual(agg[1]["open_time_ms"], base + 3 * m15)
        self.assertEqual(agg[1]["close"], 105.0)
        self.assertEqual(agg[1]["tick_volume"], 30)

    def test_aggregate_2d_groups_consecutive_days_deterministically(self):
        d0 = _utc_ms(2026, 5, 1)
        b0 = compute_bucket_start_ms(d0, unit="D", value=2)
        b1 = compute_bucket_start_ms(d0 + MS_PER_DAY, unit="D", value=2)
        b2 = compute_bucket_start_ms(d0 + 2 * MS_PER_DAY, unit="D", value=2)
        self.assertEqual(len({b0, b1, b2}), 2)

        source = [
            {"open_time_ms": b0, "open": 10, "high": 12, "low": 9, "close": 11, "tick_volume": 100},
            {"open_time_ms": b0 + MS_PER_DAY, "open": 11, "high": 15, "low": 10, "close": 14, "tick_volume": 200},
            {"open_time_ms": b0 + 2 * MS_PER_DAY, "open": 14, "high": 16, "low": 13, "close": 15, "tick_volume": 300},
        ]
        agg = aggregate_ohlcv_candles(source, unit="D", value=2)
        self.assertEqual(len(agg), 2)
        self.assertEqual(agg[0]["open"], 10.0)
        self.assertEqual(agg[0]["high"], 15.0)
        self.assertEqual(agg[0]["low"], 9.0)
        self.assertEqual(agg[0]["close"], 14.0)
        self.assertEqual(agg[0]["tick_volume"], 300)

    def test_aggregate_2w_aligns_sunday_fx_weeks(self):
        # Sunday 2026-05-03
        sun1 = _utc_ms(2026, 5, 3)
        wed1 = _utc_ms(2026, 5, 6)
        sun2 = _utc_ms(2026, 5, 10)
        b_sun1 = compute_bucket_start_ms(sun1, unit="W", value=2)
        b_wed1 = compute_bucket_start_ms(wed1, unit="W", value=2)
        self.assertEqual(b_sun1, b_wed1)
        b_sun2 = compute_bucket_start_ms(sun2, unit="W", value=2)
        self.assertIn(b_sun2 - b_sun1, (0, 14 * MS_PER_DAY))

    def test_estimate_source_multiplier(self):
        tf_5h = TimeframeService.resolve("5h")
        self.assertEqual(estimate_source_multiplier(tf_5h, 3_600_000, "h"), 5)
        tf_2d = TimeframeService.resolve("2D")
        self.assertEqual(estimate_source_multiplier(tf_2d, None, "D"), 2)
        tf_3w = TimeframeService.resolve("3W")
        self.assertEqual(estimate_source_multiplier(tf_3w, None, "D"), 21)


if __name__ == "__main__":
    unittest.main()
