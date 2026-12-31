import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Database, RefreshCw, Scissors } from 'lucide-react';
import type { Mt5ChartDatasetHandoff } from '@v2/types/electron';
import { validateChartDatasetHandoff } from '../import/importWizardLogic.ts';
import type { AutoRefreshOverlayState } from '../state/refreshWorkflow.ts';
import type { ChartSettingsState, ChartSlotState } from '../types/workspace';
import {
  extractVelaVisualOptions,
  validateAndPrepareVelaDataset,
  type AuthoritativeDatasetLoader,
  type VelaPreparedDataset,
} from '../vela/velaDatasetAdapter.ts';
import {
  mountVelaChart,
  getNativeRenderer,
  performResetView,
  stepReplayViewport,
  type ReplayTypewriterState,
  type VelaChartHandle,
  type VelaControllerDeps,
} from '../vela/velaChartController.ts';
import { ResetViewOverlay } from './ResetViewOverlay';
import { resolveEffectiveBrokerTimezone } from '../vela/velaCanvasSettings.ts';
import { formatTimestampInTimezone } from '../state/timezones.ts';
import { attachDrawingPersistence, type DrawingPersistenceChartLike } from '../state/drawingPersistenceBridge.ts';
import { timeframeToMs } from '@luxalgo/vela';
import {
  computeReplayTimeframeCut,
  mergeReplaySourceSnapshot,
  resolveCompletedBarCursor,
  type PartialReplayBucketState,
  type ReplaySourceSnapshot,
} from '../state/replayTimeframeBridge.ts';
import { colorWithAlpha, getThemeChartBackground } from '@v2/theme/tokens';

export interface ChartMountLifecycleEvent {
  slotIndex: number;
  cellId?: string;
  datasetKey: string;
  importId: string;
  status: 'initializing' | 'ready' | 'error';
  error: string | null;
}

export interface VelaChartCanvasProps {
  slot: ChartSlotState;
  slotIndex: number;
  isActive: boolean;
  isActiveSlot?: boolean;
  activeToolLabel: string | null;
  chartSettings: ChartSettingsState;
  datasetHandoff?: Mt5ChartDatasetHandoff | null;
  datasetLoader?: AuthoritativeDatasetLoader | null;
  restorationStatus?: 'restoring' | 'restored' | 'empty' | 'error';
  restorationError?: { code: string; message: string; recoverable: boolean } | null;
  retryNonce?: number;
  autoRefreshState?: AutoRefreshOverlayState | null;
  controllerDeps?: VelaControllerDeps;
  isReplayMode?: boolean;
  isReplayPlaying?: boolean;
  replaySpeed?: number;
  isSelectingCutPoint?: boolean;
  replayTimestamp?: number | null;
  replayAutoShift?: boolean;
  onAutoShiftChange?: (enabled: boolean) => void;
  onCutPointSelected?: (timestamp: number) => void;
  onCutPointCancel?: () => void;
  onReplayCursorChange?: (cursorTime: number) => void;
  onReplayStateChange?: (state: { active: boolean; playing: boolean; cursorTime: number | null }) => void;
  resetViewOffsetRatio?: number;
  onSaveResetViewOffsetRatio?: (ratio: number) => void;
  onResetAllChartsView?: (ratio?: number, instant?: boolean) => void;
  onToast?: (toast: { msg: string; type: 'success' | 'info' | 'error' }) => void;
  onSelectSlot: (index: number) => void;
  onNavigateHome: () => void;
  onOpenBridgeWizard: () => void;
  hideEmptyPrompt?: boolean;
  onOpenDataManagement?: () => void;
  onRetryRestoration?: () => void;
  onRetryChartInit?: () => void;
  onChartLifecycleChange?: (event: ChartMountLifecycleEvent) => void;
  onChartHandleChange?: (slotIndex: number, handle: VelaChartHandle | null) => void;
  brokerName?: string;
  isLiveStreamConnected?: boolean;
}

interface MountState {
  identity: string | null;
  status: 'idle' | 'initializing' | 'ready' | 'error';
  error: string | null;
}

