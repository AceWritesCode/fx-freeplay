import { performance } from 'node:perf_hooks';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import { ChartSwitchCoordinator } from '../src/workspace/lifecycle/ChartSwitchCoordinator.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';

const require = createRequire(import.meta.url);
const { runDataBridge, persistentDataBridge } = require('../electron/mt5DataHandler.cjs');

function makeHandoff(symbol: string, timeframe: string) {
  return {
    import_id: `bench_${symbol}_${timeframe}`,
    symbol,
    timeframe,
    candles: [{ open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 }],
    bar_count: 1,
    range_start_ms: 60_000,
    range_end_ms: 60_000,
  } as never;
}

async function main() {
  // 1. WorkspaceLifecycleController 1 -> 2 -> 4 -> 6 -> 1
  const lc = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true }],
  });

  const tExpandStart = performance.now();
  await lc.selectLayout('2v');
  await lc.selectLayout('4g');
  await lc.selectLayout('6');
  const tExpandMs = performance.now() - tExpandStart;

  const tReduceStart = performance.now();
  await lc.selectLayout('1');
  const tReduceMs = performance.now() - tReduceStart;
  lc.dispose();

  // 2. MarketDataManager + CandleAggregatorManager high-frequency tick throughput (10,000 ticks across 6 charts)
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff(symbol, timeframe),
    }),
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });
  mdm.symbolStreams.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });

  const lc6 = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '6',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2' },
      { symbol: 'XAUUSD', timeframe: '15m', preferredChartId: 'c3' },
      { symbol: 'USDJPY', timeframe: '1h', preferredChartId: 'c4' },
      { symbol: 'AUDUSD', timeframe: '1m', preferredChartId: 'c5' },
      { symbol: 'USDCAD', timeframe: '5m', preferredChartId: 'c6' },
    ],
  });
  const sc = new ChartSwitchCoordinator({
    lifecycle: lc6,
    marketData: mdm,
    renderAdapter: { loadChartDataset: () => {}, onFormingBar: () => {} },
  });

  const tSwitchStart = performance.now();
  for (const c of lc6.getSnapshot().charts) {
    await sc.switchChart({ chartId: c.chartId, symbol: c.symbol, timeframe: c.timeframe, durationMs: 60_000 });
  }
  const tSixSwitchesMs = performance.now() - tSwitchStart;

  for (const c of lc6.getSnapshot().charts) {
    mdm.aggregators.ingestServerHead({
      symbol: c.symbol,
      timeframe: c.timeframe,
      latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
      forming: { open_time_ms: 120_000, open: 1.105, high: 1.106, low: 1.104, close: 1.1055, tick_volume: 1 },
    });
  }

  const ticks = Array.from({ length: 10_000 }, (_, i) => ({
    symbol: 'EURUSD',
    bid: 1.105 + (i % 50) * 0.0001,
    ask: 1.1052 + (i % 50) * 0.0001,
    spread: 2,
    digits: 5,
    time_msc: 120_000 + i,
  }));

  const tTickStart = performance.now();
  mdm.aggregators.ingestTicks(ticks);
  const tTick10kMs = performance.now() - tTickStart;

  sc.dispose();
  lc6.dispose();
  mdm.dispose();

  // 3. Real Python one-shot runDataBridge benchmark (10 sequential calls)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-p7-bench-'));
  const tBridgeStart = performance.now();
  for (let i = 0; i < 10; i += 1) {
    await runDataBridge({ cmd: 'resolve_timeframe', timeframe: '15m', data_root: tmpDir });
  }
  const tBridge10Ms = performance.now() - tBridgeStart;
  await persistentDataBridge.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(JSON.stringify({
    expand_1_2_4_6_ms: Number(tExpandMs.toFixed(3)),
    reduce_6_1_ms: Number(tReduceMs.toFixed(3)),
    six_chart_switches_mocked_ms: Number(tSixSwitchesMs.toFixed(3)),
    ingest_10k_ticks_6_pairs_ms: Number(tTick10kMs.toFixed(3)),
    oneshot_python_10_calls_ms: Number(tBridge10Ms.toFixed(3)),
    oneshot_python_avg_ms: Number((tBridge10Ms / 10).toFixed(3)),
    heap_used_mb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
  }, null, 2));
}

void main();
