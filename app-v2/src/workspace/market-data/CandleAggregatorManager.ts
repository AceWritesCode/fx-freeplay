import type { OHLCV } from '@luxalgo/vela';
import {
  brokerServerToUtcMs,
  hasCandleBoundaryElapsed,
  utcToBrokerServerMs,
} from '../data-sync/CandleTimeUtility.ts';
import {
  CustomBarRollupTracker,
  resolveCustomTimeframeInfo,
} from '../../features/charting-workspace/state/customTimeframes.ts';
import {
  makePairKey,
  SingleChartCandleState,
  type ServerBarSnapshot,
} from '../../features/charting-workspace/live/candleAggregator.ts';
import type {
  AggregatorConsumer,
  AggregatorPairState,
  CandleAggregatorManagerContract,
  CentralizedClosedCandleWriter,
  GapRecoveryRequest,
  LiveStreamStatus,
  PairHeadSyncRequester,
  PairSubscriptionKey,
  SymbolTickEvent,
} from '../contracts.ts';

interface PairEntry {
  key: string;
  symbol: string;
  timeframe: string;
  durationMs: number | null;
  brokerTimezone: string | null;
  state: SingleChartCandleState;
  consumers: Map<string, AggregatorConsumer>;
  status: LiveStreamStatus;
  recoveryEpoch: number;
  recoveryOverflowed: boolean;
  recoveryFailedOrOverflowed: boolean;
  bufferedClosedBars: Map<number, ServerBarSnapshot>;
  bufferedFormingBar: ServerBarSnapshot | null;
  bufferedUpdateCount: number;
  isMarketOpen?: (brokerServerMs: number) => boolean;
  lastRolloverRequestedOpenMs: number | null;
  cachedUtcSourceTimeMs: number | null;
  cachedUtcTimeMs: number | null;
  cachedUtcTimezone: string | null;
  sourceTimeframe: string | null;
  customTracker: CustomBarRollupTracker | null;
}

const MAX_PERSIST_RETRY_QUEUE = 64;
const MAX_PERSIST_DEDUPE_KEYS = 500;
export const MAX_RECOVERY_BUFFER_SIZE = 64;

export interface CandleAggregatorManagerDeps {
  writeClosedCandle: CentralizedClosedCandleWriter;
  syncHeadStreams?: PairHeadSyncRequester;
  requestRolloverHeadSync?: (pair: PairSubscriptionKey) => Promise<void> | void;
  onGapDetected?: (request: GapRecoveryRequest) => void;
  isMarketOpen?: (pair: PairSubscriptionKey) => ((brokerServerMs: number) => boolean) | undefined;
  getExePath?: () => string | null;
}

/**
 * Owns exactly one SingleChartCandleState per unique (symbol, canonicalTimeframe) pair.
 * Fans out forming candle updates via requestAnimationFrame to all attached chart consumers
 * and performs exactly one logical closed-candle write per completed bar.
 */
let aggManagerSeq = 0;

export class CandleAggregatorManager implements CandleAggregatorManagerContract {
  readonly mgrId = `agg_${++aggManagerSeq}`;
  private readonly deps: CandleAggregatorManagerDeps;
  private readonly pairs = new Map<string, PairEntry>();
  private readonly pairsBySymbol = new Map<string, Set<PairEntry>>();
  private readonly persistedClosedKeys = new Set<string>();
  private readonly retryQueue: Array<{ symbol: string; timeframe: string; candle: ServerBarSnapshot }> = [];
  private readonly pendingBarsByConsumer = new Map<string, { consumer: AggregatorConsumer; bar: OHLCV }>();
  private readonly consumerTokens = new Map<string, number>();
  private consumerTokenSeq = 0;
  private rafId: number | null = null;
  private disposed = false;
  private pendingHeadSync: Promise<void> | null = null;
  private headSyncDirty = false;

