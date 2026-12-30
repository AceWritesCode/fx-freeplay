#!/usr/bin/env python3
"""
mt5_data_bridge.py — Controlled Python entrypoint for V2 database, timeframe,
and streaming historical import operations.

Reads a JSON payload from stdin (or argv[1] for CLI diagnostics) and dispatches
strictly through TimeframeService, EnvironmentDatabaseManager,
AccountDatabaseManager, and ImportCoordinator.
Never exposes raw SQLite access to Electron or the React renderer.
"""

from __future__ import annotations

import contextlib
import ctypes
import json
import os
import select
import stat
import sys
import threading
from typing import Any, Callable, Dict, Optional, Tuple

BRIDGE_DIR = os.path.dirname(os.path.abspath(__file__))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from db import (
    AccountDatabaseManager,
    DataManagementService,
    DatabaseError,
    EnvironmentDatabaseManager,
    WorkspaceRestorationService,
    checkpoint_all_wal_databases,
    resolve_data_root,
)
from import_coordinator import (
    CancellationToken,
    ImportCancelledError,
    ImportCoordinator,
    ImportCoordinatorError,
    ImportProgressEvent,
    ImportRequest,
)
from mt5_data_handler import DEFAULT_INITIAL_IMPORT_MAX_BARS
from refresh_coordinator import (
    RefreshCancelledError,
    RefreshCoordinator,
    RefreshCoordinatorError,
    RefreshRequest,
)
from timeframes import InvalidTimeframeError, TimeframeService
from symbol_catalog import SymbolCatalogService
from timeframe_coordinator import (
    TimeframeSwitchCoordinator,
    TimeframeSwitchError,
    TimeframeSwitchRequest,
    resolve_account_terminal_context,
)


_NON_RECOVERABLE_IMPORT_CODES = frozenset(
    {
        "INVALID_EXE_PATH",
        "INVALID_ACCOUNT_OR_SYMBOL",
        "INVALID_TIMEFRAME",
        "INVALID_CHUNK_SIZE",
        "INVALID_MAX_CHUNKS",
        "INVALID_SLOT_INDEX",
        "INVALID_ACTIVE_MODE",
        "INVALID_REQUEST_TYPE",
        "INVALID_JSON_REQUEST",
        "ACCOUNT_FOLDER_COLLISION",
        "INCOMPATIBLE_SCHEMA",
        "DATABASE_INTEGRITY_FAILED",
        "SYMBOL_NOT_FOUND",
        "ACTIVE_ACCOUNT_INCONSISTENCY",
        "TERMINAL_IDENTITY_CONFLICT",
    }
)


def _is_recoverable_error(code: str) -> bool:
    return code not in _NON_RECOVERABLE_IMPORT_CODES


def _pick(req: Dict[str, Any], snake: str, camel: str, default: Any = None) -> Any:
    if snake in req and req[snake] is not None:
        return req[snake]
    if camel in req and req[camel] is not None:
        return req[camel]
    return default


def _get_pipe_fd(stream: Any) -> Optional[int]:
    if stream is None or getattr(stream, "isatty", lambda: False)():
        return None
    fileno_fn = getattr(stream, "fileno", None)
    if not callable(fileno_fn):
        return None
    try:
        fd = fileno_fn()
        if stat.S_ISFIFO(os.fstat(fd).st_mode):
            return int(fd)
    except Exception:
        return None
    return None


def _read_request_payload_with_leftover(
    stdin_stream: Any = None, argv: Optional[list[str]] = None
) -> Tuple[Dict[str, Any], bytes]:
    stream = stdin_stream if stdin_stream is not None else sys.stdin
    args = argv if argv is not None else sys.argv
    positional = [a.strip() for a in args[1:] if a.strip() and not a.strip().startswith("--")]

    if positional:
        raw_arg = positional[0]
        if not raw_arg.startswith("{"):
            raise ValueError("CLI argument must be a JSON object.")
        parsed = json.loads(raw_arg)
        if not isinstance(parsed, dict):
            raise ValueError("Request payload must be a JSON object.")
        return parsed, b""

    pipe_fd = _get_pipe_fd(stream)
    if pipe_fd is not None:
        buf = bytearray()
        while True:
            nl_idx = buf.find(b"\n")
            if nl_idx != -1:
                line_bytes = bytes(buf[:nl_idx])
                leftover = bytes(buf[nl_idx + 1 :])
                break
            chunk = os.read(pipe_fd, 4096)
            if not chunk:
                line_bytes = bytes(buf)
                leftover = b""
                break
            buf.extend(chunk)

        stripped = line_bytes.decode("utf-8").strip()
        if not stripped:
            return {}, leftover
        parsed = json.loads(stripped)
        if not isinstance(parsed, dict):
            raise ValueError("Request payload must be a JSON object.")
        return parsed, leftover

    if stream is not None and not getattr(stream, "isatty", lambda: False)():
        first_line = stream.readline()
        if not first_line:
            return {}, b""
        stripped = first_line.strip()
        # Support multi-line pretty JSON closed with EOF without blocking single-line streaming callers.
        if stripped == "{":
            rest = stream.read()
            combined = (first_line + rest).strip()
            parsed = json.loads(combined)
        else:
            parsed = json.loads(stripped)

        if not isinstance(parsed, dict):
            raise ValueError("Request payload must be a JSON object.")
        return parsed, b""

    return {}, b""


def _read_request_payload(stdin_stream: Any = None, argv: Optional[list[str]] = None) -> Dict[str, Any]:
    parsed, _ = _read_request_payload_with_leftover(stdin_stream=stdin_stream, argv=argv)
    return parsed


class _NdjsonEmitter:
    """Thread-safe NDJSON stdout emitter guaranteeing at most one terminal message."""

    def __init__(self, out_stream: Any = None) -> None:
        self._out = out_stream if out_stream is not None else sys.stdout
        self._lock = threading.Lock()
        self._terminal_emitted = False

    def emit(self, payload: Dict[str, Any]) -> None:
        line = json.dumps(payload, allow_nan=False)
        with self._lock:
            self._out.write(line + "\n")
            self._out.flush()

    def emit_progress(self, event: ImportProgressEvent) -> None:
        elapsed_suffix = f" elapsed={event.elapsed_ms}ms" if event.elapsed_ms is not None else ""
        print(
            f"[mt5_data_bridge] [{event.import_id}] stage={event.stage} pct={event.percentage}%{elapsed_suffix}: {event.message}",
            file=sys.stderr,
            flush=True,
        )
        with self._lock:
            if self._terminal_emitted:
                return
            line = json.dumps({"type": "progress", **event.to_dict()}, allow_nan=False)
            self._out.write(line + "\n")
            self._out.flush()

    def emit_terminal_once(self, payload: Dict[str, Any]) -> bool:
        line = json.dumps(payload, allow_nan=False)
        with self._lock:
            if self._terminal_emitted:
                return False
            self._terminal_emitted = True
            self._out.write(line + "\n")
            self._out.flush()
            return True

    @property
    def terminal_emitted(self) -> bool:
        with self._lock:
            return self._terminal_emitted


