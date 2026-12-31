import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChartConfig, DrawingTypeKey } from '@luxalgo/vela';
import { AppContext, type StartupRestorationState } from '@v2/shell/useAppContext';
import { preferencesRepository } from '@v2/persistence/preferencesRepository';
import { drawingsRepository } from '@v2/persistence/drawingsRepository';
import type { Mt5ChartDatasetHandoff } from '@v2/types/electron';
import { appLifecycleStore } from '../../../state/appLifecycleStore.ts';
import { getWorkspaceArchitectureMode } from '../../../workspace/architectureMode.ts';
import { chartOperationCoordinator } from '../../../state/chartOperationCoordinator.ts';
import { deduplicatedDatasetLoad } from '../live/datasetSyncCoordinator';
import {
  mergeWatchlistWithHandoff,
  normalizeWatchlistItems,
  watchlistService,
} from '../../../services/watchlistService.ts';
import {
  makeDatasetKey,
  validateChartDatasetHandoff,
} from '../import/importWizardLogic.ts';
import type { ChartMountLifecycleEvent } from '../layout/VelaChartCanvas.tsx';
import {
  getNativeRenderer,
  type DeepPartial,
  type VelaChartHandle,
  type VelaChartInstanceLike,
  type VelaCoordsLike,
  type VelaNativeRendererLike,
} from '../vela/velaChartController.ts';
import { loadVelaCanvasConfig, resolveEffectiveTimezone, saveVelaCanvasConfig, type VelaCanvasExtras } from '../vela/velaCanvasSettings.ts';
import { saveVelaSymbolConfig } from '../vela/velaSymbolSettings.ts';
import { runBrokerTimezoneCalibration } from './timezones.ts';
import {
  createCompositeDatasetLoader,
  type AuthoritativeDatasetLoader,
} from '../vela/velaDatasetAdapter.ts';
import { chartHistoryManager } from './chartHistoryManager.ts';
import {
  areChartHistoryUiStatesEqual,
  executeActiveChartHistoryAction,
  hasBlockingModalOpen,
  isEditableEventTarget,
  matchHistoryShortcut,
  readChartHistoryUiState,
  type ChartHistoryUiState,
} from './chartHistoryController.ts';
import {
  getEffectiveShortcutDefinitions,
  loadShortcutBindings,
  matchesShortcutEvent,
  subscribeShortcutBindings,
} from '../settings/shortcutsConfig.ts';
import {
  DrawingHistorySession,
  removeAllDrawingsWithHistory,
  type DrawingHistoryChartLike,
} from './drawingHistoryBridge.ts';
import { attachIndicatorHistory, type IndicatorHistoryChartLike } from './indicatorHistoryBridge.ts';
import {
  isSuccessfulIdentitySwitchStatus,
  recordChartSettingsCommitCommand,
  recordChartStyleChangeCommand,
  recordSymbolChangeCommand,
  recordTimeframeChangeCommand,
  recordTimezoneChangeCommand,
  type ChartSettingsHistorySnapshot,
  type TimezoneHistorySnapshot,
} from './chartStateHistoryBridge.ts';
import {
  dismissWorkspaceToast,
  mapRefreshErrorToToast,
  upsertWorkspaceToast,
  type WorkspaceToast,
  type WorkspaceToastActionKind,
  type WorkspaceToastInput,
} from './toastTypes.ts';
import {
  shouldStartAutoRefresh,
  type RefreshTriggerSource,
} from './refreshWorkflow.ts';
import {
  mapTimeframeSwitchErrorToToast,
  validateStandardTimeframe,
} from './timeframeWorkflow.ts';
import type {
  CaptureSettingsState,
  CaptureType,
  ChartSettingsState,
  ChartSlotState,
  ChartStyle,
  CursorToolId,
  LayoutType,
  MagnetMode,
  Mt5SymbolCatalogState,
  Mt5SymbolMetadata,
  ObjectTreeSubTab,
  RightSidebarTab,
  SyncOptions,
  WatchlistItem,
  WorkspaceModalType,
} from '../types/workspace';
import type { SymbolSearchMode } from '../modals/SymbolSearchModal.tsx';
import {
  DEFAULT_CAPTURE_SETTINGS,
  DEFAULT_CHART_SETTINGS,
  chartStyleToChartType,
  getSlotCountForLayout,
  VELA_DRAWING_TOOLS,
} from './workspaceDefaults';
import { savePersistedCustomLayout } from './layoutPersistence.ts';

export type WorkspaceRestorationStatus = 'restoring' | 'restored' | 'empty' | 'error';

export interface WorkspaceRestorationError {
  code: string;
  message: string;
  recoverable: boolean;
}

export interface NativeChartHistoryBridge {
  getActiveCell: () => { id: string; symbol: string; timeframe: string; priceStyle: string } | null;
  getCell: (cellId: string) => { id: string; symbol: string; timeframe: string; priceStyle: string } | null;
  setCellSymbol: (cellId: string, symbol: string, allCells?: boolean) => void;
  setCellTimeframe: (cellId: string, timeframe: string, allCells?: boolean) => Promise<void>;
  setCellChartStyle: (cellId: string, style: string, allCells?: boolean) => void;
  applyConfig: (config: DeepPartial<ChartConfig>, allCells?: boolean, extras?: VelaCanvasExtras) => void;
  syncActiveCellState: (cellId: string, patch: { symbol?: string; timeframe?: string }) => void;
  syncVolumeIndicator: (showVolume: boolean) => void;
  resetView: (ratio?: number) => void;
}

export interface UseWorkspaceStateOptions {
  initialRestoration?: StartupRestorationState;
  onInvalidateStartupRestoration?: () => void;
  onSyncRestoredHandoff?: (handoff: Mt5ChartDatasetHandoff) => void;
  enableAutoRefresh?: boolean;
}

function normalizeRawPriceStyle(raw?: string | null): ChartStyle {
  if (raw === 'heikinashi' || raw === 'heikin_ashi') return 'heikin_ashi';
  if (raw === 'bars' || raw === 'line' || raw === 'area' || raw === 'baseline' || raw === 'candles') {
    return raw;
  }
  return 'candles';
}

function getVisibleTimeRange(coords: VelaCoordsLike | undefined): { from: number; to: number } | null {
  if (!coords || coords.barCount < 2 || coords.width <= 0) return null;
  const fromLogical = coords.xToLogical(0);
  const toLogical = coords.xToLogical(coords.width);
  const from = coords.logicalToTime(fromLogical);
  const to = coords.logicalToTime(toLogical);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from, to };
}

function applyDateRangeToRenderer(
  renderer: VelaNativeRendererLike | null,
  range: { from: number; to: number }
): void {
  const coords = renderer?.coords;
  if (!coords || coords.barCount < 2 || coords.width <= 0) {
    return;
  }
  const fromL = coords.timeToLogical(range.from);
  const toL = coords.timeToLogical(range.to);
  const span = Math.max(1e-6, toL - fromL);
  const spacingScale = typeof coords.spacingScale === 'number' && coords.spacingScale > 0 ? coords.spacingScale : 1;
  const rawBarSpacing = coords.width / (span * spacingScale);
  const barSpacing = Math.max(0.5, Math.min(100, rawBarSpacing));
  const rightOffset = toL - (coords.barCount - 1);

  renderer?.applyViewport?.({ barSpacing, rightOffset });
  renderer?.axisScaleButtons?.reposition?.();
  renderer?.scheduler?.invalidate?.(4);
}

