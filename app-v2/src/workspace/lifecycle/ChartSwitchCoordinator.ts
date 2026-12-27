import type {
  ChartSwitchCoordinatorContract,
  ChartSwitchRenderAdapter,
  ChartSwitchRequest,
  ChartSwitchResult,
  ChartSwitchStage,
  ChartSwitchState,
} from '../contracts.ts';
import type { MarketDataManager } from '../market-data/MarketDataManager.ts';
import type { WorkspaceLifecycleController } from './WorkspaceLifecycleController.ts';

interface AttachedConsumerMeta {
  switchId: number;
  symbol: string;
  timeframe: string;
  durationMs: number | null;
  lastHistoricalClosedMs: number | null;
  brokerTimezone?: string | null;
  detach: () => void;
}

/**
 * Coordinates controlled symbol and timeframe transitions for individual charts
 * while delegating chart identity/readiness to WorkspaceLifecycleController and
 * shared market-data ownership to MarketDataManager.
 */
let coordSeq = 0;

export class ChartSwitchCoordinator implements ChartSwitchCoordinatorContract {
  readonly coordId = `coord_${++coordSeq}`;
  private readonly lifecycle: WorkspaceLifecycleController;
  private readonly marketData: MarketDataManager;
  private readonly renderAdapter: ChartSwitchRenderAdapter;

  private switchSeq = 0;
  private disposed = false;
  private readonly latestSwitchIdByChart = new Map<string, number>();
  private readonly activeAbortByChart = new Map<string, AbortController>();
  private readonly switchQueueByChart = new Map<string, Promise<unknown>>();
  private readonly switchStateByChart = new Map<string, ChartSwitchState>();
  private readonly lastRequestByChart = new Map<string, ChartSwitchRequest>();
  private readonly attachedByChart = new Map<string, AttachedConsumerMeta>();

  constructor(deps: {
    lifecycle: WorkspaceLifecycleController;
    marketData: MarketDataManager;
    renderAdapter: ChartSwitchRenderAdapter;
  }) {
    this.lifecycle = deps.lifecycle;
    this.marketData = deps.marketData;
    this.renderAdapter = deps.renderAdapter;
  }

  getSwitchState(chartId: string): ChartSwitchState | null {
    const state = this.switchStateByChart.get(chartId);
    return state ? { ...state } : null;
  }

  cancelChartSwitch(chartId: string): void {
    const activeAc = this.activeAbortByChart.get(chartId);
    if (activeAc && !activeAc.signal.aborted) {
      activeAc.abort();
    }
  }

  async retryLastSwitch(chartId: string): Promise<ChartSwitchResult> {
    const last = this.lastRequestByChart.get(chartId);
    if (!last) {
      return {
        ok: false,
        chartId,
        switchId: this.switchSeq,
        stage: 'error',
        symbol: '',
        timeframe: '',
        error: `No previous switch request recorded for chart '${chartId}'.`,
      };
    }
    return this.switchChart(last);
  }

