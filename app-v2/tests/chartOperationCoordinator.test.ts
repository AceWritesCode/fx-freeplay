import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  ActiveChartRestorationResult,
  Mt5ChartDatasetHandoff,
  Mt5DataAPI,
} from '../src/types/electron.d.ts';
import { AppLifecycleStore } from '../src/state/appLifecycleStore.ts';
import { ChartOperationCoordinator } from '../src/state/chartOperationCoordinator.ts';

function makeHandoff(
  symbol: string,
  timeframe: string,
  importId = `imp_${symbol}_${timeframe}`,
  barCount = 100
): Mt5ChartDatasetHandoff {
  const candles = Array.from({ length: 5 }, (_, idx) => ({
    time: 1700000000 + idx * 300,
    open: 1.1,
    high: 1.101,
    low: 1.099,
    close: 1.1005,
    tick_volume: 100,
  }));
  return {
    status: 'ready',
    import_id: importId,
    account_id: 'acct_test_1',
    terminal_id: 'term_test_1',
    login: 12345,
    server: 'DemoServer',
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
      description: `${symbol} pair`,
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

test('1. Startup restoration with an existing dataset commits chart and updates application/workspace state', async () => {
  const store = new AppLifecycleStore();
  const handoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 250);
  let restoreCalls = 0;

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => {
      restoreCalls += 1;
      return {
        ok: true,
        status: 'restored',
        handoff,
        workspace_layout: { layout_type: '1' },
      };
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const res = await coordinator.restoreWorkspace();
  const snap = store.getSnapshot();

  assert.equal(restoreCalls, 1);
  assert.equal(res?.status, 'restored');
  assert.equal(snap.application.restorationStatus, 'restored');
  assert.deepEqual(snap.workspace.committedChart, { symbol: 'EURUSD', timeframe: '5m', slotIndex: 0 });
  assert.deepEqual(snap.workspace.desiredChart, { symbol: 'EURUSD', timeframe: '5m', slotIndex: 0 });
  assert.equal(snap.workspace.slots[0].symbol, 'EURUSD');
  assert.equal(snap.workspace.slots[0].timeframe, '5m');
  assert.equal(snap.workspace.importedDatasets['EURUSD::5m']?.bar_count, 250);
});

test('2. Startup restoration with a missing dataset transitions cleanly to empty without default chart import', async () => {
  const store = new AppLifecycleStore();
  let importCalls = 0;

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'empty',
    }),
    switchTimeframeImport: async () => {
      importCalls += 1;
      throw new Error('Should not auto-import on empty restoration');
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const res = await coordinator.restoreWorkspace();
  const snap = store.getSnapshot();

  assert.equal(res?.status, 'empty');
  assert.equal(importCalls, 0);
  assert.equal(snap.application.restorationStatus, 'empty');
  assert.equal(snap.workspace.committedChart, null);
  assert.equal(snap.workspace.slots[0].symbol, null);
});

test('3 & 5. User selecting another symbol while startup restoration is running supersedes late restoration', async () => {
  const store = new AppLifecycleStore();
  const restoreDeferred = createDeferred<ActiveChartRestorationResult>();
  const gbpRestoreHandoff = makeHandoff('GBPUSD.pc', '5m', 'imp_gbp_restore', 2000);
  const eurHandoff = makeHandoff('EURUSD', '15m', 'imp_eur_15m', 300);

  const mockApi = {
    restoreActiveChart: () => restoreDeferred.promise,
    loadTimeframeDataset: async () => ({
      ok: true,
      success: true,
      status: 'ready',
      symbol: 'EURUSD',
      timeframe: '15m',
      handoff: eurHandoff,
    }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  // Start boot restoration (stays pending)
  const restorePromise = coordinator.restoreWorkspace();
  assert.equal(store.getSnapshot().application.restorationStatus, 'restoring');

  // User selects EURUSD 15m before restoration finishes
  const activatePromise = coordinator.activateChart({
    symbol: 'EURUSD',
    timeframe: '15m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: true,
  });

  const activateRes = await activatePromise;
  assert.equal(activateRes.status, 'switched_local');
  assert.deepEqual(store.getSnapshot().workspace.committedChart, {
    symbol: 'EURUSD',
    timeframe: '15m',
    slotIndex: 0,
  });

  // Late GBPUSD.pc restoration arrives AFTER EURUSD 15m was committed
  restoreDeferred.resolve({
    ok: true,
    status: 'restored',
    handoff: gbpRestoreHandoff,
  });
  await restorePromise;

  const finalSnap = store.getSnapshot();
  assert.deepEqual(finalSnap.workspace.committedChart, {
    symbol: 'EURUSD',
    timeframe: '15m',
    slotIndex: 0,
  });
  assert.equal(finalSnap.workspace.slots[0].symbol, 'EURUSD');
  assert.equal(finalSnap.workspace.slots[0].timeframe, '15m');
  assert.equal(finalSnap.workspace.importedDatasets['GBPUSD.pc::5m'], undefined);

  const ops = Object.values(finalSnap.operations.byId);
  const restoreOp = ops.find((op) => op.kind === 'restore');
  assert.equal(restoreOp?.status, 'superseded');
});

test('4. User changing timeframe during restoration supersedes restoration and commits new timeframe', async () => {
  const store = new AppLifecycleStore();
  const restoreDeferred = createDeferred<ActiveChartRestorationResult>();
  const restoreHandoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 120);
  const h1Handoff = makeHandoff('EURUSD', '1h', 'imp_eur_1h', 80);

  const mockApi = {
    restoreActiveChart: () => restoreDeferred.promise,
    loadTimeframeDataset: async () => ({
      ok: true,
      success: true,
      status: 'ready',
      symbol: 'EURUSD',
      timeframe: '1h',
      handoff: h1Handoff,
    }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const restorePromise = coordinator.restoreWorkspace();
  const tfRes = await coordinator.activateChart({
    symbol: 'EURUSD',
    timeframe: '1h',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: false,
  });

  assert.equal(tfRes.status, 'switched_local');
  restoreDeferred.resolve({ ok: true, status: 'restored', handoff: restoreHandoff });
  await restorePromise;

  const snap = store.getSnapshot();
  assert.deepEqual(snap.workspace.committedChart, { symbol: 'EURUSD', timeframe: '1h', slotIndex: 0 });
  assert.equal(snap.workspace.slots[0].timeframe, '1h');
});

test('6. Rapid successive symbol/timeframe selections cancel superseded work and commit only final selection', async () => {
  const store = new AppLifecycleStore();
  const cancelledIds: string[] = [];
  const firstDeferred = createDeferred<{
    ok: boolean;
    type: 'success';
    symbol: string;
    timeframe: string;
    handoff: Mt5ChartDatasetHandoff;
  }>();

  const gbpHandoff = makeHandoff('GBPUSD', '15m', 'imp_gbp_15m', 90);
  const xauHandoff = makeHandoff('XAUUSD', '1h', 'imp_xau_1h', 140);

  const mockApi = {
    loadTimeframeDataset: async ({ symbol, timeframe }) => {
      if (symbol === 'GBPUSD') {
        return { ok: true, success: true, status: 'needs_import', symbol, timeframe };
      }
      return {
        ok: true,
        success: true,
        status: 'ready',
        symbol,
        timeframe,
        handoff: xauHandoff,
      };
    },
    switchTimeframeImport: async () => firstDeferred.promise,
    cancelTimeframeSwitch: async (switchId: string) => {
      cancelledIds.push(switchId);
      return { ok: true, found: true };
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const firstPromise = coordinator.activateChart({
    symbol: 'GBPUSD',
    timeframe: '15m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: true,
  });

  // Allow first switch to enter switchTimeframeImport
  await new Promise((r) => setTimeout(r, 10));

  const secondPromise = coordinator.activateChart({
    symbol: 'XAUUSD',
    timeframe: '1h',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: true,
  });

  const secondRes = await secondPromise;
  assert.equal(secondRes.status, 'switched_local');
  assert.equal(cancelledIds.length, 1);

  // Late completion of first selection must be ignored as stale
  firstDeferred.resolve({
    ok: true,
    type: 'success',
    symbol: 'GBPUSD',
    timeframe: '15m',
    handoff: gbpHandoff,
  });
  const firstRes = await firstPromise;
  assert.equal(firstRes.status, 'stale');

  const snap = store.getSnapshot();
  assert.deepEqual(snap.workspace.committedChart, { symbol: 'XAUUSD', timeframe: '1h', slotIndex: 0 });
  assert.equal(snap.workspace.slots[0].symbol, 'XAUUSD');
  assert.equal(snap.workspace.importedDatasets['GBPUSD::15m'], undefined);
});

test('7. Import failure preserves the committed chart and emits toast without corrupting slots', async () => {
  const store = new AppLifecycleStore();
  const committedHandoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 200);
  const toasts: Array<{ title: string }> = [];

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'restored',
      handoff: committedHandoff,
    }),
    loadTimeframeDataset: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      status: 'needs_import',
      symbol,
      timeframe,
    }),
    switchTimeframeImport: async () => ({
      ok: false,
      type: 'error' as const,
      cancelled: false,
      error_code: 'MT5_DISCONNECTED',
      error_message: 'MT5 terminal is not connected.',
      recoverable: true,
    }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
    onToast: (t) => toasts.push({ title: t.title }),
  });

  await coordinator.restoreWorkspace();

  const failRes = await coordinator.activateChart({
    symbol: 'GBPUSD.pc',
    timeframe: '15m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: false,
    allowSymbolChange: true,
  });

  assert.equal(failRes.status, 'error');
  const snap = store.getSnapshot();
  assert.deepEqual(snap.workspace.committedChart, { symbol: 'EURUSD', timeframe: '5m', slotIndex: 0 });
  assert.equal(snap.workspace.slots[0].symbol, 'EURUSD');
  assert.equal(snap.workspace.slots[0].timeframe, '5m');
  assert.equal(toasts.length, 1);
});

