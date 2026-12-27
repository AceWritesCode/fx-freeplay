/**
 * Calculates discrete speed steps (in seconds per bar) based on the configured maximum and minimum bar durations.
 */
export function calculateSpeedSteps(
  maxDur: number = 3.0,
  minDur: number = 0.01,
  stepCount: number = 10
): number[] {
  const max = Math.max(0.01, maxDur ?? 3.0);
  const min = Math.min(max, Math.max(0.01, minDur ?? 0.01));
  const count = Math.max(2, stepCount ?? 10);

  if (Math.abs(max - min) < 0.0001) {
    return Array(count).fill(Number(max.toFixed(max < 0.1 ? 3 : 2)));
  }

  const ratio = Math.pow(min / max, 1 / (count - 1));
  const steps: number[] = [];

  for (let i = 0; i < count; i++) {
    const rawVal = i === 0 ? max : i === count - 1 ? min : max * Math.pow(ratio, i);
    const precision = rawVal < 0.1 ? 3 : 2;
    steps.push(Number(rawVal.toFixed(precision)));
  }

  for (let i = 1; i < steps.length; i++) {
    if (steps[i] >= steps[i - 1]) {
      const rawVal = max * Math.pow(ratio, i);
      steps[i] = Number(rawVal.toFixed(4));
    }
  }

  return steps;
}

/**
 * Finds the index of the speed step closest to the current speed.
 */
export function getClosestStepIndex(steps: number[], currentSpeed: number): number {
  if (!steps || steps.length === 0) return 0;
  let closestIdx = 0;
  let minDiff = Infinity;
  steps.forEach((step, idx) => {
    const diff = Math.abs(step - currentSpeed);
    if (diff < minDiff) {
      minDiff = diff;
      closestIdx = idx;
    }
  });
  return closestIdx;
}

export interface BucketBarMatch {
  readonly current: { time: number };
  readonly nextTime: number | null;
}

/**
 * Finds the latest candle in a sorted dataset whose opening time is <= targetTime,
 * and identifies the next candle's open time (if any).
 */
export function findBucketBar<T extends { time: number }>(
  targetTime: number,
  bars: readonly T[]
): { current: T; nextTime: number | null } | null {
  if (!bars || bars.length === 0) return null;
  let low = 0;
  let high = bars.length - 1;
  let bestIdx = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (bars[mid].time <= targetTime) {
      bestIdx = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (bestIdx < 0) return null;
  const current = bars[bestIdx];
  const nextTime = bestIdx + 1 < bars.length ? bars[bestIdx + 1].time : null;
  return { current, nextTime };
}

/**
 * Dynamically aggregates revealed lower-timeframe bars into an incomplete/forming
 * higher-timeframe candle for [bucketStart, canonicalTimestamp].
 */
export function aggregateFormingCandle<
  T extends { time: number; open: number; high: number; low: number; close: number; volume?: number }
>(
  bucketStart: number,
  canonicalTimestamp: number,
  driverBars: readonly T[]
): { time: number; open: number; high: number; low: number; close: number; volume: number } | null {
  if (!driverBars || driverBars.length === 0) return null;

  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < driverBars.length; i++) {
    const t = driverBars[i].time;
    if (t >= bucketStart && t <= canonicalTimestamp) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }

  if (firstIdx === -1 || lastIdx === -1) return null;

  const firstBar = driverBars[firstIdx];
  const lastBar = driverBars[lastIdx];

  let high = firstBar.high;
  let low = firstBar.low;
  let volume = 0;

  for (let i = firstIdx; i <= lastIdx; i++) {
    const b = driverBars[i];
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
    volume += b.volume ?? 0;
  }

  return {
    time: bucketStart,
    open: firstBar.open,
    high,
    low,
    close: lastBar.close,
    volume,
  };
}
