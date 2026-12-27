"""
ids.py — Centralized, deterministic & immutable ID generation for FX Freeplay V2.

Rules:
- account_id: Deterministic from (normalized server, login). Stable across terminals.
- terminal_id: Immutable UUIDv4 generated once per registered terminal record.
- source_id: Deterministic from (account_id, source_type).
- symbol_id: Deterministic from (account_id, source_id, exact broker symbol).
- timeframe_id: Canonical Vela identifier validated via TimeframeService.
- database_id: Deterministic from (scope, account_id, db_kind, timeframe_id).
- layout_id / chart_id / import_id / record_id: UUIDv4 (fixed ID for built-in default layout).
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import uuid
from typing import Optional

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from timeframes import InvalidTimeframeError, TimeframeService

DEFAULT_LAYOUT_ID = "layout_default_single"
_SLUG_INVALID_RE = re.compile(r"[^a-z0-9._-]+")


class IdentityValidationError(ValueError):
    """Raised when an input required to build or validate an identity is invalid."""


def _sha256_hex(payload: str, length: int = 24) -> str:
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:length]


def normalize_server(server: str) -> str:
    clean = (server or "").strip()
    if not clean:
        raise IdentityValidationError("Broker server name cannot be empty.")
    return clean.lower()


def normalize_login(login: int | str) -> int:
    if isinstance(login, bool):
        raise IdentityValidationError("Account login must be a positive integer, not boolean.")
    try:
        val = int(login)
    except (TypeError, ValueError) as exc:
        raise IdentityValidationError(f"Invalid account login: {login!r}") from exc
    if val <= 0:
        raise IdentityValidationError(f"Account login must be positive, got {val}.")
    return val


def normalize_fs_path(path_value: Optional[str]) -> str:
    if not path_value or not str(path_value).strip():
        return ""
    return os.path.normcase(os.path.normpath(os.path.abspath(str(path_value).strip())))


def normalize_symbol_name(symbol: str) -> str:
    """
    Preserves exact broker symbol casing and suffixes (e.g. 'EURUSDm', 'EURUSD.pc').
    Only trims leading/trailing whitespace and rejects empty strings.
    """
    if not isinstance(symbol, str):
        raise IdentityValidationError("Symbol name must be a string.")
    clean = symbol.strip()
    if not clean:
        raise IdentityValidationError("Symbol name cannot be empty.")
    return clean


def normalize_timeframe_id(timeframe: str) -> str:
    try:
        return TimeframeService.normalize_or_raise(timeframe)
    except InvalidTimeframeError as exc:
        raise IdentityValidationError(exc.message) from exc


def make_account_id(server: str, login: int | str) -> str:
    srv_norm = normalize_server(server)
    login_int = normalize_login(login)
    return f"acct_{_sha256_hex(f'v2:account:{srv_norm}:{login_int}', 24)}"


def make_account_folder(server: str, login: int | str) -> str:
    srv_norm = normalize_server(server)
    login_int = normalize_login(login)
    slug = _SLUG_INVALID_RE.sub("-", srv_norm).strip(".-_") or "broker"
    slug = slug[:36]
    digest = _sha256_hex(f"v2:account:{srv_norm}:{login_int}", 12)
    return f"{slug}__{login_int}__{digest}"


def make_terminal_id() -> str:
    """Immutable surrogate UUID-based ID generated once at terminal registration."""
    return f"term_{uuid.uuid4().hex[:24]}"


def make_source_id(account_id: str, source_type: str = "mt5") -> str:
    acct = (account_id or "").strip()
    stype = (source_type or "mt5").strip().lower()
    if not acct:
        raise IdentityValidationError("account_id is required to derive source_id.")
    return f"src_{_sha256_hex(f'v2:source:{acct}:{stype}', 24)}"


def make_symbol_id(account_id: str, source_id: str, exact_symbol: str) -> str:
    acct = (account_id or "").strip()
    src = (source_id or "").strip()
    sym = normalize_symbol_name(exact_symbol)
    if not acct or not src:
        raise IdentityValidationError("account_id and source_id are required to derive symbol_id.")
    return f"sym_{_sha256_hex(f'v2:symbol:{acct}:{src}:{sym}', 24)}"


def make_database_id(
    db_kind: str,
    account_id: Optional[str] = None,
    timeframe_id: Optional[str] = None,
) -> str:
    kind = (db_kind or "").strip().lower()
    if kind not in ("environment", "sources", "assets", "ohlcv"):
        raise IdentityValidationError(f"Unsupported database kind: {db_kind!r}")
    if kind == "environment":
        scope = "v2:db:environment"
    elif kind in ("sources", "assets"):
        if not account_id:
            raise IdentityValidationError(f"account_id is required for '{kind}' database_id.")
        scope = f"v2:db:{account_id}:{kind}"
    else:
        if not account_id or not timeframe_id:
            raise IdentityValidationError("account_id and timeframe_id are required for 'ohlcv' database_id.")
        tf = normalize_timeframe_id(timeframe_id)
        scope = f"v2:db:{account_id}:ohlcv:{tf}"
    return f"db_{_sha256_hex(scope, 24)}"


def make_layout_id(is_default: bool = False) -> str:
    if is_default:
        return DEFAULT_LAYOUT_ID
    return f"lay_{uuid.uuid4().hex[:20]}"


def make_chart_id() -> str:
    return f"cht_{uuid.uuid4().hex[:20]}"


def make_import_id() -> str:
    return f"imp_{uuid.uuid4().hex[:20]}"


def make_segment_id(
    account_id: str,
    symbol_id: str,
    timeframe_id: str,
    range_start_ms: int,
    range_end_ms: int,
) -> str:
    tf = normalize_timeframe_id(timeframe_id)
    return f"seg_{_sha256_hex(f'v2:seg:{account_id}:{symbol_id}:{tf}:{range_start_ms}:{range_end_ms}', 24)}"


def make_record_id(prefix: str = "rec") -> str:
    clean_prefix = _SLUG_INVALID_RE.sub("", (prefix or "rec").lower()) or "rec"
    return f"{clean_prefix}_{uuid.uuid4().hex[:20]}"
