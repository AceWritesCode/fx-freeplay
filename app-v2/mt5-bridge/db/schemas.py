"""
schemas.py — Versioned SQLite schemas and migrations for FX Freeplay V2.

Defines v1 schemas for:
- environment.sqlite (EnvironmentDatabaseManager)
- sources.sqlite (AccountDatabaseManager)
- assets.sqlite (AccountDatabaseManager)
- OHLCV/<timeframe_id>.sqlite (AccountDatabaseManager)
"""

from __future__ import annotations

import sqlite3

from .database_utils import MigrationSpec

# ---------------------------------------------------------------------------
# 1. ENVIRONMENT DATABASE (environment.sqlite)
# ---------------------------------------------------------------------------

ENVIRONMENT_SCHEMA_VERSION = 1

ENVIRONMENT_EXPECTED_TABLES = (
    "schema_migrations",
    "terminals",
    "accounts",
    "account_terminals",
    "workspace_layouts",
    "chart_configs",
    "environment_state",
    "database_resources",
    "coverage_segments_registry",
)

ENVIRONMENT_EXPECTED_INDEXES = (
    "idx_terminals_unresolved_exe",
    "idx_db_res_env",
    "idx_cov_reg_lookup",
)

ENVIRONMENT_MIGRATIONS = (
    MigrationSpec(
        version=1,
        name="initial_environment_schema",
        statements=(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS terminals (
                terminal_id TEXT PRIMARY KEY,
                exe_path TEXT NOT NULL,
                exe_path_norm TEXT NOT NULL,
                data_path TEXT,
                data_path_norm TEXT NOT NULL DEFAULT '',
                install_dir TEXT,
                name TEXT NOT NULL,
                is_portable INTEGER NOT NULL DEFAULT 0 CHECK (is_portable IN (0, 1)),
                created_at INTEGER NOT NULL,
                last_seen_at INTEGER NOT NULL,
                UNIQUE(exe_path_norm, data_path_norm)
            )
            """,
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_terminals_unresolved_exe
                ON terminals(exe_path_norm)
                WHERE data_path_norm = ''
            """,
            """
            CREATE TABLE IF NOT EXISTS accounts (
                account_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL UNIQUE,
                login INTEGER NOT NULL CHECK (login > 0),
                server TEXT NOT NULL,
                server_norm TEXT NOT NULL,
                company TEXT,
                account_name TEXT,
                currency TEXT,
                leverage INTEGER,
                trade_mode TEXT CHECK (trade_mode IN ('Real', 'Demo', 'Contest') OR trade_mode IS NULL),
                is_read_only INTEGER NOT NULL DEFAULT 0 CHECK (is_read_only IN (0, 1)),
                account_folder TEXT NOT NULL UNIQUE,
                last_terminal_id TEXT REFERENCES terminals(terminal_id) ON DELETE SET NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                last_connected_at INTEGER,
                UNIQUE(server_norm, login)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS account_terminals (
                account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
                terminal_id TEXT NOT NULL REFERENCES terminals(terminal_id) ON DELETE RESTRICT,
                first_linked_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL,
                PRIMARY KEY (account_id, terminal_id)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS workspace_layouts (
                layout_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                layout_type TEXT NOT NULL,
                sizes_json TEXT NOT NULL DEFAULT '{}',
                is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS chart_configs (
                chart_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
                layout_id TEXT NOT NULL REFERENCES workspace_layouts(layout_id) ON DELETE RESTRICT,
                slot_index INTEGER NOT NULL DEFAULT 0 CHECK (slot_index >= 0),
                symbol_id TEXT,
                symbol_name TEXT,
                timeframe_id TEXT NOT NULL,
                chart_style TEXT NOT NULL DEFAULT 'candles',
                sync_json TEXT NOT NULL DEFAULT '{}',
                settings_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(account_id, layout_id, slot_index)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS environment_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                active_account_id TEXT REFERENCES accounts(account_id) ON DELETE SET NULL,
                active_terminal_id TEXT REFERENCES terminals(terminal_id) ON DELETE SET NULL,
                active_layout_id TEXT REFERENCES workspace_layouts(layout_id) ON DELETE SET NULL,
                active_chart_id TEXT REFERENCES chart_configs(chart_id) ON DELETE SET NULL,
                active_tool TEXT,
                active_mode TEXT NOT NULL DEFAULT 'chart' CHECK (active_mode IN ('chart', 'replay')),
                updated_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS database_resources (
                database_id TEXT PRIMARY KEY,
                account_id TEXT REFERENCES accounts(account_id) ON DELETE CASCADE,
                db_kind TEXT NOT NULL CHECK (db_kind IN ('environment', 'sources', 'assets', 'ohlcv')),
                timeframe_id TEXT NOT NULL DEFAULT '',
                rel_path TEXT NOT NULL,
                schema_version INTEGER NOT NULL DEFAULT 0,
                init_status TEXT NOT NULL CHECK (init_status IN ('pending', 'ready', 'missing', 'corrupted', 'incompatible')),
                integrity_status TEXT NOT NULL CHECK (integrity_status IN ('unknown', 'quick_ok', 'full_ok', 'failed')),
                last_verified_at INTEGER,
                last_error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(account_id, db_kind, timeframe_id)
            )
            """,
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_db_res_env
                ON database_resources(db_kind, timeframe_id)
                WHERE account_id IS NULL
            """,
            """
            CREATE TABLE IF NOT EXISTS coverage_segments_registry (
                segment_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
                database_id TEXT NOT NULL REFERENCES database_resources(database_id) ON DELETE CASCADE,
                symbol_id TEXT NOT NULL,
                symbol_name TEXT NOT NULL,
                timeframe_id TEXT NOT NULL,
                range_start_ms INTEGER NOT NULL,
                range_end_ms INTEGER NOT NULL,
                bar_count INTEGER NOT NULL CHECK (bar_count > 0),
                is_complete_history INTEGER NOT NULL DEFAULT 0 CHECK (is_complete_history IN (0, 1)),
                verified_at INTEGER NOT NULL,
                CHECK (range_end_ms >= range_start_ms),
                UNIQUE(account_id, symbol_id, timeframe_id, range_start_ms, range_end_ms)
            )
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_cov_reg_lookup
                ON coverage_segments_registry(account_id, symbol_id, timeframe_id, range_start_ms)
            """,
        ),
    ),
)

# ---------------------------------------------------------------------------
# 2. ACCOUNT SOURCES DATABASE (accounts/<folder>/sources.sqlite)
# ---------------------------------------------------------------------------

SOURCES_SCHEMA_VERSION = 1

SOURCES_EXPECTED_TABLES = (
    "schema_migrations",
    "account_profile",
    "data_sources",
    "import_operations",
)

SOURCES_EXPECTED_INDEXES = ("idx_import_ops_status",)

SOURCES_MIGRATIONS = (
    MigrationSpec(
        version=1,
        name="initial_sources_schema",
        statements=(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS account_profile (
                account_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL UNIQUE,
                login INTEGER NOT NULL CHECK (login > 0),
                server TEXT NOT NULL,
                server_norm TEXT NOT NULL,
                company TEXT,
                account_name TEXT,
                currency TEXT,
                leverage INTEGER,
                trade_mode TEXT CHECK (trade_mode IN ('Real', 'Demo', 'Contest') OR trade_mode IS NULL),
                is_read_only INTEGER NOT NULL DEFAULT 0 CHECK (is_read_only IN (0, 1)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(server_norm, login)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS data_sources (
                source_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES account_profile(account_id) ON DELETE CASCADE,
                source_type TEXT NOT NULL DEFAULT 'mt5',
                last_terminal_id TEXT,
                last_exe_path TEXT,
                last_data_path TEXT,
                broker_utc_offset_profile TEXT,
                status TEXT NOT NULL DEFAULT 'registered',
                created_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS import_operations (
                import_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL REFERENCES data_sources(source_id) ON DELETE CASCADE,
                symbol_id TEXT,
                symbol_name TEXT,
                timeframe_id TEXT,
                operation_type TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('started', 'interrupted', 'completed', 'failed', 'cancelled')),
                checkpoint TEXT NOT NULL DEFAULT 'init'
                    CHECK (checkpoint IN ('init', 'fetching', 'staging', 'promoted', 'coverage_updated', 'done')),
                is_complete_history INTEGER NOT NULL DEFAULT 0 CHECK (is_complete_history IN (0, 1)),
                bars_imported INTEGER NOT NULL DEFAULT 0,
                range_start_ms INTEGER,
                range_end_ms INTEGER,
                error_code TEXT,
                error_message TEXT,
                started_at INTEGER NOT NULL,
                completed_at INTEGER
            )
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_import_ops_status
                ON import_operations(status, started_at)
            """,
        ),
    ),
)