  constructor(deps: CandleAggregatorManagerDeps) {
    this.deps = deps;
  }

  attachConsumer(
    pair: PairSubscriptionKey,
    options: {
      durationMs: number | null;
      lastHistoricalClosedMs: number | null;
      brokerTimezone?: string | null;
    },
    consumer: AggregatorConsumer
  ): () => void {
    if (this.disposed) {
      return () => {};
    }

    const symbol = pair.symbol.trim();
    const timeframe = pair.timeframe.trim();
    const key = makePairKey(symbol, timeframe);

    let entry = this.pairs.get(key);
    let createdNewPair = false;
    if (!entry) {
      createdNewPair = true;
      const customInfo = resolveCustomTimeframeInfo(timeframe);
      const customTracker =
        customInfo.isCustom && customInfo.unit && customInfo.value
          ? new CustomBarRollupTracker(customInfo.unit, customInfo.value, customInfo.durationMs)
          : null;
      entry = {
        key,
        symbol,
        timeframe,
        durationMs: options.durationMs,
        brokerTimezone: options.brokerTimezone ?? null,
        state: new SingleChartCandleState(
          symbol,
          timeframe,
          options.durationMs,
          options.lastHistoricalClosedMs
        ),
        consumers: new Map(),
        status: 'synchronizing',
        recoveryEpoch: 0,
        sourceTimeframe: customInfo.isCustom ? customInfo.sourceTimeframe : null,
        customTracker,
        recoveryOverflowed: false,
        recoveryFailedOrOverflowed: false,
        bufferedClosedBars: new Map(),
        bufferedFormingBar: null,
        bufferedUpdateCount: 0,
        isMarketOpen: this.deps.isMarketOpen?.({ symbol, timeframe }),
        lastRolloverRequestedOpenMs: null,
        cachedUtcSourceTimeMs: null,
        cachedUtcTimeMs: null,
        cachedUtcTimezone: null,
      };
      this.pairs.set(key, entry);
      let symSet = this.pairsBySymbol.get(symbol);
      if (!symSet) {
        symSet = new Set();
        this.pairsBySymbol.set(symbol, symSet);
      }
      symSet.add(entry);
    } else {
      entry.state.syncLastHistoricalClosedMs(options.lastHistoricalClosedMs);
      if (options.brokerTimezone !== undefined) {
        entry.brokerTimezone = options.brokerTimezone;
      }
    }

    entry.consumers.set(consumer.chartId, consumer);
    const token = ++this.consumerTokenSeq;
    this.consumerTokens.set(`${key}::${consumer.chartId}`, token);
    consumer.onStatusChange?.(entry.status);

    // Immediately deliver current forming bar to a newly attached consumer if already seeded & not recovering/blocked
    const existingForming =
      entry.status !== 'recovering' && !entry.recoveryFailedOrOverflowed
        ? entry.state.getFormingBar()
        : null;
    if (existingForming) {
      consumer.onFormingBar(this.applyTimezoneOffset(existingForming, entry.brokerTimezone));
    }

    if (createdNewPair) {
      void this.syncHeadStreamsIfConfigured();
    }

    return () => {
      this.detachConsumer(key, consumer.chartId, token);
    };
  }

  private detachConsumer(key: string, chartId: string, expectedToken?: number): void {
    const tokenKey = `${key}::${chartId}`;
    if (typeof expectedToken === 'number' && this.consumerTokens.get(tokenKey) !== expectedToken) {
      return;
    }
    this.consumerTokens.delete(tokenKey);
    const entry = this.pairs.get(key);
    if (!entry) return;
    entry.consumers.delete(chartId);
    this.pendingBarsByConsumer.delete(tokenKey);

    if (entry.consumers.size === 0) {
      entry.recoveryEpoch += 1;
      entry.bufferedClosedBars.clear();
      entry.bufferedFormingBar = null;
      entry.bufferedUpdateCount = 0;
      entry.recoveryOverflowed = false;
      entry.recoveryFailedOrOverflowed = false;
      this.pairs.delete(key);
      const symSet = this.pairsBySymbol.get(entry.symbol);
      if (symSet) {
        symSet.delete(entry);
        if (symSet.size === 0) {
          this.pairsBySymbol.delete(entry.symbol);
        }
      }
      void this.syncHeadStreamsIfConfigured();
    }
  }

