from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import AccountDatabaseManager, EnvironmentDatabaseManager
from db.ids import make_symbol_id
from import_coordinator import CancellationToken
import mt5_data_bridge
from mt5_data_handler import DiscoveredSymbol, SymbolMetadata
from refresh_coordinator import (
    RefreshCancelledError,
    RefreshCoordinator,
    RefreshCoordinatorError,
    RefreshRequest,
)


def _ts_sec(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp())


def _bar(ts_sec: int, base: float = 1.1000) -> dict:
    return {
        "time": ts_sec,
        "open": base,
        "high": base + 0.0020,
        "low": base - 0.0010,
        "close": base + 0.0005,
        "tick_volume": 80,
        "spread": 6,
        "real_volume": 0,
    }


class _FakeRefreshMT5:
    def __init__(self, login: int = 35914477, server: str = "VantageMarkets-Live 21") -> None:
        self.connected = True
        self.login = login
        self.server = server
        self.init_result = True
        self.symbols_map = {"EURUSD"}
        self.pos0_bar = None
        self.pos1_bar = None
        self.range_bars = []
        self.history_chunks = []
        self.fail_range = False
        self.fail_history = False
        self.on_history_chunk = None
        self.copy_range_calls = 0
        self.copy_pos_calls = []

    def initialize(self, **kwargs):
        return self.init_result

    def shutdown(self):
        return None

    def terminal_info(self):
        return SimpleNamespace(connected=self.connected, data_path=r"C:\MT5\Data")

    def account_info(self):
        return SimpleNamespace(
            login=self.login,
            server=self.server,
            company="Vantage",
            name="Trader",
            currency="USD",
            leverage=500,
            trade_mode=0,
        )

    def last_error(self):
        return (-1, "Fake error")

    def symbol_select(self, sym, enable):
        return sym in self.symbols_map

    def symbol_info(self, sym):
        if sym not in self.symbols_map:
            return None
        return SimpleNamespace(
            name=sym,
            path=f"Forex\\{sym}",
            digits=5,
            point=0.00001,
            trade_tick_size=0.00001,
            trade_contract_size=100000.0,
            spread=6,
            currency_base="EUR",
            currency_profit="USD",
        )

    def copy_rates_from_pos(self, sym, tf_enum, pos, count):
        self.copy_pos_calls.append((sym, pos, count))
        if pos == 0 and count == 1:
            return [self.pos0_bar] if self.pos0_bar is not None else []
        if pos == 1 and count == 1:
            return [self.pos1_bar] if self.pos1_bar is not None else []
        if self.fail_history:
            return None
        if self.on_history_chunk:
            self.on_history_chunk(pos, count)
        # Slice newest-to-oldest chunks matching existing handler pagination conventions
        idx = max(0, pos - 1)
        return self.history_chunks[idx : idx + count]

    def copy_rates_range(self, sym, tf_enum, d1, d2):
        self.copy_range_calls += 1
        if self.fail_range:
            return None
        return list(self.range_bars)