test('8. Automatic refresh starts only after restoration/activation succeeds and blocks while chart op is active', async () => {
  const store = new AppLifecycleStore();
  const restoreDeferred = createDeferred<ActiveChartRestorationResult>();
  const eurHandoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 200);
  let refreshCalls = 0;

  const mockApi = {
    restoreActiveChart: () => restoreDeferred.promise,
    refreshChartData: async () => {
      refreshCalls += 1;
      return {
        ok: true,
        type: 'success' as const,
        result: {
          ok: true,
          status: 'up_to_date' as const,
          updated: false,
          new_bars_count: 0,
          symbol: 'EURUSD',
          timeframe: '5m',
        },
      };
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const restorePromise = coordinator.restoreWorkspace();

  // Attempt auto-refresh while restoration is still running -> must be ignored
  await coordinator.refreshChart('auto');
  assert.equal(refreshCalls, 0);

  restoreDeferred.resolve({ ok: true, status: 'restored', handoff: eurHandoff });
  await restorePromise;

  // Now restoration succeeded -> auto-refresh runs exactly once
  await coordinator.refreshChart('auto');
  await coordinator.refreshChart('auto');
  assert.equal(refreshCalls, 1);
});

test('9. Workspace unmount/remount coalesces in-flight restoration and never triggers duplicate restoration', async () => {
  const store = new AppLifecycleStore();
  let restoreCalls = 0;
  const handoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 150);

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => {
      restoreCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true, status: 'restored', handoff };
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  // Concurrent callers during boot + workspace mount coalesce to 1 IPC call
  const [r1, r2] = await Promise.all([
    coordinator.restoreWorkspace(),
    coordinator.restoreWorkspace(),
  ]);
  assert.equal(restoreCalls, 1);
  assert.equal(r1?.status, 'restored');
  assert.equal(r2?.status, 'restored');

  // Subsequent workspace unmount/remount calls restoreWorkspace() again -> short-circuits without IPC
  const r3 = await coordinator.restoreWorkspace();
  assert.equal(restoreCalls, 1);
  assert.equal(r3?.status, 'restored');
});

