import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppContext } from '@v2/shell/useAppContext';
import { CaptureModal } from './capture/CaptureModal';
import { ScreenshotPreviewModal } from './capture/ScreenshotPreviewModal';
import { MediaPreviewModal } from './capture/MediaPreviewModal';
import { RecordingFloatingBar } from './capture/RecordingFloatingBar';
import { GifEditorModal } from './capture/GifEditorModal';
import {
  CanvasSelectionOverlay,
  type SelectableChartMeta,
} from './capture/CanvasSelectionOverlay';
import { CustomRegionOverlay } from './capture/CustomRegionOverlay';
import { CountdownOverlay } from './capture/CountdownOverlay';
import { useScreenshotCoordinator } from './capture/coordinator/useScreenshotCoordinator';
import {
  useVideoCoordinator,
  type VideoRecordingTarget,
} from './capture/coordinator/useVideoCoordinator';
import { useGifCoordinator } from './capture/coordinator/useGifCoordinator';
import { FavoriteDrawingToolbar } from './components/FavoriteDrawingToolbar';
import { getCustomBackground } from './vela/customBackgroundStore';
import {
  sampleEdgeLuminancesFromMediaUrl,
  type MediaEdgeLuminances,
} from './settings/mediaThemeExtractor';
import {
  ReplayToolbar,
  loadReplayToolbarState,
  saveReplayToolbarState,
  type ReplayToolbarState,
} from './components/ReplayToolbar';
import { validateChartDatasetHandoff } from './import/importWizardLogic';
import { VelaBridgeWizardModal } from './import/VelaBridgeWizardModal';
import { VelaChartCanvas } from './layout/VelaChartCanvas';
import { WorkspaceGrid } from './layout/WorkspaceGrid';
import { DataManagementModal } from './modals/DataManagementModal';
import { setCleanCandlesEnabled } from './vela/velaDatasetAdapter';
import {
  AccountMismatchModal,
  type AccountMismatchPromptState,
} from './modals/AccountMismatchModal';
import { SymbolSearchModal } from './modals/SymbolSearchModal';
import { TimeframeSearchModal } from './modals/TimeframeSearchModal';
import { RadialQuickMenu } from './quick-menu/RadialQuickMenu';
import type { IndicatorHandle } from '@luxalgo/vela';
import { IndicatorsModal, type IndicatorsModalTab } from '../pine-script/IndicatorsModal';
import { IndicatorSettingsModal } from '../pine-script/IndicatorSettingsModal';
import {
  attachIndicatorPersistence,
  restoreChartIndicators,
} from '../pine-script/indicatorBridge';
import {
  PineEditorPane,
  type PineEditorDock,
  type PineEditorOpenRequest,
} from '../pine-script/PineEditorPane';
import type { ChartSettingsTab } from './types/workspace';
import { WatchlistDeleteModal } from './modals/WorkspaceConfirmModals';
import { WorkspaceToastContainer } from './modals/WorkspaceToastContainer';
import { ChartContextMenu } from './menus/ChartContextMenu';
import {
  removeAllIndicatorsWithHistory,
  type IndicatorHistoryChartLike,
} from './state/indicatorHistoryBridge';
import { VelaFooter } from './panels/VelaFooter';
import { VelaRightSidebar } from './panels/VelaRightSidebar';
import { ChartSettingsModal } from './settings/ChartSettingsModal';
import { useWorkspaceState } from './state/useWorkspaceState';
import {
  mergeLiveTicksIntoWatchlist,
  useLiveSubscriptionCoordinator,
} from './state/useLiveSubscriptionCoordinator';
import { useSingleChartLiveStream } from './live/useSingleChartLiveStream';
import {
  useMultiChartLiveStream,
  type MultiChartStreamDescriptor,
} from './live/useMultiChartLiveStream';
import { useLayoutInitializationCoordinator } from './live/useLayoutInitializationCoordinator';
import {
  getWorkspaceArchitectureMode,
  subscribeWorkspaceArchitectureMode,
} from '../../workspace/architectureMode';
import type { WorkspaceArchitectureMode } from '../../workspace/contracts';
import { unifiedLiveLog } from '../../workspace/liveTrace';
import { useUnifiedWorkspaceRuntime } from '../../workspace/useUnifiedWorkspaceRuntime';
import { useSelectionZoom } from './state/useSelectionZoom';
import { chartStyleToChartType, VELA_DRAWING_TOOLS } from './state/workspaceDefaults';
import { VelaDrawingToolbar } from './toolbars/VelaDrawingToolbar';
import { VelaHeader } from './toolbars/VelaHeader';
import type { LayoutType } from './types/workspace';
import { timeframeToMs, type OHLCV } from '@luxalgo/vela';
import { findBucketBar, aggregateFormingCandle } from './state/replayUtils';
import {
  evaluateStepIntervalCoverage,
  fetchStoredStepTimeframes,
  resolveStepTimeframeInfo,
  type StepIntervalCoverageResult,
  type StoredTimeframeMetadata,
} from './state/replayStepInterval';
import { SingleChartLtfReplaySession } from './state/singleChartLtfReplay';
import { VelaNativeMultiChart, type VelaNativeMultiChartHandle } from './vela/VelaNativeMultiChart';
import {
  executeAnimatedReplayCutOnCharts,
  executeAnimatedReplayStopOnCharts,
  getNativeRenderer,
  stepReplayViewport,
  type ReplayTypewriterState,
  type VelaChartInstanceLike,
} from './vela/velaChartController';
import { toVelaTimeframe, validateAndPrepareVelaDataset } from './vela/velaDatasetAdapter';
import { resolveEffectiveBrokerTimezone } from './vela/velaCanvasSettings';
import { chartOperationCoordinator } from '@v2/state/chartOperationCoordinator';

interface ChartingWorkspacePageProps {
  onNavigateHome: () => void;
}