def _process_control_line(
    text: str,
    token: CancellationToken,
    expected_import_id: str,
) -> bool:
    clean = text.strip()
    if not clean:
        return False
    try:
        msg = json.loads(clean)
    except Exception as exc:
        print(
            f"[mt5_data_bridge] Ignored non-JSON stdin control message: {exc}",
            file=sys.stderr,
            flush=True,
        )
        return False

    if not isinstance(msg, dict):
        return False
    cmd = str(msg.get("cmd") or msg.get("action") or "").strip().lower()
    if cmd in ("cancel_import", "cancel_refresh", "cancel_switch", "cancel_timeframe_switch", "cancel", "abort"):
        target_id = (
            msg.get("import_id")
            or msg.get("importId")
            or msg.get("refresh_id")
            or msg.get("refreshId")
            or msg.get("switch_id")
            or msg.get("switchId")
        )
        if not target_id or str(target_id) == expected_import_id:
            token.cancel()
            return True
    return False


def _win_pipe_bytes_available(handle: int) -> Tuple[bool, int]:
    """
    Non-blocking Windows PeekNamedPipe probe so the watcher never blocks inside
    CRT ReadFile or Python BufferedReader locks during MetaTrader5 C-extension load.
    Returns (pipe_alive, bytes_available).
    """
    kernel32 = ctypes.windll.kernel32
    bytes_avail = ctypes.c_uint32(0)
    ok = kernel32.PeekNamedPipe(
        ctypes.c_void_p(handle),
        None,
        0,
        None,
        ctypes.byref(bytes_avail),
        None,
    )
    if ok == 0:
        return False, 0
    return True, int(bytes_avail.value)


def _start_stdin_cancel_watcher(
    stdin_stream: Any,
    token: CancellationToken,
    expected_import_id: str,
    stop_event: threading.Event,
    *,
    leftover_bytes: bytes = b"",
) -> Optional[threading.Thread]:
    """
    Listen for cooperative cancellation commands on stdin while ImportCoordinator runs.
    Uses non-blocking PeekNamedPipe (Windows) / select (POSIX) on OS pipes so it never
    holds Python BufferedReader or Win32 CRT stdio locks while MetaTrader5 loads or connects.
    EOF on stdin cleanly ends the watcher without cancelling.
    """
    if stdin_stream is None or getattr(stdin_stream, "isatty", lambda: False)():
        return None

    pipe_fd = _get_pipe_fd(stdin_stream)

    def _watch() -> None:
        if pipe_fd is not None:
            buf = bytearray(leftover_bytes)
            while not stop_event.is_set() and not token.is_cancelled():
                while True:
                    nl_idx = buf.find(b"\n")
                    if nl_idx == -1:
                        break
                    line_bytes = bytes(buf[:nl_idx])
                    del buf[: nl_idx + 1]
                    if _process_control_line(
                        line_bytes.decode("utf-8", errors="replace"),
                        token,
                        expected_import_id,
                    ):
                        return

                if sys.platform == "win32":
                    import msvcrt

                    try:
                        handle = msvcrt.get_osfhandle(pipe_fd)
                    except OSError:
                        break
                    alive, avail = _win_pipe_bytes_available(handle)
                    if not alive:
                        break
                    if avail > 0:
                        try:
                            chunk = os.read(pipe_fd, min(avail, 65536))
                        except OSError:
                            break
                        if not chunk:
                            break
                        buf.extend(chunk)
                    else:
                        stop_event.wait(0.03)
                else:
                    try:
                        readable, _, _ = select.select([pipe_fd], [], [], 0.05)
                    except Exception:
                        break
                    if readable:
                        try:
                            chunk = os.read(pipe_fd, 4096)
                        except OSError:
                            break
                        if not chunk:
                            break
                        buf.extend(chunk)
            return

        # Fallback for virtual/test streams without OS pipe file descriptors
        while not stop_event.is_set() and not token.is_cancelled():
            try:
                line = stdin_stream.readline()
            except Exception:
                break
            if line == "":
                break
            if _process_control_line(line, token, expected_import_id):
                break

    thread = threading.Thread(target=_watch, name="mt5-import-cancel-watcher", daemon=True)
    thread.start()
    return thread


def build_import_request(req: Dict[str, Any]) -> ImportRequest:
    return ImportRequest(
        exe_path=_pick(req, "exe_path", "exePath", ""),
        login=_pick(req, "login", "login"),
        server=_pick(req, "server", "server", ""),
        symbol=_pick(req, "symbol", "symbol", ""),
        timeframe=_pick(req, "timeframe", "timeframe", ""),
        terminal_id=_pick(req, "terminal_id", "terminalId"),
        data_path=_pick(req, "data_path", "dataPath"),
        terminal_name=_pick(req, "terminal_name", "terminalName"),
        is_portable=bool(_pick(req, "is_portable", "isPortable", False)),
        max_chunks=int(_pick(req, "max_chunks", "maxChunks", 200)),
        chunk_size=int(_pick(req, "chunk_size", "chunkSize", DEFAULT_INITIAL_IMPORT_MAX_BARS)),
        max_bars=min(
            int(_pick(req, "max_bars", "maxBars", DEFAULT_INITIAL_IMPORT_MAX_BARS)),
            DEFAULT_INITIAL_IMPORT_MAX_BARS,
        ),
        import_id=_pick(req, "import_id", "importId"),
        layout_id=_pick(req, "layout_id", "layoutId", "layout_default_single"),
        slot_index=int(_pick(req, "slot_index", "slotIndex", 0)),
        chart_style=str(_pick(req, "chart_style", "chartStyle", "candles")),
        active_mode=str(_pick(req, "active_mode", "activeMode", "chart")),
        chart_sync=_pick(req, "chart_sync", "chartSync"),
        chart_settings=_pick(req, "chart_settings", "chartSettings"),
        now_ms=_pick(req, "now_ms", "nowMs"),
        strict_validation=bool(_pick(req, "strict_validation", "strictValidation", False)),
    )


def handle_streaming_import(
    req: Dict[str, Any],
    *,
    emitter: Optional[_NdjsonEmitter] = None,
    stdin_stream: Any = None,
    leftover_bytes: bytes = b"",
    coordinator_factory: Optional[Callable[[Optional[str]], ImportCoordinator]] = None,
) -> int:
    """
    Execute Phase 2B ImportCoordinator streaming progress and exactly one
    terminal NDJSON event ('success', 'error', or 'cancelled') to stdout.
    """
    out = emitter or _NdjsonEmitter(sys.stdout)
    req_import_id = _pick(req, "import_id", "importId")
    data_root = _pick(req, "data_root", "dataRoot")
    stop_watcher = threading.Event()
    token = CancellationToken()
    watcher_thread: Optional[threading.Thread] = None

    try:
        import_req = build_import_request(req)
        resolved_import_id = str(import_req.import_id)
        watcher_thread = _start_stdin_cancel_watcher(
            stdin_stream if stdin_stream is not None else sys.stdin,
            token,
            resolved_import_id,
            stop_watcher,
            leftover_bytes=leftover_bytes,
        )

        coord = (
            coordinator_factory(data_root)
            if coordinator_factory is not None
            else ImportCoordinator(data_root=data_root)
        )

        # Redirect stray print() calls inside dependencies to stderr so stdout stays valid NDJSON.
        with contextlib.redirect_stdout(sys.stderr):
            handoff = coord.run_import(
                import_req,
                progress_callback=out.emit_progress,
                cancellation_token=token,
            )

        out.emit_terminal_once(
            {
                "type": "success",
                "ok": True,
                "success": True,
                "cancelled": False,
                "import_id": resolved_import_id,
                "handoff": handoff.to_dict(),
            }
        )
        return 0
    except ImportCancelledError as cancel_err:
        print(
            f"[mt5_data_bridge] Import cancelled: {cancel_err.message}",
            file=sys.stderr,
            flush=True,
        )
        out.emit_terminal_once(
            {
                "type": "cancelled",
                "ok": False,
                "success": False,
                "cancelled": True,
                "import_id": cancel_err.import_id or req_import_id,
                "stage": cancel_err.stage,
                "error_code": cancel_err.code,
                "error_message": cancel_err.message,
                "recoverable": True,
            }
        )
        return 0
    except ImportCoordinatorError as coord_err:
        print(
            f"[mt5_data_bridge] ImportCoordinatorError ({coord_err.stage}/{coord_err.code}): {coord_err.message}",
            file=sys.stderr,
            flush=True,
        )
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": coord_err.import_id or req_import_id,
                "stage": coord_err.stage,
                "error_code": coord_err.code,
                "error_message": coord_err.message,
                "recoverable": _is_recoverable_error(coord_err.code),
                "details": coord_err.details,
            }
        )
        return 1
    except Exception as exc:
        import traceback

        traceback.print_exc(file=sys.stderr)
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": req_import_id,
                "stage": "bridge",
                "error_code": "IMPORT_BRIDGE_FAILURE",
                "error_message": str(exc),
                "recoverable": False,
            }
        )
        return 1
    finally:
        stop_watcher.set()
        if watcher_thread is not None and watcher_thread.is_alive():
            watcher_thread.join(timeout=0.05)


