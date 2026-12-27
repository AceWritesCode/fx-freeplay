import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brokerServerToUtcMs,
  computeCandleBucketEndMs,
  computeCandleBucketStartMs,
  getBrokerZoneOffsetMs,
  hasCandleBoundaryElapsed,
  isValidBrokerTimezone,
  utcToBrokerServerMs,
  verifyCandleSeriesIntegrity,
} from '../src/workspace/data-sync/CandleTimeUtility.ts';
import { HistoricalDataManager } from '../src/workspace/data-sync/HistoricalDataManager.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';

test('Phase 5: broker timezone and DST spring-forward / fall-back conversions are exact and sub-second safe', () => {
  assert.equal(isValidBrokerTimezone('Europe/Athens'), true);
  assert.equal(isValidBrokerTimezone(''), false);
  assert.equal(isValidBrokerTimezone('Invalid/Zone'), false);
  assert.throws(() => getBrokerZoneOffsetMs(Date.UTC(2025, 0, 1), ''), /explicitly specified/i);

  // Winter in Europe/Athens (UTC+2)
  const winterUtc = Date.UTC(2025, 0, 15, 10, 0, 0, 345);
  const winterBroker = utcToBrokerServerMs(winterUtc, 'Europe/Athens');
  assert.equal(winterBroker, Date.UTC(2025, 0, 15, 12, 0, 0, 345));
  assert.equal(brokerServerToUtcMs(winterBroker, 'Europe/Athens'), winterUtc);

  // Summer in Europe/Athens (UTC+3, DST active)
  const summerUtc = Date.UTC(2025, 6, 15, 10, 0, 0, 789);
  const summerBroker = utcToBrokerServerMs(summerUtc, 'Europe/Athens');
  assert.equal(summerBroker, Date.UTC(2025, 6, 15, 13, 0, 0, 789));
  assert.equal(brokerServerToUtcMs(summerBroker, 'Europe/Athens'), summerUtc);

  // DST Spring-forward boundary in Europe/Athens: 2025-03-30 01:00 UTC -> 04:00 EEST (+3h)
  const postSpringUtc = Date.UTC(2025, 2, 30, 1, 0, 0);
  const postSpringBroker = utcToBrokerServerMs(postSpringUtc, 'Europe/Athens');
  assert.equal(postSpringBroker, Date.UTC(2025, 2, 30, 4, 0, 0));
  assert.equal(brokerServerToUtcMs(postSpringBroker, 'Europe/Athens'), postSpringUtc);

  // DST Fall-back boundary in Europe/Athens: 2025-10-26 01:00 UTC -> 03:00 EET (+2h)
  const postFallUtc = Date.UTC(2025, 9, 26, 1, 0, 0);
  const postFallBroker = utcToBrokerServerMs(postFallUtc, 'Europe/Athens');
  assert.equal(postFallBroker, Date.UTC(2025, 9, 26, 3, 0, 0));
  assert.equal(brokerServerToUtcMs(postFallBroker, 'Europe/Athens'), postFallUtc);
});

test('Phase 5: calendar-aware boundaries for M1, H1, D1, W1, and MN1 (leap year & year-end)', () => {
  // 1m & 1h
  const t = Date.UTC(2024, 1, 29, 14, 37, 25); // 2024-02-29 (leap year)
  assert.equal(computeCandleBucketStartMs(t, '1m', 60_000), Date.UTC(2024, 1, 29, 14, 37, 0));
  assert.equal(computeCandleBucketStartMs(t, '1h', 3_600_000), Date.UTC(2024, 1, 29, 14, 0, 0));

  // D1
  const dOpen = computeCandleBucketStartMs(t, 'D', null)!;
  assert.equal(dOpen, Date.UTC(2024, 1, 29, 0, 0, 0));
  assert.equal(computeCandleBucketEndMs(dOpen, 'D', null), Date.UTC(2024, 2, 1, 0, 0, 0));

  // W1 (Sunday default vs Monday)
  assert.equal(computeCandleBucketStartMs(t, 'W', null, { weekStartsOn: 0 }), Date.UTC(2024, 1, 25, 0, 0, 0));
  assert.equal(computeCandleBucketStartMs(t, 'W', null, { weekStartsOn: 1 }), Date.UTC(2024, 1, 26, 0, 0, 0));

  // MN1 leap year Feb -> Mar
  const febOpen = computeCandleBucketStartMs(t, 'M', null)!;
  assert.equal(febOpen, Date.UTC(2024, 1, 1, 0, 0, 0));
  assert.equal(computeCandleBucketEndMs(febOpen, 'M', null), Date.UTC(2024, 2, 1, 0, 0, 0));

  // MN1 Dec -> Jan year-end
  const decOpen = Date.UTC(2024, 11, 1, 0, 0, 0);
  assert.equal(computeCandleBucketEndMs(decOpen, 'M', null), Date.UTC(2025, 0, 1, 0, 0, 0));
  assert.equal(hasCandleBoundaryElapsed(decOpen, Date.UTC(2024, 11, 31, 23, 59, 59), 'M', null), false);
  assert.equal(hasCandleBoundaryElapsed(decOpen, Date.UTC(2025, 0, 1, 0, 0, 0), 'M', null), true);
});

