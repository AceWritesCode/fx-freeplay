import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { OHLCV } from '@luxalgo/vela';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { SymbolStreamManager } from '../src/workspace/market-data/SymbolStreamManager.ts';
import { CandleAggregatorManager } from '../src/workspace/market-data/CandleAggregatorManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import { ViewportSwitchAnchorController } from '../src/features/charting-workspace/vela/viewportSwitchAnchor.ts';
import type { ServerBarSnapshot } from '../src/features/charting-workspace/live/candleAggregator.ts';
import type { Mt5ChartDatasetHandoff } from '../src/types/electron.d.ts';

const require = createRequire(import.meta.url);
const { LiveTickStreamManager } = require('../electron/liveTickStreamManager.cjs');

const T0 = Date.UTC(2025, 0, 15, 8, 0, 0);
const M1 = 60_000;

function bar(openMs: number, closePrice = 1.12): ServerBarSnapshot {
  return {
    open_time_ms: openMs,
    open: closePrice - 0.0002,
    high: closePrice + 0.0005,
    low: closePrice - 0.0005,
    close: closePrice,
    tick_volume: 42,
  };
}

function makeFakeSupervisor() {
  const sent: string[] = [];
  const fakeChild = {
    pid: 12345,
    killed: false,
    exitCode: null,
    stdout: { on: () => {} },
    stderr: { on: () => {} },
    on: () => {},
    once: (_ev: string, cb: () => void) => setTimeout(cb, 5),
  };
  return {
    sent,
    supervisor: {
      spawnProcess: () => ({ child: fakeChild }),
      safeWriteStdin: (_child: unknown, line: string) => {
        sent.push(line.trim());
        return true;
      },
      killProcessTree: async () => {},
    },
  };
}

test('LiveStream (1) & (6): Initial subscription with delayed exePath syncs chart_streams when exePath arrives without requiring timeframe switch', async () => {
  const sentHeadSyncs: Array<{ streams: Array<{ symbol: string; timeframe: string }>; exePath: string | null }> = [];
  let currentExe: string | null = null;
  const c1Bars: OHLCV[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    getExePath: () => currentExe,
    syncHeadStreams: async ({ streams, exePath }) => {
      sentHeadSyncs.push({ streams: [...streams], exePath });
      return { ok: true };
    },
  });

  // Chart attaches before exePath is populated (startup race)
  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD.pc', timeframe: '4h' },
    { durationMs: 14_400_000, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => c1Bars.push(b) }
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentHeadSyncs.length, 1);
  assert.equal(sentHeadSyncs[0].exePath, null);

  // MT5 connects -> exePath becomes available -> syncHeadStreams(true) re-syncs without timeframe switch
  currentExe = 'C:\\MT5\\terminal64.exe';
  mdm.aggregators.syncHeadStreams(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentHeadSyncs.length, 2);
  assert.equal(sentHeadSyncs[1].exePath, currentExe);
  assert.deepEqual(sentHeadSyncs[1].streams, [{ symbol: 'EURUSD.pc', timeframe: '4h' }]);

  // Chart head arrives and immediately seeds forming bar -> tick updates work
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD.pc',
    timeframe: '4h',
    latest_closed: bar(T0),
    forming: bar(T0 + 14_400_000, 1.12),
  });
  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD.pc', bid: 1.125, ask: 1.1252, spread: 2, digits: 5, time_msc: T0 + 14_400_000 + 5000 },
  ]);
  assert.equal(c1Bars.at(-1)?.close, 1.125);
  mdm.dispose();
});

test('LiveStream (2) & (7): Delayed first update or quiet market does not trigger unnecessary stream restarts', async () => {
  const { sent, supervisor } = makeFakeSupervisor();
  const mgr = new LiveTickStreamManager({
    resolvePython: async () => ({ cmd: 'python' }),
    emitEvent: () => {},
    scriptPath: 'app-v2/mt5-bridge/mt5_live_stream.py',
    supervisor,
  });

  await mgr.setChartStreams({ streams: [{ symbol: 'EURUSD.pc', timeframe: '4h' }], exePath: 'C:\\MT5\\terminal64.exe' });
  await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  // Re-calling with identical state is a no-op (no restart)
  const res2 = await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  assert.equal(res2.unchanged, true);
  assert.equal(sent.filter((l) => l.includes('set_symbols')).length, 1);
  await mgr.stop();
});

