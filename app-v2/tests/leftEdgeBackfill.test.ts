import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { OHLCV } from '@luxalgo/vela';
import {
  applyPrependedBarsToChart,
  clearExhaustedHistory,
  detectLeftEdgeGap,
  fetchOlderCandlesShared,
  installLeftEdgeBackfillOnChart,
  isFetchingOlderHistory,
  isHistoryExhausted,
  mergePrependedBars,
} from '../src/features/charting-workspace/vela/leftEdgeBackfill.ts';

function makeBar(timeMs: number, close = 1.1): OHLCV {
  return { time: timeMs, open: close, high: close + 0.001, low: close - 0.001, close, volume: 100 };
}

function makeFakeChart(initialBars: OHLCV[], leftLogical: number) {
  let bars = [...initialBars];
  let setBarSeriesCalls = 0;
  let lastPreserveView: boolean | undefined;
  const listeners = new Map<string, Set<() => void>>();

  const inputEl = {
    addEventListener(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      listeners.get(ev)?.delete(fn);
    },
    emit(ev: string) {
      for (const fn of listeners.get(ev) ?? []) fn();
    },
  };

  const nr = {
    bars,
    coords: {
      get barCount() {
        return bars.length;
      },
      xToLogical: (x: number) => (x === 0 ? leftLogical : leftLogical + 50),
    },
    input: { el: inputEl },
    setBars(next: OHLCV[], opts?: { preserveView?: boolean }) {
      bars = next;
      nr.bars = next;
      setBarSeriesCalls += 1;
      lastPreserveView = opts?.preserveView;
    },
  };

  const chart = {
    rendererPort: nr,
    orchestrator: {
      get rawBars() {
        return bars;
      },
      setBarSeries(next: OHLCV[], opts?: { preserveView?: boolean }) {
        bars = next;
        nr.bars = next;
        setBarSeriesCalls += 1;
        lastPreserveView = opts?.preserveView;
      },
    },
    getBars: () => bars,
    getCallCount: () => setBarSeriesCalls,
    getLastPreserveView: () => lastPreserveView,
    triggerScroll: () => inputEl.emit('wheel'),
    setLeftLogical: (v: number) => {
      leftLogical = v;
    },
    appendLiveBar: (b: OHLCV) => {
      bars = [...bars, b];
      nr.bars = bars;
    },
  };

  return chart;
}