test('10. Stale refresh operations cannot overwrite committed workspace state or datasets', async () => {
  const store = new AppLifecycleStore();
  const eurHandoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m', 100);
  const gbpHandoff = makeHandoff('GBPUSD', '15m', 'imp_gbp_15m', 150);
  const staleEurRefreshHandoff = makeHandoff('EURUSD', '5m', 'imp_eur_5m_refreshed', 999);
  const refreshDeferred = createDeferred<{
    ok: boolean;
    type: 'success';
    result: {
      ok: boolean;
      status: 'incremental';
      updated: boolean;
      new_bars_count: number;
      symbol: string;
      timeframe: string;
      handoff: Mt5ChartDatasetHandoff;
    };
  }>();

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'restored',
      handoff: eurHandoff,
    }),
    refreshChartData: async (req) => {
      if (req.symbol === 'EURUSD') {
        return refreshDeferred.promise;
      }
      return {
        ok: true,
        type: 'success' as const,
        result: {
          ok: true,
          status: 'up_to_date' as const,
          updated: false,
          new_bars_count: 0,
          symbol: req.symbol,
          timeframe: req.timeframe,
        },
      };
    },
    loadTimeframeDataset: async () => ({
      ok: true,
      success: true,
      status: 'ready',
      symbol: 'GBPUSD',
      timeframe: '15m',
      handoff: gbpHandoff,
    }),
    cancelRefresh: async () => ({ ok: true, found: true }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  await coordinator.restoreWorkspace();
  const refreshPromise = coordinator.refreshChart('manual');

  // Switch to GBPUSD 15m while EURUSD refresh is in flight
  await coordinator.activateChart({
    symbol: 'GBPUSD',
    timeframe: '15m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: true,
  });

  // Late EURUSD refresh completes
  refreshDeferred.resolve({
    ok: true,
    type: 'success',
    result: {
      ok: true,
      status: 'incremental',
      updated: true,
      new_bars_count: 5,
      symbol: 'EURUSD',
      timeframe: '5m',
      handoff: staleEurRefreshHandoff,
    },
  });
  await refreshPromise;

  const snap = store.getSnapshot();
  assert.deepEqual(snap.workspace.committedChart, { symbol: 'GBPUSD', timeframe: '15m', slotIndex: 0 });
  assert.equal(snap.workspace.importedDatasets['EURUSD::5m']?.bar_count, 100);
});

