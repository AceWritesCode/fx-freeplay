import test from 'node:test';
import assert from 'node:assert/strict';
import type { OHLCV } from '@luxalgo/vela';
import {
  CandleAggregatorManager,
  MAX_RECOVERY_BUFFER_SIZE,
} from '../src/workspace/market-data/CandleAggregatorManager.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import type { ServerBarSnapshot } from '../src/features/charting-workspace/live/candleAggregator.ts';
import type { LiveStreamStatus, Mt5ChartDatasetHandoff, Mt5NormalizedCandle } from '../src/types/electron.d.ts';

function bar(openMs: number, closePrice = 1.1): ServerBarSnapshot {
  return {
    open_time_ms: openMs,
    open: closePrice - 0.0002,
    high: closePrice + 0.0005,
    low: closePrice - 0.0005,
    close: closePrice,
    tick_volume: 100,
  };
}

function makeHandoff(
  symbol: string,
  timeframe: string,
  openTimes: number[],
  stepMs = 60_000
): Mt5ChartDatasetHandoff {
  const candles: Mt5NormalizedCandle[] = openTimes.map((t, i) => ({
    open_time_ms: t,
    close_time_ms: t + stepMs - 1,
    open: 1.1 + i * 0.0001,
    high: 1.1005 + i * 0.0001,
    low: 1.0995 + i * 0.0001,
    close: 1.1002 + i * 0.0001,
    volume: 100 + i,
  }));
  return {
    account_id: 'acc-1',
    symbol,
    timeframe,
    bar_count: candles.length,
    range_start_ms: openTimes[0] ?? 0,
    range_end_ms: openTimes[openTimes.length - 1] ?? 0,
    candles,
  };
}

// Wednesday 2025-01-15 10:00:00 UTC (active FX weekday)
const T0 = Date.UTC(2025, 0, 15, 10, 0, 0);
const M1 = 60_000;

test('Phase 9 Step 2 (1): Detected gap does not advance lastClosedMs, persist post-gap candles, or broadcast them', async () => {
  const persisted: number[] = [];
  const broadcasted: number[] = [];
  const statuses: LiveStreamStatus[] = [];
  let gapRequests = 0;

  const cam = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    onGapDetected: () => {
      gapRequests += 1;
    },
  });

  cam.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    {
      chartId: 'c1',
      onFormingBar: (b: OHLCV) => broadcasted.push(b.time),
      onStatusChange: (s) => statuses.push(s),
    }
  );

  // Gap: T0 -> T0 + 3*M1 (missing T0+M1, T0+2*M1)
  cam.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });

  // Fallback tick during recovery must not broadcast
  cam.ingestTicks([
    { symbol: 'EURUSD', bid: 1.2345, ask: 1.2346, spread: 1, digits: 5, time_msc: T0 + 4 * M1 + 5_000 },
  ]);

  assert.equal(gapRequests, 1);
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'recovering');
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.lastHistoricalClosedMs, T0);
  assert.deepEqual(persisted, []);
  assert.deepEqual(broadcasted, []);
  assert.ok(statuses.includes('recovering'));
  cam.dispose();
});

test('Phase 9 Step 2 (2) & (3): Incoming updates buffer during recovery and reseed from verified boundary', async () => {
  const persisted: number[] = [];
  const broadcasted: OHLCV[] = [];
  let releaseRefresh!: () => void;
  const gate = new Promise<void>((r) => {
    releaseRefresh = r;
  });

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      await gate;
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    {
      chartId: 'c1',
      onFormingBar: (b) => broadcasted.push(b),
    }
  );

  // Trigger gap at T0 + 3*M1
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1, 1.11),
  });
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'recovering');
  assert.deepEqual(persisted, []);
  assert.deepEqual(broadcasted, []);

  // Buffer another forming update while recovering
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: null,
    forming: bar(T0 + 4 * M1, 1.12),
  });
  assert.deepEqual(broadcasted, []);

  releaseRefresh();
  await new Promise((r) => setTimeout(r, 20));

  const state = mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' });
  assert.equal(state?.status, 'live');
  assert.equal(state?.lastHistoricalClosedMs, T0 + 3 * M1);
  assert.equal(broadcasted.length, 1);
  assert.equal(broadcasted[0].time, T0 + 4 * M1);
  assert.equal(broadcasted[0].close, 1.12);
  mdm.dispose();
});

