import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import AccountDatabaseManager, DataManagementService, EnvironmentDatabaseManager, WorkspaceRestorationService
from import_coordinator import CancellationToken, ImportCoordinatorError
import mt5_data_bridge
from mt5_data_handler import DiscoveredSymbol, SymbolMetadata
from refresh_coordinator import RefreshCoordinator, RefreshRequest
from timeframe_coordinator import (
    TimeframeSwitchCoordinator,
    TimeframeSwitchError,
    TimeframeSwitchRequest,
)
from timeframes import TimeframeService

# Reuse the realistic FakeMT5 test harness from test_refresh_coordinator
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_refresh_coordinator import _FakeRefreshMT5, _bar, _ts_sec


ALL_9_STANDARD_SELECTOR_TIMEFRAMES = (
    "1m", "5m", "15m", "30m", "1h", "4h", "D", "W", "M",
)

UNEXPOSED_NATIVE_TIMEFRAMES = (
    "2m", "3m", "4m", "6m", "10m", "12m", "20m", "2h", "3h", "6h", "8h", "12h",
)


class _FakeSwitchMT5(_FakeRefreshMT5):
    def symbols_get(self):
        return [
            SimpleNamespace(name=sym, path=f"Forex\\{sym}", description=f"{sym} Spot")
            for sym in sorted(self.symbols_map)
        ]


def _step_sec(tf: str) -> int:
    spec = TimeframeService.get_by_id(tf)
    if spec and spec.get("duration_ms"):
        return int(spec["duration_ms"]) // 1000
    return {"D": 86400, "W": 604800, "M": 2678400}[tf]