test('LiveStream (3): Failed subscription does not cache unsent state and recovers on retry', async () => {
  let attempt = 0;
  const ssm = new SymbolStreamManager(async () => {
    attempt += 1;
    if (attempt === 1) throw new Error('IPC error');
    return { ok: true };
  });
  ssm.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:\\MT5\\terminal64.exe' });
  ssm.acquireChartSymbol('c1', 'EURUSD');

  await assert.rejects(() => ssm.reconcile(), /IPC error/);
  await ssm.reconcile();
  assert.equal(attempt, 2);
  ssm.dispose();
});

test('LiveStream (4): Refresh pause/resume sends resume, set_symbols, and set_chart_streams and never leaves stream paused', async () => {
  const { sent, supervisor } = makeFakeSupervisor();
  const mgr = new LiveTickStreamManager({
    resolvePython: async () => ({ cmd: 'python' }),
    emitEvent: () => {},
    scriptPath: 'app-v2/mt5-bridge/mt5_live_stream.py',
    supervisor,
  });

  mgr.acquirePause('refresh:1');
  // Subscription arrives while paused (e.g. during startup RefreshCoordinator)
  await mgr.setChartStreams({ streams: [{ symbol: 'EURUSD.pc', timeframe: '4h' }], exePath: 'C:\\MT5\\terminal64.exe' });
  await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  assert.equal(sent.length, 0);

  await mgr.releasePause('refresh:1');
  assert.ok(sent.some((l) => l.includes('"cmd":"resume"')));
  assert.ok(sent.some((l) => l.includes('"cmd":"set_symbols"')));
  assert.ok(sent.some((l) => l.includes('"cmd":"set_chart_streams"')));
  await mgr.stop();
});

test('LiveStream (4b): setSubscriptions receiving exePath after setChartStreams forwards set_chart_streams', async () => {
  const { sent, supervisor } = makeFakeSupervisor();
  const mgr = new LiveTickStreamManager({
    resolvePython: async () => ({ cmd: 'python' }),
    emitEvent: () => {},
    scriptPath: 'app-v2/mt5-bridge/mt5_live_stream.py',
    supervisor,
  });

  // setChartStreams called before exePath was known
  await mgr.setChartStreams({ streams: [{ symbol: 'EURUSD.pc', timeframe: '4h' }], exePath: null });
  assert.equal(sent.length, 0);

  // setSubscriptions later arrives with exePath -> must forward both set_symbols and set_chart_streams
  await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  assert.ok(sent.some((l) => l.includes('"cmd":"set_symbols"')));
  assert.ok(sent.some((l) => l.includes('"cmd":"set_chart_streams"')));
  await mgr.stop();
});

test('LiveStream (5): Multiple charts sharing one symbol deduplicate to one stream subscription', async () => {
  const calls: string[][] = [];
  const ssm = new SymbolStreamManager(async ({ symbols }) => {
    calls.push(symbols);
    return { ok: true };
  });
  ssm.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:\\MT5\\terminal64.exe' });
  ssm.acquireChartSymbol('c1', 'EURUSD');
  ssm.acquireChartSymbol('c2', 'EURUSD');
  await ssm.reconcile();
  assert.deepEqual(calls, [['EURUSD']]);
  ssm.dispose();
});

test('Viewport (8), (9), (11), (12), & (13): Anchor waits for dataset + layout, resets once per switch, ignores stale epochs, and does not override manual scroll', () => {
  const ctrl = new ViewportSwitchAnchorController();
  let resetCount = 0;

  const ep1 = ctrl.beginSwitch('c1');
  assert.equal(ctrl.isSwitching('c1'), true);

  // Layout not ready yet -> waits
  assert.equal(ctrl.tryCompleteAnchor('c1', ep1, true, () => { resetCount += 1; }), 'waiting');
  assert.equal(resetCount, 0);

  // Dataset applied, but layout not ready yet -> waits
  assert.equal(ctrl.markDatasetApplied('c1', ep1), true);
  assert.equal(ctrl.tryCompleteAnchor('c1', ep1, false, () => { resetCount += 1; }), 'waiting');
  assert.equal(resetCount, 0);

  // Rapid second switch supersedes ep1 -> ep1 becomes stale and cannot reset
  const ep2 = ctrl.beginSwitch('c1');
  assert.equal(ctrl.tryCompleteAnchor('c1', ep1, true, () => { resetCount += 1; }), 'stale');
  assert.equal(resetCount, 0);

  // ep2 applies dataset & layout becomes ready -> anchors exactly once
  assert.equal(ctrl.markDatasetApplied('c1', ep2), true);
  assert.equal(ctrl.tryCompleteAnchor('c1', ep2, true, () => { resetCount += 1; }), 'anchored');
  assert.equal(resetCount, 1);
  assert.equal(ctrl.isSwitching('c1'), false);

  // Subsequent call cannot reset again or override user's manual scroll
  assert.equal(ctrl.tryCompleteAnchor('c1', ep2, true, () => { resetCount += 1; }), 'stale');
  assert.equal(resetCount, 1);
});

