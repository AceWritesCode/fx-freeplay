import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deserializeDrawing } from '@luxalgo/vela';
import {
  calculateDistanceMetrics,
  calculatePositionSizing,
  formatDistanceValue,
  formatPriceBySpec,
  resolveInstrumentSpec,
} from '../src/features/charting-workspace/tools/rr/rrMath.ts';
import { simulatePositionTrade, type SimCandle } from '../src/features/charting-workspace/tools/rr/rrSimulation.ts';
import {
  installVelaPositionEnhancements,
  getPositionEnhancements,
  setPositionEnhancements,
  computePositionMetrics,
} from '../src/features/charting-workspace/tools/rr/velaPositionEnhancer.ts';

describe('Stage 1 RR Foundation — Instrument Spec & Distance Math', () => {
  it('resolves 5-digit Forex, 3-digit JPY, Gold, Indices, and Crypto from symbol metadata', () => {
    const eurusd = resolveInstrumentSpec({ symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000 });
    assert.equal(eurusd.category, 'forex');
    assert.equal(eurusd.pipSize, 0.0001);
    assert.equal(eurusd.distanceUnit, 'pips');
    assert.equal(eurusd.contractSize, 100_000);

    const usdjpy = resolveInstrumentSpec({ symbol: 'FX:USDJPY', mintick: 0.001, pricescale: 1000 });
    assert.equal(usdjpy.category, 'forex');
    assert.equal(usdjpy.pipSize, 0.01);
    assert.equal(usdjpy.quoteCurrency, 'JPY');

    const xauusd = resolveInstrumentSpec({ symbol: 'XAUUSD', mintick: 0.01, pricescale: 100 });
    assert.equal(xauusd.category, 'metal');
    assert.equal(xauusd.pipSize, 0.1);
    assert.equal(xauusd.contractSize, 100);

    const nas100 = resolveInstrumentSpec({ symbol: 'NAS100', mintick: 0.25, pricescale: 4 });
    assert.equal(nas100.category, 'index');
    assert.equal(nas100.pipSize, 1);
    assert.equal(nas100.distanceUnit, 'points');

    const btcusdt = resolveInstrumentSpec({ symbol: 'BTCUSDT', mintick: 0.1, pricescale: 10 });
    assert.equal(btcusdt.category, 'crypto');
    assert.equal(btcusdt.pipSize, 0.1);
    assert.equal(btcusdt.distanceUnit, 'points');
  });

  it('computes accurate pip/point distances, R:R, and formatting', () => {
    const eurusd = resolveInstrumentSpec({ symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000 });
    const dist = calculateDistanceMetrics(1.1000, 1.0975, 1.1050, eurusd);
    assert.ok(Math.abs(dist.stopDistanceUnits - 25) < 1e-6);
    assert.ok(Math.abs(dist.targetDistanceUnits - 50) < 1e-6);
    assert.ok(Math.abs(dist.rrRatio - 2) < 1e-6);
    assert.equal(formatDistanceValue(dist.stopDistanceUnits, dist.distanceUnit), '25.0 pips');
    assert.equal(formatPriceBySpec(1.105, eurusd), '1.10500');
  });
});

describe('Stage 1 RR Foundation — Position Sizing & Currency Conversion', () => {
  it('calculates exact standard/mini/micro lots for USD-quoted Forex', () => {
    const eurusd = resolveInstrumentSpec({ symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000 });
    // $10,000 balance, 1% risk = $100. SL = 25 pips (0.0025). Units = 100 / 0.0025 = 40,000 = 0.40 lots.
    const sizing = calculatePositionSizing({
      entryPrice: 1.1000,
      stopPrice: 1.0975,
      targetPrice: 1.1050,
      accountBalance: 10000,
      riskPercent: 1,
      riskMode: 'percent',
      fixedRiskAmount: 100,
      accountCurrency: 'USD',
      lotSizeMode: 'standard',
      spec: eurusd,
    });
    assert.equal(sizing.riskAmount, 100);
    assert.ok(Math.abs(sizing.units - 40_000) < 1e-6);
    assert.ok(Math.abs(sizing.standardLots - 0.4) < 1e-6);
    assert.ok(Math.abs(sizing.miniLots - 4.0) < 1e-6);
    assert.ok(Math.abs(sizing.microLots - 40.0) < 1e-6);
    assert.equal(sizing.displaySizeLabel, '0.40 lots');
    assert.equal(sizing.isConversionEstimated, false);
    assert.ok(Math.abs(sizing.projectedProfit - 200) < 1e-6);
  });

  it('uses exact 1/entryPrice conversion for USDJPY in USD account and flags estimated cross pairs', () => {
    const usdjpy = resolveInstrumentSpec({ symbol: 'USDJPY', mintick: 0.001, pricescale: 1000 });
    const usdJpySizing = calculatePositionSizing({
      entryPrice: 150.0,
      stopPrice: 149.5,
      targetPrice: 151.0,
      accountBalance: 10000,
      riskPercent: 1,
      riskMode: 'percent',
      fixedRiskAmount: 100,
      accountCurrency: 'USD',
      lotSizeMode: 'standard',
      spec: usdjpy,
    });
    assert.equal(usdJpySizing.isConversionEstimated, false);
    assert.ok(Math.abs(usdJpySizing.quoteToAccountRate - 1 / 150) < 1e-9);

    const eurgbp = resolveInstrumentSpec({ symbol: 'EURGBP', mintick: 0.00001, pricescale: 100000 });
    const crossFallback = calculatePositionSizing({
      entryPrice: 0.85,
      stopPrice: 0.848,
      targetPrice: 0.854,
      accountBalance: 10000,
      riskPercent: 1,
      riskMode: 'fixed',
      fixedRiskAmount: 250,
      accountCurrency: 'USD',
      lotSizeMode: 'standard',
      spec: eurgbp,
    });
    assert.equal(crossFallback.riskAmount, 250);
    assert.equal(crossFallback.isConversionEstimated, true);
    assert.ok(crossFallback.conversionNote);
  });
});

