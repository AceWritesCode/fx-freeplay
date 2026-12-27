"""
timeframes.py — Single-source-of-truth TimeframeService loaded from app-v2/shared/timeframes.spec.json.

Handles canonical timeframe normalization, validation, MT5 constant/enum mapping,
and custom timeframe source resolution without duplicating timeframe tables.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, List, Optional, Sequence

_SPEC_PATH = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "shared", "timeframes.spec.json")
)

with open(_SPEC_PATH, "r", encoding="utf-8") as _fp:
    _SPEC: Dict[str, Any] = json.load(_fp)

_CANONICAL_SPECS: List[Dict[str, Any]] = list(_SPEC["canonical_timeframes"])
_CUSTOM_RULES: Dict[str, Any] = dict(_SPEC["custom_rules"])

_SPEC_BY_ID: Dict[str, Dict[str, Any]] = {}
_ALIAS_TO_SPEC: Dict[str, Dict[str, Any]] = {}

for _entry in _CANONICAL_SPECS:
    _SPEC_BY_ID[_entry["id"]] = _entry
    _ALIAS_TO_SPEC[_entry["id"]] = _entry
    for _alias in _entry.get("aliases", []):
        _ALIAS_TO_SPEC[_alias] = _entry
        _ALIAS_TO_SPEC[_alias.lower()] = _entry

_CUSTOM_PATTERN = re.compile(r"^(\d+)\s*([a-zA-Z]+)$")
_PREFIX_PATTERN = re.compile(r"^([a-zA-Z]+?)(\d+)$")
_AMBIGUOUS_M_PATTERN = re.compile(r"^\d+\s*M$")


class InvalidTimeframeError(ValueError):
    """Raised when a timeframe string is invalid, ambiguous, or unsupported."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _invalid_result(code: str, message: str) -> Dict[str, Any]:
    return {
        "valid": False,
        "canonical_id": None,
        "label": None,
        "kind": None,
        "unit": None,
        "value": None,
        "duration_ms": None,
        "mt5_native": False,
        "mt5_constant": None,
        "mt5_enum": None,
        "is_custom": False,
        "chart_engine_supported": False,
        "selector_supported": False,
        "resolution_mode": "invalid",
        "candidate_sources": [],
        "selected_source": None,
        "error_code": code,
        "error_message": message,
    }


def _candidate_fixed_sources(duration_ms: int) -> List[str]:
    candidates: List[tuple[int, str]] = []
    for entry in _CANONICAL_SPECS:
        if (
            entry["kind"] == "fixed"
            and entry["mt5_native"]
            and entry["duration_ms"] is not None
            and entry["duration_ms"] < duration_ms
            and duration_ms % entry["duration_ms"] == 0
        ):
            candidates.append((int(entry["duration_ms"]), entry["id"]))
    candidates.sort(key=lambda item: item[0], reverse=True)
    return [item[1] for item in candidates]


def _candidate_calendar_sources(unit: str) -> List[str]:
    cal_map = _CUSTOM_RULES.get("calendar_candidate_sources", {})
    return list(cal_map.get(unit, []))


def _select_best_source(
    candidates: Sequence[str], available_sources: Optional[Sequence[str]]
) -> Optional[str]:
    if not available_sources:
        return None
    avail_set = set(available_sources)
    for cand in candidates:
        if cand in avail_set:
            return cand
    return None