test('Viewport (10): VelaNativeMultiChart applyCellVerifiedDataset passes inline bars data so unchanged bar count still updates', () => {
  const src = fs.readFileSync(
    'app-v2/src/features/charting-workspace/vela/VelaNativeMultiChart.tsx',
    'utf8'
  );
  assert.ok(src.includes('setMarket({ data: prep.bars as OHLCV[] })'));
  assert.ok(src.includes('ViewportSwitchAnchorController'));
  assert.ok(src.includes('coords && coords.barCount > 0 && coords.width > 0'));
});

test('LiveStream (8): Startup activation does not falsely short-circuit when exePath was set by the other setter', async () => {
  const { sent, supervisor } = makeFakeSupervisor();
  const mgr = new LiveTickStreamManager({
    resolvePython: async () => ({ cmd: 'python' }),
    emitEvent: () => {},
    scriptPath: 'app-v2/mt5-bridge/mt5_live_stream.py',
    supervisor,
  });

  // setSubscriptions arrives before exePath is known
  await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: null });
  // setChartStreams sets exePath (e.g. while paused or before symbols synced)
  mgr.acquirePause('refresh:1');
  await mgr.setChartStreams({ streams: [{ symbol: 'EURUSD.pc', timeframe: '5m' }], exePath: 'C:\\MT5\\terminal64.exe' });
  await mgr.releasePause('refresh:1');

  // Calling setSubscriptions again with same symbol + exePath must ensure worker has symbols
  const res = await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  assert.equal(res.ok, true);
  assert.ok(sent.some((l) => l.includes('"cmd":"set_symbols"') && l.includes('EURUSD.pc')));
  assert.ok(sent.some((l) => l.includes('"cmd":"set_chart_streams"') && l.includes('EURUSD.pc')));
  await mgr.stop();
});

test('RefreshId (9): useUnifiedWorkspaceRuntime generates globally unique refreshId across remounts', () => {
  const src = fs.readFileSync('app-v2/src/workspace/useUnifiedWorkspaceRuntime.ts', 'utf8');
  assert.equal(src.includes('`ref_u_${++refreshSeqRef.current}`'), false);
  assert.ok(src.includes('`ref_u_${Date.now()}_${++refreshSeqRef.current}_'));
});

test('LiveStream (10): releasePause with 0 symbols/streams still resumes paused worker so initial chart startup receives forming candle without timeframe switch', async () => {
  const { sent, supervisor } = makeFakeSupervisor();
  const mgr = new LiveTickStreamManager({
    resolvePython: async () => ({ cmd: 'python' }),
    emitEvent: () => {},
    scriptPath: 'app-v2/mt5-bridge/mt5_live_stream.py',
    supervisor,
  });

  // Simulate worker spawned during an earlier runtime, then cleared before startup refresh
  await mgr.setSubscriptions({ symbols: ['EURUSD.pc'], exePath: 'C:\\MT5\\terminal64.exe' });
  await mgr.setSubscriptions({ symbols: [], exePath: 'C:\\MT5\\terminal64.exe' });

  // Startup refresh pauses worker while activeSymbols and chartStreams are empty
  mgr.acquirePause('refresh:startup');
  assert.ok(sent.some((l) => l.includes('"cmd":"pause"')));
  await mgr.releasePause('refresh:startup');

  // Worker must have received resume even though activeSymbols/chartStreams were empty
  assert.ok(sent.some((l) => l.includes('"cmd":"resume"')));

  // Now initial chart startup subscribes & syncs head -> chart receives first forming candle with no timeframe switch
  const formingBars: OHLCV[] = [];
  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols, exePath }) => mgr.setSubscriptions({ symbols, exePath }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    getExePath: () => 'C:\\MT5\\terminal64.exe',
    syncHeadStreams: async ({ streams, exePath, forceHead }) =>
      mgr.setChartStreams({ streams, exePath, forceHead }),
  });

  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:\\MT5\\terminal64.exe',
  });
  mdm.symbolStreams.acquireChartSymbol('c1', 'EURUSD.pc');
  await mdm.symbolStreams.reconcile();
  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD.pc', timeframe: '1m' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => formingBars.push(b) }
  );

  await new Promise((r) => setTimeout(r, 15));
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD.pc',
    timeframe: '1m',
    latest_closed: bar(T0),
    forming: bar(T0 + M1, 1.135),
  });

  assert.equal(formingBars.length, 1);
  assert.equal(formingBars[0].close, 1.135);
  mdm.dispose();
  await mgr.stop();
});

