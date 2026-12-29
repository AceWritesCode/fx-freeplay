import test from 'node:test';
import assert from 'node:assert/strict';
import type { OHLCV } from '@luxalgo/vela';
import {
  computeReplayTimeframeCut,
  mergeReplaySourceSnapshot,
  resolveCompletedBarCursor,
} from '../src/features/charting-workspace/state/replayTimeframeBridge.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 0, 1, 8, 30, 0); // 08:30

function buildM1AndH1Fixture() {
  // Build 1m bars covering 08:30 -> 11:59 (3.5 hours)
  const m1Bars: OHLCV[] = [];
  for (let i = 0; i < 210; i++) {
    const t = T0 + i * MIN;
    const base = 100 + i * 0.5;
    m1Bars.push({
      time: t,
      open: base,
      high: base + 1,
      low: base - 0.5,
      close: base + 0.4,
      volume: 10,
    });
  }

  // Build H1 bars at 08:30 (30m stub), 09:00, 10:00, 11:00
  const bucketStarts = [
    T0,                    // 08:30
    T0 + 30 * MIN,         // 09:00
    T0 + 90 * MIN,         // 10:00
    T0 + 150 * MIN,        // 11:00
  ];
  const h1Bars: OHLCV[] = bucketStarts.map((start, idx) => {
    const end = idx + 1 < bucketStarts.length ? bucketStarts[idx + 1] : T0 + 210 * MIN;
    const slice = m1Bars.filter((b) => b.time >= start && b.time < end);
    return {
      time: start,
      open: slice[0].open,
      high: Math.max(...slice.map((b) => b.high)),
      low: Math.min(...slice.map((b) => b.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((s, b) => s + (b.volume ?? 0), 0),
    };
  });

  // Also build an explicit 09:30 -> 10:00 -> 11:00 bucket fixture matching user's exact example
  const h1HalfHourStarts = [
    T0,                    // 08:30
    T0 + 60 * MIN,         // 09:30
    T0 + 90 * MIN,         // 10:00
    T0 + 150 * MIN,        // 11:00
  ];
  const h1HalfHourBars: OHLCV[] = h1HalfHourStarts.map((start, idx) => {
    const end = idx + 1 < h1HalfHourStarts.length ? h1HalfHourStarts[idx + 1] : T0 + 210 * MIN;
    const slice = m1Bars.filter((b) => b.time >= start && b.time < end);
    return {
      time: start,
      open: slice[0].open,
      high: Math.max(...slice.map((b) => b.high)),
      low: Math.min(...slice.map((b) => b.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((s, b) => s + (b.volume ?? 0), 0),
    };
  });

  return { m1Bars, h1Bars, h1HalfHourBars };
}

test('LTF 09:36 -> HTF shows partial developing candle up to 09:36 and preserves exact cursor', () => {
  const { m1Bars, h1HalfHourBars } = buildM1AndH1Fixture();
  const cursor0936 = T0 + 66 * MIN; // 09:36
  const bucket0930 = T0 + 60 * MIN; // 09:30
  const bucket0830 = T0;            // 08:30
  const bucket1000 = T0 + 90 * MIN; // 10:00

  const plan = computeReplayTimeframeCut({
    targetBars: h1HalfHourBars,
    targetTfMs: HOUR,
    canonicalCursorTime: cursor0936,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });

  assert.equal(plan.isPartial, true);
  assert.equal(plan.cutFrom, bucket0830, 'cuts strictly before developing 09:30 bar so full 09:30 is queued');
  assert.equal(plan.bucketStart, bucket0930);
  assert.equal(plan.bucketNextTime, bucket1000);
  assert.equal(plan.preservedCursorTime, cursor0936, 'preserves exact 09:36 cursor instead of snapping to 09:30');

  assert.ok(plan.formingCandle);
  const expectedSlice = m1Bars.filter((b) => b.time >= bucket0930 && b.time <= cursor0936);
  assert.equal(expectedSlice.length, 7); // 09:30, 09:31, ..., 09:36
  assert.equal(plan.formingCandle.time, bucket0930);
  assert.equal(plan.formingCandle.open, expectedSlice[0].open);
  assert.equal(plan.formingCandle.close, expectedSlice[expectedSlice.length - 1].close);
  assert.equal(plan.formingCandle.high, Math.max(...expectedSlice.map((b) => b.high)));
  assert.equal(plan.formingCandle.low, Math.min(...expectedSlice.map((b) => b.low)));
  assert.equal(plan.formingCandle.volume, 70);

  // Must NOT equal the full 09:30-10:00 bar (no look-ahead!)
  const full0930Bar = h1HalfHourBars[1];
  assert.ok(plan.formingCandle.close < full0930Bar.close);
  assert.ok(plan.formingCandle.high < full0930Bar.high);
});

test('HTF -> LTF without stepping restores exact 09:36 cursor without going back', () => {
  const { m1Bars, h1HalfHourBars } = buildM1AndH1Fixture();
  const cursor0936 = T0 + 66 * MIN;

  const toHtf = computeReplayTimeframeCut({
    targetBars: h1HalfHourBars,
    targetTfMs: HOUR,
    canonicalCursorTime: cursor0936,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });

  const backToLtf = computeReplayTimeframeCut({
    targetBars: m1Bars,
    targetTfMs: MIN,
    canonicalCursorTime: toHtf.preservedCursorTime,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });

  assert.equal(backToLtf.isPartial, false);
  assert.equal(backToLtf.formingCandle, null);
  assert.equal(backToLtf.cutFrom, cursor0936);
  assert.equal(backToLtf.preservedCursorTime, cursor0936);
});

test('Stepping forward twice on HTF from partial 09:36 advances to end of 09:30 bucket then end of 10:00 bucket', () => {
  const { m1Bars, h1HalfHourBars } = buildM1AndH1Fixture();
  const bucket0930 = T0 + 60 * MIN;
  const bucket1000 = T0 + 90 * MIN;
  const bucket1100 = T0 + 150 * MIN;

  // Step 1 completes the developing 09:30 bar (09:36 -> 10:00)
  const afterStep1Cursor = resolveCompletedBarCursor(bucket0930, h1HalfHourBars, HOUR);
  assert.equal(afterStep1Cursor, bucket1000 - 1);

  const ltfAfterStep1 = computeReplayTimeframeCut({
    targetBars: m1Bars,
    targetTfMs: MIN,
    canonicalCursorTime: afterStep1Cursor,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });
  const revealedAfterStep1 = m1Bars.filter((b) => b.time <= ltfAfterStep1.cutFrom);
  assert.equal(revealedAfterStep1[revealedAfterStep1.length - 1].time, bucket1000 - MIN); // 09:59

  // Step 2 completes the 10:00 bar (10:00 -> 11:00)
  const afterStep2Cursor = resolveCompletedBarCursor(bucket1000, h1HalfHourBars, HOUR);
  assert.equal(afterStep2Cursor, bucket1100 - 1);

  const ltfAfterStep2 = computeReplayTimeframeCut({
    targetBars: m1Bars,
    targetTfMs: MIN,
    canonicalCursorTime: afterStep2Cursor,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });
  const revealedAfterStep2 = m1Bars.filter((b) => b.time <= ltfAfterStep2.cutFrom);
  assert.equal(revealedAfterStep2[revealedAfterStep2.length - 1].time, bucket1100 - MIN); // 10:59
});

test('Last LTF bar of bucket (09:59) is treated as complete on HTF (not partial)', () => {
  const { m1Bars, h1HalfHourBars } = buildM1AndH1Fixture();
  const cursor0959 = T0 + 89 * MIN; // 09:59

  const plan = computeReplayTimeframeCut({
    targetBars: h1HalfHourBars,
    targetTfMs: HOUR,
    canonicalCursorTime: cursor0959,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });

  assert.equal(plan.isPartial, false);
  assert.equal(plan.formingCandle, null);
  assert.equal(plan.preservedCursorTime, cursor0959);
});

test('mergeReplaySourceSnapshot keeps finest timeframe source across LTF -> HTF -> HTF switches', () => {
  const { m1Bars, h1Bars } = buildM1AndH1Fixture();
  const m1Snap = { symbol: 'EURUSD', timeframe: '1m', tfMs: MIN, bars: m1Bars };
  const h1Snap = { symbol: 'EURUSD', timeframe: '1h', tfMs: HOUR, bars: h1Bars };
  const otherSymbolSnap = { symbol: 'GBPUSD', timeframe: '1h', tfMs: HOUR, bars: h1Bars };

  const afterM1 = mergeReplaySourceSnapshot(null, m1Snap);
  assert.equal(afterM1.timeframe, '1m');

  const afterH1 = mergeReplaySourceSnapshot(afterM1, h1Snap);
  assert.equal(afterH1.timeframe, '1m', 'must retain finer 1m source');

  const afterSymbolChange = mergeReplaySourceSnapshot(afterH1, otherSymbolSnap);
  assert.equal(afterSymbolChange.symbol, 'GBPUSD');
  assert.equal(afterSymbolChange.timeframe, '1h');
});

test('First bar in HTF dataset gracefully falls back to non-partial while preserving cursor', () => {
  const { m1Bars, h1Bars } = buildM1AndH1Fixture();
  const cursor0836 = T0 + 6 * MIN;

  const plan = computeReplayTimeframeCut({
    targetBars: h1Bars,
    targetTfMs: HOUR,
    canonicalCursorTime: cursor0836,
    sourceBars: m1Bars,
    sourceTfMs: MIN,
  });

  assert.equal(plan.isPartial, false);
  assert.equal(plan.formingCandle, null);
  assert.equal(plan.preservedCursorTime, cursor0836);
});
