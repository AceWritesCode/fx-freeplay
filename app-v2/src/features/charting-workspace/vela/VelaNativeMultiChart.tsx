import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { timeframeToMs, type ChartConfig, type OHLCV } from '@luxalgo/vela';
import {
  computeReplayTimeframeCut,
  mergeReplaySourceSnapshot,
  resolveCompletedBarCursor,
  type PartialReplayBucketState,
  type ReplaySourceSnapshot,
} from '../state/replayTimeframeBridge.ts';
import { VelaWorkspace, layoutForGrid } from '@luxalgo/vela/workspace';
import { TimeframeService } from '../../../shared/timeframes.ts';
import { chartOperationCoordinator } from '../../../state/chartOperationCoordinator.ts';
import type { Mt5ChartDatasetHandoff } from '../../../types/electron.d.ts';
import { validateChartDatasetHandoff } from '../import/importWizardLogic.ts';
import type { ChartMountLifecycleEvent } from '../layout/VelaChartCanvas.tsx';
import type { ChartSettingsState } from '../types/workspace.ts';
import {
  attachIndicatorHistory,
  type IndicatorHistoryChartLike,
} from '../state/indicatorHistoryBridge.ts';
import {
  attachDrawingHistory,
  getDrawingHistorySession,
  type DrawingHistoryChartLike,
} from '../state/drawingHistoryBridge.ts';
import {
  attachDrawingPersistence,
  type DrawingPersistenceChartLike,
} from '../state/drawingPersistenceBridge.ts';
import {
  loadPersistedNativeLayout,
  savePersistedNativeLayout,
} from '../state/layoutPersistence.ts';
import { chartHistoryManager } from '../state/chartHistoryManager.ts';
import { disableVelaBuiltInHistoryShortcuts } from '../state/chartHistoryController.ts';
import {
  deduplicatedCandleQuery,
  deduplicatedDatasetLoad,
  serializedTimeframeImport,
} from '../live/datasetSyncCoordinator.ts';
import type { ThemeMode } from '@v2/theme/tokens';
import {
  alignLiveBarWithPreviousClose,
  chartSettingsToVelaConfig,
  TV_CHART_FONT_FAMILY,
  cleanCandleSeries,
  clearInlineMarketData,
  fetchVelaRangeBars,
  setCleanCandlesEnabled,
  toVelaTimeframe,
  validateAndPrepareVelaDataset,
  normalizeCandlesToUtcBars,
} from './velaDatasetAdapter.ts';
import {
  installVelaPositionEnhancements,
  registerVelaPositionLayerContext,
} from '../tools/rr/velaPositionEnhancer.ts';
import {
  installVelaLineEnhancements,
  registerVelaLineEnhancements,
} from '../tools/line/velaLineEnhancer.ts';
import { registerVelaSettingsDialogStyler } from '../tools/velaSettingsDialogStyler.ts';
import { registerVelaFloatingToolbarStyler } from '../tools/velaFloatingToolbarStyler.ts';
import {
  applyPrependedBarsToChart,
  clearExhaustedHistory,
  getLatestChartBars,
  installLeftEdgeBackfillOnChart,
  makeBackfillPairKey,
} from './leftEdgeBackfill.ts';
import { loadVelaSymbolConfig } from './velaSymbolSettings.ts';
import {
  loadVelaCanvasConfig,
  applyVelaBackground,
  extractCustomMediaFromSources,
  applyCrosshairSettings,
  applyScaleSettings,
  applyTimezoneSettings,
  resolveEffectiveTimezone,
  resolveEffectiveBrokerTimezone,
  type VelaCanvasExtras,
} from './velaCanvasSettings.ts';
import {
  createPineEngine,
  terminatePineEngine,
  type ManagedPineEngine,
} from '../../pine-script/pineEngineFactory.ts';
import { ResetViewOverlay } from '../layout/ResetViewOverlay';
import { applyVelaStatuslineMeta, type VelaStatuslineCellLike } from './velaStatuslineSync.ts';
import { Scissors } from 'lucide-react';
import { formatTimestampInTimezone } from '../state/timezones.ts';
import {
  calculateCurrentResetRatio,
  getNativeRenderer,
  installUnrestrictedZoom,
  performPanLeft,
  performPanRight,
  performResetView,
  performZoomIn,
  performZoomOut,
  stepReplayViewport,
  type DeepPartial,
  type ReplayTypewriterState,
  type VelaChartInstanceLike,
} from './velaChartController.ts';
import {
  ViewportSwitchAnchorController,
  type CapturedViewportState,
} from './viewportSwitchAnchor.ts';

export interface VelaNativeReplayState {
  active: boolean;
  playing: boolean;
  cursorTime: number | null;
  remaining: number;
  nextTime?: number | null;
  intervalMs?: number;
}

export interface VelaNativeCellInfo {
  id: string;
  symbol: string;
  timeframe: string;
  priceStyle: string;
}

export interface VelaNativeMultiChartHandle {
  openLayoutPicker: (triggerEl: HTMLElement) => void;
  setSymbol: (symbol: string, allCells?: boolean) => void;
  setTimeframe: (timeframe: string, allCells?: boolean) => void;
  setChartStyle: (style: string) => void;
  getActiveCellInfo: () => VelaNativeCellInfo | null;
  getCellInfo: (cellId: string) => VelaNativeCellInfo | null;
  setCellSymbol: (cellId: string, symbol: string, allCells?: boolean) => void;
  setCellTimeframe: (cellId: string, timeframe: string, allCells?: boolean) => Promise<void>;
  setCellChartStyle: (cellId: string, style: string, allCells?: boolean) => void;
  setDrawingTool: (tool: string | null) => void;
  setLayout: (layoutId: string) => void;
  getConfig: () => ChartConfig | null;
  applyConfig: (config: DeepPartial<ChartConfig>, allCells?: boolean, extras?: VelaCanvasExtras) => void;
  replayStart: (from: number, cellId?: string) => Promise<void>;
  replayStep: () => boolean;
  replayStepBackward: () => boolean;
  replayPlay: (intervalMs?: number) => void;
  replayPause: () => void;
  replayStop: () => void;
  getReplayState: () => VelaNativeReplayState | null;
  getReplayBounds: () => { first: number; last: number } | null;
  resetView: (overrideRatio?: number) => void;
  getActiveChart: () => VelaChartInstanceLike | null;
  getChartEntries: () => Array<{ element: HTMLElement; chart: VelaChartInstanceLike | null }>;
  updateFormingBar: (bar: OHLCV) => void;
  updateCellFormingBar: (cellId: string, bar: OHLCV) => void;
  applyCellVerifiedDataset: (cellId: string, handoff: Mt5ChartDatasetHandoff) => Promise<void> | void;
}

export interface VelaNativeMultiChartProps {
  themeMode: ThemeMode;
  chartSettings?: ChartSettingsState;
  activeSymbol: string;
  activeTimeframe: string;
  activeChartStyle?: string;
  activeTool?: string | null;
  isUnifiedMode?: boolean;
  initialDatasetHandoff?: Mt5ChartDatasetHandoff | null;
  getInMemoryHandoff?: (symbol: string, timeframe: string) => Mt5ChartDatasetHandoff | null;
  awaitAuthoritativeHandoff?: (
    cellId: string,
    symbol: string,
    timeframe: string
  ) => Promise<Mt5ChartDatasetHandoff | null>;
  onActiveCellChange?: (cellInfo: { id: string; symbol: string; timeframe: string; chart?: VelaChartInstanceLike | null }) => void;
  onVisibleSymbolsChange?: (symbols: string[]) => void;
  onCellsChange?: (cells: Array<{ id: string; symbol: string; timeframe: string }>) => void;
  onLayoutChange?: (layoutId: string) => void;
  onChartLifecycleChange?: (event: ChartMountLifecycleEvent) => void;
  brokerName?: string;
  isLiveStreamConnected?: boolean;
  syncInterval?: boolean;
  syncSymbol?: boolean;
  syncDateRange?: boolean;
  syncTime?: boolean;
  isReplayMode?: boolean;
  isReplayPlaying?: boolean;
  replaySpeed?: number;
  isSelectingCutPoint?: boolean;
  replayTimestamp?: number | null;
  replayAutoShift?: boolean;
  onAutoShiftChange?: (enabled: boolean) => void;
  resetViewOffsetRatio?: number;
  onSaveResetViewOffsetRatio?: (ratio: number) => void;
  onResetAllChartsView?: (ratio?: number, instant?: boolean) => void;
  onToast?: (toast: { msg: string; type: 'success' | 'info' | 'error' }) => void;
  onCutPointSelected?: (timestamp: number) => void;
  onCutPointCancel?: () => void;
  onReplayStateChange?: (state: VelaNativeReplayState) => void;
}

interface NativeLayoutPickerLike {
  open: () => void;
  close: () => void;
  toggle: () => void;
  refresh: () => void;
  position: () => void;
  isOpen: boolean;
  opts: {
    trigger: HTMLElement;
    host: HTMLElement;
    onSelectGrid?: (r: number, c: number) => void;
    onSelectPreset?: (id: string) => void;
  };
  layer: HTMLDivElement;
  panel?: HTMLDivElement;
}

interface VelaWorkspaceInternal {
  topbar?: {
    el: HTMLElement;
    layoutButton?: HTMLButtonElement;
    layoutPicker?: NativeLayoutPickerLike;
    setLayout?: (id: string) => void;
  };
  active?: {
    id: string;
    symbol: string;
    timeframe: string;
    priceStyle?: string;
    setSymbol: (s: string) => void;
    setTimeframe: (tf: string) => void;
    setPriceStyle: (style: string) => void;
    chart?: {
      drawings?: {
        setTool: (t: string | null) => void;
      };
      renderer?: {
        applyConfig?: (c: unknown) => void;
      };
    };
  };
  cell?: (id: string) => {
    id?: string;
    symbol: string;
    timeframe: string;
    priceStyle?: string;
    host?: HTMLElement;
    setSymbol: (s: string) => void;
    setTimeframe: (tf: string) => void;
    setPriceStyle: (style: string) => void;
    chart?: unknown;
  } | undefined;
  cells?: () => Array<{ id: string; symbol: string; timeframe: string; priceStyle?: string; host?: HTMLElement; chart?: unknown }>;
  sync?: {
    set?: (kind: string, setting: unknown) => void;
    get?: (kind: string) => unknown;
    state?: () => Record<string, unknown>;
  };
  replay?: {
    start: (opts: { from: number; cell?: string }) => Promise<void>;
    step: () => boolean;
    stepUpdate?: () => boolean;
    play: (intervalMs?: number) => unknown;
    pause: () => unknown;
    stop: () => unknown;
    state: VelaNativeReplayState;
    bounds?: { first: number; last: number } | null;
    on: (event: string, handler: (payload?: any) => void) => () => void;
  };
  setLayout: (layout: string | ReturnType<typeof layoutForGrid>) => void;
  setTheme: (theme: 'light' | 'dark') => void;
  maximizedCell?: string | null;
  maximizeCell?: (id: string | null) => void;
  on: <T = { id: string; prev?: string | null; layout?: string }>(
    event: string,
    handler: (payload: T) => void
  ) => () => void;
  destroy: () => void;
}

export const VelaNativeMultiChart = forwardRef<
  VelaNativeMultiChartHandle,
  VelaNativeMultiChartProps