export const ChartingWorkspacePage: React.FC<ChartingWorkspacePageProps> = ({
  onNavigateHome,
}) => {
  const appCtx = useContext(AppContext);
  const ws = useWorkspaceState({
    initialRestoration: appCtx?.startupRestoration,
    onInvalidateStartupRestoration: appCtx?.invalidateStartupRestoration,
    onSyncRestoredHandoff: appCtx?.syncRestoredHandoff,
  });
  const [chartAreaEl, setChartAreaEl] = useState<HTMLElement | null>(null);

  const isVelaNativeMode = appCtx?.preferences?.multiChartInterface === 'vela_native';
  const nativeMultiChartRef = useRef<VelaNativeMultiChartHandle | null>(null);
  const [nativeActiveCell, setNativeActiveCell] = useState<{ id: string; symbol: string; timeframe: string } | null>(null);
  const [nativeActiveChart, setNativeActiveChart] = useState<VelaChartInstanceLike | null>(null);
  const [isIndicatorsOpen, setIsIndicatorsOpen] = useState(false);
  const [indicatorsInitialTab, setIndicatorsInitialTab] = useState<IndicatorsModalTab>('builtin');
  const [indicatorsShowSaveTemplate, setIndicatorsShowSaveTemplate] = useState(false);
  const [settingsIndicatorHandle, setSettingsIndicatorHandle] = useState<IndicatorHandle | null>(null);
  const restoredIndicatorChartRef = useRef<WeakSet<object>>(new WeakSet());
  const [isPineEditorOpen, setIsPineEditorOpen] = useState(false);
  const [replayToolbarState, setReplayToolbarState] = useState<ReplayToolbarState>(() =>
    loadReplayToolbarState()
  );
  const [isReplayDockPreviewing, setIsReplayDockPreviewing] = useState(false);

  const handleChangeReplayToolbarPos = useCallback((pos: { x: number; y: number }) => {
    setReplayToolbarState((prev) => {
      const next: ReplayToolbarState = { ...prev, position: pos };
      saveReplayToolbarState(next);
      return next;
    });
  }, []);

  const handleChangeReplayToolbarDocked = useCallback(
    (docked: boolean, nextPos?: { x: number; y: number }) => {
      setIsReplayDockPreviewing(false);
      setReplayToolbarState((prev) => {
        const next: ReplayToolbarState = {
          docked,
          position: nextPos ?? prev.position,
        };
        saveReplayToolbarState(next);
        return next;
      });
    },
    []
  );
  const [pineEditorDock, setPineEditorDock] = useState<PineEditorDock>(() => {
    try {
      const saved = window.localStorage.getItem('fx_v2_pine_editor_dock');
      return saved === 'right' ? 'right' : 'bottom';
    } catch {
      return 'bottom';
    }
  });
  const [pineEditorHeight, setPineEditorHeight] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('fx_v2_pine_editor_height'));
      return Number.isFinite(n) && n >= 180 ? n : 300;
    } catch {
      return 300;
    }
  });
  const [pineEditorWidth, setPineEditorWidth] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('fx_v2_pine_editor_width'));
      return Number.isFinite(n) && n >= 320 ? n : 480;
    } catch {
      return 480;
    }
  });
  const [pineEditorOpenRequest, setPineEditorOpenRequest] = useState<PineEditorOpenRequest | null>(null);
  const openPineEditorReqSeqRef = useRef(0);

  const openPineEditorWith = useCallback(
    (req: Omit<PineEditorOpenRequest, 'requestId'>) => {
      openPineEditorReqSeqRef.current += 1;
      setPineEditorOpenRequest({ ...req, requestId: openPineEditorReqSeqRef.current });
      setIsPineEditorOpen(true);
    },
    []
  );
  const [nativeVisibleSymbols, setNativeVisibleSymbols] = useState<string[]>([]);
  const [nativeCells, setNativeCells] = useState<Array<{ id: string; symbol: string; timeframe: string }>>([]);
  const lastPushedSymbolRef = useRef<string | null>(null);
  const lastPushedTfRef = useRef<string | null>(null);

  const visibleChartSymbols = isVelaNativeMode
    ? nativeVisibleSymbols
    : ws.slots
        .slice(0, ws.visibleSlotCount)
        .map((s) => s.symbol)
        .filter((sym): sym is string => typeof sym === 'string' && sym.trim().length > 0);

  const [architectureMode, setArchitectureMode] = useState<WorkspaceArchitectureMode>(() =>
    getWorkspaceArchitectureMode()
  );
  useEffect(() => subscribeWorkspaceArchitectureMode(setArchitectureMode), []);
  const isLegacyArchitecture = architectureMode === 'legacy';
  useEffect(() => {
    unifiedLiveLog('info', `Workspace architecture: ${isLegacyArchitecture ? 'Legacy' : 'Unified'}`);
  }, [isLegacyArchitecture]);

  useLiveSubscriptionCoordinator({
    enabled: isLegacyArchitecture,
    isActiveView: appCtx?.currentView === 'charts',
    isConnected: Boolean(appCtx?.mt5Connection?.connected),
    exePath: appCtx?.mt5Connection?.activeExePath ?? null,
    isWatchlistVisible: ws.activeRightTab === 'watchlist',
    watchlistSymbols: ws.watchlistSymbols,
    visibleChartSymbols,
    onApplyWatchlistTicks: useCallback(
      (tickMap) => {
        ws.applyWatchlistLiveQuotes((prev) => mergeLiveTicksIntoWatchlist(prev, tickMap));
      },
      [ws.applyWatchlistLiveQuotes]
    ),
  });

  const [settingsInitialTab, setSettingsInitialTab] = useState<ChartSettingsTab>('General');
  const [mismatchPrompt, setMismatchPrompt] = useState<AccountMismatchPromptState | null>(null);
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);
  const handledMismatchToastIdsRef = useRef<Set<string>>(new Set());
  const prevActiveAccountIdForCatalogRef = useRef<string | null | undefined>(
    appCtx?.mt5Connection?.activeAccountId
  );

  useEffect(() => {
    const nextAccountId = appCtx?.mt5Connection?.activeAccountId ?? null;
    if (prevActiveAccountIdForCatalogRef.current === undefined) {
      prevActiveAccountIdForCatalogRef.current = nextAccountId;
      return;
    }
    if (prevActiveAccountIdForCatalogRef.current !== nextAccountId) {
      prevActiveAccountIdForCatalogRef.current = nextAccountId;
      ws.invalidateSymbolCatalog();
    }
  }, [appCtx?.mt5Connection?.activeAccountId, ws.invalidateSymbolCatalog]);

  setCleanCandlesEnabled(ws.chartSettings.cleanCandles !== false);

  useEffect(() => {
    setCleanCandlesEnabled(ws.chartSettings.cleanCandles !== false);
  }, [ws.chartSettings.cleanCandles]);

  const handleSwitchAccount = useCallback(
    async (params: { accountId?: string; autoDetectMt5?: boolean }) => {
      const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
      if (!api?.switchActiveAccount) return;
      setIsSwitchingAccount(true);
      try {
        const res = await api.switchActiveAccount(params);
        if (!res?.ok) {
          throw new Error(res?.error_message || 'Failed to switch MT5 account.');
        }
        await appCtx?.refreshMt5Connection();
        if (res.has_imported_data && typeof api.restoreActiveChart === 'function') {
          const restored = await api.restoreActiveChart();
          if (restored?.ok && restored.status === 'restored' && restored.handoff) {
            ws.handleCompleteImportHandoff(restored.handoff);
            ws.setActiveModal(null);
            return;
          }
        }
        ws.setActiveModal('bridgeWizard');
      } finally {
        setIsSwitchingAccount(false);
      }
    },
    [appCtx, ws]
  );

  useEffect(() => {
    const mismatchToast = ws.toasts.find(
      (t) =>
        (t.dedupeKey === 'refresh:account_mismatch' || t.dedupeKey === 'timeframe:account_mismatch') &&
        !handledMismatchToastIdsRef.current.has(t.id)
    );
    if (!mismatchToast) return;
    handledMismatchToastIdsRef.current.add(mismatchToast.id);
    ws.dismissToast(mismatchToast.id);

    if (ws.chartSettings.autoSwitchMt5Account) {
      void handleSwitchAccount({ autoDetectMt5: true });
      return;
    }

    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (typeof api?.probeMt5Account === 'function') {
      void api
        .probeMt5Account()
        .then((probe) => {
          setMismatchPrompt({
            activeLogin: probe?.active_login ?? null,
            activeServer: probe?.active_server ?? null,
            detectedLogin: probe?.login ?? null,
            detectedServer: probe?.server ?? null,
            detectedBroker: probe?.broker_name ?? null,
          });
        })
        .catch(() => {
          setMismatchPrompt({});
        });
    } else {
      setMismatchPrompt({});
    }
  }, [ws.toasts, ws.chartSettings.autoSwitchMt5Account, ws.dismissToast, handleSwitchAccount]);

  useEffect(() => {
    if (!isVelaNativeMode) {
      ws.registerNativeChartBridge(null);
      return;
    }
    ws.registerNativeChartBridge({
      getActiveCell: () => nativeMultiChartRef.current?.getActiveCellInfo() ?? null,
      getCell: (cellId) => nativeMultiChartRef.current?.getCellInfo(cellId) ?? null,
      setCellSymbol: (cellId, sym, allCells) =>
        nativeMultiChartRef.current?.setCellSymbol(cellId, sym, allCells),
      setCellTimeframe: async (cellId, tf, allCells) =>
        await nativeMultiChartRef.current?.setCellTimeframe(cellId, tf, allCells),
      setCellChartStyle: (cellId, style, allCells) =>
        nativeMultiChartRef.current?.setCellChartStyle(cellId, style, allCells),
      applyConfig: (cfg, allCells, extras) =>
        nativeMultiChartRef.current?.applyConfig(cfg, allCells, extras),
      syncActiveCellState: (cellId, patch) => {
        if (patch.symbol) {
          lastPushedSymbolRef.current = patch.symbol;
        }
        if (patch.timeframe) {
          lastPushedTfRef.current = patch.timeframe;
        }
        ws.setActiveNativeCellId(cellId);
        setNativeActiveCell((prev) => ({
          id: cellId,
          symbol: patch.symbol ?? prev?.symbol ?? ws.activeSlot.symbol ?? 'EURUSD',
          timeframe: patch.timeframe ?? prev?.timeframe ?? ws.activeSlot.timeframe ?? '15m',
        }));
      },
      syncVolumeIndicator: (showVolume) => {
        const chart = nativeMultiChartRef.current?.getActiveChart() as IndicatorHistoryChartLike | null;
        if (typeof chart?.indicators !== 'function') return;
        const liveInds = chart.indicators() || [];
        const volHandle = liveInds.find(
          (h) => h.nativeType === 'volume' || h.source === 'volume' || h.title === 'Volume'
        );
        if (showVolume && !volHandle) {
          chart.addNativeIndicator?.('volume');
        } else if (!showVolume && volHandle) {
          volHandle.remove?.();
        }
      },
      resetView: (ratio) => nativeMultiChartRef.current?.resetView(ratio),
    });
    return () => {
      ws.registerNativeChartBridge(null);
    };
  }, [isVelaNativeMode, ws.registerNativeChartBridge]);

  useEffect(() => {
    if (!isVelaNativeMode) return;
    const chart = nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null;
    if (chart && chart !== ws.activeChartInstance) {
      ws.setActiveChartInstance(chart);
    }
  }, [isVelaNativeMode, nativeActiveChart, ws.activeChartInstance, ws.setActiveChartInstance]);

  useEffect(() => {
    if (!isVelaNativeMode || !nativeMultiChartRef.current) return;
    nativeMultiChartRef.current.setDrawingTool(ws.activeTool);
  }, [isVelaNativeMode, ws.activeTool, nativeActiveChart]);

  useEffect(() => {
    if (!isVelaNativeMode || !nativeMultiChartRef.current || !ws.activeSlot.symbol) return;
    if (lastPushedSymbolRef.current === ws.activeSlot.symbol) return;
    lastPushedSymbolRef.current = ws.activeSlot.symbol;
    nativeMultiChartRef.current.setSymbol(ws.activeSlot.symbol, ws.sync.symbol);
    setNativeActiveCell((prev) => (prev ? { ...prev, symbol: ws.activeSlot.symbol || prev.symbol } : null));
  }, [isVelaNativeMode, ws.activeSlot.symbol, ws.sync.symbol]);

  useEffect(() => {
    if (!isVelaNativeMode || !nativeMultiChartRef.current || !ws.activeSlot.timeframe) return;
    if (lastPushedTfRef.current === ws.activeSlot.timeframe) return;
    lastPushedTfRef.current = ws.activeSlot.timeframe;
    nativeMultiChartRef.current.setTimeframe(ws.activeSlot.timeframe, ws.sync.interval);
    setNativeActiveCell((prev) => (prev ? { ...prev, timeframe: ws.activeSlot.timeframe || prev.timeframe } : null));
  }, [isVelaNativeMode, ws.activeSlot.timeframe, ws.sync.interval]);

  useEffect(() => {
    if (!isVelaNativeMode || !nativeMultiChartRef.current) return;
    nativeMultiChartRef.current.setChartStyle(ws.activeSlot.chartStyle);
  }, [isVelaNativeMode, ws.activeSlot.chartStyle]);

  useEffect(() => {
    if (
      isVelaNativeMode &&
      ws.autoRefreshState.active &&
      (ws.autoRefreshState.status === 'awaiting_chart' ||
        ws.autoRefreshState.status === 'applying_updated_dataset' ||
        ws.hasActiveDataset)
    ) {
      chartOperationCoordinator.clearAutoRefreshOverlay();
    }
  }, [isVelaNativeMode, ws.autoRefreshState.active, ws.autoRefreshState.status, ws.hasActiveDataset]);

  const activeToolLabel = ws.activeTool
    ? VELA_DRAWING_TOOLS.find((t) => t.id === ws.activeTool)?.name ?? ws.activeTool
    : null;
  const activeEffectiveSlot =
    isVelaNativeMode && nativeActiveCell?.symbol && nativeActiveCell?.timeframe
      ? { ...ws.activeSlot, symbol: nativeActiveCell.symbol, timeframe: nativeActiveCell.timeframe }
      : ws.activeSlot;
  const activeDataset = ws.getSlotDataset(activeEffectiveSlot);

  const brokerTz = resolveEffectiveBrokerTimezone(ws.chartSettings);
  const preparedDataset = React.useMemo(() => {
    if (!activeDataset) return null;
    try {
      return validateAndPrepareVelaDataset(activeDataset, brokerTz);
    } catch {
      return null;
    }
  }, [activeDataset, brokerTz]);

  const activeDatasetDigits =
    typeof activeDataset?.symbol_metadata?.digits === 'number'
      ? activeDataset.symbol_metadata.digits
      : undefined;
  const activeDatasetBarCount =
    typeof preparedDataset?.barCount === 'number'
      ? preparedDataset.barCount
      : typeof activeDataset?.bar_count === 'number'
      ? activeDataset.bar_count
      : undefined;
  const activeDatasetRangeStartMs = preparedDataset?.rangeStartMs ?? undefined;
  const activeDatasetRangeEndMs = preparedDataset?.rangeEndMs ?? undefined;

  const effectiveSymbol =
    isVelaNativeMode && nativeActiveCell?.symbol
      ? nativeActiveCell.symbol
      : ws.activeSlot.symbol;
  const effectiveTimeframe =
    isVelaNativeMode && nativeActiveCell?.timeframe
      ? nativeActiveCell.timeframe
      : ws.activeSlot.timeframe;

  const screenshotCoordinator = useScreenshotCoordinator({
    chartAreaEl,
    activeChart: isVelaNativeMode
      ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
      : ws.activeChartInstance,
    activeSymbol: effectiveSymbol,
    activeTimeframe: effectiveTimeframe,
    captureSettings: ws.captureSettings,
    onToast: ws.pushToast,
  });

  const resolveCaptureChartEntries = useCallback(() => {
    if (isVelaNativeMode) {
      return nativeMultiChartRef.current?.getChartEntries() ?? [];
    }
    if (typeof document === 'undefined') return [];
    const slotEls = Array.from(document.querySelectorAll<HTMLElement>('[data-chart-slot-index]'));
    return slotEls.map((element) => {
      const idxAttr = element.getAttribute('data-chart-slot-index');
      const idx = idxAttr !== null ? Number(idxAttr) : 0;
      const chart = Number.isFinite(idx) ? (ws.getChartHandleBySlot(idx)?.getChart() ?? null) : null;
      return { element, chart };
    });
  }, [isVelaNativeMode, ws]);

  const videoCoordinator = useVideoCoordinator({
    chartAreaEl,
    chartsResolver: resolveCaptureChartEntries,
    activeSlotIndex: ws.activeSlotIndex,
    activeSymbol: effectiveSymbol,
    activeTimeframe: effectiveTimeframe,
    captureSettings: ws.captureSettings,
    onToast: ws.pushToast,
  });

  const gifCoordinator = useGifCoordinator({
    chartAreaEl,
    chartsResolver: resolveCaptureChartEntries,
    customSaveDir: ws.captureSettings.saveDirectories?.gif,
    onToast: ws.pushToast,
  });

  const [videoFlowStep, setVideoFlowStep] = useState<
    'idle' | 'selecting_canvas' | 'selecting_custom_region' | 'countdown'
  >('idle');
  const [pendingVideoTarget, setPendingVideoTarget] = useState<VideoRecordingTarget | null>(null);

  const getSelectableChartsMeta = useCallback((): SelectableChartMeta[] => {
    if (isVelaNativeMode) {
      const entries = nativeMultiChartRef.current?.getChartEntries() ?? [];
      return entries.map((_, idx) => ({
        slotIndex: idx,
        symbol: effectiveSymbol ?? undefined,
        timeframe: effectiveTimeframe,
      }));
    }
    return ws.slots.map((s, idx) => ({
      slotIndex: idx,
      symbol: s.symbol ?? undefined,
      timeframe: s.timeframe,
    }));
  }, [isVelaNativeMode, effectiveSymbol, effectiveTimeframe, ws.slots]);

  const confirmVideoTarget = useCallback(
    (target: VideoRecordingTarget) => {
      const countdown = ws.captureSettings.videoConfig.countdownSeconds;
      if (countdown > 0) {
        setPendingVideoTarget(target);
        setVideoFlowStep('countdown');
      } else {
        setPendingVideoTarget(null);
        setVideoFlowStep('idle');
        videoCoordinator.startRecording(target);
      }
    },
    [ws.captureSettings.videoConfig.countdownSeconds, videoCoordinator]
  );

  const proceedVideoSelection = useCallback(() => {
    const cfg = ws.captureSettings.videoConfig;
    if (cfg.areaMode === 'custom') {
      setVideoFlowStep('selecting_custom_region');
      return;
    }
    const entries = resolveCaptureChartEntries();
    if (entries.length > 1) {
      setVideoFlowStep('selecting_canvas');
      return;
    }
    const singleTarget: VideoRecordingTarget = {
      type: 'canvas',
      slotIndex: ws.activeSlotIndex,
      symbol: effectiveSymbol ?? undefined,
      timeframe: effectiveTimeframe,
    };
    confirmVideoTarget(singleTarget);
  }, [
    ws.captureSettings.videoConfig,
    ws.activeSlotIndex,
    effectiveSymbol,
    effectiveTimeframe,
    resolveCaptureChartEntries,
    confirmVideoTarget,
  ]);

  useSelectionZoom({
    chartAreaEl,
    isZoomInActive: ws.activeTool === 'zoomIn',
    resolveLiveActiveChart: ws.resolveLiveActiveChart,
    onPushZoomHistory: ws.pushZoomHistory,
    onZoomComplete: () => ws.handleSelectCursor('cross'),
  });

  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!chartAreaEl) return;
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && target.closest('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      e.stopPropagation();
      setContextMenuPos({ x: e.clientX, y: e.clientY });
    };
    chartAreaEl.addEventListener('contextmenu', handleContextMenu, true);
    return () => {
      chartAreaEl.removeEventListener('contextmenu', handleContextMenu, true);
    };
  }, [chartAreaEl]);

  const handleRemoveAllIndicators = useCallback(() => {
    const liveChart = ws.resolveLiveActiveChart() as IndicatorHistoryChartLike | null;
    if (!liveChart) return;
    try {
      removeAllIndicatorsWithHistory(liveChart);
    } catch {
      /* ignore non-fatal indicator clear error */
    }
  }, [ws]);
  const isSingleChartLayout = ws.visibleSlotCount <= 1;
  const canonicalChartTf =
    resolveStepTimeframeInfo(effectiveTimeframe)?.canonicalId ?? effectiveTimeframe;

  const [storedStepTimeframes, setStoredStepTimeframes] = useState<StoredTimeframeMetadata[]>([]);
  const [selectedStepInterval, setSelectedStepInterval] = useState<string>(canonicalChartTf);
  const [ltfDatasetRevision, setLtfDatasetRevision] = useState(0);

  const ltfDatasetsCacheRef = useRef<
    Map<string, { bars: readonly OHLCV[]; gapReport: import('../../types/electron.d.ts').Mt5GapReport | null }>
  >(new Map());
  const singleChartLtfSessionRef = useRef<SingleChartLtfReplaySession | null>(null);
  const ltfPlayTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ltfTypewriterStateRef = useRef<ReplayTypewriterState>({ animatingUntil: 0 });
  const ltfCursorOverrideRef = useRef<number | null>(null);

  const clearLtfPlayTimer = useCallback(() => {
    if (ltfPlayTimerRef.current !== null) {
      clearInterval(ltfPlayTimerRef.current);
      ltfPlayTimerRef.current = null;
    }
  }, []);

  // Sync corner controls auto-hide preference to root attribute for CSS control
  useEffect(() => {
    document.documentElement.dataset.fxAutohideCornerControls = String(
      Boolean(ws.chartSettings.autoHideCornerControls)
    );
  }, [ws.chartSettings.autoHideCornerControls]);

  // Full App Glass wallpaper mode: load background media and sync frosted chrome CSS variables
  const [fullAppBgMedia, setFullAppBgMedia] = useState<{
    url: string;
    kind: 'image' | 'video';
    edges?: MediaEdgeLuminances;
  } | null>(null);
  const isFullMediaBgActive =
    ws.chartSettings.backgroundType === 'Custom Image' &&
    ws.chartSettings.appThemeMatchMode === 'full_media' &&
    Boolean(ws.chartSettings.backgroundImageId);

  useEffect(() => {
    const mediaId = ws.chartSettings.backgroundImageId;
    if (!isFullMediaBgActive || !mediaId) {
      setFullAppBgMedia(null);
      return;
    }
    let cancelled = false;
    void getCustomBackground(mediaId).then((loaded) => {
      if (cancelled) return;
      if (loaded?.url) {
        const kind: 'image' | 'video' = loaded.kind === 'video' ? 'video' : 'image';
        setFullAppBgMedia({ url: loaded.url, kind });
        void sampleEdgeLuminancesFromMediaUrl(loaded.url, kind)
          .then((edges) => {
            if (!cancelled) {
              setFullAppBgMedia((prev) =>
                prev && prev.url === loaded.url ? { ...prev, edges } : prev
              );
            }
          })
          .catch(() => {
            /* keep default contrast fallback */
          });
      } else {
        setFullAppBgMedia(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isFullMediaBgActive, ws.chartSettings.backgroundImageId]);

  useEffect(() => {
    const root = document.documentElement;
    if (isFullMediaBgActive && fullAppBgMedia?.url) {
      root.dataset.fxFullMediaBg = 'true';
      root.dataset.fxChromeEffect = ws.chartSettings.chromeGlassEffect ?? 'glass';
      const op = Math.max(0, Math.min(1, (ws.chartSettings.chromeGlassOpacity ?? 13) / 100));
      const bl = Math.max(0, Math.min(40, ws.chartSettings.chromeGlassBlur ?? 18));
      root.style.setProperty('--fx-chrome-opacity', String(op));
      root.style.setProperty('--fx-chrome-blur', `${bl}px`);

      // Compute auto-contrast text/icon colors for each edge based on wallpaper luminance + overlay opacity.
      // Read theme surface luminance directly from React state first so it's never stale during a theme switch.
      const themeMode = ws.chartSettings.uiThemeMode || 'dark';
      const isDarkMode = themeMode === 'dark' || themeMode === 'amoled';
      const hexToLum = (hex: string): number | null => {
        const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
        if (!m) return null;
        const n = parseInt(m[1], 16);
        return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
      };
      const paletteSurfaceHex = ws.chartSettings.customPalette?.bgSurface;
      const surfaceLum =
        (paletteSurfaceHex ? hexToLum(paletteSurfaceHex) : null) ??
        hexToLum(getComputedStyle(root).getPropertyValue('--bg-surface')) ??
        (isDarkMode ? 0.12 : 0.96);

      // Keep solid popovers/dropdowns nested inside glass chrome using the panel surface's true contrast
      const panelIsDark = surfaceLum < 0.5;
      root.style.setProperty(
        '--fx-panel-fg',
        ws.chartSettings.customPalette?.textPrimary ?? (panelIsDark ? '#f8fafc' : '#0f172a')
      );
      root.style.setProperty(
        '--fx-panel-secondary',
        ws.chartSettings.customPalette?.textSecondary ?? (panelIsDark ? '#cbd5e1' : '#334155')
      );
      root.style.setProperty(
        '--fx-panel-muted',
        ws.chartSettings.customPalette?.textMuted ?? (panelIsDark ? '#94a3b8' : '#64748b')
      );

      const fallbackLum = isDarkMode ? 0.2 : 0.9;
      const edges = fullAppBgMedia.edges ?? {
        top: fallbackLum,
        left: fallbackLum,
        right: fallbackLum,
        bottom: fallbackLum,
      };
      // Pill buttons inside header render on bg-app-bg/60 over the top edge, so compute their contrast separately
      const paletteAppHex = ws.chartSettings.customPalette?.bgApp;
      const appBgLum =
        (paletteAppHex ? hexToLum(paletteAppHex) : null) ??
        hexToLum(getComputedStyle(root).getPropertyValue('--bg-app')) ??
        surfaceLum;
      const topEffectiveLum = edges.top * (1 - op) + surfaceLum * op;
      const pillEffectiveLum = topEffectiveLum * 0.4 + appBgLum * 0.6;
      const pillLightText = pillEffectiveLum < 0.56;
      root.style.setProperty('--fx-pill-fg', pillLightText ? '#f8fafc' : '#0f172a');
      root.style.setProperty(
        '--fx-pill-muted',
        pillLightText ? 'rgba(248, 250, 252, 0.90)' : 'rgba(15, 23, 42, 0.85)'
      );
      const applyEdge = (name: 'top' | 'left' | 'right' | 'bottom', rawLum: number) => {
        const effectiveLum = rawLum * (1 - op) + surfaceLum * op;
        const useLightText = effectiveLum < 0.58;
        root.style.setProperty(`--fx-edge-fg-${name}`, useLightText ? '#f8fafc' : '#0f172a');
        root.style.setProperty(
          `--fx-edge-muted-${name}`,
          useLightText ? 'rgba(248, 250, 252, 0.92)' : 'rgba(15, 23, 42, 0.88)'
        );
        root.style.setProperty(
          `--fx-edge-shadow-${name}`,
          useLightText ? 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45))' : 'none'
        );
      };
      applyEdge('top', edges.top);
      applyEdge('left', edges.left);
      applyEdge('right', edges.right);
      applyEdge('bottom', edges.bottom);
    } else {
      delete root.dataset.fxFullMediaBg;
      delete root.dataset.fxChromeEffect;
      root.style.removeProperty('--fx-chrome-opacity');
      root.style.removeProperty('--fx-chrome-blur');
      root.style.removeProperty('--fx-panel-fg');
      root.style.removeProperty('--fx-panel-secondary');
      root.style.removeProperty('--fx-panel-muted');
      root.style.removeProperty('--fx-pill-fg');
      root.style.removeProperty('--fx-pill-muted');
      for (const name of ['top', 'left', 'right', 'bottom'] as const) {
        root.style.removeProperty(`--fx-edge-fg-${name}`);
        root.style.removeProperty(`--fx-edge-muted-${name}`);
        root.style.removeProperty(`--fx-edge-shadow-${name}`);
      }
    }
    return () => {
      delete root.dataset.fxFullMediaBg;
      delete root.dataset.fxChromeEffect;
    };
  }, [
    isFullMediaBgActive,
    fullAppBgMedia,
    ws.chartSettings.chromeGlassEffect,
    ws.chartSettings.chromeGlassOpacity,
    ws.chartSettings.chromeGlassBlur,
    ws.chartSettings.uiThemeMode,
    ws.chartSettings.customPalette,
  ]);

  // Prevent Vela's broken collapsed+maximized blank chart state and inject the
  // missing Delete indicator button into each indicator sub-pane control cluster.
  useEffect(() => {
    const DELETE_SVG =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M18 7h5v1h-2.01l-1.33 14.64a1.5 1.5 0 0 1-1.5 1.36H9.84a1.5 1.5 0 0 1-1.49-1.36L7.01 8H5V7h5V6c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v1Zm-6-2a1 1 0 0 0-1 1v1h6V6a1 1 0 0 0-1-1h-4ZM8.02 8l1.32 14.54a.5.5 0 0 0 .5.46h8.33a.5.5 0 0 0 .5-.46L19.99 8H8.02Z"/></svg>';

    const injectDeleteButtons = () => {
      const clusters = document.querySelectorAll<HTMLElement>(
        "div:not([style*='top: 4px']):has(> .vela-pc-btn)"
      );
      clusters.forEach((cluster) => {
        if (cluster.querySelector(':scope > .fx-pane-delete-btn')) return;
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'vela-pc-btn fx-pane-delete-btn';
        delBtn.dataset.role = 'delete';
        delBtn.title = 'Remove indicator pane';
        delBtn.setAttribute('aria-label', 'Remove indicator pane');
        delBtn.innerHTML = DELETE_SVG;
        delBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          const activeChart = isVelaNativeMode
            ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
            : ws.activeChartInstance;
          const indicators = (
            activeChart as { indicators?: () => Array<{ paneId?: string; remove?: () => void }> } | null
          )?.indicators?.();
          if (!Array.isArray(indicators) || indicators.length === 0) return;
          // Remove the sub-pane indicator matching this cluster (fallback to last sub-pane indicator).
          const subIndicators = indicators.filter((ind) => ind.paneId && ind.paneId !== 'main' && ind.paneId !== '0');
          const target = subIndicators[subIndicators.length - 1] ?? indicators[indicators.length - 1];
          target?.remove?.();
        });
        const collapseBtn = cluster.querySelector(':scope > .vela-pc-btn[data-role="collapse"]');
        if (collapseBtn) {
          cluster.insertBefore(delBtn, collapseBtn);
        } else {
          cluster.appendChild(delBtn);
        }
      });
    };

    const onCaptureClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      const maxBtn = target?.closest?.('.vela-pc-btn[data-role="maximize"]') as HTMLButtonElement | null;
      if (!maxBtn) return;
      const cluster = maxBtn.parentElement;
      const collapseBtn = cluster?.querySelector<HTMLButtonElement>('.vela-pc-btn[data-role="collapse"].vela-pc-on');
      if (collapseBtn) {
        collapseBtn.click();
      }
    };

    injectDeleteButtons();
    const observer = new MutationObserver(() => injectDeleteButtons());
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('click', onCaptureClick, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('click', onCaptureClick, true);
    };
  }, [isVelaNativeMode, nativeActiveChart, ws.activeChartInstance]);

  // Discover stored timeframes for the active symbol and reset Step Interval when chart symbol/tf/layout changes
  useEffect(() => {
    let cancelled = false;
    clearLtfPlayTimer();
    singleChartLtfSessionRef.current = null;
    ltfCursorOverrideRef.current = null;
    setSelectedStepInterval(canonicalChartTf);

    void fetchStoredStepTimeframes(effectiveSymbol, effectiveTimeframe).then((options) => {
      if (!cancelled) {
        setStoredStepTimeframes(options);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [effectiveSymbol, effectiveTimeframe, canonicalChartTf, isSingleChartLayout, clearLtfPlayTimer]);

  // Clean up LTF timer on unmount or when exiting replay mode
  useEffect(() => {
    if (!ws.isReplayMode) {
      clearLtfPlayTimer();
      singleChartLtfSessionRef.current = null;
      ltfCursorOverrideRef.current = null;
    }
  }, [ws.isReplayMode, clearLtfPlayTimer]);

  useEffect(() => clearLtfPlayTimer, [clearLtfPlayTimer]);

  // Evaluate availability & coverage for every discovered Step Interval against the current HTF bucket + cursor
  const stepIntervalOptions: StepIntervalCoverageResult[] = React.useMemo(() => {
    const htfBars = preparedDataset?.bars ?? [];
    const currentTs = ws.isReplayMode ? ws.replayTimestamp : null;
    const bucketStart =
      currentTs !== null && htfBars.length > 0
        ? findBucketBar(currentTs, htfBars)?.current.time ?? null
        : null;

    return storedStepTimeframes.map((candidate) => {
      const cacheKey = `${effectiveSymbol ?? ''}::${candidate.canonicalId}`;
      const cached = ltfDatasetsCacheRef.current.get(cacheKey);
      return evaluateStepIntervalCoverage({
        candidate,
        chartTimeframe: effectiveTimeframe,
        bucketStart,
        replayTimestamp: currentTs,
        bars: cached?.bars,
        gapReport: cached?.gapReport,
        brokerTimezone: brokerTz,
      });
    });
  }, [
    storedStepTimeframes,
    effectiveSymbol,
    effectiveTimeframe,
    preparedDataset?.bars,
    ws.isReplayMode,
    ws.replayTimestamp,
    brokerTz,
    ltfDatasetRevision,
  ]);

  const nativeBounds = isVelaNativeMode ? nativeMultiChartRef.current?.getReplayBounds() : null;
  const replayMinTimestamp =
    nativeBounds?.first ??
    preparedDataset?.rangeStartMs ??
    null;
  const replayMaxTimestamp =
    nativeBounds?.last ??
    preparedDataset?.rangeEndMs ??
    null;
  const hasReplayData = Boolean(
    preparedDataset && preparedDataset.bars.length > 0
  );

  const remainingReplayBars = useMemo<number | null>(() => {
    if (!ws.isReplayMode) return null;
    const activeChart = isVelaNativeMode
      ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
      : ws.activeChartInstance;
    const nativeRem = (
      activeChart as { replay?: { state?: { remaining?: number } } } | null
    )?.replay?.state?.remaining;
    if (typeof nativeRem === 'number' && Number.isFinite(nativeRem)) {
      return Math.max(0, nativeRem);
    }
    const bars = preparedDataset?.bars;
    const ts = ws.replayTimestamp;
    if (!bars || bars.length === 0 || typeof ts !== 'number' || !Number.isFinite(ts)) {
      return null;
    }
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const barTime = bars[mid]?.time ?? 0;
      if (barTime <= ts) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, bars.length - lo);
  }, [
    ws.isReplayMode,
    ws.replayTimestamp,
    ws.activeChartInstance,
    isVelaNativeMode,
    nativeActiveChart,
    preparedDataset?.bars,
  ]);

  const notifyDisconnected = (featureName: string) => {
    ws.showNotice(`${featureName}: Backend & chart engine integration is not connected yet.`);
  };

  const handleSaveRecentColor = (rgbaColor: string) => {
    ws.setRecentColors((prev) => {
      const filtered = prev.filter((c) => c !== rgbaColor && c !== '');
      return [rgbaColor, ...filtered].slice(0, 8);
    });
  };

  const syncOtherChartsToTimestamp = useCallback(
    (driverSlotIndex: number, canonicalTimestamp: number) => {
      const allHandles = ws.getAllChartHandles();
      const driverSlot = ws.slots[driverSlotIndex];
      const driverHandle = allHandles[driverSlotIndex];
      const driverSymbol = driverSlot?.symbol;
      const driverTimeframe = driverSlot?.timeframe;
      const driverTfMs = driverTimeframe ? timeframeToMs(toVelaTimeframe(driverTimeframe)) : 0;
      const driverBars = driverHandle?.getRevealedBars?.() ?? driverHandle?.getDataset?.()?.bars ?? [];

      allHandles.forEach((handle, slotIdx) => {
        if (slotIdx === driverSlotIndex) return;
        const chart = handle.getChart() as any;
        if (!chart || !chart.replay?.state?.active) return;

        const slot = ws.slots[slotIdx];
        const slotTfMs = slot?.timeframe ? timeframeToMs(toVelaTimeframe(slot.timeframe)) : 0;
        const isEligibleHTF = Boolean(
          driverSymbol &&
          slot?.symbol === driverSymbol &&
          driverTfMs > 0 &&
          slotTfMs > driverTfMs
        );

        if (!isEligibleHTF) {
          let safetyLimit = 1000;
          while (
            safetyLimit-- > 0 &&
            chart.replay.state.nextTime !== null &&
            typeof chart.replay.state.nextTime === 'number' &&
            chart.replay.state.nextTime <= canonicalTimestamp
          ) {
            const advanced = chart.replay.step();
            if (!advanced) break;
          }
          return;
        }

        // --- Eligible Higher-Timeframe Secondary Chart ---
        const secondaryDataset = handle.getDataset?.();
        const secondaryBars = secondaryDataset?.bars ?? [];
        const bucketInfo = findBucketBar(canonicalTimestamp, secondaryBars);

        if (!bucketInfo) {
          return;
        }

        const bucketStart = bucketInfo.current.time;

        // 1. Finalize any queued bars that opened strictly before the current forming bucket
        let safetyLimit = 1000;
        while (
          safetyLimit-- > 0 &&
          chart.replay.state.nextTime !== null &&
          typeof chart.replay.state.nextTime === 'number' &&
          chart.replay.state.nextTime < bucketStart
        ) {
          const advanced = chart.replay.step();
          if (!advanced) break;
        }

        // 2. Synthesize and update forming candle from revealed driver bars
        const formingCandle = aggregateFormingCandle(bucketStart, canonicalTimestamp, driverBars);
        if (formingCandle) {
          handle.updateFormingBar(formingCandle);
        }
      });
    },
    [ws]
  );

  const applyFormingBarToActiveSingleChart = useCallback(
    (bar: OHLCV) => {
      if (isVelaNativeMode) {
        nativeMultiChartRef.current?.updateFormingBar(bar);
      } else {
        ws.getActiveChartHandle()?.updateFormingBar(bar);
      }
    },
    [isVelaNativeMode, ws]
  );

  const singleChartTfInfo = resolveStepTimeframeInfo(effectiveTimeframe);
  const handleLiveIncrementalSync = useCallback(
    (symbol?: string, timeframe?: string): Promise<boolean> | void => {
      if (symbol && timeframe) {
        return ws.handleRefreshPair(symbol, timeframe);
      }
      void ws.handleRefreshChart();
    },
    [ws.handleRefreshPair, ws.handleRefreshChart]
  );

  const multiChartDescriptors: MultiChartStreamDescriptor[] = useMemo(() => {
    if (isVelaNativeMode) {
      if (nativeCells.length > 0) {
        return nativeCells
          .filter((c) => c.symbol && c.timeframe)
          .map((c) => {
            const tfInfo = resolveStepTimeframeInfo(c.timeframe);
            const handoff = ws.importedDatasets?.[`${c.symbol}::${tfInfo?.canonicalId ?? c.timeframe}`];
            return {
              chartId: c.id,
              symbol: c.symbol,
              timeframe: tfInfo?.canonicalId ?? c.timeframe,
              durationMs: tfInfo?.durationMs ?? null,
              lastHistoricalClosedMs: handoff?.range_end_ms ?? null,
              isSyncing: Boolean(ws.isRefreshing),
            };
          });
      }
      return [];
    }
    return ws.slots
      .slice(0, ws.visibleSlotCount)
      .filter((s) => typeof s.symbol === 'string' && s.symbol.trim().length > 0 && s.timeframe)
      .map((s, idx) => {
        const tfInfo = resolveStepTimeframeInfo(s.timeframe);
        const handoff = ws.getSlotDataset(s);
        return {
          chartId: String(idx),
          symbol: s.symbol as string,
          timeframe: tfInfo?.canonicalId ?? s.timeframe,
          durationMs: tfInfo?.durationMs ?? null,
          lastHistoricalClosedMs: handoff?.range_end_ms ?? null,
          isSyncing: Boolean(ws.isRefreshing),
        };
      });
  }, [isVelaNativeMode, nativeCells, ws.slots, ws.visibleSlotCount, ws.importedDatasets, ws.isRefreshing]);

  const isMultiChartLive = multiChartDescriptors.length > 1;
  const layoutInitKey = `${isVelaNativeMode ? 'native' : 'custom'}:${ws.layoutType}:${ws.visibleSlotCount}`;
  const layoutTargetKeys = useMemo(
    () => multiChartDescriptors.map((d) => d.chartId),
    [multiChartDescriptors]
  );
  const layoutInit = useLayoutInitializationCoordinator(layoutInitKey, layoutTargetKeys);

  const unifiedRuntimeRef = useRef<((ev: Parameters<typeof ws.handleChartLifecycleChange>[0]) => void) | null>(null);
  const handleCoordinatedChartLifecycle = useCallback(
    (event: Parameters<typeof ws.handleChartLifecycleChange>[0]) => {
      ws.handleChartLifecycleChange(event);
      if (!isLegacyArchitecture) {
        unifiedRuntimeRef.current?.(event);
        return;
      }
      const key = event.cellId ?? String(event.slotIndex);
      if (event.status === 'initializing') {
        layoutInit.markChartLoading(key);
      } else if (event.status === 'ready') {
        layoutInit.markChartReady(key);
      } else if (event.status === 'error') {
        layoutInit.markChartError(key, event.error || 'Failed to load chart dataset.');
      }
    },
    [isLegacyArchitecture, ws.handleChartLifecycleChange, layoutInit.markChartLoading, layoutInit.markChartReady, layoutInit.markChartError]
  );

  const missingChartHandleLoggedRef = useRef<Set<string>>(new Set());
  const isReplayModeRef = useRef(ws.isReplayMode);
  isReplayModeRef.current = ws.isReplayMode;

  const applyFormingBarToChartId = useCallback(
    (chartId: string, bar: OHLCV, resolvedSlotIndex?: number) => {
      if (isReplayModeRef.current) return;
      if (isVelaNativeMode) {
        if (!nativeMultiChartRef.current) {
          if (!isLegacyArchitecture && !missingChartHandleLoggedRef.current.has(chartId)) {
            missingChartHandleLoggedRef.current.add(chartId);
            unifiedLiveLog('warn', `Chart handle unavailable: ${chartId} (mode: vela_native)`, { chartId });
          }
          return;
        }
        missingChartHandleLoggedRef.current.delete(chartId);
        nativeMultiChartRef.current.updateCellFormingBar(chartId, bar);
      } else {
        const parsedIdx = Number(chartId);
        const slotIdx =
          typeof resolvedSlotIndex === 'number' && Number.isFinite(resolvedSlotIndex)
            ? resolvedSlotIndex
            : parsedIdx;
        const handle = Number.isFinite(slotIdx) ? ws.getChartHandleBySlot(slotIdx) : null;
        if (!handle) {
          if (!isLegacyArchitecture && !missingChartHandleLoggedRef.current.has(chartId)) {
            missingChartHandleLoggedRef.current.add(chartId);
            unifiedLiveLog('warn', `Chart handle unavailable: ${chartId} (mode: custom)`, {
              chartId,
              slotIdx: Number.isFinite(slotIdx) ? slotIdx : null,
            });
          }
          return;
        }
        missingChartHandleLoggedRef.current.delete(chartId);
        handle.updateFormingBar(bar);
      }
    },
    [isLegacyArchitecture, isVelaNativeMode, ws]
  );

  // Single-chart live streaming (preserved untouched when <= 1 chart is active)
  const singleStreamStatus = useSingleChartLiveStream({
    enabled: isLegacyArchitecture,
    isActiveView: appCtx?.currentView === 'charts' && !isMultiChartLive,
    suppressDeactivateClear: isMultiChartLive,
    isConnected: Boolean(appCtx?.mt5Connection?.connected),
    isReplayMode: ws.isReplayMode,
    isSyncing: Boolean(ws.isRefreshing),
    exePath: appCtx?.mt5Connection?.activeExePath ?? null,
    symbol: effectiveSymbol ?? null,
    timeframe: singleChartTfInfo?.canonicalId ?? effectiveTimeframe ?? null,
    durationMs: singleChartTfInfo?.durationMs ?? null,
    lastHistoricalClosedMs: activeDataset?.range_end_ms ?? null,
    brokerTimezone: brokerTz,
    onApplyFormingBar: applyFormingBarToActiveSingleChart,
    onRequestIncrementalSync: handleLiveIncrementalSync,
  });

  // Multi-chart live streaming (gated until layoutInit confirms all charts are ready)
  const multiStreamStatus = useMultiChartLiveStream({
    enabled: isLegacyArchitecture,
    isActiveView: appCtx?.currentView === 'charts' && isMultiChartLive && layoutInit.snapshot.isLiveAllowed,
    suppressDeactivateClear: !isMultiChartLive && Boolean(effectiveSymbol && effectiveTimeframe),
    isConnected: Boolean(appCtx?.mt5Connection?.connected),
    isReplayMode: ws.isReplayMode,
    exePath: appCtx?.mt5Connection?.activeExePath ?? null,
    brokerTimezone: brokerTz,
    charts: multiChartDescriptors,
    onApplyFormingBar: applyFormingBarToChartId,
    onRequestIncrementalSync: handleLiveIncrementalSync,
  });

  // New unified workspace runtime (active exclusively when architectureMode === 'new')
  const unifiedRuntime = useUnifiedWorkspaceRuntime({
    enabled: !isLegacyArchitecture,
    mode: isVelaNativeMode ? 'vela_native' : 'custom',
    isActiveView: appCtx?.currentView === 'charts',
    isConnected: Boolean(appCtx?.mt5Connection?.connected),
    isReplayMode: ws.isReplayMode,
    accountId: appCtx?.mt5Connection?.activeAccountId ?? null,
    terminalId: appCtx?.mt5Connection?.activeTerminalId ?? null,
    exePath: appCtx?.mt5Connection?.activeExePath ?? null,
    brokerTimezone: brokerTz ?? null,
    layoutType: ws.layoutType,
    slots: ws.slots,
    activeSlotIndex: ws.activeSlotIndex,
    syncSymbol: ws.sync.symbol,
    isWatchlistVisible: ws.activeRightTab === 'watchlist',
    watchlistSymbols: ws.watchlistSymbols,
    onApplyWatchlistTicks: ws.applyWatchlistLiveQuotes,
    onApplyFormingBar: applyFormingBarToChartId,
    onApplyVerifiedChartDataset: async (chartId, handoff) => {
      ws.recordVerifiedHandoff(handoff);
      if (isVelaNativeMode) {
        await nativeMultiChartRef.current?.applyCellVerifiedDataset(chartId, handoff);
      }
    },
    getExistingHandoff: (symbol, timeframe) => {
      const candidate = ws.importedDatasets[`${symbol}::${timeframe}`];
      return validateChartDatasetHandoff(candidate) ? candidate : null;
    },
    onSyncLayoutState: (nextLayout) => {
      ws.handleSelectLayout(nextLayout);
    },
    onAccountMismatch: () => {
      if (ws.chartSettings.autoSwitchMt5Account) {
        void handleSwitchAccount({ autoDetectMt5: true });
        return;
      }
      const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
      if (typeof api?.probeMt5Account === 'function') {
        void api
          .probeMt5Account()
          .then((probe) => {
            setMismatchPrompt({
              activeLogin: probe?.active_login ?? null,
              activeServer: probe?.active_server ?? null,
              detectedLogin: probe?.login ?? null,
              detectedServer: probe?.server ?? null,
              detectedBroker: probe?.broker_name ?? null,
            });
          })
          .catch(() => {
            setMismatchPrompt({});
          });
      } else {
        setMismatchPrompt({});
      }
    },
  });
  unifiedRuntimeRef.current = unifiedRuntime.notifyChartLifecycle;

  useEffect(() => {
    if (!isLegacyArchitecture) {
      unifiedRuntime.notifyLayoutRendered(ws.layoutType);
    }
  }, [isLegacyArchitecture, ws.layoutType, unifiedRuntime.notifyLayoutRendered]);

  const activeMt5Account =
    appCtx?.mt5Connection?.accounts?.find(
      (a) => a.accountId === appCtx?.mt5Connection?.activeAccountId
    ) ??
    appCtx?.mt5Connection?.accounts?.[0] ??
    null;
  const activeBrokerName = (
    activeMt5Account?.brokerName ||
    activeMt5Account?.server ||
    ''
  ).trim();
  const isLiveStreamConnected = Boolean(appCtx?.mt5Connection?.connected) && (
    isLegacyArchitecture
      ? (isMultiChartLive ? multiStreamStatus === 'live' : singleStreamStatus === 'live')
      : (unifiedRuntime.streamStatus === 'connected' || unifiedRuntime.streamStatus === 'live')
  );

  const activeIndicatorChartKey = isVelaNativeMode
    ? `cell:${nativeActiveCell?.id || 'c1'}`
    : `slot:${ws.activeSlotIndex}`;
  const activeIndicatorChartObj = isVelaNativeMode
    ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
    : ws.activeChartInstance;

  useEffect(() => {
    if (!activeIndicatorChartObj || typeof activeIndicatorChartObj !== 'object') return;
    if (!restoredIndicatorChartRef.current.has(activeIndicatorChartObj)) {
      restoredIndicatorChartRef.current.add(activeIndicatorChartObj);
      void restoreChartIndicators(activeIndicatorChartKey, activeIndicatorChartObj);
    }
    return attachIndicatorPersistence(activeIndicatorChartKey, activeIndicatorChartObj);
  }, [activeIndicatorChartKey, activeIndicatorChartObj]);

  const getActiveSingleChartObject = useCallback((): any => {
    if (isVelaNativeMode) {
      return nativeMultiChartRef.current?.getActiveChart() ?? null;
    }
    const allHandles = ws.getAllChartHandles();
    return (ws.getActiveChartHandle() || allHandles[0])?.getChart() ?? null;
  }, [isVelaNativeMode, ws]);

  const loadAndVerifyLtfDataset = useCallback(
    async (
      targetCanonicalTf: string,
      bucketStart: number | null,
      replayTs: number | null
    ): Promise<{
      bars: readonly OHLCV[];
      coverage: StepIntervalCoverageResult;
    } | null> => {
      if (!effectiveSymbol) return null;
      const candidateMeta =
        storedStepTimeframes.find((o) => o.canonicalId === targetCanonicalTf) ??
        (() => {
          const info = resolveStepTimeframeInfo(targetCanonicalTf);
          return info
            ? {
                canonicalId: info.canonicalId,
                label: info.label,
                durationMs: info.durationMs,
                candleCount: 0,
                earliestMs: null,
                latestMs: null,
                isCompleteHistory: false,
                coverageSegments: [],
              }
            : null;
        })();

      if (!candidateMeta) return null;

      const cacheKey = `${effectiveSymbol}::${targetCanonicalTf}`;
      let cached = ltfDatasetsCacheRef.current.get(cacheKey);

      if (!cached) {
        let handoff: import('../../types/electron.d.ts').Mt5ChartDatasetHandoff | null = null;
        const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
        if (api && typeof api.loadTimeframeDataset === 'function') {
          try {
            const res = await api.loadTimeframeDataset({
              symbol: effectiveSymbol,
              timeframe: targetCanonicalTf,
            });
            if (res?.ok && res?.status === 'ready' && res?.handoff) {
              handoff = res.handoff;
            }
          } catch (err) {
            console.warn('[StepInterval] loadTimeframeDataset failed:', err);
          }
        }

        if (handoff) {
          const prepared = validateAndPrepareVelaDataset(handoff, brokerTz);
          cached = {
            bars: prepared.bars,
            gapReport: handoff.gap_report ?? null,
          };
          ltfDatasetsCacheRef.current.set(cacheKey, cached);
          setLtfDatasetRevision((r) => r + 1);
        } else {
          const fallbackPrepared = await ws.authoritativeDatasetLoader.loadDataset({
            symbol: effectiveSymbol,
            timeframe: targetCanonicalTf,
          });
          if (fallbackPrepared && fallbackPrepared.bars.length > 0) {
            cached = {
              bars: fallbackPrepared.bars,
              gapReport: null,
            };
            ltfDatasetsCacheRef.current.set(cacheKey, cached);
            setLtfDatasetRevision((r) => r + 1);
          }
        }
      }

      const coverage = evaluateStepIntervalCoverage({
        candidate: candidateMeta,
        chartTimeframe: effectiveTimeframe,
        bucketStart,
        replayTimestamp: replayTs,
        bars: cached?.bars ?? [],
        gapReport: cached?.gapReport ?? null,
        brokerTimezone: brokerTz,
      });

      return cached ? { bars: cached.bars, coverage } : { bars: [], coverage };
    },
    [effectiveSymbol, effectiveTimeframe, storedStepTimeframes, brokerTz, ws.authoritativeDatasetLoader]
  );

  const stepSingleChartLtfForward = useCallback((): boolean => {
    const session = singleChartLtfSessionRef.current;
    if (!session) return false;

    const res = session.stepForward();
    if (res.finished) {
      clearLtfPlayTimer();
      ws.setIsReplayPlaying(false);
      const chart = getActiveSingleChartObject();
      if ((chart?.replay?.state?.remaining ?? 0) > 0) {
        chart.replay.step();
      }
      return false;
    }
    if (!res.stepped) return false;

    ltfCursorOverrideRef.current = res.ltfCursorTime;
    ws.setReplayTimestamp(res.ltfCursorTime);

    if (res.bucketChanged) {
      if (res.finalizedPrevCandle) {
        applyFormingBarToActiveSingleChart(res.finalizedPrevCandle);
      }
      const chart = getActiveSingleChartObject();
      const remaining = chart?.replay?.state?.remaining ?? 0;
      const nextTime = chart?.replay?.state?.nextTime ?? null;
      if (remaining > 1 && nextTime === res.currentBucketStart) {
        chart.replay.step();
        if (res.formingCandle) {
          applyFormingBarToActiveSingleChart(res.formingCandle);
        }
      } else {
        if (res.formingCandle) {
          applyFormingBarToActiveSingleChart(res.formingCandle);
        }
        if (chart) {
          stepReplayViewport(
            chart,
            ws.replayAutoShift,
            ws.resetViewOffsetRatio ?? 0.75,
            ltfTypewriterStateRef.current
          );
        }
      }
    } else if (res.formingCandle) {
      applyFormingBarToActiveSingleChart(res.formingCandle);
    }

    return true;
  }, [
    clearLtfPlayTimer,
    ws,
    getActiveSingleChartObject,
    applyFormingBarToActiveSingleChart,
  ]);

  const handleSelectStepInterval = useCallback(
    async (nextCanonicalTf: string) => {
      if (!isSingleChartLayout) return;
      if (nextCanonicalTf === selectedStepInterval) return;

      const wasPlaying = ws.isReplayPlaying;
      clearLtfPlayTimer();

      if (nextCanonicalTf === canonicalChartTf) {
        const prevSession = singleChartLtfSessionRef.current;
        singleChartLtfSessionRef.current = null;
        ltfCursorOverrideRef.current = null;
        setSelectedStepInterval(canonicalChartTf);

        if (ws.isReplayMode && prevSession) {
          ws.setReplayTimestamp(prevSession.bucketStart);
          if (wasPlaying) {
            const intervalMs = Math.max(10, Math.round(ws.replaySpeed * 1000));
            const chart = getActiveSingleChartObject();
            chart?.replay?.play?.(intervalMs);
          }
        }
        return;
      }

      const htfBars = preparedDataset?.bars ?? [];
      const currentTs = ws.isReplayMode ? ws.replayTimestamp : null;
      const bucketStart =
        currentTs !== null && htfBars.length > 0
          ? findBucketBar(currentTs, htfBars)?.current.time ?? null
          : null;

      const loaded = await loadAndVerifyLtfDataset(nextCanonicalTf, bucketStart, currentTs);
      if (!loaded || !loaded.coverage.covered || loaded.bars.length === 0) {
        ws.pushToast({
          dedupeKey: 'step-interval:unavailable',
          severity: 'warning',
          title: 'Step Interval Unavailable',
          message:
            loaded?.coverage.detail ??
            `${nextCanonicalTf} data does not continuously cover the current replay position.`,
          autoDismissMs: 4000,
        });
        if (wasPlaying && singleChartLtfSessionRef.current) {
          const intervalMs = Math.max(10, Math.round(ws.replaySpeed * 1000));
          ltfPlayTimerRef.current = setInterval(() => {
            stepSingleChartLtfForward();
          }, intervalMs);
        }
        return;
      }

      setSelectedStepInterval(nextCanonicalTf);

      if (ws.isReplayMode && currentTs !== null && htfBars.length > 0) {
        const chart = getActiveSingleChartObject();
        chart?.replay?.pause?.();

        const wasStandardHtfReplay = singleChartLtfSessionRef.current === null;
        const session = new SingleChartLtfReplaySession({
          htfBars,
          ltfBars: loaded.bars,
          ltfTimeframe: nextCanonicalTf,
          targetTimestamp: currentTs,
          startMode: wasStandardHtfReplay ? 'end_of_bucket' : 'at_timestamp',
        });
        singleChartLtfSessionRef.current = session;
        ltfCursorOverrideRef.current = session.ltfCursorTime;
        ws.setReplayTimestamp(session.ltfCursorTime);

        if (session.formingCandle && !wasStandardHtfReplay) {
          applyFormingBarToActiveSingleChart(session.formingCandle);
        }

        if (wasPlaying) {
          const intervalMs = Math.max(10, Math.round(ws.replaySpeed * 1000));
          ws.setIsReplayPlaying(true);
          ltfPlayTimerRef.current = setInterval(() => {
            stepSingleChartLtfForward();
          }, intervalMs);
        }
      }
    },
    [
      isSingleChartLayout,
      selectedStepInterval,
      ws,
      clearLtfPlayTimer,
      canonicalChartTf,
      getActiveSingleChartObject,
      preparedDataset?.bars,
      loadAndVerifyLtfDataset,
      applyFormingBarToActiveSingleChart,
      stepSingleChartLtfForward,
    ]
  );

  const handleReplayStart = useCallback(
    async (ts: number) => {
      clearLtfPlayTimer();
      ws.setReplayTimestamp(ts);
      ws.setIsSelectingCutPoint(false);
      ws.setReplayAutoShift(true);
      const resetRatio = ws.resetViewOffsetRatio ?? 0.75;

      // Single-Chart LTF Step Interval path
      if (isSingleChartLayout && selectedStepInterval !== canonicalChartTf) {
        const htfBars = preparedDataset?.bars ?? [];
        const bucketStart =
          htfBars.length > 0 ? findBucketBar(ts, htfBars)?.current.time ?? null : null;

        if (bucketStart !== null) {
          const loaded = await loadAndVerifyLtfDataset(selectedStepInterval, bucketStart, ts);
          if (loaded && loaded.coverage.covered && loaded.bars.length > 0) {
            const session = new SingleChartLtfReplaySession({
              htfBars,
              ltfBars: loaded.bars,
              ltfTimeframe: selectedStepInterval,
              targetTimestamp: ts,
              startMode: 'at_timestamp',
            });
            singleChartLtfSessionRef.current = session;
            ltfCursorOverrideRef.current = session.ltfCursorTime;

            if (isVelaNativeMode) {
              await nativeMultiChartRef.current?.replayStart(session.bucketStart);
            } else {
              const handles = ws.getAllChartHandles();
              const charts = handles.map((h) => h.getChart()).filter(Boolean);
              await executeAnimatedReplayCutOnCharts(charts, session.bucketStart, resetRatio);
            }

            if (session.formingCandle) {
              applyFormingBarToActiveSingleChart(session.formingCandle);
            }
            ws.setReplayTimestamp(session.ltfCursorTime);
            return;
          }

          // Never silently fall back to an unsupported data source; revert Step Interval to chart timeframe with notice
          singleChartLtfSessionRef.current = null;
          ltfCursorOverrideRef.current = null;
          setSelectedStepInterval(canonicalChartTf);
          ws.pushToast({
            dedupeKey: 'step-interval:cutpoint-reset',
            severity: 'warning',
            title: 'Step Interval Reset',
            message:
              loaded?.coverage.detail ??
              `${selectedStepInterval} does not cover this replay position; reverted to ${canonicalChartTf}.`,
            autoDismissMs: 4000,
          });
        }
      }

      singleChartLtfSessionRef.current = null;
      ltfCursorOverrideRef.current = null;

      if (isVelaNativeMode) {
        await nativeMultiChartRef.current?.replayStart(ts);
      } else {
        const handles = ws.getAllChartHandles();
        const charts = handles.map((h) => h.getChart()).filter(Boolean);
        const activeSlot = ws.slots[ws.activeSlotIndex];
        const driverTfMs = activeSlot?.timeframe ? timeframeToMs(toVelaTimeframe(activeSlot.timeframe)) : 0;
        const driverSymbol = activeSlot?.symbol;

        const getCutTimeForChart = (_c: unknown, index: number): number => {
          if (index === ws.activeSlotIndex) return ts;
          const slot = ws.slots[index];
          const handle = handles[index];
          if (!slot || !handle) return ts;
          const slotTfMs = slot.timeframe ? timeframeToMs(toVelaTimeframe(slot.timeframe)) : 0;
          const isEligible = Boolean(
            driverSymbol &&
            slot.symbol === driverSymbol &&
            driverTfMs > 0 &&
            slotTfMs > driverTfMs
          );
          if (!isEligible) return ts;

          const dataset = handle.getDataset?.();
          const secondaryBars = dataset?.bars ?? [];
          const bucketInfo = findBucketBar(ts, secondaryBars);
          if (bucketInfo) {
            return bucketInfo.current.time - 1;
          }
          return ts;
        };

        console.log(`[VelaReplay] Starting animated replay at ${ts} across ${charts.length} chart slot(s)`);
        await executeAnimatedReplayCutOnCharts(charts, getCutTimeForChart, resetRatio);
        handles.forEach((handle, idx) => {
          const cutTs = idx === ws.activeSlotIndex ? ts : getCutTimeForChart(charts[idx], idx);
          handle.syncReplayCutPoint?.(cutTs);
        });
        syncOtherChartsToTimestamp(ws.activeSlotIndex, ts);
      }
    },
    [isVelaNativeMode, ws, syncOtherChartsToTimestamp]
  );

  const handleReplayPlay = useCallback(
    (speedSec: number) => {
      const intervalMs = Math.max(10, Math.round(speedSec * 1000));
      if (singleChartLtfSessionRef.current) {
        clearLtfPlayTimer();
        const chart = getActiveSingleChartObject();
        chart?.replay?.pause?.();
        ws.setIsReplayPlaying(true);
        ltfPlayTimerRef.current = setInterval(() => {
          stepSingleChartLtfForward();
        }, intervalMs);
        return;
      }

      if (isVelaNativeMode) {
        nativeMultiChartRef.current?.replayPlay(intervalMs);
        return;
      }

      const activeSlotIdx = ws.activeSlotIndex;
      const allHandles = ws.getAllChartHandles();
      const activeHandle = ws.getActiveChartHandle() || allHandles[0];
      const activeChart = activeHandle?.getChart() as any;

      if (activeChart?.replay?.play) {
        activeChart.replay.play(intervalMs);
      }

      // Non-active charts are stepped in lockstep by syncOtherChartsToTimestamp on each replay:step of activeChart
      allHandles.forEach((handle, slotIdx) => {
        if (slotIdx !== activeSlotIdx) {
          const c = handle.getChart() as any;
          c?.replay?.pause?.();
        }
      });

      ws.setIsReplayPlaying(true);
    },
    [isVelaNativeMode, ws]
  );

  const handleReplayPause = useCallback(() => {
    clearLtfPlayTimer();
    if (singleChartLtfSessionRef.current) {
      ws.setIsReplayPlaying(false);
      return;
    }
    if (isVelaNativeMode) {
      nativeMultiChartRef.current?.replayPause();
    } else {
      for (const h of ws.getAllChartHandles()) {
        const c = h.getChart() as any;
        c?.replay?.pause();
      }
      ws.setIsReplayPlaying(false);
    }
  }, [clearLtfPlayTimer, isVelaNativeMode, ws]);

  const handleReplayStep = useCallback(() => {
    if (singleChartLtfSessionRef.current) {
      stepSingleChartLtfForward();
      return;
    }
    if (isVelaNativeMode) {
      nativeMultiChartRef.current?.replayStep();
      return;
    }

    const allHandles = ws.getAllChartHandles();
    const activeHandle = ws.getActiveChartHandle() || allHandles[0];
    const activeChart = activeHandle?.getChart() as any;
    if (!activeChart?.replay?.step) return;

    const stepped = activeChart.replay.step();
    if (!stepped) return;

    const newCursorTime =
      activeHandle?.getCanonicalReplayCursor?.() ?? activeChart.replay?.state?.cursorTime;
    if (typeof newCursorTime !== 'number') return;

    ws.setReplayTimestamp(newCursorTime);
    syncOtherChartsToTimestamp(ws.activeSlotIndex, newCursorTime);
  }, [isVelaNativeMode, ws, syncOtherChartsToTimestamp]);

  const handleReplayStepBackward = useCallback(async () => {
    const session = singleChartLtfSessionRef.current;
    if (session) {
      const res = session.stepBackward();
      if (!res.stepped) return;
      if (res.bucketChanged) {
        const resetRatio = ws.resetViewOffsetRatio ?? 0.75;
        if (isVelaNativeMode) {
          await nativeMultiChartRef.current?.replayStart(res.currentBucketStart);
        } else {
          const handles = ws.getAllChartHandles();
          const charts = handles.map((h) => h.getChart()).filter(Boolean);
          await executeAnimatedReplayCutOnCharts(charts, res.currentBucketStart, resetRatio);
        }
      }
      if (res.formingCandle) {
        applyFormingBarToActiveSingleChart(res.formingCandle);
      }
      ltfCursorOverrideRef.current = res.ltfCursorTime;
      ws.setReplayTimestamp(res.ltfCursorTime);
      return;
    }

    if (isVelaNativeMode) {
      nativeMultiChartRef.current?.replayStepBackward();
    } else {
      const activeHandle = ws.getActiveChartHandle();
      const chartInstance = activeHandle?.getChart();
      const renderer = getNativeRenderer(chartInstance);
      const coords = renderer?.coords;
      if (coords && coords.barCount > 1) {
        const prevBarTime = coords.logicalToTime(coords.barCount - 2);
        if (typeof prevBarTime === 'number') {
          const resolvedPrevCursor =
            activeHandle?.resolveReplayStepBackwardCursor?.(prevBarTime) ?? prevBarTime;
          activeHandle?.syncReplayCutPoint?.(resolvedPrevCursor, { preserveSource: true });
          ws.setReplayTimestamp(resolvedPrevCursor);
          const handles = ws.getAllChartHandles();
          const charts = handles.map((h) => h.getChart()).filter(Boolean);
          const resetRatio = ws.resetViewOffsetRatio ?? 0.75;
          const activeSlot = ws.slots[ws.activeSlotIndex];
          const driverTfMs = activeSlot?.timeframe ? timeframeToMs(toVelaTimeframe(activeSlot.timeframe)) : 0;
          const driverSymbol = activeSlot?.symbol;

          const getCutTimeForChart = (_c: unknown, index: number): number => {
            if (index === ws.activeSlotIndex) return prevBarTime;
            const slot = ws.slots[index];
            const handle = handles[index];
            if (!slot || !handle) return prevBarTime;
            const slotTfMs = slot.timeframe ? timeframeToMs(toVelaTimeframe(slot.timeframe)) : 0;
            const isEligible = Boolean(
              driverSymbol &&
              slot.symbol === driverSymbol &&
              driverTfMs > 0 &&
              slotTfMs > driverTfMs
            );
            if (!isEligible) return prevBarTime;

            const dataset = handle.getDataset?.();
            const secondaryBars = dataset?.bars ?? [];
            const bucketInfo = findBucketBar(resolvedPrevCursor, secondaryBars);
            if (bucketInfo) {
              return bucketInfo.current.time - 1;
            }
            return resolvedPrevCursor;
          };

          await executeAnimatedReplayCutOnCharts(charts, getCutTimeForChart, resetRatio);
          syncOtherChartsToTimestamp(ws.activeSlotIndex, resolvedPrevCursor);
        }
      }
    }
  }, [isVelaNativeMode, ws, syncOtherChartsToTimestamp]);

  const handleReplayStop = useCallback(async () => {
    clearLtfPlayTimer();
    singleChartLtfSessionRef.current = null;
    ltfCursorOverrideRef.current = null;
    const resetRatio = ws.resetViewOffsetRatio ?? 0.75;
    if (isVelaNativeMode) {
      nativeMultiChartRef.current?.replayStop();
    } else {
      const handles = ws.getAllChartHandles();
      const charts = handles.map((h) => h.getChart()).filter(Boolean);
      await executeAnimatedReplayStopOnCharts(charts, resetRatio);
    }
    ws.setIsReplayMode(false);
    ws.setIsReplayPlaying(false);
    ws.setIsSelectingCutPoint(false);
    ws.setReplayTimestamp(null);
  }, [clearLtfPlayTimer, isVelaNativeMode, ws]);

  ws.externalShortcutHandlersRef.current = {
    onOpenIndicators: () => {
      setIndicatorsInitialTab('builtin');
      setIndicatorsShowSaveTemplate(false);
      setIsIndicatorsOpen(true);
    },
    onRefreshChart: () => {
      void ws.handleRefreshChart();
    },
    onTakeScreenshot: () => {
      void screenshotCoordinator.executeScreenshot();
    },
    onReplayToggleMode: () => {
      if (ws.isReplayMode) {
        void handleReplayStop();
      } else {
        ws.setIsReplayMode(true);
        ws.setIsSelectingCutPoint(true);
        ws.setReplayAutoShift(true);
      }
    },
    onReplayPlayPause: () => {
      if (!ws.isReplayMode) return;
      if (ws.isReplayPlaying) {
        handleReplayPause();
      } else {
        handleReplayPlay(ws.replaySpeed);
      }
    },
    onReplayStepForward: () => {
      if (!ws.isReplayMode) return;
      handleReplayStep();
    },
    onReplayStepBackward: () => {
      if (!ws.isReplayMode) return;
      void handleReplayStepBackward();
    },
  };

  const handleSelectSlot = useCallback(
    (index: number) => {
      if (ws.activeSlotIndex === index) return;
      if (ws.isReplayPlaying && !isVelaNativeMode) {
        const allHandles = ws.getAllChartHandles();
        const oldChart = (ws.getActiveChartHandle() || allHandles[ws.activeSlotIndex])?.getChart() as any;
        oldChart?.replay?.pause?.();
        const newChart = allHandles[index]?.getChart() as any;
        const intervalMs = Math.max(10, Math.round(ws.replaySpeed * 1000));
        newChart?.replay?.play?.(intervalMs);
      }
      ws.setActiveSlotIndex(index);
    },
    [ws, isVelaNativeMode]
  );

  return (
    <div className="h-full w-full min-h-0 min-w-0 relative bg-app-bg text-txt-secondary flex flex-col overflow-hidden select-none">
      {/* Full App Glass Wallpaper Layer (fixed across whole window including behind TitleBar).
          Applies the material's blur, saturation, tint opacity, and grain directly on the
          backdrop stack so it always works regardless of nested overflow/stacking contexts. */}
      {isFullMediaBgActive && fullAppBgMedia?.url && (() => {
        const eff = ws.chartSettings.chromeGlassEffect ?? 'glass';
        const op = Math.max(0, Math.min(1, (ws.chartSettings.chromeGlassOpacity ?? 13) / 100));
        const bl = Math.max(0, Math.min(40, ws.chartSettings.chromeGlassBlur ?? 18));
        const satMap: Record<string, number> = {
          transparent: 100,
          blur: 100,
          opaque: 100,
          glass: 175,
          acrylic: 145,
          mica: 118,
          matte: 72,
          liquid: 190,
        };
        const sat = satMap[eff] ?? 120;
        const showGrain = eff === 'acrylic' || eff === 'mica' || eff === 'matte';
        const isLiquid = eff === 'liquid';
        const mediaStyle: React.CSSProperties = {
          filter: `blur(${bl}px) saturate(${sat}%)`,
          transform: bl > 0 ? 'scale(1.08)' : undefined,
        };
        return (
          <div
            aria-hidden="true"
            className="fixed inset-0 z-0 pointer-events-none overflow-hidden"
            style={{ backgroundColor: ws.chartSettings.background || '#131722' }}
          >
            {fullAppBgMedia.kind === 'video' ? (
              <video
                src={fullAppBgMedia.url}
                autoPlay
                loop
                muted
                playsInline
                className="w-full h-full object-cover"
                style={mediaStyle}
              />
            ) : (
              <img
                src={fullAppBgMedia.url}
                alt=""
                className="w-full h-full object-cover"
                style={mediaStyle}
              />
            )}
            <div
              className="absolute inset-0"
              style={{
                backgroundColor: `color-mix(in srgb, var(--bg-surface) ${Math.round(op * 100)}%, transparent)`,
                boxShadow: isLiquid ? 'inset 0 0 80px rgba(255, 255, 255, 0.25)' : undefined,
                border: isLiquid ? '1px solid rgba(255, 255, 255, 0.18)' : undefined,
              }}
            />
            {showGrain && (
              <div
                className="absolute inset-0"
                style={{
                  opacity: 0.055,
                  backgroundImage:
                    'url("data:image/svg+xml,%3Csvg viewBox=\'0 0 180 180\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cfilter id=\'n\'%3E%3CfeTurbulence type=\'fractalNoise\' baseFrequency=\'.9\' numOctaves=\'3\' stitchTiles=\'stitch\'/%3E%3C/filter%3E%3Crect width=\'100%25\' height=\'100%25\' filter=\'url(%23n)\' opacity=\'.7\'/%3E%3C/svg%3E")',
                }}
              />
            )}
          </div>
        );
      })()}

      {/* Top Vela Header */}
      <VelaHeader
        activeSymbol={isVelaNativeMode && nativeActiveCell?.symbol ? nativeActiveCell.symbol : ws.activeSlot.symbol}
        activeTimeframe={isVelaNativeMode && nativeActiveCell?.timeframe ? nativeActiveCell.timeframe : ws.activeSlot.timeframe}
        activeChartStyle={ws.activeSlot.chartStyle}
        layoutType={ws.layoutType}
        sync={ws.sync}
        captureSettings={ws.captureSettings}
        onNavigateHome={onNavigateHome}
        onOpenSymbolSearch={() => ws.openSymbolSearch('chart', '')}
        onSelectTimeframe={(tf) => {
          void ws.handleSelectTimeframe(tf);
        }}
        onSelectChartStyle={(style) => {
          ws.handleSelectChartStyle(style);
        }}
        onOpenIndicators={(opts) => {
          setIndicatorsInitialTab(opts?.tab ?? 'builtin');
          setIndicatorsShowSaveTemplate(Boolean(opts?.showSaveTemplate));
          setIsIndicatorsOpen(true);
        }}
        indicatorsChart={
          isVelaNativeMode
            ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
            : ws.activeChartInstance
        }
        indicatorsChartKey={
          isVelaNativeMode
            ? `cell:${nativeActiveCell?.id || 'c1'}`
            : `slot:${ws.activeSlotIndex}`
        }
        onRefreshChart={() => void ws.handleRefreshChart()}
        onCancelRefresh={() => void ws.cancelRefreshChart()}
        isRefreshing={ws.isRefreshing}
        hasActiveDataset={ws.hasActiveDataset}
        isReplayMode={ws.isReplayMode}
        onToggleReplayMode={() => {
          if (ws.isReplayMode) {
            handleReplayStop();
          } else {
            ws.setIsReplayMode(true);
            ws.setIsSelectingCutPoint(true);
            ws.setReplayAutoShift(true);
          }
        }}
        onSelectLayout={(nextLayout) => {
          if (!isLegacyArchitecture) {
            void unifiedRuntime.selectLayout(nextLayout);
            return;
          }
          ws.handleSelectLayout(nextLayout);
        }}
        onToggleSync={ws.handleToggleSync}
        isLayoutUnlocked={ws.isLayoutUnlocked}
        onToggleUnlockLayout={ws.handleToggleUnlockLayout}
        onSelectScreenshotDest={(dest) =>
          ws.setCaptureSettings((prev) => ({
            ...prev,
            screenshotConfig: {
              ...prev.screenshotConfig,
              saveToDevice: dest === 'device',
              copyToClipboard: dest === 'clipboard',
            },
          }))
        }
        onOpenCaptureModal={(mode) => {
          ws.setCaptureModalMode(mode);
          ws.setActiveModal('captureModal');
        }}
        onExecuteCapture={(mode, dest) => {
          if (mode === 'screenshot') {
            void screenshotCoordinator.executeScreenshot(dest);
            return;
          }
          if (mode === 'video') {
            proceedVideoSelection();
            return;
          }
          if (mode === 'gif') {
            gifCoordinator.startRecording();
          }
        }}
        onOpenDataManagement={() => ws.setActiveModal('dataManagement')}
        onOpenAccountSettings={() => {
          setSettingsInitialTab('Account');
          ws.setActiveModal('settings');
        }}
        onOpenSettings={() => {
          setSettingsInitialTab('General');
          ws.setActiveModal('settings');
        }}
        multiChartInterface={appCtx?.preferences?.multiChartInterface || 'custom'}
        onOpenNativeLayoutPicker={(triggerEl) => nativeMultiChartRef.current?.openLayoutPicker(triggerEl)}
      />

      {/* Middle Area: Left Drawing Toolbar | Chart Grid | Right Vela Sidebar */}
      <div className="flex-1 flex min-h-0 min-w-0 relative overflow-hidden">
        <VelaDrawingToolbar
          selectedCursor={ws.selectedCursor}
          activeTool={ws.activeTool}
          lastSelectedByGroup={ws.lastSelectedByGroup}
          magnetMode={ws.magnetMode}
          stayInDrawingMode={ws.stayInDrawingMode}
          drawingsLocked={ws.drawingsLocked}
          drawingsHidden={ws.drawingsHidden}
          measureActive={ws.measureActive}
          showFavoritesBar={ws.showFavoritesBar}
          favoriteTools={ws.favoriteTools}
          onNavigateHome={onNavigateHome}
          onSelectCursor={ws.handleSelectCursor}
          onSelectTool={ws.handleSelectTool}
          onToggleFavorite={ws.handleToggleFavorite}
          onChangeMagnetMode={ws.setMagnetMode}
          onToggleStayInDrawingMode={() => ws.setStayInDrawingMode((p) => !p)}
          onToggleLockDrawings={ws.handleToggleLockDrawings}
          onToggleHideDrawings={ws.handleToggleHideDrawings}
          onToggleFavoritesBar={() => ws.setShowFavoritesBar((p) => !p)}
          onMeasureClick={ws.handleToggleMeasureTool}
          onZoomInClick={ws.handleZoomIn}
          onZoomOutClick={ws.handleZoomOut}
          canZoomOut={ws.canZoomOut}
          onRemoveAllDrawings={ws.handleRemoveAllDrawings}
          canUndo={ws.canUndo}
          canRedo={ws.canRedo}
          onUndo={ws.handleUndo}
          onRedo={ws.handleRedo}
        />

        {/* Center Split Area: Chart Viewport + Dockable Pine Editor (Horizontal below / Vertical right) */}
        <div
          className={`flex-1 flex min-w-0 min-h-0 overflow-hidden ${
            pineEditorDock === 'right' ? 'flex-row' : 'flex-col'
          }`}
        >
        {/* Chart Column: Chart Viewport + Docked Replay Toolbar */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Center Chart Viewport */}
        <main
          ref={setChartAreaEl}
          data-testid="workspace-chart-area"
          data-chart-workspace="true"
          className="flex-1 min-w-0 min-h-0 relative bg-app-bg overflow-hidden"
        >
          {isVelaNativeMode ? (
            <VelaNativeMultiChart
              ref={nativeMultiChartRef}
              themeMode={appCtx?.preferences?.themeMode || 'dark'}
              chartSettings={ws.chartSettings}
              activeSymbol={ws.activeSlot.symbol || 'EURUSD'}
              activeTimeframe={ws.activeSlot.timeframe || '15m'}
              activeChartStyle={ws.activeSlot.chartStyle}
              activeTool={ws.activeTool}
              isUnifiedMode={!isLegacyArchitecture}
              initialDatasetHandoff={activeDataset}
              getInMemoryHandoff={(symbol, timeframe) => {
                const candidate = ws.importedDatasets[`${symbol}::${timeframe}`];
                return validateChartDatasetHandoff(candidate) ? candidate : null;
              }}
              awaitAuthoritativeHandoff={unifiedRuntime.awaitAuthoritativeHandoff}
              onActiveCellChange={({ id, symbol, timeframe, chart }) => {
                if (symbol && timeframe) {
                  const resolvedId = id || 'c1';
                  ws.setActiveNativeCellId(resolvedId);
                  setNativeActiveCell((prev) => {
                    const effectiveId = id || prev?.id || 'c1';
                    if (prev?.id === effectiveId && prev?.symbol === symbol && prev?.timeframe === timeframe) {
                      return prev;
                    }
                    return { id: effectiveId, symbol, timeframe };
                  });
                }
                if (chart) {
                  setNativeActiveChart(chart);
                  ws.setActiveChartInstance(chart);
                }
              }}
              onLayoutChange={(layoutId) => {
                ws.handleSelectLayout(layoutId as LayoutType);
              }}
              onVisibleSymbolsChange={setNativeVisibleSymbols}
              onCellsChange={setNativeCells}
              onChartLifecycleChange={handleCoordinatedChartLifecycle}
              brokerName={activeBrokerName}
              isLiveStreamConnected={isLiveStreamConnected}
              syncInterval={ws.sync.interval}
              syncSymbol={ws.sync.symbol}
              syncDateRange={ws.sync.dateRange}
              syncTime={ws.sync.time}
              isReplayMode={ws.isReplayMode}
              isReplayPlaying={ws.isReplayPlaying}
              replaySpeed={ws.replaySpeed}
              isSelectingCutPoint={ws.isSelectingCutPoint}
              replayTimestamp={ws.replayTimestamp}
              onCutPointSelected={(ts) => {
                ws.setReplayTimestamp(ts);
                ws.setIsSelectingCutPoint(false);
              }}
              onCutPointCancel={() => {
                ws.setIsSelectingCutPoint(false);
              }}
              onReplayStateChange={(state) => {
                if (state.active && !ws.isReplayMode) {
                  ws.setReplayAutoShift(true);
                }
                ws.setIsReplayMode(state.active);
                if (!singleChartLtfSessionRef.current) {
                  ws.setIsReplayPlaying(state.playing);
                  if (state.cursorTime) {
                    ws.setReplayTimestamp(state.cursorTime);
                  }
                }
              }}
              replayAutoShift={ws.replayAutoShift}
              onAutoShiftChange={ws.setReplayAutoShift}
              resetViewOffsetRatio={ws.resetViewOffsetRatio}
              onSaveResetViewOffsetRatio={ws.handleSaveResetViewOffsetRatio}
              onResetAllChartsView={ws.resetAllChartsView}
              onToast={(t) => {
                ws.pushToast({
                  dedupeKey: 'reset-view:toast',
                  severity: t.type === 'error' ? 'error' : 'info',
                  title: t.type === 'error' ? 'Reset View Error' : 'Reset View',
                  message: t.msg,
                  autoDismissMs: 3500,
                });
              }}
            />
          ) : (
            <WorkspaceGrid
              layoutType={ws.layoutType}
              layoutSizes={ws.layoutSizes}
              onUpdateSizes={ws.handleUpdateLayoutSizes}
              isLayoutUnlocked={ws.isLayoutUnlocked}
              renderSlot={(index) => {
                const slot = ws.slots[index] ?? ws.slots[0];
                return (
                  <VelaChartCanvas
                    slot={slot}
                    slotIndex={index}
                    isActive={ws.visibleSlotCount > 1 && ws.activeSlotIndex === index}
                    isActiveSlot={ws.activeSlotIndex === index || ws.visibleSlotCount === 1}
                    activeToolLabel={ws.activeSlotIndex === index ? activeToolLabel : null}
                    chartSettings={ws.chartSettings}
                    datasetHandoff={ws.getSlotDataset(slot)}
                    datasetLoader={ws.authoritativeDatasetLoader}
                    restorationStatus={ws.restorationStatus}
                    restorationError={ws.restorationError}
                    retryNonce={ws.chartRetryNonce + (layoutInit.retryNonceByKey[String(index)] || 0)}
                    autoRefreshState={ws.autoRefreshState}
                    isReplayMode={ws.isReplayMode}
                    isReplayPlaying={ws.isReplayPlaying}
                    replaySpeed={ws.replaySpeed}
                    isSelectingCutPoint={ws.isSelectingCutPoint}
                    replayTimestamp={ws.replayTimestamp}
                    onCutPointSelected={(ts) => {
                      ws.setReplayTimestamp(ts);
                      ws.setIsSelectingCutPoint(false);
                      void handleReplayStart(ts);
                    }}
                    onCutPointCancel={() => {
                      ws.setIsSelectingCutPoint(false);
                    }}
                    onReplayCursorChange={(cursorTime) => {
                      if (ws.activeSlotIndex === index || ws.visibleSlotCount === 1) {
                        if (!singleChartLtfSessionRef.current) {
                          ws.setReplayTimestamp(cursorTime);
                          syncOtherChartsToTimestamp(index, cursorTime);
                        }
                      }
                    }}
                    onReplayStateChange={(state) => {
                      if (ws.activeSlotIndex === index || ws.visibleSlotCount === 1) {
                        if (state.active && !ws.isReplayMode) {
                          ws.setReplayAutoShift(true);
                        }
                        ws.setIsReplayMode(state.active);
                        if (!singleChartLtfSessionRef.current) {
                          ws.setIsReplayPlaying(state.playing);
                          if (state.cursorTime) {
                            ws.setReplayTimestamp(state.cursorTime);
                            syncOtherChartsToTimestamp(index, state.cursorTime);
                          }
                        }
                      }
                    }}
                    resetViewOffsetRatio={ws.resetViewOffsetRatio}
                    replayAutoShift={ws.replayAutoShift}
                    onAutoShiftChange={ws.setReplayAutoShift}
                    onSaveResetViewOffsetRatio={ws.handleSaveResetViewOffsetRatio}
                    onResetAllChartsView={ws.resetAllChartsView}
                    onToast={(t) => {
                      ws.pushToast({
                        dedupeKey: 'reset-view:toast',
                        severity: t.type === 'error' ? 'error' : 'info',
                        title: t.type === 'error' ? 'Reset View Error' : 'Reset View',
                        message: t.msg,
                        autoDismissMs: 3500,
                      });
                    }}
                    onSelectSlot={handleSelectSlot}
                    onNavigateHome={onNavigateHome}
                    onOpenBridgeWizard={() => ws.setActiveModal('bridgeWizard')}
                    hideEmptyPrompt={Boolean(ws.activeModal)}
                    onOpenDataManagement={() => ws.setActiveModal('dataManagement')}
                    onRetryRestoration={ws.retryWorkspaceRestoration}
                    onRetryChartInit={ws.retryChartInitialization}
                    onChartLifecycleChange={handleCoordinatedChartLifecycle}
                    onChartHandleChange={ws.handleChartHandleChange}
                    brokerName={activeBrokerName}
                    isLiveStreamConnected={isLiveStreamConnected}
                  />
                );
              }}
            />
          )}

          {/* Blocking Multi-Chart Layout Initialization Overlay (layout renders underneath) */}
          {(isLegacyArchitecture
            ? layoutInit.snapshot.isBlockingOverlayVisible
            : unifiedRuntime.readiness.isBlockingOverlayVisible) && (
            <div
              data-testid="multichart-init-overlay"
              className="absolute inset-0 z-40 bg-app-bg/75 backdrop-blur-xs flex items-center justify-center p-6 select-none"
            >
              <div className="max-w-sm w-full rounded-xl border border-border-def bg-surface p-5 shadow-2xl text-center">
                {(isLegacyArchitecture
                  ? layoutInit.snapshot.phase === 'error'
                  : unifiedRuntime.readiness.failedCharts.length > 0) ? (
                  <>
                    <div className="text-sm font-semibold text-txt-primary">
                      Layout Initialization Failed
                    </div>
                    <p className="mt-1.5 text-xs text-txt-muted">
                      {isLegacyArchitecture
                        ? layoutInit.snapshot.errorMessage
                        : unifiedRuntime.readiness.failedCharts[0]?.error}
                    </p>
                    <button
                      type="button"
                      onClick={
                        isLegacyArchitecture
                          ? layoutInit.retryFailedCharts
                          : () => void unifiedRuntime.retryFailedCharts()
                      }
                      className="mt-4 px-4 py-1.5 rounded-lg bg-accent text-txt-inverse text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      Retry Failed Charts (
                      {isLegacyArchitecture
                        ? layoutInit.snapshot.failedKeys.length
                        : unifiedRuntime.readiness.failedCharts.length}
                      )
                    </button>
                  </>
                ) : (
                  <>
                    <div className="mx-auto w-6 h-6 rounded-full border-2 border-accent border-t-transparent animate-spin" />
                    <div className="mt-3 text-sm font-semibold text-txt-primary">
                      {isLegacyArchitecture
                        ? layoutInit.snapshot.phase === 'activating_live'
                          ? 'Activating live streams...'
                          : layoutInit.snapshot.phase === 'loading_history'
                            ? `Loading chart history (${layoutInit.snapshot.readyCount}/${layoutInit.snapshot.totalCharts})...`
                            : `Initializing ${layoutInit.snapshot.totalCharts} charts...`
                        : `Loading chart history (${unifiedRuntime.readiness.readyCount}/${unifiedRuntime.readiness.totalCount})...`}
                    </div>
                    <p className="mt-1 text-xs text-txt-muted">
                      Preparing datasets before starting live updates
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Floating Draggable Favorite Drawing Toolbar */}
          {ws.showFavoritesBar && (
            <FavoriteDrawingToolbar
              favoriteToolIds={ws.favoriteTools}
              activeTool={ws.activeTool}
              position={ws.favoritesBarPos}
              onChangePosition={ws.setFavoritesBarPos}
              onSelectTool={ws.handleSelectTool}
              onHideBar={() => ws.setShowFavoritesBar(false)}
            />
          )}

          {/* Floating Draggable Replay Toolbar (when active & not docked) */}
          {ws.isReplayMode && !replayToolbarState.docked && (
            <ReplayToolbar
              variant="floating"
              position={replayToolbarState.position}
              onChangePosition={handleChangeReplayToolbarPos}
              onDockChange={handleChangeReplayToolbarDocked}
              onDockPreviewChange={setIsReplayDockPreviewing}
              containerEl={chartAreaEl}
              timezone={ws.timezone}
              timeFormat={ws.chartSettings.timeFormat}
              activeSymbol={isVelaNativeMode && nativeActiveCell?.symbol ? nativeActiveCell.symbol : ws.activeSlot.symbol}
              activeTimeframe={isVelaNativeMode && nativeActiveCell?.timeframe ? nativeActiveCell.timeframe : ws.activeSlot.timeframe}
              isReplayPlaying={ws.isReplayPlaying}
              isSelectingCutPoint={ws.isSelectingCutPoint}
              replaySpeed={ws.replaySpeed}
              replayMaxDuration={ws.chartSettings.replayMaxDuration}
              replayMinDuration={ws.chartSettings.replayMinDuration}
              replayAutoShift={ws.replayAutoShift}
              replayTimestamp={ws.replayTimestamp}
              remainingBars={remainingReplayBars}
              dataMinTimestamp={replayMinTimestamp}
              dataMaxTimestamp={replayMaxTimestamp}
              hasReplayData={hasReplayData}
              datasetCandles={preparedDataset?.bars ?? null}
              stepIntervalOptions={stepIntervalOptions}
              selectedStepInterval={selectedStepInterval}
              isSingleChartLayout={isSingleChartLayout}
              onToggleReplayMode={() => handleReplayStop()}
              onTogglePlayPause={() => {
                if (ws.isReplayPlaying) {
                  handleReplayPause();
                } else {
                  handleReplayPlay(ws.replaySpeed);
                }
              }}
              onStepForward={handleReplayStep}
              onStepBackward={handleReplayStepBackward}
              onToggleCutPoint={() => ws.setIsSelectingCutPoint((prev) => !prev)}
              onChangeReplaySpeed={(speed) => {
                ws.setReplaySpeed(speed);
                if (ws.isReplayPlaying) {
                  handleReplayPlay(speed);
                }
              }}
              onToggleAutoShift={() => ws.setReplayAutoShift((prev) => !prev)}
              onSelectReplayTimestamp={(ts) => {
                ws.setIsSelectingCutPoint(false);
                void handleReplayStart(ts);
              }}
              onSelectStepInterval={(tf) => {
                void handleSelectStepInterval(tf);
              }}
            />
          )}

          {/* Subtle dock preview highlight when dragging floating Replay Toolbar near bottom of chart area */}
          {ws.isReplayMode && !replayToolbarState.docked && isReplayDockPreviewing && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-9 bg-accent/15 border-t-2 border-accent flex items-center justify-center text-[11px] font-semibold text-accent select-none z-30"
            >
              Release to dock Replay Toolbar
            </div>
          )}

          {/* Unified Workspace Toast Queue (Errors, Progress Outcomes, Notices) */}
          <WorkspaceToastContainer
            toasts={ws.toasts}
            onDismiss={ws.dismissToast}
            onAction={ws.handleToastAction}
          />
        </main>

        {/* Secondary Docked Replay Toolbar anchored inside the exact highlighted chart-area strip */}
        {ws.isReplayMode && replayToolbarState.docked && (
          <ReplayToolbar
            variant="docked"
            position={replayToolbarState.position}
            onChangePosition={handleChangeReplayToolbarPos}
            onDockChange={handleChangeReplayToolbarDocked}
            onDockPreviewChange={setIsReplayDockPreviewing}
            containerEl={chartAreaEl}
            timezone={ws.timezone}
            timeFormat={ws.chartSettings.timeFormat}
            activeSymbol={isVelaNativeMode && nativeActiveCell?.symbol ? nativeActiveCell.symbol : ws.activeSlot.symbol}
            activeTimeframe={isVelaNativeMode && nativeActiveCell?.timeframe ? nativeActiveCell.timeframe : ws.activeSlot.timeframe}
            isReplayPlaying={ws.isReplayPlaying}
            isSelectingCutPoint={ws.isSelectingCutPoint}
            replaySpeed={ws.replaySpeed}
            replayMaxDuration={ws.chartSettings.replayMaxDuration}
            replayMinDuration={ws.chartSettings.replayMinDuration}
            replayAutoShift={ws.replayAutoShift}
            replayTimestamp={ws.replayTimestamp}
            remainingBars={remainingReplayBars}
            dataMinTimestamp={replayMinTimestamp}
            dataMaxTimestamp={replayMaxTimestamp}
            hasReplayData={hasReplayData}
            datasetCandles={preparedDataset?.bars ?? null}
            stepIntervalOptions={stepIntervalOptions}
            selectedStepInterval={selectedStepInterval}
            isSingleChartLayout={isSingleChartLayout}
            onToggleReplayMode={() => handleReplayStop()}
            onTogglePlayPause={() => {
              if (ws.isReplayPlaying) {
                handleReplayPause();
              } else {
                handleReplayPlay(ws.replaySpeed);
              }
            }}
            onStepForward={handleReplayStep}
            onStepBackward={handleReplayStepBackward}
            onToggleCutPoint={() => ws.setIsSelectingCutPoint((prev) => !prev)}
            onChangeReplaySpeed={(speed) => {
              ws.setReplaySpeed(speed);
              if (ws.isReplayPlaying) {
                handleReplayPlay(speed);
              }
            }}
            onToggleAutoShift={() => ws.setReplayAutoShift((prev) => !prev)}
            onSelectReplayTimestamp={(ts) => {
              ws.setIsSelectingCutPoint(false);
              void handleReplayStart(ts);
            }}
            onSelectStepInterval={(tf) => {
              void handleSelectStepInterval(tf);
            }}
          />
        )}
        </div>

        <PineEditorPane
          isOpen={isPineEditorOpen}
          isDark={(appCtx?.preferences?.themeMode || 'dark') !== 'light'}
          dock={pineEditorDock}
          size={pineEditorDock === 'right' ? pineEditorWidth : pineEditorHeight}
          chart={
            isVelaNativeMode
              ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
              : ws.activeChartInstance
          }
          chartKey={
            isVelaNativeMode
              ? `cell:${nativeActiveCell?.id || 'c1'}`
              : `slot:${ws.activeSlotIndex}`
          }
          openRequest={pineEditorOpenRequest}
          onChangeDock={(nextDock) => {
            setPineEditorDock(nextDock);
            try {
              window.localStorage.setItem('fx_v2_pine_editor_dock', nextDock);
            } catch {
              /* ignore */
            }
          }}
          onChangeSize={(nextSize) => {
            if (pineEditorDock === 'right') {
              setPineEditorWidth(nextSize);
              try {
                window.localStorage.setItem('fx_v2_pine_editor_width', String(nextSize));
              } catch {
                /* ignore */
              }
            } else {
              setPineEditorHeight(nextSize);
              try {
                window.localStorage.setItem('fx_v2_pine_editor_height', String(nextSize));
              } catch {
                /* ignore */
              }
            }
          }}
          onClose={() => setIsPineEditorOpen(false)}
        />
        </div>

        {/* Right Sidebar: Watchlist | Object Tree (+ Data Window) */}
        <VelaRightSidebar
          activeTab={ws.activeRightTab}
          panelWidth={ws.rightPanelWidth}
          objectTreeSubTab={ws.objectTreeSubTab}
          watchlistSymbols={ws.watchlistSymbols}
          activeSymbol={isVelaNativeMode && nativeActiveCell?.symbol ? nativeActiveCell.symbol : ws.activeSlot.symbol}
          activeTimeframe={isVelaNativeMode && nativeActiveCell?.timeframe ? nativeActiveCell.timeframe : ws.activeSlot.timeframe}
          timezone={ws.timezone}
          chart={isVelaNativeMode ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null) : ws.activeChartInstance}
          digits={activeDatasetDigits}
          totalBars={activeDatasetBarCount}
          rangeStartMs={activeDatasetRangeStartMs}
          rangeEndMs={activeDatasetRangeEndMs}
          onToggleTab={ws.handleToggleRightTab}
          onResizeWidth={ws.setRightPanelWidth}
          onSelectObjectSubTab={ws.setObjectTreeSubTab}
          onOpenSymbolSearch={() => ws.openSymbolSearch('watchlist', '')}
          onSelectWatchlistSymbol={(sym) => {
            void ws.handleSelectWatchlistSymbol(sym);
          }}
          onRequestDeleteWatchlist={ws.setPendingDeleteSymbol}
          chartKey={
            isVelaNativeMode
              ? `cell:${nativeActiveCell?.id || 'c1'}`
              : `slot:${ws.activeSlotIndex}`
          }
          onOpenIndicatorSettings={(handle) => setSettingsIndicatorHandle(handle)}
          onEditIndicatorCode={(handle) => {
            if (handle.source) {
              openPineEditorWith({
                mode: 'source',
                title: handle.title || 'Pine Script',
                source: handle.source,
              });
            }
          }}
          isPineEditorOpen={isPineEditorOpen}
          onTogglePineEditor={() => setIsPineEditorOpen((v) => !v)}
        />
      </div>

      {/* Bottom Vela Footer: Always fits inside viewport below TitleBar */}
      <VelaFooter
        timezone={ws.timezone}
        timeFormat={ws.chartSettings.timeFormat}
        onChangeTimezone={(tz) => {
          ws.setTimezone(tz);
        }}
      />

      {/* Vela Modals (MT5-Only Data Architecture) */}
      <VelaBridgeWizardModal
        isOpen={ws.activeModal === 'bridgeWizard'}
        onClose={() => ws.setActiveModal(null)}
        onCompleteImport={async (handoff) => {
          await appCtx?.refreshMt5Connection();
          return ws.handleCompleteImportHandoff(handoff);
        }}
        importContainerEl={chartAreaEl}
      />

      <SymbolSearchModal
        isOpen={ws.activeModal === 'symbolSearch'}
        mode={ws.symbolSearchMode}
        initialQuery={ws.symbolSearchInitialQuery}
        symbols={ws.symbolCatalog.symbols}
        watchlistSymbols={ws.watchlistSymbols.map((w) => w.symbol)}
        isLoadingCatalog={ws.isLoadingCatalog}
        catalogError={ws.catalogError}
        onEnsureCatalogLoaded={ws.ensureSymbolCatalogLoaded}
        onSearchCatalog={ws.searchSymbolCatalogInSqlite}
        onSelectSymbol={ws.handleSelectSearchSymbol}
        onClose={() => ws.setActiveModal(null)}
        onOpenBridgeWizard={() => ws.setActiveModal('bridgeWizard')}
      />

      <TimeframeSearchModal
        isOpen={ws.activeModal === 'timeframeSearch'}
        initialQuery={ws.timeframeSearchInitialQuery}
        onSelectTimeframe={(tf) => {
          void ws.handleSelectTimeframe(tf);
        }}
        onInvalidTimeframe={(rawInput, reason) => {
          ws.pushToast({
            dedupeKey: 'timeframe:quick-invalid',
            severity: 'warning',
            title: 'Invalid Timeframe',
            message: reason || `Timeframe "${rawInput}" is not supported.`,
            autoDismissMs: 3500,
          });
        }}
        onClose={() => ws.setActiveModal(null)}
      />

      <RadialQuickMenu
        disabled={Boolean(
          ws.activeModal ||
            isIndicatorsOpen ||
            ws.isSelectingCutPoint ||
            ws.activeTool
        )}
        activeSymbol={
          isVelaNativeMode && nativeActiveCell?.symbol
            ? nativeActiveCell.symbol
            : ws.activeSlot.symbol
        }
        activeTimeframe={
          isVelaNativeMode && nativeActiveCell?.timeframe
            ? nativeActiveCell.timeframe
            : ws.activeSlot.timeframe
        }
        favoriteTools={ws.favoriteTools}
        allTools={VELA_DRAWING_TOOLS}
        watchlistSymbols={ws.watchlistSymbols}
        isReplayMode={ws.isReplayMode}
        isReplayPlaying={ws.isReplayPlaying}
        drawingsLocked={ws.drawingsLocked}
        drawingsHidden={ws.drawingsHidden}
        stayInDrawingMode={ws.stayInDrawingMode}
        magnetMode={ws.magnetMode}
        showFavoritesBar={ws.showFavoritesBar}
        onSelectTimeframe={(tf) => {
          void ws.handleSelectTimeframe(tf);
        }}
        onSelectTool={(group, toolId) => {
          ws.handleSelectTool(group, toolId);
        }}
        onSelectCursor={() => {
          ws.handleSelectCursor('cross');
        }}
        onSelectSymbol={(sym) => {
          void ws.handleSelectWatchlistSymbol(sym);
        }}
        onOpenSymbolSearch={() => ws.openSymbolSearch('chart', '')}
        onToggleWatchlist={() => ws.handleToggleRightTab('watchlist')}
        onToggleObjectTree={() => ws.handleToggleRightTab('objectTree')}
        onToggleFavoritesBar={() => ws.setShowFavoritesBar((prev) => !prev)}
        onOpenIndicators={() => {
          setIndicatorsInitialTab('builtin');
          setIndicatorsShowSaveTemplate(false);
          setIsIndicatorsOpen(true);
        }}
        onOpenSettings={() => ws.setActiveModal('settings')}
        onToggleReplayMode={() => {
          if (ws.isReplayMode) {
            void handleReplayStop();
          } else {
            ws.setIsReplayMode(true);
            ws.setIsSelectingCutPoint(true);
            ws.setReplayAutoShift(true);
          }
        }}
        onToggleReplayPlayPause={() => {
          if (!ws.isReplayMode) return;
          if (ws.isReplayPlaying) {
            handleReplayPause();
          } else {
            handleReplayPlay(ws.replaySpeed);
          }
        }}
        onReplayStepForward={() => {
          if (!ws.isReplayMode) return;
          handleReplayStep();
        }}
        onReplayStepBackward={() => {
          if (!ws.isReplayMode) return;
          void handleReplayStepBackward();
        }}
        onReplayGoToStart={() => {
          if (!ws.isReplayMode || replayMinTimestamp === null) return;
          void handleReplayStart(replayMinTimestamp);
        }}
        onReplayGoToEnd={() => {
          if (!ws.isReplayMode) return;
          void handleReplayStop();
        }}
        onReplaySelectCutPoint={() => {
          if (!ws.isReplayMode) return;
          ws.setIsSelectingCutPoint(true);
        }}
        onToggleMagnet={() => {
          ws.setMagnetMode((prev) =>
            prev === 'normal' ? 'weak' : prev === 'weak' ? 'strong' : 'normal'
          );
        }}
        onToggleStayInDrawingMode={() => ws.setStayInDrawingMode((prev) => !prev)}
        onToggleLockDrawings={ws.handleToggleLockDrawings}
        onToggleHideDrawings={ws.handleToggleHideDrawings}
        onUndo={() => ws.handleUndo()}
        onRedo={() => ws.handleRedo()}
        onResetView={() => ws.resetAllChartsView(undefined, false)}
        onRefreshChart={() => void ws.handleRefreshChart()}
        onTakeScreenshot={() => void screenshotCoordinator.executeScreenshot()}
      />

      <DataManagementModal
        isOpen={ws.activeModal === 'dataManagement'}
        onClose={() => ws.setActiveModal(null)}
        onDisconnectedAction={notifyDisconnected}
        onDataMutated={(mutation) => {
          ws.handleDataManagementMutation(mutation);
          void appCtx?.refreshMt5Connection();
        }}
      />

      <CaptureModal
        isOpen={ws.activeModal === 'captureModal'}
        mode={ws.captureModalMode}
        settings={ws.captureSettings}
        onChangeSettings={ws.setCaptureSettings}
        onAttemptExecute={(mode) => {
          ws.setActiveModal(null);
          if (mode === 'screenshot') {
            void screenshotCoordinator.executeScreenshot();
            return;
          }
          if (mode === 'video') {
            proceedVideoSelection();
          }
        }}
        onClose={() => ws.setActiveModal(null)}
      />

      <RecordingFloatingBar
        phase={
          gifCoordinator.status === 'recording' || gifCoordinator.status === 'paused'
            ? gifCoordinator.status
            : videoCoordinator.phase
        }
        elapsedMs={
          gifCoordinator.status === 'recording' || gifCoordinator.status === 'paused'
            ? gifCoordinator.elapsedMs
            : videoCoordinator.elapsedMs
        }
        target={
          gifCoordinator.status === 'recording' || gifCoordinator.status === 'paused'
            ? { type: 'workspace' }
            : videoCoordinator.recordingTarget
        }
        errorMessage={videoCoordinator.errorMessage}
        onPause={
          gifCoordinator.status === 'recording'
            ? gifCoordinator.pauseRecording
            : videoCoordinator.pauseRecording
        }
        onResume={
          gifCoordinator.status === 'paused'
            ? gifCoordinator.resumeRecording
            : videoCoordinator.resumeRecording
        }
        onStop={() => {
          if (gifCoordinator.status === 'recording' || gifCoordinator.status === 'paused') {
            void gifCoordinator.stopRecording();
          } else {
            void videoCoordinator.stopRecording();
          }
        }}
        onCancel={() => {
          if (gifCoordinator.status === 'recording' || gifCoordinator.status === 'paused') {
            gifCoordinator.cancelRecording();
          } else {
            videoCoordinator.cancelRecording();
          }
        }}
        onDismiss={videoCoordinator.dismissFeedback}
      />

      <CanvasSelectionOverlay
        isOpen={videoFlowStep === 'selecting_canvas'}
        chartsMeta={getSelectableChartsMeta()}
        onSelectTarget={(target) => confirmVideoTarget(target)}
        onCancel={() => {
          setPendingVideoTarget(null);
          setVideoFlowStep('idle');
        }}
      />

      <CustomRegionOverlay
        isSelecting={videoFlowStep === 'selecting_custom_region'}
        isRecordingLocked={
          (videoCoordinator.status === 'recording' || videoCoordinator.status === 'paused') &&
          videoCoordinator.recordingTarget?.type === 'custom'
        }
        lockedRect={
          videoCoordinator.recordingTarget?.type === 'custom'
            ? videoCoordinator.recordingTarget.rect
            : null
        }
        onStartRecording={(rect) => confirmVideoTarget({ type: 'custom', rect })}
        onCancel={() => {
          setPendingVideoTarget(null);
          setVideoFlowStep('idle');
        }}
      />

      <CountdownOverlay
        isOpen={videoFlowStep === 'countdown'}
        seconds={ws.captureSettings.videoConfig.countdownSeconds}
        onComplete={() => {
          const target = pendingVideoTarget;
          setPendingVideoTarget(null);
          setVideoFlowStep('idle');
          if (target) {
            videoCoordinator.startRecording(target);
          }
        }}
        onCancel={() => {
          setPendingVideoTarget(null);
          setVideoFlowStep('idle');
        }}
      />

      <GifEditorModal
        isOpen={gifCoordinator.status === 'editing'}
        videoBlob={gifCoordinator.recordedBlob}
        durationMs={gifCoordinator.recordedDurationMs}
        sourceWidth={gifCoordinator.recordedWidth}
        sourceHeight={gifCoordinator.recordedHeight}
        isEncoding={gifCoordinator.isEncoding}
        encodeProgress={gifCoordinator.encodeProgress}
        onExport={(opts) => void gifCoordinator.exportGif(opts)}
        onAbortExport={gifCoordinator.abortGifExport}
        onClose={gifCoordinator.cancelRecording}
      />

      <ChartContextMenu
        position={contextMenuPos}
        hasDrawings={Boolean(
          (ws.resolveLiveActiveChart()?.drawings?.all?.()?.length ?? 0) > 0
        )}
        hasIndicators={Boolean(
          ((
            ws.resolveLiveActiveChart() as IndicatorHistoryChartLike | null
          )?.indicators?.()?.length ?? 0) > 0
        )}
        onClose={() => setContextMenuPos(null)}
        onResetChartView={() => ws.resetAllChartsView()}
        onRemoveDrawings={ws.handleRemoveAllDrawings}
        onRemoveIndicators={handleRemoveAllIndicators}
        onOpenSettings={() => ws.setActiveModal('settings')}
      />

      <ScreenshotPreviewModal
        result={screenshotCoordinator.previewResult}
        symbol={effectiveSymbol}
        timeframe={effectiveTimeframe}
        onDownload={screenshotCoordinator.downloadPreview}
        onClose={screenshotCoordinator.closePreview}
      />

      <MediaPreviewModal
        item={
          videoCoordinator.previewResult
            ? {
                kind: 'video',
                url: videoCoordinator.previewResult.url,
                filename: videoCoordinator.previewResult.filename,
                formatLabel: `${videoCoordinator.previewResult.mimeType.includes('mp4') ? 'MP4' : 'WEBM'} • ${(videoCoordinator.previewResult.durationMs / 1000).toFixed(1)}s`,
                subtitle: effectiveSymbol
                  ? `${effectiveSymbol}${effectiveTimeframe ? ` • ${effectiveTimeframe.toUpperCase()}` : ''}`
                  : 'Entire Workspace',
              }
            : gifCoordinator.previewResult
              ? {
                  kind: 'gif',
                  url: gifCoordinator.previewResult.dataUrl,
                  filename: gifCoordinator.previewResult.filename,
                  formatLabel: `GIF • ${gifCoordinator.previewResult.width}×${gifCoordinator.previewResult.height} • ${gifCoordinator.previewResult.frameCount} frames`,
                  subtitle: effectiveSymbol
                    ? `${effectiveSymbol}${effectiveTimeframe ? ` • ${effectiveTimeframe.toUpperCase()}` : ''}`
                    : 'Entire Workspace',
                }
              : null
        }
        onDownload={
          videoCoordinator.previewResult
            ? videoCoordinator.downloadPreview
            : gifCoordinator.downloadPreview
        }
        onClose={
          videoCoordinator.previewResult
            ? videoCoordinator.closePreview
            : gifCoordinator.closePreview
        }
      />

      <ChartSettingsModal
        key={ws.activeModal === 'settings' ? `settings-open-${settingsInitialTab}` : 'settings-closed'}
        isOpen={ws.activeModal === 'settings'}
        initialTab={settingsInitialTab}
        activeVelaConfig={
          isVelaNativeMode
            ? nativeMultiChartRef.current?.getConfig()
            : ws.getActiveVelaConfig()
        }
        settings={{
          ...ws.chartSettings,
          chartType: chartStyleToChartType(ws.activeSlot.chartStyle),
        }}
        captureSettings={ws.captureSettings}
        recentColors={ws.recentColors}
        customPresets={ws.customPresets}
        favoriteTools={ws.favoriteTools}
        onSaveRecentColor={handleSaveRecentColor}
        onUpdateCustomPresets={ws.setCustomPresets}
        onLiveVelaConfig={(velaPatch, target, extras) => {
          if (isVelaNativeMode) {
            nativeMultiChartRef.current?.applyConfig(velaPatch, target !== 'active', extras);
          } else {
            ws.applyVelaConfig(velaPatch, target ?? 'all', extras);
          }
        }}
        onLiveChartStyle={(style) => {
          ws.handleSelectChartStyle(style);
        }}
        onTriggerCalibration={ws.handleTriggerTimezoneCalibration}
        onApply={(nextChart, nextCapture) => {
          ws.setChartSettings(nextChart);
          ws.setCaptureSettings(nextCapture);
          if (nextChart.resetViewOffsetRatio !== undefined && isVelaNativeMode) {
            nativeMultiChartRef.current?.resetView(nextChart.resetViewOffsetRatio);
          }
        }}
        onCommit={ws.handleCommitChartSettings}
        onSwitchAccount={(accountId) => handleSwitchAccount({ accountId })}
        onAccountDeleted={async (accountId) => {
          ws.handleDataManagementMutation({ kind: 'delete_account', accountId });
          await appCtx?.refreshMt5Connection();
        }}
        onOpenConnectWizard={() => ws.setActiveModal('bridgeWizard')}
        onClose={() => ws.setActiveModal(null)}
      />

      <AccountMismatchModal
        isOpen={mismatchPrompt !== null}
        info={mismatchPrompt}
        isSwitching={isSwitchingAccount}
        onCancel={() => setMismatchPrompt(null)}
        onConfirmSwitch={async (dontShowAgain) => {
          if (dontShowAgain) {
            ws.setChartSettings((prev) => ({ ...prev, autoSwitchMt5Account: true }));
          }
          await handleSwitchAccount({ autoDetectMt5: true });
          setMismatchPrompt(null);
        }}
      />

      <WatchlistDeleteModal
        symbol={ws.pendingDeleteSymbol}
        onCancel={() => ws.setPendingDeleteSymbol(null)}
        onConfirm={ws.handleConfirmDeleteWatchlist}
      />

      <IndicatorsModal
        isOpen={isIndicatorsOpen}
        initialTab={indicatorsInitialTab}
        initialShowSaveTemplate={indicatorsShowSaveTemplate}
        chart={
          isVelaNativeMode
            ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
            : ws.activeChartInstance
        }
        chartKey={
          isVelaNativeMode
            ? `cell:${nativeActiveCell?.id || 'c1'}`
            : `slot:${ws.activeSlotIndex}`
        }
        onClose={() => {
          setIsIndicatorsOpen(false);
          setIndicatorsShowSaveTemplate(false);
        }}
        onOpenPineEditor={(req) => openPineEditorWith(req)}
      />

      <IndicatorSettingsModal
        handle={settingsIndicatorHandle}
        chart={
          isVelaNativeMode
            ? (nativeActiveChart ?? nativeMultiChartRef.current?.getActiveChart() ?? null)
            : ws.activeChartInstance
        }
        chartKey={
          isVelaNativeMode
            ? `cell:${nativeActiveCell?.id || 'c1'}`
            : `slot:${ws.activeSlotIndex}`
        }
        onClose={() => setSettingsIndicatorHandle(null)}
      />
    </div>
  );
};
