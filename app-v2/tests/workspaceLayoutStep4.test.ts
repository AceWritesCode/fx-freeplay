import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import { LayoutReadinessCoordinator } from '../src/workspace/lifecycle/LayoutReadinessCoordinator.ts';
import {
  initializeChartsWithCoordinator,
  syncLayoutTransitionWithCoordinator,
} from '../src/workspace/lifecycle/layoutCoordinatorSync.ts';

function makeHandoff(symbol: string, timeframe: string, rangeEndMs = 1_700_000_040_000) {
  return {
    import_id: `imp_${symbol}_${timeframe}`,
    symbol,
    timeframe,
    candles: [{ open_time_ms: rangeEndMs, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 }],
    bar_count: 1,
    range_start_ms: rangeEndMs,
    range_end_ms: rangeEndMs,
  } as never;
}

test('Step 4: repeated 1 <-> 2h <-> 2v <-> 4g transitions with live data, distinct symbols/timeframes, and bootstrap isolation', async () => {
  const sentSubscriptions: string[][] = [];
  const formingBars = new Map<string, number>();
  let releaseBootstrap!: () => void;
  let enteredBootstrap!: () => void;
  const bootstrapEntered = new Promise<void>((r) => {
    enteredBootstrap = r;
  });
  let bootstrapBlocked = true;

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      sentSubscriptions.push([...symbols]);
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (bootstrapBlocked && symbol === 'EURUSD' && timeframe === '1m') {
        enteredBootstrap();
        await new Promise<void>((r) => {
          releaseBootstrap = r;
        });
      }
      return {
        ok: true,
        success: true,
        status: 'ready',
        handoff: makeHandoff(symbol, timeframe),
      } as never;
    },
    importTimeframe: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      cancelled: false,
      handoff: makeHandoff(symbol, timeframe),
    } as never),
    syncHeadStreams: async () => ({ ok: true }),
    getExePath: () => 'C:/MT5/terminal64.exe',
  });

  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:/MT5/terminal64.exe',
  });

  const lc = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
  });

  const sc = new ChartSwitchCoordinator({
    lifecycle: lc,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: () => {},
      onFormingBar: (chartId, bar) => {
        formingBars.set(chartId, bar.close);
      },
    },
  });

  const readiness = new LayoutReadinessCoordinator();
  const bootstrapTid = lc.getCurrentTransitionId();
  assert.equal(bootstrapTid, 0);

  readiness.beginTransition({
    transitionId: bootstrapTid,
    layoutType: '1',
    expectedChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    preservedChartIds: [],
    createdChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    removedChartIds: [],
    timeoutMs: 0,
  });

  const bootstrapPromise = initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    observer: {
      onResult: (c, _tf, res) => {
        if (res.ok) readiness.markHistoricalReady(c.chartId, bootstrapTid);
      },
    },
  });

  // Switch to 2h while bootstrap (tid=0) is still in flight
  await bootstrapEntered;
  bootstrapBlocked = false;
  const r2h = await lc.selectLayout('2h', { syncSymbol: false });
  assert.equal(r2h.ok, true);
  assert.equal(r2h.transitionId, 1);

  readiness.beginTransition({
    transitionId: r2h.transitionId,
    layoutType: '2h',
    expectedChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    preservedChartIds: r2h.preservedChartIds,
    createdChartIds: r2h.createdChartIds,
    removedChartIds: r2h.removedChartIds,
    timeoutMs: 0,
  });

  // Release stale bootstrap (tid=0): must NOT mark transitionId=1 ready
  releaseBootstrap();
  await bootstrapPromise;
  assert.equal(readiness.getSnapshot().transitionId, 1);
  assert.equal(readiness.getSnapshot().isLayoutReady, false);

  await syncLayoutTransitionWithCoordinator({
    transitionResult: r2h,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    observer: {
      onResult: (c, _tf, res) => {
        if (res.ok) readiness.markHistoricalReady(c.chartId, r2h.transitionId);
      },
    },
  });
  for (const cid of r2h.createdChartIds) {
    readiness.markChartMountedAndReady(cid, r2h.transitionId);
  }
  assert.equal(readiness.getSnapshot().isLayoutReady, true);

  // Switch 2h -> 2v (preserved charts stay ready)
  const r2v = await lc.selectLayout('2v', { syncSymbol: false });
  assert.equal(r2v.ok, true);
  readiness.beginTransition({
    transitionId: r2v.transitionId,
    layoutType: '2v',
    expectedChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    preservedChartIds: r2v.preservedChartIds,
    createdChartIds: r2v.createdChartIds,
    removedChartIds: r2v.removedChartIds,
    timeoutMs: 0,
  });
  assert.equal(readiness.getSnapshot().isLayoutReady, true);

  // Switch 2v -> 4g and deliver live ticks
  const r4g = await lc.selectLayout('4g', { syncSymbol: false });
  assert.equal(r4g.ok, true);
  readiness.beginTransition({
    transitionId: r4g.transitionId,
    layoutType: '4g',
    expectedChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    preservedChartIds: r4g.preservedChartIds,
    createdChartIds: r4g.createdChartIds,
    removedChartIds: r4g.removedChartIds,
    timeoutMs: 0,
  });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r4g,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    observer: {
      onResult: (c, _tf, res) => {
        if (res.ok) readiness.markHistoricalReady(c.chartId, r4g.transitionId);
      },
    },
  });
  for (const cid of r4g.createdChartIds) {
    readiness.markChartMountedAndReady(cid, r4g.transitionId);
  }
  assert.equal(readiness.getSnapshot().isLayoutReady, true);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 4);

  // Also switch chart 1 to GBPUSD 5m and verify live updates
  const c2Id = lc.getSnapshot().charts[1].chartId;
  await sc.switchChart({
    chartId: c2Id,
    symbol: 'GBPUSD',
    timeframe: '5m',
    durationMs: 300_000,
    brokerTimezone: 'Etc/UTC',
  });
  mdm.aggregators.ingestServerHead({
    symbol: 'GBPUSD',
    timeframe: '5m',
    latest_closed: { open_time_ms: 1_699_999_800_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 10 },
    forming: { open_time_ms: 1_700_000_100_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 1 },
  });
  mdm.aggregators.ingestTicks([
    { symbol: 'GBPUSD', bid: 1.285, ask: 1.2852, spread: 2, digits: 5, time_msc: 1_700_000_105_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(formingBars.get(c2Id), 1.285);

  // Reduce 4g -> 1: removed charts release resources cleanly
  const r1 = await lc.selectLayout('1', { syncSymbol: false });
  assert.equal(r1.ok, true);
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);

  readiness.dispose();
  sc.dispose();
  lc.dispose();
  mdm.dispose();
  assert.ok(sentSubscriptions.length >= 1);
});

