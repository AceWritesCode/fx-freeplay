from pathlib import Path
from types import SimpleNamespace
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mt5_data_handler import (
    AccountIdentity,
    MT5AccountMismatchError,
    MT5ConnectionError,
    MT5DataHandler,
    MT5RateRetrievalError,
    MT5SymbolError,
    MT5TerminalDisconnectedError,
    MT5UnavailableError,
)
from timeframes import InvalidTimeframeError


class FakeMT5:
    def __init__(self) -> None:
        self.init_result = True
        self.init_exception = None
        self.init_calls = []
        self.shutdown_calls = 0
        self.terminal_obj = SimpleNamespace(connected=True)
        self.account_obj = SimpleNamespace(login=123456, server="Demo-Broker")
        self.last_error_value = (1, "Success")
        self.symbols = []
        self.symbol_select_map = {}
        self.symbol_info_map = {}
        self.copy_rates_handler = None
        self.copy_rates_calls = []
        self.copy_rates_range_handler = None
        self.copy_rates_range_calls = []

    def initialize(self, **kwargs):
        self.init_calls.append(kwargs)
        if self.init_exception is not None:
            raise self.init_exception
        return self.init_result

    def shutdown(self):
        self.shutdown_calls += 1

    def terminal_info(self):
        return self.terminal_obj

    def account_info(self):
        return self.account_obj

    def last_error(self):
        return self.last_error_value

    def symbols_get(self):
        return self.symbols

    def symbol_select(self, symbol, enable):
        return self.symbol_select_map.get(symbol, False)

    def symbol_info(self, symbol):
        return self.symbol_info_map.get(symbol)

    def copy_rates_from_pos(self, symbol, timeframe_enum, start_pos, count):
        self.copy_rates_calls.append((symbol, timeframe_enum, start_pos, count))
        if self.copy_rates_handler is None:
            return []
        return self.copy_rates_handler(symbol, timeframe_enum, start_pos, count)

    def copy_rates_range(self, symbol, timeframe_enum, date_from, date_to):
        self.copy_rates_range_calls.append((symbol, timeframe_enum, date_from, date_to))
        if self.copy_rates_range_handler is None:
            return []
        return self.copy_rates_range_handler(symbol, timeframe_enum, date_from, date_to)


def _bar(ts_sec: int, base: float = 1.1000) -> dict:
    return {
        "time": ts_sec,
        "open": base,
        "high": base + 0.0020,
        "low": base - 0.0010,
        "close": base + 0.0005,
        "tick_volume": 120,
        "spread": 8,
        "real_volume": 0,
    }