test('Phase 9 Step 2 (4), (5), & (6): Replay buffered closed candles chronologically without duplicates, discard <= boundary, apply latest forming bar', async () => {
  const persisted: number[] = [];
  const broadcasted: OHLCV[] = [];

  const cam = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
  });

  cam.attachConsumer(
    { symbol: 'GBPUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    {
      chartId: 'c1',
      onFormingBar: (b) => broadcasted.push(b),
    }
  );

  // Gap triggers recovery at T0 + 3*M1
  cam.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1, 1.25),
  });

  // Out-of-order + duplicate closed bars + forming bar
  cam.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 5 * M1),
    forming: bar(T0 + 6 * M1, 1.26),
  });
  cam.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 4 * M1),
    forming: bar(T0 + 6 * M1, 1.27),
  });
  cam.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 4 * M1), // duplicate
    forming: null,
  });

  // Verified boundary covers up to T0 + 3*M1 (so T0+3*M1 is discarded, T0+4*M1 and T0+5*M1 replay in order)
  const completion = cam.completeRecovery({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    lastHistoricalClosedMs: T0 + 3 * M1,
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(completion.ok, true);
  assert.equal(completion.status, 'live');
  assert.deepEqual(persisted, [T0 + 4 * M1, T0 + 5 * M1]);
  assert.equal(cam.getPairState({ symbol: 'GBPUSD', timeframe: 'M1' })?.lastHistoricalClosedMs, T0 + 5 * M1);
  assert.equal(broadcasted.length, 1);
  assert.equal(broadcasted[0].time, T0 + 6 * M1);
  assert.equal(broadcasted[0].close, 1.27);
  cam.dispose();
});

test('Phase 9 Step 2 (7): Second gap during replay triggers another recovery rather than entering live', async () => {
  const persisted: number[] = [];
  const gapTriggers: Array<number | undefined> = [];

  const cam = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    onGapDetected: (req) => {
      gapTriggers.push(req.headTimestampMs);
    },
  });

  cam.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  // First gap at T0 + 3*M1
  cam.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });
  // Buffered bar at T0 + 6*M1 leaves a second gap (T0+4*M1, T0+5*M1 missing)
  cam.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 6 * M1),
    forming: bar(T0 + 7 * M1),
  });

  const firstAttempt = cam.completeRecovery({
    symbol: 'EURUSD',
    timeframe: 'M1',
    lastHistoricalClosedMs: T0 + 3 * M1,
  });

  assert.equal(firstAttempt.ok, false);
  assert.equal(firstAttempt.status, 'recovering');
  assert.equal(firstAttempt.secondGapDetected, true);
  assert.equal(gapTriggers.length, 2);
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'recovering');
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.lastHistoricalClosedMs, T0 + 3 * M1);
  assert.deepEqual(persisted, []);

  // Second recovery covers up to T0 + 5*M1 -> T0 + 6*M1 now replays cleanly
  const secondAttempt = cam.completeRecovery({
    symbol: 'EURUSD',
    timeframe: 'M1',
    lastHistoricalClosedMs: T0 + 5 * M1,
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(secondAttempt.ok, true);
  assert.equal(secondAttempt.status, 'live');
  assert.deepEqual(persisted, [T0 + 6 * M1]);
  cam.dispose();
});

