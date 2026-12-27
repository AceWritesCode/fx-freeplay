import type { OHLCV } from '@luxalgo/vela';
import { TimeframeService } from '../../../shared/timeframes.ts';
import { getZoneOffsetMs } from './velaCanvasSettings.ts';
import type { Mt5NormalizedCandle } from '../../../types/electron.d.ts';
import { cleanCandleSeries, isCleanCandlesEnabled, normalizeCandlesToUtcBars } from './velaDatasetAdapter.ts';

export const DEFAULT_BACKFILL_CHUNK_SIZE = 3000;
export const DEFAULT_BACKFILL_DEBOUNCE_MS = 1500;
export const DEFAULT_LEFT_EDGE_BUFFER_BARS = 20;

export interface LeftEdgeBackfillContext {
  symbol: string;
  timeframe: string;
  brokerTimezone: string | null;
  isReplayMode?: boolean;
  chunkSize?: number;
}

export interface BackfillFetchResult {
  ok: boolean;
  bars: OHLCV[];
  exhausted: boolean;
  transient: boolean;
  source?: 'sqlite' | 'mt5';
  errorMessage?: string;
}

export type OlderCandlesFetcher = (params: {
  symbol: string;
  timeframe: string;
  beforeMs: number;
  limit: number;
}) => Promise<{
  ok: boolean;
  source?: 'sqlite' | 'mt5';
  candles?: Mt5NormalizedCandle[];
  has_more?: boolean;
  exhausted?: boolean;
  transient?: boolean;
  error_message?: string;
}>;

const inFlightRequests = new Map<string, Promise<BackfillFetchResult>>();
const exhaustedPairs = new Set<string>();

export function makeBackfillPairKey(symbol: string, timeframe: string): string {
  const canonicalTf = TimeframeService.resolve(timeframe)?.canonical_id || timeframe;
  return `${symbol.trim()}::${canonicalTf}`;
}

export function isFetchingOlderHistory(symbol: string, timeframe: string): boolean {
  return inFlightRequests.has(makeBackfillPairKey(symbol, timeframe));
}

export function isHistoryExhausted(symbol: string, timeframe: string): boolean {
  return exhaustedPairs.has(makeBackfillPairKey(symbol, timeframe));
}

export function clearExhaustedHistory(symbol?: string, timeframe?: string): void {
  if (symbol && timeframe) {
    exhaustedPairs.delete(makeBackfillPairKey(symbol, timeframe));
    return;
  }
  if (symbol) {
    const prefix = `${symbol.trim()}::`;
    for (const key of Array.from(exhaustedPairs)) {
      if (key.startsWith(prefix)) exhaustedPairs.delete(key);
    }
    return;
  }
  exhaustedPairs.clear();
}

export function detectLeftEdgeGap(
  coords: { barCount?: number; xToLogical?: (x: number) => number } | null | undefined,
  bufferBars: number = DEFAULT_LEFT_EDGE_BUFFER_BARS
): boolean {
  if (!coords || typeof coords.barCount !== 'number' || coords.barCount <= 0) return false;
  if (typeof coords.xToLogical !== 'function') return false;
  const leftLogical = coords.xToLogical(0);
  return Number.isFinite(leftLogical) && leftLogical <= bufferBars;
}

export function mergePrependedBars(
  existingBars: readonly OHLCV[],
  olderBars: readonly OHLCV[]
): { mergedBars: OHLCV[]; prependedCount: number } {
  if (!existingBars.length) {
    const sorted = [...olderBars].sort((a, b) => a.time - b.time);
    return { mergedBars: sorted, prependedCount: sorted.length };
  }
  if (!olderBars.length) {
    return { mergedBars: existingBars as OHLCV[], prependedCount: 0 };
  }

  const oldestExistingTime = existingBars[0].time;
  const seen = new Set<number>();
  const validOlder: OHLCV[] = [];
  for (const bar of olderBars) {
    if (!bar || !Number.isFinite(bar.time) || bar.time >= oldestExistingTime) continue;
    if (seen.has(bar.time)) continue;
    seen.add(bar.time);
    validOlder.push(bar);
  }
  if (validOlder.length === 0) {
    return { mergedBars: existingBars as OHLCV[], prependedCount: 0 };
  }
  validOlder.sort((a, b) => a.time - b.time);
  return {
    mergedBars: [...validOlder, ...existingBars],
    prependedCount: validOlder.length,
  };
}

function getNativeRenderer(chart: unknown): any {
  const c = chart as { rendererPort?: unknown; renderer?: { renderer?: unknown } } | null | undefined;
  return c?.rendererPort ?? c?.renderer?.renderer ?? c?.renderer ?? null;
}