  updateLastHistoricalClosedMs(
    pair: PairSubscriptionKey,
    lastHistoricalClosedMs: number | null
  ): void {
    const key = makePairKey(pair.symbol, pair.timeframe);
    const entry = this.pairs.get(key);
    if (!entry) return;
    entry.state.syncLastHistoricalClosedMs(lastHistoricalClosedMs);
  }

  ingestTicks(ticks: SymbolTickEvent[]): void {
    if (this.disposed || !Array.isArray(ticks) || ticks.length === 0) return;

    for (const tick of ticks) {
      const symbolPairs = this.pairsBySymbol.get(tick.symbol);
      if (!symbolPairs) continue;
      for (const entry of symbolPairs) {
        if (entry.status === 'recovering' || entry.recoveryFailedOrOverflowed) {
          continue;
        }
        const updatedBar = entry.state.applyFallbackTick(tick.bid, tick.time_msc);
        if (updatedBar) {
          if (entry.customTracker) {
            const rolled = entry.customTracker.applySourceBar({
              open_time_ms: updatedBar.time,
              open: updatedBar.open,
              high: updatedBar.high,
              low: updatedBar.low,
              close: updatedBar.close,
              tick_volume: updatedBar.volume ?? 0,
            });
            this.scheduleFanOut(entry, rolled);
          } else {
            this.scheduleFanOut(entry, updatedBar);
          }
        }
      }
    }
  }

  ingestServerHead(payload: {
    symbol: string;
    timeframe: string;
    latest_closed: ServerBarSnapshot | null;
    forming: ServerBarSnapshot | null;
  }): void {
    if (this.disposed) return;
    const symbolPairs = this.pairsBySymbol.get(payload.symbol);
    if (symbolPairs) {
      for (const entry of symbolPairs) {
        if (!entry.customTracker || entry.sourceTimeframe !== payload.timeframe) continue;
        if (entry.status === 'recovering' || entry.recoveryFailedOrOverflowed) continue;
        if (payload.latest_closed) {
          const rolled = entry.customTracker.applySourceBar(payload.latest_closed);
          this.scheduleFanOut(entry, rolled);
        }
        if (payload.forming) {
          const rolled = entry.customTracker.applySourceBar(payload.forming);
          this.scheduleFanOut(entry, rolled);
        }
        this.setPairStatus(entry, 'live');
      }
    }

    const key = makePairKey(payload.symbol, payload.timeframe);
    const entry = this.pairs.get(key);
    if (!entry || entry.customTracker) {
      return;
    }

    if (entry.status === 'recovering') {
      this.bufferRecoveryUpdate(entry, payload.latest_closed, payload.forming);
      return;
    }
    if (entry.recoveryFailedOrOverflowed) {
      return;
    }

    const seeded = entry.state.seedFromServerHead(
      payload.latest_closed,
      payload.forming,
      entry.isMarketOpen
    );
    if (seeded.gapDetected) {
      this.enterRecovery(
        entry,
        'head_gap',
        payload.latest_closed?.open_time_ms ?? payload.forming?.open_time_ms,
        payload.latest_closed,
        payload.forming
      );
      return;
    }

    if (seeded.closedToPersist) {
      this.scheduleFanOut(entry, {
        time: seeded.closedToPersist.open_time_ms,
        open: seeded.closedToPersist.open,
        high: seeded.closedToPersist.high,
        low: seeded.closedToPersist.low,
        close: seeded.closedToPersist.close,
        volume: seeded.closedToPersist.tick_volume,
      });
      void this.persistClosedOnce(entry.symbol, entry.timeframe, seeded.closedToPersist, entry);
    }
    if (seeded.formingBar) {
      this.scheduleFanOut(entry, seeded.formingBar);
    }
    this.setPairStatus(entry, 'live');
  }

