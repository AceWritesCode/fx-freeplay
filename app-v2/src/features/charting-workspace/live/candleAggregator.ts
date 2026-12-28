import type { OHLCV } from '@luxalgo/vela';
import {
  computeCandleBucketEndMs,
  isDefaultFxWeekdayBucket,
} from '../../../workspace/data-sync/CandleTimeUtility.ts';

export interface ServerBarSnapshot {
  open_time_ms: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume: number;
  real_volume?: number;
  spread?: number;
}

export function toVelaOhlcv(bar: ServerBarSnapshot): OHLCV {
  return {
    time: bar.open_time_ms,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.tick_volume,
  };
}

/**
 * Compute fallback timeframe bucket start in broker server epoch ms.
 * Authoritative server open_time_ms from copy_rates_from_pos always takes precedence
 * (especially for W1, MN1, and DST transitions).
 */
export function computeTimeframeBucketStart(
  timeMsc: number,
  canonicalTimeframe: string,
  durationMs: number | null
): number | null {
  if (!Number.isFinite(timeMsc) || timeMsc <= 0) return null;

  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
    return Math.floor(timeMsc / durationMs) * durationMs;
  }

  const d = new Date(timeMsc);
  if (canonicalTimeframe === 'D') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (canonicalTimeframe === 'W') {
    // MT5 FX weekly bars open Sunday 00:00 broker time
    const day = d.getUTCDay();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  }
  if (canonicalTimeframe === 'M') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  return null;
}

export interface HandoverSeedResult {
  closedToPersist: ServerBarSnapshot | null;
  formingBar: OHLCV | null;
  gapDetected: boolean;
}

export interface BarUpdateResult {
  closedToPersist: ServerBarSnapshot | null;
  formingBar: OHLCV | null;
  gapDetected: boolean;
}

/**
 * Maintains the single active chart's forming candle and closed-bar boundary state.
 * Prefers authoritative MT5 server bars (chart_head / chart_bar) for exact OHLC,
 * broker tick_volume, and W1/MN1/DST alignment.
 */
export class SingleChartCandleState {
  readonly symbol: string;
  readonly timeframe: string;
  readonly durationMs: number | null;
  private lastClosedMs: number | null;
  private lastTickMsc: number = 0;
  private forming: ServerBarSnapshot | null = null;

  constructor(
    symbol: string,
    timeframe: string,
    durationMs: number | null,
    lastHistoricalClosedMs: number | null
  ) {
    this.symbol = symbol;
    this.timeframe = timeframe;
    this.durationMs = durationMs;
    this.lastClosedMs = lastHistoricalClosedMs;
  }

  getLastClosedMs(): number | null {
    return this.lastClosedMs;
  }

  syncLastHistoricalClosedMs(lastHistoricalClosedMs: number | null): void {
    if (lastHistoricalClosedMs === null || !Number.isFinite(lastHistoricalClosedMs) || lastHistoricalClosedMs <= 0) {
      return;
    }
    if (this.lastClosedMs === null || lastHistoricalClosedMs > this.lastClosedMs) {
      this.lastClosedMs = lastHistoricalClosedMs;
    }
  }

  resetFromVerifiedBoundary(lastHistoricalClosedMs: number | null): void {
    this.lastClosedMs =
      lastHistoricalClosedMs !== null &&
      Number.isFinite(lastHistoricalClosedMs) &&
      lastHistoricalClosedMs > 0
        ? lastHistoricalClosedMs
        : null;
    this.forming = null;
    this.lastTickMsc = 0;
  }

