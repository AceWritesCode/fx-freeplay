import type { ChartStyle } from '../../features/charting-workspace/types/workspace.ts';
import type {
  ChartIdentityManagerContract,
  ChartMode,
  ManagedChartRecord,
} from '../contracts.ts';

/**
 * Owns stable chart identities independent of visual slot indices.
 * Moving a chart between visual slots updates visualSlotIndex without
 * recreating or disposing the chart instance.
 */
export class ChartIdentityManager implements ChartIdentityManagerContract {
  private readonly chartsById = new Map<string, ManagedChartRecord>();
  private readonly abortControllersById = new Map<string, AbortController>();
  private activeChartId: string | null = null;
  private seq = 0;

  getAllCharts(): ManagedChartRecord[] {
    return Array.from(this.chartsById.values())
      .map((c) => ({ ...c, isActive: c.chartId === this.activeChartId }))
      .sort((a, b) => a.visualSlotIndex - b.visualSlotIndex);
  }

  getChart(chartId: string): ManagedChartRecord | null {
    const entry = this.chartsById.get(chartId);
    if (!entry) return null;
    return { ...entry, isActive: entry.chartId === this.activeChartId };
  }

  getChartBySlot(slotIndex: number): ManagedChartRecord | null {
    for (const entry of this.chartsById.values()) {
      if (entry.visualSlotIndex === slotIndex) {
        return { ...entry, isActive: entry.chartId === this.activeChartId };
      }
    }
    return null;
  }

  getActiveChart(): ManagedChartRecord | null {
    if (!this.activeChartId) return null;
    return this.getChart(this.activeChartId);
  }

  getActiveChartId(): string | null {
    return this.activeChartId;
  }

  setActiveChart(chartId: string): boolean {
    if (!this.chartsById.has(chartId)) {
      return false;
    }
    this.activeChartId = chartId;
    for (const entry of this.chartsById.values()) {
      entry.isActive = entry.chartId === chartId;
    }
    return true;
  }

  createChart(params: {
    symbol: string;
    timeframe: string;
    chartStyle: ChartStyle;
    mode: ChartMode;
    visualSlotIndex: number;
    preferredChartId?: string;
  }): ManagedChartRecord {
    const chartId = this.allocateChartId(params.preferredChartId);
    const isFirst = this.chartsById.size === 0;
    const record: ManagedChartRecord = {
      chartId,
      visualSlotIndex: params.visualSlotIndex,
      symbol: params.symbol,
      timeframe: params.timeframe,
      chartStyle: params.chartStyle,
      mode: params.mode,
      isActive: isFirst,
      createdAtMs: Date.now(),
      disposed: false,
    };

    this.chartsById.set(chartId, record);
    this.abortControllersById.set(chartId, new AbortController());
    if (isFirst || !this.activeChartId) {
      this.activeChartId = chartId;
      record.isActive = true;
    }

    return { ...record };
  }

  assignSlot(chartId: string, visualSlotIndex: number): boolean {
    const entry = this.chartsById.get(chartId);
    if (!entry || entry.disposed) {
      return false;
    }
    entry.visualSlotIndex = visualSlotIndex;
    return true;
  }

  updateChartMarket(chartId: string, symbol: string, timeframe: string): boolean {
    const entry = this.chartsById.get(chartId);
    if (!entry || entry.disposed) {
      return false;
    }
    entry.symbol = symbol;
    entry.timeframe = timeframe;
    return true;
  }

  removeChart(chartId: string): ManagedChartRecord | null {
    const entry = this.chartsById.get(chartId);
    if (!entry) return null;

    this.cancelChartOperations(chartId);
    this.abortControllersById.delete(chartId);
    this.chartsById.delete(chartId);

    entry.disposed = true;
    entry.isActive = false;

    if (this.activeChartId === chartId) {
      const remaining = this.getAllCharts();
      this.activeChartId = remaining[0]?.chartId ?? null;
      if (this.activeChartId) {
        const nextActive = this.chartsById.get(this.activeChartId);
        if (nextActive) nextActive.isActive = true;
      }
    }

    return { ...entry };
  }

  getChartAbortSignal(chartId: string): AbortSignal | null {
    return this.abortControllersById.get(chartId)?.signal ?? null;
  }

  cancelChartOperations(chartId: string): void {
    const current = this.abortControllersById.get(chartId);
    if (current && !current.signal.aborted) {
      current.abort();
    }
    if (this.chartsById.has(chartId)) {
      this.abortControllersById.set(chartId, new AbortController());
    }
  }

  dispose(): void {
    for (const chartId of Array.from(this.chartsById.keys())) {
      this.removeChart(chartId);
    }
    this.activeChartId = null;
  }

  private allocateChartId(preferred?: string): string {
    if (preferred && preferred.trim() && !this.chartsById.has(preferred.trim())) {
      return preferred.trim();
    }
    let candidate = `chart_${++this.seq}`;
    while (this.chartsById.has(candidate)) {
      candidate = `chart_${++this.seq}`;
    }
    return candidate;
  }
}