test('Phase 5: verifyCandleSeriesIntegrity and HistoricalDataManager detect duplicates, ordering, and gaps', async () => {
  const badDup = verifyCandleSeriesIntegrity(
    [
      { open_time_ms: 60_000, open: 1.1, high: 1.2, low: 1.0, close: 1.15 },
      { open_time_ms: 60_000, open: 1.1, high: 1.2, low: 1.0, close: 1.15 },
    ],
    '1m',
    60_000
  );
  assert.equal(badDup.valid, false);
  assert.deepEqual(badDup.duplicateTimestamps, [60_000]);

  const badGap = verifyCandleSeriesIntegrity(
    [
      { open_time_ms: 60_000, open: 1.1, high: 1.2, low: 1.0, close: 1.15 },
      { open_time_ms: 180_000, open: 1.15, high: 1.2, low: 1.1, close: 1.18 },
    ],
    '1m',
    60_000,
    { checkFixedGaps: true }
  );
  assert.equal(badGap.valid, false);
  assert.deepEqual(badGap.missingBucketStartsMs, [120_000]);

  // HistoricalDataManager triggers repair import when DB returns a dataset with a gap
  let importCalls = 0;
  const hdm = new HistoricalDataManager({
    loadDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      status: 'ready',
      handoff: {
        import_id: 'db_1',
        symbol,
        timeframe,
        candles: [
          { open_time_ms: 60_000, open: 1.1, high: 1.2, low: 1.0, close: 1.15 },
          { open_time_ms: 180_000, open: 1.15, high: 1.2, low: 1.1, close: 1.18 },
        ],
        bar_count: 2,
        range_start_ms: 60_000,
        range_end_ms: 180_000,
      } as never,
    }),
    importTimeframe: async ({ symbol, timeframe }) => {
      importCalls += 1;
      return {
        ok: true,
        success: true,
        cancelled: false,
        handoff: {
          import_id: 'imp_fixed',
          symbol,
          timeframe,
          candles: [
            { open_time_ms: 60_000, open: 1.1, high: 1.2, low: 1.0, close: 1.15 },
            { open_time_ms: 120_000, open: 1.15, high: 1.16, low: 1.14, close: 1.15 },
            { open_time_ms: 180_000, open: 1.15, high: 1.2, low: 1.1, close: 1.18 },
          ],
          bar_count: 3,
          range_start_ms: 60_000,
          range_end_ms: 180_000,
        } as never,
      };
    },
  });

  const res = await hdm.verifyAndLoadPair(
    { symbol: 'EURUSD', timeframe: '1m' },
    { durationMs: 60_000, checkFixedGaps: true }
  );
  assert.equal(importCalls, 1);
  assert.equal(res.ok, true);
  assert.equal(res.verificationAction, 'imported');
  assert.equal(res.handoff?.bar_count, 3);
});

