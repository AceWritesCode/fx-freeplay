import {
  deduplicatedDatasetLoad,
  serializedTimeframeImport,
} from '../../features/charting-workspace/live/datasetSyncCoordinator.ts';
import { makePairKey } from '../../features/charting-workspace/live/candleAggregator.ts';
import type { Mt5ChartDatasetHandoff, Mt5LoadTimeframeDatasetResult } from '../../types/electron.d.ts';
import type {
  HistoricalDataManagerContract,
  HistoricalVerificationResult,
  PairRefreshExecutor,
  PairSubscriptionKey,
  TimeframeImportExecutor,
} from '../contracts.ts';
import { verifyCandleSeriesIntegrity, type SeriesIntegrityReport } from './CandleTimeUtility.ts';

export interface HistoricalDataManagerDeps {
  loadDataset: (params: { symbol: string; timeframe: string }) => Promise<Mt5LoadTimeframeDatasetResult>;
  importTimeframe: TimeframeImportExecutor;
  refreshPair?: PairRefreshExecutor;
  isMt5Connected?: () => boolean;
  verifyDbHead?: (params: {
    symbol: string;
    timeframe: string;
    lastHistoricalClosedMs: number | null;
  }) => Promise<{ upToDate: boolean; error?: string }>;
}

function summarizeIntegrityIssues(report: SeriesIntegrityReport): string[] {
  const issues: string[] = [];
  if (report.candleCount === 0) issues.push('Dataset contains zero candles.');
  if (report.duplicateTimestamps.length > 0) {
    issues.push(`Found ${report.duplicateTimestamps.length} duplicate candle timestamp(s).`);
  }
  if (report.outOfOrderIndices.length > 0) {
    issues.push(`Found ${report.outOfOrderIndices.length} out-of-order candle(s).`);
  }
  if (report.invalidOhlcIndices.length > 0) {
    issues.push(`Found ${report.invalidOhlcIndices.length} candle(s) with invalid OHLC invariants.`);
  }
  if (report.missingBucketStartsMs.length > 0) {
    issues.push(`Found ${report.missingBucketStartsMs.length} missing candle bucket(s).`);
  }
  return issues;
}

/**
 * Coordinates historical dataset verification and serialized MT5 imports per unique
 * (symbol, canonicalTimeframe) pair, with integrity checks and AbortSignal awareness.
 */
export class HistoricalDataManager implements HistoricalDataManagerContract {
  private readonly deps: HistoricalDataManagerDeps;
  private readonly verifiedCache = new Map<string, Mt5ChartDatasetHandoff>();
  private readonly mt5VerifiedPairs = new Set<string>();
  private readonly invalidationEpochByPair = new Map<string, number>();
  private globalInvalidationEpoch = 0;

  constructor(deps: HistoricalDataManagerDeps) {
    this.deps = deps;
  }