def build_refresh_request(req: Dict[str, Any]) -> RefreshRequest:
    return RefreshRequest(
        symbol=_pick(req, "symbol", "symbol", ""),
        timeframe=_pick(req, "timeframe", "timeframe", ""),
        account_id=_pick(req, "account_id", "accountId"),
        terminal_id=_pick(req, "terminal_id", "terminalId"),
        exe_path=_pick(req, "exe_path", "exePath"),
        login=_pick(req, "login", "login"),
        server=_pick(req, "server", "server"),
        refresh_id=_pick(req, "refresh_id", "refreshId") or _pick(req, "import_id", "importId"),
        chunk_size=int(_pick(req, "chunk_size", "chunkSize", DEFAULT_INITIAL_IMPORT_MAX_BARS)),
        max_chunks=int(_pick(req, "max_chunks", "maxChunks", 200)),
        max_incremental_bars=int(_pick(req, "max_incremental_bars", "maxIncrementalBars", 50_000)),
        overlap_bars=int(_pick(req, "overlap_bars", "overlapBars", 5)),
        strict_validation=bool(_pick(req, "strict_validation", "strictValidation", False)),
    )


def handle_streaming_refresh(
    req: Dict[str, Any],
    *,
    emitter: Optional[_NdjsonEmitter] = None,
    stdin_stream: Any = None,
    leftover_bytes: bytes = b"",
    coordinator_factory: Optional[Callable[[Optional[str]], RefreshCoordinator]] = None,
) -> int:
    """
    Execute RefreshCoordinator streaming progress and a single terminal NDJSON event
    ('success', 'error', or 'cancelled') to stdout.
    """
    out = emitter or _NdjsonEmitter(sys.stdout)
    req_refresh_id = _pick(req, "refresh_id", "refreshId") or _pick(req, "import_id", "importId")
    data_root = _pick(req, "data_root", "dataRoot")
    stop_watcher = threading.Event()
    token = CancellationToken()
    watcher_thread: Optional[threading.Thread] = None

    try:
        refresh_req = build_refresh_request(req)
        resolved_refresh_id = str(refresh_req.refresh_id)
        watcher_thread = _start_stdin_cancel_watcher(
            stdin_stream if stdin_stream is not None else sys.stdin,
            token,
            resolved_refresh_id,
            stop_watcher,
            leftover_bytes=leftover_bytes,
        )

        coord = (
            coordinator_factory(data_root)
            if coordinator_factory is not None
            else RefreshCoordinator(data_root=data_root)
        )

        with contextlib.redirect_stdout(sys.stderr):
            res = coord.run_refresh(
                refresh_req,
                progress_callback=out.emit_progress,
                cancellation_token=token,
            )

        out.emit_terminal_once(
            {
                "type": "success",
                "ok": True,
                "success": True,
                "cancelled": False,
                "import_id": resolved_refresh_id,
                "refresh_id": resolved_refresh_id,
                "result": res.to_dict(),
            }
        )
        return 0
    except RefreshCancelledError as cancel_err:
        print(
            f"[mt5_data_bridge] Refresh cancelled: {cancel_err.message}",
            file=sys.stderr,
            flush=True,
        )
        out.emit_terminal_once(
            {
                "type": "cancelled",
                "ok": False,
                "success": False,
                "cancelled": True,
                "import_id": cancel_err.refresh_id or req_refresh_id,
                "refresh_id": cancel_err.refresh_id or req_refresh_id,
                "stage": cancel_err.stage,
                "error_code": cancel_err.code,
                "error_message": cancel_err.message,
                "recoverable": True,
            }
        )
        return 0
    except RefreshCoordinatorError as ref_err:
        print(
            f"[mt5_data_bridge] RefreshCoordinatorError ({ref_err.stage}/{ref_err.code}): {ref_err.message}",
            file=sys.stderr,
            flush=True,
        )
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": ref_err.refresh_id or req_refresh_id,
                "refresh_id": ref_err.refresh_id or req_refresh_id,
                "stage": ref_err.stage,
                "error_code": ref_err.code,
                "error_message": ref_err.message,
                "recoverable": _is_recoverable_error(ref_err.code),
                "details": ref_err.details,
            }
        )
        return 1
    except Exception as exc:
        import traceback

        traceback.print_exc(file=sys.stderr)
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": req_refresh_id,
                "refresh_id": req_refresh_id,
                "stage": "bridge",
                "error_code": "REFRESH_BRIDGE_FAILURE",
                "error_message": str(exc),
                "recoverable": True,
            }
        )
        return 1
    finally:
        stop_watcher.set()
        if watcher_thread is not None and watcher_thread.is_alive():
            watcher_thread.join(timeout=0.05)


def build_timeframe_switch_request(req: Dict[str, Any]) -> TimeframeSwitchRequest:
    raw_login = _pick(req, "login", "login")
    return TimeframeSwitchRequest(
        symbol=_pick(req, "symbol", "symbol", ""),
        timeframe=_pick(req, "timeframe", "timeframe", ""),
        account_id=_pick(req, "account_id", "accountId"),
        terminal_id=_pick(req, "terminal_id", "terminalId"),
        exe_path=_pick(req, "exe_path", "exePath"),
        login=int(raw_login) if raw_login is not None else None,
        server=_pick(req, "server", "server"),
        switch_id=_pick(req, "switch_id", "switchId") or _pick(req, "import_id", "importId"),
        layout_id=str(_pick(req, "layout_id", "layoutId", "layout_default_single")),
        slot_index=int(_pick(req, "slot_index", "slotIndex", 0)),
        chart_style=str(_pick(req, "chart_style", "chartStyle", "candles")),
        active_mode=str(_pick(req, "active_mode", "activeMode", "chart")),
        chart_sync=_pick(req, "chart_sync", "chartSync"),
        chart_settings=_pick(req, "chart_settings", "chartSettings"),
        chunk_size=int(_pick(req, "chunk_size", "chunkSize", DEFAULT_INITIAL_IMPORT_MAX_BARS)),
        max_chunks=int(_pick(req, "max_chunks", "maxChunks", 200)),
        max_bars=min(
            int(_pick(req, "max_bars", "maxBars", DEFAULT_INITIAL_IMPORT_MAX_BARS)),
            DEFAULT_INITIAL_IMPORT_MAX_BARS,
        ),
        strict_validation=bool(_pick(req, "strict_validation", "strictValidation", False)),
    )


