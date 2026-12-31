import type {
  ActiveChartRestorationResult,
  Mt5ChartDatasetHandoff,
} from '../types/electron.d.ts';
import type {
  ChartSlotState,
  LayoutType,
  Mt5SymbolCatalogState,
  SyncOptions,
  WatchlistItem,
} from '../features/charting-workspace/types/workspace.ts';
import {
  DEFAULT_LAYOUT_SIZES,
  DEFAULT_SLOTS,
  DEFAULT_SYNC_OPTIONS,
} from '../features/charting-workspace/state/workspaceDefaults.ts';
import { loadPersistedCustomLayout } from '../features/charting-workspace/state/layoutPersistence.ts';
import {
  INITIAL_AUTO_REFRESH_STATE,
  type AutoRefreshOverlayState,
} from '../features/charting-workspace/state/refreshWorkflow.ts';

export type LifecycleRestorationStatus = 'idle' | 'restoring' | 'restored' | 'empty' | 'error';

export interface LifecycleRestorationError {
  code: string;
  message: string;
  recoverable: boolean;
}

export interface ChartSelectionTarget {
  symbol: string | null;
  timeframe: string;
  slotIndex: number;
}

export type ChartOperationKind =
  | 'restore'
  | 'activate_chart'
  | 'import_handoff'
  | 'refresh_auto'
  | 'refresh_manual'
  | 'refresh_switch';

export type ChartOperationStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'superseded';

export interface ChartOperationRecord {
  id: string;
  kind: ChartOperationKind;
  epoch: number;
  status: ChartOperationStatus;
  symbol: string | null;
  timeframe: string | null;
  slotIndex: number | null;
  startedAtMs: number;
  finishedAtMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ApplicationLifecycleState {
  initialized: boolean;
  persistenceAvailable: boolean;
  startupWarning: string | null;
  restorationStatus: LifecycleRestorationStatus;
  restorationError: LifecycleRestorationError | null;
  restorationResult: ActiveChartRestorationResult | null;
}

export interface WorkspaceDomainState {
  activeAccountId: string | null;
  desiredChart: ChartSelectionTarget | null;
  committedChart: ChartSelectionTarget | null;
  slots: ChartSlotState[];
  activeSlotIndex: number;
  layoutType: LayoutType;
  layoutSizes: Record<string, number[]>;
  sync: SyncOptions;
  importedDatasets: Record<string, Mt5ChartDatasetHandoff>;
  watchlist: WatchlistItem[];
  symbolCatalog: Mt5SymbolCatalogState;
}

export interface OperationDomainState {
  epoch: number;
  activeChartOpId: string | null;
  activeRefreshOpId: string | null;
  byId: Record<string, ChartOperationRecord>;
  autoRefreshState: AutoRefreshOverlayState;
  autoRefreshTriggeredForEntry: boolean;
  isRefreshing: boolean;
}

export interface AppLifecycleSnapshot {
  application: ApplicationLifecycleState;
  workspace: WorkspaceDomainState;
  operations: OperationDomainState;
}

export function createInitialAppLifecycleSnapshot(): AppLifecycleSnapshot {
  return {
    application: {
      initialized: false,
      persistenceAvailable: true,
      startupWarning: null,
      restorationStatus: 'idle',
      restorationError: null,
      restorationResult: null,
    },
    workspace: {
      activeAccountId: null,
      desiredChart: null,
      committedChart: null,
      slots: DEFAULT_SLOTS.map((slot) => ({ ...slot })),
      activeSlotIndex: 0,
      layoutType: loadPersistedCustomLayout(),
      layoutSizes: { ...DEFAULT_LAYOUT_SIZES },
      sync: { ...DEFAULT_SYNC_OPTIONS },
      importedDatasets: {},
      watchlist: [],
      symbolCatalog: { connected: false, symbols: [] },
    },
    operations: {
      epoch: 0,
      activeChartOpId: null,
      activeRefreshOpId: null,
      byId: {},
      autoRefreshState: { ...INITIAL_AUTO_REFRESH_STATE },
      autoRefreshTriggeredForEntry: false,
      isRefreshing: false,
    },
  };
}

export type LifecycleStoreListener = () => void;

export class AppLifecycleStore {
  private snapshot: AppLifecycleSnapshot;
  private listeners = new Set<LifecycleStoreListener>();

  constructor(initial?: AppLifecycleSnapshot) {
    this.snapshot = initial ?? createInitialAppLifecycleSnapshot();
  }

  getSnapshot = (): AppLifecycleSnapshot => this.snapshot;

  subscribe = (listener: LifecycleStoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setSnapshot(updater: (prev: AppLifecycleSnapshot) => AppLifecycleSnapshot): AppLifecycleSnapshot {
    const next = updater(this.snapshot);
    if (next === this.snapshot) {
      return this.snapshot;
    }
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
    return this.snapshot;
  }

  reset(): AppLifecycleSnapshot {
    return this.setSnapshot(() => createInitialAppLifecycleSnapshot());
  }
}

export const appLifecycleStore = new AppLifecycleStore();
