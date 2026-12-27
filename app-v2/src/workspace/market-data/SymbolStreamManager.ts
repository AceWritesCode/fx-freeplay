import type { SymbolStreamManagerContract } from '../contracts.ts';

export interface SymbolStreamSender {
  (params: { symbols: string[]; exePath: string | null }): Promise<{ ok?: boolean } | unknown>;
}

/**
 * Owns symbol-level tick subscription reconciliation for the workspace.
 * Maintains reference counts per chartId + visible watchlist so removing one
 * chart never interrupts another chart or watchlist using the same symbol.
 */
export class SymbolStreamManager implements SymbolStreamManagerContract {
  private readonly sendSubscriptions: SymbolStreamSender;
  private readonly chartConsumersBySymbol = new Map<string, Set<string>>();
  private readonly symbolsByChart = new Map<string, Set<string>>();
  private watchlistVisible = false;
  private watchlistSymbols: string[] = [];
  private isConnected = false;
  private isActiveView = false;
  private exePath: string | null = null;
  private lastSentSymbols: string[] = [];
  private lastSentExePath: string | null = null;
  private hasSentOnce = false;
  private disposed = false;
  private pendingReconcile: Promise<void> | null = null;
  private reconcileDirty = false;

  constructor(sendSubscriptions: SymbolStreamSender) {
    this.sendSubscriptions = sendSubscriptions;
  }

  acquireChartSymbol(chartId: string, rawSymbol: string): void {
    if (this.disposed) return;
    const symbol = rawSymbol.trim();
    const cleanChartId = chartId.trim();
    if (!symbol || !cleanChartId) return;

    let consumers = this.chartConsumersBySymbol.get(symbol);
    if (!consumers) {
      consumers = new Set();
      this.chartConsumersBySymbol.set(symbol, consumers);
    }
    consumers.add(cleanChartId);

    let chartSymbols = this.symbolsByChart.get(cleanChartId);
    if (!chartSymbols) {
      chartSymbols = new Set();
      this.symbolsByChart.set(cleanChartId, chartSymbols);
    }
    chartSymbols.add(symbol);
  }

  releaseChartSymbol(chartId: string, rawSymbol: string): void {
    if (this.disposed) return;
    const symbol = rawSymbol.trim();
    const cleanChartId = chartId.trim();
    if (!symbol || !cleanChartId) return;

    const consumers = this.chartConsumersBySymbol.get(symbol);
    if (consumers) {
      consumers.delete(cleanChartId);
      if (consumers.size === 0) {
        this.chartConsumersBySymbol.delete(symbol);
      }
    }

    const chartSymbols = this.symbolsByChart.get(cleanChartId);
    if (chartSymbols) {
      chartSymbols.delete(symbol);
      if (chartSymbols.size === 0) {
        this.symbolsByChart.delete(cleanChartId);
      }
    }
  }

  releaseChartAll(chartId: string): void {
    if (this.disposed) return;
    const cleanChartId = chartId.trim();
    const chartSymbols = this.symbolsByChart.get(cleanChartId);
    if (!chartSymbols) return;

    for (const symbol of Array.from(chartSymbols)) {
      this.releaseChartSymbol(cleanChartId, symbol);
    }
  }

  setWatchlistSymbols(visible: boolean, symbols: string[]): void {
    if (this.disposed) return;
    this.watchlistVisible = Boolean(visible);
    const dedup = new Set<string>();
    for (const raw of symbols) {
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed) dedup.add(trimmed);
      }
    }
    this.watchlistSymbols = Array.from(dedup);
  }

  setConnectionContext(params: {
    isConnected: boolean;
    isActiveView: boolean;
    exePath: string | null;
  }): void {
    if (this.disposed) return;
    this.isConnected = Boolean(params.isConnected);
    this.isActiveView = Boolean(params.isActiveView);
    this.exePath = typeof params.exePath === 'string' && params.exePath.trim()
      ? params.exePath.trim()
      : null;
  }

  getChartConsumerCount(symbol: string): number {
    return this.chartConsumersBySymbol.get(symbol.trim())?.size ?? 0;
  }

  getDesiredSymbols(): string[] {
    if (!this.isConnected || !this.isActiveView) {
      return [];
    }
    const desired = new Set<string>();
    for (const [symbol, consumers] of this.chartConsumersBySymbol.entries()) {
      if (consumers.size > 0) {
        desired.add(symbol);
      }
    }
    if (this.watchlistVisible) {
      for (const sym of this.watchlistSymbols) {
        desired.add(sym);
      }
    }
    return Array.from(desired).sort();
  }

  async reconcile(): Promise<void> {
    if (this.disposed) return;
    if (this.pendingReconcile) {
      this.reconcileDirty = true;
      return this.pendingReconcile;
    }

    this.pendingReconcile = (async () => {
      do {
        this.reconcileDirty = false;
        const nextSymbols = this.getDesiredSymbols();
        const nextExe = this.exePath;

        if (
          this.hasSentOnce &&
          nextExe === this.lastSentExePath &&
          arraysEqual(nextSymbols, this.lastSentSymbols)
        ) {
          continue;
        }

        await this.sendSubscriptions({
          symbols: nextSymbols,
          exePath: nextExe,
        });

        this.hasSentOnce = true;
        this.lastSentSymbols = nextSymbols;
        this.lastSentExePath = nextExe;
      } while (this.reconcileDirty && !this.disposed);
    })().finally(() => {
      this.pendingReconcile = null;
      this.reconcileDirty = false;
    });

    return this.pendingReconcile;
  }

  dispose(): void {
    this.disposed = true;
    this.chartConsumersBySymbol.clear();
    this.symbolsByChart.clear();
    this.watchlistSymbols = [];
    this.lastSentSymbols = [];
    this.lastSentExePath = null;
    this.hasSentOnce = false;
  }
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
