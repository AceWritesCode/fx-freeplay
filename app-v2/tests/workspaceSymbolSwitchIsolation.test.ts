import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import {
  initializeChartsWithCoordinator,
  syncLayoutTransitionWithCoordinator,
  syncSlotMarketsWithRuntime,
} from '../src/workspace/lifecycle/layoutCoordinatorSync.ts';
import type { ChartSlotState } from '../src/features/charting-workspace/types/workspace.ts';

function makeHandoff(symbol: string, timeframe: string, rangeEndMs = 1_699_992_000_000) {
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

function makeSlots(entries: Array<{ symbol: string; timeframe: string }>): ChartSlotState[] {
  return entries.map((e, idx) => ({
    id: idx,
    symbol: e.symbol,
    timeframe: e.timeframe,
    chartStyle: 'candles',
  }));
}

function createIsolationHarness(opts: {
  failSymbol?: string;
  loadDelayMs?: number;
} = {}) {
  const sentSubscriptions: string[][] = [];
  const deliveredByChart = new Map<string, Array<{ sourceSymbol?: string; close: number }>>();
  const blockedMismatches: string[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      sentSubscriptions.push([...symbols]);
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (opts.loadDelayMs) {
        await new Promise((r) => setTimeout(r, opts.loadDelayMs));
      }
      if (opts.failSymbol && symbol === opts.failSymbol) {
        return {
          ok: false,
          success: false,
          status: 'error',
          error_message: `Simulated load failure for ${symbol}`,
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

  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:/MT5/terminal64.exe',
  });

  const lc = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2h',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '2h', isActive: true },
      { symbol: 'EURUSD', timeframe: '2h', isActive: false },
    ],
  });

  const sc = new ChartSwitchCoordinator({
    lifecycle: lc,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: () => {},
      onFormingBar: (chartId, bar, source) => {
        const rec = lc.identity.getChart(chartId);
        if (!rec || (source?.symbol && source.symbol !== rec.symbol)) {
          blockedMismatches.push(`${chartId}:${rec?.symbol}!=${source?.symbol}`);
          return;
        }
        const arr = deliveredByChart.get(chartId) ?? [];
        arr.push({ sourceSymbol: source?.symbol, close: bar.close });
        deliveredByChart.set(chartId, arr);
      },
    },
  });

  const seedHead = (symbol: string, timeframe = '2h') => {
    mdm.aggregators.ingestServerHead({
      symbol,
      timeframe,
      latest_closed: { open_time_ms: 1_699_992_000_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
      forming: { open_time_ms: 1_699_999_200_000, open: 1.105, high: 1.106, low: 1.104, close: 1.105, tick_volume: 1 },
    });
  };

  return { mdm, lc, sc, sentSubscriptions, deliveredByChart, blockedMismatches, seedHead };
}

