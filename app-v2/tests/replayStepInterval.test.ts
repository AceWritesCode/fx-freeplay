import test from 'node:test';
import assert from 'node:assert';
import {
  discoverStoredStepTimeframes,
  evaluateStepIntervalCoverage,
  type StoredTimeframeMetadata,
} from '../src/features/charting-workspace/state/replayStepInterval.ts';
import type { DataManagementInspectionResult, Mt5GapReport } from '../src/types/electron.d.ts';

function makeInspection(overrides?: Partial<DataManagementInspectionResult>): DataManagementInspectionResult {
  return {
    ok: true,
    success: true,
    accounts: [
      {
        account_id: 'acc-1',
        source_id: 'src-1',
        login: 12345,
        server: 'Demo',
        company: 'Demo',
        account_name: 'Demo',
        currency: 'USD',
        leverage: 100,
        trade_mode: 'demo',
        account_folder: 'acc-1',
        folder_path: '/tmp/acc-1',
        total_size_bytes: 0,
        database_count: 1,
        total_candles: 1000,
        sources_db: {
          db_path: '/tmp/sources.sqlite',
          rel_path: 'sources.sqlite',
          exists: true,
          file_size_bytes: 0,
          schema_version: 1,
          integrity_status: 'ok',
          status: 'ready',
          error: null,
          import_operations: [],
        },
        assets_db: {
          db_path: '/tmp/assets.sqlite',
          rel_path: 'assets.sqlite',
          exists: true,
          file_size_bytes: 0,
          schema_version: 1,
          integrity_status: 'ok',
          status: 'ready',
          error: null,
          symbol_count: 2,
          symbols: [
            { symbol_id: 'EURUSD_id', symbol_name: 'EURUSD' },
            { symbol_id: 'GBPUSD_id', symbol_name: 'GBPUSD' },
          ],
          coverage_segments: [
            {
              segment_id: 'seg-eu-1m',
              account_id: 'acc-1',
              symbol_id: 'EURUSD_id',
              symbol_name: 'EURUSD',
              timeframe_id: '1m',
              range_start_ms: 1_700_000_000_000,
              range_end_ms: 1_700_010_000_000,
              bar_count: 167,
              is_complete_history: 1,
              last_import_id: 'imp-1',
              verified_at: 1,
            },
            {
              segment_id: 'seg-eu-5m',
              account_id: 'acc-1',
              symbol_id: 'EURUSD_id',
              symbol_name: 'EURUSD',
              timeframe_id: '5m',
              range_start_ms: 1_690_000_000_000,
              range_end_ms: 1_700_010_000_000,
              bar_count: 3337,
              is_complete_history: 1,
              last_import_id: 'imp-2',
              verified_at: 1,
            },
          ],
        },
        ohlcv_partitions: [
          {
            timeframe_id: '1h',
            db_path: '/tmp/1h.sqlite',
            rel_path: 'OHLCV/1h.sqlite',
            file_size_bytes: 0,
            schema_version: 1,
            integrity_status: 'ok',
            status: 'ready',
            error: null,
            candle_count: 500,
            earliest_ms: 1_680_000_000_000,
            latest_ms: 1_700_010_000_000,
            symbols: [
              {
                symbol_id: 'EURUSD_id',
                symbol_name: 'EURUSD',
                timeframe_id: '1h',
                candle_count: 400,
                earliest_ms: 1_680_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
              {
                symbol_id: 'GBPUSD_id',
                symbol_name: 'GBPUSD',
                timeframe_id: '1h',
                candle_count: 100,
                earliest_ms: 1_695_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
            ],
          },
          {
            timeframe_id: '4h',
            db_path: '/tmp/4h.sqlite',
            rel_path: 'OHLCV/4h.sqlite',
            file_size_bytes: 0,
            schema_version: 1,
            integrity_status: 'ok',
            status: 'ready',
            error: null,
            candle_count: 200,
            earliest_ms: 1_680_000_000_000,
            latest_ms: 1_700_010_000_000,
            symbols: [
              {
                symbol_id: 'EURUSD_id',
                symbol_name: 'EURUSD',
                timeframe_id: '4h',
                candle_count: 200,
                earliest_ms: 1_680_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
            ],
          },
          {
            timeframe_id: '1m',
            db_path: '/tmp/1m.sqlite',
            rel_path: 'OHLCV/1m.sqlite',
            file_size_bytes: 0,
            schema_version: 1,
            integrity_status: 'ok',
            status: 'ready',
            error: null,
            candle_count: 167,
            earliest_ms: 1_700_000_000_000,
            latest_ms: 1_700_010_000_000,
            symbols: [
              {
                symbol_id: 'EURUSD_id',
                symbol_name: 'EURUSD',
                timeframe_id: '1m',
                candle_count: 167,
                earliest_ms: 1_700_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
            ],
          },
          {
            timeframe_id: '5m',
            db_path: '/tmp/5m.sqlite',
            rel_path: 'OHLCV/5m.sqlite',
            file_size_bytes: 0,
            schema_version: 1,
            integrity_status: 'ok',
            status: 'ready',
            error: null,
            candle_count: 3337,
            earliest_ms: 1_690_000_000_000,
            latest_ms: 1_700_010_000_000,
            symbols: [
              {
                symbol_id: 'EURUSD_id',
                symbol_name: 'EURUSD',
                timeframe_id: '5m',
                candle_count: 3337,
                earliest_ms: 1_690_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
            ],
          },
          {
            timeframe_id: '15m',
            db_path: '/tmp/15m.sqlite',
            rel_path: 'OHLCV/15m.sqlite',
            file_size_bytes: 0,
            schema_version: 1,
            integrity_status: 'ok',
            status: 'ready',
            error: null,
            candle_count: 100,
            earliest_ms: 1_690_000_000_000,
            latest_ms: 1_700_010_000_000,
            symbols: [
              {
                symbol_id: 'GBPUSD_id',
                symbol_name: 'GBPUSD',
                timeframe_id: '15m',
                candle_count: 100,
                earliest_ms: 1_690_000_000_000,
                latest_ms: 1_700_010_000_000,
                is_complete_history: true,
                coverage_segment_count: 1,
              },
            ],
          },
        ],
        symbol_datasets: [],
      },
    ],
    ...overrides,
  };
}

function makeBars(startMs: number, stepMs: number, count: number): Array<{ time: number }> {
  const out: Array<{ time: number }> = [];
  for (let i = 0; i < count; i++) {
    out.push({ time: startMs + i * stepMs });
  }
  return out;
}

test('discoverStoredStepTimeframes - discovers, filters <= chartTimeframe, and sorts finest-to-coarsest', () => {
  const inspection = makeInspection();
  const options = discoverStoredStepTimeframes(inspection, 'EURUSD', '1h');

  // 4h is excluded (> 1h); 15m is only for GBPUSD; result should be [1m, 5m, 1h]
  assert.deepStrictEqual(
    options.map((o) => o.label),
    ['1m', '5m', '1h']
  );
  assert.deepStrictEqual(
    options.map((o) => o.durationMs),
    [60_000, 300_000, 3_600_000]
  );
});

test('discoverStoredStepTimeframes - isolates datasets per symbol', () => {
  const inspection = makeInspection();
  const gbpOptions = discoverStoredStepTimeframes(inspection, 'GBPUSD', '1h');
  assert.deepStrictEqual(
    gbpOptions.map((o) => o.label),
    ['15m', '1h']
  );
});

test('discoverStoredStepTimeframes - always includes currently loaded chart timeframe when metadata is missing', () => {
  const emptyInspection = makeInspection({ accounts: [] });
  const options = discoverStoredStepTimeframes(emptyInspection, 'EURUSD', '4h');
  assert.strictEqual(options.length, 1);
  assert.strictEqual(options[0].canonicalId, '4h');
  assert.strictEqual(options[0].label, '4h');

  const nullOptions = discoverStoredStepTimeframes(null, 'EURUSD', 'H1');
  assert.strictEqual(nullOptions.length, 1);
  assert.strictEqual(nullOptions[0].canonicalId, '1h');
});

test('evaluateStepIntervalCoverage - full continuous coverage across [bucketStart, replayTimestamp]', () => {
  const bucketStart = 1_700_000_400_000;
  const replayTimestamp = 1_700_002_200_000; // +30m (7 x 5m bars: 0,5,10,15,20,25,30)
  const candidate: StoredTimeframeMetadata = {
    canonicalId: '5m',
    label: '5m',
    durationMs: 300_000,
    candleCount: 100,
    earliestMs: 1_699_990_000_000,
    latestMs: 1_700_010_000_000,
    isCompleteHistory: true,
    coverageSegments: [],
  };
  const bars = makeBars(bucketStart - 600_000, 300_000, 20);

  const res = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars,
  });

  assert.strictEqual(res.stored, true);
  assert.strictEqual(res.covered, true);
  assert.strictEqual(res.verificationLevel, 'candles_verified');
  assert.strictEqual(res.reason, null);
});

test('evaluateStepIntervalCoverage - partial coverage (starts mid-bucket or ends before cursor) is rejected', () => {
  const bucketStart = 1_700_000_400_000;
  const replayTimestamp = 1_700_002_200_000;

  // Starts 10m late into the bucket
  const lateStartCandidate: StoredTimeframeMetadata = {
    canonicalId: '5m',
    label: '5m',
    durationMs: 300_000,
    candleCount: 50,
    earliestMs: bucketStart + 600_000,
    latestMs: 1_700_010_000_000,
    isCompleteHistory: false,
    coverageSegments: [],
  };
  const lateRes = evaluateStepIntervalCoverage({
    candidate: lateStartCandidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
  });
  assert.strictEqual(lateRes.stored, true);
  assert.strictEqual(lateRes.covered, false);
  assert.strictEqual(lateRes.reason, 'OUT_OF_RANGE');

  // Metadata covers outer range, but actual bars start 5m late inside bucket
  const wideBoundsCandidate: StoredTimeframeMetadata = {
    ...lateStartCandidate,
    earliestMs: bucketStart - 3_600_000,
  };
  const lateBars = makeBars(bucketStart + 300_000, 300_000, 10);
  const lateBarsRes = evaluateStepIntervalCoverage({
    candidate: wideBoundsCandidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars: lateBars,
  });
  assert.strictEqual(lateBarsRes.stored, true);
  assert.strictEqual(lateBarsRes.covered, false);
  assert.strictEqual(lateBarsRes.reason, 'MISSING_BUCKET_START');

  // Ends 1 bar too early before replayTimestamp
  const shortTailBars = makeBars(bucketStart, 300_000, 6); // last bar is +25m, cursor is +30m
  const shortTailRes = evaluateStepIntervalCoverage({
    candidate: wideBoundsCandidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars: shortTailBars,
  });
  assert.strictEqual(shortTailRes.stored, true);
  assert.strictEqual(shortTailRes.covered, false);
  assert.strictEqual(shortTailRes.reason, 'INCOMPLETE_TAIL');
});

test('evaluateStepIntervalCoverage - detects missing candles inside a reported coverage_segments range', () => {
  const bucketStart = 1_700_000_400_000;
  const replayTimestamp = 1_700_002_200_000;
  const candidate: StoredTimeframeMetadata = {
    canonicalId: '5m',
    label: '5m',
    durationMs: 300_000,
    candleCount: 1000,
    earliestMs: bucketStart - 86_400_000,
    latestMs: replayTimestamp + 86_400_000,
    isCompleteHistory: true,
    coverageSegments: [
      {
        segment_id: 'seg-wide',
        account_id: 'acc-1',
        symbol_id: 'EURUSD',
        timeframe_id: '5m',
        range_start_ms: bucketStart - 86_400_000,
        range_end_ms: replayTimestamp + 86_400_000,
        bar_count: 1000,
        is_complete_history: 1,
        last_import_id: 'imp',
        verified_at: 1,
      },
    ],
  };

  // Remove the +15m candle from the middle of the interval
  const barsWithHole = makeBars(bucketStart, 300_000, 8).filter(
    (b) => b.time !== bucketStart + 3 * 300_000
  );

  const res = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars: barsWithHole,
  });

  assert.strictEqual(res.stored, true);
  assert.strictEqual(res.covered, false);
  assert.strictEqual(res.reason, 'MISSING_CANDLES');
});

test('evaluateStepIntervalCoverage - rejects unexplained gaps from gapReport but allows known market closures', () => {
  const bucketStart = 1_700_000_400_000;
  const replayTimestamp = 1_700_002_200_000;
  const candidate: StoredTimeframeMetadata = {
    canonicalId: '5m',
    label: '5m',
    durationMs: 300_000,
    candleCount: 1000,
    earliestMs: bucketStart - 86_400_000,
    latestMs: replayTimestamp + 86_400_000,
    isCompleteHistory: false,
    coverageSegments: [],
  };

  const barsWithGap = makeBars(bucketStart, 300_000, 8).filter(
    (b) => b.time !== bucketStart + 2 * 300_000
  );

  const unexplainedGapReport: Mt5GapReport = {
    canonical_timeframe: '5m',
    candle_count: 1000,
    earliest_ms: candidate.earliestMs,
    latest_ms: candidate.latestMs,
    is_complete_history: false,
    schedule_available: true,
    schedule_status: 'available',
    known_closure_count: 0,
    unexplained_gap_count: 1,
    uncertain_gap_count: 0,
    gaps: [
      {
        gap_start_ms: bucketStart + 2 * 300_000,
        gap_end_ms: bucketStart + 2 * 300_000,
        previous_candle_ms: bucketStart + 300_000,
        next_candle_ms: bucketStart + 3 * 300_000,
        missing_bars_estimate: 1,
        classification: 'unexplained_gap',
        reason: 'Missing bar',
      },
    ],
  };

  const unexplainedRes = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars: barsWithGap,
    gapReport: unexplainedGapReport,
  });
  assert.strictEqual(unexplainedRes.covered, false);
  assert.strictEqual(unexplainedRes.reason, 'UNEXPLAINED_GAP');

  const knownClosureReport: Mt5GapReport = {
    ...unexplainedGapReport,
    known_closure_count: 1,
    unexplained_gap_count: 0,
    gaps: [
      {
        ...unexplainedGapReport.gaps[0],
        classification: 'known_market_closure',
        reason: 'Maintenance break',
      },
    ],
  };

  const closureRes = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp,
    bars: barsWithGap,
    gapReport: knownClosureReport,
  });
  assert.strictEqual(closureRes.covered, true);
  assert.strictEqual(closureRes.reason, null);
});