# ---------------------------------------------------------------------------
# 3. ACCOUNT ASSETS DATABASE (accounts/<folder>/assets.sqlite)
# ---------------------------------------------------------------------------

ASSETS_SCHEMA_VERSION = 1

ASSETS_EXPECTED_TABLES = (
    "schema_migrations",
    "symbol_groups",
    "symbols",
    "symbol_metadata",
    "coverage_segments",
)

ASSETS_EXPECTED_INDEXES = ("idx_assets_cov_lookup",)

ASSETS_MIGRATIONS = (
    MigrationSpec(
        version=1,
        name="initial_assets_schema",
        statements=(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS symbol_groups (
                group_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL,
                group_path TEXT NOT NULL,
                name TEXT NOT NULL,
                parent_group_id TEXT REFERENCES symbol_groups(group_id) ON DELETE SET NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(source_id, group_path)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS symbols (
                symbol_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL,
                symbol_name TEXT NOT NULL,
                group_id TEXT REFERENCES symbol_groups(group_id) ON DELETE SET NULL,
                category TEXT,
                sub_category TEXT,
                description TEXT,
                is_tradable INTEGER NOT NULL DEFAULT 1 CHECK (is_tradable IN (0, 1)),
                is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
                discovered_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(source_id, symbol_name)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS symbol_metadata (
                symbol_id TEXT PRIMARY KEY REFERENCES symbols(symbol_id) ON DELETE CASCADE,
                digits INTEGER NOT NULL,
                point REAL NOT NULL,
                tick_size REAL,
                tick_value REAL,
                contract_size REAL,
                spread INTEGER NOT NULL DEFAULT 0,
                currency_base TEXT,
                currency_profit TEXT,
                currency_margin TEXT,
                volume_min REAL,
                volume_max REAL,
                volume_step REAL,
                stops_level INTEGER,
                session_schedule_json TEXT,
                raw_json TEXT,
                updated_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS coverage_segments (
                segment_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL,
                symbol_id TEXT NOT NULL REFERENCES symbols(symbol_id) ON DELETE CASCADE,
                timeframe_id TEXT NOT NULL,
                range_start_ms INTEGER NOT NULL,
                range_end_ms INTEGER NOT NULL,
                bar_count INTEGER NOT NULL CHECK (bar_count > 0),
                is_complete_history INTEGER NOT NULL DEFAULT 0 CHECK (is_complete_history IN (0, 1)),
                last_import_id TEXT NOT NULL,
                verified_at INTEGER NOT NULL,
                CHECK (range_end_ms >= range_start_ms),
                UNIQUE(symbol_id, timeframe_id, range_start_ms, range_end_ms)
            )
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_assets_cov_lookup
                ON coverage_segments(symbol_id, timeframe_id, range_start_ms)
            """,
        ),
    ),
)

# ---------------------------------------------------------------------------
# 4. ACCOUNT OHLCV PARTITION (accounts/<folder>/OHLCV/<timeframe_id>.sqlite)
# ---------------------------------------------------------------------------

OHLCV_SCHEMA_VERSION = 2

OHLCV_EXPECTED_TABLES = (
    "schema_migrations",
    "ohlcv_partition_meta",
    "ohlcv_candles",
    "ohlcv_staging",
    "promoted_imports",
)

OHLCV_EXPECTED_INDEXES = ("idx_candles_sym_time",)


def _migrate_ohlcv_v1_to_v2(conn: sqlite3.Connection) -> None:
    """
    Upgrades promoted_imports from v1 to v2 with explicit accounting_verified tracking.
    Legacy v1 rows without inserted_count/preexisting_count receive NULL counts and
    accounting_verified = 0 so historical accounting data is never fabricated.
    """
    cols = {
        str(row[1])
        for row in conn.execute("PRAGMA table_info(promoted_imports)").fetchall()
    }
    conn.execute(
        """
        CREATE TABLE promoted_imports_v2 (
            import_id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            symbol_id TEXT NOT NULL,
            timeframe_id TEXT NOT NULL,
            range_start_ms INTEGER NOT NULL,
            range_end_ms INTEGER NOT NULL,
            staged_count INTEGER NOT NULL CHECK (staged_count >= 0),
            inserted_count INTEGER CHECK (inserted_count IS NULL OR inserted_count >= 0),
            preexisting_count INTEGER CHECK (preexisting_count IS NULL OR preexisting_count >= 0),
            accounting_verified INTEGER NOT NULL DEFAULT 1 CHECK (accounting_verified IN (0, 1)),
            is_complete_history INTEGER NOT NULL CHECK (is_complete_history IN (0, 1)),
            promoted_at INTEGER NOT NULL,
            CHECK (
                (accounting_verified = 1 AND inserted_count IS NOT NULL AND preexisting_count IS NOT NULL AND staged_count = inserted_count + preexisting_count)
                OR
                (accounting_verified = 0 AND inserted_count IS NULL AND preexisting_count IS NULL)
            )
        )
        """
    )

    if "inserted_count" in cols and "preexisting_count" in cols:
        conn.execute(
            """
            INSERT INTO promoted_imports_v2 (
                import_id, account_id, symbol_id, timeframe_id,
                range_start_ms, range_end_ms, staged_count,
                inserted_count, preexisting_count, accounting_verified,
                is_complete_history, promoted_at
            )
            SELECT import_id, account_id, symbol_id, timeframe_id,
                   range_start_ms, range_end_ms, staged_count,
                   inserted_count, preexisting_count,
                   CASE WHEN inserted_count IS NOT NULL AND preexisting_count IS NOT NULL THEN 1 ELSE 0 END,
                   is_complete_history, promoted_at
            FROM promoted_imports
            """
        )
    else:
        conn.execute(
            """
            INSERT INTO promoted_imports_v2 (
                import_id, account_id, symbol_id, timeframe_id,
                range_start_ms, range_end_ms, staged_count,
                inserted_count, preexisting_count, accounting_verified,
                is_complete_history, promoted_at
            )
            SELECT import_id, account_id, symbol_id, timeframe_id,
                   range_start_ms, range_end_ms, staged_count,
                   NULL, NULL, 0,
                   is_complete_history, promoted_at
            FROM promoted_imports
            """
        )

    conn.execute("DROP TABLE promoted_imports")
    conn.execute("ALTER TABLE promoted_imports_v2 RENAME TO promoted_imports")


OHLCV_MIGRATIONS = (
    MigrationSpec(
        version=1,
        name="initial_ohlcv_partition_schema",
        statements=(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS ohlcv_partition_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                database_id TEXT NOT NULL,
                account_id TEXT NOT NULL,
                timeframe_id TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(account_id, timeframe_id)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS ohlcv_candles (
                account_id TEXT NOT NULL,
                symbol_id TEXT NOT NULL,
                timeframe_id TEXT NOT NULL,
                open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0),
                open REAL NOT NULL,
                high REAL NOT NULL,
                low REAL NOT NULL,
                close REAL NOT NULL,
                tick_volume INTEGER NOT NULL DEFAULT 0,
                real_volume INTEGER NOT NULL DEFAULT 0,
                spread INTEGER NOT NULL DEFAULT 0,
                import_id TEXT NOT NULL,
                PRIMARY KEY (account_id, symbol_id, timeframe_id, open_time_ms),
                FOREIGN KEY (account_id, timeframe_id)
                    REFERENCES ohlcv_partition_meta(account_id, timeframe_id)
                    ON DELETE RESTRICT
            )
            """,
            """
            CREATE INDEX IF NOT EXISTS idx_candles_sym_time
                ON ohlcv_candles(symbol_id, open_time_ms)
            """,
            """
            CREATE TABLE IF NOT EXISTS ohlcv_staging (
                import_id TEXT NOT NULL,
                account_id TEXT NOT NULL,
                symbol_id TEXT NOT NULL,
                timeframe_id TEXT NOT NULL,
                open_time_ms INTEGER NOT NULL CHECK (open_time_ms > 0),
                open REAL NOT NULL,
                high REAL NOT NULL,
                low REAL NOT NULL,
                close REAL NOT NULL,
                tick_volume INTEGER NOT NULL DEFAULT 0,
                real_volume INTEGER NOT NULL DEFAULT 0,
                spread INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (import_id, open_time_ms)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS promoted_imports (
                import_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL,
                symbol_id TEXT NOT NULL,
                timeframe_id TEXT NOT NULL,
                range_start_ms INTEGER NOT NULL,
                range_end_ms INTEGER NOT NULL,
                staged_count INTEGER NOT NULL CHECK (staged_count >= 0),
                is_complete_history INTEGER NOT NULL CHECK (is_complete_history IN (0, 1)),
                promoted_at INTEGER NOT NULL
            )
            """,
        ),
    ),
    MigrationSpec(
        version=2,
        name="add_promoted_imports_accounting",
        statements=(),
        post_hook=_migrate_ohlcv_v1_to_v2,
    ),
)
