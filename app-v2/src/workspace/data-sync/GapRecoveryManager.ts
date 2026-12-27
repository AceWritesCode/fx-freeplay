import { serializedTimeframeImport } from '../../features/charting-workspace/live/datasetSyncCoordinator.ts';
import { makePairKey } from '../../features/charting-workspace/live/candleAggregator.ts';
import { verifyCandleSeriesIntegrity } from './CandleTimeUtility.ts';
import type { Mt5ChartDatasetHandoff, Mt5LoadTimeframeDatasetResult } from '../../types/electron.d.ts';
import type {
  GapRecoveryManagerContract,
  GapRecoveryRequest,
  GapRecoveryResult,
  PairRefreshExecutor,
  PairSubscriptionKey,
  TimeframeImportExecutor,
} from '../contracts.ts';

export interface GapRecoveryManagerDeps {
  importOrRefreshPair: TimeframeImportExecutor;
  refreshPair?: PairRefreshExecutor;
  loadDataset?: (params: { symbol: string; timeframe: string }) => Promise<Mt5LoadTimeframeDatasetResult>;
  onRecovered?: (result: GapRecoveryResult) => void;
}

/**
 * Handles per-(symbol, timeframe) gap detection and recovery across all charts,
 * replacing active-chart-only refresh triggers. Only guards a headTimestampMs
 * AFTER recovery succeeds so failed or interrupted syncs remain retryable.
 */
export class GapRecoveryManager implements GapRecoveryManagerContract {
  private readonly deps: GapRecoveryManagerDeps;
  private readonly inFlightRecoveries = new Map<string, Promise<GapRecoveryResult>>();
  private readonly succeededHeadGuard = new Map<string, number>();
  private readonly latestAttemptByPair = new Map<string, number>();

  constructor(deps: GapRecoveryManagerDeps) {
    this.deps = deps;
  }

  isRecovering(pair: PairSubscriptionKey): boolean {
    return this.inFlightRecoveries.has(makePairKey(pair.symbol, pair.timeframe));
  }

  clearGuard(pair: PairSubscriptionKey): void {
    this.succeededHeadGuard.delete(makePairKey(pair.symbol, pair.timeframe));
  }

  async recoverPair(
    request: GapRecoveryRequest,
    signal?: AbortSignal
  ): Promise<GapRecoveryResult> {
    const symbol = request.symbol.trim();
    const timeframe = request.timeframe.trim();
    const key = makePairKey(symbol, timeframe);

    if (
      typeof request.headTimestampMs === 'number' &&
      this.succeededHeadGuard.get(key) === request.headTimestampMs
    ) {
      return {
        ok: true,
        symbol,
        timeframe,
        handoff: null,
        lastHistoricalClosedMs: request.headTimestampMs,
      };
    }

    const existing = this.inFlightRecoveries.get(key);
    if (existing) {
      return existing;
    }

    const run = this.executeRecovery(key, symbol, timeframe, request, signal);
    this.inFlightRecoveries.set(key, run);
    return run;
  }

