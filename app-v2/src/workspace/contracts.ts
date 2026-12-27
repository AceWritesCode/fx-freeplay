import type { OHLCV } from '@luxalgo/vela';
import type { ServerBarSnapshot } from '../features/charting-workspace/live/candleAggregator.ts';
import type { ChartStyle, LayoutType } from '../features/charting-workspace/types/workspace.ts';
import type { Mt5ChartDatasetHandoff } from '../types/electron.d.ts';

export type WorkspaceArchitectureMode = 'legacy' | 'new';
export type ChartMode = 'custom' | 'vela_native';

export interface ChartIdentity {
  chartId: string;
  visualSlotIndex: number;
  symbol: string;
  timeframe: string; // canonical ID
  isActive: boolean;
}

export interface TransitionContext {
  transitionId: number;
  targetLayout: LayoutType;
  syncSymbol: boolean;
  startedAtMs: number;
  abortController: AbortController;
}

export interface ChartReadinessEntry {
  chartId: string;
  transitionId: number;
  status: 'initializing' | 'ready' | 'error';
  lastHistoricalClosedMs: number | null;
  error?: string;
}

export interface PairSubscriptionKey {
  symbol: string;
  timeframe: string; // canonical ID
}

export type LiveStreamStatus =
  | 'idle'
  | 'synchronizing'
  | 'recovering'
  | 'live'
  | 'stale'
  | 'disconnected';

export interface SymbolTickEvent {
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  digits: number;
  time_msc: number;
}

export interface SymbolStreamSubscription {
  symbol: string;
  consumerCount: number;
  watchlistVisible: boolean;
}

export interface AggregatorConsumer {
  chartId: string;
  onFormingBar: (bar: OHLCV) => void;
  onStatusChange?: (status: LiveStreamStatus) => void;
}

export interface AggregatorPairState {
  key: string;
  symbol: string;
  timeframe: string; // canonical ID
  durationMs: number | null;
  lastHistoricalClosedMs: number | null;
  consumerIds: string[];
  status: LiveStreamStatus;
}

export interface SymbolStreamManagerContract {
  acquireChartSymbol(chartId: string, symbol: string): void;
  releaseChartSymbol(chartId: string, symbol: string): void;
  releaseChartAll(chartId: string): void;
  setWatchlistSymbols(visible: boolean, symbols: string[]): void;
  setConnectionContext(params: { isConnected: boolean; isActiveView: boolean; exePath: string | null }): void;
  getDesiredSymbols(): string[];
  reconcile(): Promise<void>;
  dispose(): void;
}

export interface CandleAggregatorManagerContract {
  attachConsumer(
    pair: PairSubscriptionKey,
    options: {
      durationMs: number | null;
      lastHistoricalClosedMs: number | null;
      brokerTimezone?: string | null;
    },
    consumer: AggregatorConsumer
  ): () => void;
  updateLastHistoricalClosedMs(pair: PairSubscriptionKey, lastHistoricalClosedMs: number | null): void;
  ingestTicks(ticks: SymbolTickEvent[]): void;
  ingestServerHead(payload: {
    symbol: string;
    timeframe: string;
    latest_closed: ServerBarSnapshot | null;
    forming: ServerBarSnapshot | null;
  }): void;
  ingestServerBar(payload: {
    symbol: string;
    timeframe: string;
    forming: ServerBarSnapshot | null;
    closed_bar?: ServerBarSnapshot | null;
  }): void;
  getActivePairs(): PairSubscriptionKey[];
  getPairState(pair: PairSubscriptionKey): AggregatorPairState | null;
  dispose(): void;
}

export type PairRefreshExecutor = (params: {
  symbol: string;
  timeframe: string;
  overlapBars?: number;
}) => Promise<{
  ok: boolean;
  cancelled?: boolean;
  status?: 'up_to_date' | 'incremental' | 'full_replacement';
  handoff?: Mt5ChartDatasetHandoff | null;
  lastHistoricalClosedMs?: number | null;
  error_code?: string;
  error_message?: string;
}>;

export interface HistoricalVerificationResult {
  ok: boolean;
  symbol: string;
  timeframe: string;
  status: 'ready' | 'imported' | 'unverified_offline' | 'incomplete' | 'error';
  verificationAction?:
    | 'cached'
    | 'verified_db'
    | 'verified_mt5'
    | 'imported'
    | 'refreshed'
    | 'unverified_offline'
    | 'skipped'
    | 'failed';
  handoff: Mt5ChartDatasetHandoff | null;
  lastHistoricalClosedMs: number | null;
  integrityIssues?: string[];
  error?: string;
}

export interface HistoricalDataManagerContract {
  verifyAndLoadPair(
    pair: PairSubscriptionKey,
    options?: {
      signal?: AbortSignal;
      durationMs?: number | null;
      checkFixedGaps?: boolean;
      allowImport?: boolean;
      forceRefresh?: boolean;
    }
  ): Promise<HistoricalVerificationResult>;
  invalidatePair(pair: PairSubscriptionKey): void;
  invalidateAll?(): void;
}

export interface GapRecoveryRequest {
  symbol: string;
  timeframe: string;
  reason: 'head_gap' | 'bar_gap' | 'reconnect' | 'manual' | 'buffer_overflow';
  headTimestampMs?: number;
}

export interface GapRecoveryResult {
  ok: boolean;
  symbol: string;
  timeframe: string;
  handoff: Mt5ChartDatasetHandoff | null;
  lastHistoricalClosedMs: number | null;
  error?: string;
}

export interface GapRecoveryManagerContract {
  recoverPair(
    request: GapRecoveryRequest,
    signal?: AbortSignal
  ): Promise<GapRecoveryResult>;
  isRecovering(pair: PairSubscriptionKey): boolean;
  clearGuard(pair: PairSubscriptionKey): void;
}

