import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CustomBarRollupTracker,
  computeCustomBucketStartMs,
  resolveCustomTimeframeInfo,
} from '../src/features/charting-workspace/state/customTimeframes.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

test('resolveCustomTimeframeInfo selects coarsest exact divisor and flags native vs custom', () => {
  const m10 = resolveCustomTimeframeInfo('10m');
  assert.equal(m10.valid, true);
  assert.equal(m10.isCustom, false);

  const h8 = resolveCustomTimeframeInfo('8h');
  assert.equal(h8.valid, true);
  assert.equal(h8.isCustom, false);

  const h5 = resolveCustomTimeframeInfo('5h');
  assert.equal(h5.valid, true);
  assert.equal(h5.isCustom, true);
  assert.equal(h5.sourceTimeframe, '1h');

  const h5FromLocal = resolveCustomTimeframeInfo('5h', ['30m', '1m']);
  assert.equal(h5FromLocal.sourceTimeframe, '30m');

  const d2 = resolveCustomTimeframeInfo('2D');
  assert.equal(d2.valid, true);
  assert.equal(d2.isCustom, true);
  assert.equal(d2.sourceTimeframe, 'D');

  const m45 = resolveCustomTimeframeInfo('45m');
  assert.equal(m45.valid, true);
  assert.equal(m45.isCustom, true);
  assert.equal(m45.sourceTimeframe, '15m');

  const m7 = resolveCustomTimeframeInfo('7m');
  assert.equal(m7.valid, true);
  assert.equal(m7.isCustom, true);
  assert.equal(m7.sourceTimeframe, '1m');

  // Bare integers behave like TradingView (default to minutes unless native alias)
  const bare45 = resolveCustomTimeframeInfo('45');
  assert.equal(bare45.valid, true);
  assert.equal(bare45.canonicalId, '45m');
  assert.equal(bare45.isCustom, true);
  assert.equal(bare45.sourceTimeframe, '15m');

  const bare90 = resolveCustomTimeframeInfo('90');
  assert.equal(bare90.valid, true);
  assert.equal(bare90.canonicalId, '90m');
  assert.equal(bare90.isCustom, true);
  assert.equal(bare90.sourceTimeframe, '30m');

  const bare60 = resolveCustomTimeframeInfo('60');
  assert.equal(bare60.valid, true);
  assert.equal(bare60.canonicalId, '1h');
  assert.equal(bare60.isCustom, false);
});

test('computeCustomBucketStartMs anchors intraday 5h to UTC midnight and aligns 2W to Sunday', () => {
  const base = Date.UTC(2026, 0, 5, 0, 0, 0);
  const b0 = computeCustomBucketStartMs(base + 0 * HOUR_MS, 'h', 5, 5 * HOUR_MS);
  const b4 = computeCustomBucketStartMs(base + 4 * HOUR_MS, 'h', 5, 5 * HOUR_MS);
  const b5 = computeCustomBucketStartMs(base + 5 * HOUR_MS, 'h', 5, 5 * HOUR_MS);
  assert.equal(b0, base);
  assert.equal(b4, base);
  assert.equal(b5, base + 5 * HOUR_MS);

  const sun = Date.UTC(2026, 4, 3, 0, 0, 0);
  const wed = Date.UTC(2026, 4, 6, 12, 0, 0);
  assert.equal(
    computeCustomBucketStartMs(sun, 'W', 2, null),
    computeCustomBucketStartMs(wed, 'W', 2, null)
  );
  const d0 = Date.UTC(2026, 4, 1, 0, 0, 0);
  const d1 = d0 + DAY_MS;
  assert.equal(
    computeCustomBucketStartMs(d0, 'D', 2, null),
    computeCustomBucketStartMs(d1, 'D', 2, null)
  );
});

test('CustomBarRollupTracker rolls up forming ticks without double-counting volume', () => {
  const base = Date.UTC(2026, 0, 5, 0, 0, 0);
  const tracker = new CustomBarRollupTracker('h', 5, 5 * HOUR_MS);

  const tick1 = tracker.applySourceBar({
    open_time_ms: base,
    open: 100,
    high: 105,
    low: 99,
    close: 103,
    tick_volume: 10,
  });
  assert.equal(tick1.time, base);
  assert.equal(tick1.volume, 10);

  // Same 1h source bar updates volume from 10 -> 18 (delta = 8, total = 18)
  const tick2 = tracker.applySourceBar({
    open_time_ms: base,
    open: 100,
    high: 108,
    low: 99,
    close: 106,
    tick_volume: 18,
  });
  assert.equal(tick2.high, 108);
  assert.equal(tick2.close, 106);
  assert.equal(tick2.volume, 18);

  // Second 1h bar inside SAME 5h bucket (total volume = 18 + 12 = 30)
  const tick3 = tracker.applySourceBar({
    open_time_ms: base + HOUR_MS,
    open: 106,
    high: 107,
    low: 95,
    close: 97,
    tick_volume: 12,
  });
  assert.equal(tick3.time, base);
  assert.equal(tick3.open, 100);
  assert.equal(tick3.high, 108);
  assert.equal(tick3.low, 95);
  assert.equal(tick3.close, 97);
  assert.equal(tick3.volume, 30);

  // Next 5h bucket starts cleanly at base + 5h
  const nextBucket = tracker.applySourceBar({
    open_time_ms: base + 5 * HOUR_MS,
    open: 97,
    high: 102,
    low: 96,
    close: 101,
    tick_volume: 5,
  });
  assert.equal(nextBucket.time, base + 5 * HOUR_MS);
  assert.equal(nextBucket.open, 97);
  assert.equal(nextBucket.volume, 5);
});
