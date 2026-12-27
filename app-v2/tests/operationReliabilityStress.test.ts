import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  Mt5ChartDatasetHandoff,
  Mt5DataAPI,
} from '../src/types/electron.d.ts';
import { AppLifecycleStore } from '../src/state/appLifecycleStore.ts';
import { ChartOperationCoordinator } from '../src/state/chartOperationCoordinator.ts';

function makeHandoff(
  symbol: string,
  timeframe: string,
  importId = `imp_${symbol}_${timeframe}`,
  barCount = 1500
): Mt5ChartDatasetHandoff {
  const candles = Array.from({ length: barCount }, (_, idx) => ({
    time: 1700000000 + idx * 60,
    open: 1.1 + (idx % 10) * 0.0001,
    high: 1.101 + (idx % 10) * 0.0001,
    low: 1.099 + (idx % 10) * 0.0001,
    close: 1.1005 + (idx % 10) * 0.0001,
    tick_volume: 100,
  }));
  return {
    status: 'ready',
    import_id: importId,
    account_id: 'acct_stress_1',
    terminal_id: 'term_stress_1',
    login: 12345,
    server: 'StressServer',
    symbol,
    timeframe,
    bar_count: barCount,
    range_start_ms: candles[0].time * 1000,
    range_end_ms: candles[candles.length - 1].time * 1000,
    is_empty: false,
    is_complete_history: true,
    candles,
    symbol_metadata: {
      name: symbol,
      digits: 5,
      point: 0.00001,
      description: `${symbol} test pair`,
    },
    chart_config: {
      slot_index: 0,
      chart_style: 'candles',
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('Stress: 50 rapid concurrent symbol/timeframe switches cancel superseded ops and commit only the final selection', async () => {
  const store = new AppLifecycleStore();
  let switchCalls = 0;

  const mockApi = {
    loadTimeframeDataset: async ({ symbol, timeframe }: { symbol: string; timeframe: string }) => {
      switchCalls += 1;
      const currentCall = switchCalls;
      // Yield to event loop to simulate realistic async I/O
      await new Promise((resolve) => setTimeout(resolve, 2));
      return {
        ok: true,
        success: true,
        status: 'ready' as const,
        symbol,
        timeframe,
        handoff: makeHandoff(symbol, timeframe, `imp_${symbol}_${timeframe}_${currentCall}`),
      };
    },
    cancelTimeframeSwitch: async () => ({ ok: true, found: true }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const symbols = ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD'];
  const timeframes = ['1m', '5m', '15m', '1h', '4h'];

  const promises: Promise<unknown>[] = [];
  const totalSwitches = 50;

  for (let i = 0; i < totalSwitches; i++) {
    const sym = symbols[i % symbols.length];
    const tf = timeframes[i % timeframes.length];
    promises.push(
      coordinator.activateChart({
        symbol: sym,
        timeframe: tf,
        slotIndex: 0,
        allowSymbolChange: true,
      }).catch(() => {
        // superseded requests may reject or resolve cleanly
      })
    );
  }

  await Promise.all(promises);

  // Assertions:
  // 1. Final state must match the 50th request exactly
  const finalSym = symbols[(totalSwitches - 1) % symbols.length];
  const finalTf = timeframes[(totalSwitches - 1) % timeframes.length];

  const snap = store.getSnapshot();
  assert.equal(snap.workspace.committedChart?.symbol, finalSym, `Final symbol must be ${finalSym}`);
  assert.equal(snap.workspace.committedChart?.timeframe, finalTf, `Final timeframe must be ${finalTf}`);

  // 2. Coordinator operation lock is free
  assert.equal(store.getSnapshot().operations.activeChartOpId, null, 'Operation lock must be released');
});

test('Reliability: Out-of-order execution drops stale responses without corrupting committed chart state', async () => {
  const store = new AppLifecycleStore();
  const deferredSlow = createDeferred<{
    ok: boolean;
    success: boolean;
    status: 'ready';
    symbol: string;
    timeframe: string;
    handoff: Mt5ChartDatasetHandoff;
  }>();

  const mockApi = {
    loadTimeframeDataset: async ({ symbol, timeframe }: { symbol: string; timeframe: string }) => {
      if (symbol === 'EURUSD') {
        // Slow initial request
        return deferredSlow.promise;
      }
      // Fast second request
      return {
        ok: true,
        success: true,
        status: 'ready' as const,
        symbol,
        timeframe,
        handoff: makeHandoff('GBPUSD', '15m', 'imp_fast_gbp'),
      };
    },
    cancelTimeframeSwitch: async () => ({ ok: true, found: true }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  // 1. User requests EURUSD 1h (slow)
  const slowPromise = coordinator.activateChart({
    symbol: 'EURUSD',
    timeframe: '1h',
    slotIndex: 0,
    allowSymbolChange: true,
  }).catch(() => {
    /* expected to be superseded */
  });

  // 2. User quickly switches to GBPUSD 15m (fast)
  const fastPromise = coordinator.activateChart({
    symbol: 'GBPUSD',
    timeframe: '15m',
    slotIndex: 0,
    allowSymbolChange: true,
  });

  // Fast completes first
  await fastPromise;
  assert.equal(store.getSnapshot().workspace.committedChart?.symbol, 'GBPUSD');
  assert.equal(store.getSnapshot().workspace.committedChart?.timeframe, '15m');

  // 3. Now slow request finally finishes late
  deferredSlow.resolve({
    ok: true,
    success: true,
    status: 'ready',
    symbol: 'EURUSD',
    timeframe: '1h',
    handoff: makeHandoff('EURUSD', '1h', 'imp_slow_eur'),
  });

  await slowPromise;

  // 4. Committed state MUST STILL BE GBPUSD 15m (the stale EURUSD response was dropped)
  assert.equal(store.getSnapshot().workspace.committedChart?.symbol, 'GBPUSD');
  assert.equal(store.getSnapshot().workspace.committedChart?.timeframe, '15m');
  assert.equal(store.getSnapshot().workspace.importedDatasets['GBPUSD::15m']?.import_id, 'imp_fast_gbp');
});

test('Reliability: Historical pagination stitching maintains strict ascending continuity and boundary deduplication', () => {
  // Page 1: Older historical bars (0 to 1499)
  const page1 = Array.from({ length: 1500 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 1.1,
    high: 1.101,
    low: 1.099,
    close: 1.1005,
    tick_volume: 10,
  }));

  // Page 2: Currently loaded bars (1500 to 2999)
  const page2 = Array.from({ length: 1500 }, (_, i) => ({
    time: 1700000000 + (1500 + i) * 60,
    open: 1.1005,
    high: 1.102,
    low: 1.1,
    close: 1.1015,
    tick_volume: 20,
  }));

  // Boundary overlap simulation: suppose page 1 includes the first bar of page 2
  const overlappingPage1 = [...page1, { ...page2[0] }];

  // Stitching logic with boundary deduplication:
  const existingOldestTime = page2[0].time;
  const filteredNewBars = overlappingPage1.filter((b) => b.time < existingOldestTime);
  const stitched = [...filteredNewBars, ...page2];

  // Assertions:
  assert.equal(stitched.length, 3000, 'Stitched dataset must contain exactly 3000 unique bars');
  for (let i = 1; i < stitched.length; i++) {
    assert.ok(
      stitched[i].time > stitched[i - 1].time,
      `Strict ascending order violated at index ${i}: ${stitched[i].time} <= ${stitched[i - 1].time}`
    );
    assert.equal(
      stitched[i].time - stitched[i - 1].time,
      60,
      `Step continuity violated at index ${i}`
    );
  }
  assert.equal(stitched[0].time, 1700000000);
  assert.equal(stitched[stitched.length - 1].time, 1700000000 + 2999 * 60);
});

test('Reliability: ChartOperationCoordinator releases lock on operation failure', async () => {
  const store = new AppLifecycleStore();

  const mockApi = {
    loadTimeframeDataset: async () => {
      throw new Error('Bridge execution failed: MT5_DISCONNECTED');
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const res = await coordinator.activateChart({
    symbol: 'EURUSD',
    timeframe: '5m',
    slotIndex: 0,
    allowSymbolChange: true,
  });

  assert.equal(res.status, 'error');

  // Operation lock must be freed immediately despite failure
  assert.equal(store.getSnapshot().operations.activeChartOpId, null, 'Lock must be released after failure');
});