class TestMT5DataHandler(unittest.TestCase):
    def setUp(self) -> None:
        self.account = AccountIdentity(
            login=123456,
            server="Demo-Broker",
            exe_path="C:\\MT5\\terminal64.exe",
        )

    def test_missing_mt5_package_raises_typed_unavailable_error(self) -> None:
        def missing_factory():
            raise MT5UnavailableError("MT5_PACKAGE_UNAVAILABLE", "No MetaTrader5 package")

        handler = MT5DataHandler(self.account, mt5_factory=missing_factory)
        with self.assertRaises(MT5UnavailableError):
            handler.connect()

    def test_initialize_failure_raises_connection_error(self) -> None:
        fake = FakeMT5()
        fake.init_result = False
        fake.last_error_value = (-10003, "IPC initialize failed")
        handler = MT5DataHandler(self.account, mt5_module=fake)

        with self.assertRaises(MT5ConnectionError) as ctx:
            handler.connect()
        self.assertEqual(ctx.exception.code, "MT5_INITIALIZE_FAILED")
        self.assertEqual(ctx.exception.details["mt5_error_code"], -10003)

    def test_disconnected_terminal_rejected_and_shutdown_cleanly(self) -> None:
        fake = FakeMT5()
        fake.terminal_obj = SimpleNamespace(connected=False)
        handler = MT5DataHandler(self.account, mt5_module=fake)

        with self.assertRaises(MT5TerminalDisconnectedError):
            handler.connect()
        self.assertEqual(fake.shutdown_calls, 1)
        self.assertFalse(handler.is_initialized)

    def test_account_identity_mismatch_rejected(self) -> None:
        fake = FakeMT5()
        fake.account_obj = SimpleNamespace(login=999999, server="Demo-Broker")
        handler = MT5DataHandler(self.account, mt5_module=fake)

        with self.assertRaises(MT5AccountMismatchError) as ctx:
            handler.connect()
        self.assertEqual(ctx.exception.code, "MT5_ACCOUNT_MISMATCH")
        self.assertEqual(fake.shutdown_calls, 1)

        fake2 = FakeMT5()
        fake2.account_obj = SimpleNamespace(login=123456, server="Live-Server")
        handler2 = MT5DataHandler(self.account, mt5_module=fake2)
        with self.assertRaises(MT5AccountMismatchError):
            handler2.connect()

    def test_identity_reverified_before_every_data_request(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD.raw"] = True
        fake.symbol_info_map["EURUSD.raw"] = SimpleNamespace(name="EURUSD.raw", digits=5)
        handler = MT5DataHandler(self.account, mt5_module=fake)

        with handler:
            # Switch active terminal account mid-session before data call.
            fake.account_obj = SimpleNamespace(login=555555, server="Other-Server")
            with self.assertRaises(MT5AccountMismatchError):
                handler.discover_symbols()
            with self.assertRaises(MT5AccountMismatchError):
                handler.get_symbol_metadata("EURUSD.raw")
            with self.assertRaises(MT5AccountMismatchError):
                handler.fetch_historical_candles("EURUSD.raw", "1h")

        self.assertEqual(fake.shutdown_calls, 1)

    def test_symbol_discovery_and_metadata_preserve_exact_names_and_nulls(self) -> None:
        fake = FakeMT5()
        fake.symbols = [
            SimpleNamespace(
                name="EURUSD.raw",
                path="Forex\\Majors\\EURUSD.raw",
                description="Euro vs US Dollar",
                digits=5,
                currency_base="EUR",
                currency_profit="USD",
                visible=True,
                select=True,
            ),
            SimpleNamespace(
                name="BTCUSDm",
                path="Crypto\\BTCUSDm",
                digits=2,
            ),
        ]
        fake.symbol_select_map["EURUSD.raw"] = True
        fake.symbol_info_map["EURUSD.raw"] = SimpleNamespace(
            name="EURUSD.raw",
            path="Forex\\Majors\\EURUSD.raw",
            description="Euro vs US Dollar",
            digits=5,
            point=0.00001,
            trade_tick_size=0.00001,
            trade_contract_size=100000.0,
            spread=4,
            currency_base="EUR",
            currency_profit="USD",
            # Deliberately omit trade_tick_value, volume_min, session_deals to verify None is preserved.
        )

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            discovered = handler.discover_symbols()
            self.assertEqual([s.name for s in discovered], ["EURUSD.raw", "BTCUSDm"])
            self.assertEqual(discovered[0].category, "Forex")
            self.assertEqual(discovered[0].sub_category, "Majors")

            meta = handler.get_symbol_metadata("EURUSD.raw")
            self.assertEqual(meta.name, "EURUSD.raw")
            self.assertEqual(meta.digits, 5)
            self.assertEqual(meta.point, 0.00001)
            self.assertEqual(meta.contract_size, 100000.0)
            self.assertIsNone(meta.tick_value)
            self.assertIsNone(meta.volume_min)
            self.assertIsNone(meta.session_deals)

    def test_symbol_selection_failure_raises_typed_error(self) -> None:
        fake = FakeMT5()
        fake.last_error_value = (-1, "Unknown symbol")
        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            with self.assertRaises(MT5SymbolError) as ctx:
                handler.get_symbol_metadata("NOPE.sym")
            self.assertEqual(ctx.exception.code, "MT5_SYMBOL_SELECT_FAILED")

    def test_timeframe_validation_rejects_invalid_and_custom_before_mt5_call(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            for bad_tf in ("45m", "7m", "1M", "INVALID", "99x"):
                with self.subTest(bad_tf=bad_tf):
                    with self.assertRaises(InvalidTimeframeError):
                        handler.fetch_historical_candles("EURUSD", bad_tf)
        self.assertEqual(fake.copy_rates_calls, [])

    def test_chunked_retrieval_starts_at_pos_1_dedups_and_completes(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True

        # Return 3 bars per chunk, overlapping by 1 timestamp on chunk 2, then 2 bars (partial final chunk).
        t0 = 1_700_000_000
        step = 3600
        chunk_1 = [_bar(t0 + 4 * step), _bar(t0 + 5 * step), _bar(t0 + 6 * step)]
        chunk_2 = [_bar(t0 + 2 * step), _bar(t0 + 3 * step), _bar(t0 + 4 * step)]  # overlaps t0+4*step
        chunk_3 = [_bar(t0 + 0 * step), _bar(t0 + 1 * step)]  # < chunk_size=3 -> complete

        def handler_fn(symbol, tf_enum, start_pos, count):
            if start_pos == 1:
                return chunk_1
            if start_pos == 4:
                return chunk_2
            if start_pos == 7:
                return chunk_3
            return []

        fake.copy_rates_handler = handler_fn

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            result = handler.fetch_historical_candles("EURUSD", "H1", chunk_size=3, max_chunks=10)

        self.assertEqual(result.canonical_timeframe, "1h")
        self.assertEqual(result.mt5_enum, 16385)
        self.assertEqual([c[2] for c in fake.copy_rates_calls], [1, 4, 7])
        self.assertTrue(result.is_complete_history)
        self.assertFalse(result.safety_ceiling_reached)
        self.assertEqual(result.end_reason, "partial_final_chunk")
        self.assertEqual(result.chunks_fetched, 3)
        self.assertEqual(result.duplicate_bars_skipped, 1)
        self.assertEqual([c.time for c in result.candles], [t0 + i * step for i in range(7)])

    def test_terminal_cache_exhaustion_after_chunk_1_completes_cleanly(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        t0 = 1_700_000_000

        def handler_fn(symbol, tf_enum, start_pos, count):
            if start_pos == 1:
                return [_bar(t0 + 60), _bar(t0 + 120)]
            fake.last_error_value = (-1, "Terminal: Call failed")
            return None

        fake.copy_rates_handler = handler_fn

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            result = handler.fetch_historical_candles("EURUSD", "1m", chunk_size=2, max_chunks=5)

        self.assertTrue(result.is_complete_history)
        self.assertEqual(result.end_reason, "terminal_cache_exhausted")
        self.assertEqual(len(result.candles), 2)

    def test_initial_none_or_mid_pagination_error_raises_rate_retrieval_error(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        fake.last_error_value = (-6, "Authorization failed")
        fake.copy_rates_handler = lambda *args: None

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            with self.assertRaises(MT5RateRetrievalError) as ctx:
                handler.fetch_historical_candles("EURUSD", "1h", chunk_size=10)
            self.assertEqual(ctx.exception.code, "MT5_INITIAL_RATES_FAILED")
            # Non-transient auth error must fail immediately without retrying.
            self.assertEqual(len(fake.copy_rates_calls), 1)

        # Transient cold-timeframe failure on initial chunk must retry and succeed once history syncs.
        t_retry = 1_700_050_000
        fake_retry = FakeMT5()
        fake_retry.symbol_select_map["BTCUSD.sc"] = True
        attempt_counter = {"n": 0}

        def retry_handler(symbol, tf_enum, start_pos, count):
            attempt_counter["n"] += 1
            if attempt_counter["n"] == 1:
                fake_retry.last_error_value = (-10005, "IPC timeout")
                return None
            return [_bar(t_retry), _bar(t_retry + 86400)]

        fake_retry.copy_rates_handler = retry_handler
        with MT5DataHandler(self.account, mt5_module=fake_retry) as handler_retry:
            ret = handler_retry.fetch_historical_candles(
                "BTCUSD.sc",
                "1d",
                chunk_size=10,
                initial_chunk_retries=2,
                initial_retry_delay_s=0.0,
            )
        self.assertEqual(attempt_counter["n"], 2)
        self.assertEqual(len(ret.candles), 2)

        # Real non-exhaustion error mid-pagination must raise rather than pretending complete.
        t0 = 1_700_000_000
        fake2 = FakeMT5()
        fake2.symbol_select_map["EURUSD"] = True

        def mid_err_handler(symbol, tf_enum, start_pos, count):
            if start_pos == 1:
                return [_bar(t0), _bar(t0 + 3600)]
            fake2.last_error_value = (-2, "Invalid parameter or timeout")
            return None

        fake2.copy_rates_handler = mid_err_handler
        with MT5DataHandler(self.account, mt5_module=fake2) as handler2:
            with self.assertRaises(MT5RateRetrievalError) as ctx2:
                handler2.fetch_historical_candles("EURUSD", "1h", chunk_size=2)
            self.assertEqual(ctx2.exception.code, "MT5_CHUNK_RATES_FAILED")

    def test_safety_ceiling_marks_history_incomplete(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        t0 = 1_700_100_000

        def infinite_chunks(symbol, tf_enum, start_pos, count):
            base_idx = 100 - start_pos
            return [_bar(t0 + (base_idx - 1) * 3600), _bar(t0 + base_idx * 3600)]

        fake.copy_rates_handler = infinite_chunks

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            result = handler.fetch_historical_candles(
                "EURUSD",
                "1h",
                chunk_size=2,
                max_chunks=3,
            )

        self.assertFalse(result.is_complete_history)
        self.assertTrue(result.safety_ceiling_reached)
        self.assertEqual(result.end_reason, "safety_ceiling_reached")
        self.assertIsNotNone(result.incomplete_reason)
        self.assertEqual(result.chunks_fetched, 3)

    def test_start_pos_zero_rejected(self) -> None:
        fake = FakeMT5()
        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            with self.assertRaises(ValueError):
                handler.fetch_historical_candles("EURUSD", "1h", start_pos=0)

    def test_empty_initial_history_and_incremental_boundary_stop(self) -> None:
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        fake.copy_rates_handler = lambda *args: []

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            empty_res = handler.fetch_historical_candles("EURUSD", "1h", chunk_size=10)
        self.assertTrue(empty_res.is_complete_history)
        self.assertEqual(empty_res.end_reason, "no_history_available")
        self.assertEqual(empty_res.candles, ())

        # Stop when chunk reaches caller-provided incremental boundary (older verified bar).
        t0 = 1_700_000_000
        fake2 = FakeMT5()
        fake2.symbol_select_map["EURUSD"] = True
        fake2.copy_rates_handler = lambda *args: [_bar(t0), _bar(t0 + 3600), _bar(t0 + 7200)]

        with MT5DataHandler(self.account, mt5_module=fake2) as handler2:
            inc_res = handler2.fetch_historical_candles(
                "EURUSD",
                "1h",
                chunk_size=3,
                max_chunks=5,
                oldest_open_time_ms=t0 * 1000,
            )
        self.assertFalse(inc_res.is_complete_history)
        self.assertEqual(inc_res.end_reason, "reached_incremental_boundary")
        self.assertEqual(inc_res.chunks_fetched, 1)

    def test_probe_latest_bars_and_fetch_rates_range(self) -> None:
        t_closed = 1_700_000_000
        t_forming = t_closed + 300
        fake = FakeMT5()
        fake.symbol_select_map["EURUSD"] = True
        fake.copy_rates_handler = lambda sym, tf, pos, cnt: (
            [_bar(t_forming)] if pos == 0 else [_bar(t_closed)]
        )
        fake.copy_rates_range_handler = lambda sym, tf, d1, d2: [
            _bar(t_closed - 300),
            _bar(t_closed),
            _bar(t_closed),  # duplicate safely skipped
        ]

        with MT5DataHandler(self.account, mt5_module=fake) as handler:
            probe = handler.probe_latest_bars("EURUSD", "5m")
            self.assertEqual(probe.latest_closed_open_time_ms, t_closed * 1000)
            self.assertEqual(probe.forming_open_time_ms, t_forming * 1000)

            rng = handler.fetch_rates_range(
                "EURUSD", "5m", (t_closed - 300) * 1000, t_closed * 1000
            )
            self.assertEqual([c.time for c in rng.candles], [t_closed - 300, t_closed])
            self.assertEqual(rng.duplicate_bars_skipped, 1)
            self.assertEqual(rng.end_reason, "range_retrieved")

            fake.copy_rates_range_handler = lambda *args: None
            fake.last_error_value = (-2, "Range error")
            with self.assertRaises(MT5RateRetrievalError) as ctx:
                handler.fetch_rates_range(
                    "EURUSD", "5m", (t_closed - 300) * 1000, t_closed * 1000
                )
            self.assertEqual(ctx.exception.code, "MT5_RANGE_RATES_FAILED")


if __name__ == "__main__":
    unittest.main()
