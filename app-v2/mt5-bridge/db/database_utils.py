"""
database_utils.py — Shared SQLite infrastructure for Environment and Account managers.

Provides:
- Centralized data-root resolution (%APPDATA%\\FX Freeplay\\Data or override)
- Explicit typed error hierarchy
- Connection factory with PRAGMA foreign_keys = ON and manual transaction control
- Transactional schema migration runner (PRAGMA user_version + schema_migrations)
- Tiered lightweight (quick_check + schema) vs full (integrity_check) verification
"""

from __future__ import annotations

import os
import sqlite3
import sys
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple


class DatabaseError(Exception):
    """Base typed database exception carrying a structured error code."""

    code: str = "DATABASE_ERROR"

    def __init__(self, message: str, code: Optional[str] = None, details: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        if code:
            self.code = code
        self.message = message
        self.details = details or {}


class MissingDatabaseError(DatabaseError):
    code = "MISSING_DATABASE"


class DatabaseCreationError(DatabaseError):
    code = "DATABASE_CREATION_FAILED"


class SchemaMigrationError(DatabaseError):
    code = "SCHEMA_MIGRATION_FAILED"


class DatabaseIntegrityError(DatabaseError):
    code = "DATABASE_INTEGRITY_FAILED"


class ForeignKeyViolationError(DatabaseError):
    code = "FOREIGN_KEY_VIOLATION"


class DatabaseUnavailableError(DatabaseError):
    code = "DATABASE_UNAVAILABLE"


class InvalidIdentityError(DatabaseError):
    code = "INVALID_IDENTITY"


class AmbiguousTerminalProfileError(DatabaseError):
    code = "AMBIGUOUS_TERMINAL_PROFILE"


class AccountFolderCollisionError(DatabaseError):
    code = "ACCOUNT_FOLDER_COLLISION"


class IncompatibleSchemaError(DatabaseError):
    code = "INCOMPATIBLE_SCHEMA"


class TransactionError(DatabaseError):
    code = "TRANSACTION_FAILED"


class SymbolNotFoundError(DatabaseError):
    code = "SYMBOL_NOT_FOUND"


@dataclass(frozen=True)
class MigrationSpec:
    version: int
    name: str
    statements: Tuple[str, ...]
    post_hook: Optional[Callable[[sqlite3.Connection], None]] = None


def now_ms() -> int:
    return int(time.time() * 1000)


def resolve_data_root(data_root: Optional[str] = None) -> str:
    """
    Resolves the central FX Freeplay V2 data root directory.
    Order: explicit argument -> FX_FREEPLAY_DATA_DIR env var -> %APPDATA%\\FX Freeplay\\Data.
    """
    if data_root and str(data_root).strip():
        return os.path.normpath(os.path.abspath(str(data_root).strip()))

    env_override = os.environ.get("FX_FREEPLAY_DATA_DIR", "").strip()
    if env_override:
        return os.path.normpath(os.path.abspath(env_override))

    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA") or os.path.expanduser("~")
        return os.path.normpath(os.path.join(appdata, "FX Freeplay", "Data"))

    xdg = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return os.path.normpath(os.path.join(xdg, "FX Freeplay", "Data"))


def _classify_sqlite_error(exc: sqlite3.Error, db_path: str) -> DatabaseError:
    msg = str(exc)
    low = msg.lower()
    if isinstance(exc, sqlite3.IntegrityError):
        if "foreign key" in low:
            return ForeignKeyViolationError(
                f"Foreign key constraint failed on '{db_path}': {msg}",
                details={"db_path": db_path},
            )
        return DatabaseError(
            f"Constraint violation on '{db_path}': {msg}",
            code="CONSTRAINT_VIOLATION",
            details={"db_path": db_path},
        )
    if (
        "not a database" in low
        or "malformed" in low
        or "corrupt" in low
        or "file is encrypted" in low
    ):
        return DatabaseIntegrityError(
            f"SQLite file '{db_path}' is corrupted or unreadable: {msg}",
            details={"db_path": db_path},
        )
    if "unable to open" in low or "locked" in low or "busy" in low or "permission" in low or "readonly" in low:
        return DatabaseUnavailableError(
            f"Database unavailable at '{db_path}': {msg}",
            details={"db_path": db_path},
        )
    return DatabaseError(f"SQLite error on '{db_path}': {msg}", details={"db_path": db_path})


def open_connection(db_path: str, *, readonly: bool = False, create_missing: bool = False) -> sqlite3.Connection:
    """
    Opens a SQLite connection with manual transaction control (isolation_level=None),
    foreign keys enabled, and strict missing/corruption detection.
    """
    norm_path = os.path.normpath(os.path.abspath(db_path))
    if not create_missing and not os.path.isfile(norm_path):
        raise MissingDatabaseError(
            f"Database file does not exist: '{norm_path}'",
            details={"db_path": norm_path},
        )

    if create_missing:
        parent = os.path.dirname(norm_path)
        try:
            os.makedirs(parent, exist_ok=True)
        except OSError as exc:
            raise DatabaseCreationError(
                f"Failed creating database parent directory '{parent}': {exc}",
                details={"db_path": norm_path},
            ) from exc

    conn = None
    try:
        if readonly:
            uri = f"file:{norm_path}?mode=ro"
            conn = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=5.0)
        else:
            conn = sqlite3.connect(norm_path, isolation_level=None, timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.execute("PRAGMA temp_store = MEMORY")
        conn.execute("PRAGMA cache_size = -16000")
        return conn
    except sqlite3.Error as exc:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        raise _classify_sqlite_error(exc, norm_path) from exc
    except OSError as exc:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        raise DatabaseUnavailableError(
            f"Cannot access database '{norm_path}': {exc}",
            details={"db_path": norm_path},
        ) from exc


@contextmanager
def db_transaction(conn: sqlite3.Connection, db_path: str = "<sqlite>") -> Iterator[sqlite3.Connection]:
    """Explicit immediate transaction wrapper with guaranteed rollback on error."""
    try:
        conn.execute("BEGIN IMMEDIATE")
    except sqlite3.Error as exc:
        raise _classify_sqlite_error(exc, db_path) from exc

    try:
        yield conn
        conn.execute("COMMIT")
    except DatabaseError:
        try:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    except sqlite3.Error as exc:
        try:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise _classify_sqlite_error(exc, db_path) from exc
    except Exception as exc:
        try:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise TransactionError(
            f"Transaction failed on '{db_path}': {exc}",
            details={"db_path": db_path},
        ) from exc


def get_schema_version(conn: sqlite3.Connection, db_path: str = "<sqlite>") -> int:
    try:
        row = conn.execute("PRAGMA user_version").fetchone()
        return int(row[0]) if row else 0
    except sqlite3.Error as exc:
        raise _classify_sqlite_error(exc, db_path) from exc


def _list_sqlite_objects(conn: sqlite3.Connection, obj_type: str) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = ?", (obj_type,)
    ).fetchall()
    return {str(r[0]) for r in rows}