test('Phase 9 Step 2 (8): Buffer overflow marks pair stale/incomplete and never silently resumes live', async () => {
  const persisted: number[] = [];
  const broadcasted: number[] = [];

  const cam = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
  });

  cam.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => broadcasted.push(b.time) }
  );

  // Trigger recovery (buffer count = 1)
  cam.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });

  // Push MAX_RECOVERY_BUFFER_SIZE more updates -> exceeds 64
  for (let i = 0; i < MAX_RECOVERY_BUFFER_SIZE; i += 1) {
    cam.ingestServerBar({
      symbol: 'EURUSD',
      timeframe: 'M1',
      closed_bar: bar(T0 + (4 + i) * M1),
      forming: bar(T0 + (5 + i) * M1),
    });
  }

  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'stale');

  const completion = cam.completeRecovery({
    symbol: 'EURUSD',
    timeframe: 'M1',
    lastHistoricalClosedMs: T0 + 3 * M1,
  });
  assert.equal(completion.ok, false);
  assert.equal(completion.status, 'stale');
  assert.equal(completion.overflowed, true);
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'stale');
  assert.deepEqual(persisted, []);
  assert.deepEqual(broadcasted, []);
  cam.dispose();
});

test('Phase 9 Step 2 (9): Failed or cancelled recovery remains retryable and does not persist unsafe updates', async () => {
  const persisted: number[] = [];
  let attempt = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, cancelled: false, error_message: 'MT5 timeout' };
      }
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'USDJPY', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  // Trigger gap -> attempt 1 fails
  mdm.aggregators.ingestServerBar({
    symbol: 'USDJPY',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(mdm.aggregators.getPairState({ symbol: 'USDJPY', timeframe: 'M1' })?.status, 'stale');
  assert.deepEqual(persisted, []);

  // Retry succeeds
  const retry = await mdm.gapRecovery.recoverPair({
    symbol: 'USDJPY',
    timeframe: 'M1',
    reason: 'manual',
    headTimestampMs: T0 + 3 * M1,
  });
  assert.equal(retry.ok, true);
  const completed = mdm.aggregators.completeRecovery({
    symbol: 'USDJPY',
    timeframe: 'M1',
    lastHistoricalClosedMs: retry.lastHistoricalClosedMs,
  });
  assert.equal(completed.ok, true);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'USDJPY', timeframe: 'M1' })?.status, 'live');
  mdm.dispose();
});

test('Phase 9 Step 2 (10): Disposing or detaching a pair during recovery prevents stale responses from restoring it', async () => {
  let releaseRefresh!: () => void;
  const gate = new Promise<void>((r) => {
    releaseRefresh = r;
  });

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      await gate;
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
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
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'recovering');

  // Detach while recovery is in-flight
  detach();
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' }), null);

  releaseRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' }), null);
  mdm.dispose();
});

test('Phase 9 Step 2 (11): Two charts sharing a pair use one recovery operation', async () => {
  let refreshCalls = 0;
  const c1Bars: number[] = [];
  const c2Bars: number[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => c1Bars.push(b.time) }
  );
  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c2', onFormingBar: (b) => c2Bars.push(b.time) }
  );

  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(refreshCalls, 1);
  assert.deepEqual(c1Bars, [T0 + 4 * M1]);
  assert.deepEqual(c2Bars, [T0 + 4 * M1]);
  mdm.dispose();
});

test('Phase 9 Step 2 (12): Unrelated pair continues receiving live updates during recovery', async () => {
  const eurusdBars: number[] = [];
  const gbpusdBars: number[] = [];
  let releaseRefresh!: () => void;
  const gate = new Promise<void>((r) => {
    releaseRefresh = r;
  });

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      await gate;
      const handoff = makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
      return {
        ok: true,
        status: 'incremental',
        handoff,
        lastHistoricalClosedMs: T0 + 3 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => eurusdBars.push(b.time) }
  );
  mdm.aggregators.attachConsumer(
    { symbol: 'GBPUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c2', onFormingBar: (b) => gbpusdBars.push(b.time) }
  );

  // EURUSD enters recovery
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'recovering');

  // GBPUSD continues live
  mdm.aggregators.ingestServerBar({
    symbol: 'GBPUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + M1),
    forming: bar(T0 + 2 * M1),
  });

  assert.equal(mdm.aggregators.getPairState({ symbol: 'GBPUSD', timeframe: 'M1' })?.status, 'live');
  assert.deepEqual(gbpusdBars, [T0 + 2 * M1]);
  assert.deepEqual(eurusdBars, []);

  releaseRefresh();
  await new Promise((r) => setTimeout(r, 20));
  mdm.dispose();
});