test('LiveStream (11): getFormingBar retains head forming candle for replay when onFormingBar is gated prior to readiness, and Unified mode disables legacy auto-refresh', () => {
  const gatedBars: OHLCV[] = [];
  let isChartReady = false;
  const agg = new CandleAggregatorManager({
    writeClosedCandle: async () => ({ ok: true }),
  });

  agg.attachConsumer(
    { symbol: 'EURUSD.pc', timeframe: '1m' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    {
      chartId: 'c1',
      onFormingBar: (b) => {
        if (!isChartReady) return; // simulates initial readiness gate dropping early chart_head
        gatedBars.push(b);
      },
    }
  );

  agg.ingestServerHead({
    symbol: 'EURUSD.pc',
    timeframe: '1m',
    latest_closed: bar(T0),
    forming: bar(T0 + M1, 1.142),
  });
  assert.equal(gatedBars.length, 0);

  // Once chart becomes ready, replayFormingBarIfReady retrieves the stored forming bar
  isChartReady = true;
  const replayed = agg.getFormingBar({ symbol: 'EURUSD.pc', timeframe: '1m' });
  assert.ok(replayed);
  assert.equal(replayed.close, 1.142);

  const pageSrc = fs.readFileSync('app-v2/src/features/charting-workspace/ChartingWorkspacePage.tsx', 'utf8');
  assert.ok(pageSrc.includes('enableAutoRefresh: isLegacyArchitecture'));

  const runtimeSrc = fs.readFileSync('app-v2/src/workspace/useUnifiedWorkspaceRuntime.ts', 'utf8');
  assert.ok(runtimeSrc.includes('replayFormingBarIfReady'));
  assert.ok(
    runtimeSrc.indexOf('mdm.dispose()') < runtimeSrc.indexOf('switchCoord.dispose()'),
    'mdm.dispose() must precede switchCoord.dispose() to avoid spurious count=0 detach during teardown'
  );

  agg.dispose();
});

test('LiveStream (12): Idempotent switchChart keeps initial consumer attached (no count=0 detach) and delivers initial head', async () => {
  const headSyncCalls: Array<Array<{ symbol: string; timeframe: string }>> = [];
  const formingBars: OHLCV[] = [];
  const makeHandoff = (symbol: string, timeframe: string): Mt5ChartDatasetHandoff => ({
    status: 'ready',
    import_id: 'imp_test',
    account_id: 'acc_1',
    source_id: 'src_1',
    terminal_id: 'term_1',
    login: 123456,
    server: 'Broker-Live',
    symbol_id: symbol,
    symbol,
    symbol_metadata: { digits: 5, point: 0.00001 },
    timeframe,
    candles: [bar(T0)],
    bar_count: 1,
    range_start_ms: T0,
    range_end_ms: T0,
    coverage_segments: [{ start_ms: T0, end_ms: T0, bar_count: 1 }],
    is_complete_history: true,
    safety_ceiling_reached: false,
    is_empty: false,
    gap_report: null,
    warnings: [],
    chart_config: {},
    environment_state: {},
  });

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff(symbol, timeframe),
    }),
    importTimeframe: async () => ({ ok: true }),
    syncHeadStreams: async ({ streams }) => {
      headSyncCalls.push(streams.map((s) => ({ symbol: s.symbol, timeframe: s.timeframe })));
      return { ok: true };
    },
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:\\MT5\\terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD.pc', timeframe: '5m', preferredChartId: 'c1', isActive: true }],
  });

  const coord = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: async () => {},
      onFormingBar: (_chartId, bar) => formingBars.push(bar),
    },
  });

  const res1 = await coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD.pc',
    timeframe: '5m',
    durationMs: 5 * M1,
  });
  assert.equal(res1.ok, true, res1.error);

  // Repeated switchChart for same symbol/timeframe must be idempotent and never emit count=0
  const res2 = await coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD.pc',
    timeframe: '5m',
    durationMs: 5 * M1,
  });
  assert.equal(res2.ok, true);
  assert.equal(headSyncCalls.some((s) => s.length === 0), false);
  assert.ok(mdm.aggregators.getPairState({ symbol: 'EURUSD.pc', timeframe: '5m' }));

  // In-flight head arrives and is applied without needing a timeframe change
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD.pc',
    timeframe: '5m',
    latest_closed: bar(T0),
    forming: bar(T0 + 5 * M1, 1.155),
  });
  assert.equal(formingBars.length, 1);
  assert.equal(formingBars[0].close, 1.155);

  // Genuine timeframe switch to 1m detaches 5m and attaches 1m
  const res3 = await coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD.pc',
    timeframe: '1m',
    durationMs: M1,
  });
  assert.equal(res3.ok, true);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD.pc', timeframe: '5m' }), null);
  assert.ok(mdm.aggregators.getPairState({ symbol: 'EURUSD.pc', timeframe: '1m' }));

  coord.dispose();
  mdm.dispose();
  lifecycle.dispose();
});

