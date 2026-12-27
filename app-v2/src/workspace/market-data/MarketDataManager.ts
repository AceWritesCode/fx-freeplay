import type { OHLCV } from '@luxalgo/vela';
import type {
  CentralizedClosedCandleWriter,
  GapRecoveryRequest,
  GapRecoveryResult,
  PairHeadSyncRequester,
  PairRefreshExecutor,
  PairSubscriptionKey,
  TimeframeImportExecutor,
} from '../contracts.ts';
import type {
  Mt5ChartDatasetHandoff,
  Mt5LoadTimeframeDatasetResult,
  Mt5NormalizedCandle,
} from '../../types/electron.d.ts';
import type { ServerBarSnapshot } from '../../features/charting-workspace/live/candleAggregator.ts';
import { CandleAggregatorManager } from './CandleAggregatorManager.ts';
import { SymbolStreamManager, type SymbolStreamSender } from './SymbolStreamManager.ts';
import { GapRecoveryManager } from '../data-sync/GapRecoveryManager.ts';
import { HistoricalDataManager } from '../data-sync/HistoricalDataManager.ts';

export interface PairRecoveredEvent {
  symbol: string;
  timeframe: string;
  handoff: Mt5ChartDatasetHandoff | null;
  lastHistoricalClosedMs: number | null;
  replayedClosedBars: ServerBarSnapshot[];
  formingBar: OHLCV | null;
}

export function mergeRecoveredHandoffWithReplayedBars(
  handoff: Mt5ChartDatasetHandoff | null,
  replayedClosedBars: ServerBarSnapshot[]
): Mt5ChartDatasetHandoff | null {
  if (!handoff) return null;
  if (!Array.isArray(replayedClosedBars) || replayedClosedBars.length === 0) {
    return handoff;
  }
  const byTime = new Map<number, Mt5NormalizedCandle>();
  for (const c of handoff.candles) {
    byTime.set(c.open_time_ms, c);
  }
  for (const b of replayedClosedBars) {
    if (!byTime.has(b.open_time_ms)) {
      byTime.set(b.open_time_ms, {
        open_time_ms: b.open_time_ms,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        tick_volume: b.tick_volume,
        real_volume: b.real_volume ?? null,
        spread: b.spread ?? null,
      });
    }
  }
  const merged = Array.from(byTime.values()).sort((a, b) => a.open_time_ms - b.open_time_ms);
  return {
    ...handoff,
    bar_count: merged.length,
    range_start_ms: merged[0]?.open_time_ms ?? handoff.range_start_ms,
    range_end_ms: merged[merged.length - 1]?.open_time_ms ?? handoff.range_end_ms,
    candles: merged,
  };
}

export interface MarketDataManagerDeps {
  sendSubscriptions: SymbolStreamSender;
  writeClosedCandle: CentralizedClosedCandleWriter;
  loadDataset: (params: { symbol: string; timeframe: string }) => Promise<Mt5LoadTimeframeDatasetResult>;
  importTimeframe: TimeframeImportExecutor;
  refreshPair?: PairRefreshExecutor;
  isMt5Connected?: () => boolean;
  syncHeadStreams?: PairHeadSyncRequester;
  getExePath?: () => string | null;
  onPairRecovered?: (event: PairRecoveredEvent) => void;
}

/**
 * Composition root for Phase 2 shared market-data services:
 * SymbolStreamManager + CandleAggregatorManager + HistoricalDataManager + GapRecoveryManager.
 */
export class MarketDataManager {
  readonly symbolStreams: SymbolStreamManager;
  readonly aggregators: CandleAggregatorManager;
  readonly historical: HistoricalDataManager;
  readonly gapRecovery: GapRecoveryManager;
  private readonly onPairRecoveredCb?: (event: PairRecoveredEvent) => void;

