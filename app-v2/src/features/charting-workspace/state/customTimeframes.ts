import type { OHLCV } from '@luxalgo/vela';
import { TimeframeService, type TimeframeUnit } from '../../../shared/timeframes.ts';

export const CUSTOM_TIMEFRAMES_KEY = 'fx_v2_custom_timeframes';
const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;

export interface CustomTimeframeInfo {
  readonly valid: boolean;
  readonly canonicalId: string | null;
  readonly isCustom: boolean;
  readonly unit: TimeframeUnit | null;
  readonly value: number | null;
  readonly durationMs: number | null;
  readonly sourceTimeframe: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

/**
 * Exact TypeScript mirror of Python `ohlcv_aggregator.compute_bucket_start_ms`.
 * - Fixed intraday ('m', 'h' < 24h): anchored to UTC midnight so e.g. 5h opens at 00:00, 05:00, 10:00, 15:00, 20:00.
 * - Multi-day ('D'): UTC calendar days grouped in n-day blocks from epoch day.
 * - Multi-week ('W'): Sunday-aligned FX weeks grouped in n-week blocks.
 */
export function computeCustomBucketStartMs(
  openTimeMs: number,
  unit: TimeframeUnit,
  value: number,
  durationMs: number | null
): number {
  if (unit === 'm' || unit === 'h') {
    const step =
      typeof durationMs === 'number' && durationMs > 0
        ? durationMs
        : unit === 'm'
          ? value * 60_000
          : value * 3_600_000;
    if (step < MS_PER_DAY) {
      const dayStart = Math.floor(openTimeMs / MS_PER_DAY) * MS_PER_DAY;
      return dayStart + Math.floor((openTimeMs - dayStart) / step) * step;
    }
    return Math.floor(openTimeMs / step) * step;
  }

  if (unit === 'D') {
    const dayIndex = Math.floor(openTimeMs / MS_PER_DAY);
    return Math.floor(dayIndex / value) * value * MS_PER_DAY;
  }

  if (unit === 'W') {
    const d = new Date(openTimeMs);
    const daysSinceSunday = d.getUTCDay();
    const weekStart =
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
      daysSinceSunday * MS_PER_DAY;
    // First Sunday after Unix epoch: 1970-01-04 00:00 UTC
    const anchorSunday = 3 * MS_PER_DAY;
    const weekIndex = Math.floor((weekStart - anchorSunday) / MS_PER_WEEK);
    return anchorSunday + Math.floor(weekIndex / value) * value * MS_PER_WEEK;
  }

  return openTimeMs;
}

export function resolveCustomTimeframeInfo(
  rawInput: string | null | undefined,
  availableLocalSources?: readonly string[]
): CustomTimeframeInfo {
  const trimmed = rawInput === null || rawInput === undefined ? '' : String(rawInput).trim();
  // TradingView-style: bare positive integer (e.g. "45", "90", "7") means minutes unless it's a native alias (e.g. 60->1h)
  const direct = TimeframeService.resolve(trimmed, availableLocalSources);
  const res =
    !direct.valid && /^\d+$/.test(trimmed)
      ? TimeframeService.resolve(`${trimmed}m`, availableLocalSources)
      : direct;
  if (!res.valid || !res.canonical_id) {
    return {
      valid: false,
      canonicalId: null,
      isCustom: false,
      unit: null,
      value: null,
      durationMs: null,
      sourceTimeframe: null,
      errorCode: res.error_code ?? 'INVALID_TIMEFRAME',
      errorMessage: res.error_message ?? `Invalid timeframe '${String(rawInput ?? '')}'.`,
    };
  }
  const sourceTimeframe = res.is_custom
    ? res.selected_source ?? res.candidate_sources[0] ?? null
    : null;
  return {
    valid: true,
    canonicalId: res.canonical_id,
    isCustom: res.is_custom,
    unit: res.unit,
    value: res.value,
    durationMs: res.duration_ms,
    sourceTimeframe,
    errorCode: null,
    errorMessage: null,
  };
}

export function loadCustomTimeframes(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(CUSTOM_TIMEFRAMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const info = resolveCustomTimeframeInfo(item);
      if (info.valid && info.isCustom && info.canonicalId && !valid.includes(info.canonicalId)) {
        valid.push(info.canonicalId);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveCustomTimeframes(timeframes: readonly string[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CUSTOM_TIMEFRAMES_KEY, JSON.stringify(timeframes));
    }
  } catch {
    // Ignore localStorage failures
  }
}

export function formatCustomTimeframeUnit(unit: TimeframeUnit, value: number): string {
  if (unit === 'm') return `${value}m`;
  if (unit === 'h') return `${value}h`;
  if (unit === 'D') return `${value}D`;
  if (unit === 'W') return `${value}W`;
  return `${value}${unit}`;
}

export interface SourceBarLike {
  open_time_ms: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume: number;
}

/**
 * Rolls up live native source bars (e.g., `1h` bars for a `5h` chart, or `D` bars for a `2D` chart)
 * into the active custom timeframe bucket without double-counting volume on repeated forming ticks.
 */
export class CustomBarRollupTracker {
  private readonly unit: TimeframeUnit;
  private readonly value: number;
  private readonly durationMs: number | null;
  private currentBucketMs: number | null = null;
  private currentBar: OHLCV | null = null;
  private sourceVolumes = new Map<number, number>();

  constructor(unit: TimeframeUnit, value: number, durationMs: number | null) {
    this.unit = unit;
    this.value = value;
    this.durationMs = durationMs;
  }

  seedFromCurrentCustomBar(bar: OHLCV | null): void {
    if (!bar) return;
    this.currentBucketMs = computeCustomBucketStartMs(
      bar.time,
      this.unit,
      this.value,
      this.durationMs
    );
    this.currentBar = { ...bar };
  }

  applySourceBar(src: SourceBarLike): OHLCV {
    const bucketMs = computeCustomBucketStartMs(
      src.open_time_ms,
      this.unit,
      this.value,
      this.durationMs
    );

    if (this.currentBar === null || this.currentBucketMs === null || bucketMs > this.currentBucketMs) {
      this.currentBucketMs = bucketMs;
      this.sourceVolumes.clear();
      this.sourceVolumes.set(src.open_time_ms, src.tick_volume);
      this.currentBar = {
        time: bucketMs,
        open: src.open,
        high: src.high,
        low: src.low,
        close: src.close,
        volume: src.tick_volume,
      };
      return { ...this.currentBar };
    }

    if (bucketMs < this.currentBucketMs) {
      return { ...this.currentBar };
    }

    // Same custom bucket: track volume delta per source bar open_time_ms so repeated ticks never double-count
    const prevVol = this.sourceVolumes.get(src.open_time_ms) ?? 0;
    const volDelta = Math.max(0, src.tick_volume - prevVol);
    this.sourceVolumes.set(src.open_time_ms, src.tick_volume);

    this.currentBar = {
      time: this.currentBucketMs,
      open: this.currentBar.open,
      high: Math.max(this.currentBar.high, src.high),
      low: Math.min(this.currentBar.low, src.low),
      close: src.close,
      volume: (this.currentBar.volume ?? 0) + volDelta,
    };
    return { ...this.currentBar };
  }
}