  ingestServerBar(payload: {
    symbol: string;
    timeframe: string;
    forming: ServerBarSnapshot | null;
    closed_bar?: ServerBarSnapshot | null;
  }): void {
    if (this.disposed) return;
    const symbolPairs = this.pairsBySymbol.get(payload.symbol);
    if (symbolPairs) {
      for (const entry of symbolPairs) {
        if (!entry.customTracker || entry.sourceTimeframe !== payload.timeframe) continue;
        if (entry.status === 'recovering' || entry.recoveryFailedOrOverflowed) continue;
        if (payload.closed_bar) {
          const rolled = entry.customTracker.applySourceBar(payload.closed_bar);
          this.scheduleFanOut(entry, rolled);
        }
        if (payload.forming) {
          const rolled = entry.customTracker.applySourceBar(payload.forming);
          this.scheduleFanOut(entry, rolled);
        }
        this.setPairStatus(entry, 'live');
      }
    }

    const key = makePairKey(payload.symbol, payload.timeframe);
    const entry = this.pairs.get(key);
    if (!entry || entry.customTracker) return;

    const closedBar = payload.closed_bar ?? null;
    if (entry.status === 'recovering') {
      this.bufferRecoveryUpdate(entry, closedBar, payload.forming);
      return;
    }
    if (entry.recoveryFailedOrOverflowed) {
      return;
    }

    const updated = entry.state.applyServerBarUpdate(
      payload.forming,
      closedBar,
      entry.isMarketOpen
    );
    if (updated.gapDetected) {
      this.enterRecovery(
        entry,
        'bar_gap',
        closedBar?.open_time_ms ?? payload.forming?.open_time_ms,
        closedBar,
        payload.forming
      );
      return;
    }

    if (updated.closedToPersist) {
      this.scheduleFanOut(entry, {
        time: updated.closedToPersist.open_time_ms,
        open: updated.closedToPersist.open,
        high: updated.closedToPersist.high,
        low: updated.closedToPersist.low,
        close: updated.closedToPersist.close,
        volume: updated.closedToPersist.tick_volume,
      });
      void this.persistClosedOnce(entry.symbol, entry.timeframe, updated.closedToPersist, entry);
    }
    if (updated.formingBar) {
      this.scheduleFanOut(entry, updated.formingBar);
    }
    this.setPairStatus(entry, 'live');
  }

  getRecoveryEpoch(pair: PairSubscriptionKey): number | null {
    const entry = this.pairs.get(makePairKey(pair.symbol, pair.timeframe));
    return entry ? entry.recoveryEpoch : null;
  }

  beginRecovery(pair: PairSubscriptionKey): number | null {
    if (this.disposed) return null;
    const entry = this.pairs.get(makePairKey(pair.symbol, pair.timeframe));
    if (!entry) return null;
    entry.recoveryEpoch += 1;
    if (entry.recoveryOverflowed) {
      entry.bufferedClosedBars.clear();
      entry.bufferedFormingBar = null;
      entry.bufferedUpdateCount = 0;
    }
    entry.recoveryOverflowed = false;
    entry.recoveryFailedOrOverflowed = false;
    this.setPairStatus(entry, 'recovering');
    return entry.recoveryEpoch;
  }