test('evaluateStepIntervalCoverage - exact boundary timestamps and chart timeframe self-option', () => {
  const bucketStart = 1_700_000_400_000;
  const stepMs = 300_000;
  const candidate: StoredTimeframeMetadata = {
    canonicalId: '5m',
    label: '5m',
    durationMs: stepMs,
    candleCount: 12,
    earliestMs: bucketStart,
    latestMs: bucketStart + 11 * stepMs,
    isCompleteHistory: true,
    coverageSegments: [],
  };
  const bars = makeBars(bucketStart, stepMs, 12);

  // Exact start boundary: replayTimestamp === bucketStart
  const atStart = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp: bucketStart,
    bars,
  });
  assert.strictEqual(atStart.covered, true);

  // Exact last covered candle + (duration - 1) ms
  const atLastCoveredMs = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp: bucketStart + 11 * stepMs + (stepMs - 1),
    bars,
  });
  assert.strictEqual(atLastCoveredMs.covered, true);

  // 1ms past the last covered candle's close -> OUT_OF_RANGE
  const pastLastCoveredMs = evaluateStepIntervalCoverage({
    candidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp: bucketStart + 12 * stepMs,
    bars,
  });
  assert.strictEqual(pastLastCoveredMs.covered, false);
  assert.strictEqual(pastLastCoveredMs.reason, 'OUT_OF_RANGE');

  // Chart timeframe itself is always enabled even with 0 stored metadata
  const selfCandidate: StoredTimeframeMetadata = {
    canonicalId: '1h',
    label: '1h',
    durationMs: 3_600_000,
    candleCount: 0,
    earliestMs: null,
    latestMs: null,
    isCompleteHistory: false,
    coverageSegments: [],
  };
  const selfRes = evaluateStepIntervalCoverage({
    candidate: selfCandidate,
    chartTimeframe: '1h',
    bucketStart,
    replayTimestamp: bucketStart + 12 * stepMs,
  });
  assert.strictEqual(selfRes.stored, true);
  assert.strictEqual(selfRes.covered, true);
  assert.strictEqual(selfRes.verificationLevel, 'self');
});
