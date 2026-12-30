import { useEffect, useRef, useState } from 'react';
import type { OHLCV } from '@luxalgo/vela';
import { getZoneOffsetMs } from '../vela/velaCanvasSettings';
import {
  CustomBarRollupTracker,
  resolveCustomTimeframeInfo,
} from '../state/customTimeframes';
import {
  SingleChartCandleState,
  type ServerBarSnapshot,
} from './candleAggregator';

export type SingleChartLiveStatus =
  | 'idle'
  | 'synchronizing'
  | 'live'
  | 'stale'
  | 'disconnected';

export interface UseSingleChartLiveStreamParams {
  enabled?: boolean;
  isActiveView: boolean;
  suppressDeactivateClear?: boolean;
  isConnected: boolean;
  isReplayMode: boolean;
  isSyncing: boolean;
  exePath: string | null;
  symbol: string | null;
  timeframe: string | null;
  durationMs: number | null;
  lastHistoricalClosedMs: number | null;
  brokerTimezone?: string | null;
  onApplyFormingBar: (bar: OHLCV) => void;
  onClosedBarPersisted?: (bar: ServerBarSnapshot) => void;
  onRequestIncrementalSync?: () => void;
}

const MAX_PERSIST_RETRY_QUEUE = 32;

export function useSingleChartLiveStream({
  enabled = true,
  isActiveView,
  suppressDeactivateClear = false,
  isConnected,
  isReplayMode,
  isSyncing,
  exePath,
  symbol,
  timeframe,
  durationMs,
  lastHistoricalClosedMs,
  brokerTimezone = null,
  onApplyFormingBar,
  onClosedBarPersisted,
  onRequestIncrementalSync,
}: UseSingleChartLiveStreamParams): SingleChartLiveStatus {
  const [status, setStatus] = useState<SingleChartLiveStatus>('idle');
  const genRef = useRef(0);
  const stateRef = useRef<SingleChartCandleState | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingBarRef = useRef<OHLCV | null>(null);
  const retryQueueRef = useRef<Array<{ symbol: string; timeframe: string; candle: ServerBarSnapshot }>>([]);
  const lastHistoricalClosedMsRef = useRef<number | null>(lastHistoricalClosedMs);
  lastHistoricalClosedMsRef.current = lastHistoricalClosedMs;
  const syncedHeadGuardRef = useRef<string | null>(null);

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

  useEffect(() => {
    const gen = ++genRef.current;
    if (!enabled) {
      stateRef.current = null;
      return;
    }
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;

    const flushPendingBar = () => {
      rafRef.current = null;
      const bar = pendingBarRef.current;
      pendingBarRef.current = null;
      if (bar && genRef.current === gen) {
        const offsetMs = brokerTimezone ? getZoneOffsetMs(bar.time, brokerTimezone) : 0;
        const chartBar = offsetMs !== 0 ? { ...bar, time: bar.time - offsetMs } : bar;
        callbacksRef.current.onApplyFormingBar(chartBar);
      }
    };

    const scheduleFormingBar = (bar: OHLCV | null) => {
      if (!bar) return;
      const existing = pendingBarRef.current;
      // Never drop an unflushed bar from an earlier candle (e.g. when rAF is paused while minimized)
      if (existing && existing.time !== bar.time) {
        pendingBarRef.current = null;
        if (genRef.current === gen) {
          const offsetMs = brokerTimezone ? getZoneOffsetMs(existing.time, brokerTimezone) : 0;
          const chartBar = offsetMs !== 0 ? { ...existing, time: existing.time - offsetMs } : existing;
          callbacksRef.current.onApplyFormingBar(chartBar);
        }
      }
      pendingBarRef.current = bar;
      const isBackgrounded =
        typeof document !== 'undefined' &&
        (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
      if (!isBackgrounded && typeof requestAnimationFrame === 'function') {
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(flushPendingBar);
        }
      } else {
        if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        flushPendingBar();
      }
    };

    const persistClosedCandle = async (
      targetSymbol: string,
      targetTf: string,
      candle: ServerBarSnapshot
    ) => {
      if (!api || typeof api.upsertLiveClosedCandle !== 'function') return;
      try {
        const res = await api.upsertLiveClosedCandle({
          symbol: targetSymbol,
          timeframe: targetTf,
          candle,
        });
        if (genRef.current !== gen) return;
        if (!res?.ok) {
          throw new Error(res?.error_message || 'Failed to persist live closed candle.');
        }
        callbacksRef.current.onClosedBarPersisted?.(candle);

        // Drain bounded retry queue if previous writes failed
        while (retryQueueRef.current.length > 0 && genRef.current === gen) {
          const next = retryQueueRef.current[0];
          const retryRes = await api.upsertLiveClosedCandle(next);
          if (!retryRes?.ok) break;
          retryQueueRef.current.shift();
        }
      } catch {
        if (retryQueueRef.current.length < MAX_PERSIST_RETRY_QUEUE) {
          retryQueueRef.current.push({ symbol: targetSymbol, timeframe: targetTf, candle });
        }
        if (genRef.current === gen) {
          setStatus('stale');
        }
      }
    };

    if (!isActiveView || isReplayMode || !symbol || !timeframe) {
      stateRef.current = null;
      setStatus('idle');
      if (!suppressDeactivateClear && api && typeof api.setLiveChartStream === 'function') {
        void api.setLiveChartStream({ symbol: null, timeframe: null, exePath });
      }
      return;
    }

    if (!isConnected) {
      stateRef.current = null;
      setStatus('disconnected');
      if (api && typeof api.setLiveChartStream === 'function') {
        void api.setLiveChartStream({ symbol: null, timeframe: null, exePath: null });
      }
      return;
    }

    if (isSyncing) {
      stateRef.current = null;
      setStatus('synchronizing');
      return;
    }

    if (!api || typeof api.setLiveChartStream !== 'function') {
      setStatus('idle');
      return;
    }

    const customInfo = resolveCustomTimeframeInfo(timeframe);
    const streamTimeframe =
      customInfo.isCustom && customInfo.sourceTimeframe
        ? customInfo.sourceTimeframe
        : timeframe;
    const customTracker =
      customInfo.isCustom && customInfo.unit && customInfo.value
        ? new CustomBarRollupTracker(
            customInfo.unit,
            customInfo.value,
            customInfo.durationMs
          )
        : null;

    const emitLiveBar = (nativeBar: OHLCV) => {
      if (!customTracker) {
        scheduleFormingBar(nativeBar);
        return;
      }
      const rolled = customTracker.applySourceBar({
        open_time_ms: nativeBar.time,
        open: nativeBar.open,
        high: nativeBar.high,
        low: nativeBar.low,
        close: nativeBar.close,
        tick_volume: nativeBar.volume ?? 0,
      });
      scheduleFormingBar(rolled);
    };

    const streamDurationMs = customTracker
      ? resolveCustomTimeframeInfo(streamTimeframe).durationMs
      : durationMs;

    const chartState = new SingleChartCandleState(
      symbol,
      streamTimeframe,
      streamDurationMs,
      customTracker ? null : lastHistoricalClosedMsRef.current
    );
    stateRef.current = chartState;
    setStatus('synchronizing');

    const maybeTriggerGapSync = (headTs: number | undefined): boolean => {
      if (customTracker) {
        setStatus('live');
        return true;
      }
      const guardKey = `${symbol}::${streamTimeframe}::${headTs ?? 'none'}`;
      if (syncedHeadGuardRef.current === guardKey) {
        // Already verified/attempted sync up to this bar (e.g., weekend or market closure) -> go live
        setStatus('live');
        return true;
      }
      syncedHeadGuardRef.current = guardKey;
      setStatus('stale');
      callbacksRef.current.onRequestIncrementalSync?.();
      return false;
    };

    const unsubHead =
      typeof api.onLiveChartHead === 'function'
        ? api.onLiveChartHead((payload) => {
            if (genRef.current !== gen) return;
            if (payload.symbol !== symbol || payload.timeframe !== streamTimeframe) return;

            if (customTracker) {
              if (payload.latest_closed) {
                emitLiveBar({
                  time: payload.latest_closed.open_time_ms,
                  open: payload.latest_closed.open,
                  high: payload.latest_closed.high,
                  low: payload.latest_closed.low,
                  close: payload.latest_closed.close,
                  volume: payload.latest_closed.tick_volume,
                });
                void persistClosedCandle(symbol, streamTimeframe, payload.latest_closed);
              }
              if (payload.forming) {
                emitLiveBar({
                  time: payload.forming.open_time_ms,
                  open: payload.forming.open,
                  high: payload.forming.high,
                  low: payload.forming.low,
                  close: payload.forming.close,
                  volume: payload.forming.tick_volume,
                });
              }
              setStatus('live');
              return;
            }

            const seeded = chartState.seedFromServerHead(
              payload.latest_closed,
              payload.forming
            );
            if (seeded.gapDetected) {
              const alreadySynced = maybeTriggerGapSync(
                payload.latest_closed?.open_time_ms ?? payload.forming?.open_time_ms
              );
              if (alreadySynced) {
                const formingBar = chartState.seedFormingBarAllowingGap(payload.forming);
                if (formingBar) {
                  scheduleFormingBar(formingBar);
                }
              }
            } else {
              if (seeded.formingBar) {
                scheduleFormingBar(seeded.formingBar);
              }
              if (seeded.closedToPersist) {
                void persistClosedCandle(symbol, streamTimeframe, seeded.closedToPersist);
              }
              setStatus('live');
            }
          })
        : () => {};

    const unsubBar =
      typeof api.onLiveChartBar === 'function'
        ? api.onLiveChartBar((payload) => {
            if (genRef.current !== gen) return;
            if (payload.symbol !== symbol || payload.timeframe !== streamTimeframe) return;

            if (customTracker) {
              if (payload.closed_bar) {
                emitLiveBar({
                  time: payload.closed_bar.open_time_ms,
                  open: payload.closed_bar.open,
                  high: payload.closed_bar.high,
                  low: payload.closed_bar.low,
                  close: payload.closed_bar.close,
                  volume: payload.closed_bar.tick_volume,
                });
                void persistClosedCandle(symbol, streamTimeframe, payload.closed_bar);
              }
              if (payload.forming) {
                emitLiveBar({
                  time: payload.forming.open_time_ms,
                  open: payload.forming.open,
                  high: payload.forming.high,
                  low: payload.forming.low,
                  close: payload.forming.close,
                  volume: payload.forming.tick_volume,
                });
              }
              setStatus('live');
              return;
            }

            const updated = chartState.applyServerBarUpdate(
              payload.forming,
              payload.closed_bar
            );
            if (updated.closedToPersist) {
              void persistClosedCandle(symbol, streamTimeframe, updated.closedToPersist);
            }
            if (updated.formingBar) {
              scheduleFormingBar(updated.formingBar);
            }
            if (updated.gapDetected) {
              const alreadySynced = maybeTriggerGapSync(
                payload.closed_bar?.open_time_ms ?? payload.forming?.open_time_ms
              );
              if (alreadySynced) {
                const formingBar = chartState.seedFormingBarAllowingGap(payload.forming);
                if (formingBar) {
                  scheduleFormingBar(formingBar);
                }
              }
            } else {
              setStatus('live');
            }
          })
        : () => {};

    const unsubTicks =
      typeof api.onLiveTickBatch === 'function'
        ? api.onLiveTickBatch((batch) => {
            if (genRef.current !== gen || !batch?.items) return;
            const match = batch.items.find((t) => t.symbol === symbol);
            if (!match) return;
            const updatedBar = chartState.applyFallbackTick(match.bid, match.time_msc);
            if (updatedBar) {
              emitLiveBar(updatedBar);
            }
          })
        : () => {};

    const unsubStatus =
      typeof api.onLiveStreamStatus === 'function'
        ? api.onLiveStreamStatus((ev) => {
            if (genRef.current !== gen) return;
            if (ev.status === 'disconnected' || ev.status === 'error') {
              setStatus('disconnected');
            } else if (ev.status === 'paused') {
              setStatus('synchronizing');
            }
          })
        : () => {};

    void api.setLiveChartStream({ symbol, timeframe: streamTimeframe, exePath, forceHead: true });

    let lastBlurAt = 0;
    const onWindowBlur = () => {
      if (lastBlurAt === 0) {
        lastBlurAt = Date.now();
      }
    };
    const onWindowFocusOrVisible = () => {
      if (genRef.current !== gen) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        onWindowBlur();
        return;
      }
      flushPendingBar();
      if (lastBlurAt > 0 && Date.now() - lastBlurAt >= 5000) {
        lastBlurAt = 0;
        void api.setLiveChartStream({ symbol, timeframe: streamTimeframe, exePath, forceHead: true });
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
      pendingBarRef.current = null;
    };
  }, [
    isActiveView,
    isConnected,
    isReplayMode,
    isSyncing,
    exePath,
    symbol,
    timeframe,
    durationMs,
    brokerTimezone,
  ]);

  return status;
}
