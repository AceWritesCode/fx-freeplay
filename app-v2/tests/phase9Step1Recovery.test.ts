import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoricalDataManager } from '../src/workspace/data-sync/HistoricalDataManager.ts';
import { GapRecoveryManager } from '../src/workspace/data-sync/GapRecoveryManager.ts';
import { MarketDataManager } from '../src/workspace/market-data/MarketDataManager.ts';
import type { Mt5ChartDatasetHandoff, Mt5NormalizedCandle, Mt5RefreshResult } from '../src/types/electron.d.ts';

function makeCandles(count: number, startMs = 1_700_000_040_000, stepMs = 60_000): Mt5NormalizedCandle[] {
  const out: Mt5NormalizedCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = startMs + i * stepMs;
    const base = 1.1 + i * 0.0001;
    out.push({
      open_time_ms: t,
      close_time_ms: t + stepMs - 1,
      open: base,
      high: base + 0.0005,
      low: base - 0.0005,
      close: base + 0.0002,
      volume: 100 + i,
    });
  }
  return out;
}

function makeHandoff(symbol: string, timeframe: string, candles: Mt5NormalizedCandle[]): Mt5ChartDatasetHandoff {
  const first = candles[0]?.open_time_ms ?? 0;
  const last = candles[candles.length - 1]?.open_time_ms ?? 0;
  return {
    account_id: 'acc-1',
    symbol,
    timeframe,
    bar_count: candles.length,
    range_start_ms: first,
    range_end_ms: last,
    candles,
  };
}

test('Phase 9 Step 1 (1): Stale DB head triggers refreshPair and returns refreshed handoff', async () => {
  const refreshedHandoff = makeHandoff('EURUSD', 'M1', makeCandles(5));
  let refreshCalls = 0;
  let loadCalls = 0;

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => {
      loadCalls += 1;
      return { ok: true, status: 'ready', handoff: makeHandoff('EURUSD', 'M1', makeCandles(3)) };
    },
    importTimeframe: async () => ({ ok: false, error_message: 'Legacy import should not be called' }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCalls += 1;
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: refreshedHandoff.range_end_ms,
        handoff: refreshedHandoff,
      };
    },
  });

  const res = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'M1' });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'imported');
  assert.equal(res.verificationAction, 'refreshed');
  assert.equal(res.handoff?.bar_count, 5);
  assert.equal(res.lastHistoricalClosedMs, refreshedHandoff.range_end_ms);
  assert.equal(refreshCalls, 1);
  assert.equal(loadCalls, 0);
});

test('Phase 9 Step 1 (2): Up-to-date DB head (handoff: null) loads from DB and returns verified_mt5', async () => {
  const dbHandoff = makeHandoff('GBPUSD', 'M5', makeCandles(4, 1_700_000_000_000, 300_000));
  let loadCalls = 0;

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => {
      loadCalls += 1;
      return { ok: true, status: 'ready', handoff: dbHandoff };
    },
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      status: 'up_to_date',
      symbol,
      timeframe,
      range_end_ms: dbHandoff.range_end_ms,
      handoff: null,
    }),
  });

  const res = await hdm.verifyAndLoadPair({ symbol: 'GBPUSD', timeframe: 'M5' });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'ready');
  assert.equal(res.verificationAction, 'verified_mt5');
  assert.equal(res.handoff?.bar_count, 4);
  assert.equal(loadCalls, 1);
});

test('Phase 9 Step 1 (3): Cached handoff cannot bypass MT5 verification after invalidation or forceRefresh', async () => {
  let refreshCount = 0;
  let connected = true;

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => connected,
    loadDataset: async () => ({
      ok: true,
      status: 'ready',
      handoff: makeHandoff('EURUSD', 'H1', makeCandles(3, 1_700_000_000_000, 3_600_000)),
    }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCount += 1;
      const handoff = makeHandoff(
        symbol,
        timeframe,
        makeCandles(3 + refreshCount, 1_700_000_000_000, 3_600_000)
      );
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: handoff.range_end_ms,
        handoff,
      };
    },
  });

  const first = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'H1' });
  assert.equal(first.verificationAction, 'refreshed');
  assert.equal(refreshCount, 1);

  // Already MT5-verified in this connected session -> cached hit allowed
  const second = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'H1' });
  assert.equal(second.verificationAction, 'cached');
  assert.equal(refreshCount, 1);

  // Reconnect / invalidation clears MT5 verification -> must re-verify against MT5
  hdm.invalidateAll();
  const third = await hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'H1' });
  assert.equal(third.verificationAction, 'refreshed');
  assert.equal(third.handoff?.bar_count, 5);
  assert.equal(refreshCount, 2);

  // Explicit forceRefresh also bypasses cache
  const fourth = await hdm.verifyAndLoadPair(
    { symbol: 'EURUSD', timeframe: 'H1' },
    { forceRefresh: true }
  );
  assert.equal(fourth.verificationAction, 'refreshed');
  assert.equal(fourth.handoff?.bar_count, 6);
  assert.equal(refreshCount, 3);
});