test('Step 4: layout switch succeeds cleanly after a previous transition times out', async () => {
  const readiness = new LayoutReadinessCoordinator();

  readiness.beginTransition({
    transitionId: 1,
    layoutType: '2h',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2'],
    removedChartIds: [],
    timeoutMs: 25,
  });

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(readiness.getSnapshot().phase, 'timeout');

  // Subsequent layout switch recovers cleanly
  const nextSnap = readiness.beginTransition({
    transitionId: 2,
    layoutType: '1',
    expectedChartIds: ['chart_1'],
    preservedChartIds: ['chart_1'],
    createdChartIds: [],
    removedChartIds: ['chart_2'],
    timeoutMs: 0,
  });
  assert.equal(nextSnap.isLayoutReady, true);
  assert.equal(nextSnap.phase, 'ready');
  assert.equal(nextSnap.failedCharts.length, 0);

  readiness.dispose();
});

test('Step 4 review: retry succeeding at coordinator/historical level does not mark layout ready until actual mount event arrives or fails', async () => {
  let failHistory = true;
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (failHistory) {
        return {
          ok: false,
          success: false,
          status: 'error',
          error_message: 'Transient history error',
        } as never;
      }
      return {
        ok: true,
        success: true,
        status: 'ready',
        handoff: makeHandoff(symbol, timeframe),
      } as never;
    },
    importTimeframe: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      cancelled: false,
      handoff: makeHandoff(symbol, timeframe),
    } as never),
    syncHeadStreams: async () => ({ ok: true }),
    getExePath: () => 'C:/MT5/terminal64.exe',
  });

  const lc = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
  });
  const sc = new ChartSwitchCoordinator({
    lifecycle: lc,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {} },
  });
  const readiness = new LayoutReadinessCoordinator();

  const r2 = await lc.selectLayout('2h', { syncSymbol: false });
  readiness.beginTransition({
    transitionId: r2.transitionId,
    layoutType: '2h',
    expectedChartIds: lc.getSnapshot().charts.map((c) => c.chartId),
    preservedChartIds: r2.preservedChartIds,
    createdChartIds: r2.createdChartIds,
    removedChartIds: r2.removedChartIds,
    timeoutMs: 0,
  });

  const createdId = r2.createdChartIds[0];
  const initialRes = await sc.switchChart({
    chartId: createdId,
    symbol: 'EURUSD',
    timeframe: '1m',
    durationMs: 60_000,
  });
  assert.equal(initialRes.ok, false);
  readiness.markChartFailed(createdId, initialRes.error || 'Failed', r2.transitionId);
  assert.equal(readiness.getSnapshot().phase, 'error');

  // Retry succeeds at historical/coordinator level, but canvas has NOT mounted yet
  failHistory = false;
  readiness.markChartInitializing(createdId, r2.transitionId);
  const retryRes = await sc.retryLastSwitch(createdId);
  assert.equal(retryRes.ok, true);
  readiness.markHistoricalReady(createdId, r2.transitionId);

  // Layout MUST NOT be ready yet while mount is delayed
  assert.equal(readiness.getSnapshot().isLayoutReady, false);
  assert.deepEqual(readiness.getSnapshot().pendingChartIds, [createdId]);

  // Case A: mount fails -> layout reports error
  readiness.markChartFailed(createdId, 'Canvas mount failed', r2.transitionId);
  assert.equal(readiness.getSnapshot().isLayoutReady, false);
  assert.equal(readiness.getSnapshot().phase, 'error');

  // Case B: retry again and real mount event arrives -> layout becomes ready
  readiness.markChartInitializing(createdId, r2.transitionId);
  const retryRes2 = await sc.retryLastSwitch(createdId);
  assert.equal(retryRes2.ok, true);
  readiness.markHistoricalReady(createdId, r2.transitionId);
  assert.equal(readiness.getSnapshot().isLayoutReady, false);
  readiness.markChartMountedAndReady(createdId, r2.transitionId);
  assert.equal(readiness.getSnapshot().isLayoutReady, true);
  assert.equal(readiness.getSnapshot().phase, 'ready');

  readiness.dispose();
  sc.dispose();
  lc.dispose();
  mdm.dispose();
});
