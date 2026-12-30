import { useCallback, useEffect, useRef, useState } from 'react';
import type { OHLCV } from '@luxalgo/vela';
import type { Mt5ChartDatasetHandoff } from '../types/electron.ts';
import {
  deduplicatedDatasetLoad,
  serializedTimeframeImport,
} from '../features/charting-workspace/live/datasetSyncCoordinator.ts';
import { resolveStepTimeframeInfo } from '../features/charting-workspace/state/replayStepInterval.ts';
import { resolveCustomTimeframeInfo } from '../features/charting-workspace/state/customTimeframes.ts';
import {
  mergeLiveTicksIntoWatchlist,
  type LiveTickQuote,
} from '../features/charting-workspace/state/useLiveSubscriptionCoordinator.ts';
import type {
  ChartSlotState,
  LayoutType,
  WatchlistItem,
} from '../features/charting-workspace/types/workspace.ts';
import type { ChartMode, LayoutTransitionResult, LiveStreamStatus } from './contracts.ts';
import { ChartSwitchCoordinator } from './lifecycle/ChartSwitchCoordinator.ts';
import {
  initializeChartsWithCoordinator,
  syncLayoutTransitionWithCoordinator,
  syncSlotMarketsWithRuntime,
} from './lifecycle/layoutCoordinatorSync.ts';
import { LayoutReadinessCoordinator } from './lifecycle/LayoutReadinessCoordinator.ts';
import { clearExhaustedHistory } from '../features/charting-workspace/vela/leftEdgeBackfill.ts';
import { WorkspaceLifecycleController } from './lifecycle/WorkspaceLifecycleController.ts';
import { UnifiedLiveTransitionLogger } from './liveTrace.ts';
import { MarketDataManager } from './market-data/MarketDataManager.ts';

export interface UnifiedWorkspaceReadinessSnapshot {
  isWorkspaceReady: boolean;
  readyCount: number;
  totalCount: number;
  failedCharts: Array<{ chartId: string; error: string }>;
  isBlockingOverlayVisible: boolean;
}

export interface UseUnifiedWorkspaceRuntimeParams {
  enabled: boolean;
  mode: ChartMode;
  isActiveView: boolean;
  isConnected: boolean;
  isReplayMode: boolean;
  accountId?: string | null;
  terminalId?: string | null;
  exePath: string | null;
  brokerTimezone: string | null;
  layoutType: LayoutType;
  slots: ChartSlotState[];
  activeSlotIndex: number;
  syncSymbol: boolean;
  isWatchlistVisible: boolean;
  watchlistSymbols: WatchlistItem[];
  onApplyWatchlistTicks: (updater: (prev: WatchlistItem[]) => WatchlistItem[]) => void;
  onApplyFormingBar: (chartId: string, bar: OHLCV, slotIndex?: number) => void;
  onApplyVerifiedChartDataset?: (
    chartId: string,
    handoff: Mt5ChartDatasetHandoff,
    options?: { isRecovery?: boolean }
  ) => Promise<void> | void;
  getExistingHandoff?: (symbol: string, timeframe: string) => Mt5ChartDatasetHandoff | null;
  onSyncLayoutState?: (layout: LayoutType, activeIndex: number) => void;
  onAccountMismatch?: (info: { errorCode: string; errorMessage?: string }) => void;
}

