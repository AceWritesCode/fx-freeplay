import { useEffect, useMemo, useRef, useState } from 'react';
import type { OHLCV } from '@luxalgo/vela';
import { getZoneOffsetMs } from '../vela/velaCanvasSettings';
import {
  SingleChartCandleState,
  deduplicateChartPairs,
  makePairKey,
  type MultiChartStreamDescriptor,
  type ServerBarSnapshot,
} from './candleAggregator';

export type { MultiChartStreamDescriptor };
export { deduplicateChartPairs, makePairKey };

export type MultiChartLiveStatus =
  | 'idle'
  | 'synchronizing'
  | 'live'
  | 'stale'
  | 'disconnected';

export interface UseMultiChartLiveStreamParams {
  enabled?: boolean;
  isActiveView: boolean;
  suppressDeactivateClear?: boolean;
  isConnected: boolean;
  isReplayMode: boolean;
  exePath: string | null;
  brokerTimezone?: string | null;
  charts: MultiChartStreamDescriptor[];
  onApplyFormingBar: (chartId: string, bar: OHLCV) => void;
  onClosedBarPersisted?: (symbol: string, timeframe: string, bar: ServerBarSnapshot) => void;
  onRequestIncrementalSync?: (symbol: string, timeframe: string) => Promise<boolean> | void;
}

const MAX_PERSIST_RETRY_QUEUE = 64;