  completeRecovery(params: {
    symbol: string;
    timeframe: string;
    lastHistoricalClosedMs: number | null;
    expectedEpoch?: number;
    deferFanOut?: boolean;
  }): {
    ok: boolean;
    status: 'live' | 'recovering' | 'stale' | 'disposed';
    secondGapDetected?: boolean;
    overflowed?: boolean;
    replayedClosedBars?: ServerBarSnapshot[];
    formingBar?: OHLCV | null;
  } {
    if (this.disposed) {
      return { ok: false, status: 'disposed' };
    }
    const key = makePairKey(params.symbol, params.timeframe);
    const entry = this.pairs.get(key);
    if (!entry) {
      return { ok: false, status: 'disposed' };
    }
    if (typeof params.expectedEpoch === 'number' && entry.recoveryEpoch !== params.expectedEpoch) {
      return {
        ok: false,
        status: entry.status === 'live' ? 'live' : 'recovering',
      };
    }

    if (entry.recoveryOverflowed) {
      entry.bufferedClosedBars.clear();
      entry.bufferedFormingBar = null;
      entry.bufferedUpdateCount = 0;
      entry.recoveryOverflowed = false;
      entry.recoveryFailedOrOverflowed = true;
      entry.recoveryEpoch += 1;
      this.setPairStatus(entry, 'stale');
      return { ok: false, status: 'stale', overflowed: true };
    }

    entry.state.resetFromVerifiedBoundary(params.lastHistoricalClosedMs);
    const verifiedBoundary = entry.state.getLastClosedMs();
    const sortedClosed = Array.from(entry.bufferedClosedBars.values())
      .filter((bar) => verifiedBoundary === null || bar.open_time_ms > verifiedBoundary)
      .sort((a, b) => a.open_time_ms - b.open_time_ms);

    const replayedClosedBars: ServerBarSnapshot[] = [];

    for (let i = 0; i < sortedClosed.length; i += 1) {
      const bar = sortedClosed[i];
      const res = entry.state.applyServerBarUpdate(null, bar, entry.isMarketOpen);
      if (res.gapDetected) {
        entry.bufferedClosedBars.clear();
        for (let j = i; j < sortedClosed.length; j += 1) {
          entry.bufferedClosedBars.set(sortedClosed[j].open_time_ms, sortedClosed[j]);
        }
        entry.bufferedUpdateCount = entry.bufferedClosedBars.size + (entry.bufferedFormingBar ? 1 : 0);
        entry.recoveryEpoch += 1;
        this.setPairStatus(entry, 'recovering');
        this.deps.onGapDetected?.({
          symbol: entry.symbol,
          timeframe: entry.timeframe,
          reason: 'bar_gap',
          headTimestampMs: bar.open_time_ms,
        });
        return { ok: false, status: 'recovering', secondGapDetected: true };
      }
      if (res.closedToPersist) {
        replayedClosedBars.push(res.closedToPersist);
        void this.persistClosedOnce(entry.symbol, entry.timeframe, res.closedToPersist, entry);
      }
    }

    if (entry.bufferedFormingBar) {
      const currentBoundary = entry.state.getLastClosedMs();
      if (currentBoundary === null || entry.bufferedFormingBar.open_time_ms > currentBoundary) {
        const formingRes = entry.state.applyServerBarUpdate(
          entry.bufferedFormingBar,
          null,
          entry.isMarketOpen
        );
        if (formingRes.gapDetected) {
          entry.bufferedClosedBars.clear();
          entry.bufferedUpdateCount = 1;
          entry.recoveryEpoch += 1;
          this.setPairStatus(entry, 'recovering');
          this.deps.onGapDetected?.({
            symbol: entry.symbol,
            timeframe: entry.timeframe,
            reason: 'bar_gap',
            headTimestampMs: entry.bufferedFormingBar.open_time_ms,
          });
          return { ok: false, status: 'recovering', secondGapDetected: true };
        }
      }
    }

    entry.bufferedClosedBars.clear();
    entry.bufferedFormingBar = null;
    entry.bufferedUpdateCount = 0;
    entry.recoveryOverflowed = false;
    entry.recoveryFailedOrOverflowed = false;
    entry.recoveryEpoch += 1;
    this.setPairStatus(entry, 'live');

    const activeForming = entry.state.getFormingBar();
    const tzForming = activeForming
      ? this.applyTimezoneOffset(activeForming, entry.brokerTimezone, entry)
      : null;
    if (activeForming && !params.deferFanOut) {
      this.scheduleFanOut(entry, activeForming);
    }

    return {
      ok: true,
      status: 'live',
      replayedClosedBars,
      formingBar: tzForming,
    };
  }