test('Phase 9 Step 2 (13): Valid market closures (weekend) do not trigger false recovery', async () => {
  const persisted: number[] = [];
  const broadcasted: number[] = [];
  let gapRequests = 0;

  // Friday 2025-01-17 23:00 UTC -> Monday 2025-01-20 00:00 UTC (H1)
  const fridayLastH1 = Date.UTC(2025, 0, 17, 23, 0, 0);
  const mondayFirstH1 = Date.UTC(2025, 0, 20, 0, 0, 0);
  const mondaySecondH1 = Date.UTC(2025, 0, 20, 1, 0, 0);
  const H1 = 3_600_000;

  const cam = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    onGapDetected: () => {
      gapRequests += 1;
    },
  });

  cam.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'H1' },
    { durationMs: H1, lastHistoricalClosedMs: fridayLastH1 },
    { chartId: 'c1', onFormingBar: (b) => broadcasted.push(b.time) }
  );

  cam.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'H1',
    closed_bar: bar(mondayFirstH1),
    forming: bar(mondaySecondH1),
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(gapRequests, 0);
  assert.equal(cam.getPairState({ symbol: 'EURUSD', timeframe: 'H1' })?.status, 'live');
  assert.deepEqual(persisted, [mondayFirstH1]);
  assert.deepEqual(broadcasted, [mondaySecondH1]);
  cam.dispose();
});

test('Phase 9 Step 2 Audit (1): up_to_date with handoff:null derives verified boundary from SQLite read-back candles', async () => {
  const dbHandoff = makeHandoff('EURUSD', 'M1', [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]);
  // Simulate stale range_end_ms metadata vs actual latest candle in DB read-back
  dbHandoff.range_end_ms = T0 + M1;

  let loadCalls = 0;
  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => {
      loadCalls += 1;
      return { ok: true, status: 'ready', handoff: dbHandoff };
    },
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async () => ({
      ok: true,
      status: 'up_to_date',
      handoff: null,
      lastHistoricalClosedMs: T0, // stale metadata
    }),
  });

  mdm.aggregators.attachConsumer(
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

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(loadCalls, 1);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'live');
  assert.equal(
    mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.lastHistoricalClosedMs,
    T0 + 3 * M1
  );
  mdm.dispose();
});

test('Phase 9 Step 2 Audit (2): Second gap during replay preserves un-replayed buffer across failure and persists each closed candle once in order', async () => {
  const persisted: number[] = [];
  let refreshCall = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCall += 1;
      if (refreshCall === 1) {
        return {
          ok: true,
          status: 'incremental',
          handoff: makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]),
          lastHistoricalClosedMs: T0 + 3 * M1,
        };
      }
      if (refreshCall === 2) {
        // Second recovery fails transiently -> must keep T0+7*M1 buffered and stay out of live
        return { ok: false, cancelled: false, error_message: 'Transient MT5 error' };
      }
      return {
        ok: true,
        status: 'incremental',
        handoff: makeHandoff(symbol, timeframe, [
          T0,
          T0 + M1,
          T0 + 2 * M1,
          T0 + 3 * M1,
          T0 + 4 * M1,
          T0 + 5 * M1,
          T0 + 6 * M1,
        ]),
        lastHistoricalClosedMs: T0 + 6 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: () => {} }
  );

  // Trigger initial gap at T0+3*M1
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });
  // Buffer T0+4*M1, T0+5*M1 (plus duplicate), and post-second-gap T0+7*M1 (missing T0+6*M1)
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 4 * M1),
    forming: bar(T0 + 5 * M1),
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 5 * M1),
    forming: bar(T0 + 6 * M1),
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 5 * M1),
    forming: bar(T0 + 6 * M1),
  });
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 7 * M1),
    forming: bar(T0 + 8 * M1),
  });

  await new Promise((r) => setTimeout(r, 30));
  // First recovery replayed T0+4*M1, T0+5*M1; hit second gap at T0+7*M1; second recovery failed -> stale
  assert.equal(refreshCall, 2);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'stale');
  assert.deepEqual(persisted, [T0 + 4 * M1, T0 + 5 * M1]);

  // Retry succeeds -> replays T0+7*M1 without re-persisting T0+4*M1 or T0+5*M1
  const retryRes = await mdm.retryRecovery({ symbol: 'EURUSD', timeframe: 'M1' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(retryRes.ok, true);
  assert.equal(refreshCall, 3);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'live');
  assert.equal(
    mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.lastHistoricalClosedMs,
    T0 + 7 * M1
  );
  assert.deepEqual(persisted, [T0 + 4 * M1, T0 + 5 * M1, T0 + 7 * M1]);
  mdm.dispose();
});

