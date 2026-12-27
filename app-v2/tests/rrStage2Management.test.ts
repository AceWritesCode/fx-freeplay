import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDrawing, deserializeDrawing } from '@luxalgo/vela';
import {
  calculateMultiTpMetrics,
  calculatePositionSizing,
  resolveInstrumentSpec,
} from '../src/features/charting-workspace/tools/rr/rrMath.ts';
import {
  simulatePositionTrade,
  type SimCandle,
} from '../src/features/charting-workspace/tools/rr/rrSimulation.ts';
import {
  getPositionEnhancements,
  installVelaPositionEnhancements,
  setPositionEnhancements,
} from '../src/features/charting-workspace/tools/rr/velaPositionEnhancer.ts';

describe('Stage 2 Trade Management — Multi-TP & Partial Closes', () => {
  it('computes weighted R:R, partial profits, remaining size, and clamps >100% allocations', () => {
    const spec = resolveInstrumentSpec({ symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000 });
    const sizing = calculatePositionSizing({
      entryPrice: 1.1,
      stopPrice: 1.098, // 20 pips
      targetPrice: 1.106,
      accountBalance: 10000,
      riskPercent: 1, // $100 risk -> 0.50 lots
      riskMode: 'percent',
      fixedRiskAmount: 100,
      accountCurrency: 'USD',
      lotSizeMode: 'standard',
      spec,
    });

    // Valid 50% @ 1R (1.1020), 30% @ 2R (1.1040), 20% @ 3R (1.1060)
    // Weighted R:R = 0.5*1 + 0.3*2 + 0.2*3 = 0.5 + 0.6 + 0.6 = 1.70
    const multi = calculateMultiTpMetrics({
      entryPrice: 1.1,
      stopPrice: 1.098,
      primaryTargetPrice: 1.106,
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 50, label: 'TP1' },
        { id: 'tp2', price: 1.104, closePercent: 30, label: 'TP2' },
        { id: 'tp3', price: 1.106, closePercent: 20, label: 'TP3' },
      ],
      sizing,
      spec,
    });

    assert.equal(multi.isValidAllocation, true);
    assert.equal(multi.totalClosePercent, 100);
    assert.equal(multi.remainingPercent, 0);
    assert.ok(Math.abs(multi.weightedRR - 1.7) < 1e-6);
    assert.ok(Math.abs(multi.combinedProjectedProfit - 170) < 1e-6);
    assert.ok(Math.abs(multi.levels[0].closedLots - 0.25) < 1e-6);

    // Over-allocated (>100%) is flagged and clamped to 100%
    const over = calculateMultiTpMetrics({
      entryPrice: 1.1,
      stopPrice: 1.098,
      primaryTargetPrice: 1.106,
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 70 },
        { id: 'tp2', price: 1.104, closePercent: 60 },
      ],
      sizing,
      spec,
    });
    assert.equal(over.isValidAllocation, false);
    assert.equal(over.totalClosePercent, 100);
    assert.equal(over.levels[1].closePercent, 30);
  });
});