export function useUnifiedWorkspaceRuntime({
  enabled,
  mode,
  isActiveView,
  isConnected,
  isReplayMode,
  accountId = null,
  terminalId = null,
  exePath,
  brokerTimezone,
  layoutType,
  slots,
  activeSlotIndex,
  syncSymbol,
  isWatchlistVisible,
  watchlistSymbols,
  onApplyWatchlistTicks,
  onApplyFormingBar,
  onApplyVerifiedChartDataset,
  getExistingHandoff,
  onSyncLayoutState,
  onAccountMismatch,
}: UseUnifiedWorkspaceRuntimeParams) {
  const [streamStatus, setStreamStatus] = useState<LiveStreamStatus | string>('idle');
  const [readiness, setReadiness] = useState<UnifiedWorkspaceReadinessSnapshot>({
    isWorkspaceReady: false,
    readyCount: 0,
    totalCount: 0,
    failedCharts: [],
    isBlockingOverlayVisible: false,
  });

  const marketDataRef = useRef<MarketDataManager | null>(null);
  const lifecycleRef = useRef<WorkspaceLifecycleController | null>(null);
  const switchRef = useRef<ChartSwitchCoordinator | null>(null);
  const layoutReadinessRef = useRef<LayoutReadinessCoordinator | null>(null);
  const traceRef = useRef<UnifiedLiveTransitionLogger>(new UnifiedLiveTransitionLogger());
  const firstTickSymbolsRef = useRef<Set<string>>(new Set());
  const pendingFirstTickTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const refreshSeqRef = useRef(0);
  const lastDispatchedMarketByChartRef = useRef<Map<string, string>>(new Map());
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const isWatchlistVisibleRef = useRef(isWatchlistVisible);
  isWatchlistVisibleRef.current = isWatchlistVisible;
  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;
  const isReplayModeRef = useRef(isReplayMode);
  isReplayModeRef.current = isReplayMode;
  const prevIsConnectedRef = useRef(isConnected);
  const prevExePathRef = useRef(exePath);
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const terminalIdRef = useRef(terminalId);
  terminalIdRef.current = terminalId;
  const exePathRef = useRef(exePath);
  exePathRef.current = exePath;
  const verifiedPairHandoffsRef = useRef<Map<string, Mt5ChartDatasetHandoff>>(new Map());
  const chartVerifiedHandoffsRef = useRef<Map<string, Mt5ChartDatasetHandoff>>(new Map());
  const pendingHandoffWaitersRef = useRef<
    Map<string, Array<(handoff: Mt5ChartDatasetHandoff | null) => void>>
  >(new Map());

  const resolveHandoffWaiters = useCallback(
    (symbol: string, timeframe: string, handoff: Mt5ChartDatasetHandoff | null) => {
      const canonicalTf = resolveStepTimeframeInfo(timeframe)?.canonicalId ?? timeframe;
      const key = `${symbol.trim()}::${canonicalTf}`;
      const waiters = pendingHandoffWaitersRef.current.get(key);
      if (!waiters || waiters.length === 0) return;
      pendingHandoffWaitersRef.current.delete(key);
      for (const resolve of waiters) {
        resolve(handoff);
      }
    },
    []
  );

  const callbacksRef = useRef({
    onApplyWatchlistTicks,
    onApplyFormingBar,
    onApplyVerifiedChartDataset,
    getExistingHandoff,
    onSyncLayoutState,
    onAccountMismatch,
  });
  callbacksRef.current = {
    onApplyWatchlistTicks,
    onApplyFormingBar,
    onApplyVerifiedChartDataset,
    getExistingHandoff,
    onSyncLayoutState,
    onAccountMismatch,
  };

  const refreshReadinessSnapshot = useCallback(() => {
    const lc = lifecycleRef.current;
    if (!lc) return;
    const e2e = layoutReadinessRef.current?.getSnapshot();
    const chartIds = lc.getSnapshot().charts.map((c) => c.chartId);
    const useE2E = Boolean(e2e && e2e.totalCount > 0);
    const readyCount = useE2E
      ? e2e!.readyCount
      : chartIds.filter((id) => lc.readiness.getEntry(id)?.status === 'ready').length;
    const totalCount = useE2E ? e2e!.totalCount : chartIds.length;
    const failedCharts = useE2E
      ? e2e!.failedCharts
      : chartIds
          .map((id) => lc.readiness.getEntry(id))
          .filter((e): e is NonNullable<typeof e> => Boolean(e && e.status === 'error'))
          .map((e) => ({ chartId: e.chartId, error: e.error || 'Failed to initialize chart.' }));

    const isWorkspaceReady = useE2E
      ? e2e!.isLayoutReady
      : chartIds.length > 0 && lc.readiness.areAllReady(chartIds);
    const nextBlocking = enabled && !isWorkspaceReady && totalCount > 0;
    if (enabled && totalCount > 0) {
      if (failedCharts.length > 0) {
        traceRef.current.onChange(
          'layout_readiness',
          `error:${failedCharts.map((f) => f.chartId).join(',')}`,
          'error',
          `Layout loading failed (${failedCharts.length}/${totalCount} chart errors)`,
          { failedCharts }
        );
      } else if (isWorkspaceReady) {
        traceRef.current.onChange(
          'layout_readiness',
          `ready:${totalCount}`,
          'info',
          `Layout loaded successfully (${readyCount}/${totalCount} charts)`
        );
      }
    }
    setReadiness((prev) => {
      if (
        prev.isWorkspaceReady === isWorkspaceReady &&
        prev.readyCount === readyCount &&
        prev.totalCount === totalCount &&
        prev.isBlockingOverlayVisible === nextBlocking &&
        prev.failedCharts.length === failedCharts.length &&
        prev.failedCharts.every(
          (f, i) => f.chartId === failedCharts[i]?.chartId && f.error === failedCharts[i]?.error
        )
      ) {
        return prev;
      }
      return {
        isWorkspaceReady,
        readyCount,
        totalCount,
        failedCharts,
        isBlockingOverlayVisible: nextBlocking,
      };
    });
  }, [enabled]);

  // Initialize / dispose isolated runtime exclusively when enabled === true
  useEffect(() => {
    if (!enabled) {
      layoutReadinessRef.current?.dispose();
      marketDataRef.current?.dispose();
      switchRef.current?.dispose();
      lifecycleRef.current?.dispose();
      layoutReadinessRef.current = null;
      switchRef.current = null;
      lifecycleRef.current = null;
      marketDataRef.current = null;
      return;
    }

    const trace = traceRef.current;
    trace.clear();
    firstTickSymbolsRef.current.clear();
    for (const t of pendingFirstTickTimersRef.current.values()) clearTimeout(t);
    pendingFirstTickTimersRef.current.clear();

    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;

    const mdm = new MarketDataManager({
      sendSubscriptions: async ({ symbols, exePath: targetExe }) => {
        if (!api?.setLiveSubscriptions) {
          if (symbols.length > 0) {
            trace.once('no_api:setLiveSubscriptions', 'error', 'Subscription rejected: mt5DataAPI.setLiveSubscriptions unavailable');
          }
          return { ok: true };
        }
        if (symbols.length > 0) {
          trace.onChange(
            'sub_req',
            `${symbols.join(',')}|${targetExe ?? ''}`,
            'info',
            `Live stream subscription requested: ${symbols.join(', ')}`,
            { exePath: targetExe ?? null }
          );
        } else {
          trace.onChange('sub_req', 'empty', 'info', 'Live stream subscription cleared (0 symbols)');
        }
        try {
          const res = (await api.setLiveSubscriptions({ symbols, exePath: targetExe })) as
            | { ok?: boolean; paused?: boolean; error?: string }
            | undefined;
          if (symbols.length > 0) {
            if (res && res.ok === false) {
              trace.onChange(
                'sub_res',
                `rejected:${symbols.join(',')}`,
                'error',
                `Subscription rejected: ${symbols.join(', ')} | ${res.error || 'Unknown error'}`
              );
            } else if (res?.paused) {
              trace.onChange(
                'sub_res',
                `paused:${symbols.join(',')}`,
                'warn',
                `Live stream subscription paused: ${symbols.join(', ')}`
              );
            } else {
              trace.onChange(
                'sub_res',
                `accepted:${symbols.join(',')}`,
                'info',
                `Live stream subscription accepted: ${symbols.join(', ')}`
              );
              for (const sym of symbols) {
                if (!firstTickSymbolsRef.current.has(sym) && !pendingFirstTickTimersRef.current.has(sym)) {
                  const timer = setTimeout(() => {
                    pendingFirstTickTimersRef.current.delete(sym);
                    if (!firstTickSymbolsRef.current.has(sym)) {
                      trace.once(
                        `no_first_tick:${sym}`,
                        'warn',
                        `Subscription accepted but no first live data received: ${sym}`
                      );
                    }
                  }, 5000);
                  pendingFirstTickTimersRef.current.set(sym, timer);
                }
              }
            }
          }
          return res;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          trace.onChange('sub_res', `err:${symbols.join(',')}`, 'error', `Subscription rejected: ${symbols.join(', ')} | ${msg}`);
          throw err;
        }
      },
      writeClosedCandle: async ({ symbol, timeframe, candle }) => {
        if (!api?.upsertLiveClosedCandle) return { ok: true };
        return api.upsertLiveClosedCandle({ symbol, timeframe, candle });
      },
      loadDataset: async ({ symbol, timeframe }) => {
        const shouldBypassUiCache = isConnectedRef.current && Boolean(api?.refreshChartData);
        const cachedHandoff = shouldBypassUiCache
          ? null
          : callbacksRef.current.getExistingHandoff?.(symbol, timeframe);
        if (cachedHandoff && ((Array.isArray(cachedHandoff.candles) && cachedHandoff.candles.length > 0) || (cachedHandoff.bar_count ?? 0) > 0)) {
          const count = Array.isArray(cachedHandoff.candles)
            ? cachedHandoff.candles.length
            : (cachedHandoff.bar_count ?? 0);
          trace.once(
            `hist_found:${symbol}:${timeframe}`,
            'info',
            `Historical data found in database: ${symbol} | ${timeframe} | ${count} candles`
          );
          return { ok: true, success: true, status: 'ready', handoff: cachedHandoff };
        }
        if (!api?.loadTimeframeDataset) {
          trace.once(`hist_no_api:${symbol}:${timeframe}`, 'error', `Historical data load failed: ${symbol} | ${timeframe} | mt5DataAPI unavailable`);
          return { ok: false, success: false, status: 'error', error_message: 'mt5DataAPI unavailable.' };
        }
        const res = await deduplicatedDatasetLoad(symbol, timeframe, () =>
          api.loadTimeframeDataset({ symbol, timeframe })
        );
        const count = Array.isArray((res as { handoff?: { candles?: unknown[] } })?.handoff?.candles)
          ? (res as { handoff: { candles: unknown[] } }).handoff.candles.length
          : ((res as { handoff?: { bar_count?: number } })?.handoff?.bar_count ?? 0);
        if ((res as { ok?: boolean; success?: boolean })?.ok || (res as { success?: boolean })?.success) {
          if (count > 0) {
            trace.once(
              `hist_found:${symbol}:${timeframe}`,
              'info',
              `Historical data found in database: ${symbol} | ${timeframe} | ${count} candles`
            );
          } else {
            trace.once(
              `hist_empty:${symbol}:${timeframe}`,
              'warn',
              `Historical data not found: ${symbol} | ${timeframe}`
            );
          }
        } else {
          trace.once(
            `hist_err:${symbol}:${timeframe}`,
            'warn',
            `Historical data not found: ${symbol} | ${timeframe} | ${(res as { error_message?: string })?.error_message || 'Load failed'}`
          );
        }
        return res;
      },
      importTimeframe: async ({ symbol, timeframe }) => {
        if (!api?.switchTimeframeImport) {
          trace.once(`imp_no_api:${symbol}:${timeframe}`, 'error', `Database update failed: ${symbol} | ${timeframe} | mt5DataAPI unavailable`);
          return { ok: false, success: false, cancelled: false, error_message: 'mt5DataAPI unavailable.' };
        }
        trace.once(`imp_start:${symbol}:${timeframe}`, 'info', `Historical data update started: ${symbol} | ${timeframe}`);
        const res = await serializedTimeframeImport(symbol, timeframe, () =>
          api.switchTimeframeImport({ symbol, timeframe })
        );
        if ((res as { ok?: boolean; success?: boolean })?.ok || (res as { success?: boolean })?.success) {
          trace.once(`imp_ok:${symbol}:${timeframe}`, 'info', `Historical data updated successfully: ${symbol} | ${timeframe}`);
        } else if (!(res as { cancelled?: boolean })?.cancelled) {
          trace.once(
            `imp_err:${symbol}:${timeframe}`,
            'error',
            `Database update failed: ${symbol} | ${timeframe} | ${(res as { error_message?: string })?.error_message || 'Update failed'}`
          );
        }
        return res;
      },
      refreshPair:
        typeof api?.refreshChartData === 'function'
          ? async ({ symbol, timeframe, overlapBars }) => {
              const activeAccountId = accountIdRef.current?.trim() ?? '';
              if (!activeAccountId) {
                return {
                  ok: false,
                  cancelled: false,
                  error_message: 'MT5 active accountId is unavailable for historical verification.',
                };
              }
              const customInfo = resolveCustomTimeframeInfo(timeframe);
              const refreshTf =
                customInfo.isCustom && customInfo.sourceTimeframe
                  ? customInfo.sourceTimeframe
                  : timeframe;
              const refreshId = `ref_u_${Date.now()}_${++refreshSeqRef.current}_${Math.random().toString(36).slice(2, 7)}`;
              trace.once(
                `ref_start:${symbol}:${timeframe}`,
                'info',
                `MT5 historical verification/refresh started: ${symbol} | ${timeframe}${customInfo.isCustom ? ` (via ${refreshTf})` : ''}`
              );
              const res = await api.refreshChartData({
                refreshId,
                accountId: activeAccountId,
                terminalId: terminalIdRef.current ?? undefined,
                exePath: exePathRef.current ?? undefined,
                symbol,
                timeframe: refreshTf,
                overlapBars,
              });
              if (res.ok) {
                if (customInfo.isCustom && typeof api.loadTimeframeDataset === 'function') {
                  const reloaded = await api.loadTimeframeDataset({ symbol, timeframe });
                  if (reloaded?.ok && reloaded.status === 'ready' && reloaded.handoff) {
                    const lastMs =
                      reloaded.handoff.candles?.[reloaded.handoff.candles.length - 1]?.open_time_ms ??
                      res.result.range_end_ms;
                    return {
                      ok: true,
                      status: res.result.status,
                      handoff: reloaded.handoff,
                      lastHistoricalClosedMs: lastMs,
                    };
                  }
                }
                trace.once(
                  `ref_ok:${symbol}:${timeframe}:${res.result.status}`,
                  'info',
                  `MT5 historical verification succeeded (${res.result.status}): ${symbol} | ${timeframe}`
                );
                return {
                  ok: true,
                  status: res.result.status,
                  handoff: res.result.handoff,
                  lastHistoricalClosedMs: res.result.range_end_ms,
                };
              }
              if (!res.cancelled) {
                trace.once(
                  `ref_err:${symbol}:${timeframe}`,
                  'error',
                  `MT5 historical verification failed: ${symbol} | ${timeframe} | ${res.error_message || 'Refresh failed'}`
                );
                if (
                  res.error_code === 'MT5_ACCOUNT_MISMATCH' ||
                  res.error_code === 'ACCOUNT_MISMATCH' ||
                  res.error_code === 'SERVER_MISMATCH' ||
                  res.error_code === 'LOGIN_MISMATCH'
                ) {
                  callbacksRef.current.onAccountMismatch?.({
                    errorCode: res.error_code,
                    errorMessage: res.error_message,
                  });
                }
              }
              return {
                ok: false,
                cancelled: res.cancelled,
                error_code: res.error_code,
                error_message: res.error_message,
              };
            }
          : undefined,
      isMt5Connected: () => isConnectedRef.current,
      syncHeadStreams: async ({ streams, exePath: targetExe, forceHead }) => {
        if (!api?.setLiveChartStreams) return { ok: true };
        // Translate custom timeframes to their coarsest native MT5 divisor for live bar streaming
        const seen = new Set<string>();
        const nativeStreams: Array<{ symbol: string; timeframe: string }> = [];
        for (const s of streams) {
          const ci = resolveCustomTimeframeInfo(s.timeframe);
          const streamTf = ci.isCustom && ci.sourceTimeframe ? ci.sourceTimeframe : s.timeframe;
          const k = `${s.symbol}::${streamTf}`;
          if (seen.has(k)) continue;
          seen.add(k);
          nativeStreams.push({ symbol: s.symbol, timeframe: streamTf });
        }
        return api.setLiveChartStreams({
          streams: nativeStreams,
          exePath: targetExe ?? exePathRef.current,
          forceHead,
        });
      },
      getExePath: () => exePathRef.current,
      onPairRecovered: (event) => {
        const lcNow = lifecycleRef.current;
        const scNow = switchRef.current;
        if (!lcNow || !scNow || !event.handoff) return;
        const canonicalTf = resolveStepTimeframeInfo(event.timeframe)?.canonicalId ?? event.timeframe;
        const key = `${event.symbol.trim()}::${canonicalTf}`;
        verifiedPairHandoffsRef.current.set(key, event.handoff);

        const charts = lcNow.identity.getAllCharts();
        for (const c of charts) {
          if (c.disposed) continue;
          const chartTf = resolveStepTimeframeInfo(c.timeframe)?.canonicalId ?? c.timeframe;
          if (c.symbol !== event.symbol || chartTf !== canonicalTf) continue;
          if (scNow.getSwitchState(c.chartId)?.stage !== 'ready') continue;
          chartVerifiedHandoffsRef.current.set(c.chartId, event.handoff);
          void Promise.resolve(
            callbacksRef.current.onApplyVerifiedChartDataset?.(c.chartId, event.handoff, {
              isRecovery: true,
            })
          ).then(() => {
            const latestChart = lcNow.identity.getChart(c.chartId);
            if (
              event.formingBar &&
              latestChart &&
              !latestChart.disposed &&
              latestChart.symbol === event.symbol &&
              (resolveStepTimeframeInfo(latestChart.timeframe)?.canonicalId ?? latestChart.timeframe) ===
                canonicalTf &&
              scNow.getSwitchState(c.chartId)?.stage === 'ready' &&
              (layoutReadinessRef.current?.isChartReady(c.chartId) ?? true)
            ) {
              callbacksRef.current.onApplyFormingBar(
                c.chartId,
                event.formingBar,
                latestChart.visualSlotIndex
              );
            }
          });
        }
      },
    });

    const initialCharts = slots
      .filter((s) => typeof s.symbol === 'string' && s.symbol.trim().length > 0)
      .map((s, idx) => ({
        symbol: s.symbol as string,
        timeframe: resolveStepTimeframeInfo(s.timeframe)?.canonicalId ?? s.timeframe,
        chartStyle: s.chartStyle,
        preferredChartId: mode === 'vela_native' ? `c${idx + 1}` : undefined,
        isActive: idx === activeSlotIndex,
      }));

    const lifecycle = new WorkspaceLifecycleController({
      mode,
      initialLayout: layoutType,
      initialCharts: initialCharts.length > 0 ? initialCharts : undefined,
    });

    const switchCoord = new ChartSwitchCoordinator({
      lifecycle,
      marketData: mdm,
      renderAdapter: {
        loadChartDataset: async ({ chartId, symbol, timeframe, handoff, signal }) => {
          if (signal.aborted) return;
          const canonicalTf = resolveStepTimeframeInfo(timeframe)?.canonicalId ?? timeframe;
          const key = `${symbol.trim()}::${canonicalTf}`;
          verifiedPairHandoffsRef.current.set(key, handoff);
          chartVerifiedHandoffsRef.current.set(chartId, handoff);
          await callbacksRef.current.onApplyVerifiedChartDataset?.(chartId, handoff, {
            isRecovery: false,
          });
          resolveHandoffWaiters(symbol, canonicalTf, handoff);
        },
        onFormingBar: (chartId, bar, source) => {
          const chartRec = lifecycle.identity.getChart(chartId);
          if (!chartRec || chartRec.disposed) {
            return;
          }
          if (switchCoord.getSwitchState(chartId)?.stage !== 'ready') {
            return;
          }
          if (layoutReadinessRef.current && !layoutReadinessRef.current.isChartReady(chartId)) {
            return;
          }
          const committedSym = chartRec.symbol;
          const committedTf = chartRec.timeframe;
          if (source?.symbol && source.symbol !== committedSym) {
            console.error(
              `[SYMBOL-SWITCH-GUARD] Blocked forming bar with mismatched source symbol | chartId=${chartId} | expected=${committedSym} | received=${source.symbol} | timeframe=${source.timeframe}`
            );
            return;
          }
          const uiSlotSym = slotsRef.current[chartRec.visualSlotIndex]?.symbol?.trim();
          if (uiSlotSym && uiSlotSym !== committedSym) {
            console.error(
              `[SYMBOL-SWITCH-GUARD] Blocked forming bar while UI slot symbol differs from committed symbol | chartId=${chartId} | slot=${chartRec.visualSlotIndex} | expected=${uiSlotSym} | received=${committedSym} | timeframe=${committedTf}`
            );
            return;
          }
          trace.once(`chart_live:${chartId}:${committedSym}:${committedTf}`, 'info', `Chart live: ${committedSym} | ${committedTf}`, {
            chartId,
            slotIndex: chartRec.visualSlotIndex,
          });
          callbacksRef.current.onApplyFormingBar(chartId, bar, chartRec.visualSlotIndex);
        },
        onStatusChange: (status) => {
          setStreamStatus(status);
        },
      },
    });

    trace.once('workspace_init', 'info', `Workspace initialized: ${mode}`, {
      layoutType,
      chartCount: lifecycle.getSnapshot().charts.length,
    });
    trace.onChange(
      'layout_selected',
      `${layoutType}:${lifecycle.getSnapshot().charts.length}`,
      'info',
      `Layout selected: ${lifecycle.getSnapshot().charts.length} charts`,
      { layoutType }
    );

    const layoutReadiness = new LayoutReadinessCoordinator({
      onSnapshotChange: () => {
        refreshReadinessSnapshot();
      },
    });
    layoutReadinessRef.current = layoutReadiness;
    marketDataRef.current = mdm;
    lifecycleRef.current = lifecycle;
    switchRef.current = switchCoord;
    const initSnap = lifecycle.getSnapshot();
    const bootstrapTid = lifecycle.getCurrentTransitionId();
    layoutReadiness.beginTransition({
      transitionId: bootstrapTid,
      layoutType,
      expectedChartIds: initSnap.charts.map((c) => c.chartId),
      preservedChartIds: [],
      createdChartIds: initSnap.charts.map((c) => c.chartId),
      removedChartIds: [],
    });
    refreshReadinessSnapshot();

    // Subscribe to Electron live events exclusively for the new runtime
    const unsubTicks =
      typeof api?.onLiveTickBatch === 'function'
        ? api.onLiveTickBatch((payload) => {
            if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) return;
            for (const item of payload.items) {
              const sym = item?.symbol?.trim();
              if (!sym) continue;
              if (!firstTickSymbolsRef.current.has(sym)) {
                firstTickSymbolsRef.current.add(sym);
                const pendingTimer = pendingFirstTickTimersRef.current.get(sym);
                if (pendingTimer) {
                  clearTimeout(pendingTimer);
                  pendingFirstTickTimersRef.current.delete(sym);
                }
                trace.once(`first_tick:${sym}`, 'info', `First live data received: ${sym}`);
              }
              if (mdm.symbolStreams.getChartConsumerCount(sym) === 0 && !isWatchlistVisibleRef.current) {
                trace.once(
                  `no_consumer:${sym}`,
                  'warn',
                  `Live data received but no chart consumer attached: ${sym}`
                );
              }
            }
            mdm.aggregators.ingestTicks(
              payload.items.map((item) => ({
                symbol: item.symbol,
                bid: item.bid,
                ask: item.ask,
                spread: item.spread,
                digits: item.digits,
                time_msc: item.time_msc,
              }))
            );
            if (isWatchlistVisibleRef.current) {
              const tickMap = new Map<string, LiveTickQuote>();
              for (const item of payload.items) {
                if (item?.symbol) tickMap.set(item.symbol, item);
              }
              if (tickMap.size > 0) {
                callbacksRef.current.onApplyWatchlistTicks((prev) =>
                  mergeLiveTicksIntoWatchlist(prev, tickMap)
                );
              }
            }
          })
        : () => {};

    const unsubHead =
      typeof api?.onLiveChartHead === 'function'
        ? api.onLiveChartHead((payload) => {
            const sym = payload?.symbol?.trim();
            if (sym) {
              firstTickSymbolsRef.current.add(sym);
              const pendingTimer = pendingFirstTickTimersRef.current.get(sym);
              if (pendingTimer) {
                clearTimeout(pendingTimer);
                pendingFirstTickTimersRef.current.delete(sym);
              }
            }
            if (isReplayModeRef.current) return;
            mdm.aggregators.ingestServerHead(payload);
          })
        : () => {};

    const unsubBar =
      typeof api?.onLiveChartBar === 'function'
        ? api.onLiveChartBar((payload) => {
            const sym = payload?.symbol?.trim();
            if (sym) {
              firstTickSymbolsRef.current.add(sym);
              const pendingTimer = pendingFirstTickTimersRef.current.get(sym);
              if (pendingTimer) {
                clearTimeout(pendingTimer);
                pendingFirstTickTimersRef.current.delete(sym);
              }
            }
            if (isReplayModeRef.current) return;
            mdm.aggregators.ingestServerBar(payload);
          })
        : () => {};

    const unsubStatus =
      typeof api?.onLiveStreamStatus === 'function'
        ? api.onLiveStreamStatus((payload) => {
            if (payload?.status) {
              setStreamStatus(payload.status);
              trace.onChange(
                'ipc_stream_status',
                `${payload.status}:${payload.error ?? ''}`,
                payload.status === 'disconnected' ? 'warn' : 'info',
                `MT5 live stream status: ${payload.status}${payload.error ? ` | ${payload.error}` : ''}`
              );
              if (payload.status === 'connected') {
                clearExhaustedHistory();
                void mdm.symbolStreams.reconcile();
                if (brokerTimezone) {
                  void mdm.aggregators.reconcileElapsedBoundaries(Date.now());
                }
              }
            }
          })
        : () => {};

    const unsubSymbolError =
      typeof api?.onLiveSymbolError === 'function'
        ? api.onLiveSymbolError((payload) => {
            if (payload?.symbol) {
              trace.onChange(
                `sym_err:${payload.symbol}`,
                payload.error_message || payload.error_code || 'error',
                'warn',
                `MT5 symbol stream error: ${payload.symbol} | ${payload.error_message || payload.error_code || 'Unavailable'}`
              );
            }
          })
        : () => {};

    // Bootstrap initial charts through ChartSwitchCoordinator so readiness & shared streams attach
    const snap = lifecycle.getSnapshot();
    void initializeChartsWithCoordinator({
      charts: snap.charts,
      switchCoord,
      brokerTimezone,
      observer: {
        onStart: (c, canonicalTf) => {
          trace.once(`chart_loading:${c.chartId}:${c.symbol}:${canonicalTf}`, 'info', `Chart loading: ${c.symbol} | ${canonicalTf}`, {
            chartId: c.chartId,
            slotIndex: c.visualSlotIndex,
          });
        },
        onResult: (c, canonicalTf, res) => {
          if (res.ok) {
            layoutReadiness.markHistoricalReady(c.chartId, bootstrapTid);
            trace.once(
              `chart_loaded:${c.chartId}:${c.symbol}:${canonicalTf}`,
              'info',
              `Chart loaded successfully: ${c.symbol} | ${canonicalTf}`,
              { chartId: c.chartId, slotIndex: c.visualSlotIndex }
            );
          } else {
            resolveHandoffWaiters(c.symbol, canonicalTf, null);
            if (!res.cancelled) {
              layoutReadiness.markChartFailed(
                c.chartId,
                res.error || 'Unknown error',
                bootstrapTid
              );
              trace.once(
                `chart_failed:${c.chartId}:${c.symbol}:${canonicalTf}`,
                'error',
                `Chart loading failed: ${c.symbol} | ${canonicalTf} | ${res.error || 'Unknown error'}`,
                { chartId: c.chartId, slotIndex: c.visualSlotIndex }
              );
            }
          }
          refreshReadinessSnapshot();
        },
      },
    });

    return () => {
      for (const t of pendingFirstTickTimersRef.current.values()) clearTimeout(t);
      pendingFirstTickTimersRef.current.clear();
      unsubTicks();
      unsubHead();
      unsubBar();
      unsubStatus();
      unsubSymbolError();
      layoutReadiness.dispose();
      mdm.dispose();
      switchCoord.dispose();
      lifecycle.dispose();
      layoutReadinessRef.current = null;
      switchRef.current = null;
      lifecycleRef.current = null;
      marketDataRef.current = null;
      lastDispatchedMarketByChartRef.current.clear();
      verifiedPairHandoffsRef.current.clear();
      chartVerifiedHandoffsRef.current.clear();
      for (const waiters of pendingHandoffWaitersRef.current.values()) {
        for (const resolve of waiters) {
          resolve(null);
        }
      }
      pendingHandoffWaitersRef.current.clear();
      trace.once('runtime_disposed', 'info', 'Unified runtime disposed');
      trace.clear();
    };
  }, [enabled, mode]);

  const watchlistSymbolKey = watchlistSymbols
    .map((w) => w.symbol.trim())
    .filter(Boolean)
    .join(',');
  const watchlistSymbolsRef = useRef(watchlistSymbols);
  watchlistSymbolsRef.current = watchlistSymbols;

  // Keep SymbolStreamManager & chart heads synced with connection, view, replay, and exePath
  useEffect(() => {
    if (!enabled || !marketDataRef.current) return;
    const mdm = marketDataRef.current;
    const wasConnected = prevIsConnectedRef.current;
    prevIsConnectedRef.current = isConnected;
    const exeChanged = prevExePathRef.current !== exePath;
    prevExePathRef.current = exePath;
    if ((!wasConnected || exeChanged) && isConnected) {
      mdm.historical.invalidateAll();
    }
    traceRef.current.onChange(
      'mt5_connection',
      `${isConnected}:${exePath ?? ''}`,
      isConnected ? 'info' : 'warn',
      isConnected ? 'MT5 connection established' : 'MT5 disconnected',
      { exePath: exePath ?? null, isActiveView, isReplayMode }
    );
    mdm.symbolStreams.setConnectionContext({
      isConnected,
      isActiveView: isActiveView && !isReplayMode,
      exePath,
    });
    mdm.symbolStreams.setWatchlistSymbols(
      isWatchlistVisible,
      watchlistSymbolsRef.current.map((w) => w.symbol)
    );
    void mdm.symbolStreams.reconcile();
    if (isReplayMode) {
      // Stop MT5 live chart-head/bar streams during Bar Replay so live candles never print over cut history
      const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
      void api?.setLiveChartStreams?.({ streams: [], exePath });
    } else if (isConnected && exePath && isActiveView && mdm.aggregators.getActivePairs().length > 0) {
      if (!wasConnected || exeChanged) {
        // Reconnect after offline load: backfill any missing historical bars before live candles print
        for (const pair of mdm.aggregators.getActivePairs()) {
          void mdm.retryRecovery(pair, 'reconnect');
        }
      }
      mdm.aggregators.syncHeadStreams(!wasConnected || exeChanged);
    }
  }, [enabled, isConnected, isActiveView, isReplayMode, accountId, exePath]);

  // Sync watchlist symbol subscriptions only when visibility or symbol list changes (never on quote ticks)
  useEffect(() => {
    if (!enabled || !marketDataRef.current) return;
    const mdm = marketDataRef.current;
    mdm.symbolStreams.setWatchlistSymbols(
      isWatchlistVisible,
      watchlistSymbolsRef.current.map((w) => w.symbol)
    );
    void mdm.symbolStreams.reconcile();
  }, [enabled, isWatchlistVisible, watchlistSymbolKey]);

  const replayFormingBarIfReady = useCallback((chartId: string) => {
    const lc = lifecycleRef.current;
    const sc = switchRef.current;
    const mdm = marketDataRef.current;
    if (!lc || !sc || !mdm) {
      return;
    }
    const chartRec = lc.identity.getChart(chartId);
    if (!chartRec || chartRec.disposed) {
      return;
    }
    const switchStage = sc.getSwitchState(chartId)?.stage ?? 'none';
    if (switchStage !== 'ready') {
      return;
    }
    const isChartReady = layoutReadinessRef.current ? layoutReadinessRef.current.isChartReady(chartId) : true;
    if (!isChartReady) {
      return;
    }
    const canonicalTf = resolveStepTimeframeInfo(chartRec.timeframe)?.canonicalId ?? chartRec.timeframe;
    const forming = mdm.aggregators.getFormingBar({ symbol: chartRec.symbol, timeframe: canonicalTf });
    if (!forming) {
      return;
    }
    const uiSlotSym = slotsRef.current[chartRec.visualSlotIndex]?.symbol?.trim();
    if (uiSlotSym && uiSlotSym !== chartRec.symbol) {
      return;
    }
    callbacksRef.current.onApplyFormingBar(chartId, forming, chartRec.visualSlotIndex);
  }, []);

  // Synchronize UI slot symbol/timeframe & activeSlotIndex changes with ChartSwitchCoordinator
  useEffect(() => {
    const lc = lifecycleRef.current;
    const sc = switchRef.current;
    if (!enabled || !lc || !sc) return;
    void syncSlotMarketsWithRuntime({
      slots,
      activeSlotIndex,
      lifecycle: lc,
      switchCoord: sc,
      brokerTimezone,
      lastDispatchedMarketByChart: lastDispatchedMarketByChartRef.current,
      onSwitchResult: (c, targetSymbol, targetTf, res) => {
        if (res.ok) {
          replayFormingBarIfReady(c.chartId);
        } else {
          resolveHandoffWaiters(targetSymbol, targetTf, null);
        }
        refreshReadinessSnapshot();
      },
    });
  }, [enabled, slots, activeSlotIndex, brokerTimezone, refreshReadinessSnapshot, resolveHandoffWaiters, replayFormingBarIfReady]);

  // Quiet-market rollover reconciliation timer when connected & brokerTimezone is known
  useEffect(() => {
    if (!enabled || !isConnected || !isActiveView || isReplayMode || !brokerTimezone) return;
    const reconcileNow = () => {
      void marketDataRef.current?.aggregators.reconcileElapsedBoundaries(Date.now());
    };
    const timer = setInterval(reconcileNow, 1000);
    let lastBackgroundedAt = 0;
    const onBackground = () => {
      if (lastBackgroundedAt === 0) {
        lastBackgroundedAt = Date.now();
      }
    };
    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        onBackground();
        return;
      }
      const mdm = marketDataRef.current;
      if (!mdm) return;
      mdm.aggregators.flushPendingBars();
      void mdm.symbolStreams.reconcile();
      const stalePairs = mdm.aggregators.getStalePairs();
      for (const pair of stalePairs) {
        void mdm.retryRecovery(pair, 'manual');
      }
      const wasAwayMs = lastBackgroundedAt > 0 ? Date.now() - lastBackgroundedAt : 0;
      lastBackgroundedAt = 0;
      if (wasAwayMs >= 5000 && mdm.aggregators.getActivePairs().length > 0) {
        mdm.aggregators.syncHeadStreams(true);
      }
      reconcileNow();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', onBackground);
      window.addEventListener('focus', onVisibilityOrFocus);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onBackground);
        window.removeEventListener('focus', onVisibilityOrFocus);
      }
    };
  }, [enabled, isConnected, isActiveView, isReplayMode, brokerTimezone]);

  const selectLayout = useCallback(
    async (nextLayout: LayoutType): Promise<LayoutTransitionResult | null> => {
      const lc = lifecycleRef.current;
      if (!enabled || !lc) {
        return null;
      }
      const res = await lc.selectLayout(nextLayout, { syncSymbol });
      if (res.ok) {
        const snap = lc.getSnapshot();
        traceRef.current.onChange(
          'layout_selected',
          `${nextLayout}:${snap.charts.length}`,
          'info',
          `Layout selected: ${snap.charts.length} charts`,
          { layoutType: nextLayout }
        );
        const activeChart = lc.identity.getActiveChart();
        layoutReadinessRef.current?.beginTransition({
          transitionId: res.transitionId,
          layoutType: nextLayout,
          expectedChartIds: snap.charts.map((c) => c.chartId),
          preservedChartIds: res.preservedChartIds,
          createdChartIds: res.createdChartIds,
          removedChartIds: res.removedChartIds,
        });
        callbacksRef.current.onSyncLayoutState?.(nextLayout, activeChart?.visualSlotIndex ?? 0);
        const sc = switchRef.current;
        if (sc) {
          void syncLayoutTransitionWithCoordinator({
            transitionResult: res,
            lifecycle: lc,
            switchCoord: sc,
            brokerTimezone,
            observer: {
              onStart: (c, canonicalTf) => {
                layoutReadinessRef.current?.markChartInitializing(c.chartId, res.transitionId);
                traceRef.current.once(
                  `chart_loading:${c.chartId}:${c.symbol}:${canonicalTf}`,
                  'info',
                  `Chart loading: ${c.symbol} | ${canonicalTf}`,
                  { chartId: c.chartId, slotIndex: c.visualSlotIndex }
                );
              },
              onResult: (c, canonicalTf, switchRes) => {
                if (switchRes.ok) {
                  layoutReadinessRef.current?.markHistoricalReady(c.chartId, res.transitionId);
                  traceRef.current.once(
                    `chart_loaded:${c.chartId}:${c.symbol}:${canonicalTf}`,
                    'info',
                    `Chart loaded successfully: ${c.symbol} | ${canonicalTf}`,
                    { chartId: c.chartId, slotIndex: c.visualSlotIndex }
                  );
                } else if (!switchRes.cancelled) {
                  layoutReadinessRef.current?.markChartFailed(
                    c.chartId,
                    switchRes.error || 'Unknown error',
                    res.transitionId
                  );
                  traceRef.current.once(
                    `chart_failed:${c.chartId}:${c.symbol}:${canonicalTf}`,
                    'error',
                    `Chart loading failed: ${c.symbol} | ${canonicalTf} | ${switchRes.error || 'Unknown error'}`,
                    { chartId: c.chartId, slotIndex: c.visualSlotIndex }
                  );
                }
                refreshReadinessSnapshot();
              },
            },
          });
        }
      } else {
        traceRef.current.onChange(
          'layout_failed',
          `${nextLayout}:${res.error ?? ''}`,
          'error',
          `Layout loading failed: ${nextLayout} | ${res.error || 'Unknown error'}`
        );
      }
      refreshReadinessSnapshot();
      return res;
    },
    [enabled, syncSymbol, refreshReadinessSnapshot]
  );

  const switchChart = useCallback(
    async (chartId: string, symbol: string, timeframe: string) => {
      const sc = switchRef.current;
      if (!enabled || !sc) return null;
      const tfInfo = resolveStepTimeframeInfo(timeframe);
      const canonicalTf = tfInfo?.canonicalId ?? timeframe;
      traceRef.current.onChange(
        `chart_switch:${chartId}`,
        `${symbol}:${canonicalTf}`,
        'info',
        `Chart loading: ${symbol} | ${canonicalTf}`,
        { chartId }
      );
      const res = await sc.switchChart({
        chartId,
        symbol,
        timeframe: canonicalTf,
        durationMs: tfInfo?.durationMs ?? null,
        brokerTimezone,
      });
      if (res.ok) {
        traceRef.current.onChange(
          `chart_loaded:${chartId}`,
          `${symbol}:${canonicalTf}`,
          'info',
          `Chart loaded successfully: ${symbol} | ${canonicalTf}`,
          { chartId }
        );
      } else if (!res.cancelled) {
        traceRef.current.onChange(
          `chart_failed:${chartId}`,
          `${symbol}:${canonicalTf}:${res.error ?? ''}`,
          'error',
          `Chart failed to become live: ${symbol} | ${canonicalTf} | ${res.error || 'Switch failed'}`,
          { chartId }
        );
      }
      refreshReadinessSnapshot();
      return res;
    },
    [enabled, brokerTimezone, refreshReadinessSnapshot]
  );

  const retryFailedCharts = useCallback(async () => {
    const sc = switchRef.current;
    const lc = lifecycleRef.current;
    if (!enabled || !sc || !lc) return;
    const tid = lc.getCurrentTransitionId();
    for (const f of readiness.failedCharts) {
      layoutReadinessRef.current?.markChartInitializing(f.chartId, tid);
      const res = await sc.retryLastSwitch(f.chartId);
      if (res?.ok) {
        layoutReadinessRef.current?.markHistoricalReady(f.chartId, tid);
        replayFormingBarIfReady(f.chartId);
      } else if (res && !res.cancelled) {
        layoutReadinessRef.current?.markChartFailed(f.chartId, res.error || 'Retry failed.', tid);
      }
    }
    refreshReadinessSnapshot();
  }, [enabled, readiness.failedCharts, refreshReadinessSnapshot, replayFormingBarIfReady]);

  const notifyChartLifecycle = useCallback(
    (event: { slotIndex: number; cellId?: string; status: 'initializing' | 'ready' | 'error'; error?: string | null }) => {
      const lc = lifecycleRef.current;
      if (!enabled || !lc) return;
      const chart =
        (event.cellId ? lc.identity.getChart(event.cellId) : null) ??
        lc.identity.getChartBySlot(event.slotIndex);
      if (!chart) {
        return;
      }
      const tid = lc.getCurrentTransitionId();
      if (event.status === 'initializing') {
        lc.readiness.beginChart(chart.chartId, tid);
        layoutReadinessRef.current?.markChartInitializing(chart.chartId, tid);
      } else if (event.status === 'ready') {
        lc.markChartReady(chart.chartId, tid, null);
        layoutReadinessRef.current?.markChartMountedAndReady(chart.chartId, tid);
        replayFormingBarIfReady(chart.chartId);
      } else if (event.status === 'error') {
        const errText = event.error || 'Failed to load chart dataset.';
        lc.markChartError(chart.chartId, tid, errText);
        layoutReadinessRef.current?.markChartFailed(chart.chartId, errText, tid);
      }
      refreshReadinessSnapshot();
    },
    [enabled, refreshReadinessSnapshot, replayFormingBarIfReady]
  );

  const notifyLayoutRendered = useCallback(
    (renderedLayout: LayoutType) => {
      if (!enabled) return;
      layoutReadinessRef.current?.markLayoutRendered(renderedLayout);
    },
    [enabled]
  );

  const awaitAuthoritativeHandoff = useCallback(
    async (
      chartId: string,
      symbol: string,
      timeframe: string
    ): Promise<Mt5ChartDatasetHandoff | null> => {
      if (!enabled) return null;
      const cleanSym = symbol.trim();
      const canonicalTf = resolveStepTimeframeInfo(timeframe)?.canonicalId ?? timeframe.trim();
      const key = `${cleanSym}::${canonicalTf}`;

      const switchState = switchRef.current?.getSwitchState(chartId);
      const isChartAtTarget =
        switchState &&
        switchState.symbol === cleanSym &&
        (resolveStepTimeframeInfo(switchState.timeframe)?.canonicalId ?? switchState.timeframe) ===
          canonicalTf &&
        (switchState.stage === 'loading_chart' ||
          switchState.stage === 'attaching' ||
          switchState.stage === 'ready');

      const chartCached = chartVerifiedHandoffsRef.current.get(chartId);
      if (
        isChartAtTarget &&
        chartCached &&
        chartCached.symbol === cleanSym &&
        (resolveStepTimeframeInfo(chartCached.timeframe)?.canonicalId ?? chartCached.timeframe) ===
          canonicalTf
      ) {
        return chartCached;
      }

      const pairCached = verifiedPairHandoffsRef.current.get(key);
      if (isChartAtTarget && pairCached) {
        return pairCached;
      }

      return new Promise<Mt5ChartDatasetHandoff | null>((resolve) => {
        const list = pendingHandoffWaitersRef.current.get(key) ?? [];
        list.push(resolve);
        pendingHandoffWaitersRef.current.set(key, list);
      });
    },
    [enabled]
  );

  return {
    streamStatus,
    readiness,
    selectLayout,
    switchChart,
    retryFailedCharts,
    notifyChartLifecycle,
    notifyLayoutRendered,
    awaitAuthoritativeHandoff,
    getLayoutReadinessSnapshot: () => layoutReadinessRef.current?.getSnapshot() ?? null,
    getLifecycleSnapshot: () => lifecycleRef.current?.getSnapshot() ?? null,
  };
}
