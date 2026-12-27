import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SingleChartCandleState,
  deduplicateChartPairs,
} from '../src/features/charting-workspace/live/candleAggregator.ts';
import {
  deduplicatedDatasetLoad,
  serializedTimeframeImport,
} from '../src/features/charting-workspace/live/datasetSyncCoordinator.ts';

describe('Multi-Chart Live Stream & Sync Coordination', () => {
  it('deduplicates identical (symbol, timeframe) pairs while preserving separate timeframes', () => {
    const pairs = deduplicateChartPairs([
      { chartId: 'slot-0', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000, lastHistoricalClosedMs: 1000 },
      { chartId: 'slot-1', symbol: 'EURUSD', timeframe: '1m', durationMs: 60_000, lastHistoricalClosedMs: 2000 },
      { chartId: 'slot-2', symbol: 'EURUSD', timeframe: '5m', durationMs: 300_000, lastHistoricalClosedMs: 1500 },
      { chartId: 'slot-3', symbol: 'GBPUSD', timeframe: '15m', durationMs: 900_000, lastHistoricalClosedMs: 1500 },
      { chartId: 'slot-4', symbol: 'XAUUSD', timeframe: '5m', durationMs: 300_000, lastHistoricalClosedMs: 1500, isSyncing: true },
    ]);

    assert.equal(pairs.length, 3);
    const eurusd1m = pairs.find((p) => p.key === 'EURUSD::1m');
    assert.deepEqual(eurusd1m?.chartIds, ['slot-0', 'slot-1']);
    assert.equal(eurusd1m?.lastHistoricalClosedMs, 2000);
  });

  it('maintains independent forming candle states for same symbol on different timeframes', () => {
    const baseMs = 1_700_000_100_000; // aligned to both 1m and 5m
    const s1m = new SingleChartCandleState('EURUSD', '1m', 60_000, baseMs - 60_000);
    const s5m = new SingleChartCandleState('EURUSD', '5m', 300_000, baseMs - 300_000);

    s1m.seedFromServerHead(null, {
      open_time_ms: baseMs,
      open: 1.1000,
      high: 1.1002,
      low: 1.0999,
      close: 1.1001,
      tick_volume: 5,
    });
    s5m.seedFromServerHead(null, {
      open_time_ms: baseMs,
      open: 1.0995,
      high: 1.1002,
      low: 1.0994,
      close: 1.1001,
      tick_volume: 50,
    });

    const b1m = s1m.applyFallbackTick(1.1008, baseMs + 20_000);
    const b5m = s5m.applyFallbackTick(1.1008, baseMs + 20_000);

    assert.equal(b1m?.open, 1.1000);
    assert.equal(b1m?.high, 1.1008);
    assert.equal(b5m?.open, 1.0995);
    assert.equal(b5m?.high, 1.1008);
  });

  it('deduplicates concurrent dataset loads and serializes missing-data imports', async () => {
    let loadCalls = 0;
    const p1 = deduplicatedDatasetLoad('EURUSD', '1m', async () => {
      loadCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return 'ok';
    });
    const p2 = deduplicatedDatasetLoad('EURUSD', '1m', async () => {
      loadCalls += 1;
      return 'should-not-run';
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(loadCalls, 1);
    assert.equal(r1, 'ok');
    assert.equal(r2, 'ok');

    const order: string[] = [];
    const imp1 = serializedTimeframeImport('EURUSD', '5m', async () => {
      order.push('start:5m');
      await new Promise((r) => setTimeout(r, 25));
      order.push('end:5m');
      return '5m';
    });
    const imp2 = serializedTimeframeImport('GBPUSD', '15m', async () => {
      order.push('start:15m');
      await new Promise((r) => setTimeout(r, 10));
      order.push('end:15m');
      return '15m';
    });
    await Promise.all([imp1, imp2]);
    assert.deepEqual(order, ['start:5m', 'end:5m', 'start:15m', 'end:15m']);
  });
});
