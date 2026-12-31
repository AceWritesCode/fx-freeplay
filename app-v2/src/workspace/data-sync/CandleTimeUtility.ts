import type { Mt5NormalizedCandle } from '../../types/electron.d.ts';
import { resolveCustomTimeframeInfo } from '../../features/charting-workspace/state/customTimeframes.ts';

/**
 * Canonical timestamp representations:
 * - BrokerServerEpochMs: MT5 broker-server wall-clock encoded as epoch ms (used in SQLite & MT5 bridge).
 * - UtcEpochMs: True UTC epoch ms (used by Vela chart renderer).
 */
export type BrokerServerEpochMs = number;
export type UtcEpochMs = number;

export interface SeriesIntegrityReport {
  valid: boolean;
  candleCount: number;
  earliestMs: number | null;
  latestMs: number | null;
  duplicateTimestamps: number[];
  outOfOrderIndices: number[];
  invalidOhlcIndices: number[];
  missingBucketStartsMs: number[];
}

const dtfCache = new Map<string, Intl.DateTimeFormat | null>();

function getFormatter(timeZone: string): Intl.DateTimeFormat | null {
  if (dtfCache.has(timeZone)) {
    return dtfCache.get(timeZone) ?? null;
  }
  let dtf: Intl.DateTimeFormat | null = null;
  try {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    dtf = null;
  }
  dtfCache.set(timeZone, dtf);
  return dtf;
}

/**
 * Validate that a broker timezone string is explicitly provided and recognized by Intl.
 */
export function isValidBrokerTimezone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone || typeof timeZone !== 'string' || !timeZone.trim()) {
    return false;
  }
  const trimmed = timeZone.trim();
  if (trimmed === 'UTC' || trimmed === 'Etc/UTC') return true;
  return getFormatter(trimmed) !== null;
}

/**
 * Compute timezone offset (brokerWallMs - utcMs) in ms at the given epoch ms.
 * Rounds to whole seconds before Date.UTC comparison so sub-second tick timestamps
 * never introduce millisecond drift.
 */
export function getBrokerZoneOffsetMs(epochMs: number, brokerTimezone: string): number {
  if (!Number.isFinite(epochMs)) {
    throw new Error(`Invalid timestamp: ${epochMs}`);
  }
  const tz = brokerTimezone.trim();
  if (!tz) {
    throw new Error('Broker timezone must be explicitly specified.');
  }
  if (tz === 'UTC' || tz === 'Etc/UTC') return 0;

  const dtf = getFormatter(tz);
  if (!dtf) {
    throw new Error(`Unknown broker timezone: '${brokerTimezone}'.`);
  }

  const wholeSecMs = Math.floor(epochMs / 1000) * 1000;
  const parts = dtf.formatToParts(new Date(wholeSecMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtcMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second')
  );
  return asUtcMs - wholeSecMs;
}

/**
 * Convert a True UTC epoch ms to broker-server wall-clock epoch ms (DST-aware).
 */
export function utcToBrokerServerMs(utcMs: UtcEpochMs, brokerTimezone: string): BrokerServerEpochMs {
  const offset = getBrokerZoneOffsetMs(utcMs, brokerTimezone);
  return utcMs + offset;
}

/**
 * Convert a broker-server wall-clock epoch ms to True UTC epoch ms (DST-aware, 2-pass).
 */
export function brokerServerToUtcMs(
  brokerServerMs: BrokerServerEpochMs,
  brokerTimezone: string
): UtcEpochMs {
  const firstOffset = getBrokerZoneOffsetMs(brokerServerMs, brokerTimezone);
  const approxUtc = brokerServerMs - firstOffset;
  const refinedOffset = getBrokerZoneOffsetMs(approxUtc, brokerTimezone);
  return brokerServerMs - refinedOffset;
}

/**
 * Compute candle open boundary in broker-server epoch ms for M1..MN1.
 * Uses calendar-aware logic for D, W, and M (MN1), never fixed month durations.
 */
export function computeCandleBucketStartMs(
  brokerServerMs: BrokerServerEpochMs,
  canonicalTimeframe: string,
  durationMs: number | null,
  options: { weekStartsOn?: 0 | 1 } = {}
): BrokerServerEpochMs | null {
  if (!Number.isFinite(brokerServerMs) || brokerServerMs <= 0) return null;

  if (
    canonicalTimeframe !== 'D' &&
    canonicalTimeframe !== 'W' &&
    canonicalTimeframe !== 'M' &&
    typeof durationMs === 'number' &&
    Number.isFinite(durationMs) &&
    durationMs > 0
  ) {
    return Math.floor(brokerServerMs / durationMs) * durationMs;
  }

  const d = new Date(brokerServerMs);
  if (canonicalTimeframe === 'D') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (canonicalTimeframe === 'W') {
    // MT5 FX weekly bars default to Sunday (0) 00:00 broker server time; configurable to Monday (1)
    const weekStart = options.weekStartsOn ?? 0;
    const day = d.getUTCDay();
    const diff = (day - weekStart + 7) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff);
  }
  if (canonicalTimeframe === 'M') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  return null;
}

