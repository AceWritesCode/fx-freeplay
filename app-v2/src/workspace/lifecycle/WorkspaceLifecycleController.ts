import {
  getSlotCountForLayout,
  LAYOUT_ALIASES,
  TRADING_VIEW_LAYOUTS,
} from '../../features/charting-workspace/layout/tradingViewLayouts.ts';
import type { ChartStyle, LayoutType } from '../../features/charting-workspace/types/workspace.ts';
import type {
  ChartLifecycleAdapter,
  ChartMode,
  LayoutTransitionResult,
  ManagedChartRecord,
  TransitionContext,
  WorkspaceLayoutSnapshot,
  WorkspaceLifecycleControllerContract,
} from '../contracts.ts';
import { ChartIdentityManager } from './ChartIdentityManager.ts';
import { ChartReadinessManager } from './ChartReadinessManager.ts';

export interface WorkspaceLifecycleControllerOptions {
  mode: ChartMode;
  initialLayout?: LayoutType;
  initialCharts?: Array<{
    symbol: string;
    timeframe: string;
    chartStyle?: ChartStyle;
    preferredChartId?: string;
    isActive?: boolean;
  }>;
  defaultSymbol?: string;
  defaultTimeframe?: string;
  defaultChartStyle?: ChartStyle;
  adapter?: ChartLifecycleAdapter;
}

function isKnownLayout(layoutId: string | null | undefined): boolean {
  if (!layoutId || typeof layoutId !== 'string') return false;
  const trimmed = layoutId.trim();
  return Boolean(TRADING_VIEW_LAYOUTS[trimmed] || LAYOUT_ALIASES[trimmed]);
}

/**
 * Single authoritative controller for workspace layout transitions, chart
 * retention/removal, active chart preservation, and per-chart readiness.
 * Works identically for both 'custom' and 'vela_native' modes via ChartLifecycleAdapter.
 */
export class WorkspaceLifecycleController implements WorkspaceLifecycleControllerContract {
  readonly identity = new ChartIdentityManager();
  readonly readiness = new ChartReadinessManager();

  private readonly mode: ChartMode;
  private readonly defaultSymbol: string;
  private readonly defaultTimeframe: string;
  private readonly defaultChartStyle: ChartStyle;
  private readonly adapter?: ChartLifecycleAdapter;

  private layoutType: LayoutType;
  private syncSymbol = false;
  private transitionSeq = 0;
  private activeTransition: TransitionContext | null = null;
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(options: WorkspaceLifecycleControllerOptions) {
    this.mode = options.mode;
    this.defaultSymbol = options.defaultSymbol ?? 'EURUSD';
    this.defaultTimeframe = options.defaultTimeframe ?? '15m';
    this.defaultChartStyle = options.defaultChartStyle ?? 'candles';
    this.adapter = options.adapter;
    this.layoutType = options.initialLayout ?? '1';

    const slotCount = getSlotCountForLayout(this.layoutType);
    const seedList = options.initialCharts && options.initialCharts.length > 0
      ? options.initialCharts.slice(0, slotCount)
      : [{ symbol: this.defaultSymbol, timeframe: this.defaultTimeframe, chartStyle: this.defaultChartStyle, isActive: true }];

    let explicitActiveId: string | null = null;
    for (let i = 0; i < seedList.length; i += 1) {
      const seed = seedList[i];
      const rec = this.identity.createChart({
        symbol: seed.symbol,
        timeframe: seed.timeframe,
        chartStyle: seed.chartStyle ?? this.defaultChartStyle,
        mode: this.mode,
        visualSlotIndex: i,
        preferredChartId: seed.preferredChartId,
      });
      this.readiness.beginChart(rec.chartId, 0);
      if (seed.isActive) {
        explicitActiveId = rec.chartId;
      }
    }
    if (explicitActiveId) {
      this.identity.setActiveChart(explicitActiveId);
    }
  }

