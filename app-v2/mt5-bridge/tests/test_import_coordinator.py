from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import AccountDatabaseManager, EnvironmentDatabaseManager
from db.ids import make_account_folder, make_account_id
from import_coordinator import (
    ConcurrentImportError,
    ImportCoordinator,
    ImportCoordinatorError,
    ImportProgressEvent,
    ImportRequest,
    InvalidImportRequestError,
)


def _sec(year: int, month: int, day: int, hour: int = 0) -> int:
    return int(datetime(year, month, day, hour, 0, tzinfo=timezone.utc).timestamp())


def _bar(ts_sec: int, price: float = 1.1000) -> dict:
    return {
        "time": ts_sec,
        "open": price,
        "high": price + 0.0020,
        "low": price - 0.0010,
        "close": price + 0.0005,
        "tick_volume": 100,
        "spread": 5,
        "real_volume": 0,
    }


class MockMT5:
    def __init__(self, *, login: int = 123456, server: str = "Demo-Server") -> None:
        self.terminal_obj = SimpleNamespace(
            connected=True,
            data_path="C:\\MT5\\Data",
            name="MetaTrader 5",
        )
        self.account_obj = SimpleNamespace(
            login=login,
            server=server,
            company="Demo Corp",
            name="Demo User",
            currency="USD",
            leverage=100,
            trade_mode=0,
        )
        self.symbols = [
            SimpleNamespace(
                name="EURUSD.raw",
                path="Forex\\Majors\\EURUSD.raw",
                description="Euro vs US Dollar Raw",
                visible=True,
                select=True,
                trade_mode=4,
            ),
            SimpleNamespace(
                name="GBPUSD.raw",
                path="Forex\\Majors\\GBPUSD.raw",
                description="Pound vs US Dollar Raw",
                visible=True,
                select=True,
                trade_mode=4,
            ),
        ]
        self.symbol_info_map = {
            "EURUSD.raw": SimpleNamespace(
                name="EURUSD.raw",
                path="Forex\\Majors\\EURUSD.raw",
                description="Euro vs US Dollar Raw",
                digits=5,
                point=0.00001,
                trade_tick_size=0.00001,
                trade_tick_value=1.0,
                trade_contract_size=100000.0,
                spread=4,
                currency_base="EUR",
                currency_profit="USD",
                currency_margin="EUR",
                volume_min=0.01,
                volume_max=100.0,
                volume_step=0.01,
                trade_stops_level=0,
            ),
            "GBPUSD.raw": SimpleNamespace(
                name="GBPUSD.raw",
                path="Forex\\Majors\\GBPUSD.raw",
                digits=5,
                point=0.00001,
            ),
        }
        self.copy_rates_handler = lambda sym, tf, pos, count: []
        self.copy_rates_calls = []
        self.last_error_value = (1, "OK")
        self.shutdown_calls = 0

    def initialize(self, **kwargs):
        return True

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
        return symbol in self.symbol_info_map

    def symbol_info(self, symbol):
        return self.symbol_info_map.get(symbol)

    def copy_rates_from_pos(self, symbol, tf_enum, start_pos, count):
        self.copy_rates_calls.append((symbol, tf_enum, start_pos, count))
        return self.copy_rates_handler(symbol, tf_enum, start_pos, count)