  async switchChart(request: ChartSwitchRequest): Promise<ChartSwitchResult> {
    const chartId = request.chartId.trim();
    const targetSymbol = request.symbol.trim();
    const targetTimeframe = request.timeframe.trim();

    if (this.disposed) {
      return {
        ok: false,
        chartId,
        switchId: this.switchSeq,
        stage: 'error',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        error: 'ChartSwitchCoordinator has been disposed.',
      };
    }

    if (!chartId || !targetSymbol || !targetTimeframe) {
      return {
        ok: false,
        chartId,
        switchId: this.switchSeq,
        stage: 'error',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        error: 'chartId, symbol, and timeframe must be non-empty.',
      };
    }

    if (!this.lifecycle.identity.getChart(chartId)) {
      return {
        ok: false,
        chartId,
        switchId: this.switchSeq,
        stage: 'cancelled',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        cancelled: true,
        error: `Chart '${chartId}' does not exist in workspace.`,
      };
    }

    // Idempotent short-circuit: if chart is already attached & ready on the exact target pair with no active switch, keep stream intact
    const currentAttached = this.attachedByChart.get(chartId);
    const currentState = this.switchStateByChart.get(chartId);
    if (
      !this.activeAbortByChart.has(chartId) &&
      currentAttached &&
      currentAttached.symbol === targetSymbol &&
      currentAttached.timeframe === targetTimeframe &&
      currentState?.stage === 'ready'
    ) {
      return {
        ok: true,
        chartId,
        switchId: currentAttached.switchId,
        stage: 'ready',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
      };
    }

    // Cancel any in-flight switch for this chart and enqueue after its cleanup/rollback
    this.cancelChartSwitch(chartId);

    const switchId = ++this.switchSeq;
    this.latestSwitchIdByChart.set(chartId, switchId);
    this.lastRequestByChart.set(chartId, {
      ...request,
      chartId,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
    });

    const prevQueue = this.switchQueueByChart.get(chartId) ?? Promise.resolve();
    const run = prevQueue
      .catch(() => {})
      .then(() =>
        this.executeSwitch(switchId, {
          ...request,
          chartId,
          symbol: targetSymbol,
          timeframe: targetTimeframe,
        })
      );
    this.switchQueueByChart.set(chartId, run.catch(() => {}));
    return run;
  }