class TimeframeService:
    """Central canonical timeframe validation, normalization, and MT5 resolution service."""

    @staticmethod
    def get_spec() -> Dict[str, Any]:
        return _SPEC

    @staticmethod
    def get_all_native() -> List[Dict[str, Any]]:
        return list(_CANONICAL_SPECS)

    @staticmethod
    def get_standard_selector_timeframes() -> List[Dict[str, Any]]:
        return [dict(entry) for entry in _CANONICAL_SPECS if bool(entry.get("standard_selector"))]

    @staticmethod
    def is_standard_selector_supported(raw_input: Any) -> bool:
        res = TimeframeService.resolve(raw_input)
        return bool(res.get("valid") and res.get("selector_supported"))

    @staticmethod
    def get_by_id(canonical_id: str) -> Optional[Dict[str, Any]]:
        return _SPEC_BY_ID.get(canonical_id)

    @staticmethod
    def resolve(
        raw_input: Any, available_sources: Optional[Sequence[str]] = None
    ) -> Dict[str, Any]:
        if raw_input is None or isinstance(raw_input, bool):
            return _invalid_result("INVALID_TIMEFRAME", "Timeframe cannot be empty.")

        trimmed = str(raw_input).strip()
        if not trimmed:
            return _invalid_result("INVALID_TIMEFRAME", "Timeframe cannot be empty.")

        # Reject ambiguous '<digits>M' (e.g., '1M', '3M') before case-insensitive matching.
        if _AMBIGUOUS_M_PATTERN.match(trimmed):
            num_part = trimmed[:-1].strip()
            return _invalid_result(
                "AMBIGUOUS_TIMEFRAME",
                f"Ambiguous timeframe '{trimmed}': use '{num_part}m' for minutes or 'M' for monthly.",
            )

        direct = _ALIAS_TO_SPEC.get(trimmed) or _ALIAS_TO_SPEC.get(trimmed.lower())
        if direct is not None:
            return {
                "valid": True,
                "canonical_id": direct["id"],
                "label": direct["label"],
                "kind": direct["kind"],
                "unit": direct["unit"],
                "value": direct["value"],
                "duration_ms": direct["duration_ms"],
                "mt5_native": direct["mt5_native"],
                "mt5_constant": direct["mt5_constant"],
                "mt5_enum": direct["mt5_enum"],
                "is_custom": False,
                "chart_engine_supported": direct["chart_engine_supported"],
                "selector_supported": bool(direct.get("standard_selector", False)),
                "resolution_mode": "mt5_native",
                "candidate_sources": [],
                "selected_source": None,
                "error_code": None,
                "error_message": None,
            }

        normalized_raw = trimmed
        prefix_match = _PREFIX_PATTERN.match(trimmed)
        if prefix_match:
            unit_tok = prefix_match.group(1).lower()
            num_tok = prefix_match.group(2)
            if unit_tok in ("m", "h", "d", "w"):
                normalized_raw = f"{num_tok}{unit_tok}"

        match = _CUSTOM_PATTERN.match(normalized_raw)
        if not match:
            return _invalid_result(
                "INVALID_TIMEFRAME", f"Unrecognized timeframe '{trimmed}'."
            )

        value = int(match.group(1))
        raw_unit = match.group(2).lower()

        min_val = int(_CUSTOM_RULES["min_value"])
        if value < min_val:
            return _invalid_result(
                "INVALID_TIMEFRAME",
                f"Timeframe interval must be >= {min_val}, received '{trimmed}'.",
            )

        if raw_unit in ("mo", "month", "months"):
            return _invalid_result(
                "UNSUPPORTED_TIMEFRAME",
                f"Multi-month timeframe '{trimmed}' is not supported by the chart engine.",
            )

        if raw_unit in ("m", "min"):
            unit = "m"
        elif raw_unit in ("h", "hr"):
            unit = "h"
        elif raw_unit in ("d", "day"):
            unit = "D"
        elif raw_unit in ("w", "wk"):
            unit = "W"
        else:
            return _invalid_result(
                "INVALID_TIMEFRAME", f"Unsupported timeframe unit in '{trimmed}'."
            )

        max_val = int(_CUSTOM_RULES["max_values"][unit])
        if value > max_val:
            return _invalid_result(
                "OUT_OF_RANGE_TIMEFRAME",
                f"Timeframe '{trimmed}' exceeds maximum value ({max_val}{unit}).",
            )

        canonical_id = f"{value}{unit}"
        native_hit = _SPEC_BY_ID.get(canonical_id)
        if native_hit is not None:
            return {
                "valid": True,
                "canonical_id": native_hit["id"],
                "label": native_hit["label"],
                "kind": native_hit["kind"],
                "unit": native_hit["unit"],
                "value": native_hit["value"],
                "duration_ms": native_hit["duration_ms"],
                "mt5_native": native_hit["mt5_native"],
                "mt5_constant": native_hit["mt5_constant"],
                "mt5_enum": native_hit["mt5_enum"],
                "is_custom": False,
                "chart_engine_supported": native_hit["chart_engine_supported"],
                "selector_supported": bool(native_hit.get("standard_selector", False)),
                "resolution_mode": "mt5_native",
                "candidate_sources": [],
                "selected_source": None,
                "error_code": None,
                "error_message": None,
            }

        if value == 1 and unit in ("D", "W"):
            cal_entry = _SPEC_BY_ID[unit]
            return {
                "valid": True,
                "canonical_id": cal_entry["id"],
                "label": cal_entry["label"],
                "kind": cal_entry["kind"],
                "unit": cal_entry["unit"],
                "value": cal_entry["value"],
                "duration_ms": cal_entry["duration_ms"],
                "mt5_native": cal_entry["mt5_native"],
                "mt5_constant": cal_entry["mt5_constant"],
                "mt5_enum": cal_entry["mt5_enum"],
                "is_custom": False,
                "chart_engine_supported": cal_entry["chart_engine_supported"],
                "selector_supported": bool(cal_entry.get("standard_selector", False)),
                "resolution_mode": "mt5_native",
                "candidate_sources": [],
                "selected_source": None,
                "error_code": None,
                "error_message": None,
            }

        is_fixed = unit in ("m", "h")
        kind = "fixed" if is_fixed else "calendar"
        duration_ms = (
            value * 60_000 if unit == "m" else (value * 3_600_000 if unit == "h" else None)
        )
        candidates = (
            _candidate_fixed_sources(duration_ms)
            if is_fixed and duration_ms is not None
            else _candidate_calendar_sources(unit)
        )
        selected = _select_best_source(candidates, available_sources)
        if available_sources is None:
            mode = "aggregate_local"
        elif selected is not None:
            mode = "aggregate_local"
        else:
            mode = "source_data_unavailable"

        return {
            "valid": True,
            "canonical_id": canonical_id,
            "label": canonical_id,
            "kind": kind,
            "unit": unit,
            "value": value,
            "duration_ms": duration_ms,
            "mt5_native": False,
            "mt5_constant": None,
            "mt5_enum": None,
            "is_custom": True,
            "chart_engine_supported": True,
            "selector_supported": False,
            "resolution_mode": mode,
            "candidate_sources": candidates,
            "selected_source": selected,
            "error_code": "SOURCE_DATA_UNAVAILABLE" if mode == "source_data_unavailable" else None,
            "error_message": (
                f"No suitable local source timeframe available to construct '{canonical_id}'. "
                f"Required one of: {', '.join(candidates)}."
                if mode == "source_data_unavailable"
                else None
            ),
        }

    @staticmethod
    def normalize_or_raise(raw_input: Any) -> str:
        res = TimeframeService.resolve(raw_input)
        if not res["valid"] or not res["canonical_id"]:
            raise InvalidTimeframeError(
                res["error_code"] or "INVALID_TIMEFRAME",
                res["error_message"] or f"Invalid timeframe: {raw_input}",
            )
        return str(res["canonical_id"])

    @staticmethod
    def to_mt5_enum(raw_input: Any) -> int:
        res = TimeframeService.resolve(raw_input)
        if not res["valid"]:
            raise InvalidTimeframeError(
                res["error_code"] or "INVALID_TIMEFRAME",
                res["error_message"] or f"Invalid timeframe: {raw_input}",
            )
        if not res["mt5_native"] or res["mt5_enum"] is None:
            raise InvalidTimeframeError(
                "NOT_MT5_NATIVE",
                f"Timeframe '{res['canonical_id']}' is custom and cannot be requested directly from MT5.",
            )
        return int(res["mt5_enum"])