  async verifyAndLoadPair(
    pair: PairSubscriptionKey,
    options: {
      signal?: AbortSignal;
      durationMs?: number | null;
      checkFixedGaps?: boolean;
      allowImport?: boolean;
      forceRefresh?: boolean;
    } = {}
  ): Promise<HistoricalVerificationResult> {
    const symbol = pair.symbol.trim();
    const timeframe = pair.timeframe.trim();
    const key = makePairKey(symbol, timeframe);
    const durationMs = options.durationMs ?? null;

    if (options.forceRefresh) {
      this.verifiedCache.delete(key);
      this.mt5VerifiedPairs.delete(key);
      this.invalidationEpochByPair.set(key, (this.invalidationEpochByPair.get(key) ?? 0) + 1);
    }

    const startGlobalEpoch = this.globalInvalidationEpoch;
    const startPairEpoch = this.invalidationEpochByPair.get(key) ?? 0;

    const isCancelledOrStale = (): boolean =>
      Boolean(options.signal?.aborted) ||
      this.globalInvalidationEpoch !== startGlobalEpoch ||
      (this.invalidationEpochByPair.get(key) ?? 0) !== startPairEpoch;

    if (options.signal?.aborted) {
      return {
        ok: false,
        symbol,
        timeframe,
        status: 'error',
        verificationAction: 'skipped',
        handoff: null,
        lastHistoricalClosedMs: null,
        error: 'Historical verification was cancelled.',
      };
    }

    const mt5Connected = this.deps.isMt5Connected ? this.deps.isMt5Connected() : false;
    const hasRefreshBridge = Boolean(this.deps.refreshPair);

    if (!options.forceRefresh) {
      const cached = this.verifiedCache.get(key);
      const canUseCache =
        cached &&
        Array.isArray(cached.candles) &&
        cached.candles.length > 0 &&
        (!hasRefreshBridge || !mt5Connected || this.mt5VerifiedPairs.has(key));
      if (canUseCache) {
        return {
          ok: true,
          symbol,
          timeframe,
          status: 'ready',
          verificationAction: 'cached',
          handoff: cached,
          lastHistoricalClosedMs: cached.range_end_ms ?? null,
        };
      }
    } else {
      this.verifiedCache.delete(key);
      this.mt5VerifiedPairs.delete(key);
    }

    try {
      if (hasRefreshBridge && this.deps.refreshPair) {
        if (mt5Connected && options.allowImport !== false) {
          const refreshRes = await serializedTimeframeImport(symbol, timeframe, () =>
            this.deps.refreshPair!({ symbol, timeframe })
          );

          if (isCancelledOrStale()) {
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'error',
              verificationAction: 'skipped',
              handoff: null,
              lastHistoricalClosedMs: null,
              error: 'Historical verification was cancelled or superseded.',
            };
          }

          if (!refreshRes.ok) {
            if (refreshRes.cancelled) {
              return {
                ok: false,
                symbol,
                timeframe,
                status: 'error',
                verificationAction: 'skipped',
                handoff: null,
                lastHistoricalClosedMs: null,
                error: refreshRes.error_message || 'Historical refresh was cancelled.',
              };
            }
            const errCode = refreshRes.error_code || '';
            if (
              errCode === 'MT5_ACCOUNT_MISMATCH' ||
              errCode === 'ACCOUNT_MISMATCH' ||
              errCode === 'SERVER_MISMATCH' ||
              errCode === 'LOGIN_MISMATCH'
            ) {
              const fallbackLoad = await deduplicatedDatasetLoad(symbol, timeframe, () =>
                this.deps.loadDataset({ symbol, timeframe })
              );
              if (fallbackLoad?.ok && fallbackLoad.status === 'ready' && fallbackLoad.handoff) {
                return {
                  ok: true,
                  symbol,
                  timeframe,
                  status: 'unverified_offline',
                  verificationAction: 'unverified_offline',
                  handoff: fallbackLoad.handoff,
                  lastHistoricalClosedMs: fallbackLoad.handoff.range_end_ms ?? null,
                };
              }
            }
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'incomplete',
              verificationAction: 'failed',
              handoff: null,
              lastHistoricalClosedMs: null,
              error: refreshRes.error_message || `Failed to refresh ${symbol} (${timeframe}) from MT5.`,
            };
          }

          let handoff: Mt5ChartDatasetHandoff | null = refreshRes.handoff ?? null;
          if (!handoff) {
            const loadRes = await deduplicatedDatasetLoad(symbol, timeframe, () =>
              this.deps.loadDataset({ symbol, timeframe })
            );
            if (isCancelledOrStale()) {
              return {
                ok: false,
                symbol,
                timeframe,
                status: 'error',
                verificationAction: 'skipped',
                handoff: null,
                lastHistoricalClosedMs: null,
                error: 'Historical verification was cancelled or superseded.',
              };
            }
            if (loadRes?.ok && loadRes.status === 'ready' && loadRes.handoff) {
              handoff = loadRes.handoff;
            }
          }

          if (!handoff) {
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'incomplete',
              verificationAction: 'failed',
              handoff: null,
              lastHistoricalClosedMs: null,
              error: `MT5 refresh reported ${refreshRes.status} for ${symbol} (${timeframe}), but local DB read-back is missing.`,
            };
          }

          const postIntegrity = verifyCandleSeriesIntegrity(
            handoff.candles,
            timeframe,
            durationMs,
            { checkFixedGaps: Boolean(options.checkFixedGaps) }
          );
          if (!postIntegrity.valid) {
            const postIssues = summarizeIntegrityIssues(postIntegrity);
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'incomplete',
              verificationAction: 'failed',
              handoff: null,
              lastHistoricalClosedMs: null,
              integrityIssues: postIssues,
              error: `Refreshed dataset failed integrity verification: ${postIssues.join(' ')}`,
            };
          }