test('Phase 9 Step 1 (4): GapRecoveryManager uses refreshPair and updates MarketDataManager aggregator head', async () => {
  const recoveredHandoff = makeHandoff('USDJPY', 'M1', makeCandles(10));
  let refreshCalls = 0;

  const mdm = new MarketDataManager({
    sendSubscriptions: async () => ({ ok: true }),
    writeClosedCandle: async () => ({ ok: true }),
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: recoveredHandoff }),
    importTimeframe: async () => ({ ok: false, error_message: 'Should use refreshPair' }),
    isMt5Connected: () => true,
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCalls += 1;
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: recoveredHandoff.range_end_ms,
        handoff: recoveredHandoff,
      };
    },
  });

  const recoveryRes = await mdm.gapRecovery.recoverPair({
    symbol: 'USDJPY',
    timeframe: 'M1',
    headTimestampMs: recoveredHandoff.range_end_ms,
    reason: 'missing_live_closed_bars',
  });

  assert.equal(recoveryRes.ok, true);
  assert.equal(recoveryRes.handoff?.bar_count, 10);
  assert.equal(recoveryRes.lastHistoricalClosedMs, recoveredHandoff.range_end_ms);
  assert.equal(refreshCalls, 1);
  mdm.dispose();
});

test('Phase 9 Step 1 (5): Two charts sharing a pair deduplicate GapRecoveryManager.recoverPair()', async () => {
  const handoff = makeHandoff('EURUSD', 'M15', makeCandles(6, 1_700_000_000_000, 900_000));
  let refreshCalls = 0;

  const grm = new GapRecoveryManager({
    importOrRefreshPair: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: handoff.range_end_ms,
        handoff,
      };
    },
  });

  const [r1, r2] = await Promise.all([
    grm.recoverPair({ symbol: 'EURUSD', timeframe: 'M15', headTimestampMs: 1_700_000_900_000 }),
    grm.recoverPair({ symbol: 'EURUSD', timeframe: 'M15', headTimestampMs: 1_700_000_900_000 }),
  ]);

  assert.equal(refreshCalls, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.lastHistoricalClosedMs, handoff.range_end_ms);
  assert.equal(r2.lastHistoricalClosedMs, handoff.range_end_ms);
});

test('Phase 9 Step 1 (6): Concurrent different pairs serialize safely without overlapping refreshPair calls', async () => {
  let activeRefreshCount = 0;
  let maxConcurrentRefresh = 0;

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      activeRefreshCount += 1;
      maxConcurrentRefresh = Math.max(maxConcurrentRefresh, activeRefreshCount);
      await new Promise((r) => setTimeout(r, 15));
      activeRefreshCount -= 1;
      const handoff = makeHandoff(symbol, timeframe, makeCandles(3));
      return {
        ok: true,
        success: true,
        status: 'full_replacement',
        symbol,
        timeframe,
        range_end_ms: handoff.range_end_ms,
        handoff,
      };
    },
  });

  const [a, b] = await Promise.all([
    hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'M1' }),
    hdm.verifyAndLoadPair({ symbol: 'GBPUSD', timeframe: 'M1' }),
  ]);

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(maxConcurrentRefresh, 1);
});

test('Phase 9 Step 1 (7): MT5 disconnected returns unverified_offline without falsely marking MT5-verified', async () => {
  const localHandoff = makeHandoff('XAUUSD', 'H1', makeCandles(4, 1_700_000_000_000, 3_600_000));
  let connected = false;
  let refreshCalls = 0;

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => connected,
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: localHandoff }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      refreshCalls += 1;
      return {
        ok: true,
        success: true,
        status: 'up_to_date',
        symbol,
        timeframe,
        range_end_ms: localHandoff.range_end_ms,
        handoff: null,
      };
    },
  });

  const offlineRes = await hdm.verifyAndLoadPair({ symbol: 'XAUUSD', timeframe: 'H1' });
  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.status, 'unverified_offline');
  assert.equal(offlineRes.verificationAction, 'unverified_offline');
  assert.equal(offlineRes.handoff?.bar_count, 4);
  assert.equal(refreshCalls, 0);

  // Once connected, it must verify against MT5 (not treat offline load as MT5-verified)
  connected = true;
  const onlineRes = await hdm.verifyAndLoadPair({ symbol: 'XAUUSD', timeframe: 'H1' });
  assert.equal(onlineRes.ok, true);
  assert.equal(onlineRes.status, 'ready');
  assert.equal(onlineRes.verificationAction, 'verified_mt5');
  assert.equal(refreshCalls, 1);
});

