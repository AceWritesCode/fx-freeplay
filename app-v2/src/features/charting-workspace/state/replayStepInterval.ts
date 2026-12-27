import { timeframeToMs } from '@luxalgo/vela';
import type {
  DataManagementInspectionResult,
  Mt5CoverageSegment,
  Mt5GapReport,
} from '../../../types/electron.d.ts';
import { TimeframeService } from '../../../shared/timeframes.ts';
import { getZoneOffsetMs } from '../vela/velaCanvasSettings.ts';
import { toVelaTimeframe } from '../vela/velaDatasetAdapter.ts';

export type StepIntervalUnavailabilityReason =
  | 'NO_STORED_DATA'
  | 'TIMEFRAME_UNSUPPORTED'
  | 'OUT_OF_RANGE'
  | 'UNEXPLAINED_GAP'
  | 'MISSING_BUCKET_START'
  | 'MISSING_CANDLES'
  | 'INCOMPLETE_TAIL';

export interface StoredTimeframeMetadata {
  readonly canonicalId: string;
  readonly label: string;
  readonly durationMs: number;
  readonly candleCount: number;
  /** Earliest open timestamp in raw broker milliseconds (as stored in SQLite). */
  readonly earliestMs: number | null;
  /** Latest open timestamp in raw broker milliseconds (as stored in SQLite). */
  readonly latestMs: number | null;
  readonly isCompleteHistory: boolean;
  readonly coverageSegments: readonly Mt5CoverageSegment[];
}

export interface StepIntervalCoverageResult {
  readonly canonicalId: string;
  readonly label: string;
  readonly durationMs: number;
  readonly stored: boolean;
  readonly covered: boolean;
  readonly verificationLevel: 'self' | 'metadata_only' | 'candles_verified' | 'none';
  readonly reason: StepIntervalUnavailabilityReason | null;
  readonly detail: string | null;
}

export interface StepIntervalCoverageInput {
  readonly candidate: StoredTimeframeMetadata;
  readonly chartTimeframe: string;
  /** Beginning of the currently forming HTF candle (True UTC ms). */
  readonly bucketStart: number | null;
  /** Current replay cursor timestamp (True UTC ms). */
  readonly replayTimestamp: number | null;
  /**
   * Optional True-UTC normalized bars for the candidate timeframe.
   * When provided, continuous candle-by-candle coverage is validated over [bucketStart, replayTimestamp]
   * instead of relying solely on the outer [min, max] bounds of `coverage_segments`.
   */
  readonly bars?: readonly { readonly time: number }[];
  /** Optional gap report for the candidate timeframe (timestamps in raw broker ms). */
  readonly gapReport?: Mt5GapReport | null;
  /** Broker timezone used to convert raw SQLite timestamps to True UTC ms (default 'UTC'). */
  readonly brokerTimezone?: string;
}

/**
 * Resolves a timeframe string into canonical metadata + positive millisecond duration.
 */
export function resolveStepTimeframeInfo(rawTimeframe: string | null | undefined): {
  canonicalId: string;
  label: string;
  durationMs: number;
} | null {
  if (!rawTimeframe) return null;
  const resolved = TimeframeService.resolve(rawTimeframe);
  if (!resolved.valid || !resolved.canonical_id || !resolved.label) {
    return null;
  }
  const velaTf = toVelaTimeframe(resolved.canonical_id);
  const durationMs =
    typeof resolved.duration_ms === 'number' && resolved.duration_ms > 0
      ? resolved.duration_ms
      : timeframeToMs(velaTf);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }
  return {
    canonicalId: resolved.canonical_id,
    label: resolved.label,
    durationMs,
  };
}

function normalizeSymbolKey(symbol: string): string {
  return symbol.trim().toUpperCase();
}

function rawBrokerMsToUtcMs(rawMs: number, brokerTimezone: string): number {
  if (!brokerTimezone || brokerTimezone === 'UTC' || brokerTimezone === 'Etc/UTC') {
    return rawMs;
  }
  return rawMs - getZoneOffsetMs(rawMs, brokerTimezone);
}

