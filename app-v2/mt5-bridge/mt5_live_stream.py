#!/usr/bin/env python3
"""
mt5_live_stream.py — Persistent MT5 live-tick NDJSON worker for Watchlist & Workspace streaming.

Maintains a single MetaTrader5 terminal session per worker, tracks one authoritative
set of unique broker symbols via set-diffing, emits delta-filtered bid/ask/spread batches,
isolates per-symbol errors, and supports pause/resume coordination and exponential backoff
reconnection.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, TextIO, Tuple

_BRIDGE_DIR = os.path.dirname(os.path.abspath(__file__))
if _BRIDGE_DIR not in sys.path:
    sys.path.insert(0, _BRIDGE_DIR)

from timeframes import TimeframeService
from mt5_window_utils import initialize_mt5_minimized


DEFAULT_POLL_INTERVAL_MS = 100
MIN_POLL_INTERVAL_MS = 25
MAX_POLL_INTERVAL_MS = 2000
BACKOFF_SCHEDULE_S = (1.0, 2.0, 5.0, 10.0)


from datetime import datetime, timezone


def _default_mt5_factory() -> Any:
    import MetaTrader5 as mt5  # type: ignore

    return mt5


def _format_price(value: float, digits: int) -> str:
    safe_digits = max(0, min(8, int(digits)))
    return f"{value:.{safe_digits}f}"


def _compute_spread_points(bid: float, ask: float, point: float) -> int:
    if point <= 0:
        return 0
    return max(0, int(round((ask - bid) / point)))


def _read_rate_field(raw: Any, name: str, default: Any = 0) -> Any:
    if isinstance(raw, dict):
        return raw.get(name, default)
    try:
        return raw[name]
    except Exception:
        return getattr(raw, name, default)


def _coerce_rate_to_bar(raw: Any) -> Optional[Dict[str, Any]]:
    if raw is None:
        return None
    raw_time = _read_rate_field(raw, "time", None)
    if raw_time is None:
        raw_time_ms = _read_rate_field(raw, "open_time_ms", None)
        if raw_time_ms is None:
            return None
        open_time_ms = int(raw_time_ms)
    else:
        ts_val = int(raw_time)
        open_time_ms = ts_val * 1000 if ts_val < 10_000_000_000 else ts_val
    if open_time_ms <= 0:
        return None
    return {
        "open_time_ms": open_time_ms,
        "open": float(_read_rate_field(raw, "open", 0.0)),
        "high": float(_read_rate_field(raw, "high", 0.0)),
        "low": float(_read_rate_field(raw, "low", 0.0)),
        "close": float(_read_rate_field(raw, "close", 0.0)),
        "tick_volume": int(_read_rate_field(raw, "tick_volume", 0) or 0),
        "real_volume": int(_read_rate_field(raw, "real_volume", 0) or 0),
        "spread": int(_read_rate_field(raw, "spread", 0) or 0),
    }


@dataclass
class SymbolSpec:
    symbol: str
    digits: int
    point: float


@dataclass
class TickSnapshot:
    bid: float
    ask: float
    time_msc: int


class LiveTickStreamWorker:
    """Persistent MT5 live-tick polling worker driven by NDJSON stdin commands."""

    def __init__(
        self,
        *,
        exe_path: Optional[str] = None,
        poll_interval_ms: int = DEFAULT_POLL_INTERVAL_MS,
        mt5_module: Optional[Any] = None,
        mt5_factory: Optional[Callable[[], Any]] = None,
        emit_fn: Optional[Callable[[Dict[str, Any]], None]] = None,
        clock_fn: Optional[Callable[[], float]] = None,
    ) -> None:
        self.exe_path = exe_path.strip() if isinstance(exe_path, str) and exe_path.strip() else None
        self.poll_interval_s = max(MIN_POLL_INTERVAL_MS, min(MAX_POLL_INTERVAL_MS, int(poll_interval_ms))) / 1000.0
        self._mt5_module = mt5_module
        self._mt5_factory = mt5_factory or _default_mt5_factory
        self._emit_fn = emit_fn or self._stdout_emit
        self._clock_fn = clock_fn or time.monotonic

        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._stop_requested = False
        self._paused = False
        self._initialized = False

        self._desired_symbols: Set[str] = set()
        self._symbol_specs: Dict[str, SymbolSpec] = {}
        self._unavailable_symbols: Set[str] = set()
        self._last_ticks: Dict[str, TickSnapshot] = {}
        self._miss_counts: Dict[str, int] = {}

        self._status: str = "idle"
        self._backoff_index = 0
        self._next_reconnect_at = 0.0

        # Multi-chart authoritative synchronization & rollover state keyed by (symbol, canonical_tf)
        self._chart_streams: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._diag_poll_counter = 0
        self._diag_counters: Dict[str, int] = {
            "polls": 0,
            "ticks_found": 0,
            "ticks_emitted": 0,
            "chart_heads_emitted": 0,
            "mt5_errors": 0,
            "empty_ticks": 0,
        }
        self._diag_last_error: Optional[str] = None

    def get_diagnostics(self) -> Dict[str, Any]:
        """Return a snapshot of polling diagnostic counters and state."""
        return {
            **self._diag_counters,
            "idle_polls": self._diag_poll_counter,
            "last_error": self._diag_last_error,
            "unavailable_symbols": sorted(self._unavailable_symbols),
            "initialized": self._initialized,
            "paused": self._paused,
        }

    @staticmethod
    def _stdout_emit(payload: Dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
        sys.stdout.flush()

    def _emit_status(self, status: str, *, error: Optional[str] = None) -> None:
        if status == self._status and error is None:
            return
        self._status = status
        msg: Dict[str, Any] = {
            "type": "status",
            "status": status,
            "exe_path": self.exe_path,
            "ts": int(time.time() * 1000),
        }
        if error:
            msg["error"] = error
        self._emit_fn(msg)

    def _get_mt5(self) -> Any:
        if self._mt5_module is None:
            self._mt5_module = self._mt5_factory()
        return self._mt5_module

    def _shutdown_mt5(self) -> None:
        if not self._initialized or self._mt5_module is None:
            self._initialized = False
            return
        try:
            shutdown_fn = getattr(self._mt5_module, "shutdown", None)
            if callable(shutdown_fn):
                shutdown_fn()
        except Exception:
            pass
        finally:
            self._initialized = False
            for entry in self._chart_streams.values():
                entry["head_sent"] = False

    def _ensure_connected(self) -> bool:
        if self._paused or self._stop_requested:
            return False
        if not self.exe_path:
            self._emit_status("disconnected", error="MT5 executable path is not configured.")
            return False

        now = self._clock_fn()
        if self._initialized:
            return True
        if now < self._next_reconnect_at:
            return False

        mt5 = self._get_mt5()
        try:
            ok = initialize_mt5_minimized(mt5, path=str(self.exe_path))
        except Exception as exc:
            self._schedule_reconnect(f"MT5 initialize exception: {exc}")
            return False

        if not ok:
            last_err = ""
            try:
                err_fn = getattr(mt5, "last_error", None)
                if callable(err_fn):
                    last_err = str(err_fn())
            except Exception:
                pass
            self._schedule_reconnect(f"MT5 initialize failed{': ' + last_err if last_err else ''}")
            return False

        self._initialized = True
        self._backoff_index = 0
        self._next_reconnect_at = 0.0
        self._emit_status("connected")
        # Re-select all desired symbols on fresh connection
        with self._lock:
            desired = list(self._desired_symbols)
        for sym in desired:
            self._select_symbol(sym)
        return True

    def _schedule_reconnect(self, error: str) -> None:
        delay = BACKOFF_SCHEDULE_S[min(self._backoff_index, len(BACKOFF_SCHEDULE_S) - 1)]
        self._backoff_index = min(self._backoff_index + 1, len(BACKOFF_SCHEDULE_S) - 1)
        self._next_reconnect_at = self._clock_fn() + delay
        self._shutdown_mt5()
        self._emit_status("reconnecting", error=error)

    def _select_symbol(self, symbol: str) -> bool:
        """Select an exact broker symbol in MarketWatch and cache its digits/point."""
        if not self._initialized:
            return False
        mt5 = self._get_mt5()
        try:
            selected = mt5.symbol_select(symbol, True)
            if not selected:
                self._mark_symbol_unavailable(symbol, f"MT5 symbol_select('{symbol}', True) failed.")
                return False
            info = mt5.symbol_info(symbol)
            if info is None:
                self._mark_symbol_unavailable(symbol, f"MT5 symbol_info('{symbol}') returned None.")
                return False
            digits = int(getattr(info, "digits", 5) or 5)
            point = float(getattr(info, "point", 0.0) or 0.0)
            if point <= 0:
                point = 10.0 ** (-digits)
            self._symbol_specs[symbol] = SymbolSpec(symbol=symbol, digits=digits, point=point)
            self._unavailable_symbols.discard(symbol)
            self._miss_counts.pop(symbol, None)
            return True
        except Exception as exc:
            self._mark_symbol_unavailable(symbol, f"Symbol selection error for '{symbol}': {exc}")
            return False

    def _mark_symbol_unavailable(self, symbol: str, message: str) -> None:
        was_unavailable = symbol in self._unavailable_symbols
        self._unavailable_symbols.add(symbol)
        self._symbol_specs.pop(symbol, None)
        if not was_unavailable:
            self._emit_fn(
                {
                    "type": "symbol_error",
                    "symbol": symbol,
                    "error_code": "SYMBOL_UNAVAILABLE",
                    "error_message": message,
                }
            )

    def apply_command(self, payload: Dict[str, Any]) -> None:
        """Process a single JSON command from stdin."""
        cmd = str(payload.get("cmd") or "").strip().lower()
        if cmd == "stop":
            self._stop_requested = True
            self._wakeup.set()
            return

        if cmd == "pause":
            release_mt5 = bool(payload.get("release_mt5", True))
            with self._lock:
                self._paused = True
            if release_mt5:
                self._shutdown_mt5()
                self._symbol_specs.clear()
                self._last_ticks.clear()
                for entry in self._chart_streams.values():
                    entry["head_sent"] = False
            self._emit_status("paused")
            self._wakeup.set()
            return

        if cmd == "resume":
            new_exe = payload.get("exe_path")
            with self._lock:
                if isinstance(new_exe, str) and new_exe.strip():
                    if new_exe.strip() != self.exe_path:
                        self.exe_path = new_exe.strip()
                        self._shutdown_mt5()
                        self._symbol_specs.clear()
                        self._last_ticks.clear()
                self._paused = False
                for entry in self._chart_streams.values():
                    entry["head_sent"] = False
                self._backoff_index = 0
                self._next_reconnect_at = 0.0
            self._wakeup.set()
            return

        if cmd == "sync_chart_head":
            sym = payload.get("symbol").strip() if isinstance(payload.get("symbol"), str) else ""
            tf = payload.get("timeframe").strip() if isinstance(payload.get("timeframe"), str) else ""
            if sym and tf:
                resolved = TimeframeService.resolve(tf)
                canonical_tf = str(resolved.get("canonical_id")) if resolved.get("valid") else tf
                with self._lock:
                    entry = self._chart_streams.get((sym, canonical_tf))
                    if entry is not None:
                        entry["head_sent"] = False
            self._wakeup.set()
            return

        if cmd in ("set_chart_streams", "set_chart_stream"):
            new_exe = payload.get("exe_path")
            force_head = bool(payload.get("force_head", cmd == "set_chart_stream"))
            raw_list = payload.get("streams")
            if cmd == "set_chart_stream":
                s_val = payload.get("symbol")
                t_val = payload.get("timeframe")
                raw_list = [{"symbol": s_val, "timeframe": t_val}] if s_val and t_val else []

            desired_pairs: Dict[Tuple[str, str], Tuple[int, Optional[int]]] = {}
            if isinstance(raw_list, list):
                for item in raw_list:
                    if not isinstance(item, dict):
                        continue
                    raw_s = item.get("symbol")
                    raw_t = item.get("timeframe")
                    sym = raw_s.strip() if isinstance(raw_s, str) else ""
                    tf = raw_t.strip() if isinstance(raw_t, str) else ""
                    if not sym or not tf:
                        continue
                    resolved = TimeframeService.resolve(tf)
                    mt5_enum = resolved.get("mt5_enum") if resolved.get("valid") else None
                    canonical_tf = str(resolved.get("canonical_id")) if resolved.get("valid") else tf
                    duration_ms = resolved.get("duration_ms") if resolved.get("valid") else None
                    if mt5_enum is None:
                        self._emit_fn(
                            {
                                "type": "symbol_error",
                                "symbol": sym,
                                "error_code": "INVALID_CHART_TIMEFRAME",
                                "error_message": f"Unsupported timeframe '{tf}' for live chart stream.",
                            }
                        )
                        continue
                    desired_pairs[(sym, canonical_tf)] = (
                        int(mt5_enum),
                        int(duration_ms) if isinstance(duration_ms, int) and duration_ms > 0 else None,
                    )

            with self._lock:
                if isinstance(new_exe, str) and new_exe.strip() and new_exe.strip() != self.exe_path:
                    self.exe_path = new_exe.strip()
                    self._shutdown_mt5()
                    self._symbol_specs.clear()
                    self._last_ticks.clear()

                next_streams: Dict[Tuple[str, str], Dict[str, Any]] = {}
                for pair, (mt5_enum, duration_ms) in desired_pairs.items():
                    existing = self._chart_streams.get(pair)
                    if existing is not None and not force_head:
                        next_streams[pair] = existing
                    elif existing is not None and force_head:
                        existing["head_sent"] = False
                        next_streams[pair] = existing
                    else:
                        next_streams[pair] = {
                            "symbol": pair[0],
                            "timeframe": pair[1],
                            "mt5_enum": mt5_enum,
                            "duration_ms": duration_ms,
                            "head_sent": False,
                            "last_forming_bar": None,
                        }
                self._chart_streams = next_streams
            self._wakeup.set()
            return

        if cmd == "set_symbols":
            raw_symbols = payload.get("symbols") or []
            new_exe = payload.get("exe_path")
            next_set: Set[str] = set()
            if isinstance(raw_symbols, list):
                for s in raw_symbols:
                    if isinstance(s, str):
                        trimmed = s.strip()
                        if trimmed:
                            next_set.add(trimmed)

            exe_changed = False
            with self._lock:
                if isinstance(new_exe, str) and new_exe.strip() and new_exe.strip() != self.exe_path:
                    self.exe_path = new_exe.strip()
                    exe_changed = True
                prev_set = set(self._desired_symbols)
                added = next_set - prev_set
                removed = prev_set - next_set
                self._desired_symbols = next_set

            if exe_changed:
                self._shutdown_mt5()
                self._symbol_specs.clear()
                self._unavailable_symbols.clear()
                self._last_ticks.clear()
                self._miss_counts.clear()
                self._backoff_index = 0
                self._next_reconnect_at = 0.0

            for sym in removed:
                self._symbol_specs.pop(sym, None)
                self._unavailable_symbols.discard(sym)
                self._last_ticks.pop(sym, None)
                self._miss_counts.pop(sym, None)

            if self._initialized and not self._paused:
                for sym in added:
                    self._select_symbol(sym)

            self._wakeup.set()

    def poll_once(self) -> List[Dict[str, Any]]:
        """Execute one non-blocking tick polling cycle across all active symbols."""
        if self._paused or self._stop_requested:
            return []

        with self._lock:
            desired = set(self._desired_symbols)
            chart_entries = list(self._chart_streams.values())

        chart_symbols = {e["symbol"] for e in chart_entries}
        poll_symbols = list(desired | chart_symbols)

        if not poll_symbols:
            return []

        if not self._ensure_connected():
            return []

        self._diag_counters["polls"] += 1
        mt5 = self._get_mt5()
        t_start = self._clock_fn()
        changed_items: List[Dict[str, Any]] = []
        changed_ticks_by_symbol: Dict[str, int] = {}
        null_ticks = 0

        for sym in poll_symbols:
            if sym in self._unavailable_symbols:
                continue
            if sym not in self._symbol_specs:
                if not self._select_symbol(sym):
                    continue

            spec = self._symbol_specs.get(sym)
            if spec is None:
                continue

            try:
                tick = mt5.symbol_info_tick(sym)
            except Exception as exc:
                self._diag_counters["mt5_errors"] += 1
                self._diag_last_error = f"symbol_info_tick({sym}): {exc}"
                tick = None

            if tick is None:
                null_ticks += 1
                self._diag_counters["empty_ticks"] += 1
                self._miss_counts[sym] = self._miss_counts.get(sym, 0) + 1
                if self._miss_counts[sym] >= 20:
                    self._mark_symbol_unavailable(sym, f"No tick data returned for '{sym}'.")
                continue

            self._miss_counts.pop(sym, None)
            bid = float(getattr(tick, "bid", 0.0) or 0.0)
            ask = float(getattr(tick, "ask", 0.0) or 0.0)
            time_msc = int(getattr(tick, "time_msc", 0) or 0)
            if bid <= 0.0 and ask <= 0.0:
                self._diag_counters["empty_ticks"] += 1
                continue

            self._diag_counters["ticks_found"] += 1
            prev = self._last_ticks.get(sym)
            if prev is not None and prev.bid == bid and prev.ask == ask and prev.time_msc == time_msc:
                continue

            self._last_ticks[sym] = TickSnapshot(bid=bid, ask=ask, time_msc=time_msc)
            changed_ticks_by_symbol[sym] = time_msc
            spread = _compute_spread_points(bid, ask, spec.point)
            changed_items.append(
                {
                    "symbol": sym,
                    "bid": bid,
                    "ask": ask,
                    "bid_str": _format_price(bid, spec.digits),
                    "ask_str": _format_price(ask, spec.digits),
                    "spread": spread,
                    "digits": spec.digits,
                    "time_msc": time_msc,
                }
            )

        # If every active symbol returned None, verify terminal connectivity
        if null_ticks > 0 and null_ticks == len([s for s in poll_symbols if s not in self._unavailable_symbols]):
            try:
                t_info = mt5.terminal_info()
            except Exception as exc:
                self._diag_counters["mt5_errors"] += 1
                self._diag_last_error = f"terminal_info: {exc}"
                t_info = None
            if t_info is None:
                for entry in chart_entries:
                    entry["head_sent"] = False
                self._schedule_reconnect("MT5 terminal connection lost.")
                return []

        if changed_items:
            self._diag_counters["ticks_emitted"] += len(changed_items)
            poll_ms = round((self._clock_fn() - t_start) * 1000.0, 2)
            self._emit_fn({"type": "ticks", "items": changed_items, "poll_ms": poll_ms})
        else:
            self._diag_poll_counter += 1

        # Query copy_rates_from_pos ONLY for synchronization/recovery (head_sent=False)
        # or when a fixed-timeframe bar boundary rollover is crossed.
        for entry in chart_entries:
            sym = entry["symbol"]
            if sym in self._unavailable_symbols:
                continue
            need_head = not entry["head_sent"]
            tick_msc = changed_ticks_by_symbol.get(sym)
            last_bar = entry.get("last_forming_bar")
            dur = entry.get("duration_ms")
            crossed_boundary = (
                tick_msc is not None
                and last_bar is not None
                and dur is not None
                and tick_msc >= int(last_bar["open_time_ms"]) + dur
            )
            if need_head or crossed_boundary:
                self._sync_chart_entry_bars(mt5, entry, need_head=need_head)

        return changed_items

    def _sync_chart_entry_bars(
        self,
        mt5: Any,
        entry: Dict[str, Any],
        *,
        need_head: bool,
    ) -> None:
        """
        Fetch authoritative pos=0 (forming) and pos=1 (latest closed) bars for
        synchronization, recovery, or bar-boundary rollover.
        """
        symbol = entry["symbol"]
        timeframe = entry["timeframe"]
        mt5_enum = entry["mt5_enum"]

        if symbol not in self._symbol_specs:
            if not self._select_symbol(symbol):
                return

        try:
            raw_rates = mt5.copy_rates_from_pos(symbol, mt5_enum, 0, 2)
        except Exception as exc:
            self._diag_counters["mt5_errors"] += 1
            self._diag_last_error = f"copy_rates_from_pos({symbol}): {exc}"
            raw_rates = None

        if raw_rates is None:
            return

        bars = [_coerce_rate_to_bar(r) for r in list(raw_rates)]
        valid_bars = [b for b in bars if b is not None]
        if not valid_bars:
            return

        valid_bars.sort(key=lambda b: b["open_time_ms"])
        forming = valid_bars[-1]
        latest_closed = valid_bars[-2] if len(valid_bars) >= 2 else None

        if need_head:
            entry["head_sent"] = True
            entry["last_forming_bar"] = dict(forming)
            self._diag_counters["chart_heads_emitted"] += 1
            self._emit_fn(
                {
                    "type": "chart_head",
                    "symbol": symbol,
                    "timeframe": timeframe,
                    "latest_closed": latest_closed,
                    "forming": forming,
                    "ts": int(time.time() * 1000),
                }
            )
            return

        prev = entry.get("last_forming_bar")
        if prev is not None and prev == forming:
            return

        closed_bar = None
        if prev is not None and forming["open_time_ms"] > prev["open_time_ms"]:
            if latest_closed is not None and latest_closed["open_time_ms"] >= prev["open_time_ms"]:
                closed_bar = latest_closed
            else:
                closed_bar = dict(prev)

        entry["last_forming_bar"] = dict(forming)
        payload: Dict[str, Any] = {
            "type": "chart_bar",
            "symbol": symbol,
            "timeframe": timeframe,
            "forming": forming,
            "ts": int(time.time() * 1000),
        }
        if closed_bar is not None:
            payload["closed_bar"] = closed_bar
        self._emit_fn(payload)

    def _stdin_reader_loop(self, stdin_stream: TextIO) -> None:
        try:
            for raw_line in stdin_stream:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    payload = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(payload, dict):
                    self.apply_command(payload)
                    if self._stop_requested:
                        break
        finally:
            self._stop_requested = True
            self._wakeup.set()

    def run(self, stdin_stream: Optional[TextIO] = None) -> None:
        # Eagerly import MetaTrader5 on the main thread before starting _stdin_reader_loop;
        # on Windows, importing MetaTrader5 concurrently with a blocking sys.stdin read stalls.
        try:
            self._get_mt5()
        except BaseException as exc:
            self._emit_status("disconnected", error=f"MT5 module import failed: {exc}")
            return

        stream = stdin_stream or sys.stdin
        reader = threading.Thread(target=self._stdin_reader_loop, args=(stream,), daemon=True)
        reader.start()

        try:
            while not self._stop_requested:
                self.poll_once()
                self._wakeup.wait(timeout=self.poll_interval_s)
                self._wakeup.clear()
        finally:
            self._shutdown_mt5()
            self._emit_status("stopped")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="FX Freeplay MT5 Live Tick Stream Worker")
    parser.add_argument("--exe-path", dest="exe_path", default=None, help="Path to MT5 terminal64.exe")
    parser.add_argument(
        "--interval-ms",
        dest="interval_ms",
        type=int,
        default=DEFAULT_POLL_INTERVAL_MS,
        help="Tick polling interval in milliseconds (default 100)",
    )
    args = parser.parse_args(argv)
    worker = LiveTickStreamWorker(exe_path=args.exe_path, poll_interval_ms=args.interval_ms)
    worker.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
