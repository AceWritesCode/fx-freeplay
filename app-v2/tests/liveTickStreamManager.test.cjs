const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LiveTickStreamManager } = require('../electron/liveTickStreamManager.cjs');

function createMockSpawn() {
  const spawned = [];
  const spawnFn = (cmd, args) => {
    const child = new EventEmitter();
    child.pid = 10000 + spawned.length;
    child.killed = false;
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.written = [];
    const origWrite = child.stdin.write.bind(child.stdin);
    child.stdin.write = (chunk, ...rest) => {
      child.written.push(String(chunk));
      return origWrite(chunk, ...rest);
    };
    spawned.push({ cmd, args, child });
    return child;
  };
  return { spawnFn, spawned };
}

describe('LiveTickStreamManager', () => {
  it('deduplicates symbols, skips no-op updates, and relays NDJSON ticks', async () => {
    const { spawnFn, spawned } = createMockSpawn();
    const events = [];
    const supervisor = {
      spawnProcess: ({ cmd, args, spawnFn: fn }) => ({ child: fn(cmd, args) }),
      safeWriteStdin: (child, text) => child.stdin.write(text),
      killProcessTree: async () => {},
    };

    const mgr = new LiveTickStreamManager({
      resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
      emitEvent: (ch, payload) => events.push({ ch, payload }),
      scriptPath: __filename, // exists on disk
      spawnFn,
      supervisor,
    });

    const r1 = await mgr.setSubscriptions({
      symbols: ['EURUSD.pc', 'GBPUSD.pc', 'EURUSD.pc'],
      exePath: 'C:/MT5/terminal64.exe',
    });
    assert.equal(r1.count, 2);
    assert.equal(spawned.length, 1);

    // Same symbol set in different order should be a no-op
    const r2 = await mgr.setSubscriptions({
      symbols: ['GBPUSD.pc', 'EURUSD.pc'],
      exePath: 'C:/MT5/terminal64.exe',
    });
    assert.equal(r2.unchanged, true);
    assert.equal(spawned[0].child.written.length, 1);

    // Emit NDJSON tick batch from worker stdout
    spawned[0].child.stdout.write(
      JSON.stringify({ type: 'ticks', items: [{ symbol: 'EURUSD.pc', bid_str: '1.09500' }], poll_ms: 0.8 }) + '\n'
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(events.length, 1);
    assert.equal(events[0].ch, 'v2:mt5-live-ticks');
    assert.equal(events[0].payload.items[0].symbol, 'EURUSD.pc');

    await mgr.stop();
  });

  it('pauses and resumes cleanly around conflicting MT5 operations', async () => {
    const { spawnFn, spawned } = createMockSpawn();
    const supervisor = {
      spawnProcess: ({ cmd, args, spawnFn: fn }) => ({ child: fn(cmd, args) }),
      safeWriteStdin: (child, text) => child.stdin.write(text),
      killProcessTree: async () => {},
    };

    const mgr = new LiveTickStreamManager({
      resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
      emitEvent: () => {},
      scriptPath: __filename,
      spawnFn,
      supervisor,
    });

    await mgr.setSubscriptions({ symbols: ['EURUSD'], exePath: 'C:/MT5/terminal64.exe' });
    mgr.acquirePause('import:1');
    const cmdsAfterPause = spawned[0].child.written.map((l) => JSON.parse(l).cmd);
    assert.ok(cmdsAfterPause.includes('pause'));

    await mgr.releasePause('import:1');
    const cmdsAfterResume = spawned[0].child.written.map((l) => JSON.parse(l).cmd);
    assert.ok(cmdsAfterResume.includes('resume'));

    await mgr.stop();
  });

  it('setChartStreams never sends a stale streamList when concurrent calls overlap _ensureWorkerStarted', async () => {
    const { spawnFn, spawned } = createMockSpawn();
    const supervisor = {
      spawnProcess: ({ cmd, args, spawnFn: fn }) => ({ child: fn(cmd, args) }),
      safeWriteStdin: (child, text) => child.stdin.write(text),
      killProcessTree: async () => {},
    };

    const mgr = new LiveTickStreamManager({
      resolvePython: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { cmd: 'python', prefixArgs: [] };
      },
      emitEvent: () => {},
      scriptPath: __filename,
      spawnFn,
      supervisor,
    });

    await Promise.all([
      mgr.setChartStreams({ streams: [{ symbol: 'EURUSD', timeframe: '1m' }], exePath: 'C:/MT5/terminal64.exe' }),
      mgr.setChartStreams({ streams: [{ symbol: 'GBPUSD', timeframe: '5m' }], exePath: 'C:/MT5/terminal64.exe' }),
    ]);

    const streamCmds = spawned[0].child.written
      .map((l) => JSON.parse(l))
      .filter((m) => m.cmd === 'set_chart_streams');
    assert.ok(streamCmds.length >= 1);
    assert.deepEqual(streamCmds.at(-1).streams, [{ symbol: 'GBPUSD', timeframe: '5m' }]);

    await mgr.stop();
  });

  it('runPaused pauses active worker with release_mt5 before unrelated MT5 work and resumes afterwards', async () => {
    const { spawnFn, spawned } = createMockSpawn();
    const supervisor = {
      spawnProcess: ({ cmd, args, spawnFn: fn }) => ({ child: fn(cmd, args) }),
      safeWriteStdin: (child, text) => child.stdin.write(text),
      killProcessTree: async () => {},
    };

    const mgr = new LiveTickStreamManager({
      resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
      emitEvent: () => {},
      scriptPath: __filename,
      spawnFn,
      supervisor,
    });

    await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:/MT5/terminal64.exe' });
    await mgr.setChartStreams({ streams: [{ symbol: 'EURUSD.pc', timeframe: '1m' }], exePath: 'C:/MT5/terminal64.exe' });

    const beforeCount = spawned[0].child.written.length;
    let sawPauseBeforeWork = false;

    const result = await mgr.runPaused('sync_symbol_catalog:test', async () => {
      const cmdsDuring = spawned[0].child.written.slice(beforeCount).map((l) => JSON.parse(l));
      sawPauseBeforeWork = cmdsDuring.some((m) => m.cmd === 'pause' && m.release_mt5 === true);
      return 'done';
    });

    assert.equal(result, 'done');
    assert.equal(sawPauseBeforeWork, true);

    const cmdsAfter = spawned[0].child.written.slice(beforeCount).map((l) => JSON.parse(l));
    assert.ok(cmdsAfter.some((m) => m.cmd === 'resume'));
    assert.ok(cmdsAfter.some((m) => m.cmd === 'set_symbols'));
    assert.ok(cmdsAfter.some((m) => m.cmd === 'set_chart_streams'));

    await mgr.stop();
  });
});