          this.verifiedCache.set(key, handoff);
          this.mt5VerifiedPairs.add(key);
          const wasUpdated =
            refreshRes.status === 'incremental' || refreshRes.status === 'full_replacement';
          return {
            ok: true,
            symbol,
            timeframe,
            status: wasUpdated ? 'imported' : 'ready',
            verificationAction: wasUpdated ? 'refreshed' : 'verified_mt5',
            handoff,
            lastHistoricalClosedMs: handoff.range_end_ms ?? null,
          };
        }

        // MT5 is disconnected (or import disallowed): load local DB explicitly as unverified_offline
        const loadRes = await deduplicatedDatasetLoad(symbol, timeframe, () =>
          this.deps.loadDataset({ symbol, timeframe })
        );
        if (isCancelledOrStale()) {
          return {
            ok: false,
            symbol,
            timeframe,
            status: 'error',
            verificationAction: 'skipped',
            handoff: null,
            lastHistoricalClosedMs: null,
            error: 'Historical verification was cancelled or superseded.',
          };
        }

        if (loadRes?.ok && loadRes.status === 'ready' && loadRes.handoff) {
          const integrity = verifyCandleSeriesIntegrity(
            loadRes.handoff.candles,
            timeframe,
            durationMs,
            { checkFixedGaps: Boolean(options.checkFixedGaps) }
          );
          if (!integrity.valid) {
            const issues = summarizeIntegrityIssues(integrity);
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'incomplete',
              verificationAction: 'failed',
              handoff: null,
              lastHistoricalClosedMs: null,
              integrityIssues: issues,
              error: `Local dataset failed integrity verification while offline: ${issues.join(' ')}`,
            };
          }
          return {
            ok: true,
            symbol,
            timeframe,
            status: 'unverified_offline',
            verificationAction: 'unverified_offline',
            handoff: loadRes.handoff,
            lastHistoricalClosedMs: loadRes.handoff.range_end_ms ?? null,
          };
        }

        return {
          ok: false,
          symbol,
          timeframe,
          status: 'unverified_offline',
          verificationAction: 'unverified_offline',
          handoff: null,
          lastHistoricalClosedMs: null,
          error:
            loadRes?.error_message ||
            `MT5 disconnected and no local dataset is available for ${symbol} (${timeframe}).`,
        };
      }

      const loadRes = await deduplicatedDatasetLoad(symbol, timeframe, () =>
        this.deps.loadDataset({ symbol, timeframe })
      );

      if (isCancelledOrStale()) {
        return {
          ok: false,
          symbol,
          timeframe,
          status: 'error',
          verificationAction: 'skipped',
          handoff: null,
          lastHistoricalClosedMs: null,
          error: 'Historical verification was cancelled.',
        };
      }

      let needsImport = loadRes?.status === 'needs_import';
      let integrityIssues: string[] = [];

      if (loadRes?.ok && loadRes.status === 'ready' && loadRes.handoff) {
        if ((loadRes as { from_other_account?: boolean }).from_other_account) {
          return {
            ok: true,
            symbol,
            timeframe,
            status: 'unverified_offline',
            verificationAction: 'unverified_offline',
            handoff: loadRes.handoff,
            lastHistoricalClosedMs: loadRes.handoff.range_end_ms ?? null,
          };
        }
        const integrity = verifyCandleSeriesIntegrity(
          loadRes.handoff.candles,
          timeframe,
          durationMs,
          { checkFixedGaps: Boolean(options.checkFixedGaps) }
        );
        integrityIssues = summarizeIntegrityIssues(integrity);

        if (integrity.valid && this.deps.verifyDbHead) {
          const headCheck = await this.deps.verifyDbHead({
            symbol,
            timeframe,
            lastHistoricalClosedMs: loadRes.handoff.range_end_ms ?? null,
          });
          if (isCancelledOrStale()) {
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'error',
              verificationAction: 'skipped',
              handoff: null,
              lastHistoricalClosedMs: null,
              error: 'Historical verification was cancelled.',
            };
          }
          if (!headCheck.upToDate) {
            needsImport = true;
          }
        }

        if (integrity.valid && !needsImport) {
          this.verifiedCache.set(key, loadRes.handoff);
          return {
            ok: true,
            symbol,
            timeframe,
            status: 'ready',
            verificationAction: 'verified_db',
            handoff: loadRes.handoff,
            lastHistoricalClosedMs: loadRes.handoff.range_end_ms ?? null,
          };
        }

        if (!integrity.valid) {
          needsImport = true;
        }
      }

      if (needsImport && options.allowImport !== false) {
        const importRes = await serializedTimeframeImport(symbol, timeframe, () =>
          this.deps.importTimeframe({ symbol, timeframe })
        );

        if (isCancelledOrStale()) {
          return {
            ok: false,
            symbol,
            timeframe,
            status: 'error',
            verificationAction: 'skipped',
            handoff: null,
            lastHistoricalClosedMs: null,
            error: 'Historical import result discarded due to cancellation.',
          };
        }

        if (importRes?.ok && importRes.handoff) {
          const postIntegrity = verifyCandleSeriesIntegrity(
            importRes.handoff.candles,
            timeframe,
            durationMs,
            { checkFixedGaps: Boolean(options.checkFixedGaps) }
          );
          if (!postIntegrity.valid) {
            const postIssues = summarizeIntegrityIssues(postIntegrity);
            return {
              ok: false,
              symbol,
              timeframe,
              status: 'error',
              verificationAction: 'failed',
              handoff: null,
              lastHistoricalClosedMs: null,
              integrityIssues: postIssues,
              error: `Imported dataset failed integrity verification: ${postIssues.join(' ')}`,
            };
          }
          this.verifiedCache.set(key, importRes.handoff);
          return {
            ok: true,
            symbol,
            timeframe,
            status: 'imported',
            verificationAction: 'imported',
            handoff: importRes.handoff,
            lastHistoricalClosedMs: importRes.handoff.range_end_ms ?? null,
          };
        }

        return {
          ok: false,
          symbol,
          timeframe,
          status: 'error',
          verificationAction: 'failed',
          handoff: null,
          lastHistoricalClosedMs: null,
          integrityIssues: integrityIssues.length > 0 ? integrityIssues : undefined,
          error: importRes?.error_message || `Failed to import ${symbol} (${timeframe}).`,
        };
      }

      return {
        ok: false,
        symbol,
        timeframe,
        status: 'error',
        verificationAction: 'failed',
        handoff: null,
        lastHistoricalClosedMs: null,
        integrityIssues: integrityIssues.length > 0 ? integrityIssues : undefined,
        error:
          integrityIssues[0] ||
          loadRes?.error_message ||
          `Dataset not ready for ${symbol} (${timeframe}).`,
      };
    } catch (err) {
      return {
        ok: false,
        symbol,
        timeframe,
        status: 'error',
        verificationAction: 'failed',
        handoff: null,
        lastHistoricalClosedMs: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  invalidatePair(pair: PairSubscriptionKey): void {
    const key = makePairKey(pair.symbol, pair.timeframe);
    this.verifiedCache.delete(key);
    this.mt5VerifiedPairs.delete(key);
    this.invalidationEpochByPair.set(key, (this.invalidationEpochByPair.get(key) ?? 0) + 1);
  }

  invalidateAll(): void {
    this.verifiedCache.clear();
    this.mt5VerifiedPairs.clear();
    this.globalInvalidationEpoch += 1;
  }
}
