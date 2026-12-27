import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getArchitectureHandoffEpoch,
  getWorkspaceArchitectureMode,
  subscribeWorkspaceArchitectureMode,
  switchWorkspaceArchitectureMode,
} from '../src/workspace/architectureMode.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import type { ChartMode } from '../src/workspace/contracts.ts';

function makeHandoff(symbol: string, timeframe: string, rangeEndMs = 60_000) {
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

test('Phase 6: architecture mode defaults to legacy and performs exclusive freeze-drain handoff and rollback', async () => {
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');
  const events: string[] = [];
  const unsub = subscribeWorkspaceArchitectureMode((m) => events.push(`mode:${m}`));
  const startEpoch = getArchitectureHandoffEpoch();

  const resNew = await switchWorkspaceArchitectureMode('new', {
    persist: false,
    freezeAndDrainOutgoing: async () => {
      events.push('drained:legacy');
    },
  });
  assert.equal(resNew.mode, 'new');
  assert.equal(resNew.epoch, startEpoch + 1);
  assert.equal(getWorkspaceArchitectureMode(), 'new');
  assert.deepEqual(events, ['drained:legacy', 'mode:new']);

  const resLegacy = await switchWorkspaceArchitectureMode('legacy', {
    persist: false,
    freezeAndDrainOutgoing: async () => {
      events.push('drained:new');
    },
  });
  assert.equal(resLegacy.mode, 'legacy');
  assert.equal(resLegacy.epoch, startEpoch + 2);
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');
  assert.deepEqual(events, ['drained:legacy', 'mode:new', 'drained:new', 'mode:legacy']);

  unsub();
});

for (const mode of ['custom', 'vela_native'] as ChartMode[]) {
  test(`Phase 6 (${mode}): end-to-end layout expansion, reduction, shared streams, recovery, and rollover`, async () => {
    const subHistory: string[][] = [];
    const closedWrites: number[] = [];
    const rolloverCalls: Array<{ symbol: string; timeframe: string }> = [];
    let recoverCalls = 0;

    const mdm = new MarketDataManager({
      sendSubscriptions: async ({ symbols }) => {
        subHistory.push(symbols);
        return { ok: true };
      },
      writeClosedCandle: async ({ candle }) => {
        closedWrites.push(candle.open_time_ms);
        return { ok: true };
      },
      loadDataset: async ({ symbol, timeframe }) => ({
        ok: true,
        status: 'ready',
        handoff: makeHandoff(symbol, timeframe),
      }),
      importTimeframe: async ({ symbol, timeframe }) => {
        recoverCalls += 1;
        return {
          ok: true,
          success: true,
          cancelled: false,
          handoff: makeHandoff(symbol, timeframe, 180_000),
        };
      },
      syncHeadStreams: async () => ({ ok: true }),
    });
    mdm.symbolStreams.setConnectionContext({
      isConnected: true,
      isActiveView: true,
      exePath: 'C:/mt5/terminal64.exe',
    });

    const lifecycle = new WorkspaceLifecycleController({
      mode,
      initialLayout: '1',
      initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
    });

    const coordinator = new ChartSwitchCoordinator({
      lifecycle,
      marketData: mdm,
      renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
    });

    // 1. Single chart attach
    assert.equal((await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 })).ok, true);

    // 2. Expand 1 -> 4g without Sync Symbol
    const exp = await lifecycle.selectLayout('4g', { syncSymbol: false });
    assert.equal(exp.ok, true);
    assert.deepEqual(exp.preservedChartIds, ['c1']);
    const charts4 = lifecycle.getSnapshot().charts;
    assert.equal(charts4.length, 4);

    // Attach remaining 3 charts (sharing EURUSD 1m, then switch chart 3 to GBPUSD 5m)
    for (const c of charts4.slice(1)) {
      await coordinator.switchChart({ chartId: c.chartId, symbol: c.symbol, timeframe: c.timeframe, durationMs: 60_000 });
    }
    const c3Id = charts4[2].chartId;
    await coordinator.switchChart({ chartId: c3Id, symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
    assert.deepEqual(subHistory.at(-1), ['EURUSD', 'GBPUSD']);

    // 3. Reduce 4g -> 1 with chart 3 (GBPUSD 5m) active
    lifecycle.setActiveChart(c3Id);
    const red = await lifecycle.selectLayout('1', { syncSymbol: false });
    assert.equal(red.ok, true);
    assert.deepEqual(red.preservedChartIds, [c3Id]);
    assert.equal(lifecycle.getSnapshot().charts[0].symbol, 'GBPUSD');

    // 4. Gap recovery on reconnect
    mdm.aggregators.ingestServerHead({
      symbol: 'GBPUSD',
      timeframe: '5m',
      latest_closed: { open_time_ms: 600_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 10 },
      forming: { open_time_ms: 900_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 1 },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(recoverCalls, 1);

    // 5. Quiet-market rollover triggers head sync without fabricating OHLC
    const { CandleAggregatorManager } = await import('../src/workspace/market-data/CandleAggregatorManager.ts');
    const aggRoll = new CandleAggregatorManager({
      writeClosedCandle: async ({ candle }) => {
        closedWrites.push(candle.open_time_ms);
        return { ok: true };
      },
      requestRolloverHeadSync: (pair) => {
        rolloverCalls.push(pair);
      },
    });
    aggRoll.attachConsumer(
      { symbol: 'GBPUSD', timeframe: '1m' },
      { durationMs: 60_000, lastHistoricalClosedMs: 60_000, brokerTimezone: 'UTC' },
      { chartId: c3Id, onFormingBar: () => {} }
    );
    aggRoll.ingestServerHead({
      symbol: 'GBPUSD',
      timeframe: '1m',
      latest_closed: { open_time_ms: 60_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 10 },
      forming: { open_time_ms: 120_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 1 },
    });
    await aggRoll.reconcileElapsedBoundaries(180_000);
    assert.deepEqual(rolloverCalls, [{ symbol: 'GBPUSD', timeframe: '1m' }]);

    aggRoll.dispose();
    coordinator.dispose();
    lifecycle.dispose();
    mdm.dispose();
  });
}

test('Phase 6 Review: failed handoff cleanup never activates incoming mode and repeated switches serialize cleanly', async () => {
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');

  // Failed freezeAndDrainOutgoing must reject and leave mode in 'legacy'
  await assert.rejects(
    () =>
      switchWorkspaceArchitectureMode('new', {
        persist: false,
        freezeAndDrainOutgoing: async () => {
          throw new Error('Drain failed');
        },
      }),
    /Drain failed/
  );
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');

  // Repeated overlapping switches serialize cleanly: legacy -> new -> legacy -> new -> legacy
  const p1 = switchWorkspaceArchitectureMode('new', { persist: false });
  const p2 = switchWorkspaceArchitectureMode('legacy', { persist: false });
  const p3 = switchWorkspaceArchitectureMode('new', { persist: false });
  const p4 = switchWorkspaceArchitectureMode('legacy', { persist: false });

  const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
  assert.ok(r1.epoch < r2.epoch && r2.epoch < r3.epoch && r3.epoch < r4.epoch);
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');
});

test('Phase 6 Review: MT5 disconnect clears subscriptions and reconnect restores exact deduplicated symbols without duplicate writes', async () => {
  const subHistory: string[][] = [];
  const closedWrites: number[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      subHistory.push(symbols);
      return { ok: true };
    },
    writeClosedCandle: async ({ candle }) => {
      closedWrites.push(candle.open_time_ms);
      return { ok: true };
    },
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff(symbol, timeframe),
    }),
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:/mt5/terminal64.exe',
  });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2' },
    ],
  });
  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 });
  await coordinator.switchChart({ chartId: 'c2', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.deepEqual(subHistory.at(-1), ['EURUSD', 'GBPUSD']);

  // Disconnect clears subscriptions
  mdm.symbolStreams.setConnectionContext({ isConnected: false, isActiveView: true, exePath: null });
  await mdm.symbolStreams.reconcile();
  assert.deepEqual(subHistory.at(-1), []);

  // Reconnect restores exact deduplicated symbols
  mdm.symbolStreams.setConnectionContext({
    isConnected: true,
    isActiveView: true,
    exePath: 'C:/mt5/terminal64.exe',
  });
  await mdm.symbolStreams.reconcile();
  assert.deepEqual(subHistory.at(-1), ['EURUSD', 'GBPUSD']);

  // Closed bar persists once
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 120_000, open: 1.105, high: 1.106, low: 1.104, close: 1.1055, tick_volume: 1 },
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: '1m',
    closed_bar: { open_time_ms: 120_000, open: 1.105, high: 1.107, low: 1.104, close: 1.106, tick_volume: 8 },
    forming: { open_time_ms: 180_000, open: 1.106, high: 1.106, low: 1.106, close: 1.106, tick_volume: 1 },
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(closedWrites, [120_000]);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});
