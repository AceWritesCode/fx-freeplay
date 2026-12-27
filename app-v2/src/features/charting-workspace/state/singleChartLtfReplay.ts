import type { OHLCV } from '@luxalgo/vela';
import { aggregateFormingCandle, findBucketBar } from './replayUtils.ts';

export interface SingleChartLtfStepForwardResult {
  readonly stepped: boolean;
  readonly finished: boolean;
  readonly bucketChanged: boolean;
  readonly finalizedPrevCandle: OHLCV | null;
  readonly formingCandle: OHLCV | null;
  readonly ltfCursorTime: number;
  readonly currentBucketStart: number;
}

export interface SingleChartLtfStepBackwardResult {
  readonly stepped: boolean;
  readonly bucketChanged: boolean;
  readonly formingCandle: OHLCV | null;
  readonly ltfCursorTime: number;
  readonly currentBucketStart: number;
}

export interface SingleChartLtfSeekResult {
  readonly formingCandle: OHLCV | null;
  readonly ltfCursorTime: number;
  readonly currentBucketStart: number;
}

export interface SingleChartLtfSessionInit {
  readonly htfBars: readonly OHLCV[];
  readonly ltfBars: readonly OHLCV[];
  readonly ltfTimeframe: string;
  readonly targetTimestamp: number;
  /**
   * - `'at_timestamp'`: reveal LTF bars up to `targetTimestamp` (used on initial cutpoint / seek / LTF->LTF switch).
   * - `'end_of_bucket'`: reveal all LTF bars belonging to the HTF bucket containing `targetTimestamp`
   *   (used when switching HTF -> LTF mid-replay at an already-completed HTF bar so the next step starts the next HTF bar).
   */
  readonly startMode?: 'at_timestamp' | 'end_of_bucket';
}