  private async executeSwitch(
    switchId: number,
    request: ChartSwitchRequest
  ): Promise<ChartSwitchResult> {
    const { chartId, symbol: targetSymbol, timeframe: targetTimeframe } = request;
    const chartRecord = this.lifecycle.identity.getChart(chartId);
    if (this.disposed || !chartRecord || this.latestSwitchIdByChart.get(chartId) !== switchId) {
      return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
    }

    const ac = new AbortController();
    this.activeAbortByChart.set(chartId, ac);

    const chartSignal = this.lifecycle.identity.getChartAbortSignal(chartId);
    const onChartAbort = () => {
      if (!ac.signal.aborted) ac.abort();
    };
    if (chartSignal) {
      if (chartSignal.aborted) ac.abort();
      else chartSignal.addEventListener('abort', onChartAbort, { once: true });
    }

    const isStale = () =>
      this.disposed ||
      ac.signal.aborted ||
      this.latestSwitchIdByChart.get(chartId) !== switchId ||
      !this.lifecycle.identity.getChart(chartId);

    const prevSymbol = chartRecord.symbol;
    const prevAttached = this.attachedByChart.get(chartId) ?? null;
    const isSymbolChange = prevSymbol !== targetSymbol;

    let acquiredTargetSymbol = false;
    let attachedTargetDetach: (() => void) | null = null;

    const setStage = (stage: ChartSwitchStage, error?: string) => {
      this.switchStateByChart.set(chartId, {
        chartId,
        switchId,
        stage,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        error,
      });
    };

    const cleanupForRemovedChart = async () => {
      attachedTargetDetach?.();
      attachedTargetDetach = null;
      if (this.latestSwitchIdByChart.get(chartId) === switchId) {
        const cur = this.attachedByChart.get(chartId);
        if (cur && cur.switchId <= switchId) {
          cur.detach();
          this.attachedByChart.delete(chartId);
        }
        this.marketData.symbolStreams.releaseChartAll(chartId);
        await this.marketData.symbolStreams.reconcile().catch(() => {});
      }
    };

    const rollbackToPrevious = async (): Promise<boolean> => {
      if (this.latestSwitchIdByChart.get(chartId) !== switchId) {
        attachedTargetDetach?.();
        attachedTargetDetach = null;
        return false;
      }
      setStage('rolling_back');
      attachedTargetDetach?.();
      attachedTargetDetach = null;

      if (!this.lifecycle.identity.getChart(chartId) || this.disposed) {
        await cleanupForRemovedChart();
        return false;
      }

      if (isSymbolChange && acquiredTargetSymbol) {
        this.marketData.symbolStreams.releaseChartSymbol(chartId, targetSymbol);
      }
      if (prevAttached) {
        this.marketData.symbolStreams.acquireChartSymbol(chartId, prevAttached.symbol);
      }
      await this.marketData.symbolStreams.reconcile().catch(() => {});

      if (prevAttached) {
        const detach = this.marketData.aggregators.attachConsumer(
          { symbol: prevAttached.symbol, timeframe: prevAttached.timeframe },
          {
            durationMs: prevAttached.durationMs,
            lastHistoricalClosedMs: prevAttached.lastHistoricalClosedMs,
            brokerTimezone: prevAttached.brokerTimezone ?? null,
          },
          {
            chartId,
            onFormingBar: (bar) =>
              this.renderAdapter.onFormingBar(chartId, bar, {
                symbol: prevAttached.symbol,
                timeframe: prevAttached.timeframe,
              }),
            onStatusChange: (status) => this.renderAdapter.onStatusChange?.(chartId, status),
          }
        );
        this.attachedByChart.set(chartId, {
          ...prevAttached,
          switchId,
          detach,
        });
        this.lifecycle.identity.updateChartMarket(chartId, prevAttached.symbol, prevAttached.timeframe);
      }
      return Boolean(prevAttached);
    };

    try {
      // 1. Detach from previous aggregator only when switching to a different pair
      setStage('detaching');
      const isSamePair = Boolean(
        prevAttached &&
        prevAttached.symbol === targetSymbol &&
        prevAttached.timeframe === targetTimeframe
      );
      if (prevAttached && !isSamePair) {
        prevAttached.detach();
        this.attachedByChart.delete(chartId);
      }

      if (isStale()) {
        if (!this.lifecycle.identity.getChart(chartId)) {
          await cleanupForRemovedChart();
        }
        return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
      }

      // 2. Verify historical data (shared per-pair dedup, never cancelled for other consumers)
      setStage('verifying_history');
      const histRes = await this.marketData.historical.verifyAndLoadPair(
        { symbol: targetSymbol, timeframe: targetTimeframe },
        { signal: ac.signal }
      );

      if (isStale()) {
        if (!this.lifecycle.identity.getChart(chartId)) {
          await cleanupForRemovedChart();
        }
        return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
      }

      if (!histRes.ok || !histRes.handoff) {
        const errMsg = histRes.error || `Historical verification failed for ${targetSymbol} (${targetTimeframe}).`;
        const rolledBack = await rollbackToPrevious();
        setStage('error', errMsg);
        this.lifecycle.markChartError(chartId, this.lifecycle.getCurrentTransitionId(), errMsg);
        return {
          ok: false,
          chartId,
          switchId,
          stage: 'error',
          symbol: targetSymbol,
          timeframe: targetTimeframe,
          rolledBack,
          error: errMsg,
        };
      }

      // 3. Load target dataset into chart before attaching live stream/aggregator so no live bar arrives on stale history
      setStage('loading_chart');
      await this.renderAdapter.loadChartDataset({
        chartId,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        handoff: histRes.handoff,
        signal: ac.signal,
      });

      if (isStale()) {
        if (!this.lifecycle.identity.getChart(chartId)) {
          await cleanupForRemovedChart();
        } else {
          await rollbackToPrevious();
        }
        return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
      }

      // 4. Attach to target symbol stream (idempotent per chartId+symbol) and shared candle aggregator
      setStage('attaching');
      this.marketData.symbolStreams.acquireChartSymbol(chartId, targetSymbol);
      acquiredTargetSymbol = true;
      await this.marketData.symbolStreams.reconcile();

      if (isStale()) {
        if (!this.lifecycle.identity.getChart(chartId)) {
          await cleanupForRemovedChart();
        } else {
          await rollbackToPrevious();
        }
        return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
      }

      attachedTargetDetach = this.marketData.aggregators.attachConsumer(
        { symbol: targetSymbol, timeframe: targetTimeframe },
        {
          durationMs: request.durationMs,
          lastHistoricalClosedMs: histRes.lastHistoricalClosedMs,
          brokerTimezone: request.brokerTimezone ?? null,
        },
        {
          chartId,
          onFormingBar: (bar) =>
            this.renderAdapter.onFormingBar(chartId, bar, {
              symbol: targetSymbol,
              timeframe: targetTimeframe,
            }),
          onStatusChange: (status) => this.renderAdapter.onStatusChange?.(chartId, status),
        }
      );

      // 5. Commit new configuration and release old symbol stream if refcount drops to 0
      this.attachedByChart.set(chartId, {
        switchId,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        durationMs: request.durationMs,
        lastHistoricalClosedMs: histRes.lastHistoricalClosedMs,
        brokerTimezone: request.brokerTimezone ?? null,
        detach: attachedTargetDetach,
      });
      this.lifecycle.identity.updateChartMarket(chartId, targetSymbol, targetTimeframe);

      const tid = this.lifecycle.getCurrentTransitionId();
      this.lifecycle.readiness.beginChart(chartId, tid);
      this.lifecycle.markChartReady(chartId, tid, histRes.lastHistoricalClosedMs);

      if (isSymbolChange && prevSymbol) {
        this.marketData.symbolStreams.releaseChartSymbol(chartId, prevSymbol);
        try {
          await this.marketData.symbolStreams.reconcile();
        } catch {
          // Non-fatal: refcount was already released; next reconcile() will sync MT5 subscriptions.
        }
      }

      setStage('ready');
      return {
        ok: true,
        chartId,
        switchId,
        stage: 'ready',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
      };
    } catch (err) {
      if (isStale()) {
        if (!this.lifecycle.identity.getChart(chartId)) {
          await cleanupForRemovedChart();
        } else {
          await rollbackToPrevious();
        }
        return this.makeCancelledResult(chartId, switchId, targetSymbol, targetTimeframe);
      }

      const errMsg = err instanceof Error ? err.message : String(err);
      const rolledBack = await rollbackToPrevious();
      setStage('error', errMsg);
      this.lifecycle.markChartError(chartId, this.lifecycle.getCurrentTransitionId(), errMsg);
      return {
        ok: false,
        chartId,
        switchId,
        stage: 'error',
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        rolledBack,
        error: errMsg,
      };
    } finally {
      if (chartSignal) {
        chartSignal.removeEventListener('abort', onChartAbort);
      }
      if (this.activeAbortByChart.get(chartId) === ac) {
        this.activeAbortByChart.delete(chartId);
      }
    }
  }

