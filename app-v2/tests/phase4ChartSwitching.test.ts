import test from 'node:test';
import assert from 'node:assert/strict';
import type { OHLCV } from '@luxalgo/vela';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';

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

test('Phase 4: same-symbol timeframe switch keeps symbol stream and reuses shared target aggregator', async () => {
  const subCalls: string[][] = [];
  const loadedDatasets: Array<{ chartId: string; symbol: string; timeframe: string }> = [];
  const formingByChart = new Map<string, OHLCV[]>();
  const closedWrites: Array<{ symbol: string; timeframe: string; open_time_ms: number }> = [];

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
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'EURUSD', timeframe: '5m', preferredChartId: 'c2' },
    ],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: ({ chartId, symbol, timeframe }) => {
        loadedDatasets.push({ chartId, symbol, timeframe });
      },
      onFormingBar: (chartId, bar) => {
        const list = formingByChart.get(chartId) ?? [];
        list.push(bar);
        formingByChart.set(chartId, list);
      },
    },
  });

  // Initial attach for both charts
  assert.equal((await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 })).ok, true);
  assert.equal((await coordinator.switchChart({ chartId: 'c2', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000 })).ok, true);
  const subCountBeforeTfSwitch = subCalls.length;

  // Switch c1 from 1m -> 5m (same symbol, target aggregator already used by c2!)
  const sw = await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000 });
  assert.equal(sw.ok, true);
  assert.equal(sw.stage, 'ready');
  assert.equal(subCalls.length, subCountBeforeTfSwitch); // No extra symbol subscription call!
  assert.equal(mdm.aggregators.getActivePairs().length, 1); // Only EURUSD 5m remains!
  assert.deepEqual(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: '5m' })?.consumerIds.sort(), ['c1', 'c2']);

  // Closed bar produces 1 write across both consumers
  mdm.aggregators.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '5m',
    latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 300_000, open: 1.105, high: 1.106, low: 1.104, close: 1.1055, tick_volume: 2 },
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: '5m',
    closed_bar: { open_time_ms: 300_000, open: 1.105, high: 1.107, low: 1.104, close: 1.106, tick_volume: 8 },
    forming: { open_time_ms: 600_000, open: 1.106, high: 1.106, low: 1.106, close: 1.106, tick_volume: 1 },
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(closedWrites.length, 1);
  assert.equal(formingByChart.get('c1')?.at(-1)?.time, 600_000);
  assert.equal(formingByChart.get('c2')?.at(-1)?.time, 600_000);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4: symbol switch preserves shared old stream and releases old stream only when last consumer leaves', async () => {
  const subHistory: string[][] = [];
  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      subHistory.push(symbols);
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff(symbol, timeframe),
    }),
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '5m', preferredChartId: 'c1', isActive: true },
      { symbol: 'EURUSD', timeframe: '5m', preferredChartId: 'c2' },
    ],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000 });
  await coordinator.switchChart({ chartId: 'c2', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000 });

  // Switch c1 to GBPUSD -> EURUSD must stay subscribed because c2 still uses it
  await coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.deepEqual(subHistory.at(-1), ['EURUSD', 'GBPUSD']);

  // Switch c2 to XAUUSD -> EURUSD has 0 consumers left and is released
  await coordinator.switchChart({ chartId: 'c2', symbol: 'XAUUSD', timeframe: '5m', durationMs: 300_000 });
  assert.deepEqual(subHistory.at(-1), ['GBPUSD', 'XAUUSD']);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4: deduplicates concurrent switches to same target pair and cancels chart removed mid-switch without cancelling shared load', async () => {
  let loadCount = 0;
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      loadCount += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true, status: 'ready', handoff: makeHandoff(symbol, timeframe) };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c2' },
    ],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  // Both c1 and c2 switch to GBPUSD 15m simultaneously; c2 is removed mid-switch via 2v -> 1 reduction
  const p1 = coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '15m', durationMs: 900_000 });
  const p2 = coordinator.switchChart({ chartId: 'c2', symbol: 'GBPUSD', timeframe: '15m', durationMs: 900_000 });

  await new Promise((r) => setTimeout(r, 5));
  await lifecycle.selectLayout('1'); // Removes c2 while c1 & c2 share the GBPUSD 15m load!

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(loadCount, 1); // Shared historical verification ran once!
  assert.equal(r1.ok, true);
  assert.equal(r2.cancelled, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'GBPUSD');
  assert.deepEqual(mdm.aggregators.getPairState({ symbol: 'GBPUSD', timeframe: '15m' })?.consumerIds, ['c1']);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4: rapid successive switch requests commit only final target', async () => {
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true, status: 'ready', handoff: makeHandoff(symbol, timeframe) };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  const p1 = coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000 });
  const p2 = coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '15m', durationMs: 900_000 });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.cancelled, true);
  assert.equal(r2.ok, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'GBPUSD');
  assert.equal(lifecycle.identity.getChart('c1')?.timeframe, '15m');

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4: failures at verifying_history, attaching, and loading_chart roll back cleanly and support retry', async () => {
  let failHistory = false;
  let failSub = false;
  let failRender = false;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => {
      if (failSub) throw new Error('MT5 disconnected');
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (failHistory && symbol === 'GBPUSD') {
        return { ok: false, status: 'error', error_message: 'DB history missing' };
      }
      return { ok: true, status: 'ready', handoff: makeHandoff(symbol, timeframe) };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: {
      loadChartDataset: ({ symbol }) => {
        if (failRender && symbol === 'GBPUSD') {
          throw new Error('Vela render failed');
        }
      },
      onFormingBar: () => {},
    },
  });

  // Initial valid state
  await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 });

  // 1. Failure at verifying_history -> rolls back to EURUSD 1m
  failHistory = true;
  const errHist = await coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.equal(errHist.ok, false);
  assert.equal(errHist.rolledBack, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'EURUSD');
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: '1m' })?.consumerIds[0], 'c1');
  failHistory = false;

  // 2. Failure at attaching (MT5 disconnect) -> rolls back
  failSub = true;
  const errSub = await coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.equal(errSub.ok, false);
  assert.equal(errSub.rolledBack, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'EURUSD');
  failSub = false;

  // 3. Failure at loading_chart -> rolls back
  failRender = true;
  const errRender = await coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.equal(errRender.ok, false);
  assert.equal(errRender.rolledBack, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'EURUSD');
  failRender = false;

  // 4. Retry succeeds
  const retryRes = await coordinator.retryLastSwitch('c1');
  assert.equal(retryRes.ok, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'GBPUSD');
  assert.equal(lifecycle.identity.getChart('c1')?.timeframe, '5m');

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4 Review: initial attach failure does not fabricate unverified consumer and cleanup reconcile failure does not roll back committed switch', async () => {
  let failHistory = true;
  let failCleanupReconcile = false;

  const mdm = new MarketDataManager({
    sendSubscriptions: async ({ symbols }) => {
      if (failCleanupReconcile && symbols.length === 1 && symbols[0] === 'GBPUSD') {
        throw new Error('Transient cleanup IPC error');
      }
      return { ok: true };
    },
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      if (failHistory) {
        return { ok: false, status: 'error', error_message: 'Missing initial history' };
      }
      return { ok: true, status: 'ready', handoff: makeHandoff(symbol, timeframe) };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  // Initial attach fails -> must NOT attach to EURUSD 1m or acquire EURUSD stream
  const rInitFail = await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 });
  assert.equal(rInitFail.ok, false);
  assert.equal(rInitFail.rolledBack, false);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 0);
  assert.equal(mdm.aggregators.getActivePairs().length, 0);

  // Now succeed initial attach
  failHistory = false;
  assert.equal((await coordinator.switchChart({ chartId: 'c1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000 })).ok, true);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 1);

  // Switch to GBPUSD where post-commit old-symbol cleanup reconcile throws -> switch stays committed, EURUSD refcount is 0
  failCleanupReconcile = true;
  const rSwitch = await coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  assert.equal(rSwitch.ok, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'GBPUSD');
  assert.equal(mdm.symbolStreams.getChartConsumerCount('EURUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 1);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});

test('Phase 4 Review: concurrent switches to different symbols and stale completion cannot overwrite newer commit', async () => {
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => {
      const delay = symbol === 'GBPUSD' ? 35 : 5;
      await new Promise((r) => setTimeout(r, delay));
      return { ok: true, status: 'ready', handoff: makeHandoff(symbol, timeframe) };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lifecycle = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c2' },
    ],
  });

  const coordinator = new ChartSwitchCoordinator({
    lifecycle,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  // c1 starts slow switch to GBPUSD, then immediately switches to XAUUSD; c2 switches to USDJPY
  const p1Slow = coordinator.switchChart({ chartId: 'c1', symbol: 'GBPUSD', timeframe: '5m', durationMs: 300_000 });
  const p1Fast = coordinator.switchChart({ chartId: 'c1', symbol: 'XAUUSD', timeframe: '15m', durationMs: 900_000 });
  const p2 = coordinator.switchChart({ chartId: 'c2', symbol: 'USDJPY', timeframe: '1h', durationMs: 3_600_000 });

  const [r1Slow, r1Fast, r2] = await Promise.all([p1Slow, p1Fast, p2]);
  assert.equal(r1Slow.cancelled, true);
  assert.equal(r1Fast.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(lifecycle.identity.getChart('c1')?.symbol, 'XAUUSD');
  assert.equal(lifecycle.identity.getChart('c2')?.symbol, 'USDJPY');
  assert.equal(mdm.symbolStreams.getChartConsumerCount('GBPUSD'), 0);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('XAUUSD'), 1);
  assert.equal(mdm.symbolStreams.getChartConsumerCount('USDJPY'), 1);

  coordinator.dispose();
  lifecycle.dispose();
  mdm.dispose();
});
