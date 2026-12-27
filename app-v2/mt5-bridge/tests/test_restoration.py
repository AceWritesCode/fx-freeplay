from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import (
    AccountDatabaseManager,
    DataManagementService,
    EnvironmentDatabaseManager,
    WorkspaceRestorationService,
)
from db.ids import make_symbol_id
import mt5_data_bridge
from mt5_data_handler import DiscoveredSymbol, SymbolMetadata


def _ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


class TestWorkspaceRestoration(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self._tmp.name, "Data")
        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.acct_db = AccountDatabaseManager(data_root=self.data_root)
        self.dm = DataManagementService(data_root=self.data_root)
        self.restorer = WorkspaceRestorationService(data_root=self.data_root)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _seed_verified_active_chart(
        self,
        *,
        server: str = "VantageMarkets-Live 21",
        login: int = 35914477,
        symbol_name: str = "EURUSD",
        timeframe: str = "5m",
        times_ms: list[int] | None = None,
        extra_symbols: list[str] | None = None,
    ) -> dict:
        self.env_db.initialize(verify_full=True)
        term = self.env_db.register_terminal(
            r"C:\Program Files\MetaTrader 5\terminal64.exe",
            os.path.join(self._tmp.name, "mt5_data"),
            name="MetaTrader 5",
        )
        acct = self.env_db.register_account(
            server,
            login,
            company="Vantage Markets",
            account_name="Trader",
            currency="USD",
            terminal_id=term["terminal_id"],
        )
        acct_init = self.acct_db.initialize_account_databases(
            server,
            login,
            company="Vantage Markets",
            account_name="Trader",
            currency="USD",
        )
        account_id = acct["account_id"]
        source_id = acct["source_id"]
        folder = acct_init["account_folder"]

        all_syms = [symbol_name] + list(extra_symbols or [])
        self.acct_db.upsert_symbols_and_metadata(
            account_id,
            folder,
            source_id,
            [DiscoveredSymbol(name=s, path=f"Forex\\Majors\\{s}") for s in all_syms],
            metadata_by_symbol={
                symbol_name: SymbolMetadata(
                    name=symbol_name,
                    path=f"Forex\\Majors\\{symbol_name}",
                    digits=5,
                    point=0.00001,
                    spread=8,
                    currency_base="EUR",
                    currency_profit="USD",
                )
            },
        )
        sym_id = make_symbol_id(account_id, source_id, symbol_name)
        imp_id = self.acct_db.begin_import_operation(
            folder,
            source_id,
            "full_history",
            symbol_id=sym_id,
            symbol_name=symbol_name,
            timeframe_id=timeframe,
        )

        ts_list = times_ms if times_ms is not None else [
            _ms(2026, 11, 10, 1, 0),
            _ms(2026, 11, 10, 1, 5),
            _ms(2026, 11, 10, 1, 10),
        ]
        if ts_list:
            candles = [
                {
                    "open_time_ms": t,
                    "open": 1.0850 + idx * 0.0005,
                    "high": 1.0860 + idx * 0.0005,
                    "low": 1.0840 + idx * 0.0005,
                    "close": 1.0855 + idx * 0.0005,
                    "tick_volume": 100 + idx * 10,
                }
                for idx, t in enumerate(ts_list)
            ]
            self.acct_db.stage_ohlcv_candles(account_id, folder, timeframe, imp_id, sym_id, candles)
            promo = self.acct_db.promote_staged_ohlcv(
                account_id, folder, timeframe, imp_id, sym_id, is_complete_history=True
            )
            self.acct_db.record_verified_coverage(
                account_id,
                folder,
                sym_id,
                timeframe,
                promo["range_start_ms"],
                promo["range_end_ms"],
                promo["staged_count"],
                is_complete_history=True,
                import_id=imp_id,
            )
            self.acct_db.complete_import_operation(
                folder,
                imp_id,
                bars_imported=promo["staged_count"],
                range_start_ms=promo["range_start_ms"],
                range_end_ms=promo["range_end_ms"],
                is_complete_history=True,
            )
        else:
            self.acct_db.complete_import_operation(
                folder,
                imp_id,
                bars_imported=0,
                range_start_ms=None,
                range_end_ms=None,
                is_complete_history=True,
            )

        self.env_db.sync_account_from_authoritative(account_id, self.acct_db)
        chart_cfg = self.env_db.save_chart_config(
            account_id,
            "layout_default_single",
            timeframe,
            slot_index=0,
            symbol_id=sym_id,
            symbol_name=symbol_name,
            chart_style="candles",
            sync={"crosshair": True},
            settings={"showGrid": True},
        )
        self.env_db.set_active_state(
            active_account_id=account_id,
            active_terminal_id=term["terminal_id"],
            active_layout_id="layout_default_single",
            active_chart_id=chart_cfg["chart_id"],
            active_mode="chart",
        )
        return {
            "terminal": term,
            "account": acct,
            "folder": folder,
            "symbol_id": sym_id,
            "chart_config": chart_cfg,
            "import_id": imp_id,
            "times_ms": ts_list,
        }

    def test_first_launch_no_data_returns_clean_empty_state(self) -> None:
        res = self.restorer.restore_active_chart()
        self.assertTrue(res["ok"])
        self.assertEqual(res["status"], "empty")
        self.assertEqual(res["has_active_chart"], False)
        self.assertEqual(res["reason"], "NO_ACTIVE_ACCOUNT")
        self.assertIsNone(res["handoff"])
        self.assertTrue(os.path.isfile(self.env_db.db_path))

    def test_restores_verified_eurusd_m5_chart_without_mt5_across_repeated_restarts(self) -> None:
        seeded = self._seed_verified_active_chart(extra_symbols=["EURUSD.raw", "GBPUSD"])

        # Repeated calls simulate multiple Electron cold restarts with zero MT5 dependency
        for _ in range(3):
            res = mt5_data_bridge._dispatch(
                {"cmd": "restore_active_chart", "data_root": self.data_root}
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["status"], "restored")
            self.assertTrue(res["has_active_chart"])
            self.assertFalse(res["mt5_required"])

            handoff = res["handoff"]
            self.assertEqual(handoff["account_id"], seeded["account"]["account_id"])
            self.assertEqual(handoff["login"], 35914477)
            self.assertEqual(handoff["server"], "VantageMarkets-Live 21")
            self.assertEqual(handoff["symbol"], "EURUSD")
            self.assertEqual(handoff["timeframe"], "5m")
            self.assertEqual(handoff["bar_count"], 3)
            self.assertEqual(handoff["range_start_ms"], seeded["times_ms"][0])
            self.assertEqual(handoff["range_end_ms"], seeded["times_ms"][-1])
            self.assertEqual(handoff["import_id"], seeded["import_id"])
            self.assertEqual(handoff["symbol_metadata"]["digits"], 5)
            self.assertEqual([c["open_time_ms"] for c in handoff["candles"]], seeded["times_ms"])
            self.assertEqual(handoff["chart_config"]["chart_id"], seeded["chart_config"]["chart_id"])
            self.assertEqual(res["layout"]["layout_type"], "1")
            self.assertEqual([s["name"] for s in res["account_symbols"]], ["EURUSD", "EURUSD.raw", "GBPUSD"])

    def test_missing_active_account_and_missing_active_chart_return_empty_cleanly(self) -> None:
        seeded = self._seed_verified_active_chart()
        self.env_db.set_active_state(
            active_account_id=seeded["account"]["account_id"],
            active_terminal_id=seeded["terminal"]["terminal_id"],
            active_layout_id="layout_default_single",
            active_chart_id=None,
        )
        res_no_chart = self.restorer.restore_active_chart()
        self.assertTrue(res_no_chart["ok"])
        self.assertEqual(res_no_chart["status"], "empty")
        self.assertEqual(res_no_chart["reason"], "NO_ACTIVE_CHART")

        self.env_db.set_active_state(active_account_id=None, active_terminal_id=None, active_chart_id=None)
        res_no_acct = self.restorer.restore_active_chart()
        self.assertTrue(res_no_acct["ok"])
        self.assertEqual(res_no_acct["status"], "empty")
        self.assertEqual(res_no_acct["reason"], "NO_ACTIVE_ACCOUNT")

    def test_empty_verified_dataset_restores_without_triggering_error_or_import(self) -> None:
        self._seed_verified_active_chart(times_ms=[])
        res = self.restorer.restore_active_chart()
        self.assertTrue(res["ok"])
        self.assertEqual(res["status"], "restored")
        self.assertTrue(res["handoff"]["is_empty"])
        self.assertEqual(res["handoff"]["bar_count"], 0)
        self.assertEqual(res["handoff"]["candles"], [])

    def test_failure_handling_preserves_existing_databases(self) -> None:
        seeded = self._seed_verified_active_chart()
        paths = self.acct_db.get_account_paths(seeded["folder"])
        _, ohlcv_path, _ = self.acct_db.get_ohlcv_db_path(seeded["folder"], "5m")

        # 1. Invalid OHLCV row in ohlcv_candles -> INVALID_OHLCV_DATA error
        conn = sqlite3.connect(ohlcv_path)
        conn.execute(
            "UPDATE ohlcv_candles SET high = low - 0.1 WHERE open_time_ms = ?",
            (seeded["times_ms"][0],),
        )
        conn.commit()
        conn.close()
        res_invalid = self.restorer.restore_active_chart()
        self.assertFalse(res_invalid["ok"])
        self.assertEqual(res_invalid["error_code"], "INVALID_OHLCV_DATA")
        self.assertTrue(res_invalid["data_preserved"])
        # Restore valid OHLCV value for subsequent assertions
        conn = sqlite3.connect(ohlcv_path)
        conn.execute(
            "UPDATE ohlcv_candles SET high = low + 0.002 WHERE open_time_ms = ?",
            (seeded["times_ms"][0],),
        )
        conn.commit()
        conn.close()

        # 2. Missing coverage registry entry in environment.sqlite -> MISSING_COVERAGE_REGISTRY
        e_conn = sqlite3.connect(self.env_db.db_path)
        saved_cov = e_conn.execute("SELECT * FROM coverage_segments_registry").fetchall()
        cols = [d[1] for d in e_conn.execute("PRAGMA table_info(coverage_segments_registry)").fetchall()]
        e_conn.execute("DELETE FROM coverage_segments_registry")
        e_conn.commit()
        e_conn.close()

        res_no_reg = self.restorer.restore_active_chart()
        self.assertFalse(res_no_reg["ok"])
        self.assertEqual(res_no_reg["error_code"], "MISSING_COVERAGE_REGISTRY")
        self.assertTrue(res_no_reg["data_preserved"])

        # Re-insert coverage registry cleanly
        e_conn = sqlite3.connect(self.env_db.db_path)
        placeholders = ",".join("?" for _ in cols)
        for row in saved_cov:
            e_conn.execute(f"INSERT INTO coverage_segments_registry ({','.join(cols)}) VALUES ({placeholders})", row)
        e_conn.commit()
        e_conn.close()

        # 3. Missing symbol -> MISSING_SYMBOL
        a_conn = sqlite3.connect(paths["assets_db"])
        a_conn.execute("PRAGMA foreign_keys = OFF")
        a_conn.execute("DELETE FROM symbols WHERE symbol_name = 'EURUSD'")
        a_conn.commit()
        a_conn.close()
        res_no_sym = self.restorer.restore_active_chart()
        self.assertFalse(res_no_sym["ok"])
        self.assertEqual(res_no_sym["error_code"], "MISSING_SYMBOL")

        # 4. Missing timeframe partition while coverage exists -> MISSING_TIMEFRAME_PARTITION
        # First re-seed cleanly to restore symbol row, then remove OHLCV partition
        self.dm.factory_reset()
        seeded2 = self._seed_verified_active_chart()
        _, ohlcv_path2, _ = self.acct_db.get_ohlcv_db_path(seeded2["folder"], "5m")
        os.remove(ohlcv_path2)
        res_missing_part = self.restorer.restore_active_chart()
        self.assertFalse(res_missing_part["ok"])
        self.assertEqual(res_missing_part["error_code"], "MISSING_TIMEFRAME_PARTITION")

        # 5. Migration pending (`user_version < expected`) must never auto-migrate/overwrite silently
        e_conn = sqlite3.connect(self.env_db.db_path)
        e_conn.execute("PRAGMA user_version = 0")
        e_conn.commit()
        e_conn.close()
        res_mig = self.restorer.restore_active_chart()
        self.assertFalse(res_mig["ok"])
        self.assertEqual(res_mig["error_code"], "DATABASE_MIGRATION_REQUIRED")
        self.assertTrue(res_mig["data_preserved"])

        # 6. Corrupted environment.sqlite bytes must never silently recreate/wipe DB
        with open(self.env_db.db_path, "wb") as fh:
            fh.write(b"not-a-valid-sqlite-header")
        res_corrupt = self.restorer.restore_active_chart()
        self.assertFalse(res_corrupt["ok"])
        self.assertEqual(res_corrupt["error_code"], "DATABASE_CORRUPTED")
        self.assertTrue(res_corrupt["data_preserved"])
        with open(self.env_db.db_path, "rb") as fh:
            self.assertEqual(fh.read(), b"not-a-valid-sqlite-header")

    def test_data_management_deletions_prevent_restoring_deleted_datasets(self) -> None:
        # 1. Delete timeframe clears active chart -> restore returns empty cleanly
        seeded1 = self._seed_verified_active_chart(symbol_name="EURUSD", timeframe="5m")
        self.dm.delete_timeframe_dataset(seeded1["account"]["account_id"], "5m")
        res_after_tf = self.restorer.restore_active_chart()
        self.assertTrue(res_after_tf["ok"])
        self.assertEqual(res_after_tf["status"], "empty")

        # 2. Delete symbol clears active chart -> restore returns empty cleanly
        self.dm.factory_reset()
        seeded2 = self._seed_verified_active_chart(symbol_name="GBPUSD", timeframe="1h")
        self.dm.delete_symbol_dataset(seeded2["account"]["account_id"], "GBPUSD")
        res_after_sym = self.restorer.restore_active_chart()
        self.assertTrue(res_after_sym["ok"])
        self.assertEqual(res_after_sym["status"], "empty")

        # 3. Delete account clears active workspace -> restore returns empty cleanly
        self.dm.factory_reset()
        seeded3 = self._seed_verified_active_chart(symbol_name="USDJPY", timeframe="15m")
        self.dm.delete_account(seeded3["account"]["account_id"])
        res_after_acct = self.restorer.restore_active_chart()
        self.assertTrue(res_after_acct["ok"])
        self.assertEqual(res_after_acct["status"], "empty")

        # 4. Factory reset leaves startup cleanly empty
        self._seed_verified_active_chart(symbol_name="EURUSD", timeframe="5m")
        self.dm.factory_reset()
        res_after_reset = self.restorer.restore_active_chart()
        self.assertTrue(res_after_reset["ok"])
        self.assertEqual(res_after_reset["status"], "empty")


if __name__ == "__main__":
    unittest.main()