  getSnapshot(): WorkspaceLayoutSnapshot {
    const charts = this.identity.getAllCharts();
    return {
      layoutType: this.layoutType,
      slotCount: getSlotCountForLayout(this.layoutType),
      charts,
      activeChartId: this.identity.getActiveChartId(),
      syncSymbol: this.syncSymbol,
      transitionId: this.transitionSeq,
    };
  }

  getCurrentTransitionId(): number {
    return this.transitionSeq;
  }

  setActiveChart(chartId: string): boolean {
    if (this.disposed) return false;
    return this.identity.setActiveChart(chartId);
  }

  markChartReady(
    chartId: string,
    transitionId: number,
    lastHistoricalClosedMs: number | null = null
  ): boolean {
    if (this.disposed || !this.identity.getChart(chartId)) {
      return false;
    }
    return this.readiness.markReady(chartId, transitionId, lastHistoricalClosedMs);
  }

  markChartError(chartId: string, transitionId: number, error: string): boolean {
    if (this.disposed || !this.identity.getChart(chartId)) {
      return false;
    }
    return this.readiness.markError(chartId, transitionId, error);
  }

  retryChart(chartId: string): boolean {
    if (this.disposed) return false;
    const chart = this.identity.getChart(chartId);
    if (!chart) return false;
    const existing = this.readiness.getEntry(chartId);
    const tid = existing?.transitionId ?? this.transitionSeq;
    this.readiness.beginChart(chartId, tid);
    return true;
  }

  async selectLayout(
    targetLayout: LayoutType,
    options: { syncSymbol?: boolean } = {}
  ): Promise<LayoutTransitionResult> {
    if (this.disposed) {
      return {
        ok: false,
        transitionId: this.transitionSeq,
        layoutType: this.layoutType,
        activeChartId: this.identity.getActiveChartId(),
        preservedChartIds: [],
        createdChartIds: [],
        removedChartIds: [],
        error: 'WorkspaceLifecycleController has been disposed.',
      };
    }

    if (!isKnownLayout(targetLayout)) {
      return {
        ok: false,
        transitionId: this.transitionSeq,
        layoutType: this.layoutType,
        activeChartId: this.identity.getActiveChartId(),
        preservedChartIds: [],
        createdChartIds: [],
        removedChartIds: [],
        error: `Invalid layout identifier: '${String(targetLayout)}'.`,
      };
    }

    // Supersede any in-flight transition and wait for its rollback/cleanup before mutating state
    if (this.activeTransition && !this.activeTransition.abortController.signal.aborted) {
      console.warn(
        `[WorkspaceLifecycle] Superseding active transition ${this.activeTransition.transitionId} (${this.activeTransition.targetLayout}) with ${targetLayout}`
      );
      this.activeTransition.abortController.abort();
    }

    const transitionId = ++this.transitionSeq;
    const prevQueue = this.transitionQueue;
    const run = prevQueue
      .catch(() => {})
      .then(() => this.executeTransition(transitionId, targetLayout, options));
    this.transitionQueue = run.catch(() => {});
    return run;
  }

