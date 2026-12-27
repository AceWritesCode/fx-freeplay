from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db import (
    AccountDatabaseManager,
    DatabaseIntegrityError,
    MissingDatabaseError,
    SymbolNotFoundError,
)
from db.ids import make_symbol_id
from mt5_data_handler import DiscoveredSymbol, SymbolMetadata


def _ms(year: int, month: int, day: int, hour: int = 0) -> int:
    return int(datetime(year, month, day, hour, 0, tzinfo=timezone.utc).timestamp() * 1000)


class TestAccountDBPhase2B(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = self._tmp.name
        self.db = AccountDatabaseManager(data_root=self.data_root)
        self.init_res = self.db.initialize_account_databases(
            "Demo-Server",
            1001,
            company="Test Broker",
            account_name="Tester",
            currency="USD",
        )
        self.account_id = self.init_res["account_id"]
        self.source_id = self.init_res["source_id"]
        self.folder = self.init_res["account_folder"]

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_upsert_symbols_and_exact_metadata_lookup(self) -> None:
        symbols = [
            DiscoveredSymbol(
                name="EURUSD.raw",
                path="Forex\\Majors\\EURUSD.raw",
                description="Euro US Dollar Raw",
                category="Forex",
                sub_category="Majors",
                trade_mode=4,
            ),
            DiscoveredSymbol(
                name="EURUSD",
                path="Forex\\Standard\\EURUSD",
                description="Euro US Dollar Standard",
                category="Forex",
                sub_category="Standard",
                trade_mode=4,
            ),
            DiscoveredSymbol(
                name="BTCUSDm",
                path="Crypto\\BTCUSDm",
                trade_mode=0,
            ),
        ]
        meta_raw = SymbolMetadata(
            name="EURUSD.raw",
            path="Forex\\Majors\\EURUSD.raw",
            digits=5,
            point=0.00001,
            tick_size=0.00001,
            contract_size=100000.0,
            spread=None,  # Missing optional spread must not be fabricated as 0 in logical response
            currency_base="EUR",
            currency_profit="USD",
            # tick_value, volume_min intentionally omitted -> must stay None
        )

        res = self.db.upsert_symbols_and_metadata(
            self.account_id,
            self.folder,
            self.source_id,
            symbols,
            metadata_by_symbol={"EURUSD.raw": meta_raw},
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["upserted_symbols"], 3)
        self.assertEqual(res["upserted_metadata"], 1)

        # Exact lookup matches EURUSD.raw and EURUSD independently
        got_raw = self.db.get_symbol_and_metadata(self.account_id, "EURUSD.raw")
        self.assertIsNotNone(got_raw)
        assert got_raw is not None
        self.assertEqual(got_raw["symbol_name"], "EURUSD.raw")
        self.assertEqual(got_raw["group_path"], "Forex\\Majors\\EURUSD.raw")
        self.assertTrue(got_raw["is_tradable"])
        self.assertIsNotNone(got_raw["metadata"])
        assert got_raw["metadata"] is not None
        self.assertEqual(got_raw["metadata"]["digits"], 5)
        self.assertEqual(got_raw["metadata"]["point"], 0.00001)
        self.assertIsNone(got_raw["metadata"]["tick_value"])
        self.assertIsNone(got_raw["metadata"]["volume_min"])
        self.assertIsNone(got_raw["metadata"]["spread"])

        got_std = self.db.get_symbol_and_metadata(self.account_id, "EURUSD")
        self.assertIsNotNone(got_std)
        assert got_std is not None
        self.assertEqual(got_std["symbol_name"], "EURUSD")
        self.assertIsNone(got_std["metadata"])  # Did not fabricate metadata!

        # Case-sensitive and suffix-sensitive: 'eurusd.raw' or 'EURUSD.pro' must NOT match
        self.assertIsNone(self.db.get_symbol_and_metadata(self.account_id, "eurusd.raw"))
        with self.assertRaises(SymbolNotFoundError):
            self.db.get_symbol_and_metadata(
                self.account_id, "EURUSD.pro", raise_if_not_found=True
            )

        # Unrelated symbol BTCUSDm preserves is_tradable=False and isn't clobbered by subsequent upsert
        self.db.upsert_symbols_and_metadata(
            self.account_id,
            self.folder,
            self.source_id,
            [symbols[0]],
        )
        got_btc = self.db.get_symbol_and_metadata(self.account_id, "BTCUSDm")
        self.assertIsNotNone(got_btc)
        assert got_btc is not None
        self.assertFalse(got_btc["is_tradable"])

    def test_read_verified_ohlcv_excludes_staging_and_distinguishes_empty_vs_failure(self) -> None:
        sym = DiscoveredSymbol(name="EURUSD", path="Forex\\EURUSD")
        self.db.upsert_symbols_and_metadata(self.account_id, self.folder, self.source_id, [sym])
        sym_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")

        # 1. Valid empty dataset (no OHLCV DB created yet, 0 coverage) -> is_empty=True
        empty_res = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertTrue(empty_res["ok"])
        self.assertTrue(empty_res["is_empty"])
        self.assertEqual(empty_res["candles"], [])

        # 2. Missing symbol raises SymbolNotFoundError (never confused with empty candles)
        with self.assertRaises(SymbolNotFoundError):
            self.db.read_verified_ohlcv(self.account_id, "GBPUSD", "1h")

        # 3. Stage candles WITHOUT promoting -> read_verified_ohlcv MUST NOT leak staging data!
        imp_staged_only = self.db.begin_import_operation(
            self.folder, self.source_id, "full_history", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        t1, t2 = _ms(2026, 11, 10, 1), _ms(2026, 11, 10, 2)
        self.db.stage_ohlcv_candles(
            self.account_id,
            self.folder,
            "1h",
            imp_staged_only,
            sym_id,
            [
                {"open_time_ms": t2, "open": 1.2, "high": 1.3, "low": 1.1, "close": 1.25},
                {"open_time_ms": t1, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15},
            ],
        )
        # In-flight 'started' operation blocks authoritative readiness cleanly
        with self.assertRaises(DatabaseIntegrityError):
            self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")

        # Reconcile cleans unpromoted staging and completes safely; verified candles remain 0!
        self.db.reconcile_account(self.account_id, self.folder)
        after_reconcile = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertTrue(after_reconcile["is_empty"])
        self.assertEqual(after_reconcile["candles"], [])

        # 4. Stage, promote, record coverage, complete -> read_verified_ohlcv returns sorted candles
        imp_ok = self.db.begin_import_operation(
            self.folder, self.source_id, "full_history", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id,
            self.folder,
            "1h",
            imp_ok,
            sym_id,
            [
                {"open_time_ms": t2, "open": 1.2, "high": 1.3, "low": 1.1, "close": 1.25, "tick_volume": 20},
                {"open_time_ms": t1, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "tick_volume": 10},
            ],
        )
        promo = self.db.promote_staged_ohlcv(
            self.account_id, self.folder, "1h", imp_ok, sym_id, is_complete_history=True
        )
        self.db.record_verified_coverage(
            self.account_id,
            self.folder,
            sym_id,
            "1h",
            promo["range_start_ms"],
            promo["range_end_ms"],
            promo["staged_count"],
            is_complete_history=True,
            import_id=imp_ok,
        )
        self.db.complete_import_operation(
            self.folder,
            imp_ok,
            bars_imported=promo["staged_count"],
            range_start_ms=promo["range_start_ms"],
            range_end_ms=promo["range_end_ms"],
            is_complete_history=True,
        )

        verified = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h", full_integrity=True)
        self.assertFalse(verified["is_empty"])
        self.assertEqual(verified["bar_count"], 2)
        self.assertEqual([c["open_time_ms"] for c in verified["candles"]], [t1, t2])

        # 5. Tamper: delete authoritative candles while coverage exists -> DatabaseIntegrityError
        _, ohlcv_path, _ = self.db.get_ohlcv_db_path(self.folder, "1h")
        conn = sqlite3.connect(ohlcv_path)
        conn.execute("DELETE FROM ohlcv_candles")
        conn.commit()
        conn.close()
        with self.assertRaises(DatabaseIntegrityError):
            self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")

    def test_bounds_coalesce_safe_replacement_and_crash_recovery(self) -> None:
        self.db.upsert_symbols_and_metadata(
            self.account_id,
            self.folder,
            self.source_id,
            [
                DiscoveredSymbol(name="EURUSD", path="Forex\\EURUSD"),
                DiscoveredSymbol(name="GBPUSD", path="Forex\\GBPUSD"),
            ],
        )
        eu_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")
        gb_id = make_symbol_id(self.account_id, self.source_id, "GBPUSD")

        empty_bounds = self.db.get_ohlcv_series_bounds(self.account_id, self.folder, eu_id, "1h")
        self.assertFalse(empty_bounds["exists"])
        self.assertEqual(empty_bounds["bar_count"], 0)

        # Seed both EURUSD and GBPUSD in same 1h partition
        t1, t2, t3 = _ms(2026, 11, 6, 20), _ms(2026, 11, 6, 21), _ms(2026, 11, 8, 22)
        imp_gb = self.db.begin_import_operation(
            self.folder, self.source_id, "full_history", symbol_id=gb_id, symbol_name="GBPUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id, self.folder, "1h", imp_gb, gb_id,
            [{"open_time_ms": t1, "open": 1.3, "high": 1.31, "low": 1.29, "close": 1.305}],
        )
        p_gb = self.db.promote_staged_ohlcv(self.account_id, self.folder, "1h", imp_gb, gb_id, is_complete_history=True)
        self.db.record_verified_coverage(
            self.account_id, self.folder, gb_id, "1h", p_gb["range_start_ms"], p_gb["range_end_ms"], 1,
            is_complete_history=True, import_id=imp_gb,
        )
        self.db.complete_import_operation(self.folder, imp_gb, bars_imported=1, range_start_ms=t1, range_end_ms=t1, is_complete_history=True)

        imp_eu1 = self.db.begin_import_operation(
            self.folder, self.source_id, "full_history", symbol_id=eu_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id, self.folder, "1h", imp_eu1, eu_id,
            [
                {"open_time_ms": t1, "open": 1.1, "high": 1.11, "low": 1.09, "close": 1.105},
                {"open_time_ms": t2, "open": 1.105, "high": 1.12, "low": 1.10, "close": 1.115},
            ],
        )
        p_eu1 = self.db.promote_staged_ohlcv(self.account_id, self.folder, "1h", imp_eu1, eu_id, is_complete_history=True)
        self.db.record_verified_coverage(
            self.account_id, self.folder, eu_id, "1h", p_eu1["range_start_ms"], p_eu1["range_end_ms"], 2,
            is_complete_history=True, import_id=imp_eu1,
        )
        self.db.complete_import_operation(self.folder, imp_eu1, bars_imported=2, range_start_ms=t1, range_end_ms=t2, is_complete_history=True)

        # Incremental weekend update + coalesce_verified_coverage -> 1 continuous segment covering [t1..t3]
        imp_inc = self.db.begin_import_operation(
            self.folder, self.source_id, "refresh_incremental", symbol_id=eu_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id, self.folder, "1h", imp_inc, eu_id,
            [
                {"open_time_ms": t2, "open": 1.105, "high": 1.12, "low": 1.10, "close": 1.115},
                {"open_time_ms": t3, "open": 1.12, "high": 1.13, "low": 1.11, "close": 1.125},
            ],
        )
        p_inc = self.db.promote_staged_ohlcv(self.account_id, self.folder, "1h", imp_inc, eu_id, is_complete_history=True)
        self.assertEqual(p_inc["inserted_count"], 1)
        self.assertEqual(p_inc["preexisting_count"], 1)
        cov_seg = self.db.coalesce_verified_coverage(
            self.account_id, self.folder, eu_id, "1h", is_complete_history=True, import_id=imp_inc
        )
        self.db.complete_import_operation(self.folder, imp_inc, bars_imported=3, range_start_ms=t1, range_end_ms=t3, is_complete_history=True)
        self.assertEqual(cov_seg["range_start_ms"], t1)
        self.assertEqual(cov_seg["range_end_ms"], t3)
        self.assertEqual(cov_seg["bar_count"], 3)

        # Crash BEFORE replacement swap commit -> old 3 EURUSD candles & coverage stay intact
        t_rep1, t_rep2 = _ms(2026, 11, 10, 10), _ms(2026, 11, 10, 11)
        imp_abort = self.db.begin_import_operation(
            self.folder, self.source_id, "refresh_full_replacement", symbol_id=eu_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id, self.folder, "1h", imp_abort, eu_id,
            [{"open_time_ms": t_rep1, "open": 1.2, "high": 1.21, "low": 1.19, "close": 1.205}],
        )
        rec_before = self.db.reconcile_account(self.account_id, self.folder)
        self.assertEqual(rec_before["reconciled"][0]["action"], "cleaned_staging_marked_interrupted")
        eu_after_abort = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertEqual(eu_after_abort["bar_count"], 3)

        # Refusing replacement with no staged rows must preserve existing data
        imp_empty = self.db.begin_import_operation(
            self.folder, self.source_id, "refresh_full_replacement", symbol_id=eu_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        with self.assertRaises(DatabaseIntegrityError):
            self.db.replace_ohlcv_from_staging(
                self.account_id, self.folder, "1h", imp_empty, eu_id, is_complete_history=False
            )
        self.db.fail_import_operation(self.folder, imp_empty, error_code="EMPTY", error_message="empty", status="failed")
        self.assertEqual(self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")["bar_count"], 3)

        # Full replacement commit followed by crash BEFORE coverage update -> reconcile_account finalizes replacement & clears old segment
        imp_rep = self.db.begin_import_operation(
            self.folder, self.source_id, "refresh_full_replacement", symbol_id=eu_id, symbol_name="EURUSD", timeframe_id="1h"
        )
        self.db.stage_ohlcv_candles(
            self.account_id, self.folder, "1h", imp_rep, eu_id,
            [
                {"open_time_ms": t_rep1, "open": 1.2, "high": 1.21, "low": 1.19, "close": 1.205},
                {"open_time_ms": t_rep2, "open": 1.205, "high": 1.22, "low": 1.20, "close": 1.215},
            ],
        )
        rep_res = self.db.replace_ohlcv_from_staging(
            self.account_id, self.folder, "1h", imp_rep, eu_id, is_complete_history=False
        )
        self.assertEqual(rep_res["replaced_previous_count"], 3)
        self.assertEqual(rep_res["inserted_count"], 2)

        rec_after_commit = self.db.reconcile_account(self.account_id, self.folder)
        self.assertEqual(rec_after_commit["reconciled"][0]["action"], "finalized_promoted_import")

        eu_final = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1h")
        self.assertEqual(eu_final["bar_count"], 2)
        self.assertEqual([c["open_time_ms"] for c in eu_final["candles"]], [t_rep1, t_rep2])
        self.assertEqual(len(eu_final["coverage_segments"]), 1)
        self.assertEqual(eu_final["coverage_segments"][0]["range_start_ms"], t_rep1)
        # Unrelated symbol GBPUSD remained completely untouched in the same partition DB!
        gb_final = self.db.read_verified_ohlcv(self.account_id, "GBPUSD", "1h")
        self.assertEqual(gb_final["bar_count"], 1)

    def test_read_verified_ohlcv_bounded_recent_window_preserves_full_history(self) -> None:
        sym = DiscoveredSymbol(name="EURUSD", path="Forex\\EURUSD")
        self.db.upsert_symbols_and_metadata(self.account_id, self.folder, self.source_id, [sym])
        sym_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")
        base_ms = 1750000000000
        candles = [
            {
                "open_time_ms": base_ms + i * 60_000,
                "open": 1.1 + i * 0.0001,
                "high": 1.1 + i * 0.0001 + 0.0002,
                "low": 1.1 + i * 0.0001 - 0.0002,
                "close": 1.1 + i * 0.0001 + 0.0001,
                "tick_volume": 100 + i,
                "real_volume": 0,
                "spread": 5,
            }
            for i in range(120)
        ]
        imp_id = self.db.begin_import_operation(
            self.folder, self.source_id, "full_history", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="1m"
        )
        self.db.stage_ohlcv_candles(self.account_id, self.folder, "1m", imp_id, sym_id, candles)
        promo = self.db.promote_staged_ohlcv(
            self.account_id, self.folder, "1m", imp_id, sym_id, is_complete_history=True
        )
        self.db.record_verified_coverage(
            self.account_id,
            self.folder,
            sym_id,
            "1m",
            promo["range_start_ms"],
            promo["range_end_ms"],
            promo["staged_count"],
            is_complete_history=True,
            import_id=imp_id,
        )
        self.db.complete_import_operation(
            self.folder,
            imp_id,
            bars_imported=promo["staged_count"],
            range_start_ms=promo["range_start_ms"],
            range_end_ms=promo["range_end_ms"],
            is_complete_history=True,
        )

        windowed = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1m", max_bars=25)
        self.assertEqual(windowed["bar_count"], 25)
        self.assertEqual(windowed["total_bar_count"], 120)
        self.assertTrue(windowed["is_windowed"])
        self.assertEqual(windowed["range_start_ms"], candles[95]["open_time_ms"])
        self.assertEqual(windowed["range_end_ms"], candles[119]["open_time_ms"])
        self.assertEqual(windowed["total_range_start_ms"], candles[0]["open_time_ms"])
        self.assertEqual(windowed["total_range_end_ms"], candles[119]["open_time_ms"])

        full_read = self.db.read_verified_ohlcv(self.account_id, "EURUSD", "1m")
        self.assertEqual(full_read["bar_count"], 120)
        self.assertFalse(full_read["is_windowed"])


if __name__ == "__main__":
    unittest.main()
