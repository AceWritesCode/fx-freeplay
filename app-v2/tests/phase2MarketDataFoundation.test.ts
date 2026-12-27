import test from 'node:test';
import assert from 'node:assert/strict';
import type { OHLCV } from '@luxalgo/vela';
import { SymbolStreamManager } from '../src/workspace/market-data/SymbolStreamManager.ts';
import { CandleAggregatorManager } from '../src/workspace/market-data/CandleAggregatorManager.ts';
import { HistoricalDataManager } from '../src/workspace/data-sync/HistoricalDataManager.ts';
import { GapRecoveryManager } from '../src/workspace/data-sync/GapRecoveryManager.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';

test('SymbolStreamManager deduplicates across charts/timeframes and ref-counts cleanup with watchlist', async () => {
  const sent: Array<{ symbols: string[]; exePath: string | null }> = [];
  const mgr = new SymbolStreamManager(async (params) => {
    sent.push(params);
    return { ok: true };
  });

  mgr.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });
  mgr.acquireChartSymbol('chart-1', 'EURUSD');
  mgr.acquireChartSymbol('chart-2', 'EURUSD');
  mgr.acquireChartSymbol('chart-3', 'GBPUSD');
  mgr.setWatchlistSymbols(true, ['EURUSD', 'XAUUSD']);

  await mgr.reconcile();
  assert.deepEqual(sent.at(-1)?.symbols, ['EURUSD', 'GBPUSD', 'XAUUSD']);

  // No-op reconcile does not resend
  await mgr.reconcile();
  assert.equal(sent.length, 1);

  // Removing chart-1 keeps EURUSD (chart-2 + watchlist still need it)
  mgr.releaseChartAll('chart-1');
  await mgr.reconcile();
  assert.equal(sent.length, 1);

  // Removing chart-3 removes GBPUSD, while EURUSD remains via chart-2 and XAUUSD via watchlist
  mgr.releaseChartAll('chart-3');
  await mgr.reconcile();
  assert.deepEqual(sent.at(-1)?.symbols, ['EURUSD', 'XAUUSD']);

  // Hiding watchlist + releasing chart-2 clears all subscriptions
  mgr.setWatchlistSymbols(false, ['EURUSD', 'XAUUSD']);
  mgr.releaseChartAll('chart-2');
  await mgr.reconcile();
  assert.deepEqual(sent.at(-1)?.symbols, []);

  mgr.dispose();
});

test('CandleAggregatorManager shares 1 aggregator per (symbol, timeframe), fans out to multiple consumers, and persists once', async () => {
  const writes: Array<{ symbol: string; timeframe: string; open_time_ms: number }> = [];
  const headSyncs: Array<Array<{ symbol: string; timeframe: string }>> = [];

  const agg = new CandleAggregatorManager({
    writeClosedCandle: async ({ symbol, timeframe, candle }) => {
      writes.push({ symbol, timeframe, open_time_ms: candle.open_time_ms });
      return { ok: true };
    },
    syncHeadStreams: async ({ streams }) => {
      headSyncs.push(streams);
      return { ok: true };
    },
  });

  const c1Bars: OHLCV[] = [];
  const c2Bars: OHLCV[] = [];

  const detach1 = agg.attachConsumer(
    { symbol: 'EURUSD', timeframe: '1m' },
    { durationMs: 60_000, lastHistoricalClosedMs: 60_000 },
    { chartId: 'chart-1', onFormingBar: (b) => c1Bars.push(b) }
  );
  const detach2 = agg.attachConsumer(
    { symbol: 'EURUSD', timeframe: '1m' },
    { durationMs: 60_000, lastHistoricalClosedMs: 60_000 },
    { chartId: 'chart-2', onFormingBar: (b) => c2Bars.push(b) }
  );

  // Only one pair created -> one head sync
  assert.equal(agg.getActivePairs().length, 1);
  assert.equal(headSyncs.length, 1);

  // Seed forming bar at 120_000
  agg.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.101, low: 1.099, close: 1.1005, tick_volume: 10 },
    forming: { open_time_ms: 120_000, open: 1.1005, high: 1.1005, low: 1.1005, close: 1.1005, tick_volume: 1 },
  });

  assert.equal(c1Bars.length, 1);
  assert.equal(c2Bars.length, 1);

  // Shared tick updates both consumers
  agg.ingestTicks([{ symbol: 'EURUSD', bid: 1.102, ask: 1.1022, spread: 2, digits: 5, time_msc: 125_000 }]);
  assert.equal(c1Bars.at(-1)?.close, 1.102);
  assert.equal(c2Bars.at(-1)?.close, 1.102);

  // Rollover persists closed candle ONCE
  agg.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: '1m',
    closed_bar: { open_time_ms: 120_000, open: 1.1005, high: 1.102, low: 1.1005, close: 1.1015, tick_volume: 15 },
    forming: { open_time_ms: 180_000, open: 1.1015, high: 1.1015, low: 1.1015, close: 1.1015, tick_volume: 1 },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].open_time_ms, 120_000);

  // Detaching chart-1 keeps pair alive for chart-2; detaching chart-2 cleans up
  detach1();
  assert.equal(agg.getActivePairs().length, 1);
  detach2();
  assert.equal(agg.getActivePairs().length, 0);

  agg.dispose();
});

