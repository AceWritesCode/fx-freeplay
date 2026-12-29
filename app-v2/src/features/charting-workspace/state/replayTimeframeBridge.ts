import type { OHLCV } from '@luxalgo/vela';
import { aggregateFormingCandle, findBucketBar } from './replayUtils.ts';

export interface ReplaySourceSnapshot {
  readonly symbol: string;
  readonly timeframe: string;
  readonly tfMs: number;
  readonly bars: readonly OHLCV[];
}

export interface PartialReplayBucketState {
  readonly isPartial: true;
  readonly canonicalCursorTime: number;
  readonly bucketStart: number;
  readonly bucketNextTime: number | null;
}

export interface ReplayTimeframeCutPlan {
  /** Timestamp passed to Vela `chart.replay.start({ from: cutFrom })`. */
  readonly cutFrom: number;
  /** Synthesized developing HTF bar to overlay via `updateFormingBar`, or null if bar is complete. */
  readonly formingCandle: OHLCV | null;
  /** True when the displayed target bar is still forming up to `preservedCursorTime`. */
  readonly isPartial: boolean;
  /** Bucket open time on the target timeframe (when a bucket matches). */
  readonly bucketStart: number | null;
  /** Next bar open time on the target timeframe (if any). */
  readonly bucketNextTime: number | null;
  /** Exact sub-bar canonical cursor timestamp to preserve across switches. */
  readonly preservedCursorTime: number;
}

/**
 * Returns the end-of-bar canonical cursor for a completed bar (`nextBarTime - 1`,
 * or `barTime + tfMs - 1` when no next bar exists) so switching back to a finer
 * timeframe reveals every LTF bar belonging to that completed candle with zero look-ahead.
 */
export function resolveCompletedBarCursor(
  barTime: number,
  bars: readonly { readonly time: number }[],
  tfMs: number
): number {
  const bucketInfo = findBucketBar(barTime, bars);
  if (bucketInfo && bucketInfo.nextTime !== null) {
    return bucketInfo.nextTime - 1;
  }
  if (tfMs > 0) {
    return barTime + tfMs - 1;
  }
  return barTime;
}

/**
 * Updates the retained finest replay source snapshot for a symbol.
 * Keeps the finer timeframe source across `LTF -> HTF` switches so switching
 * between HTFs (or back to LTF) can accurately aggregate developing candles.
 */
export function mergeReplaySourceSnapshot(
  existing: ReplaySourceSnapshot | null,
  candidate: ReplaySourceSnapshot
): ReplaySourceSnapshot {
  if (!candidate.bars.length || candidate.tfMs <= 0) {
    return existing ?? candidate;
  }
  if (!existing || existing.symbol !== candidate.symbol || !existing.bars.length) {
    return candidate;
  }
  if (candidate.tfMs <= existing.tfMs) {
    return candidate;
  }
  return existing;
}

/**
 * Finds whether `sourceBars` contains any bar strictly after `canonicalCursorTime`
 * and strictly before `bucketEndExclusive`.
 */
function hasMoreSourceBarsInBucket(
  sourceBars: readonly { readonly time: number }[],
  canonicalCursorTime: number,
  bucketEndExclusive: number
): boolean {
  let lo = 0;
  let hi = sourceBars.length - 1;
  let firstAfter = sourceBars.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sourceBars[mid].time > canonicalCursorTime) {
      firstAfter = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return firstAfter < sourceBars.length && sourceBars[firstAfter].time < bucketEndExclusive;
}

function findBarIndex(bars: readonly { readonly time: number }[], targetTime: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = bars[mid].time;
    if (t === targetTime) return mid;
    if (t < targetTime) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * Computes how to re-establish replay when switching timeframes so that:
 * 1. The exact sub-bar `canonicalCursorTime` is never snapped back to an HTF open time.
 * 2. When switching to a coarser timeframe while mid-candle, the HTF chart cuts strictly
 *    before the developing bucket and renders a partial forming candle aggregated from
 *    `sourceBars` up to `canonicalCursorTime` (no look-ahead).
 * 3. On the 1st forward step on that HTF chart, Vela's queued full bar replaces the partial
 *    candle in place (filling the rest of the candle).
 */
export function computeReplayTimeframeCut(params: {
  readonly targetBars: readonly OHLCV[];
  readonly targetTfMs: number;
  readonly canonicalCursorTime: number;
  readonly sourceBars?: readonly OHLCV[] | null;
  readonly sourceTfMs?: number;
}): ReplayTimeframeCutPlan {
  const { targetBars, targetTfMs, canonicalCursorTime, sourceBars, sourceTfMs } = params;

  if (!targetBars.length) {
    return {
      cutFrom: canonicalCursorTime,
      formingCandle: null,
      isPartial: false,
      bucketStart: null,
      bucketNextTime: null,
      preservedCursorTime: canonicalCursorTime,
    };
  }

  const bucketInfo = findBucketBar(canonicalCursorTime, targetBars);
  if (!bucketInfo) {
    return {
      cutFrom: canonicalCursorTime,
      formingCandle: null,
      isPartial: false,
      bucketStart: targetBars[0].time,
      bucketNextTime: targetBars.length > 1 ? targetBars[1].time : null,
      preservedCursorTime: canonicalCursorTime,
    };
  }

  const bucketStart = bucketInfo.current.time;
  const bucketNextTime = bucketInfo.nextTime;
  const bucketIdx = findBarIndex(targetBars, bucketStart);
  const bucketEndExclusive =
    bucketNextTime !== null
      ? bucketNextTime
      : targetTfMs > 0
      ? bucketStart + targetTfMs
      : Infinity;

  const isCoarserTarget =
    Array.isArray(sourceBars) &&
    sourceBars.length > 0 &&
    typeof sourceTfMs === 'number' &&
    sourceTfMs > 0 &&
    targetTfMs > sourceTfMs;

  if (
    isCoarserTarget &&
    bucketIdx >= 1 &&
    hasMoreSourceBarsInBucket(sourceBars, canonicalCursorTime, bucketEndExclusive)
  ) {
    const formingCandle = aggregateFormingCandle(bucketStart, canonicalCursorTime, sourceBars);
    if (formingCandle) {
      return {
        cutFrom: targetBars[bucketIdx - 1].time,
        formingCandle,
        isPartial: true,
        bucketStart,
        bucketNextTime,
        preservedCursorTime: canonicalCursorTime,
      };
    }
  }

  return {
    cutFrom: canonicalCursorTime,
    formingCandle: null,
    isPartial: false,
    bucketStart,
    bucketNextTime,
    preservedCursorTime: canonicalCursorTime,
  };
}