function findFirstBarAtOrAfter(bars: readonly { readonly time: number }[], targetMs: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = bars.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time >= targetMs) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function findLastBarAtOrBefore(bars: readonly { readonly time: number }[], targetMs: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= targetMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Pure state machine driving single-chart replay at a lower Step Interval (`ltfTimeframe`)
 * while synthesizing the forming candle for the displayed higher-timeframe chart (`htfBars`).
 */
export class SingleChartLtfReplaySession {
  readonly htfBars: readonly OHLCV[];
  readonly ltfBars: readonly OHLCV[];
  readonly ltfTimeframe: string;

  private ltfCursorIndex: number;
  private bucketStartIdx: number;
  private currentBucketStart: number;
  private currentBucketNextTime: number | null;
  private currentFormingCandle: OHLCV | null;

  constructor(init: SingleChartLtfSessionInit) {
    if (!init.htfBars.length) {
      throw new Error('SingleChartLtfReplaySession requires non-empty HTF bars.');
    }
    if (!init.ltfBars.length) {
      throw new Error('SingleChartLtfReplaySession requires non-empty LTF bars.');
    }

    this.htfBars = init.htfBars;
    this.ltfBars = init.ltfBars;
    this.ltfTimeframe = init.ltfTimeframe;
    this.ltfCursorIndex = 0;
    this.bucketStartIdx = 0;
    this.currentBucketStart = init.htfBars[0].time;
    this.currentBucketNextTime = init.htfBars.length > 1 ? init.htfBars[1].time : null;
    this.currentFormingCandle = null;

    const initial = this.applyTimestampPosition(init.targetTimestamp, init.startMode ?? 'at_timestamp');
    this.currentFormingCandle = initial.formingCandle;
  }

  get ltfCursorTime(): number {
    return this.ltfBars[this.ltfCursorIndex].time;
  }

  get bucketStart(): number {
    return this.currentBucketStart;
  }

  get bucketNextTime(): number | null {
    return this.currentBucketNextTime;
  }

  get formingCandle(): OHLCV | null {
    return this.currentFormingCandle;
  }

  get isAtEnd(): boolean {
    return this.ltfCursorIndex >= this.ltfBars.length - 1;
  }

  private computeFormingForRange(startIdx: number, endIdx: number, bucketStart: number): OHLCV | null {
    if (startIdx < 0 || endIdx < startIdx || endIdx >= this.ltfBars.length) return null;
    const slice = this.ltfBars.slice(startIdx, endIdx + 1);
    return aggregateFormingCandle(bucketStart, this.ltfBars[endIdx].time, slice);
  }

  private applyTimestampPosition(
    targetTimestamp: number,
    startMode: 'at_timestamp' | 'end_of_bucket'
  ): SingleChartLtfSeekResult {
    const bucketInfo = findBucketBar(targetTimestamp, this.htfBars) ?? {
      current: this.htfBars[0],
      nextTime: this.htfBars.length > 1 ? this.htfBars[1].time : null,
    };

    this.currentBucketStart = bucketInfo.current.time;
    this.currentBucketNextTime = bucketInfo.nextTime;

    const bucketFirstIdx = findFirstBarAtOrAfter(this.ltfBars, this.currentBucketStart);
    this.bucketStartIdx = Math.min(bucketFirstIdx, this.ltfBars.length - 1);

    let cursorIdx: number;
    if (startMode === 'end_of_bucket') {
      const endTarget =
        this.currentBucketNextTime !== null
          ? this.currentBucketNextTime - 1
          : this.ltfBars[this.ltfBars.length - 1].time;
      cursorIdx = findLastBarAtOrBefore(this.ltfBars, endTarget);
    } else {
      cursorIdx = findLastBarAtOrBefore(this.ltfBars, targetTimestamp);
    }

    if (cursorIdx < this.bucketStartIdx) {
      cursorIdx = this.bucketStartIdx;
    }

    this.ltfCursorIndex = cursorIdx;
    this.currentFormingCandle = this.computeFormingForRange(
      this.bucketStartIdx,
      this.ltfCursorIndex,
      this.currentBucketStart
    );

    return {
      formingCandle: this.currentFormingCandle,
      ltfCursorTime: this.ltfBars[this.ltfCursorIndex].time,
      currentBucketStart: this.currentBucketStart,
    };
  }

  seekToTimestamp(
    targetTimestamp: number,
    startMode: 'at_timestamp' | 'end_of_bucket' = 'at_timestamp'
  ): SingleChartLtfSeekResult {
    return this.applyTimestampPosition(targetTimestamp, startMode);
  }

  stepForward(): SingleChartLtfStepForwardResult {
    if (this.ltfCursorIndex + 1 >= this.ltfBars.length) {
      return {
        stepped: false,
        finished: true,
        bucketChanged: false,
        finalizedPrevCandle: null,
        formingCandle: this.currentFormingCandle,
        ltfCursorTime: this.ltfBars[this.ltfCursorIndex].time,
        currentBucketStart: this.currentBucketStart,
      };
    }

    const nextIdx = this.ltfCursorIndex + 1;
    const nextLtfBar = this.ltfBars[nextIdx];
    const nextBucket = findBucketBar(nextLtfBar.time, this.htfBars);

    if (nextBucket && nextBucket.current.time > this.currentBucketStart) {
      const finalizedPrevCandle = this.currentFormingCandle;
      this.currentBucketStart = nextBucket.current.time;
      this.currentBucketNextTime = nextBucket.nextTime;
      this.bucketStartIdx = nextIdx;
      this.ltfCursorIndex = nextIdx;
      const formingCandle = this.computeFormingForRange(
        this.bucketStartIdx,
        this.ltfCursorIndex,
        this.currentBucketStart
      );
      this.currentFormingCandle = formingCandle;

      return {
        stepped: true,
        finished: false,
        bucketChanged: true,
        finalizedPrevCandle,
        formingCandle,
        ltfCursorTime: nextLtfBar.time,
        currentBucketStart: this.currentBucketStart,
      };
    }

    this.ltfCursorIndex = nextIdx;
    const formingCandle = this.computeFormingForRange(
      this.bucketStartIdx,
      this.ltfCursorIndex,
      this.currentBucketStart
    );
    this.currentFormingCandle = formingCandle;

    return {
      stepped: true,
      finished: false,
      bucketChanged: false,
      finalizedPrevCandle: null,
      formingCandle,
      ltfCursorTime: nextLtfBar.time,
      currentBucketStart: this.currentBucketStart,
    };
  }

  stepBackward(): SingleChartLtfStepBackwardResult {
    if (this.ltfCursorIndex <= 0) {
      return {
        stepped: false,
        bucketChanged: false,
        formingCandle: this.currentFormingCandle,
        ltfCursorTime: this.ltfBars[this.ltfCursorIndex].time,
        currentBucketStart: this.currentBucketStart,
      };
    }

    const prevIdx = this.ltfCursorIndex - 1;
    const prevLtfBar = this.ltfBars[prevIdx];
    const prevBucket = findBucketBar(prevLtfBar.time, this.htfBars);
    if (!prevBucket) {
      return {
        stepped: false,
        bucketChanged: false,
        formingCandle: this.currentFormingCandle,
        ltfCursorTime: this.ltfBars[this.ltfCursorIndex].time,
        currentBucketStart: this.currentBucketStart,
      };
    }

    const bucketChanged = prevBucket.current.time < this.currentBucketStart;
    if (bucketChanged) {
      this.currentBucketStart = prevBucket.current.time;
      this.currentBucketNextTime = prevBucket.nextTime;
      this.bucketStartIdx = Math.min(
        findFirstBarAtOrAfter(this.ltfBars, this.currentBucketStart),
        prevIdx
      );
    }

    this.ltfCursorIndex = prevIdx;
    const formingCandle = this.computeFormingForRange(
      this.bucketStartIdx,
      this.ltfCursorIndex,
      this.currentBucketStart
    );
    this.currentFormingCandle = formingCandle;

    return {
      stepped: true,
      bucketChanged,
      formingCandle,
      ltfCursorTime: prevLtfBar.time,
      currentBucketStart: this.currentBucketStart,
    };
  }
}