export function getLatestChartBars(chart: unknown): OHLCV[] {
  const c = chart as {
    orchestrator?: { rawBars?: OHLCV[] };
    renderer?: { renderer?: { bars?: OHLCV[] }; bars?: OHLCV[] };
    rendererPort?: { bars?: OHLCV[] };
  } | null | undefined;
  const nr = getNativeRenderer(chart);
  const bars = c?.orchestrator?.rawBars ?? nr?.bars;
  return Array.isArray(bars) ? bars : [];
}

/**
 * Merges `olderBars` against the chart's latest live bar array and updates Vela
 * with `preserveView: true` so the viewport, last candle, drawings, and indicators
 * stay completely undisturbed without any loading overlay or reset-view jump.
 */
export function applyPrependedBarsToChart(chart: unknown, olderBars: readonly OHLCV[]): number {
  const latestBars = getLatestChartBars(chart);
  const { mergedBars, prependedCount } = mergePrependedBars(latestBars, olderBars);
  if (prependedCount <= 0) return 0;
  const finalBars = isCleanCandlesEnabled() ? cleanCandleSeries(mergedBars) : mergedBars;

  const c = chart as {
    orchestrator?: { setBarSeries?: (bars: OHLCV[], opts?: { preserveView?: boolean }) => void };
  } | null | undefined;
  if (typeof c?.orchestrator?.setBarSeries === 'function') {
    c.orchestrator.setBarSeries(finalBars, { preserveView: true });
    return prependedCount;
  }
  const nr = getNativeRenderer(chart);
  if (typeof nr?.setBars === 'function') {
    nr.setBars(finalBars, { preserveView: true });
    return prependedCount;
  }
  return 0;
}

/**
 * Global single-flight backfill fetch keyed by `(symbol, canonicalTimeframe)`.
 * Multiple charts requesting identical history share the same in-flight promise.
 */
