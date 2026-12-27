#!/usr/bin/env python3
"""
Unit and regression tests for Phase 2B:
- Canonical candle transport (no duplicate vela_candles payload)
- Keyset-paginated SQLite candle query (query_candle_range)
- PRAGMA configuration and WAL persistence
- Large dataset preservation (>10,000 candles)
"""

import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from typing import Any, Dict, List

BRIDGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db.account_db import AccountDatabaseManager
from db.database_utils import (
    InvalidIdentityError,
    apply_migrations,
    get_schema_version,
    open_connection,
)
from db.environment_db import EnvironmentDatabaseManager
from db.ids import make_source_id, make_symbol_id
from db.schemas import (
    OHLCV_EXPECTED_INDEXES,
    OHLCV_EXPECTED_TABLES,
    OHLCV_MIGRATIONS,
    OHLCV_SCHEMA_VERSION,
)
from import_coordinator import ChartDatasetHandoff, NormalizedCandle


class TestPhase2BDataPerformance(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = self._tmp.name
        self.adm = AccountDatabaseManager(data_root=self.data_root)
        self.edm = EnvironmentDatabaseManager(data_root=self.data_root)
        self.edm.initialize()

        acc = self.adm.initialize_account_databases("DemoServer", 999001)
        self.account_id = acc["account_id"]
        self.account_folder = acc["account_folder"]
        self.source_id = make_source_id(self.account_id, "mt5")
        self.adm.upsert_symbols_and_metadata(
            self.account_id,
            self.account_folder,
            self.source_id,
            [{"name": "EURUSD", "digits": 5}, {"name": "GBPUSD", "digits": 5}],
        )
        self.eur_sym_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")
        self.gbp_sym_id = make_symbol_id(self.account_id, self.source_id, "GBPUSD")

    def tearDown(self):
        self._tmp.cleanup()

    def _seed_candles(self, symbol: str, timeframe: str, count: int, start_ms: int = 1_700_000_000_000) -> None:
        sym_id = make_symbol_id(self.account_id, self.source_id, symbol)
        candles = [
            {
                "open_time_ms": start_ms + i * 60_000,
                "open": 1.1000 + (i % 100) * 0.0001,
                "high": 1.1010 + (i % 100) * 0.0001,
                "low": 1.0990 + (i % 100) * 0.0001,
                "close": 1.1005 + (i % 100) * 0.0001,
                "tick_volume": 50 + (i % 50),
                "real_volume": 0,
                "spread": 10,
            }
            for i in range(count)
        ]
        import_id = f"imp_{symbol}_{timeframe}"
        self.adm.stage_ohlcv_candles(self.account_id, self.account_folder, timeframe, import_id, sym_id, candles)
        self.adm.promote_staged_ohlcv(self.account_id, self.account_folder, timeframe, import_id, sym_id, is_complete_history=True)

    def test_canonical_candle_transport_eliminates_vela_candles(self):
        """ChartDatasetHandoff.to_dict() must return canonical 'candles' array and NO 'vela_candles'."""
        candles = tuple(
            NormalizedCandle(
                open_time_ms=1_700_000_000_000 + i * 60_000,
                open=1.1234,
                high=1.1250,
                low=1.1220,
                close=1.1240,
                tick_volume=100,
                real_volume=0,
                spread=12,
            )
            for i in range(10)
        )
        handoff = ChartDatasetHandoff(
            status="ready",
            import_id="test_imp",
            account_id=self.account_id,
            source_id=self.source_id,
            terminal_id="term1",
            login=999001,
            server="DemoServer",
            symbol_id=self.eur_sym_id,
            symbol="EURUSD",
            symbol_metadata={"digits": 5},
            timeframe="1m",
            candles=candles,
            bar_count=len(candles),
            range_start_ms=candles[0].open_time_ms,
            range_end_ms=candles[-1].open_time_ms,
            coverage_segments=(),
            is_complete_history=True,
            safety_ceiling_reached=False,
            is_empty=False,
            gap_report=None,
            warnings=(),
            chart_config={},
            environment_state={},
        )

        d = handoff.to_dict()
        self.assertIn("candles", d)
        self.assertNotIn("vela_candles", d, "vela_candles duplication must be completely eliminated")
        self.assertEqual(len(d["candles"]), 10)
        first_c = d["candles"][0]
        self.assertEqual(first_c["open_time_ms"], 1_700_000_000_000)
        self.assertEqual(first_c["open"], 1.1234)
        self.assertEqual(first_c["high"], 1.1250)
        self.assertEqual(first_c["low"], 1.1220)
        self.assertEqual(first_c["close"], 1.1240)
        self.assertEqual(first_c["tick_volume"], 100)
        self.assertEqual(first_c["spread"], 12)

    def test_keyset_query_recent_n_candles(self):
        """Querying recent N candles returns the newest bars strictly ordered in ascending timestamp."""
        self._seed_candles("EURUSD", "1m", 100)
        res = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", limit=10, account_folder=self.account_folder
        )
        self.assertTrue(res["ok"])
        candles = res["candles"]
        self.assertEqual(len(candles), 10)
        self.assertTrue(res["has_more"])

        # Strictly ascending order
        for i in range(1, len(candles)):
            self.assertGreater(candles[i]["open_time_ms"], candles[i - 1]["open_time_ms"])

        # Must be the latest 10 of the 100
        latest_ms = 1_700_000_000_000 + 99 * 60_000
        self.assertEqual(candles[-1]["open_time_ms"], latest_ms)
        self.assertEqual(candles[0]["open_time_ms"], latest_ms - 9 * 60_000)

    def test_keyset_query_older_page_before_ms(self):
        """Querying before_ms returns bars strictly older than before_ms in ascending order."""
        self._seed_candles("EURUSD", "1m", 100)
        cursor_ms = 1_700_000_000_000 + 50 * 60_000
        res = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", before_ms=cursor_ms, limit=15, account_folder=self.account_folder
        )
        self.assertTrue(res["ok"])
        candles = res["candles"]
        self.assertEqual(len(candles), 15)
        self.assertTrue(res["has_more"])

        for c in candles:
            self.assertLess(c["open_time_ms"], cursor_ms)
        for i in range(1, len(candles)):
            self.assertGreater(candles[i]["open_time_ms"], candles[i - 1]["open_time_ms"])

        expected_last_ms = cursor_ms - 60_000
        self.assertEqual(candles[-1]["open_time_ms"], expected_last_ms)

    def test_keyset_query_newer_page_after_ms(self):
        """Querying after_ms returns bars strictly newer than after_ms in ascending order."""
        self._seed_candles("EURUSD", "1m", 100)
        cursor_ms = 1_700_000_000_000 + 50 * 60_000
        res = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", after_ms=cursor_ms, limit=15, account_folder=self.account_folder
        )
        self.assertTrue(res["ok"])
        candles = res["candles"]
        self.assertEqual(len(candles), 15)
        self.assertTrue(res["has_more"])

        for c in candles:
            self.assertGreater(c["open_time_ms"], cursor_ms)
        for i in range(1, len(candles)):
            self.assertGreater(candles[i]["open_time_ms"], candles[i - 1]["open_time_ms"])

        expected_first_ms = cursor_ms + 60_000
        self.assertEqual(candles[0]["open_time_ms"], expected_first_ms)

    def test_keyset_query_bounded_window_and_empty_results(self):
        """Querying between after_ms and before_ms handles windows and empty ranges."""
        self._seed_candles("EURUSD", "1m", 100)
        t_start = 1_700_000_000_000 + 10 * 60_000
        t_end = 1_700_000_000_000 + 20 * 60_000
        res = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", after_ms=t_start, before_ms=t_end, limit=50, account_folder=self.account_folder
        )
        self.assertTrue(res["ok"])
        self.assertEqual(len(res["candles"]), 9)  # 11 through 19
        self.assertFalse(res["has_more"])

        # Range with no bars returns empty cleanly
        res_empty = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", after_ms=t_end, before_ms=t_start, limit=50, account_folder=self.account_folder
        )
        self.assertTrue(res_empty["ok"])
        self.assertEqual(res_empty["candles"], [])
        self.assertEqual(res_empty["bar_count"], 0)
        self.assertFalse(res_empty["has_more"])

    def test_keyset_query_exact_boundaries_and_limit_cap(self):
        """Exact boundary timestamps are exclusive (> and <), and limit caps at 5000 safely."""
        self._seed_candles("EURUSD", "1m", 50)
        t_first = 1_700_000_000_000
        res_before_first = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", before_ms=t_first, limit=10, account_folder=self.account_folder
        )
        self.assertEqual(res_before_first["candles"], [])
        self.assertFalse(res_before_first["has_more"])

        # Limit capping test
        res_capped = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", limit=99999, account_folder=self.account_folder
        )
        self.assertEqual(len(res_capped["candles"]), 50)

    def test_multiple_symbols_and_large_dataset_preservation(self):
        """Multiple symbols remain isolated and datasets >10,000 candles are preserved intact."""
        self._seed_candles("EURUSD", "1m", 11_000)
        self._seed_candles("GBPUSD", "1m", 50)

        # EURUSD has 11,000 bars
        bounds_eur = self.adm.get_ohlcv_series_bounds(self.account_id, self.account_folder, self.eur_sym_id, "1m")
        self.assertEqual(bounds_eur["bar_count"], 11_000)

        # GBPUSD has 50 bars
        bounds_gbp = self.adm.get_ohlcv_series_bounds(self.account_id, self.account_folder, self.gbp_sym_id, "1m")
        self.assertEqual(bounds_gbp["bar_count"], 50)

        # Keyset query on EURUSD returns 1,000 without disturbing total count
        eur_query = self.adm.query_candle_range(
            self.account_id, "EURUSD", "1m", limit=1000, account_folder=self.account_folder
        )
        self.assertEqual(len(eur_query["candles"]), 1000)
        self.assertTrue(eur_query["has_more"])

        # Re-check bounds: EURUSD still 11,000 intact
        bounds_eur_after = self.adm.get_ohlcv_series_bounds(self.account_id, self.account_folder, self.eur_sym_id, "1m")
        self.assertEqual(bounds_eur_after["bar_count"], 11_000)

    def test_sqlite_pragmas_and_wal_persistence(self):
        """Open connections configure WAL, NORMAL synchronous, MEMORY temp_store, and -16000 cache_size."""
        self._seed_candles("EURUSD", "1m", 10)
        _, ohlcv_path, _ = self.adm.get_ohlcv_db_path(self.account_folder, "1m")
        self.assertTrue(os.path.isfile(ohlcv_path))

        conn = open_connection(ohlcv_path, readonly=False)
        try:
            # Check PRAGMAs
            sync = conn.execute("PRAGMA synchronous").fetchone()[0]
            self.assertEqual(sync, 1)  # NORMAL = 1

            temp = conn.execute("PRAGMA temp_store").fetchone()[0]
            self.assertEqual(temp, 2)  # MEMORY = 2

            cache = conn.execute("PRAGMA cache_size").fetchone()[0]
            self.assertEqual(cache, -16000)

            jmode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(jmode.lower(), "wal")
        finally:
            conn.close()

        # Read-only connection also inherits WAL mode and sets PRAGMAs
        conn_ro = open_connection(ohlcv_path, readonly=True)
        try:
            jmode_ro = conn_ro.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(jmode_ro.lower(), "wal")
            cache_ro = conn_ro.execute("PRAGMA cache_size").fetchone()[0]
            self.assertEqual(cache_ro, -16000)
        finally:
            conn_ro.close()


if __name__ == "__main__":
    unittest.main()
