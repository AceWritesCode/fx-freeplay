import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';

function makeHandoff(symbol: string, timeframe: string, rangeEndMs = 60_000) {
  return {
    import_id: `stress_${symbol}_${timeframe}`,
    symbol,
    timeframe,
    candles: [{ open_time_ms: rangeEndMs, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 }],
    bar_count: 1,
    range_start_ms: rangeEndMs,
    range_end_ms: rangeEndMs,
  } as never;
}

test('Phase 7 Stress: 6 charts across shared/distinct pairs under rapid layout + switch cycles + 5k tick burst', async () => {
  const closedWrites: Array<{ symbol: string; timeframe: string; open_time_ms: number }> = [];
  const subCalls: string[][] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      subCalls.push(symbols);
      return { ok: true };
    },
    writeClosedCandle: async ({ symbol, timeframe, candle }) => {
      closedWrites.push({ symbol, timeframe, open_time_ms: candle.open_time_ms });
      return { ok: true };
    },
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff(symbol, timeframe),
    }),
    importTimeframe: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      cancelled: false,
      handoff: makeHandoff(symbol, timeframe, 180_000),
    }),
  });
  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:/mt5/terminal64.exe',
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
  });

  let formingDelivered = 0;
  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: () => {},
      onFormingBar: () => { formingDelivered += 1; },
    },
  });

  // Rapid 1 -> 6 -> 2 -> 4 -> 6 expansion/reduction cycles
  for (let i = 0; i < 5; i += 1) {
    await lifecycle.selectLayout('6');
    await lifecycle.selectLayout('2v');
    await lifecycle.selectLayout('4g');
  }
  await lifecycle.selectLayout('6');

  const charts = lifecycle.getSnapshot().charts;
  assert.equal(charts.length, 6);

  // Assign 2 shared pairs (EURUSD 1m x2, GBPUSD 5m x2) + 2 distinct pairs (XAUUSD 15m, USDJPY 1h)
  const targets = [
    { symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 },
    { symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 },
    { symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 },
    { symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 },
    { symbol: 'XAUUSD', timeframe: '15m', durationMs: 900_000 },
    { symbol: 'USDJPY', timeframe: '1h', durationMs: 3_600_000 },
  ];

  await Promise.all(
    charts.map((c, idx) =>
      coordinator.switchChart({
        chartId: c.chartId,
        symbol: targets[idx].symbol,
        timeframe: targets[idx].timeframe,
        durationMs: targets[idx].durationMs,
      })
    )
  );

  // 4 unique pairs, 4 unique symbol streams
  assert.equal(mdm.aggregators.getActivePairs().length, 4);
  assert.deepEqual(mdm.symbolStreams.getDesiredSymbols(), ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD']);

  for (const t of targets.slice(0, 4)) {
    mdm.aggregators.ingestServerHead({
      symbol: t.symbol,
      timeframe: t.timeframe,
      latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
      forming: { open_time_ms: 120_000, open: 1.105, high: 1.106, low: 1.104, close: 1.1055, tick_volume: 1 },
    });
  }

  // 5,000-tick burst on EURUSD
  const ticks = Array.from({ length: 5000 }, (_, i) => ({
    symbol: 'EURUSD',
    bid: 1.105 + (i % 20) * 0.0001,
    ask: 1.1052 + (i % 20) * 0.0001,
    spread: 2,
    digits: 5,
    time_msc: 120_000 + i,
  }));
  mdm.aggregators.ingestTicks(ticks);
  assert.ok(formingDelivered > 0);

  // Closed bar on EURUSD 1m (shared by 2 charts) produces exactly 1 DB write
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: '1m',
    closed_bar: { open_time_ms: 120_000, open: 1.105, high: 1.108, low: 1.104, close: 1.107, tick_volume: 50 },
    forming: { open_time_ms: 180_000, open: 1.107, high: 1.107, low: 1.107, close: 1.107, tick_volume: 1 },
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(closedWrites.length, 1);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
  assert.equal(mdm.aggregators.getActivePairs().length, 0);
});
