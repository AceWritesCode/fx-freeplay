import os
import sys
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
BRIDGE_DIR = os.path.dirname(TESTS_DIR)
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db.account_db import AccountDatabaseManager
from db.environment_db import EnvironmentDatabaseManager
from db.ids import make_account_folder, make_account_id, make_source_id, make_symbol_id
from mt5_live_stream import LiveTickStreamWorker


class _Tick:
    def __init__(self, bid: float, ask: float, time_msc: int) -> None:
        self.bid = bid
        self.ask = ask
        self.time_msc = time_msc


class _SymInfo:
    def __init__(self, digits: int = 5, point: float = 0.00001) -> None:
        self.digits = digits
        self.point = point


class _FakeMT5Chart:
    def __init__(self) -> None:
        self.ticks = {}
        self.rates = {}
        self.tick_calls = {}
        self.rate_calls = {}

    def initialize(self, path=None) -> bool:
        return True

    def shutdown(self) -> None:
        return None

    def terminal_info(self):
        return object()

    def symbol_select(self, symbol: str, enable: bool = True) -> bool:
        return True

    def symbol_info(self, symbol: str):
        return _SymInfo()

    def symbol_info_tick(self, symbol: str):
        self.tick_calls[symbol] = self.tick_calls.get(symbol, 0) + 1
        return self.ticks.get(symbol)

    def copy_rates_from_pos(self, symbol: str, mt5_enum: int, start_pos: int, count: int):
        key = (symbol, mt5_enum)
        self.rate_calls[key] = self.rate_calls.get(key, 0) + 1
        return list(self.rates.get(key, []))