test('11. Single-chart workflow: restore EURUSD 15m -> switch EURUSD 1m -> switch GBPUSD 1m refreshes only active chart and survives MT5 disconnect', async () => {
  const store = new AppLifecycleStore();
  const eur15 = makeHandoff('EURUSD', '15m', 'imp_eur_15m', 120);
  const eur1 = makeHandoff('EURUSD', '1m', 'imp_eur_1m', 200);
  const gbp1 = makeHandoff('GBPUSD', '1m', 'imp_gbp_1m', 180);
  const refreshedTargets: string[] = [];
  let failRefresh = false;

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'restored',
      handoff: eur15,
    }),
    loadTimeframeDataset: async (req: { symbol: string; timeframe: string }) => {
      if (req.symbol === 'EURUSD' && req.timeframe === '1m') {
        return { ok: true, success: true, status: 'ready', symbol: 'EURUSD', timeframe: '1m', handoff: eur1 };
      }
      return { ok: true, success: true, status: 'needs_import', symbol: req.symbol, timeframe: req.timeframe };
    },
    switchTimeframeImport: async (req: { symbol: string; timeframe: string }) => ({
      ok: true,
      type: 'success' as const,
      handoff: req.symbol === 'GBPUSD' && req.timeframe === '1m' ? gbp1 : makeHandoff(req.symbol, req.timeframe, 'imp_dyn', 100),
    }),
    refreshChartData: async (req: { symbol: string; timeframe: string }) => {
      refreshedTargets.push(`${req.symbol}::${req.timeframe}`);
      if (failRefresh) {
        return {
          ok: false,
          type: 'error' as const,
          error_code: 'MT5_TERMINAL_UNAVAILABLE',
          error_message: 'MT5 is disconnected.',
          recoverable: true,
        };
      }
      return {
        ok: true,
        type: 'success' as const,
        result: {
          ok: true,
          status: 'up_to_date' as const,
          updated: false,
          new_bars_count: 0,
          symbol: req.symbol,
          timeframe: req.timeframe,
        },
      };
    },
    cancelRefresh: async () => ({ ok: true, found: false }),
    cancelTimeframeSwitch: async () => ({ ok: true, found: false }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  // 1. Restore EURUSD 15m and auto-refresh ONLY EURUSD 15m
  await coordinator.restoreWorkspace();
  await coordinator.refreshChart('auto');
  assert.deepEqual(store.getSnapshot().workspace.committedChart, { symbol: 'EURUSD', timeframe: '15m', slotIndex: 0 });
  assert.deepEqual(refreshedTargets, ['EURUSD::15m']);

  // 2. Switch EURUSD 15m -> EURUSD 1m (loads local and refreshes ONLY EURUSD 1m; overlay clears cleanly)
  const swTf = await coordinator.activateChart({
    symbol: 'EURUSD',
    timeframe: '1m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: false,
    allowSymbolChange: false,
  });
  assert.equal(swTf.status, 'switched_local');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(store.getSnapshot().workspace.committedChart, { symbol: 'EURUSD', timeframe: '1m', slotIndex: 0 });
  assert.deepEqual(refreshedTargets, ['EURUSD::15m', 'EURUSD::1m']);
  assert.equal(store.getSnapshot().operations.autoRefreshState.active, false);

  // 3. Switch EURUSD 1m -> GBPUSD 1m (imports GBPUSD 1m, never refreshes EURUSD again)
  const swSym = await coordinator.activateChart({
    symbol: 'GBPUSD',
    timeframe: '1m',
    slotIndex: 0,
    chartStyle: 'candles',
    addToWatchlist: true,
    allowSymbolChange: true,
  });
  assert.equal(swSym.status, 'switched_import');
  assert.deepEqual(store.getSnapshot().workspace.committedChart, { symbol: 'GBPUSD', timeframe: '1m', slotIndex: 0 });
  assert.deepEqual(refreshedTargets, ['EURUSD::15m', 'EURUSD::1m']);

  // 4. Force MT5 disconnect / refresh failure -> existing GBPUSD 1m chart remains committed & usable
  failRefresh = true;
  await coordinator.refreshChart('manual');
  assert.deepEqual(store.getSnapshot().workspace.committedChart, { symbol: 'GBPUSD', timeframe: '1m', slotIndex: 0 });
  assert.equal(store.getSnapshot().workspace.importedDatasets['GBPUSD::1m']?.bar_count, 180);
  assert.equal(store.getSnapshot().operations.isRefreshing, false);
});

