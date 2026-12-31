import type {
  ActiveChartRestorationResult,
  Mt5ChartDatasetHandoff,
  Mt5DataAPI,
} from '../types/electron.d.ts';
import {
  applyHandoffToWorkspaceState,
  applyRestorationResultToWorkspaceState,
  makeDatasetKey,
  sanitizeRestorationErrorMessage,
  validateChartDatasetHandoff,
} from '../features/charting-workspace/import/importWizardLogic.ts';
import {
  getAutoRefreshStatusForStage,
  INITIAL_AUTO_REFRESH_STATE,
  isRefreshResponseStale,
  shouldStartAutoRefresh,
  type RefreshTriggerSource,
} from '../features/charting-workspace/state/refreshWorkflow.ts';
import {
  formatRefreshSuccessToast,
  mapRefreshErrorToToast,
  type WorkspaceToastInput,
} from '../features/charting-workspace/state/toastTypes.ts';
import type { TimeframeSwitchStage } from '../features/charting-workspace/state/refreshWorkflow.ts';
import {
  mapTimeframeSwitchErrorToToast,
  runTimeframeSwitchFlow,
  validateStandardTimeframe,
} from '../features/charting-workspace/state/timeframeWorkflow.ts';
import { resolveCustomTimeframeInfo } from '../features/charting-workspace/state/customTimeframes.ts';
import type {
  ChartSlotState,
  ChartStyle,
  LayoutType,
  WatchlistItem,
} from '../features/charting-workspace/types/workspace.ts';
import { hasPersistedCustomLayout } from '../features/charting-workspace/state/layoutPersistence.ts';
import { getSlotCountForLayout } from '../features/charting-workspace/state/workspaceDefaults.ts';
import {
  appLifecycleStore,
  AppLifecycleStore,
  type ChartOperationKind,
  type ChartOperationRecord,
  type ChartOperationStatus,
} from './appLifecycleStore.ts';

function resolveRestoredLayoutAndSlots(
  prevLayout: LayoutType,
  appliedLayout: LayoutType | undefined,
  slots: ChartSlotState[],
  handoff: Mt5ChartDatasetHandoff,
  primarySlotIdx: number
): { layoutType: LayoutType; slots: ChartSlotState[] } {
  // Never let a stale backend `layout_type` ('1') overwrite the user's locally persisted layout.
  const layoutType = hasPersistedCustomLayout()
    ? prevLayout
    : (appliedLayout ?? prevLayout);
  const maxSlots = getSlotCountForLayout(layoutType);
  if (maxSlots <= 1 || !handoff.symbol) {
    return { layoutType, slots };
  }
  const primaryStyle = slots[primarySlotIdx]?.chartStyle ?? slots[0]?.chartStyle ?? 'candles';
  const nextSlots = slots.map((slot, idx) =>
    idx < maxSlots && !slot.symbol
      ? {
          ...slot,
          symbol: handoff.symbol,
          timeframe: handoff.timeframe,
          chartStyle: slot.chartStyle || primaryStyle,
        }
      : slot
  );
  return { layoutType, slots: nextSlots };
}

function resolveRefreshTimeframe(
  handoff: Mt5ChartDatasetHandoff,
  requestedTimeframe?: string
): { targetTimeframe: string; refreshTimeframe: string; isCustom: boolean } {
  const targetTimeframe = (requestedTimeframe ?? handoff.timeframe).trim();
  const handoffSource =
    typeof handoff.source_timeframe === 'string' ? handoff.source_timeframe.trim() : '';
  const customInfo = resolveCustomTimeframeInfo(targetTimeframe);
  if (customInfo.isCustom) {
    return {
      targetTimeframe,
      refreshTimeframe: handoffSource || customInfo.sourceTimeframe || targetTimeframe,
      isCustom: true,
    };
  }
  if (handoffSource && handoffSource !== targetTimeframe) {
    return { targetTimeframe, refreshTimeframe: handoffSource, isCustom: true };
  }
  return { targetTimeframe, refreshTimeframe: targetTimeframe, isCustom: false };
}

async function resolveRefreshedHandoff(
  api: Mt5DataAPI,
  symbol: string,
  targetTimeframe: string,
  isCustom: boolean,
  rawHandoff: Mt5ChartDatasetHandoff | null | undefined
): Promise<Mt5ChartDatasetHandoff | null> {
  if (!isCustom) {
    return rawHandoff ?? null;
  }
  if (typeof api.loadTimeframeDataset !== 'function') {
    return null;
  }
  const reloaded = await api.loadTimeframeDataset({ symbol, timeframe: targetTimeframe });
  if (reloaded?.ok && reloaded.status === 'ready' && reloaded.handoff) {
    return reloaded.handoff;
  }
  return null;
}

function defaultMergeWatchlist(
  prev: WatchlistItem[],
  handoff: Mt5ChartDatasetHandoff
): WatchlistItem[] {
  const sym = handoff.symbol?.trim();
  if (!sym) return prev;
  if (prev.some((w) => w.symbol === sym)) return prev;
  return [
    ...prev,
    {
      symbol: sym,
      description:
        typeof handoff.symbol_metadata?.description === 'string'
          ? handoff.symbol_metadata.description
          : '',
      bid: '—',
      ask: '—',
      spread: 0,
    },
  ];
}

export interface ChartOperationCoordinatorDeps {
  store?: AppLifecycleStore;
  getMt5DataAPI?: () => Mt5DataAPI | undefined;
  onToast?: (toast: WorkspaceToastInput) => void;
  onWatchlistCommitted?: (updater: (prev: WatchlistItem[]) => WatchlistItem[]) => void;
  mergeWatchlist?: (prev: WatchlistItem[], handoff: Mt5ChartDatasetHandoff) => WatchlistItem[];
  onDatasetApplied?: (handoff: Mt5ChartDatasetHandoff, mode: 'restore' | 'local' | 'import' | 'refresh') => void;
  getChartMountState?: () => { datasetKey: string | null; status: string } | null;
  log?: {
    debug?: (cat: string, msg: string) => void;
    info?: (cat: string, msg: string) => void;
    warn?: (cat: string, msg: string) => void;
    error?: (cat: string, msg: string) => void;
  };
}

export interface ActivateChartInput {
  symbol: string;
  timeframe: string;
  slotIndex: number;
  targetSlotIndices?: number[];
  chartStyle: ChartStyle;
  addToWatchlist: boolean;
  allowSymbolChange: boolean;
}

export interface RefreshOverrideInput {
  symbol: string;
  timeframe: string;
  handoff: Mt5ChartDatasetHandoff;
}

function createOperationId(prefix: string): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

export class ChartOperationCoordinator {
  private readonly store: AppLifecycleStore;
  private deps: ChartOperationCoordinatorDeps;
  private inFlightRestore: { epoch: number; promise: Promise<ActiveChartRestorationResult | null> } | null = null;
  private activeSwitchBridgeId: string | null = null;
  private activeRefreshBridgeId: string | null = null;
  private readonly inFlightPairRefreshes = new Map<string, Promise<boolean>>();

  constructor(deps: ChartOperationCoordinatorDeps = {}) {
    this.store = deps.store ?? appLifecycleStore;
    this.deps = deps;
  }