export function fetchOlderCandlesShared(params: {
  symbol: string;
  timeframe: string;
  beforeUtcMs: number;
  brokerTimezone: string | null;
  limit?: number;
  fetcher?: OlderCandlesFetcher;
}): Promise<BackfillFetchResult> {
  const { symbol, timeframe, beforeUtcMs, brokerTimezone } = params;
  const canonicalTf = TimeframeService.resolve(timeframe)?.canonical_id || timeframe;
  const pairKey = makeBackfillPairKey(symbol, canonicalTf);

  if (exhaustedPairs.has(pairKey)) {
    return Promise.resolve({ ok: true, bars: [], exhausted: true, transient: false });
  }

  const existing = inFlightRequests.get(pairKey);
  if (existing) {
    return existing;
  }

  const limit = Math.max(100, Math.min(10000, params.limit ?? DEFAULT_BACKFILL_CHUNK_SIZE));
  const fetcher: OlderCandlesFetcher | undefined =
    params.fetcher ??
    (typeof window !== 'undefined' ? window.mt5DataAPI?.fetchOlderCandles : undefined);

  if (!fetcher) {
    return Promise.resolve({
      ok: false,
      bars: [],
      exhausted: false,
      transient: true,
      errorMessage: 'fetchOlderCandles API unavailable',
    });
  }

  const promise = (async (): Promise<BackfillFetchResult> => {
    try {
      const isUtc = !brokerTimezone || brokerTimezone === 'UTC' || brokerTimezone === 'Etc/UTC';
      const offsetMs = isUtc ? 0 : getZoneOffsetMs(beforeUtcMs, brokerTimezone);
      const beforeBrokerMs = Math.floor(beforeUtcMs + offsetMs);

      const res = await fetcher({
        symbol,
        timeframe: canonicalTf,
        beforeMs: beforeBrokerMs,
        limit,
      });

      if (!res || !res.ok) {
        return {
          ok: false,
          bars: [],
          exhausted: false,
          transient: res?.transient !== false,
          errorMessage: res?.error_message || 'Failed to fetch older candles',
        };
      }

      const rawCandles = Array.isArray(res.candles) ? res.candles : [];
      const bars = rawCandles.length > 0
        ? (normalizeCandlesToUtcBars(rawCandles, brokerTimezone ?? undefined) as OHLCV[])
        : [];
      const exhausted = Boolean(res.exhausted || (res.source === 'mt5' && bars.length === 0));
      if (exhausted) {
        exhaustedPairs.add(pairKey);
      }

      return {
        ok: true,
        bars,
        exhausted,
        transient: false,
        source: res.source,
      };
    } catch (err) {
      return {
        ok: false,
        bars: [],
        exhausted: false,
        transient: true,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      inFlightRequests.delete(pairKey);
    }
  })();

  inFlightRequests.set(pairKey, promise);
  return promise;
}

/**
 * Installs debounced left-edge history gap detection on a Vela chart instance.
 * Returns a cleanup function that cancels pending timers and invalidates the generation token.
 */
export function installLeftEdgeBackfillOnChart(
  chart: unknown,
  getContext: () => LeftEdgeBackfillContext | null,
  options?: {
    debounceMs?: number;
    bufferBars?: number;
    fetcher?: OlderCandlesFetcher;
    onBarsPrepended?: (symbol: string, timeframe: string, bars: OHLCV[]) => void;
  }
): () => void {
  const nr = getNativeRenderer(chart);
  if (!nr || nr._fxLeftEdgeBackfillCleanup) {
    return typeof nr?._fxLeftEdgeBackfillCleanup === 'function' ? nr._fxLeftEdgeBackfillCleanup : () => {};
  }

  const debounceMs = options?.debounceMs ?? DEFAULT_BACKFILL_DEBOUNCE_MS;
  const bufferBars = options?.bufferBars ?? DEFAULT_LEFT_EDGE_BUFFER_BARS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let generation = 0;
  let lastPairKey = '';

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const evaluateAndFetch = async () => {
    timer = null;
    if (disposed) return;

    const ctx = getContext();
    if (!ctx || !ctx.symbol || !ctx.timeframe || ctx.isReplayMode) return;

    const pairKey = makeBackfillPairKey(ctx.symbol, ctx.timeframe);
    if (pairKey !== lastPairKey) {
      lastPairKey = pairKey;
      generation += 1;
    }
    const activeGen = generation;

    if (isFetchingOlderHistory(ctx.symbol, ctx.timeframe) || isHistoryExhausted(ctx.symbol, ctx.timeframe)) {
      return;
    }

    const coords = nr.coords;
    if (!detectLeftEdgeGap(coords, bufferBars)) return;

    const currentBars = getLatestChartBars(chart);
    if (currentBars.length === 0) return;
    const oldestTime = currentBars[0].time;
    if (!Number.isFinite(oldestTime) || oldestTime <= 0) return;

    const res = await fetchOlderCandlesShared({
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      beforeUtcMs: oldestTime,
      brokerTimezone: ctx.brokerTimezone,
      limit: ctx.chunkSize ?? DEFAULT_BACKFILL_CHUNK_SIZE,
      fetcher: options?.fetcher,
    });

    if (disposed) return;
    const latestCtx = getContext();
    if (!latestCtx || makeBackfillPairKey(latestCtx.symbol, latestCtx.timeframe) !== pairKey || generation !== activeGen) {
      return;
    }

    if (res.ok && res.bars.length > 0) {
      const added = applyPrependedBarsToChart(chart, res.bars);
      if (added > 0) {
        options?.onBarsPrepended?.(latestCtx.symbol, latestCtx.timeframe, res.bars);
        // Automatically schedule another chunk if the visible scale still exceeds the loaded history
        if (!res.exhausted && detectLeftEdgeGap(nr.coords, bufferBars)) {
          scheduleCheck();
        }
      }
    }
  };

  const scheduleCheck = () => {
    if (disposed) return;
    const ctx = getContext();
    if (!ctx || !ctx.symbol || !ctx.timeframe || ctx.isReplayMode) return;

    const pairKey = makeBackfillPairKey(ctx.symbol, ctx.timeframe);
    if (pairKey !== lastPairKey) {
      lastPairKey = pairKey;
      generation += 1;
      clearTimer();
    }

    // Ignore gap detections while a fetch sequence is already running
    if (isFetchingOlderHistory(ctx.symbol, ctx.timeframe) || isHistoryExhausted(ctx.symbol, ctx.timeframe)) {
      return;
    }

    if (!detectLeftEdgeGap(nr.coords, bufferBars)) {
      clearTimer();
      return;
    }

    clearTimer();
    timer = setTimeout(() => {
      void evaluateAndFetch();
    }, debounceMs);
  };

  // Wire lightweight viewport-interaction triggers (wheel, pointer pan, keyboard)
  const input = nr.input as { el?: HTMLElement | null; deps?: { apply?: unknown; zoomTo?: unknown } } | undefined;
  const el = input?.el;
  const onInteraction = () => scheduleCheck();
  if (el && typeof el.addEventListener === 'function') {
    el.addEventListener('wheel', onInteraction, { passive: true });
    el.addEventListener('pointerup', onInteraction, { passive: true });
  }

  const cleanup = () => {
    disposed = true;
    generation += 1;
    clearTimer();
    if (el && typeof el.removeEventListener === 'function') {
      el.removeEventListener('wheel', onInteraction);
      el.removeEventListener('pointerup', onInteraction);
    }
    delete nr._fxLeftEdgeBackfillCleanup;
  };
  nr._fxLeftEdgeBackfillCleanup = cleanup;
  return cleanup;
}