describe('Automatic Left-Edge History Backfill', () => {
  it('detects left-edge gap and merges prepended bars in strict chronological order without duplicates', () => {
    assert.equal(detectLeftEdgeGap({ barCount: 100, xToLogical: () => -5 }), true);
    assert.equal(detectLeftEdgeGap({ barCount: 100, xToLogical: () => 15 }), true);
    assert.equal(detectLeftEdgeGap({ barCount: 100, xToLogical: () => 45 }), false);
    assert.equal(detectLeftEdgeGap({ barCount: 0, xToLogical: () => -5 }), false);

    const existing = [makeBar(3000), makeBar(4000), makeBar(5000)];
    const older = [makeBar(2000), makeBar(1000), makeBar(2000), makeBar(3000), makeBar(3500)];
    const { mergedBars, prependedCount } = mergePrependedBars(existing, older);
    assert.equal(prependedCount, 2);
    assert.deepEqual(
      mergedBars.map((b) => b.time),
      [1000, 2000, 3000, 4000, 5000]
    );
  });

  it('shares a single in-flight request across multiple charts for identical (symbol, timeframe)', async () => {
    clearExhaustedHistory();
    let fetchCalls = 0;
    const res = await Promise.all([
      fetchOlderCandlesShared({
        symbol: 'EURUSD',
        timeframe: '5m',
        beforeUtcMs: 100_000,
        brokerTimezone: 'UTC',
        fetcher: async () => {
          fetchCalls += 1;
          await new Promise((r) => setTimeout(r, 20));
          return {
            ok: true,
            source: 'sqlite',
            candles: [
              { open_time_ms: 60_000, open: 1.1, high: 1.11, low: 1.09, close: 1.1, tick_volume: 10 },
            ],
            has_more: true,
            exhausted: false,
          };
        },
      }),
      fetchOlderCandlesShared({
        symbol: 'EURUSD',
        timeframe: 'M5',
        beforeUtcMs: 100_000,
        brokerTimezone: 'UTC',
        fetcher: async () => {
          fetchCalls += 1;
          return { ok: true, candles: [] };
        },
      }),
    ]);

    assert.equal(fetchCalls, 1);
    assert.equal(res[0].bars.length, 1);
    assert.equal(res[1].bars.length, 1);
    assert.equal(isFetchingOlderHistory('EURUSD', '5m'), false);
  });

  it('caches exhausted genesis and distinguishes transient MT5 disconnects for retry', async () => {
    clearExhaustedHistory();

    // 1. Transient MT5 failure must NOT mark history exhausted
    const failRes = await fetchOlderCandlesShared({
      symbol: 'GBPUSD',
      timeframe: '1h',
      beforeUtcMs: 500_000,
      brokerTimezone: 'UTC',
      fetcher: async () => ({
        ok: false,
        transient: true,
        error_message: 'MT5 disconnected',
      }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.transient, true);
    assert.equal(isHistoryExhausted('GBPUSD', '1h'), false);

    // 2. Subsequent retry succeeds and reaches MT5 genesis (exhausted: true)
    let callsAfterExhausted = 0;
    const okRes = await fetchOlderCandlesShared({
      symbol: 'GBPUSD',
      timeframe: '1h',
      beforeUtcMs: 500_000,
      brokerTimezone: 'UTC',
      fetcher: async () => {
        callsAfterExhausted += 1;
        return {
          ok: true,
          source: 'mt5',
          candles: [],
          exhausted: true,
          has_more: false,
        };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.exhausted, true);
    assert.equal(isHistoryExhausted('GBPUSD', '1h'), true);

    // 3. Cached exhausted skips further requests until clearExhaustedHistory
    await fetchOlderCandlesShared({
      symbol: 'GBPUSD',
      timeframe: '1h',
      beforeUtcMs: 400_000,
      brokerTimezone: 'UTC',
      fetcher: async () => {
        callsAfterExhausted += 1;
        return { ok: true, candles: [] };
      },
    });
    assert.equal(callsAfterExhausted, 1);

    clearExhaustedHistory('GBPUSD', '1h');
    assert.equal(isHistoryExhausted('GBPUSD', '1h'), false);
  });

  it('merges against latest live bars with preserveView=true and discards stale symbol/tf responses', async () => {
    clearExhaustedHistory();
    const chart = makeFakeChart([makeBar(300_000), makeBar(360_000)], -5);
    const siblingChart = makeFakeChart([makeBar(300_000), makeBar(360_000)], 50);

    let ctx = { symbol: 'USDJPY', timeframe: '1m', brokerTimezone: 'UTC' };
    let resolveFetch!: (val: any) => void;

    const cleanup = installLeftEdgeBackfillOnChart(chart, () => ctx, {
      debounceMs: 25,
      fetcher: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      onBarsPrepended: (_sym, _tf, bars) => {
        applyPrependedBarsToChart(siblingChart, bars);
      },
    });

    // Rapid multiple scrolls coalesce into a single debounced fetch
    chart.triggerScroll();
    chart.triggerScroll();
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(isFetchingOlderHistory('USDJPY', '1m'), true);

    // Live bar arrives while fetch is in flight — must NOT be overwritten
    chart.appendLiveBar(makeBar(420_000));

    resolveFetch({
      ok: true,
      source: 'mt5',
      candles: [
        { open_time_ms: 180_000, open: 150, high: 151, low: 149, close: 150, tick_volume: 5 },
        { open_time_ms: 240_000, open: 150, high: 151, low: 149, close: 150, tick_volume: 5 },
      ],
      has_more: true,
      exhausted: false,
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(chart.getLastPreserveView(), true);
    assert.deepEqual(
      chart.getBars().map((b) => b.time),
      [180_000, 240_000, 300_000, 360_000, 420_000]
    );
    // Sibling synchronized cell also received the prepended bars
    assert.deepEqual(
      siblingChart.getBars().map((b) => b.time),
      [180_000, 240_000, 300_000, 360_000]
    );

    // Stale response after symbol switch must be discarded
    chart.setLeftLogical(-5);
    chart.triggerScroll();
    await new Promise((r) => setTimeout(r, 45));
    ctx = { symbol: 'XAUUSD', timeframe: '1m', brokerTimezone: 'UTC' };
    const countBeforeStaleResolve = chart.getCallCount();
    resolveFetch({
      ok: true,
      source: 'sqlite',
      candles: [{ open_time_ms: 120_000, open: 150, high: 151, low: 149, close: 150, tick_volume: 5 }],
      has_more: false,
      exhausted: false,
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(chart.getCallCount(), countBeforeStaleResolve);

    cleanup();
  });
});