  failRecovery(pair: PairSubscriptionKey, expectedEpoch?: number): void {
    if (this.disposed) return;
    const entry = this.pairs.get(makePairKey(pair.symbol, pair.timeframe));
    if (!entry) return;
    if (typeof expectedEpoch === 'number' && entry.recoveryEpoch !== expectedEpoch) {
      return;
    }
    if (entry.recoveryOverflowed) {
      entry.bufferedClosedBars.clear();
      entry.bufferedFormingBar = null;
      entry.bufferedUpdateCount = 0;
    }
    entry.recoveryOverflowed = false;
    entry.recoveryFailedOrOverflowed = true;
    entry.recoveryEpoch += 1;
    this.setPairStatus(entry, 'stale');
  }

  private enterRecovery(
    entry: PairEntry,
    reason: GapRecoveryRequest['reason'],
    headTimestampMs: number | undefined,
    closedBar: ServerBarSnapshot | null,
    formingBar: ServerBarSnapshot | null
  ): void {
    entry.recoveryEpoch += 1;
    entry.recoveryOverflowed = false;
    entry.recoveryFailedOrOverflowed = false;
    entry.bufferedClosedBars.clear();
    entry.bufferedFormingBar = null;
    entry.bufferedUpdateCount = 0;
    for (const consumer of entry.consumers.values()) {
      this.pendingBarsByConsumer.delete(`${entry.key}::${consumer.chartId}`);
    }
    this.setPairStatus(entry, 'recovering');
    this.bufferRecoveryUpdate(entry, closedBar, formingBar);
    this.deps.onGapDetected?.({
      symbol: entry.symbol,
      timeframe: entry.timeframe,
      reason,
      headTimestampMs,
    });
  }

  private bufferRecoveryUpdate(
    entry: PairEntry,
    closedBar: ServerBarSnapshot | null,
    formingBar: ServerBarSnapshot | null
  ): void {
    if (entry.recoveryOverflowed) return;
    const hasClosed = Boolean(closedBar && closedBar.open_time_ms > 0);
    const hasForming = Boolean(formingBar && formingBar.open_time_ms > 0);
    if (!hasClosed && !hasForming) return;

    entry.bufferedUpdateCount += 1;
    if (entry.bufferedUpdateCount > MAX_RECOVERY_BUFFER_SIZE) {
      entry.recoveryOverflowed = true;
      entry.recoveryFailedOrOverflowed = true;
      entry.bufferedClosedBars.clear();
      entry.bufferedFormingBar = null;
      this.setPairStatus(entry, 'stale');
      return;
    }

    if (hasClosed && closedBar) {
      entry.bufferedClosedBars.set(closedBar.open_time_ms, { ...closedBar });
    }
    if (hasForming && formingBar) {
      if (
        !entry.bufferedFormingBar ||
        formingBar.open_time_ms >= entry.bufferedFormingBar.open_time_ms
      ) {
        entry.bufferedFormingBar = { ...formingBar };
      }
    }
  }

  getActivePairs(): PairSubscriptionKey[] {
    return Array.from(this.pairs.values()).map((e) => ({
      symbol: e.symbol,
      timeframe: e.timeframe,
    }));
  }

  getStalePairs(): PairSubscriptionKey[] {
    return Array.from(this.pairs.values())
      .filter((e) => e.status === 'stale' || e.recoveryFailedOrOverflowed)
      .map((e) => ({
        symbol: e.symbol,
        timeframe: e.timeframe,
      }));
  }