export type CentralizedClosedCandleWriter = (params: {
  symbol: string;
  timeframe: string;
  candle: ServerBarSnapshot;
}) => Promise<{ ok: boolean; error_message?: string }>;

export type PairHeadSyncRequester = (params: {
  streams: PairSubscriptionKey[];
  exePath: string | null;
  forceHead?: boolean;
}) => Promise<{ ok: boolean }>;

export type TimeframeImportExecutor = (params: {
  symbol: string;
  timeframe: string;
}) => Promise<{
  ok: boolean;
  success?: boolean;
  cancelled?: boolean;
  handoff?: Mt5ChartDatasetHandoff;
  error_message?: string;
}>;

export interface ManagedChartRecord extends ChartIdentity {
  chartStyle: ChartStyle;
  mode: ChartMode;
  createdAtMs: number;
  disposed: boolean;
}

export interface WorkspaceLayoutSnapshot {
  layoutType: LayoutType;
  slotCount: number;
  charts: ManagedChartRecord[];
  activeChartId: string | null;
  syncSymbol: boolean;
  transitionId: number;
}

export interface LayoutTransitionResult {
  ok: boolean;
  transitionId: number;
  layoutType: LayoutType;
  activeChartId: string | null;
  preservedChartIds: string[];
  createdChartIds: string[];
  removedChartIds: string[];
  cancelled?: boolean;
  error?: string;
}

export interface ChartLifecycleAdapter {
  createChart?: (chart: ManagedChartRecord, ctx: TransitionContext) => Promise<void> | void;
  moveChartSlot?: (chart: ManagedChartRecord, newSlotIndex: number, ctx: TransitionContext) => Promise<void> | void;
  disposeChart?: (chart: ManagedChartRecord) => Promise<void> | void;
}

export interface ChartIdentityManagerContract {
  getAllCharts(): ManagedChartRecord[];
  getChart(chartId: string): ManagedChartRecord | null;
  getChartBySlot(slotIndex: number): ManagedChartRecord | null;
  getActiveChart(): ManagedChartRecord | null;
  getActiveChartId(): string | null;
  setActiveChart(chartId: string): boolean;
  createChart(params: {
    symbol: string;
    timeframe: string;
    chartStyle: ChartStyle;
    mode: ChartMode;
    visualSlotIndex: number;
    preferredChartId?: string;
  }): ManagedChartRecord;
  assignSlot(chartId: string, visualSlotIndex: number): boolean;
  updateChartMarket(chartId: string, symbol: string, timeframe: string): boolean;
  removeChart(chartId: string): ManagedChartRecord | null;
  getChartAbortSignal(chartId: string): AbortSignal | null;
  cancelChartOperations(chartId: string): void;
  dispose(): void;
}

export interface ChartReadinessManagerContract {
  beginChart(chartId: string, transitionId: number): void;
  markReady(
    chartId: string,
    transitionId: number,
    lastHistoricalClosedMs: number | null
  ): boolean;
  markError(chartId: string, transitionId: number, error: string): boolean;
  removeChart(chartId: string): void;
  getEntry(chartId: string): ChartReadinessEntry | null;
  getAllEntries(): ChartReadinessEntry[];
  areAllReady(chartIds: string[], transitionId?: number): boolean;
  reset(): void;
}

export interface WorkspaceLifecycleControllerContract {
  getSnapshot(): WorkspaceLayoutSnapshot;
  getCurrentTransitionId(): number;
  selectLayout(
    targetLayout: LayoutType,
    options?: { syncSymbol?: boolean }
  ): Promise<LayoutTransitionResult>;
  setActiveChart(chartId: string): boolean;
  markChartReady(
    chartId: string,
    transitionId: number,
    lastHistoricalClosedMs?: number | null
  ): boolean;
  markChartError(chartId: string, transitionId: number, error: string): boolean;
  retryChart(chartId: string): boolean;
  dispose(): void;
}

export type ChartSwitchStage =
  | 'idle'
  | 'detaching'
  | 'verifying_history'
  | 'attaching'
  | 'loading_chart'
  | 'ready'
  | 'rolling_back'
  | 'error'
  | 'cancelled';

export interface ChartSwitchRequest {
  chartId: string;
  symbol: string;
  timeframe: string; // canonical ID
  durationMs: number | null;
  brokerTimezone?: string | null;
}

export interface ChartSwitchState {
  chartId: string;
  switchId: number;
  stage: ChartSwitchStage;
  symbol: string;
  timeframe: string;
  error?: string;
}

export interface ChartSwitchResult {
  ok: boolean;
  chartId: string;
  switchId: number;
  stage: ChartSwitchStage;
  symbol: string;
  timeframe: string;
  cancelled?: boolean;
  rolledBack?: boolean;
  error?: string;
}

export interface ChartSwitchRenderAdapter {
  loadChartDataset(params: {
    chartId: string;
    symbol: string;
    timeframe: string;
    handoff: Mt5ChartDatasetHandoff;
    signal: AbortSignal;
  }): Promise<void> | void;
  onFormingBar(chartId: string, bar: OHLCV, source?: { symbol: string; timeframe: string }): void;
  onStatusChange?(chartId: string, status: LiveStreamStatus): void;
}

export interface ChartSwitchCoordinatorContract {
  switchChart(request: ChartSwitchRequest): Promise<ChartSwitchResult>;
  getSwitchState(chartId: string): ChartSwitchState | null;
  cancelChartSwitch(chartId: string): void;
  retryLastSwitch(chartId: string): Promise<ChartSwitchResult>;
  dispose(): void;
}