/**
 * Discovers stored timeframes for `symbol` from a `DataManagementInspectionResult`,
 * filtered to timeframes `<= chartTimeframe` and sorted finest-to-coarsest.
 * Always includes the currently loaded `chartTimeframe` even if inspection metadata is incomplete.
 */
export function discoverStoredStepTimeframes(
  inspection: DataManagementInspectionResult | null | undefined,
  symbol: string | null | undefined,
  chartTimeframe: string
): StoredTimeframeMetadata[] {
  const chartInfo = resolveStepTimeframeInfo(chartTimeframe);
  if (!chartInfo) {
    return [];
  }

  const byId = new Map<string, StoredTimeframeMetadata>();
  const targetSym = symbol ? normalizeSymbolKey(symbol) : '';

  if (inspection?.ok !== false && Array.isArray(inspection?.accounts) && targetSym) {
    for (const account of inspection.accounts) {
      const symbolIdToName = new Map<string, string>();
      const rawSymbols = account.assets_db?.symbols;
      if (Array.isArray(rawSymbols)) {
        for (const s of rawSymbols) {
          const sid = typeof s.symbol_id === 'string' ? s.symbol_id : '';
          const sname = typeof s.symbol_name === 'string' ? s.symbol_name : '';
          if (sid && sname) {
            symbolIdToName.set(sid, sname);
          }
        }
      }

      const rawSegments = Array.isArray(account.assets_db?.coverage_segments)
        ? (account.assets_db.coverage_segments as unknown as Mt5CoverageSegment[])
        : [];

      const segmentsByTf = new Map<string, Mt5CoverageSegment[]>();
      for (const seg of rawSegments) {
        const segSymName =
          (typeof seg.symbol_name === 'string' && seg.symbol_name) ||
          symbolIdToName.get(String(seg.symbol_id ?? '')) ||
          '';
        if (normalizeSymbolKey(segSymName) !== targetSym) continue;
        const tfInfo = resolveStepTimeframeInfo(seg.timeframe_id);
        if (!tfInfo) continue;
        const list = segmentsByTf.get(tfInfo.canonicalId) ?? [];
        list.push(seg);
        segmentsByTf.set(tfInfo.canonicalId, list);
      }

      // 1. Authoritative OHLCV partition scan (counts + real min/max timestamps)
      if (Array.isArray(account.ohlcv_partitions)) {
        for (const partition of account.ohlcv_partitions) {
          if (partition.status && partition.status !== 'ready') continue;
          const tfInfo = resolveStepTimeframeInfo(partition.timeframe_id);
          if (!tfInfo || tfInfo.durationMs > chartInfo.durationMs) continue;

          for (const symEntry of partition.symbols ?? []) {
            if (normalizeSymbolKey(symEntry.symbol_name) !== targetSym) continue;
            if (symEntry.candle_count <= 0) continue;

            const segs = segmentsByTf.get(tfInfo.canonicalId) ?? [];
            const existing = byId.get(tfInfo.canonicalId);
            if (!existing) {
              byId.set(tfInfo.canonicalId, {
                canonicalId: tfInfo.canonicalId,
                label: tfInfo.label,
                durationMs: tfInfo.durationMs,
                candleCount: symEntry.candle_count,
                earliestMs: symEntry.earliest_ms,
                latestMs: symEntry.latest_ms,
                isCompleteHistory: Boolean(symEntry.is_complete_history),
                coverageSegments: segs,
              });
            } else {
              byId.set(tfInfo.canonicalId, {
                ...existing,
                candleCount: Math.max(existing.candleCount, symEntry.candle_count),
                earliestMs:
                  existing.earliestMs === null
                    ? symEntry.earliest_ms
                    : symEntry.earliest_ms === null
                    ? existing.earliestMs
                    : Math.min(existing.earliestMs, symEntry.earliest_ms),
                latestMs:
                  existing.latestMs === null
                    ? symEntry.latest_ms
                    : symEntry.latest_ms === null
                    ? existing.latestMs
                    : Math.max(existing.latestMs, symEntry.latest_ms),
                isCompleteHistory: existing.isCompleteHistory || Boolean(symEntry.is_complete_history),
                coverageSegments:
                  existing.coverageSegments.length > 0 ? existing.coverageSegments : segs,
              });
            }
          }
        }
      }

      // 2. Fallback: symbol_datasets summary if partition entry was omitted
      if (Array.isArray(account.symbol_datasets)) {
        for (const ds of account.symbol_datasets) {
          if (normalizeSymbolKey(ds.symbol_name) !== targetSym) continue;
          for (const rawTf of ds.timeframes ?? []) {
            const tfInfo = resolveStepTimeframeInfo(rawTf);
            if (!tfInfo || tfInfo.durationMs > chartInfo.durationMs) continue;
            if (!byId.has(tfInfo.canonicalId)) {
              const segs = segmentsByTf.get(tfInfo.canonicalId) ?? [];
              let segMin: number | null = null;
              let segMax: number | null = null;
              let segCount = 0;
              let segComplete = false;
              for (const s of segs) {
                segCount += Number(s.bar_count ?? 0);
                segMin = segMin === null ? s.range_start_ms : Math.min(segMin, s.range_start_ms);
                segMax = segMax === null ? s.range_end_ms : Math.max(segMax, s.range_end_ms);
                if (s.is_complete_history) segComplete = true;
              }
              byId.set(tfInfo.canonicalId, {
                canonicalId: tfInfo.canonicalId,
                label: tfInfo.label,
                durationMs: tfInfo.durationMs,
                candleCount: segCount > 0 ? segCount : ds.total_candles,
                earliestMs: segMin,
                latestMs: segMax,
                isCompleteHistory: segComplete,
                coverageSegments: segs,
              });
            }
          }
        }
      }
    }
  }

  // Always include the currently loaded chart timeframe as the default option
  if (!byId.has(chartInfo.canonicalId)) {
    byId.set(chartInfo.canonicalId, {
      canonicalId: chartInfo.canonicalId,
      label: chartInfo.label,
      durationMs: chartInfo.durationMs,
      candleCount: 0,
      earliestMs: null,
      latestMs: null,
      isCompleteHistory: false,
      coverageSegments: [],
    });
  }

  return Array.from(byId.values()).sort((a, b) => a.durationMs - b.durationMs);
}