  private async executeTransition(
    transitionId: number,
    targetLayout: LayoutType,
    options: { syncSymbol?: boolean }
  ): Promise<LayoutTransitionResult> {
    if (this.disposed || this.transitionSeq !== transitionId) {
      return this.cancelledResult(transitionId);
    }

    const nextSyncSymbol = options.syncSymbol ?? this.syncSymbol;
    const ctx: TransitionContext = {
      transitionId,
      targetLayout,
      syncSymbol: nextSyncSymbol,
      startedAtMs: Date.now(),
      abortController: new AbortController(),
    };
    this.activeTransition = ctx;

    const prevLayoutType = this.layoutType;
    const prevSyncSymbol = this.syncSymbol;
    const prevCharts = this.identity.getAllCharts();
    const prevActiveChart = this.identity.getActiveChart() ?? prevCharts[0] ?? null;
    const prevSlotsById = new Map(prevCharts.map((c) => [c.chartId, c.visualSlotIndex]));
    const prevReadinessById = new Map(
      prevCharts.map((c) => [c.chartId, this.readiness.getEntry(c.chartId)])
    );

    const targetCount = getSlotCountForLayout(targetLayout);
    const inheritSymbol = prevActiveChart?.symbol ?? this.defaultSymbol;
    const inheritTimeframe = prevActiveChart?.timeframe ?? this.defaultTimeframe;
    const inheritStyle = prevActiveChart?.chartStyle ?? this.defaultChartStyle;

    // Determine surviving vs removed charts according to retention rules
    let survivingCharts: ManagedChartRecord[] = [];
    let chartsToRemove: ManagedChartRecord[] = [];

    if (nextSyncSymbol) {
      if (prevActiveChart) {
        survivingCharts = [prevActiveChart];
      }
      // Retire all non-active charts in reverse visual order
      for (let i = prevCharts.length - 1; i >= 0; i -= 1) {
        if (prevCharts[i].chartId !== prevActiveChart?.chartId) {
          chartsToRemove.push(prevCharts[i]);
        }
      }
    } else if (targetCount >= prevCharts.length) {
      // Expansion or same-count without Sync Symbol: preserve all existing charts
      survivingCharts = [...prevCharts];
    } else {
      // Reduction without Sync Symbol: preserve active chart, remove others in reverse visual order
      const activeId = prevActiveChart?.chartId ?? null;
      let toDropCount = prevCharts.length - targetCount;
      const dropSet = new Set<string>();
      for (let i = prevCharts.length - 1; i >= 0 && toDropCount > 0; i -= 1) {
        const candidate = prevCharts[i];
        if (candidate.chartId === activeId) continue;
        dropSet.add(candidate.chartId);
        chartsToRemove.push(candidate);
        toDropCount -= 1;
      }
      survivingCharts = prevCharts.filter((c) => !dropSet.has(c.chartId));
    }

    const createdChartIds: string[] = [];
    const removedChartIds: string[] = [];
    const preservedChartIds = survivingCharts.map((c) => c.chartId);

    const isSuperseded = () =>
      this.disposed ||
      this.transitionSeq !== transitionId ||
      ctx.abortController.signal.aborted;

    const rollbackPartial = async () => {
      for (const createdId of createdChartIds) {
        const rec = this.identity.getChart(createdId);
        if (rec) {
          try {
            await this.adapter?.disposeChart?.(rec);
          } catch {
            /* ignore rollback cleanup error */
          }
          this.identity.removeChart(createdId);
          this.readiness.removeChart(createdId);
        }
      }
      for (const [chartId, prevSlot] of prevSlotsById.entries()) {
        const current = this.identity.getChart(chartId);
        if (current && current.visualSlotIndex !== prevSlot) {
          this.identity.assignSlot(chartId, prevSlot);
          try {
            await this.adapter?.moveChartSlot?.(this.identity.getChart(chartId)!, prevSlot, ctx);
          } catch {
            /* ignore rollback slot-restore adapter error */
          }
        }
      }
      for (const [chartId, prevEntry] of prevReadinessById.entries()) {
        if (prevEntry && this.identity.getChart(chartId)) {
          if (prevEntry.status === 'ready') {
            this.readiness.beginChart(chartId, prevEntry.transitionId);
            this.readiness.markReady(chartId, prevEntry.transitionId, prevEntry.lastHistoricalClosedMs);
          } else if (prevEntry.status === 'error') {
            this.readiness.beginChart(chartId, prevEntry.transitionId);
            this.readiness.markError(chartId, prevEntry.transitionId, prevEntry.error || 'Error');
          } else {
            this.readiness.beginChart(chartId, prevEntry.transitionId);
          }
        }
      }
      if (prevActiveChart && this.identity.getChart(prevActiveChart.chartId)) {
        this.identity.setActiveChart(prevActiveChart.chartId);
      }
      this.layoutType = prevLayoutType;
      this.syncSymbol = prevSyncSymbol;
    };

    try {
      // 1. Reassign visual slots for surviving charts & create new charts before removing
      //    so rollback can restore slots cleanly if creation/move fails.
      for (let slotIdx = 0; slotIdx < survivingCharts.length; slotIdx += 1) {
        if (isSuperseded()) {
          await rollbackPartial();
          return this.cancelledResult(transitionId);
        }
        const chart = survivingCharts[slotIdx];
        if (chart.visualSlotIndex !== slotIdx) {
          this.identity.assignSlot(chart.chartId, slotIdx);
          await this.adapter?.moveChartSlot?.(this.identity.getChart(chart.chartId)!, slotIdx, ctx);
          if (isSuperseded()) {
            await rollbackPartial();
            return this.cancelledResult(transitionId);
          }
        }
      }

      for (let slotIdx = survivingCharts.length; slotIdx < targetCount; slotIdx += 1) {
        if (isSuperseded()) {
          await rollbackPartial();
          return this.cancelledResult(transitionId);
        }
        const created = this.identity.createChart({
          symbol: inheritSymbol,
          timeframe: inheritTimeframe,
          chartStyle: inheritStyle,
          mode: this.mode,
          visualSlotIndex: slotIdx,
        });
        createdChartIds.push(created.chartId);
        this.readiness.beginChart(created.chartId, transitionId);

        await this.adapter?.createChart?.(created, ctx);
        if (isSuperseded()) {
          await rollbackPartial();
          return this.cancelledResult(transitionId);
        }
      }

      // 2. Remove retired charts in exact reverse visual order computed above
      for (const retired of chartsToRemove) {
        if (isSuperseded()) {
          await rollbackPartial();
          return this.cancelledResult(transitionId);
        }
        this.identity.cancelChartOperations(retired.chartId);
        await this.adapter?.disposeChart?.(retired);
        this.identity.removeChart(retired.chartId);
        this.readiness.removeChart(retired.chartId);
        removedChartIds.push(retired.chartId);
      }

      // 3. Ensure active chart identity remains valid
      if (prevActiveChart && this.identity.getChart(prevActiveChart.chartId)) {
        this.identity.setActiveChart(prevActiveChart.chartId);
      }

      // 4. Verify resulting workspace state before committing
      const finalCharts = this.identity.getAllCharts();
      if (finalCharts.length !== targetCount) {
        throw new Error(
          `Layout verification failed: expected ${targetCount} charts, found ${finalCharts.length}.`
        );
      }
      const finalActiveId = this.identity.getActiveChartId();
      if (!finalActiveId || !this.identity.getChart(finalActiveId)) {
        throw new Error('Layout verification failed: active chart is missing.');
      }

      this.layoutType = targetLayout;
      this.syncSymbol = nextSyncSymbol;

      return {
        ok: true,
        transitionId,
        layoutType: this.layoutType,
        activeChartId: finalActiveId,
        preservedChartIds,
        createdChartIds,
        removedChartIds,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await rollbackPartial();
      if (isSuperseded()) {
        return this.cancelledResult(transitionId);
      }

      console.error(`[WorkspaceLifecycle] Transition ${transitionId} (${targetLayout}) failed: ${errMsg}`);
      return {
        ok: false,
        transitionId,
        layoutType: this.layoutType,
        activeChartId: this.identity.getActiveChartId(),
        preservedChartIds: [],
        createdChartIds: [],
        removedChartIds: [],
        error: errMsg,
      };
    } finally {
      if (this.activeTransition === ctx) {
        this.activeTransition = null;
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.activeTransition && !this.activeTransition.abortController.signal.aborted) {
      this.activeTransition.abortController.abort();
    }
    this.activeTransition = null;
    this.identity.dispose();
    this.readiness.reset();
  }

  private cancelledResult(transitionId: number): LayoutTransitionResult {
    return {
      ok: false,
      transitionId,
      layoutType: this.layoutType,
      activeChartId: this.identity.getActiveChartId(),
      preservedChartIds: [],
      createdChartIds: [],
      removedChartIds: [],
      cancelled: true,
      error: 'Layout transition was superseded or cancelled.',
    };
  }
}