test('SymbolSwitchIsolation: two EURUSD/H2 charts -> switch Chart 2 to GBPUSD -> isolated live routing & switch back', async () => {
  const { mdm, lc, sc, deliveredByChart, blockedMismatches, seedHead } = createIsolationHarness();
  const lastDispatched = new Map<string, string>();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const [c1, c2] = lc.getSnapshot().charts;
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 2);

  // Switch Chart 2 via UI slot sync from EURUSD/2h -> GBPUSD/2h
  const slotsAfterSwitch = makeSlots([
    { symbol: 'EURUSD', timeframe: '2h' },
    { symbol: 'GBPUSD', timeframe: '2h' },
  ]);
  await syncSlotMarketsWithRuntime({
    slots: slotsAfterSwitch,
    activeSlotIndex: 1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  assert.equal(lc.identity.getActiveChartId(), c2.chartId);
  assert.equal(lc.identity.getChart(c2.chartId)?.symbol, 'GBPUSD');
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);
  assert.deepEqual(mdm.symbolStreams.getDesiredSymbols(), ['EURUSD', 'GBPUSD']);

  // Seed heads and emit ticks for BOTH EURUSD and GBPUSD
  seedHead('EURUSD', '2h');
  seedHead('GBPUSD', '2h');
  deliveredByChart.clear();

  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.0911, ask: 1.0913, spread: 2, digits: 5, time_msc: 1_699_999_210_000 },
    { symbol: 'GBPUSD', bid: 1.2755, ask: 1.2757, spread: 2, digits: 5, time_msc: 1_699_999_210_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));

  const c1Bars = deliveredByChart.get(c1.chartId) ?? [];
  const c2Bars = deliveredByChart.get(c2.chartId) ?? [];
  assert.ok(c1Bars.length >= 1);
  assert.ok(c2Bars.length >= 1);
  assert.ok(c1Bars.every((b) => b.sourceSymbol === 'EURUSD' && b.close === 1.0911));
  assert.ok(c2Bars.every((b) => b.sourceSymbol === 'GBPUSD' && b.close === 1.2755));
  assert.deepEqual(blockedMismatches, []);

  // Switch Chart 2 back to EURUSD/2h and verify shared stream refcounts
  await syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'EURUSD', timeframe: '2h' },
      { symbol: 'EURUSD', timeframe: '2h' },
    ]),
    activeSlotIndex: 1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 2);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.deepEqual(mdm.symbolStreams.getDesiredSymbols(), ['EURUSD']);

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('SymbolSwitchIsolation: change both charts independently to GBPUSD and USDJPY', async () => {
  const { mdm, lc, sc, deliveredByChart, seedHead } = createIsolationHarness();
  const lastDispatched = new Map<string, string>();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const [c1, c2] = lc.getSnapshot().charts;

  await syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'GBPUSD', timeframe: '2h' },
      { symbol: 'USDJPY', timeframe: '2h' },
    ]),
    activeSlotIndex: 0,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('USDJPY'), 1);

  seedHead('GBPUSD', '2h');
  seedHead('USDJPY', '2h');
  deliveredByChart.clear();

  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.09, ask: 1.0902, spread: 2, digits: 5, time_msc: 1_699_999_215_000 },
    { symbol: 'GBPUSD', bid: 1.281, ask: 1.2812, spread: 2, digits: 5, time_msc: 1_699_999_215_000 },
    { symbol: 'USDJPY', bid: 151.45, ask: 151.47, spread: 2, digits: 3, time_msc: 1_699_999_215_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));

  assert.ok((deliveredByChart.get(c1.chartId) ?? []).every((b) => b.sourceSymbol === 'GBPUSD' && b.close === 1.281));
  assert.ok((deliveredByChart.get(c2.chartId) ?? []).every((b) => b.sourceSymbol === 'USDJPY' && b.close === 151.45));

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('SymbolSwitchIsolation: rapid EURUSD -> GBPUSD -> USDJPY while ticks arrive commits only USDJPY with zero stale subscriptions', async () => {
  const { mdm, lc, sc, deliveredByChart, seedHead } = createIsolationHarness({ loadDelayMs: 5 });
  const lastDispatched = new Map<string, string>();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const [c1, c2] = lc.getSnapshot().charts;

  const p1 = syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'EURUSD', timeframe: '2h' },
      { symbol: 'GBPUSD', timeframe: '2h' },
    ]),
    activeSlotIndex: 1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  // Emit old & intermediate ticks mid-flight
  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.095, ask: 1.0952, spread: 2, digits: 5, time_msc: 1_699_999_220_000 },
    { symbol: 'GBPUSD', bid: 1.279, ask: 1.2792, spread: 2, digits: 5, time_msc: 1_699_999_220_000 },
  ]);

  const p2 = syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'EURUSD', timeframe: '2h' },
      { symbol: 'USDJPY', timeframe: '2h' },
    ]),
    activeSlotIndex: 1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  await Promise.all([p1, p2]);

  assert.equal(lc.identity.getChart(c2.chartId)?.symbol, 'USDJPY');
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('USDJPY'), 1);

  seedHead('EURUSD', '2h');
  seedHead('GBPUSD', '2h');
  seedHead('USDJPY', '2h');
  deliveredByChart.clear();

  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.096, ask: 1.0962, spread: 2, digits: 5, time_msc: 1_699_999_230_000 },
    { symbol: 'GBPUSD', bid: 1.288, ask: 1.2882, spread: 2, digits: 5, time_msc: 1_699_999_230_000 },
    { symbol: 'USDJPY', bid: 152.1, ask: 152.12, spread: 2, digits: 3, time_msc: 1_699_999_230_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));

  assert.ok((deliveredByChart.get(c1.chartId) ?? []).every((b) => b.sourceSymbol === 'EURUSD'));
  assert.ok((deliveredByChart.get(c2.chartId) ?? []).every((b) => b.sourceSymbol === 'USDJPY' && b.close === 152.1));

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('SymbolSwitchIsolation: failed switch rolls back cleanly without stale subscriptions and removed charts release all refs', async () => {
  const { mdm, lc, sc } = createIsolationHarness({ failSymbol: 'XAUUSD' });
  const lastDispatched = new Map<string, string>();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const [c1, c2] = lc.getSnapshot().charts;

  // Attempt failing switch on Chart 2 -> XAUUSD
  await syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'EURUSD', timeframe: '2h' },
      { symbol: 'XAUUSD', timeframe: '2h' },
    ]),
    activeSlotIndex: 1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });

  // Chart 2 must roll back to EURUSD and leave 0 XAUUSD consumers
  assert.equal(lc.identity.getChart(c2.chartId)?.symbol, 'EURUSD');
  assert.equal(mdm.symbolStreams.getChartConsumerCount('XAUUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 2);

  // Switch Chart 2 to GBPUSD, then reduce layout to 1 (removing Chart 2)
  await syncSlotMarketsWithRuntime({
    slots: makeSlots([
      { symbol: 'EURUSD', timeframe: '2h' },
      { symbol: 'GBPUSD', timeframe: '2h' },
    ]),
    activeSlotIndex: 0,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
    lastDispatchedMarketByChart: lastDispatched,
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);

  lc.identity.setActiveChart(c1.chartId);
  const red = await lc.selectLayout('1', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: red,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);
  assert.deepEqual(mdm.symbolStreams.getDesiredSymbols(), ['EURUSD']);

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});