/**
 * Compute the exclusive end boundary (next candle open) in broker-server epoch ms.
 * Handles variable-length months (28/29/30/31 days) and year-end transitions.
 */
export function computeCandleBucketEndMs(
  bucketStartMs: BrokerServerEpochMs,
  canonicalTimeframe: string,
  durationMs: number | null
): BrokerServerEpochMs | null {
  if (!Number.isFinite(bucketStartMs) || bucketStartMs <= 0) return null;

  if (
    canonicalTimeframe !== 'D' &&
    canonicalTimeframe !== 'W' &&
    canonicalTimeframe !== 'M' &&
    typeof durationMs === 'number' &&
    Number.isFinite(durationMs) &&
    durationMs > 0
  ) {
    return bucketStartMs + durationMs;
  }

  const d = new Date(bucketStartMs);
  if (canonicalTimeframe === 'D') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  }
  if (canonicalTimeframe === 'W') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 7);
  }
  if (canonicalTimeframe === 'M') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return null;
}

/**
 * Return true when nowBrokerMs has reached or passed the close boundary of candleOpenMs.
 */
export function hasCandleBoundaryElapsed(
  candleOpenMs: BrokerServerEpochMs,
  nowBrokerMs: BrokerServerEpochMs,
  canonicalTimeframe: string,
  durationMs: number | null
): boolean {
  const endMs = computeCandleBucketEndMs(candleOpenMs, canonicalTimeframe, durationMs);
  if (endMs === null) return false;
  return nowBrokerMs >= endMs;
}

/**
 * Default FX weekday trading-hours predicate in broker-server wall-clock time:
 * treats Saturday (day 6) as closed; Sunday (day 0) open only from 22:00+ or when
 * explicitly observed in data. Callers with symbol-specific calendars (e.g. 24/7 crypto)
 * should pass a custom `isMarketOpen` predicate.
 */
export function isDefaultFxWeekdayBucket(brokerServerMs: BrokerServerEpochMs): boolean {
  const day = new Date(brokerServerMs).getUTCDay();
  return day !== 6 && day !== 0;
}

/**
 * Verify ordering, uniqueness, OHLC invariants, and (for continuous fixed timeframes)
 * missing interior buckets. Skips buckets where `isMarketOpen(bucketMs)` returns false
 * so legitimate weekend/holiday market closures are not flagged as data gaps.
 */
export function verifyCandleSeriesIntegrity(
  candles: readonly Mt5NormalizedCandle[],
  _canonicalTimeframe: string,
  durationMs: number | null,
  options: {
    checkFixedGaps?: boolean;
    isMarketOpen?: (brokerServerMs: BrokerServerEpochMs) => boolean;
  } = {}
): SeriesIntegrityReport {
  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      valid: false,
      candleCount: 0,
      earliestMs: null,
      latestMs: null,
      duplicateTimestamps: [],
      outOfOrderIndices: [],
      invalidOhlcIndices: [],
      missingBucketStartsMs: [],
    };
  }

  const seen = new Set<number>();
  const duplicateTimestamps: number[] = [];
  const outOfOrderIndices: number[] = [];
  const invalidOhlcIndices: number[] = [];
  const missingBucketStartsMs: number[] = [];

  const isCustomTf = resolveCustomTimeframeInfo(_canonicalTimeframe).isCustom;
  let prevTime = -Infinity;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const t = c.open_time_ms;
    if (!Number.isFinite(t) || t <= 0) {
      invalidOhlcIndices.push(i);
      continue;
    }
    if (seen.has(t)) {
      duplicateTimestamps.push(t);
    } else {
      seen.add(t);
    }
    if (t < prevTime) {
      outOfOrderIndices.push(i);
    }
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.high < Math.max(c.open, c.close) ||
      c.low > Math.min(c.open, c.close) ||
      c.high < c.low
    ) {
      invalidOhlcIndices.push(i);
    }

    if (
      !isCustomTf &&
      options.checkFixedGaps &&
      typeof durationMs === 'number' &&
      durationMs > 0 &&
      prevTime > 0 &&
      t - prevTime > durationMs
    ) {
      const isOpen = options.isMarketOpen ?? isDefaultFxWeekdayBucket;
      for (let m = prevTime + durationMs; m < t; m += durationMs) {
        if (isOpen(m)) {
          missingBucketStartsMs.push(m);
        }
      }
    }

    if (t > prevTime) {
      prevTime = t;
    }
  }

  const valid =
    duplicateTimestamps.length === 0 &&
    outOfOrderIndices.length === 0 &&
    invalidOhlcIndices.length === 0 &&
    missingBucketStartsMs.length === 0;

  return {
    valid,
    candleCount: candles.length,
    earliestMs: candles[0]?.open_time_ms ?? null,
    latestMs: candles[candles.length - 1]?.open_time_ms ?? null,
    duplicateTimestamps,
    outOfOrderIndices,
    invalidOhlcIndices,
    missingBucketStartsMs,
  };
}