def handle_streaming_timeframe_switch(
    req: Dict[str, Any],
    *,
    emitter: Optional[_NdjsonEmitter] = None,
    stdin_stream: Any = None,
    leftover_bytes: bytes = b"",
    coordinator_factory: Optional[Callable[[Optional[str]], TimeframeSwitchCoordinator]] = None,
) -> int:
    """
    Execute streaming Scenario B missing-timeframe import via TimeframeSwitchCoordinator,
    emitting progress events and a single terminal NDJSON event ('success', 'error', or 'cancelled').
    """
    out = emitter or _NdjsonEmitter(sys.stdout)
    req_switch_id = _pick(req, "switch_id", "switchId") or _pick(req, "import_id", "importId")
    data_root = _pick(req, "data_root", "dataRoot")
    stop_watcher = threading.Event()
    token = CancellationToken()
    watcher_thread: Optional[threading.Thread] = None

    try:
        sw_req = build_timeframe_switch_request(req)
        resolved_id = str(sw_req.switch_id)
        watcher_thread = _start_stdin_cancel_watcher(
            stdin_stream if stdin_stream is not None else sys.stdin,
            token,
            resolved_id,
            stop_watcher,
            leftover_bytes=leftover_bytes,
        )

        coord = (
            coordinator_factory(data_root)
            if coordinator_factory is not None
            else TimeframeSwitchCoordinator(data_root=data_root)
        )

        with contextlib.redirect_stdout(sys.stderr):
            handoff = coord.run_timeframe_switch_import(
                sw_req,
                progress_callback=out.emit_progress,
                cancellation_token=token,
            )

        out.emit_terminal_once(
            {
                "type": "success",
                "ok": True,
                "success": True,
                "cancelled": False,
                "import_id": resolved_id,
                "switch_id": resolved_id,
                "handoff": handoff.to_dict(),
            }
        )
        return 0
    except ImportCancelledError as cancel_err:
        out.emit_terminal_once(
            {
                "type": "cancelled",
                "ok": False,
                "success": False,
                "cancelled": True,
                "import_id": cancel_err.import_id or req_switch_id,
                "switch_id": cancel_err.import_id or req_switch_id,
                "stage": cancel_err.stage,
                "error_code": cancel_err.code,
                "error_message": cancel_err.message,
                "recoverable": True,
            }
        )
        return 0
    except TimeframeSwitchError as sw_err:
        if sw_err.code == "TIMEFRAME_SWITCH_CANCELLED":
            out.emit_terminal_once(
                {
                    "type": "cancelled",
                    "ok": False,
                    "success": False,
                    "cancelled": True,
                    "import_id": sw_err.switch_id or req_switch_id,
                    "switch_id": sw_err.switch_id or req_switch_id,
                    "stage": sw_err.stage,
                    "error_code": sw_err.code,
                    "error_message": sw_err.message,
                    "recoverable": True,
                }
            )
            return 0
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": sw_err.switch_id or req_switch_id,
                "switch_id": sw_err.switch_id or req_switch_id,
                "stage": sw_err.stage,
                "error_code": sw_err.code,
                "error_message": sw_err.message,
                "recoverable": _is_recoverable_error(sw_err.code),
                "details": sw_err.details,
            }
        )
        return 1
    except ImportCoordinatorError as coord_err:
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": coord_err.import_id or req_switch_id,
                "switch_id": coord_err.import_id or req_switch_id,
                "stage": coord_err.stage,
                "error_code": coord_err.code,
                "error_message": coord_err.message,
                "recoverable": _is_recoverable_error(coord_err.code),
                "details": coord_err.details,
            }
        )
        return 1
    except Exception as exc:
        import traceback

        traceback.print_exc(file=sys.stderr)
        out.emit_terminal_once(
            {
                "type": "error",
                "ok": False,
                "success": False,
                "cancelled": False,
                "import_id": req_switch_id,
                "switch_id": req_switch_id,
                "stage": "bridge",
                "error_code": "TIMEFRAME_SWITCH_BRIDGE_FAILURE",
                "error_message": str(exc),
                "recoverable": False,
            }
        )
        return 1
    finally:
        stop_watcher.set()
        if watcher_thread is not None and watcher_thread.is_alive():
            watcher_thread.join(timeout=0.05)