test('Phase 9 Step 1 (8): Failed or cancelled refresh returns incomplete/skipped and remains retryable', async () => {
  let attempt = 0;
  const validHandoff = makeHandoff('AUDUSD', 'M5', makeCandles(5, 1_700_000_000_000, 300_000));

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }): Promise<Mt5RefreshResult> => {
      attempt += 1;
      if (attempt === 1) {
        return {
          ok: false,
          success: false,
          cancelled: false,
          error_code: 'MT5_TIMEOUT',
          error_message: 'MT5 connection timed out',
        };
      }
      if (attempt === 2) {
        return {
          ok: false,
          success: false,
          cancelled: true,
          error_message: 'Cancelled',
        };
      }
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: validHandoff.range_end_ms,
        handoff: validHandoff,
      };
    },
  });

  const failed = await hdm.verifyAndLoadPair({ symbol: 'AUDUSD', timeframe: 'M5' });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'incomplete');
  assert.equal(failed.verificationAction, 'failed');

  const cancelled = await hdm.verifyAndLoadPair({ symbol: 'AUDUSD', timeframe: 'M5' });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.status, 'error');
  assert.equal(cancelled.verificationAction, 'skipped');

  const recovered = await hdm.verifyAndLoadPair({ symbol: 'AUDUSD', timeframe: 'M5' });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, 'imported');
  assert.equal(recovered.verificationAction, 'refreshed');
});

test('Phase 9 Step 1 (9): Stale response after a newer verifyAndLoadPair request is discarded', async () => {
  let call = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const olderHandoff = makeHandoff('EURUSD', 'M1', makeCandles(2));
  const newerHandoff = makeHandoff('EURUSD', 'M1', makeCandles(8));

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => ({ ok: false, status: 'needs_import' }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => {
      call += 1;
      if (call === 1) {
        await firstGate;
        return {
          ok: true,
          success: true,
          status: 'incremental',
          symbol,
          timeframe,
          range_end_ms: olderHandoff.range_end_ms,
          handoff: olderHandoff,
        };
      }
      return {
        ok: true,
        success: true,
        status: 'incremental',
        symbol,
        timeframe,
        range_end_ms: newerHandoff.range_end_ms,
        handoff: newerHandoff,
      };
    },
  });

  const firstPromise = hdm.verifyAndLoadPair({ symbol: 'EURUSD', timeframe: 'M1' });
  const secondPromise = hdm.verifyAndLoadPair(
    { symbol: 'EURUSD', timeframe: 'M1' },
    { forceRefresh: true }
  );
  releaseFirst();
  const [firstRes, secondRes] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(secondRes.ok, true);
  assert.equal(secondRes.handoff?.bar_count, 2);
  assert.equal(firstRes.ok, false);
  assert.equal(firstRes.verificationAction, 'skipped');
});

test('Phase 9 Step 1 (10): DB read-back integrity validation rejects corrupt candles after refreshPair', async () => {
  const corruptCandles: Mt5NormalizedCandle[] = [
    { open_time_ms: 1_700_000_060_000, close_time_ms: 1_700_000_119_999, open: 1.1, high: 1.09, low: 1.08, close: 1.095, volume: 10 },
    { open_time_ms: 1_700_000_060_000, close_time_ms: 1_700_000_119_999, open: 1.1, high: 1.11, low: 1.09, close: 1.105, volume: 12 },
  ];
  const corruptHandoff = makeHandoff('USDCAD', 'M1', corruptCandles);

  const hdm = new HistoricalDataManager({
    isMt5Connected: () => true,
    loadDataset: async () => ({ ok: true, status: 'ready', handoff: corruptHandoff }),
    importTimeframe: async () => ({ ok: false }),
    refreshPair: async ({ symbol, timeframe }) => ({
      ok: true,
      success: true,
      status: 'incremental',
      symbol,
      timeframe,
      range_end_ms: corruptHandoff.range_end_ms,
      handoff: corruptHandoff,
    }),
  });

  const res = await hdm.verifyAndLoadPair({ symbol: 'USDCAD', timeframe: 'M1' });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'incomplete');
  assert.equal(res.verificationAction, 'failed');
  assert.ok((res.integrityIssues?.length ?? 0) > 0);
});
