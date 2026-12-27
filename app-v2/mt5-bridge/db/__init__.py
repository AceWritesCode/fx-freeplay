"""
db — FX Freeplay V2 Phase 1 Database Foundation package.
"""

from .account_db import AccountDatabaseManager
from .data_management import DataManagementService
from .database_utils import (
    AccountFolderCollisionError,
    AmbiguousTerminalProfileError,
    DatabaseCreationError,
    DatabaseError,
    DatabaseIntegrityError,
    DatabaseUnavailableError,
    ForeignKeyViolationError,
    IncompatibleSchemaError,
    InvalidIdentityError,
    MissingDatabaseError,
    SchemaMigrationError,
    SymbolNotFoundError,
    TransactionError,
    checkpoint_all_wal_databases,
    open_connection,
    resolve_data_root,
)
from .environment_db import EnvironmentDatabaseManager
from .restoration import WorkspaceRestorationService

__all__ = [
    "AccountDatabaseManager",
    "DataManagementService",
    "EnvironmentDatabaseManager",
    "WorkspaceRestorationService",
    "DatabaseError",
    "MissingDatabaseError",
    "DatabaseCreationError",
    "SchemaMigrationError",
    "DatabaseIntegrityError",
    "ForeignKeyViolationError",
    "DatabaseUnavailableError",
    "InvalidIdentityError",
    "AmbiguousTerminalProfileError",
    "AccountFolderCollisionError",
    "IncompatibleSchemaError",
    "SymbolNotFoundError",
    "TransactionError",
    "checkpoint_all_wal_databases",
    "open_connection",
    "resolve_data_root",
]
