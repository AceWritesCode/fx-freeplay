import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { OHLCV } from '@luxalgo/vela';
import {
  MarketDataManager,
  mergeRecoveredHandoffWithReplayedBars,
} from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import { LayoutReadinessCoordinator } from '../src/workspace/lifecycle/LayoutReadinessCoordinator.ts';
import { getWorkspaceArchitectureMode } from '../src/workspace/architectureMode.ts';
import type { ServerBarSnapshot } from '../src/features/charting-workspace/live/candleAggregator.ts';
import type { Mt5ChartDatasetHandoff, Mt5NormalizedCandle } from '../src/types/electron.d.ts';

const T0 = Date.UTC(2025, 0, 15, 10, 0, 0);
const M1 = 60_000;

function makeHandoff(
  symbol: string,
  timeframe: string,
  openTimes: number[],
  importId = 'imp_1'
): Mt5ChartDatasetHandoff {
  const candles: Mt5NormalizedCandle[] = openTimes.map((t, i) => ({
    open_time_ms: t,
    close_time_ms: t + M1 - 1,
    open: 1.1 + i * 0.0001,
    high: 1.1005 + i * 0.0001,
    low: 1.0995 + i * 0.0001,
    close: 1.1002 + i * 0.0001,
    volume: 100 + i,
  }));
  return {
    import_id: importId,
    account_id: 'acc-1',
    symbol,
    timeframe,
    bar_count: candles.length,
    range_start_ms: openTimes[0] ?? 0,
    range_end_ms: openTimes[openTimes.length - 1] ?? 0,
    candles,
  };
}

function bar(openMs: number, closePrice = 1.15): ServerBarSnapshot {
  return {
    open_time_ms: openMs,
    open: closePrice - 0.0002,
    high: closePrice + 0.0005,
    low: closePrice - 0.0005,
    close: closePrice,
    tick_volume: 55,
  };
}

test('Phase 9 Step 3 (1), (2), & (4): Initial bootstrap waits for authoritative verification, rejects stale cache, and applies verified dataset to exact chart', async () => {
  let releaseRefresh!: () => void;
  const gate = new Promise<void>((r) => {
    releaseRefresh = r;
  });

  const staleCached = makeHandoff('EURUSD', 'H4', [T0], 'stale_cache');
  const verifiedFresh = makeHandoff('EURUSD', 'H4', [T0, T0 + M1, T0 + 2 * M1], 'fresh_mt5');
  const appliedToCharts: Array<{ chartId: string; importId?: string; bars: number }> = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: staleCached }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async () => {
      await gate;
      return {
        ok: true,
        status: 'incremental',
        handoff: verifiedFresh,
        lastHistoricalClosedMs: verifiedFresh.range_end_ms,
      };
    },
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: 'H4', preferredChartId: 'c1', isActive: true }],
  });
  const readiness = new LayoutReadinessCoordinator();
  readiness.beginTransition({
    transitionId: lifecycle.getCurrentTransitionId(),
    layoutType: '1',
    expectedChartIds: ['c1'],
    preservedChartIds: [],
    createdChartIds: ['c1'],
    removedChartIds: [],
  });

  const coord = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: ({ chartId, handoff }) => {
        appliedToCharts.push({ chartId, importId: handoff.import_id, bars: handoff.candles.length });
      },
      onFormingBar: () => {},
    },
  });

  const switchPromise = coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD',
    timeframe: 'H4',
    durationMs: 14_400_000,
    brokerTimezone: 'Etc/UTC',
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(appliedToCharts.length, 0);
  assert.equal(readiness.isChartReady('c1'), false);

  releaseRefresh();
  const res = await switchPromise;
  assert.equal(res.ok, true);
  assert.deepEqual(appliedToCharts, [{ chartId: 'c1', importId: 'fresh_mt5', bars: 3 }]);

  readiness.markHistoricalReady('c1', lifecycle.getCurrentTransitionId());
  assert.equal(readiness.isChartReady('c1'), false); // Still awaits mountReady
  readiness.markChartMountedAndReady('c1', lifecycle.getCurrentTransitionId());
  assert.equal(readiness.isChartReady('c1'), true);

  coord.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 9 Step 3 (3) & (13): VelaNativeMultiChart Unified getBars bypasses local fast-paths and removes 800ms viewport timeout', () => {
  const src = fs.readFileSync(
    'app-v2/src/features/charting-workspace/vela/VelaNativeMultiChart.tsx',
    'utf8'
  );
  assert.ok(src.includes('if (latestPropsRef.current.isUnifiedMode)'));
  assert.ok(src.includes('awaitAuthoritativeHandoff'));
  assert.ok(src.includes('applyCellVerifiedDataset'));
  assert.ok(src.includes('viewportAnchorRef'));
  assert.equal(src.includes('isSwitchingTimeframeRef'), false);
  assert.equal(src.includes('800);\n      const isReplaying'), false);
});

