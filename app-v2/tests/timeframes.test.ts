import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import spec from '../shared/timeframes.spec.json' with { type: 'json' };
import { TimeframeService } from '../src/shared/timeframes.ts';
import {
  detectBrokerTimezoneFromProbe,
  findMatchingTimezoneForOffset,
  runBrokerTimezoneCalibration,
} from '../src/features/charting-workspace/state/timezones.ts';
import {
  resolveEffectiveTimezone,
  resolveEffectiveBrokerTimezone,
} from '../src/features/charting-workspace/vela/velaCanvasSettings.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_DIR = path.resolve(__dirname, '../mt5-bridge');

test('TimeframeService passes all shared spec fixtures', () => {
  for (const fx of spec.test_fixtures) {
    const avail = 'available_sources' in fx ? fx.available_sources : undefined;
    const res = TimeframeService.resolve(fx.input, avail);
    assert.equal(res.valid, fx.valid, `valid mismatch for '${fx.input}'`);

    if (!fx.valid) {
      assert.equal(res.error_code, fx.error_code, `error_code mismatch for '${fx.input}'`);
      assert.equal(res.canonical_id, null);
      continue;
    }

    assert.equal(res.canonical_id, fx.canonical_id);
    assert.equal(res.label, fx.label);
    assert.equal(res.kind, fx.kind);
    assert.equal(res.duration_ms, fx.duration_ms);
    assert.equal(res.mt5_native, fx.mt5_native);
    assert.equal(res.mt5_constant, fx.mt5_constant);
    assert.equal(res.mt5_enum, fx.mt5_enum);
    assert.equal(res.is_custom, fx.is_custom);
    assert.equal(res.chart_engine_supported, fx.chart_engine_supported);
    assert.equal(res.resolution_mode, fx.resolution_mode);
    if ('selected_source' in fx) {
      assert.equal(res.selected_source, fx.selected_source);
    }
  }
});

test('Calendar timeframes have null duration_ms and canonical IDs match Vela timeframeToMs', async () => {
  const { timeframeToMs } = await import('@luxalgo/vela');

  for (const calId of ['D', 'W', 'M']) {
    const res = TimeframeService.resolve(calId);
    assert.equal(res.valid, true);
    assert.equal(res.kind, 'calendar');
    assert.equal(res.duration_ms, null);
  }

  for (const nativeEntry of TimeframeService.getAllNative()) {
    const res = TimeframeService.resolve(nativeEntry.id);
    assert.equal(res.valid, true);
    if (res.kind === 'fixed' && res.duration_ms !== null) {
      assert.equal(
        timeframeToMs(res.canonical_id!),
        res.duration_ms,
        `Vela timeframeToMs mismatch for ${res.canonical_id}`
      );
    }
  }

  // Monthly 'M' must map to monthly in Vela (2592000000 ms), never 1m (60000 ms)
  assert.equal(timeframeToMs(TimeframeService.normalizeOrThrow('MN1')), 2592000000);
  assert.equal(timeframeToMs(TimeframeService.normalizeOrThrow('M1')), 60000);
});