test('12. Startup restoration returning empty with account_symbols preserves symbol catalog', async () => {
  const store = new AppLifecycleStore();

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'empty',
      account_symbols: [
        {
          name: 'EURUSD.pc',
          description: 'Euro vs US Dollar',
          category: 'Forex',
          digits: 5,
          spread: 9,
          currencyBase: 'EUR',
          currencyProfit: 'USD',
        },
      ],
    }),
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
  });

  const res = await coordinator.restoreWorkspace();
  const snap = store.getSnapshot();

  assert.equal(res?.status, 'empty');
  assert.equal(snap.application.restorationStatus, 'empty');
  assert.equal(snap.workspace.symbolCatalog.connected, true);
  assert.equal(snap.workspace.symbolCatalog.symbols.length, 1);
  assert.equal(snap.workspace.symbolCatalog.symbols[0].name, 'EURUSD.pc');
});

test('13. Refreshing a custom timeframe translates to native divisor and reloads aggregated handoff', async () => {
  const store = new AppLifecycleStore();
  const initial2D = makeHandoff('XAUUSD.pc', '2D', 'imp_2d_1', 250);
  initial2D.source_timeframe = 'D';
  const refreshedDaily = makeHandoff('XAUUSD.pc', 'D', 'imp_d_2', 502);
  const reloaded2D = makeHandoff('XAUUSD.pc', '2D', 'imp_2d_2', 251);
  reloaded2D.source_timeframe = 'D';

  const refreshCalls: string[] = [];
  const reloadCalls: string[] = [];
  const toasts: Array<{ severity: string; title: string; message: string }> = [];

  const mockApi = {
    restoreActiveChart: async (): Promise<ActiveChartRestorationResult> => ({
      ok: true,
      status: 'restored',
      handoff: initial2D,
    }),
    refreshChartData: async (req: { symbol: string; timeframe: string }) => {
      refreshCalls.push(`${req.symbol}::${req.timeframe}`);
      return {
        ok: true,
        type: 'success',
        result: {
          status: 'incremental',
          updated: true,
          added_bars: 2,
          replaced_bars: 0,
          total_bars: 502,
          symbol: req.symbol,
          timeframe: req.timeframe,
          handoff: refreshedDaily,
        },
      };
    },
    loadTimeframeDataset: async (req: { symbol: string; timeframe: string }) => {
      reloadCalls.push(`${req.symbol}::${req.timeframe}`);
      return {
        ok: true,
        status: 'ready',
        handoff: reloaded2D,
      };
    },
  } as unknown as Mt5DataAPI;

  const coordinator = new ChartOperationCoordinator({
    store,
    getMt5DataAPI: () => mockApi,
    onToast: (t) => toasts.push({ severity: t.severity, title: t.title, message: t.message }),
  });

  await coordinator.restoreWorkspace();
  await coordinator.refreshChart('manual');

  assert.deepEqual(refreshCalls, ['XAUUSD.pc::D']);
  assert.deepEqual(reloadCalls, ['XAUUSD.pc::2D']);
  assert.equal(store.getSnapshot().workspace.importedDatasets['XAUUSD.pc::2D']?.bar_count, 251);
  assert.equal(store.getSnapshot().workspace.importedDatasets['XAUUSD.pc::2D']?.timeframe, '2D');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].severity, 'success');
  assert.match(toasts[0].message, /XAUUSD\.pc · 2D/);
  assert.match(toasts[0].message, /Added 1 closed candle/);

  // Also verify background refreshPair path
  const bgOk = await coordinator.refreshPair('XAUUSD.pc', '2D');
  assert.equal(bgOk, true);
  assert.deepEqual(refreshCalls, ['XAUUSD.pc::D', 'XAUUSD.pc::D']);
  assert.deepEqual(reloadCalls, ['XAUUSD.pc::2D', 'XAUUSD.pc::2D']);
});