>(({
  themeMode,
  chartSettings,
  activeSymbol,
  activeTimeframe,
  activeChartStyle = 'candles',
  activeTool,
  isUnifiedMode = false,
  initialDatasetHandoff = null,
  getInMemoryHandoff,
  awaitAuthoritativeHandoff,
  onActiveCellChange,
  onVisibleSymbolsChange,
  onCellsChange,
  onLayoutChange,
  onChartLifecycleChange,
  brokerName = '',
  isLiveStreamConnected = false,
  syncInterval = false,
  syncSymbol = false,
  syncDateRange = false,
  syncTime = false,
  isReplayMode = false,
  isReplayPlaying = false,
  replaySpeed = 1,
  isSelectingCutPoint = false,
  replayTimestamp = null,
  replayAutoShift = true,
  onAutoShiftChange,
  resetViewOffsetRatio = 0.75,
  onSaveResetViewOffsetRatio,
  onResetAllChartsView,
  onToast,
  onCutPointSelected,
  onCutPointCancel,
  onReplayStateChange,
}, ref) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<VelaWorkspaceInternal | null>(null);

  const [isHoveringBottom10, setIsHoveringBottom10] = useState(false);
  const [isHoldingResetView, setIsHoldingResetView] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTriggeredRef = useRef(false);

  // Hover state for interactive replay cut-point selection
  const [cutPointHover, setCutPointHover] = useState<{
    x: number;
    y: number;
    top: number;
    height: number;
    time: number | null;
    cellId: string;
  } | null>(null);

  // Keep references to latest props for DataProvider & listeners
  const latestPropsRef = useRef({
    brokerName,
    isLiveStreamConnected,
    themeMode,
    chartSettings,
    activeSymbol,
    activeTimeframe,
    activeChartStyle,
    activeTool,
    isUnifiedMode,
    initialDatasetHandoff,
    getInMemoryHandoff,
    awaitAuthoritativeHandoff,
    onActiveCellChange,
    onVisibleSymbolsChange,
    onCellsChange,
    onLayoutChange,
    onChartLifecycleChange,
    syncInterval,
    syncSymbol,
    syncDateRange,
    syncTime,
    resetViewOffsetRatio,
    isReplayMode,
    isReplayPlaying,
    replaySpeed,
    isSelectingCutPoint,
    replayTimestamp,
    replayAutoShift,
    onAutoShiftChange,
    onCutPointSelected,
    onCutPointCancel,
    onReplayStateChange,
  });

  useEffect(() => {
    latestPropsRef.current = {
      themeMode,
      chartSettings,
      activeSymbol,
      activeTimeframe,
      activeChartStyle,
      activeTool,
      isUnifiedMode,
      initialDatasetHandoff,
      getInMemoryHandoff,
      awaitAuthoritativeHandoff,
      onActiveCellChange,
      onVisibleSymbolsChange,
      onCellsChange,
      onLayoutChange,
      onChartLifecycleChange,
      brokerName,
      isLiveStreamConnected,
      syncInterval,
      syncSymbol,
      syncDateRange,
      syncTime,
      resetViewOffsetRatio,
      isReplayMode,
      isReplayPlaying,
      replaySpeed,
      isSelectingCutPoint,
      replayTimestamp,
      replayAutoShift,
      onAutoShiftChange,
      onCutPointSelected,
      onCutPointCancel,
      onReplayStateChange,
    };
  });

  const typewriterStateRef = useRef<ReplayTypewriterState>({ animatingUntil: 0 });

  const updateCutPointHover = useCallback((clientX: number, clientY: number) => {
    const container = containerRef.current;
    const ws = workspaceRef.current;
    if (!container || !ws) return;

    const containerRect = container.getBoundingClientRect();
    const targetEl = document.elementFromPoint(clientX, clientY);
    const cellHost = targetEl?.closest('.vela-cell') as HTMLElement | null;

    let targetCell: any = null;
    const cells = typeof ws.cells === 'function' ? ws.cells() : [];
    if (cellHost) {
      targetCell = cells.find((c: any) => c.host === cellHost || (c.id && (cellHost as any).dataset?.cellId === c.id));
    }
    if (!targetCell) {
      targetCell = ws.active ?? cells[0];
    }
    if (!targetCell) return;

    const hostEl = targetCell.host ?? container;
    const cellRect = hostEl.getBoundingClientRect();
    const cellX = clientX - cellRect.left;
    const cellY = clientY - cellRect.top;
    const cellTopInContainer = cellRect.top - containerRect.top;
    const cellHeight = cellRect.height;

    const renderer = getNativeRenderer(targetCell.chart);
    const coords = renderer?.coords;

    let snappedX = clientX - containerRect.left;
    let candleTime: number | null = null;

    if (coords && coords.width > 0 && coords.barCount > 0) {
      const logical = Math.round(coords.xToLogical(cellX));
      const clampedLogical = Math.max(0, Math.min(coords.barCount - 1, logical));
      candleTime = coords.logicalToTime(clampedLogical);
      const snappedCellX = coords.logicalToX(clampedLogical);
      snappedX = (cellRect.left - containerRect.left) + snappedCellX;
    }

    setCutPointHover({
      x: snappedX,
      y: cellY,
      top: cellTopInContainer,
      height: cellHeight,
      time: candleTime,
      cellId: targetCell.id,
    });
  }, []);

  const isTransitioningRef = useRef(false);
  const viewportAnchorRef = useRef(new ViewportSwitchAnchorController());
  const verifiedApplySeqRef = useRef<Map<string, number>>(new Map());
  const applyingVerifiedDatasetRef = useRef<Set<string>>(new Set());
  const verifiedCellHandoffRef = useRef<Map<string, Mt5ChartDatasetHandoff>>(new Map());
  const verifiedPairHandoffRef = useRef<Map<string, Mt5ChartDatasetHandoff>>(new Map());
  const rawBarsByCellRef = useRef<Map<string, { key: string; bars: OHLCV[] }>>(new Map());
  const prevCleanCandlesRef = useRef<boolean>(chartSettings?.cleanCandles !== false);
  setCleanCandlesEnabled(chartSettings?.cleanCandles !== false);

  const captureCellViewport = useCallback((cellId: string): CapturedViewportState | null => {
    const ws = workspaceRef.current;
    const cellChart = ws?.cell?.(cellId)?.chart;
    const renderer = cellChart ? getNativeRenderer(cellChart) : null;
    const coords = renderer?.coords;
    if (!coords || coords.barCount <= 0 || coords.width <= 0) {
      return null;
    }
    const vp = coords.getViewport();
    const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : vp.barSpacing;
    if (!Number.isFinite(pxPerBar) || pxPerBar <= 0) {
      return null;
    }
    const lastBarX = coords.logicalToX(coords.barCount - 1);
    const ratio = lastBarX >= 0 && lastBarX <= coords.width ? lastBarX / coords.width : null;
    return {
      ratio,
      rightOffset: vp.rightOffset,
      barSpacing: vp.barSpacing,
      chartWidth: coords.width,
    };
  }, []);

  const startTimeframeSwitch = useCallback(
    (cellId: string) => {
      viewportAnchorRef.current.beginSwitch(cellId, captureCellViewport(cellId));
    },
    [captureCellViewport]
  );

  const restoreCellViewport = useCallback(
    (cellChart: any, captured: CapturedViewportState): boolean => {
      const renderer = cellChart ? getNativeRenderer(cellChart) : null;
      const coords = renderer?.coords;
      if (!renderer || !coords || coords.width <= 0) {
        return false;
      }
      const currentVp = coords.getViewport();
      const currentPxPerBar = coords.pxPerBar();
      const spacingScale =
        currentVp.barSpacing > 0 && currentPxPerBar > 0 ? currentPxPerBar / currentVp.barSpacing : 1;
      const targetBarSpacing =
        Number.isFinite(captured.barSpacing) && captured.barSpacing > 0
          ? captured.barSpacing
          : currentVp.barSpacing;
      const targetPxPerBar = targetBarSpacing * spacingScale;
      const targetRightOffset =
        captured.ratio !== null && Number.isFinite(captured.ratio)
          ? ((1 - captured.ratio) * coords.width) / targetPxPerBar
          : captured.rightOffset;

      if (typeof renderer.applyFeature === 'function') {
        try {
          renderer.applyFeature('autoScale', true);
        } catch {}
      }
      if (typeof renderer.applyViewport === 'function') {
        renderer.applyViewport({
          barSpacing: targetBarSpacing,
          rightOffset: targetRightOffset,
        });
        renderer.axisScaleButtons?.reposition?.();
        renderer.scheduler?.invalidate?.(4 /* Full */);
        renderer.emitViewportChange?.();
        return true;
      }
      if (typeof renderer.glideRightOffset === 'function') {
        renderer.glideRightOffset(targetRightOffset);
        renderer.scheduler?.invalidate?.(4 /* Full */);
        return true;
      }
      return false;
    },
    []
  );

  const replaySourceRef = useRef<ReplaySourceSnapshot | null>(null);
  const partialReplayStateRef = useRef<PartialReplayBucketState | null>(null);
  const canonicalReplayCursorRef = useRef<number | null>(null);
  const isNativeTfSwitchReplayRef = useRef(false);

  const captureNativeReplaySource = useCallback((ws: VelaWorkspaceInternal) => {
    const activeCell = ws.active ?? (typeof ws.cells === 'function' ? ws.cells()[0] : null);
    const orch = (activeCell as any)?.chart?.orchestrator;
    if (!activeCell || !orch) return;
    const raw: OHLCV[] = Array.isArray(orch.rawBars) ? orch.rawBars : [];
    const queue: OHLCV[] = Array.isArray(orch.replayQueue) ? orch.replayQueue : [];
    const fullBars = queue.length > 0 ? [...raw, ...queue] : raw;
    if (!fullBars.length) return;
    const velaTf = toVelaTimeframe(activeCell.timeframe);
    replaySourceRef.current = mergeReplaySourceSnapshot(replaySourceRef.current, {
      symbol: activeCell.symbol,
      timeframe: activeCell.timeframe,
      tfMs: timeframeToMs(velaTf),
      bars: fullBars,
    });
  }, []);

  const restoreNativeReplayAfterSwitch = useCallback(
    (ws: VelaWorkspaceInternal, targetReplayTs: number, wasPlaying: boolean, speed: number) => {
      isNativeTfSwitchReplayRef.current = true;
      const timer = setTimeout(async () => {
        try {
          if (!ws.replay) return;
          const activeCell = ws.active ?? (typeof ws.cells === 'function' ? ws.cells()[0] : null);
          const activeChart = (activeCell as any)?.chart;
          const orch = activeChart?.orchestrator;
          const raw: OHLCV[] = Array.isArray(orch?.rawBars) ? orch.rawBars : [];
          const queue: OHLCV[] = Array.isArray(orch?.replayQueue) ? orch.replayQueue : [];
          const targetBars = queue.length > 0 ? [...raw, ...queue] : raw;
          const targetTfMs = activeCell ? timeframeToMs(toVelaTimeframe(activeCell.timeframe)) : 0;

          const src = replaySourceRef.current;
          const cutPlan = computeReplayTimeframeCut({
            targetBars,
            targetTfMs,
            canonicalCursorTime: targetReplayTs,
            sourceBars: activeCell && src?.symbol === activeCell.symbol ? src.bars : null,
            sourceTfMs: activeCell && src?.symbol === activeCell.symbol ? src.tfMs : undefined,
          });

          if (activeCell && targetBars.length > 0) {
            replaySourceRef.current = mergeReplaySourceSnapshot(replaySourceRef.current, {
              symbol: activeCell.symbol,
              timeframe: activeCell.timeframe,
              tfMs: targetTfMs,
              bars: targetBars,
            });
          }

          await ws.replay.start({ from: cutPlan.cutFrom });
          if (cutPlan.isPartial && cutPlan.formingCandle && cutPlan.bucketStart !== null && activeChart) {
            const existingBars = orch?.bars ?? activeChart?.scene?.bars;
            const nextBar = alignLiveBarWithPreviousClose(cutPlan.formingCandle, existingBars);
            if (orch && typeof orch.applyBar === 'function') {
              orch.applyBar(nextBar, true);
            }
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
          if (ws.replay.state) {
            latestPropsRef.current.onReplayStateChange?.({
              ...ws.replay.state,
              cursorTime: cutPlan.preservedCursorTime,
            });
          }
          if (wasPlaying) {
            const intervalMs = Math.max(10, Math.round(speed * 1000));
            ws.replay.play(intervalMs);
          } else {
            ws.replay.pause();
          }
        } catch (err) {
          console.warn('[VelaNativeEngine] Error re-establishing replay after timeframe switch:', err);
        } finally {
          isNativeTfSwitchReplayRef.current = false;
        }
      }, 150);
      return timer;
    },
    []
  );

  const executeAnimatedReplayCut = useCallback(async (targetTime: number, targetCellId?: string) => {
    const ws = workspaceRef.current;
    if (!ws?.replay) return;

    const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
    const targetCells = liveCells.length > 0 ? liveCells : (ws.active ? [ws.active] : []);

    // 1. Capture pre-transition screen positions of targetTime for every cell
    const preStates = new Map<string, { prevX: number; W: number; pitch: number; currentRO: number }>();
    for (const cell of targetCells) {
      const cChart = (cell as any).chart;
      const renderer = getNativeRenderer(cChart);
      const coords = renderer?.coords;
      if (coords && coords.barCount > 0 && coords.width > 0) {
        const W = coords.width;
        const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
        const prevX =
          typeof coords.timeToX === 'function'
            ? coords.timeToX(targetTime)
            : typeof coords.timeToLogical === 'function'
            ? coords.logicalToX(coords.timeToLogical(targetTime))
            : -1;
        const currentRO = coords.getViewport().rightOffset;
        preStates.set(cell.id, { prevX, W, pitch, currentRO });
      }
    }

    isTransitioningRef.current = true;
    try {
      console.log(`[VelaReplay] Starting workspace replay from ${targetTime}${targetCellId ? ` on cell ${targetCellId}` : ''}`);
      await ws.replay.start({ from: targetTime, cell: targetCellId });
    } finally {
      // Keep isTransitioningRef true briefly to let the glide animation run without interference
    }

    // 2. Coordinate smooth glide animation on every cell
    const resetRatio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
    const isAutoShift = latestPropsRef.current.replayAutoShift ?? true;
    for (const cell of targetCells) {
      const cChart = (cell as any).chart;
      const renderer = getNativeRenderer(cChart);
      const coords = renderer?.coords;
      if (!renderer || !coords || coords.barCount <= 0 || coords.width <= 0) continue;

      const W = coords.width;
      const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
      const targetX = W * resetRatio;
      const targetRO = (W - targetX) / pitch;

      const pre = preStates.get(cell.id);
      let startRO: number;

      if (pre && Number.isFinite(pre.prevX)) {
        if (pre.prevX >= -0.5 * W && pre.prevX <= 1.5 * W) {
          // Candle was on screen or near the screen: start at exact previous pixel
          startRO = (W - pre.prevX) / pitch;
        } else if (pre.prevX < -0.5 * W) {
          // Jumping far backward into the past (e.g. Start Date): enter smoothly from left
          const startX = -0.15 * W;
          startRO = (W - startX) / pitch;
        } else {
          // Jumping far forward into the future: enter smoothly from right
          const startX = 1.15 * W;
          startRO = (W - startX) / pitch;
        }
      } else {
        const startX = -0.15 * W;
        startRO = (W - startX) / pitch;
      }

      if (!isAutoShift) {
        // When Auto Shift is OFF, retain the candle's screen position without gliding to resetRatio
        renderer.applyViewport?.({
          barSpacing: coords.getViewport().barSpacing,
          rightOffset: startRO,
        });
        renderer.axisScaleButtons?.reposition?.();
        renderer.scheduler?.invalidate?.(4 /* Full */);
        continue;
      }

      if (Math.abs(startRO - targetRO) > 0.5) {
        renderer.applyViewport?.({
          barSpacing: coords.getViewport().barSpacing,
          rightOffset: startRO,
        });
        renderer.glideRightOffset?.(targetRO);
      } else {
        renderer.glideRightOffset?.(targetRO);
      }
    }

    setTimeout(() => {
      isTransitioningRef.current = false;
    }, 450);
  }, []);

  const executeAnimatedReplayStop = useCallback(() => {
    const ws = workspaceRef.current;
    if (!ws?.replay) return;

    const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
    const targetCells = liveCells.length > 0 ? liveCells : (ws.active ? [ws.active] : []);

    // 1. Capture current cursorTime and pixel position before stopping replay
    const currentCursorTime = ws.replay.state?.cursorTime;
    const preStates = new Map<string, { cursorTime: number; currentX: number; W: number; pitch: number; currentRO: number }>();

    for (const cell of targetCells) {
      const cChart = (cell as any).chart;
      const renderer = getNativeRenderer(cChart);
      const coords = renderer?.coords;
      if (coords && coords.barCount > 0 && coords.width > 0 && typeof currentCursorTime === 'number') {
        const W = coords.width;
        const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
        const currentX = coords.logicalToX(coords.barCount - 1);
        const currentRO = coords.getViewport().rightOffset;
        preStates.set(cell.id, { cursorTime: currentCursorTime, currentX, W, pitch, currentRO });
      }
    }

    isTransitioningRef.current = true;
    try {
      console.log('[VelaReplay] Stopping workspace replay with animated forward transition');
      ws.replay.stop();
    } finally {
      // Keep isTransitioningRef true briefly to let the glide animation run without interference
    }

    // 2. Animate forward from replay candle position to live candle at reset point
    const resetRatio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
    for (const cell of targetCells) {
      const cChart = (cell as any).chart;
      const renderer = getNativeRenderer(cChart);
      const coords = renderer?.coords;
      if (!renderer || !coords || coords.barCount <= 0 || coords.width <= 0) continue;

      const W = coords.width;
      const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
      const targetX = W * resetRatio;
      const targetRO = (W - targetX) / pitch;

      const pre = preStates.get(cell.id);
      let startRO: number;

      if (pre && typeof coords.timeToLogical === 'function') {
        const replayLogical = coords.timeToLogical(pre.cursorTime);
        if (replayLogical >= 0) {
          const fullBarCount = coords.barCount;
          startRO = replayLogical - (fullBarCount - 1) + (W - pre.currentX) / pitch;
          const visBars = W / pitch;
          startRO = Math.max(targetRO - 1.5 * visBars, startRO);
        } else {
          const visBars = W / pitch;
          startRO = targetRO - 1.2 * visBars;
        }
      } else {
        const visBars = W / pitch;
        startRO = targetRO - 1.2 * visBars;
      }

      if (Math.abs(startRO - targetRO) > 0.5) {
        renderer.applyViewport?.({
          barSpacing: coords.getViewport().barSpacing,
          rightOffset: startRO,
        });
        renderer.glideRightOffset?.(targetRO);
      } else {
        renderer.glideRightOffset?.(targetRO);
      }
    }

    setTimeout(() => {
      isTransitioningRef.current = false;
    }, 450);
  }, []);

  const handleCutPointClick = useCallback((e: MouseEvent) => {
    if (!latestPropsRef.current.isSelectingCutPoint) return;
    const ws = workspaceRef.current;
    if (!ws) return;

    const targetEl = e.target as HTMLElement | null;
    const container = containerRef.current;
    if (!container || !container.contains(targetEl)) return;

    e.preventDefault();
    e.stopPropagation();

    let targetTime = cutPointHover?.time ?? null;
    let targetCellId = cutPointHover?.cellId;

    if (!targetTime) {
      const cellHost = targetEl?.closest('.vela-cell') as HTMLElement | null;
      const cells = typeof ws.cells === 'function' ? ws.cells() : [];
      let cellObj = cellHost ? cells.find((c: any) => c.host === cellHost) : null;
      if (!cellObj) cellObj = ws.active ?? cells[0];

      if (cellObj) {
        targetCellId = cellObj.id;
        const hostEl = (cellObj as any).host ?? container;
        const cellRect = hostEl.getBoundingClientRect();
        const cellX = e.clientX - cellRect.left;
        const renderer = getNativeRenderer((cellObj as any).chart);
        const coords = renderer?.coords;
        if (coords && coords.barCount > 0) {
          const logical = Math.round(coords.xToLogical(cellX));
          const clamped = Math.max(0, Math.min(coords.barCount - 1, logical));
          targetTime = coords.logicalToTime(clamped);
        }
      }
    }

    if (typeof targetTime === 'number') {
      console.log(`[VelaReplay] Cut-point selected at ${targetTime} (cell ${targetCellId})`);
      setCutPointHover(null);
      latestPropsRef.current.onCutPointSelected?.(targetTime);
      void executeAnimatedReplayCut(targetTime, targetCellId);
    }
  }, [cutPointHover, executeAnimatedReplayCut]);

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
        latestPropsRef.current.onCutPointCancel?.();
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
    if (containerRef.current) {
      if (isSelectingCutPoint) {
        containerRef.current.style.cursor = 'crosshair';
      } else {
        containerRef.current.style.cursor = '';
      }
    }
  }, [isSelectingCutPoint]);

  useEffect(() => {
    const ws = workspaceRef.current;
    if (ws?.sync && typeof (ws.sync as any).set === 'function') {
      try {
        (ws.sync as any).set('viewport', Boolean(syncDateRange));
      } catch {
        // ignore
      }
    }
  }, [syncDateRange]);

  // Imperative handle exposed to parent (header, toolbar)
  useImperativeHandle(ref, () => ({
    openLayoutPicker: (triggerEl: HTMLElement) => {
      const ws = workspaceRef.current;
      const picker = ws?.topbar?.layoutPicker;
      if (picker && triggerEl) {
        picker.opts.trigger = triggerEl;
        if (picker.layer && picker.layer.parentElement !== document.body) {
          document.body.appendChild(picker.layer);
          picker.opts.host = document.body;
        }

        // Apply Vela tokens & styling so background is solid opaque, borders & shadows exist
        picker.layer.classList.add('vela-ui');
        const isLight = themeMode === 'light';
        const bgSurface = isLight ? '#ffffff' : '#1e222d';
        const bgElev = isLight ? '#f1f5f9' : '#262b3d';
        const fgText = isLight ? '#0f172a' : '#d1d4dc';
        const fgMuted = isLight ? '#64748b' : '#868a96';
        const borderStrong = isLight ? '#cbd5e1' : '#363a45';
        const borderSoft = isLight ? '#e2e8f0' : '#2a2e39';

        picker.layer.style.setProperty('--vela-surface', bgSurface);
        picker.layer.style.setProperty('--vela-surface-elev', bgElev);
        picker.layer.style.setProperty('--vela-surface-overlay', bgElev);
        picker.layer.style.setProperty('--vela-fg', fgText);
        picker.layer.style.setProperty('--vela-fg-muted', fgMuted);
        picker.layer.style.setProperty('--vela-fg-faint', isLight ? '#94a3b8' : 'rgba(209, 212, 220, 0.35)');
        picker.layer.style.setProperty('--vela-fg-bright', isLight ? '#000000' : '#f0f3fa');
        picker.layer.style.setProperty('--vela-border', borderSoft);
        picker.layer.style.setProperty('--vela-border-strong', borderStrong);
        picker.layer.style.setProperty('--vela-border-soft', borderSoft);
        picker.layer.style.setProperty('--vela-border-faint', isLight ? '#f1f5f9' : 'rgba(255, 255, 255, 0.08)');
        picker.layer.style.setProperty('--vela-hover', isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.06)');
        picker.layer.style.setProperty('--vela-hover-strong', isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.14)');
        picker.layer.style.setProperty('--vela-selected-bg', '#6366f1');
        picker.layer.style.setProperty('--vela-selected-fg', '#ffffff');
        picker.layer.style.setProperty('--vela-shadow', '0 16px 40px rgba(0, 0, 0, 0.65)');
        picker.layer.style.setProperty('--vela-z-menu', '99999');
        picker.layer.style.setProperty('--vela-dur-fast', '120ms');
        picker.layer.style.setProperty('--vela-ease', 'cubic-bezier(0.2, 0, 0, 1)');

        picker.layer.style.position = 'fixed';
        picker.layer.style.zIndex = '99999';
        picker.layer.style.pointerEvents = 'auto';

        // Override position to right-align the popup with the trigger button
        // Extending LEFT over the chart rather than RIGHT over the Watchlist
        picker.position = () => {
          const trigRect = triggerEl.getBoundingClientRect();
          const panelWidth = picker.panel?.offsetWidth || picker.layer.offsetWidth || 290;
          let left = trigRect.right - panelWidth;
          if (left < 8) left = 8;
          const top = trigRect.bottom + 6;

          picker.layer.style.position = 'fixed';
          picker.layer.style.left = `${Math.round(left)}px`;
          picker.layer.style.top = `${Math.round(top)}px`;
          picker.layer.style.zIndex = '99999';
        };

        picker.toggle();
      } else {
        console.warn('[VelaNativeEngine] Native LayoutPicker not found on workspace topbar');
      }
    },
    setSymbol: (sym: string, allCells?: boolean) => {
      const ws = workspaceRef.current;
      if (!ws) return;
      if (allCells || latestPropsRef.current.syncSymbol) {
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        for (const cell of liveCells) {
          if (cell.symbol !== sym) {
            startTimeframeSwitch(cell.id);
            ws.cell?.(cell.id)?.setSymbol(sym);
          }
        }
      } else if (ws.active && ws.active.symbol !== sym) {
        startTimeframeSwitch(ws.active.id);
        ws.active.setSymbol(sym);
      }
      const updatedCells = typeof ws.cells === 'function' ? ws.cells() : [];
      latestPropsRef.current.onVisibleSymbolsChange?.(
        Array.from(new Set(updatedCells.map((c) => c.symbol).filter(Boolean)))
      );
    },
    setTimeframe: (tf: string, allCells?: boolean) => {
      const ws = workspaceRef.current;
      if (!ws) return;
      const isReplaying = Boolean(ws.replay?.state?.active || latestPropsRef.current.isReplayMode);
      const replayTs =
        partialReplayStateRef.current?.canonicalCursorTime ??
        canonicalReplayCursorRef.current ??
        ws.replay?.state?.cursorTime ??
        latestPropsRef.current.replayTimestamp;
      const wasPlaying = Boolean(ws.replay?.state?.playing || latestPropsRef.current.isReplayPlaying);
      const speed = latestPropsRef.current.replaySpeed;
      if (isReplaying) {
        captureNativeReplaySource(ws);
      }

      const performTimeframe = async () => {
        if (allCells || latestPropsRef.current.syncInterval) {
          const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
          for (const cell of liveCells) {
            if (cell.timeframe !== tf) {
              startTimeframeSwitch(cell.id);
              ws.cell?.(cell.id)?.setTimeframe(tf);
            }
          }
        } else if (ws.active && ws.active.timeframe !== tf) {
          startTimeframeSwitch(ws.active.id);
          ws.active.setTimeframe(tf);
        }

        if (isReplaying && typeof replayTs === 'number') {
          restoreNativeReplayAfterSwitch(ws, replayTs, wasPlaying, speed);
        }
      };
      void performTimeframe();
    },
    setChartStyle: (style: string) => {
      const ws = workspaceRef.current;
      if (ws?.active) {
        const velaStyle = style === 'heikin_ashi' ? 'heikinashi' : (style === 'candlestick' ? 'candles' : style);
        ws.active.setPriceStyle(velaStyle);
      }
    },
    getActiveCellInfo: () => {
      const ws = workspaceRef.current;
      if (!ws?.active) return null;
      return {
        id: ws.active.id || 'c1',
        symbol: ws.active.symbol,
        timeframe: ws.active.timeframe,
        priceStyle: ws.active.priceStyle || 'candles',
      };
    },
    getCellInfo: (cellId: string) => {
      const ws = workspaceRef.current;
      const cell = ws?.cell?.(cellId);
      if (!cell) return null;
      return {
        id: cell.id || cellId,
        symbol: cell.symbol,
        timeframe: cell.timeframe,
        priceStyle: cell.priceStyle || 'candles',
      };
    },
    setCellSymbol: (cellId: string, sym: string, allCells?: boolean) => {
      const ws = workspaceRef.current;
      if (!ws) return;
      if (allCells || latestPropsRef.current.syncSymbol) {
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        for (const cell of liveCells) {
          if (cell.symbol !== sym) {
            startTimeframeSwitch(cell.id);
            ws.cell?.(cell.id)?.setSymbol(sym);
          }
        }
        const updatedCells = typeof ws.cells === 'function' ? ws.cells() : [];
        latestPropsRef.current.onVisibleSymbolsChange?.(
          Array.from(new Set(updatedCells.map((c) => c.symbol).filter(Boolean)))
        );
        return;
      }
      const targetCell = ws.cell?.(cellId) ?? (ws.active?.id === cellId ? ws.active : undefined);
      if (targetCell && targetCell.symbol !== sym) {
        const cid = targetCell.id || cellId;
        startTimeframeSwitch(cid);
        targetCell.setSymbol(sym);
      }
      const updatedCells = typeof ws.cells === 'function' ? ws.cells() : [];
      latestPropsRef.current.onVisibleSymbolsChange?.(
        Array.from(new Set(updatedCells.map((c) => c.symbol).filter(Boolean)))
      );
    },
    setCellTimeframe: async (cellId: string, tf: string, allCells?: boolean) => {
      const ws = workspaceRef.current;
      if (!ws) return;
      const isReplaying = Boolean(ws.replay?.state?.active || latestPropsRef.current.isReplayMode);
      const replayTs =
        partialReplayStateRef.current?.canonicalCursorTime ??
        canonicalReplayCursorRef.current ??
        ws.replay?.state?.cursorTime ??
        latestPropsRef.current.replayTimestamp;
      const wasPlaying = Boolean(ws.replay?.state?.playing || latestPropsRef.current.isReplayPlaying);
      const speed = latestPropsRef.current.replaySpeed;
      if (isReplaying) {
        captureNativeReplaySource(ws);
      }

      if (allCells || latestPropsRef.current.syncInterval) {
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        for (const cell of liveCells) {
          if (cell.timeframe !== tf) {
            startTimeframeSwitch(cell.id);
            ws.cell?.(cell.id)?.setTimeframe(tf);
          }
        }
      } else {
        const targetCell = ws.cell?.(cellId) ?? (ws.active?.id === cellId ? ws.active : undefined);
        if (targetCell && targetCell.timeframe !== tf) {
          const cid = targetCell.id || cellId;
          startTimeframeSwitch(cid);
          targetCell.setTimeframe(tf);
        }
      }

      if (isReplaying && typeof replayTs === 'number') {
        restoreNativeReplayAfterSwitch(ws, replayTs, wasPlaying, speed);
      }
    },
    setCellChartStyle: (cellId: string, style: string, allCells?: boolean) => {
      const ws = workspaceRef.current;
      if (!ws) return;
      const velaStyle = style === 'heikin_ashi' ? 'heikinashi' : (style === 'candlestick' ? 'candles' : style);
      if (allCells) {
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        for (const cell of liveCells) {
          ws.cell?.(cell.id)?.setPriceStyle(velaStyle);
        }
        return;
      }
      const targetCell = ws.cell?.(cellId) ?? (ws.active?.id === cellId ? ws.active : undefined);
      targetCell?.setPriceStyle(velaStyle);
    },
    setDrawingTool: (tool: string | null) => {
      try {
        const ws = workspaceRef.current;
        const activeCell = ws ? ((ws as any).activeId ? (ws as any).cellsById?.get((ws as any).activeId) : null) ?? ws.active : null;
        if (activeCell?.chart?.drawings?.setTool) {
          activeCell.chart.drawings.setTool(tool);
        }
      } catch (err) {
        /* ignore if active cell is not ready yet */
      }
    },
    setLayout: (layoutId: string) => {
      const ws = workspaceRef.current;
      if (ws) {
        ws.setLayout(layoutId);
      }
    },
    getConfig: () => {
      const ws = workspaceRef.current;
      const activeCell = ws?.active;
      const nativeR = (activeCell?.chart as unknown as { renderer?: { getConfig?: () => ChartConfig } })?.renderer;
      if (typeof nativeR?.getConfig === 'function') {
        return nativeR.getConfig();
      }
      return null;
    },
    applyConfig: (config: DeepPartial<ChartConfig>, allCells: boolean = true, extras?: VelaCanvasExtras) => {
      const ws = workspaceRef.current;
      if (!ws) return;

      let effectiveZone: string | undefined;
      let hourCycle: 'h12' | 'h23' | undefined;

      if (
        config.timeScale?.timezone ||
        extras?.userTimezoneLabel ||
        extras?.brokerTimezoneLabel ||
        extras?.brokerTimezoneMode ||
        extras?.autoDetectedBrokerTimezone ||
        extras?.timezoneAdjustmentEnabled !== undefined
      ) {
        effectiveZone = resolveEffectiveTimezone({
          timezoneAdjustmentEnabled: extras?.timezoneAdjustmentEnabled,
          brokerTimezoneLabel: extras?.brokerTimezoneLabel,
          userTimezoneLabel: extras?.userTimezoneLabel || config.timeScale?.timezone,
          brokerTimezoneMode: extras?.brokerTimezoneMode,
          autoDetectedBrokerTimezone: extras?.autoDetectedBrokerTimezone,
        });
        (ws as any).setTimezone?.(effectiveZone);
      }
      if (extras?.timeFormat) {
        hourCycle = extras.timeFormat === '12h' ? 'h12' : 'h23';
        (ws as any).setLocale?.({ hourCycle });
      }

      const applyToRenderer = (renderer: any, cellChart?: any) => {
        if (!renderer) return;
        renderer.applyConfig?.(config);
        if (hourCycle && cellChart?.setLocale) {
          try {
            cellChart.setLocale({ hourCycle });
          } catch {
            /* ignore */
          }
        }
        if (effectiveZone) {
          renderer.set?.('timezone', effectiveZone);
        }
        if (extras) {
          if (
            extras.backgroundType !== undefined ||
            extras.backgroundGradientStop !== undefined ||
            extras.backgroundImageId !== undefined ||
            extras.backgroundImageUrl !== undefined ||
            extras.backgroundImageKind !== undefined ||
            extras.backgroundImageOpacity !== undefined ||
            extras.backgroundImageBlur !== undefined ||
            extras.backgroundImageTintColor !== undefined ||
            extras.backgroundImageTintOpacity !== undefined ||
            config.layout?.background
          ) {
            const bgType = extras.backgroundType ?? 'Solid';
            const bgPrimary = config.layout?.background;
            applyVelaBackground(
              renderer,
              bgType,
              bgPrimary,
              extras.backgroundGradientStop,
              containerRef.current,
              extractCustomMediaFromSources(extras)
            );
          }
          applyCrosshairSettings(renderer, config, extras);
          applyScaleSettings(renderer, config, extras);
          applyTimezoneSettings(renderer, config, extras);
        } else {
          if (config.layout?.background) {
            applyVelaBackground(renderer, 'Solid', config.layout.background, undefined, containerRef.current);
          }
          if (config.crosshair) {
            applyCrosshairSettings(renderer, config);
          }
          if (config.priceScale) {
            applyScaleSettings(renderer, config);
          }
          applyTimezoneSettings(renderer, config);
        }
      };

      if (allCells) {
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        for (const cellInfo of liveCells) {
          const c = ws.cell?.(cellInfo.id);
          applyToRenderer((c?.chart as any)?.renderer, c?.chart);
        }
      } else {
        applyToRenderer((ws.active?.chart as any)?.renderer, ws.active?.chart);
      }
    },
    replayStart: async (from: number, cellId?: string) => {
      await executeAnimatedReplayCut(from, cellId);
    },
    replayStep: () => {
      const ws = workspaceRef.current;
      if (!ws?.replay) return false;
      return Boolean(ws.replay.step());
    },
    replayStepBackward: () => {
      const ws = workspaceRef.current;
      if (!ws?.replay) return false;
      const activeCell = ws.active ?? (typeof ws.cells === 'function' ? ws.cells()[0] : null);
      if (!activeCell) return false;
      const renderer = getNativeRenderer((activeCell as any).chart);
      const coords = renderer?.coords;
      if (coords && coords.barCount > 1) {
        const prevBarTime = coords.logicalToTime(coords.barCount - 2);
        if (typeof prevBarTime === 'number') {
          console.log(`[VelaReplay] Stepping backward to ${prevBarTime} (barCount was ${coords.barCount})`);
          void executeAnimatedReplayCut(prevBarTime, activeCell.id);
          return true;
        }
      }
      return false;
    },
    replayPlay: (intervalMs?: number) => {
      const ws = workspaceRef.current;
      if (!ws?.replay) return;
      console.log(`[VelaReplay] Playing workspace replay at interval ${intervalMs}ms`);
      ws.replay.play(intervalMs);
    },
    replayPause: () => {
      const ws = workspaceRef.current;
      if (!ws?.replay) return;
      console.log('[VelaReplay] Pausing workspace replay');
      ws.replay.pause();
    },
    replayStop: () => {
      executeAnimatedReplayStop();
    },
    getReplayState: () => {
      return workspaceRef.current?.replay?.state ?? null;
    },
    getReplayBounds: () => {
      const ws = workspaceRef.current;
      const bounds = ws?.replay?.bounds;
      if (bounds && typeof bounds.first === 'number' && typeof bounds.last === 'number') {
        return { first: bounds.first, last: bounds.last };
      }
      return null;
    },
    resetView: (overrideRatio?: number) => {
      const ws = workspaceRef.current;
      const liveCells = typeof ws?.cells === 'function' ? ws.cells() : [];
      const targetCells = liveCells.length > 0 ? liveCells : (ws?.active ? [ws.active] : []);
      const currentReplayTime = ws?.replay?.state?.active
        ? (ws.replay.state.cursorTime ?? latestPropsRef.current.replayTimestamp)
        : (latestPropsRef.current.isReplayMode ? latestPropsRef.current.replayTimestamp : null);
      for (const cell of targetCells) {
        const cChart = (cell as any).chart;
        if (cChart) {
          performResetView(
            cChart,
            containerRef.current?.clientWidth || 800,
            overrideRatio ?? latestPropsRef.current.resetViewOffsetRatio ?? 0.75,
            currentReplayTime,
            cell.id,
            false
          );
        }
      }
    },
    getActiveChart: (): VelaChartInstanceLike | null => {
      try {
        const ws = workspaceRef.current;
        if (!ws) return null;
        const activeCell = (ws as any).activeId ? (ws as any).cellsById?.get((ws as any).activeId) : ws.active;
        return (activeCell?.chart as unknown as VelaChartInstanceLike) ?? null;
      } catch {
        return null;
      }
    },
    getChartEntries: () => {
      try {
        const ws = workspaceRef.current;
        if (!ws) return [];
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        const targetCells = liveCells.length > 0 ? liveCells : ws.active ? [ws.active] : [];
        const entries: Array<{ element: HTMLElement; chart: VelaChartInstanceLike | null }> = [];
        for (const cell of targetCells) {
          const host = (cell as any)?.host as HTMLElement | undefined;
          const chart = ((cell as any)?.chart as VelaChartInstanceLike | undefined) ?? null;
          if (host) {
            entries.push({ element: host, chart });
          }
        }
        return entries;
      } catch {
        return [];
      }
    },
    updateFormingBar: (bar: OHLCV) => {
      try {
        const ws = workspaceRef.current;
        const activeCell = ws?.active ?? (typeof ws?.cells === 'function' ? ws.cells()[0] : null);
        const activeChart = (activeCell as any)?.chart;
        if (!activeChart) return;
        const orchestrator = (activeChart as any).orchestrator;
        const existingBars = orchestrator?.bars ?? (activeChart as any).scene?.bars;
        const nextBar = alignLiveBarWithPreviousClose(bar, existingBars);
        if (orchestrator && typeof orchestrator.applyBar === 'function') {
          orchestrator.applyBar(nextBar, true);
          return;
        }
        const renderer = getNativeRenderer(activeChart);
        if (renderer && typeof (renderer as any).updateBar === 'function') {
          (renderer as any).updateBar(nextBar);
        }
      } catch {
        // ignore updateFormingBar errors during teardown
      }
    },
    updateCellFormingBar: (cellId: string, bar: OHLCV) => {
      try {
        const ws = workspaceRef.current;
        const targetCell = ws?.cell?.(cellId);
        const targetChart = (targetCell as any)?.chart;
        if (!targetChart) {
          return;
        }
        const orchestrator = (targetChart as any).orchestrator;
        const existingBars = orchestrator?.bars ?? (targetChart as any).scene?.bars;
        const nextBar = alignLiveBarWithPreviousClose(bar, existingBars);
        if (orchestrator && typeof orchestrator.applyBar === 'function') {
          orchestrator.applyBar(nextBar, true);
          return;
        }
        const renderer = getNativeRenderer(targetChart);
        if (renderer && typeof (renderer as any).updateBar === 'function') {
          (renderer as any).updateBar(nextBar);
        }
      } catch {
        // ignore updateCellFormingBar errors during teardown
      }
    },
    applyCellVerifiedDataset: (cellId: string, handoff: Mt5ChartDatasetHandoff) => {
      verifiedCellHandoffRef.current.set(cellId, handoff);
      rawBarsByCellRef.current.delete(cellId);
      const ws = workspaceRef.current;
      const targetCell = ws?.cell?.(cellId);
      if (!targetCell) return;
      const cellTf = TimeframeService.resolve(targetCell.timeframe || '')?.canonical_id || targetCell.timeframe;
      const handoffTf = TimeframeService.resolve(handoff.timeframe || '')?.canonical_id || handoff.timeframe;
      if (targetCell.symbol === handoff.symbol && cellTf === handoffTf) {
        clearExhaustedHistory(handoff.symbol, handoffTf);
        const cellCast = targetCell as unknown as {
          state?: { bars?: number };
          inner?: { setMarket?: (opts: { bars?: number; data?: OHLCV[] }) => Promise<void> };
        };
        const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
        const prep = validateAndPrepareVelaDataset(handoff, brokerTz);
        if (prep.bars.length > 0 && typeof cellCast.inner?.setMarket === 'function') {
          const seq = (verifiedApplySeqRef.current.get(cellId) ?? 0) + 1;
          verifiedApplySeqRef.current.set(cellId, seq);

          const inFlightEpoch = viewportAnchorRef.current.getActiveEpoch(cellId);
          const inFlightCaptured =
            inFlightEpoch !== null
              ? viewportAnchorRef.current.getCapturedViewport(cellId, inFlightEpoch)
              : null;
          const retained = viewportAnchorRef.current.getRetainedAnchor(cellId);
          const switchEpochAtStart = inFlightEpoch ?? retained?.epoch ?? null;
          const anchorToPreserve =
            inFlightCaptured ??
            (retained && !retained.authoritativeApplied ? retained.viewport : null) ??
            captureCellViewport(cellId) ??
            retained?.viewport ??
            null;

          const prevCoords = getNativeRenderer(targetCell.chart)?.coords;
          const prevBarCount = prevCoords?.barCount ?? 0;
          const prevReplayTs = latestPropsRef.current.isReplayMode
            ? (ws?.replay?.state?.cursorTime ?? latestPropsRef.current.replayTimestamp)
            : null;
          const prevRefLogical =
            prevCoords && prevBarCount > 0
              ? prevReplayTs != null && typeof prevCoords.timeToLogical === 'function'
                ? Math.max(0, Math.min(prevBarCount - 1, prevCoords.timeToLogical(prevReplayTs)))
                : prevBarCount - 1
              : -1;
          const wasNearLatestBeforeUpdate =
            !prevCoords ||
            prevBarCount <= 0 ||
            prevCoords.width <= 0 ||
            prevCoords.logicalToX(prevRefLogical) <= prevCoords.width + prevCoords.pxPerBar() * 4;

          applyingVerifiedDatasetRef.current.add(cellId);
          return cellCast.inner.setMarket({ data: prep.bars as OHLCV[] }).then(
            () => {
              clearInlineMarketData(cellCast.inner);
              registerVelaPositionLayerContext(targetCell.chart ?? cellCast.inner, {
                symbol: prep.symbol,
                mintick: prep.mintick,
                pricescale: prep.pricescale,
              });
              registerVelaLineEnhancements(targetCell.chart ?? cellCast.inner);
              registerVelaSettingsDialogStyler(targetCell.chart ?? cellCast.inner);
              registerVelaFloatingToolbarStyler(targetCell.chart ?? cellCast.inner);
              const isLatestApply = verifiedApplySeqRef.current.get(cellId) === seq;
              if (isLatestApply) {
                applyingVerifiedDatasetRef.current.delete(cellId);
              }
              const currentActiveEpoch = viewportAnchorRef.current.getActiveEpoch(cellId);
              const stillSwitching = viewportAnchorRef.current.isSwitching(cellId);
              const supersededByNewSwitch =
                currentActiveEpoch !== null && currentActiveEpoch !== switchEpochAtStart;
              const updatedChart = workspaceRef.current?.cell?.(cellId)?.chart;
              if (!isLatestApply || supersededByNewSwitch) {
                return;
              }
              if (updatedChart && !stillSwitching) {
                const ratio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
                const replayTs = latestPropsRef.current.isReplayMode
                  ? (ws?.replay?.state?.cursorTime ?? latestPropsRef.current.replayTimestamp)
                  : null;
                if (anchorToPreserve) {
                  restoreCellViewport(updatedChart, anchorToPreserve);
                  viewportAnchorRef.current.markAuthoritativeApplied(
                    cellId,
                    switchEpochAtStart ?? undefined
                  );
                }
                // After any non-live-feed data update (first load, reload, refresh, import),
                // verify the last candle sits at its expected reset-view position unless user was scrolled far back in history.
                const verifyResetPosition = (framesRemaining: number) => {
                  if (verifiedApplySeqRef.current.get(cellId) !== seq) return;
                  if (viewportAnchorRef.current.isSwitching(cellId)) return;
                  const rChart = workspaceRef.current?.cell?.(cellId)?.chart ?? updatedChart;
                  const nr = getNativeRenderer(rChart);
                  const coords = nr?.coords;
                  if (coords && coords.barCount > 0 && coords.width > 0) {
                    const refLogical =
                      replayTs != null && typeof coords.timeToLogical === 'function'
                        ? Math.max(0, Math.min(coords.barCount - 1, coords.timeToLogical(replayTs)))
                        : coords.barCount - 1;
                    const refX = coords.logicalToX(refLogical);
                    const expectedX = coords.width * ratio;
                    if (wasNearLatestBeforeUpdate && Math.abs(refX - expectedX) > 3) {
                      performResetView(rChart, coords.width, ratio, replayTs, cellId, true);
                    }
                  }
                  if (framesRemaining > 0) {
                    requestAnimationFrame(() => verifyResetPosition(framesRemaining - 1));
                  }
                };
                requestAnimationFrame(() => verifyResetPosition(1));
              }
            },
            () => {
              if (verifiedApplySeqRef.current.get(cellId) === seq) {
                applyingVerifiedDatasetRef.current.delete(cellId);
              }
            }
          );
        }
        const barsCount = Math.max(
          latestPropsRef.current.chartSettings?.barsToFetch ?? 5000,
          handoff.candles.length
        );
        if (cellCast.state) {
          cellCast.state.bars = barsCount;
        }
        return cellCast.inner?.setMarket?.({ bars: barsCount });
      }
    },
  }), [themeMode]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let destroyed = false;
    let resizeObserver: ResizeObserver | null = null;
    const unsubscribers: Array<() => void> = [];
    const cellOpTracker = new Map<string, number>();

    const wireChartResetInterceptors = (cellChart: any, cellId: string) => {
      const r = getNativeRenderer(cellChart);
      if (!r || (r as any)._fxResetIntercepted) return;
      (r as any)._fxResetIntercepted = true;

      const getReplayTime = () => {
        const ws = workspaceRef.current;
        return ws?.replay?.state?.active
          ? (ws.replay.state.cursorTime ?? latestPropsRef.current.replayTimestamp)
          : (latestPropsRef.current.isReplayMode ? latestPropsRef.current.replayTimestamp : null);
      };

      const isCellSwitchingTf = () =>
        viewportAnchorRef.current.isSwitching(cellId) ||
        applyingVerifiedDatasetRef.current.has(cellId) ||
        (cellId === 'active' && applyingVerifiedDatasetRef.current.size > 0);

      r.scrollToRealtime = () => {
        if (isCellSwitchingTf()) {
          return;
        }
        performResetView(
          cellChart,
          containerRef.current?.clientWidth || 800,
          latestPropsRef.current.resetViewOffsetRatio,
          getReplayTime(),
          cellId,
          false
        );
      };
      r.resetView = () => {
        performResetView(
          cellChart,
          containerRef.current?.clientWidth || 800,
          latestPropsRef.current.resetViewOffsetRatio,
          getReplayTime(),
          cellId,
          false
        );
      };
      r.reframeKeepZoom = () => {
        if (isTransitioningRef.current || isCellSwitchingTf()) {
          return;
        }
        performResetView(
          cellChart,
          containerRef.current?.clientWidth || 800,
          latestPropsRef.current.resetViewOffsetRatio,
          getReplayTime(),
          cellId,
          true
        );
      };

      const cleanupBackfill = installLeftEdgeBackfillOnChart(
        cellChart,
        () => {
          const ws = workspaceRef.current;
          const cell = ws?.cell?.(cellId);
          if (!cell?.symbol || !cell?.timeframe) return null;
          return {
            symbol: cell.symbol,
            timeframe: cell.timeframe,
            brokerTimezone: resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings),
            isReplayMode: Boolean(ws?.replay?.state?.active || latestPropsRef.current.isReplayMode),
          };
        },
        {
          onBarsPrepended: (sym, tf, bars) => {
            const ws = workspaceRef.current;
            const cells = typeof ws?.cells === 'function' ? ws.cells() : [];
            const targetKey = makeBackfillPairKey(sym, tf);
            for (const sibling of cells) {
              if (!sibling || sibling.id === cellId || !sibling.chart || !sibling.symbol || !sibling.timeframe) continue;
              if (makeBackfillPairKey(sibling.symbol, sibling.timeframe) === targetKey) {
                applyPrependedBarsToChart(sibling.chart, bars);
              }
            }
          },
        }
      );
      unsubscribers.push(cleanupBackfill);
    };

    let initialResetViewApplied = false;
    const applyInitialResetViewWhenReady = () => {
      if (destroyed) return;
      const ws = workspaceRef.current;
      if (!ws) return;
      const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
      const targetCells = liveCells.length > 0 ? liveCells : (ws.active ? [ws.active] : []);
      if (targetCells.length === 0) return;

      let applied = false;
      for (const cell of targetCells) {
        const cChart = (cell as any)?.chart ?? ws.cell?.(cell.id)?.chart;
        if (!cChart) continue;
        wireChartResetInterceptors(cChart, cell.id);
        const renderer = getNativeRenderer(cChart);
        const coords = renderer?.coords;
        const currentWidth = container.clientWidth || coords?.width || 0;
        if (coords && coords.barCount > 0 && currentWidth > 0 && !viewportAnchorRef.current.isSwitching(cell.id)) {
          const ratio = latestPropsRef.current.resetViewOffsetRatio;
          const replayTs = latestPropsRef.current.isReplayMode
            ? (ws.replay?.state?.cursorTime ?? latestPropsRef.current.replayTimestamp)
            : null;
          performResetView(cChart, currentWidth, ratio, replayTs, cell.id, false);
          applied = true;
        }
      }
      if (applied) {
        initialResetViewApplied = true;
      }
    };

    // Inject dynamic loader styles if not already present
    if (typeof document !== 'undefined' && !document.getElementById('vela-native-loader-styles')) {
      const styleEl = document.createElement('style');
      styleEl.id = 'vela-native-loader-styles';
      styleEl.textContent = `
        @keyframes velaBounce {
          0%, 80%, 100% { transform: scale(0); opacity: 0.35; }
          40% { transform: scale(1); opacity: 1; }
        }
        @keyframes velaIndeterminate {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }
        .vela-ws-grid .vela-cell[data-active='1']::after {
          content: '' !important;
          position: absolute !important;
          inset: 0 !important;
          border: 1.5px solid rgba(129, 140, 248, 0.25) !important;
          border-radius: 3px !important;
          box-shadow: 0 0 8px rgba(165, 180, 252, 0.15) !important;
          pointer-events: none !important;
          z-index: 25 !important;
        }
        .vela-ws-grid .vela-cell:only-child[data-active='1']::after {
          display: none !important;
        }
      `;
      document.head.appendChild(styleEl);
    }

    const updateCellLoading = (
      cellId: string,
      loading: boolean,
      message?: string,
      progress?: number | null,
      version?: number
    ) => {
      if (version !== undefined) {
        const currentVer = cellOpTracker.get(cellId) || 0;
        if (version < currentVer) {
          return;
        }
      }

      const ws = workspaceRef.current;
      const cell = ws?.cell?.(cellId);
      const cellHost = (cell as unknown as { host?: HTMLElement })?.host;
      if (!cellHost) return;

      let loader = cellHost.querySelector('.vela-native-cell-loader') as HTMLElement | null;
      if (loading) {
        if (!loader) {
          loader = document.createElement('div');
          loader.className = 'vela-native-cell-loader';
          loader.style.cssText = `
            position: absolute;
            inset: 0;
            z-index: 35;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 12px;
            background: rgba(10, 14, 23, 0.72);
            backdrop-filter: blur(4px);
            -webkit-backdrop-filter: blur(4px);
            pointer-events: none;
            padding: 16px;
            text-align: center;
            box-sizing: border-box;
          `;
          cellHost.appendChild(loader);
        }

        const displayMsg = message || 'Loading chart data...';
        const hasProgress = typeof progress === 'number' && progress >= 0 && progress <= 100;
        loader.innerHTML = `
          <div style="display: flex; gap: 6px; align-items: center; margin-bottom: 2px;">
            <span style="width: 7px; height: 7px; background-color: #6366f1; border-radius: 50%; display: inline-block; animation: velaBounce 1.2s infinite ease-in-out; animation-delay: -0.32s;"></span>
            <span style="width: 7px; height: 7px; background-color: #6366f1; border-radius: 50%; display: inline-block; animation: velaBounce 1.2s infinite ease-in-out; animation-delay: -0.16s;"></span>
            <span style="width: 7px; height: 7px; background-color: #6366f1; border-radius: 50%; display: inline-block; animation: velaBounce 1.2s infinite ease-in-out;"></span>
          </div>
          <span style="font-size: 12px; font-weight: 500; color: #f1f5f9; letter-spacing: 0.01em; text-shadow: 0 1px 2px rgba(0,0,0,0.6);">${displayMsg}</span>
          <div style="width: 140px; max-width: 80%; height: 3px; background: rgba(255,255,255,0.12); border-radius: 2px; overflow: hidden; margin-top: 2px;">
            <div style="height: 100%; background: #6366f1; border-radius: 2px; transition: width 0.25s ease; ${
              hasProgress
                ? `width: ${progress}%;`
                : 'width: 45%; animation: velaIndeterminate 1.4s infinite linear;'
            }"></div>
          </div>
        `;

        // Extended safety auto-dismiss timeout (8s) so no loader ever hangs permanently
        const currentTimer = (loader as unknown as { _safetyTimer?: ReturnType<typeof setTimeout> })._safetyTimer;
        if (currentTimer) clearTimeout(currentTimer);
        (loader as unknown as { _safetyTimer?: ReturnType<typeof setTimeout> })._safetyTimer = setTimeout(() => {
          loader?.remove();
        }, 8000);
      } else {
        if (loader) {
          const currentTimer = (loader as unknown as { _safetyTimer?: ReturnType<typeof setTimeout> })._safetyTimer;
          if (currentTimer) clearTimeout(currentTimer);
          loader.remove();
        }
      }
    };

    const clearCellAndLifecycle = (
      ticker: string,
      tf: string,
      importId?: string,
      version?: number
    ) => {
      const ws = workspaceRef.current;
      if (ws) {
        // Clear matching live cells
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        if (liveCells && liveCells.length > 0) {
          for (const cell of liveCells) {
            const cellId = (cell as unknown as { id?: string }).id;
            if (cellId && (cell.symbol === ticker || !cell.symbol)) {
              updateCellLoading(cellId, false, undefined, undefined, version);
            }
          }
        }
        // Always sweep all possible cell IDs c1 through c16
        for (let i = 1; i <= 16; i++) {
          const cellId = `c${i}`;
          const cell = ws.cell?.(cellId);
          if (cell && (cell.symbol === ticker || !cell.symbol)) {
            updateCellLoading(cellId, false, undefined, undefined, version);
          }
        }
      }

      // Clean up any lingering loaders in DOM
      const activeLoaders = containerRef.current?.querySelectorAll('.vela-native-cell-loader');
      activeLoaders?.forEach((el) => {
        el.remove();
      });

      chartOperationCoordinator.clearAutoRefreshOverlay();

      const liveCellsForEvent = typeof ws?.cells === 'function' ? ws.cells() : [];
      const matchingCellIds = liveCellsForEvent
        .filter((c) => c.symbol === ticker || !c.symbol)
        .map((c) => c.id);
      const emitCellIds = matchingCellIds.length > 0 ? matchingCellIds : [ws?.active?.id || 'c1'];
      for (const cid of emitCellIds) {
        latestPropsRef.current.onChartLifecycleChange?.({
          slotIndex: 0,
          cellId: cid,
          datasetKey: `${ticker}::${tf}`,
          importId: importId || `bars_${Date.now()}`,
          status: 'ready',
          error: null,
        });
      }

      applyInitialResetViewWhenReady();
      setTimeout(applyInitialResetViewWhenReady, 100);
      setTimeout(applyInitialResetViewWhenReady, 250);

      // Wire reset point intercepts on cells so explicit reset view requests use calibrated positioning
      const wireResetInterceptorsToMatchingCells = () => {
        const liveCells = typeof ws?.cells === 'function' ? ws.cells() : [];
        for (const cell of liveCells) {
          if (cell.symbol === ticker || !cell.symbol) {
            const cChart = (cell as any)?.chart ?? ws?.cell?.(cell.id)?.chart;
            if (cChart) {
              wireChartResetInterceptors(cChart, cell.id);
            }
          }
        }
      };
      wireResetInterceptorsToMatchingCells();
      setTimeout(wireResetInterceptorsToMatchingCells, 50);
      setTimeout(wireResetInterceptorsToMatchingCells, 200);
    };

    const initialize = async () => {
      // 1. Wait until container has valid non-zero geometry
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        await Promise.race([
          new Promise<void>((resolve) => {
            resizeObserver = new ResizeObserver((entries) => {
              for (const entry of entries) {
                if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
                  resizeObserver?.disconnect();
                  resolve();
                  break;
                }
              }
            });
            resizeObserver.observe(container);
          }),
          new Promise<void>((resolve) => setTimeout(resolve, 150)),
        ]);
        resizeObserver?.disconnect();
      }

      if (destroyed || !containerRef.current) return;

      const seedSymbol = latestPropsRef.current.activeSymbol || 'EURUSD';
      const seedTimeframe = latestPropsRef.current.activeTimeframe || '15m';

      console.info(`[VelaNativeEngine] Initializing native VelaWorkspace seeded with ${seedSymbol} (${seedTimeframe})`);

      let cachedSymbolsList: Array<{ ticker: string; prefix: string; description: string; type: string }> | null = null;

      // 2. DataProvider connecting every Vela chart cell to SQLite & MT5
      const dataProvider = {
        info() {
          return {
            name: 'fxfreeplay',
            displayName: 'FX Freeplay SQLite',
            capabilities: {
              enumerate: true,
              stream: false,
              symbolInfo: true,
            },
            supportedTimeframes: ['1', '3', '5', '15', '30', '60', '240', '1D', '1W', '1M'],
          };
        },

        async listSymbols() {
          if (cachedSymbolsList && cachedSymbolsList.length > 0) {
            return cachedSymbolsList;
          }
          try {
            const api = window.mt5DataAPI;
            if (api?.searchSymbolCatalog) {
              const res = await api.searchSymbolCatalog({}) as {
                ok?: boolean;
                symbols?: Array<{ symbol: string; description?: string }>;
              };
              if (res?.ok && Array.isArray(res.symbols) && res.symbols.length > 0) {
                cachedSymbolsList = res.symbols.map((s) => ({
                  ticker: s.symbol,
                  prefix: 'FX',
                  description: s.description || s.symbol,
                  type: 'forex',
                }));
                return cachedSymbolsList;
              }
            }
          } catch (err) {
            console.warn('[VelaNativeEngine] listSymbols error:', err);
          }
          return [
            { ticker: seedSymbol, prefix: 'FX', description: seedSymbol, type: 'forex' },
            { ticker: 'EURUSD', prefix: 'FX', description: 'EURUSD', type: 'forex' },
            { ticker: 'GBPJPY', prefix: 'FX', description: 'GBPJPY', type: 'forex' },
          ];
        },

        async getSymbolInfo(ticker: string) {
          return {
            ticker,
            name: ticker,
            description: ticker,
            type: 'forex',
            mintick: 0.00001,
            pricescale: 100000,
          };
        },

        async getBars(
          ticker: string,
          timeframe: string,
          range?: { limit?: number; from?: number; to?: number }
        ): Promise<OHLCV[]> {
          const resolved = TimeframeService.resolve(timeframe);
          const canonicalTf = resolved.canonical_id || timeframe;

          // Sub-timeframe / range queries (e.g. Magnifier tool DrawingSeriesService) must not
          // mutate active cell loading state, op versions, or viewport anchors.
          if (typeof range?.from === 'number' && typeof range?.to === 'number') {
            return fetchVelaRangeBars({
              symbol: ticker,
              timeframe: canonicalTf,
              fromMs: range.from,
              toMs: range.to,
              brokerTimezone: resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings),
              getInMemoryHandoff: latestPropsRef.current.getInMemoryHandoff,
            });
          }

          // Identify matching cell IDs (prefer exact symbol+timeframe match to avoid cross-cell version collisions)
          const ws = workspaceRef.current;
          const liveCells = typeof ws?.cells === 'function' ? ws.cells() : [];
          const exactMatches = liveCells.filter(
            (c) => c.symbol === ticker && (!c.timeframe || c.timeframe === canonicalTf || c.timeframe === timeframe)
          );
          const matchingCells = exactMatches.length > 0 ? exactMatches : liveCells.filter((c) => c.symbol === ticker);
          const targetCellIds = matchingCells.length > 0
            ? matchingCells.map((c) => c.id)
            : [ws?.active?.id || 'c1'];

          const opVersions = new Map<string, number>();
          for (const cid of targetCellIds) {
            const ver = (cellOpTracker.get(cid) || 0) + 1;
            cellOpTracker.set(cid, ver);
            opVersions.set(cid, ver);
            updateCellLoading(cid, true, `Loading ${ticker} (${canonicalTf})...`, null, ver);
            latestPropsRef.current.onChartLifecycleChange?.({
              slotIndex: 0,
              cellId: cid,
              datasetKey: `${ticker}::${canonicalTf}`,
              importId: '',
              status: 'initializing',
              error: null,
            });
          }

          const isCellStillCurrent = (cid: string) => {
            if (destroyed) return false;
            const currentWs = workspaceRef.current;
            if (!currentWs?.cell?.(cid)) return false;
            return cellOpTracker.get(cid) === opVersions.get(cid);
          };

          const dismissMatchingLoaders = () => {
            for (const cid of targetCellIds) {
              if (!isCellStillCurrent(cid)) continue;
              const ver = opVersions.get(cid);
              updateCellLoading(cid, false, undefined, undefined, ver);
            }
          };

          const reportReadyAll = (importId: string) => {
            const activeTargetIds = targetCellIds.filter(isCellStillCurrent);
            if (activeTargetIds.length === 0) return;
            clearCellAndLifecycle(ticker, canonicalTf, importId);
            for (const cid of activeTargetIds) {
              latestPropsRef.current.onChartLifecycleChange?.({
                slotIndex: 0,
                cellId: cid,
                datasetKey: `${ticker}::${canonicalTf}`,
                importId,
                status: 'ready',
                error: null,
              });
            }
          };

          const completeTimeframeSwitchViewport = (expectedBars?: { barCount: number; lastTime?: number }) => {
            const cellEpochs: Array<{ cid: string; epoch: number }> = [];
            for (const cid of targetCellIds) {
              const epoch = viewportAnchorRef.current.getActiveEpoch(cid);
              if (epoch !== null && viewportAnchorRef.current.markDatasetApplied(cid, epoch)) {
                cellEpochs.push({ cid, epoch });
              }
            }
            if (cellEpochs.length === 0) return;

            const scheduleFrame =
              typeof requestAnimationFrame === 'function'
                ? requestAnimationFrame
                : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0);

            const applyAnchoredReset = (
              cid: string,
              cellChart: any,
              captured: CapturedViewportState | null,
              fallbackWidth: number,
              enforceImmediately: boolean
            ) => {
              const currentWs = workspaceRef.current;
              const ratio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
              const replayTs = currentWs?.replay?.state?.active
                ? (currentWs.replay.state.cursorTime ?? latestPropsRef.current.replayTimestamp)
                : (latestPropsRef.current.isReplayMode ? latestPropsRef.current.replayTimestamp : null);
              const capturedScrolledFarBack =
                captured != null && captured.ratio === null && captured.rightOffset < -4;

              if (captured && restoreCellViewport(cellChart, captured)) {
                if (capturedScrolledFarBack) return;
                const nr = getNativeRenderer(cellChart);
                const cCoords = nr?.coords;
                if (cCoords && cCoords.barCount > 0 && cCoords.width > 0) {
                  const refLogical =
                    replayTs != null && typeof cCoords.timeToLogical === 'function'
                      ? Math.max(0, Math.min(cCoords.barCount - 1, cCoords.timeToLogical(replayTs)))
                      : cCoords.barCount - 1;
                  const refX = cCoords.logicalToX(refLogical);
                  const expectedX = cCoords.width * ratio;
                  const wasScrolledFarBack = refX > cCoords.width + cCoords.pxPerBar() * 4;
                  if (!wasScrolledFarBack && Math.abs(refX - expectedX) > 3) {
                    performResetView(
                      cellChart,
                      cCoords.width || fallbackWidth,
                      ratio,
                      replayTs,
                      cid,
                      enforceImmediately
                    );
                  }
                }
                return;
              }
              performResetView(
                cellChart,
                fallbackWidth,
                ratio,
                replayTs,
                cid,
                enforceImmediately
              );
            };

            const verifyAfterAnchor = (cid: string, epoch: number, framesRemaining: number) => {
              if (destroyed || !isCellStillCurrent(cid)) return;
              // Do not fight a newer timeframe switch started after this anchor finished.
              const activeEpoch = viewportAnchorRef.current.getActiveEpoch(cid);
              if (activeEpoch !== null && activeEpoch !== epoch) return;
              const retained = viewportAnchorRef.current.getRetainedAnchor(cid);
              const wasScrolledFarBack =
                retained?.viewport != null &&
                retained.viewport.ratio === null &&
                retained.viewport.rightOffset < -4;
              if (!wasScrolledFarBack) {
                const currentWs = workspaceRef.current;
                const cellChart = currentWs?.cell?.(cid)?.chart;
                const coords = cellChart ? getNativeRenderer(cellChart)?.coords : null;
                if (cellChart && coords && coords.barCount > 0 && coords.width > 0) {
                  const ratio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
                  const replayTs = currentWs?.replay?.state?.active
                    ? (currentWs.replay.state.cursorTime ?? latestPropsRef.current.replayTimestamp)
                    : (latestPropsRef.current.isReplayMode ? latestPropsRef.current.replayTimestamp : null);
                  const refLogical =
                    replayTs != null && typeof coords.timeToLogical === 'function'
                      ? Math.max(0, Math.min(coords.barCount - 1, coords.timeToLogical(replayTs)))
                      : coords.barCount - 1;
                  const refX = coords.logicalToX(refLogical);
                  const expectedX = coords.width * ratio;
                  if (Math.abs(refX - expectedX) > 3) {
                    performResetView(
                      cellChart,
                      coords.width || containerRef.current?.clientWidth || 800,
                      ratio,
                      replayTs,
                      cid,
                      true
                    );
                  }
                }
              }
              if (framesRemaining > 0) {
                scheduleFrame(() => verifyAfterAnchor(cid, epoch, framesRemaining - 1));
              }
            };

            const tryAnchorCell = (cid: string, epoch: number, waitFrames = 0) => {
              if (destroyed || !isCellStillCurrent(cid)) {
                viewportAnchorRef.current.cancelSwitch(cid, epoch);
                return;
              }
              if (viewportAnchorRef.current.getActiveEpoch(cid) !== epoch) {
                return;
              }
              const currentWs = workspaceRef.current;
              const cellChart = currentWs?.cell?.(cid)?.chart;
              const renderer = cellChart ? getNativeRenderer(cellChart) : null;
              const coords = renderer?.coords;
              const hasGeometry = Boolean(
                cellChart && coords && coords.barCount > 0 && coords.width > 0
              );
              const barsArr = (renderer as { bars?: Array<{ time?: number }> } | null)?.bars;
              const lastRenderedTime =
                barsArr && barsArr.length > 0 ? barsArr[barsArr.length - 1]?.time : undefined;
              const matchesExpectedBars =
                !expectedBars ||
                expectedBars.barCount <= 0 ||
                waitFrames >= 60 ||
                (coords?.barCount === expectedBars.barCount &&
                  (expectedBars.lastTime === undefined || lastRenderedTime === expectedBars.lastTime)) ||
                (expectedBars.lastTime !== undefined &&
                  lastRenderedTime === expectedBars.lastTime &&
                  Math.abs((coords?.barCount ?? 0) - expectedBars.barCount) <= 2);
              const isLayoutReady = hasGeometry && matchesExpectedBars;

              const outcome = viewportAnchorRef.current.tryCompleteAnchor(
                cid,
                epoch,
                isLayoutReady,
                (captured) => {
                  const fallbackWidth = coords?.width || containerRef.current?.clientWidth || 800;
                  applyAnchoredReset(cid, cellChart, captured, fallbackWidth, true);
                  // Guard against a trailing async setData/reframeKeepZoom snapping back to margins.right.
                  scheduleFrame(() => verifyAfterAnchor(cid, epoch, 2));
                }
              );

              if (outcome === 'waiting') {
                scheduleFrame(() => tryAnchorCell(cid, epoch, waitFrames + 1));
              }
            };

            scheduleFrame(() => {
              for (const { cid, epoch } of cellEpochs) {
                tryAnchorCell(cid, epoch, 0);
              }
            });
          };

          // Unified Mode: Strictly await authoritative verified handoff from Unified runtime (never bypass with unverified cache/SQLite)
          if (latestPropsRef.current.isUnifiedMode) {
            const primaryCellId = targetCellIds[0] || 'c1';
            const cachedVerified = verifiedCellHandoffRef.current.get(primaryCellId);
            const cachedTf = cachedVerified
              ? (TimeframeService.resolve(cachedVerified.timeframe || '')?.canonical_id || cachedVerified.timeframe)
              : null;
            const authHandoff =
              cachedVerified &&
              cachedVerified.symbol === ticker &&
              cachedTf === canonicalTf &&
              validateChartDatasetHandoff(cachedVerified) &&
              cachedVerified.candles.length > 0
                ? cachedVerified
                : await latestPropsRef.current.awaitAuthoritativeHandoff?.(
                    primaryCellId,
                    ticker,
                    canonicalTf
                  );

            if (targetCellIds.every((cid) => !isCellStillCurrent(cid))) {
              for (const cid of targetCellIds) viewportAnchorRef.current.cancelSwitch(cid);
              return [];
            }

            if (
              authHandoff &&
              validateChartDatasetHandoff(authHandoff) &&
              authHandoff.candles.length > 0
            ) {
              verifiedCellHandoffRef.current.set(primaryCellId, authHandoff);
              dismissMatchingLoaders();
              reportReadyAll(authHandoff.import_id);
              const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
              const prep = validateAndPrepareVelaDataset(authHandoff, brokerTz);
              verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, authHandoff);
              completeTimeframeSwitchViewport({
                barCount: prep.bars.length,
                lastTime: prep.bars[prep.bars.length - 1]?.time,
              });
              return prep.bars as OHLCV[];
            }

            dismissMatchingLoaders();
            for (const cid of targetCellIds) {
              viewportAnchorRef.current.cancelSwitch(cid);
              if (!isCellStillCurrent(cid)) continue;
              latestPropsRef.current.onChartLifecycleChange?.({
                slotIndex: 0,
                cellId: cid,
                datasetKey: `${ticker}::${canonicalTf}`,
                importId: '',
                status: 'error',
                error: `Authoritative dataset verification failed for ${ticker} (${canonicalTf}).`,
              });
            }
            return [];
          }

          // Legacy Mode: A. In-Memory Handoff check
          const inMem = latestPropsRef.current.getInMemoryHandoff?.(ticker, canonicalTf);
          if (inMem && validateChartDatasetHandoff(inMem) && inMem.candles.length > 0) {
            dismissMatchingLoaders();
            reportReadyAll(inMem.import_id);
            const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
            const prep = validateAndPrepareVelaDataset(inMem, brokerTz);
            verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, inMem);
            completeTimeframeSwitchViewport({
              barCount: prep.bars.length,
              lastTime: prep.bars[prep.bars.length - 1]?.time,
            });
            return prep.bars as OHLCV[];
          }

          const ensureCellsResetAfterDataLoad = () => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                const wsNow = workspaceRef.current;
                if (!wsNow) return;
                const ratio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
                const replayTs = latestPropsRef.current.isReplayMode
                  ? (wsNow.replay?.state?.cursorTime ?? latestPropsRef.current.replayTimestamp)
                  : null;
                for (const cid of targetCellIds) {
                  if (viewportAnchorRef.current.isSwitching(cid)) continue;
                  const cChart = wsNow.cell?.(cid)?.chart;
                  if (!cChart) continue;
                  const nr = getNativeRenderer(cChart);
                  const coords = nr?.coords;
                  if (!coords || coords.barCount <= 0 || coords.width <= 0) continue;
                  const refLogical =
                    replayTs != null && typeof coords.timeToLogical === 'function'
                      ? Math.max(0, Math.min(coords.barCount - 1, coords.timeToLogical(replayTs)))
                      : coords.barCount - 1;
                  const refX = coords.logicalToX(refLogical);
                  const expectedX = coords.width * ratio;
                  if (Math.abs(refX - expectedX) > 3) {
                    performResetView(cChart, container.clientWidth || coords.width, ratio, replayTs, cid, false);
                  }
                }
              });
            });
          };

          const configuredLimit = latestPropsRef.current.chartSettings?.barsToFetch ?? 5000;
          const initHandoff = latestPropsRef.current.initialDatasetHandoff;
          if (
            initHandoff &&
            initHandoff.symbol === ticker &&
            initHandoff.timeframe === canonicalTf &&
            validateChartDatasetHandoff(initHandoff) &&
            initHandoff.candles.length > 0 &&
            (configuredLimit <= initHandoff.candles.length || !window.mt5DataAPI?.queryCandleRange)
          ) {
            dismissMatchingLoaders();
            reportReadyAll(initHandoff.import_id);
            const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
            const prep = validateAndPrepareVelaDataset(initHandoff, brokerTz);
            verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, initHandoff);
            completeTimeframeSwitchViewport();
            ensureCellsResetAfterDataLoad();
            return (prep.bars.length > configuredLimit
              ? prep.bars.slice(-configuredLimit)
              : prep.bars) as OHLCV[];
          }

          // B. Query authoritative SQLite database (deduplicated)
          try {
            const api = window.mt5DataAPI;
            if (api?.queryCandleRange) {
              const qLimit = range?.limit || configuredLimit;
              const res = await deduplicatedCandleQuery(ticker, canonicalTf, qLimit, () =>
                api.queryCandleRange({
                  symbol: ticker,
                  timeframe: canonicalTf,
                  limit: qLimit,
                })
              );
              if (res?.ok && Array.isArray(res.candles) && res.candles.length > 0) {
                dismissMatchingLoaders();
                reportReadyAll(`sqlite_${Date.now()}`);
                const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
                const bars = normalizeCandlesToUtcBars(res.candles, brokerTz);
                completeTimeframeSwitchViewport();
                ensureCellsResetAfterDataLoad();
                return bars;
              }
            }

            // C. Missing data handling: Trigger existing MT5 discovery & import pipeline (deduplicated + serialized)
            if (api?.loadTimeframeDataset) {
              const loadRes = await deduplicatedDatasetLoad(ticker, canonicalTf, () =>
                api.loadTimeframeDataset({
                  symbol: ticker,
                  timeframe: canonicalTf,
                })
              );
              if (loadRes?.ok && loadRes?.status === 'ready' && loadRes?.handoff?.candles?.length) {
                dismissMatchingLoaders();
                reportReadyAll(loadRes.handoff.import_id);
                const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
                const prep = validateAndPrepareVelaDataset(loadRes.handoff, brokerTz);
                verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, loadRes.handoff);
                completeTimeframeSwitchViewport();
                ensureCellsResetAfterDataLoad();
                return prep.bars as OHLCV[];
              }

              if (loadRes?.status === 'needs_import' && typeof api.switchTimeframeImport === 'function') {
                for (const cid of targetCellIds) {
                  const ver = opVersions.get(cid);
                  updateCellLoading(cid, true, `Importing ${ticker} (${canonicalTf}) from MT5...`, 15, ver);
                }
                const importRes = await serializedTimeframeImport(ticker, canonicalTf, () =>
                  api.switchTimeframeImport({
                    symbol: ticker,
                    timeframe: canonicalTf,
                  })
                );
                if (importRes?.ok && importRes?.handoff?.candles?.length) {
                  dismissMatchingLoaders();
                  reportReadyAll(importRes.handoff.import_id);
                  const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
                  const prep = validateAndPrepareVelaDataset(importRes.handoff, brokerTz);
                  verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, importRes.handoff);
                  completeTimeframeSwitchViewport();
                  return prep.bars as OHLCV[];
                }
              }
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`[ChartDiag:VelaNative] Failed querying or importing data for ${ticker} (${canonicalTf}):`, err);
            dismissMatchingLoaders();
            for (const cid of targetCellIds) {
              latestPropsRef.current.onChartLifecycleChange?.({
                slotIndex: 0,
                cellId: cid,
                datasetKey: `${ticker}::${canonicalTf}`,
                importId: '',
                status: 'error',
                error: msg,
              });
            }
            return [];
          }

          console.warn(`[ChartDiag:VelaNative] No candles available for ${ticker} (${canonicalTf})`);
          dismissMatchingLoaders();
          reportReadyAll(`empty_${Date.now()}`);
          return [];
        },

        subscribe() {
          return () => {};
        },
      };

      // 3. Prepare initial offline seed for the first cell if available
      let c1Data: OHLCV[] | undefined;
      const initialHandoff = latestPropsRef.current.initialDatasetHandoff;
      if (initialHandoff && validateChartDatasetHandoff(initialHandoff) && initialHandoff.candles.length > 0) {
        const brokerTz = resolveEffectiveBrokerTimezone(latestPropsRef.current.chartSettings);
        const prep = validateAndPrepareVelaDataset(initialHandoff, brokerTz);
        verifiedPairHandoffRef.current.set(`${prep.symbol}::${prep.canonicalTimeframe}`, initialHandoff);
        c1Data = prep.bars as OHLCV[];
      }

      // 4. Construct the native VelaWorkspace instance
      const createdPineEngines: ManagedPineEngine[] = [];
      unsubscribers.push(() => {
        for (const eng of createdPineEngines) {
          terminatePineEngine(eng);
        }
        createdPineEngines.length = 0;
      });
      try {
        const isDark = latestPropsRef.current.themeMode !== 'light';
        const currentSettings = latestPropsRef.current.chartSettings;
        const savedCanvas = loadVelaCanvasConfig();

        // 1. Authoritative resolution of timezone and hour format on startup
        const timeFormat = currentSettings?.timeFormat ?? savedCanvas?.extras?.timeFormat ?? '24h';
        const hourCycle = timeFormat === '12h' ? 'h12' : 'h23';
        const effectiveZone = resolveEffectiveTimezone({
          timezoneAdjustmentEnabled: currentSettings?.timezoneAdjustmentEnabled ?? savedCanvas?.extras?.timezoneAdjustmentEnabled,
          brokerTimezoneLabel: currentSettings?.brokerTimezoneLabel ?? savedCanvas?.extras?.brokerTimezoneLabel,
          userTimezoneLabel: currentSettings?.userTimezoneLabel ?? savedCanvas?.extras?.userTimezoneLabel,
          brokerTimezoneMode: currentSettings?.brokerTimezoneMode ?? savedCanvas?.extras?.brokerTimezoneMode,
          autoDetectedBrokerTimezone: currentSettings?.autoDetectedBrokerTimezone ?? savedCanvas?.extras?.autoDetectedBrokerTimezone,
        });

        const bg = currentSettings
          ? (currentSettings.backgroundType === 'None' ? '#131722' : currentSettings.background || '#131722')
          : (isDark ? '#131722' : '#ffffff');
        const velaTheme = {
          background: bg,
          textColor: isDark ? '#b2b5be' : '#131722',
          gridColor: 'rgba(0,0,0,0)',
          borderColor: isDark ? '#262b3d' : '#e0e3eb',
          upColor: currentSettings?.bullColor || '#089981',
          downColor: currentSettings?.bearColor || '#F23645',
          fontFamily: TV_CHART_FONT_FAMILY,
        };
        const initialNativeLayout = loadPersistedNativeLayout();
        const ws = new VelaWorkspace(container, {
          symbol: seedSymbol,
          timeframe: seedTimeframe,
          layout: initialNativeLayout,
          theme: velaTheme,
          timezone: effectiveZone,
          hourCycle,
          volume: false,
          settings: { hidden: ['canvas', 'symbol', 'scales', 'events', 'trading', 'statusline', 'navigation'] },
          topbar: {
            left: ['layout'],
            right: [],
          },
          drawingToolbar: false,
          bottombar: false,
          statusline: true,
          watermark: true,
          persist: false,
          providers: {
            fxfreeplay: () => dataProvider,
          },
          engines: {
            pine: () => {
              const eng = createPineEngine();
              createdPineEngines.push(eng);
              return eng;
            },
          },
          cells: {
            c1: { symbol: seedSymbol, timeframe: seedTimeframe, data: c1Data },
            ...Object.fromEntries(
              Array.from({ length: 15 }, (_, i) => [
                `c${i + 2}`,
                { symbol: seedSymbol, timeframe: seedTimeframe },
              ])
            ),
          },
          sync: {
            symbol: false,
            timeframe: false,
            crosshair: true,
            style: false,
            viewport: false,
            drawings: false,
          },
        }) as unknown as VelaWorkspaceInternal;

        workspaceRef.current = ws;
        if (initialNativeLayout !== '1') {
          latestPropsRef.current.onLayoutChange?.(initialNativeLayout);
        }
        disableVelaBuiltInHistoryShortcuts(ws);
        installVelaPositionEnhancements();
        installVelaLineEnhancements();

        // Clear inline c1Data market.data reference once seeded so DrawingSeriesService (Magnifier)
        // sees an active DataProvider feed instead of offline-data mode.
        try {
          const seededCells = (ws as unknown as { cells?: () => Array<{ chart?: unknown; symbol?: string }> }).cells?.();
          if (Array.isArray(seededCells)) {
            for (const c of seededCells) {
              clearInlineMarketData(c);
              if (c.chart) {
                registerVelaPositionLayerContext(c.chart, {
                  symbol: c.symbol || seedSymbol,
                });
                registerVelaLineEnhancements(c.chart);
                registerVelaSettingsDialogStyler(c.chart);
                registerVelaFloatingToolbarStyler(c.chart);
              }
            }
          }
        } catch {
          // Non-fatal
        }

        // Explicitly set timezone and locale on workspace before any initial render frames
        (ws as any).setTimezone?.(effectiveZone);
        (ws as any).setLocale?.({ hourCycle });

        try {
          const wsInternal = ws as unknown as {
            cells?: () => Array<{
              chart?: { renderer?: { applyConfig?: (c: unknown) => void; set: (feature: string, val: unknown) => void }; applyConfig?: (c: unknown) => void };
              setWatermarkVisible?: (v: boolean) => void;
              setReplayWatermarkVisible?: (v: boolean) => void;
              watermark?: { el?: HTMLElement };
            }>;
            active?: {
              chart?: { renderer?: { applyConfig?: (c: unknown) => void; set: (feature: string, val: unknown) => void }; applyConfig?: (c: unknown) => void };
              setWatermarkVisible?: (v: boolean) => void;
              setReplayWatermarkVisible?: (v: boolean) => void;
              watermark?: { el?: HTMLElement };
            };
          };
          const showGridlines = Boolean(
            currentSettings &&
              (currentSettings.vertGridStyle !== 'none' || currentSettings.horizGridStyle !== 'none')
          );
          if (wsInternal.active?.chart) {
            installUnrestrictedZoom(wsInternal.active.chart);
            wireChartResetInterceptors(
              wsInternal.active.chart,
              (wsInternal.active as { id?: string }).id || 'active'
            );
          }
          wsInternal.active?.chart?.renderer?.set('gridlines', showGridlines);
          wsInternal.active?.chart?.renderer?.set('settings', false);
          if (currentSettings) {
            const isWatermarkOn = Boolean(currentSettings.symbolWatermark ?? currentSettings.showWatermark);
            const replayWatermarkOn = currentSettings.replayWatermark !== undefined ? currentSettings.replayWatermark : true;
            wsInternal.active?.setWatermarkVisible?.(isWatermarkOn);
            wsInternal.active?.setReplayWatermarkVisible?.(replayWatermarkOn);
            if (currentSettings.watermarkColor && wsInternal.active?.watermark?.el) {
              wsInternal.active.watermark.el.style.color = currentSettings.watermarkColor;
            }
          }
          const initialVelaConfig = currentSettings ? chartSettingsToVelaConfig(currentSettings) : null;
          const timezoneExtras: VelaCanvasExtras = {
            timezoneAdjustmentEnabled: currentSettings?.timezoneAdjustmentEnabled ?? savedCanvas?.extras?.timezoneAdjustmentEnabled,
            brokerTimezoneLabel: currentSettings?.brokerTimezoneLabel ?? savedCanvas?.extras?.brokerTimezoneLabel,
            userTimezoneLabel: currentSettings?.userTimezoneLabel ?? savedCanvas?.extras?.userTimezoneLabel,
            brokerTimezoneMode: currentSettings?.brokerTimezoneMode ?? savedCanvas?.extras?.brokerTimezoneMode,
            autoDetectedBrokerTimezone: currentSettings?.autoDetectedBrokerTimezone ?? savedCanvas?.extras?.autoDetectedBrokerTimezone,
            timeFormat,
          };
          if (initialVelaConfig) {
            if (typeof wsInternal.active?.chart?.renderer?.applyConfig === 'function') {
              wsInternal.active.chart.renderer.applyConfig(initialVelaConfig);
            } else if (typeof wsInternal.active?.chart?.applyConfig === 'function') {
              wsInternal.active.chart.applyConfig(initialVelaConfig);
            }
            if (wsInternal.active?.chart) {
              (wsInternal.active.chart as any).setLocale?.({ hourCycle });
            }
            if (wsInternal.active?.chart?.renderer) {
              wsInternal.active.chart.renderer.set('timezone', effectiveZone);
              applyTimezoneSettings(wsInternal.active.chart.renderer, initialVelaConfig, timezoneExtras);
            }
          }
          if (typeof wsInternal.cells === 'function') {
            for (const c of wsInternal.cells()) {
              if (c.chart) {
                installUnrestrictedZoom(c.chart);
                wireChartResetInterceptors(c.chart, (c as any).id);
              }
              c.chart?.renderer?.set('gridlines', showGridlines);
              c.chart?.renderer?.set('settings', false);
              if (c.chart) {
                (c.chart as any).setLocale?.({ hourCycle });
              }
              if (c.chart?.renderer) {
                c.chart.renderer.set?.('timezone', effectiveZone);
              }
              if (currentSettings) {
                const isWatermarkOn = Boolean(currentSettings.symbolWatermark ?? currentSettings.showWatermark);
                const replayWatermarkOn = currentSettings.replayWatermark !== undefined ? currentSettings.replayWatermark : true;
                c.setWatermarkVisible?.(isWatermarkOn);
                c.setReplayWatermarkVisible?.(replayWatermarkOn);
                if (currentSettings.watermarkColor && c.watermark?.el) {
                  c.watermark.el.style.color = currentSettings.watermarkColor;
                }
              }
              if (initialVelaConfig) {
                if (typeof c.chart?.renderer?.applyConfig === 'function') {
                  c.chart.renderer.applyConfig(initialVelaConfig);
                } else if (typeof c.chart?.applyConfig === 'function') {
                  c.chart.applyConfig(initialVelaConfig);
                }
                if (c.chart?.renderer) {
                  applyTimezoneSettings(c.chart.renderer, initialVelaConfig, timezoneExtras);
                }
              }
            }
          }
        } catch {
          /* ignore */
        }

        // Clear global auto-refresh overlay and notify parent chart lifecycle
        chartOperationCoordinator.clearAutoRefreshOverlay();
        latestPropsRef.current.onChartLifecycleChange?.({
          slotIndex: 0,
          datasetKey: `${seedSymbol}::${seedTimeframe}`,
          importId: latestPropsRef.current.initialDatasetHandoff?.import_id || `mount_${Date.now()}`,
          status: 'ready',
          error: null,
        });

        if (ws.active) {
          latestPropsRef.current.onActiveCellChange?.({
            id: (ws.active as any).id || 'c1',
            symbol: ws.active.symbol || seedSymbol,
            timeframe: ws.active.timeframe || seedTimeframe,
            chart: (ws.active.chart as unknown as VelaChartInstanceLike) || null,
          });
        }

        // Apply initial Reset View once geometry and bars are ready
        applyInitialResetViewWhenReady();
        const initialCheckIntervals = [100, 200, 400, 800, 1500];
        initialCheckIntervals.forEach((delay) => {
          setTimeout(() => {
            if (!destroyed && !initialResetViewApplied) {
              applyInitialResetViewWhenReady();
            }
          }, delay);
        });

        // Hide native topbar container from visual rendering (keep LayoutPicker alive!)
        if (ws.topbar?.el) {
          ws.topbar.el.style.display = 'none';
        }

        // 5. Attach MT5 progress listener
        if (typeof window !== 'undefined' && window.mt5DataAPI?.onTimeframeSwitchProgress) {
          const unsubProgress = window.mt5DataAPI.onTimeframeSwitchProgress((event) => {
            if (!event.symbol) return;
            const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
            for (const cell of liveCells) {
              if (cell.symbol === event.symbol) {
                const currentVer = cellOpTracker.get(cell.id);
                updateCellLoading(
                  cell.id,
                  true,
                  `${event.message || event.stage || 'Importing'} (${event.percentage}%)`,
                  event.percentage,
                  currentVer
                );
              }
            }
          });
          unsubscribers.push(unsubProgress);
        }

        // 6. Wrap ws.sync to log synchronization changes
        if (ws.sync && typeof ws.sync.set === 'function') {
          const origSet = ws.sync.set.bind(ws.sync);
          ws.sync.set = (kind: string, setting: unknown) => {
            return origSet(kind, setting);
          };
        }

        // 7. Replay cell click wiring & lifecycle listeners
        const indicatorHistoryUnsubs = new Map<string, { chart: unknown; unsubscribe: () => void }>();
        const ensureCellIndicatorHistory = (cellChart: any, cellId: string) => {
          if (!cellChart || !cellId) return;
          const existing = indicatorHistoryUnsubs.get(cellId);
          if (existing?.chart === cellChart) return;
          if (existing) {
            existing.unsubscribe();
            indicatorHistoryUnsubs.delete(cellId);
          }
          const { unsubscribe } = attachIndicatorHistory(
            cellChart as unknown as IndicatorHistoryChartLike,
            `cell:${cellId}`,
            chartHistoryManager
          );
          indicatorHistoryUnsubs.set(cellId, { chart: cellChart, unsubscribe });
        };
        unsubscribers.push(() => {
          for (const entry of indicatorHistoryUnsubs.values()) {
            try {
              entry.unsubscribe();
            } catch {
              // ignore
            }
          }
          indicatorHistoryUnsubs.clear();
        });

        const drawingHistoryUnsubs = new Map<string, { chart: unknown; unsubscribe: () => void }>();
        const ensureCellDrawingHistory = (cellChart: any, cellId: string) => {
          if (!cellChart?.drawings || !cellId) return;
          const existing = drawingHistoryUnsubs.get(cellId);
          if (existing?.chart === cellChart) return;
          if (existing) {
            existing.unsubscribe();
            drawingHistoryUnsubs.delete(cellId);
          }
          const { unsubscribe } = attachDrawingHistory(
            cellChart as unknown as DrawingHistoryChartLike,
            `cell:${cellId}`,
            chartHistoryManager,
            {
              shouldIgnoreEvent: () =>
                Boolean((ws as unknown as { drawingSyncBusy?: boolean }).drawingSyncBusy),
            }
          );
          drawingHistoryUnsubs.set(cellId, { chart: cellChart, unsubscribe });
        };
        unsubscribers.push(() => {
          for (const entry of drawingHistoryUnsubs.values()) {
            try {
              entry.unsubscribe();
            } catch {
              // ignore
            }
          }
          drawingHistoryUnsubs.clear();
        });

        const drawingPersistenceUnsubs = new Map<string, { chart: unknown; unsubscribe: () => void }>();
        const ensureCellDrawingPersistence = (cellChart: any, cellId: string) => {
          if (!cellChart?.drawings || !cellId) return;
          const existing = drawingPersistenceUnsubs.get(cellId);
          if (existing?.chart === cellChart) return;
          if (existing) {
            existing.unsubscribe();
            drawingPersistenceUnsubs.delete(cellId);
          }
          const unsubscribe = attachDrawingPersistence(
            cellChart as unknown as DrawingPersistenceChartLike,
            {
              getSymbol: () => ws.cell?.(cellId)?.symbol || ws.active?.symbol || '',
              slotIndex: 0,
              shouldIgnoreEvent: () =>
                Boolean((ws as unknown as { drawingSyncBusy?: boolean }).drawingSyncBusy),
              onRestored: () => {
                getDrawingHistorySession(cellChart as unknown as DrawingHistoryChartLike)?.syncFromChart();
              },
            }
          );
          drawingPersistenceUnsubs.set(cellId, { chart: cellChart, unsubscribe });
        };
        unsubscribers.push(() => {
          for (const entry of drawingPersistenceUnsubs.values()) {
            try {
              entry.unsubscribe();
            } catch {
              // ignore
            }
          }
          drawingPersistenceUnsubs.clear();
        });

        const wireCellClick = (cellChart: any, cellId: string) => {
          ensureCellIndicatorHistory(cellChart, cellId);
          ensureCellDrawingHistory(cellChart, cellId);
          ensureCellDrawingPersistence(cellChart, cellId);
          if (!cellChart?.onClick) return;
          const offClick = cellChart.onClick((e: { time?: number | null; price?: number | null }) => {
            if (latestPropsRef.current.isSelectingCutPoint && typeof e?.time === 'number') {
              console.log(`[VelaReplay] Cut-point selected at ${e.time} on cell [${cellId}]`);
              setCutPointHover(null);
              latestPropsRef.current.onCutPointSelected?.(e.time);
              void executeAnimatedReplayCut(e.time, cellId);
            } else if (latestPropsRef.current.syncTime && typeof e?.time === 'number' && Number.isFinite(e.time)) {
              if (latestPropsRef.current.activeTool) {
                return;
              }
              const wsInternal = workspaceRef.current;
              const liveCells = typeof wsInternal?.cells === 'function' ? wsInternal.cells() : [];
              for (const cell of liveCells) {
                try {
                  const targetCell = wsInternal?.cell?.(cell.id);
                  const c = (targetCell as any)?.chart;
                  const renderer = c?.renderer;
                  const coords = renderer?.coords;
                  if (coords && coords.barCount > 0 && coords.width > 0) {
                    const logical = coords.timeToLogical(e.time);
                    const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
                    const currentVp = coords.getViewport();
                    const targetRO = logical - (coords.barCount - 1) + (coords.width / 2) / pxPerBar;
                    renderer.applyViewport?.({
                      barSpacing: currentVp.barSpacing,
                      rightOffset: targetRO,
                    });
                  }
                } catch {
                  // ignore
                }
              }
            }
          });
          if (typeof offClick === 'function') {
            unsubscribers.push(offClick);
          }
        };

        const offCellCreated = ws.on('cell:created', ({ id }: { id: string }) => {
          const currentActiveSym = ws.active?.symbol || latestPropsRef.current.activeSymbol || 'EURUSD';
          const currentActiveTf = ws.active?.timeframe || latestPropsRef.current.activeTimeframe || '15m';
          const newVer = (cellOpTracker.get(id) || 0) + 1;
          cellOpTracker.set(id, newVer);

          try {
            const wsInternal = ws as unknown as {
              cellsById?: Map<string, { chart?: { applyConfig?: (c: unknown) => void; renderer?: { set: (feature: string, val: unknown) => void } } }>;
            };
            const createdCell =
              (ws.cell?.(id) as unknown as {
                chart?: {
                  applyConfig?: (c: unknown) => void;
                  renderer?: { set: (feature: string, val: unknown) => void };
                };
              }) ?? wsInternal.cellsById?.get(id);
            if (createdCell?.chart) {
              installUnrestrictedZoom(createdCell.chart);
              wireChartResetInterceptors(createdCell.chart, id);
            }
            const activeSettings = latestPropsRef.current.chartSettings;
            const showGridlines = Boolean(
              activeSettings &&
                (activeSettings.vertGridStyle !== 'none' || activeSettings.horizGridStyle !== 'none')
            );
            createdCell?.chart?.renderer?.set('gridlines', showGridlines);
            createdCell?.chart?.renderer?.set('settings', false);
            if (activeSettings && typeof createdCell?.chart?.applyConfig === 'function') {
              createdCell.chart.applyConfig(chartSettingsToVelaConfig(activeSettings));
            }
            const savedSymbol = loadVelaSymbolConfig();
            if (savedSymbol && typeof createdCell?.chart?.applyConfig === 'function') {
              createdCell.chart.applyConfig(savedSymbol);
            }
            const savedCanvas = loadVelaCanvasConfig();
            const timeFormat = activeSettings?.timeFormat ?? savedCanvas?.extras?.timeFormat ?? '24h';
            const hourCycle = timeFormat === '12h' ? 'h12' : 'h23';
            const effectiveZone = resolveEffectiveTimezone({
              timezoneAdjustmentEnabled: activeSettings?.timezoneAdjustmentEnabled ?? savedCanvas?.extras?.timezoneAdjustmentEnabled,
              brokerTimezoneLabel: activeSettings?.brokerTimezoneLabel ?? savedCanvas?.extras?.brokerTimezoneLabel,
              userTimezoneLabel: activeSettings?.userTimezoneLabel ?? savedCanvas?.extras?.userTimezoneLabel,
              brokerTimezoneMode: activeSettings?.brokerTimezoneMode ?? savedCanvas?.extras?.brokerTimezoneMode,
              autoDetectedBrokerTimezone: activeSettings?.autoDetectedBrokerTimezone ?? savedCanvas?.extras?.autoDetectedBrokerTimezone,
            });
            if (createdCell?.chart) {
              (createdCell.chart as any).setLocale?.({ hourCycle });
            }
            if (createdCell?.chart?.renderer) {
              disableVelaBuiltInHistoryShortcuts(createdCell);
              createdCell.chart.renderer.set?.('timezone', effectiveZone);
              applyTimezoneSettings(createdCell.chart.renderer, undefined, {
                timezoneAdjustmentEnabled: activeSettings?.timezoneAdjustmentEnabled ?? savedCanvas?.extras?.timezoneAdjustmentEnabled,
                brokerTimezoneLabel: activeSettings?.brokerTimezoneLabel ?? savedCanvas?.extras?.brokerTimezoneLabel,
                userTimezoneLabel: activeSettings?.userTimezoneLabel ?? savedCanvas?.extras?.userTimezoneLabel,
                brokerTimezoneMode: activeSettings?.brokerTimezoneMode ?? savedCanvas?.extras?.brokerTimezoneMode,
                autoDetectedBrokerTimezone: activeSettings?.autoDetectedBrokerTimezone ?? savedCanvas?.extras?.autoDetectedBrokerTimezone,
                timeFormat,
              });
            }
            if (activeSettings) {
              const cellCast = createdCell as unknown as {
                setWatermarkVisible?: (v: boolean) => void;
                setReplayWatermarkVisible?: (v: boolean) => void;
                setStatuslinePart?: (part: string, v: boolean) => void;
                setIndicatorTitlesVisible?: (v: boolean) => void;
                setIndicatorValuesVisible?: (v: boolean) => void;
                watermark?: { el?: HTMLElement };
                state?: { bars?: number };
                inner?: { setMarket?: (opts: { bars: number }) => Promise<void> };
              };
              cellCast.setWatermarkVisible?.(Boolean(activeSettings.symbolWatermark ?? activeSettings.showWatermark));
              cellCast.setReplayWatermarkVisible?.(activeSettings.replayWatermark !== undefined ? activeSettings.replayWatermark : true);
              if (activeSettings.watermarkColor && cellCast.watermark?.el) {
                cellCast.watermark.el.style.color = activeSettings.watermarkColor;
              }
              cellCast.setStatuslinePart?.('name', activeSettings.statusLineSymbol !== false);
              cellCast.setStatuslinePart?.('market', activeSettings.statusLineMarketStatus !== false);
              cellCast.setStatuslinePart?.('ohlc', activeSettings.statusLineOHLC !== false);
              cellCast.setStatuslinePart?.('change', activeSettings.statusLineBarChange !== false);
              cellCast.setIndicatorTitlesVisible?.(activeSettings.statusLineIndicatorTitles !== false);
              cellCast.setIndicatorValuesVisible?.(activeSettings.statusLineIndicatorValues !== false);
              if (activeSettings.barsToFetch && cellCast.state && cellCast.state.bars !== activeSettings.barsToFetch) {
                cellCast.state.bars = activeSettings.barsToFetch;
                void cellCast.inner?.setMarket?.({ bars: activeSettings.barsToFetch });
              }
            }
          } catch {
            /* ignore */
          }

          const cell = ws.cell?.(id);
          if (cell) {
            applyVelaStatuslineMeta(
              cell as unknown as VelaStatuslineCellLike,
              latestPropsRef.current.brokerName,
              latestPropsRef.current.isLiveStreamConnected
            );
            if (cell.chart) {
              wireCellClick(cell.chart, id);
            }
            updateCellLoading(id, true, `Loading ${currentActiveSym} (${currentActiveTf})...`, null, newVer);
            if (!cell.symbol) {
              cell.setSymbol(currentActiveSym);
            }
            if (!cell.timeframe) {
              cell.setTimeframe(currentActiveTf);
            }
          }
        });
        unsubscribers.push(offCellCreated);

        const offCellActive = ws.on('cell:active', ({ id }: { id: string; prev: string | null }) => {
          const cell = ws.cell?.(id);
          if (cell) {
            latestPropsRef.current.onActiveCellChange?.({
              id,
              symbol: cell.symbol,
              timeframe: cell.timeframe,
              chart: (cell.chart as unknown as VelaChartInstanceLike) || null,
            });
          }
        });
        unsubscribers.push(offCellActive);

        const MAXIMIZE_CELL_SVG =
          '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6V3a.5.5 0 0 1 .5-.5h3M10 2.5h3a.5.5 0 0 1 .5.5v3M13.5 10v3a.5.5 0 0 1-.5.5h-3M6 13.5H3a.5.5 0 0 1-.5-.5v-3"/></svg>';
        const RESTORE_CELL_SVG =
          '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 2.5v3.7H2.5M9.8 13.5V9.8h3.7M13.5 6.2H9.8V2.5M2.5 9.8h3.7v3.7"/></svg>';

        const syncCellMaximizeButtons = () => {
          const allCells = typeof ws.cells === 'function' ? ws.cells() : [];
          const isMulti = allCells.length > 1;
          const maxId = ws.maximizedCell ?? null;

          if (!isMulti) {
            containerRef.current?.querySelectorAll('.fx-cell-max-btn').forEach((el) => el.remove());
            return;
          }

          const liveIds = new Set(allCells.map((c) => c.id));
          containerRef.current?.querySelectorAll('.fx-cell-max-btn').forEach((el) => {
            const btnCellId = (el as HTMLElement).dataset.cellId;
            if (!btnCellId || !liveIds.has(btnCellId)) {
              el.remove();
            }
          });

          for (const c of allCells) {
            const cellObj = ws.cell?.(c.id);
            const host = c.host || cellObj?.host;
            if (!host) continue;

            let btn = host.querySelector<HTMLButtonElement>(':scope > .fx-cell-max-btn');
            if (!btn) {
              btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'fx-cell-max-btn';
              btn.dataset.cellId = c.id;
              const stop = (ev: Event) => ev.stopPropagation();
              btn.addEventListener('pointerdown', stop);
              btn.addEventListener('mousedown', stop);
              btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                const id = btn?.dataset.cellId;
                if (!id) return;
                ws.maximizeCell?.(ws.maximizedCell === id ? null : id);
              });
              const onHostMove = (ev: PointerEvent) => {
                if (!btn) return;
                const rect = host.getBoundingClientRect();
                const cx = rect.right - 84;
                const cy = rect.top + 18;
                const isNear = Math.hypot(ev.clientX - cx, ev.clientY - cy) <= 110;
                btn.classList.toggle('fx-cell-max-visible', isNear);
              };
              const onHostLeave = () => {
                btn?.classList.remove('fx-cell-max-visible');
              };
              host.addEventListener('pointermove', onHostMove);
              host.addEventListener('pointerleave', onHostLeave);
              unsubscribers.push(() => {
                host.removeEventListener('pointermove', onHostMove);
                host.removeEventListener('pointerleave', onHostLeave);
              });
              host.appendChild(btn);
            } else {
              btn.dataset.cellId = c.id;
            }

            const isMax = maxId === c.id;
            btn.classList.toggle('fx-cell-max-on', isMax);
            const label = isMax ? 'Restore multi-chart layout' : 'Maximize chart';
            btn.title = label;
            btn.setAttribute('aria-label', label);
            btn.innerHTML = isMax ? RESTORE_CELL_SVG : MAXIMIZE_CELL_SVG;
          }
        };

        const onMaximizeEscape = (e: KeyboardEvent) => {
          if (e.key !== 'Escape') return;
          if (!ws.maximizedCell) return;
          const activeEl = document.activeElement as HTMLElement | null;
          if (
            activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              activeEl.tagName === 'SELECT' ||
              activeEl.isContentEditable)
          ) {
            return;
          }
          if (document.querySelector('[role="dialog"], .vela-modal, .vela-dlg')) {
            return;
          }
          e.preventDefault();
          ws.maximizeCell?.(null);
        };
        window.addEventListener('keydown', onMaximizeEscape);
        unsubscribers.push(() => {
          window.removeEventListener('keydown', onMaximizeEscape);
          containerRef.current?.querySelectorAll('.fx-cell-max-btn').forEach((el) => el.remove());
        });

        const offCellMaximized = ws.on('cell:maximized', () => {
          syncCellMaximizeButtons();
        });
        unsubscribers.push(offCellMaximized);

        const offCellDestroyed = ws.on('cell:destroyed', ({ id }: { id: string }) => {
          const existingIndHistory = indicatorHistoryUnsubs.get(id);
          if (existingIndHistory) {
            existingIndHistory.unsubscribe();
            indicatorHistoryUnsubs.delete(id);
          }
          const existingDrawHistory = drawingHistoryUnsubs.get(id);
          if (existingDrawHistory) {
            existingDrawHistory.unsubscribe();
            drawingHistoryUnsubs.delete(id);
          }
          chartHistoryManager.clear(`cell:${id}`);
          const remainingCells = typeof ws.cells === 'function' ? ws.cells() : [];
          latestPropsRef.current.onVisibleSymbolsChange?.(
            Array.from(new Set(remainingCells.map((c) => c.symbol).filter(Boolean)))
          );
          latestPropsRef.current.onCellsChange?.(
            remainingCells.map((c) => ({ id: c.id, symbol: c.symbol, timeframe: c.timeframe }))
          );
          syncCellMaximizeButtons();
        });
        unsubscribers.push(offCellDestroyed);

        const offLayoutChanged = ws.on('layout:changed', ({ layout }: { layout: string }) => {
          savePersistedNativeLayout(layout);
          latestPropsRef.current.onLayoutChange?.(layout);
          const layoutCells = typeof ws.cells === 'function' ? ws.cells() : [];
          latestPropsRef.current.onVisibleSymbolsChange?.(
            Array.from(new Set(layoutCells.map((c) => c.symbol).filter(Boolean)))
          );
          latestPropsRef.current.onCellsChange?.(
            layoutCells.map((c) => ({ id: c.id, symbol: c.symbol, timeframe: c.timeframe }))
          );
          syncCellMaximizeButtons();
          setTimeout(() => {
            const loaders = containerRef.current?.querySelectorAll('.vela-native-cell-loader');
            loaders?.forEach((el) => {
              if (el.parentElement?.querySelector('canvas')) {
                el.remove();
              }
            });
            const currentCells = typeof ws.cells === 'function' ? ws.cells() : [];
            for (const c of currentCells) {
              const cellObj = ws.cell?.(c.id);
              if (cellObj?.chart) {
                wireCellClick(cellObj.chart, c.id);
              }
            }
            syncCellMaximizeButtons();
          }, 350);
        });
        unsubscribers.push(offLayoutChanged);

        // 8. Replay live cell click wiring
        const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
        latestPropsRef.current.onVisibleSymbolsChange?.(
          Array.from(new Set(liveCells.map((c) => c.symbol).filter(Boolean)))
        );
        latestPropsRef.current.onCellsChange?.(
          liveCells.map((c) => ({ id: c.id, symbol: c.symbol, timeframe: c.timeframe }))
        );
        for (const c of liveCells) {
          applyVelaStatuslineMeta(
            c as unknown as VelaStatuslineCellLike,
            latestPropsRef.current.brokerName,
            latestPropsRef.current.isLiveStreamConnected
          );
          const cellObj = ws.cell?.(c.id);
          if (cellObj?.chart) {
            wireCellClick(cellObj.chart, c.id);
          }
        }
        if (ws.active?.chart) {
          wireCellClick(ws.active.chart, ws.active.id || 'c1');
        }
        syncCellMaximizeButtons();

        if (ws.replay && typeof ws.replay.on === 'function') {
          const replayEvents = ['replay:start', 'replay:step', 'replay:tick', 'replay:play', 'replay:pause', 'replay:end'] as const;
          for (const ev of replayEvents) {
            const unsub = ws.replay.on(ev, (payload?: { reason?: string }) => {
              if (ws.replay?.state) {
                if (isNativeTfSwitchReplayRef.current) return;
                if (ev === 'replay:end' && payload?.reason === 'market') return;
                console.log(`[VelaReplay] ${ev} ->`, ws.replay.state);
                let nextState = ws.replay.state;
                const activeCell = ws.active ?? (typeof ws.cells === 'function' ? ws.cells()[0] : null);
                const rawCursor = ws.replay.state.cursorTime;

                if (ev === 'replay:step' && typeof rawCursor === 'number') {
                  partialReplayStateRef.current = null;
                  let effectiveCursor = rawCursor;
                  if (activeCell) {
                    const orch = (activeCell as any)?.chart?.orchestrator;
                    const raw: OHLCV[] = Array.isArray(orch?.rawBars) ? orch.rawBars : [];
                    const queue: OHLCV[] = Array.isArray(orch?.replayQueue) ? orch.replayQueue : [];
                    const fullBars = queue.length > 0 ? [...raw, ...queue] : raw;
                    const curTfMs = timeframeToMs(toVelaTimeframe(activeCell.timeframe));
                    const srcTfMs = replaySourceRef.current?.tfMs ?? curTfMs;
                    if (curTfMs > srcTfMs && fullBars.length > 0) {
                      effectiveCursor = resolveCompletedBarCursor(rawCursor, fullBars, curTfMs);
                    }
                  }
                  canonicalReplayCursorRef.current = effectiveCursor;
                  nextState = { ...nextState, cursorTime: effectiveCursor };
                } else if (ev === 'replay:play' || ev === 'replay:pause') {
                  const effectiveCursor =
                    partialReplayStateRef.current?.canonicalCursorTime ??
                    canonicalReplayCursorRef.current ??
                    rawCursor;
                  nextState = { ...nextState, cursorTime: effectiveCursor };
                } else if (ev === 'replay:end') {
                  partialReplayStateRef.current = null;
                  canonicalReplayCursorRef.current = null;
                  replaySourceRef.current = null;
                } else if (ev === 'replay:start' && typeof rawCursor === 'number') {
                  canonicalReplayCursorRef.current = rawCursor;
                  partialReplayStateRef.current = null;
                  captureNativeReplaySource(ws);
                }

                latestPropsRef.current.onReplayStateChange?.(nextState);

                // Reset candle-animation tracking when replay starts/restarts so previously seen bars animate again
                if (ev === 'replay:start') {
                  const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
                  const targets = liveCells.length > 0 ? liveCells : (ws.active ? [ws.active] : []);
                  for (const c of targets) {
                    const r = getNativeRenderer((c as any)?.chart) as any;
                    if (r) {
                      r._fxReplayAnimatedBarTime = null;
                      r._fxCandlePath = null;
                    }
                  }
                }

                // Auto Shift viewport positioning on replay advancement
                if (ev === 'replay:step' || ev === 'replay:tick') {
                  const isAutoShift = latestPropsRef.current.replayAutoShift ?? true;
                  const activeChart = (activeCell as any)?.chart;
                  if (activeChart) {
                    const resetRatio = latestPropsRef.current.resetViewOffsetRatio ?? 0.75;
                    const smoothReplay = latestPropsRef.current.chartSettings?.replaySmoothAnimation ?? true;
                    stepReplayViewport(
                      activeChart,
                      isAutoShift,
                      resetRatio,
                      typewriterStateRef.current,
                      Date.now(),
                      smoothReplay
                    );
                  }
                }
              }
            });
            unsubscribers.push(unsub);
          }
        }

      } catch (err) {
        console.error('[VelaNativeEngine] Failed to construct VelaWorkspace:', err);
        latestPropsRef.current.onChartLifecycleChange?.({
          slotIndex: 0,
          datasetKey: `${seedSymbol}::${seedTimeframe}`,
          importId: `err_${Date.now()}`,
          status: 'error',
          error: (err as Error)?.message || 'Failed to construct Vela workspace',
        });
      }
    };

    void initialize();

    return () => {
      destroyed = true;
      resizeObserver?.disconnect();
      for (const unsub of unsubscribers) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      try {
        const picker = workspaceRef.current?.topbar?.layoutPicker;
        if (picker?.layer && picker.layer.parentElement === document.body) {
          picker.layer.remove();
        }
        workspaceRef.current?.destroy();
      } catch (err) {
        console.warn('[VelaNativeEngine] Error destroying VelaWorkspace:', err);
      }
      workspaceRef.current = null;
    };
  }, []); // Mounts once on mount; unmounts on unmount. Theme handled independently.

  useEffect(() => {
    latestPropsRef.current = {
      ...latestPropsRef.current,
      brokerName,
      isLiveStreamConnected,
    };
    const ws = workspaceRef.current;
    if (!ws) return;
    const liveCells = typeof ws.cells === 'function' ? ws.cells() : [];
    for (const c of liveCells) {
      applyVelaStatuslineMeta(
        c as unknown as VelaStatuslineCellLike,
        brokerName,
        isLiveStreamConnected
      );
    }
  }, [brokerName, isLiveStreamConnected]);

  useEffect(() => {
    if (workspaceRef.current) {
      const isDark = themeMode !== 'light';
      const bg = chartSettings
        ? (chartSettings.backgroundType === 'None' ? '#131722' : chartSettings.background || '#131722')
        : (isDark ? '#131722' : '#ffffff');
      const vertVisible = chartSettings ? chartSettings.vertGridStyle !== 'none' : false;
      const horzVisible = chartSettings ? chartSettings.horizGridStyle !== 'none' : false;
      const showGridlines = vertVisible || horzVisible;
      const vertColor = vertVisible
        ? (chartSettings?.vertGridColor && chartSettings.vertGridColor !== 'rgba(0, 0, 0, 0)'
            ? chartSettings.vertGridColor
            : '#242832')
        : 'rgba(0,0,0,0)';

      const velaTheme = {
        background: bg,
        textColor: isDark ? '#b2b5be' : '#131722',
        gridColor: showGridlines ? vertColor : 'rgba(0,0,0,0)',
        borderColor: isDark ? '#262b3d' : '#e0e3eb',
        upColor: chartSettings?.bullColor || '#089981',
        downColor: chartSettings?.bearColor || '#F23645',
        fontFamily: TV_CHART_FONT_FAMILY,
      };
      (workspaceRef.current as unknown as { setTheme?: (t: unknown) => void }).setTheme?.(velaTheme);
      if (chartSettings) {
        const effectiveZone = resolveEffectiveTimezone(chartSettings);
        (workspaceRef.current as unknown as { setTimezone?: (tz: string) => void }).setTimezone?.(
          effectiveZone
        );
        const hourCycle = chartSettings.timeFormat === '12h' ? 'h12' : 'h23';
        (workspaceRef.current as unknown as { setLocale?: (opts: unknown) => void }).setLocale?.({ hourCycle });
      }

      if (chartSettings) {
        const velaConfig = chartSettingsToVelaConfig(chartSettings);
        const effectiveZone = resolveEffectiveTimezone(chartSettings);
        const hourCycle = chartSettings.timeFormat === '12h' ? 'h12' : 'h23';
        const wsInternal = workspaceRef.current as unknown as {
          cells?: () => Array<{
            chart?: {
              renderer?: {
                applyConfig?: (c: unknown) => void;
                set?: (featureOrObj: string | Record<string, unknown>, val?: unknown) => void;
              };
              applyConfig?: (c: unknown) => void;
              indicators?: () => Array<{ id: string; type?: string; source?: string; title?: string; remove?: () => void }>;
              addNativeIndicator?: (id: string) => void;
            };
          }>;
        };
        if (typeof wsInternal.cells === 'function') {
          for (const c of wsInternal.cells()) {
            if (c.chart) {
              (c.chart as any).setLocale?.({ hourCycle });
              if (typeof c.chart.renderer?.applyConfig === 'function') {
                c.chart.renderer.applyConfig(velaConfig);
                const savedCanvas = loadVelaCanvasConfig();
                const rawBgType = chartSettings.backgroundType ?? savedCanvas?.extras?.backgroundType ?? 'Solid';
                const syncBgWithTheme = chartSettings.syncChartBackgroundWithTheme !== false;
                const savedCanvasForApply = savedCanvas?.config ? { ...savedCanvas.config } : null;
                if (savedCanvasForApply) {
                  if (savedCanvasForApply.timeScale) {
                    const { timezone: _tz, ...timeScaleRest } = savedCanvasForApply.timeScale;
                    savedCanvasForApply.timeScale = timeScaleRest;
                  }
                  if ((rawBgType === 'Custom Image' || syncBgWithTheme) && savedCanvasForApply.layout) {
                    const { background: _bg, ...layoutRest } = savedCanvasForApply.layout;
                    savedCanvasForApply.layout = layoutRest;
                  }
                  if (savedCanvasForApply.priceScale) {
                    const { countdown: _cd, priceLabel: _pl, ...priceScaleRest } = savedCanvasForApply.priceScale;
                    savedCanvasForApply.priceScale = priceScaleRest;
                  }
                  c.chart.renderer.applyConfig(savedCanvasForApply);
                }
                const bgType =
                  rawBgType === 'Custom Image'
                    ? 'Custom Image'
                    : syncBgWithTheme
                      ? 'Solid'
                      : rawBgType;
                const bgPrimary = syncBgWithTheme
                  ? (velaConfig.layout?.background ?? chartSettings.background ?? '#131722')
                  : (chartSettings.background ?? savedCanvas?.config?.layout?.background ?? '#131722');
                const bgStop = chartSettings.backgroundGradientStop ?? savedCanvas?.extras?.backgroundGradientStop;
                applyVelaBackground(
                  c.chart.renderer,
                  bgType,
                  bgPrimary,
                  bgStop,
                  containerRef.current,
                  extractCustomMediaFromSources(chartSettings, savedCanvas?.extras)
                );
                applyCrosshairSettings(c.chart.renderer, savedCanvas?.config, savedCanvas?.extras);
                applyScaleSettings(c.chart.renderer, savedCanvas?.config, {
                  ...savedCanvas?.extras,
                  showSessionBreaks:
                    chartSettings.showSessionBreaks ?? savedCanvas?.extras?.showSessionBreaks,
                  sessionBreakColor:
                    chartSettings.sessionBreakColor ?? savedCanvas?.extras?.sessionBreakColor,
                  sessionBreakStyle:
                    chartSettings.sessionBreakStyle ?? savedCanvas?.extras?.sessionBreakStyle,
                  sessionBreakWidth:
                    chartSettings.sessionBreakWidth ?? savedCanvas?.extras?.sessionBreakWidth,
                });
                applyTimezoneSettings(c.chart.renderer, velaConfig, {
                  timezoneAdjustmentEnabled: chartSettings.timezoneAdjustmentEnabled,
                  brokerTimezoneLabel: chartSettings.brokerTimezoneLabel,
                  userTimezoneLabel: chartSettings.userTimezoneLabel,
                  brokerTimezoneMode: chartSettings.brokerTimezoneMode,
                  autoDetectedBrokerTimezone: chartSettings.autoDetectedBrokerTimezone,
                  timeFormat: chartSettings.timeFormat,
                });
              } else if (typeof c.chart.applyConfig === 'function') {
                c.chart.applyConfig(velaConfig);
              }
              if (typeof c.chart.renderer?.set === 'function') {
                c.chart.renderer.set({
                  timezone: effectiveZone,
                  gridlines: showGridlines,
                  currentPriceLine: chartSettings.showLastPriceLine ?? chartSettings.showPriceScaleLastPriceLabel,
                  priceLabel: chartSettings.showPriceScalePriceLabels,
                  countdown: chartSettings.showPriceScaleCountdown,
                  logScale: chartSettings.scaleMode === 'log',
                  invertScale: Boolean(chartSettings.invertScale),
                  scaleMode: chartSettings.scaleMode === 'percent' ? 'percent' : 'normal',
                  axisLabels: chartSettings.showAxisLabels ?? chartSettings.showPriceScalePriceLabels,
                  fontSize: chartSettings.canvasFontSize ?? 11,
                });
              }
              const cellCast = c as unknown as {
                setWatermarkVisible?: (v: boolean) => void;
                setReplayWatermarkVisible?: (v: boolean) => void;
                setStatuslinePart?: (part: string, v: boolean) => void;
                setIndicatorTitlesVisible?: (v: boolean) => void;
                setIndicatorValuesVisible?: (v: boolean) => void;
                watermark?: { el?: HTMLElement };
                state?: { bars?: number };
                inner?: { setMarket?: (opts: { bars: number }) => Promise<void> };
              };
              cellCast.setWatermarkVisible?.(Boolean(chartSettings.symbolWatermark ?? chartSettings.showWatermark));
              cellCast.setReplayWatermarkVisible?.(chartSettings.replayWatermark !== undefined ? chartSettings.replayWatermark : true);
              if (chartSettings.watermarkColor && cellCast.watermark?.el) {
                cellCast.watermark.el.style.color = chartSettings.watermarkColor;
              }
              cellCast.setStatuslinePart?.('name', chartSettings.statusLineSymbol !== false);
              cellCast.setStatuslinePart?.('market', chartSettings.statusLineMarketStatus !== false);
              cellCast.setStatuslinePart?.('ohlc', chartSettings.statusLineOHLC !== false);
              cellCast.setStatuslinePart?.('change', chartSettings.statusLineBarChange !== false);
              cellCast.setIndicatorTitlesVisible?.(chartSettings.statusLineIndicatorTitles !== false);
              cellCast.setIndicatorValuesVisible?.(chartSettings.statusLineIndicatorValues !== false);
              if (chartSettings.barsToFetch && cellCast.state && cellCast.state.bars !== chartSettings.barsToFetch) {
                cellCast.state.bars = chartSettings.barsToFetch;
                void cellCast.inner?.setMarket?.({ bars: chartSettings.barsToFetch });
              }
              const cleanChanged = prevCleanCandlesRef.current !== (chartSettings?.cleanCandles !== false);
              if (cleanChanged) {
                const nextClean = chartSettings?.cleanCandles !== false;
                setCleanCandlesEnabled(nextClean);
                const cellSym = (c as unknown as { symbol?: string }).symbol ?? '';
                const cellTfRaw = (c as unknown as { timeframe?: string }).timeframe ?? '';
                const cellTfCanon = TimeframeService.resolve(cellTfRaw)?.canonical_id || cellTfRaw;
                const cellIdForClean = (c as unknown as { id?: string }).id ?? 'default';
                const handoffForClean =
                  verifiedCellHandoffRef.current.get(cellIdForClean) ??
                  verifiedPairHandoffRef.current.get(`${cellSym}::${cellTfCanon}`);
                const cellOrch =
                  (c.chart as unknown as {
                    orchestrator?: { setBarSeries?: (bars: OHLCV[], opts?: { preserveView?: boolean }) => void };
                  })?.orchestrator ??
                  (c as unknown as {
                    inner?: {
                      orchestrator?: { setBarSeries?: (bars: OHLCV[], opts?: { preserveView?: boolean }) => void };
                    };
                  })?.inner?.orchestrator;
                if (typeof cellOrch?.setBarSeries === 'function') {
                  if (handoffForClean) {
                    const brokerTz = resolveEffectiveBrokerTimezone(chartSettings);
                    const prep = validateAndPrepareVelaDataset(handoffForClean, brokerTz);
                    if (prep.bars.length > 0) {
                      cellOrch.setBarSeries(prep.bars as OHLCV[], { preserveView: true });
                    }
                  } else {
                    const cellSym = (c as unknown as { symbol?: string }).symbol ?? '';
                    const cellTf = (c as unknown as { timeframe?: string }).timeframe ?? '';
                    const cellKey = `${cellSym}::${cellTf}`;
                    const liveBars = getLatestChartBars(c.chart);
                    if (nextClean && liveBars.length > 0) {
                      const stored = rawBarsByCellRef.current.get(cellIdForClean);
                      const rawBars = stored && stored.key === cellKey ? stored.bars : liveBars.map((b) => ({ ...b }));
                      rawBarsByCellRef.current.set(cellIdForClean, { key: cellKey, bars: rawBars });
                      cellOrch.setBarSeries(cleanCandleSeries(rawBars), { preserveView: true });
                    } else if (!nextClean) {
                      const stored = rawBarsByCellRef.current.get(cellIdForClean);
                      if (stored && stored.key === cellKey && stored.bars.length > 0) {
                        cellOrch.setBarSeries(stored.bars, { preserveView: true });
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    prevCleanCandlesRef.current = chartSettings?.cleanCandles !== false;
  }, [themeMode, chartSettings]);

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

      const ws = workspaceRef.current;
      const chart = ws?.active?.chart;
      const activeCellId = ws?.active?.id ?? 'native-active';
      if (!chart) return;

      const currentReplayTime = ws?.replay?.state?.active
        ? (ws.replay.state.cursorTime ?? replayTimestamp)
        : (isReplayMode ? replayTimestamp : null);

      const res = calculateCurrentResetRatio(
        chart,
        currentReplayTime,
        activeCellId
      );

      if (!res || res.status === 'no_data' || res.status === 'no_renderer') {
        return;
      }

      if (res.status === 'out_of_viewport') {
        console.warn(`[ResetView:LongPress:Native] [Cell ${activeCellId}] Last candle is out of viewport, rejecting reset point operation`);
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
  }, [isReplayMode, replayTimestamp, onSaveResetViewOffsetRatio, onResetAllChartsView, onToast]);

  const handleResetPointerUp = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHoldingResetView(false);

    if (!holdTriggeredRef.current) {
      const ws = workspaceRef.current;
      const liveCells = typeof ws?.cells === 'function' ? ws.cells() : [];
      const targetCells = liveCells.length > 0 ? liveCells : (ws?.active ? [ws.active] : []);
      const currentReplayTime = ws?.replay?.state?.active
        ? (ws.replay.state.cursorTime ?? replayTimestamp)
        : (isReplayMode ? replayTimestamp : null);
      for (const cell of targetCells) {
        const cChart = (cell as any).chart;
        if (cChart) {
          performResetView(
            cChart,
            containerRef.current?.clientWidth || 800,
            resetViewOffsetRatio,
            currentReplayTime,
            cell.id
          );
        }
      }
    } else {
    }
    holdTriggeredRef.current = false;
  }, [resetViewOffsetRatio, isReplayMode, replayTimestamp]);

  const handleResetPointerLeave = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHoldingResetView(false);
    holdTriggeredRef.current = false;
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const distFromBottom = rect.bottom - e.clientY;
    const bottomThreshold = Math.max(rect.height * 0.12, 70);
    setIsHoveringBottom10(distFromBottom <= bottomThreshold);

    if (latestPropsRef.current.isSelectingCutPoint) {
      updateCutPointHover(e.clientX, e.clientY);
    }
  };

  const handleMouseLeave = () => {
    setIsHoveringBottom10(false);
    if (latestPropsRef.current.isSelectingCutPoint) {
      setCutPointHover(null);
    }
  };

  // Auto-disengage Auto Shift when the user intentionally pans the chart by >= 5px
  const panStartRef = useRef<{ x: number; y: number } | null>(null);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button === 0) {
      panStartRef.current = { x: e.clientX, y: e.clientY };
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!panStartRef.current || (e.buttons & 1) !== 1) return;
    if (latestPropsRef.current.replayAutoShift) {
      const dx = Math.abs(e.clientX - panStartRef.current.x);
      const dy = Math.abs(e.clientY - panStartRef.current.y);
      if (dx >= 5 || dy >= 5) {
        panStartRef.current = null;
        latestPropsRef.current.onAutoShiftChange?.(false);
      }
    }
  };

  const handlePointerUp = () => {
    panStartRef.current = null;
  };

  return (
    <div
      ref={containerRef}
      data-testid="vela-native-multichart-viewport"
      data-selecting-cutpoint={isSelectingCutPoint ? 'true' : undefined}
      className={`h-full w-full relative overflow-hidden select-none bg-app-bg ${
        isSelectingCutPoint ? 'cursor-crosshair' : ''
      }`}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Force crosshair cursor across all Vela canvases when selecting cutpoint */}
      {isSelectingCutPoint && (
        <style>{`
          [data-selecting-cutpoint='true'],
          [data-selecting-cutpoint='true'] *,
          [data-selecting-cutpoint='true'] canvas,
          [data-selecting-cutpoint='true'] .vela-cell,
          [data-selecting-cutpoint='true'] .vela-ws-grid {
            cursor: crosshair !important;
          }
        `}</style>
      )}

      {/* Vertical Cut Selection Line & Candle Hover Feedback */}
      {isSelectingCutPoint && cutPointHover && (
        <div
          data-testid="replay-cutpoint-line"
          className="absolute pointer-events-none z-30"
          style={{
            left: `${cutPointHover.x}px`,
            top: `${cutPointHover.top}px`,
            height: `${cutPointHover.height}px`,
          }}
        >
          {/* Dashed Red Vertical Line spanning chart height */}
          <div className="absolute top-0 bottom-0 -left-px w-0.5 border-l-2 border-dashed border-[#f23645]" />

          {/* Timestamp Feedback Chip */}
          <div
            className="absolute top-2 -translate-x-1/2 px-2.5 py-1 rounded bg-[#f23645] text-white font-mono text-[11px] font-bold shadow-lg flex items-center gap-1.5 whitespace-nowrap z-40 select-none animate-in fade-in duration-100"
            style={{
              boxShadow: '0 4px 12px rgba(242, 54, 69, 0.4)',
            }}
          >
            <Scissors className="w-3.5 h-3.5 flex-shrink-0" />
            <span>
              {cutPointHover.time
                ? formatTimestampInTimezone(
                    cutPointHover.time,
                    latestPropsRef.current.chartSettings?.userTimezoneLabel || 'UTC',
                    latestPropsRef.current.chartSettings?.timeFormat || '24h'
                  )
                : 'Click candle to start replay'}
            </span>
          </div>

          {/* Bottom time marker on axis */}
          {cutPointHover.time && (
            <div className="absolute bottom-2 -translate-x-1/2 px-2 py-0.5 rounded bg-surface-elevated/95 border border-[#f23645] text-[#f23645] font-mono text-[10px] font-bold shadow-md whitespace-nowrap select-none">
              Replay from here
            </div>
          )}
        </div>
      )}

      <ResetViewOverlay
        hasData={true}
        isVisible={!(chartSettings?.autoHideResetViewButton ?? true) || isHoveringBottom10 || isHoldingResetView}
        isHoldingResetView={isHoldingResetView}
        onResetPointerDown={handleResetPointerDown}
        onResetPointerUp={handleResetPointerUp}
        onResetPointerLeave={handleResetPointerLeave}
        onResetPointerCancel={handleResetPointerLeave}
        onZoomIn={() => {
          const chart = workspaceRef.current?.active?.chart;
          const activeCellId = workspaceRef.current?.active?.id ?? 'native-active';
          if (chart) performZoomIn(chart, activeCellId);
        }}
        onZoomOut={() => {
          const chart = workspaceRef.current?.active?.chart;
          const activeCellId = workspaceRef.current?.active?.id ?? 'native-active';
          if (chart) performZoomOut(chart, activeCellId);
        }}
        onPanLeft={() => {
          latestPropsRef.current.onAutoShiftChange?.(false);
          const chart = workspaceRef.current?.active?.chart;
          const activeCellId = workspaceRef.current?.active?.id ?? 'native-active';
          if (chart) performPanLeft(chart, activeCellId);
        }}
        onPanRight={() => {
          latestPropsRef.current.onAutoShiftChange?.(false);
          const chart = workspaceRef.current?.active?.chart;
          const activeCellId = workspaceRef.current?.active?.id ?? 'native-active';
          if (chart) performPanRight(chart, activeCellId);
        }}
      />
    </div>
  );
});

VelaNativeMultiChart.displayName = 'VelaNativeMultiChart';
