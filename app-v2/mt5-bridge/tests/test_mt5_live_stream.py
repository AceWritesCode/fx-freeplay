import os
import sys
import time
import unittest
from types import SimpleNamespace

BRIDGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from mt5_live_stream import LiveTickStreamWorker


class FakeMT5:
    def __init__(self, *, fail_init: bool = False, bad_symbols=None) -> None:
        self.fail_init = fail_init
        self.bad_symbols = set(bad_symbols or [])
        self.initialized = False
        self.terminal_alive = True
        self.select_calls = []
        self.ticks = {}
        self.infos = {}

    def initialize(self, path=None):
        if self.fail_init:
            return False
        self.initialized = True
        return True

    def shutdown(self):
        self.initialized = False

    def terminal_info(self):
        return SimpleNamespace(connected=True) if self.terminal_alive else None

    def last_error(self):
        return (-1, "init failed")

    def symbol_select(self, symbol, enable=True):
        self.select_calls.append((symbol, enable))
        return symbol not in self.bad_symbols

    def symbol_info(self, symbol):
        if symbol in self.bad_symbols:
            return None
        return self.infos.get(symbol, SimpleNamespace(digits=5, point=0.00001))

    def symbol_info_tick(self, symbol):
        if symbol in self.bad_symbols:
            return None
        return self.ticks.get(symbol)