test('Phase 9 Step 2 Audit (3): Overflow recovery resets cleanly on retryRecovery, ignores stale previous completion, and resumes live', async () => {
  const persisted: number[] = [];
  const broadcasted: number[] = [];
  let releaseFirstRefresh!: () => void;
  const firstGate = new Promise<void>((r) => {
    releaseFirstRefresh = r;
  });
  let refreshCall = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async ({ candle }) => {
      persisted.push(candle.open_time_ms);
      return { ok: true };
    },
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCall += 1;
      if (refreshCall === 1) {
        await firstGate;
        return {
          ok: true,
          status: 'incremental',
          handoff: makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 3 * M1]),
          lastHistoricalClosedMs: T0 + 3 * M1,
        };
      }
      return {
        ok: true,
        status: 'incremental',
        handoff: makeHandoff(symbol, timeframe, [T0, T0 + M1, T0 + 2 * M1, T0 + 70 * M1]),
        lastHistoricalClosedMs: T0 + 70 * M1,
      };
    },
  });

  mdm.aggregators.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { durationMs: M1, lastHistoricalClosedMs: T0 },
    { chartId: 'c1', onFormingBar: (b) => broadcasted.push(b.time) }
  );

  // Trigger recovery
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 3 * M1),
    forming: bar(T0 + 4 * M1),
  });

  // Overflow the 64-update buffer
  for (let i = 0; i < MAX_RECOVERY_BUFFER_SIZE; i += 1) {
    mdm.aggregators.ingestServerBar({
      symbol: 'EURUSD',
      timeframe: 'M1',
      closed_bar: bar(T0 + (4 + i) * M1),
      forming: bar(T0 + (5 + i) * M1),
    });
  }

  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'stale');

  // Stale first refresh finishes -> must stay stale and not persist/broadcast old buffer
  releaseFirstRefresh();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'stale');
  assert.deepEqual(persisted, []);
  assert.deepEqual(broadcasted, []);

  // Fresh authoritative retry resets overflow state and resumes live from new verified boundary
  const retryRes = await mdm.retryRecovery({ symbol: 'EURUSD', timeframe: 'M1' }, 'buffer_overflow');
  assert.equal(retryRes.ok, true);
  assert.equal(mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.status, 'live');
  assert.equal(
    mdm.aggregators.getPairState({ symbol: 'EURUSD', timeframe: 'M1' })?.lastHistoricalClosedMs,
    T0 + 70 * M1
  );

  // Subsequent continuous live bar works normally
  mdm.aggregators.ingestServerBar({
    symbol: 'EURUSD',
    timeframe: 'M1',
    closed_bar: bar(T0 + 71 * M1),
    forming: bar(T0 + 72 * M1),
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(persisted, [T0 + 71 * M1]);
  assert.deepEqual(broadcasted, [T0 + 72 * M1]);
  mdm.dispose();
});