  syncHeadStreams(forceHead = false): void {
    if (this.disposed) return;
    void this.syncHeadStreamsIfConfigured(forceHead);
  }

  getFormingBar(pair: PairSubscriptionKey): OHLCV | null {
    const entry = this.pairs.get(makePairKey(pair.symbol, pair.timeframe));
    if (!entry) return null;
    const raw = entry.state.getFormingBar();
    if (!raw) return null;
    return this.applyTimezoneOffset(raw, entry.brokerTimezone, entry);
  }

  getPairState(pair: PairSubscriptionKey): AggregatorPairState | null {
    const entry = this.pairs.get(makePairKey(pair.symbol, pair.timeframe));
    if (!entry) return null;
    return {
      key: entry.key,
      symbol: entry.symbol,
      timeframe: entry.timeframe,
      durationMs: entry.durationMs,
      lastHistoricalClosedMs: entry.state.getLastClosedMs(),
      consumerIds: Array.from(entry.consumers.keys()),
      status: entry.status,
    };
  }

  /**
   * Quiet-market rollover reconciliation: checks if any active pair's forming candle
   * has passed its timeframe close boundary (even without a new tick arriving) and
   * requests an authoritative MT5 head snapshot without fabricating OHLC values.
   */
  async reconcileElapsedBoundaries(nowUtcMs: number = Date.now()): Promise<PairSubscriptionKey[]> {
    if (this.disposed) return [];
    const requested: PairSubscriptionKey[] = [];

    for (const entry of this.pairs.values()) {
      const forming = entry.state.getFormingBar();
      if (!forming || !entry.brokerTimezone) continue;

      const nowBrokerMs = utcToBrokerServerMs(nowUtcMs, entry.brokerTimezone);
      if (
        hasCandleBoundaryElapsed(forming.time, nowBrokerMs, entry.timeframe, entry.durationMs) &&
        entry.lastRolloverRequestedOpenMs !== forming.time
      ) {
        const pair = { symbol: entry.symbol, timeframe: entry.timeframe };
        try {
          if (this.deps.requestRolloverHeadSync) {
            await this.deps.requestRolloverHeadSync(pair);
          } else if (this.deps.syncHeadStreams) {
            await this.deps.syncHeadStreams({
              streams: this.getActivePairs(),
              exePath: this.deps.getExePath ? this.deps.getExePath() : null,
              forceHead: true,
            });
          }
          entry.lastRolloverRequestedOpenMs = forming.time;
          requested.push(pair);
        } catch {
          // Leave lastRolloverRequestedOpenMs unset so failed snapshot requests remain retryable.
        }
      }
    }

    return requested;
  }