  configure(deps: ChartOperationCoordinatorDeps): void {
    this.deps = { ...this.deps, ...deps };
  }

  getStore(): AppLifecycleStore {
    return this.store;
  }

  private getApi(): Mt5DataAPI | undefined {
    if (this.deps.getMt5DataAPI) {
      return this.deps.getMt5DataAPI();
    }
    return typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
  }

  private createRecord(
    id: string,
    kind: ChartOperationKind,
    epoch: number,
    symbol: string | null,
    timeframe: string | null,
    slotIndex: number | null
  ): ChartOperationRecord {
    return {
      id,
      kind,
      epoch,
      status: 'running',
      symbol,
      timeframe,
      slotIndex,
      startedAtMs: Date.now(),
      finishedAtMs: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  private finishOperation(
    opId: string,
    status: Extract<ChartOperationStatus, 'succeeded' | 'failed' | 'cancelled' | 'superseded'>,
    error?: { code?: string | null; message?: string | null }
  ): void {
    this.store.setSnapshot((prev) => {
      const existing = prev.operations.byId[opId];
      if (!existing) return prev;
      if (existing.status === 'superseded' && status !== 'superseded') {
        return prev;
      }
      const nextById = {
        ...prev.operations.byId,
        [opId]: {
          ...existing,
          status,
          finishedAtMs: existing.finishedAtMs ?? Date.now(),
          errorCode: error?.code ?? existing.errorCode,
          errorMessage: error?.message ?? existing.errorMessage,
        },
      };
      const shouldClearAutoRefresh =
        (status === 'failed' || status === 'cancelled') &&
        (prev.operations.activeChartOpId === opId || prev.operations.activeRefreshOpId === opId);
      return {
        ...prev,
        operations: {
          ...prev.operations,
          activeChartOpId: prev.operations.activeChartOpId === opId ? null : prev.operations.activeChartOpId,
          activeRefreshOpId: prev.operations.activeRefreshOpId === opId ? null : prev.operations.activeRefreshOpId,
          isRefreshing: prev.operations.activeRefreshOpId === opId ? false : prev.operations.isRefreshing,
          autoRefreshState: shouldClearAutoRefresh
            ? { ...INITIAL_AUTO_REFRESH_STATE }
            : prev.operations.autoRefreshState,
          byId: nextById,
        },
      };
    });
  }

  private supersedeActiveOperations(includeRestore = true): void {
    const api = this.getApi();
    const obsoleteSwitchId = this.activeSwitchBridgeId;
    if (obsoleteSwitchId) {
      this.activeSwitchBridgeId = null;
      if (typeof api?.cancelTimeframeSwitch === 'function') {
        void api.cancelTimeframeSwitch(obsoleteSwitchId).catch(() => {});
      }
    }
    const obsoleteRefreshId = this.activeRefreshBridgeId;
    if (obsoleteRefreshId) {
      this.activeRefreshBridgeId = null;
      if (typeof api?.cancelRefresh === 'function') {
        void api.cancelRefresh(obsoleteRefreshId).catch(() => {});
      }
    }

    const now = Date.now();
    this.store.setSnapshot((prev) => {
      const nextById: Record<string, ChartOperationRecord> = { ...prev.operations.byId };
      let changed = false;
      for (const [id, op] of Object.entries(nextById)) {
        if (op.status !== 'queued' && op.status !== 'running') continue;
        if (!includeRestore && op.kind === 'restore') continue;
        nextById[id] = {
          ...op,
          status: 'superseded',
          finishedAtMs: now,
        };
        changed = true;
      }
      if (!changed && !prev.operations.activeChartOpId && !prev.operations.activeRefreshOpId) {
        return prev;
      }
      return {
        ...prev,
        operations: {
          ...prev.operations,
          activeChartOpId: null,
          activeRefreshOpId: null,
          isRefreshing: false,
          byId: nextById,
        },
      };
    });

    if (includeRestore) {
      this.inFlightRestore = null;
    }
  }

  private commitWatchlistUpdate(updater: (prev: WatchlistItem[]) => WatchlistItem[]): void {
    if (this.deps.onWatchlistCommitted) {
      this.deps.onWatchlistCommitted(updater);
      return;
    }
    this.store.setSnapshot((prev) => ({
      ...prev,
      workspace: {
        ...prev.workspace,
        watchlist: updater(prev.workspace.watchlist),
      },
    }));
  }

  /**
   * Single-flight startup / workspace restoration.
   * Coalesces concurrent callers and rejects stale results if a newer user action incremented the epoch.
   */
  async restoreWorkspace(options: { force?: boolean; markRestoring?: boolean } = {}): Promise<ActiveChartRestorationResult | null> {
    const force = Boolean(options.force);
    const snap = this.store.getSnapshot();

    if (!force) {
      if (this.inFlightRestore && this.inFlightRestore.epoch === snap.operations.epoch) {
        return this.inFlightRestore.promise;
      }
      if (snap.application.restorationStatus === 'restored' || snap.application.restorationStatus === 'empty') {
        return snap.application.restorationResult;
      }
    }

    const api = this.getApi();
    if (!api || typeof api.restoreActiveChart !== 'function') {
      return null;
    }

    if (force) {
      this.supersedeActiveOperations(true);
    }

    const opId = createOperationId('op_restore');
    let opEpoch = 0;

    this.store.setSnapshot((prev) => {
      opEpoch = force ? prev.operations.epoch + 1 : prev.operations.epoch;
      return {
        ...prev,
        application: {
          ...prev.application,
          restorationStatus:
            options.markRestoring !== false || prev.application.restorationStatus === 'idle'
              ? 'restoring'
              : prev.application.restorationStatus,
          restorationError: force ? null : prev.application.restorationError,
        },
        operations: {
          ...prev.operations,
          epoch: opEpoch,
          activeChartOpId: opId,
          autoRefreshTriggeredForEntry: force ? false : prev.operations.autoRefreshTriggeredForEntry,
          byId: {
            ...prev.operations.byId,
            [opId]: this.createRecord(opId, 'restore', opEpoch, null, null, null),
          },
        },
      };
    });

    const promise = (async (): Promise<ActiveChartRestorationResult | null> => {
      try {
        const res = await api.restoreActiveChart();
        const latest = this.store.getSnapshot();
        if (latest.operations.epoch !== opEpoch || latest.operations.byId[opId]?.status === 'superseded') {
          this.finishOperation(opId, 'superseded');
          return res;
        }

        const applied = applyRestorationResultToWorkspaceState(
          {
            slots: latest.workspace.slots,
            activeSlotIndex: latest.workspace.activeSlotIndex,
            sync: latest.workspace.sync,
            symbolCatalog: latest.workspace.symbolCatalog,
            importedDatasets: latest.workspace.importedDatasets,
          },
          res
        );

        if (applied.status === 'restored' && res?.handoff) {
          const handoff = res.handoff;
          const slotIdx = applied.activeSlotIndex ?? latest.workspace.activeSlotIndex;
          const committedTarget = {
            symbol: handoff.symbol,
            timeframe: handoff.timeframe,
            slotIndex: slotIdx,
          };

          this.store.setSnapshot((prev) => {
            if (prev.operations.epoch !== opEpoch) return prev;
            const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
            const nextWatchlist = this.deps.onWatchlistCommitted
              ? prev.workspace.watchlist
              : mergeFn(prev.workspace.watchlist, handoff);
            const restoredLayout = resolveRestoredLayoutAndSlots(
              prev.workspace.layoutType,
              applied.layoutType,
              applied.next.slots,
              handoff,
              slotIdx
            );
            return {
              ...prev,
              application: {
                ...prev.application,
                restorationStatus: 'restored',
                restorationError: null,
                restorationResult: res,
              },
              workspace: {
                ...prev.workspace,
                activeAccountId: handoff.account_id || prev.workspace.activeAccountId,
                desiredChart: committedTarget,
                committedChart: committedTarget,
                slots: restoredLayout.slots,
                symbolCatalog: applied.next.symbolCatalog,
                importedDatasets: applied.next.importedDatasets,
                watchlist: nextWatchlist,
                layoutType: restoredLayout.layoutType,
                layoutSizes: applied.layoutSizes
                  ? { ...prev.workspace.layoutSizes, ...applied.layoutSizes }
                  : prev.workspace.layoutSizes,
                sync: applied.syncPatch ? { ...prev.workspace.sync, ...applied.syncPatch } : prev.workspace.sync,
                activeSlotIndex: slotIdx,
              },
            };
          });
          if (this.deps.onWatchlistCommitted) {
            const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
            this.deps.onWatchlistCommitted((prev) => mergeFn(prev, handoff));
          }
          this.deps.onDatasetApplied?.(handoff, 'restore');
          this.finishOperation(opId, 'succeeded');
          if ((handoff.is_empty || handoff.bar_count <= 0) && handoff.symbol && handoff.timeframe) {
            const chartStyle = this.store.getSnapshot().workspace.slots[slotIdx]?.chartStyle ?? 'candles';
            void this.activateChart({
              symbol: handoff.symbol,
              timeframe: handoff.timeframe,
              slotIndex: slotIdx,
              chartStyle,
              addToWatchlist: false,
              allowSymbolChange: true,
            });
          }
        } else if (applied.status === 'empty') {
          this.store.setSnapshot((prev) => {
            if (prev.operations.epoch !== opEpoch) return prev;
            return {
              ...prev,
              application: {
                ...prev.application,
                restorationStatus: 'empty',
                restorationError: null,
                restorationResult: res,
              },
              workspace: {
                ...prev.workspace,
                symbolCatalog: applied.next.symbolCatalog ?? prev.workspace.symbolCatalog,
              },
            };
          });
          this.finishOperation(opId, 'succeeded');
        } else {
          const code = applied.errorCode || 'RESTORATION_FAILED';
          const message = applied.errorMessage || sanitizeRestorationErrorMessage(code);
          this.store.setSnapshot((prev) => {
            if (prev.operations.epoch !== opEpoch) return prev;
            return {
              ...prev,
              application: {
                ...prev.application,
                restorationStatus: 'error',
                restorationError: {
                  code,
                  message,
                  recoverable: applied.recoverable !== false,
                },
                restorationResult: res,
              },
            };
          });
          this.finishOperation(opId, 'failed', { code, message });
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const latest = this.store.getSnapshot();
        if (latest.operations.epoch !== opEpoch || latest.operations.byId[opId]?.status === 'superseded') {
          this.finishOperation(opId, 'superseded');
          return null;
        }
        const message = sanitizeRestorationErrorMessage('RESTORATION_IPC_FAILED', msg);
        this.store.setSnapshot((prev) => {
          if (prev.operations.epoch !== opEpoch) return prev;
          return {
            ...prev,
            application: {
              ...prev.application,
              restorationStatus: 'error',
              restorationError: {
                code: 'RESTORATION_IPC_FAILED',
                message,
                recoverable: true,
              },
              restorationResult: {
                ok: false,
                status: 'error',
                error_code: 'RESTORATION_IPC_FAILED',
                error_message: msg,
                recoverable: true,
                data_preserved: true,
              },
            },
          };
        });
        this.finishOperation(opId, 'failed', { code: 'RESTORATION_IPC_FAILED', message });
        return null;
      } finally {
        if (this.inFlightRestore?.epoch === opEpoch) {
          this.inFlightRestore = null;
        }
      }
    })();

    this.inFlightRestore = { epoch: opEpoch, promise };
    return promise;
  }

  invalidateRestoration(options: { resetSlots?: boolean } = {}): void {
    this.supersedeActiveOperations(true);
    this.store.setSnapshot((prev) => ({
      ...prev,
      application: {
        ...prev.application,
        restorationStatus: 'idle',
        restorationError: null,
        restorationResult: null,
      },
      workspace: options.resetSlots
        ? {
            ...prev.workspace,
            desiredChart: null,
            committedChart: null,
          }
        : prev.workspace,
      operations: {
        ...prev.operations,
        epoch: prev.operations.epoch + 1,
        autoRefreshTriggeredForEntry: false,
        autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
      },
    }));
  }

  syncRestoredHandoff(handoff: Mt5ChartDatasetHandoff): void {
    this.store.setSnapshot((prev) => {
      if (prev.application.restorationStatus !== 'restored' || !prev.application.restorationResult) {
        return prev;
      }
      return {
        ...prev,
        application: {
          ...prev.application,
          restorationResult: {
            ...prev.application.restorationResult,
            handoff,
          },
        },
      };
    });
  }

  /**
   * Seeds the store from an externally provided restoration snapshot only when the store
   * is completely idle at epoch 0 (used by isolated SSR/component tests without AppProvider).
   */
  seedRestorationIfIdle(
    restoration?: {
      status: 'idle' | 'restoring' | 'restored' | 'empty' | 'error';
      result: ActiveChartRestorationResult | null;
    } | null
  ): void {
    if (!restoration || restoration.status !== 'restored' || !restoration.result) {
      return;
    }
    const snap = this.store.getSnapshot();
    if (snap.application.restorationStatus !== 'idle' || snap.operations.epoch !== 0) {
      return;
    }
    const applied = applyRestorationResultToWorkspaceState(
      {
        slots: snap.workspace.slots,
        activeSlotIndex: snap.workspace.activeSlotIndex,
        sync: snap.workspace.sync,
        symbolCatalog: snap.workspace.symbolCatalog,
        importedDatasets: snap.workspace.importedDatasets,
      },
      restoration.result
    );
    if (applied.status !== 'restored' || !restoration.result.handoff) {
      return;
    }
    const handoff = restoration.result.handoff;
    const slotIdx = applied.activeSlotIndex ?? snap.workspace.activeSlotIndex;
    const committedTarget = {
      symbol: handoff.symbol,
      timeframe: handoff.timeframe,
      slotIndex: slotIdx,
    };
    this.store.setSnapshot((prev) => {
      if (prev.application.restorationStatus !== 'idle' || prev.operations.epoch !== 0) {
        return prev;
      }
      const restoredLayout = resolveRestoredLayoutAndSlots(
        prev.workspace.layoutType,
        applied.layoutType,
        applied.next.slots,
        handoff,
        slotIdx
      );
      return {
        ...prev,
        application: {
          ...prev.application,
          restorationStatus: 'restored',
          restorationError: null,
          restorationResult: restoration.result,
        },
        workspace: {
          ...prev.workspace,
          activeAccountId: handoff.account_id || prev.workspace.activeAccountId,
          desiredChart: committedTarget,
          committedChart: committedTarget,
          slots: restoredLayout.slots,
          symbolCatalog: applied.next.symbolCatalog,
          importedDatasets: applied.next.importedDatasets,
          layoutType: restoredLayout.layoutType,
          layoutSizes: applied.layoutSizes
            ? { ...prev.workspace.layoutSizes, ...applied.layoutSizes }
            : prev.workspace.layoutSizes,
          sync: applied.syncPatch ? { ...prev.workspace.sync, ...applied.syncPatch } : prev.workspace.sync,
          activeSlotIndex: slotIdx,
        },
      };
    });
  }

  /**
   * Coordinates symbol activation, timeframe switching, and missing-dataset import.
   * Captures `opEpoch` at start and preserves `committedChart` on failure or cancellation.
   */
  async activateChart(
    input: ActivateChartInput
  ): Promise<{ status: 'switched_local' | 'switched_import' | 'stale' | 'cancelled' | 'error'; handoff?: Mt5ChartDatasetHandoff }> {
    const cleanSymbol = input.symbol.trim();
    const validation = validateStandardTimeframe(input.timeframe);
    if (!validation.valid || !validation.canonicalId) {
      this.deps.onToast?.(
        mapTimeframeSwitchErrorToToast({
          errorCode: validation.errorCode || 'INVALID_TIMEFRAME',
          errorMessage: validation.errorMessage,
          timeframe: input.timeframe,
        })
      );
      return { status: 'error' };
    }
    const nextTf = validation.canonicalId;

    this.supersedeActiveOperations(true);

    const opId = createOperationId('op_activate');
    const targetSlotIndices = input.targetSlotIndices ?? [input.slotIndex];
    let opEpoch = 0;

    this.deps.log?.info?.(
      'TimeframeSwitch',
      `[TimeframeSwitch] Operation ${opId} started: slot=${input.slotIndex}, symbol=${cleanSymbol}, timeframe=${nextTf}, targetSlots=[${targetSlotIndices.join(', ')}]`
    );

    this.store.setSnapshot((prev) => {
      opEpoch = prev.operations.epoch + 1;
      return {
        ...prev,
        workspace: {
          ...prev.workspace,
          desiredChart: {
            symbol: cleanSymbol,
            timeframe: nextTf,
            slotIndex: input.slotIndex,
          },
        },
        operations: {
          ...prev.operations,
          epoch: opEpoch,
          activeChartOpId: opId,
          autoRefreshTriggeredForEntry: true,
          autoRefreshState: {
            active: true,
            status: 'loading_cached_data',
            stage: 'loading_cached_data',
            message: 'Loading cached data...',
            symbol: cleanSymbol,
            timeframe: nextTf,
            refreshId: null,
            awaitingImportId: null,
            targetSlotIndex: input.slotIndex,
            targetSlotIndices,
            progress: null,
          },
          byId: {
            ...prev.operations.byId,
            [opId]: this.createRecord(opId, 'activate_chart', opEpoch, cleanSymbol, nextTf, input.slotIndex),
          },
        },
      };
    });

    const isStale = (): boolean => {
      const latest = this.store.getSnapshot();
      return (
        latest.operations.epoch !== opEpoch ||
        latest.operations.byId[opId]?.status === 'superseded'
      );
    };

    const result = await runTimeframeSwitchFlow(
      {
        mt5DataAPI: this.getApi(),
        getInMemoryHandoff: (sym, tf) => {
          const candidate = this.store.getSnapshot().workspace.importedDatasets[makeDatasetKey(sym, tf)];
          return validateChartDatasetHandoff(candidate) ? candidate : null;
        },
        isStale,
        onOverlayUpdate: (overlay) => {
          if (isStale()) return;
          this.store.setSnapshot((prev) => ({
            ...prev,
            operations: {
              ...prev.operations,
              autoRefreshState: {
                active: overlay.active,
                status: overlay.status,
                stage:
                  overlay.stage ??
                  (typeof overlay.status === 'string' && overlay.status.includes('_')
                    ? (overlay.status as TimeframeSwitchStage)
                    : undefined),
                message: overlay.message,
                symbol: overlay.symbol,
                timeframe: overlay.timeframe,
                refreshId: overlay.switchId,
                awaitingImportId: overlay.awaitingImportId,
                targetSlotIndex: input.slotIndex,
                targetSlotIndices,
                progress: (overlay as { progress?: number })?.progress ?? null,
              },
            },
          }));
        },
        onClearOverlay: () => {
          if (isStale()) return;
          this.store.setSnapshot((prev) => ({
            ...prev,
            operations: {
              ...prev.operations,
              autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
            },
          }));
        },
        onTrackActiveSwitchId: (sid) => {
          if (!isStale()) {
            this.activeSwitchBridgeId = sid;
          }
        },
        onApplyVerifiedHandoff: (handoff, mode) => {
          if (isStale()) return;
          const dsKey = makeDatasetKey(handoff.symbol, handoff.timeframe);
          this.store.setSnapshot((prev) => {
            if (prev.operations.epoch !== opEpoch) return prev;
            const nextSlots = prev.workspace.slots.map((slot, idx) => {
              if (idx === input.slotIndex) {
                return {
                  ...slot,
                  symbol: handoff.symbol,
                  timeframe: handoff.timeframe,
                };
              }
              const nextSym = prev.workspace.sync.symbol ? handoff.symbol : slot.symbol;
              const nextTf =
                prev.workspace.sync.interval && (slot.symbol === handoff.symbol || prev.workspace.sync.symbol)
                  ? handoff.timeframe
                  : slot.timeframe;
              if (nextSym === slot.symbol && nextTf === slot.timeframe) {
                return slot;
              }
              return { ...slot, symbol: nextSym, timeframe: nextTf };
            });

            const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
            const nextWatchlist =
              !this.deps.onWatchlistCommitted &&
              (input.addToWatchlist || prev.workspace.watchlist.some((w) => w.symbol === handoff.symbol))
                ? mergeFn(prev.workspace.watchlist, handoff)
                : prev.workspace.watchlist;

            const committedTarget = {
              symbol: handoff.symbol,
              timeframe: handoff.timeframe,
              slotIndex: input.slotIndex,
            };

            return {
              ...prev,
              application: {
                ...prev.application,
                restorationStatus: 'restored',
                restorationError: null,
                restorationResult:
                  prev.application.restorationResult && prev.application.restorationStatus === 'restored'
                    ? { ...prev.application.restorationResult, handoff }
                    : prev.application.restorationResult,
              },
              workspace: {
                ...prev.workspace,
                activeAccountId: handoff.account_id || prev.workspace.activeAccountId,
                committedChart: committedTarget,
                desiredChart: committedTarget,
                slots: nextSlots,
                importedDatasets: {
                  ...prev.workspace.importedDatasets,
                  [dsKey]: handoff,
                },
                watchlist: nextWatchlist,
              },
            };
          });

          if (this.deps.onWatchlistCommitted) {
            const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
            this.commitWatchlistUpdate((prev) => {
              if (input.addToWatchlist || prev.some((w) => w.symbol === handoff.symbol)) {
                return mergeFn(prev, handoff);
              }
              return prev;
            });
          }
          this.deps.onDatasetApplied?.(handoff, mode === 'import' ? 'import' : 'local');
        },
        onVerifyAndRefresh: async (handoff) => {
          if (isStale()) return null;
          const api = this.getApi();
          if (!api || typeof api.refreshChartData !== 'function') {
            this.deps.log?.warn?.(
              'TimeframeSwitch',
              '[TimeframeSwitch] MT5 refreshChartData API unavailable; skipping verification'
            );
            return null;
          }
          const { targetTimeframe, refreshTimeframe, isCustom } = resolveRefreshTimeframe(handoff);
          const refOpId = createOperationId('ref_tf');
          this.deps.log?.info?.(
            'TimeframeSwitch',
            `[TimeframeSwitch] MT5 verification started: [${refOpId}] for ${handoff.symbol} (${targetTimeframe}${isCustom ? ` via ${refreshTimeframe}` : ''})`
          );

          try {
            const resp = await api.refreshChartData({
              refreshId: refOpId,
              accountId: handoff.account_id,
              terminalId: handoff.terminal_id,
              login: handoff.login,
              server: handoff.server,
              symbol: handoff.symbol,
              timeframe: refreshTimeframe,
            });

            if (isStale()) {
              this.deps.log?.info?.(
                'TimeframeSwitch',
                `[TimeframeSwitch] MT5 verification [${refOpId}] superseded/stale.`
              );
              return null;
            }

            if (!resp.ok || resp.type !== 'success' || !resp.result) {
              this.deps.log?.warn?.(
                'TimeframeSwitch',
                `[TimeframeSwitch] MT5 verification returned non-success: ${resp.ok ? resp.type : resp.error_message}`
              );
              return null;
            }

            const outcome = resp.result;
            this.deps.log?.info?.(
              'TimeframeSwitch',
              `[TimeframeSwitch] MT5 verification finished: updated=${outcome.updated}, added_bars=${outcome.added_bars ?? 0}`
            );

            if (!outcome.updated) {
              return null;
            }

            const resolvedHandoff = await resolveRefreshedHandoff(
              api,
              handoff.symbol,
              targetTimeframe,
              isCustom,
              outcome.handoff
            );
            if (isStale()) return null;

            if (
              !resolvedHandoff ||
              !validateChartDatasetHandoff(resolvedHandoff) ||
              resolvedHandoff.symbol !== handoff.symbol ||
              resolvedHandoff.timeframe !== targetTimeframe
            ) {
              return null;
            }

            return resolvedHandoff;
          } catch (err) {
            this.deps.log?.warn?.('TimeframeSwitch', `[TimeframeSwitch] MT5 verification error: ${String(err)}`);
            return null;
          }
        },
        onTriggerPostSwitchRefresh: (handoff) => {
          if (isStale()) return;
          void this.refreshChart('switch', {
            symbol: handoff.symbol,
            timeframe: handoff.timeframe,
            handoff,
          });
        },
        onErrorToast: (toast) => {
          if (!isStale()) {
            this.deps.onToast?.(toast);
          }
        },
        log: this.deps.log,
      },
      {
        symbol: cleanSymbol,
        timeframe: nextTf,
        slotIndex: input.slotIndex,
        chartStyle: input.chartStyle,
      }
    );

    this.deps.log?.info?.('TimeframeSwitch', `[TimeframeSwitch] Operation ${opId} completed: status=${result.status}`);

    if (result.status === 'stale' || isStale()) {
      this.finishOperation(opId, 'superseded');
      return { status: 'stale' };
    }

    if (result.status === 'cancelled') {
      this.finishOperation(opId, 'cancelled', { code: 'TIMEFRAME_SWITCH_CANCELLED', message: 'Cancelled' });
      return result;
    }

    if (result.status === 'error') {
      this.finishOperation(opId, 'failed', { code: 'TIMEFRAME_SWITCH_FAILED', message: 'Activation failed' });
      return result;
    }

    this.clearAutoRefreshOverlay();
    this.finishOperation(opId, 'succeeded');
    return result;
  }

  /**
   * Applies a verified handoff produced by the manual MT5 Bridge Wizard.
   */
  applyImportHandoff(handoff: Mt5ChartDatasetHandoff): boolean {
    if (!validateChartDatasetHandoff(handoff)) {
      return false;
    }
    this.supersedeActiveOperations(true);

    const opId = createOperationId('op_handoff');
    this.store.setSnapshot((prev) => {
      const nextEpoch = prev.operations.epoch + 1;
      const appliedState = applyHandoffToWorkspaceState(
        {
          slots: prev.workspace.slots,
          activeSlotIndex: prev.workspace.activeSlotIndex,
          sync: prev.workspace.sync,
          symbolCatalog: prev.workspace.symbolCatalog,
          importedDatasets: prev.workspace.importedDatasets,
        },
        handoff
      );
      const committedTarget = {
        symbol: handoff.symbol,
        timeframe: handoff.timeframe,
        slotIndex: prev.workspace.activeSlotIndex,
      };
      const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
      const nextWatchlist = this.deps.onWatchlistCommitted
        ? prev.workspace.watchlist
        : mergeFn(prev.workspace.watchlist, handoff);

      return {
        ...prev,
        application: {
          ...prev.application,
          restorationStatus: 'restored',
          restorationError: null,
          restorationResult:
            prev.application.restorationResult && prev.application.restorationStatus === 'restored'
              ? { ...prev.application.restorationResult, handoff }
              : prev.application.restorationResult,
        },
        workspace: {
          ...prev.workspace,
          activeAccountId: handoff.account_id || prev.workspace.activeAccountId,
          desiredChart: committedTarget,
          committedChart: committedTarget,
          slots: appliedState.next.slots,
          symbolCatalog: appliedState.next.symbolCatalog,
          importedDatasets: appliedState.next.importedDatasets,
          watchlist: nextWatchlist,
        },
        operations: {
          ...prev.operations,
          epoch: nextEpoch,
          autoRefreshTriggeredForEntry: true,
          autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
          byId: {
            ...prev.operations.byId,
            [opId]: {
              ...this.createRecord(
                opId,
                'import_handoff',
                nextEpoch,
                handoff.symbol,
                handoff.timeframe,
                prev.workspace.activeSlotIndex
              ),
              status: 'succeeded',
              finishedAtMs: Date.now(),
            },
          },
        },
      };
    });

    if (this.deps.onWatchlistCommitted) {
      const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
      this.deps.onWatchlistCommitted((prev) => mergeFn(prev, handoff));
    }
    this.deps.onDatasetApplied?.(handoff, 'import');
    return true;
  }

  /**
   * Coordinates manual, automatic, and post-switch chart refresh.
   * Auto-refresh is gated on completed restoration/activation and never races an active chart activation.
   */
  async refreshChart(source: RefreshTriggerSource, override?: RefreshOverrideInput): Promise<void> {
    const snap = this.store.getSnapshot();
    const targetSlotIndex = snap.workspace.activeSlotIndex;
    const targetSlot = snap.workspace.slots[targetSlotIndex];
    const targetSymbol = (override?.symbol ?? targetSlot?.symbol ?? '').trim();
    const targetTimeframe = (override?.timeframe ?? targetSlot?.timeframe ?? '').trim();

    if (source === 'auto') {
      if (snap.operations.activeChartOpId !== null) {
        return;
      }
      const dsKey = targetSymbol && targetTimeframe ? makeDatasetKey(targetSymbol, targetTimeframe) : '';
      const candidateHandoff = dsKey ? snap.workspace.importedDatasets[dsKey] ?? null : null;
      const eligible = shouldStartAutoRefresh({
        restorationStatus:
          snap.application.restorationStatus === 'idle' ? 'restoring' : snap.application.restorationStatus,
        activeSlot: targetSlot,
        handoff: candidateHandoff,
        isRefreshing: snap.operations.isRefreshing,
        alreadyTriggeredForEntry: snap.operations.autoRefreshTriggeredForEntry,
      });
      if (!eligible) {
        return;
      }
    }

    if (source === 'manual' || source === 'switch') {
      const obsoleteRefreshId = this.activeRefreshBridgeId;
      if (obsoleteRefreshId) {
        this.activeRefreshBridgeId = null;
        const api = this.getApi();
        if (typeof api?.cancelRefresh === 'function') {
          void api.cancelRefresh(obsoleteRefreshId).catch(() => {});
        }
      }
      // Do not launch a refresh if a chart activation is currently running.
      if (snap.operations.activeChartOpId !== null && source === 'manual') {
        return;
      }
    }

    if (!targetSymbol || !targetTimeframe) {
      if (source === 'auto') {
        this.store.setSnapshot((prev) => ({
          ...prev,
          operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
        }));
      } else if (source === 'manual') {
        this.deps.onToast?.(
          mapRefreshErrorToToast({
            errorCode: 'DATABASE_NOT_READY',
            errorMessage: 'No active chart symbol is loaded.',
          })
        );
      }
      return;
    }

    const dsKey = makeDatasetKey(targetSymbol, targetTimeframe);
    const datasetHandoff = override?.handoff ?? snap.workspace.importedDatasets[dsKey] ?? null;
    if (!datasetHandoff || !validateChartDatasetHandoff(datasetHandoff)) {
      if (source === 'auto') {
        this.store.setSnapshot((prev) => ({
          ...prev,
          operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
        }));
      } else if (source === 'manual') {
        this.deps.onToast?.(
          mapRefreshErrorToToast({
            errorCode: 'DATABASE_NOT_READY',
            errorMessage: `No verified stored dataset is loaded for ${targetSymbol} (${targetTimeframe}).`,
            symbol: targetSymbol,
            timeframe: targetTimeframe,
          })
        );
      }
      return;
    }

    const api = this.getApi();
    if (!api || typeof api.refreshChartData !== 'function') {
      if (source === 'auto') {
        this.store.setSnapshot((prev) => ({
          ...prev,
          operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
        }));
      } else if (source !== 'switch') {
        this.deps.onToast?.(
          mapRefreshErrorToToast({
            errorCode: 'MT5_TERMINAL_UNAVAILABLE',
            errorMessage: 'Desktop MT5 data bridge is unavailable in this environment.',
            symbol: targetSymbol,
            timeframe: targetTimeframe,
          })
        );
      }
      return;
    }

    const refreshId = createOperationId('ref');
    const opKind: ChartOperationKind =
      source === 'auto' ? 'refresh_auto' : source === 'switch' ? 'refresh_switch' : 'refresh_manual';
    const capturedEpoch = snap.operations.epoch;
    const targetSnapshot = {
      epoch: capturedEpoch,
      slotIndex: targetSlotIndex,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
    };

    this.activeRefreshBridgeId = refreshId;
    this.store.setSnapshot((prev) => ({
      ...prev,
      operations: {
        ...prev.operations,
        activeRefreshOpId: refreshId,
        isRefreshing: true,
        autoRefreshTriggeredForEntry:
          source === 'auto' ? true : prev.operations.autoRefreshTriggeredForEntry,
        autoRefreshState:
          source === 'auto'
            ? {
                active: true,
                status: 'checking',
                message: 'Checking for updates...',
                symbol: targetSymbol,
                timeframe: targetTimeframe,
                refreshId,
                awaitingImportId: null,
              }
            : prev.operations.autoRefreshState,
        byId: {
          ...prev.operations.byId,
          [refreshId]: this.createRecord(
            refreshId,
            opKind,
            capturedEpoch,
            targetSymbol,
            targetTimeframe,
            targetSlotIndex
          ),
        },
      },
    }));

    const isStale = (): boolean => {
      const live = this.store.getSnapshot();
      return (
        live.operations.byId[refreshId]?.status === 'superseded' ||
        isRefreshResponseStale(targetSnapshot, {
          epoch: live.operations.epoch,
          slots: live.workspace.slots,
        })
      );
    };

    let transitionedToAwaitingChart = false;
    let unsubscribeProgress: (() => void) | null = null;
    if (typeof api.onRefreshProgress === 'function') {
      try {
        unsubscribeProgress = api.onRefreshProgress((ev) => {
          const evId = ev.refresh_id || ev.import_id;
          if (evId && evId !== refreshId) return;
          this.deps.log?.debug?.('ChartRefresh', `[${refreshId}] ${ev.stage} (${ev.percentage}%): ${ev.message}`);
          if (source === 'auto' && !isStale()) {
            const stageInfo = getAutoRefreshStatusForStage(ev.stage);
            this.store.setSnapshot((prev) => {
              const cur = prev.operations.autoRefreshState;
              if (!cur.active || cur.refreshId !== refreshId) return prev;
              return {
                ...prev,
                operations: {
                  ...prev.operations,
                  autoRefreshState: { ...cur, status: stageInfo.status, message: stageInfo.message },
                },
              };
            });
          }
        });
      } catch {
        unsubscribeProgress = null;
      }
    }

    const { refreshTimeframe, isCustom } = resolveRefreshTimeframe(datasetHandoff, targetTimeframe);

    try {
      const response = await api.refreshChartData({
        refreshId,
        accountId: datasetHandoff.account_id,
        terminalId: datasetHandoff.terminal_id,
        login: datasetHandoff.login,
        server: datasetHandoff.server,
        symbol: targetSymbol,
        timeframe: refreshTimeframe,
      });

      if (isStale()) {
        this.deps.log?.info?.(
          'ChartRefresh',
          `Ignored stale ${source} refresh response ${refreshId} for ${targetSymbol} ${targetTimeframe}.`
        );
        this.finishOperation(refreshId, 'superseded');
        return;
      }

      if (!response.ok || response.type !== 'success' || !response.result) {
        const errCode = !response.ok ? response.error_code : 'UNEXPECTED_REFRESH_ERROR';
        const errMsg = !response.ok ? response.error_message : 'Refresh did not return a valid result.';
        const recoverable = !response.ok ? response.recoverable : true;
        const stage = !response.ok ? response.stage : undefined;

        if (source === 'auto') {
          this.store.setSnapshot((prev) => ({
            ...prev,
            operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
          }));
        }
        if (!response.cancelled) {
          this.deps.onToast?.(
            mapRefreshErrorToToast({
              errorCode: errCode,
              errorMessage: errMsg,
              recoverable,
              stage,
              symbol: targetSymbol,
              timeframe: targetTimeframe,
            })
          );
          this.finishOperation(refreshId, 'failed', { code: errCode, message: errMsg });
        } else {
          this.finishOperation(refreshId, 'cancelled', { code: errCode, message: errMsg });
        }
        return;
      }

      const outcome = response.result;
      if (!outcome.updated) {
        if (source === 'auto') {
          const mount = this.deps.getChartMountState?.();
          const awaitingInitialPaint =
            mount?.datasetKey === dsKey &&
            mount?.status === 'initializing' &&
            Boolean(datasetHandoff.import_id);
          if (awaitingInitialPaint) {
            transitionedToAwaitingChart = true;
            this.store.setSnapshot((prev) => ({
              ...prev,
              operations: {
                ...prev.operations,
                autoRefreshState: {
                  active: true,
                  status: 'awaiting_chart',
                  message: 'Checking for updates...',
                  symbol: targetSymbol,
                  timeframe: targetTimeframe,
                  refreshId,
                  awaitingImportId: datasetHandoff.import_id,
                },
              },
            }));
          } else {
            this.store.setSnapshot((prev) => ({
              ...prev,
              operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
            }));
          }
        } else if (source === 'manual') {
          this.deps.onToast?.(
            formatRefreshSuccessToast(
              isCustom
                ? {
                    ...outcome,
                    symbol: targetSymbol,
                    timeframe: targetTimeframe,
                    total_bars:
                      datasetHandoff.bar_count ??
                      datasetHandoff.candles?.length ??
                      outcome.total_bars,
                  }
                : outcome
            )
          );
        }
        this.finishOperation(refreshId, 'succeeded');
        return;
      }

      const resolvedHandoff = await resolveRefreshedHandoff(
        api,
        targetSymbol,
        targetTimeframe,
        isCustom,
        outcome.handoff
      );
      if (isStale()) {
        this.deps.log?.info?.(
          'ChartRefresh',
          `Ignored stale ${source} refresh reload ${refreshId} for ${targetSymbol} ${targetTimeframe}.`
        );
        this.finishOperation(refreshId, 'superseded');
        return;
      }

      if (
        !resolvedHandoff ||
        !validateChartDatasetHandoff(resolvedHandoff) ||
        resolvedHandoff.symbol !== targetSymbol ||
        resolvedHandoff.timeframe !== targetTimeframe
      ) {
        if (source === 'auto') {
          this.store.setSnapshot((prev) => ({
            ...prev,
            operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
          }));
        }
        this.deps.onToast?.(
          mapRefreshErrorToToast({
            errorCode: 'DATABASE_NOT_READY',
            errorMessage: 'Refreshed dataset handoff failed completeness validation.',
            symbol: targetSymbol,
            timeframe: targetTimeframe,
          })
        );
        this.finishOperation(refreshId, 'failed', {
          code: 'DATABASE_NOT_READY',
          message: 'Refreshed dataset handoff failed completeness validation.',
        });
        return;
      }

      const updatedHandoff = resolvedHandoff;
      const updatedKey = makeDatasetKey(updatedHandoff.symbol, updatedHandoff.timeframe);
      if (source === 'auto') {
        transitionedToAwaitingChart = true;
      }
      this.store.setSnapshot((prev) => {
        if (isStale()) return prev;
        const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
        const nextWatchlist = this.deps.onWatchlistCommitted
          ? prev.workspace.watchlist
          : mergeFn(prev.workspace.watchlist, updatedHandoff);
        return {
          ...prev,
          application: {
            ...prev.application,
            restorationResult:
              prev.application.restorationResult && prev.application.restorationStatus === 'restored'
                ? { ...prev.application.restorationResult, handoff: updatedHandoff }
                : prev.application.restorationResult,
          },
          workspace: {
            ...prev.workspace,
            importedDatasets: {
              ...prev.workspace.importedDatasets,
              [updatedKey]: updatedHandoff,
            },
            watchlist: nextWatchlist,
          },
          operations: {
            ...prev.operations,
            autoRefreshState:
              source === 'auto'
                ? {
                    active: true,
                    status: 'awaiting_chart',
                    message: 'Updating chart data...',
                    symbol: updatedHandoff.symbol,
                    timeframe: updatedHandoff.timeframe,
                    refreshId,
                    awaitingImportId: updatedHandoff.import_id,
                  }
                : prev.operations.autoRefreshState,
          },
        };
      });
      if (this.deps.onWatchlistCommitted) {
        const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
        this.deps.onWatchlistCommitted((prev) => mergeFn(prev, updatedHandoff));
      }
      this.deps.onDatasetApplied?.(updatedHandoff, 'refresh');
      if (source === 'manual' || source === 'switch') {
        const previousBars = datasetHandoff.bar_count ?? datasetHandoff.candles?.length ?? 0;
        const nextBars = updatedHandoff.bar_count ?? updatedHandoff.candles?.length ?? 0;
        this.deps.onToast?.(
          formatRefreshSuccessToast(
            isCustom
              ? {
                  ...outcome,
                  symbol: targetSymbol,
                  timeframe: targetTimeframe,
                  added_bars: Math.max(0, nextBars - previousBars),
                  total_bars: nextBars || outcome.total_bars,
                }
              : outcome
          )
        );
      }
      this.finishOperation(refreshId, 'succeeded');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (source === 'auto') {
        this.store.setSnapshot((prev) => ({
          ...prev,
          operations: { ...prev.operations, autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE } },
        }));
      }
      this.deps.onToast?.(
        mapRefreshErrorToToast({
          errorCode: 'UNEXPECTED_REFRESH_ERROR',
          errorMessage: msg,
          symbol: targetSymbol,
          timeframe: targetTimeframe,
        })
      );
      this.finishOperation(refreshId, 'failed', { code: 'UNEXPECTED_REFRESH_ERROR', message: msg });
    } finally {
      try {
        unsubscribeProgress?.();
      } catch {
        /* ignore */
      }
      if (this.activeRefreshBridgeId === refreshId) {
        this.activeRefreshBridgeId = null;
      }
      this.store.setSnapshot((prev) => {
        const isCurrent = prev.operations.activeRefreshOpId === refreshId;
        const shouldClearOverlay =
          !transitionedToAwaitingChart &&
          ((source === 'auto' &&
            (prev.operations.autoRefreshState.refreshId === refreshId ||
              prev.operations.autoRefreshState.refreshId === null)) ||
            (source === 'switch' &&
              prev.operations.autoRefreshState.symbol === targetSymbol &&
              prev.operations.autoRefreshState.timeframe === targetTimeframe));
        if (!isCurrent && !shouldClearOverlay) {
          return prev;
        }
        return {
          ...prev,
          operations: {
            ...prev.operations,
            activeRefreshOpId: isCurrent ? null : prev.operations.activeRefreshOpId,
            isRefreshing: isCurrent ? false : prev.operations.isRefreshing,
            autoRefreshState: shouldClearOverlay
              ? { ...INITIAL_AUTO_REFRESH_STATE }
              : prev.operations.autoRefreshState,
          },
        };
      });
    }
  }

  /**
   * Refreshes a specific `(symbol, timeframe)` pair in the background (e.g. when a
   * non-active chart in a multi-chart layout reports a live candle gap) without
   * canceling or disturbing the active chart's refresh state.
   * Returns `true` when the pair is up to date or successfully updated.
   */
  async refreshPair(symbol: string, timeframe: string): Promise<boolean> {
    const targetSymbol = symbol.trim();
    const targetTimeframe = timeframe.trim();
    if (!targetSymbol || !targetTimeframe) return false;

    const dsKey = makeDatasetKey(targetSymbol, targetTimeframe);
    const existing = this.inFlightPairRefreshes.get(dsKey);
    if (existing) return existing;

    const run = (async (): Promise<boolean> => {
      const snap = this.store.getSnapshot();
      const datasetHandoff = snap.workspace.importedDatasets[dsKey] ?? null;
      if (!datasetHandoff || !validateChartDatasetHandoff(datasetHandoff)) {
        return false;
      }

      const api = this.getApi();
      if (!api || typeof api.refreshChartData !== 'function') {
        return false;
      }

      const { refreshTimeframe, isCustom } = resolveRefreshTimeframe(datasetHandoff, targetTimeframe);
      const refreshId = createOperationId('ref_bg');
      try {
        const response = await api.refreshChartData({
          refreshId,
          accountId: datasetHandoff.account_id,
          terminalId: datasetHandoff.terminal_id,
          login: datasetHandoff.login,
          server: datasetHandoff.server,
          symbol: targetSymbol,
          timeframe: refreshTimeframe,
        });

        if (!response.ok || response.type !== 'success' || !response.result) {
          return false;
        }

        const outcome = response.result;
        if (!outcome.updated) {
          return true;
        }

        const resolvedHandoff = await resolveRefreshedHandoff(
          api,
          targetSymbol,
          targetTimeframe,
          isCustom,
          outcome.handoff
        );

        if (
          !resolvedHandoff ||
          !validateChartDatasetHandoff(resolvedHandoff) ||
          resolvedHandoff.symbol !== targetSymbol ||
          resolvedHandoff.timeframe !== targetTimeframe
        ) {
          return false;
        }

        const updatedHandoff = resolvedHandoff;
        const updatedKey = makeDatasetKey(updatedHandoff.symbol, updatedHandoff.timeframe);
        this.store.setSnapshot((prev) => {
          const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
          const nextWatchlist = this.deps.onWatchlistCommitted
            ? prev.workspace.watchlist
            : mergeFn(prev.workspace.watchlist, updatedHandoff);
          return {
            ...prev,
            workspace: {
              ...prev.workspace,
              importedDatasets: {
                ...prev.workspace.importedDatasets,
                [updatedKey]: updatedHandoff,
              },
              watchlist: nextWatchlist,
            },
          };
        });
        if (this.deps.onWatchlistCommitted) {
          const mergeFn = this.deps.mergeWatchlist ?? defaultMergeWatchlist;
          this.deps.onWatchlistCommitted((prev) => mergeFn(prev, updatedHandoff));
        }
        this.deps.onDatasetApplied?.(updatedHandoff, 'refresh');
        return true;
      } catch (err) {
        this.deps.log?.warn?.(
          'ChartRefresh',
          `Background pair refresh failed for ${targetSymbol} (${targetTimeframe}): ${err instanceof Error ? err.message : String(err)}`
        );
        return false;
      }
    })();

    this.inFlightPairRefreshes.set(dsKey, run);
    try {
      return await run;
    } finally {
      if (this.inFlightPairRefreshes.get(dsKey) === run) {
        this.inFlightPairRefreshes.delete(dsKey);
      }
    }
  }

  async cancelActiveRefresh(): Promise<void> {
    const refreshId = this.activeRefreshBridgeId ?? this.store.getSnapshot().operations.activeRefreshOpId;
    if (!refreshId) return;
    this.activeRefreshBridgeId = null;
    this.store.setSnapshot((prev) => ({
      ...prev,
      operations: {
        ...prev.operations,
        activeRefreshOpId: null,
        isRefreshing: false,
        autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
      },
    }));
    const api = this.getApi();
    if (typeof api?.cancelRefresh === 'function') {
      try {
        await api.cancelRefresh(refreshId);
      } catch {
        /* ignore */
      }
    }
    this.finishOperation(refreshId, 'cancelled', { code: 'REFRESH_CANCELLED', message: 'Cancelled by user' });
  }

  clearAutoRefreshOverlay(): void {
    this.store.setSnapshot((prev) => ({
      ...prev,
      operations: {
        ...prev.operations,
        autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
      },
    }));
  }

  resetEntryAutoRefresh(): void {
    this.store.setSnapshot((prev) => {
      if (!prev.operations.autoRefreshTriggeredForEntry && !prev.operations.autoRefreshState.active) {
        return prev;
      }
      return {
        ...prev,
        operations: {
          ...prev.operations,
          autoRefreshTriggeredForEntry: false,
          autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
        },
      };
    });
  }

  prepareAutoRefreshOverlay(): boolean {
    const snap = this.store.getSnapshot();
    if (snap.operations.activeChartOpId !== null) return false;
    const targetSlot = snap.workspace.slots[snap.workspace.activeSlotIndex];
    const targetSymbol = targetSlot?.symbol?.trim() || '';
    const targetTimeframe = targetSlot?.timeframe?.trim() || '';
    const dsKey = targetSymbol && targetTimeframe ? makeDatasetKey(targetSymbol, targetTimeframe) : '';
    const candidateHandoff = dsKey ? snap.workspace.importedDatasets[dsKey] ?? null : null;
    const eligible = shouldStartAutoRefresh({
      restorationStatus:
        snap.application.restorationStatus === 'idle' ? 'restoring' : snap.application.restorationStatus,
      activeSlot: targetSlot,
      handoff: candidateHandoff,
      isRefreshing: snap.operations.isRefreshing,
      alreadyTriggeredForEntry: snap.operations.autoRefreshTriggeredForEntry,
    });
    if (!eligible) return false;
    this.store.setSnapshot((prev) => {
      if (prev.operations.autoRefreshState.active) return prev;
      return {
        ...prev,
        operations: {
          ...prev.operations,
          autoRefreshState: {
            active: true,
            status: 'checking',
            message: 'Checking for updates...',
            symbol: targetSymbol,
            timeframe: targetTimeframe,
            refreshId: null,
            awaitingImportId: null,
            targetSlotIndex: snap.workspace.activeSlotIndex,
            progress: null,
          },
        },
      };
    });
    return true;
  }

  updateSlotsForUnloadedTimeframe(slotIndex: number, timeframe: string): void {
    this.supersedeActiveOperations(false);
    this.store.setSnapshot((prev) => ({
      ...prev,
      workspace: {
        ...prev.workspace,
        slots: prev.workspace.slots.map((slot, idx) =>
          prev.workspace.sync.interval || idx === slotIndex ? { ...slot, timeframe } : slot
        ),
        desiredChart: {
          symbol: prev.workspace.slots[slotIndex]?.symbol ?? null,
          timeframe,
          slotIndex,
        },
      },
      operations: {
        ...prev.operations,
        epoch: prev.operations.epoch + 1,
        autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
      },
    }));
  }
}

export const chartOperationCoordinator = new ChartOperationCoordinator({
  store: appLifecycleStore,
});