  private hasOperationalGap(
    fromClosedMs: number | null,
    targetOpenMs: number,
    isMarketOpen: (brokerServerMs: number) => boolean = isDefaultFxWeekdayBucket
  ): boolean {
    if (fromClosedMs === null || !Number.isFinite(fromClosedMs) || fromClosedMs <= 0) {
      return false;
    }
    const nextExpectedMs = computeCandleBucketEndMs(fromClosedMs, this.timeframe, this.durationMs);
    if (nextExpectedMs === null || targetOpenMs <= nextExpectedMs) {
      return false;
    }

    if (
      this.timeframe !== 'D' &&
      this.timeframe !== 'W' &&
      this.timeframe !== 'M' &&
      typeof this.durationMs === 'number' &&
      Number.isFinite(this.durationMs) &&
      this.durationMs > 0
    ) {
      for (let bucketMs = nextExpectedMs; bucketMs < targetOpenMs; bucketMs += this.durationMs) {
        if (isMarketOpen(bucketMs)) {
          return true;
        }
      }
      return false;
    }

    if (this.timeframe === 'D') {
      let cursor = nextExpectedMs;
      let guard = 0;
      while (cursor < targetOpenMs && guard < 400) {
        if (isMarketOpen(cursor)) {
          return true;
        }
        const next = computeCandleBucketEndMs(cursor, 'D', null);
        if (next === null || next <= cursor) break;
        cursor = next;
        guard += 1;
      }
      return false;
    }

    // Weekly ('W') and Monthly ('M'): any skipped period beyond the immediate next bucket is a gap
    return true;
  }

  getFormingBar(): OHLCV | null {
    return this.forming ? toVelaOhlcv(this.forming) : null;
  }

  /**
   * Seed the authoritative forming bar from MT5 after gap verification has
   * already confirmed no additional historical bars exist (e.g., market holiday
   * or closure), without advancing `lastClosedMs` across an unverified gap.
   */
  seedFormingBarAllowingGap(forming: ServerBarSnapshot | null): OHLCV | null {
    if (!forming || forming.open_time_ms <= 0) {
      return null;
    }
    if (this.lastClosedMs !== null && forming.open_time_ms <= this.lastClosedMs) {
      return null;
    }
    this.forming = { ...forming };
    return toVelaOhlcv(this.forming);
  }

  seedFromServerHead(
    latestClosed: ServerBarSnapshot | null,
    forming: ServerBarSnapshot | null,
    isMarketOpen: (brokerServerMs: number) => boolean = isDefaultFxWeekdayBucket
  ): HandoverSeedResult {
    let closedToPersist: ServerBarSnapshot | null = null;
    let nextLastClosedMs = this.lastClosedMs;

    if (latestClosed && latestClosed.open_time_ms > 0) {
      if (this.lastClosedMs === null || latestClosed.open_time_ms > this.lastClosedMs) {
        if (this.hasOperationalGap(this.lastClosedMs, latestClosed.open_time_ms, isMarketOpen)) {
          return {
            closedToPersist: null,
            formingBar: null,
            gapDetected: true,
          };
        }
        closedToPersist = { ...latestClosed };
        nextLastClosedMs = latestClosed.open_time_ms;
      }
    }

    if (forming && forming.open_time_ms > 0) {
      if (nextLastClosedMs !== null && this.hasOperationalGap(nextLastClosedMs, forming.open_time_ms, isMarketOpen)) {
        return {
          closedToPersist: null,
          formingBar: null,
          gapDetected: true,
        };
      }
      if (nextLastClosedMs === null || forming.open_time_ms > nextLastClosedMs) {
        this.forming = { ...forming };
      }
    }

    this.lastClosedMs = nextLastClosedMs;

    return {
      closedToPersist,
      formingBar: this.forming ? toVelaOhlcv(this.forming) : null,
      gapDetected: false,
    };
  }