  constructor(deps: MarketDataManagerDeps) {
    this.onPairRecoveredCb = deps.onPairRecovered;
    this.symbolStreams = new SymbolStreamManager(deps.sendSubscriptions);
    this.historical = new HistoricalDataManager({
      loadDataset: deps.loadDataset,
      importTimeframe: deps.importTimeframe,
      refreshPair: deps.refreshPair,
      isMt5Connected: deps.isMt5Connected,
    });
    this.gapRecovery = new GapRecoveryManager({
      importOrRefreshPair: deps.importTimeframe,
      refreshPair: deps.refreshPair,
      loadDataset: deps.loadDataset,
      onRecovered: (result) => {
        if (result.ok) {
          this.historical.invalidatePair({
            symbol: result.symbol,
            timeframe: result.timeframe,
          });
          if (result.lastHistoricalClosedMs !== null) {
            this.aggregators.updateLastHistoricalClosedMs(
              { symbol: result.symbol, timeframe: result.timeframe },
              result.lastHistoricalClosedMs
            );
          }
        }
      },
    });
        this.aggregators = new CandleAggregatorManager({
      writeClosedCandle: deps.writeClosedCandle,
      syncHeadStreams: deps.syncHeadStreams,
      getExePath: deps.getExePath,
      onGapDetected: (req) => {
        const expectedEpoch = this.aggregators.getRecoveryEpoch(req) ?? undefined;
        void this.gapRecovery.recoverPair(req).then((result) => {
          if (result.ok) {
            const completion = this.aggregators.completeRecovery({
              symbol: req.symbol,
              timeframe: req.timeframe,
              lastHistoricalClosedMs: result.lastHistoricalClosedMs,
              expectedEpoch,
              deferFanOut: Boolean(deps.onPairRecovered),
            });
            if (completion.ok) {
              const mergedHandoff = mergeRecoveredHandoffWithReplayedBars(
                result.handoff,
                completion.replayedClosedBars ?? []
              );
              deps.onPairRecovered?.({
                symbol: req.symbol,
                timeframe: req.timeframe,
                handoff: mergedHandoff,
                lastHistoricalClosedMs:
                  mergedHandoff?.range_end_ms ?? result.lastHistoricalClosedMs,
                replayedClosedBars: completion.replayedClosedBars ?? [],
                formingBar: completion.formingBar ?? null,
              });
            } else if (completion.secondGapDetected || completion.overflowed) {
              this.gapRecovery.clearGuard({
                symbol: req.symbol,
                timeframe: req.timeframe,
              });
            }
          } else {
            this.aggregators.failRecovery(
              { symbol: req.symbol, timeframe: req.timeframe },
              expectedEpoch
            );
          }
        });
      },
    });
  }

  async retryRecovery(
    pair: PairSubscriptionKey,
    reason: GapRecoveryRequest['reason'] = 'manual'
  ): Promise<GapRecoveryResult> {
    const expectedEpoch = this.aggregators.beginRecovery(pair) ?? undefined;
    this.gapRecovery.clearGuard(pair);
    const result = await this.gapRecovery.recoverPair({
      symbol: pair.symbol,
      timeframe: pair.timeframe,
      reason,
    });
    if (result.ok) {
      const completion = this.aggregators.completeRecovery({
        symbol: pair.symbol,
        timeframe: pair.timeframe,
        lastHistoricalClosedMs: result.lastHistoricalClosedMs,
        expectedEpoch,
        deferFanOut: Boolean(this.onPairRecoveredCb),
      });
      if (completion.ok) {
        const mergedHandoff = mergeRecoveredHandoffWithReplayedBars(
          result.handoff,
          completion.replayedClosedBars ?? []
        );
        this.onPairRecoveredCb?.({
          symbol: pair.symbol,
          timeframe: pair.timeframe,
          handoff: mergedHandoff,
          lastHistoricalClosedMs:
            mergedHandoff?.range_end_ms ?? result.lastHistoricalClosedMs,
          replayedClosedBars: completion.replayedClosedBars ?? [],
          formingBar: completion.formingBar ?? null,
        });
      } else if (completion.secondGapDetected || completion.overflowed) {
        this.gapRecovery.clearGuard(pair);
      }
    } else {
      this.aggregators.failRecovery(pair, expectedEpoch);
    }
    return result;
  }

  dispose(): void {
    this.aggregators.dispose();
    this.symbolStreams.dispose();
  }
}