export const VelaChartCanvas: React.FC<VelaChartCanvasProps> = ({
  slot,
  slotIndex,
  isActive,
  isActiveSlot,
  chartSettings,
  datasetHandoff = null,
  datasetLoader = null,
  restorationStatus = 'empty',
  restorationError = null,
  retryNonce = 0,
  autoRefreshState = null,
  controllerDeps,
  isReplayMode = false,
  isReplayPlaying = false,
  replaySpeed = 1,
  isSelectingCutPoint = false,
  replayTimestamp = null,
  replayAutoShift = true,
  onAutoShiftChange,
  onCutPointSelected,
  onCutPointCancel,
  onReplayCursorChange,
  onReplayStateChange,
  resetViewOffsetRatio = 0.75,
  onSaveResetViewOffsetRatio,
  onResetAllChartsView,
  onToast,
  onSelectSlot,
  onNavigateHome,
  onOpenBridgeWizard,
  hideEmptyPrompt = false,
  onOpenDataManagement,
  onRetryRestoration,
  onRetryChartInit,
  onChartLifecycleChange,
  onChartHandleChange,
  brokerName = '',
  isLiveStreamConnected = false,
}) => {
  const [isHoveringBottom10, setIsHoveringBottom10] = useState(false);
  const [isHoldingResetView, setIsHoldingResetView] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTriggeredRef = useRef(false);
  const [localRetryNonce, setLocalRetryNonce] = useState(0);
  const [loadedDataset, setLoadedDataset] = useState<{
    key: string;
    dataset: VelaPreparedDataset | null;
    error: string | null;
  }>({ key: '', dataset: null, error: null });
  const [mountState, setMountState] = useState<MountState>({
    identity: null,
    status: 'idle',
    error: null,
  });
  const [isUpdatingDataset, setIsUpdatingDataset] = useState(false);
  const [isTimeframeSwitching, setIsTimeframeSwitching] = useState(false);

  const chartHostRef = useRef<HTMLDivElement | null>(null);
  const activeHandleRef = useRef<VelaChartHandle | null>(null);
  const drawingPersistenceUnsubRef = useRef<(() => void) | null>(null);
  const lifecycleCallbackRef = useRef(onChartLifecycleChange);
  const handleCallbackRef = useRef(onChartHandleChange);
  handleCallbackRef.current = onChartHandleChange;
  const brokerNameRef = useRef(brokerName);
  brokerNameRef.current = brokerName;
  const isLiveStreamConnectedRef = useRef(isLiveStreamConnected);
  isLiveStreamConnectedRef.current = isLiveStreamConnected;

  useEffect(() => {
    activeHandleRef.current?.setStatuslineMeta(brokerName, isLiveStreamConnected);
  }, [brokerName, isLiveStreamConnected]);

  const containerRef = useRef<HTMLDivElement | null>(null);

  // Auto-disengage Auto Shift when the user intentionally pans the chart by >= 5px
  const panStartRef = useRef<{ x: number; y: number } | null>(null);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 0) {
      panStartRef.current = { x: e.clientX, y: e.clientY };
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!panStartRef.current || (e.buttons & 1) !== 1) return;
    if (replayAutoShift) {
      const dx = Math.abs(e.clientX - panStartRef.current.x);
      const dy = Math.abs(e.clientY - panStartRef.current.y);
      if (dx >= 5 || dy >= 5) {
        panStartRef.current = null;
        onAutoShiftChange?.(false);
      }
    }
  };

  const handlePointerUp = () => {
    panStartRef.current = null;
  };
  const [cutPointHover, setCutPointHover] = useState<{
    x: number;
    y: number;
    time: number | null;
  } | null>(null);
  const cutPointHoverRef = useRef(cutPointHover);
  useEffect(() => {
    cutPointHoverRef.current = cutPointHover;
  }, [cutPointHover]);

  const latestCutPointPropsRef = useRef({
    isSelectingCutPoint,
    onCutPointSelected,
    onCutPointCancel,
    chartSettings,
    slotIndex,
  });
  useEffect(() => {
    latestCutPointPropsRef.current = {
      isSelectingCutPoint,
      onCutPointSelected,
      onCutPointCancel,
      chartSettings,
      slotIndex,
    };
  });

  const updateCutPointHover = useCallback((clientX: number, clientY: number) => {
    const hostEl = chartHostRef.current;
    const container = containerRef.current;
    if (!hostEl || !container) return;

    const hostRect = hostEl.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const cellX = clientX - hostRect.left;
    const cellY = clientY - hostRect.top;

    if (cellX < 0 || cellX > hostRect.width || cellY < 0 || cellY > hostRect.height) {
      setCutPointHover(null);
      return;
    }

    const chartInstance = activeHandleRef.current?.getChart();
    const renderer = getNativeRenderer(chartInstance);
    const coords = renderer?.coords;

    let snappedX = clientX - containerRect.left;
    let candleTime: number | null = null;

    if (coords && coords.width > 0 && coords.barCount > 0) {
      const logical = Math.round(coords.xToLogical(cellX));
      const clampedLogical = Math.max(0, Math.min(coords.barCount - 1, logical));
      candleTime = coords.logicalToTime(clampedLogical);
      const snappedCellX = coords.logicalToX(clampedLogical);
      snappedX = (hostRect.left - containerRect.left) + snappedCellX;
    }

    setCutPointHover({
      x: snappedX,
      y: cellY,
      time: candleTime,
    });
  }, []);

  const handleCutPointClick = useCallback((e: MouseEvent) => {
    if (!latestCutPointPropsRef.current.isSelectingCutPoint) return;
    const container = containerRef.current;
    const hostEl = chartHostRef.current;
    if (!container) return;

    const target = e.target as Node | null;
    if (target && !container.contains(target)) return;

    e.preventDefault();
    e.stopPropagation();

    let targetTime = cutPointHoverRef.current?.time ?? null;
    if (typeof targetTime !== 'number' && hostEl) {
      const hostRect = hostEl.getBoundingClientRect();
      const cellX = e.clientX - hostRect.left;
      const chartInstance = activeHandleRef.current?.getChart();
      const renderer = getNativeRenderer(chartInstance);
      const coords = renderer?.coords;
      if (coords && coords.width > 0 && coords.barCount > 0) {
        const logical = Math.round(coords.xToLogical(cellX));
        const clampedLogical = Math.max(0, Math.min(coords.barCount - 1, logical));
        targetTime = coords.logicalToTime(clampedLogical);
      }
    }

    if (typeof targetTime === 'number') {
      console.log(`[VelaReplay:CustomUI] Cut-point selected at ${targetTime} (slot ${latestCutPointPropsRef.current.slotIndex})`);
      setCutPointHover(null);
      latestCutPointPropsRef.current.onCutPointSelected?.(targetTime);
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isSelectingCutPoint) {
      setCutPointHover(null);
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      updateCutPointHover(e.clientX, e.clientY);
    };
    const onPointerLeave = () => {
      setCutPointHover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCutPointHover(null);
        latestCutPointPropsRef.current.onCutPointCancel?.();
      }
    };

    container.addEventListener('pointermove', onPointerMove, true);
    container.addEventListener('pointerleave', onPointerLeave, true);
    container.addEventListener('click', handleCutPointClick, true);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      container.removeEventListener('pointermove', onPointerMove, true);
      container.removeEventListener('pointerleave', onPointerLeave, true);
      container.removeEventListener('click', handleCutPointClick, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isSelectingCutPoint, updateCutPointHover, handleCutPointClick]);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
      }
    };
  }, []);

  const handleResetPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    holdTriggeredRef.current = false;
    setIsHoldingResetView(true);

    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
    }
    holdTimerRef.current = setTimeout(() => {
      holdTriggeredRef.current = true;
      setIsHoldingResetView(false);
      holdTimerRef.current = null;

      const chart = activeHandleRef.current?.getChart() as any;
      const currentReplayTime = chart?.replay?.state?.active
        ? (chart.replay.state.cursorTime ?? replayTimestamp)
        : (isReplayMode ? replayTimestamp : null);

      const res = activeHandleRef.current?.calculateCurrentResetRatio(
        currentReplayTime
      );

      if (!res || res.status === 'no_data' || res.status === 'no_renderer') {
        return;
      }

      if (res.status === 'out_of_viewport') {
        console.warn(`[ResetView:LongPress] [Slot ${slotIndex}] Last candle is out of viewport, rejecting reset point operation`);
        onToast?.({
          msg: 'Cannot set Reset View point: last candle is out of viewport',
          type: 'error',
        });
        return;
      }

      if (res.status === 'ok' && typeof res.ratio === 'number') {
        onSaveResetViewOffsetRatio?.(res.ratio);
        onResetAllChartsView?.(res.ratio);
        onToast?.({
          msg: `Reset view point set to ${res.percent ?? Math.round(res.ratio * 100)}%`,
          type: 'success',
        });
      }
    }, 2000);
  }, [slotIndex, isReplayMode, replayTimestamp, onSaveResetViewOffsetRatio, onResetAllChartsView, onToast]);

  const handleResetPointerUp = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHoldingResetView(false);

    if (!holdTriggeredRef.current) {
      const chart = activeHandleRef.current?.getChart() as any;
      const currentReplayTime = chart?.replay?.state?.active
        ? (chart.replay.state.cursorTime ?? replayTimestamp)
        : (isReplayMode ? replayTimestamp : null);
      if (onResetAllChartsView) {
        onResetAllChartsView(resetViewOffsetRatio, false);
      } else {
        activeHandleRef.current?.resetView(resetViewOffsetRatio, currentReplayTime, false);
      }
    } else {
    }
    holdTriggeredRef.current = false;
  }, [slotIndex, resetViewOffsetRatio, isReplayMode, replayTimestamp, onResetAllChartsView]);

  const handleResetPointerLeave = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHoldingResetView(false);
    holdTriggeredRef.current = false;
  }, [slotIndex]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const distFromBottom = rect.bottom - e.clientY;
    const bottomThreshold = Math.max(rect.height * 0.12, 70);
    setIsHoveringBottom10(distFromBottom <= bottomThreshold);
  };

  const handleMouseLeave = () => {
    setIsHoveringBottom10(false);
  };

  const handleContainerClick = () => {
    onSelectSlot(slotIndex);
  };

  const matchesActiveSlot = Boolean(
    datasetHandoff &&
      validateChartDatasetHandoff(datasetHandoff) &&
      slot.symbol === datasetHandoff.symbol &&
      slot.timeframe === datasetHandoff.timeframe
  );

  const effectiveBrokerTz = resolveEffectiveBrokerTimezone(chartSettings);

  // Track the last successfully rendered dataset for this slot so we can preserve the
  // Vela chart instance and canvas intact across timeframe transitions for the same symbol.
  const lastRenderedDatasetRef = useRef<VelaPreparedDataset | null>(null);

  // Prepare synchronous handoff dataset once (cached via WeakMap in adapter).
  const directPrepared = useMemo<{
    dataset: VelaPreparedDataset | null;
    error: string | null;
  }>(() => {
    if (!matchesActiveSlot || !datasetHandoff) {
      return { dataset: null, error: null };
    }
    try {
      return { dataset: validateAndPrepareVelaDataset(datasetHandoff, effectiveBrokerTz), error: null };
    } catch (err) {
      return {
        dataset: null,
        error: err instanceof Error ? err.message : 'Failed to validate historical dataset for Vela.',
      };
    }
  }, [matchesActiveSlot, datasetHandoff, effectiveBrokerTz]);

  const slotKey = slot.symbol && slot.timeframe ? `${slot.symbol}::${slot.timeframe}` : '';
  const reqKey = slot.symbol && slot.timeframe
    ? `${slot.symbol}::${slot.timeframe}::${retryNonce}::${localRetryNonce}`
    : '';

  const isDatabaseLoading = Boolean(
    !directPrepared.dataset &&
      !directPrepared.error &&
      datasetLoader &&
      slot.symbol &&
      slot.timeframe &&
      loadedDataset.key !== reqKey
  );

  // Support loading pre-existing datasets through AuthoritativeDatasetLoader when no in-memory handoff is passed directly.
  useEffect(() => {
    if (directPrepared.dataset || directPrepared.error || !datasetLoader || !slot.symbol || !slot.timeframe) {
      return;
    }

    let cancelled = false;
    const currentReqKey = `${slot.symbol}::${slot.timeframe}::${retryNonce}::${localRetryNonce}`;

    void datasetLoader
      .loadDataset({ symbol: slot.symbol, timeframe: slot.timeframe })
      .then((dataset) => {
        if (!cancelled) {
          setLoadedDataset({ key: currentReqKey, dataset, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn(`[ChartDiag:CustomUI] Slot [${slotIndex}] Database load failed: ${slot.symbol} (${slot.timeframe})`, err);
          setLoadedDataset({
            key: currentReqKey,
            dataset: null,
            error: err instanceof Error ? err.message : 'Failed to load verified dataset from database.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    directPrepared.dataset,
    directPrepared.error,
    datasetLoader,
    slot.symbol,
    slot.timeframe,
    slotIndex,
    retryNonce,
    localRetryNonce,
  ]);

  const activeHandoffDataset = directPrepared.dataset
    ?? (loadedDataset.key.startsWith(`${slotKey}::`) ? loadedDataset.dataset : null);

  if (activeHandoffDataset) {
    lastRenderedDatasetRef.current = activeHandoffDataset;
  } else if (slot.symbol && lastRenderedDatasetRef.current && slot.symbol !== lastRenderedDatasetRef.current.symbol) {
    lastRenderedDatasetRef.current = null;
  }

  const preparationError =
    directPrepared.error ??
    (loadedDataset.key.startsWith(`${slotKey}::`) ? loadedDataset.error : null);

  const isSameSymbolPendingTimeframe = Boolean(
    !activeHandoffDataset &&
      !preparationError &&
      !directPrepared.error &&
      !loadedDataset.error &&
      slot.symbol &&
      lastRenderedDatasetRef.current &&
      lastRenderedDatasetRef.current.symbol === slot.symbol &&
      lastRenderedDatasetRef.current.canonicalTimeframe !== slot.timeframe
  );

  const resolvedDataset = activeHandoffDataset
    ?? (isSameSymbolPendingTimeframe ? lastRenderedDatasetRef.current : null);

  const visualOptions = useMemo(
    () =>
      extractVelaVisualOptions(
        chartSettings,
        slot.chartStyle,
        Boolean(resolvedDataset?.hasVolume)
      ),
    [chartSettings, slot.chartStyle, resolvedDataset?.hasVolume]
  );
  const latestVisualOptionsRef = useRef(visualOptions);

  useEffect(() => {
    lifecycleCallbackRef.current = onChartLifecycleChange;
  }, [onChartLifecycleChange]);

  useEffect(() => {
    latestVisualOptionsRef.current = visualOptions;
  }, [visualOptions]);

  const mountIdentity = resolvedDataset
    ? `${resolvedDataset.symbol}::${retryNonce}::${localRetryNonce}`
    : null;
  const dataRevision = resolvedDataset
    ? `${resolvedDataset.canonicalTimeframe}::${resolvedDataset.importId}::${resolvedDataset.barCount}::${resolvedDataset.rangeEndMs ?? ''}`
    : null;

  const latestResolvedDatasetRef = useRef(resolvedDataset);
  const mountedRevisionRef = useRef<string | null>(null);
  const prevCanonicalTfRef = useRef<string | null>(null);
  const activeSymbolRef = useRef<string | null>(null);
  const isSwitchingTimeframeRef = useRef(false);
  const prevTimeframePropRef = useRef(slot.timeframe);
  const pendingTimeframeAnchorRef = useRef<{
    distanceFromRightPx: number;
    barSpacing: number;
    rightOffset: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (slot.timeframe && slot.timeframe !== prevTimeframePropRef.current) {
      prevTimeframePropRef.current = slot.timeframe;
      setIsTimeframeSwitching(true);
      if (!pendingTimeframeAnchorRef.current) {
        const chart = activeHandleRef.current?.getChart() as any;
        const renderer = getNativeRenderer(chart);
        if (renderer) {
          (renderer as any)._fxIsTimeframeSwitch = true;
        }
        const coords = renderer?.coords;
        if (coords && coords.barCount > 0 && coords.width > 0) {
          const currentVp = coords.getViewport();
          const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : currentVp.barSpacing;
          const distanceFromRightPx = currentVp.rightOffset * pxPerBar;
          pendingTimeframeAnchorRef.current = {
            distanceFromRightPx,
            barSpacing: currentVp.barSpacing,
            rightOffset: currentVp.rightOffset,
          };
          isSwitchingTimeframeRef.current = true;
        }
      }
    }
  }, [slot.timeframe]);
  const replayUnsubsRef = useRef<Array<() => void>>([]);
  const replaySourceRef = useRef<ReplaySourceSnapshot | null>(null);
  const partialReplayStateRef = useRef<PartialReplayBucketState | null>(null);
  const canonicalReplayCursorRef = useRef<number | null>(null);

  const attachReplayHandleHelpers = useCallback((handle: VelaChartHandle): VelaChartHandle => {
    handle.getCanonicalReplayCursor = () => canonicalReplayCursorRef.current;
    handle.syncReplayCutPoint = (cursorTime: number, options?: { preserveSource?: boolean }) => {
      canonicalReplayCursorRef.current = cursorTime;
      partialReplayStateRef.current = null;
      const ds = handle.getDataset();
      const candidate: ReplaySourceSnapshot = {
        symbol: ds.symbol,
        timeframe: ds.canonicalTimeframe,
        tfMs: timeframeToMs(ds.velaTimeframe),
        bars: ds.bars,
      };
      replaySourceRef.current = options?.preserveSource
        ? mergeReplaySourceSnapshot(replaySourceRef.current, candidate)
        : candidate;
    };
    handle.resolveReplayStepBackwardCursor = (prevBarTime: number) => {
      const ds = latestResolvedDatasetRef.current ?? handle.getDataset();
      const curTfMs = timeframeToMs(ds.velaTimeframe);
      const srcTfMs = replaySourceRef.current?.tfMs ?? curTfMs;
      if (curTfMs > srcTfMs) {
        return resolveCompletedBarCursor(prevBarTime, ds.bars, curTfMs);
      }
      return prevBarTime;
    };
    return handle;
  }, []);

  useEffect(() => {
    if (!isReplayMode) {
      replaySourceRef.current = null;
      partialReplayStateRef.current = null;
      canonicalReplayCursorRef.current = null;
    }
  }, [isReplayMode]);

  const onReplayCursorChangeRef = useRef(onReplayCursorChange);
  onReplayCursorChangeRef.current = onReplayCursorChange;

  const onReplayStateChangeRef = useRef(onReplayStateChange);
  onReplayStateChangeRef.current = onReplayStateChange;

  const isActiveSlotRef = useRef(isActiveSlot ?? (isActive || slotIndex === 0));
  useEffect(() => {
    isActiveSlotRef.current = isActiveSlot ?? (isActive || slotIndex === 0);
  }, [isActiveSlot, isActive, slotIndex]);

  const replayAutoShiftRef = useRef(replayAutoShift);
  useEffect(() => {
    replayAutoShiftRef.current = replayAutoShift;
  }, [replayAutoShift]);

  const latestResetViewParamsRef = useRef({
    resetViewOffsetRatio,
    isReplayMode,
    isReplayPlaying,
    replaySpeed,
    replayTimestamp,
  });

  useEffect(() => {
    latestResetViewParamsRef.current = {
      resetViewOffsetRatio,
      isReplayMode,
      isReplayPlaying,
      replaySpeed,
      replayTimestamp,
    };
  });

  // Re-anchor active chart viewport when Auto Shift is toggled ON mid-replay
  useEffect(() => {
    const isDriving = isActiveSlot ?? (isActive || slotIndex === 0);
    if (replayAutoShift && isReplayMode && isDriving && activeHandleRef.current) {
      const chartInstance = activeHandleRef.current.getChart();
      const renderer = getNativeRenderer(chartInstance);
      const coords = renderer?.coords;
      if (renderer && coords && coords.barCount > 0 && coords.width > 0) {
        const currentVp = coords.getViewport();
        const latestLogical = coords.barCount - 1;
        const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
        const latestX = typeof coords.logicalToX === 'function'
          ? coords.logicalToX(latestLogical)
          : coords.width - (coords.barCount - 1 + currentVp.rightOffset - latestLogical) * pxPerBar;

        const isVisible = latestX >= 0 && latestX <= coords.width;
        if (!isVisible) {
          // If the latest replay candle is outside the visible chart area,
          // smoothly animate (instant: false) to the Reset View anchor.
          const containerWidth = chartHostRef.current?.clientWidth || 800;
          const curTs = latestResetViewParamsRef.current.replayTimestamp;
          performResetView(chartInstance, containerWidth, resetViewOffsetRatio ?? 0.75, curTs, slotIndex, false);
        }
      }
    }
  }, [replayAutoShift, isReplayMode, isActive, isActiveSlot, slotIndex, resetViewOffsetRatio]);

  const cleanReplayListeners = useCallback(() => {
    for (const unsub of replayUnsubsRef.current) {
      try {
        unsub();
      } catch {}
    }
    replayUnsubsRef.current = [];
  }, []);

  const typewriterStateRef = useRef<ReplayTypewriterState>({ animatingUntil: 0 });

  const wireReplayListeners = useCallback(
    (chart: any) => {
      cleanReplayListeners();
      if (!chart || typeof chart.on !== 'function') return;

      const onStep = (ev: any) => {
        if (isSwitchingTimeframeRef.current) return;
        const rawCursorTime = ev && typeof ev.cursorTime === 'number' ? ev.cursorTime : null;
        if (rawCursorTime !== null) {
          let effectiveCursor = rawCursorTime;
          if (ev && typeof ev.remaining === 'number') {
            // replay:step — full bar revealed (completes partial forming bar if one was active)
            partialReplayStateRef.current = null;
            const ds = latestResolvedDatasetRef.current ?? activeHandleRef.current?.getDataset();
            if (ds) {
              const curTfMs = timeframeToMs(ds.velaTimeframe);
              const srcTfMs = replaySourceRef.current?.tfMs ?? curTfMs;
              if (curTfMs > srcTfMs) {
                effectiveCursor = resolveCompletedBarCursor(rawCursorTime, ds.bars, curTfMs);
              }
            }
          }
          canonicalReplayCursorRef.current = effectiveCursor;
          onReplayCursorChangeRef.current?.(effectiveCursor);
        }

        // Auto Shift viewport positioning: Only the active driving chart adjusts viewport
        if (!isActiveSlotRef.current) return;

        const autoShiftEnabled = replayAutoShiftRef.current ?? true;
        const { resetViewOffsetRatio: curRatio } = latestResetViewParamsRef.current;
        stepReplayViewport(chart, autoShiftEnabled, curRatio ?? 0.75, typewriterStateRef.current);
      };

      const onPlay = () => {
        if (isSwitchingTimeframeRef.current) return;
        onReplayStateChangeRef.current?.({
          active: true,
          playing: true,
          cursorTime:
            partialReplayStateRef.current?.canonicalCursorTime ??
            canonicalReplayCursorRef.current ??
            chart?.replay?.state?.cursorTime ??
            null,
        });
      };

      const onPause = () => {
        if (isSwitchingTimeframeRef.current) return;
        onReplayStateChangeRef.current?.({
          active: true,
          playing: false,
          cursorTime:
            partialReplayStateRef.current?.canonicalCursorTime ??
            canonicalReplayCursorRef.current ??
            chart?.replay?.state?.cursorTime ??
            null,
        });
      };

      const onEnd = (ev: any) => {
        if (isSwitchingTimeframeRef.current) return;
        // reason 'market' is emitted when Vela's setMarket switches dataset; do NOT treat as user exiting replay
        if (ev?.reason === 'market') return;
        partialReplayStateRef.current = null;
        canonicalReplayCursorRef.current = null;
        replaySourceRef.current = null;
        onReplayStateChangeRef.current?.({
          active: false,
          playing: false,
          cursorTime: null,
        });
      };

      try {
        const offStep = chart.on('replay:step', onStep);
        const offTick = chart.on('replay:tick', onStep);
        const offPlay = chart.on('replay:play', onPlay);
        const offPause = chart.on('replay:pause', onPause);
        const offEnd = chart.on('replay:end', onEnd);
        replayUnsubsRef.current = [offStep, offTick, offPlay, offPause, offEnd];
      } catch (err) {
        console.warn(`[VelaChartCanvas] Error wiring replay listeners on slot ${slotIndex}:`, err);
      }
    },
    [cleanReplayListeners, slotIndex]
  );

  useEffect(() => {
    return () => {
      cleanReplayListeners();
    };
  }, [cleanReplayListeners]);

  useEffect(() => {
    latestResolvedDatasetRef.current = resolvedDataset;
  }, [resolvedDataset]);

  // Report dataset validation failures up to import screen / workspace immediately.
  useEffect(() => {
    if (!preparationError || !slotKey) return;
    lifecycleCallbackRef.current?.({
      slotIndex,
      datasetKey: slotKey,
      importId: datasetHandoff?.import_id || '',
      status: 'error',
      error: preparationError,
    });
  }, [preparationError, slotIndex, slotKey, datasetHandoff?.import_id]);

  // Mount & replace Vela chart instance only when symbol/timeframe/retry identity changes.
  useEffect(() => {
    const host = chartHostRef.current;
    const initialDataset = latestResolvedDatasetRef.current;

    if (!initialDataset || !mountIdentity || !host) {
      if (activeHandleRef.current) {
        drawingPersistenceUnsubRef.current?.();
        drawingPersistenceUnsubRef.current = null;
        activeHandleRef.current.destroy();
        activeHandleRef.current = null;
        handleCallbackRef.current?.(slotIndex, null);
      }
      mountedRevisionRef.current = null;
      prevCanonicalTfRef.current = null;
      activeSymbolRef.current = null;
      lastRenderedDatasetRef.current = null;
      setMountState({ identity: null, status: 'idle', error: null });
      return;
    }

    // Destroy any prior chart instance strictly before creating the replacement.
    if (activeHandleRef.current) {
      activeHandleRef.current.destroy();
      activeHandleRef.current = null;
    }

    const abortController = new AbortController();
    const { datasetKey, importId, symbol } = initialDataset;
    const initialRevision = `${initialDataset.canonicalTimeframe}::${initialDataset.importId}::${initialDataset.barCount}::${initialDataset.rangeEndMs ?? ''}`;
    mountedRevisionRef.current = null;
    activeSymbolRef.current = null;

    setMountState({ identity: mountIdentity, status: 'initializing', error: null });
    lifecycleCallbackRef.current?.({
      slotIndex,
      datasetKey,
      importId,
      status: 'initializing',
      error: null,
    });


    let mountTimer1: ReturnType<typeof setTimeout> | null = null;

    void mountVelaChart(
      host,
      initialDataset,
      latestVisualOptionsRef.current,
      abortController.signal,
      controllerDeps
    )
      .then((handle) => {
        if (abortController.signal.aborted) {
          handle.destroy();
          return;
        }
        attachReplayHandleHelpers(handle);
        activeHandleRef.current = handle;
        handle.setStatuslineMeta(brokerNameRef.current, isLiveStreamConnectedRef.current);
        mountedRevisionRef.current = initialRevision;
        prevCanonicalTfRef.current = initialDataset.canonicalTimeframe;
        activeSymbolRef.current = symbol;

        const chart = handle.getChart() as any;
        wireReplayListeners(chart);
        drawingPersistenceUnsubRef.current?.();
        drawingPersistenceUnsubRef.current = attachDrawingPersistence(
          chart as DrawingPersistenceChartLike,
          {
            getSymbol: () => activeSymbolRef.current || symbol || '',
            slotIndex,
          }
        );

        const {
          resetViewOffsetRatio: curRatio,
          isReplayMode: curReplay,
          replayTimestamp: curTs,
          isReplayPlaying: curPlaying,
          replaySpeed: curSpeed,
        } = latestResetViewParamsRef.current;

        const initReplayAndPosition = async () => {
          if (curReplay && typeof curTs === 'number') {
            try {
              if (chart?.replay?.start) {
                await chart.replay.start({ from: curTs });
                if (curPlaying && chart.replay.play) {
                  const intervalMs = Math.max(10, Math.round((curSpeed ?? 1) * 1000));
                  chart.replay.play(intervalMs);
                }
              }
            } catch (rErr) {
              console.warn(`[VelaChartCanvas] Error starting replay on initial mount:`, rErr);
            }
          }
          handle.resetView(curRatio, curReplay ? curTs : null, true);
        };
        void initReplayAndPosition();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (!abortController.signal.aborted) {
              handle.resetView(curRatio, curReplay ? curTs : null, true);
            }
          });
        }
        // Staggered timers to ensure layout stabilization after flexbox/grid expansion from Home
        mountTimer1 = setTimeout(() => {
          if (!abortController.signal.aborted) {
            handle.resetView(curRatio, curReplay ? curTs : null, true);
          }
        }, 80);
        handleCallbackRef.current?.(slotIndex, handle);
        setMountState({ identity: mountIdentity, status: 'ready', error: null });
        lifecycleCallbackRef.current?.({
          slotIndex,
          datasetKey,
          importId,
          status: 'ready',
          error: null,
        });
      })
      .catch((err) => {
        if (abortController.signal.aborted) {
          return;
        }
        const message =
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : 'Vela chart engine failed to initialize with the verified dataset.';
        setMountState({ identity: mountIdentity, status: 'error', error: message });
        lifecycleCallbackRef.current?.({
          slotIndex,
          datasetKey,
          importId,
          status: 'error',
          error: message,
        });
      });

    return () => {
      if (mountTimer1) clearTimeout(mountTimer1);
      abortController.abort();
      if (activeHandleRef.current) {
        drawingPersistenceUnsubRef.current?.();
        drawingPersistenceUnsubRef.current = null;
        activeHandleRef.current.destroy();
        activeHandleRef.current = null;
        handleCallbackRef.current?.(slotIndex, null);
      }
      mountedRevisionRef.current = null;
      prevCanonicalTfRef.current = null;
      activeSymbolRef.current = null;
      pendingTimeframeAnchorRef.current = null;
      isSwitchingTimeframeRef.current = false;
      lastRenderedDatasetRef.current = null;
    };
  }, [mountIdentity, slotIndex, controllerDeps]);

  // Apply incremental/replacement dataset revisions and same-symbol timeframe switches in place.
  useEffect(() => {
    const handle = activeHandleRef.current;
    const host = chartHostRef.current;
    if (
      !resolvedDataset ||
      !mountIdentity ||
      !dataRevision ||
      !handle ||
      !host ||
      activeSymbolRef.current !== resolvedDataset.symbol ||
      mountedRevisionRef.current === null ||
      mountedRevisionRef.current === dataRevision
    ) {
      return;
    }

    let cancelled = false;
    const { datasetKey, importId, canonicalTimeframe } = resolvedDataset;
    const isTfSwitch =
      Boolean(pendingTimeframeAnchorRef.current) ||
      isSwitchingTimeframeRef.current ||
      (prevCanonicalTfRef.current !== null && prevCanonicalTfRef.current !== canonicalTimeframe);
    prevCanonicalTfRef.current = canonicalTimeframe;

    setIsUpdatingDataset(true);
    if (isTfSwitch) {
      isSwitchingTimeframeRef.current = true;
    }

    const {
      resetViewOffsetRatio: curRatio,
      isReplayMode: curReplay,
      replayTimestamp: curTs,
      isReplayPlaying: curPlaying,
      replaySpeed: curSpeed,
    } = latestResetViewParamsRef.current;

    const chartInstance = handle.getChart() as any;
    const prevDataset = handle.getDataset();
    if (curReplay && prevDataset && prevDataset.bars.length > 0) {
      replaySourceRef.current = mergeReplaySourceSnapshot(replaySourceRef.current, {
        symbol: prevDataset.symbol,
        timeframe: prevDataset.canonicalTimeframe,
        tfMs: timeframeToMs(prevDataset.velaTimeframe),
        bars: prevDataset.bars,
      });
    }
    // Preserve exact sub-bar canonical replay timestamp before dataset updates
    const targetReplayTs = curReplay
      ? partialReplayStateRef.current?.canonicalCursorTime ??
        canonicalReplayCursorRef.current ??
        (typeof curTs === 'number'
          ? curTs
          : chartInstance?.replay?.state?.active && typeof chartInstance.replay.state.cursorTime === 'number'
          ? chartInstance.replay.state.cursorTime
          : null)
      : null;
    const wasPlaying = Boolean(curPlaying || chartInstance?.replay?.state?.playing);

    const cutPlan =
      curReplay && typeof targetReplayTs === 'number'
        ? computeReplayTimeframeCut({
            targetBars: resolvedDataset.bars,
            targetTfMs: timeframeToMs(resolvedDataset.velaTimeframe),
            canonicalCursorTime: targetReplayTs,
            sourceBars:
              replaySourceRef.current?.symbol === resolvedDataset.symbol
                ? replaySourceRef.current.bars
                : null,
            sourceTfMs:
              replaySourceRef.current?.symbol === resolvedDataset.symbol
                ? replaySourceRef.current.tfMs
                : undefined,
          })
        : null;

    if (curReplay && resolvedDataset.bars.length > 0) {
      replaySourceRef.current = mergeReplaySourceSnapshot(replaySourceRef.current, {
        symbol: resolvedDataset.symbol,
        timeframe: resolvedDataset.canonicalTimeframe,
        tfMs: timeframeToMs(resolvedDataset.velaTimeframe),
        bars: resolvedDataset.bars,
      });
    }

    void handle
      .updateDataset(resolvedDataset, { isTimeframeSwitch: isTfSwitch })
      .then(async () => {
        if (cancelled) return;
        mountedRevisionRef.current = dataRevision;

        // Apply any pending timeframe anchor immediately to the updated chart renderer
        if (pendingTimeframeAnchorRef.current) {
          const anchor = pendingTimeframeAnchorRef.current;
          pendingTimeframeAnchorRef.current = null;
          const chart = handle.getChart() as any;
          const renderer = getNativeRenderer(chart);
          if (renderer) {
            (renderer as any)._fxIsTimeframeSwitch = false;
            const coords = renderer.coords;
            if (coords && coords.barCount > 0 && coords.width > 0) {
              const currentVp = coords.getViewport();
              const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : (anchor.barSpacing || currentVp.barSpacing);
              const targetRO = anchor.distanceFromRightPx / pxPerBar;

              renderer.applyViewport?.({
                barSpacing: anchor.barSpacing || currentVp.barSpacing,
                rightOffset: targetRO,
              });
              renderer.axisScaleButtons?.reposition?.();
              renderer.scheduler?.invalidate?.(4 /* Full */);
              renderer.emitViewportChange?.();
            }
          }
        }

        try {
          if (curReplay && cutPlan) {
            console.log(
              `[VelaReplay:TimeframeSwitch] Slot [${slotIndex}] Re-establishing replay at canonical ${cutPlan.preservedCursorTime} (cutFrom=${cutPlan.cutFrom}, partial=${cutPlan.isPartial}) on ${canonicalTimeframe}`
            );
            const chart = handle.getChart() as any;
            if (chart?.replay?.start) {
              await chart.replay.start({ from: cutPlan.cutFrom });
              if (cutPlan.isPartial && cutPlan.formingCandle && cutPlan.bucketStart !== null) {
                handle.updateFormingBar(cutPlan.formingCandle);
                partialReplayStateRef.current = {
                  isPartial: true,
                  canonicalCursorTime: cutPlan.preservedCursorTime,
                  bucketStart: cutPlan.bucketStart,
                  bucketNextTime: cutPlan.bucketNextTime,
                };
              } else {
                partialReplayStateRef.current = null;
              }
              canonicalReplayCursorRef.current = cutPlan.preservedCursorTime;
              onReplayCursorChangeRef.current?.(cutPlan.preservedCursorTime);
              if (wasPlaying && chart.replay.play) {
                const intervalMs = Math.max(10, Math.round((curSpeed ?? 1) * 1000));
                chart.replay.play(intervalMs);
              } else if (chart.replay.pause) {
                chart.replay.pause();
              }
            }
          }
        } catch (replayErr) {
          console.warn(`[VelaReplay:TimeframeSwitch] Error re-establishing replay:`, replayErr);
        } finally {
          // Unblock replay listeners and timeframe switching state after replay restoration settles
          isSwitchingTimeframeRef.current = false;
          setIsTimeframeSwitching(false);
        }

        setIsUpdatingDataset(false);
        setMountState({ identity: mountIdentity, status: 'ready', error: null });
        lifecycleCallbackRef.current?.({
          slotIndex,
          datasetKey,
          importId,
          status: 'ready',
          error: null,
        });
      })
      .catch(async (updateErr) => {
        pendingTimeframeAnchorRef.current = null;
        isSwitchingTimeframeRef.current = false;
        setIsTimeframeSwitching(false);
        setIsUpdatingDataset(false);
        if (cancelled) return;
        const updateMsg =
          updateErr instanceof Error ? updateErr.message : String(updateErr);
        window.electronAPI?.logger?.warn(
          'VelaChart',
          `In-place setMarket update failed for ${datasetKey}; attempting controlled remount: ${updateMsg}`
        );

        // Controlled remount fallback ONLY if existing chart cannot update in place.
        const fallbackAbort = new AbortController();
        try {
          drawingPersistenceUnsubRef.current?.();
          drawingPersistenceUnsubRef.current = null;
          handle.destroy();
          activeHandleRef.current = null;
          handleCallbackRef.current?.(slotIndex, null);
          const nextHandle = await mountVelaChart(
            host,
            resolvedDataset,
            latestVisualOptionsRef.current,
            fallbackAbort.signal,
            controllerDeps
          );
          if (cancelled || fallbackAbort.signal.aborted) {
            nextHandle.destroy();
            return;
          }
          attachReplayHandleHelpers(nextHandle);
          activeHandleRef.current = nextHandle;
          mountedRevisionRef.current = dataRevision;
          prevCanonicalTfRef.current = resolvedDataset.canonicalTimeframe;
          activeSymbolRef.current = resolvedDataset.symbol;
          pendingTimeframeAnchorRef.current = null;

          wireReplayListeners(nextHandle.getChart() as any);
          drawingPersistenceUnsubRef.current = attachDrawingPersistence(
            nextHandle.getChart() as unknown as DrawingPersistenceChartLike,
            {
              getSymbol: () => activeSymbolRef.current || resolvedDataset.symbol || '',
              slotIndex,
            }
          );
          try {
            if (curReplay && cutPlan) {
              const cInstance = nextHandle.getChart() as any;
              if (cInstance?.replay?.start) {
                await cInstance.replay.start({ from: cutPlan.cutFrom });
                if (cutPlan.isPartial && cutPlan.formingCandle && cutPlan.bucketStart !== null) {
                  nextHandle.updateFormingBar(cutPlan.formingCandle);
                  partialReplayStateRef.current = {
                    isPartial: true,
                    canonicalCursorTime: cutPlan.preservedCursorTime,
                    bucketStart: cutPlan.bucketStart,
                    bucketNextTime: cutPlan.bucketNextTime,
                  };
                } else {
                  partialReplayStateRef.current = null;
                }
                canonicalReplayCursorRef.current = cutPlan.preservedCursorTime;
                onReplayCursorChangeRef.current?.(cutPlan.preservedCursorTime);
                if (wasPlaying && cInstance.replay.play) {
                  const intervalMs = Math.max(10, Math.round((curSpeed ?? 1) * 1000));
                  cInstance.replay.play(intervalMs);
                } else if (cInstance.replay.pause) {
                  cInstance.replay.pause();
                }
              }
            }
          } catch (err) {
            console.warn('[VelaReplay] Fallback remount replay error:', err);
          } finally {
            isSwitchingTimeframeRef.current = false;
            setIsTimeframeSwitching(false);
          }
          nextHandle.resetView(curRatio, curReplay ? targetReplayTs : null, true);
          handleCallbackRef.current?.(slotIndex, nextHandle);
          setMountState({ identity: mountIdentity, status: 'ready', error: null });
          lifecycleCallbackRef.current?.({
            slotIndex,
            datasetKey,
            importId,
            status: 'ready',
            error: null,
          });
        } catch (remountErr) {
          if (cancelled) return;
          const remountMsg =
            remountErr instanceof Error ? remountErr.message : String(remountErr);
          window.electronAPI?.logger?.error(
            'VelaChart',
            `Controlled remount fallback failed for ${datasetKey}: ${remountMsg}`
          );
          setMountState({
            identity: mountIdentity,
            status: 'error',
            error: remountMsg || 'Vela chart engine failed to render updated data.',
          });
          lifecycleCallbackRef.current?.({
            slotIndex,
            datasetKey,
            importId,
            status: 'error',
            error: remountMsg || 'Vela chart engine failed to render updated data.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsUpdatingDataset(false);
        }
      });

    return () => {
      cancelled = true;
      setIsUpdatingDataset(false);
    };
  }, [mountIdentity, dataRevision, resolvedDataset, slotIndex, controllerDeps]);

  // Apply live theme / style changes in-place without reinitializing Vela.
  useEffect(() => {
    activeHandleRef.current?.applyVisualOptions(visualOptions);
  }, [visualOptions]);

  const handleRetryMount = () => {
    setLocalRetryNonce((n) => n + 1);
    onRetryChartInit?.();
  };

  const effectiveBackground =
    chartSettings.backgroundType === 'Custom Image'
      ? (chartSettings.background || '#131722')
      : chartSettings.syncChartBackgroundWithTheme
      ? getThemeChartBackground(chartSettings.uiThemeMode, chartSettings.customPalette)
      : chartSettings.background;

  const canvasBackgroundStyle: React.CSSProperties =
    chartSettings.backgroundType === 'None'
      ? { background: 'var(--bg-slot)' }
      : chartSettings.backgroundType === 'Gradient'
      ? {
          background: `linear-gradient(180deg, ${effectiveBackground || '#131722'} 0%, ${chartSettings.backgroundGradientStop || effectiveBackground || '#000000'} 100%)`,
        }
      : { backgroundColor: effectiveBackground || 'var(--bg-slot)' };

  const effectiveStatus: 'idle' | 'initializing' | 'ready' | 'error' = preparationError
    ? 'error'
    : resolvedDataset
    ? mountState.identity === mountIdentity && mountState.status !== 'idle'
      ? mountState.status
      : 'initializing'
    : 'idle';

  const effectiveError = preparationError ?? (mountState.identity === mountIdentity ? mountState.error : null);
  const hasDatasetOrError = Boolean(resolvedDataset || preparationError);
  const hasHost = hasDatasetOrError;

  const isTargetOfAutoRefresh = Boolean(
    autoRefreshState?.active &&
      (autoRefreshState.targetSlotIndices && autoRefreshState.targetSlotIndices.length > 0
        ? autoRefreshState.targetSlotIndices.includes(slotIndex)
        : autoRefreshState.targetSlotIndex !== undefined && autoRefreshState.targetSlotIndex !== null
        ? autoRefreshState.targetSlotIndex === slotIndex
        : autoRefreshState.symbol === slot.symbol && autoRefreshState.timeframe === slot.timeframe)
  );

  const isSlotLoading = Boolean(
    isTimeframeSwitching ||
      isTargetOfAutoRefresh ||
      isDatabaseLoading ||
      effectiveStatus === 'initializing' ||
      isUpdatingDataset
  );

  const loadingMessage =
    isTargetOfAutoRefresh && autoRefreshState?.message
      ? autoRefreshState.message
      : isDatabaseLoading
      ? 'Loading cached data...'
      : effectiveStatus === 'initializing'
      ? `Initializing chart engine... ${slot.symbol || ''}`
      : 'Updating chart data...';

  const loadingProgress = isTargetOfAutoRefresh ? autoRefreshState?.progress ?? null : null;

  const initialResetDoneRef = useRef(false);
  const currentSymbolRef = useRef<string | null>(slot.symbol);

  useEffect(() => {
    if (slot.symbol !== currentSymbolRef.current) {
      currentSymbolRef.current = slot.symbol;
      initialResetDoneRef.current = false;
      pendingTimeframeAnchorRef.current = null;
      isSwitchingTimeframeRef.current = false;
      setIsTimeframeSwitching(false);
      const renderer = getNativeRenderer(activeHandleRef.current?.getChart());
      if (renderer) {
        (renderer as any)._fxIsTimeframeSwitch = false;
      }
    }
  }, [slot.symbol]);

  // Keep loading overlay active throughout timeframe switch until all dataset updates finish
  useEffect(() => {
    if (!isTimeframeSwitching) return;
    if (isTargetOfAutoRefresh || isUpdatingDataset || isDatabaseLoading) return;
    if (dataRevision && mountedRevisionRef.current !== dataRevision) return;
    if (effectiveStatus !== 'ready') return;

    setIsTimeframeSwitching(false);
  }, [
    isTimeframeSwitching,
    isTargetOfAutoRefresh,
    isUpdatingDataset,
    isDatabaseLoading,
    dataRevision,
    effectiveStatus,
  ]);

  // Once initial chart loading/building and SQLite dataset updates are complete,
  // automatically trigger existing Reset View functionality exactly once for this chart opening,
  // or anchor the latest candle after a timeframe transition.
  useEffect(() => {
    if (isSlotLoading || effectiveStatus !== 'ready') return;
    if (dataRevision && mountedRevisionRef.current !== dataRevision) return;
    const handle = activeHandleRef.current;
    if (!handle) return;

    // Timeframe switch: Fallback anchor if not already applied in updateDataset completion
    if (pendingTimeframeAnchorRef.current) {
      const anchor = pendingTimeframeAnchorRef.current;
      pendingTimeframeAnchorRef.current = null;
      isSwitchingTimeframeRef.current = false;
      setIsTimeframeSwitching(false);
      const chart = handle.getChart() as any;
      const renderer = getNativeRenderer(chart);
      if (renderer) {
        (renderer as any)._fxIsTimeframeSwitch = false;
        const coords = renderer.coords;
        if (coords && coords.barCount > 0 && coords.width > 0) {
          const currentVp = coords.getViewport();
          const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : (anchor.barSpacing || currentVp.barSpacing);
          const targetRO = anchor.distanceFromRightPx / pxPerBar;

          renderer.applyViewport?.({
            barSpacing: anchor.barSpacing || currentVp.barSpacing,
            rightOffset: targetRO,
          });
          renderer.axisScaleButtons?.reposition?.();
          renderer.scheduler?.invalidate?.(4 /* Full */);
          renderer.emitViewportChange?.();
        }
      }
      return;
    }

    if (initialResetDoneRef.current) return;
    initialResetDoneRef.current = true;
    const {
      resetViewOffsetRatio: curRatio,
      isReplayMode: curReplay,
      replayTimestamp: curTs,
    } = latestResetViewParamsRef.current;

    const timer = setTimeout(() => {
      activeHandleRef.current?.resetView(curRatio, curReplay ? curTs : null, false);
    }, 60);

    return () => clearTimeout(timer);
  }, [isSlotLoading, effectiveStatus, dataRevision]);

  return (
    <div
      ref={containerRef}
      data-chart-slot={slotIndex}
      data-selecting-cutpoint={isSelectingCutPoint ? 'true' : undefined}
      onPointerDownCapture={() => onSelectSlot(slotIndex)}
      onMouseDownCapture={() => onSelectSlot(slotIndex)}
      onWheelCapture={() => onSelectSlot(slotIndex)}
      onClick={handleContainerClick}
      onMouseLeave={handleMouseLeave}
      onMouseMove={handleMouseMove}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={canvasBackgroundStyle}
      className={`relative h-full w-full min-w-0 min-h-0 overflow-hidden select-none rounded-[3px] border border-border-def outline-none ${
        isSelectingCutPoint ? 'cursor-crosshair' : 'cursor-default'
      }`}
    >
      {/* Force crosshair cursor across all canvas elements when selecting cutpoint */}
      {isSelectingCutPoint && (
        <style>{`
          [data-selecting-cutpoint='true'],
          [data-selecting-cutpoint='true'] *,
          [data-selecting-cutpoint='true'] canvas {
            cursor: crosshair !important;
          }
        `}</style>
      )}
      {/* Persistent Active Chart Border Overlay ABOVE canvas stack */}
      {isActive && (() => {
        const width = chartSettings?.activeChartBorderWidth ?? 1.5;
        const opacityPercent = chartSettings?.activeChartBorderOpacity ?? 25;
        const opacity = opacityPercent <= 1 ? opacityPercent : opacityPercent / 100;
        const baseColor = chartSettings?.activeChartBorderColor || '#818cf8';
        const borderColor = colorWithAlpha(baseColor, opacity);
        const shadowColor = colorWithAlpha(baseColor, Math.min(1, opacity * 0.6));
        return (
          <div
            data-testid="active-chart-border"
            style={{
              borderWidth: `${width}px`,
              borderColor,
              borderStyle: 'solid',
              boxShadow: `0 0 8px ${shadowColor}`,
            }}
            className="pointer-events-none absolute inset-0 z-20 rounded-[3px]"
          />
        );
      })()}
      {/* Non-obstructive Restoring Indicator when no dataset is mounted yet */}
      {!hasDatasetOrError && restorationStatus === 'restoring' && slotIndex === 0 && (
        <div className="pointer-events-none absolute top-3 left-3 z-10 flex items-center gap-2 text-[11px] font-medium text-txt-primary bg-surface/80 backdrop-blur-sm px-2.5 py-1 rounded-lg border border-border-def/70">
          <RefreshCw className="w-3 h-3 text-accent animate-spin" />
          <span className="font-semibold">Restoring workspace...</span>
        </div>
      )}

      {hasHost ? (
        <div className="relative h-full w-full min-w-0 min-h-0 overflow-hidden">
          {/* Dedicated empty host element strictly owned by Vela */}
          <div
            ref={chartHostRef}
            data-testid="vela-chart-container"
            data-symbol={resolvedDataset?.symbol ?? slot.symbol ?? ''}
            data-timeframe={resolvedDataset?.canonicalTimeframe ?? slot.timeframe}
            data-bar-count={resolvedDataset?.barCount ?? 0}
            className="w-full h-full min-w-0 min-h-0 outline-none"
          />

          {/* Empty Verified Dataset Notice (0 bars returned by broker) */}
          {effectiveStatus === 'ready' && resolvedDataset?.isEmpty && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
              <div className="max-w-sm bg-surface/90 border border-border-def rounded-xl px-5 py-4 text-center shadow-xl">
                <p className="text-xs font-semibold text-txt-primary">
                  No Historical Candles Returned
                </p>
                <p className="text-[11px] text-txt-secondary mt-1">
                  Broker returned 0 closed bars for {resolvedDataset.symbol} ({resolvedDataset.canonicalTimeframe}).
                </p>
              </div>
            </div>
          )}

          {/* Chart Initialization Error Overlay (Retry without re-downloading from MT5) */}
          {effectiveStatus === 'error' && (
            <div
              data-testid="vela-chart-error"
              role="alert"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--bg-app, #131722) 88%, transparent)',
              }}
              className="absolute inset-0 z-30 flex items-center justify-center p-6 backdrop-blur-sm"
            >
              <div className="max-w-md w-full bg-surface border border-status-error/35 rounded-2xl p-6 flex flex-col gap-4 text-left">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-status-error/10 border border-status-error/30 flex items-center justify-center text-status-error shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-status-error">
                      Failed to Initialize Vela Chart
                    </h3>
                    <p className="text-xs text-txt-secondary mt-1 leading-relaxed">
                      {effectiveError || 'Unable to mount the verified dataset on the charting canvas.'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-border-sub">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRetryMount();
                    }}
                    className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Chart Load</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <ResetViewOverlay
            hasData={effectiveStatus === 'ready'}
            isVisible={!(chartSettings.autoHideResetViewButton ?? true) || isHoveringBottom10 || isHoldingResetView}
            isHoldingResetView={isHoldingResetView}
            onResetPointerDown={handleResetPointerDown}
            onResetPointerUp={handleResetPointerUp}
            onResetPointerLeave={handleResetPointerLeave}
            onResetPointerCancel={handleResetPointerLeave}
            onZoomIn={() => activeHandleRef.current?.zoomIn()}
            onZoomOut={() => activeHandleRef.current?.zoomOut()}
            onPanLeft={() => {
              onAutoShiftChange?.(false);
              activeHandleRef.current?.panLeft();
            }}
            onPanRight={() => {
              onAutoShiftChange?.(false);
              activeHandleRef.current?.panRight();
            }}
          />

          {/* Vertical Cut Selection Line & Candle Hover Feedback */}
          {isSelectingCutPoint && cutPointHover && (
            <div
              data-testid="replay-cutpoint-line"
              className="absolute pointer-events-none inset-y-0 z-30"
              style={{
                left: `${cutPointHover.x}px`,
              }}
            >
              {/* Dashed Red Vertical Line spanning chart height */}
              <div className="absolute top-0 bottom-0 -left-px w-0.5 border-l-2 border-dashed border-[#f23645]" />

              {/* Timestamp Feedback Chip */}
              <div
                className="absolute top-2 -translate-x-1/2 px-2.5 py-1 rounded bg-[#f23645] text-white font-mono text-[11px] font-bold shadow-lg flex items-center gap-1.5 whitespace-nowrap z-40 select-none pointer-events-none animate-in fade-in duration-100"
                style={{
                  boxShadow: '0 4px 12px rgba(242, 54, 69, 0.4)',
                }}
              >
                <Scissors className="w-3.5 h-3.5 flex-shrink-0" />
                <span>
                  {cutPointHover.time
                    ? formatTimestampInTimezone(
                        cutPointHover.time,
                        chartSettings?.userTimezoneLabel || 'UTC',
                        chartSettings?.timeFormat || '24h'
                      )
                    : '--:--'}
                </span>
              </div>
            </div>
          )}
        </div>
      ) : slotIndex === 0 && restorationStatus === 'restoring' ? (
        <div
          data-testid="workspace-restoration-loading"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
        >
          <div className="w-11 h-11 rounded-2xl bg-accent-muted border border-accent/25 flex items-center justify-center text-accent">
            <RefreshCw className="w-5 h-5 animate-spin" />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold text-txt-primary">
              Restoring saved chart from SQLite...
            </p>
            <p className="text-[11px] text-txt-secondary">
              Verifying stored market data cleanly without requiring an MT5 connection.
            </p>
          </div>
        </div>
      ) : slotIndex === 0 && restorationStatus === 'error' ? (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div
            data-testid="workspace-restoration-error"
            role="alert"
            className="max-w-md w-full bg-surface border border-status-error/35 rounded-2xl p-6 flex flex-col gap-4 text-left"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-status-error/10 border border-status-error/30 flex items-center justify-center text-status-error shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-status-error">
                    Failed to Restore Saved Chart
                  </h3>
                  {restorationError?.code && (
                    <span className="px-1.5 py-0.5 rounded bg-status-error/10 border border-status-error/30 text-[10px] font-mono text-status-error">
                      {restorationError.code}
                    </span>
                  )}
                </div>
                <p className="text-xs text-txt-secondary mt-1 leading-relaxed">
                  {restorationError?.code === 'PYTHON_MISSING'
                    ? 'Python 3 is not installed. Click Set Up Python to install it automatically inside FX Freeplay.'
                    : restorationError?.message ||
                      'Could not restore the active chart from local SQLite storage. Existing data was preserved.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-border-sub">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onNavigateHome();
                }}
                className="px-3 py-2 rounded-xl border border-border-def text-txt-secondary hover:text-txt-primary hover:bg-surface-hover text-xs font-semibold transition-colors cursor-pointer"
              >
                Home
              </button>
              <div className="flex items-center gap-2">
                {restorationError?.code === 'PYTHON_MISSING' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenBridgeWizard();
                    }}
                    className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    Set Up Python
                  </button>
                )}
                {onOpenDataManagement && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDataManagement();
                    }}
                    className="px-3 py-2 rounded-xl border border-border-def text-txt-primary hover:bg-surface-hover text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Data Management
                  </button>
                )}
                {onRetryRestoration && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRetryRestoration();
                    }}
                    className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                      restorationError?.code === 'PYTHON_MISSING'
                        ? 'border border-border-def text-txt-primary hover:bg-surface-hover'
                        : 'bg-accent hover:bg-accent-hover text-txt-inverse'
                    }`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Restore</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : slotIndex === 0 && isDatabaseLoading ? (
        <div
          data-testid="workspace-chart-loading"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
        >
          <div className="w-11 h-11 rounded-2xl bg-accent-muted border border-accent/25 flex items-center justify-center text-accent">
            <RefreshCw className="w-5 h-5 animate-spin" />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold text-txt-primary">
              Loading chart data...
            </p>
            <p className="text-[11px] text-txt-secondary">
              {slot.symbol} ({slot.timeframe || '15m'})
            </p>
          </div>
        </div>
      ) : slotIndex === 0 && !slot.symbol && restorationStatus && restorationStatus !== 'empty' ? (
        <div
          data-testid="workspace-chart-loading"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
        >
          <div className="w-11 h-11 rounded-2xl bg-accent-muted border border-accent/25 flex items-center justify-center text-accent">
            <RefreshCw className="w-5 h-5 animate-spin" />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold text-txt-primary">
              Restoring saved chart from SQLite...
            </p>
            <p className="text-[11px] text-txt-secondary">
              Verifying stored market data cleanly without requiring an MT5 connection.
            </p>
          </div>
        </div>
      ) : slotIndex === 0 ? (
        hideEmptyPrompt ? null : (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-surface border border-border-def rounded-2xl p-8 flex flex-col items-center gap-5 text-center">
              <div className="w-14 h-14 rounded-2xl bg-accent-muted border border-accent/25 flex items-center justify-center text-accent">
                <Database className="w-7 h-7" />
              </div>
              <div className="space-y-2">
                <h3 className="text-base font-bold text-txt-primary tracking-tight">
                  No Market Data Imported Yet
                </h3>
                <p className="text-xs text-txt-secondary leading-relaxed">
                  Connect MetaTrader 5 or complete the setup wizard to synchronize historical candles and
                  open the live Vela chart workspace.
                </p>
              </div>
              <div className="flex items-center gap-3 w-full pt-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigateHome();
                  }}
                  className="flex-1 py-2.5 rounded-xl border border-border-def text-txt-secondary hover:text-txt-primary hover:bg-surface-hover text-xs font-semibold transition-colors cursor-pointer"
                >
                  Exit to Home
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenBridgeWizard();
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <span>Connect MT5</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )
      ) : slotIndex > 0 && slot.symbol ? (
        <div className="relative h-full w-full min-w-0 min-h-0 overflow-hidden">
          <div
            ref={chartHostRef}
            data-testid="vela-chart-container"
            data-symbol={slot.symbol}
            data-timeframe={slot.timeframe}
            data-bar-count={0}
            className="w-full h-full min-w-0 min-h-0"
          />
        </div>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6">
          <p className="text-xs font-semibold text-txt-primary">No Symbol Selected</p>
          <p className="text-[11px] text-txt-muted mt-1">
            Connect MT5 to synchronize symbols across workspace panes.
          </p>
        </div>
      )}

      {/* Unified Chart Loading Overlay (Initializing / Switching / Database Query / Auto-Refresh) */}
      {isSlotLoading && (
        <div
          data-testid="vela-chart-loading"
          role="status"
          aria-live="polite"
          aria-label={loadingMessage}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 35,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            backgroundColor: 'color-mix(in oklab, var(--bg-app, #131722) 25%, transparent)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
            isolation: 'isolate',
            transform: 'translateZ(0)',
            pointerEvents: 'auto',
          }}
          className="select-none transition-opacity"
        >
          <div
            aria-hidden="true"
            data-testid="bouncing-dots-loader"
            className="flex items-center justify-center gap-2.5"
          >
            <span className="fx-bouncing-dot fx-bouncing-dot-1 w-3.5 h-3.5 rounded-full bg-accent shadow-[0_0_10px_rgba(99,102,241,0.55)]" />
            <span className="fx-bouncing-dot fx-bouncing-dot-2 w-3.5 h-3.5 rounded-full bg-indigo-400 shadow-[0_0_10px_rgba(129,140,248,0.5)]" />
            <span className="fx-bouncing-dot fx-bouncing-dot-3 w-3.5 h-3.5 rounded-full bg-accent shadow-[0_0_10px_rgba(99,102,241,0.55)]" />
          </div>
          <div className="flex flex-col items-center gap-1.5 text-center px-4">
            <span className="text-xs font-semibold text-txt-primary tracking-wide">
              {loadingMessage}
            </span>
            {loadingProgress !== null && loadingProgress !== undefined && (
              <div className="w-36 h-1.5 bg-border-sub/60 rounded-full overflow-hidden border border-border-def/40 mt-0.5">
                <div
                  className="h-full bg-accent transition-all duration-200 rounded-full"
                  style={{ width: `${Math.min(100, Math.max(0, loadingProgress))}%` }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