def _dispatch(req: Dict[str, Any]) -> Dict[str, Any]:
    cmd = str(req.get("cmd") or "").strip()
    raw_data_root = _pick(req, "data_root", "dataRoot")
    data_root = resolve_data_root(raw_data_root)

    if cmd == "resolve_timeframe":
        res = TimeframeService.resolve(
            req.get("timeframe"),
            req.get("available_sources"),
        )
        return {"ok": bool(res["valid"]), "success": bool(res["valid"]), "resolution": res}

    env_mgr = EnvironmentDatabaseManager(data_root=data_root)
    acct_mgr = AccountDatabaseManager(data_root=data_root)

    if cmd == "initialize_environment":
        res = env_mgr.initialize(verify_full=bool(req.get("verify_full", False)))
        return {"success": True, **res}

    if cmd == "get_environment_summary":
        summary = env_mgr.get_environment_summary()
        return {"ok": True, "success": True, "summary": summary}

    if cmd == "validate_active_consistency":
        consistency = env_mgr.validate_active_consistency()
        return {"ok": True, "success": True, **consistency}

    if cmd == "check_account_readiness":
        readiness = acct_mgr.check_account_readiness(
            server=req.get("server"),
            login=req.get("login"),
            account_id=req.get("account_id"),
            account_folder=req.get("account_folder"),
            timeframe_id=req.get("timeframe_id"),
            full_integrity=bool(req.get("full_integrity", False)),
        )
        return {"ok": True, "success": True, "readiness": readiness}

    if cmd == "reconcile_account":
        account_id = req.get("account_id")
        if not account_id:
            return {
                "ok": False,
                "success": False,
                "error_code": "INVALID_IDENTITY",
                "error_message": "account_id is required for reconcile_account.",
            }
        folder = acct_mgr.resolve_account_folder(
            account_id=account_id,
            account_folder=req.get("account_folder"),
        )
        rec = acct_mgr.reconcile_account(account_id, folder)
        sync = env_mgr.sync_account_from_authoritative(account_id, acct_mgr)
        return {"ok": True, "success": True, "reconcile": rec, "sync": sync}

    if cmd == "reconcile_startup_recovery":
        env_init = env_mgr.initialize(verify_full=False)
        summary = env_mgr.get_environment_summary()
        accounts = summary.get("accounts", [])
        reconciled_accounts = []
        total_interrupted = 0
        for acc in accounts:
            acc_id = acc.get("account_id")
            folder = acc.get("account_folder")
            if not acc_id or not folder:
                continue
            try:
                rec = acct_mgr.reconcile_account(acc_id, folder)
                env_mgr.sync_account_from_authoritative(acc_id, acct_mgr)
                interrupted_ops = len(rec.get("reconciled", []))
                total_interrupted += interrupted_ops
                reconciled_accounts.append({
                    "account_id": acc_id,
                    "reconciled_ops": rec.get("reconciled", []),
                    "clean": rec.get("clean", True),
                })
            except Exception as e:
                reconciled_accounts.append({
                    "account_id": acc_id,
                    "error": str(e),
                })
        return {
            "ok": True,
            "success": True,
            "environment_initialized": bool(env_init.get("success", True)),
            "accounts_count": len(accounts),
            "reconciled_accounts": reconciled_accounts,
            "total_interrupted_recovered": total_interrupted,
        }

    if cmd == "checkpoint_wal_databases":
        return checkpoint_all_wal_databases(data_root=data_root)

    if cmd == "restore_active_chart":
        restorer = WorkspaceRestorationService(data_root=data_root)
        return restorer.restore_active_chart()

    if cmd == "load_timeframe_dataset":
        sw_req = build_timeframe_switch_request(req)
        coord = TimeframeSwitchCoordinator(data_root=data_root)
        return coord.load_local_timeframe_dataset(sw_req)

    if cmd == "query_candle_range":
        acct_mgr = AccountDatabaseManager(data_root=data_root)
        env_mgr = EnvironmentDatabaseManager(data_root=data_root)
        act_acc = env_mgr.get_active_account()
        account_id = str(_pick(req, "account_id", "accountId", "") or "").strip()
        if not account_id and act_acc:
            account_id = str(act_acc.get("account_id") or "").strip()
        if not account_id:
            return {
                "ok": False,
                "success": False,
                "error_code": "MISSING_ACCOUNT_ID",
                "error_message": "query_candle_range requires an account_id or an active account in environment.",
            }
        symbol = str(_pick(req, "symbol", "symbol_name", "") or "").strip()
        if not symbol:
            return {
                "ok": False,
                "success": False,
                "error_code": "MISSING_SYMBOL",
                "error_message": "query_candle_range requires a symbol.",
            }
        timeframe = str(_pick(req, "timeframe", "timeframe_id", "") or "").strip()
        if not timeframe:
            return {
                "ok": False,
                "success": False,
                "error_code": "MISSING_TIMEFRAME",
                "error_message": "query_candle_range requires a timeframe.",
            }
        before_raw = _pick(req, "before_ms", "beforeMs")
        before_ms = int(before_raw) if before_raw is not None else None
        after_raw = _pick(req, "after_ms", "afterMs")
        after_ms = int(after_raw) if after_raw is not None else None
        limit_raw = _pick(req, "limit", "limit", 1000)
        limit = int(limit_raw) if limit_raw is not None else 1000
        account_folder = _pick(req, "account_folder", "accountFolder")

        resolved_tf = TimeframeService.resolve(timeframe)
        if resolved_tf.get("is_custom"):
            from ohlcv_aggregator import (
                aggregate_ohlcv_candles,
                estimate_source_multiplier,
                select_optimal_source_timeframe,
            )

            candidates = list(resolved_tf.get("candidate_sources") or [])
            local_available = []
            resolved_folder = account_folder
            if not resolved_folder:
                try:
                    summary = env_mgr.get_environment_summary()
                    for acc in summary.get("accounts") or []:
                        if str(acc.get("account_id") or "") == account_id:
                            resolved_folder = acc.get("account_folder")
                            break
                except Exception:
                    resolved_folder = None
            if resolved_folder:
                stored_sym = acct_mgr.get_symbol_and_metadata(
                    account_id, symbol, account_folder=resolved_folder, raise_if_not_found=False
                )
                if stored_sym:
                    sym_id = str(stored_sym["symbol_id"])
                    for cand in candidates:
                        try:
                            bounds = acct_mgr.get_ohlcv_series_bounds(
                                account_id, resolved_folder, sym_id, cand
                            )
                            if int(bounds.get("bar_count") or 0) > 0:
                                local_available.append(cand)
                        except Exception:
                            continue
            src_tf, is_local = select_optimal_source_timeframe(resolved_tf, local_available)
            if not is_local or not src_tf:
                return {
                    "ok": True,
                    "success": True,
                    "candles": [],
                    "has_more": False,
                    "source_timeframe": src_tf,
                    "is_custom_timeframe": True,
                }
            src_spec = TimeframeService.resolve(src_tf)
            mult = estimate_source_multiplier(
                resolved_tf, src_spec.get("duration_ms"), str(src_spec.get("unit") or "")
            )
            src_res = acct_mgr.query_candle_range(
                account_id=account_id,
                symbol_name=symbol,
                timeframe_id=src_tf,
                before_ms=before_ms,
                after_ms=after_ms,
                limit=min(50_000, limit * mult),
                account_folder=account_folder,
            )
            if not src_res.get("ok"):
                return src_res
            agg = aggregate_ohlcv_candles(
                src_res.get("candles") or [],
                unit=str(resolved_tf["unit"]),
                value=int(resolved_tf["value"]),
                duration_ms=resolved_tf.get("duration_ms"),
            )
            return {
                **src_res,
                "candles": agg,
                "bar_count": len(agg),
                "source_timeframe": src_tf,
                "is_custom_timeframe": True,
            }

        return acct_mgr.query_candle_range(
            account_id=account_id,
            symbol_name=symbol,
            timeframe_id=timeframe,
            before_ms=before_ms,
            after_ms=after_ms,
            limit=limit,
            account_folder=account_folder,
        )

    if cmd == "fetch_older_candles":
        acct_mgr = AccountDatabaseManager(data_root=data_root)
        env_mgr = EnvironmentDatabaseManager(data_root=data_root)
        account_id = str(_pick(req, "account_id", "accountId", "") or "").strip()
        if not account_id:
            try:
                summary = env_mgr.get_environment_summary()
                state = summary.get("state") if isinstance(summary, dict) else None
                if isinstance(state, dict):
                    account_id = str(state.get("active_account_id") or "").strip()
            except DatabaseError:
                account_id = ""
        if not account_id:
            return {
                "ok": False,
                "success": False,
                "transient": True,
                "error_code": "MISSING_ACCOUNT_ID",
                "error_message": "fetch_older_candles requires an account_id or an active account.",
            }
        symbol = str(_pick(req, "symbol", "symbol_name", "") or "").strip()
        timeframe = str(_pick(req, "timeframe", "timeframe_id", "") or "").strip()
        before_raw = _pick(req, "before_ms", "beforeMs")
        before_ms = int(before_raw) if before_raw is not None else 0
        limit_raw = _pick(req, "limit", "limit", 3000)
        limit = max(1, min(10000, int(limit_raw) if limit_raw is not None else 3000))
        if not symbol or not timeframe or before_ms <= 0:
            return {
                "ok": False,
                "success": False,
                "transient": False,
                "error_code": "INVALID_PARAMETERS",
                "error_message": "fetch_older_candles requires symbol, timeframe, and before_ms > 0.",
            }

        # 1. Check local SQLite first
        sql_res = acct_mgr.query_candle_range(
            account_id=account_id,
            symbol_name=symbol,
            timeframe_id=timeframe,
            before_ms=before_ms,
            limit=limit,
        )
        if sql_res.get("ok") and isinstance(sql_res.get("candles"), list) and len(sql_res["candles"]) > 0:
            return {
                "ok": True,
                "success": True,
                "source": "sqlite",
                "candles": sql_res["candles"],
                "has_more": bool(sql_res.get("has_more", True)),
                "exhausted": False,
            }

        # 2. Fallback to MT5 copy_rates_from and persist into SQLite
        try:
            from data_manager import DataManager
            from mt5_data_handler import AccountIdentity, MT5DataHandler

            ctx = resolve_account_terminal_context(env_mgr, account_id=account_id)
            expected_identity = AccountIdentity(
                login=int(ctx["login"]),
                server=str(ctx["server"]),
                exe_path=ctx.get("exe_path"),
            )
            handler = MT5DataHandler(
                expected_identity,
                exe_path=ctx.get("exe_path"),
            )
            try:
                handler.connect()
                mt5_res = handler.retrieve_older_candles(
                    symbol=symbol,
                    timeframe=timeframe,
                    before_ms=before_ms,
                    count=limit,
                )
            finally:
                try:
                    handler.disconnect()
                except Exception:
                    pass

            dm = DataManager()
            norm = dm.normalize_candles(mt5_res.candles, timeframe, strict=False)
            norm_dicts = [
                {
                    "open_time_ms": c.open_time_ms,
                    "open": c.open,
                    "high": c.high,
                    "low": c.low,
                    "close": c.close,
                    "tick_volume": c.tick_volume,
                    "real_volume": c.real_volume,
                    "spread": c.spread,
                }
                for c in norm.candles
                if c.open_time_ms < before_ms
            ]
            exhausted = bool(mt5_res.is_complete_history or len(norm_dicts) == 0)
            if norm_dicts:
                acct_mgr.upsert_historical_candles(
                    account_id=account_id,
                    symbol_name=symbol,
                    timeframe_id=timeframe,
                    candles=norm_dicts,
                    is_complete_history=exhausted,
                )
            return {
                "ok": True,
                "success": True,
                "source": "mt5",
                "candles": norm_dicts,
                "has_more": not exhausted,
                "exhausted": exhausted,
            }
        except Exception as exc:
            return {
                "ok": False,
                "success": False,
                "transient": True,
                "error_code": getattr(exc, "code", "MT5_OLDER_FETCH_FAILED"),
                "error_message": str(exc),
            }

    if cmd == "probe_active_mt5_account":
        env_mgr = EnvironmentDatabaseManager(data_root=data_root)
        env_mgr.verify_ready()
        summary = env_mgr.get_environment_summary()
        state = summary.get("state") or {}
        active_account_id = state.get("active_account_id")
        active_terminal_id = state.get("active_terminal_id")
        accounts = summary.get("accounts") or []
        terminals = summary.get("terminals") or []
        active_acc = next((a for a in accounts if a.get("account_id") == active_account_id), None)
        active_term = next((t for t in terminals if t.get("terminal_id") == active_terminal_id), None)
        exe_path = str(_pick(req, "exe_path", "exePath", "") or (active_term or {}).get("exe_path") or "").strip()
        if not exe_path and terminals:
            exe_path = str(terminals[0].get("exe_path") or "").strip()
        if not exe_path:
            return {
                "ok": False,
                "success": False,
                "error_code": "MISSING_TERMINAL_PATH",
                "error_message": "No MT5 terminal executable is configured.",
            }
        try:
            import MetaTrader5 as mt5
            from mt5_window_utils import initialize_mt5_minimized

            if not initialize_mt5_minimized(mt5, path=exe_path, timeout=8000):
                return {
                    "ok": False,
                    "success": False,
                    "error_code": "MT5_INITIALIZE_FAILED",
                    "error_message": "Could not connect to MT5 terminal.",
                }
            try:
                info = mt5.account_info()
                if info is None:
                    return {
                        "ok": False,
                        "success": False,
                        "error_code": "MT5_NO_ACCOUNT",
                        "error_message": "MT5 terminal is not logged into an account.",
                    }
                det_login = int(getattr(info, "login", 0) or 0)
                det_server = str(getattr(info, "server", "") or "").strip()
                det_company = str(getattr(info, "company", "") or "").strip()
                matches = bool(
                    active_acc
                    and int(active_acc.get("login") or 0) == det_login
                    and str(active_acc.get("server") or "").strip().lower() == det_server.lower()
                )
                return {
                    "ok": True,
                    "success": True,
                    "login": det_login,
                    "server": det_server,
                    "broker_name": det_company,
                    "matches_active": matches,
                    "active_account_id": active_account_id,
                    "active_login": active_acc.get("login") if active_acc else None,
                    "active_server": active_acc.get("server") if active_acc else None,
                }
            finally:
                try:
                    mt5.shutdown()
                except Exception:
                    pass
        except Exception as exc:
            return {
                "ok": False,
                "success": False,
                "error_code": "PROBE_FAILED",
                "error_message": str(exc),
            }

    if cmd == "switch_active_account":
        env_mgr = EnvironmentDatabaseManager(data_root=data_root)
        acct_mgr = AccountDatabaseManager(data_root=data_root)
        env_mgr.verify_ready()
        summary = env_mgr.get_environment_summary()
        state = summary.get("state") or {}
        accounts = summary.get("accounts") or []
        terminals = summary.get("terminals") or []
        charts = summary.get("charts") or []
        links = summary.get("account_terminals") or []

        target_account_id = str(_pick(req, "account_id", "accountId", "") or "").strip()
        auto_detect_mt5 = bool(_pick(req, "auto_detect_mt5", "autoDetectMt5", False))

        if auto_detect_mt5 and not target_account_id:
            active_terminal_id = state.get("active_terminal_id")
            active_term = next((t for t in terminals if t.get("terminal_id") == active_terminal_id), None)
            exe_path = str(_pick(req, "exe_path", "exePath", "") or (active_term or {}).get("exe_path") or "").strip()
            if not exe_path and terminals:
                exe_path = str(terminals[0].get("exe_path") or "").strip()
            if not exe_path:
                return {
                    "ok": False,
                    "success": False,
                    "error_code": "MISSING_TERMINAL_PATH",
                    "error_message": "No MT5 terminal executable is configured.",
                }
            import MetaTrader5 as mt5
            from mt5_window_utils import initialize_mt5_minimized

            if not initialize_mt5_minimized(mt5, path=exe_path, timeout=8000):
                return {
                    "ok": False,
                    "success": False,
                    "error_code": "MT5_INITIALIZE_FAILED",
                    "error_message": "Could not connect to MT5 terminal to detect account.",
                }
            try:
                info = mt5.account_info()
                if info is None:
                    return {
                        "ok": False,
                        "success": False,
                        "error_code": "MT5_NO_ACCOUNT",
                        "error_message": "MT5 terminal is not logged into an account.",
                    }
                det_login = int(getattr(info, "login", 0) or 0)
                det_server = str(getattr(info, "server", "") or "").strip()
                det_company = str(getattr(info, "company", "") or "").strip()
                det_name = str(getattr(info, "name", "") or "").strip()
                det_currency = str(getattr(info, "currency", "") or "").strip()
                det_leverage = int(getattr(info, "leverage", 0) or 0) or None
                term_id = (active_term or {}).get("terminal_id") or (terminals[0].get("terminal_id") if terminals else None)
                reg = env_mgr.register_account(
                    det_server,
                    det_login,
                    company=det_company or None,
                    account_name=det_name or None,
                    currency=det_currency or None,
                    leverage=det_leverage,
                    terminal_id=term_id,
                )
                target_account_id = str(reg["account_id"])
                summary = env_mgr.get_environment_summary()
                accounts = summary.get("accounts") or []
                charts = summary.get("charts") or []
                links = summary.get("account_terminals") or []
            finally:
                try:
                    mt5.shutdown()
                except Exception:
                    pass

        target_acc = env_mgr.get_account(target_account_id)
        if not target_acc:
            return {
                "ok": False,
                "success": False,
                "error_code": "ACCOUNT_NOT_FOUND",
                "error_message": f"Account '{target_account_id}' was not found.",
            }

        linked_terms = target_acc.get("terminals") or []
        term_id = (
            (linked_terms[0].get("terminal_id") if linked_terms else None)
            or target_acc.get("last_terminal_id")
            or state.get("active_terminal_id")
        )
        if term_id and not linked_terms:
            env_mgr.link_account_terminal(target_account_id, term_id)

        acct_charts = []
        try:
            conn = env_mgr._open_verified(readonly=True)
            try:
                rows = conn.execute(
                    "SELECT chart_id FROM chart_configs WHERE account_id = ? ORDER BY updated_at DESC",
                    (target_account_id,),
                ).fetchall()
                acct_charts = [dict(r) for r in rows]
            finally:
                conn.close()
        except Exception:
            acct_charts = []
        next_chart_id = acct_charts[0].get("chart_id") if acct_charts else None

        env_mgr.set_active_state(
            active_account_id=target_account_id,
            active_terminal_id=term_id,
            active_layout_id=state.get("active_layout_id"),
            active_chart_id=next_chart_id,
            active_tool=state.get("active_tool"),
            active_mode=state.get("active_mode") or "chart",
        )

        # Ensure account folder & databases exist
        acct_mgr.initialize_account_databases(
            server=str(target_acc.get("server") or ""),
            login=target_acc.get("login") or 0,
            company=target_acc.get("company"),
            account_name=target_acc.get("account_name"),
            currency=target_acc.get("currency"),
            terminal_id=term_id,
        )
        term_obj = next((t for t in terminals if t.get("terminal_id") == term_id), None)
        return {
            "ok": True,
            "success": True,
            "account": {
                "account_id": target_account_id,
                "login": target_acc.get("login"),
                "server": target_acc.get("server"),
                "broker_name": target_acc.get("company") or target_acc.get("broker_name"),
                "account_folder": target_acc.get("account_folder"),
                "terminal_id": term_id,
                "exe_path": (term_obj or {}).get("exe_path"),
            },
            "has_imported_data": len(acct_charts) > 0,
        }

    if cmd == "upsert_live_closed_candle":
        acct_mgr = AccountDatabaseManager(data_root=data_root)
        env_mgr = EnvironmentDatabaseManager(data_root=data_root)
        account_id = str(_pick(req, "account_id", "accountId", "") or "").strip()
        if not account_id:
            try:
                summary = env_mgr.get_environment_summary()
                state = summary.get("state") if isinstance(summary, dict) else None
                if isinstance(state, dict):
                    account_id = str(state.get("active_account_id") or "").strip()
            except DatabaseError:
                account_id = ""
        if not account_id:
            return {
                "ok": False,
                "success": False,
                "error_code": "MISSING_ACCOUNT_ID",
                "error_message": "upsert_live_closed_candle requires an account_id or an active account.",
            }
        symbol = str(_pick(req, "symbol", "symbol_name", "") or "").strip()
        timeframe = str(_pick(req, "timeframe", "timeframe_id", "") or "").strip()
        candle = _pick(req, "candle", "candle")
        if not symbol or not timeframe or not isinstance(candle, dict):
            return {
                "ok": False,
                "success": False,
                "error_code": "INVALID_LIVE_CANDLE_REQUEST",
                "error_message": "upsert_live_closed_candle requires symbol, timeframe, and candle.",
            }
        account_folder = _pick(req, "account_folder", "accountFolder")
        return acct_mgr.upsert_live_closed_candle(
            account_id=account_id,
            symbol_name=symbol,
            timeframe_id=timeframe,
            candle=candle,
            account_folder=account_folder,
        )

    if cmd == "sync_symbol_catalog":
        catalog_svc = SymbolCatalogService(data_root=data_root)
        return catalog_svc.sync_symbol_catalog(
            account_id=_pick(req, "account_id", "accountId"),
            terminal_id=_pick(req, "terminal_id", "terminalId"),
            exe_path=_pick(req, "exe_path", "exePath"),
            login=_pick(req, "login", "login"),
            server=_pick(req, "server", "server"),
            force_refresh=bool(_pick(req, "force_refresh", "forceRefresh", False)),
        )

    if cmd == "search_symbol_catalog":
        catalog_svc = SymbolCatalogService(data_root=data_root)
        return catalog_svc.search_symbol_catalog(
            account_id=_pick(req, "account_id", "accountId"),
            query=_pick(req, "query", "query"),
            category=_pick(req, "category", "category"),
        )

    dm_svc = DataManagementService(data_root=data_root)

    if cmd == "inspect_data_management":
        return dm_svc.inspect_data_management()

    if cmd == "inspect_database_tables":
        return dm_svc.inspect_database_tables(
            db_kind=str(_pick(req, "db_kind", "dbKind") or ""),
            account_id=_pick(req, "account_id", "accountId"),
            timeframe_id=_pick(req, "timeframe_id", "timeframeId"),
        )

    if cmd == "query_table_records":
        return dm_svc.query_table_records(
            db_kind=str(_pick(req, "db_kind", "dbKind") or ""),
            table_name=str(_pick(req, "table_name", "tableName") or ""),
            account_id=_pick(req, "account_id", "accountId"),
            timeframe_id=_pick(req, "timeframe_id", "timeframeId"),
            page=int(_pick(req, "page", "page", 1)),
            page_size=int(_pick(req, "page_size", "pageSize", 50)),
            search=_pick(req, "search", "search"),
            sort_column=_pick(req, "sort_column", "sortColumn"),
            sort_dir=str(_pick(req, "sort_dir", "sortDir", "asc")),
            filter_symbol_id=_pick(req, "filter_symbol_id", "filterSymbolId"),
            filter_timestamp_from_ms=_pick(req, "filter_timestamp_from_ms", "filterTimestampFromMs"),
            filter_timestamp_to_ms=_pick(req, "filter_timestamp_to_ms", "filterTimestampToMs"),
        )

    if cmd == "delete_timeframe_dataset":
        return dm_svc.delete_timeframe_dataset(
            str(req.get("account_id") or ""),
            str(req.get("timeframe_id") or ""),
        )

    if cmd == "delete_symbol_dataset":
        preserve_meta = bool(_pick(req, "preserve_metadata", "preserveMetadata", False))
        raw_account_id = str(_pick(req, "account_id", "accountId") or "").strip()
        raw_symbol_name = str(_pick(req, "symbol_name", "symbolName") or "").strip()
        if not raw_account_id and preserve_meta:
            try:
                ctx = resolve_account_terminal_context(
                    EnvironmentDatabaseManager(data_root=data_root),
                    require_terminal=False,
                )
                raw_account_id = str(ctx["account_id"])
            except TimeframeSwitchError:
                return {
                    "ok": True,
                    "success": True,
                    "account_id": None,
                    "symbol_name": raw_symbol_name,
                    "deleted_candles": 0,
                    "removed_partitions": [],
                    "updated_partitions": [],
                    "metadata_preserved": True,
                }
        try:
            return dm_svc.delete_symbol_dataset(
                raw_account_id,
                raw_symbol_name,
                preserve_metadata=preserve_meta,
            )
        except DatabaseError as exc:
            if preserve_meta and exc.code == "SYMBOL_NOT_FOUND":
                return {
                    "ok": True,
                    "success": True,
                    "account_id": raw_account_id,
                    "symbol_name": raw_symbol_name,
                    "deleted_candles": 0,
                    "removed_partitions": [],
                    "updated_partitions": [],
                    "metadata_preserved": True,
                }
            raise

    if cmd == "delete_account":
        return dm_svc.delete_account(str(req.get("account_id") or ""))

    if cmd == "delete_terminal":
        return dm_svc.delete_terminal(str(req.get("terminal_id") or ""))

    if cmd == "factory_reset":
        if str(req.get("confirm") or "").strip().upper() != "RESET":
            return {
                "ok": False,
                "success": False,
                "error_code": "CONFIRMATION_REQUIRED",
                "error_message": "Factory reset requires explicit confirm='RESET'.",
            }
        return dm_svc.factory_reset()

    return {
        "ok": False,
        "success": False,
        "error_code": "UNKNOWN_COMMAND",
        "error_message": f"Unknown mt5_data_bridge command: '{cmd}'",
    }