  /**
   * Release all coordinator-owned stream and aggregator resources for a removed chart.
   */
  async releaseChart(chartId: string): Promise<void> {
    const activeAc = this.activeAbortByChart.get(chartId);
    if (activeAc && !activeAc.signal.aborted) {
      activeAc.abort();
    }
    this.activeAbortByChart.delete(chartId);

    const attached = this.attachedByChart.get(chartId);
    if (attached) {
      attached.detach();
      this.attachedByChart.delete(chartId);
    }

    this.switchStateByChart.delete(chartId);
    this.latestSwitchIdByChart.delete(chartId);
    this.lastRequestByChart.delete(chartId);
    this.marketData.symbolStreams.releaseChartAll(chartId);
    try {
      await this.marketData.symbolStreams.reconcile();
    } catch {
      // Non-fatal: refcount was released; next reconcile() will sync MT5 subscriptions.
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const ac of this.activeAbortByChart.values()) {
      if (!ac.signal.aborted) ac.abort();
    }
    this.activeAbortByChart.clear();
    for (const meta of this.attachedByChart.values()) {
      meta.detach();
    }
    this.attachedByChart.clear();
    this.switchStateByChart.clear();
    this.latestSwitchIdByChart.clear();
    this.lastRequestByChart.clear();
  }

  private makeCancelledResult(
    chartId: string,
    switchId: number,
    symbol: string,
    timeframe: string
  ): ChartSwitchResult {
    this.switchStateByChart.set(chartId, {
      chartId,
      switchId,
      stage: 'cancelled',
      symbol,
      timeframe,
    });
    return {
      ok: false,
      chartId,
      switchId,
      stage: 'cancelled',
      symbol,
      timeframe,
      cancelled: true,
      error: 'Chart switch was superseded or cancelled.',
    };
  }
}