test('Phase 5: quiet-market rollover requests authoritative head for M1 and MN1 without fabricating OHLC', async () => {
  const rolloverRequests: Array<{ symbol: string; timeframe: string }> = [];
  const closedWrites: Array<{ symbol: string; timeframe: string; open_time_ms: number }> = [];
  const formingUpdates: number[] = [];

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async ({ symbol, timeframe, candle }) => {
      closedWrites.push({ symbol, timeframe, open_time_ms: candle.open_time_ms });
      return { ok: true };
    },
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: null as never }),
    importTimeframe: async () => ({ ok: false, success: false, cancelled: false }),
    syncHeadStreams: async () => ({ ok: true }),
  });

  // Override requestRolloverHeadSync via a dedicated CandleAggregatorManager test
  mdm.dispose();

  const { CandleAggregatorManager } = await import('../src/workspace/market-data/CandleAggregatorManager.ts');
  const agg = new CandleAggregatorManager({
    writeClosedCandle: async ({ symbol, timeframe, candle }) => {
      closedWrites.push({ symbol, timeframe, open_time_ms: candle.open_time_ms });
      return { ok: true };
    },
    requestRolloverHeadSync: (pair) => {
      rolloverRequests.push(pair);
    },
  });

  // Attach MN1 consumer in UTC
  agg.attachConsumer(
    { symbol: 'EURUSD', timeframe: 'M' },
    { durationMs: null, lastHistoricalClosedMs: Date.UTC(2024, 10, 1), brokerTimezone: 'UTC' },
    { chartId: 'c1', onFormingBar: (b) => formingUpdates.push(b.time) }
  );

  // Seed Dec 2024 forming bar
  const decOpen = Date.UTC(2024, 11, 1, 0, 0, 0);
  agg.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: 'M',
    latest_closed: { open_time_ms: Date.UTC(2024, 10, 1), open: 1.05, high: 1.06, low: 1.04, close: 1.055, tick_volume: 100 },
    forming: { open_time_ms: decOpen, open: 1.055, high: 1.06, low: 1.05, close: 1.058, tick_volume: 50 },
  });

  // Before Jan 1 2025 -> no rollover request
  await agg.reconcileElapsedBoundaries(Date.UTC(2024, 11, 31, 23, 59, 59));
  assert.equal(rolloverRequests.length, 0);

  // At Jan 1 2025 00:00:00 with NO incoming tick -> requests authoritative head, does NOT fabricate Jan candle
  await agg.reconcileElapsedBoundaries(Date.UTC(2025, 0, 1, 0, 0, 0));
  assert.deepEqual(rolloverRequests, [{ symbol: 'EURUSD', timeframe: 'M' }]);
  assert.equal(closedWrites.length, 0);

  // Calling again for same boundary does not spam duplicate requests
  await agg.reconcileElapsedBoundaries(Date.UTC(2025, 0, 1, 0, 0, 5));
  assert.equal(rolloverRequests.length, 1);

  // Authoritative server head arrives -> persists Dec closed bar once & updates Jan forming bar
  const janOpen = Date.UTC(2025, 0, 1, 0, 0, 0);
  agg.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: 'M',
    latest_closed: { open_time_ms: decOpen, open: 1.055, high: 1.06, low: 1.05, close: 1.059, tick_volume: 55 },
    forming: { open_time_ms: janOpen, open: 1.059, high: 1.06, low: 1.058, close: 1.0595, tick_volume: 2 },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(closedWrites.length, 1);
  assert.equal(closedWrites[0].open_time_ms, decOpen);
  assert.equal(formingUpdates.at(-1), janOpen);

  agg.dispose();
});

test('Phase 5 Review: DST ambiguous/nonexistent local times, broker timezone switch, and weekend vs weekday gap detection', () => {
  // Ambiguous fall-back local time in Europe/Athens (2025-10-26 03:30 naive) resolves deterministically to finite UTC
  const ambiguousUtc = brokerServerToUtcMs(Date.UTC(2025, 9, 26, 3, 30, 0), 'Europe/Athens');
  assert.ok(Number.isFinite(ambiguousUtc));

  // Nonexistent spring-forward local time in Europe/Athens (2025-03-30 03:30 naive) resolves deterministically without NaN/throw
  const nonexistentUtc = brokerServerToUtcMs(Date.UTC(2025, 2, 30, 3, 30, 0), 'Europe/Athens');
  assert.ok(Number.isFinite(nonexistentUtc));

  // Broker timezone switch (America/New_York UTC-5 in Jan vs Europe/Athens UTC+2 in Jan)
  const nyBroker = utcToBrokerServerMs(Date.UTC(2025, 0, 15, 15, 0, 0), 'America/New_York');
  assert.equal(nyBroker, Date.UTC(2025, 0, 15, 10, 0, 0));

  // Legitimate FX weekend closure (Fri 2025-01-17 23:00 -> Mon 2025-01-20 00:00) is NOT flagged as a gap
  const weekendSeries = verifyCandleSeriesIntegrity(
    [
      { open_time_ms: Date.UTC(2025, 0, 17, 23, 0, 0), open: 1.03, high: 1.031, low: 1.029, close: 1.03 },
      { open_time_ms: Date.UTC(2025, 0, 20, 0, 0, 0), open: 1.03, high: 1.032, low: 1.029, close: 1.031 },
    ],
    '1h',
    3_600_000,
    { checkFixedGaps: true }
  );
  assert.equal(weekendSeries.valid, true);
  assert.deepEqual(weekendSeries.missingBucketStartsMs, []);

  // Missing Wednesday weekday candle (Wed 2025-01-15 10:00 -> 12:00) IS flagged
  const weekdayGap = verifyCandleSeriesIntegrity(
    [
      { open_time_ms: Date.UTC(2025, 0, 15, 10, 0, 0), open: 1.03, high: 1.031, low: 1.029, close: 1.03 },
      { open_time_ms: Date.UTC(2025, 0, 15, 12, 0, 0), open: 1.031, high: 1.032, low: 1.03, close: 1.0315 },
    ],
    '1h',
    3_600_000,
    { checkFixedGaps: true }
  );
  assert.equal(weekdayGap.valid, false);
  assert.deepEqual(weekdayGap.missingBucketStartsMs, [Date.UTC(2025, 0, 15, 11, 0, 0)]);
});