def _run_persistent_db_loop() -> None:
    """Serve non-streaming DB/timeframe commands over NDJSON stdin/stdout without process respawn."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("Request must be a JSON object.")
            req_id = req.get("_req_id")
            cmd = str(req.get("cmd") or "").strip()
            if cmd == "__shutdown__":
                print(json.dumps({"_req_id": req_id, "result": {"ok": True}}), flush=True)
                break
            result = _dispatch(req)
        except TimeframeSwitchError as sw_err:
            result = {
                "ok": False,
                "success": False,
                "stage": sw_err.stage,
                "error_code": sw_err.code,
                "error_message": sw_err.message,
                "recoverable": _is_recoverable_error(sw_err.code),
                "details": sw_err.details,
            }
        except DatabaseError as db_err:
            result = {
                "ok": False,
                "success": False,
                "error_code": getattr(db_err, "code", "DATABASE_ERROR"),
                "error_message": getattr(db_err, "message", str(db_err)),
                "recoverable": _is_recoverable_error(getattr(db_err, "code", "")),
            }
        except Exception as exc:
            result = {
                "ok": False,
                "success": False,
                "error_code": getattr(exc, "code", "PERSISTENT_BRIDGE_ERROR"),
                "error_message": getattr(exc, "message", str(exc)),
            }
        print(json.dumps({"_req_id": req_id, "result": result}), flush=True)


def main() -> None:
    if "--persistent-db" in sys.argv[1:]:
        _run_persistent_db_loop()
        return
    stream_import_mode = "--stream-import" in sys.argv[1:]
    stream_refresh_mode = "--stream-refresh" in sys.argv[1:]
    stream_switch_mode = "--stream-switch-timeframe" in sys.argv[1:]
    try:
        req, leftover_bytes = _read_request_payload_with_leftover()
        cmd = str(req.get("cmd") or "").strip()
        if cmd == "switch_timeframe_import" or stream_switch_mode:
            if cmd != "switch_timeframe_import":
                emitter = _NdjsonEmitter(sys.stdout)
                emitter.emit_terminal_once(
                    {
                        "type": "error",
                        "ok": False,
                        "success": False,
                        "cancelled": False,
                        "switch_id": _pick(req, "switch_id", "switchId"),
                        "stage": "validating_request",
                        "error_code": "UNKNOWN_COMMAND",
                        "error_message": f"Expected cmd='switch_timeframe_import', got '{cmd}'.",
                        "recoverable": False,
                    }
                )
                sys.exit(1)
            exit_code = handle_streaming_timeframe_switch(req, leftover_bytes=leftover_bytes)
            if exit_code != 0:
                sys.exit(exit_code)
            return

        if cmd == "import_chart_data" or stream_import_mode:
            if cmd != "import_chart_data":
                emitter = _NdjsonEmitter(sys.stdout)
                emitter.emit_terminal_once(
                    {
                        "type": "error",
                        "ok": False,
                        "success": False,
                        "cancelled": False,
                        "import_id": _pick(req, "import_id", "importId"),
                        "stage": "validating_request",
                        "error_code": "UNKNOWN_COMMAND",
                        "error_message": f"Expected cmd='import_chart_data', got '{cmd}'.",
                        "recoverable": False,
                    }
                )
                sys.exit(1)
            exit_code = handle_streaming_import(req, leftover_bytes=leftover_bytes)
            if exit_code != 0:
                sys.exit(exit_code)
            return

        if cmd == "refresh_chart_data" or stream_refresh_mode:
            if cmd != "refresh_chart_data":
                emitter = _NdjsonEmitter(sys.stdout)
                emitter.emit_terminal_once(
                    {
                        "type": "error",
                        "ok": False,
                        "success": False,
                        "cancelled": False,
                        "refresh_id": _pick(req, "refresh_id", "refreshId"),
                        "stage": "validating_request",
                        "error_code": "UNKNOWN_COMMAND",
                        "error_message": f"Expected cmd='refresh_chart_data', got '{cmd}'.",
                        "recoverable": False,
                    }
                )
                sys.exit(1)
            exit_code = handle_streaming_refresh(req, leftover_bytes=leftover_bytes)
            if exit_code != 0:
                sys.exit(exit_code)
            return

        result = _dispatch(req)
        print(json.dumps(result), flush=True)
    except (json.JSONDecodeError, ValueError) as parse_err:
        print(f"[mt5_data_bridge] Malformed request: {parse_err}", file=sys.stderr, flush=True)
        print(
            json.dumps(
                {
                    "type": "error",
                    "ok": False,
                    "success": False,
                    "cancelled": False,
                    "stage": "validating_request",
                    "error_code": "INVALID_JSON_REQUEST",
                    "error_message": f"Malformed JSON request: {parse_err}",
                    "recoverable": False,
                }
            ),
            flush=True,
        )
    except TimeframeSwitchError as sw_err:
        print(
            json.dumps(
                {
                    "ok": False,
                    "success": False,
                    "stage": sw_err.stage,
                    "error_code": sw_err.code,
                    "error_message": sw_err.message,
                    "recoverable": _is_recoverable_error(sw_err.code),
                    "details": sw_err.details,
                }
            ),
            flush=True,
        )
    except DatabaseError as db_err:
        print(
            json.dumps(
                {
                    "ok": False,
                    "success": False,
                    "error_code": db_err.code,
                    "error_message": db_err.message,
                    "details": db_err.details,
                }
            ),
            flush=True,
        )
    except InvalidTimeframeError as tf_err:
        print(
            json.dumps(
                {
                    "ok": False,
                    "success": False,
                    "error_code": tf_err.code,
                    "error_message": tf_err.message,
                }
            ),
            flush=True,
        )
    except Exception as exc:
        import traceback

        traceback.print_exc(file=sys.stderr)
        print(
            json.dumps(
                {
                    "type": "error",
                    "ok": False,
                    "success": False,
                    "cancelled": False,
                    "stage": "bridge",
                    "error_code": "DATA_BRIDGE_FAILURE",
                    "error_message": str(exc),
                    "recoverable": False,
                }
            ),
            flush=True,
        )


if __name__ == "__main__":
    main()
