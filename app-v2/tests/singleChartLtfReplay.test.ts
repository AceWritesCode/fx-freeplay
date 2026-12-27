import test from 'node:test';
import assert from 'node:assert';
import type { OHLCV } from '@luxalgo/vela';
import { SingleChartLtfReplaySession } from '../src/features/charting-workspace/state/singleChartLtfReplay.ts';

function buildCandles(
  startMs: number,
  stepMs: number,
  count: number,
  basePrice: number = 1.1000
): OHLCV[] {
  const out: OHLCV[] = [];
  for (let i = 0; i < count; i++) {
    const open = Number((basePrice + i * 0.0002).toFixed(5));
    const close = Number((open + (i % 2 === 0 ? 0.0005 : -0.0003)).toFixed(5));
    const high = Number((Math.max(open, close) + 0.0004).toFixed(5));
    const low = Number((Math.min(open, close) - 0.0004).toFixed(5));
    out.push({
      time: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: 10 + i,
    });
  }
  return out;
}

function aggregateManual(bars: readonly OHLCV[], bucketTime: number): OHLCV {
  return {
    time: bucketTime,
    open: bars[0].open,
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    close: bars[bars.length - 1].close,
    volume: bars.reduce((s, b) => s + (b.volume ?? 0), 0),
  };
}

test('SingleChartLtfReplaySession - H1 chart replaying M5 progressively aggregates OHLCV and finalizes across buckets', () => {
  const start = 1_700_006_400_000; // aligned hour
  const M5 = 300_000;
  const H1 = 3_600_000;

  const m5Bars = buildCandles(start, M5, 36); // 3 full H1 hours (0, 1, 2)
  const h1Bars: OHLCV[] = [
    aggregateManual(m5Bars.slice(0, 12), start),
    aggregateManual(m5Bars.slice(12, 24), start + H1),
    aggregateManual(m5Bars.slice(24, 36), start + 2 * H1),
  ];

  // Start at first M5 candle of H1 bucket 1
  const session = new SingleChartLtfReplaySession({
    htfBars: h1Bars,
    ltfBars: m5Bars,
    ltfTimeframe: '5m',
    targetTimestamp: start + H1,
  });

  assert.strictEqual(session.bucketStart, start + H1);
  assert.strictEqual(session.ltfCursorTime, start + H1);
  assert.deepStrictEqual(session.formingCandle, { ...m5Bars[12], time: start + H1 });

  // Step through remaining 11 M5 candles of bucket 1
  for (let i = 1; i < 12; i++) {
    const step = session.stepForward();
    assert.strictEqual(step.stepped, true);
    assert.strictEqual(step.bucketChanged, false);
    assert.strictEqual(step.ltfCursorTime, start + H1 + i * M5);
    assert.deepStrictEqual(step.formingCandle, aggregateManual(m5Bars.slice(12, 12 + i + 1), start + H1));
  }

  // Next step crosses into H1 bucket 2 -> finalizes bucket 1 and starts forming bucket 2
  const boundaryStep = session.stepForward();
  assert.strictEqual(boundaryStep.stepped, true);
  assert.strictEqual(boundaryStep.bucketChanged, true);
  assert.deepStrictEqual(boundaryStep.finalizedPrevCandle, h1Bars[1]);
  assert.strictEqual(boundaryStep.currentBucketStart, start + 2 * H1);
  assert.strictEqual(boundaryStep.ltfCursorTime, start + 2 * H1);
  assert.deepStrictEqual(boundaryStep.formingCandle, { ...m5Bars[24], time: start + 2 * H1 });
});

test('SingleChartLtfReplaySession - H4 chart replaying H1 and M15 with mid-candle seek and stepBackward', () => {
  const start = 1_700_006_400_000;
  const M15 = 900_000;
  const H1 = 3_600_000;
  const H4 = 4 * H1;

  const m15Bars = buildCandles(start, M15, 32); // 8 hours = 2 H4 buckets
  const h1Bars: OHLCV[] = [];
  for (let h = 0; h < 8; h++) {
    h1Bars.push(aggregateManual(m15Bars.slice(h * 4, (h + 1) * 4), start + h * H1));
  }
  const h4Bars: OHLCV[] = [
    aggregateManual(m15Bars.slice(0, 16), start),
    aggregateManual(m15Bars.slice(16, 32), start + H4),
  ];

  // Mid-candle cutpoint at H4 bucket 1 + 45m (4th M15 bar of bucket 1 -> indices 16..19)
  const m15Session = new SingleChartLtfReplaySession({
    htfBars: h4Bars,
    ltfBars: m15Bars,
    ltfTimeframe: '15m',
    targetTimestamp: start + H4 + 3 * M15,
  });

  assert.strictEqual(m15Session.bucketStart, start + H4);
  assert.deepStrictEqual(m15Session.formingCandle, aggregateManual(m15Bars.slice(16, 20), start + H4));

  // Step backward within same H4 bucket (indices 16..18)
  const back1 = m15Session.stepBackward();
  assert.strictEqual(back1.stepped, true);
  assert.strictEqual(back1.bucketChanged, false);
  assert.strictEqual(back1.ltfCursorTime, start + H4 + 2 * M15);
  assert.deepStrictEqual(back1.formingCandle, aggregateManual(m15Bars.slice(16, 19), start + H4));

  // Step backward to start of bucket 1, then cross backward into bucket 0
  m15Session.stepBackward(); // idx 17
  m15Session.stepBackward(); // idx 16
  const crossBack = m15Session.stepBackward(); // idx 15 (last bar of bucket 0)
  assert.strictEqual(crossBack.stepped, true);
  assert.strictEqual(crossBack.bucketChanged, true);
  assert.strictEqual(crossBack.currentBucketStart, start);
  assert.deepStrictEqual(crossBack.formingCandle, h4Bars[0]);

  // Verify H4 with H1 step interval using end_of_bucket transition mode
  const h1Session = new SingleChartLtfReplaySession({
    htfBars: h4Bars,
    ltfBars: h1Bars,
    ltfTimeframe: '1h',
    targetTimestamp: start,
    startMode: 'end_of_bucket',
  });
  assert.strictEqual(h1Session.ltfCursorTime, start + 3 * H1);
  assert.deepStrictEqual(h1Session.formingCandle, h4Bars[0]);

  const nextH1 = h1Session.stepForward();
  assert.strictEqual(nextH1.bucketChanged, true);
  assert.strictEqual(nextH1.currentBucketStart, start + H4);
  assert.strictEqual(nextH1.ltfCursorTime, start + H4);
  assert.deepStrictEqual(nextH1.formingCandle, { ...h1Bars[4], time: start + H4 });
});
