import os
import sqlite3
import sys
import tempfile
import unittest

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db import (
    AccountDatabaseManager,
    AccountFolderCollisionError,
    AmbiguousTerminalProfileError,
    DatabaseIntegrityError,
    EnvironmentDatabaseManager,
    ForeignKeyViolationError,
    IncompatibleSchemaError,
    MissingDatabaseError,
    SchemaMigrationError,
)
from db.database_utils import MigrationSpec, apply_migrations, db_transaction, now_ms, open_connection
from db.ids import (
    DEFAULT_LAYOUT_ID,
    make_account_id,
    make_database_id,
    make_symbol_id,
    make_source_id,
)
from db.schemas import OHLCV_MIGRATIONS, OHLCV_SCHEMA_VERSION


class TestDatabaseFoundation(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.data_root = os.path.join(self.tmp.name, "Data")
        self.env_mgr = EnvironmentDatabaseManager(data_root=self.data_root)
        self.acct_mgr = AccountDatabaseManager(data_root=self.data_root)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_fresh_init_and_idempotency(self):
        self.assertFalse(os.path.exists(self.data_root))
        res1 = self.env_mgr.initialize()
        self.assertTrue(res1["ok"])
        self.assertEqual(res1["applied_migrations"], [1])
        self.assertTrue(os.path.isfile(self.env_mgr.db_path))

        # Insert data, then re-initialize repeatedly; data must be preserved
        term = self.env_mgr.register_terminal(r"C:\MT5\terminal64.exe", r"C:\MT5Data\A")
        acct = self.env_mgr.register_account("Exness-MT5Real", 123456, terminal_id=term["terminal_id"])

        res2 = self.env_mgr.initialize()
        self.assertTrue(res2["ok"])
        self.assertEqual(res2["applied_migrations"], [])
        loaded = self.env_mgr.get_account(acct["account_id"])
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded["login"], 123456)

    def test_missing_and_corrupted_environment_db(self):
        with self.assertRaises(MissingDatabaseError):
            self.env_mgr.verify_ready()

        os.makedirs(self.data_root, exist_ok=True)
        with open(self.env_mgr.db_path, "wb") as fp:
            fp.write(b"NOT_A_VALID_SQLITE_HEADER_BYTES")

        with self.assertRaises(DatabaseIntegrityError):
            self.env_mgr.initialize()

        # Also create an isolated account directory to ensure recovery never touches accounts/
        acct_info = self.acct_mgr.initialize_account_databases("Exness-Demo", 777)
        rec = self.env_mgr.recover_corrupted_db()
        self.assertTrue(rec["ok"])
        self.assertIsNotNone(rec["quarantined_path"])
        self.assertTrue(os.path.isfile(rec["quarantined_path"]))
        self.assertTrue(os.path.isfile(acct_info["paths"]["sources_db"]))

    def test_schema_migration_rollback_and_incompatible_version(self):
        db_path = os.path.join(self.data_root, "mig_test.sqlite")
        m1 = MigrationSpec(
            version=1,
            name="v1",
            statements=(
                "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)",
                "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
            ),
        )
        conn = open_connection(db_path, create_missing=True)
        try:
            apply_migrations(conn, db_path, (m1,), ("schema_migrations", "items"))
            with db_transaction(conn, db_path):
                conn.execute("INSERT INTO items (id, label) VALUES (1, 'preserved')")

            # Valid v2 migration preserves data
            m2 = MigrationSpec(
                version=2,
                name="v2_add_col",
                statements=("ALTER TABLE items ADD COLUMN tag TEXT DEFAULT 'ok'",),
            )
            res2 = apply_migrations(conn, db_path, (m1, m2), ("schema_migrations", "items"))
            self.assertEqual(res2["applied_migrations"], [2])
            row = conn.execute("SELECT id, label, tag FROM items WHERE id = 1").fetchone()
            self.assertEqual((row["label"], row["tag"]), ("preserved", "ok"))

            # Failing v3 migration must roll back completely (both DDL and user_version)
            m3_bad = MigrationSpec(
                version=3,
                name="v3_failing",
                statements=(
                    "CREATE TABLE temp_should_rollback (x INTEGER)",
                    "INSERT INTO non_existent_table VALUES (1)",
                ),
            )
            with self.assertRaises(SchemaMigrationError):
                apply_migrations(conn, db_path, (m1, m2, m3_bad), ("schema_migrations", "items"))

            ver = conn.execute("PRAGMA user_version").fetchone()[0]
            self.assertEqual(ver, 2)
            tbl = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='temp_should_rollback'"
            ).fetchone()
            self.assertIsNone(tbl)

            # Higher version in DB than supported -> IncompatibleSchemaError
            with self.assertRaises(IncompatibleSchemaError):
                apply_migrations(conn, db_path, (m1,), ("schema_migrations", "items"))
        finally:
            conn.close()

    def test_terminal_identity_promotion_and_multi_profile_separation(self):
        self.env_mgr.initialize()
        exe = r"C:\Program Files\MetaTrader 5\terminal64.exe"

        # Register without data_path first
        t1 = self.env_mgr.register_terminal(exe, None, name="MT5 Primary")
        self.assertFalse(t1["promoted"])
        self.assertTrue(t1["created"])
        tid1 = t1["terminal_id"]

        acct = self.env_mgr.register_account("Broker-Live", 9001, terminal_id=tid1)

        # Promote same terminal when profile A data_path becomes known -> immutable terminal_id
        t1_promoted = self.env_mgr.register_terminal(exe, r"C:\AppData\MT5\ProfileA", name="MT5 Primary")
        self.assertTrue(t1_promoted["promoted"])
        self.assertEqual(t1_promoted["terminal_id"], tid1)

        # Link integrity remains intact
        acct_loaded = self.env_mgr.get_account(acct["account_id"])
        self.assertEqual(acct_loaded["terminals"][0]["terminal_id"], tid1)

        # Registering second distinct profile for same exe creates a NEW terminal_id
        t2 = self.env_mgr.register_terminal(exe, r"C:\AppData\MT5\ProfileB", name="MT5 Secondary")
        self.assertTrue(t2["created"])
        self.assertNotEqual(t2["terminal_id"], tid1)

        # Idempotent re-registration of ProfileA
        t1_again = self.env_mgr.register_terminal(exe, r"C:\AppData\MT5\ProfileA")
        self.assertEqual(t1_again["terminal_id"], tid1)
        self.assertFalse(t1_again["created"])

        # Calling without data_path when >1 resolved profile exists must raise AmbiguousTerminalProfileError
        with self.assertRaises(AmbiguousTerminalProfileError):
            self.env_mgr.register_terminal(exe, None)

    def test_account_identity_across_terminals_and_server_isolation(self):
        self.env_mgr.initialize()
        t1 = self.env_mgr.register_terminal(r"C:\MT5_A\terminal64.exe", r"C:\Data\A")
        t2 = self.env_mgr.register_terminal(r"D:\MT5_B\terminal64.exe", r"D:\MT5_B")

        # Same (server, login) via two different terminals -> same account_id
        a_from_t1 = self.env_mgr.register_account("Broker-Real", 555001, terminal_id=t1["terminal_id"])
        a_from_t2 = self.env_mgr.register_account("  broker-real ", 555001, terminal_id=t2["terminal_id"])
        self.assertEqual(a_from_t1["account_id"], a_from_t2["account_id"])
        self.assertEqual(a_from_t1["account_folder"], a_from_t2["account_folder"])

        loaded = self.env_mgr.get_account(a_from_t1["account_id"])
        self.assertEqual(len(loaded["terminals"]), 2)

        # Same numeric login on different broker server -> distinct account_id & distinct folder
        a_other = self.env_mgr.register_account("OtherBroker-Real", 555001, terminal_id=t1["terminal_id"])
        self.assertNotEqual(a_from_t1["account_id"], a_other["account_id"])
        self.assertNotEqual(a_from_t1["account_folder"], a_other["account_folder"])

        # Separate isolated account DB directories
        init1 = self.acct_mgr.initialize_account_databases("Broker-Real", 555001)
        init2 = self.acct_mgr.initialize_account_databases("OtherBroker-Real", 555001)
        self.assertNotEqual(init1["paths"]["account_dir"], init2["paths"]["account_dir"])
        self.assertTrue(os.path.isfile(init1["paths"]["sources_db"]))
        self.assertTrue(os.path.isfile(init2["paths"]["sources_db"]))

    def test_symbol_suffix_preservation_and_account_isolation(self):
        acct_a = make_account_id("BrokerA", 100)
        src_a = make_source_id(acct_a)
        acct_b = make_account_id("BrokerB", 100)
        src_b = make_source_id(acct_b)

        s1 = make_symbol_id(acct_a, src_a, "EURUSD")
        s2 = make_symbol_id(acct_a, src_a, "EURUSDm")
        s3 = make_symbol_id(acct_a, src_a, "EURUSD.pc")
        s4 = make_symbol_id(acct_b, src_b, "EURUSD")
        self.assertEqual(len({s1, s2, s3, s4}), 4)

    def test_account_folder_collision_detection(self):
        init_res = self.acct_mgr.initialize_account_databases("Broker-One", 1111)
        sources_db = init_res["paths"]["sources_db"]

        # Simulate another account occupying this exact folder
        conn = open_connection(sources_db)
        try:
            with db_transaction(conn, sources_db):
                conn.execute("DELETE FROM data_sources")
                conn.execute(
                    "UPDATE account_profile SET account_id = 'acct_foreign', source_id = 'src_foreign', server = 'Foreign', server_norm = 'foreign', login = 9999"
                )
        finally:
            conn.close()

        with self.assertRaises(AccountFolderCollisionError):
            self.acct_mgr.initialize_account_databases("Broker-One", 1111)

    def test_candle_composite_pk_and_partition_fk(self):
        acct = self.acct_mgr.initialize_account_databases("Broker-PK", 4242)
        acct_id = acct["account_id"]
        folder = acct["account_folder"]
        part = self.acct_mgr.ensure_ohlcv_db(acct_id, folder, "15m")
        db_path = part["db_path"]

        conn = open_connection(db_path)
        try:
            # Foreign key prevents inserting candles belonging to another account/timeframe into 15m.sqlite
            with self.assertRaises(ForeignKeyViolationError):
                with db_transaction(conn, db_path):
                    conn.execute(
                        """
                        INSERT INTO ohlcv_candles (
                            account_id, symbol_id, timeframe_id, open_time_ms,
                            open, high, low, close, tick_volume, real_volume, spread, import_id
                        ) VALUES ('acct_wrong', 'sym_1', '15m', 1000, 1, 2, 0.5, 1.5, 1, 0, 0, 'imp_1')
                        """
                    )

            with db_transaction(conn, db_path):
                conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, 'sym_1', '15m', 1000, 1, 2, 0.5, 1.5, 1, 0, 0, 'imp_1')
                    """,
                    (acct_id,),
                )

            # Duplicate composite PK (account_id, symbol_id, timeframe_id, open_time_ms) rejected
            with self.assertRaises(Exception):
                with db_transaction(conn, db_path):
                    conn.execute(
                        """
                        INSERT INTO ohlcv_candles (
                            account_id, symbol_id, timeframe_id, open_time_ms,
                            open, high, low, close, tick_volume, real_volume, spread, import_id
                        ) VALUES (?, 'sym_1', '15m', 1000, 9, 9, 9, 9, 9, 0, 0, 'imp_2')
                        """,
                        (acct_id,),
                    )
        finally:
            conn.close()

    def test_foreign_keys_and_active_workspace_consistency(self):
        self.env_mgr.initialize()
        t = self.env_mgr.register_terminal(r"C:\MT5\terminal64.exe", r"C:\Data\1")
        a1 = self.env_mgr.register_account("Srv-1", 101, terminal_id=t["terminal_id"])
        a2 = self.env_mgr.register_account("Srv-2", 202, terminal_id=t["terminal_id"])
        self.acct_mgr.initialize_account_databases("Srv-1", 101)

        # Direct FK violation check
        conn = open_connection(self.env_mgr.db_path)
        try:
            with self.assertRaises(ForeignKeyViolationError):
                with db_transaction(conn, self.env_mgr.db_path):
                    conn.execute(
                        "INSERT INTO account_terminals (account_id, terminal_id, first_linked_at, last_used_at) VALUES (?, ?, 1, 1)",
                        ("acct_does_not_exist", t["terminal_id"]),
                    )
        finally:
            conn.close()

        chart1 = self.env_mgr.save_chart_config(
            a1["account_id"], DEFAULT_LAYOUT_ID, "M15", symbol_name="EURUSDm"
        )
        self.assertEqual(chart1["timeframe_id"], "15m")
        self.assertEqual(chart1["symbol_name"], "EURUSDm")

        # Cannot set active_chart_id belonging to account 1 while active_account_id is account 2
        with self.assertRaises(Exception):
            self.env_mgr.set_active_state(
                active_account_id=a2["account_id"],
                active_terminal_id=t["terminal_id"],
                active_layout_id=DEFAULT_LAYOUT_ID,
                active_chart_id=chart1["chart_id"],
            )

        # Valid active state + registry sync passes active consistency check
        self.env_mgr.set_active_state(
            active_account_id=a1["account_id"],
            active_terminal_id=t["terminal_id"],
            active_layout_id=DEFAULT_LAYOUT_ID,
            active_chart_id=chart1["chart_id"],
            active_tool="trendline",
            active_mode="chart",
        )
        self.env_mgr.sync_account_from_authoritative(a1["account_id"], self.acct_mgr)
        consistency = self.env_mgr.validate_active_consistency()
        self.assertTrue(consistency["consistent"], consistency["issues"])

    def test_staging_atomic_promotion_and_crash_recovery(self):
        self.env_mgr.initialize()
        acct = self.env_mgr.register_account("Broker-Safe", 888001)
        acct_init = self.acct_mgr.initialize_account_databases("Broker-Safe", 888001)
        acct_id = acct["account_id"]
        src_id = acct["source_id"]
        folder = acct_init["account_folder"]
        sym_id = make_symbol_id(acct_id, src_id, "EURUSD")

        # Register symbol in assets.sqlite so coverage FK passes
        assets_db = acct_init["paths"]["assets_db"]
        a_conn = open_connection(assets_db)
        try:
            ts = now_ms()
            with db_transaction(a_conn, assets_db):
                a_conn.execute(
                    "INSERT INTO symbols (symbol_id, source_id, symbol_name, discovered_at, updated_at) VALUES (?, ?, 'EURUSD', ?, ?)",
                    (sym_id, src_id, ts, ts),
                )
        finally:
            a_conn.close()

        # 1. Completed baseline import (candles at t=1000, t=2000)
        imp1 = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="15m"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id,
            folder,
            "15m",
            imp1,
            sym_id,
            [
                {"open_time_ms": 1000, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "tick_volume": 10},
                {"open_time_ms": 2000, "open": 1.15, "high": 1.25, "low": 1.1, "close": 1.2, "tick_volume": 12},
            ],
        )
        promo1 = self.acct_mgr.promote_staged_ohlcv(
            acct_id, folder, "15m", imp1, sym_id, is_complete_history=True
        )
        self.assertEqual((promo1["staged_count"], promo1["inserted_count"], promo1["preexisting_count"]), (2, 2, 0))
        self.acct_mgr.record_verified_coverage(
            acct_id, folder, sym_id, "15m", promo1["range_start_ms"], promo1["range_end_ms"],
            promo1["persisted_in_range"], is_complete_history=True, import_id=imp1
        )
        self.acct_mgr.complete_import_operation(
            folder, imp1, bars_imported=2, range_start_ms=1000, range_end_ms=2000, is_complete_history=True
        )

        # 2. Simulate crashed overlapping chunked import (staged t=2000 overlapping + t=3000 new, never promoted)
        imp_crash = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="15m"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id,
            folder,
            "15m",
            imp_crash,
            sym_id,
            [
                {"open_time_ms": 2000, "open": 9.9, "high": 9.9, "low": 9.9, "close": 9.9, "tick_volume": 999},
                {"open_time_ms": 3000, "open": 1.2, "high": 1.3, "low": 1.18, "close": 1.25, "tick_volume": 15},
            ],
        )
        readiness_dirty = self.acct_mgr.check_account_readiness(account_id=acct_id, timeframe_id="15m")
        self.assertFalse(readiness_dirty["ready"])
        self.assertEqual(len(readiness_dirty["interrupted_imports"]), 1)

        rec = self.acct_mgr.reconcile_account(acct_id, folder)
        self.assertEqual(rec["reconciled"][0]["action"], "cleaned_staging_marked_interrupted")

        # Verify authoritative ohlcv_candles preserved original imp1 candles untouched and staging is empty
        _, ohlcv_path, _ = self.acct_mgr.get_ohlcv_db_path(folder, "15m")
        o_conn = open_connection(ohlcv_path, readonly=True)
        try:
            rows = o_conn.execute("SELECT open_time_ms, open, import_id FROM ohlcv_candles ORDER BY open_time_ms").fetchall()
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[1]["open"], 1.15)
            self.assertEqual(rows[1]["import_id"], imp1)
            staged = o_conn.execute("SELECT COUNT(*) FROM ohlcv_staging").fetchone()[0]
            self.assertEqual(staged, 0)
        finally:
            o_conn.close()

        # 3. Simulate crash AFTER atomic promotion committed (before coverage_segments + completed)
        imp_post_promo = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="EURUSD", timeframe_id="15m"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id,
            folder,
            "15m",
            imp_post_promo,
            sym_id,
            [
                {"open_time_ms": 2000, "open": 9.9, "high": 9.9, "low": 9.9, "close": 9.9, "tick_volume": 999},
                {"open_time_ms": 3000, "open": 1.2, "high": 1.3, "low": 1.18, "close": 1.25, "tick_volume": 15},
            ],
        )
        promo_post = self.acct_mgr.promote_staged_ohlcv(
            acct_id, folder, "15m", imp_post_promo, sym_id, is_complete_history=False
        )
        self.assertEqual(
            (promo_post["staged_count"], promo_post["inserted_count"], promo_post["preexisting_count"]),
            (2, 1, 1),
        )
        # Crash before updating coverage_segments & sources.sqlite -> reconcile must finalize safely
        rec2 = self.acct_mgr.reconcile_account(acct_id, folder)
        self.assertEqual(rec2["reconciled"][0]["action"], "finalized_promoted_import")

        # Repeated recovery must be idempotent and leave counts/data untouched
        rec3 = self.acct_mgr.reconcile_account(acct_id, folder)
        self.assertTrue(rec3["clean"])
        self.assertEqual(rec3["reconciled"], [])

        # Overlapping t=2000 must still carry original imp1 values, t=3000 must carry imp_post_promo
        o_conn = open_connection(ohlcv_path, readonly=True)
        try:
            rows = o_conn.execute("SELECT open_time_ms, open, import_id FROM ohlcv_candles ORDER BY open_time_ms").fetchall()
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[1]["open"], 1.15)
            self.assertEqual(rows[1]["import_id"], imp1)
            self.assertEqual(rows[2]["open_time_ms"], 3000)
            self.assertEqual(rows[2]["import_id"], imp_post_promo)

            promo_row = o_conn.execute(
                "SELECT staged_count, inserted_count, preexisting_count FROM promoted_imports WHERE import_id = ?",
                (imp_post_promo,),
            ).fetchone()
            self.assertEqual((promo_row["staged_count"], promo_row["inserted_count"], promo_row["preexisting_count"]), (2, 1, 1))
        finally:
            o_conn.close()

        # Incomplete history flag (0) preserved in coverage_segments and synced to environment.sqlite
        segs = self.acct_mgr.get_authoritative_coverage_segments(acct_id, folder)
        self.assertTrue(any(s["last_import_id"] == imp_post_promo and s["is_complete_history"] == 0 for s in segs))

        sync_res = self.env_mgr.sync_account_from_authoritative(acct_id, self.acct_mgr)
        self.assertTrue(sync_res["ok"])
        env_sum = self.env_mgr.get_environment_summary()
        self.assertEqual(len(env_sum["coverage_segments"]), len(segs))

    def test_promotion_full_overlap_and_missing_key_rollback(self):
        acct = self.acct_mgr.initialize_account_databases("Broker-Promo", 9911)
        acct_id = acct["account_id"]
        src_id = acct["source_id"]
        folder = acct["account_folder"]
        sym_id = make_symbol_id(acct_id, src_id, "GBPUSD")

        # 1. No-overlap import (2 new candles)
        imp1 = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="GBPUSD", timeframe_id="1h"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id, folder, "1h", imp1, sym_id,
            [
                {"open_time_ms": 10000, "open": 1.25, "high": 1.26, "low": 1.24, "close": 1.255, "tick_volume": 50},
                {"open_time_ms": 20000, "open": 1.255, "high": 1.27, "low": 1.25, "close": 1.265, "tick_volume": 60},
            ],
        )
        p1 = self.acct_mgr.promote_staged_ohlcv(acct_id, folder, "1h", imp1, sym_id, is_complete_history=True)
        self.assertEqual((p1["staged_count"], p1["inserted_count"], p1["preexisting_count"]), (2, 2, 0))
        self.acct_mgr.complete_import_operation(folder, imp1, bars_imported=2, range_start_ms=10000, range_end_ms=20000, is_complete_history=True)

        # 2. Full-overlap import (different values in staging must NOT overwrite existing authoritative candles)
        imp_full = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="GBPUSD", timeframe_id="1h"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id, folder, "1h", imp_full, sym_id,
            [
                {"open_time_ms": 10000, "open": 9.99, "high": 9.99, "low": 9.99, "close": 9.99, "tick_volume": 1},
                {"open_time_ms": 20000, "open": 8.88, "high": 8.88, "low": 8.88, "close": 8.88, "tick_volume": 1},
            ],
        )
        p_full = self.acct_mgr.promote_staged_ohlcv(acct_id, folder, "1h", imp_full, sym_id, is_complete_history=True)
        self.assertEqual((p_full["staged_count"], p_full["inserted_count"], p_full["preexisting_count"]), (2, 0, 2))
        self.acct_mgr.complete_import_operation(folder, imp_full, bars_imported=0, range_start_ms=10000, range_end_ms=20000, is_complete_history=True)

        _, ohlcv_path, _ = self.acct_mgr.get_ohlcv_db_path(folder, "1h")
        o_conn = open_connection(ohlcv_path)
        try:
            rows = o_conn.execute("SELECT open_time_ms, open, import_id FROM ohlcv_candles ORDER BY open_time_ms").fetchall()
            self.assertEqual([(r["open_time_ms"], r["open"], r["import_id"]) for r in rows], [
                (10000, 1.25, imp1),
                (20000, 1.255, imp1),
            ])

            # 3. Missing authoritative key triggers promotion failure, rollback, and retains staging
            with db_transaction(o_conn, ohlcv_path):
                o_conn.execute(
                    """
                    CREATE TRIGGER skip_one_candle
                    BEFORE INSERT ON ohlcv_candles
                    WHEN NEW.open_time_ms = 40000
                    BEGIN
                        SELECT RAISE(IGNORE);
                    END
                    """
                )
        finally:
            o_conn.close()

        imp_fail = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="GBPUSD", timeframe_id="1h"
        )
        self.acct_mgr.stage_ohlcv_candles(
            acct_id, folder, "1h", imp_fail, sym_id,
            [
                {"open_time_ms": 30000, "open": 1.265, "high": 1.28, "low": 1.26, "close": 1.275, "tick_volume": 70},
                {"open_time_ms": 40000, "open": 1.275, "high": 1.29, "low": 1.27, "close": 1.285, "tick_volume": 80},
            ],
        )
        with self.assertRaises(DatabaseIntegrityError):
            self.acct_mgr.promote_staged_ohlcv(acct_id, folder, "1h", imp_fail, sym_id, is_complete_history=True)

        # Verify rollback: 30000 was NOT committed, promoted_imports has NO imp_fail, staging retains both rows!
        o_conn = open_connection(ohlcv_path)
        try:
            cnt_candles = o_conn.execute("SELECT COUNT(*) FROM ohlcv_candles").fetchone()[0]
            self.assertEqual(cnt_candles, 2)
            cnt_staged = o_conn.execute("SELECT COUNT(*) FROM ohlcv_staging WHERE import_id = ?", (imp_fail,)).fetchone()[0]
            self.assertEqual(cnt_staged, 2)
            cnt_promo = o_conn.execute("SELECT COUNT(*) FROM promoted_imports WHERE import_id = ?", (imp_fail,)).fetchone()[0]
            self.assertEqual(cnt_promo, 0)
            with db_transaction(o_conn, ohlcv_path):
                o_conn.execute("DROP TRIGGER IF EXISTS skip_one_candle")
        finally:
            o_conn.close()

    def test_ohlcv_v1_to_v2_migration_preserves_data_and_rolls_back_on_error(self):
        acct = self.acct_mgr.initialize_account_databases("Broker-Mig", 7722)
        acct_id = acct["account_id"]
        src_id = acct["source_id"]
        folder = acct["account_folder"]
        sym_id = make_symbol_id(acct_id, src_id, "USDJPY")

        # Register symbol in assets.sqlite
        assets_db = acct["paths"]["assets_db"]
        a_conn = open_connection(assets_db)
        try:
            with db_transaction(a_conn, assets_db):
                a_conn.execute(
                    "INSERT INTO symbols (symbol_id, source_id, symbol_name, discovered_at, updated_at) VALUES (?, ?, 'USDJPY', 1, 1)",
                    (sym_id, src_id),
                )
        finally:
            a_conn.close()

        # Manually construct an authentic v1 OHLCV database (without inserted_count/preexisting_count)
        _, ohlcv_path, _ = self.acct_mgr.get_ohlcv_db_path(folder, "4h")
        db_id = make_database_id("ohlcv", account_id=acct_id, timeframe_id="4h")
        imp_legacy_done = "imp_legacy_v1_done"
        imp_legacy_pending = self.acct_mgr.begin_import_operation(
            folder, src_id, "historical", symbol_id=sym_id, symbol_name="USDJPY", timeframe_id="4h"
        )
        imp_legacy_staging = "imp_legacy_v1_staged"

        o_conn = open_connection(ohlcv_path, create_missing=True)
        try:
            apply_migrations(
                o_conn,
                ohlcv_path,
                (OHLCV_MIGRATIONS[0],),
                ("schema_migrations", "ohlcv_partition_meta", "ohlcv_candles", "ohlcv_staging", "promoted_imports"),
            )
            with db_transaction(o_conn, ohlcv_path):
                o_conn.execute(
                    "INSERT INTO ohlcv_partition_meta (id, database_id, account_id, timeframe_id, created_at) VALUES (1, ?, ?, '4h', 100)",
                    (db_id, acct_id),
                )
                o_conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, '4h', 50000, 150.1, 150.5, 149.9, 150.3, 100, 0, 1, ?)
                    """,
                    (acct_id, sym_id, imp_legacy_done),
                )
                o_conn.execute(
                    """
                    INSERT INTO ohlcv_candles (
                        account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread, import_id
                    ) VALUES (?, ?, '4h', 60000, 150.3, 150.8, 150.2, 150.6, 120, 0, 1, ?)
                    """,
                    (acct_id, sym_id, imp_legacy_pending),
                )
                o_conn.execute(
                    """
                    INSERT INTO promoted_imports (
                        import_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, staged_count, is_complete_history, promoted_at
                    ) VALUES (?, ?, ?, '4h', 50000, 50000, 1, 1, 200)
                    """,
                    (imp_legacy_done, acct_id, sym_id),
                )
                o_conn.execute(
                    """
                    INSERT INTO promoted_imports (
                        import_id, account_id, symbol_id, timeframe_id,
                        range_start_ms, range_end_ms, staged_count, is_complete_history, promoted_at
                    ) VALUES (?, ?, ?, '4h', 60000, 60000, 1, 1, 250)
                    """,
                    (imp_legacy_pending, acct_id, sym_id),
                )
                o_conn.execute(
                    """
                    INSERT INTO ohlcv_staging (
                        import_id, account_id, symbol_id, timeframe_id, open_time_ms,
                        open, high, low, close, tick_volume, real_volume, spread
                    ) VALUES (?, ?, ?, '4h', 70000, 150.6, 151.0, 150.5, 150.9, 90, 0, 1)
                    """,
                    (imp_legacy_staging, acct_id, sym_id),
                )
        finally:
            o_conn.close()

        # Readiness must detect migration required ('pending'), NEVER 'corrupted'
        pre_ready = self.acct_mgr.check_account_readiness(account_id=acct_id, timeframe_id="4h")
        self.assertFalse(pre_ready["ready"])
        self.assertEqual(pre_ready["databases"]["ohlcv:4h"]["status"], "pending")
        self.assertEqual(pre_ready["databases"]["ohlcv:4h"]["schema_version"], 1)

        # Simulate interrupted/failed v2 migration rollback before running real v2 migration
        bad_v2 = MigrationSpec(
            version=2,
            name="failing_v2",
            statements=("CREATE TABLE should_not_exist (x INT)", "SELECT * FROM missing_table_xyz"),
        )
        o_conn = open_connection(ohlcv_path)
        try:
            with self.assertRaises(SchemaMigrationError):
                apply_migrations(
                    o_conn, ohlcv_path, (OHLCV_MIGRATIONS[0], bad_v2),
                    ("schema_migrations", "ohlcv_partition_meta", "ohlcv_candles", "ohlcv_staging", "promoted_imports"),
                )
            self.assertEqual(o_conn.execute("PRAGMA user_version").fetchone()[0], 1)
            self.assertEqual(o_conn.execute("SELECT COUNT(*) FROM ohlcv_candles").fetchone()[0], 2)
        finally:
            o_conn.close()

        # Run real v1 -> v2 migration via ensure_ohlcv_db (and repeat for idempotency)
        mig1 = self.acct_mgr.ensure_ohlcv_db(acct_id, folder, "4h", verify_full=True)
        self.assertEqual(mig1["schema_version"], OHLCV_SCHEMA_VERSION)
        self.assertEqual(mig1["applied_migrations"], [2])
        self.assertEqual(mig1["integrity_status"], "full_ok")

        mig2 = self.acct_mgr.ensure_ohlcv_db(acct_id, folder, "4h")
        self.assertEqual(mig2["applied_migrations"], [])

        # Verify all existing candles, staging, and promoted_imports rows preserved with NULL unverified counts
        o_conn = open_connection(ohlcv_path)
        try:
            self.assertEqual(o_conn.execute("SELECT COUNT(*) FROM ohlcv_candles").fetchone()[0], 2)
            self.assertEqual(o_conn.execute("SELECT COUNT(*) FROM ohlcv_staging").fetchone()[0], 1)
            promo_rows = o_conn.execute("SELECT * FROM promoted_imports ORDER BY promoted_at").fetchall()
            self.assertEqual(len(promo_rows), 2)
            for pr in promo_rows:
                self.assertIsNone(pr["inserted_count"])
                self.assertIsNone(pr["preexisting_count"])
                self.assertEqual(pr["accounting_verified"], 0)

            # New CHECK constraint rejects verified=1 with NULL counts or mismatched sum
            with self.assertRaises(Exception):
                with db_transaction(o_conn, ohlcv_path):
                    o_conn.execute(
                        """
                        INSERT INTO promoted_imports (
                            import_id, account_id, symbol_id, timeframe_id,
                            range_start_ms, range_end_ms, staged_count,
                            inserted_count, preexisting_count, accounting_verified,
                            is_complete_history, promoted_at
                        ) VALUES ('bad_chk', ?, ?, '4h', 1, 2, 5, 2, 1, 1, 1, 999)
                        """,
                        (acct_id, sym_id),
                    )
        finally:
            o_conn.close()

        # Reconcile legacy promoted_imports row without fabricating counts
        rec = self.acct_mgr.reconcile_account(acct_id, folder)
        self.assertEqual(rec["reconciled"][0]["import_id"], imp_legacy_pending)
        self.assertEqual(rec["reconciled"][0]["action"], "finalized_promoted_import")
        self.assertTrue(self.acct_mgr.reconcile_account(acct_id, folder)["clean"])


if __name__ == "__main__":
    unittest.main()
