import type {
  ChartReadinessEntry,
  ChartReadinessManagerContract,
} from '../contracts.ts';

/**
 * Tracks per-chart readiness keyed by stable chartId and bound to transitionId.
 * Never marks a chart ready on timeout; stale transition updates and removed-chart
 * updates are strictly rejected.
 */
export class ChartReadinessManager implements ChartReadinessManagerContract {
  private readonly entries = new Map<string, ChartReadinessEntry>();

  beginChart(chartId: string, transitionId: number): void {
    this.entries.set(chartId, {
      chartId,
      transitionId,
      status: 'initializing',
      lastHistoricalClosedMs: null,
    });
  }

  markReady(
    chartId: string,
    transitionId: number,
    lastHistoricalClosedMs: number | null
  ): boolean {
    const existing = this.entries.get(chartId);
    if (!existing || existing.transitionId !== transitionId) {
      return false;
    }
    this.entries.set(chartId, {
      chartId,
      transitionId,
      status: 'ready',
      lastHistoricalClosedMs,
    });
    return true;
  }

  markError(chartId: string, transitionId: number, error: string): boolean {
    const existing = this.entries.get(chartId);
    if (!existing || existing.transitionId !== transitionId) {
      return false;
    }
    this.entries.set(chartId, {
      chartId,
      transitionId,
      status: 'error',
      lastHistoricalClosedMs: existing.lastHistoricalClosedMs,
      error: error || 'Chart initialization failed.',
    });
    return true;
  }

  removeChart(chartId: string): void {
    this.entries.delete(chartId);
  }

  getEntry(chartId: string): ChartReadinessEntry | null {
    const entry = this.entries.get(chartId);
    return entry ? { ...entry } : null;
  }

  getAllEntries(): ChartReadinessEntry[] {
    return Array.from(this.entries.values()).map((e) => ({ ...e }));
  }

  areAllReady(chartIds: string[], transitionId?: number): boolean {
    if (chartIds.length === 0) return false;
    for (const id of chartIds) {
      const entry = this.entries.get(id);
      if (!entry || entry.status !== 'ready') {
        return false;
      }
      if (transitionId !== undefined && entry.transitionId !== transitionId) {
        return false;
      }
    }
    return true;
  }

  reset(): void {
    this.entries.clear();
  }
}
