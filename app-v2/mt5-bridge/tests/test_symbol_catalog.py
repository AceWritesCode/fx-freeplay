import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from db import AccountDatabaseManager, DataManagementService, EnvironmentDatabaseManager
from import_coordinator import CancellationToken, ImportCancelledError, ImportCoordinator, ImportRequest
from symbol_catalog import SymbolCatalogService
from test_refresh_coordinator import _FakeRefreshMT5, _bar, _ts_sec


class _FakeCatalogMT5(_FakeRefreshMT5):
    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.symbols_get_calls = 0

    def symbols_get(self):
        self.symbols_get_calls += 1
        return [
            SimpleNamespace(
                name="EURUSD",
                path="Forex\\Majors\\EURUSD",
                description="Euro vs US Dollar",
                category="Forex",
                sub_category="Majors",
                digits=5,
                currency_base="EUR",
                currency_profit="USD",
                currency_margin="EUR",
                trade_mode=4,
            ),
            SimpleNamespace(
                name="GBPUSD",
                path="Forex\\Majors\\GBPUSD",
                description="British Pound vs US Dollar",
                category="Forex",
                sub_category="Majors",
                digits=5,
                currency_base="GBP",
                currency_profit="USD",
                currency_margin="GBP",
                trade_mode=4,
            ),
            SimpleNamespace(
                name="XAUUSD",
                path="Metals\\XAUUSD",
                description="Gold vs US Dollar",
                category="Metals",
                sub_category="Precious",
                digits=2,
                currency_base="XAU",
                currency_profit="USD",
                currency_margin="USD",
                trade_mode=4,
            ),
        ]


