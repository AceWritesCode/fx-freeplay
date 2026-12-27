from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import (
    AccountDatabaseManager,
    DataManagementService,
    DatabaseError,
    EnvironmentDatabaseManager,
)
from db.data_management import _safe_resolve_within, _validate_data_root_safety
from db.ids import make_symbol_id
import mt5_data_bridge
from mt5_data_handler import DiscoveredSymbol, SymbolMetadata


def _ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


class TestDataManagementService(unittest.TestCase):
    def setUp(self) -> None:
        self._outer = tempfile.TemporaryDirectory()
        self.outer_dir = self._outer.name
        self.data_root = os.path.join(self.outer_dir, "Data")
        self.prefs_file = os.path.join(self.outer_dir, "ui_preferences.json")
        with open(self.prefs_file, "w", encoding="utf-8") as fh:
            fh.write('{"theme":"dark","layout":"2x2"}\n')

        self.env_db = EnvironmentDatabaseManager(data_root=self.data_root)
        self.env_db.initialize(verify_full=True)
        self.acct_db = AccountDatabaseManager(data_root=self.data_root)
        self.dm = DataManagementService(data_root=self.data_root)

        self.term_used = self.env_db.register_terminal(
            r"C:\Program Files\MetaTrader 5\terminal64.exe",
            os.path.join(self.outer_dir, "mt5_profile_1"),
            name="MT5 Main",
        )
        self.term_unused = self.env_db.register_terminal(
            r"C:\Program Files\MetaTrader 5 Unused\terminal64.exe",
            os.path.join(self.outer_dir, "mt5_profile_unused"),
            name="MT5 Unused",
        )

        # Register account 1 & account 2 in both environment.sqlite and per-account DBs
        self.acct1 = self.env_db.register_account(
            "BrokerA-Live",
            10001,
            company="Broker A",
            account_name="Primary",
            currency="USD",
            terminal_id=self.term_used["terminal_id"],
        )
        self.acct1_init = self.acct_db.initialize_account_databases(
            "BrokerA-Live", 10001, company="Broker A", account_name="Primary", currency="USD"
        )
        self.acct2 = self.env_db.register_account(
            "BrokerB-Demo",
            20002,
            company="Broker B",
            account_name="Secondary",
            currency="EUR",
            terminal_id=self.term_used["terminal_id"],
        )
        self.acct2_init = self.acct_db.initialize_account_databases(
            "BrokerB-Demo", 20002, company="Broker B", account_name="Secondary", currency="EUR"
        )
        self.env_db.set_active_state(
            active_terminal_id=self.term_used["terminal_id"],
            active_account_id=self.acct1["account_id"],
        )

    def tearDown(self) -> None:
        self._outer.cleanup()

    def _seed_candles(
        self,
        account_id: str,
        folder: str,
        source_id: str,
        symbol_name: str,
        timeframe: str,
        times_ms: list[int],
    ) -> str:
        self.acct_db.upsert_symbols_and_metadata(
            account_id,
            folder,
            source_id,
            [DiscoveredSymbol(name=symbol_name, path=f"Forex\\{symbol_name}")],
            metadata_by_symbol={
                symbol_name: SymbolMetadata(
                    name=symbol_name,
                    path=f"Forex\\{symbol_name}",
                    digits=5,
                    point=0.00001,
                    currency_base=symbol_name[:3],
                    currency_profit=symbol_name[3:6] or "USD",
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
        candles = [
            {
                "open_time_ms": t,
                "open": 1.10 + idx * 0.001,
                "high": 1.11 + idx * 0.001,
                "low": 1.09 + idx * 0.001,
                "close": 1.105 + idx * 0.001,
                "tick_volume": 50 + idx,
            }
            for idx, t in enumerate(times_ms)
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
        self.env_db.sync_account_from_authoritative(account_id, self.acct_db)
        return sym_id

    def test_inspect_data_management_reports_real_sqlite_metrics(self) -> None:
        t1, t2 = _ms(2026, 11, 10, 1, 0), _ms(2026, 11, 10, 1, 5)
        t3, t4, t5 = _ms(2026, 11, 10, 2, 0), _ms(2026, 11, 10, 3, 0), _ms(2026, 11, 10, 4, 0)

        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1, t2],
        )
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "1h", [t3],
        )
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "GBPUSD", "1h", [t4, t5],
        )
        self._seed_candles(
            self.acct2["account_id"], self.acct2["account_folder"], self.acct2["source_id"],
            "XAUUSD", "15m", [t3, t4],
        )

        report = self.dm.inspect_data_management()
        self.assertTrue(report["ok"])
        self.assertEqual(os.path.normpath(report["data_root"]), os.path.normpath(self.data_root))

        env = report["environment"]
        self.assertTrue(env["exists"])
        self.assertGreater(env["file_size_bytes"], 0)
        self.assertEqual(env["schema_version"], 1)
        self.assertEqual(env["integrity_status"], "quick_ok")
        self.assertEqual(len(env["terminals"]), 2)
        in_use_by_id = {t["terminal_id"]: t["in_use"] for t in env["terminals"]}
        self.assertTrue(in_use_by_id[self.term_used["terminal_id"]])
        self.assertFalse(in_use_by_id[self.term_unused["terminal_id"]])

        totals = report["totals"]
        self.assertEqual(totals["account_count"], 2)
        self.assertEqual(totals["partition_count"], 3)
        self.assertEqual(totals["total_candles"], 7)

        acct1_rep = next(a for a in report["accounts"] if a["account_id"] == self.acct1["account_id"])
        self.assertEqual(acct1_rep["total_candles"], 5)
        self.assertEqual(acct1_rep["sources_db"]["status"], "ready")
        self.assertEqual(acct1_rep["assets_db"]["status"], "ready")
        self.assertEqual(acct1_rep["assets_db"]["symbol_count"], 2)
        self.assertEqual(len(acct1_rep["sources_db"]["import_operations"]), 3)

        part_1h = next(p for p in acct1_rep["ohlcv_partitions"] if p["timeframe_id"] == "1h")
        self.assertEqual(part_1h["candle_count"], 3)
        self.assertEqual(part_1h["earliest_ms"], t3)
        self.assertEqual(part_1h["latest_ms"], t5)
        self.assertEqual(len(part_1h["symbols"]), 2)

    def test_delete_timeframe_dataset_removes_partition_and_wal_shm_only(self) -> None:
        t1, t2 = _ms(2026, 11, 10, 1, 0), _ms(2026, 11, 10, 1, 5)
        t3 = _ms(2026, 11, 10, 2, 0)
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1, t2],
        )
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "1h", [t3],
        )

        _, path_5m, _ = self.acct_db.get_ohlcv_db_path(self.acct1["account_folder"], "5m")
        _, path_1h, _ = self.acct_db.get_ohlcv_db_path(self.acct1["account_folder"], "1h")
        # Create dummy WAL/SHM sidecars next to 5m partition to ensure complete sidecar cleanup
        for suffix in ("-wal", "-shm"):
            with open(f"{path_5m}{suffix}", "wb") as fh:
                fh.write(b"wal-test")

        res = self.dm.delete_timeframe_dataset(self.acct1["account_id"], "5m")
        self.assertTrue(res["ok"])
        self.assertEqual(res["deleted_candles"], 2)
        self.assertEqual(res["deleted_coverage_segments"], 1)

        self.assertFalse(os.path.exists(path_5m))
        self.assertFalse(os.path.exists(f"{path_5m}-wal"))
        self.assertFalse(os.path.exists(f"{path_5m}-shm"))
        self.assertTrue(os.path.isfile(path_1h))

        # Authoritative coverage & environment resources reflect removal while keeping 1h intact
        report = self.dm.inspect_data_management()
        acct1_rep = next(a for a in report["accounts"] if a["account_id"] == self.acct1["account_id"])
        self.assertEqual([p["timeframe_id"] for p in acct1_rep["ohlcv_partitions"]], ["1h"])
        self.assertEqual(acct1_rep["total_candles"], 1)

    def test_delete_symbol_dataset_handles_exclusive_and_shared_partitions(self) -> None:
        t1, t2 = _ms(2026, 11, 10, 1, 0), _ms(2026, 11, 10, 1, 5)
        t3, t4 = _ms(2026, 11, 10, 2, 0), _ms(2026, 11, 10, 3, 0)
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1, t2],
        )
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "1h", [t3],
        )
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "GBPUSD", "1h", [t4],
        )

        _, path_5m, _ = self.acct_db.get_ohlcv_db_path(self.acct1["account_folder"], "5m")
        _, path_1h, _ = self.acct_db.get_ohlcv_db_path(self.acct1["account_folder"], "1h")

        res = self.dm.delete_symbol_dataset(self.acct1["account_id"], "EURUSD")
        self.assertTrue(res["ok"])
        self.assertEqual(res["deleted_candles"], 3)
        self.assertEqual(res["removed_partitions"], ["5m"])
        self.assertEqual(res["updated_partitions"], ["1h"])

        self.assertFalse(os.path.exists(path_5m))
        self.assertTrue(os.path.isfile(path_1h))

        gbp_read = self.acct_db.read_verified_ohlcv(self.acct1["account_id"], "GBPUSD", "1h")
        self.assertEqual(gbp_read["bar_count"], 1)
        self.assertIsNone(self.acct_db.get_symbol_and_metadata(self.acct1["account_id"], "EURUSD"))

    def test_delete_account_removes_folder_clears_active_state_and_preserves_other_account(self) -> None:
        t1 = _ms(2026, 11, 10, 1, 0)
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1],
        )
        self._seed_candles(
            self.acct2["account_id"], self.acct2["account_folder"], self.acct2["source_id"],
            "XAUUSD", "15m", [t1],
        )

        acct1_dir = self.acct_db.get_account_paths(self.acct1["account_folder"])["account_dir"]
        self.assertTrue(os.path.isdir(acct1_dir))

        res = self.dm.delete_account(self.acct1["account_id"])
        self.assertTrue(res["ok"])
        self.assertFalse(os.path.exists(acct1_dir))

        report = self.dm.inspect_data_management()
        self.assertIsNone(report["environment"]["state"]["active_account_id"])
        self.assertEqual([a["account_id"] for a in report["accounts"]], [self.acct2["account_id"]])
        self.assertEqual(report["totals"]["total_candles"], 1)

    def test_delete_terminal_blocks_in_use_and_deletes_unused(self) -> None:
        with self.assertRaises(DatabaseError) as ctx:
            self.dm.delete_terminal(self.term_used["terminal_id"])
        self.assertEqual(ctx.exception.code, "TERMINAL_IN_USE")

        res = self.dm.delete_terminal(self.term_unused["terminal_id"])
        self.assertTrue(res["ok"])
        self.assertEqual(res["deleted_terminal_id"], self.term_unused["terminal_id"])

        report = self.dm.inspect_data_management()
        self.assertEqual([t["terminal_id"] for t in report["environment"]["terminals"]], [self.term_used["terminal_id"]])

    def test_active_import_blocks_all_destructive_operations(self) -> None:
        t1 = _ms(2026, 11, 10, 1, 0)
        sym_id = self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1],
        )
        self.acct_db.begin_import_operation(
            self.acct1["account_folder"],
            self.acct1["source_id"],
            "full_history",
            symbol_id=sym_id,
            symbol_name="EURUSD",
            timeframe_id="5m",
        )

        for action in (
            lambda: self.dm.delete_timeframe_dataset(self.acct1["account_id"], "5m"),
            lambda: self.dm.delete_symbol_dataset(self.acct1["account_id"], "EURUSD"),
            lambda: self.dm.delete_account(self.acct1["account_id"]),
            lambda: self.dm.factory_reset(),
        ):
            with self.assertRaises(DatabaseError) as ctx:
                action()
            self.assertEqual(ctx.exception.code, "ACTIVE_IMPORT_IN_PROGRESS")

    def test_path_traversal_and_root_safety_rejected(self) -> None:
        with self.assertRaises(DatabaseError) as ctx1:
            _validate_data_root_safety("C:\\")
        self.assertEqual(ctx1.exception.code, "SAFETY_VALIDATION_FAILED")

        with self.assertRaises(DatabaseError) as ctx2:
            _safe_resolve_within(self.data_root, "../ui_preferences.json")
        self.assertEqual(ctx2.exception.code, "PATH_TRAVERSAL")

        # Simulate tampered account_folder in environment.sqlite
        conn = sqlite3.connect(self.env_db.db_path)
        conn.execute(
            "UPDATE accounts SET account_folder = ? WHERE account_id = ?",
            ("../../../outside", self.acct1["account_id"]),
        )
        conn.commit()
        conn.close()

        with self.assertRaises(DatabaseError) as ctx3:
            self.dm.delete_account(self.acct1["account_id"])
        self.assertIn(ctx3.exception.code, ("INVALID_IDENTITY", "PATH_TRAVERSAL"))

    def test_failed_deletion_does_not_corrupt_registry_entries(self) -> None:
        t1 = _ms(2026, 11, 10, 1, 0)
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1],
        )

        with mock.patch("db.data_management.os.remove", side_effect=PermissionError("locked by handle")):
            with self.assertRaises(DatabaseError) as ctx:
                self.dm.delete_timeframe_dataset(self.acct1["account_id"], "5m")
            self.assertEqual(ctx.exception.code, "DATABASE_DELETE_FAILED")

        # Coverage & database_resources registries remain intact & consistent
        verified = self.acct_db.read_verified_ohlcv(self.acct1["account_id"], "EURUSD", "5m")
        self.assertEqual(verified["bar_count"], 1)
        report = self.dm.inspect_data_management()
        acct1_rep = next(a for a in report["accounts"] if a["account_id"] == self.acct1["account_id"])
        self.assertEqual(len(acct1_rep["ohlcv_partitions"]), 1)

    def test_factory_reset_is_bounded_reinitializes_cleanly_and_preserves_ui_prefs(self) -> None:
        t1 = _ms(2026, 11, 10, 1, 0)
        self._seed_candles(
            self.acct1["account_id"], self.acct1["account_folder"], self.acct1["source_id"],
            "EURUSD", "5m", [t1],
        )

        # Bridge rejects factory_reset without explicit confirm='RESET'
        rejected = mt5_data_bridge._dispatch({"cmd": "factory_reset", "data_root": self.data_root})
        self.assertFalse(rejected["ok"])
        self.assertEqual(rejected["error_code"], "CONFIRMATION_REQUIRED")

        res = mt5_data_bridge._dispatch(
            {"cmd": "factory_reset", "data_root": self.data_root, "confirm": "RESET"}
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["deleted_accounts"], 2)
        self.assertTrue(res["reinitialized"])
        self.assertEqual(res["schema_version"], 1)

        # UI preferences outside data_root remain untouched
        with open(self.prefs_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read(), '{"theme":"dark","layout":"2x2"}\n')

        # Fresh environment.sqlite accepts brand-new registrations immediately
        new_report = self.dm.inspect_data_management()
        self.assertEqual(new_report["totals"]["account_count"], 0)
        self.assertEqual(new_report["totals"]["total_candles"], 0)
        fresh_term = self.env_db.register_terminal(
            r"C:\Program Files\MetaTrader 5\terminal64.exe",
            os.path.join(self.outer_dir, "mt5_profile_fresh"),
        )
        self.assertTrue(fresh_term["terminal_id"])


if __name__ == "__main__":
    unittest.main()