test('LiveStream (13): Stale detach closure cannot detach a newer consumer attachment', () => {
  const agg = new CandleAggregatorManager({
    writeClosedCandle: async () => ({ ok: true }),
  });

  const staleDetach = agg.attachConsumer(
    { symbol: 'EURUSD.pc', timeframe: '5m' },
    { durationMs: 5 * M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  // Re-attach same consumer (e.g. re-verify or refresh) -> issues new token
  const activeDetach = agg.attachConsumer(
    { symbol: 'EURUSD.pc', timeframe: '5m' },
    { durationMs: 5 * M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  // Calling stale detach must be a no-op
  staleDetach();
  assert.ok(agg.getPairState({ symbol: 'EURUSD.pc', timeframe: '5m' }));
  assert.deepEqual(agg.getPairState({ symbol: 'EURUSD.pc', timeframe: '5m' })?.consumerIds, ['c1']);

  // Calling active detach removes consumer
  activeDetach();
  assert.equal(agg.getPairState({ symbol: 'EURUSD.pc', timeframe: '5m' }), null);

  agg.dispose();
});

test('LiveStream (14): Watchlist quote updates do not trigger syncHeadStreams while symbol list changes still reconcile', () => {
  const runtimeSrc = fs.readFileSync('app-v2/src/workspace/useUnifiedWorkspaceRuntime.ts', 'utf8');
  assert.ok(runtimeSrc.includes('watchlistSymbolKey'));
  // Connection/head-sync effect must not depend on raw watchlistSymbols quote array
  const headSyncIdx = runtimeSrc.indexOf('mdm.aggregators.syncHeadStreams(!wasConnected);');
  assert.ok(headSyncIdx !== -1);
  const effectTail = runtimeSrc.slice(headSyncIdx, headSyncIdx + 250);
  assert.equal(effectTail.includes('watchlistSymbols'), false);
  assert.ok(effectTail.includes('[enabled, isConnected, isActiveView, isReplayMode, accountId, exePath]'));

  // Watchlist subscription effect must depend on watchlistSymbolKey and reconcile without syncHeadStreams
  const wlIdx = runtimeSrc.indexOf('[enabled, isWatchlistVisible, watchlistSymbolKey]');
  assert.ok(wlIdx !== -1);
  const wlBlock = runtimeSrc.slice(Math.max(0, wlIdx - 320), wlIdx + 60);
  assert.ok(wlBlock.includes('mdm.symbolStreams.setWatchlistSymbols'));
  assert.ok(wlBlock.includes('mdm.symbolStreams.reconcile()'));
  assert.equal(wlBlock.includes('syncHeadStreams'), false);
});

test('Viewport (15): ViewportSwitchAnchorController preserves captured last-candle screen position across cached & refreshed switches and rejects stale epochs', () => {
  const ctrl = new ViewportSwitchAnchorController();
  const captured5m = { ratio: 0.62, rightOffset: 24, barSpacing: 12, chartWidth: 800 };

  // Switch 5m -> 15m (epoch 1), then rapidly superseded by 15m -> 1h (epoch 2)
  const e1 = ctrl.beginSwitch('c1', captured5m);
  const captured15m = { ratio: 0.62, rightOffset: 24, barSpacing: 12, chartWidth: 800 };
  const e2 = ctrl.beginSwitch('c1', captured15m);

  // Stale epoch 1 cannot mark applied or restore
  assert.equal(ctrl.markDatasetApplied('c1', e1), false);
  let restored: typeof captured5m | null = null;
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e1, true, (cap) => {
      restored = cap;
    }),
    'stale'
  );
  assert.equal(restored, null);

  // Winning epoch 2 waits until dataset & layout are ready, then restores exact captured viewport once
  assert.equal(ctrl.markDatasetApplied('c1', e2), true);
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e2, false, (cap) => {
      restored = cap;
    }),
    'waiting'
  );
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e2, true, (cap) => {
      restored = cap;
    }),
    'anchored'
  );
  assert.deepEqual(restored, captured15m);
  assert.equal(ctrl.isSwitching('c1'), false);

  // Subsequent call for e2 is rejected as stale/already_anchored
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e2, true, () => {}),
    'stale'
  );
});