def verify_lightweight(
    conn: sqlite3.Connection,
    db_path: str,
    expected_version: int,
    expected_tables: Sequence[str],
    expected_indexes: Sequence[str] = (),
) -> Dict[str, Any]:
    """
    Fast validation for routine opens/reads:
    1. Non-empty file check
    2. PRAGMA user_version compatibility check
    3. PRAGMA quick_check(1)
    4. Required table & index existence in sqlite_master
    """
    if not os.path.isfile(db_path):
        raise MissingDatabaseError(f"Database file missing: '{db_path}'", details={"db_path": db_path})
    if os.path.getsize(db_path) == 0:
        raise DatabaseIntegrityError(f"Database file is empty (0 bytes): '{db_path}'", details={"db_path": db_path})

    try:
        current_ver = get_schema_version(conn, db_path)
        if current_ver > expected_version:
            raise IncompatibleSchemaError(
                f"Database '{db_path}' has schema v{current_ver}, newer than supported v{expected_version}.",
                details={"db_path": db_path, "current_version": current_ver, "expected_version": expected_version},
            )
        if current_ver < expected_version:
            raise SchemaMigrationError(
                f"Database '{db_path}' is at schema v{current_ver}; migration to v{expected_version} required.",
                details={"db_path": db_path, "current_version": current_ver, "expected_version": expected_version},
            )

        qc_rows = conn.execute("PRAGMA quick_check(1)").fetchall()
        qc_vals = [str(r[0]).lower() for r in qc_rows]
        if qc_vals != ["ok"]:
            raise DatabaseIntegrityError(
                f"PRAGMA quick_check failed for '{db_path}': {qc_vals}",
                details={"db_path": db_path},
            )

        tables = _list_sqlite_objects(conn, "table")
        missing_tables = [t for t in expected_tables if t not in tables]
        if missing_tables:
            raise DatabaseIntegrityError(
                f"Database '{db_path}' is missing required table(s): {', '.join(missing_tables)}",
                details={"db_path": db_path, "missing_tables": missing_tables},
            )

        indexes = _list_sqlite_objects(conn, "index")
        missing_indexes = [idx for idx in expected_indexes if idx not in indexes]
        if missing_indexes:
            raise DatabaseIntegrityError(
                f"Database '{db_path}' is missing required index(es): {', '.join(missing_indexes)}",
                details={"db_path": db_path, "missing_indexes": missing_indexes},
            )

        return {
            "ok": True,
            "check_level": "quick_ok",
            "schema_version": current_ver,
        }
    except DatabaseError:
        raise
    except sqlite3.Error as exc:
        raise _classify_sqlite_error(exc, db_path) from exc


