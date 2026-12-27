"""
test_wal_checkpoint.py — Unit and integration tests for WAL checkpointing lifecycle.

Verifies:
- None/empty data_root resolution (never throws TypeError / NoneType error).
- Nonexistent data_root handled safely.
- Multi-database hierarchy checkpointing (environment, sources, assets, OHLCV timeframe DBs).
- Optional/missing registered databases skipped safely with diagnostic reports.
- Discovered unregistered SQLite databases included.
- Locked/busy databases detected and reported as failure without data corruption.
- Committed candle preservation.
- Dispatch via mt5_data_bridge._dispatch.
"""

import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db import (
    AccountDatabaseManager,
    EnvironmentDatabaseManager,
    checkpoint_all_wal_databases,
    open_connection,
    resolve_data_root,
)
from mt5_data_bridge import _dispatch


class TestWalCheckpoint(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="fx_wal_test_")
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        if os.path.isdir(self.temp_dir):
            shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_checkpoint_none_data_root_never_raises_type_error(self):
        """Verifies checkpoint_all_wal_databases(None) safely resolves data root and does not crash."""
        res = checkpoint_all_wal_databases(data_root=None)
        self.assertIsInstance(res, dict)
        self.assertIn("ok", res)
        self.assertIn("checkpoints", res)
        self.assertIsInstance(res["checkpoints"], list)

    def test_checkpoint_dispatch_without_data_root_payload(self):
        """Verifies _dispatch with no data_root in req does not throw NoneType error."""
        res = _dispatch({"cmd": "checkpoint_wal_databases"})
        self.assertIsInstance(res, dict)
        self.assertIn("ok", res)
        self.assertIn("checkpoints", res)

    def test_checkpoint_nonexistent_directory(self):
        """Non-existent directory returns ok: True with zero targets."""
        fake_path = os.path.join(self.temp_dir, "nonexistent_sub_dir")
        res = checkpoint_all_wal_databases(data_root=fake_path)
        self.assertTrue(res["ok"])
        self.assertTrue(res["success"])
        self.assertEqual(res["total_targets"], 0)
        self.assertEqual(len(res["checkpoints"]), 0)

    def test_checkpoint_full_multi_database_hierarchy_and_data_preservation(self):
        """Initializes full environment + account + OHLCV hierarchy with candles and checkpoints all."""
        env_mgr = EnvironmentDatabaseManager(data_root=self.temp_dir)
        env_mgr.initialize(verify_full=True)

        term = env_mgr.register_terminal("Mock Terminal", "C:\\Mock\\terminal64.exe")
        acct = env_mgr.register_account(
            server="DemoServer",
            login=1234567,
            terminal_id=term["terminal_id"],
            currency="USD",
        )
        account_id = acct["account_id"]
        account_folder = acct["account_folder"]

        acct_mgr = AccountDatabaseManager(data_root=self.temp_dir)
        acct_mgr.initialize_account_databases(server="DemoServer", login=1234567, currency="USD")

        # Initialize and populate 1m.sqlite with candles
        tf_res = acct_mgr.ensure_ohlcv_db(account_id, account_folder, "1m")
        tf_db_path = tf_res["db_path"]
        conn_1m = open_connection(tf_db_path, create_missing=False)
        try:
            conn_1m.execute(
                """
                CREATE TABLE IF NOT EXISTS candles_EURUSD (
                    timestamp_ms INTEGER PRIMARY KEY,
                    open REAL NOT NULL,
                    high REAL NOT NULL,
                    low REAL NOT NULL,
                    close REAL NOT NULL,
                    tick_volume INTEGER NOT NULL
                )
                """
            )
            candles = [
                (1700000000000 + i * 60000, 1.0800 + i * 0.0001, 1.0810, 1.0790, 1.0805, 100)
                for i in range(100)
            ]
            conn_1m.executemany(
                "INSERT INTO candles_EURUSD VALUES (?, ?, ?, ?, ?, ?)",
                candles,
            )
            # Write something in WAL mode
            conn_1m.execute("PRAGMA journal_mode = WAL")
        finally:
            conn_1m.close()

        # Reconcile resources in environment
        acct_mgr.reconcile_account(account_id, account_folder)
        env_mgr.sync_account_from_authoritative(account_id, acct_mgr)

        # Execute checkpoint
        res = checkpoint_all_wal_databases(data_root=self.temp_dir)
        self.assertTrue(res["ok"])
        self.assertTrue(res["success"])
        self.assertGreaterEqual(res["completed_count"], 4)  # environment, sources, assets, 1m
        self.assertEqual(res["failed_count"], 0)

        # Verify data integrity: candles are fully preserved and readable
        check_conn = open_connection(tf_db_path, readonly=True, create_missing=False)
        try:
            count = check_conn.execute("SELECT COUNT(*) FROM candles_EURUSD").fetchone()[0]
            self.assertEqual(count, 100)
        finally:
            check_conn.close()

    def test_checkpoint_skips_optional_missing_database_safely(self):
        """A registered resource that has never been created on disk is reported as skipped_missing."""
        env_mgr = EnvironmentDatabaseManager(data_root=self.temp_dir)
        env_mgr.initialize(verify_full=False)

        # Manually register an uncreated 4h timeframe database resource in environment
        env_conn = open_connection(env_mgr.db_path, create_missing=False)
        try:
            env_conn.execute(
                """
                INSERT INTO database_resources (
                    database_id, account_id, db_kind, timeframe_id, rel_path,
                    schema_version, init_status, integrity_status, created_at, updated_at
                ) VALUES (
                    'res_mock_missing', NULL, 'ohlcv', '4h', 'Accounts/Mock/OHLCV/4h.sqlite',
                    1, 'ready', 'unknown', 1000, 1000
                )
                """
            )
        finally:
            env_conn.close()

        res = checkpoint_all_wal_databases(data_root=self.temp_dir)
        self.assertTrue(res["ok"])
        self.assertTrue(res["success"])

        # Checkpoint list should contain the skipped missing database
        skipped = [c for c in res["checkpoints"] if c.get("status") == "skipped_missing"]
        self.assertEqual(len(skipped), 1)
        self.assertIn("4h.sqlite", skipped[0]["name"])
        self.assertTrue(skipped[0]["ok"])

    def test_checkpoint_discovers_unregistered_databases(self):
        """Filesystem discovery finds and checkpoints .sqlite files not yet in registry."""
        os.makedirs(os.path.join(self.temp_dir, "custom_folder"), exist_ok=True)
        custom_db = os.path.join(self.temp_dir, "custom_folder", "custom_feed.sqlite")
        c = open_connection(custom_db, create_missing=True)
        try:
            c.execute("PRAGMA journal_mode = WAL")
            c.execute("CREATE TABLE test (id INT)")
            c.execute("INSERT INTO test VALUES (1)")
        finally:
            c.close()

        res = checkpoint_all_wal_databases(data_root=self.temp_dir)
        self.assertTrue(res["ok"])
        completed_names = {c["name"] for c in res["checkpoints"] if c.get("status") == "completed"}
        self.assertIn("custom_feed.sqlite", completed_names)

    def test_checkpoint_locked_database_reports_busy_failure(self):
        """When a database is held with an exclusive lock, checkpoint reports busy without crashing."""
        os.makedirs(os.path.join(self.temp_dir, "locked_folder"), exist_ok=True)
        locked_db = os.path.join(self.temp_dir, "locked_folder", "locked.sqlite")
        c = open_connection(locked_db, create_missing=True)
        c.execute("PRAGMA journal_mode = WAL")
        c.execute("CREATE TABLE locked_table (val TEXT)")
        c.execute("INSERT INTO locked_table VALUES ('initial')")

        # Open a second connection and hold an exclusive lock
        locking_conn = sqlite3.connect(locked_db, timeout=0.1)
        locking_conn.execute("BEGIN EXCLUSIVE")
        locking_conn.execute("INSERT INTO locked_table VALUES ('pending_tx')")

        try:
            res = checkpoint_all_wal_databases(data_root=self.temp_dir)
            # The locked database must be reported as failed / busy
            self.assertFalse(res["ok"])
            self.assertFalse(res["success"])
            self.assertGreater(res["failed_count"], 0)
            self.assertIsNotNone(res["error_message"])
            self.assertIn("locked.sqlite", res["error_message"])

            failed_item = next(c for c in res["checkpoints"] if c["name"] == "locked.sqlite")
            self.assertFalse(failed_item["ok"])
        finally:
            locking_conn.rollback()
            locking_conn.close()
            c.close()


if __name__ == "__main__":
    unittest.main()
