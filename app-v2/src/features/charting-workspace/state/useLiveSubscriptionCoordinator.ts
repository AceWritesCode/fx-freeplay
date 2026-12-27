import { useEffect, useMemo, useRef, useState } from 'react';
import type { WatchlistItem } from '../types/workspace';

export interface LiveTickQuote {
  symbol: string;
  bid: number;
  ask: number;
  bid_str: string;
  ask_str: string;
  spread: number;
  digits: number;
  time_msc: number;
}

export interface ComputeDesiredLiveSymbolsInput {
  isActiveView: boolean;
  isConnected: boolean;
  isWatchlistVisible: boolean;
  watchlistSymbols: Array<Pick<WatchlistItem, 'symbol'>>;
  visibleChartSymbols: string[];
}

/**
 * Computes the single authoritative set of unique broker symbols to stream.
 * - Watchlist visibility takes priority and subscribes to all unique watchlist symbols.
 * - When watchlist is hidden, subscribes only to symbols on currently visible chart instances.
 */
export function computeDesiredLiveSymbols({
  isActiveView,
  isConnected,
  isWatchlistVisible,
  watchlistSymbols,
  visibleChartSymbols,
}: ComputeDesiredLiveSymbolsInput): string[] {
  if (!isActiveView || !isConnected) {
    return [];
  }

  const source = isWatchlistVisible
    ? watchlistSymbols.map((item) => item.symbol)
    : visibleChartSymbols;

  const unique = new Set<string>();
  for (const raw of source) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique);
}

/**
 * Applies a map of live tick quotes onto the current watchlist in-memory.
 * Returns the original array reference when no displayed field changed.
 */
export function mergeLiveTicksIntoWatchlist(
  prev: WatchlistItem[],
  tickMap: ReadonlyMap<string, LiveTickQuote>
): WatchlistItem[] {
  if (prev.length === 0 || tickMap.size === 0) {
    return prev;
  }

  let changed = false;
  const next = prev.map((item) => {
    const tick = tickMap.get(item.symbol);
    if (!tick) return item;
    if (
      item.bid === tick.bid_str &&
      item.ask === tick.ask_str &&
      item.spread === tick.spread
    ) {
      return item;
    }
    changed = true;
    return {
      ...item,
      bid: tick.bid_str,
      ask: tick.ask_str,
      spread: tick.spread,
    };
  });

  return changed ? next : prev;
}

export function symbolArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

export interface UseLiveSubscriptionCoordinatorParams {
  enabled?: boolean;
  isActiveView: boolean;
  isConnected: boolean;
  exePath: string | null;
  isWatchlistVisible: boolean;
  watchlistSymbols: WatchlistItem[];
  visibleChartSymbols: string[];
  onApplyWatchlistTicks: (tickMap: ReadonlyMap<string, LiveTickQuote>) => void;
}

export function useLiveSubscriptionCoordinator({
  enabled = true,
  isActiveView,
  isConnected,
  exePath,
  isWatchlistVisible,
  watchlistSymbols,
  visibleChartSymbols,
  onApplyWatchlistTicks,
}: UseLiveSubscriptionCoordinatorParams) {
  const [streamStatus, setStreamStatus] = useState<string>('idle');
  const desiredSymbols = useMemo(
    () =>
      computeDesiredLiveSymbols({
        isActiveView,
        isConnected,
        isWatchlistVisible,
        watchlistSymbols,
        visibleChartSymbols,
      }),
    [isActiveView, isConnected, isWatchlistVisible, watchlistSymbols, visibleChartSymbols]
  );

  const lastSentSymbolsRef = useRef<string[]>([]);
  const lastSentExeRef = useRef<string | null>(null);
  const pendingTicksRef = useRef<Map<string, LiveTickQuote>>(new Map());
  const rafIdRef = useRef<number | null>(null);
  const onApplyRef = useRef(onApplyWatchlistTicks);
  const isWatchlistVisibleRef = useRef(isWatchlistVisible);

  useEffect(() => {
    onApplyRef.current = onApplyWatchlistTicks;
  }, [onApplyWatchlistTicks]);

  useEffect(() => {
    isWatchlistVisibleRef.current = isWatchlistVisible;
  }, [isWatchlistVisible]);

  // Subscribe to Electron live tick batches and stream status
  useEffect(() => {
    if (!enabled) return;
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (!api) return;

    const unsubTicks =
      typeof api.onLiveTickBatch === 'function'
        ? api.onLiveTickBatch((payload) => {
            if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
              return;
            }
            for (const item of payload.items) {
              if (item && typeof item.symbol === 'string') {
                pendingTicksRef.current.set(item.symbol, item);
              }
            }
            if (!isWatchlistVisibleRef.current) {
              return;
            }
            if (rafIdRef.current === null) {
              rafIdRef.current = requestAnimationFrame(() => {
                rafIdRef.current = null;
                if (pendingTicksRef.current.size === 0) return;
                const snapshot = new Map(pendingTicksRef.current);
                pendingTicksRef.current.clear();
                onApplyRef.current(snapshot);
              });
            }
          })
        : () => {};

    const unsubStatus =
      typeof api.onLiveStreamStatus === 'function'
        ? api.onLiveStreamStatus((payload) => {
            if (payload && typeof payload.status === 'string') {
              setStreamStatus(payload.status);
            }
          })
        : () => {};

    return () => {
      unsubTicks();
      unsubStatus();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingTicksRef.current.clear();
    };
  }, []);

  // Push desired symbol set to Electron LiveTickStreamManager with short debounce & diff guard
  useEffect(() => {
    if (!enabled) return;
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (!api || typeof api.setLiveSubscriptions !== 'function') return;

    if (
      symbolArraysEqual(desiredSymbols, lastSentSymbolsRef.current) &&
      exePath === lastSentExeRef.current
    ) {
      return;
    }

    const timer = setTimeout(() => {
      lastSentSymbolsRef.current = desiredSymbols;
      lastSentExeRef.current = exePath;
      void api.setLiveSubscriptions({
        symbols: desiredSymbols,
        exePath,
      });
    }, 60);

    return () => clearTimeout(timer);
  }, [desiredSymbols, exePath]);

  // Stop live stream cleanly when workspace unmounts
  useEffect(() => {
    return () => {
      const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
      if (api && typeof api.stopLiveStream === 'function') {
        void api.stopLiveStream();
      }
    };
  }, []);

  return {
    desiredSymbols,
    streamStatus,
  };
}