export function useWorkspaceState(options: UseWorkspaceStateOptions = {}) {
  const {
    initialRestoration,
    enableAutoRefresh = true,
  } = options;

  useMemo(() => {
    chartOperationCoordinator.seedRestorationIfIdle(initialRestoration);
    // Intentionally evaluated once for isolated SSR/test seeding
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const appCtx = useContext(AppContext);

  const lifecycleSnap = useSyncExternalStore(
    appLifecycleStore.subscribe,
    appLifecycleStore.getSnapshot,
    appLifecycleStore.getSnapshot
  );

  // Authoritative Domain Slices from appLifecycleStore
  const layoutType = lifecycleSnap.workspace.layoutType;
  const layoutSizes = lifecycleSnap.workspace.layoutSizes;
  const slots = lifecycleSnap.workspace.slots;
  const activeSlotIndex = lifecycleSnap.workspace.activeSlotIndex;
  const sync = lifecycleSnap.workspace.sync;
  const symbolCatalog = lifecycleSnap.workspace.symbolCatalog;
  const importedDatasets = lifecycleSnap.workspace.importedDatasets;
  const restorationStatus: WorkspaceRestorationStatus =
    lifecycleSnap.application.restorationStatus === 'idle'
      ? (typeof window !== 'undefined' && typeof window.mt5DataAPI?.restoreActiveChart === 'function'
          ? 'restoring'
          : 'empty')
      : lifecycleSnap.application.restorationStatus;
  const restorationError = lifecycleSnap.application.restorationError;
  const isRefreshing = lifecycleSnap.operations.isRefreshing;
  const autoRefreshState = lifecycleSnap.operations.autoRefreshState;

  const setLayoutType = useCallback((next: LayoutType) => {
    appLifecycleStore.setSnapshot((prev) => ({
      ...prev,
      workspace: { ...prev.workspace, layoutType: next },
    }));
  }, []);

  const setLayoutSizes = useCallback(
    (updater: (prev: Record<string, number[]>) => Record<string, number[]>) => {
      appLifecycleStore.setSnapshot((prev) => ({
        ...prev,
        workspace: { ...prev.workspace, layoutSizes: updater(prev.workspace.layoutSizes) },
      }));
    },
    []
  );

  const setSlots = useCallback(
    (updater: ChartSlotState[] | ((prev: ChartSlotState[]) => ChartSlotState[])) => {
      appLifecycleStore.setSnapshot((prev) => ({
        ...prev,
        workspace: {
          ...prev.workspace,
          slots: typeof updater === 'function' ? updater(prev.workspace.slots) : updater,
        },
      }));
    },
    []
  );

  const setActiveSlotIndex = useCallback(
    (updater: number | ((prev: number) => number)) => {
      appLifecycleStore.setSnapshot((prev) => {
        const next =
          typeof updater === 'function' ? updater(prev.workspace.activeSlotIndex) : updater;
        effectiveActiveSlotIndexRef.current = next;
        return {
          ...prev,
          workspace: {
            ...prev.workspace,
            activeSlotIndex: next,
          },
        };
      });
    },
    []
  );

  const setSync = useCallback((updater: (prev: SyncOptions) => SyncOptions) => {
    appLifecycleStore.setSnapshot((prev) => ({
      ...prev,
      workspace: { ...prev.workspace, sync: updater(prev.workspace.sync) },
    }));
  }, []);

  const setSymbolCatalog = useCallback(
    (
      updater:
        | Mt5SymbolCatalogState
        | ((prev: Mt5SymbolCatalogState) => Mt5SymbolCatalogState)
    ) => {
      appLifecycleStore.setSnapshot((prev) => ({
        ...prev,
        workspace: {
          ...prev.workspace,
          symbolCatalog:
            typeof updater === 'function' ? updater(prev.workspace.symbolCatalog) : updater,
        },
      }));
    },
    []
  );

  const setImportedDatasets = useCallback(
    (
      updater:
        | Record<string, Mt5ChartDatasetHandoff>
        | ((prev: Record<string, Mt5ChartDatasetHandoff>) => Record<string, Mt5ChartDatasetHandoff>)
    ) => {
      appLifecycleStore.setSnapshot((prev) => ({
        ...prev,
        workspace: {
          ...prev.workspace,
          importedDatasets:
            typeof updater === 'function' ? updater(prev.workspace.importedDatasets) : updater,
        },
      }));
    },
    []
  );

  // Left Drawing Toolbar
  const [selectedCursor, setSelectedCursor] = useState<CursorToolId>('cross');
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [lastSelectedByGroup, setLastSelectedByGroup] = useState<Record<string, string>>({
    lines: 'trendline',
    fibonacci: 'fibretracement',
    shapes: 'box',
    annotations: 'text',
    patterns: 'xabcd',
    forecast: 'position',
  });
  const [magnetMode, setMagnetMode] = useState<MagnetMode>('normal');
  const [stayInDrawingMode, setStayInDrawingMode] = useState(false);
  const [drawingsLocked, setDrawingsLocked] = useState(false);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [showFavoritesBar, setShowFavoritesBar] = useState(false);
  const [favoriteTools, setFavoriteTools] = useState<string[]>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('fx_v2_favorite_drawing_tools_v1');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            return parsed.filter((id): id is string => typeof id === 'string');
          }
        }
      }
    } catch {
      /* ignore localStorage access failure */
    }
    return ['trendline', 'hline', 'fibretracement', 'box', 'text'];
  });
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem('fx_v2_favorite_drawing_tools_v1', JSON.stringify(favoriteTools));
      }
    } catch {
      /* ignore localStorage write failure */
    }
  }, [favoriteTools]);
  const externalShortcutHandlersRef = useRef<{
    onOpenIndicators?: () => void;
    onRefreshChart?: () => void;
    onTakeScreenshot?: () => void;
    onReplayToggleMode?: () => void;
    onReplayPlayPause?: () => void;
    onReplayStepForward?: () => void;
    onReplayStepBackward?: () => void;
  }>({});
  const [favoritesBarPos, setFavoritesBarPos] = useState<{ x: number; y: number }>({ x: 84, y: 18 });

  // Right Sidebar (Watchlist | Object Tree) — expanded Watchlist default matching Classic V1,
  // preserving persisted user collapse/tab/width state when set.
  const [activeRightTab, setActiveRightTab] = useState<RightSidebarTab | null>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = window.localStorage.getItem('fx_v2_right_sidebar_tab');
        if (saved === 'watchlist' || saved === 'objectTree') return saved;
        if (saved === 'collapsed') return null;
      }
    } catch {
      /* ignore localStorage access failure */
    }
    return 'watchlist';
  });
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('fx_v2_right_sidebar_width');
        const parsed = raw ? Number(raw) : NaN;
        if (Number.isFinite(parsed) && parsed >= 140 && parsed <= 600) {
          return Math.round(parsed);
        }
      }
    } catch {
      /* ignore localStorage access failure */
    }
    return 320;
  });
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(
          'fx_v2_right_sidebar_tab',
          activeRightTab ?? 'collapsed'
        );
      }
    } catch {
      /* ignore localStorage write failure */
    }
  }, [activeRightTab]);
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(
          'fx_v2_right_sidebar_width',
          String(Math.round(rightPanelWidth))
        );
      }
    } catch {
      /* ignore localStorage write failure */
    }
  }, [rightPanelWidth]);
  const [objectTreeSubTab, setObjectTreeSubTab] = useState<ObjectTreeSubTab>('objects');
  const [watchlistSymbols, setWatchlistSymbols] = useState<WatchlistItem[]>(() => {
    const seeded = Object.values(appLifecycleStore.getSnapshot().workspace.importedDatasets);
    return seeded.reduce<WatchlistItem[]>(
      (acc, handoff) => mergeWatchlistWithHandoff(acc, handoff),
      []
    );
  });
  const [pendingDeleteSymbol, setPendingDeleteSymbol] = useState<string | null>(null);
  const [measureActive, setMeasureActive] = useState(false);
  const [activeChartInstance, setActiveChartInstance] = useState<VelaChartInstanceLike | null>(null);

  // Footer & Replay UI State (Connected to native Vela WorkspaceReplay)
  const [isReplayMode, setIsReplayMode] = useState(false);
  const [isReplayPlaying, setIsReplayPlaying] = useState(false);
  const [isSelectingCutPoint, setIsSelectingCutPoint] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<number>(1.0);
  const [replayAutoShift, setReplayAutoShift] = useState(true);
  const [replayTimestamp, setReplayTimestamp] = useState<number | null>(null);

  // Capture & Recording UI State
  const [captureSettings, setCaptureSettings] = useState<CaptureSettingsState>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('fx_v2_capture_save_dirs');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            return {
              ...DEFAULT_CAPTURE_SETTINGS,
              saveDirectories: {
                screenshot: typeof parsed.screenshot === 'string' ? parsed.screenshot : null,
                video: typeof parsed.video === 'string' ? parsed.video : null,
                gif: typeof parsed.gif === 'string' ? parsed.gif : null,
              },
            };
          }
        }
      }
    } catch {
      /* ignore localStorage read failure */
    }
    return DEFAULT_CAPTURE_SETTINGS;
  });

  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage && captureSettings.saveDirectories) {
        window.localStorage.setItem(
          'fx_v2_capture_save_dirs',
          JSON.stringify(captureSettings.saveDirectories)
        );
      }
    } catch {
      /* ignore localStorage write failure */
    }
  }, [captureSettings.saveDirectories]);
  const [captureModalMode, setCaptureModalMode] = useState<CaptureType>('screenshot');

  // Chart Settings (authoritative, persisted via IndexedDB)
  const [resetViewOffsetRatio, setResetViewOffsetRatio] = useState<number>(() => {
    if (appCtx?.chartSettingsData?.settings?.resetViewOffsetRatio !== undefined) {
      return appCtx.chartSettingsData.settings.resetViewOffsetRatio;
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = localStorage.getItem('fx_v2_reset_view_offset_ratio');
      if (raw !== null) {
        const parsed = parseFloat(raw);
        if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
          const ratioVal = parsed > 1 ? parsed / 100 : parsed;
          return Math.min(1.0, Math.max(0.01, ratioVal));
        }
      }
    }
    return 0.75;
  });

  const [chartSettings, setChartSettings] = useState<ChartSettingsState>(() => {
    if (appCtx?.chartSettingsData?.settings) {
      return appCtx.chartSettingsData.settings;
    }
    let savedRatio = 0.75;
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = localStorage.getItem('fx_v2_reset_view_offset_ratio');
      if (raw !== null) {
        const parsed = parseFloat(raw);
        if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
          const ratioVal = parsed > 1 ? parsed / 100 : parsed;
          savedRatio = Math.min(1.0, Math.max(0.01, ratioVal));
        }
      }
    }
    const savedCanvas = loadVelaCanvasConfig();
    return {
      ...DEFAULT_CHART_SETTINGS,
      resetViewOffsetRatio: savedRatio,
      ...(savedCanvas?.extras?.timeFormat ? { timeFormat: savedCanvas.extras.timeFormat } : {}),
      ...(savedCanvas?.extras?.timezoneAdjustmentEnabled !== undefined
        ? { timezoneAdjustmentEnabled: savedCanvas.extras.timezoneAdjustmentEnabled }
        : {}),
      ...(savedCanvas?.extras?.brokerTimezoneMode
        ? { brokerTimezoneMode: savedCanvas.extras.brokerTimezoneMode }
        : {}),
      ...(savedCanvas?.extras?.brokerTimezoneLabel
        ? { brokerTimezoneLabel: savedCanvas.extras.brokerTimezoneLabel }
        : {}),
      ...(savedCanvas?.extras?.autoDetectedBrokerTimezone
        ? { autoDetectedBrokerTimezone: savedCanvas.extras.autoDetectedBrokerTimezone }
        : {}),
      ...(savedCanvas?.extras?.userTimezoneLabel
        ? { userTimezoneLabel: savedCanvas.extras.userTimezoneLabel }
        : {}),
    };
  });

  const [recentColors, setRecentColors] = useState<string[]>(() => {
    return appCtx?.chartSettingsData?.recentColors || [];
  });

  const [customPresets, setCustomPresets] = useState<Record<string, ChartSettingsState>>(() => {
    return appCtx?.chartSettingsData?.customPresets || {};
  });

  // Track hydration status and whether user interactions have modified settings
  const userEditedSettingsRef = useRef(false);
  const userEditedPresetsRef = useRef(false);
  const userEditedColorsRef = useRef(false);
  const userEditedResetRatioRef = useRef(false);
  const drawingHistorySessionsRef = useRef<Map<number, DrawingHistorySession>>(new Map());
  const indicatorHistoryUnsubsRef = useRef<Map<number, () => void>>(new Map());
  const isHydratedRef = useRef<boolean>(
    Boolean(appCtx?.isInitialized && appCtx?.chartSettingsData?.updatedAt)
  );

  // Single authoritative settings hydration effect
  useEffect(() => {
    if (isHydratedRef.current) return;

    let active = true;

    if (appCtx) {
      // Path A: Inside AppContext tree. Hydrate once AppContext bootstrap finishes.
      if (appCtx.isInitialized && appCtx.chartSettingsData) {
        const data = appCtx.chartSettingsData;
        if (!userEditedSettingsRef.current) {
          setChartSettings(data.settings);
        }
        if (!userEditedPresetsRef.current) {
          setCustomPresets(data.customPresets);
        }
        if (!userEditedColorsRef.current) {
          setRecentColors(data.recentColors);
        }
        if (!userEditedResetRatioRef.current && data.settings.resetViewOffsetRatio !== undefined) {
          setResetViewOffsetRatio(data.settings.resetViewOffsetRatio);
        }
        isHydratedRef.current = true;
      }
    } else {
      // Path B: Standalone harness or test without AppContext.
      preferencesRepository
        .getChartSettings()
        .then((hydrated) => {
          if (!active || isHydratedRef.current) return;
          if (!userEditedSettingsRef.current) {
            setChartSettings(hydrated.settings);
          }
          if (!userEditedPresetsRef.current) {
            setCustomPresets(hydrated.customPresets);
          }
          if (!userEditedColorsRef.current) {
            setRecentColors(hydrated.recentColors);
          }
          if (!userEditedResetRatioRef.current && hydrated.settings.resetViewOffsetRatio !== undefined) {
            setResetViewOffsetRatio(hydrated.settings.resetViewOffsetRatio);
          }
          isHydratedRef.current = true;
        })
        .catch((err) => {
          console.warn('[useWorkspaceState] Direct chart settings hydration fallback failed:', err);
        });
    }

    return () => {
      active = false;
    };
  }, [appCtx?.isInitialized, appCtx?.chartSettingsData]);

  // Sequential FIFO persistence queue to prevent stale asynchronous overwrites
  const persistenceQueueRef = useRef<Promise<void>>(Promise.resolve());

  const persistChartSettingsUpdate = useCallback(
    (patch: {
      settings?: Partial<ChartSettingsState>;
      customPresets?: Record<string, ChartSettingsState>;
      recentColors?: string[];
    }) => {
      persistenceQueueRef.current = persistenceQueueRef.current
        .then(async () => {
          if (appCtx?.updateChartSettings) {
            await appCtx.updateChartSettings(patch);
          } else {
            await preferencesRepository.updateChartSettings(patch);
          }
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[ChartSettingsPersistence] Error persisting update:', msg);
          setWorkspaceNotice('Warning: Could not save chart settings to local database.');
        });
    },
    [appCtx]
  );

  const handleUpdateChartSettings = useCallback(
    (nextOrUpdater: React.SetStateAction<ChartSettingsState>) => {
      userEditedSettingsRef.current = true;
      setChartSettings((prev) => {
        const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        if (next.resetViewOffsetRatio !== undefined) {
          userEditedResetRatioRef.current = true;
          const ratioVal = next.resetViewOffsetRatio > 1 ? next.resetViewOffsetRatio / 100 : next.resetViewOffsetRatio;
          setResetViewOffsetRatio(Math.min(1.0, Math.max(0.01, ratioVal)));
        }
        persistChartSettingsUpdate({ settings: next });
        return next;
      });
    },
    [persistChartSettingsUpdate]
  );

  const timezone = useMemo(() => {
    return resolveEffectiveTimezone(chartSettings);
  }, [chartSettings]);

  const nativeBridgeRef = useRef<NativeChartHistoryBridge | null>(null);
  const registerNativeChartBridge = useCallback((bridge: NativeChartHistoryBridge | null) => {
    nativeBridgeRef.current = bridge;
  }, []);

  const [activeNativeCellId, setActiveNativeCellId] = useState<string>('c1');
  const isVelaNativeMode = appCtx?.preferences?.multiChartInterface === 'vela_native';
  const isVelaNativeRef = useRef(isVelaNativeMode);
  useEffect(() => {
    isVelaNativeRef.current = isVelaNativeMode;
  }, [isVelaNativeMode]);

  const activeChartHistoryId = isVelaNativeMode
    ? `cell:${activeNativeCellId || 'c1'}`
    : `slot:${(slots[activeSlotIndex < getSlotCountForLayout(layoutType) ? activeSlotIndex : 0]?.id) ?? (activeSlotIndex < getSlotCountForLayout(layoutType) ? activeSlotIndex : 0)}`;

  const activeChartHistoryIdRef = useRef(activeChartHistoryId);
  activeChartHistoryIdRef.current = activeChartHistoryId;

  const subscribeHistory = useCallback(
    (onStoreChange: () => void) => chartHistoryManager.subscribe(() => onStoreChange()),
    []
  );
  const historyUiCacheRef = useRef<{ chartId: string; state: ChartHistoryUiState } | null>(null);
  const getHistorySnapshot = useCallback((): ChartHistoryUiState => {
    const chartId = activeChartHistoryId;
    const next = readChartHistoryUiState(chartHistoryManager, chartId);
    const cached = historyUiCacheRef.current;
    if (
      cached &&
      cached.chartId === chartId &&
      areChartHistoryUiStatesEqual(cached.state, next)
    ) {
      return cached.state;
    }
    historyUiCacheRef.current = { chartId, state: next };
    return next;
  }, [activeChartHistoryId]);
  const historyUiState = useSyncExternalStore(
    subscribeHistory,
    getHistorySnapshot,
    getHistorySnapshot
  );

  const handleUndo = useCallback(() => {
    void executeActiveChartHistoryAction({
      history: chartHistoryManager,
      chartId: activeChartHistoryIdRef.current,
      action: 'undo',
    });
  }, []);

  const handleRedo = useCallback(() => {
    void executeActiveChartHistoryAction({
      history: chartHistoryManager,
      chartId: activeChartHistoryIdRef.current,
      action: 'redo',
    });
  }, []);

  const chartSettingsRef = useRef(chartSettings);
  useEffect(() => {
    chartSettingsRef.current = chartSettings;
  }, [chartSettings]);

  const getActiveChartHistoryTarget = useCallback(() => {
    if (isVelaNativeRef.current && nativeBridgeRef.current) {
      const cell = nativeBridgeRef.current.getActiveCell();
      const cellId = cell?.id || 'c1';
      return {
        isNative: true as const,
        chartId: `cell:${cellId}`,
        cellId,
        slotIndex: effectiveActiveSlotIndexRef.current,
        slotId: slotsRef.current[effectiveActiveSlotIndexRef.current]?.id ?? effectiveActiveSlotIndexRef.current,
      };
    }
    const idx = effectiveActiveSlotIndexRef.current;
    const slotId = slotsRef.current[idx]?.id ?? idx;
    return {
      isNative: false as const,
      chartId: `slot:${slotId}`,
      cellId: null,
      slotIndex: idx,
      slotId,
    };
  }, []);

  const applyTimezoneSnapshot = useCallback(
    (snap: TimezoneHistorySnapshot, isNativeTarget: boolean) => {
      handleUpdateChartSettings((prev) => ({
        ...prev,
        timezoneAdjustmentEnabled: snap.timezoneAdjustmentEnabled,
        userTimezoneLabel: snap.userTimezoneLabel,
      }));
      if (isNativeTarget) {
        nativeBridgeRef.current?.applyConfig(
          { timeScale: { timezone: snap.userTimezoneLabel } },
          true,
          {
            timezoneAdjustmentEnabled: snap.timezoneAdjustmentEnabled,
            userTimezoneLabel: snap.userTimezoneLabel,
          }
        );
      }
    },
    [handleUpdateChartSettings]
  );

  const setTimezone = useCallback(
    (nextZone: string) => {
      const target = getActiveChartHistoryTarget();
      const prevSettings = chartSettingsRef.current;
      const before: TimezoneHistorySnapshot = {
        timezoneAdjustmentEnabled: Boolean(prevSettings.timezoneAdjustmentEnabled),
        userTimezoneLabel: prevSettings.userTimezoneLabel,
      };
      const after: TimezoneHistorySnapshot = {
        timezoneAdjustmentEnabled: true,
        userTimezoneLabel: nextZone,
      };
      applyTimezoneSnapshot(after, target.isNative);
      recordTimezoneChangeCommand({
        history: chartHistoryManager,
        chartId: target.chartId,
        before,
        after,
        applyTimezone: (snap) => applyTimezoneSnapshot(snap, target.isNative),
      });
    },
    [applyTimezoneSnapshot, getActiveChartHistoryTarget]
  );

  const handleUpdateCustomPresets = useCallback(
    (nextOrUpdater: React.SetStateAction<Record<string, ChartSettingsState>>) => {
      userEditedPresetsRef.current = true;
      setCustomPresets((prev) => {
        const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        persistChartSettingsUpdate({ customPresets: next });
        return next;
      });
    },
    [persistChartSettingsUpdate]
  );

  const handleUpdateRecentColors = useCallback(
    (nextOrUpdater: React.SetStateAction<string[]>) => {
      userEditedColorsRef.current = true;
      setRecentColors((prev) => {
        const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        persistChartSettingsUpdate({ recentColors: next });
        return next;
      });
    },
    [persistChartSettingsUpdate]
  );

  const handleSaveResetViewOffsetRatio = useCallback(
    (ratio: number) => {
      userEditedResetRatioRef.current = true;
      userEditedSettingsRef.current = true;
      const ratioVal = ratio > 1 ? ratio / 100 : ratio;
      const clamped = Math.min(1.0, Math.max(0.01, ratioVal));
      setResetViewOffsetRatio(clamped);
      setChartSettings((prev) => ({
        ...prev,
        resetViewOffsetRatio: clamped,
      }));
      persistChartSettingsUpdate({
        settings: { resetViewOffsetRatio: clamped },
      });
    },
    [persistChartSettingsUpdate]
  );

  // Modals & Transient Notice / Toast Queue
  const [activeModal, setActiveModal] = useState<WorkspaceModalType>(null);
  const activeModalRef = useRef<WorkspaceModalType>(null);
  useEffect(() => {
    activeModalRef.current = activeModal;
  }, [activeModal]);
  const [symbolSearchMode, setSymbolSearchMode] = useState<SymbolSearchMode>('chart');
  const [symbolSearchInitialQuery, setSymbolSearchInitialQuery] = useState('');
  const [timeframeSearchInitialQuery, setTimeframeSearchInitialQuery] = useState('');
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const catalogSyncSeqRef = useRef(0);
  const catalogSyncedOnceRef = useRef(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [toasts, setToasts] = useState<WorkspaceToast[]>([]);
  const [chartRetryNonce, setChartRetryNonce] = useState(0);
  const [chartMountState, setChartMountState] = useState<{
    datasetKey: string | null;
    importId: string | null;
    status: 'idle' | 'initializing' | 'ready' | 'error';
    error: string | null;
  }>(() => {
    const snap = appLifecycleStore.getSnapshot();
    const active = snap.workspace.slots[snap.workspace.activeSlotIndex] ?? snap.workspace.slots[0];
    const key = active?.symbol && active?.timeframe ? makeDatasetKey(active.symbol, active.timeframe) : null;
    const ds = key ? snap.workspace.importedDatasets[key] : null;
    if (key && ds) {
      return {
        datasetKey: key,
        importId: ds.import_id,
        status: 'initializing',
        error: null,
      };
    }
    return {
      datasetKey: null,
      importId: null,
      status: 'idle',
      error: null,
    };
  });

  const pushToast = useCallback((toastInput: WorkspaceToastInput) => {
    setToasts((prev) => upsertWorkspaceToast(prev, toastInput));
  }, []);

  const dismissToast = useCallback((toastId: string) => {
    setToasts((prev) => dismissWorkspaceToast(prev, toastId));
  }, []);

  const showNotice = useCallback(
    (message: string) => {
      setWorkspaceNotice(null);
      pushToast({
        dedupeKey: 'workspace:notice',
        severity: 'info',
        title: 'Workspace Notice',
        message,
        autoDismissMs: 4000,
      });
    },
    [pushToast]
  );

  const dismissNotice = useCallback(() => {
    setWorkspaceNotice(null);
  }, []);

  const isMountedRef = useRef(true);
  const lastRenderedImportIdRef = useRef<string | null>(null);
  const autoRefreshStateRef = useRef(autoRefreshState);
  const chartMountStateRef = useRef(chartMountState);
  const chartHandlesRef = useRef<Map<number, VelaChartHandle>>(new Map());
  const crosshairUnsubsRef = useRef<Map<number, () => void>>(new Map());
  const drawingUnsubsRef = useRef<Map<number, Array<() => void>>>(new Map());
  const drawingLinksRef = useRef<Map<string, Map<number, string>>>(new Map());
  const drawingSyncBusyRef = useRef<boolean>(false);
  const syncRef = useRef(sync);
  const viewportUnsubsRef = useRef<Map<number, () => void>>(new Map());
  const clickUnsubsRef = useRef<Map<number, () => void>>(new Map());
  const isSyncingRangeRef = useRef<boolean>(false);
  const syncDateRangeRafIdRef = useRef<number | null>(null);
  const pendingDateRangeSourceSlotRef = useRef<number | null>(null);
  const timeSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeToolRef = useRef(activeTool);
  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);
  const isSelectingCutPointRef = useRef(isSelectingCutPoint);
  useEffect(() => {
    isSelectingCutPointRef.current = isSelectingCutPoint;
  }, [isSelectingCutPoint]);

  useEffect(() => {
    return () => {
      if (syncDateRangeRafIdRef.current !== null) {
        cancelAnimationFrame(syncDateRangeRafIdRef.current);
        syncDateRangeRafIdRef.current = null;
      }
      if (timeSyncTimerRef.current !== null) {
        clearTimeout(timeSyncTimerRef.current);
        timeSyncTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!sync.dateRange && syncDateRangeRafIdRef.current !== null) {
      cancelAnimationFrame(syncDateRangeRafIdRef.current);
      syncDateRangeRafIdRef.current = null;
    }
  }, [sync.dateRange]);

  useEffect(() => {
    if (!sync.time && timeSyncTimerRef.current !== null) {
      clearTimeout(timeSyncTimerRef.current);
      timeSyncTimerRef.current = null;
      isSyncingRangeRef.current = false;
    }
  }, [sync.time]);

  useEffect(() => {
    if (!sync.dateRange) return;
    const snap = appLifecycleStore.getSnapshot();
    const visibleCount = getSlotCountForLayout(snap.workspace.layoutType);
    if (visibleCount <= 1 || isSyncingRangeRef.current) return;
    const ops = snap.operations;
    if (ops.activeChartOpId || ops.autoRefreshState.active) return;

    const leaderIdx =
      effectiveActiveSlotIndexRef.current < visibleCount ? effectiveActiveSlotIndexRef.current : 0;
    const leaderHandle = chartHandlesRef.current.get(leaderIdx) ?? chartHandlesRef.current.get(0);
    const leaderChart = leaderHandle?.getChart();
    const leaderRenderer = getNativeRenderer(leaderChart);
    const currentRange = getVisibleTimeRange(leaderRenderer?.coords);
    if (!currentRange) return;

    isSyncingRangeRef.current = true;
    try {
      for (const [otherIdx, otherHandle] of chartHandlesRef.current.entries()) {
        if (otherIdx === leaderIdx || otherIdx >= visibleCount) continue;
        const otherChart = otherHandle.getChart();
        const otherRenderer = getNativeRenderer(otherChart);
        applyDateRangeToRenderer(otherRenderer, currentRange);
      }
    } finally {
      isSyncingRangeRef.current = false;
    }
  }, [sync.dateRange]);
  useEffect(() => {
    syncRef.current = sync;
    if (!sync.crosshair) {
      for (const h of chartHandlesRef.current.values()) {
        try {
          const c = h.getChart();
          (c?.renderer as unknown as { setExternalCrosshair?: (t: null, p: null) => void })?.setExternalCrosshair?.(null, null);
        } catch {
          // ignore
        }
      }
    }
    if (!sync.drawings) {
      for (const h of chartHandlesRef.current.values()) {
        try {
          const c = h.getChart();
          (c?.drawings as unknown as { setExternalGhost?: (d: null) => void })?.setExternalGhost?.(null);
        } catch {
          // ignore
        }
      }
    }
  }, [sync]);
  const stayInDrawingModeRef = useRef(stayInDrawingMode);
  const effectiveActiveSlotIndexRef = useRef(0);
  const watchlistHydratedRef = useRef(false);
  const watchlistSymbolsRef = useRef(watchlistSymbols);

  useEffect(() => {
    autoRefreshStateRef.current = autoRefreshState;
  }, [autoRefreshState]);

  useEffect(() => {
    chartMountStateRef.current = chartMountState;
  }, [chartMountState]);

  useEffect(() => {
    stayInDrawingModeRef.current = stayInDrawingMode;
  }, [stayInDrawingMode]);

  useEffect(() => {
    watchlistSymbolsRef.current = watchlistSymbols;
  }, [watchlistSymbols]);

  const commitWatchlist = useCallback(
    (updater: (prev: WatchlistItem[]) => WatchlistItem[]) => {
      const next = normalizeWatchlistItems(updater(watchlistSymbolsRef.current));
      watchlistSymbolsRef.current = next;
      setWatchlistSymbols(next);
      void watchlistService.saveWatchlist(next);
    },
    []
  );

  // In-memory live quote update without triggering IndexedDB persistence
  const applyWatchlistLiveQuotes = useCallback(
    (updater: (prev: WatchlistItem[]) => WatchlistItem[]) => {
      setWatchlistSymbols((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        watchlistSymbolsRef.current = next;
        return next;
      });
    },
    []
  );

  // Hydrate persisted Watchlist entries from IndexedDB and merge active/restored symbols.
  useEffect(() => {
    let cancelled = false;
    void watchlistService.loadWatchlist().then((stored) => {
      if (cancelled || !isMountedRef.current) return;
      watchlistHydratedRef.current = true;
      setWatchlistSymbols((prev) => {
        const merged = normalizeWatchlistItems([...stored]);
        const updated = prev.reduce((acc, item) => {
          const existingIdx = acc.findIndex((x) => x.symbol === item.symbol);
          if (existingIdx === -1) return [...acc, item];
          const copy = [...acc];
          copy[existingIdx] = {
            ...copy[existingIdx],
            description: item.description || copy[existingIdx].description,
            bid: item.bid !== '—' ? item.bid : copy[existingIdx].bid,
            ask: item.ask !== '—' ? item.ask : copy[existingIdx].ask,
            spread: item.spread || copy[existingIdx].spread,
          };
          return copy;
        }, merged);
        watchlistSymbolsRef.current = updated;
        if (updated.length > 0 && JSON.stringify(updated) !== JSON.stringify(stored)) {
          void watchlistService.saveWatchlist(updated);
        }
        return updated;
      });

      // Auto-fallback: If slot 0 symbol is null and restoration is not in-flight,
      // auto-mount any restored slot symbol, restored handoff, imported dataset, or watchlist symbol
      // so the chart workspace never stalls on an empty import prompt.
      const currentSnap = appLifecycleStore.getSnapshot();
      if (!currentSnap.workspace.slots[0]?.symbol && currentSnap.application.restorationStatus !== 'restoring') {
        const fallbackSymbol =
          currentSnap.workspace.slots.find((s) => s.symbol)?.symbol ||
          currentSnap.application.restorationResult?.handoff?.symbol ||
          Object.values(currentSnap.workspace.importedDatasets)[0]?.symbol ||
          stored[0]?.symbol;
        if (fallbackSymbol) {
          void chartOperationCoordinator.activateChart({
            symbol: fallbackSymbol,
            timeframe: currentSnap.workspace.slots[0]?.timeframe || '15m',
            slotIndex: 0,
            chartStyle: currentSnap.workspace.slots[0]?.chartStyle || 'candles',
            addToWatchlist: false,
            allowSymbolChange: true,
          });
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reactive Auto-fallback: Whenever restoration is settled and slot 0 has no symbol,
  // auto-mount any restored slot symbol, restored handoff, imported dataset, watchlist symbol, or catalog symbol
  // so the chart workspace never stalls on an empty import prompt when market data exists.
  const fallbackAttemptedRef = useRef<string | null>(null);

  useEffect(() => {
    if (restorationStatus === 'restoring') {
      return;
    }
    if (slots[0]?.symbol) {
      fallbackAttemptedRef.current = null;
      return;
    }

    const currentSnap = appLifecycleStore.getSnapshot();
    const fallbackSymbol =
      slots.find((s) => s.symbol)?.symbol ||
      currentSnap.application.restorationResult?.handoff?.symbol ||
      Object.values(importedDatasets)[0]?.symbol ||
      watchlistSymbols[0]?.symbol ||
      watchlistSymbolsRef.current[0]?.symbol ||
      symbolCatalog.symbols[0]?.name;

    if (fallbackSymbol && fallbackAttemptedRef.current !== fallbackSymbol) {
      fallbackAttemptedRef.current = fallbackSymbol;
      void chartOperationCoordinator.activateChart({
        symbol: fallbackSymbol,
        timeframe: slots[0]?.timeframe || '15m',
        slotIndex: 0,
        chartStyle: slots[0]?.chartStyle || 'candles',
        addToWatchlist: false,
        allowSymbolChange: true,
      });
    }
  }, [restorationStatus, slots, watchlistSymbols, symbolCatalog.symbols, importedDatasets]);

  useEffect(() => {
    isMountedRef.current = true;
    chartOperationCoordinator.configure({
      onToast: pushToast,
      onWatchlistCommitted: commitWatchlist,
      mergeWatchlist: mergeWatchlistWithHandoff,
      getChartMountState: () => chartMountStateRef.current,
      log: typeof window !== 'undefined' ? window.electronAPI?.logger : undefined,
      onDatasetApplied: (handoff, mode) => {
        if (!isMountedRef.current) return;
        if (mode !== 'refresh') {
          setChartMountState({
            datasetKey: makeDatasetKey(handoff.symbol, handoff.timeframe),
            importId: handoff.import_id,
            status: 'initializing',
            error: null,
          });
        }
      },
    });
    return () => {
      isMountedRef.current = false;
      chartOperationCoordinator.resetEntryAutoRefresh();
    };
  }, [commitWatchlist, pushToast]);

  // Derived active slot
  const visibleSlotCount = getSlotCountForLayout(layoutType);
  const effectiveActiveSlotIndex = activeSlotIndex < visibleSlotCount ? activeSlotIndex : 0;
  const activeSlot = slots[effectiveActiveSlotIndex] ?? slots[0];
  const slotsRef = useRef(slots);
  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  useEffect(() => {
    effectiveActiveSlotIndexRef.current = effectiveActiveSlotIndex;
    if (isVelaNativeMode) {
      return;
    }
    const activeHandle = chartHandlesRef.current.get(effectiveActiveSlotIndex) ?? null;
    const resolvedChart = activeHandle?.getChart() ?? null;
    setActiveChartInstance(resolvedChart);
  }, [effectiveActiveSlotIndex, isVelaNativeMode]);

  const activeSlotDatasetKey = activeSlot?.symbol
    ? makeDatasetKey(activeSlot.symbol, activeSlot.timeframe)
    : null;
  const activeHandoff = activeSlotDatasetKey
    ? importedDatasets[activeSlotDatasetKey] ?? null
    : null;
  const hasActiveDataset = Boolean(
    activeSlot?.symbol && activeHandoff && validateChartDatasetHandoff(activeHandoff)
  );

  const calibrationStartedRef = useRef(false);

  // Background multi-sample calibration on startup once chart is ready
  useEffect(() => {
    if (calibrationStartedRef.current) return;
    if (chartMountState.status !== 'ready' || !hasActiveDataset || !activeHandoff) return;

    // If timezone is already calibrated and saved in database, skip background calibration
    if (chartSettings.brokerTimezoneCalibrated && chartSettings.calibratedBrokerTimezone) {
      return;
    }

    calibrationStartedRef.current = true;
    console.log('[TimezoneCalibration] Starting 3-sample background calibration (0s, 5s, 10s)...');

    const probeFn = () => {
      const snap = appLifecycleStore.getSnapshot();
      const currentDatasets = snap.workspace.importedDatasets;
      const key = activeSlotDatasetKey;
      const currentHandoff = key ? currentDatasets[key] : null;
      const cList = currentHandoff?.candles;
      if (cList && cList.length > 0) {
        const last = cList[cList.length - 1];
        return typeof (last as any).open_time_ms === 'number'
          ? (last as any).open_time_ms
          : (last as any)[0];
      }
      return currentHandoff?.range_end_ms ?? null;
    };

    void runBrokerTimezoneCalibration({
      getLatestProbe: probeFn,
      sampleIntervalMs: 5000,
      sampleCount: 3,
      fallbackTimezone: chartSettings.brokerTimezoneLabel || 'Europe/Athens',
    }).then((res) => {
      console.log(`[TimezoneCalibration] Background sequence result: ${res.status} (${res.timezone})`);
      setChartSettings((prev) => {
        const next: ChartSettingsState = {
          ...prev,
          brokerCalibrationStatus: res.status,
          lastCalibrationTimestamp: Date.now(),
          ...(res.status === 'calibrated'
            ? {
                brokerTimezoneCalibrated: true,
                calibratedBrokerTimezone: res.timezone,
                autoDetectedBrokerTimezone: res.timezone,
                timezoneAdjustmentEnabled: false,
              }
            : {
                autoDetectedBrokerTimezone: res.timezone,
                timezoneAdjustmentEnabled: prev.brokerTimezoneCalibrated ? false : true,
              }),
        };
        persistChartSettingsUpdate({ settings: next });
        return next;
      });
    });
  }, [
    chartMountState.status,
    hasActiveDataset,
    activeHandoff,
    chartSettings.brokerTimezoneCalibrated,
    chartSettings.calibratedBrokerTimezone,
    chartSettings.brokerTimezoneLabel,
    activeSlotDatasetKey,
    persistChartSettingsUpdate,
  ]);

  const handleTriggerTimezoneCalibration = useCallback(async () => {
    setChartSettings((prev) => ({
      ...prev,
      brokerCalibrationStatus: 'calibrating',
    }));

    const probeFn = () => {
      const snap = appLifecycleStore.getSnapshot();
      const currentDatasets = snap.workspace.importedDatasets;
      const key = activeSlotDatasetKey;
      const currentHandoff = key ? currentDatasets[key] : null;
      const cList = currentHandoff?.candles;
      if (cList && cList.length > 0) {
        const last = cList[cList.length - 1];
        return typeof (last as any).open_time_ms === 'number'
          ? (last as any).open_time_ms
          : (last as any)[0];
      }
      return currentHandoff?.range_end_ms ?? null;
    };

    const res = await runBrokerTimezoneCalibration({
      getLatestProbe: probeFn,
      sampleIntervalMs: 3000,
      sampleCount: 3,
      fallbackTimezone: chartSettings.brokerTimezoneLabel || 'Europe/Athens',
    });

    setChartSettings((prev) => {
      const next: ChartSettingsState = {
        ...prev,
        brokerCalibrationStatus: res.status,
        lastCalibrationTimestamp: Date.now(),
        ...(res.status === 'calibrated'
          ? {
              brokerTimezoneCalibrated: true,
              calibratedBrokerTimezone: res.timezone,
              autoDetectedBrokerTimezone: res.timezone,
              timezoneAdjustmentEnabled: false,
            }
          : {
              autoDetectedBrokerTimezone: res.timezone,
              timezoneAdjustmentEnabled: prev.brokerTimezoneCalibrated ? false : true,
            }),
      };
      persistChartSettingsUpdate({ settings: next });
      return next;
    });

    return res;
  }, [activeSlotDatasetKey, chartSettings.brokerTimezoneLabel, persistChartSettingsUpdate]);

  // Handlers
  const handleSelectLayout = useCallback((nextLayout: LayoutType) => {
    setLayoutType(nextLayout);
    if (!isVelaNativeMode) {
      savePersistedCustomLayout(nextLayout);
    }
    const maxSlots = getSlotCountForLayout(nextLayout);
    setActiveSlotIndex((prev) => (prev >= maxSlots ? 0 : prev));

    setSlots((prev) => {
      const activeSym = prev[effectiveActiveSlotIndex]?.symbol || prev[0]?.symbol || null;
      const activeTf = prev[effectiveActiveSlotIndex]?.timeframe || prev[0]?.timeframe || '15m';
      const activeStyle = prev[effectiveActiveSlotIndex]?.chartStyle || prev[0]?.chartStyle || 'candles';

      console.info(
        `[useWorkspaceState] handleSelectLayout: switching to ${nextLayout} (${maxSlots} slots). Inheriting active market: ${activeSym} (${activeTf})`
      );

      const extended = [...prev];
      while (extended.length < maxSlots) {
        extended.push({
          id: extended.length,
          symbol: activeSym,
          timeframe: activeTf,
          chartStyle: activeStyle,
        });
      }

      return extended.map((slot, idx) => {
        if (idx < maxSlots && !slot.symbol && activeSym) {
          return {
            ...slot,
            symbol: activeSym,
            timeframe: activeTf,
            chartStyle: slot.chartStyle || activeStyle,
          };
        }
        return slot;
      });
    });
  }, [effectiveActiveSlotIndex, isVelaNativeMode, setActiveSlotIndex, setLayoutType, setSlots]);

  const [isLayoutUnlocked, setIsLayoutUnlocked] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem('fx_v2_unlock_layout') === 'true';
      }
    } catch {
      /* ignore localStorage access failure */
    }
    return false;
  });

  const handleToggleUnlockLayout = useCallback(() => {
    setIsLayoutUnlocked((prev) => {
      const next = !prev;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem('fx_v2_unlock_layout', String(next));
        }
      } catch {
        /* ignore localStorage access failure */
      }
      return next;
    });
  }, []);

  const handleUpdateLayoutSizes = useCallback((key: string, sizes: number[]) => {
    setLayoutSizes((prev) => ({ ...prev, [key]: sizes }));
  }, [setLayoutSizes]);

  const importedDatasetsRef = useRef(importedDatasets);
  useEffect(() => {
    importedDatasetsRef.current = importedDatasets;
  }, [importedDatasets]);

  const applyChartStyleTarget = useCallback(
    (
      style: ChartStyle,
      target: { isNative: boolean; cellId: string | null; slotId: number; syncAll: boolean }
    ) => {
      const visibleCount = getSlotCountForLayout(appLifecycleStore.getSnapshot().workspace.layoutType);
      const mappedChartType = chartStyleToChartType(style);

      if (target.isNative && target.cellId) {
        const bridge = nativeBridgeRef.current;
        const activeNow = bridge?.getActiveCell()?.id ?? target.cellId;
        bridge?.setCellChartStyle(target.cellId, style, target.syncAll);
        if (target.syncAll || activeNow === target.cellId) {
          setSlots((prev) =>
            prev.map((slot, idx) =>
              idx === effectiveActiveSlotIndexRef.current || (target.syncAll && idx < visibleCount)
                ? { ...slot, chartStyle: style }
                : slot
            )
          );
          userEditedSettingsRef.current = true;
          setChartSettings((prev) => {
            if (prev.chartType === mappedChartType) return prev;
            const next = { ...prev, chartType: mappedChartType };
            persistChartSettingsUpdate({ settings: next });
            return next;
          });
        }
        return;
      }

      setSlots((prev) =>
        prev.map((slot, idx) => {
          const isTarget = slot.id === target.slotId;
          const isSynced = target.syncAll && idx < visibleCount;
          return isTarget || isSynced ? { ...slot, chartStyle: style } : slot;
        })
      );
      const currentActiveSlotId =
        slotsRef.current[effectiveActiveSlotIndexRef.current]?.id ?? effectiveActiveSlotIndexRef.current;
      if (target.syncAll || target.slotId === currentActiveSlotId) {
        userEditedSettingsRef.current = true;
        setChartSettings((prev) => {
          if (prev.chartType === mappedChartType) return prev;
          const next = { ...prev, chartType: mappedChartType };
          persistChartSettingsUpdate({ settings: next });
          return next;
        });
      }
    },
    [persistChartSettingsUpdate, setSlots]
  );

  const handleSelectChartStyle = useCallback(
    (style: ChartStyle) => {
      const target = getActiveChartHistoryTarget();
      const activeSlotObj = slotsRef.current[target.slotIndex];
      const beforeStyle: ChartStyle =
        target.isNative && target.cellId
          ? normalizeRawPriceStyle(nativeBridgeRef.current?.getCell(target.cellId)?.priceStyle ?? activeSlotObj?.chartStyle)
          : (activeSlotObj?.chartStyle ?? 'candles');
      const syncStyle = Boolean(syncRef.current.style);

      applyChartStyleTarget(style, {
        isNative: target.isNative,
        cellId: target.cellId,
        slotId: target.slotId,
        syncAll: syncStyle,
      });

      if (activeModalRef.current !== 'settings') {
        recordChartStyleChangeCommand({
          history: chartHistoryManager,
          chartId: target.chartId,
          beforeStyle,
          afterStyle: style,
          applyStyle: (restoredStyle) =>
            applyChartStyleTarget(restoredStyle, {
              isNative: target.isNative,
              cellId: target.cellId,
              slotId: target.slotId,
              syncAll: Boolean(syncRef.current.style),
            }),
        });
      }
    },
    [applyChartStyleTarget, getActiveChartHistoryTarget]
  );

  const handleToggleSync = useCallback((key: keyof SyncOptions) => {
    setSync((prev) => ({ ...prev, [key]: !prev[key] }));
  }, [setSync]);

  const handleSelectCursor = useCallback((cursor: CursorToolId) => {
    setSelectedCursor(cursor);
    setMeasureActive(false);
    if (cursor === 'eraser') {
      setActiveTool('eraser');
    } else {
      setActiveTool(null);
    }
  }, []);

  const resolveLiveActiveChart = useCallback((): VelaChartInstanceLike | null => {
    if (activeChartInstance) return activeChartInstance;
    const bySlot = chartHandlesRef.current.get(effectiveActiveSlotIndexRef.current)?.getChart();
    if (bySlot) return bySlot;
    const firstHandle = chartHandlesRef.current.values().next().value as VelaChartHandle | undefined;
    return firstHandle?.getChart() ?? null;
  }, [activeChartInstance]);

  const handleSelectTool = useCallback((group: string, toolId: string) => {
    const liveChart = resolveLiveActiveChart();
    setMeasureActive(false);
    setSelectedCursor('cross');
    setActiveTool(toolId);
    setLastSelectedByGroup((prev) => ({ ...prev, [group]: toolId }));
    const drawingsApi = liveChart?.drawings;
    if (drawingsApi && typeof drawingsApi.setTool === 'function') {
      try {
        drawingsApi.setMode(null);
        drawingsApi.setTool(toolId as DrawingTypeKey);
      } catch (err) {
      }
    } else {
    }
  }, [resolveLiveActiveChart]);

  const handleToggleFavorite = useCallback((toolId: string) => {
    setFavoriteTools((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId]
    );
  }, []);

  const handleToggleRightTab = useCallback((tab: RightSidebarTab) => {
    setActiveRightTab((prev) => {
      const next = prev === tab ? null : tab;
      if (next === 'objectTree') {
        setObjectTreeSubTab('objects');
      }
      return next;
    });
  }, []);

  const openSymbolSearch = useCallback((mode: SymbolSearchMode, initialQuery = '') => {
    setSymbolSearchMode(mode);
    setSymbolSearchInitialQuery(initialQuery);
    setActiveModal('symbolSearch');
  }, []);

  const openTimeframeSearch = useCallback((initialQuery = '') => {
    setTimeframeSearchInitialQuery(initialQuery);
    setActiveModal('timeframeSearch');
  }, []);

  const invalidateSymbolCatalog = useCallback(() => {
    catalogSyncedOnceRef.current = false;
    catalogSyncSeqRef.current += 1;
    setSymbolCatalog({ connected: false, symbols: [] });
    setCatalogError(null);
  }, [setSymbolCatalog]);

  const ensureSymbolCatalogLoaded = useCallback(
    async (forceRefresh = false) => {
      if (!forceRefresh && catalogSyncedOnceRef.current) {
        return;
      }
      if (typeof window === 'undefined' || typeof window.mt5DataAPI?.syncSymbolCatalog !== 'function') {
        return;
      }
      const seq = (catalogSyncSeqRef.current += 1);
      catalogSyncedOnceRef.current = true;
      setIsLoadingCatalog(true);
      setCatalogError(null);
      try {
        const res = await window.mt5DataAPI.syncSymbolCatalog({ forceRefresh });
        if (!isMountedRef.current || catalogSyncSeqRef.current !== seq) return;
        if (res.ok && Array.isArray(res.symbols)) {
          const mapped: Mt5SymbolMetadata[] = res.symbols.map((s) => ({
            name: s.name,
            description: s.description || '',
            category: s.category || 'Other',
            subCategory: s.subCategory || undefined,
            digits: s.digits ?? 0,
            spread: s.spread ?? 0,
            currencyBase: s.currencyBase || '',
            currencyProfit: s.currencyProfit || '',
          }));
          setSymbolCatalog({ connected: true, symbols: mapped });
          setCatalogError(null);
        } else {
          catalogSyncedOnceRef.current = false;
          setCatalogError(
            res.error_message || 'Unable to load MT5 symbol catalog. Connect MT5 and retry.'
          );
        }
      } catch (err) {
        if (!isMountedRef.current || catalogSyncSeqRef.current !== seq) return;
        catalogSyncedOnceRef.current = false;
        setCatalogError(err instanceof Error ? err.message : 'Unable to sync MT5 symbol catalog.');
      } finally {
        if (isMountedRef.current && catalogSyncSeqRef.current === seq) {
          setIsLoadingCatalog(false);
        }
      }
    },
    [setSymbolCatalog]
  );

  const searchSymbolCatalogInSqlite = useCallback(
    async (query: string, category: string): Promise<Mt5SymbolMetadata[] | null> => {
      if (typeof window === 'undefined' || typeof window.mt5DataAPI?.searchSymbolCatalog !== 'function') {
        return null;
      }
      try {
        const res = await window.mt5DataAPI.searchSymbolCatalog({ query, category });
        if (!res.ok || !Array.isArray(res.symbols)) {
          return null;
        }
        return res.symbols.map((s) => ({
          name: s.name,
          description: s.description || '',
          category: s.category || 'Other',
          subCategory: s.subCategory || undefined,
          digits: s.digits ?? 0,
          spread: s.spread ?? 0,
          currencyBase: s.currencyBase || '',
          currencyProfit: s.currencyProfit || '',
        }));
      } catch {
        return null;
      }
    },
    []
  );

  const handleConfirmDeleteWatchlist = useCallback(() => {
    if (!pendingDeleteSymbol) return;
    const target = pendingDeleteSymbol;
    setPendingDeleteSymbol(null);
    commitWatchlist((prev) => prev.filter((s) => s.symbol !== target));

    const nextDatasets: Record<string, Mt5ChartDatasetHandoff> = {};
    for (const [k, ds] of Object.entries(importedDatasetsRef.current)) {
      if (ds.symbol !== target) {
        nextDatasets[k] = ds;
      }
    }
    importedDatasetsRef.current = nextDatasets;
    setImportedDatasets(nextDatasets);

    const deletedActiveSlot = slotsRef.current.some((slot) => slot.symbol === target);
    if (deletedActiveSlot) {
      chartOperationCoordinator.clearAutoRefreshOverlay();
      const clearedSlots = slotsRef.current.map((slot) =>
        slot.symbol === target ? { ...slot, symbol: null } : slot
      );
      slotsRef.current = clearedSlots;
      setSlots(clearedSlots);
      if (activeSlot?.symbol === target) {
        setChartMountState({
          datasetKey: null,
          importId: null,
          status: 'idle',
          error: null,
        });
      }
    }

    if (typeof window !== 'undefined' && typeof window.mt5DataAPI?.deleteWatchlistSymbol === 'function') {
      void window.mt5DataAPI
        .deleteWatchlistSymbol({ symbolName: target })
        .then((res) => {
          if (!res.ok) {
            pushToast({
              dedupeKey: `watchlist:delete-error:${target}`,
              severity: 'warning',
              title: 'Watchlist Cleanup Notice',
              message: res.error_message || `Removed ${target} from watchlist, but local history cleanup reported an issue.`,
              errorCode: res.error_code,
              autoDismissMs: 5000,
            });
          }
        })
        .catch(() => {});
    }
  }, [activeSlot?.symbol, commitWatchlist, pendingDeleteSymbol, pushToast, setImportedDatasets, setSlots]);

  const handleAddWatchlistSymbol = useCallback(
    (symMeta: Mt5SymbolMetadata) => {
      const symName = symMeta.name.trim();
      if (!symName) return;

      commitWatchlist((prev) => {
        if (prev.some((item) => item.symbol === symName)) {
          return prev;
        }
        return [
          ...prev,
          {
            symbol: symName,
            description: symMeta.description || '',
            bid: '—',
            ask: '—',
            spread: symMeta.spread ?? 0,
          },
        ];
      });
    },
    [commitWatchlist]
  );

  const handleChartHandleChange = useCallback(
    (slotIndex: number, handle: VelaChartHandle | null) => {
      // 1. Clean up previous subscriptions for this slot
      crosshairUnsubsRef.current.get(slotIndex)?.();
      crosshairUnsubsRef.current.delete(slotIndex);

      viewportUnsubsRef.current.get(slotIndex)?.();
      viewportUnsubsRef.current.delete(slotIndex);

      clickUnsubsRef.current.get(slotIndex)?.();
      clickUnsubsRef.current.delete(slotIndex);

      const dUnsubs = drawingUnsubsRef.current.get(slotIndex);
      if (dUnsubs) {
        dUnsubs.forEach((unsub) => {
          try {
            unsub();
          } catch {
            // ignore
          }
        });
        drawingUnsubsRef.current.delete(slotIndex);
      }

      indicatorHistoryUnsubsRef.current.get(slotIndex)?.();
      indicatorHistoryUnsubsRef.current.delete(slotIndex);

      if (handle) {
        chartHandlesRef.current.set(slotIndex, handle);
        const chart = handle.getChart();
        const renderer = chart?.renderer as unknown as {
          onCrosshairMove?: (cb: (e: { time: number | null; price?: number | null; paneKind?: string }) => void) => () => void;
          setExternalCrosshair?: (t: number | null, p?: number | null) => void;
        } | undefined;

        // 2. Crosshair Synchronization
        if (typeof renderer?.onCrosshairMove === 'function') {
          const unsub = renderer.onCrosshairMove((e) => {
            if (!syncRef.current.crosshair) return;
            const originSlot = slotsRef.current[slotIndex];
            const time = e?.time ?? null;
            const price = e?.price ?? null;

            for (const [otherIdx, otherHandle] of chartHandlesRef.current.entries()) {
              if (otherIdx !== slotIndex) {
                try {
                  const otherChart = otherHandle.getChart();
                  const otherRenderer = otherChart?.renderer as unknown as {
                    setExternalCrosshair?: (t: number | null, p?: number | null) => void;
                  } | undefined;
                  const otherSlot = slotsRef.current[otherIdx];
                  const isSameSymbol = Boolean(
                    originSlot?.symbol && otherSlot?.symbol && originSlot.symbol === otherSlot.symbol
                  );
                  otherRenderer?.setExternalCrosshair?.(time, isSameSymbol ? price : null);
                } catch {
                  // ignore
                }
              }
            }
          });
          crosshairUnsubsRef.current.set(slotIndex, unsub);
        }

        // 3. Date Range Synchronization
        if (typeof chart?.on === 'function') {
          const unsubViewport = chart.on('viewport:changed', (range: { from: number; to: number }) => {
            const currentLayoutType = appLifecycleStore.getSnapshot().workspace.layoutType;
            if (getSlotCountForLayout(currentLayoutType) <= 1) return;
            if (!syncRef.current.dateRange || isSyncingRangeRef.current) return;

            const ops = appLifecycleStore.getSnapshot().operations;
            if (ops.activeChartOpId || ops.autoRefreshState.active) return;

            pendingDateRangeSourceSlotRef.current = slotIndex;

            if (syncDateRangeRafIdRef.current !== null) return;
            syncDateRangeRafIdRef.current = requestAnimationFrame(() => {
              syncDateRangeRafIdRef.current = null;

              const snap = appLifecycleStore.getSnapshot();
              const visibleCount = getSlotCountForLayout(snap.workspace.layoutType);
              if (visibleCount <= 1) return;
              if (!syncRef.current.dateRange || isSyncingRangeRef.current) return;
              if (snap.operations.activeChartOpId || snap.operations.autoRefreshState.active) return;

              const sourceSlot = pendingDateRangeSourceSlotRef.current ?? slotIndex;
              const sourceHandle = chartHandlesRef.current.get(sourceSlot);
              const sourceRenderer = getNativeRenderer(sourceHandle?.getChart());
              if (!sourceRenderer?.coords || sourceRenderer.coords.barCount < 2) return;

              const currentRange = getVisibleTimeRange(sourceRenderer.coords) ?? range;

              if (
                !currentRange ||
                !Number.isFinite(currentRange.from) ||
                !Number.isFinite(currentRange.to) ||
                currentRange.to <= currentRange.from
              ) {
                return;
              }

              isSyncingRangeRef.current = true;
              try {
                for (const [otherIdx, otherHandle] of chartHandlesRef.current.entries()) {
                  if (otherIdx === sourceSlot || otherIdx >= visibleCount) continue;
                  const otherChart = otherHandle.getChart();
                  const otherRenderer = getNativeRenderer(otherChart);
                  applyDateRangeToRenderer(otherRenderer, currentRange);
                }
              } finally {
                isSyncingRangeRef.current = false;
              }
            });
          });
          viewportUnsubsRef.current.set(slotIndex, unsubViewport);
        }

        // Align newly mounted follower chart if Date Range Sync is already active
        const nativeRenderer = getNativeRenderer(chart);
        if (syncRef.current.dateRange && nativeRenderer?.coords) {
          const currentLayoutType = appLifecycleStore.getSnapshot().workspace.layoutType;
          const visibleCount = getSlotCountForLayout(currentLayoutType);
          if (visibleCount > 1 && slotIndex !== effectiveActiveSlotIndexRef.current) {
            const leaderIdx =
              effectiveActiveSlotIndexRef.current < visibleCount ? effectiveActiveSlotIndexRef.current : 0;
            const leaderHandle = chartHandlesRef.current.get(leaderIdx) ?? chartHandlesRef.current.get(0);
            const leaderRenderer = getNativeRenderer(leaderHandle?.getChart());
            if (leaderRenderer?.coords && leaderRenderer.coords.barCount >= 2) {
              const currentRange = getVisibleTimeRange(leaderRenderer.coords);
              if (currentRange) {
                applyDateRangeToRenderer(nativeRenderer, currentRange);
              }
            }
          }
        }

        // 4. Time Synchronization
        if (typeof chart?.renderer?.onClick === 'function') {
          const unsubClick = chart.renderer.onClick((e) => {
            const currentLayoutType = appLifecycleStore.getSnapshot().workspace.layoutType;
            if (getSlotCountForLayout(currentLayoutType) <= 1) return;
            if (!syncRef.current.time) return;
            if (activeToolRef.current !== null || isSelectingCutPointRef.current) return;

            const targetTime = e?.time;
            if (typeof targetTime !== 'number' || !Number.isFinite(targetTime)) return;

            const sourceRenderer = getNativeRenderer(handle.getChart());
            if (!sourceRenderer?.coords || sourceRenderer.coords.barCount < 2) return;

            const sourceCoords = sourceRenderer.coords;
            const sourceLogical = sourceCoords.timeToLogical(targetTime);
            const sourceX = sourceCoords.logicalToX(sourceLogical);
            const sourceRatio =
              sourceCoords.width > 0 && sourceX >= 0 && sourceX <= sourceCoords.width
                ? sourceX / sourceCoords.width
                : 0.5;

            const visibleCount = getSlotCountForLayout(currentLayoutType);

            if (timeSyncTimerRef.current !== null) {
              clearTimeout(timeSyncTimerRef.current);
              timeSyncTimerRef.current = null;
            }
            isSyncingRangeRef.current = true;

            for (const [peerIdx, peerHandle] of chartHandlesRef.current.entries()) {
              if (peerIdx === slotIndex || peerIdx >= visibleCount) continue;
              const peerChart = peerHandle.getChart();
              const peerRenderer = getNativeRenderer(peerChart);
              if (
                !peerRenderer?.coords ||
                peerRenderer.coords.barCount < 2 ||
                peerRenderer.coords.width <= 0
              ) {
                continue;
              }
              const peerCoords = peerRenderer.coords;
              const peerLogical = peerCoords.timeToLogical(targetTime);
              const pxPerBar = peerCoords.pxPerBar() > 0 ? peerCoords.pxPerBar() : 10;
              const currentVp = peerCoords.getViewport();

              const targetX = sourceRatio * peerCoords.width;
              const rawTargetRO =
                peerLogical - (peerCoords.barCount - 1) + (peerCoords.width - targetX) / pxPerBar;
              const targetRO =
                typeof peerRenderer.clampViewport === 'function'
                  ? peerRenderer.clampViewport(currentVp.barSpacing, rawTargetRO).rightOffset
                  : rawTargetRO;

              if (peerRenderer.animScroll && typeof peerRenderer.animScroll.set === 'function') {
                peerRenderer.animScroll.set(220);
              }

              if (typeof peerRenderer.glideRightOffset === 'function') {
                peerRenderer.glideRightOffset(targetRO);
              } else if (typeof peerRenderer.applyViewport === 'function') {
                peerRenderer.applyViewport({
                  barSpacing: currentVp.barSpacing,
                  rightOffset: targetRO,
                });
              }
              peerRenderer.axisScaleButtons?.reposition?.();
              peerRenderer.scheduler?.invalidate?.(4);
            }

            timeSyncTimerRef.current = setTimeout(() => {
              isSyncingRangeRef.current = false;
              timeSyncTimerRef.current = null;
            }, 450);
          });
          clickUnsubsRef.current.set(slotIndex, unsubClick);
        }

        // 5. Drawings Synchronization & Undo/Redo History Bridge
        if (chart && typeof chart.on === 'function') {
          const slotDrawingUnsubs: Array<() => void> = [];
          const stableChartId = `slot:${slotsRef.current[slotIndex]?.id ?? slotIndex}`;
          const historySession = chart.drawings
            ? new DrawingHistorySession({
                chartId: stableChartId,
                drawings: chart.drawings as unknown as import('./drawingHistoryBridge.ts').VelaDrawingsLike,
                history: chartHistoryManager,
                shouldIgnoreEvent: () => drawingSyncBusyRef.current,
              })
            : null;
          if (historySession) {
            drawingHistorySessionsRef.current.set(slotIndex, historySession);
          }

          const indHistory = attachIndicatorHistory(
            chart as unknown as IndicatorHistoryChartLike,
            stableChartId,
            chartHistoryManager
          );
          indicatorHistoryUnsubsRef.current.set(slotIndex, indHistory.unsubscribe);

          // drawing:created
          const onCreated = (event: { id: string }) => {
            historySession?.handleCreated(event.id);
            if (drawingSyncBusyRef.current) return;
            if (!syncRef.current.drawings) return;
            const doc = chart.drawings?.all?.()?.find((d) => d.id === event.id);
            if (!doc) return;

            drawingSyncBusyRef.current = true;
            try {
              const group = new Map<number, string>([[slotIndex, event.id]]);
              for (const [peerIdx, peerHandle] of chartHandlesRef.current.entries()) {
                if (peerIdx === slotIndex) continue;
                const peerChart = peerHandle.getChart();
                if (!peerChart?.drawings?.add) continue;
                try {
                  const copy = peerChart.drawings.add(doc.type, {
                    paneId: doc.paneId,
                    anchors: doc.anchors,
                    style: doc.style,
                    text: doc.text,
                    props: doc.props,
                  });
                  if (copy?.id) {
                    group.set(peerIdx, copy.id);
                  }
                } catch (err) {
                  console.warn(`[ChartDiag:CustomSync] Failed to clone drawing to slot [${peerIdx}]:`, err);
                }
              }
              if (group.size > 1) {
                for (const [sIdx, dId] of group) {
                  drawingLinksRef.current.set(`${sIdx}\0${dId}`, group);
                }
              }
            } finally {
              drawingSyncBusyRef.current = false;
            }
          };

          // drawing:draft
          const onDraft = (event: { doc: unknown }) => {
            if (drawingSyncBusyRef.current) return;
            if (!syncRef.current.drawings) return;
            for (const [peerIdx, peerHandle] of chartHandlesRef.current.entries()) {
              if (peerIdx === slotIndex) continue;
              const peerChart = peerHandle.getChart();
              try {
                (peerChart?.drawings as unknown as { setExternalGhost?: (d: unknown) => void })?.setExternalGhost?.(event.doc);
              } catch {
                // ignore
              }
            }
          };

          // drawing:edited
          const onEdited = (event: { id: string }) => {
            historySession?.handleEdited(event.id);
            if (drawingSyncBusyRef.current) return;
            if (!syncRef.current.drawings) return;
            const group = drawingLinksRef.current.get(`${slotIndex}\0${event.id}`);
            if (!group) return;
            const doc = chart.drawings?.all?.()?.find((d) => d.id === event.id);
            if (!doc) return;

            drawingSyncBusyRef.current = true;
            try {
              for (const [peerIdx, peerHandle] of chartHandlesRef.current.entries()) {
                if (peerIdx === slotIndex) continue;
                const peerId = group.get(peerIdx);
                if (!peerId) continue;
                const peerChart = peerHandle.getChart();
                try {
                  peerChart?.drawings?.update?.(peerId, {
                    anchors: doc.anchors,
                    style: doc.style,
                    text: doc.text,
                    props: doc.props,
                  });
                } catch (err) {
                  console.warn(`[ChartDiag:CustomSync] Failed to update drawing on slot [${peerIdx}]:`, err);
                }
              }
            } finally {
              drawingSyncBusyRef.current = false;
            }
          };

          // drawing:removed
          const onRemoved = (event: { id: string }) => {
            historySession?.handleRemoved(event.id);
            const key = `${slotIndex}\0${event.id}`;
            const group = drawingLinksRef.current.get(key);
            if (!group) return;
            drawingLinksRef.current.delete(key);
            group.delete(slotIndex);

            if (drawingSyncBusyRef.current) return;
            if (!syncRef.current.drawings) return;
            drawingSyncBusyRef.current = true;
            try {
              for (const [peerIdx, peerHandle] of chartHandlesRef.current.entries()) {
                if (peerIdx === slotIndex) continue;
                const peerId = group.get(peerIdx);
                if (peerId != null) {
                  const peerChart = peerHandle.getChart();
                  try {
                    peerChart?.drawings?.remove?.(peerId);
                  } catch (err) {
                    console.warn(`[ChartDiag:CustomSync] Failed to remove drawing on slot [${peerIdx}]:`, err);
                  }
                }
              }
            } finally {
              drawingSyncBusyRef.current = false;
            }
          };

          const offCreated = chart.on('drawing:created', onCreated);
          const offDraft = chart.on('drawing:draft', onDraft);
          const offEdited = chart.on('drawing:edited', onEdited);
          const offRemoved = chart.on('drawing:removed', onRemoved);

          if (typeof offCreated === 'function') slotDrawingUnsubs.push(offCreated);
          if (typeof offDraft === 'function') slotDrawingUnsubs.push(offDraft);
          if (typeof offEdited === 'function') slotDrawingUnsubs.push(offEdited);
          if (typeof offRemoved === 'function') slotDrawingUnsubs.push(offRemoved);

          drawingUnsubsRef.current.set(slotIndex, slotDrawingUnsubs);
        }
      } else {
        chartHandlesRef.current.delete(slotIndex);
        viewportUnsubsRef.current.delete(slotIndex);
        clickUnsubsRef.current.delete(slotIndex);
        drawingHistorySessionsRef.current.delete(slotIndex);
      }
      if (slotIndex === effectiveActiveSlotIndexRef.current) {
        const newChart = handle?.getChart() ?? null;
        setActiveChartInstance(newChart);
      }
    },
    []
  );

  const resetAllChartsView = useCallback(
    (overrideRatio?: number, instant: boolean = false) => {
      const targetRatio = typeof overrideRatio === 'number' ? overrideRatio : resetViewOffsetRatio;
      for (const [idx, handle] of chartHandlesRef.current.entries()) {
        try {
          const chart = handle.getChart() as any;
          const currentReplayTime = chart?.replay?.state?.active
            ? (chart.replay.state.cursorTime ?? replayTimestamp)
            : (isReplayMode ? replayTimestamp : null);
          handle.resetView(targetRatio, currentReplayTime, instant);
        } catch (err) {
          console.warn(`[ResetView] Error resetting view for chart slot ${idx}:`, err);
        }
      }
    },
    [resetViewOffsetRatio, isReplayMode, replayTimestamp]
  );

  const applyVelaConfig = useCallback(
    (patch: DeepPartial<ChartConfig>, target: 'active' | 'all' = 'all', extras?: VelaCanvasExtras) => {
      if (target === 'active') {
        const activeHandle = chartHandlesRef.current.get(effectiveActiveSlotIndexRef.current);
        activeHandle?.applyConfig(patch, extras);
      } else {
        for (const handle of chartHandlesRef.current.values()) {
          try {
            handle.applyConfig(patch, extras);
          } catch (err) {
            console.warn('[useWorkspaceState] applyConfig error:', err);
          }
        }
      }
    },
    []
  );

  const getActiveVelaConfig = useCallback((): ChartConfig | null => {
    const activeHandle = chartHandlesRef.current.get(effectiveActiveSlotIndexRef.current);
    return activeHandle?.getConfig() ?? null;
  }, []);

  const handleCommitChartSettings = useCallback(
    (payload: {
      before: ChartSettingsHistorySnapshot;
      after: ChartSettingsHistorySnapshot;
    }) => {
      const target = getActiveChartHistoryTarget();
      const applySnapshot = (snap: ChartSettingsHistorySnapshot) => {
        saveVelaSymbolConfig(snap.symbolConfig);
        saveVelaCanvasConfig(snap.canvasConfig, snap.canvasExtras);

        const combinedVelaPatch: DeepPartial<ChartConfig> = {
          ...snap.symbolConfig,
          ...snap.canvasConfig,
        };

        if (target.isNative && target.cellId) {
          nativeBridgeRef.current?.applyConfig(combinedVelaPatch, true, snap.canvasExtras);
          applyChartStyleTarget(snap.chartStyle, {
            isNative: true,
            cellId: target.cellId,
            slotId: target.slotId,
            syncAll: Boolean(syncRef.current.style),
          });
        } else {
          applyChartStyleTarget(snap.chartStyle, {
            isNative: false,
            cellId: null,
            slotId: target.slotId,
            syncAll: Boolean(syncRef.current.style),
          });
          applyVelaConfig(combinedVelaPatch, 'all', snap.canvasExtras);
        }

        handleUpdateChartSettings(snap.chartSettings);

        if (target.isNative && snap.chartSettings.resetViewOffsetRatio !== undefined) {
          nativeBridgeRef.current?.resetView(snap.chartSettings.resetViewOffsetRatio);
        }
      };

      recordChartSettingsCommitCommand({
        history: chartHistoryManager,
        chartId: target.chartId,
        before: payload.before,
        after: payload.after,
        applySnapshot,
      });
    },
    [applyChartStyleTarget, applyVelaConfig, getActiveChartHistoryTarget, handleUpdateChartSettings]
  );

  const handleToggleMeasureTool = useCallback(() => {
    setMeasureActive((prev) => {
      const next = !prev;
      if (next) {
        setActiveTool(null);
      }
      return next;
    });
  }, []);

  const handleToggleLockDrawings = useCallback(() => {
    setDrawingsLocked((prev) => {
      const next = !prev;
      const drawingsApi = activeChartInstance?.drawings;
      if (drawingsApi) {
        try {
          for (const drawing of drawingsApi.all()) {
            drawingsApi.lock(drawing.id, next);
          }
        } catch {
          /* ignore non-fatal Vela drawing lock error */
        }
      }
      return next;
    });
  }, [activeChartInstance]);

  const handleToggleHideDrawings = useCallback(() => {
    setDrawingsHidden((prev) => {
      const next = !prev;
      const drawingsApi = activeChartInstance?.drawings;
      if (drawingsApi) {
        try {
          for (const drawing of drawingsApi.all()) {
            drawingsApi.show(drawing.id, !next);
          }
        } catch {
          /* ignore non-fatal Vela drawing visibility error */
        }
      }
      return next;
    });
  }, [activeChartInstance]);

  const handleRemoveAllDrawings = useCallback(() => {
    const liveChart = resolveLiveActiveChart();
    if (liveChart?.drawings) {
      try {
        const fallbackSession = drawingHistorySessionsRef.current.get(
          effectiveActiveSlotIndexRef.current
        );
        removeAllDrawingsWithHistory(
          liveChart as unknown as DrawingHistoryChartLike,
          fallbackSession
        );
      } catch {
        /* ignore non-fatal Vela drawing clear error */
      }
    }
    setActiveTool(null);
    setMeasureActive(false);
  }, [resolveLiveActiveChart]);

  const zoomHistoryRef = useRef<
    Array<{ chart: VelaChartInstanceLike; barSpacing: number; rightOffset: number }>
  >([]);
  const [canZoomOut, setCanZoomOut] = useState(false);

  const handleZoomIn = useCallback(() => {
    setMeasureActive(false);
    setSelectedCursor('cross');
    setActiveTool((prev) => (prev === 'zoomIn' ? null : 'zoomIn'));
  }, []);

  const pushZoomHistory = useCallback(
    (entry: { chart: VelaChartInstanceLike; barSpacing: number; rightOffset: number }) => {
      zoomHistoryRef.current.push(entry);
      setCanZoomOut(true);
    },
    []
  );

  const handleZoomOut = useCallback(() => {
    const prev = zoomHistoryRef.current.pop();
    setCanZoomOut(zoomHistoryRef.current.length > 0);
    if (!prev) return;
    const renderer = getNativeRenderer(prev.chart);
    const coords = renderer?.coords;
    if (renderer && coords && typeof renderer.zoomTo === 'function') {
      if (renderer.animZoom && typeof renderer.animZoom.set === 'function') {
        renderer.animZoom.set(180);
      }
      const anchorLogical = coords.barCount - 1 + prev.rightOffset;
      renderer.zoomTo(prev.barSpacing, anchorLogical, coords.width);
      renderer.axisScaleButtons?.reposition?.();
      renderer.scheduler?.invalidate?.(4 /* Full */);
    } else {
      renderer?.applyViewport?.({
        barSpacing: prev.barSpacing,
        rightOffset: prev.rightOffset,
      });
    }
  }, []);

  const handleOpenNativeSettings = useCallback(() => {
    const renderer = activeChartInstance?.renderer as
      | { openSettings?: (section?: string) => void }
      | undefined;
    if (renderer?.openSettings) {
      try {
        renderer.openSettings();
        return;
      } catch {
        /* fall back to settings modal */
      }
    }
    setActiveModal('settings');
  }, [activeChartInstance]);

  // Synchronize drawing mode, magnet snap, stay-in-drawing mode, and auto-reset onto live Vela chart
  useEffect(() => {
    const liveChart = resolveLiveActiveChart();
    const drawingsApi = liveChart?.drawings;
    if (!drawingsApi) {
      return;
    }

    try {
      drawingsApi.setSnapMode(magnetMode === 'normal' ? 'off' : magnetMode);
      drawingsApi.setStayMode(stayInDrawingMode);
      if (measureActive) {
        drawingsApi.setMode('measure');
      } else if (selectedCursor === 'eraser' || activeTool === 'eraser') {
        drawingsApi.setMode('eraser');
      } else if (activeTool) {
        drawingsApi.setMode(null);
        drawingsApi.setTool(activeTool as DrawingTypeKey);
      } else {
        drawingsApi.setMode(null);
        drawingsApi.setTool(null);
      }
    } catch (err) {
    }
  }, [activeChartInstance, activeTool, magnetMode, measureActive, selectedCursor, stayInDrawingMode]);

  useEffect(() => {
    if (!activeChartInstance?.on) {
      return;
    }
    const unsubscribeCreated = activeChartInstance.on('drawing:created', () => {
      if (!stayInDrawingModeRef.current) {
        setActiveTool(null);
        setMeasureActive(false);
      }
    });
    let unsubscribeTool: (() => void) | undefined;
    try {
      unsubscribeTool = activeChartInstance.on('drawing:tool', ({ type }: { type: string | null }) => {
        if (type === null && !stayInDrawingModeRef.current) {
          setActiveTool(null);
        }
      });
    } catch (err) {
    }
    return () => {
      try {
        unsubscribeCreated?.();
        unsubscribeTool?.();
      } catch {
        /* ignore cleanup errors */
      }
    };
  }, [activeChartInstance]);

  // Central chart keyboard shortcuts (configurable via Shortcuts tab)
  useEffect(() => {
    let shortcutBindings = loadShortcutBindings();
    const unsubShortcuts = subscribeShortcutBindings(() => {
      shortcutBindings = loadShortcutBindings();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableEventTarget(e.target) || e.isComposing) {
        return;
      }
      const isModalOpen = hasBlockingModalOpen({
        activeModal,
        pendingDeleteSymbol,
        doc: typeof document !== 'undefined' ? document : null,
      });

      const undoMatch = matchesShortcutEvent(e, shortcutBindings.undo);
      const redoMatch = matchesShortcutEvent(e, shortcutBindings.redo);
      const historyAction = undoMatch
        ? 'undo'
        : redoMatch
        ? 'redo'
        : shortcutBindings.undo === 'Ctrl+Z' && shortcutBindings.redo === 'Ctrl+Y'
        ? matchHistoryShortcut(e)
        : null;
      if (historyAction) {
        // Always consume global Undo/Redo shortcuts on non-editable targets so
        // Vela's internal DrawingKeys / keymap handlers never run behind our back
        // (including while an app/Vela modal is open).
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        if (!isModalOpen) {
          void executeActiveChartHistoryAction({
            history: chartHistoryManager,
            chartId: activeChartHistoryIdRef.current,
            action: historyAction,
          });
        }
        return;
      }

      if (isModalOpen) {
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.symbolSearch)) {
        e.preventDefault();
        openSymbolSearch('chart', '');
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.openSettings)) {
        e.preventDefault();
        setActiveModal('settings');
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.openIndicators)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onOpenIndicators?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.refreshChart)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onRefreshChart?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.resetView)) {
        e.preventDefault();
        resetAllChartsView(undefined, false);
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.takeScreenshot)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onTakeScreenshot?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleWatchlist)) {
        e.preventDefault();
        handleToggleRightTab('watchlist');
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleObjectTree)) {
        e.preventDefault();
        handleToggleRightTab('objectTree');
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleFavoritesBar)) {
        e.preventDefault();
        setShowFavoritesBar((prev) => !prev);
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleMagnet)) {
        e.preventDefault();
        setMagnetMode((prev) => (prev === 'normal' ? 'weak' : prev === 'weak' ? 'strong' : 'normal'));
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleStayInDrawingMode)) {
        e.preventDefault();
        setStayInDrawingMode((prev) => !prev);
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleLockDrawings)) {
        e.preventDefault();
        handleToggleLockDrawings();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.toggleHideDrawings)) {
        e.preventDefault();
        handleToggleHideDrawings();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.replayToggleMode)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onReplayToggleMode?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.replayPlayPause)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onReplayPlayPause?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.replayStepForward)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onReplayStepForward?.();
        return;
      }

      if (matchesShortcutEvent(e, shortcutBindings.replayStepBackward)) {
        e.preventDefault();
        externalShortcutHandlersRef.current.onReplayStepBackward?.();
        return;
      }

      if (e.key === 'Escape') {
        setActiveTool(null);
        setMeasureActive(false);
        setIsSelectingCutPoint(false);
        setSelectedCursor((prev) => (prev === 'eraser' ? 'cross' : prev));
        return;
      }

      const effectiveDefs = getEffectiveShortcutDefinitions(favoriteTools, VELA_DRAWING_TOOLS);
      for (const def of effectiveDefs) {
        if (!def.toolId) continue;
        const binding = shortcutBindings[def.id];
        if (!binding) continue;
        if (matchesShortcutEvent(e, binding)) {
          const tool = VELA_DRAWING_TOOLS.find((item) => item.id === def.toolId);
          if (tool) {
            e.preventDefault();
            handleSelectTool(tool.group, tool.id);
            return;
          }
        }
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /^[a-zA-Z]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        openSymbolSearch('chart', e.key.toUpperCase());
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /^[0-9]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        openTimeframeSearch(e.key);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      unsubShortcuts();
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [
    activeModal,
    favoriteTools,
    handleSelectTool,
    handleToggleHideDrawings,
    handleToggleLockDrawings,
    handleToggleRightTab,
    openSymbolSearch,
    openTimeframeSearch,
    pendingDeleteSymbol,
    resetAllChartsView,
  ]);

  const getSlotDataset = useCallback(
    (slot: ChartSlotState): Mt5ChartDatasetHandoff | null => {
      if (!slot.symbol || !slot.timeframe) return null;
      const candidate = importedDatasets[makeDatasetKey(slot.symbol, slot.timeframe)];
      return validateChartDatasetHandoff(candidate) ? candidate : null;
    },
    [importedDatasets]
  );

  // Single-flight workspace restoration via chartOperationCoordinator (coalesces with AppProvider boot restore).
  useEffect(() => {
    const snap = appLifecycleStore.getSnapshot();
    if (snap.application.restorationStatus === 'idle') {
      void chartOperationCoordinator.restoreWorkspace({ force: false });
    }
  }, []);

  const retryWorkspaceRestoration = useCallback(() => {
    void chartOperationCoordinator.restoreWorkspace({ force: true, markRestoring: true });
  }, []);

  const recordVerifiedHandoff = useCallback(
    (handoff: Mt5ChartDatasetHandoff) => {
      if (!validateChartDatasetHandoff(handoff)) return;
      const key = makeDatasetKey(handoff.symbol, handoff.timeframe);
      setImportedDatasets((prev) => {
        if (prev[key] === handoff) return prev;
        return { ...prev, [key]: handoff };
      });
    },
    [setImportedDatasets]
  );

  const handleCompleteImportHandoff = useCallback(
    (handoff: Mt5ChartDatasetHandoff): boolean => {
      if (!validateChartDatasetHandoff(handoff)) {
        showNotice('Verified dataset handoff was invalid or incomplete and was not loaded.');
        return false;
      }
      const applied = chartOperationCoordinator.applyImportHandoff(handoff);
      if (!applied) {
        return false;
      }
      dismissNotice();
      return true;
    },
    [dismissNotice, showNotice]
  );

  const handleChartLifecycleChange = useCallback(
    (event: ChartMountLifecycleEvent) => {
      if (event.slotIndex !== effectiveActiveSlotIndex) {
        return;
      }
      const nextMountState = {
        datasetKey: event.datasetKey,
        importId: event.importId,
        status: event.status,
        error: event.error,
      };
      chartMountStateRef.current = nextMountState;
      setChartMountState(nextMountState);

      const pendingAuto = appLifecycleStore.getSnapshot().operations.autoRefreshState;
      const pendingKey =
        pendingAuto.symbol && pendingAuto.timeframe
          ? makeDatasetKey(pendingAuto.symbol, pendingAuto.timeframe)
          : null;
      if (
        pendingAuto.active &&
        (pendingAuto.status === 'awaiting_chart' || pendingAuto.stage === 'ready') &&
        (event.status === 'ready' || event.status === 'error') &&
        (!pendingAuto.awaitingImportId ||
          event.importId === pendingAuto.awaitingImportId ||
          (pendingKey !== null && event.datasetKey === pendingKey))
      ) {
        chartOperationCoordinator.clearAutoRefreshOverlay();
      }

      if (event.status === 'ready') {
        lastRenderedImportIdRef.current = event.importId;
      } else if (
        event.status === 'error' &&
        event.importId &&
        (event.importId.startsWith('ref_') ||
          event.importId.startsWith('sw_') ||
          event.importId.startsWith('local_'))
      ) {
        const [sym, tf] = event.datasetKey.split('::');
        pushToast(
          mapRefreshErrorToToast({
            errorCode: 'VELA_REFRESH_RENDER_FAILED',
            errorMessage: event.error,
            symbol: sym || null,
            timeframe: tf || null,
          })
        );
      }
    },
    [effectiveActiveSlotIndex, pushToast]
  );

  const retryChartInitialization = useCallback(() => {
    setChartMountState((prev) => ({
      ...prev,
      status: prev.datasetKey ? 'initializing' : 'idle',
      error: null,
    }));
    setChartRetryNonce((n) => n + 1);
  }, []);

  const cancelRefreshChart = useCallback(async () => {
    await chartOperationCoordinator.cancelActiveRefresh();
  }, []);

  const executeRefresh = useCallback(
    async (
      source: RefreshTriggerSource,
      override?: { symbol?: string; timeframe?: string; handoff?: Mt5ChartDatasetHandoff }
    ) => {
      await chartOperationCoordinator.refreshChart(
        source,
        override?.symbol && override?.timeframe && override?.handoff
          ? { symbol: override.symbol, timeframe: override.timeframe, handoff: override.handoff }
          : undefined
      );
    },
    []
  );

  const handleRefreshChart = useCallback(async () => {
    await executeRefresh('manual');
    // If data in SQLite was already up to date, dataRevision won't change;
    // smoothly glide to reset view so manual reload always centers on reset point.
    setTimeout(() => {
      resetAllChartsView(undefined, false);
    }, 150);
  }, [executeRefresh, resetAllChartsView]);

  const handleRefreshPair = useCallback(async (symbol: string, timeframe: string): Promise<boolean> => {
    return await chartOperationCoordinator.refreshPair(symbol, timeframe);
  }, []);

  const executeDatasetSwitch = useCallback(
    async ({
      symbol,
      timeframe,
      targetSlotIndex,
      targetSlotIndices,
      chartStyle,
      addToWatchlist,
      allowSymbolChange,
    }: {
      symbol: string;
      timeframe: string;
      targetSlotIndex: number;
      targetSlotIndices?: number[];
      chartStyle: ChartStyle;
      addToWatchlist: boolean;
      allowSymbolChange: boolean;
    }) => {
      return await chartOperationCoordinator.activateChart({
        symbol,
        timeframe,
        slotIndex: targetSlotIndex,
        targetSlotIndices,
        chartStyle,
        addToWatchlist,
        allowSymbolChange,
      });
    },
    []
  );

  const handleSelectTimeframe = useCallback(
    async (rawTf: string) => {
      const validation = validateStandardTimeframe(rawTf);
      if (!validation.valid || !validation.canonicalId) {
        pushToast(
          mapTimeframeSwitchErrorToToast({
            errorCode: validation.errorCode || 'INVALID_TIMEFRAME',
            errorMessage: validation.errorMessage,
            timeframe: rawTf,
          })
        );
        return;
      }

      const nextTf = validation.canonicalId;
      const target = getActiveChartHistoryTarget();
      const targetSlotIndex = target.slotIndex;
      const targetSlot = slotsRef.current[targetSlotIndex] ?? activeSlot;
      const nativeCell =
        target.isNative && target.cellId
          ? nativeBridgeRef.current?.getCell(target.cellId) ?? nativeBridgeRef.current?.getActiveCell()
          : null;
      const currentSymbol =
        (target.isNative ? nativeCell?.symbol || targetSlot?.symbol : targetSlot?.symbol)?.trim() || '';
      const prevTf =
        (target.isNative ? nativeCell?.timeframe || targetSlot?.timeframe : targetSlot?.timeframe)?.trim() || '';
      const currentStyle = target.isNative
        ? normalizeRawPriceStyle(nativeCell?.priceStyle ?? targetSlot?.chartStyle)
        : (targetSlot?.chartStyle || 'candles');

      if (!currentSymbol) {
        chartOperationCoordinator.updateSlotsForUnloadedTimeframe(targetSlotIndex, nextTf);
        return;
      }

      const opsSnap = appLifecycleStore.getSnapshot().operations;
      const hadActiveSwitch = Boolean(opsSnap.activeChartOpId || opsSnap.autoRefreshState.active);
      if (nextTf === prevTf && !hadActiveSwitch) {
        return;
      }
      if (nextTf === prevTf) {
        chartOperationCoordinator.updateSlotsForUnloadedTimeframe(targetSlotIndex, nextTf);
        return;
      }

      const visibleCount = getSlotCountForLayout(layoutType);
      const targetSlotIndices = sync.interval
        ? Array.from({ length: visibleCount }, (_, i) => i)
        : [targetSlotIndex];

      if (getWorkspaceArchitectureMode() === 'new') {
        const targetSet = new Set(targetSlotIndices);
        setSlots((prev) =>
          prev.map((slot, idx) =>
            targetSet.has(idx) ? { ...slot, timeframe: nextTf } : slot
          )
        );
      } else {
        if (sync.interval) {
          setSlots((prev) =>
            prev.map((slot, idx) =>
              idx < visibleCount && idx !== targetSlotIndex ? { ...slot, timeframe: nextTf } : slot
            )
          );
        }

        const switchResult = await executeDatasetSwitch({
          symbol: currentSymbol,
          timeframe: nextTf,
          targetSlotIndex,
          targetSlotIndices,
          chartStyle: currentStyle,
          addToWatchlist: true,
          allowSymbolChange: false,
        });

        if (!isSuccessfulIdentitySwitchStatus(switchResult.status)) {
          return;
        }
      }

      if (target.isNative && target.cellId && nativeBridgeRef.current) {
        nativeBridgeRef.current.syncActiveCellState(target.cellId, { timeframe: nextTf });
        await nativeBridgeRef.current.setCellTimeframe(target.cellId, nextTf, sync.interval);
      }

      recordTimeframeChangeCommand({
        history: chartHistoryManager,
        chartId: target.chartId,
        beforeTimeframe: prevTf,
        afterTimeframe: nextTf,
        applyTimeframe: async (restoredTf) => {
          if (target.isNative && target.cellId && nativeBridgeRef.current) {
            const bridge = nativeBridgeRef.current;
            const liveCell = bridge.getCell(target.cellId);
            const activeNow = bridge.getActiveCell()?.id;
            const cellSym = (liveCell?.symbol || currentSymbol).trim();
            const cellStyle = normalizeRawPriceStyle(liveCell?.priceStyle ?? currentStyle);
            if (activeNow === target.cellId) {
              const res = await chartOperationCoordinator.activateChart({
                symbol: cellSym,
                timeframe: restoredTf,
                slotIndex: targetSlotIndex,
                chartStyle: cellStyle,
                addToWatchlist: false,
                allowSymbolChange: false,
              });
              if (!isSuccessfulIdentitySwitchStatus(res.status)) {
                return res;
              }
              bridge.syncActiveCellState(target.cellId, { timeframe: restoredTf });
              await bridge.setCellTimeframe(target.cellId, restoredTf, syncRef.current.interval);
              return res;
            }
            await bridge.setCellTimeframe(target.cellId, restoredTf, false);
            return { status: 'switched_local' as const };
          }

          const liveIdx = Math.max(0, slotsRef.current.findIndex((s) => s.id === target.slotId));
          const resolvedIdx = liveIdx >= 0 ? liveIdx : targetSlotIndex;
          const slotNow = slotsRef.current[resolvedIdx];
          const symNow = (slotNow?.symbol || currentSymbol).trim();
          const visCount = getSlotCountForLayout(appLifecycleStore.getSnapshot().workspace.layoutType);
          return await chartOperationCoordinator.activateChart({
            symbol: symNow,
            timeframe: restoredTf,
            slotIndex: resolvedIdx,
            targetSlotIndices: syncRef.current.interval
              ? Array.from({ length: visCount }, (_, i) => i)
              : [resolvedIdx],
            chartStyle: slotNow?.chartStyle || currentStyle,
            addToWatchlist: false,
            allowSymbolChange: false,
          });
        },
      });
    },
    [activeSlot, executeDatasetSwitch, getActiveChartHistoryTarget, layoutType, pushToast, setSlots, sync.interval]
  );

  const switchSymbolWithHistory = useCallback(
    async ({
      cleanSymbol,
      addToWatchlist,
      symMeta,
    }: {
      cleanSymbol: string;
      addToWatchlist: boolean;
      symMeta?: Mt5SymbolMetadata;
    }) => {
      const target = getActiveChartHistoryTarget();
      const targetSlotIndex = target.slotIndex;
      const targetSlot = slotsRef.current[targetSlotIndex] ?? activeSlot;
      const nativeCell =
        target.isNative && target.cellId
          ? nativeBridgeRef.current?.getCell(target.cellId) ?? nativeBridgeRef.current?.getActiveCell()
          : null;
      const prevSymbol =
        (target.isNative ? nativeCell?.symbol ?? targetSlot?.symbol : targetSlot?.symbol)?.trim() || null;
      const currentTf =
        (target.isNative ? nativeCell?.timeframe || targetSlot?.timeframe : targetSlot?.timeframe)?.trim() || '5m';
      const currentStyle = target.isNative
        ? normalizeRawPriceStyle(nativeCell?.priceStyle ?? targetSlot?.chartStyle)
        : (targetSlot?.chartStyle || 'candles');

      const opsSnap = appLifecycleStore.getSnapshot().operations;
      const hadActiveSwitch = Boolean(opsSnap.activeChartOpId || opsSnap.autoRefreshState.active);
      if (prevSymbol === cleanSymbol && !hadActiveSwitch) {
        if (addToWatchlist && symMeta) {
          commitWatchlist((prev) => {
            if (prev.some((w) => w.symbol === cleanSymbol)) return prev;
            return [
              ...prev,
              {
                symbol: cleanSymbol,
                description: symMeta.description || '',
                bid: '—',
                ask: '—',
                spread: symMeta.spread ?? 0,
              },
            ];
          });
        }
        return;
      }

      if (sync.symbol) {
        const visibleCount = getSlotCountForLayout(layoutType);
        setSlots((prev) =>
          prev.map((slot, idx) =>
            idx < visibleCount && idx !== targetSlotIndex ? { ...slot, symbol: cleanSymbol } : slot
          )
        );
      }

      const switchResult = await executeDatasetSwitch({
        symbol: cleanSymbol,
        timeframe: currentTf,
        targetSlotIndex,
        chartStyle: currentStyle,
        addToWatchlist,
        allowSymbolChange: true,
      });

      if (!isSuccessfulIdentitySwitchStatus(switchResult.status)) {
        return;
      }

      if (target.isNative && target.cellId && nativeBridgeRef.current) {
        nativeBridgeRef.current.syncActiveCellState(target.cellId, { symbol: cleanSymbol });
        nativeBridgeRef.current.setCellSymbol(target.cellId, cleanSymbol, sync.symbol);
      }

      if (prevSymbol && prevSymbol !== cleanSymbol) {
        recordSymbolChangeCommand({
          history: chartHistoryManager,
          chartId: target.chartId,
          beforeSymbol: prevSymbol,
          afterSymbol: cleanSymbol,
          applySymbol: async (restoredSym) => {
            if (target.isNative && target.cellId && nativeBridgeRef.current) {
              const bridge = nativeBridgeRef.current;
              const liveCell = bridge.getCell(target.cellId);
              const activeNow = bridge.getActiveCell()?.id;
              const cellTf = (liveCell?.timeframe || currentTf).trim();
              const cellStyle = normalizeRawPriceStyle(liveCell?.priceStyle ?? currentStyle);
              if (activeNow === target.cellId) {
                const res = await chartOperationCoordinator.activateChart({
                  symbol: restoredSym,
                  timeframe: cellTf,
                  slotIndex: targetSlotIndex,
                  chartStyle: cellStyle,
                  addToWatchlist: false,
                  allowSymbolChange: true,
                });
                if (!isSuccessfulIdentitySwitchStatus(res.status)) {
                  return res;
                }
                bridge.syncActiveCellState(target.cellId, { symbol: restoredSym });
                bridge.setCellSymbol(target.cellId, restoredSym, syncRef.current.symbol);
                return res;
              }
              bridge.setCellSymbol(target.cellId, restoredSym, false);
              return { status: 'switched_local' as const };
            }

            const liveIdx = Math.max(0, slotsRef.current.findIndex((s) => s.id === target.slotId));
            const resolvedIdx = liveIdx >= 0 ? liveIdx : targetSlotIndex;
            const slotNow = slotsRef.current[resolvedIdx];
            const tfNow = (slotNow?.timeframe || currentTf).trim();
            return await chartOperationCoordinator.activateChart({
              symbol: restoredSym,
              timeframe: tfNow,
              slotIndex: resolvedIdx,
              chartStyle: slotNow?.chartStyle || currentStyle,
              addToWatchlist: false,
              allowSymbolChange: true,
            });
          },
        });
      }
    },
    [activeSlot, commitWatchlist, executeDatasetSwitch, getActiveChartHistoryTarget, layoutType, setSlots, sync.symbol]
  );

  const handleSelectWatchlistSymbol = useCallback(
    async (symbol: string) => {
      const cleanSymbol = symbol.trim();
      if (!cleanSymbol) return;
      await switchSymbolWithHistory({ cleanSymbol, addToWatchlist: false });
    },
    [switchSymbolWithHistory]
  );

  const handleSelectSearchSymbol = useCallback(
    async (symMeta: Mt5SymbolMetadata, mode: SymbolSearchMode) => {
      const symName = symMeta.name.trim();
      if (!symName) return;

      if (mode === 'watchlist') {
        handleAddWatchlistSymbol(symMeta);
        return;
      }

      await switchSymbolWithHistory({ cleanSymbol: symName, addToWatchlist: true, symMeta });
    },
    [handleAddWatchlistSymbol, switchSymbolWithHistory]
  );

  // Automatic refresh on workspace entry when a verified restored dataset exists and no chart op is running.
  useEffect(() => {
    if (!enableAutoRefresh || lifecycleSnap.operations.activeChartOpId !== null) {
      return;
    }
    const eligible = shouldStartAutoRefresh({
      restorationStatus,
      activeSlot,
      handoff: activeHandoff,
      isRefreshing,
      alreadyTriggeredForEntry: lifecycleSnap.operations.autoRefreshTriggeredForEntry,
    });
    if (!eligible) {
      return;
    }

    chartOperationCoordinator.prepareAutoRefreshOverlay();

    const timer = setTimeout(() => {
      if (!isMountedRef.current) return;
      void chartOperationCoordinator.refreshChart('auto');
    }, 0);

    return () => {
      clearTimeout(timer);
      if (!appLifecycleStore.getSnapshot().operations.autoRefreshTriggeredForEntry) {
        chartOperationCoordinator.clearAutoRefreshOverlay();
      }
    };
  }, [
    enableAutoRefresh,
    restorationStatus,
    activeSlot,
    activeHandoff,
    isRefreshing,
    lifecycleSnap.operations.activeChartOpId,
    lifecycleSnap.operations.autoRefreshTriggeredForEntry,
  ]);

  const handleToastAction = useCallback(
    (kind: WorkspaceToastActionKind, toast: WorkspaceToast) => {
      dismissToast(toast.id);
      if (kind === 'retry_refresh') {
        void handleRefreshChart();
      } else if (kind === 'retry_chart_only') {
        retryChartInitialization();
      } else if (kind === 'retry_timeframe_switch' && toast.action?.timeframe) {
        void handleSelectTimeframe(toast.action.timeframe);
      }
    },
    [dismissToast, handleRefreshChart, handleSelectTimeframe, retryChartInitialization]
  );

  const authoritativeDatasetLoader: AuthoritativeDatasetLoader = useMemo(
    () =>
      createCompositeDatasetLoader({
        getInMemoryHandoff: (symbol, timeframe) => {
          const candidate = importedDatasets[makeDatasetKey(symbol, timeframe)];
          return validateChartDatasetHandoff(candidate) ? candidate : null;
        },
        loadFromDatabase: async (query) => {
          try {
            const api = window.mt5DataAPI;
            if (!api) return null;
            if (typeof api.loadTimeframeDataset === 'function') {
              const res = await deduplicatedDatasetLoad(query.symbol, query.timeframe, () =>
                api.loadTimeframeDataset({
                  symbol: query.symbol,
                  timeframe: query.timeframe,
                })
              );
              if (res?.ok && res?.status === 'ready' && res?.handoff && validateChartDatasetHandoff(res.handoff)) {
                return res.handoff;
              }
            }
          } catch (err) {
            console.warn('[useWorkspaceState] loadFromDatabase error:', err);
          }
          return null;
        },
      }),
    [importedDatasets]
  );

  const handleDataManagementMutation = useCallback(
    (mutation: {
      kind: 'factory_reset' | 'delete_account' | 'delete_symbol' | 'delete_timeframe' | 'delete_terminal';
      accountId?: string;
      symbolName?: string;
      timeframeId?: string;
    }) => {
      if (mutation.kind === 'delete_terminal') {
        return;
      }

      chartOperationCoordinator.invalidateRestoration();

      if (mutation.kind === 'factory_reset') {
        chartOperationCoordinator.invalidateRestoration({ resetSlots: true });
        void drawingsRepository.clearAllDrawings();
        setImportedDatasets({});
        setSymbolCatalog({ connected: false, symbols: [] });
        setSlots((prev) => prev.map((s) => ({ ...s, symbol: null })));
        commitWatchlist(() => []);
        setChartMountState({ datasetKey: null, importId: null, status: 'idle', error: null });
        appLifecycleStore.setSnapshot((prev) => ({
          ...prev,
          application: {
            ...prev.application,
            restorationError: null,
            restorationStatus: 'empty',
            restorationResult: null,
          },
          workspace: {
            ...prev.workspace,
            desiredChart: null,
            committedChart: null,
            activeAccountId: null,
            watchlist: [],
            importedDatasets: {},
          },
        }));
        // Close data management and immediately navigate to the initial Import/Data Setup screen
        setActiveModal('bridgeWizard');
        return;
      }

      if (mutation.kind === 'delete_account' && mutation.accountId) {
        const deletedAccountId = mutation.accountId;
        setImportedDatasets((prev) => {
          const next: Record<string, Mt5ChartDatasetHandoff> = {};
          const removedSymbols = new Set<string>();
          const remainingSymbols = new Set<string>();
          for (const [k, v] of Object.entries(prev)) {
            if (v.account_id !== deletedAccountId) {
              next[k] = v;
              remainingSymbols.add(v.symbol);
            } else {
              removedSymbols.add(v.symbol);
            }
          }
          for (const sym of removedSymbols) {
            if (!remainingSymbols.has(sym)) {
              void drawingsRepository.deleteDrawingsForSymbol(sym);
            }
          }
          setSlots((prevSlots) =>
            prevSlots.map((slot) =>
              slot.symbol && !next[makeDatasetKey(slot.symbol, slot.timeframe)]
                ? { ...slot, symbol: null }
                : slot
            )
          );
          if (Object.keys(next).length === 0) {
            setSymbolCatalog({ connected: false, symbols: [] });
            appLifecycleStore.setSnapshot((s) => ({
              ...s,
              application: { ...s.application, restorationStatus: 'empty', restorationError: null },
            }));
          }
          return next;
        });
        setChartMountState({ datasetKey: null, importId: null, status: 'idle', error: null });
        return;
      }

      if (mutation.kind === 'delete_symbol' && mutation.symbolName) {
        const targetSym = mutation.symbolName;
        setImportedDatasets((prev) => {
          const next: Record<string, Mt5ChartDatasetHandoff> = {};
          let symbolStillExists = false;
          for (const [k, v] of Object.entries(prev)) {
            if (v.symbol !== targetSym || (mutation.accountId && v.account_id !== mutation.accountId)) {
              next[k] = v;
              if (v.symbol === targetSym) {
                symbolStillExists = true;
              }
            }
          }
          if (!symbolStillExists) {
            void drawingsRepository.deleteDrawingsForSymbol(targetSym);
          }
          if (Object.keys(next).length === 0) {
            appLifecycleStore.setSnapshot((s) => ({
              ...s,
              application: { ...s.application, restorationStatus: 'empty', restorationError: null },
            }));
          }
          return next;
        });
        setSymbolCatalog((prev) => ({
          ...prev,
          symbols: prev.symbols.filter((s) => s.name !== targetSym),
        }));
        commitWatchlist((prev) => prev.filter((item) => item.symbol !== targetSym));
        setSlots((prev) =>
          prev.map((slot) => (slot.symbol === targetSym ? { ...slot, symbol: null } : slot))
        );
        setChartMountState({ datasetKey: null, importId: null, status: 'idle', error: null });
        return;
      }

      if (mutation.kind === 'delete_timeframe' && mutation.timeframeId) {
        const targetTf = mutation.timeframeId;
        setImportedDatasets((prev) => {
          const next: Record<string, Mt5ChartDatasetHandoff> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (v.timeframe !== targetTf || (mutation.accountId && v.account_id !== mutation.accountId)) {
              next[k] = v;
            }
          }
          setSlots((prevSlots) =>
            prevSlots.map((slot) =>
              slot.symbol && slot.timeframe === targetTf && !next[makeDatasetKey(slot.symbol, slot.timeframe)]
                ? { ...slot, symbol: null }
                : slot
            )
          );
          if (Object.keys(next).length === 0) {
            appLifecycleStore.setSnapshot((s) => ({
              ...s,
              application: { ...s.application, restorationStatus: 'empty', restorationError: null },
            }));
          }
          return next;
        });
        setChartMountState({ datasetKey: null, importId: null, status: 'idle', error: null });
      }
    },
    [commitWatchlist, setImportedDatasets, setSlots, setSymbolCatalog]
  );

  return {
    // Layout & Slots
    layoutType,
    layoutSizes,
    slots,
    visibleSlotCount,
    activeSlotIndex: effectiveActiveSlotIndex,
    activeSlot,
    sync,
    isLayoutUnlocked,
    setActiveSlotIndex,
    handleSelectLayout,
    handleUpdateLayoutSizes,
    handleToggleUnlockLayout,
    handleSelectTimeframe,
    handleSelectChartStyle,
    handleToggleSync,

    // Left Toolbar & Live Vela Drawing Actions
    selectedCursor,
    activeTool,
    lastSelectedByGroup,
    magnetMode,
    stayInDrawingMode,
    drawingsLocked,
    drawingsHidden,
    measureActive,
    showFavoritesBar,
    favoriteTools,
    externalShortcutHandlersRef,
    favoritesBarPos,
    setMagnetMode,
    setStayInDrawingMode,
    setDrawingsLocked,
    setDrawingsHidden,
    setShowFavoritesBar,
    setFavoritesBarPos,
    handleSelectCursor,
    handleSelectTool,
    handleToggleFavorite,
    handleToggleMeasureTool,
    handleToggleLockDrawings,
    handleToggleHideDrawings,
    handleRemoveAllDrawings,
    handleZoomIn,
    handleZoomOut,
    canZoomOut,
    pushZoomHistory,
    resolveLiveActiveChart,
    handleOpenNativeSettings,

    // Right Sidebar & Watchlist
    activeRightTab,
    rightPanelWidth,
    objectTreeSubTab,
    watchlistSymbols,
    pendingDeleteSymbol,
    setActiveRightTab,
    setRightPanelWidth,
    setObjectTreeSubTab,
    setPendingDeleteSymbol,
    handleToggleRightTab,
    handleConfirmDeleteWatchlist,
    handleSelectWatchlistSymbol,
    handleAddWatchlistSymbol,
    handleSelectSearchSymbol,
    activeChartInstance,
    setActiveChartInstance,
    handleChartHandleChange,

    // Footer & Replay
    timezone,
    setTimezone,
    isReplayMode,
    setIsReplayMode,
    isReplayPlaying,
    setIsReplayPlaying,
    isSelectingCutPoint,
    setIsSelectingCutPoint,
    replaySpeed,
    setReplaySpeed,
    replayAutoShift,
    setReplayAutoShift,
    replayTimestamp,
    setReplayTimestamp,

    // Capture & Settings
    captureSettings,
    setCaptureSettings,
    captureModalMode,
    setCaptureModalMode,
    chartSettings,
    setChartSettings: handleUpdateChartSettings,
    handleCommitChartSettings,
    registerNativeChartBridge,
    setActiveNativeCellId,
    activeChartHistoryId,
    canUndo: historyUiState.canUndo,
    canRedo: historyUiState.canRedo,
    handleUndo,
    handleRedo,
    applyVelaConfig,
    getActiveVelaConfig,
    resetViewOffsetRatio,
    handleSaveResetViewOffsetRatio,
    resetAllChartsView,
    recentColors,
    setRecentColors: handleUpdateRecentColors,
    customPresets,
    setCustomPresets: handleUpdateCustomPresets,

    // Modals, Notice & Toast Queue
    activeModal,
    setActiveModal,
    symbolSearchMode,
    symbolSearchInitialQuery,
    timeframeSearchInitialQuery,
    isLoadingCatalog,
    catalogError,
    openSymbolSearch,
    openTimeframeSearch,
    ensureSymbolCatalogLoaded,
    invalidateSymbolCatalog,
    searchSymbolCatalogInSqlite,
    workspaceNotice,
    toasts,
    pushToast,
    dismissToast,
    handleToastAction,
    showNotice,
    dismissNotice,

    // Verified Import Data Handoff, Startup Restoration, Refresh & Chart Engine Integration
    symbolCatalog,
    importedDatasets,
    hasActiveDataset,
    isRefreshing,
    autoRefreshState,
    handleRefreshChart,
    handleRefreshPair,
    cancelRefreshChart,
    restorationStatus,
    restorationError,
    chartRetryNonce,
    chartMountState,
    authoritativeDatasetLoader,
    getSlotDataset,
    retryWorkspaceRestoration,
    handleCompleteImportHandoff,
    recordVerifiedHandoff,
    handleChartLifecycleChange,
    retryChartInitialization,
    handleDataManagementMutation,
    handleTriggerTimezoneCalibration,
    applyWatchlistLiveQuotes,

    // Chart Handles for multi-engine replay coordination
    getAllChartHandles: useCallback(() => Array.from(chartHandlesRef.current.values()), []),
    getChartHandleBySlot: useCallback(
      (slotIndex: number) => chartHandlesRef.current.get(slotIndex) ?? null,
      []
    ),
    getActiveChartHandle: useCallback(
      () => chartHandlesRef.current.get(effectiveActiveSlotIndexRef.current) ?? null,
      []
    ),
  };
}
