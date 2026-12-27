from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from import_coordinator import (
    CancellationToken,
    ChartDatasetHandoff,
    ImportCancelledError,
    ImportProgressEvent,
    ImportRequest,
)
import mt5_data_bridge


class _PipeLikeStdin:
    """Thread-safe blocking line queue simulating an open Electron -> Python stdin pipe."""

    def __init__(self, initial_lines: list[str]) -> None:
        self._cond = threading.Condition()
        self._lines: list[str] = list(initial_lines)
        self._closed = False

    def isatty(self) -> bool:
        return False

    def push_line(self, line: str) -> None:
        with self._cond:
            self._lines.append(line)
            self._cond.notify_all()

    def close_pipe(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

    def readline(self) -> str:
        with self._cond:
            while not self._lines and not self._closed:
                self._cond.wait(timeout=0.5)
            if self._lines:
                return self._lines.pop(0)
            return ""


class TestMt5DataBridgeStreaming(unittest.TestCase):
    def test_emitter_serializes_flushes_and_prevents_duplicate_terminal_messages(self) -> None:
        buf = io.StringIO()
        emitter = mt5_data_bridge._NdjsonEmitter(buf)

        emitter.emit_progress(
            ImportProgressEvent(
                import_id="imp_test_1",
                stage="checking_account",
                percentage=10,
                message="Checking...",
                account_id="acct_1",
                symbol="EURUSD",
                timeframe="1h",
            )
        )
        first_terminal = emitter.emit_terminal_once(
            {"type": "success", "ok": True, "success": True, "import_id": "imp_test_1"}
        )
        second_terminal = emitter.emit_terminal_once(
            {"type": "error", "ok": False, "success": False, "import_id": "imp_test_1"}
        )
        # Progress after terminal must also be ignored
        emitter.emit_progress(
            ImportProgressEvent(
                import_id="imp_test_1",
                stage="saving_data",
                percentage=80,
                message="Late",
            )
        )

        self.assertTrue(first_terminal)
        self.assertFalse(second_terminal)
        lines = [json.loads(line) for line in buf.getvalue().strip().splitlines()]
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0]["type"], "progress")
        self.assertEqual(lines[1]["type"], "success")

    def test_handle_streaming_import_emits_progress_redirects_noise_and_emits_single_success(self) -> None:
        out_buf = io.StringIO()
        err_buf = io.StringIO()
        emitter = mt5_data_bridge._NdjsonEmitter(out_buf)

        class FakeCoordinator:
            def run_import(
                self,
                request: ImportRequest,
                *,
                progress_callback=None,
                cancellation_token=None,
            ) -> ChartDatasetHandoff:
                # Diagnostic print must be redirected away from stdout NDJSON stream
                print("NOISY DEBUG PRINT INSIDE COORDINATOR")
                if progress_callback:
                    progress_callback(
                        ImportProgressEvent(
                            import_id=str(request.import_id),
                            stage="checking_account",
                            percentage=15,
                            message="Account verified.",
                            account_id="acct_1",
                            symbol=request.symbol,
                            timeframe=request.timeframe,
                        )
                    )
                    progress_callback(
                        ImportProgressEvent(
                            import_id=str(request.import_id),
                            stage="verifying_data",
                            percentage=100,
                            message="Done.",
                            account_id="acct_1",
                            symbol=request.symbol,
                            timeframe=request.timeframe,
                        )
                    )
                return ChartDatasetHandoff(
                    status="ready",
                    import_id=str(request.import_id),
                    account_id="acct_1",
                    source_id="src_1",
                    terminal_id="term_1",
                    login=123456,
                    server="Demo",
                    symbol_id="sym_1",
                    symbol=request.symbol,
                    symbol_metadata=None,
                    timeframe=request.timeframe,
                    candles=(),
                    bar_count=0,
                    range_start_ms=None,
                    range_end_ms=None,
                    coverage_segments=(),
                    is_complete_history=True,
                    safety_ceiling_reached=False,
                    is_empty=True,
                    gap_report=None,
                    warnings=(),
                    chart_config={"chart_id": "cht_1"},
                    environment_state={"active_chart_id": "cht_1"},
                )

        stdin_pipe = _PipeLikeStdin([])
        stdin_pipe.close_pipe()
        old_stderr = sys.stderr
        sys.stderr = err_buf
        try:
            exit_code = mt5_data_bridge.handle_streaming_import(
                {
                    "cmd": "import_chart_data",
                    "importId": "imp_stream_ok",
                    "exePath": "C:\\MT5\\terminal64.exe",
                    "login": 123456,
                    "server": "Demo",
                    "symbol": "EURUSD.raw",
                    "timeframe": "1h",
                },
                emitter=emitter,
                stdin_stream=stdin_pipe,
                coordinator_factory=lambda _dr: FakeCoordinator(),  # type: ignore[return-value]
            )
        finally:
            sys.stderr = old_stderr

        self.assertEqual(exit_code, 0)
        self.assertIn("NOISY DEBUG PRINT INSIDE COORDINATOR", err_buf.getvalue())
        lines = [json.loads(l) for l in out_buf.getvalue().strip().splitlines()]
        self.assertEqual([l["type"] for l in lines], ["progress", "progress", "success"])
        self.assertEqual(lines[-1]["handoff"]["symbol"], "EURUSD.raw")

    def test_real_os_pipe_stdin_watcher_does_not_block_and_supports_cancel(self) -> None:
        bridge_dir = str(Path(__file__).resolve().parents[1])
        # Child runs handle_streaming_import against REAL OS stdin=subprocess.PIPE
        # kept open by parent (replicating Electron's spawn pipe + Windows PeekNamedPipe).
        harness = f"""
import json, sys, time
sys.path.insert(0, {json.dumps(bridge_dir)})
import mt5_data_bridge
from import_coordinator import ChartDatasetHandoff, ImportCancelledError, ImportProgressEvent

class PipeCoordinator:
    def run_import(self, request, *, progress_callback=None, cancellation_token=None):
        if progress_callback:
            progress_callback(ImportProgressEvent(
                import_id=str(request.import_id),
                stage="connecting_terminal",
                percentage=5,
                message="Checking account information...",
                elapsed_ms=11,
            ))
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            if cancellation_token and cancellation_token.is_cancelled():
                raise ImportCancelledError(
                    "IMPORT_CANCELLED",
                    "Cancelled over real OS pipe",
                    stage="connecting_terminal",
                    import_id=request.import_id,
                )
            time.sleep(0.01)
        return ChartDatasetHandoff(
            import_id=str(request.import_id),
            account_id="acc_1",
            source_id="src_1",
            symbol_id="sym_1",
            symbol=request.symbol,
            timeframe="1h",
            mt5_timeframe_name="TIMEFRAME_H1",
            timeframe_duration_ms=3600000,
            bar_count=0,
            range_start_ms=None,
            range_end_ms=None,
            is_complete_history=True,
            safety_ceiling_reached=False,
            is_empty=True,
            gap_report=None,
            warnings=(),
            chart_config={{}},
            environment_state={{}},
        )

req, leftover = mt5_data_bridge._read_request_payload_with_leftover(sys.stdin)
code = mt5_data_bridge.handle_streaming_import(
    req,
    emitter=mt5_data_bridge._NdjsonEmitter(sys.__stdout__),
    stdin_stream=sys.stdin,
    leftover_bytes=leftover,
    coordinator_factory=lambda _dr: PipeCoordinator(),
)
sys.exit(code)
"""
        proc = subprocess.Popen(
            [sys.executable, "-c", harness],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=False,
        )
        try:
            assert proc.stdin is not None and proc.stdout is not None
            req_line = json.dumps(
                {
                    "cmd": "import_chart_data",
                    "importId": "imp_real_pipe",
                    "exePath": "C:\\MT5\\terminal64.exe",
                    "login": 123456,
                    "server": "Demo",
                    "symbol": "EURUSD",
                    "timeframe": "1h",
                }
            ).encode("utf-8") + b"\n"
            proc.stdin.write(req_line)
            proc.stdin.flush()

            # First NDJSON progress line MUST arrive immediately while stdin stays open
            first_line = proc.stdout.readline().decode("utf-8").strip()
            if not first_line:
                err_txt = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
                self.fail(f"Expected progress line while stdin pipe remained open; rc={proc.poll()} stderr={err_txt}")
            first_event = json.loads(first_line)
            self.assertEqual(first_event["type"], "progress")
            self.assertEqual(first_event["elapsed_ms"], 11)

            # Now send cooperative cancellation over the still-open pipe
            cancel_line = json.dumps({"cmd": "cancel_import", "import_id": "imp_real_pipe"}).encode("utf-8") + b"\n"
            proc.stdin.write(cancel_line)
            proc.stdin.flush()

            rest_out, err_out = proc.communicate(timeout=5)
            self.assertEqual(proc.returncode, 0, msg=err_out.decode("utf-8", errors="replace"))
            remaining_lines = [
                json.loads(line)
                for line in rest_out.decode("utf-8").splitlines()
                if line.strip()
            ]
            self.assertGreaterEqual(len(remaining_lines), 1)
            self.assertEqual(remaining_lines[-1]["type"], "cancelled")
            self.assertEqual(remaining_lines[-1]["import_id"], "imp_real_pipe")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=2)

    def test_cooperative_stdin_cancellation_stops_coordinator_and_emits_cancelled(self) -> None:
        out_buf = io.StringIO()
        emitter = mt5_data_bridge._NdjsonEmitter(out_buf)
        stdin_pipe = _PipeLikeStdin([])
        started_ev = threading.Event()

        class CancellableCoordinator:
            def run_import(
                self,
                request: ImportRequest,
                *,
                progress_callback=None,
                cancellation_token: CancellationToken,
            ) -> ChartDatasetHandoff:
                if progress_callback:
                    progress_callback(
                        ImportProgressEvent(
                            import_id=str(request.import_id),
                            stage="requesting_history",
                            percentage=50,
                            message="Fetching...",
                        )
                    )
                started_ev.set()
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline:
                    if cancellation_token.is_cancelled():
                        raise ImportCancelledError(
                            "IMPORT_CANCELLED",
                            "Cancelled by test",
                            stage="requesting_history",
                            import_id=request.import_id,
                        )
                    time.sleep(0.01)
                raise AssertionError("Cancellation signal was not observed!")

        def send_cancel():
            self.assertTrue(started_ev.wait(timeout=2.0))
            stdin_pipe.push_line(json.dumps({"cmd": "cancel_import", "import_id": "imp_cancel_me"}) + "\n")

        canceller = threading.Thread(target=send_cancel)
        canceller.start()
        try:
            exit_code = mt5_data_bridge.handle_streaming_import(
                {
                    "cmd": "import_chart_data",
                    "importId": "imp_cancel_me",
                    "exePath": "C:\\MT5\\terminal64.exe",
                    "login": 123456,
                    "server": "Demo",
                    "symbol": "EURUSD",
                    "timeframe": "1h",
                },
                emitter=emitter,
                stdin_stream=stdin_pipe,
                coordinator_factory=lambda _dr: CancellableCoordinator(),  # type: ignore[return-value]
            )
        finally:
            stdin_pipe.close_pipe()
            canceller.join(timeout=2.0)

        self.assertEqual(exit_code, 0)
        lines = [json.loads(l) for l in out_buf.getvalue().strip().splitlines()]
        self.assertEqual(lines[-1]["type"], "cancelled")
        self.assertTrue(lines[-1]["cancelled"])
        self.assertEqual(lines[-1]["import_id"], "imp_cancel_me")

    def test_malformed_request_and_subprocess_cli_error_emission(self) -> None:
        bridge_script = str(Path(__file__).resolve().parents[1] / "mt5_data_bridge.py")

        # 1. Malformed JSON via subprocess stdin with --stream-import
        proc_bad_json = subprocess.run(
            [sys.executable, bridge_script, "--stream-import"],
            input="{not-valid-json\n",
            capture_output=True,
            text=True,
            timeout=10,
        )
        lines1 = [json.loads(l) for l in proc_bad_json.stdout.strip().splitlines() if l.strip()]
        self.assertEqual(len(lines1), 1)
        self.assertEqual(lines1[0]["type"], "error")
        self.assertEqual(lines1[0]["error_code"], "INVALID_JSON_REQUEST")
        self.assertFalse(lines1[0]["recoverable"])

        # 2. Invalid ImportRequest fields (bad timeframe) via subprocess stdin
        proc_bad_req = subprocess.run(
            [sys.executable, bridge_script, "--stream-import"],
            input=json.dumps(
                {
                    "cmd": "import_chart_data",
                    "importId": "imp_bad_tf",
                    "exePath": "C:\\MT5\\terminal64.exe",
                    "login": 12345,
                    "server": "Demo",
                    "symbol": "EURUSD",
                    "timeframe": "45m",
                }
            )
            + "\n",
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertNotEqual(proc_bad_req.returncode, 0)
        lines2 = [json.loads(l) for l in proc_bad_req.stdout.strip().splitlines() if l.strip()]
        self.assertEqual(len(lines2), 1)
        self.assertEqual(lines2[0]["type"], "error")
        self.assertEqual(lines2[0]["error_code"], "INVALID_TIMEFRAME")
        self.assertFalse(lines2[0]["recoverable"])


if __name__ == "__main__":
    unittest.main()
