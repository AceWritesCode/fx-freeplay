import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type LayoutInitPhase =
  | 'idle'
  | 'initializing_charts'
  | 'loading_history'
  | 'activating_live'
  | 'ready'
  | 'error';

export interface LayoutInitSnapshot {
  phase: LayoutInitPhase;
  totalCharts: number;
  readyCount: number;
  failedKeys: string[];
  errorMessage: string | null;
  isBlockingOverlayVisible: boolean;
  isLiveAllowed: boolean;
}

export function computeLayoutInitSnapshot(
  targetKeys: string[],
  readyKeys: ReadonlySet<string>,
  loadingKeys: ReadonlySet<string>,
  errorsByKey: ReadonlyMap<string, string>,
  liveActivated: boolean
): LayoutInitSnapshot {
  const totalCharts = targetKeys.length;
  if (totalCharts <= 1) {
    return {
      phase: 'ready',
      totalCharts,
      readyCount: totalCharts,
      failedKeys: [],
      errorMessage: null,
      isBlockingOverlayVisible: false,
      isLiveAllowed: true,
    };
  }

  let readyCount = 0;
  const failedKeys: string[] = [];
  for (const k of targetKeys) {
    if (readyKeys.has(k)) readyCount += 1;
    if (errorsByKey.has(k)) failedKeys.push(k);
  }

  if (failedKeys.length > 0) {
    const firstMsg = errorsByKey.get(failedKeys[0]) || 'Failed to initialize chart layout.';
    return {
      phase: 'error',
      totalCharts,
      readyCount,
      failedKeys,
      errorMessage: firstMsg,
      isBlockingOverlayVisible: true,
      isLiveAllowed: false,
    };
  }

  if (readyCount >= totalCharts) {
    if (!liveActivated) {
      return {
        phase: 'activating_live',
        totalCharts,
        readyCount,
        failedKeys: [],
        errorMessage: null,
        isBlockingOverlayVisible: true,
        isLiveAllowed: true,
      };
    }
    return {
      phase: 'ready',
      totalCharts,
      readyCount,
      failedKeys: [],
      errorMessage: null,
      isBlockingOverlayVisible: false,
      isLiveAllowed: true,
    };
  }

  const phase: LayoutInitPhase =
    loadingKeys.size > 0 || readyCount > 0 ? 'loading_history' : 'initializing_charts';

  return {
    phase,
    totalCharts,
    readyCount,
    failedKeys: [],
    errorMessage: null,
    isBlockingOverlayVisible: true,
    isLiveAllowed: false,
  };
}

export function useLayoutInitializationCoordinator(
  layoutKey: string,
  targetKeys: string[],
  maxWaitMs: number = 30_000
) {
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const layoutKeyRef = useRef(layoutKey);
  const readyKeysRef = useRef<Set<string>>(new Set());
  const loadingKeysRef = useRef<Set<string>>(new Set());
  const errorsByKeyRef = useRef<Map<string, string>>(new Map());
  const liveActivatedRef = useRef(false);
  const [retryNonceByKey, setRetryNonceByKey] = useState<Record<string, number>>({});

  // Reconcile ready/loading/error sets when layoutKey changes:
  // Preserve already-ready charts that remain in targetKeys (they stay mounted and won't re-emit 'ready').
  if (layoutKeyRef.current !== layoutKey) {
    layoutKeyRef.current = layoutKey;
    const targetSet = new Set(targetKeys);
    for (const k of Array.from(readyKeysRef.current)) {
      if (!targetSet.has(k)) readyKeysRef.current.delete(k);
    }
    for (const k of Array.from(loadingKeysRef.current)) {
      if (!targetSet.has(k)) loadingKeysRef.current.delete(k);
    }
    for (const k of Array.from(errorsByKeyRef.current.keys())) {
      if (!targetSet.has(k)) errorsByKeyRef.current.delete(k);
    }
    liveActivatedRef.current = targetKeys.length <= 1;
  }

  const targetSig = useMemo(() => targetKeys.join('|'), [targetKeys]);

  const markChartLoading = useCallback(
    (key: string) => {
      if (readyKeysRef.current.has(key)) return;
      loadingKeysRef.current.add(key);
      errorsByKeyRef.current.delete(key);
      bump();
    },
    [bump]
  );

  const markChartReady = useCallback(
    (key: string) => {
      const wasReady = readyKeysRef.current.has(key);
      const hadErr = errorsByKeyRef.current.has(key);
      const wasLoading = loadingKeysRef.current.has(key);
      if (wasReady && !hadErr && !wasLoading) return;
      readyKeysRef.current.add(key);
      loadingKeysRef.current.delete(key);
      errorsByKeyRef.current.delete(key);
      bump();
    },
    [bump]
  );

  const markChartError = useCallback(
    (key: string, message: string) => {
      loadingKeysRef.current.delete(key);
      errorsByKeyRef.current.set(key, message);
      bump();
    },
    [bump]
  );

  const retryFailedCharts = useCallback(() => {
    const failed = Array.from(errorsByKeyRef.current.keys());
    if (failed.length === 0) return;
    errorsByKeyRef.current.clear();
    setRetryNonceByKey((prev) => {
      const next = { ...prev };
      for (const k of failed) {
        next[k] = (next[k] || 0) + 1;
      }
      return next;
    });
    bump();
  }, [bump]);

  const snapshot = computeLayoutInitSnapshot(
    targetKeys,
    readyKeysRef.current,
    loadingKeysRef.current,
    errorsByKeyRef.current,
    liveActivatedRef.current
  );

  // Brief transition from activating_live -> ready once all charts are ready
  useEffect(() => {
    if (snapshot.phase !== 'activating_live') return;
    const t = setTimeout(() => {
      liveActivatedRef.current = true;
      bump();
    }, 60);
    return () => clearTimeout(t);
  }, [snapshot.phase, bump, targetSig]);

  // Safety timeout: never trap the user in an infinite loading overlay
  useEffect(() => {
    if (!snapshot.isBlockingOverlayVisible || snapshot.phase === 'error') return;
    const timer = setTimeout(() => {
      for (const k of targetKeys) {
        if (!readyKeysRef.current.has(k) && !errorsByKeyRef.current.has(k)) {
          errorsByKeyRef.current.set(
            k,
            'Chart initialization timed out while waiting for historical data.'
          );
        }
      }
      bump();
    }, maxWaitMs);
    return () => clearTimeout(timer);
  }, [snapshot.isBlockingOverlayVisible, snapshot.phase, targetSig, maxWaitMs, bump]);

  return {
    snapshot,
    retryNonceByKey,
    markChartLoading,
    markChartReady,
    markChartError,
    retryFailedCharts,
  };
}