  applyServerBarUpdate(
    forming: ServerBarSnapshot | null,
    closedBar: ServerBarSnapshot | null,
    isMarketOpen: (brokerServerMs: number) => boolean = isDefaultFxWeekdayBucket
  ): BarUpdateResult {
    let closedToPersist: ServerBarSnapshot | null = null;
    let nextLastClosedMs = this.lastClosedMs;

    if (closedBar && closedBar.open_time_ms > 0) {
      if (this.lastClosedMs === null || closedBar.open_time_ms > this.lastClosedMs) {
        if (this.hasOperationalGap(this.lastClosedMs, closedBar.open_time_ms, isMarketOpen)) {
          return {
            closedToPersist: null,
            formingBar: null,
            gapDetected: true,
          };
        }
        closedToPersist = { ...closedBar };
        nextLastClosedMs = closedBar.open_time_ms;
      }
    }

    if (forming && forming.open_time_ms > 0) {
      if (nextLastClosedMs !== null && this.hasOperationalGap(nextLastClosedMs, forming.open_time_ms, isMarketOpen)) {
        return {
          closedToPersist: null,
          formingBar: null,
          gapDetected: true,
        };
      }
      if (nextLastClosedMs === null || forming.open_time_ms > nextLastClosedMs) {
        this.forming = { ...forming };
      }
    }

    this.lastClosedMs = nextLastClosedMs;

    return {
      closedToPersist,
      formingBar: this.forming ? toVelaOhlcv(this.forming) : null,
      gapDetected: false,
    };
  }

  /**
   * Apply an intra-bar bid tick between server bar polls without fabricating tick_volume.
   * Rejects duplicate or out-of-order ticks.
   */
  applyFallbackTick(bid: number, timeMsc: number): OHLCV | null {
    if (!Number.isFinite(bid) || bid <= 0 || !Number.isFinite(timeMsc) || timeMsc <= 0) {
      return null;
    }
    if (timeMsc < this.lastTickMsc) {
      return null;
    }
    this.lastTickMsc = timeMsc;

    if (!this.forming) {
      return null;
    }

    const bucket = computeTimeframeBucketStart(timeMsc, this.timeframe, this.durationMs);
    if (bucket !== null && bucket !== this.forming.open_time_ms) {
      // Wait for authoritative server chart_bar on rollover so W1/MN1/DST & tick_volume stay exact
      return null;
    }

    if (
      bid === this.forming.close &&
      bid <= this.forming.high &&
      bid >= this.forming.low
    ) {
      return null;
    }

    this.forming = {
      ...this.forming,
      high: Math.max(this.forming.high, bid),
      low: Math.min(this.forming.low, bid),
      close: bid,
    };
    return toVelaOhlcv(this.forming);
  }
}

export interface MultiChartStreamDescriptor {
  chartId: string;
  symbol: string;
  timeframe: string;
  durationMs: number | null;
  lastHistoricalClosedMs: number | null;
  isSyncing?: boolean;
}

export function makePairKey(symbol: string, timeframe: string): string {
  return `${symbol.trim()}::${timeframe.trim()}`;
}

export function deduplicateChartPairs(
  charts: MultiChartStreamDescriptor[]
): Array<{
  key: string;
  symbol: string;
  timeframe: string;
  durationMs: number | null;
  lastHistoricalClosedMs: number | null;
  chartIds: string[];
}> {
  const byKey = new Map<
    string,
    {
      key: string;
      symbol: string;
      timeframe: string;
      durationMs: number | null;
      lastHistoricalClosedMs: number | null;
      chartIds: string[];
    }
  >();

  for (const ch of charts) {
    if (ch.isSyncing) continue;
    const sym = ch.symbol?.trim();
    const tf = ch.timeframe?.trim();
    if (!sym || !tf) continue;
    const key = makePairKey(sym, tf);
    const existing = byKey.get(key);
    if (existing) {
      existing.chartIds.push(ch.chartId);
      if (
        ch.lastHistoricalClosedMs !== null &&
        (existing.lastHistoricalClosedMs === null ||
          ch.lastHistoricalClosedMs > existing.lastHistoricalClosedMs)
      ) {
        existing.lastHistoricalClosedMs = ch.lastHistoricalClosedMs;
      }
    } else {
      byKey.set(key, {
        key,
        symbol: sym,
        timeframe: tf,
        durationMs: ch.durationMs,
        lastHistoricalClosedMs: ch.lastHistoricalClosedMs,
        chartIds: [ch.chartId],
      });
    }
  }

  return Array.from(byKey.values());
}
