from datetime import datetime, timezone
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from data_manager import (
    CandleValidationError,
    CoverageSegmentView,
    DataManager,
    NormalizedCandle,
)
from timeframes import InvalidTimeframeError


def _ts_sec(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp())


def _ts_ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return _ts_sec(year, month, day, hour, minute) * 1000


class TestDataManager(unittest.TestCase):
    def setUp(self) -> None:
        self.dm = DataManager()

    def test_validation_rejects_malformed_candles_and_supports_strict_mode(self) -> None:
        now_ms = _ts_ms(2026, 11, 10, 12, 0)
        t_valid = _ts_sec(2026, 11, 10, 10, 0)

        bad_inputs = [
            {"time": 0, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},  # non-positive time
            {"time": -100, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
            {"time": t_valid, "open": float("nan"), "high": 1.2, "low": 1.0, "close": 1.15},
            {"time": t_valid, "open": 1.1, "high": float("inf"), "low": 1.0, "close": 1.15},
            {"time": t_valid, "open": 1.1, "high": 1.05, "low": 1.12, "close": 1.11},  # high < low
            {"time": t_valid, "open": 1.18, "high": 1.15, "low": 1.0, "close": 1.12},  # high < open
            {"time": t_valid, "open": 1.10, "high": 1.20, "low": 1.11, "close": 1.15},  # low > open
            {"time": t_valid, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "tick_volume": -5},
            {"time": t_valid, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "real_volume": -1},
            {"time": t_valid, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "spread": -2},
            # One valid bar with exact float precision
            {
                "time": t_valid,
                "open": 1.10123,
                "high": 1.10456,
                "low": 1.09987,
                "close": 1.10321,
                "tick_volume": 42,
                "real_volume": 0,
                "spread": 6,
            },
        ]

        res = self.dm.normalize_candles(bad_inputs, "1h", now_ms=now_ms, strict=False)
        self.assertEqual(res.input_count, 11)
        self.assertEqual(res.rejected_count, 10)
        self.assertEqual(res.valid_count, 1)
        c = res.candles[0]
        self.assertEqual(c.open_time_ms, t_valid * 1000)
        self.assertEqual(c.open, 1.10123)
        self.assertEqual(c.high, 1.10456)
        self.assertEqual(c.low, 1.09987)
        self.assertEqual(c.close, 1.10321)

        with self.assertRaises(CandleValidationError):
            self.dm.normalize_candles([bad_inputs[2]], "1h", now_ms=now_ms, strict=True)

    def test_normalization_sorts_deduplicates_and_maps_to_vela(self) -> None:
        t1 = _ts_sec(2026, 11, 10, 8, 0)
        t2 = _ts_sec(2026, 11, 10, 9, 0)
        t3 = _ts_sec(2026, 11, 10, 10, 0)
        now_ms = _ts_ms(2026, 11, 10, 12, 0)

        unsorted_with_dupes = [
            {"time": t3, "open": 1.3, "high": 1.4, "low": 1.2, "close": 1.35, "tick_volume": 30},
            {"time": t1, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "tick_volume": 10},
            {"time": t2, "open": 1.2, "high": 1.3, "low": 1.1, "close": 1.25, "tick_volume": 20, "real_volume": 500},
            {"time": t2, "open": 1.2, "high": 1.3, "low": 1.1, "close": 1.25, "tick_volume": 20},
        ]

        res = self.dm.normalize_candles(unsorted_with_dupes, "H1", now_ms=now_ms)
        self.assertEqual(res.canonical_timeframe, "1h")
        self.assertEqual(res.duplicate_count, 1)
        self.assertEqual([c.open_time_ms for c in res.candles], [t1 * 1000, t2 * 1000, t3 * 1000])

        vela = DataManager.to_vela_ohlcv(res.candles)
        self.assertEqual(
            vela[0],
            {"time": t1 * 1000, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "volume": 10},
        )
        # Positive real_volume takes precedence for Vela volume
        self.assertEqual(vela[1]["volume"], 500)

    def test_forming_candle_excluded_for_fixed_and_calendar_timeframes(self) -> None:
        # Fixed 15m: now = 10:20 -> 10:00 closed? Wait: 10:00 + 15m = 10:15 <= 10:20 (closed); 10:15 + 15m = 10:30 > 10:20 (forming)
        now_fixed_ms = _ts_ms(2026, 11, 10, 10, 20)
        fixed_res = self.dm.normalize_candles(
            [
                {"time": _ts_sec(2026, 11, 10, 10, 0), "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
                {"time": _ts_sec(2026, 11, 10, 10, 15), "open": 1.15, "high": 1.25, "low": 1.1, "close": 1.2},
                {"time": _ts_sec(2026, 11, 10, 10, 30), "open": 1.2, "high": 1.3, "low": 1.15, "close": 1.25},  # future
            ],
            "15m",
            now_ms=now_fixed_ms,
        )
        self.assertEqual(fixed_res.forming_excluded_count, 1)
        self.assertEqual(fixed_res.future_excluded_count, 1)
        self.assertEqual([c.open_time_ms for c in fixed_res.candles], [_ts_ms(2026, 11, 10, 10, 0)])

        # Calendar D: now = Nov 11 08:00 -> Nov 10 closed, Nov 11 forming
        now_day_ms = _ts_ms(2026, 11, 11, 8, 0)
        day_res = self.dm.normalize_candles(
            [
                {"time": _ts_sec(2026, 11, 10, 0, 0), "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
                {"time": _ts_sec(2026, 11, 11, 0, 0), "open": 1.15, "high": 1.25, "low": 1.1, "close": 1.2},
            ],
            "D",
            now_ms=now_day_ms,
        )
        self.assertEqual(day_res.forming_excluded_count, 1)
        self.assertEqual([c.open_time_ms for c in day_res.candles], [_ts_ms(2026, 11, 10, 0, 0)])

        # Calendar W: now = Wed 2026-11-11 -> Sun Nov 1 closed, Sun Nov 8 forming
        week_res = self.dm.normalize_candles(
            [
                {"time": _ts_sec(2026, 11, 1, 0, 0), "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
                {"time": _ts_sec(2026, 11, 8, 0, 0), "open": 1.15, "high": 1.25, "low": 1.1, "close": 1.2},
            ],
            "W",
            now_ms=now_day_ms,
        )
        self.assertEqual(week_res.forming_excluded_count, 1)
        self.assertEqual([c.open_time_ms for c in week_res.candles], [_ts_ms(2026, 11, 1, 0, 0)])

        # Calendar M: now = Nov 11 -> Oct 1 closed, Nov 1 forming
        month_res = self.dm.normalize_candles(
            [
                {"time": _ts_sec(2026, 10, 1, 0, 0), "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
                {"time": _ts_sec(2026, 11, 1, 0, 0), "open": 1.15, "high": 1.25, "low": 1.1, "close": 1.2},
            ],
            "M",
            now_ms=now_day_ms,
        )
        self.assertEqual(month_res.forming_excluded_count, 1)
        self.assertEqual([c.open_time_ms for c in month_res.candles], [_ts_ms(2026, 10, 1, 0, 0)])

    def test_invalid_timeframe_rejected_cleanly(self) -> None:
        with self.assertRaises(InvalidTimeframeError):
            self.dm.normalize_candles([], "NOT_A_TF")

    def test_readonly_coverage_and_incremental_fetch_planning(self) -> None:
        class MissingDBStub:
            def get_authoritative_coverage_segments(self, account_id, account_folder=None):
                raise FileNotFoundError("assets.sqlite missing")

        empty_segs = DataManager.load_verified_coverage_readonly(
            MissingDBStub(), "acct-1", symbol="EURUSD", timeframe="1h"
        )
        self.assertEqual(empty_segs, [])

        now_ms = _ts_ms(2026, 11, 10, 14, 0)
        full_plan = DataManager.plan_incremental_fetch("1h", empty_segs, now_ms=now_ms)
        self.assertEqual(full_plan.mode, "full_history")
        self.assertFalse(full_plan.has_existing_coverage)
        self.assertFalse(full_plan.is_complete_history)

        class PopulatedDBStub:
            def get_authoritative_coverage_segments(self, account_id, account_folder=None):
                return [
                    {
                        "segment_id": "seg-1",
                        "account_id": account_id,
                        "symbol_id": "sym-eu",
                        "symbol_name": "EURUSD",
                        "timeframe_id": "1h",
                        "range_start_ms": _ts_ms(2026, 11, 10, 8, 0),
                        "range_end_ms": _ts_ms(2026, 11, 10, 10, 0),
                        "bar_count": 3,
                        "is_complete_history": 1,
                    },
                    {
                        "segment_id": "seg-2",
                        "account_id": account_id,
                        "symbol_id": "sym-eu",
                        "symbol_name": "EURUSD",
                        "timeframe_id": "1h",
                        "range_start_ms": _ts_ms(2026, 11, 10, 12, 0),
                        "range_end_ms": _ts_ms(2026, 11, 10, 12, 0),
                        "bar_count": 1,
                        "is_complete_history": 0,
                    },
                ]

        loaded = DataManager.load_verified_coverage_readonly(
            PopulatedDBStub(), "acct-1", symbol="EURUSD", timeframe="H1"
        )
        self.assertEqual(len(loaded), 2)

        plan = DataManager.plan_incremental_fetch("1h", loaded, now_ms=now_ms)
        self.assertEqual(plan.mode, "incremental_forward")
        self.assertTrue(plan.has_existing_coverage)
        self.assertEqual(plan.covered_earliest_ms, _ts_ms(2026, 11, 10, 8, 0))
        self.assertEqual(plan.covered_latest_ms, _ts_ms(2026, 11, 10, 12, 0))
        self.assertEqual(plan.fetch_start_ms, _ts_ms(2026, 11, 10, 13, 0))
        self.assertEqual(len(plan.interior_gaps), 1)
        self.assertEqual(plan.interior_gaps[0].range_start_ms, _ts_ms(2026, 11, 10, 11, 0))
        self.assertEqual(plan.interior_gaps[0].range_end_ms, _ts_ms(2026, 11, 10, 12, 0))
        # Must remain incomplete when interior gap exists!
        self.assertFalse(plan.is_complete_history)

        # Ensure verified bars are not overwritten when filtering new bars
        candidates = [
            NormalizedCandle(_ts_ms(2026, 11, 10, 10, 0), 1.1, 1.2, 1.0, 1.15),  # already verified
            NormalizedCandle(_ts_ms(2026, 11, 10, 13, 0), 1.15, 1.25, 1.1, 1.2),  # genuinely new
        ]
        filtered = DataManager.filter_non_overlapping_candles(candidates, "1h", loaded)
        self.assertEqual(filtered.preserved_existing_count, 1)
        self.assertEqual([c.open_time_ms for c in filtered.new_candles], [_ts_ms(2026, 11, 10, 13, 0)])

    def test_gap_classification_with_and_without_session_schedule(self) -> None:
        # 2026-11-06 is Friday, 2026-11-08 is Sunday, 2026-11-11 is Wednesday.
        fx_schedule = {
            "sessions_by_weekday": {
                "mon": [("00:00", "24:00")],
                "tue": [("00:00", "24:00")],
                "wed": [("00:00", "24:00")],
                "thu": [("00:00", "24:00")],
                "fri": [("00:00", "22:00")],
                "sat": [],
                "sun": [("22:00", "24:00")],
            },
            "holidays": ["2026-11-11"],  # Simulated declared holiday on Wednesday
        }

        candles = [
            # Friday 21:00 -> Sunday 22:00 (weekend closure)
            NormalizedCandle(_ts_ms(2026, 11, 6, 21, 0), 1.1, 1.2, 1.0, 1.15),
            NormalizedCandle(_ts_ms(2026, 11, 8, 22, 0), 1.15, 1.2, 1.1, 1.16),
            NormalizedCandle(_ts_ms(2026, 11, 8, 23, 0), 1.15, 1.2, 1.1, 1.16),
            # Monday 00:00 -> Monday 02:00 (missing Monday 01:00 bar during active session)
            NormalizedCandle(_ts_ms(2026, 11, 9, 0, 0), 1.16, 1.2, 1.1, 1.17),
            NormalizedCandle(_ts_ms(2026, 11, 9, 2, 0), 1.17, 1.2, 1.1, 1.18),
        ]
        # Fill consecutive hourly bars from Monday 03:00 through Tuesday 23:00
        for offset_hr in range(1, 46):
            candles.append(
                NormalizedCandle(
                    _ts_ms(2026, 11, 9, 2, 0) + offset_hr * 3_600_000,
                    1.17,
                    1.2,
                    1.1,
                    1.18,
                )
            )
        # Skip declared holiday Wed 2026-11-11 and resume Thursday 00:00
        candles.append(NormalizedCandle(_ts_ms(2026, 11, 12, 0, 0), 1.19, 1.2, 1.1, 1.20))

        report = DataManager.analyze_coverage_gaps(
            candles,
            "1h",
            session_schedule=fx_schedule,
            is_complete_history=False,
        )
        self.assertTrue(report.schedule_available)
        self.assertFalse(report.is_complete_history)
        self.assertEqual(report.known_closure_count, 2)  # Weekend + Holiday
        self.assertEqual(report.unexplained_gap_count, 1)  # Monday 01:00 missing bar
        self.assertEqual(report.uncertain_gap_count, 0)
        self.assertEqual(
            [g.classification for g in report.gaps],
            ["known_market_closure", "unexplained_gap", "known_market_closure"],
        )

        # Without session_schedule -> must report uncertainty rather than inventing market hours
        uncertain_report = DataManager.analyze_coverage_gaps(
            candles,
            "1h",
            session_schedule=None,
            is_complete_history=False,
        )
        self.assertFalse(uncertain_report.schedule_available)
        self.assertEqual(uncertain_report.schedule_status, "unavailable")
        self.assertEqual(uncertain_report.uncertain_gap_count, 3)
        self.assertEqual(uncertain_report.known_closure_count, 0)
        self.assertEqual(uncertain_report.unexplained_gap_count, 0)

        # Insufficient schedule (no weekday windows) -> must also report uncertainty
        insufficient_report = DataManager.analyze_coverage_gaps(
            candles,
            "1h",
            session_schedule={"holidays": ["2026-11-11"]},
            is_complete_history=False,
        )
        self.assertFalse(insufficient_report.schedule_available)
        self.assertEqual(insufficient_report.schedule_status, "insufficient")
        self.assertEqual(insufficient_report.uncertain_gap_count, 3)

    def test_calendar_incremental_up_to_date_respects_forming_day(self) -> None:
        seg = CoverageSegmentView(
            segment_id="seg-d1",
            account_id="acct-1",
            symbol_id="sym-eu",
            symbol_name="EURUSD",
            timeframe_id="D",
            range_start_ms=_ts_ms(2026, 11, 1, 0, 0),
            range_end_ms=_ts_ms(2026, 11, 10, 0, 0),
            bar_count=8,
            is_complete_history=True,
        )
        # Nov 11 12:00: Nov 11 daily bar is still forming, so no closed new daily candle exists yet
        up_to_date = DataManager.plan_incremental_fetch(
            "D", [seg], now_ms=_ts_ms(2026, 11, 11, 12, 0)
        )
        self.assertEqual(up_to_date.mode, "up_to_date")
        self.assertFalse(up_to_date.needs_forward_fetch)
        self.assertTrue(up_to_date.is_complete_history)

        # Nov 12 00:00: Nov 11 daily bar is now closed -> incremental_forward needed
        needs_fetch = DataManager.plan_incremental_fetch(
            "D", [seg], now_ms=_ts_ms(2026, 11, 12, 0, 0)
        )
        self.assertEqual(needs_fetch.mode, "incremental_forward")
        self.assertTrue(needs_fetch.needs_forward_fetch)

    def test_weekend_closure_does_not_trigger_false_interior_gap_and_refresh_classification(self) -> None:
        fx_schedule = {
            "sessions_by_weekday": {
                "mon": [("00:00", "24:00")],
                "tue": [("00:00", "24:00")],
                "wed": [("00:00", "24:00")],
                "thu": [("00:00", "24:00")],
                "fri": [("00:00", "22:00")],
                "sat": [],
                "sun": [("22:00", "24:00")],
            },
        }
        # Two segments spanning Friday 21:00 -> Sunday 22:00 must NOT create an interior gap when session_schedule shows weekend closure
        fri_seg = CoverageSegmentView(
            segment_id="seg-fri",
            account_id="acct-1",
            symbol_id="sym-eu",
            symbol_name="EURUSD",
            timeframe_id="1h",
            range_start_ms=_ts_ms(2026, 11, 6, 10, 0),
            range_end_ms=_ts_ms(2026, 11, 6, 21, 0),
            bar_count=12,
            is_complete_history=True,
        )
        mon_seg = CoverageSegmentView(
            segment_id="seg-mon",
            account_id="acct-1",
            symbol_id="sym-eu",
            symbol_name="EURUSD",
            timeframe_id="1h",
            range_start_ms=_ts_ms(2026, 11, 8, 22, 0),
            range_end_ms=_ts_ms(2026, 11, 9, 5, 0),
            bar_count=8,
            is_complete_history=False,
        )
        plan = DataManager.plan_incremental_fetch(
            "1h", [fri_seg, mon_seg], now_ms=_ts_ms(2026, 11, 9, 8, 0), session_schedule=fx_schedule
        )
        self.assertEqual(plan.interior_gaps, ())
        self.assertTrue(plan.is_complete_history)

        # Up-to-date classification
        up_to_date = DataManager.classify_refresh_gap(
            "1h",
            stored_latest_ms=_ts_ms(2026, 11, 6, 21, 0),
            mt5_latest_closed_ms=_ts_ms(2026, 11, 6, 21, 0),
        )
        self.assertEqual(up_to_date.status, "up_to_date")

        # Incremental across weekend when MT5 range overlaps Friday 21:00 and bridges cleanly into Sunday/Monday (even without session schedule!)
        weekend_bridge_candles = [
            NormalizedCandle(_ts_ms(2026, 11, 6, 21, 0), 1.1, 1.2, 1.0, 1.15),
            NormalizedCandle(_ts_ms(2026, 11, 8, 22, 0), 1.15, 1.2, 1.1, 1.16),
            NormalizedCandle(_ts_ms(2026, 11, 8, 23, 0), 1.16, 1.2, 1.1, 1.17),
            NormalizedCandle(_ts_ms(2026, 11, 9, 0, 0), 1.17, 1.2, 1.1, 1.18),  # forming bar -> must exclude
        ]
        inc = DataManager.classify_refresh_gap(
            "1h",
            stored_latest_ms=_ts_ms(2026, 11, 6, 21, 0),
            mt5_latest_closed_ms=_ts_ms(2026, 11, 8, 23, 0),
            forming_open_time_ms=_ts_ms(2026, 11, 9, 0, 0),
            range_candles=weekend_bridge_candles,
        )
        self.assertEqual(inc.status, "incremental")
        self.assertEqual(inc.new_bars_count, 2)
        self.assertTrue(inc.overlap_verified)

        # Missing overlap anchor with unbridged gap triggers safe full replacement
        large = DataManager.classify_refresh_gap(
            "1h",
            stored_latest_ms=_ts_ms(2026, 11, 2, 10, 0),
            mt5_latest_closed_ms=_ts_ms(2026, 11, 9, 10, 0),
            forming_open_time_ms=_ts_ms(2026, 11, 9, 11, 0),
            range_candles=[
                NormalizedCandle(_ts_ms(2026, 11, 9, 8, 0), 1.1, 1.2, 1.0, 1.15),
                NormalizedCandle(_ts_ms(2026, 11, 9, 10, 0), 1.1, 1.2, 1.0, 1.15),
            ],
        )
        self.assertEqual(large.status, "large_gap")
        self.assertEqual(large.reason, "overlap_anchor_missing_unbridged_gap")


if __name__ == "__main__":
    unittest.main()