describe('Stage 1 RR Foundation — Deterministic Trade Simulation & Replay', () => {
  const baseTs = 1700000000000;
  const candles: SimCandle[] = [
    { time: baseTs + 0, open: 1.102, high: 1.1025, low: 1.1015, close: 1.102 }, // pre-entry
    { time: baseTs + 60_000, open: 1.1018, high: 1.102, low: 1.0998, close: 1.1005 }, // activates 1.1000
    { time: baseTs + 120_000, open: 1.1005, high: 1.1022, low: 1.1002, close: 1.102 }, // in progress
    { time: baseTs + 180_000, open: 1.102, high: 1.1052, low: 1.1018, close: 1.105 }, // hits TP 1.1050
  ];

  it('tracks inactive -> active -> exited_tp across replay cursor boundaries', () => {
    const inactive = simulatePositionTrade({
      direction: 'long',
      entryPrice: 1.1000,
      stopPrice: 1.0975,
      targetPrice: 1.1050,
      entryTime: baseTs,
      endTime: baseTs + 300_000,
      candles,
      replayCutoffTime: baseTs,
    });
    assert.equal(inactive.state, 'inactive');

    const active = simulatePositionTrade({
      direction: 'long',
      entryPrice: 1.1000,
      stopPrice: 1.0975,
      targetPrice: 1.1050,
      entryTime: baseTs,
      endTime: baseTs + 300_000,
      candles,
      replayCutoffTime: baseTs + 120_000,
    });
    assert.equal(active.state, 'active');
    assert.equal(active.activationTime, baseTs + 60_000);
    assert.equal(active.currentSide, 'TP');
    assert.equal(active.progressPrice, 1.102);

    const exited = simulatePositionTrade({
      direction: 'long',
      entryPrice: 1.1000,
      stopPrice: 1.0975,
      targetPrice: 1.1050,
      entryTime: baseTs,
      endTime: baseTs + 300_000,
      candles,
      replayCutoffTime: baseTs + 240_000,
    });
    assert.equal(exited.state, 'exited_tp');
    assert.equal(exited.exitTime, baseTs + 180_000);
    assert.equal(exited.exitPrice, 1.1050);
  });

  it('applies documented same-candle SL/TP resolution rules for Short positions', () => {
    const sameBarCandles: SimCandle[] = [
      // Bearish activation bar for Short: touches entry 1.1000 and SL 1.1010, closes bearish -> SL ignored on activation bar
      { time: baseTs, open: 1.1005, high: 1.1012, low: 1.0992, close: 1.0994 },
      // Next bar hits both TP (1.0970) and SL (1.1010); open 1.0994 is closer to SL (0.0016) than TP (0.0024)
      { time: baseTs + 60_000, open: 1.0994, high: 1.1015, low: 1.0965, close: 1.0975 },
    ];
    const res = simulatePositionTrade({
      direction: 'short',
      entryPrice: 1.1000,
      stopPrice: 1.1010,
      targetPrice: 1.0970,
      entryTime: baseTs,
      endTime: baseTs + 120_000,
      candles: sameBarCandles,
    });
    assert.equal(res.state, 'exited_sl');
    assert.equal(res.exitTime, baseTs + 60_000);
  });
});

describe('Stage 1 RR Foundation — Vela PositionTool Serialization & Compatibility', () => {
  it('preserves backward compatibility with legacy drawings and round-trips enhanced props', () => {
    installVelaPositionEnhancements();

    // Legacy serialized doc (no fxPosition)
    const legacy = deserializeDrawing({
      id: 'pos_legacy_1',
      type: 'position',
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.0975 },
        { time: 2000, price: 1.105 },
      ],
      style: { lineColor: '#888', lineWidth: 1, lineStyle: 'solid' },
      props: { riskPercent: 2, accountBalance: 25000 },
    });
    assert.ok(legacy);
    assert.equal(legacy.type, 'position');
    const legacyEnh = getPositionEnhancements(legacy);
    assert.equal(legacyEnh.riskMode, 'percent');
    assert.equal(legacyEnh.showActivationLine, true);

    // Mutate enhancements and round-trip via serialize() -> deserializeDrawing()
    setPositionEnhancements(legacy, {
      riskMode: 'fixed',
      fixedRiskAmount: 500,
      accountCurrency: 'EUR',
      lotSizeMode: 'mini',
      showYAxisTags: false,
    });
    const doc = legacy.serialize();
    const restored = deserializeDrawing(doc);
    assert.ok(restored);
    assert.equal(restored.type, 'position');
    const restoredEnh = getPositionEnhancements(restored);
    assert.equal(restoredEnh.riskMode, 'fixed');
    assert.equal(restoredEnh.fixedRiskAmount, 500);
    assert.equal(restoredEnh.accountCurrency, 'EUR');
    assert.equal(restoredEnh.lotSizeMode, 'mini');
    assert.equal(restoredEnh.showYAxisTags, false);

    const metrics = computePositionMetrics(restored, {
      symbol: 'EURUSD',
      mintick: 0.00001,
      pricescale: 100000,
    });
    assert.ok(metrics);
    assert.equal(metrics.sizing.riskAmount, 500);
  });
});