test('CandleAggregatorManager retries failed closed-candle writes and GapRecoveryManager retries failed gap recovery', async () => {
  let writeAttempts = 0;
  let recoverAttempts = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => {
      writeAttempts += 1;
      if (writeAttempts === 1) {
        return { ok: false, error_message: 'SQLITE_BUSY' };
      }
      return { ok: true };
    },
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: null as never }),
    importTimeframe: async ({ symbol, timeframe }) => {
      recoverAttempts += 1;
      if (recoverAttempts === 1) {
        return { ok: false, success: false, cancelled: false, error_message: 'MT5 temporarily disconnected' };
      }
      return {
        ok: true,
        success: true,
        cancelled: false,
        handoff: {
          import_id: 'rec_1',
          symbol,
          timeframe,
          candles: [],
          bar_count: 10,
          range_start_ms: 60_000,
          range_end_ms: 660_000,
        } as never,
      };
    },
  });

  const statuses: string[] = [];
  mdm.aggregators.attachConsumer(
    { symbol: 'GBPUSD', timeframe: '5m' },
    { durationMs: 300_000, lastHistoricalClosedMs: 60_000 },
    {
      chartId: 'c2',
      onFormingBar: () => {},
      onStatusChange: (s) => statuses.push(s),
    }
  );

  // Continuous closed bar fails write (SQLITE_BUSY) and enters retry queue
  mdm.aggregators.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: '5m',
    closed_bar: { open_time_ms: 360_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 50 },
    forming: { open_time_ms: 660_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 2 },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writeAttempts, 1);

  // Reconnect head with a gap (latest_closed=960_000 vs lastHistoricalClosedMs=360_000)
  // Post-gap candle must NOT persist; first recovery fails -> guard must NOT lock out retry!
  mdm.aggregators.ingestServerHead({
    symbol: 'GBPUSD',
    timeframe: '5m',
    latest_closed: { open_time_ms: 960_000, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 50 },
    forming: { open_time_ms: 1_260_000, open: 1.255, high: 1.256, low: 1.254, close: 1.255, tick_volume: 2 },
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(recoverAttempts, 1);
  assert.equal(writeAttempts, 1);
  assert.ok(statuses.includes('stale'));

  // Second recovery with same headTimestampMs must retry and succeed
  const rec2 = await mdm.gapRecovery.recoverPair({
    symbol: 'GBPUSD',
    timeframe: '5m',
    reason: 'reconnect',
    headTimestampMs: 960_000,
  });
  assert.equal(rec2.ok, true);
  assert.equal(recoverAttempts, 2);
  mdm.aggregators.completeRecovery({
    symbol: 'GBPUSD',
    timeframe: '5m',
    lastHistoricalClosedMs: rec2.lastHistoricalClosedMs,
  });

  // Next closed candle drains the retry queue (both queued + new bar written)
  mdm.aggregators.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: '5m',
    closed_bar: { open_time_ms: 960_000, open: 1.255, high: 1.257, low: 1.253, close: 1.256, tick_volume: 40 },
    forming: { open_time_ms: 1_260_000, open: 1.256, high: 1.256, low: 1.256, close: 1.256, tick_volume: 1 },
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(writeAttempts, 3); // 1 failed + 1 new + 1 retried from queue

  mdm.dispose();
});

test('HistoricalDataManager deduplicates concurrent verifications and respects AbortSignal', async () => {
  let loadCalls = 0;
  const hdm = new HistoricalDataManager({
    loadDataset: async ({ symbol, timeframe }) => {
      loadCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return {
        ok: true,
        status: 'ready',
        handoff: {
          import_id: 'imp_1',
          symbol,
          timeframe,
          candles: [{ open_time_ms: 60_000, open: 1, high: 1, low: 1, close: 1, tick_volume: 1 }],
          bar_count: 1,
          range_start_ms: 60_000,
          range_end_ms: 60_000,
        } as never,
      };
    },
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
  });

  const [r1, r2] = await Promise.all([
    hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: '15m' }),
    hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: '15m' }),
  ]);

  assert.equal(loadCalls, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.lastHistoricalClosedMs, 60_000);

  const ac = new AbortController();
  ac.abort();
  const abortedRes = await hdm.verifyAndLoadPair(
    { symbol: 'GBPUSD', timeframe: '15m' },
    { signal: ac.signal }
  );
  assert.equal(abortedRes.ok, false);
});

test('SymbolStreamManager retries failed reconcile instead of caching unsent state', async () => {
  let attempts = 0;
  const mgr = new SymbolStreamManager(async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error('IPC channel failed');
    }
    return { ok: true };
  });

  mgr.setConnectionContext({ isConnected: true, isActiveView: true, exePath: 'C:/mt5/terminal64.exe' });
  mgr.acquireChartSymbol('chart-1', 'EURUSD');

  await assert.rejects(() => mgr.reconcile(), /IPC channel failed/);
  await mgr.reconcile();
  assert.equal(attempts, 2);

  mgr.dispose();
});
