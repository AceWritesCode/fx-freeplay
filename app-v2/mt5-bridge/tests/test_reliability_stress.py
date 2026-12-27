import gc
import os
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db import (
    AccountDatabaseManager,
    DatabaseUnavailableError,
    EnvironmentDatabaseManager,
)
from db.database_utils import db_transaction, now_ms, open_connection
from db.ids import make_account_id, make_source_id, make_symbol_id


class TestReliabilityStress(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self.tmp.name, "Data")
        self.env_mgr = EnvironmentDatabaseManager(data_root=self.data_root)
        self.acct_mgr = AccountDatabaseManager(data_root=self.data_root)

        self.env_mgr.initialize()
        term = self.env_mgr.register_terminal(r"C:\MT5\terminal64.exe", r"C:\MT5Data\A")
        self.terminal_id = term["terminal_id"]
        acct = self.env_mgr.register_account("StressBroker", 999888, terminal_id=self.terminal_id)
        self.account_id = acct["account_id"]
        self.account_folder = acct["account_folder"]
        self.source_id = acct["source_id"]

        self.acct_mgr.initialize_account_databases(
            server="StressBroker",
            login=999888,
            currency="USD",
            terminal_id=self.terminal_id,
        )

    def tearDown(self) -> None:
        gc.collect()
        try:
            self.tmp.cleanup()
        except Exception:
            pass

    def test_large_dataset_keyset_pagination_and_performance(self):
        """
        Stress test:
        1. Insert 100,000 sequential 1m candles into SQLite ohlcv_candles.
        2. Test backward keyset pagination (Phase 2C lazy backfill: before_ms, limit 1500).
        3. Test forward keyset pagination (after_ms, limit 1500).
        4. Test bounded window pagination (after_ms and before_ms).
        5. Assert strict ascending order, zero duplicates, zero missing bars, and sub-50ms seek speed.
        """
        symbol_name = "EURUSD"
        self.acct_mgr.upsert_symbols_and_metadata(
            account_id=self.account_id,
            account_folder=self.account_folder,
            source_id=self.source_id,
            symbols=[
                SimpleNamespace(
                    name=symbol_name,
                    path=r"Forex\EURUSD",
                    description="Euro vs US Dollar",
                    digits=5,
                )
            ],
        )
        sym_id = make_symbol_id(self.account_id, self.source_id, symbol_name)
        ohlcv_info = self.acct_mgr.ensure_ohlcv_db(self.account_id, self.account_folder, "1m")
        ohlcv_path = ohlcv_info["db_path"]

        # Generate 100,000 sequential 1-minute bars
        bar_count = 100000
        start_ts = 1600000000000
        step_ms = 60000

        print(f"\n[Stress Test] Populating {bar_count:,} candles into SQLite...")
        t0 = time.perf_counter()
        conn = open_connection(ohlcv_path)
        try:
            with db_transaction(conn, ohlcv_path):
                rows = []
                for i in range(bar_count):
                    ts = start_ts + i * step_ms
                    price = 1.10000 + (i % 100) * 0.00010
                    rows.append(
                        (
                            self.account_id,
                            sym_id,
                            "1m",
                            ts,
                            price,
                            price + 0.0005,
                            price - 0.0005,
                            price + 0.0001,
                            100 + (i % 50),
                            10 + (i % 5),
                            0,
                            "imp_stress_init",
                        )
                    )
                conn.executemany(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    rows,
                )
        finally:
            conn.close()
        t_populate = time.perf_counter() - t0
        print(f"[Stress Test] Inserted {bar_count:,} candles in {t_populate:.3f}s ({(bar_count/t_populate):,.0f} bars/sec)")

        # Verify total count in DB
        check_conn = open_connection(ohlcv_path, readonly=True)
        try:
            cnt = check_conn.execute("SELECT count(*) as c FROM ohlcv_candles").fetchone()["c"]
            self.assertEqual(cnt, bar_count)
        finally:
            check_conn.close()

        # 1. Backward pagination (Scrollback / backfill: cursor at bar 75,000, requesting 1,500 older bars)
        cursor_idx = 75000
        cursor_ts = start_ts + cursor_idx * step_ms
        page_size = 1500

        t1 = time.perf_counter()
        res1 = self.acct_mgr.query_candle_range(
            account_id=self.account_id,
            symbol_name="EURUSD",
            timeframe_id="1m",
            before_ms=cursor_ts,
            limit=page_size,
            account_folder=self.account_folder,
        )
        t_page1 = (time.perf_counter() - t1) * 1000
        print(f"[Stress Test] Backward keyset seek (1,500 bars from 100k) took {t_page1:.2f}ms")

        self.assertTrue(res1["ok"])
        candles1 = res1["candles"]
        self.assertLess(t_page1, 50.0, f"Pagination seek exceeded 50ms budget: {t_page1:.2f}ms")
        self.assertEqual(len(candles1), page_size)
        self.assertTrue(res1["has_more"])

        # Verify strictly chronological ascending order
        for idx in range(1, len(candles1)):
            self.assertGreater(candles1[idx]["open_time_ms"], candles1[idx - 1]["open_time_ms"])
            self.assertEqual(candles1[idx]["open_time_ms"] - candles1[idx - 1]["open_time_ms"], step_ms)
        # Verify oldest and newest in page
        self.assertEqual(candles1[-1]["open_time_ms"], cursor_ts - step_ms)
        self.assertEqual(candles1[0]["open_time_ms"], cursor_ts - page_size * step_ms)

        # 2. Forward pagination (cursor at bar 20,000, requesting 1,500 newer bars)
        cursor2_idx = 20000
        cursor2_ts = start_ts + cursor2_idx * step_ms
        t2 = time.perf_counter()
        res2 = self.acct_mgr.query_candle_range(
            account_id=self.account_id,
            symbol_name="EURUSD",
            timeframe_id="1m",
            after_ms=cursor2_ts,
            limit=page_size,
            account_folder=self.account_folder,
        )
        t_page2 = (time.perf_counter() - t2) * 1000
        print(f"[Stress Test] Forward keyset seek (1,500 bars from 100k) took {t_page2:.2f}ms")

        self.assertTrue(res2["ok"])
        candles2 = res2["candles"]
        self.assertLess(t_page2, 50.0)
        self.assertEqual(len(candles2), page_size)
        self.assertEqual(candles2[0]["open_time_ms"], cursor2_ts + step_ms)
        self.assertEqual(candles2[-1]["open_time_ms"], cursor2_ts + page_size * step_ms)

        # 3. Exact range window query
        start_slice = start_ts + 10000 * step_ms
        end_slice = start_ts + 10500 * step_ms
        res3 = self.acct_mgr.query_candle_range(
            account_id=self.account_id,
            symbol_name="EURUSD",
            timeframe_id="1m",
            after_ms=start_slice - step_ms,
            before_ms=end_slice + step_ms,
            limit=2000,
            account_folder=self.account_folder,
        )
        candles3 = res3["candles"]
        self.assertEqual(len(candles3), 501)
        self.assertEqual(candles3[0]["open_time_ms"], start_slice)
        self.assertEqual(candles3[-1]["open_time_ms"], end_slice)

    def test_transaction_lock_contention_and_rollback(self):
        """
        Verify SQLite concurrency behavior under write lock contention:
        - Connection 1 holds BEGIN IMMEDIATE.
        - Connection 2 attempts BEGIN IMMEDIATE and times out.
        - Connection 2 handles DatabaseUnavailableError gracefully without corrupting database.
        - After Connection 1 commits, Connection 2 can cleanly proceed.
        """
        ohlcv_info = self.acct_mgr.ensure_ohlcv_db(self.account_id, self.account_folder, "1h")
        ohlcv_path = ohlcv_info["db_path"]
        sym_id = make_symbol_id(self.account_id, self.source_id, "EURUSD")

        conn1 = open_connection(ohlcv_path)
        conn2 = open_connection(ohlcv_path)
        # Set short busy timeout on conn2 for test speed
        conn2.execute("PRAGMA busy_timeout = 60")

        try:
            # Conn 1 starts immediate transaction (locks database exclusively)
            conn1.execute("BEGIN IMMEDIATE")
            conn1.execute(
                """
                INSERT INTO ohlcv_candles (
                    account_id, symbol_id, timeframe_id, open_time_ms,
                    open, high, low, close, tick_volume, real_volume, spread, import_id
                ) VALUES (?, ?, '1h', 1000, 1.0, 1.1, 0.9, 1.05, 10, 0, 1, 'imp_1')
                """,
                (self.account_id, sym_id),
            )

            # Conn 2 attempts immediate transaction while Conn 1 holds lock
            with self.assertRaises(DatabaseUnavailableError):
                with db_transaction(conn2, ohlcv_path):
                    conn2.execute(
                        """
                        INSERT INTO ohlcv_candles (
                            account_id, symbol_id, timeframe_id, open_time_ms,
                            open, high, low, close, tick_volume, real_volume, spread, import_id
                        ) VALUES (?, ?, '1h', 2000, 1.0, 1.1, 0.9, 1.05, 10, 0, 1, 'imp_2')
                        """,
                        (self.account_id, sym_id),
                    )

            # Conn 1 commits cleanly
            conn1.execute("COMMIT")

            # Restore normal timeout and verify conn2 can now execute cleanly
            conn2.execute("PRAGMA busy_timeout = 5000")
            with db_transaction(conn2, ohlcv_path):
                conn2.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, '1h', 2000, 1.0, 1.1, 0.9, 1.05, 10, 0, 1, 'imp_2')
                    """,
                    (self.account_id, sym_id),
                )

            # Verify both rows exist in database
            rows = conn2.execute("SELECT open_time_ms FROM ohlcv_candles ORDER BY open_time_ms ASC").fetchall()
            self.assertEqual(len(rows), 2)
            self.assertEqual([r["open_time_ms"] for r in rows], [1000, 2000])
        finally:
            conn1.close()
            conn2.close()

    def test_interrupted_staging_recovery(self):
        """
        Verify startup crash recovery:
        1. Staging table populated with unpromoted rows.
        2. Import operation marked 'started'.
        3. Sudden process crash simulated (no promote).
        4. Reconcile account drops staging, marks operation 'interrupted', and leaves committed data untouched.
        """
        symbol_name = "GBPUSD"
        self.acct_mgr.upsert_symbols_and_metadata(
            account_id=self.account_id,
            account_folder=self.account_folder,
            source_id=self.source_id,
            symbols=[
                SimpleNamespace(
                    name=symbol_name,
                    path=r"Forex\GBPUSD",
                    description="British Pound vs US Dollar",
                    digits=5,
                )
            ],
        )
        sym_id = make_symbol_id(self.account_id, self.source_id, symbol_name)
        ohlcv_info = self.acct_mgr.ensure_ohlcv_db(self.account_id, self.account_folder, "15m")
        ohlcv_path = ohlcv_info["db_path"]
        paths = self.acct_mgr.get_account_paths(self.account_folder)

        # Baseline committed candle in ohlcv_candles
        with open_connection(ohlcv_path) as conn:
            with db_transaction(conn, ohlcv_path):
                conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, '15m', 1600000000000, 1.30, 1.31, 1.29, 1.305, 50, 0, 5, 'imp_base')
                    """,
                    (self.account_id, sym_id),
                )

        # Register uncommitted import operation using begin_import_operation
        imp_id = self.acct_mgr.begin_import_operation(
            account_folder=self.account_folder,
            source_id=self.source_id,
            operation_type="full_history",
            symbol_id=sym_id,
            symbol_name=symbol_name,
            timeframe_id="15m",
            import_id="imp_crash_sim_01",
        )

        # Populate unpromoted staging rows in ohlcv_staging
        staged_candles = []
        for i in range(100):
            ts = 1600000000000 + (i + 1) * 900000
            staged_candles.append(
                {
                    "open_time_ms": ts,
                    "open": 1.30,
                    "high": 1.31,
                    "low": 1.29,
                    "close": 1.30,
                    "tick_volume": 10,
                    "real_volume": 0,
                    "spread": 1,
                }
            )
        self.acct_mgr.stage_ohlcv_candles(
            account_id=self.account_id,
            account_folder=self.account_folder,
            timeframe_id="15m",
            import_id=imp_id,
            symbol_id=sym_id,
            candles=staged_candles,
        )

        # Verify staging has 100 rows before reconciliation
        with open_connection(ohlcv_path, readonly=True) as o_conn:
            cnt = o_conn.execute("SELECT count(*) as c FROM ohlcv_staging").fetchone()["c"]
            self.assertEqual(cnt, 100)

        # Run startup reconciliation
        recovery_report = self.acct_mgr.reconcile_account(self.account_id, self.account_folder)
        self.assertGreater(len(recovery_report.get("reconciled", [])), 0)
        self.assertEqual(recovery_report["reconciled"][0]["action"], "cleaned_staging_marked_interrupted")

        # Verify:
        # 1. Staging table was cleanly purged
        o_conn = open_connection(ohlcv_path, readonly=True)
        try:
            staged_cnt = o_conn.execute("SELECT count(*) as c FROM ohlcv_staging").fetchone()["c"]
            self.assertEqual(staged_cnt, 0)
            # Committed candle is intact
            ohlcv_cnt = o_conn.execute("SELECT count(*) as c FROM ohlcv_candles").fetchone()["c"]
            self.assertEqual(ohlcv_cnt, 1)
        finally:
            o_conn.close()

        # 2. Import operation was safely marked 'interrupted'
        s_conn = open_connection(paths["sources_db"], readonly=True)
        try:
            op = s_conn.execute("SELECT * FROM import_operations WHERE import_id = ?", (imp_id,)).fetchone()
            self.assertEqual(op["status"], "interrupted")
            self.assertEqual(op["error_code"], "INTERRUPTED_IMPORT")
        finally:
            s_conn.close()

    def test_atomic_staging_promotion_with_deduplication(self):
        """
        Verify atomic promotion:
        - Staged data contains duplicate/overlapping candles and new candles.
        - Promotion uses ON CONFLICT DO NOTHING, updates coverage, records promoted_imports,
          and empties staging in a single transaction.
        """
        symbol_name = "USDJPY"
        self.acct_mgr.upsert_symbols_and_metadata(
            account_id=self.account_id,
            account_folder=self.account_folder,
            source_id=self.source_id,
            symbols=[
                SimpleNamespace(
                    name=symbol_name,
                    path=r"Forex\USDJPY",
                    description="US Dollar vs Japanese Yen",
                    digits=3,
                )
            ],
        )
        sym_id = make_symbol_id(self.account_id, self.source_id, symbol_name)
        ohlcv_info = self.acct_mgr.ensure_ohlcv_db(self.account_id, self.account_folder, "1h")
        ohlcv_path = ohlcv_info["db_path"]
        paths = self.acct_mgr.get_account_paths(self.account_folder)

        step_ms = 3600000
        start_ts = 1600000000000

        # Insert 100 baseline candles in ohlcv_candles
        with open_connection(ohlcv_path) as conn:
            with db_transaction(conn, ohlcv_path):
                conn.executemany(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, '1h', ?, 105.0, 105.5, 104.5, 105.2, 50, 0, 5, 'imp_base')
                    """,
                    [(self.account_id, sym_id, start_ts + i * step_ms) for i in range(100)],
                )

        # Register import operation
        imp_id = self.acct_mgr.begin_import_operation(
            account_folder=self.account_folder,
            source_id=self.source_id,
            operation_type="incremental_refresh",
            symbol_id=sym_id,
            symbol_name=symbol_name,
            timeframe_id="1h",
            import_id="imp_atomic_promo_01",
        )

        staged_candles = []
        for i in range(50, 150):
            staged_candles.append(
                {
                    "open_time_ms": start_ts + i * step_ms,
                    "open": 105.0,
                    "high": 105.5,
                    "low": 104.5,
                    "close": 105.2,
                    "tick_volume": 50,
                    "real_volume": 0,
                    "spread": 5,
                }
            )

        self.acct_mgr.stage_ohlcv_candles(
            account_id=self.account_id,
            account_folder=self.account_folder,
            timeframe_id="1h",
            import_id=imp_id,
            symbol_id=sym_id,
            candles=staged_candles,
        )

        # Promote
        promoted = self.acct_mgr.promote_staged_ohlcv(
            account_id=self.account_id,
            account_folder=self.account_folder,
            timeframe_id="1h",
            import_id=imp_id,
            symbol_id=sym_id,
            is_complete_history=False,
        )

        self.assertEqual(promoted["staged_count"], 100)
        self.assertEqual(promoted["inserted_count"], 50)  # Only 50 new bars inserted
        self.assertEqual(promoted["preexisting_count"], 50)

        # Verify ohlcv has exactly 150 bars with zero duplicates
        check_conn = open_connection(ohlcv_path, readonly=True)
        try:
            cnt = check_conn.execute("SELECT count(*) as c FROM ohlcv_candles").fetchone()["c"]
            self.assertEqual(cnt, 150)
            distinct_cnt = check_conn.execute("SELECT count(distinct open_time_ms) as c FROM ohlcv_candles").fetchone()["c"]
            self.assertEqual(distinct_cnt, 150)
            staging_cnt = check_conn.execute("SELECT count(*) as c FROM ohlcv_staging").fetchone()["c"]
            self.assertEqual(staging_cnt, 0)
        finally:
            check_conn.close()


if __name__ == "__main__":
    unittest.main()