class TestImportCoordinator(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = self._tmp.name
        self.exe_path = "C:\\Program Files\\MetaTrader 5\\terminal64.exe"
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.account_db = AccountDatabaseManager(data_root=self.data_root)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _make_coord(self, mt5_mock: MockMT5) -> ImportCoordinator:
        return ImportCoordinator(
            data_root=self.data_root,
            environment_db=self.env_db,
            account_db=self.account_db,
            mt5_module=mt5_mock,
        )

    def test_invalid_import_request_rejected_before_db_or_mt5(self) -> None:
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path="", login=123456, server="Demo", symbol="EURUSD", timeframe="1h")
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path=self.exe_path, login=0, server="Demo", symbol="EURUSD", timeframe="1h")
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path=self.exe_path, login=123, server="  ", symbol="EURUSD", timeframe="1h")
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path=self.exe_path, login=123, server="Demo", symbol=" ", timeframe="1h")
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path=self.exe_path, login=123, server="Demo", symbol="EURUSD", timeframe="45m")
        with self.assertRaises(InvalidImportRequestError):
            ImportRequest(exe_path=self.exe_path, login=123, server="Demo", symbol="EURUSD", timeframe="1h", chunk_size=50001)
        self.assertFalse(os.path.exists(self.env_db.db_path))

    def test_account_identity_mismatch_stops_at_checking_account(self) -> None:
        mt5 = MockMT5(login=999999, server="Wrong-Server")
        coord = self._make_coord(mt5)
        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req)
        self.assertEqual(ctx.exception.stage, "checking_account")
        self.assertEqual(ctx.exception.code, "MT5_ACCOUNT_MISMATCH")

    def test_active_account_inconsistency_blocks_import(self) -> None:
        self.env_db.initialize()
        # Break environment_state integrity: set active_account_id without backing account DBs
        t_row = self.env_db.register_terminal(self.exe_path, data_path="C:\\MT5\\Data")
        acct = self.env_db.register_account("Demo-Server", 123456, terminal_id=t_row["terminal_id"])
        self.env_db.set_active_state(
            active_account_id=acct["account_id"],
            active_terminal_id=t_row["terminal_id"],
        )
        # validate_active_consistency fails because sources/assets are missing for active_account_id
        mt5 = MockMT5(login=123456, server="Demo-Server")
        coord = self._make_coord(mt5)
        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req)
        self.assertEqual(ctx.exception.stage, "checking_account")
        self.assertEqual(ctx.exception.code, "ACTIVE_ACCOUNT_INCONSISTENCY")

    def test_corrupted_account_db_and_recovery_reconciliation_failure(self) -> None:
        mt5 = MockMT5()
        coord = self._make_coord(mt5)
        folder = make_account_folder("Demo-Server", 123456)
        paths = self.account_db.get_account_paths(folder)
        os.makedirs(paths["account_dir"], exist_ok=True)
        # Write corrupt bytes into sources.sqlite; must NEVER be wiped or recreated!
        with open(paths["sources_db"], "wb") as fh:
            fh.write(b"NOT A VALID SQLITE DATABASE FILE")

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req)
        self.assertEqual(ctx.exception.stage, "checking_databases")
        with open(paths["sources_db"], "rb") as fh:
            self.assertEqual(fh.read(), b"NOT A VALID SQLITE DATABASE FILE")

        # Recovery reconciliation failure: tamper promoted_imports row so reconcile_account rejects it
        tmp2 = tempfile.TemporaryDirectory()
        self.addCleanup(tmp2.cleanup)
        edb2 = EnvironmentDatabaseManager(data_root=tmp2.name)
        adb2 = AccountDatabaseManager(data_root=tmp2.name)
        mt5_2 = MockMT5()
        coord2 = ImportCoordinator(
            data_root=tmp2.name, environment_db=edb2, account_db=adb2, mt5_module=mt5_2
        )
        init2 = adb2.initialize_account_databases("Demo-Server", 123456)
        imp_bad = adb2.begin_import_operation(
            init2["account_folder"], init2["source_id"], "full_history", symbol_id="sym_x", symbol_name="EURUSD.raw", timeframe_id="1h"
        )
        part = adb2.ensure_ohlcv_db(init2["account_id"], init2["account_folder"], "1h")
        conn = sqlite3.connect(part["db_path"])
        conn.execute(
            """
            INSERT INTO promoted_imports (
                import_id, account_id, symbol_id, timeframe_id, range_start_ms, range_end_ms,
                staged_count, inserted_count, preexisting_count, accounting_verified, is_complete_history, promoted_at
            ) VALUES (?, ?, ?, '1h', 1000, 2000, 5, 5, 0, 1, 1, 123456)
            """,
            (imp_bad, init2["account_id"], "sym_x"),
        )
        conn.commit()
        conn.close()

        with self.assertRaises(ImportCoordinatorError) as ctx2:
            coord2.run_import(req)
        self.assertEqual(ctx2.exception.stage, "checking_databases")

    def test_exact_symbol_missing_fails_without_substitution(self) -> None:
        mt5 = MockMT5()
        coord = self._make_coord(mt5)
        # 'EURUSD' without '.raw' must fail even though 'EURUSD.raw' exists!
        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD",
            timeframe="1h",
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req)
        self.assertEqual(ctx.exception.stage, "discovering_symbols")
        self.assertEqual(ctx.exception.code, "SYMBOL_NOT_FOUND")

    def test_full_history_import_progress_registry_chart_and_incremental(self) -> None:
        mt5 = MockMT5()
        t_start = _sec(2026, 11, 10, 8)
        initial_bars = [_bar(t_start + i * 3600, 1.10 + i * 0.001) for i in range(4)]
        now1_ms = (_sec(2026, 11, 10, 12) + 300) * 1000

        mt5.copy_rates_handler = lambda sym, tf, pos, count: initial_bars
        coord = self._make_coord(mt5)
        events: list[ImportProgressEvent] = []

        req1 = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=now1_ms,
        )
        handoff1 = coord.run_import(req1, progress_callback=events.append)

        # Progress monotonicity & 100% only at very end after verifying_data
        self.assertEqual(events[-1].stage, "verifying_data")
        self.assertEqual(events[-1].percentage, 100)
        pcts = [e.percentage for e in events]
        self.assertEqual(pcts, sorted(pcts))
        self.assertNotIn(100, pcts[:-1])
        seen_stages = []
        for e in events:
            if not seen_stages or seen_stages[-1] != e.stage:
                seen_stages.append(e.stage)
        self.assertEqual(
            seen_stages,
            [
                "checking_account",
                "checking_databases",
                "discovering_symbols",
                "requesting_history",
                "validating_data",
                "saving_data",
                "verifying_data",
            ],
        )

        # Verify Handoff & persistence
        self.assertEqual(handoff1.status, "ready")
        self.assertEqual(handoff1.symbol, "EURUSD.raw")
        self.assertEqual(handoff1.timeframe, "1h")
        self.assertEqual(handoff1.bar_count, 4)
        self.assertTrue(handoff1.is_complete_history)
        self.assertFalse(handoff1.is_empty)
        self.assertIsNotNone(handoff1.symbol_metadata)
        self.assertEqual(handoff1.symbol_metadata["digits"], 5)
        self.assertEqual(handoff1.chart_config["symbol_name"], "EURUSD.raw")
        self.assertEqual(handoff1.environment_state["active_chart_id"], handoff1.chart_config["chart_id"])

        env_summary = self.env_db.get_environment_summary()
        self.assertEqual(len(env_summary["coverage_segments"]), 1)
        self.assertEqual(env_summary["coverage_segments"][0]["bar_count"], 4)

        # Incremental import: advance time by 2 hours and supply 2 new bars (+ overlapping bar)
        mt5.copy_rates_calls.clear()
        later_bars = [
            _bar(t_start + 3 * 3600, 1.9999),  # Overlap attempt with different open — verified bar MUST win!
            _bar(t_start + 4 * 3600, 1.104),
            _bar(t_start + 5 * 3600, 1.105),
        ]
        mt5.copy_rates_handler = lambda sym, tf, pos, count: later_bars
        now2_ms = (_sec(2026, 11, 10, 14) + 300) * 1000

        req2 = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=now2_ms,
        )
        handoff2 = coord.run_import(req2)
        self.assertEqual(handoff2.bar_count, 6)
        self.assertTrue(handoff2.is_complete_history)
        # Original bar at index 3 must NOT be overwritten
        self.assertAlmostEqual(handoff2.candles[3].open, 1.103)
        self.assertAlmostEqual(handoff2.candles[4].open, 1.104)
        self.assertAlmostEqual(handoff2.candles[5].open, 1.105)

    def test_empty_history_distinguished_from_failure(self) -> None:
        mt5 = MockMT5()
        mt5.copy_rates_handler = lambda *args: []
        coord = self._make_coord(mt5)

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="GBPUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 12) * 1000,
        )
        handoff = coord.run_import(req)
        self.assertEqual(handoff.status, "ready")
        self.assertTrue(handoff.is_empty)
        self.assertEqual(handoff.bar_count, 0)
        self.assertEqual(handoff.candles, ())
        self.assertTrue(any("empty history" in w.lower() for w in handoff.warnings))

    def test_safety_ceiling_and_invalid_candle_data_prevent_complete_claim(self) -> None:
        mt5 = MockMT5()
        t_start = _sec(2026, 11, 10, 1)
        now_ms = _sec(2026, 11, 10, 20) * 1000

        def ceiling_handler(sym, tf, pos, count):
            if pos == 1:
                return [_bar(t_start + 4 * 3600), _bar(t_start + 5 * 3600)]
            return [_bar(t_start + 2 * 3600), _bar(t_start + 3 * 3600)]

        mt5.copy_rates_handler = ceiling_handler
        coord = self._make_coord(mt5)

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            chunk_size=2,
            max_chunks=2,
            now_ms=now_ms,
        )
        handoff = coord.run_import(req)
        self.assertTrue(handoff.safety_ceiling_reached)
        self.assertFalse(handoff.is_complete_history)
        self.assertEqual(handoff.bar_count, 4)

        # Invalid candle data + unexplained gap: cannot be marked complete, gap reported!
        mt5_bad = MockMT5()
        mt5_bad.copy_rates_handler = lambda *args: [
            _bar(_sec(2026, 11, 10, 1)),
            # Skip hour 2 -> gap
            _bar(_sec(2026, 11, 10, 3)),
            {"time": _sec(2026, 11, 10, 4), "open": float("nan"), "high": 1.2, "low": 1.0, "close": 1.1},
        ]
        tmp_bad = tempfile.TemporaryDirectory()
        self.addCleanup(tmp_bad.cleanup)
        coord_bad = ImportCoordinator(data_root=tmp_bad.name, mt5_module=mt5_bad)
        req_bad = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=now_ms,
        )
        handoff_bad = coord_bad.run_import(req_bad)
        self.assertFalse(handoff_bad.is_complete_history)
        self.assertIsNotNone(handoff_bad.gap_report)
        self.assertEqual(handoff_bad.gap_report.uncertain_gap_count, 1)
        self.assertTrue(any("Rejected 1 invalid candle" in w for w in handoff_bad.warnings))

    def test_failure_during_promotion_preserves_existing_data_and_retry_is_idempotent(self) -> None:
        mt5 = MockMT5()
        t_start = _sec(2026, 11, 10, 1)
        first_bars = [_bar(t_start), _bar(t_start + 3600)]
        mt5.copy_rates_handler = lambda *args: first_bars
        coord = self._make_coord(mt5)

        req1 = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        h1 = coord.run_import(req1)
        self.assertEqual(h1.bar_count, 2)

        # Fail during promote_staged_ohlcv on second import
        new_bars = [_bar(t_start + 2 * 3600), _bar(t_start + 3 * 3600)]
        mt5.copy_rates_handler = lambda *args: new_bars
        original_promote = self.account_db.promote_staged_ohlcv

        def exploding_promote(*args, **kwargs):
            raise RuntimeError("Simulated disk/promotion abort")

        # Monkeypatch with a DatabaseError subclass so coordinator handles transaction cleanup
        from db import DatabaseIntegrityError

        def db_exploding_promote(*args, **kwargs):
            raise DatabaseIntegrityError("Simulated promotion failure")

        self.account_db.promote_staged_ohlcv = db_exploding_promote  # type: ignore[method-assign]
        req2 = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req2)
        self.assertEqual(ctx.exception.stage, "saving_data")

        # Restore original promote and confirm prior verified data is completely intact & staging clean
        self.account_db.promote_staged_ohlcv = original_promote  # type: ignore[method-assign]
        after_fail = self.account_db.read_verified_ohlcv(h1.account_id, "EURUSD.raw", "1h")
        self.assertEqual(after_fail["bar_count"], 2)

        # Retry succeeds cleanly and idempotently
        h2 = coord.run_import(req2)
        self.assertEqual(h2.bar_count, 4)

    def test_mt5_disconnection_mid_retrieval_leaves_db_clean(self) -> None:
        mt5 = MockMT5()
        t_start = _sec(2026, 11, 10, 1)

        def disconnect_on_chunk2(sym, tf, pos, count):
            if pos == 1:
                return [_bar(t_start), _bar(t_start + 3600)]
            mt5.terminal_obj = SimpleNamespace(connected=False, data_path="C:\\MT5\\Data")
            mt5.last_error_value = (-1, "Terminal disconnected")
            return None

        mt5.copy_rates_handler = disconnect_on_chunk2
        coord = self._make_coord(mt5)
        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            chunk_size=2,
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        with self.assertRaises(ImportCoordinatorError) as ctx:
            coord.run_import(req)
        self.assertEqual(ctx.exception.stage, "requesting_history")
        self.assertEqual(ctx.exception.code, "MT5_TERMINAL_DISCONNECTED")

        # Authoritative OHLCV was never touched
        acct_id = make_account_id("Demo-Server", 123456)
        res = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")
        self.assertTrue(res["is_empty"])

    def test_duplicate_concurrent_import_rejected_without_blocking_other_account(self) -> None:
        mt5_a = MockMT5(login=111111, server="Demo-A")
        mt5_b = MockMT5(login=222222, server="Demo-B")
        entered_fetch = threading.Event()
        release_fetch = threading.Event()
        t_start = _sec(2026, 11, 10, 1)

        def slow_fetch(sym, tf, pos, count):
            entered_fetch.set()
            release_fetch.wait(timeout=5.0)
            return [_bar(t_start)]

        mt5_a.copy_rates_handler = slow_fetch
        mt5_b.copy_rates_handler = lambda *args: [_bar(t_start)]

        coord_a = ImportCoordinator(data_root=self.data_root, mt5_module=mt5_a)
        coord_a_dup = ImportCoordinator(data_root=self.data_root, mt5_module=mt5_a)
        coord_b = ImportCoordinator(data_root=self.data_root, mt5_module=mt5_b)

        req_a = ImportRequest(
            exe_path=self.exe_path,
            login=111111,
            server="Demo-A",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        req_b = ImportRequest(
            exe_path=self.exe_path,
            login=222222,
            server="Demo-B",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )

        result_holder = {}

        def run_a():
            result_holder["a"] = coord_a.run_import(req_a)

        worker = threading.Thread(target=run_a)
        worker.start()
        try:
            self.assertTrue(entered_fetch.wait(timeout=3.0))

            # Duplicate import on same account/symbol/timeframe is rejected immediately
            with self.assertRaises(ConcurrentImportError):
                coord_a_dup.run_import(req_a)

            # Different account runs without being blocked by account A's lock
            handoff_b = coord_b.run_import(req_b)
            self.assertEqual(handoff_b.status, "ready")
            self.assertEqual(handoff_b.bar_count, 1)
        finally:
            release_fetch.set()
            worker.join(timeout=5.0)

        self.assertEqual(result_holder["a"].status, "ready")

    def test_unexplained_gap_with_schedule_and_coverage_ordering_on_failure(self) -> None:
        mt5 = MockMT5()
        # Attach valid weekday FX session schedule (2026-11-10 is Tuesday)
        mt5.symbol_info_map["EURUSD.raw"].session_schedule = {
            "sessions_by_weekday": {
                "mon": [("00:00", "24:00")],
                "tue": [("00:00", "24:00")],
                "wed": [("00:00", "24:00")],
                "thu": [("00:00", "24:00")],
                "fri": [("00:00", "22:00")],
            }
        }
        mt5.copy_rates_handler = lambda *args: [
            _bar(_sec(2026, 11, 10, 1)),
            _bar(_sec(2026, 11, 10, 3)),  # Missing Tuesday 02:00 in-session bar
        ]

        coord = self._make_coord(mt5)
        order_log = []
        orig_promote = self.account_db.promote_staged_ohlcv
        orig_cov = self.account_db.record_verified_coverage
        orig_chart = self.env_db.save_chart_config

        def spy_promote(*args, **kwargs):
            order_log.append("promote")
            return orig_promote(*args, **kwargs)

        def spy_cov(*args, **kwargs):
            order_log.append("coverage")
            return orig_cov(*args, **kwargs)

        def spy_chart(*args, **kwargs):
            order_log.append("chart_config")
            return orig_chart(*args, **kwargs)

        self.account_db.promote_staged_ohlcv = spy_promote  # type: ignore[method-assign]
        self.account_db.record_verified_coverage = spy_cov  # type: ignore[method-assign]
        self.env_db.save_chart_config = spy_chart  # type: ignore[method-assign]

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        handoff = coord.run_import(req)
        self.assertEqual(order_log, ["promote", "coverage", "chart_config"])
        self.assertIsNotNone(handoff.gap_report)
        self.assertEqual(handoff.gap_report.unexplained_gap_count, 1)
        self.assertTrue(any("unexplained" in w.lower() for w in handoff.warnings))

    def test_cancellation_boundary_stops_cleanly_before_db_writes(self) -> None:
        from import_coordinator import CancellationToken, ImportCancelledError

        mt5 = MockMT5()
        t_start = _sec(2026, 11, 10, 1)
        mt5.copy_rates_handler = lambda *args: [_bar(t_start)]
        coord = self._make_coord(mt5)
        token = CancellationToken()

        def cancel_at_validating(event: ImportProgressEvent) -> None:
            if event.stage == "validating_data":
                token.cancel()

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=_sec(2026, 11, 10, 10) * 1000,
        )
        with self.assertRaises(ImportCancelledError) as ctx:
            coord.run_import(req, progress_callback=cancel_at_validating, cancellation_token=token)
        self.assertEqual(ctx.exception.stage, "validating_data")

        # Authoritative dataset remained empty since saving_data was skipped cleanly
        acct_id = make_account_id("Demo-Server", 123456)
        res = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")
        self.assertTrue(res["is_empty"])

    def test_bounded_initial_import_over_2m_available_imports_latest_10000_closed_candles(self) -> None:
        total_available = 2_100_000
        # Anchor time: forming bar at pos=0 is at t_latest + 3600s; closed bars end at t_latest
        t_oldest = _sec(2020, 1, 1, 0)
        t_latest = t_oldest + (total_available - 1) * 3600
        now_ms = (t_latest + 3600 + 1800) * 1000  # within forming bar [t_latest+3600]

        seen_calls = []

        def fake_copy_rates(sym, tf_enum, start_pos, count):
            seen_calls.append((start_pos, count))
            # pos=1 is t_latest; pos=N is t_latest - (N-1)*3600
            end_idx = total_available - start_pos  # inclusive index of newest in slice (0-based)
            start_idx = max(0, end_idx - count + 1)
            if start_idx > end_idx:
                return []
            return [_bar(t_oldest + i * 3600) for i in range(start_idx, end_idx + 1)]

        mt5 = MockMT5()
        mt5.copy_rates_handler = fake_copy_rates
        coord = self._make_coord(mt5)

        req = ImportRequest(
            exe_path=self.exe_path,
            login=123456,
            server="Demo-Server",
            symbol="EURUSD.raw",
            timeframe="1h",
            now_ms=now_ms,
        )
        handoff = coord.run_import(req)
        self.assertEqual(seen_calls, [(1, 10_000)])
        self.assertEqual(handoff.bar_count, 5_000)
        self.assertFalse(handoff.is_complete_history)
        self.assertEqual(handoff.range_end_ms, t_latest * 1000)

        acct_id = make_account_id("Demo-Server", 123456)
        full_db = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")
        self.assertEqual(full_db["bar_count"], 10_000)
        self.assertEqual(full_db["range_start_ms"], (t_latest - 9_999 * 3600) * 1000)
        self.assertEqual(full_db["range_end_ms"], t_latest * 1000)

    def test_bounded_initial_import_fewer_than_10000_and_exact_10000(self) -> None:
        for available_count, expect_complete in [(250, True), (10_000, False)]:
            t_oldest = _sec(2025, 1, 1, 0)
            tf = "1h" if available_count == 250 else "4h"
            step = 3600 if tf == "1h" else 14400
            t_latest = t_oldest + (available_count - 1) * step
            now_ms = (t_latest + step + 1800) * 1000

            def make_handler(total: int, base: int):
                def _handler(sym, tf_enum, start_pos, count):
                    end_idx = total - start_pos
                    start_idx = max(0, end_idx - count + 1)
                    if start_idx > end_idx:
                        return []
                    return [_bar(base + i * 3600) for i in range(start_idx, end_idx + 1)]
                return _handler

            mt5 = MockMT5()
            mt5.copy_rates_handler = make_handler(available_count, t_oldest)
            coord = self._make_coord(mt5)
            if tf == "4h":
                mt5.copy_rates_handler = lambda s, t, p, c, total=available_count, base=t_oldest, st=step: [
                    _bar(base + i * st)
                    for i in range(max(0, (total - p) - c + 1), (total - p) + 1)
                ] if (total - p) >= 0 else []

            req = ImportRequest(
                exe_path=self.exe_path,
                login=123456,
                server="Demo-Server",
                symbol="EURUSD.raw",
                timeframe=tf,
                now_ms=now_ms,
            )
            handoff = coord.run_import(req)
            self.assertEqual(handoff.bar_count, min(available_count, 5_000))
            self.assertEqual(handoff.is_complete_history, expect_complete)
            acct_id = make_account_id("Demo-Server", 123456)
            full_db = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", tf)
            self.assertEqual(full_db["bar_count"], available_count)

    def test_existing_dataset_over_10000_preserved_during_incremental_and_cancelled_import(self) -> None:
        from import_coordinator import CancellationToken, ImportCancelledError

        acct_id = make_account_id("Demo-Server", 123456)
        folder = make_account_folder("Demo-Server", 123456)
        mt5 = MockMT5()
        coord = self._make_coord(mt5)

        # Seed existing dataset with 10,500 verified bars directly
        t0 = _sec(2024, 1, 1, 0)
        initial_bars = [_bar(t0 + i * 3600) for i in range(10_500)]
        mt5.copy_rates_handler = lambda *args: initial_bars
        first_handoff = coord.run_import(
            ImportRequest(
                exe_path=self.exe_path,
                login=123456,
                server="Demo-Server",
                symbol="EURUSD.raw",
                timeframe="1h",
                chunk_size=12_000,
                max_bars=12_000,
                now_ms=(t0 + 10_500 * 3600) * 1000,
            )
        )
        self.assertEqual(first_handoff.bar_count, 5_000)
        self.assertEqual(self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")["bar_count"], 10_500)

        # Incremental refresh with default max_bars=10_000 adds 5 new bars -> 10,505 total preserved
        new_bars = [_bar(t0 + i * 3600) for i in range(10_499, 10_505)]
        mt5.copy_rates_handler = lambda *args: new_bars
        inc_handoff = coord.run_import(
            ImportRequest(
                exe_path=self.exe_path,
                login=123456,
                server="Demo-Server",
                symbol="EURUSD.raw",
                timeframe="1h",
                now_ms=(t0 + 10_505 * 3600) * 1000,
            )
        )
        self.assertEqual(inc_handoff.bar_count, 5_000)
        db_after_inc = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")
        self.assertEqual(db_after_inc["bar_count"], 10_505)

        # Cancelled subsequent import preserves all 10,505 bars untouched
        token = CancellationToken()
        mt5.copy_rates_handler = lambda *args: [_bar(t0 + 10_505 * 3600)]
        with self.assertRaises(ImportCancelledError):
            coord.run_import(
                ImportRequest(
                    exe_path=self.exe_path,
                    login=123456,
                    server="Demo-Server",
                    symbol="EURUSD.raw",
                    timeframe="1h",
                    now_ms=(t0 + 10_506 * 3600) * 1000,
                ),
                progress_callback=lambda ev: token.cancel() if ev.stage == "validating_data" else None,
                cancellation_token=token,
            )
        db_after_cancel = self.account_db.read_verified_ohlcv(acct_id, "EURUSD.raw", "1h")
        self.assertEqual(db_after_cancel["bar_count"], 10_505)


if __name__ == "__main__":
    unittest.main()