export function useMultiChartLiveStream({
  enabled = true,
  isActiveView,
  suppressDeactivateClear = false,
  isConnected,
  isReplayMode,
  exePath,
  brokerTimezone = null,
  charts,
  onApplyFormingBar,
  onClosedBarPersisted,
  onRequestIncrementalSync,
}: UseMultiChartLiveStreamParams): MultiChartLiveStatus {
  const [status, setStatus] = useState<MultiChartLiveStatus>('idle');
  const pairStatesRef = useRef<Map<string, SingleChartCandleState>>(new Map());
  const persistedClosedKeysRef = useRef<Set<string>>(new Set());
  const syncedHeadGuardRef = useRef<Map<string, string>>(new Map());
  const retryQueueRef = useRef<
    Array<{ symbol: string; timeframe: string; candle: ServerBarSnapshot }>
  >([]);
  const pendingBarsByChartRef = useRef<Map<string, OHLCV>>(new Map());
  const rafRef = useRef<number | null>(null);

  const callbacksRef = useRef({
    onApplyFormingBar,
    onClosedBarPersisted,
    onRequestIncrementalSync,
  });
  callbacksRef.current = {
    onApplyFormingBar,
    onClosedBarPersisted,
    onRequestIncrementalSync,
  };

  const uniquePairs = useMemo(() => deduplicateChartPairs(charts), [charts]);
  const pairsSignature = useMemo(
    () =>
      uniquePairs
        .map((p) => `${p.key}[${p.chartIds.join(',')}]`)
        .sort()
        .join('|'),
    [uniquePairs]
  );
  const streamSignature = useMemo(
    () => uniquePairs.map((p) => p.key).sort().join('|'),
    [uniquePairs]
  );

  // Keep latest chartIds map and closed boundaries accessible without re-subscribing
  const chartIdsByPairRef = useRef<Map<string, string[]>>(new Map());
  const latestUniquePairsRef = useRef(uniquePairs);
  latestUniquePairsRef.current = uniquePairs;
  useEffect(() => {
    const map = new Map<string, string[]>();
    for (const p of uniquePairs) {
      map.set(p.key, p.chartIds);
      const state = pairStatesRef.current.get(p.key);
      if (state) {
        state.syncLastHistoricalClosedMs(p.lastHistoricalClosedMs);
      }
    }
    chartIdsByPairRef.current = map;
  }, [uniquePairs, pairsSignature]);

  useEffect(() => {
    if (!enabled) {
      pairStatesRef.current.clear();
      return;
    }
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    let disposed = false;

    const flushPending = () => {
      rafRef.current = null;
      const entries = Array.from(pendingBarsByChartRef.current.entries());
      pendingBarsByChartRef.current.clear();
      for (const [chartId, bar] of entries) {
        const offsetMs = brokerTimezone ? getZoneOffsetMs(bar.time, brokerTimezone) : 0;
        const chartBar = offsetMs !== 0 ? { ...bar, time: bar.time - offsetMs } : bar;
        callbacksRef.current.onApplyFormingBar(chartId, chartBar);
      }
    };

    const fanOutFormingBar = (pairKey: string, bar: OHLCV | null) => {
      if (!bar) return;
      const ids = chartIdsByPairRef.current.get(pairKey) ?? [];
      if (ids.length === 0) return;
      for (const chartId of ids) {
        const existing = pendingBarsByChartRef.current.get(chartId);
        // Never drop an unflushed bar from an earlier candle (e.g. when rAF is paused while minimized)
        if (existing && existing.time !== bar.time) {
          pendingBarsByChartRef.current.delete(chartId);
          const offsetMs = brokerTimezone ? getZoneOffsetMs(existing.time, brokerTimezone) : 0;
          const chartBar = offsetMs !== 0 ? { ...existing, time: existing.time - offsetMs } : existing;
          callbacksRef.current.onApplyFormingBar(chartId, chartBar);
        }
        pendingBarsByChartRef.current.set(chartId, bar);
      }
      const isBackgrounded =
        typeof document !== 'undefined' &&
        (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
      if (!isBackgrounded && typeof requestAnimationFrame === 'function') {
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(flushPending);
        }
      } else {
        if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        flushPending();
      }
    };

    const persistClosedOnce = async (
      symbol: string,
      timeframe: string,
      candle: ServerBarSnapshot
    ) => {
      if (!api || typeof api.upsertLiveClosedCandle !== 'function') return;
      const dedupeKey = `${symbol}::${timeframe}::${candle.open_time_ms}`;
      if (persistedClosedKeysRef.current.has(dedupeKey)) return;
      persistedClosedKeysRef.current.add(dedupeKey);
      if (persistedClosedKeysRef.current.size > 500) {
        const first = persistedClosedKeysRef.current.values().next().value;
        if (first) persistedClosedKeysRef.current.delete(first);
      }

      try {
        const res = await api.upsertLiveClosedCandle({ symbol, timeframe, candle });
        if (!res?.ok) {
          throw new Error(res?.error_message || 'Failed to persist live closed candle.');
        }
        callbacksRef.current.onClosedBarPersisted?.(symbol, timeframe, candle);

        while (retryQueueRef.current.length > 0) {
          const next = retryQueueRef.current[0];
          const retryRes = await api.upsertLiveClosedCandle(next);
          if (!retryRes?.ok) break;
          retryQueueRef.current.shift();
        }
      } catch {
        persistedClosedKeysRef.current.delete(dedupeKey);
        if (retryQueueRef.current.length < MAX_PERSIST_RETRY_QUEUE) {
          retryQueueRef.current.push({ symbol, timeframe, candle });
        }
        setStatus('stale');
      }
    };

    if (!isActiveView || isReplayMode || uniquePairs.length === 0) {
      pairStatesRef.current.clear();
      setStatus(charts.some((c) => c.isSyncing) ? 'synchronizing' : 'idle');
      if (!suppressDeactivateClear && api && typeof api.setLiveChartStreams === 'function') {
        void api.setLiveChartStreams({ streams: [], exePath });
      }
      return;
    }

    if (!isConnected) {
      pairStatesRef.current.clear();
      setStatus('disconnected');
      if (api && typeof api.setLiveChartStreams === 'function') {
        void api.setLiveChartStreams({ streams: [], exePath: null });
      }
      return;
    }

    if (!api || typeof api.setLiveChartStreams !== 'function') {
      setStatus('idle');
      return;
    }

    // Reconcile pairStatesRef: preserve existing active pairs, create only new ones
    const activeKeys = new Set(uniquePairs.map((p) => p.key));
    for (const key of Array.from(pairStatesRef.current.keys())) {
      if (!activeKeys.has(key)) {
        pairStatesRef.current.delete(key);
        syncedHeadGuardRef.current.delete(key);
      }
    }
    for (const p of uniquePairs) {
      if (!pairStatesRef.current.has(p.key)) {
        pairStatesRef.current.set(
          p.key,
          new SingleChartCandleState(
            p.symbol,
            p.timeframe,
            p.durationMs,
            p.lastHistoricalClosedMs
          )
        );
      }
    }

    const maybeTriggerGapSync = (
      pairKey: string,
      symbol: string,
      timeframe: string,
      headTs: number | undefined
    ): boolean => {
      const guardVal = String(headTs ?? 'none');
      if (syncedHeadGuardRef.current.get(pairKey) === guardVal) {
        setStatus('live');
        return true;
      }
      syncedHeadGuardRef.current.set(pairKey, guardVal);
      setStatus('stale');
      const maybePromise = callbacksRef.current.onRequestIncrementalSync?.(symbol, timeframe);
      if (maybePromise && typeof (maybePromise as Promise<boolean>).then === 'function') {
        void (maybePromise as Promise<boolean>)
          .then((ok) => {
            if (disposed) return;
            if (ok) {
              // Re-request authoritative head now that historical gap has been synced.
              void api.setLiveChartStreams({
                streams: latestUniquePairsRef.current.map((p) => ({
                  symbol: p.symbol,
                  timeframe: p.timeframe,
                })),
                exePath,
                forceHead: true,
              });
            } else if (syncedHeadGuardRef.current.get(pairKey) === guardVal) {
              syncedHeadGuardRef.current.delete(pairKey);
            }
          })
          .catch(() => {
            if (!disposed && syncedHeadGuardRef.current.get(pairKey) === guardVal) {
              syncedHeadGuardRef.current.delete(pairKey);
            }
          });
      }
      return false;
    };

    const unsubHead =
      typeof api.onLiveChartHead === 'function'
        ? api.onLiveChartHead((payload) => {
            const key = makePairKey(payload.symbol, payload.timeframe);
            const state = pairStatesRef.current.get(key);
            if (!state) return;

            const seeded = state.seedFromServerHead(
              payload.latest_closed,
              payload.forming
            );
            if (seeded.gapDetected) {
              const alreadySynced = maybeTriggerGapSync(
                key,
                payload.symbol,
                payload.timeframe,
                payload.latest_closed?.open_time_ms ?? payload.forming?.open_time_ms
              );
              if (alreadySynced) {
                const formingBar = state.seedFormingBarAllowingGap(payload.forming);
                if (formingBar) {
                  fanOutFormingBar(key, formingBar);
                }
              }
            } else {
              if (seeded.formingBar) {
                fanOutFormingBar(key, seeded.formingBar);
              }
              if (seeded.closedToPersist) {
                void persistClosedOnce(payload.symbol, payload.timeframe, seeded.closedToPersist);
              }
              setStatus('live');
            }
          })
        : () => {};

    const unsubBar =
      typeof api.onLiveChartBar === 'function'
        ? api.onLiveChartBar((payload) => {
            const key = makePairKey(payload.symbol, payload.timeframe);
            const state = pairStatesRef.current.get(key);
            if (!state) return;

            const updated = state.applyServerBarUpdate(
              payload.forming,
              payload.closed_bar
            );
            if (updated.formingBar) {
              fanOutFormingBar(key, updated.formingBar);
            }
            if (updated.gapDetected) {
              const alreadySynced = maybeTriggerGapSync(
                key,
                payload.symbol,
                payload.timeframe,
                payload.closed_bar?.open_time_ms ?? payload.forming?.open_time_ms
              );
              if (alreadySynced) {
                const formingBar = state.seedFormingBarAllowingGap(payload.forming);
                if (formingBar) {
                  fanOutFormingBar(key, formingBar);
                }
              }
            } else {
              if (updated.closedToPersist) {
                void persistClosedOnce(payload.symbol, payload.timeframe, updated.closedToPersist);
              }
              setStatus('live');
            }
          })
        : () => {};

    const unsubTicks =
      typeof api.onLiveTickBatch === 'function'
        ? api.onLiveTickBatch((batch) => {
            if (!batch?.items) return;
            for (const tick of batch.items) {
              for (const [key, state] of pairStatesRef.current.entries()) {
                if (state.symbol !== tick.symbol) continue;
                const updatedBar = state.applyFallbackTick(tick.bid, tick.time_msc);
                if (updatedBar) {
                  fanOutFormingBar(key, updatedBar);
                }
              }
            }
          })
        : () => {};

    const unsubStatus =
      typeof api.onLiveStreamStatus === 'function'
        ? api.onLiveStreamStatus((ev) => {
            if (ev.status === 'disconnected' || ev.status === 'error') {
              setStatus('disconnected');
            } else if (ev.status === 'paused') {
              setStatus('synchronizing');
            }
          })
        : () => {};

    void api.setLiveChartStreams({
      streams: uniquePairs.map((p) => ({ symbol: p.symbol, timeframe: p.timeframe })),
      exePath,
      forceHead: true,
    });

    let lastBlurAt = 0;
    const onWindowBlur = () => {
      if (lastBlurAt === 0) {
        lastBlurAt = Date.now();
      }
    };
    const onWindowFocusOrVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        onWindowBlur();
        return;
      }
      flushPending();
      if (lastBlurAt > 0 && Date.now() - lastBlurAt >= 5000) {
        lastBlurAt = 0;
        void api.setLiveChartStreams({
          streams: uniquePairs.map((p) => ({ symbol: p.symbol, timeframe: p.timeframe })),
          exePath,
          forceHead: true,
        });
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onWindowFocusOrVisible);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('focus', onWindowFocusOrVisible);
    }

    return () => {
      disposed = true;
      unsubHead();
      unsubBar();
      unsubTicks();
      unsubStatus();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onWindowFocusOrVisible);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('focus', onWindowFocusOrVisible);
      }
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingBarsByChartRef.current.clear();
    };
  }, [isActiveView, isConnected, isReplayMode, exePath, brokerTimezone, streamSignature]);

  return status;
}