test('Viewport (16): Duplicate or rapid beginSwitch with null capture (cleared bars) preserves in-flight captured viewport', () => {
  const ctrl = new ViewportSwitchAnchorController();
  const capturedBeforeSwitch = { ratio: 0.58, rightOffset: 28, barSpacing: 10, chartWidth: 900 };

  // First switch captures valid viewport before setMarket clears bars
  const e1 = ctrl.beginSwitch('c1', capturedBeforeSwitch);
  assert.deepEqual(ctrl.getCapturedViewport('c1', e1), capturedBeforeSwitch);

  // Duplicate/rapid switch while barCount === 0 passes null; controller must preserve capturedBeforeSwitch
  const e2 = ctrl.beginSwitch('c1', null);
  assert.deepEqual(ctrl.getCapturedViewport('c1', e2), capturedBeforeSwitch);

  assert.equal(ctrl.markDatasetApplied('c1', e2), true);
  let restored: typeof capturedBeforeSwitch | null = null;
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e2, true, (cap) => {
      restored = cap;
    }),
    'anchored'
  );
  assert.deepEqual(restored, capturedBeforeSwitch);
});

test('Viewport (17): VelaNativeMultiChart guards initial reset and legacy getBars paths against viewport overwrites', () => {
  const src = fs.readFileSync('app-v2/src/features/charting-workspace/vela/VelaNativeMultiChart.tsx', 'utf8');
  assert.ok(src.includes('!viewportAnchorRef.current.isSwitching(cell.id)'));
  assert.ok(src.includes('completeTimeframeSwitchViewport()'));
  assert.ok(!src.includes('[VIEWPORT_DIAG]'));
});

test('Viewport (18): Two-stage dataset handoff retains original switch anchor after cached stage until authoritative MT5 dataset is applied', () => {
  const ctrl = new ViewportSwitchAnchorController();
  const originalAnchor = { ratio: 0.64, rightOffset: 22, barSpacing: 11, chartWidth: 960 };

  const e1 = ctrl.beginSwitch('c1', originalAnchor);
  assert.equal(ctrl.markDatasetApplied('c1', e1), true);
  let stage1Restored: typeof originalAnchor | null = null;
  assert.equal(
    ctrl.tryCompleteAnchor('c1', e1, true, (cap) => {
      stage1Restored = cap;
    }),
    'anchored'
  );
  assert.deepEqual(stage1Restored, originalAnchor);
  assert.equal(ctrl.isSwitching('c1'), false);

  // Retained anchor remains alive with authoritativeApplied=false for Stage 2 MT5 verified handoff
  const retained = ctrl.getRetainedAnchor('c1');
  assert.ok(retained);
  assert.equal(retained.epoch, e1);
  assert.equal(retained.authoritativeApplied, false);
  assert.deepEqual(retained.viewport, originalAnchor);

  ctrl.markAuthoritativeApplied('c1', e1);
  assert.equal(ctrl.getRetainedAnchor('c1')?.authoritativeApplied, true);
});

test('Viewport (19): VelaNativeMultiChart anchors symbol switches and guards two-stage verified dataset updates against stale async overwrites', () => {
  const src = fs.readFileSync('app-v2/src/features/charting-workspace/vela/VelaNativeMultiChart.tsx', 'utf8');
  assert.ok(src.includes('startTimeframeSwitch(ws.active.id)'));
  assert.ok(src.includes('startTimeframeSwitch(cid)'));
  assert.ok(src.includes('markAuthoritativeApplied'));
  assert.ok(src.includes('verifiedApplySeqRef'));
  assert.ok(src.includes('applyingVerifiedDatasetRef'));
});