  private async executeRecovery(
    key: string,
    symbol: string,
    timeframe: string,
    request: GapRecoveryRequest,
    signal?: AbortSignal
  ): Promise<GapRecoveryResult> {
    if (signal?.aborted) {
      this.inFlightRecoveries.delete(key);
      return {
        ok: false,
        symbol,
        timeframe,
        handoff: null,
        lastHistoricalClosedMs: null,
        error: 'Gap recovery cancelled.',
      };
    }

    const seq = (this.latestAttemptByPair.get(key) ?? 0) + 1;
    this.latestAttemptByPair.set(key, seq);
    const isStaleOrAborted = (): boolean =>
      Boolean(signal?.aborted) || this.latestAttemptByPair.get(key) !== seq;

    try {
      if (this.deps.refreshPair) {
        const refreshRes = await serializedTimeframeImport(symbol, timeframe, () =>
          this.deps.refreshPair!({ symbol, timeframe })
        );

        if (isStaleOrAborted()) {
          return {
            ok: false,
            symbol,
            timeframe,
            handoff: null,
            lastHistoricalClosedMs: null,
            error: 'Gap recovery cancelled or superseded after refresh.',
          };
        }

        if (!refreshRes.ok) {
          return {
            ok: false,
            symbol,
            timeframe,
            handoff: null,
            lastHistoricalClosedMs: null,
            error:
              refreshRes.error_message ||
              `Gap recovery refresh failed for ${symbol} (${timeframe}).`,
          };
        }

        let handoff: Mt5ChartDatasetHandoff | null = refreshRes.handoff ?? null;
        if (!handoff && this.deps.loadDataset) {
          const loadRes = await this.deps.loadDataset({ symbol, timeframe });
          if (isStaleOrAborted()) {
            return {
              ok: false,
              symbol,
              timeframe,
              handoff: null,
              lastHistoricalClosedMs: null,
              error: 'Gap recovery cancelled or superseded after DB load.',
            };
          }
          if (loadRes?.ok && loadRes.status === 'ready' && loadRes.handoff) {
            handoff = loadRes.handoff;
          }
        }

        if (!handoff && (refreshRes.status !== 'up_to_date' || Boolean(this.deps.loadDataset))) {
          return {
            ok: false,
            symbol,
            timeframe,
            handoff: null,
            lastHistoricalClosedMs: null,
            error: `Gap recovery refresh reported ${refreshRes.status} for ${symbol} (${timeframe}) without a valid DB handoff.`,
          };
        }

        let lastClosedMs: number | null = refreshRes.lastHistoricalClosedMs ?? null;
        if (handoff) {
          const integrity = verifyCandleSeriesIntegrity(handoff.candles, timeframe, null, {
            checkFixedGaps: false,
          });
          if (!integrity.valid) {
            return {
              ok: false,
              symbol,
              timeframe,
              handoff: null,
              lastHistoricalClosedMs: null,
              error: `Gap recovery dataset failed integrity verification for ${symbol} (${timeframe}).`,
            };
          }
          lastClosedMs = integrity.latestMs ?? handoff.range_end_ms ?? null;
        }

        if (typeof request.headTimestampMs === 'number') {
          this.succeededHeadGuard.set(key, request.headTimestampMs);
        }

        const result: GapRecoveryResult = {
          ok: true,
          symbol,
          timeframe,
          handoff,
          lastHistoricalClosedMs: lastClosedMs,
        };
        this.deps.onRecovered?.(result);
        return result;
      }

      const res = await serializedTimeframeImport(symbol, timeframe, () =>
        this.deps.importOrRefreshPair({ symbol, timeframe })
      );

      if (isStaleOrAborted()) {
        return {
          ok: false,
          symbol,
          timeframe,
          handoff: null,
          lastHistoricalClosedMs: null,
          error: 'Gap recovery cancelled after import.',
        };
      }

      if (!res?.ok || !res.handoff) {
        return {
          ok: false,
          symbol,
          timeframe,
          handoff: null,
          lastHistoricalClosedMs: null,
          error: res?.error_message || `Gap recovery failed for ${symbol} (${timeframe}).`,
        };
      }

      const lastClosedMs = res.handoff.range_end_ms ?? null;
      if (typeof request.headTimestampMs === 'number') {
        this.succeededHeadGuard.set(key, request.headTimestampMs);
      }

      const result: GapRecoveryResult = {
        ok: true,
        symbol,
        timeframe,
        handoff: res.handoff,
        lastHistoricalClosedMs: lastClosedMs,
      };
      this.deps.onRecovered?.(result);
      return result;
    } catch (err) {
      return {
        ok: false,
        symbol,
        timeframe,
        handoff: null,
        lastHistoricalClosedMs: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.inFlightRecoveries.delete(key);
    }
  }
}