class TestLiveChartStreamPhase1(unittest.TestCase):
    def test_multi_timeframe_single_symbol_tick_sharing_and_rollover(self) -> None:
        mt5 = _FakeMT5Chart()
        events = []
        # 1m aligned: 1700000100_000, 5m aligned: 1700000100_000 (same start, 1m closes at 1700000160_000)
        mt5.ticks["EURUSD"] = _Tick(1.1005, 1.1007, 1_700_000_120_000)
        mt5.rates[("EURUSD", 1)] = [
            {"time": 1_700_000_040, "open": 1.1000, "high": 1.1004, "low": 1.0998, "close": 1.1002, "tick_volume": 42, "real_volume": 0, "spread": 2},
            {"time": 1_700_000_100, "open": 1.1002, "high": 1.1006, "low": 1.1001, "close": 1.1005, "tick_volume": 17, "real_volume": 0, "spread": 2},
        ]
        mt5.rates[("EURUSD", 5)] = [
            {"time": 1_699_999_800, "open": 1.0990, "high": 1.1004, "low": 1.0988, "close": 1.1000, "tick_volume": 120, "real_volume": 0, "spread": 2},
            {"time": 1_700_000_100, "open": 1.1000, "high": 1.1006, "low": 1.0998, "close": 1.1005, "tick_volume": 65, "real_volume": 0, "spread": 2},
        ]

        worker = LiveTickStreamWorker(exe_path="C:\\MT5\\terminal64.exe", mt5_module=mt5, emit_fn=events.append)
        # 3 charts, 2 timeframes on 1 unique symbol (EURUSD 1m x2 + EURUSD 5m x1)
        worker.apply_command({
            "cmd": "set_chart_streams",
            "streams": [
                {"symbol": "EURUSD", "timeframe": "1m"},
                {"symbol": "EURUSD", "timeframe": "1m"},
                {"symbol": "EURUSD", "timeframe": "5m"},
            ],
        })
        worker.poll_once()

        # Exactly 1 symbol_info_tick call for EURUSD, and 1 chart_head per unique (symbol, tf)
        self.assertEqual(mt5.tick_calls.get("EURUSD"), 1)
        head_events = [e for e in events if e.get("type") == "chart_head"]
        self.assertEqual(len(head_events), 2)
        self.assertEqual({e["timeframe"] for e in head_events}, {"1m", "5m"})
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 1)), 1)
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 5)), 1)

        # Intra-bar tick: 1 symbol_info_tick call, ZERO copy_rates_from_pos calls!
        events.clear()
        mt5.ticks["EURUSD"] = _Tick(1.1008, 1.1010, 1_700_000_140_000)
        worker.poll_once()
        self.assertEqual(mt5.tick_calls.get("EURUSD"), 2)
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 1)), 1)
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 5)), 1)
        tick_events = [e for e in events if e.get("type") == "ticks"]
        self.assertEqual(len(tick_events), 1)
        self.assertEqual(tick_events[0]["items"][0]["bid"], 1.1008)

        # 1m rollover at 1_700_000_160_100 (still inside 5m bar [1700000100..1700000400)):
        # Only 1m queries copy_rates_from_pos for closed_bar; 5m does NOT!
        events.clear()
        mt5.ticks["EURUSD"] = _Tick(1.1011, 1.1013, 1_700_000_160_100)
        mt5.rates[("EURUSD", 1)] = [
            {"time": 1_700_000_100, "open": 1.1002, "high": 1.1009, "low": 1.1001, "close": 1.1008, "tick_volume": 35, "real_volume": 0, "spread": 2},
            {"time": 1_700_000_160, "open": 1.1008, "high": 1.1011, "low": 1.1008, "close": 1.1011, "tick_volume": 3, "real_volume": 0, "spread": 2},
        ]
        worker.poll_once()
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 1)), 2)
        self.assertEqual(mt5.rate_calls.get(("EURUSD", 5)), 1)
        bar_events = [e for e in events if e.get("type") == "chart_bar"]
        self.assertEqual(len(bar_events), 1)
        self.assertEqual(bar_events[0]["timeframe"], "1m")
        self.assertEqual(bar_events[0]["closed_bar"]["open_time_ms"], 1_700_000_100_000)

        # Removing 1m keeps 5m intact without re-emitting 5m chart_head
        events.clear()
        worker.apply_command({
            "cmd": "set_chart_streams",
            "streams": [{"symbol": "EURUSD", "timeframe": "5m"}],
        })
        mt5.ticks["EURUSD"] = _Tick(1.1012, 1.1014, 1_700_000_170_000)
        worker.poll_once()
        self.assertEqual([e for e in events if e.get("type") == "chart_head"], [])
        self.assertEqual(len([e for e in events if e.get("type") == "ticks"]), 1)

    def test_upsert_live_closed_candle_preserves_history_and_coverage(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            env_mgr = EnvironmentDatabaseManager(data_root=tmpdir)
            env_mgr.initialize()
            acct_mgr = AccountDatabaseManager(data_root=tmpdir)

            account_id = make_account_id("Broker-Live", 12345)
            folder = make_account_folder("Broker-Live", 12345)
            source_id = make_source_id(account_id, "mt5")
            symbol_id = make_symbol_id(account_id, source_id, "EURUSD")

            env_mgr.register_account("Broker-Live", 12345)
            acct_mgr.initialize_account_databases("Broker-Live", 12345)
            acct_mgr.upsert_symbols_and_metadata(
                account_id,
                folder,
                source_id,
                [{"name": "EURUSD", "digits": 5, "point": 0.00001}],
            )
            acct_mgr.ensure_ohlcv_db(account_id, folder, "1m")

            # Seed one verified historical candle via staging + promotion
            acct_mgr.begin_import_operation(
                folder,
                source_id,
                "initial_import",
                symbol_id=symbol_id,
                symbol_name="EURUSD",
                timeframe_id="1m",
                import_id="imp_hist_1",
            )
            acct_mgr.stage_ohlcv_candles(
                account_id,
                folder,
                "1m",
                "imp_hist_1",
                symbol_id,
                [
                    {
                        "open_time_ms": 1_700_000_000_000,
                        "open": 1.1000,
                        "high": 1.1005,
                        "low": 1.0995,
                        "close": 1.1002,
                        "tick_volume": 40,
                        "real_volume": 0,
                        "spread": 2,
                    }
                ],
            )
            acct_mgr.promote_staged_ohlcv(
                account_id,
                folder,
                "1m",
                "imp_hist_1",
                symbol_id,
                is_complete_history=True,
            )
            acct_mgr.coalesce_verified_coverage(
                account_id,
                folder,
                symbol_id,
                "1m",
                is_complete_history=True,
                import_id="imp_hist_1",
            )

            # Attempt to upsert a live candle at the historical timestamp -> MUST NOT overwrite
            res_dup = acct_mgr.upsert_live_closed_candle(
                account_id,
                "EURUSD",
                "1m",
                {
                    "open_time_ms": 1_700_000_000_000,
                    "open": 9.9999,
                    "high": 9.9999,
                    "low": 9.9999,
                    "close": 9.9999,
                    "tick_volume": 1,
                },
                account_folder=folder,
            )
            self.assertEqual(res_dup["inserted"], False)
            self.assertEqual(res_dup["preexisting"], True)

            # Upsert a new live closed candle -> MUST insert and preserve is_complete_history=True
            res_new = acct_mgr.upsert_live_closed_candle(
                account_id,
                "EURUSD",
                "1m",
                {
                    "open_time_ms": 1_700_000_060_000,
                    "open": 1.1002,
                    "high": 1.1009,
                    "low": 1.1001,
                    "close": 1.1007,
                    "tick_volume": 35,
                    "spread": 2,
                },
                account_folder=folder,
            )
            self.assertEqual(res_new["inserted"], True)
            self.assertEqual(res_new["bar_count"], 2)
            self.assertEqual(res_new["range_end_ms"], 1_700_000_060_000)

            q = acct_mgr.query_candle_range(account_id, "EURUSD", "1m", account_folder=folder)
            self.assertEqual(q["bar_count"], 2)
            self.assertEqual(q["candles"][0]["open"], 1.1000)  # Historical untouched!
            self.assertEqual(q["candles"][1]["tick_volume"], 35)


if __name__ == "__main__":
    unittest.main()