test('TypeScript and Python TimeframeService produce identical resolution outputs', () => {
  const probeInputs = [
    '1m', 'm1', 'M1', '5m', '15m', '30m', '1h', 'H1', '60', '4h', 'H4',
    'D', 'D1', 'Daily', 'W', 'W1', 'M', 'MN1', 'Monthly',
    '45m', '7m', '5h', '2D', '2W',
    '1M', '3M', '3mo', '0m', '-1m', '9999m', '', 'INVALID',
  ];

  const pyScript = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(BRIDGE_DIR)})`,
    'from timeframes import TimeframeService',
    'inputs = json.loads(sys.stdin.read())',
    'out = [TimeframeService.resolve(x, ["15m", "1h", "D"]) for x in inputs]',
    'print(json.dumps(out))',
  ].join('\n');

  const stdout = execFileSync('python', ['-c', pyScript], {
    input: JSON.stringify(probeInputs),
    encoding: 'utf-8',
  });
  const pyResults = JSON.parse(stdout.trim());

  assert.equal(pyResults.length, probeInputs.length);
  for (let i = 0; i < probeInputs.length; i++) {
    const tsRes = TimeframeService.resolve(probeInputs[i], ['15m', '1h', 'D']);
    assert.deepEqual(
      tsRes,
      pyResults[i],
      `TS/Python mismatch for input '${probeInputs[i]}'`
    );
  }

  assert.deepEqual(
    TimeframeService.getStandardSelectorTimeframes().map((t) => t.id),
    [
      '1m', '2m', '3m', '4m', '5m', '6m', '10m', '12m', '15m', '20m', '30m',
      '1h', '2h', '3h', '4h', '6h', '8h', '12h',
      'D', 'W', 'M',
    ]
  );
  for (const tf of ['7m', '45m', '5h', '2D', '3W']) {
    assert.equal(TimeframeService.isStandardSelectorSupported(tf), false);
    const res = TimeframeService.resolve(tf);
    assert.equal(res.valid, true);
    assert.equal(res.is_custom, true);
  }
});

test('detectBrokerTimezoneFromProbe correctly calculates live broker timezone, guards against weekends and stale ticks', () => {
  // Wednesday Nov 18 2026, 14:00:00 UTC (1795000800000 ms)
  const wednesdayUtcMs = Date.UTC(2026, 10, 18, 14, 0, 0);

  // 1. Live tick on weekday with UTC+2 broker (EET)
  const brokerTickUtcPlus2 = Date.UTC(2026, 10, 18, 16, 0, 2); // 2s age
  const resPlus2 = detectBrokerTimezoneFromProbe(brokerTickUtcPlus2, wednesdayUtcMs);
  assert.equal(resPlus2.isLive, true);
  assert.equal(resPlus2.offsetMinutes, 120);
  assert.equal(resPlus2.timezone, 'Europe/Athens');
  assert.equal(resPlus2.reason, 'live_tick');

  // 2. Live tick on weekday with UTC-5 broker (New York)
  const brokerTickUtcMinus5 = Date.UTC(2026, 10, 18, 9, 0, 1); // 1s age
  const resMinus5 = detectBrokerTimezoneFromProbe(brokerTickUtcMinus5, wednesdayUtcMs);
  assert.equal(resMinus5.isLive, true);
  assert.equal(resMinus5.offsetMinutes, -300);
  assert.equal(resMinus5.timezone, 'America/New_York');
  assert.equal(resMinus5.reason, 'live_tick');

  // 3. Weekend market closure guard (Saturday Nov 21 2026, 10:00:00 UTC)
  const saturdayUtcMs = Date.UTC(2026, 10, 21, 10, 0, 0);
  const fridayCloseBrokerTick = Date.UTC(2026, 10, 20, 23, 59, 0);
  const resWeekend = detectBrokerTimezoneFromProbe(fridayCloseBrokerTick, saturdayUtcMs);
  assert.equal(resWeekend.isLive, false);
  assert.equal(resWeekend.reason, 'weekend_market_closed');
  assert.equal(resWeekend.timezone, 'Europe/Athens');

  // 4. Stale tick guard on weekday (> 5 minutes lag)
  const staleBrokerTick = Date.UTC(2026, 10, 18, 16, 0, 0) - 600_000; // 10 minutes old
  const resStale = detectBrokerTimezoneFromProbe(staleBrokerTick, wednesdayUtcMs);
  assert.equal(resStale.isLive, false);
  assert.equal(resStale.reason, 'stale_tick');
  assert.equal(resStale.timezone, 'Europe/Athens');

  // 5. Invalid / missing timestamp
  const resInvalid = detectBrokerTimezoneFromProbe(null, wednesdayUtcMs);
  assert.equal(resInvalid.isLive, false);
  assert.equal(resInvalid.reason, 'invalid_timestamp');
  assert.equal(resInvalid.timezone, 'Europe/Athens');

  // 6. findMatchingTimezoneForOffset mapping
  assert.equal(findMatchingTimezoneForOffset(120), 'Europe/Athens');
  assert.equal(findMatchingTimezoneForOffset(180), 'Europe/Athens');
  assert.equal(findMatchingTimezoneForOffset(0), 'Etc/UTC');
  assert.equal(findMatchingTimezoneForOffset(-300), 'America/New_York');
  assert.equal(findMatchingTimezoneForOffset(540), 'Asia/Tokyo');
});

test('resolveEffectiveTimezone respects Auto vs Manual mode and user target timezone', () => {
  // Auto mode uses autoDetectedBrokerTimezone
  assert.equal(
    resolveEffectiveTimezone({
      brokerTimezoneMode: 'auto',
      autoDetectedBrokerTimezone: 'Europe/Athens',
      brokerTimezoneLabel: 'America/New_York',
      timezoneAdjustmentEnabled: false,
    }),
    'Europe/Athens'
  );

  // Manual mode overrides with user-selected brokerTimezoneLabel
  assert.equal(
    resolveEffectiveTimezone({
      brokerTimezoneMode: 'manual',
      autoDetectedBrokerTimezone: 'Europe/Athens',
      brokerTimezoneLabel: 'America/New_York',
      timezoneAdjustmentEnabled: false,
    }),
    'America/New_York'
  );

  // When timezoneAdjustmentEnabled is true and target is specific zone (e.g. IST)
  assert.equal(
    resolveEffectiveTimezone({
      brokerTimezoneMode: 'manual',
      brokerTimezoneLabel: 'America/New_York',
      userTimezoneLabel: 'Asia/Kolkata',
      timezoneAdjustmentEnabled: true,
    }),
    'Asia/Kolkata'
  );

  // When timezoneAdjustmentEnabled is true and target is 'exchange', uses broker zone
  assert.equal(
    resolveEffectiveTimezone({
      brokerTimezoneMode: 'manual',
      brokerTimezoneLabel: 'America/New_York',
      userTimezoneLabel: 'exchange',
      timezoneAdjustmentEnabled: true,
    }),
    'America/New_York'
  );

  // When brokerTimezoneCalibrated is true, uses calibratedBrokerTimezone
  assert.equal(
    resolveEffectiveBrokerTimezone({
      brokerTimezoneMode: 'auto',
      brokerTimezoneCalibrated: true,
      calibratedBrokerTimezone: 'Europe/Athens',
      autoDetectedBrokerTimezone: 'Etc/UTC',
    }),
    'Europe/Athens'
  );
});

test('runBrokerTimezoneCalibration multi-sample verification handles live ticks and market closures', async () => {
  // 1. Live market: ticks advance across 3 samples
  let sampleCall = 0;
  // Broker server is UTC+2 (7200s ahead of UTC). Real UTC base:
  const baseUtcSec = Math.floor(Date.now() / 1000);
  const probeLive = () => {
    sampleCall++;
    // Tick advances 5 seconds each sample in broker server time (UTC+2)
    const brokerSec = baseUtcSec + 7200 + (sampleCall * 5);
    return brokerSec * 1000;
  };

  const resLive = await runBrokerTimezoneCalibration({
    getLatestProbe: probeLive,
    sampleIntervalMs: 1, // fast test interval
    sampleCount: 3,
  });

  assert.equal(resLive.status, 'calibrated');
  assert.equal(resLive.timezone, 'Europe/Athens');
  assert.equal(resLive.offsetMinutes, 120);
  assert.equal(resLive.reason, 'confirmed_live_ticks');

  // 2. Closed market: ticks are static across all samples
  const staticTick = (baseUtcSec + 7200) * 1000;
  const probeStatic = () => staticTick;

  const resStatic = await runBrokerTimezoneCalibration({
    getLatestProbe: probeStatic,
    sampleIntervalMs: 1,
    sampleCount: 3,
    fallbackTimezone: 'Europe/Athens',
  });

  assert.equal(resStatic.status, 'market_closed');
  assert.equal(resStatic.timezone, 'Europe/Athens');
  assert.equal(resStatic.reason, 'market_closed_static_data');

  // 3. No data available: returns error status with safe fallback
  const resNoData = await runBrokerTimezoneCalibration({
    getLatestProbe: () => null,
    sampleIntervalMs: 1,
    sampleCount: 3,
    fallbackTimezone: 'Europe/Athens',
  });

  assert.equal(resNoData.status, 'error');
  assert.equal(resNoData.timezone, 'Europe/Athens');
  assert.equal(resNoData.reason, 'no_tick_data_available');
});