class TestRefreshCoordinator(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self._tmp.name, "Data")
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.env_db.initialize(verify_full=True)
        self.acct_db = AccountDatabaseManager(data_root=self.data_root)

        self.term = self.env_db.register_terminal(
            r"C:\Program Files\MetaTrader 5\terminal64.exe",
            os.path.join(self._tmp.name, "mt5_data"),
            name="MT5",
        )
        self.acct = self.env_db.register_account(
            "VantageMarkets-Live 21",
            35914477,
            company="Vantage",
            account_name="Trader",
            currency="USD",
            terminal_id=self.term["terminal_id"],
        )
        self.acct_init = self.acct_db.initialize_account_databases(
            "VantageMarkets-Live 21", 35914477, company="Vantage", account_name="Trader", currency="USD"
        )
        self.account_id = self.acct["account_id"]
        self.source_id = self.acct["source_id"]
        self.folder = self.acct_init["account_folder"]

        self.acct_db.upsert_symbols_and_metadata(
            self.account_id,
            self.folder,
            self.source_id,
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
        self.symbol_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _seed_candles(self, candle_secs: list[int], timeframe: str = "1h", is_complete: bool = True) -> None:
        imp_id = self.acct_db.begin_import_operation(
            self.folder,
            self.source_id,
            "full_history",
            symbol_id=self.symbol_id,
            symbol_name="EURUSD",
            timeframe_id=timeframe,
        )
        rows = [
            {
                "open_time_ms": ts * 1000,
                "open": 1.10 + idx * 0.0001,
                "high": 1.102 + idx * 0.0001,
                "low": 1.099 + idx * 0.0001,
                "close": 1.1005 + idx * 0.0001,
                "tick_volume": 50,
            }
            for idx, ts in enumerate(candle_secs)
        ]
        self.acct_db.stage_ohlcv_candles(self.account_id, self.folder, timeframe, imp_id, self.symbol_id, rows)
        promo = self.acct_db.promote_staged_ohlcv(
            self.account_id, self.folder, timeframe, imp_id, self.symbol_id, is_complete_history=is_complete
        )
        self.acct_db.record_verified_coverage(
            self.account_id,
            self.folder,
            self.symbol_id,
            timeframe,
            promo["range_start_ms"],
            promo["range_end_ms"],
            promo["staged_count"],
            is_complete_history=is_complete,
            import_id=imp_id,
        )
        self.acct_db.complete_import_operation(
            self.folder,
            imp_id,
            bars_imported=promo["staged_count"],
            range_start_ms=promo["range_start_ms"],
            range_end_ms=promo["range_end_ms"],
            is_complete_history=is_complete,
        )
        cfg = self.env_db.save_chart_config(
            self.account_id,
            "layout_default_single",
            timeframe,
            slot_index=0,
            symbol_id=self.symbol_id,
            symbol_name="EURUSD",
        )
        self.env_db.set_active_state(
            active_account_id=self.account_id,
            active_terminal_id=self.term["terminal_id"],
            active_chart_id=cfg["chart_id"],
        )
        self.env_db.sync_account_from_authoritative(self.account_id, self.acct_db)

    def test_up_to_date_skips_writes_and_returns_updated_false(self) -> None:
        t1 = _ts_sec(2026, 11, 10, 10)
        t2 = _ts_sec(2026, 11, 10, 11)
        self._seed_candles([t1, t2])

        mt5 = _FakeRefreshMT5()
        mt5.pos1_bar = _bar(t2)
        mt5.pos0_bar = _bar(t2 + 3600)

        coord = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5)
        res = coord.run_refresh(RefreshRequest(symbol="EURUSD", timeframe="1h"))
        self.assertEqual(res.status, "up_to_date")
        self.assertFalse(res.updated)
        self.assertEqual(res.added_bars, 0)
        self.assertEqual(res.total_bars, 2)
        self.assertIsNone(res.handoff)
        self.assertEqual(mt5.copy_range_calls, 0)

    def test_incremental_weekend_update_preserves_existing_and_coalesces_coverage(self) -> None:
        # Friday 20:00, 21:00 -> Monday (Sunday 22:00, 23:00), plus forming 00:00
        t_fri1 = _ts_sec(2026, 11, 6, 20)
        t_fri2 = _ts_sec(2026, 11, 6, 21)
        t_sun1 = _ts_sec(2026, 11, 8, 22)
        t_sun2 = _ts_sec(2026, 11, 8, 23)
        t_forming = _ts_sec(2026, 11, 9, 0)
        self._seed_candles([t_fri1, t_fri2], is_complete=True)

        mt5 = _FakeRefreshMT5()
        mt5.pos1_bar = _bar(t_sun2, 1.15)
        mt5.pos0_bar = _bar(t_forming, 1.16)
        # MT5 returns Friday overlap + new Sunday closed bars + forming bar (must exclude forming!)
        mt5.range_bars = [
            _bar(t_fri2, 1.9999),  # overlap modified value must NOT overwrite stored authoritative t_fri2!
            _bar(t_sun1, 1.151),
            _bar(t_sun2, 1.152),
            _bar(t_forming, 1.160),
        ]

        events = []
        coord = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5)
        res = coord.run_refresh(
            RefreshRequest(symbol="EURUSD", timeframe="1h"),
            progress_callback=lambda ev: events.append(ev),
        )
        self.assertEqual(res.status, "incremental")
        self.assertTrue(res.updated)
        self.assertEqual(res.added_bars, 2)
        self.assertEqual(res.replaced_bars, 0)
        self.assertEqual(res.total_bars, 4)
        self.assertIsNotNone(res.handoff)
        assert res.handoff is not None
        self.assertEqual(
            [c.open_time_ms for c in res.handoff.candles],
            [t_fri1 * 1000, t_fri2 * 1000, t_sun1 * 1000, t_sun2 * 1000],
        )
        # Existing stored open price at t_fri2 preserved verbatim (not overwritten by overlap)!
        self.assertEqual(res.handoff.candles[1].open, 1.1001)
        # Coverage segments coalesced cleanly into 1 continuous segment (no weekend split!)
        self.assertEqual(len(res.handoff.coverage_segments), 1)
        self.assertEqual(res.handoff.coverage_segments[0]["range_start_ms"], t_fri1 * 1000)
        self.assertEqual(res.handoff.coverage_segments[0]["range_end_ms"], t_sun2 * 1000)
        self.assertEqual(events[-1].percentage, 100)

    def test_considerable_gap_triggers_safe_full_replacement_and_preserves_old_on_failure(self) -> None:
        old1 = _ts_sec(2026, 1, 1, 10)
        old2 = _ts_sec(2026, 1, 1, 11)
        new1 = _ts_sec(2026, 11, 10, 10)
        new2 = _ts_sec(2026, 11, 10, 11)
        self._seed_candles([old1, old2], is_complete=True)

        # 1. If full replacement retrieval fails on MT5 -> existing old1, old2 remain intact!
        mt5_fail = _FakeRefreshMT5()
        mt5_fail.pos1_bar = _bar(new2)
        mt5_fail.pos0_bar = _bar(new2 + 3600)
        mt5_fail.range_bars = [_bar(new2)]  # missing overlap anchor -> enters large gap replacement
        mt5_fail.fail_history = True

        coord_fail = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_fail)
        with self.assertRaises(RefreshCoordinatorError) as ctx:
            coord_fail.run_refresh(RefreshRequest(symbol="EURUSD", timeframe="1h"))
        self.assertEqual(ctx.exception.code, "MT5_INITIAL_RATES_FAILED")
        still_old = self.acct_db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertEqual([c["open_time_ms"] for c in still_old["candles"]], [old1 * 1000, old2 * 1000])

        # 2. Successful automatic full-history replacement without confirmation dialog
        mt5_ok = _FakeRefreshMT5()
        mt5_ok.pos1_bar = _bar(new2, 1.25)
        mt5_ok.pos0_bar = _bar(new2 + 3600, 1.26)
        mt5_ok.range_bars = [_bar(new2, 1.25)]
        mt5_ok.history_chunks = [_bar(new1, 1.24), _bar(new2, 1.25)]

        coord_ok = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_ok)
        rep = coord_ok.run_refresh(RefreshRequest(symbol="EURUSD", timeframe="1h"))
        self.assertEqual(rep.status, "full_replacement")
        self.assertTrue(rep.updated)
        self.assertEqual(rep.replaced_bars, 2)
        self.assertEqual(rep.total_bars, 2)
        assert rep.handoff is not None
        self.assertEqual([c.open_time_ms for c in rep.handoff.candles], [new1 * 1000, new2 * 1000])

    def test_account_mismatch_and_cancellation_preserve_existing_db_and_streaming_bridge(self) -> None:
        t1 = _ts_sec(2026, 11, 10, 10)
        t2 = _ts_sec(2026, 11, 10, 11)
        self._seed_candles([t1])

        # Account mismatch rejected cleanly before any DB mutations
        mt5_bad = _FakeRefreshMT5(login=999999, server="Wrong-Server")
        coord_bad = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_bad)
        with self.assertRaises(RefreshCoordinatorError) as ctx_bad:
            coord_bad.run_refresh(RefreshRequest(symbol="EURUSD", timeframe="1h"))
        self.assertEqual(ctx_bad.exception.code, "MT5_ACCOUNT_MISMATCH")

        # Mid-replacement cancellation preserves old DB verbatim
        mt5_cancel = _FakeRefreshMT5()
        mt5_cancel.pos1_bar = _bar(t2 + 7200)
        mt5_cancel.pos0_bar = _bar(t2 + 10800)
        mt5_cancel.range_bars = [_bar(t2 + 7200)]  # forces full replacement
        token = CancellationToken()
        mt5_cancel.on_history_chunk = lambda pos, cnt: token.cancel()
        mt5_cancel.history_chunks = [_bar(t2), _bar(t2 + 3600), _bar(t2 + 7200)]

        coord_cancel = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_cancel)
        with self.assertRaises(RefreshCancelledError):
            coord_cancel.run_refresh(
                RefreshRequest(symbol="EURUSD", timeframe="1h", chunk_size=2),
                cancellation_token=token,
            )
        preserved = self.acct_db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertEqual([c["open_time_ms"] for c in preserved["candles"]], [t1 * 1000])

        # Streaming bridge NDJSON output emits progress + single success event
        mt5_stream = _FakeRefreshMT5()
        mt5_stream.pos1_bar = _bar(t1)
        mt5_stream.pos0_bar = _bar(t1 + 3600)
        buf = io.StringIO()
        emitter = mt5_data_bridge._NdjsonEmitter(buf)
        exit_code = mt5_data_bridge.handle_streaming_refresh(
            {
                "cmd": "refresh_chart_data",
                "data_root": self.data_root,
                "symbol": "EURUSD",
                "timeframe": "1h",
                "refresh_id": "ref_stream_1",
            },
            emitter=emitter,
            coordinator_factory=lambda dr: RefreshCoordinator(data_root=dr, mt5_module=mt5_stream),
        )
        self.assertEqual(exit_code, 0)
        lines = [json.loads(line) for line in buf.getvalue().strip().splitlines()]
        self.assertEqual(lines[-1]["type"], "success")
        self.assertEqual(lines[-1]["result"]["status"], "up_to_date")

    def test_considerable_gap_replacement_bounded_to_10000_and_preserves_larger_existing_dataset(self) -> None:
        # 1. Existing dataset <= 10,000 bars with considerable gap: downloads at most 10,000 bars and replaces safely.
        t_old = _ts_sec(2025, 1, 1, 0)
        self._seed_candles([t_old, t_old + 3600])

        total_mt5_bars = 12_500
        t_new_base = _ts_sec(2026, 6, 1, 0)
        t_new_latest = t_new_base + (total_mt5_bars - 1) * 3600

        mt5_rep = _FakeRefreshMT5()
        mt5_rep.pos1_bar = _bar(t_new_latest)
        mt5_rep.pos0_bar = _bar(t_new_latest + 3600)
        mt5_rep.history_chunks = list(reversed([_bar(t_new_base + i * 3600) for i in range(total_mt5_bars)]))

        # Force considerable gap via max_incremental_bars=1
        coord = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_rep)
        res = coord.run_refresh(
            RefreshRequest(symbol="EURUSD", timeframe="1h", max_incremental_bars=1)
        )
        self.assertEqual(res.status, "full_replacement")
        history_pos_calls = [(p, c) for (_s, p, c) in mt5_rep.copy_pos_calls if c > 1]
        self.assertEqual(history_pos_calls, [(1, 10_000)])
        self.assertEqual(res.total_bars, 10_000)

        # 2. Incremental refresh on a 10,000+ bar dataset adds new bars without being capped at 10,000
        mt5_inc = _FakeRefreshMT5()
        mt5_inc.pos1_bar = _bar(t_new_latest + 2 * 3600)
        mt5_inc.pos0_bar = _bar(t_new_latest + 3 * 3600)
        mt5_inc.range_bars = [
            _bar(t_new_latest),
            _bar(t_new_latest + 3600),
            _bar(t_new_latest + 2 * 3600),
        ]
        coord_inc = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_inc)
        res_inc = coord_inc.run_refresh(RefreshRequest(symbol="EURUSD", timeframe="1h"))
        self.assertEqual(res_inc.status, "incremental")
        self.assertEqual(res_inc.added_bars, 2)
        self.assertEqual(res_inc.total_bars, 10_002)

        # 3. Considerable gap on existing > 10,000 bar dataset (10,002 bars): refuses replacement to protect older history
        mt5_gap_big = _FakeRefreshMT5()
        t_far_future = t_new_latest + 500 * 3600
        mt5_gap_big.pos1_bar = _bar(t_far_future)
        mt5_gap_big.pos0_bar = _bar(t_far_future + 3600)
        coord_big = RefreshCoordinator(data_root=self.data_root, mt5_module=mt5_gap_big)
        with self.assertRaises(RefreshCoordinatorError) as ctx:
            coord_big.run_refresh(
                RefreshRequest(symbol="EURUSD", timeframe="1h", max_incremental_bars=1)
            )
        self.assertEqual(ctx.exception.code, "REPLACEMENT_WOULD_TRUNCATE_HISTORY")
        big_history_calls = [(p, c) for (_s, p, c) in mt5_gap_big.copy_pos_calls if c > 1]
        self.assertEqual(big_history_calls, [])

        preserved = self.acct_db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertEqual(preserved["bar_count"], 10_002)


if __name__ == "__main__":
    unittest.main()