class TestLiveTickStreamWorker(unittest.TestCase):
    def test_set_diffing_preserves_overlapping_symbols_and_delta_filters_ticks(self):
        mt5 = FakeMT5()
        mt5.ticks["EURUSD.pc"] = SimpleNamespace(bid=1.09500, ask=1.09512, time_msc=1000)
        mt5.ticks["GBPUSD.pc"] = SimpleNamespace(bid=1.26500, ask=1.26515, time_msc=1000)
        events = []

        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_module=mt5,
            emit_fn=events.append,
        )

        # Subscribe to EURUSD.pc and GBPUSD.pc (duplicate EURUSD.pc is deduplicated)
        worker.apply_command({"cmd": "set_symbols", "symbols": ["EURUSD.pc", "GBPUSD.pc", "EURUSD.pc"]})
        batch1 = worker.poll_once()
        self.assertEqual(len(batch1), 2)
        by_sym = {item["symbol"]: item for item in batch1}
        self.assertEqual(by_sym["EURUSD.pc"]["bid_str"], "1.09500")
        self.assertEqual(by_sym["EURUSD.pc"]["ask_str"], "1.09512")
        self.assertEqual(by_sym["EURUSD.pc"]["spread"], 12)

        # Second poll with unchanged ticks emits nothing
        self.assertEqual(worker.poll_once(), [])

        # Transition to EURUSD.pc + XAUUSD.pc: EURUSD.pc is NOT re-selected
        select_count_before = len(mt5.select_calls)
        mt5.infos["XAUUSD.pc"] = SimpleNamespace(digits=2, point=0.01)
        mt5.ticks["XAUUSD.pc"] = SimpleNamespace(bid=2650.10, ask=2650.35, time_msc=2000)
        worker.apply_command({"cmd": "set_symbols", "symbols": ["EURUSD.pc", "XAUUSD.pc"]})
        batch2 = worker.poll_once()

        self.assertEqual([item["symbol"] for item in batch2], ["XAUUSD.pc"])
        self.assertEqual(batch2[0]["spread"], 25)
        new_selects = mt5.select_calls[select_count_before:]
        self.assertEqual(new_selects, [("XAUUSD.pc", True)])

    def test_unavailable_symbol_isolated_without_breaking_valid_symbols(self):
        mt5 = FakeMT5(bad_symbols={"INVALID.sym"})
        mt5.ticks["EURUSD"] = SimpleNamespace(bid=1.10000, ask=1.10010, time_msc=500)
        events = []

        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_module=mt5,
            emit_fn=events.append,
        )
        worker.apply_command({"cmd": "set_symbols", "symbols": ["INVALID.sym", "EURUSD"]})
        batch = worker.poll_once()

        self.assertEqual(len(batch), 1)
        self.assertEqual(batch[0]["symbol"], "EURUSD")
        sym_errors = [e for e in events if e.get("type") == "symbol_error"]
        self.assertEqual(len(sym_errors), 1)
        self.assertEqual(sym_errors[0]["symbol"], "INVALID.sym")

    def test_pause_resume_and_reconnect_backoff(self):
        now = [100.0]
        mt5 = FakeMT5(fail_init=True)
        events = []
        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_module=mt5,
            emit_fn=events.append,
            clock_fn=lambda: now[0],
        )
        worker.apply_command({"cmd": "set_symbols", "symbols": ["EURUSD"]})

        # Initial failure triggers reconnecting backoff
        self.assertEqual(worker.poll_once(), [])
        self.assertTrue(any(e.get("status") == "reconnecting" for e in events))

        # Before backoff expires, does not retry
        mt5.fail_init = False
        mt5.ticks["EURUSD"] = SimpleNamespace(bid=1.08000, ask=1.08008, time_msc=100)
        now[0] = 100.5
        self.assertEqual(worker.poll_once(), [])

        # After 1s backoff expires, connects and streams
        now[0] = 101.2
        batch = worker.poll_once()
        self.assertEqual(len(batch), 1)

        # Pause releases MT5; resume re-initializes
        worker.apply_command({"cmd": "pause", "release_mt5": True})
        self.assertFalse(mt5.initialized)
        self.assertEqual(worker.poll_once(), [])

        mt5.ticks["EURUSD"] = SimpleNamespace(bid=1.08010, ask=1.08018, time_msc=200)
        worker.apply_command({"cmd": "resume"})
        resumed_batch = worker.poll_once()
        self.assertEqual(len(resumed_batch), 1)
        self.assertTrue(mt5.initialized)

    def test_benchmark_50_symbols_100ms_budget(self):
        mt5 = FakeMT5()
        symbols = [f"SYM{i:02d}.pc" for i in range(50)]
        for i, s in enumerate(symbols):
            mt5.ticks[s] = SimpleNamespace(bid=1.0 + i * 0.001, ask=1.0001 + i * 0.001, time_msc=1)

        events = []
        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_module=mt5,
            emit_fn=events.append,
        )
        worker.apply_command({"cmd": "set_symbols", "symbols": symbols})

        t0 = time.perf_counter()
        for cycle in range(20):
            for s in symbols:
                t = mt5.ticks[s]
                mt5.ticks[s] = SimpleNamespace(bid=t.bid + 0.00001, ask=t.ask + 0.00001, time_msc=cycle + 2)
            worker.poll_once()
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        avg_cycle_ms = elapsed_ms / 20.0
        self.assertLess(avg_cycle_ms, 25.0, f"50-symbol poll cycle took {avg_cycle_ms:.2f}ms (must be << 100ms)")

    def test_continued_tick_polling_and_diagnostics(self):
        mt5 = FakeMT5()
        mt5.ticks["EURUSD.pc"] = SimpleNamespace(bid=1.10000, ask=1.10010, time_msc=1000)

        events = []
        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_module=mt5,
            emit_fn=events.append,
        )
        worker.apply_command({"cmd": "set_symbols", "symbols": ["EURUSD.pc"]})

        # Poll 1: emits first tick
        batch1 = worker.poll_once()
        self.assertEqual(len(batch1), 1)
        # Poll 2: unchanged tick -> delta filtered, loop continues
        batch2 = worker.poll_once()
        self.assertEqual(batch2, [])
        # Poll 3: new tick -> emitted
        mt5.ticks["EURUSD.pc"] = SimpleNamespace(bid=1.10005, ask=1.10015, time_msc=1200)
        batch3 = worker.poll_once()
        self.assertEqual(len(batch3), 1)

        # Poll 4: exception in symbol_info_tick -> recorded in mt5_errors and empty_ticks
        orig_tick_fn = mt5.symbol_info_tick
        mt5.symbol_info_tick = lambda _sym: (_ for _ in ()).throw(RuntimeError("IPC lost"))
        batch4 = worker.poll_once()
        self.assertEqual(batch4, [])
        mt5.symbol_info_tick = orig_tick_fn

        diag = worker.get_diagnostics()
        self.assertEqual(diag["polls"], 4)
        self.assertEqual(diag["ticks_found"], 3)
        self.assertEqual(diag["ticks_emitted"], 2)
        self.assertEqual(diag["mt5_errors"], 1)
        self.assertEqual(diag["empty_ticks"], 1)
        self.assertIn("IPC lost", diag["last_error"])

    def test_run_imports_mt5_before_starting_stdin_reader(self):
        import io

        order = []
        mt5 = FakeMT5()

        def factory():
            order.append("mt5_factory")
            return mt5

        class RecordingStream(io.StringIO):
            def __iter__(self):
                order.append("stdin_iter")
                return super().__iter__()

        events = []
        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_factory=factory,
            emit_fn=events.append,
        )
        worker.run(stdin_stream=RecordingStream('{"cmd":"stop"}\n'))
        self.assertEqual(order[:2], ["mt5_factory", "stdin_iter"])
        self.assertEqual(events[-1]["status"], "stopped")

    def test_run_emits_disconnected_if_mt5_import_fails(self):
        import io

        def failing_factory():
            raise ImportError("No module named MetaTrader5")

        events = []
        worker = LiveTickStreamWorker(
            exe_path="C:/MT5/terminal64.exe",
            mt5_factory=failing_factory,
            emit_fn=events.append,
        )
        worker.run(stdin_stream=io.StringIO('{"cmd":"stop"}\n'))
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["status"], "disconnected")
        self.assertIn("MT5 module import failed", events[0]["error"])


if __name__ == "__main__":
    unittest.main()