def verify_full_integrity(
    conn: sqlite3.Connection,
    db_path: str,
    expected_version: int,
    expected_tables: Sequence[str],
    expected_indexes: Sequence[str] = (),
) -> Dict[str, Any]:
    """
    Full B-tree & schema verification (PRAGMA integrity_check).
    Used after DB creation/migration, crash recovery, or explicit diagnostics.
    """
    verify_lightweight(conn, db_path, expected_version, expected_tables, expected_indexes)
    try:
        ic_rows = conn.execute("PRAGMA integrity_check").fetchall()
        ic_vals = [str(r[0]) for r in ic_rows]
        if len(ic_vals) != 1 or ic_vals[0].lower() != "ok":
            raise DatabaseIntegrityError(
                f"PRAGMA integrity_check failed for '{db_path}': {'; '.join(ic_vals[:5])}",
                details={"db_path": db_path, "errors": ic_vals[:10]},
            )
        return {
            "ok": True,
            "check_level": "full_ok",
            "schema_version": expected_version,
        }
    except DatabaseError:
        raise
    except sqlite3.Error as exc:
        raise _classify_sqlite_error(exc, db_path) from exc


def apply_migrations(
    conn: sqlite3.Connection,
    db_path: str,
    migrations: Sequence[MigrationSpec],
    expected_tables: Sequence[str],
    expected_indexes: Sequence[str] = (),
) -> Dict[str, Any]:
    """
    Runs pending migrations transactionally using PRAGMA user_version + schema_migrations.
    Preserves existing data and never downgrades or overwrites incompatible newer schemas.
    """
    if not migrations:
        raise SchemaMigrationError("No migrations registered.")

    target_version = max(m.version for m in migrations)
    current_version = get_schema_version(conn, db_path)

    if current_version > target_version:
        raise IncompatibleSchemaError(
            f"Database '{db_path}' schema version {current_version} exceeds supported version {target_version}.",
            details={"db_path": db_path, "current_version": current_version, "target_version": target_version},
        )

    applied_versions: List[int] = []
    if current_version < target_version:
        # For non-memory databases, safely ensure WAL journal mode is configured outside of transactions.
        if db_path != ":memory:" and not db_path.startswith("file::memory:"):
            try:
                cur_mode = str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower()
                if cur_mode != "wal":
                    conn.execute("PRAGMA journal_mode = WAL")
            except sqlite3.Error:
                pass

        pending = sorted((m for m in migrations if m.version > current_version), key=lambda m: m.version)
        for mig in pending:
            try:
                with db_transaction(conn, db_path):
                    for stmt in mig.statements:
                        clean = stmt.strip()
                        if clean:
                            conn.execute(clean)
                    if mig.post_hook is not None:
                        mig.post_hook(conn)
                    conn.execute(
                        "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                        (mig.version, mig.name, now_ms()),
                    )
                    conn.execute(f"PRAGMA user_version = {int(mig.version)}")
                applied_versions.append(mig.version)
            except DatabaseError as exc:
                raise SchemaMigrationError(
                    f"Migration v{mig.version} ('{mig.name}') failed on '{db_path}': {exc.message}",
                    details={"db_path": db_path, "version": mig.version, "cause": exc.code},
                ) from exc
            except Exception as exc:
                raise SchemaMigrationError(
                    f"Migration v{mig.version} ('{mig.name}') failed on '{db_path}': {exc}",
                    details={"db_path": db_path, "version": mig.version},
                ) from exc

        verify = verify_full_integrity(conn, db_path, target_version, expected_tables, expected_indexes)
    else:
        verify = verify_lightweight(conn, db_path, target_version, expected_tables, expected_indexes)

    return {
        "ok": True,
        "schema_version": target_version,
        "applied_migrations": applied_versions,
        "check_level": verify["check_level"],
    }