describe('Stage 2 Trade Management — Break-Even & Trailing Stop Simulation', () => {
  const baseTs = 1700000000000;

  it('triggers Break-Even after TP1 and exits remaining position at BE+offset', () => {
    const candles: SimCandle[] = [
      { time: baseTs + 0, open: 1.1005, high: 1.1006, low: 1.0998, close: 1.1002 }, // activates 1.1000
      { time: baseTs + 60_000, open: 1.1002, high: 1.1022, low: 1.1001, close: 1.102 }, // hits TP1 (1.1020, 50% @ 1R), triggers BE (+2 pips = 1.1002)
      { time: baseTs + 120_000, open: 1.1018, high: 1.102, low: 1.1000, close: 1.1005 }, // retraces to BE (1.1002)
    ];

    const res = simulatePositionTrade({
      direction: 'long',
      entryPrice: 1.1,
      stopPrice: 1.098,
      targetPrice: 1.106,
      entryTime: baseTs,
      endTime: baseTs + 180_000,
      candles,
      pipSize: 0.0001,
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 50, label: 'TP1' },
        { id: 'tp2', price: 1.106, closePercent: 50, label: 'TP2' },
      ],
      breakevenRule: {
        enabled: true,
        triggerType: 'tp1',
        triggerRR: 1,
        offsetPips: 2,
      },
    });

    assert.equal(res.state, 'exited_be');
    assert.equal(res.tpHits.length, 1);
    assert.equal(res.breakevenTriggered, true);
    assert.ok(Math.abs((res.breakevenPrice ?? 0) - 1.1002) < 1e-6);
    assert.ok(Math.abs((res.exitPrice ?? 0) - 1.1002) < 1e-6);
    // 50% * 1.0R + 50% * 0.1R = 0.55R total
    assert.ok(Math.abs(res.totalR - 0.55) < 1e-6);
  });

  it('respects replay cursor before BE/TP2 occur', () => {
    const candles: SimCandle[] = [
      { time: baseTs + 0, open: 1.1005, high: 1.1006, low: 1.0998, close: 1.1002 },
      { time: baseTs + 60_000, open: 1.1002, high: 1.1022, low: 1.1001, close: 1.102 },
      { time: baseTs + 120_000, open: 1.1018, high: 1.102, low: 1.1000, close: 1.1005 },
    ];

    const midReplay = simulatePositionTrade({
      direction: 'long',
      entryPrice: 1.1,
      stopPrice: 1.098,
      targetPrice: 1.106,
      entryTime: baseTs,
      endTime: baseTs + 180_000,
      candles,
      replayCutoffTime: baseTs + 60_000,
      pipSize: 0.0001,
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 50 },
        { id: 'tp2', price: 1.106, closePercent: 50 },
      ],
      breakevenRule: { enabled: true, triggerType: 'tp1', triggerRR: 1, offsetPips: 0 },
    });

    assert.equal(midReplay.state, 'active');
    assert.equal(midReplay.tpHits.length, 1);
    assert.equal(midReplay.breakevenTriggered, true);
    assert.equal(midReplay.remainingPercent, 50);
  });

  it('advances Trailing Stop on Short position and locks in profit on reversal', () => {
    const candles: SimCandle[] = [
      { time: baseTs + 0, open: 1.1000, high: 1.1002, low: 1.0995, close: 1.0996 }, // activates short at 1.1000, low 1.0995 -> trail 1.0995 + 0.0015 = 1.1010 (tighter than 1.1020)
      { time: baseTs + 60_000, open: 1.0996, high: 1.0997, low: 1.0970, close: 1.0975 }, // low 1.0970 -> trail = 1.0985
      { time: baseTs + 120_000, open: 1.0975, high: 1.0990, low: 1.0974, close: 1.0988 }, // hits trailing stop 1.0985!
    ];

    const res = simulatePositionTrade({
      direction: 'short',
      entryPrice: 1.1,
      stopPrice: 1.102,
      targetPrice: 1.094,
      entryTime: baseTs,
      endTime: baseTs + 180_000,
      candles,
      pipSize: 0.0001,
      trailingStopRule: {
        enabled: true,
        distancePips: 15,
        stepPips: 5,
      },
    });

    assert.equal(res.state, 'exited_tp');
    assert.ok(Math.abs((res.exitPrice ?? 0) - 1.0985) < 1e-6);
    assert.ok(res.totalR > 0);
  });
});

describe('Stage 2 Trade Management — Serialization Round-Trip', () => {
  it('round-trips tpLevels, breakevenRule, and trailingStopRule via PositionTool', () => {
    installVelaPositionEnhancements();

    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.098 },
        { time: 2000, price: 1.106 },
      ],
    });
    assert.ok(pos);

    setPositionEnhancements(pos, {
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 50, label: 'TP1' },
        { id: 'tp2', price: 1.106, closePercent: 80, label: 'TP2' }, // normalized clamp to 50%
      ],
      breakevenRule: { enabled: true, triggerType: 'rr', triggerRR: 1.5, offsetPips: 3 },
      trailingStopRule: { enabled: true, distancePips: 20, stepPips: 5 },
    });

    const restored = deserializeDrawing(pos.serialize());
    assert.ok(restored);
    const enh = getPositionEnhancements(restored);
    assert.equal(enh.tpLevels?.length, 2);
    assert.equal(enh.tpLevels?.[1].closePercent, 50);
    assert.equal(enh.breakevenRule?.enabled, true);
    assert.equal(enh.breakevenRule?.triggerRR, 1.5);
    assert.equal(enh.trailingStopRule?.distancePips, 20);
  });
});