class TestSymbolCatalogAndWatchlistDeletion(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self._tmp.name, "Data")
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.acct_db = AccountDatabaseManager(data_root=self.data_root)
        self.env_db.initialize(verify_full=True)

        self.exe_path = os.path.join(self._tmp.name, "terminal64.exe")
        Path(self.exe_path).write_text("stub", encoding="utf-8")

        term = self.env_db.register_terminal(self.exe_path, name="Broker MT5")
        acct = self.env_db.register_account(
            "Demo-Server",
            90011,
            terminal_id=term["terminal_id"],
        )
        self.account_id = acct["account_id"]
        self.account_folder = acct["account_folder"]
        self.source_id = acct["source_id"]
        self.acct_db.initialize_account_databases("Demo-Server", 90011)
        self.env_db.set_active_state(
            active_account_id=self.account_id,
            active_terminal_id=term["terminal_id"],
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_one_time_catalog_import_and_sqlite_search_without_repeated_mt5_queries(self) -> None:
        fake_mt5 = _FakeCatalogMT5(
            login=90011,
            server="Demo-Server",
        )
        svc = SymbolCatalogService(
            data_root=self.data_root,
            environment_db=self.env_db,
            account_db=self.acct_db,
            mt5_module=fake_mt5,
        )

        # 1. Initial sync queries MT5 once, persists into assets.sqlite, creates 0 OHLCV partitions
        first = svc.sync_symbol_catalog()
        self.assertTrue(first["ok"])
        self.assertEqual(first["source"], "mt5")
        self.assertTrue(first["synced"])
        self.assertEqual(fake_mt5.symbols_get_calls, 1)
        self.assertEqual([s["name"] for s in first["symbols"]], ["EURUSD", "GBPUSD", "XAUUSD"])

        ohlcv_dir = self.acct_db.get_account_paths(self.account_folder)["ohlcv_dir"]
        self.assertEqual(os.listdir(ohlcv_dir) if os.path.isdir(ohlcv_dir) else [], [])

        # 2. Subsequent sync returns from SQLite without touching MT5
        second = svc.sync_symbol_catalog()
        self.assertTrue(second["ok"])
        self.assertEqual(second["source"], "sqlite")
        self.assertFalse(second["synced"])
        self.assertEqual(fake_mt5.symbols_get_calls, 1)

        # 3. Partial & case-insensitive SQLite search
        partial_lower = svc.search_symbol_catalog(query="gbp")
        self.assertTrue(partial_lower["ok"])
        self.assertEqual([s["name"] for s in partial_lower["symbols"]], ["GBPUSD"])

        desc_mixed = svc.search_symbol_catalog(query="gOlD")
        self.assertEqual([s["name"] for s in desc_mixed["symbols"]], ["XAUUSD"])

        cat_filter = svc.search_symbol_catalog(category="Forex")
        self.assertEqual([s["name"] for s in cat_filter["symbols"]], ["EURUSD", "GBPUSD"])
        self.assertEqual(fake_mt5.symbols_get_calls, 1)

    def test_watchlist_symbol_deletion_removes_ohlcv_but_preserves_metadata_and_other_symbols(self) -> None:
        fake_mt5 = _FakeCatalogMT5(login=90011, server="Demo-Server")
        svc = SymbolCatalogService(
            data_root=self.data_root,
            environment_db=self.env_db,
            account_db=self.acct_db,
            mt5_module=fake_mt5,
        )
        svc.sync_symbol_catalog()

        # Seed OHLCV for EURUSD (5m) and GBPUSD (5m + 1h)
        t1 = _ts_sec(2026, 11, 10, 1, 0) * 1000
        t2 = _ts_sec(2026, 11, 10, 1, 5) * 1000
        for sym, tf in [("EURUSD", "5m"), ("GBPUSD", "5m"), ("GBPUSD", "1h")]:
            self.acct_db.ensure_ohlcv_db(self.account_id, self.account_folder, tf)
            sym_info = self.acct_db.get_symbol_and_metadata(
                self.account_id, sym, account_folder=self.account_folder, source_id=self.source_id
            )
            assert sym_info is not None
            sym_id = sym_info["symbol_id"]
            imp_id = self.acct_db.begin_import_operation(
                self.account_folder,
                self.source_id,
                "full_history",
                symbol_id=sym_id,
                symbol_name=sym,
                timeframe_id=tf,
            )
            candles = [
                {
                    "open_time_ms": t1,
                    "open": 1.1,
                    "high": 1.11,
                    "low": 1.09,
                    "close": 1.105,
                    "tick_volume": 10,
                    "real_volume": 0,
                    "spread": 1,
                },
                {
                    "open_time_ms": t2,
                    "open": 1.105,
                    "high": 1.115,
                    "low": 1.1,
                    "close": 1.11,
                    "tick_volume": 12,
                    "real_volume": 0,
                    "spread": 1,
                },
            ]
            self.acct_db.stage_ohlcv_candles(self.account_id, self.account_folder, tf, imp_id, sym_id, candles)
            promo = self.acct_db.promote_staged_ohlcv(
                self.account_id, self.account_folder, tf, imp_id, sym_id, is_complete_history=True
            )
            self.acct_db.record_verified_coverage(
                self.account_id,
                self.account_folder,
                sym_id,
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

        dm = DataManagementService(data_root=self.data_root)
        res = dm.delete_symbol_dataset(self.account_id, "GBPUSD", preserve_metadata=True)
        self.assertTrue(res["ok"])
        self.assertTrue(res["metadata_preserved"])
        self.assertEqual(res["deleted_candles"], 4)
        self.assertEqual(res["removed_partitions"], ["1h"])
        self.assertEqual(res["updated_partitions"], ["5m"])

        # GBPUSD 1h partition deleted, 5m partition preserved for EURUSD only
        _, path_1h, _ = self.acct_db.get_ohlcv_db_path(self.account_folder, "1h")
        self.assertFalse(os.path.exists(path_1h))
        eur_read = self.acct_db.read_verified_ohlcv(self.account_id, "EURUSD", "5m")
        self.assertEqual(eur_read["bar_count"], 2)

        # GBPUSD metadata is preserved in assets.sqlite and remains searchable
        self.assertIsNotNone(self.acct_db.get_symbol_and_metadata(self.account_id, "GBPUSD"))
        search_res = svc.search_symbol_catalog(query="GBP")
        self.assertEqual([s["name"] for s in search_res["symbols"]], ["GBPUSD"])
        self.assertTrue(os.path.isfile(self.acct_db.get_account_paths(self.account_folder)["assets_db"]))

    def test_dotted_broker_symbol_import_emits_chunk_progress_and_promotes_cleanly(self) -> None:
        base_sec = _ts_sec(2026, 11, 10, 1, 0)
        bars = [_bar(base_sec + i * 300, 1.27 + i * 0.0001) for i in range(5)]
        fake_mt5 = _FakeCatalogMT5(login=90011, server="Demo-Server")
        orig_symbols_get = fake_mt5.symbols_get
        fake_mt5.symbols_get = lambda: [
            *orig_symbols_get(),
            SimpleNamespace(
                name="GBPUSD.pc",
                path="Forex\\Majors\\GBPUSD.pc",
                description="British Pound vs US Dollar Pro",
                category="Forex",
                sub_category="Majors",
                digits=5,
                currency_base="GBP",
                currency_profit="USD",
                currency_margin="GBP",
                trade_mode=4,
            ),
        ]
        fake_mt5.symbols_map.add("GBPUSD.pc")
        fake_mt5.history_chunks = bars
        seen_symbols = []
        orig_select = fake_mt5.symbol_select

        def tracked_select(sym, enable=True):
            seen_symbols.append(sym)
            return orig_select(sym, enable)

        fake_mt5.symbol_select = tracked_select

        self.env_db.set_active_state(active_account_id=None, active_terminal_id=None)
        progress_events = []
        coord = ImportCoordinator(
            data_root=self.data_root,
            environment_db=self.env_db,
            account_db=self.acct_db,
            mt5_factory=lambda: fake_mt5,
        )
        res = coord.run_import(
            ImportRequest(
                exe_path=self.exe_path,
                login=90011,
                server="Demo-Server",
                symbol="GBPUSD.pc",
                timeframe="5m",
                chunk_size=3,
                max_chunks=5,
            ),
            progress_callback=lambda ev: progress_events.append((ev.stage, ev.percentage, ev.message)),
        )
        self.assertEqual(res.status, "ready")
        self.assertEqual(res.symbol, "GBPUSD.pc")
        self.assertEqual(res.bar_count, 5)
        self.assertIn("GBPUSD.pc", seen_symbols)
        chunk_msgs = [m for st, pct, m in progress_events if st == "requesting_history" and 51 <= pct <= 64]
        self.assertGreaterEqual(len(chunk_msgs), 2)

        read_back = self.acct_db.read_verified_ohlcv(self.account_id, "GBPUSD.pc", "5m")
        self.assertEqual(read_back["bar_count"], 5)

    def test_dotted_broker_symbol_cancelled_between_chunks_stops_before_db_writes(self) -> None:
        base_sec = _ts_sec(2026, 11, 10, 1, 0)
        bars = [_bar(base_sec + i * 300, 1.27 + i * 0.0001) for i in range(6)]
        fake_mt5 = _FakeCatalogMT5(login=90011, server="Demo-Server")
        orig_symbols_get = fake_mt5.symbols_get
        fake_mt5.symbols_get = lambda: [
            *orig_symbols_get(),
            SimpleNamespace(
                name="GBPUSD.pc",
                path="Forex\\Majors\\GBPUSD.pc",
                description="British Pound vs US Dollar Pro",
                category="Forex",
                sub_category="Majors",
                digits=5,
                currency_base="GBP",
                currency_profit="USD",
                currency_margin="GBP",
                trade_mode=4,
            ),
        ]
        fake_mt5.symbols_map.add("GBPUSD.pc")
        fake_mt5.history_chunks = bars

        token = CancellationToken()

        def on_progress(ev) -> None:
            if ev.stage == "requesting_history" and ev.percentage >= 51:
                token.cancel()

        self.env_db.set_active_state(active_account_id=None, active_terminal_id=None)
        coord = ImportCoordinator(
            data_root=self.data_root,
            environment_db=self.env_db,
            account_db=self.acct_db,
            mt5_factory=lambda: fake_mt5,
        )
        with self.assertRaises(ImportCancelledError):
            coord.run_import(
                ImportRequest(
                    exe_path=self.exe_path,
                    login=90011,
                    server="Demo-Server",
                    symbol="GBPUSD.pc",
                    timeframe="5m",
                    chunk_size=3,
                    max_chunks=5,
                ),
                progress_callback=on_progress,
                cancellation_token=token,
            )

        ohlcv_dir = self.acct_db.get_account_paths(self.account_folder)["ohlcv_dir"]
        self.assertEqual(os.listdir(ohlcv_dir) if os.path.isdir(ohlcv_dir) else [], [])


if __name__ == "__main__":
    unittest.main()