test('Phase 9 Step 3 (5): Live forming bars are blocked until authoritative dataset application completes', async () => {
  const events: string[] = [];
  let releaseLoad!: () => void;
  const loadGate = new Promise<void>((r) => {
    releaseLoad = r;
  });

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async () => ({
      ok: true,
      status: 'incremental',
      handoff: makeHandoff('EURUSD', 'M1', [T0, T0 + M1]),
      lastHistoricalClosedMs: T0 + M1,
    }),
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: 'M1', preferredChartId: 'c1', isActive: true }],
  });

  const coord = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: async () => {
        events.push('load_start');
        await loadGate;
        events.push('load_end');
      },
      onFormingBar: (_chartId, b) => {
        events.push(`forming:${b.time}`);
      },
    },
  });

  const switchPromise = coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD',
    timeframe: 'M1',
    durationMs: M1,
    brokerTimezone: null,
  });

  await new Promise((r) => setTimeout(r, 15));
  // Incoming bar before loadChartDataset finishes cannot hit onFormingBar
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    forming: bar(T0 + 2 * M1),
  });
  assert.deepEqual(events, ['load_start']);

  releaseLoad();
  await switchPromise;

  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    forming: bar(T0 + 2 * M1, 1.16),
  });
  assert.deepEqual(events, ['load_start', 'load_end', `forming:${T0 + 2 * M1}`]);

  coord.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 9 Step 3 (6): Failed or cancelled refresh does not mark chart live or ready', async () => {
  const applied: string[] = [];
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async () => ({
      ok: false,
      cancelled: false,
      error_message: 'MT5 disconnected',
    }),
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '1',
    initialCharts: [{ symbol: 'GBPUSD', timeframe: 'M5', preferredChartId: 'c1', isActive: true }],
  });
  const coord = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: ({ chartId }) => applied.push(chartId),
      onFormingBar: () => applied.push('forming'),
    },
  });

  const res = await coord.switchChart({
    chartId: 'c1',
    symbol: 'GBPUSD',
    timeframe: 'M5',
    durationMs: 300_000,
    brokerTimezone: null,
  });

  assert.equal(res.ok, false);
  assert.equal(coord.getSwitchState('c1')?.stage, 'error');
  assert.deepEqual(applied, []);
  coord.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 9 Step 3 (7) & (14): Rapid consecutive switches discard stale earlier response and load only final dataset', async () => {
  let releaseH1!: () => void;
  const h1Gate = new Promise<void>((r) => {
    releaseH1 = r;
  });
  const appliedTimeframes: string[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      if (timeframe === 'H1') {
        await h1Gate;
      }
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1], `imp_${timeframe}`);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: handoff.range_end_ms,
      };
    },
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: 'M15', preferredChartId: 'c1', isActive: true }],
  });
  const coord = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: ({ timeframe }) => appliedTimeframes.push(timeframe),
      onFormingBar: () => {},
    },
  });

  const first = coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD',
    timeframe: 'H1',
    durationMs: 3_600_000,
    brokerTimezone: null,
  });
  const second = coord.switchChart({
    chartId: 'c1',
    symbol: 'EURUSD',
    timeframe: 'H4',
    durationMs: 14_400_000,
    brokerTimezone: null,
  });

  releaseH1();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.cancelled, true);
  assert.equal(r2.ok, true);
  assert.deepEqual(appliedTimeframes, ['H4']);
  coord.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 9 Step 3 (8), (9), (10), & (11): Post-recovery dataset replaces all consumer charts with deduplicated replayed bars before forming bar', async () => {
  const timeline: string[] = [];
  const recoveredCharts = new Map<string, number[]>();

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1], 'rec_1');
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
    onPairRecovered: (event) => {
      if (!event.handoff) return;
      for (const cid of ['c1', 'c2']) {
        recoveredCharts.set(
          cid,
          event.handoff.candles.map((c) => c.open_time_ms)
        );
        timeline.push(`dataset:${cid}:${event.handoff.candles.length}`);
      }
      if (event.formingBar) {
        timeline.push(`forming:${event.formingBar.time}`);
      }
    },
  });

  for (const cid of ['c1', 'c2']) {
    mdm.aggregators.attachConsumer(
      { symbol: 'EURUSD', timeframe: 'M1' },
      { durationMs: M1, lastHistoricalClosedMs: T0 },
      { chartId: cid, onFormingBar: () => {} }
    );
  }

  // Gap at T0+3*M1 + buffered T0+4*M1 + forming T0+5*M1
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 4 * M1),
    forming: bar(T0 + 5 * M1, 1.18),
  });

  await new Promise((r) => setTimeout(r, 25));

  const expectedTimes = [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1, T0 + 4 * M1];
  assert.deepEqual(recoveredCharts.get('c1'), expectedTimes);
  assert.deepEqual(recoveredCharts.get('c2'), expectedTimes);
  assert.deepEqual(timeline, [
    'dataset:c1:5',
    'dataset:c2:5',
    `forming:${T0 + 5 * M1}`,
  ]);

  // Also directly test mergeRecoveredHandoffWithReplayedBars deduplicates overlap
  const merged = mergeRecoveredHandoffWithReplayedBars(
    makeHandoff('EURUSD', 'M1', [T0, T0 + M1]),
    [bar(T0 + M1), bar(T0 + 2 * M1)]
  );
  assert.deepEqual(
    merged?.candles.map((c) => c.open_time_ms),
    [T0, T0 + M1, T0 + 2 * M1]
  );
  mdm.dispose();
});

test('Phase 9 Step 3 (12): Recovery responses arriving after chart disposal are ignored', async () => {
  let releaseRefresh!: () => void;
  const gate = new Promise<void>((r) => {
    releaseRefresh = r;
  });
  let onRecoveredCount = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      await gate;
      return {
        ok: true,
        status: 'incremental',
        handoff: makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]),
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
    onPairRecovered: () => {
      onRecoveredCount += 1;
    },
  });

  const detach = mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });

  detach();
  releaseRefresh();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(onRecoveredCount, 0);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' }), null);
  mdm.dispose();
});

test('Phase 9 Step 3 (15): Legacy mode remains default and retains its existing loading path', () => {
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');
  const multiChartSrc = fs.readFileSync(
    'app-v2/src/features/charting-workspace/vela/VelaNativeMultiChart.tsx',
    'utf8'
  );
  assert.ok(multiChartSrc.includes('// Legacy Mode: A. In-Memory Handoff check'));
  assert.ok(multiChartSrc.includes('api.queryCandleRange'));
  assert.ok(multiChartSrc.includes('api.loadTimeframeDataset'));
});
