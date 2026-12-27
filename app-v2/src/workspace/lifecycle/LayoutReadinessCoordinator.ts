export type ChartEndToEndStatus = 'initializing' | 'ready' | 'error' | 'timeout';

export interface ChartEndToEndReadiness {
  chartId: string;
  transitionId: number;
  preserved: boolean;
  historicalReady: boolean;
  mountReady: boolean;
  status: ChartEndToEndStatus;
  error?: string;
}

export interface LayoutReadinessSnapshot {
  transitionId: number;
  layoutType: string;
  phase: 'idle' | 'committed' | 'rendering' | 'waiting' | 'ready' | 'error' | 'timeout';
  expectedChartIds: string[];
  readyCount: number;
  totalCount: number;
  pendingChartIds: string[];
  failedCharts: Array<{ chartId: string; error: string }>;
  isLayoutReady: boolean;
}

export interface BeginLayoutTransitionParams {
  transitionId: number;
  layoutType: string;
  expectedChartIds: string[];
  preservedChartIds: string[];
  createdChartIds: string[];
  removedChartIds: string[];
  timeoutMs?: number;
}

const DEFAULT_READINESS_TIMEOUT_MS = 15_000;

/**
 * Tracks true end-to-end layout readiness per transitionId and stable chartId.
 * Distinguishes internal controller commit from React rendering, historical/coordinator
 * initialization, per-chart UI mount readiness, and final layout readiness.
 */
export class LayoutReadinessCoordinator {
  private activeTransitionId: number | null = null;
  private activeLayoutType = '1';
  private phase: LayoutReadinessSnapshot['phase'] = 'idle';
  private expectedChartIds: string[] = [];
  private charts = new Map<string, ChartEndToEndReadiness>();
  private timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly onSnapshotChange?: (snap: LayoutReadinessSnapshot) => void;

  constructor(options: { onSnapshotChange?: (snap: LayoutReadinessSnapshot) => void } = {}) {
    this.onSnapshotChange = options.onSnapshotChange;
  }

  beginTransition(params: BeginLayoutTransitionParams): LayoutReadinessSnapshot {
    if (this.disposed) {
      return this.getSnapshot();
    }

    this.clearTimeoutTimer();
    this.activeTransitionId = params.transitionId;
    this.activeLayoutType = params.layoutType;
    this.expectedChartIds = [...params.expectedChartIds];
    this.charts.clear();

    const preservedSet = new Set(params.preservedChartIds);
    for (const chartId of this.expectedChartIds) {
      const isPreserved = preservedSet.has(chartId);
      this.charts.set(chartId, {
        chartId,
        transitionId: params.transitionId,
        preserved: isPreserved,
        historicalReady: isPreserved,
        mountReady: isPreserved,
        status: isPreserved ? 'ready' : 'initializing',
      });
    }

    const pending = this.getPendingChartIds();
    if (pending.length === 0 && this.expectedChartIds.length > 0) {
      this.phase = 'ready';
    } else {
      this.phase = 'waiting';
      const timeoutMs = params.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
      if (timeoutMs > 0) {
        const boundTransitionId = params.transitionId;
        this.timeoutTimer = setTimeout(() => {
          this.handleTimeout(boundTransitionId);
        }, timeoutMs);
      }
    }

    const snap = this.getSnapshot();
    this.onSnapshotChange?.(snap);
    return snap;
  }

  markLayoutRendered(layoutType: string, transitionId?: number): void {
    if (this.disposed || this.activeTransitionId === null) return;
    const tid = transitionId ?? this.activeTransitionId;
    if (tid !== this.activeTransitionId) return;
    if (layoutType !== this.activeLayoutType) return;

    if (this.phase === 'committed') {
      this.phase = 'waiting';
    }
    this.onSnapshotChange?.(this.getSnapshot());
  }

  markChartInitializing(chartId: string, transitionId?: number): boolean {
    if (this.disposed || this.activeTransitionId === null) return false;
    const tid = transitionId ?? this.activeTransitionId;
    if (tid !== this.activeTransitionId) return false;
    const entry = this.charts.get(chartId);
    if (!entry) return false;
    if (entry.status === 'ready') return false;

    entry.status = 'initializing';
    this.onSnapshotChange?.(this.getSnapshot());
    return true;
  }

  isChartReady(chartId: string): boolean {
    const entry = this.charts.get(chartId);
    if (!entry) return true;
    return entry.historicalReady && entry.mountReady && entry.status === 'ready';
  }