test('Phase 5 Review: failed rollover snapshot retries cleanly, unrelated pairs untouched, and historical/live overlap is idempotent', async () => {
  let failRollover = true;
  const rolloverCalls: Array<{ symbol: string; timeframe: string }> = [];
  const closedWrites: number[] = [];
  const formingC1: number[] = [];

  const { CandleAggregatorManager } = await import('../src/workspace/market-data/CandleAggregatorManager.ts');
  const agg = new CandleAggregatorManager({
    writeClosedCandle: async ({ candle }) => {
      closedWrites.push(candle.open_time_ms);
      return { ok: true };
    },
    requestRolloverHeadSync: (pair) => {
      rolloverCalls.push(pair);
      if (failRollover) {
        throw new Error('MT5 snapshot unavailable');
      }
    },
  });

  // Pair 1: EURUSD 1m (elapsed at 120_000)
  agg.attachConsumer(
    { symbol: 'EURUSD', timeframe: '1m' },
    { durationMs: 60_000, lastHistoricalClosedMs: 60_000, brokerTimezone: 'UTC' },
    { chartId: 'c1', onFormingBar: (b) => formingC1.push(b.time) }
  );
  // Pair 2: GBPUSD 1h (NOT elapsed at 120_000)
  agg.attachConsumer(
    { symbol: 'GBPUSD', timeframe: '1h' },
    { durationMs: 3_600_000, lastHistoricalClosedMs: 0, brokerTimezone: 'UTC' },
    { chartId: 'c2', onFormingBar: () => {} }
  );

  // Seed EURUSD 1m at 60_000 (forming) with overlap test: forming <= lastClosedMs (60_000) must be ignored!
  agg.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.102, tick_volume: 5 },
  });
  assert.equal(closedWrites.length, 0); // latest_closed === lastHistoricalClosedMs -> no duplicate write
  assert.equal(formingC1.length, 0); // forming <= lastClosedMs ignored

  // Seed valid forming bar at 120_000 (1m) and 0 (1h)
  agg.ingestServerHead({
    symbol: 'EURUSD',
    timeframe: '1m',
    latest_closed: { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 },
    forming: { open_time_ms: 120_000, open: 1.105, high: 1.106, low: 1.104, close: 1.1055, tick_volume: 1 },
  });
  agg.ingestServerHead({
    symbol: 'GBPUSD',
    timeframe: '1h',
    latest_closed: { open_time_ms: 0, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 20 },
    forming: { open_time_ms: 0, open: 1.25, high: 1.26, low: 1.24, close: 1.255, tick_volume: 20 },
  });

  // Boundary 180_000 elapsed for EURUSD 1m, NOT for GBPUSD 1h; first rollover fails -> must retry!
  const req1 = await agg.reconcileElapsedBoundaries(180_000);
  assert.equal(req1.length, 0);
  assert.equal(rolloverCalls.length, 1);

  failRollover = false;
  const req2 = await agg.reconcileElapsedBoundaries(185_000);
  assert.deepEqual(req2, [{ symbol: 'EURUSD', timeframe: '1m' }]); // GBPUSD 1h untouched!

  agg.dispose();
});

test('Phase 5 Review: interrupted import does not cache and succeeds on retry', async () => {
  let attempt = 0;
  const hdm = new HistoricalDataManager({
    loadDataset: async () => ({ ok: true, status: 'needs_import', handoff: null as never }),
    importTimeframe: async ({ symbol, timeframe }) => {
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, success: false, cancelled: false, error_message: 'Import interrupted' };
      }
      return {
        ok: true,
        success: true,
        cancelled: false,
        handoff: {
          import_id: 'imp_retry_ok',
          symbol,
          timeframe,
          candles: [{ open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.105, tick_volume: 10 }],
          bar_count: 1,
          range_start_ms: 60_000,
          range_end_ms: 60_000,
        } as never,
      };
    },
  });

  const r1 = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: '1m' });
  assert.equal(r1.ok, false);
  assert.equal(r1.verificationAction, 'failed');

  const r2 = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: '1m' });
  assert.equal(r2.ok, true);
  assert.equal(r2.verificationAction, 'imported');
  assert.equal(attempt, 2);
});
