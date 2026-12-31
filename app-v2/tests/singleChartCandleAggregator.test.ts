import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SingleChartCandleState,
  computeTimeframeBucketStart,
} from '../src/features/charting-workspace/live/candleAggregator.ts';

describe('SingleChartCandleState & timeframe boundaries', () => {
  it('seeds from server chart_head, persists bar closed during handover, and detects gaps', () => {
    const state = new SingleChartCandleState('EURUSD', '1m', 60_000, 1_700_000_000_000);

    // Suppose 1_700_000_060_000 closed right during handover and 1_700_000_120_000 is now forming
    const seeded = state.seedFromServerHead(
      {
        open_time_ms: 1_700_000_060_000,
        open: 1.1002,
        high: 1.1008,
        low: 1.1001,
        close: 1.1006,
        tick_volume: 31,
        spread: 2,
      },
      {
        open_time_ms: 1_700_000_120_000,
        open: 1.1006,
        high: 1.1007,
        low: 1.1005,
        close: 1.1007,
        tick_volume: 4,
        spread: 2,
      }
    );

    assert.equal(seeded.gapDetected, false);
    assert.equal(seeded.closedToPersist?.open_time_ms, 1_700_000_060_000);
    assert.equal(seeded.closedToPersist?.tick_volume, 31);
    assert.equal(seeded.formingBar?.time, 1_700_000_120_000);
    assert.equal(seeded.formingBar?.volume, 4);
  });

  it('updates forming bar with authoritative server tick_volume and rolls over cleanly', () => {
    const state = new SingleChartCandleState('EURUSD', '1m', 60_000, 1_700_000_000_000);
    state.seedFromServerHead(
      null,
      {
        open_time_ms: 1_700_000_060_000,
        open: 1.1,
        high: 1.1002,
        low: 1.0999,
        close: 1.1001,
        tick_volume: 10,
      }
    );

    const rollover = state.applyServerBarUpdate(
      {
        open_time_ms: 1_700_000_120_000,
        open: 1.1003,
        high: 1.1004,
        low: 1.1003,
        close: 1.1004,
        tick_volume: 2,
      },
      {
        open_time_ms: 1_700_000_060_000,
        open: 1.1,
        high: 1.1005,
        low: 1.0998,
        close: 1.1003,
        tick_volume: 29,
      }
    );

    assert.equal(rollover.closedToPersist?.open_time_ms, 1_700_000_060_000);
    assert.equal(rollover.closedToPersist?.tick_volume, 29);
    assert.equal(rollover.formingBar?.time, 1_700_000_120_000);
    assert.equal(rollover.formingBar?.volume, 2);
  });

  it('rejects out-of-order fallback ticks and never fabricates tick_volume', () => {
    const barOpenMs = 1_700_000_040_000; // exact 60_000ms boundary
    const state = new SingleChartCandleState('EURUSD', '1m', 60_000, barOpenMs - 60_000);
    state.seedFromServerHead(null, {
      open_time_ms: barOpenMs,
      open: 1.1,
      high: 1.1002,
      low: 1.0999,
      close: 1.1001,
      tick_volume: 10,
    });

    const first = state.applyFallbackTick(1.1005, barOpenMs + 10_000);
    assert.equal(first?.high, 1.1005);
    assert.equal(first?.volume, 10); // Unchanged! Not fabricated!

    const outOfOrder = state.applyFallbackTick(1.1009, barOpenMs + 5_000);
    assert.equal(outOfOrder, null);
  });

  it('seeds forming bar across verified holiday gap without advancing lastClosedMs', () => {
    // Thu 2026-12-24 00:00 -> Fri 2026-12-25 (holiday) -> Mon 2026-12-28 00:00
    const thuMs = Date.UTC(2026, 11, 24);
    const monMs = Date.UTC(2026, 11, 28);
    const state = new SingleChartCandleState('XAUUSD.pc', 'D', null, thuMs);

    const thuBar = {
      open_time_ms: thuMs,
      open: 3600,
      high: 3615,
      low: 3590,
      close: 3605,
      tick_volume: 1000,
    };
    const monForming = {
      open_time_ms: monMs,
      open: 3606,
      high: 3612,
      low: 3601,
      close: 3607.91,
      tick_volume: 250,
    };

    const initialSeed = state.seedFromServerHead(thuBar, monForming);
    assert.equal(initialSeed.gapDetected, true);
    assert.equal(state.getFormingBar(), null);

    // Once MT5 verification confirms no extra bars exist, accept the forming bar
    // without moving lastClosedMs across the holiday gap.
    const accepted = state.seedFormingBarAllowingGap(monForming);
    assert.equal(accepted?.time, monMs);
    assert.equal(accepted?.close, 3607.91);
    assert.equal(state.getLastClosedMs(), thuMs);

    // Subsequent intra-bar ticks must now update the forming candle live.
    const tickBar = state.applyFallbackTick(3614.5, monMs + 6 * 3_600_000);
    assert.equal(tickBar?.time, monMs);
    assert.equal(tickBar?.high, 3614.5);
    assert.equal(tickBar?.close, 3614.5);
    assert.equal(tickBar?.volume, 250);

    // Must ignore stale bars at or before lastClosedMs.
    assert.equal(state.seedFormingBarAllowingGap(thuBar), null);
  });

  it('computes fixed and calendar W1/MN1 bucket boundaries correctly', () => {
    // 2026-11-25 Wednesday 14:32:10 UTC
    const wedMs = Date.UTC(2026, 10, 25, 14, 32, 10);
    assert.equal(computeTimeframeBucketStart(wedMs, '15m', 900_000), Date.UTC(2026, 10, 25, 14, 30, 0));
    assert.equal(computeTimeframeBucketStart(wedMs, 'D', null), Date.UTC(2026, 10, 25, 0, 0, 0));
    // Sunday 2026-11-22 00:00 UTC
    assert.equal(computeTimeframeBucketStart(wedMs, 'W', null), Date.UTC(2026, 10, 22, 0, 0, 0));
    // 1st of Nov 2026
    assert.equal(computeTimeframeBucketStart(wedMs, 'M', null), Date.UTC(2026, 10, 1, 0, 0, 0));
  });
});