/**
 * Fetches stored Step Interval timeframes from `window.mt5DataAPI.inspectDataManagement()`.
 */
export async function fetchStoredStepTimeframes(
  symbol: string | null | undefined,
  chartTimeframe: string,
  inspectFn?: (() => Promise<DataManagementInspectionResult>) | null
): Promise<StoredTimeframeMetadata[]> {
  const fn =
    inspectFn ??
    (typeof window !== 'undefined' && typeof window.mt5DataAPI?.inspectDataManagement === 'function'
      ? () => window.mt5DataAPI!.inspectDataManagement()
      : null);

  if (!fn) {
    return discoverStoredStepTimeframes(null, symbol, chartTimeframe);
  }

  try {
    const inspection = await fn();
    return discoverStoredStepTimeframes(inspection, symbol, chartTimeframe);
  } catch (err) {
    console.warn('[StepInterval] Failed to inspect stored timeframes:', err);
    return discoverStoredStepTimeframes(null, symbol, chartTimeframe);
  }
}

function isRangeCoveredBySegmentsOrBounds(
  candidate: StoredTimeframeMetadata,
  bucketStart: number,
  replayTimestamp: number,
  brokerTimezone: string
): boolean {
  const maxOpenAllowance = candidate.durationMs - 1;

  if (candidate.coverageSegments.length > 0) {
    for (const seg of candidate.coverageSegments) {
      if (seg.bar_count <= 0) continue;
      const segStartUtc = rawBrokerMsToUtcMs(seg.range_start_ms, brokerTimezone);
      const segEndUtc = rawBrokerMsToUtcMs(seg.range_end_ms, brokerTimezone);
      if (bucketStart >= segStartUtc && replayTimestamp <= segEndUtc + maxOpenAllowance) {
        return true;
      }
    }
    return false;
  }

  if (candidate.earliestMs !== null && candidate.latestMs !== null) {
    const minUtc = rawBrokerMsToUtcMs(candidate.earliestMs, brokerTimezone);
    const maxUtc = rawBrokerMsToUtcMs(candidate.latestMs, brokerTimezone);
    return bucketStart >= minUtc && replayTimestamp <= maxUtc + maxOpenAllowance;
  }

  return false;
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

function isKnownClosureGap(
  gapStartMs: number,
  gapEndMs: number,
  gapReport: Mt5GapReport | null | undefined,
  brokerTimezone: string
): boolean {
  if (!gapReport || !Array.isArray(gapReport.gaps)) return false;
  for (const g of gapReport.gaps) {
    if (g.classification !== 'known_market_closure') continue;
    const gStart = rawBrokerMsToUtcMs(g.gap_start_ms, brokerTimezone);
    const gEnd = rawBrokerMsToUtcMs(g.gap_end_ms, brokerTimezone);
    if (gStart <= gapStartMs && gEnd >= gapEndMs) {
      return true;
    }
  }
  return false;
}

/**
 * Pure coverage evaluator for a candidate Step Interval over `[bucketStart, replayTimestamp]`.
 *
 * Important: In FX Freeplay's SQLite schema, `coverage_segments` is a single reconciled
 * `[MIN(open_time_ms), MAX(open_time_ms)]` bounding box with `bar_count`. It does NOT
 * by itself prove absence of interior missing candles. When `bars` (and/or `gapReport`)
 * are supplied, this evaluator performs strict candle-by-candle continuity verification.
 */
export function evaluateStepIntervalCoverage(
  input: StepIntervalCoverageInput
): StepIntervalCoverageResult {
  const {
    candidate,
    chartTimeframe,
    bucketStart,
    replayTimestamp,
    bars,
    gapReport,
    brokerTimezone = 'UTC',
  } = input;

  const chartInfo = resolveStepTimeframeInfo(chartTimeframe);
  if (chartInfo && candidate.canonicalId === chartInfo.canonicalId) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: true,
      covered: true,
      verificationLevel: 'self',
      reason: null,
      detail: null,
    };
  }

  if (candidate.durationMs <= 0 || (chartInfo && candidate.durationMs > chartInfo.durationMs)) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: candidate.candleCount > 0,
      covered: false,
      verificationLevel: 'none',
      reason: 'TIMEFRAME_UNSUPPORTED',
      detail: `${candidate.label} cannot be used as a step interval for ${chartTimeframe}.`,
    };
  }

  const hasBars = Array.isArray(bars) && bars.length > 0;
  const isStored = candidate.candleCount > 0 || hasBars;

  if (!isStored) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: false,
      covered: false,
      verificationLevel: 'none',
      reason: 'NO_STORED_DATA',
      detail: `No stored ${candidate.label} candles found.`,
    };
  }

  // Replay cursor not established yet (e.g. cutpoint not selected): stored timeframes remain selectable.
  if (bucketStart === null || replayTimestamp === null) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: true,
      covered: true,
      verificationLevel: hasBars ? 'candles_verified' : 'metadata_only',
      reason: null,
      detail: null,
    };
  }

  const intervalStart = Math.min(bucketStart, replayTimestamp);
  const intervalEnd = Math.max(bucketStart, replayTimestamp);

  // 1. Metadata outer-bounds check (only when bounds/segments exist)
  const hasMetadataBounds =
    candidate.coverageSegments.length > 0 ||
    (candidate.earliestMs !== null && candidate.latestMs !== null);

  if (hasMetadataBounds && !isRangeCoveredBySegmentsOrBounds(candidate, intervalStart, intervalEnd, brokerTimezone)) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: true,
      covered: false,
      verificationLevel: 'metadata_only',
      reason: 'OUT_OF_RANGE',
      detail: `${candidate.label} data does not cover the current replay position.`,
    };
  }

  // 2. Explicit gap report validation
  if (gapReport && Array.isArray(gapReport.gaps)) {
    for (const gap of gapReport.gaps) {
      if (gap.classification === 'known_market_closure') continue;
      const gStart = rawBrokerMsToUtcMs(gap.gap_start_ms, brokerTimezone);
      const gEnd = rawBrokerMsToUtcMs(gap.gap_end_ms, brokerTimezone);
      if (gStart <= intervalEnd && gEnd >= intervalStart) {
        return {
          canonicalId: candidate.canonicalId,
          label: candidate.label,
          durationMs: candidate.durationMs,
          stored: true,
          covered: false,
          verificationLevel: hasBars ? 'candles_verified' : 'metadata_only',
          reason: 'UNEXPLAINED_GAP',
          detail: `${candidate.label} has an unexplained data gap inside the current replay candle.`,
        };
      }
    }
  }

  // 3. Candle-level continuity validation when bars are available
  if (bars !== undefined) {
    if (bars.length === 0) {
      return {
        canonicalId: candidate.canonicalId,
        label: candidate.label,
        durationMs: candidate.durationMs,
        stored: true,
        covered: false,
        verificationLevel: 'candles_verified',
        reason: 'MISSING_CANDLES',
        detail: `${candidate.label} dataset is empty.`,
      };
    }

    const startIdx = findFirstBarAtOrAfter(bars, intervalStart);
    if (startIdx >= bars.length || bars[startIdx].time > intervalEnd) {
      return {
        canonicalId: candidate.canonicalId,
        label: candidate.label,
        durationMs: candidate.durationMs,
        stored: true,
        covered: false,
        verificationLevel: 'candles_verified',
        reason: 'MISSING_CANDLES',
        detail: `No ${candidate.label} candles found for the current replay interval.`,
      };
    }

    const firstBar = bars[startIdx];
    if (firstBar.time - intervalStart >= candidate.durationMs) {
      return {
        canonicalId: candidate.canonicalId,
        label: candidate.label,
        durationMs: candidate.durationMs,
        stored: true,
        covered: false,
        verificationLevel: 'candles_verified',
        reason: 'MISSING_BUCKET_START',
        detail: `${candidate.label} data is missing candles at the start of the current candle.`,
      };
    }

    let lastBar = firstBar;
    for (let i = startIdx + 1; i < bars.length; i++) {
      const bar = bars[i];
      if (bar.time > intervalEnd) break;
      const delta = bar.time - lastBar.time;
      if (delta > candidate.durationMs) {
        const missingStart = lastBar.time + candidate.durationMs;
        const missingEnd = bar.time - candidate.durationMs;
        if (!isKnownClosureGap(missingStart, missingEnd, gapReport, brokerTimezone)) {
          return {
            canonicalId: candidate.canonicalId,
            label: candidate.label,
            durationMs: candidate.durationMs,
            stored: true,
            covered: false,
            verificationLevel: 'candles_verified',
            reason: 'MISSING_CANDLES',
            detail: `${candidate.label} has missing candles inside the current replay interval.`,
          };
        }
      }
      lastBar = bar;
    }

    if (intervalEnd - lastBar.time >= candidate.durationMs) {
      return {
        canonicalId: candidate.canonicalId,
        label: candidate.label,
        durationMs: candidate.durationMs,
        stored: true,
        covered: false,
        verificationLevel: 'candles_verified',
        reason: 'INCOMPLETE_TAIL',
        detail: `${candidate.label} data ends before the current replay timestamp.`,
      };
    }

    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: true,
      covered: true,
      verificationLevel: 'candles_verified',
      reason: null,
      detail: null,
    };
  }

  // Metadata bounds passed and no candle array was supplied yet
  if (!hasMetadataBounds) {
    return {
      canonicalId: candidate.canonicalId,
      label: candidate.label,
      durationMs: candidate.durationMs,
      stored: true,
      covered: false,
      verificationLevel: 'none',
      reason: 'OUT_OF_RANGE',
      detail: `${candidate.label} coverage bounds are unavailable.`,
    };
  }

  return {
    canonicalId: candidate.canonicalId,
    label: candidate.label,
    durationMs: candidate.durationMs,
    stored: true,
    covered: true,
    verificationLevel: 'metadata_only',
    reason: null,
    detail: null,
  };
}