  markHistoricalReady(chartId: string, transitionId?: number): boolean {
    if (this.disposed || this.activeTransitionId === null) return false;
    const tid = transitionId ?? this.activeTransitionId;
    if (tid !== this.activeTransitionId) return false;
    const entry = this.charts.get(chartId);
    if (!entry) return false;

    if (!entry.historicalReady) {
      entry.historicalReady = true;
    }
    this.evaluateChartAndLayout(entry);
    return true;
  }

  markChartMountedAndReady(chartId: string, transitionId?: number): boolean {
    if (this.disposed || this.activeTransitionId === null) return false;
    const tid = transitionId ?? this.activeTransitionId;
    if (tid !== this.activeTransitionId) return false;
    const entry = this.charts.get(chartId);
    if (!entry) return false;

    if (!entry.mountReady) {
      entry.mountReady = true;
    }
    this.evaluateChartAndLayout(entry);
    return true;
  }

  markChartFailed(chartId: string, error: string, transitionId?: number): boolean {
    if (this.disposed || this.activeTransitionId === null) return false;
    const tid = transitionId ?? this.activeTransitionId;
    if (tid !== this.activeTransitionId) return false;
    const entry = this.charts.get(chartId);
    if (!entry) return false;

    entry.status = 'error';
    entry.error = error || 'Chart initialization failed.';
    this.phase = 'error';
    this.clearTimeoutTimer();
    console.error(
      `[LayoutReadiness] Chart '${chartId}' failed (transitionId=${tid}): ${entry.error}`
    );
    this.onSnapshotChange?.(this.getSnapshot());
    return true;
  }

  getSnapshot(): LayoutReadinessSnapshot {
    const entries = this.expectedChartIds
      .map((id) => this.charts.get(id))
      .filter((e): e is ChartEndToEndReadiness => Boolean(e));
    const readyCount = entries.filter((e) => e.status === 'ready').length;
    const pendingChartIds = entries.filter((e) => e.status === 'initializing').map((e) => e.chartId);
    const failedCharts = entries
      .filter((e) => e.status === 'error' || e.status === 'timeout')
      .map((e) => ({ chartId: e.chartId, error: e.error || 'Initialization failed.' }));
    const isLayoutReady =
      this.expectedChartIds.length > 0 &&
      readyCount === this.expectedChartIds.length &&
      failedCharts.length === 0;

    return {
      transitionId: this.activeTransitionId ?? 0,
      layoutType: this.activeLayoutType,
      phase: isLayoutReady ? 'ready' : this.phase,
      expectedChartIds: [...this.expectedChartIds],
      readyCount,
      totalCount: this.expectedChartIds.length,
      pendingChartIds,
      failedCharts,
      isLayoutReady,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimeoutTimer();
    this.charts.clear();
    this.expectedChartIds = [];
  }

  private evaluateChartAndLayout(entry: ChartEndToEndReadiness): void {
    if (entry.status === 'error' || entry.status === 'timeout') {
      return;
    }
    if (entry.historicalReady && entry.mountReady && entry.status !== 'ready') {
      entry.status = 'ready';
    }

    const snap = this.getSnapshot();
    if (snap.isLayoutReady && this.phase !== 'ready') {
      this.phase = 'ready';
      this.clearTimeoutTimer();
    }
    this.onSnapshotChange?.(this.getSnapshot());
  }

  private handleTimeout(boundTransitionId: number): void {
    if (this.disposed || boundTransitionId !== this.activeTransitionId) return;
    const pending = this.getPendingChartIds();
    if (pending.length === 0) return;

    for (const id of pending) {
      const entry = this.charts.get(id);
      if (entry && entry.status === 'initializing') {
        entry.status = 'timeout';
        entry.error = `Timed out waiting for chart '${id}' readiness.`;
      }
    }
    this.phase = 'timeout';
    this.timeoutTimer = null;
    console.error(
      `[LayoutReadiness] Timed out waiting for charts (transitionId=${boundTransitionId}): ${pending.join(', ')}`
    );
    this.onSnapshotChange?.(this.getSnapshot());
  }

  private getPendingChartIds(): string[] {
    return this.expectedChartIds.filter((id) => this.charts.get(id)?.status === 'initializing');
  }

  private clearTimeoutTimer(): void {
    if (this.timeoutTimer) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }
}