  flushPendingBars(): void {
    this.rafId = null;
    if (this.disposed || this.pendingBarsByConsumer.size === 0) {
      this.pendingBarsByConsumer.clear();
      return;
    }
    const items = Array.from(this.pendingBarsByConsumer.values());
    this.pendingBarsByConsumer.clear();
    for (const { consumer, bar } of items) {
      consumer.onFormingBar(bar);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingBarsByConsumer.clear();
    this.pairs.clear();
    this.pairsBySymbol.clear();
    this.persistedClosedKeys.clear();
    this.retryQueue.length = 0;
  }

  private setPairStatus(entry: PairEntry, status: LiveStreamStatus): void {
    if (entry.status === status) return;
    entry.status = status;
    for (const consumer of entry.consumers.values()) {
      consumer.onStatusChange?.(status);
    }
  }

  private applyTimezoneOffset(
    bar: OHLCV,
    brokerTimezone: string | null,
    entry?: PairEntry
  ): OHLCV {
    if (!brokerTimezone) return bar;
    if (
      entry &&
      entry.cachedUtcSourceTimeMs === bar.time &&
      entry.cachedUtcTimezone === brokerTimezone &&
      entry.cachedUtcTimeMs !== null
    ) {
      return entry.cachedUtcTimeMs !== bar.time ? { ...bar, time: entry.cachedUtcTimeMs } : bar;
    }
    const utcTime = brokerServerToUtcMs(bar.time, brokerTimezone);
    if (entry) {
      entry.cachedUtcSourceTimeMs = bar.time;
      entry.cachedUtcTimezone = brokerTimezone;
      entry.cachedUtcTimeMs = utcTime;
    }
    return utcTime !== bar.time ? { ...bar, time: utcTime } : bar;
  }

  private scheduleFanOut(entry: PairEntry, rawBar: OHLCV): void {
    const bar = this.applyTimezoneOffset(rawBar, entry.brokerTimezone, entry);
    for (const consumer of entry.consumers.values()) {
      const tokenKey = `${entry.key}::${consumer.chartId}`;
      const existing = this.pendingBarsByConsumer.get(tokenKey);
      // Never drop an unflushed bar from an earlier candle (e.g. when rAF is paused while minimized)
      if (existing && existing.bar.time !== bar.time) {
        this.pendingBarsByConsumer.delete(tokenKey);
        existing.consumer.onFormingBar(existing.bar);
      }
      this.pendingBarsByConsumer.set(tokenKey, { consumer, bar });
    }
    const isBackgrounded =
      typeof document !== 'undefined' &&
      (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
    if (!isBackgrounded && typeof requestAnimationFrame === 'function') {
      if (this.rafId === null) {
        this.rafId = requestAnimationFrame(() => this.flushPendingBars());
      }
    } else {
      if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.flushPendingBars();
    }
  }

  private async persistClosedOnce(
    symbol: string,
    timeframe: string,
    candle: ServerBarSnapshot,
    entry: PairEntry
  ): Promise<void> {
    const dedupeKey = `${symbol}::${timeframe}::${candle.open_time_ms}`;
    if (this.persistedClosedKeys.has(dedupeKey)) return;
    this.persistedClosedKeys.add(dedupeKey);
    if (this.persistedClosedKeys.size > MAX_PERSIST_DEDUPE_KEYS) {
      const oldest = this.persistedClosedKeys.values().next().value;
      if (oldest) this.persistedClosedKeys.delete(oldest);
    }

    try {
      const res = await this.deps.writeClosedCandle({ symbol, timeframe, candle });
      if (!res?.ok) {
        throw new Error(res?.error_message || 'Failed to persist live closed candle.');
      }
      while (this.retryQueue.length > 0 && !this.disposed) {
        const next = this.retryQueue[0];
        const retryRes = await this.deps.writeClosedCandle(next);
        if (!retryRes?.ok) break;
        this.retryQueue.shift();
      }
    } catch {
      this.persistedClosedKeys.delete(dedupeKey);
      if (this.retryQueue.length < MAX_PERSIST_RETRY_QUEUE) {
        this.retryQueue.push({ symbol, timeframe, candle });
      }
      this.setPairStatus(entry, 'stale');
    }
  }

  private async syncHeadStreamsIfConfigured(_forceHead = true): Promise<void> {
    if (!this.deps.syncHeadStreams || this.disposed) return;
    if (this.pendingHeadSync) {
      this.headSyncDirty = true;
      return this.pendingHeadSync;
    }

    this.pendingHeadSync = (async () => {
      do {
        this.headSyncDirty = false;
        if (this.disposed || !this.deps.syncHeadStreams) break;
        const activePairs = this.getActivePairs();
        const targetExe = this.deps.getExePath ? this.deps.getExePath() : null;
        await this.deps.syncHeadStreams({
          streams: activePairs,
          exePath: targetExe,
          forceHead: true,
        });
      } while (this.headSyncDirty && !this.disposed);
    })().finally(() => {
      this.pendingHeadSync = null;
      this.headSyncDirty = false;
    });

    return this.pendingHeadSync;
  }
}
