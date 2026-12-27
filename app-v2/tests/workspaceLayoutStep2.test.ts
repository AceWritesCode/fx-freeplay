import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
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

function createHarness(opts: { failSymbol?: string } = {}) {
  const sentSubscriptions: string[][] = [];
  const formingBarsByChart = new Map<string, Array<{ close: number; time: number }>>();

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      sentSubscriptions.push([...symbols]);
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (opts.failSymbol && symbol === opts.failSymbol) {
        return {
          ok: false,
          success: false,
          status: 'error',
          error_message: `Simulated historical failure for ${symbol}`,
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
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
  });

  const sc = new ChartSwitchCoordinator({
    lifecycle: lc,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: () => {},
      onFormingBar: (chartId, bar) => {
        const list = formingBarsByChart.get(chartId) ?? [];
        list.push({ close: bar.close, time: bar.time });
        formingBarsByChart.set(chartId, list);
      },
    },
  });

  return { mdm, lc, sc, sentSubscriptions, formingBarsByChart };
}

test('Step 2: single chart -> 2h -> 4g connects newly created charts without duplicate subscriptions', async () => {
  const { mdm, lc, sc, sentSubscriptions, formingBarsByChart } = createHarness();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);

  const r2 = await lc.selectLayout('2h', { syncSymbol: false });
  assert.equal(r2.ok, true);
  assert.equal(r2.createdChartIds.length, 1);

  await syncLayoutTransitionWithCoordinator({
    transitionResult: r2,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 2);
  // Single unique symbol stream sent once during initial bootstrap
  assert.deepEqual(sentSubscriptions, [['EURUSD']]);

  const r4 = await lc.selectLayout('4g', { syncSymbol: false });
  assert.equal(r4.ok, true);
  assert.equal(r4.createdChartIds.length, 2);

  await syncLayoutTransitionWithCoordinator({
    transitionResult: r4,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 4);
  assert.deepEqual(sentSubscriptions, [['EURUSD']]);

  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 1_700_000_040_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 1_700_000_100_000, open: 1.105, high: 1.106, low: 1.104, close: 1.105, tick_volume: 1 },
  });
  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.12, ask: 1.1202, spread: 2, digits: 5, time_msc: 1_700_000_100_500 },
  ]);
  await new Promise((r) => setTimeout(r, 30));

  const chartIds = lc.getSnapshot().charts.map((c) => c.chartId);
  assert.equal(chartIds.length, 4);
  for (const id of chartIds) {
    const bars = formingBarsByChart.get(id) ?? [];
    assert.ok(bars.length >= 1, `Expected forming bar for chart ${id}`);
    assert.equal(bars[bars.length - 1].close, 1.12);
  }

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('Step 2: different symbols and different timeframes for same symbol route independently', async () => {
  const { mdm, lc, sc, sentSubscriptions, formingBarsByChart } = createHarness();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  const r3 = await lc.selectLayout('3v', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r3,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  const charts = lc.getSnapshot().charts;
  assert.equal(charts.length, 3);
  // Chart 1: EURUSD 1m (existing), Chart 2: EURUSD 15m, Chart 3: GBPUSD 5m
  await sc.switchChart({
    chartId: charts[1].chartId,
    symbol: 'EURUSD',
    timeframe: '15m',
    durationMs: 900_000,
    brokerTimezone: 'Etc/UTC',
  });
  await sc.switchChart({
    chartId: charts[2].chartId,
    symbol: 'GBPUSD',
    timeframe: '5m',
    durationMs: 300_000,
    brokerTimezone: 'Etc/UTC',
  });

  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 2);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);
  assert.deepEqual(sentSubscriptions[sentSubscriptions.length - 1], ['EURUSD', 'GBPUSD']);

  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 1_700_000_040_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 1_700_000_100_000, open: 1.105, high: 1.106, low: 1.104, close: 1.105, tick_volume: 1 },
  });
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '15m',
    latest_closed: { open_time_ms: 1_699_999_200_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 1_700_000_100_000, open: 1.105, high: 1.106, low: 1.104, close: 1.105, tick_volume: 1 },
  });
  mdm.aggregators.ingestServerHead({
    symbol: 'GBPUSD',
    timeframe: '5m',
    latest_closed: { open_time_ms: 1_699_999_800_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 10 },
    forming: { open_time_ms: 1_700_000_100_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 1 },
  });
  mdm.aggregators.ingestTicks([
    { symbol: 'EURUSD', bid: 1.13, ask: 1.1302, spread: 2, digits: 5, time_msc: 1_700_000_105_000 },
    { symbol: 'GBPUSD', bid: 1.27, ask: 1.2702, spread: 2, digits: 5, time_msc: 1_700_000_105_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(formingBarsByChart.get(charts[0].chartId)?.slice(-1)[0]?.close, 1.13);
  assert.equal(formingBarsByChart.get(charts[1].chartId)?.slice(-1)[0]?.close, 1.13);
  assert.equal(formingBarsByChart.get(charts[2].chartId)?.slice(-1)[0]?.close, 1.27);

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('Step 2: repeated expand/reduce cleans up removed charts and releases streams without leaking consumers', async () => {
  const { mdm, lc, sc, formingBarsByChart } = createHarness();

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  // Expand to 2h and switch second chart to GBPUSD
  const r2 = await lc.selectLayout('2h', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r2,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const secondChartId = lc.getSnapshot().charts[1].chartId;
  await sc.switchChart({
    chartId: secondChartId,
    symbol: 'GBPUSD',
    timeframe: '5m',
    durationMs: 300_000,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);

  // Reduce back to 1 (active chart 0 is EURUSD)
  const r1 = await lc.selectLayout('1', { syncSymbol: false });
  assert.deepEqual(r1.removedChartIds, [secondChartId]);
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r1,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);
  assert.deepEqual(mdm.symbolStreams.getDesiredSymbols(), ['EURUSD']);

  const beforeBarsRemoved = formingBarsByChart.get(secondChartId)?.length ?? 0;
  mdm.aggregators.ingestTicks([
    { symbol: 'GBPUSD', bid: 1.29, ask: 1.2902, spread: 2, digits: 5, time_msc: 1_700_000_110_000 },
  ]);
  await new Promise((r) => setTimeout(r, 30));
  // Removed chart must not receive any new forming bars
  assert.equal(formingBarsByChart.get(secondChartId)?.length ?? 0, beforeBarsRemoved);

  // Re-expand to 4g and reduce to 1 again
  const r4 = await lc.selectLayout('4g', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r4,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 4);

  const r1Again = await lc.selectLayout('1', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r1Again,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});

test('Step 2: failed or cancelled chart initialization does not leak streams or consumers', async () => {
  const { mdm, lc, sc } = createHarness({ failSymbol: 'XAUUSD' });

  await initializeChartsWithCoordinator({
    charts: lc.getSnapshot().charts,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });

  // Cancelled transition result must do nothing
  const cancelledRes = await syncLayoutTransitionWithCoordinator({
    transitionResult: {
      ok: false,
      transitionId: 99,
      layoutType: '1',
      activeChartId: lc.getSnapshot().activeChartId,
      preservedChartIds: [],
      createdChartIds: ['nonexistent'],
      removedChartIds: [],
      cancelled: true,
    },
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  assert.deepEqual(cancelledRes, []);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);

  // Expand to 2h, then fail switching chart 2 to XAUUSD
  const r2 = await lc.selectLayout('2h', { syncSymbol: false });
  await syncLayoutTransitionWithCoordinator({
    transitionResult: r2,
    lifecycle: lc,
    switchCoord: sc,
    brokerTimezone: 'Etc/UTC',
  });
  const secondChartId = lc.getSnapshot().charts[1].chartId;
  const failSwitch = await sc.switchChart({
    chartId: secondChartId,
    symbol: 'XAUUSD',
    timeframe: '15m',
    durationMs: 900_000,
    brokerTimezone: 'Etc/UTC',
  });
  assert.equal(failSwitch.ok, false);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('XAUUSD'), 0);

  sc.dispose();
  lc.dispose();
  mdm.dispose();
});