class TestTimeframeCoordinator(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self._tmp.name, "Data")
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.acct_db = AccountDatabaseManager(data_root=self.data_root)
        self.env_db.initialize(verify_full=True)
        self.term = self.env_db.register_terminal(r"C:\MT5\terminal64.exe", data_path=r"C:\MT5\Data")
        self.acct = self.env_db.register_account(
            "VantageMarkets-Live 21",
            35914477,
            company="Vantage",
            account_name="Trader",
            currency="USD",
            terminal_id=self.term["terminal_id"],
        )
        self.account_id = self.acct["account_id"]
        self.account_folder = self.acct["account_folder"]
        self.acct_db.initialize_account_databases(
            "VantageMarkets-Live 21",
            35914477,
            company="Vantage",
            account_name="Trader",
            currency="USD",
        )
        self.acct_db.upsert_symbols_and_metadata(
            self.account_id,
            self.account_folder,
            self.acct["source_id"],
            [DiscoveredSymbol(name="EURUSD", path="Forex\\EURUSD")],
            metadata_by_symbol={
                "EURUSD": SymbolMetadata(
                    name="EURUSD",
                    path="Forex\\EURUSD",
                    digits=5,
                    point=0.00001,
                    currency_base="EUR",
                    currency_profit="USD",
                )
            },
        )
        self.symbol_id = self.acct_db.get_symbol_and_metadata(
            self.account_id, "EURUSD", account_folder=self.account_folder
        )["symbol_id"]

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _get_active_chart_timeframe(self) -> str:
        conn = sqlite3.connect(self.env_db.db_path)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                """
                SELECT cc.timeframe_id
                FROM environment_state es
                JOIN chart_configs cc ON cc.chart_id = es.active_chart_id
                WHERE es.id = 1
                """
            ).fetchone()
            self.assertIsNotNone(row)
            return str(row["timeframe_id"])
        finally:
            conn.close()

    def _seed_verified_dataset(self, tf: str, bar_times_sec: list[int], *, activate: bool = False) -> None:
        imp_id = f"imp_seed_{tf}"
        self.acct_db.begin_import_operation(
            self.account_folder,
            self.acct["source_id"],
            "full_history",
            symbol_id=self.symbol_id,
            symbol_name="EURUSD",
            timeframe_id=tf,
            import_id=imp_id,
        )
        rows = [
            {
                "open_time_ms": ts * 1000,
                "open": 1.1000 + i * 0.0001,
                "high": 1.1020 + i * 0.0001,
                "low": 1.0990 + i * 0.0001,
                "close": 1.1005 + i * 0.0001,
                "tick_volume": 80 + i,
                "real_volume": 0,
                "spread": 6,
            }
            for i, ts in enumerate(bar_times_sec)
        ]
        self.acct_db.stage_ohlcv_candles(
            self.account_id, self.account_folder, tf, imp_id, self.symbol_id, rows
        )
        promo = self.acct_db.promote_staged_ohlcv(
            self.account_id, self.account_folder, tf, imp_id, self.symbol_id, is_complete_history=True
        )
        self.acct_db.record_verified_coverage(
            self.account_id,
            self.account_folder,
            self.symbol_id,
            tf,
            promo["range_start_ms"],
            promo["range_end_ms"],
            promo["staged_count"],
            is_complete_history=True,
            import_id=imp_id,
        )
        self.acct_db.complete_import_operation(
            self.account_folder,
            imp_id,
            bars_imported=promo["staged_count"],
            range_start_ms=promo["range_start_ms"],
            range_end_ms=promo["range_end_ms"],
            is_complete_history=True,
        )
        self.env_db.sync_account_from_authoritative(self.account_id, self.acct_db)
        if activate:
            cfg = self.env_db.save_chart_config(
                self.account_id,
                "layout_default_single",
                tf,
                slot_index=0,
                symbol_id=self.symbol_id,
                symbol_name="EURUSD",
            )
            self.env_db.set_active_state(
                active_account_id=self.account_id,
                active_terminal_id=self.term["terminal_id"],
                active_layout_id="layout_default_single",
                active_chart_id=cfg["chart_id"],
            )

    def test_scenario_a_existing_up_to_date_incremental_and_full_replacement(self) -> None:
        t0 = _ts_sec(2026, 3, 2, 10, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)
        h1_times = [t0 + i * 3600 for i in range(4)]  # 10:00..13:00
        self._seed_verified_dataset("1h", h1_times, activate=False)

        coord = TimeframeSwitchCoordinator(data_root=self.data_root)
        load_res = coord.load_local_timeframe_dataset(
            TimeframeSwitchRequest(symbol="EURUSD", timeframe="1h")
        )
        self.assertTrue(load_res["ok"])
        self.assertEqual(load_res["status"], "ready")
        self.assertTrue(load_res["dataset_exists"])
        self.assertEqual(load_res["handoff"]["timeframe"], "1h")
        self.assertEqual(load_res["handoff"]["bar_count"], 4)

        # Active config persisted to 1h so restart opens 1h directly offline
        restored = WorkspaceRestorationService(data_root=self.data_root).restore_active_chart()
        self.assertEqual(restored["status"], "restored")
        self.assertEqual(restored["handoff"]["timeframe"], "1h")
        self.assertEqual(restored["handoff"]["bar_count"], 4)

        # Case 1: Post-switch RefreshCoordinator -> up_to_date
        mt5_up = _FakeSwitchMT5()
        mt5_up.pos1_bar = _bar(t0 + 3 * 3600)
        mt5_up.pos0_bar = _bar(t0 + 4 * 3600)
        ref_up = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_up).run_refresh(
            RefreshRequest(symbol="EURUSD", timeframe="1h")
        )
        self.assertEqual(ref_up.status, "up_to_date")
        self.assertFalse(ref_up.updated)

        # Case 2: Post-switch RefreshCoordinator -> incremental (adds 2 closed bars)
        mt5_inc = _FakeSwitchMT5()
        mt5_inc.pos1_bar = _bar(t0 + 5 * 3600)
        mt5_inc.pos0_bar = _bar(t0 + 6 * 3600)
        mt5_inc.range_bars = [_bar(t0 + i * 3600) for i in range(2, 6)]
        ref_inc = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_inc).run_refresh(
            RefreshRequest(symbol="EURUSD", timeframe="1h")
        )
        self.assertEqual(ref_inc.status, "incremental")
        self.assertTrue(ref_inc.updated)
        self.assertEqual(ref_inc.total_bars, 6)

        # Case 3: Post-switch RefreshCoordinator -> full_replacement on considerable gap
        mt5_rep = _FakeSwitchMT5()
        gap_start = t0 + 100 * 3600
        mt5_rep.pos1_bar = _bar(gap_start + 3 * 3600)
        mt5_rep.pos0_bar = _bar(gap_start + 4 * 3600)
        mt5_rep.history_chunks = [_bar(gap_start + i * 3600, 1.1200) for i in range(4)]
        ref_rep = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_rep).run_refresh(
            RefreshRequest(symbol="EURUSD", timeframe="1h", max_incremental_bars=10)
        )
        self.assertEqual(ref_rep.status, "full_replacement")
        self.assertTrue(ref_rep.updated)
        self.assertEqual(ref_rep.handoff.bar_count, 4)
        self.assertEqual(ref_rep.handoff.range_start_ms, gap_start * 1000)

    def test_scenario_b_missing_timeframe_creates_registers_imports_and_persists(self) -> None:
        t0 = _ts_sec(2026, 3, 2, 10, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)

        coord = TimeframeSwitchCoordinator(data_root=self.data_root)
        probe = coord.load_local_timeframe_dataset(
            TimeframeSwitchRequest(symbol="EURUSD", timeframe="1m")
        )
        self.assertTrue(probe["ok"])
        self.assertEqual(probe["status"], "needs_import")
        self.assertFalse(probe["dataset_exists"])
        self.assertEqual(self._get_active_chart_timeframe(), "5m")

        mt5 = _FakeSwitchMT5()
        mt5.history_chunks = [_bar(t0 + i * 60) for i in range(5)]
        coord_mt5 = TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5)

        stages: list[str] = []
        handoff = coord_mt5.run_timeframe_switch_import(
            TimeframeSwitchRequest(symbol="EURUSD", timeframe="1m"),
            progress_callback=lambda ev: stages.append(ev.stage),
        )
        self.assertIn("checking_databases", stages)
        self.assertIn("requesting_history", stages)
        self.assertIn("saving_data", stages)
        self.assertIn("verifying_data", stages)
        self.assertEqual(handoff.timeframe, "1m")
        self.assertEqual(handoff.bar_count, 5)
        self.assertFalse(handoff.is_empty)

        _, ohlcv_1m_path, _ = self.acct_db.get_ohlcv_db_path(self.account_folder, "1m")
        self.assertTrue(os.path.isfile(ohlcv_1m_path))
        self.assertEqual(self._get_active_chart_timeframe(), "1m")
        summary_after = self.env_db.get_environment_summary()
        res_keys = {(r["db_kind"], r["timeframe_id"]) for r in summary_after["database_resources"]}
        self.assertIn(("ohlcv", "1m"), res_keys)

        restored = WorkspaceRestorationService(data_root=self.data_root).restore_active_chart()
        self.assertEqual(restored["status"], "restored")
        self.assertEqual(restored["handoff"]["timeframe"], "1m")
        self.assertEqual(restored["handoff"]["bar_count"], 5)

    def test_scenario_c_empty_invalid_disconnected_and_db_failure_preserve_previous_state(self) -> None:
        t0 = _ts_sec(2026, 3, 2, 10, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)

        # 5. Empty MT5 history on missing timeframe switch
        mt5_empty = _FakeSwitchMT5()
        mt5_empty.history_chunks = []
        with self.assertRaises(ImportCoordinatorError) as empty_ctx:
            TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5_empty).run_timeframe_switch_import(
                TimeframeSwitchRequest(symbol="EURUSD", timeframe="15m")
            )
        self.assertEqual(empty_ctx.exception.code, "NO_HISTORICAL_DATA")

        # 6. Invalid/corrupt candle data from MT5 on initial switch
        mt5_bad = _FakeSwitchMT5()
        bad_bar = _bar(t0)
        bad_bar["high"] = bad_bar["low"] - 0.01  # high < low -> invalid OHLC
        mt5_bad.history_chunks = [bad_bar]
        with self.assertRaises(ImportCoordinatorError) as bad_ctx:
            TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5_bad).run_timeframe_switch_import(
                TimeframeSwitchRequest(symbol="EURUSD", timeframe="30m")
            )
        self.assertEqual(bad_ctx.exception.code, "ALL_CANDLES_INVALID")

        # 7. MT5 disconnected when target timeframe dataset is missing
        mt5_disc = _FakeSwitchMT5()
        mt5_disc.connected = False
        mt5_disc.init_result = False
        with self.assertRaises(ImportCoordinatorError) as disc_ctx:
            TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5_disc).run_timeframe_switch_import(
                TimeframeSwitchRequest(symbol="EURUSD", timeframe="1h")
            )
        self.assertIn(disc_ctx.exception.code, ("MT5_INITIALIZE_FAILED", "MT5_CONNECTION_FAILED"))

        # Active state must STILL be EURUSD 5m, and offline restoration works cleanly
        restored = WorkspaceRestorationService(data_root=self.data_root).restore_active_chart()
        self.assertEqual(restored["status"], "restored")
        self.assertEqual(restored["handoff"]["timeframe"], "5m")
        self.assertEqual(restored["handoff"]["bar_count"], 2)

        # 8. DB creation / registration failure aborts before MT5 history retrieval
        mt5_db_fail = _FakeSwitchMT5()
        mt5_db_fail.history_chunks = [_bar(t0)]
        coord_fail = TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5_db_fail)
        orig_sync = coord_fail.env_db.sync_account_from_authoritative
        coord_fail.env_db.sync_account_from_authoritative = lambda *a, **k: {"ok": False, "reason": "simulated_reg_fail"}
        try:
            with self.assertRaises(ImportCoordinatorError) as db_ctx:
                coord_fail.run_timeframe_switch_import(
                    TimeframeSwitchRequest(symbol="EURUSD", timeframe="4h")
                )
            self.assertEqual(db_ctx.exception.code, "ENVIRONMENT_SYNC_FAILED")
            # MT5 history was NEVER fetched because DB creation/registration happened pre-fetch
            self.assertEqual(mt5_db_fail.copy_pos_calls, [])
        finally:
            coord_fail.env_db.sync_account_from_authoritative = orig_sync

        self.assertEqual(self._get_active_chart_timeframe(), "5m")

    def test_all_9_standard_timeframes_end_to_end_reject_unexposed_and_preserve_existing_db(self) -> None:
        # Invalid/ambiguous/unsupported timeframes must still be rejected
        for bad_tf in ("1M", "bogus", "0m", "3mo"):
            with self.assertRaises(TimeframeSwitchError) as rej_ctx:
                TimeframeSwitchRequest(symbol="EURUSD", timeframe=bad_tf)
            self.assertIn(
                rej_ctx.exception.code,
                ("TIMEFRAME_UNSUPPORTED", "UNSUPPORTED_TIMEFRAME", "AMBIGUOUS_TIMEFRAME", "INVALID_TIMEFRAME"),
            )

        # All previously unexposed MT5 native timeframes and valid custom timeframes are now accepted
        for valid_tf in UNEXPOSED_NATIVE_TIMEFRAMES + ("45m", "7m", "5h", "2D"):
            req = TimeframeSwitchRequest(symbol="EURUSD", timeframe=valid_tf)
            self.assertEqual(req.timeframe, valid_tf)

        t0 = _ts_sec(2026, 1, 5, 0, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)
        # Seed an existing unexposed timeframe partition (2h) to prove DB compatibility & non-deletion
        self._seed_verified_dataset("2h", [t0, t0 + 7200, t0 + 14400], activate=False)

        mt5 = _FakeSwitchMT5()
        coord = TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=mt5)

        for tf in ALL_9_STANDARD_SELECTOR_TIMEFRAMES:
            step = _step_sec(tf)
            mt5.history_chunks = [_bar(t0 + i * step) for i in range(3)]
            if tf == "5m":
                res = coord.load_local_timeframe_dataset(TimeframeSwitchRequest(symbol="EURUSD", timeframe=tf))
                self.assertEqual(res["status"], "ready")
                self.assertEqual(res["handoff"]["timeframe"], "5m")
            else:
                probe = coord.load_local_timeframe_dataset(TimeframeSwitchRequest(symbol="EURUSD", timeframe=tf))
                self.assertEqual(probe["status"], "needs_import", f"Expected needs_import for {tf}")
                handoff = coord.run_timeframe_switch_import(TimeframeSwitchRequest(symbol="EURUSD", timeframe=tf))
                self.assertEqual(handoff.timeframe, tf)
                self.assertEqual(handoff.bar_count, 3)

                reload_res = coord.load_local_timeframe_dataset(TimeframeSwitchRequest(symbol="EURUSD", timeframe=tf))
                self.assertEqual(reload_res["status"], "ready")
                self.assertEqual(reload_res["handoff"]["timeframe"], tf)

        # Existing unexposed 2h dataset MUST remain completely intact & inspectable
        existing_2h = self.acct_db.read_verified_ohlcv(self.account_id, "EURUSD", "2h", account_folder=self.account_folder)
        self.assertEqual(existing_2h["bar_count"], 3)
        dm_report = DataManagementService(data_root=self.data_root).inspect_data_management()
        tf_ids = {p["timeframe_id"] for a in dm_report["accounts"] for p in a["ohlcv_partitions"]}
        self.assertIn("2h", tf_ids)

        restored = WorkspaceRestorationService(data_root=self.data_root).restore_active_chart()
        self.assertEqual(restored["status"], "restored")
        self.assertEqual(restored["handoff"]["timeframe"], "M")

    def test_cancellation_concurrency_and_streaming_bridge(self) -> None:
        t0 = _ts_sec(2026, 3, 2, 10, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)

        # Cancellation mid-import cleans up without corrupting active 5m config
        mt5_cancel = _FakeSwitchMT5()
        mt5_cancel.history_chunks = [_bar(t0 + i * 3600) for i in range(3)]
        cancel_token_box: dict[str, CancellationToken] = {}

        def make_cancel_coord(dr):
            c = TimeframeSwitchCoordinator(data_root=dr, mt5_module=mt5_cancel)
            return c

        # Trigger cooperative cancellation directly through stdin control payload via mt5_data_bridge
        def on_chunk(_pos, _count):
            pass

        mt5_cancel.on_history_chunk = on_chunk
        buf = io.StringIO()
        emitter = mt5_data_bridge._NdjsonEmitter(buf)
        # Pre-seed stdin cancel command so the stdin watcher (or direct CancellationToken) triggers clean cancel
        tok = CancellationToken()
        tok.cancel()
        with self.assertRaises(TimeframeSwitchError) as cancel_ctx:
            make_cancel_coord(self.data_root).run_timeframe_switch_import(
                TimeframeSwitchRequest(symbol="EURUSD", timeframe="30m", switch_id="sw_cancel_test"),
                cancellation_token=tok,
            )
        self.assertEqual(cancel_ctx.exception.code, "TIMEFRAME_SWITCH_CANCELLED")
        self.assertEqual(self._get_active_chart_timeframe(), "5m")

        # Streaming bridge stdin cancel test via _process_control_line
        tok2 = CancellationToken()
        self.assertTrue(
            mt5_data_bridge._process_control_line(
                '{"cmd": "cancel_switch", "switch_id": "sw_cancel_stdin"}',
                tok2,
                "sw_cancel_stdin",
            )
        )
        self.assertTrue(tok2.is_cancelled())

        # Concurrent load lock rejects overlapping operation cleanly
        lock_key = (os.path.normcase(os.path.abspath(self.data_root)), self.account_id, "EURUSD", "5m")
        coord = TimeframeSwitchCoordinator(data_root=self.data_root)
        self.assertTrue(coord._concurrency_registry.try_acquire(lock_key))
        try:
            with self.assertRaises(TimeframeSwitchError) as busy_ctx:
                coord.load_local_timeframe_dataset(TimeframeSwitchRequest(symbol="EURUSD", timeframe="5m"))
            self.assertEqual(busy_ctx.exception.code, "DUPLICATE_SWITCH_IN_PROGRESS")
        finally:
            coord._concurrency_registry.release(lock_key)

        # Streaming bridge success round-trip via handle_streaming_timeframe_switch
        buf_ok = io.StringIO()
        mt5_ok = _FakeSwitchMT5()
        mt5_ok.history_chunks = [_bar(t0 + i * 14400) for i in range(4)]
        exit_ok = mt5_data_bridge.handle_streaming_timeframe_switch(
            {
                "cmd": "switch_timeframe_import",
                "switchId": "sw_ok_test",
                "symbol": "EURUSD",
                "timeframe": "4h",
                "dataRoot": self.data_root,
            },
            emitter=mt5_data_bridge._NdjsonEmitter(buf_ok),
            coordinator_factory=lambda dr: TimeframeSwitchCoordinator(data_root=dr, mt5_module=mt5_ok),
        )
        self.assertEqual(exit_ok, 0)
        ok_events = [json.loads(line) for line in buf_ok.getvalue().strip().splitlines()]
        self.assertEqual(ok_events[-1]["type"], "success")
        self.assertEqual(ok_events[-1]["handoff"]["timeframe"], "4h")
        self.assertEqual(ok_events[-1]["handoff"]["bar_count"], 4)

    def test_custom_timeframe_aggregates_from_coarsest_local_divisor(self) -> None:
        t0 = _ts_sec(2026, 1, 5, 0, 0)
        self._seed_verified_dataset("5m", [t0, t0 + 300], activate=True)
        self._seed_verified_dataset("1h", [t0 + i * 3600 for i in range(10)], activate=False)
        coord = TimeframeSwitchCoordinator(data_root=self.data_root, mt5_module=_FakeSwitchMT5())
        custom_res = coord.load_local_timeframe_dataset(TimeframeSwitchRequest(symbol="EURUSD", timeframe="5h"))
        self.assertEqual(custom_res["status"], "ready")
        self.assertTrue(custom_res["is_custom_timeframe"])
        self.assertEqual(custom_res["source_timeframe"], "1h")
        self.assertEqual(custom_res["handoff"]["timeframe"], "5h")
        self.assertEqual(custom_res["handoff"]["bar_count"], 2)


if __name__ == "__main__":
    unittest.main()