def checkpoint_all_wal_databases(data_root: Optional[str] = None) -> Dict[str, Any]:
    """
    Safely executes PRAGMA wal_checkpoint(TRUNCATE) on all active/registered SQLite
    databases in the resolved data root.

    Audit and safety requirements:
    - Never passes None into os.path.* or sqlite3.connect.
    - Validates every database path before filesystem operations.
    - Resolves and verifies registered database paths from environment.sqlite.
    - Discovers untracked or auxiliary timeframe databases via filesystem walk.
    - Skips genuinely optional or not-yet-created databases with diagnostic notes (status=skipped_missing).
    - Checks for locked/busy databases (PRAGMA wal_checkpoint returns busy != 0).
    - Preserves existing databases and committed data on failure.
    - Returns structured per-database checkpoint reports.
    """
    resolved_root = resolve_data_root(data_root)
    if not isinstance(resolved_root, str) or not resolved_root.strip():
        return {
            "ok": False,
            "success": False,
            "data_root": resolved_root,
            "error_code": "INVALID_DATA_ROOT",
            "error_message": "Data root directory path is null or empty.",
            "checkpoints": [],
        }

    norm_root = os.path.normpath(os.path.abspath(resolved_root))
    if not os.path.isdir(norm_root):
        return {
            "ok": True,
            "success": True,
            "data_root": norm_root,
            "total_targets": 0,
            "completed_count": 0,
            "skipped_count": 0,
            "failed_count": 0,
            "checkpoints": [],
            "summary": "Data root directory does not exist on disk; no databases to checkpoint.",
        }

    targets: Dict[str, Dict[str, Any]] = {}

    # 1. Enumerate environment database and its registered database resources
    env_path = os.path.normpath(os.path.join(norm_root, "environment.sqlite"))
    targets[env_path] = {
        "path": env_path,
        "name": "environment.sqlite",
        "rel_path": "environment.sqlite",
        "kind": "environment",
        "registered": True,
    }

    if os.path.isfile(env_path):
        conn_env = None
        try:
            conn_env = open_connection(env_path, readonly=True, create_missing=False)
            tbls = {
                str(r[0])
                for r in conn_env.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            if "database_resources" in tbls:
                rows = conn_env.execute(
                    "SELECT database_id, db_kind, timeframe_id, rel_path, init_status FROM database_resources"
                ).fetchall()
                for r in rows:
                    raw_rel = r["rel_path"]
                    if not raw_rel or not isinstance(raw_rel, str) or not raw_rel.strip():
                        continue
                    clean_rel = raw_rel.strip()
                    full_p = os.path.normpath(os.path.join(norm_root, clean_rel))
                    # Prevent directory traversal outside data root
                    if not full_p.startswith(norm_root):
                        continue
                    targets[full_p] = {
                        "path": full_p,
                        "name": os.path.basename(full_p),
                        "rel_path": clean_rel,
                        "kind": str(r["db_kind"] or "ohlcv"),
                        "registered": True,
                        "init_status": str(r["init_status"] or "ready"),
                    }
        except Exception:
            # Fall back to filesystem discovery if environment.sqlite is damaged or unreadable
            pass
        finally:
            if conn_env is not None:
                try:
                    conn_env.close()
                except Exception:
                    pass

    # 2. Filesystem discovery for any additional or untracked .sqlite files under data root
    try:
        for root, dirs, files in os.walk(norm_root):
            # Exclude hidden directories and staging directories
            dirs[:] = [d for d in dirs if not d.startswith(".") and not d.endswith(".staging")]
            for f in files:
                if f.endswith(".sqlite") and not f.endswith(".staging.sqlite"):
                    full_p = os.path.normpath(os.path.join(root, f))
                    if full_p not in targets:
                        rel_p = os.path.relpath(full_p, norm_root)
                        targets[full_p] = {
                            "path": full_p,
                            "name": f,
                            "rel_path": rel_p,
                            "kind": "discovered",
                            "registered": False,
                        }
    except OSError:
        pass

    checkpoints: List[Dict[str, Any]] = []

    # 3. Perform WAL checkpoints for each identified database target
    for target in targets.values():
        db_path = target["path"]
        name = target["name"]
        rel_p = target.get("rel_path") or os.path.basename(db_path)

        if not db_path or not isinstance(db_path, str) or not db_path.strip():
            checkpoints.append({
                "path": str(db_path),
                "name": name,
                "rel_path": rel_p,
                "ok": False,
                "status": "failed",
                "error": "Invalid empty or non-string database path.",
            })
            continue

        # If a registered database has never been created or was removed
        if not os.path.exists(db_path):
            if target.get("registered"):
                checkpoints.append({
                    "path": db_path,
                    "name": name,
                    "rel_path": rel_p,
                    "ok": True,
                    "status": "skipped_missing",
                    "message": "Registered database does not exist on disk (never created or uninstalled).",
                })
            continue

        if not os.path.isfile(db_path):
            checkpoints.append({
                "path": db_path,
                "name": name,
                "rel_path": rel_p,
                "ok": False,
                "status": "failed",
                "error": f"Path '{name}' exists but is not a regular file.",
            })
            continue

        conn = None
        try:
            conn = open_connection(db_path, create_missing=False)
            row = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            busy = int(row[0]) if row and len(row) > 0 else 0
            log_frames = int(row[1]) if row and len(row) > 1 else 0
            checkpointed_frames = int(row[2]) if row and len(row) > 2 else 0
            conn.close()
            conn = None

            if busy != 0:
                checkpoints.append({
                    "path": db_path,
                    "name": name,
                    "rel_path": rel_p,
                    "ok": False,
                    "status": "busy",
                    "error": f"Database '{name}' checkpoint blocked: database is locked or busy by an active process.",
                    "busy": busy,
                    "log_frames": log_frames,
                    "checkpointed_frames": checkpointed_frames,
                })
            else:
                checkpoints.append({
                    "path": db_path,
                    "name": name,
                    "rel_path": rel_p,
                    "ok": True,
                    "status": "completed",
                    "busy": 0,
                    "log_frames": log_frames,
                    "checkpointed_frames": checkpointed_frames,
                })
        except Exception as ex:
            checkpoints.append({
                "path": db_path,
                "name": name,
                "rel_path": rel_p,
                "ok": False,
                "status": "failed",
                "error": str(ex),
            })
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    failed = [c for c in checkpoints if not c["ok"]]
    completed = [c for c in checkpoints if c.get("status") == "completed"]
    skipped = [c for c in checkpoints if c.get("status") == "skipped_missing"]
    all_ok = len(failed) == 0

    return {
        "ok": all_ok,
        "success": all_ok,
        "data_root": norm_root,
        "total_targets": len(checkpoints),
        "completed_count": len(completed),
        "skipped_count": len(skipped),
        "failed_count": len(failed),
        "checkpoints": checkpoints,
        "error_message": "; ".join(f"{c['name']}: {c.get('error')}" for c in failed) if failed else None,
    }
