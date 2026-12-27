import type {
  BreakevenRuleConfig,
  TpLevelConfig,
  TrailingStopRuleConfig,
} from './rrTypes.ts';

export interface SimCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type TradeDirection = 'long' | 'short';

export type PositionTradeState =
  | 'inactive'
  | 'active'
  | 'exited_tp'
  | 'exited_sl'
  | 'exited_be';

export interface TpHitEvent {
  id: string;
  label: string;
  price: number;
  time: number;
  candleIndex: number;
  closePercent: number;
  rr: number;
}

export interface PositionSimulationResult {
  state: PositionTradeState;
  direction: TradeDirection;
  activationTime: number | null;
  activationIndex: number;
  exitTime: number | null;
  exitIndex: number;
  exitPrice: number | null;
  currentSide: 'TP' | 'SL' | null;
  progressTime: number | null;
  progressPrice: number | null;
  // Stage 2 trade management fields
  tpHits: TpHitEvent[];
  remainingPercent: number;
  effectiveStopPrice: number;
  breakevenTriggered: boolean;
  breakevenTime: number | null;
  breakevenPrice: number | null;
  trailingStopPrice: number | null;
  realizedR: number;
  unrealizedR: number;
  totalR: number;
}

/**
 * Deterministic candle-by-candle trade activation, partial-TP, break-even,
 * trailing-stop, and exit simulation.
 *
 * Same-candle resolution policy:
 * 1. On the activation candle only: if both Entry and SL are touched and the candle's
 *    close-vs-open direction matches the trade direction (`close >= open` for Long,
 *    `close <= open` for Short), Entry is assumed to have triggered before the SL
 *    extremum on that bar.
 * 2. When both a TP level and the active Stop are touched on the same candle: resolves
 *    by shorter distance from `candle.open` (`|open - target| <= |open - stop|` -> TP).
 * 3. Break-even and trailing-stop adjustments apply only after their trigger condition
 *    is met, and never worsen the stop price.
 * 4. Candles strictly beyond `replayCutoffTime` are never inspected.
 */
export function simulatePositionTrade(params: {
  direction: TradeDirection;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  entryTime: number;
  endTime: number;
  candles: readonly SimCandle[];
  replayCutoffTime?: number | null;
  tpLevels?: readonly TpLevelConfig[];
  breakevenRule?: BreakevenRuleConfig;
  trailingStopRule?: TrailingStopRuleConfig;
  pipSize?: number;
}): PositionSimulationResult {
  const {
    direction,
    entryPrice,
    stopPrice,
    targetPrice,
    entryTime,
    endTime,
    candles,
    replayCutoffTime = null,
    tpLevels,
    breakevenRule,
    trailingStopRule,
    pipSize = 0.0001,
  } = params;

  const empty: PositionSimulationResult = {
    state: 'inactive',
    direction,
    activationTime: null,
    activationIndex: -1,
    exitTime: null,
    exitIndex: -1,
    exitPrice: null,
    currentSide: null,
    progressTime: null,
    progressPrice: null,
    tpHits: [],
    remainingPercent: 100,
    effectiveStopPrice: stopPrice,
    breakevenTriggered: false,
    breakevenTime: null,
    breakevenPrice: null,
    trailingStopPrice: null,
    realizedR: 0,
    unrealizedR: 0,
    totalR: 0,
  };

  if (!Array.isArray(candles) || candles.length === 0) return empty;

  const loTime = Math.min(entryTime, endTime);
  const hiTime = Math.max(entryTime, endTime);
  const effectiveHi =
    typeof replayCutoffTime === 'number' && Number.isFinite(replayCutoffTime)
      ? Math.min(hiTime, replayCutoffTime)
      : hiTime;

  if (effectiveHi < loTime) return empty;

  let activationIndex = -1;
  let activationTime: number | null = null;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c) continue;
    const nextTime = candles[i + 1]?.time ?? Infinity;
    // Include the candle that contains loTime (c.time <= loTime < nextTime)
    if (c.time < loTime && nextTime <= loTime) continue;
    if (c.time > effectiveHi) break;
    if (c.low <= entryPrice && c.high >= entryPrice) {
      activationIndex = i;
      activationTime = c.time;
      break;
    }
  }

  if (activationIndex < 0 || activationTime === null) {
    return empty;
  }

  const isLong = direction === 'long';
  const riskDist = Math.abs(entryPrice - stopPrice);
  const safePip = pipSize > 0 ? pipSize : 0.0001;

  // Build ordered TP list (closest to entry first so partial closes fire chronologically)
  const rawTargets: TpLevelConfig[] =
    Array.isArray(tpLevels) && tpLevels.length > 0
      ? [...tpLevels]
      : [{ id: 'tp1', price: targetPrice, closePercent: 100, label: 'TP1' }];
  rawTargets.sort((a, b) => Math.abs(a.price - entryPrice) - Math.abs(b.price - entryPrice));

  const hitSet = new Set<string>();
  const tpHits: TpHitEvent[] = [];
  let remainingPercent = 100;
  let realizedR = 0;
  let effectiveStop = stopPrice;
  let breakevenTriggered = false;
  let breakevenTime: number | null = null;
  let breakevenPrice: number | null = null;
  let trailingStopPrice: number | null = null;
  let bestFavorablePrice = entryPrice;
  let lastValidIndex = activationIndex;

  const isStopTighter = (candidate: number, current: number) =>
    isLong ? candidate > current : candidate < current;

  for (let i = activationIndex; i < candles.length; i++) {
    const c = candles[i];
    if (!c) continue;
    if (c.time > effectiveHi) break;
    lastValidIndex = i;

    const hitStop = (stopVal: number) => (isLong ? c.low <= stopVal : c.high >= stopVal);
    const hitTarget = (tpVal: number) => (isLong ? c.high >= tpVal : c.low <= tpVal);

    let slHitThisBar = hitStop(effectiveStop);
    if (i === activationIndex && slHitThisBar) {
      const isSameDirection = isLong ? c.close >= c.open : c.close <= c.open;
      if (isSameDirection) {
        slHitThisBar = false;
      }
    }

    // Check unhit TPs in distance order
    const barTpHits: TpLevelConfig[] = [];
    for (const tp of rawTargets) {
      if (hitSet.has(tp.id)) continue;
      if (hitTarget(tp.price)) {
        barTpHits.push(tp);
      }
    }

    // Resolve same-bar TP vs SL ambiguity using open-distance tiebreaker
    if (slHitThisBar && barTpHits.length > 0) {
      const nearestTp = barTpHits[0];
      const distTP = Math.abs(c.open - nearestTp.price);
      const distSL = Math.abs(c.open - effectiveStop);
      if (distSL < distTP) {
        // SL hit first -> ignore TPs on this bar
        barTpHits.length = 0;
      }
    }

    for (const tp of barTpHits) {
      if (remainingPercent <= 0) break;
      const closePct = Math.min(Math.max(0, tp.closePercent), remainingPercent);
      const tpR = riskDist > 1e-12 ? Math.abs(tp.price - entryPrice) / riskDist : 0;
      hitSet.add(tp.id);
      remainingPercent = Math.max(0, remainingPercent - closePct);
      realizedR += (closePct / 100) * tpR;
      tpHits.push({
        id: tp.id,
        label: tp.label || tp.id.toUpperCase(),
        price: tp.price,
        time: c.time,
        candleIndex: i,
        closePercent: closePct,
        rr: tpR,
      });

      if (remainingPercent <= 1e-6) {
        return {
          state: 'exited_tp',
          direction,
          activationTime,
          activationIndex,
          exitTime: c.time,
          exitIndex: i,
          exitPrice: tp.price,
          currentSide: 'TP',
          progressTime: c.time,
          progressPrice: tp.price,
          tpHits,
          remainingPercent: 0,
          effectiveStopPrice: effectiveStop,
          breakevenTriggered,
          breakevenTime,
          breakevenPrice,
          trailingStopPrice,
          realizedR,
          unrealizedR: 0,
          totalR: realizedR,
        };
      }
    }

    if (slHitThisBar) {
      const stopR =
        riskDist > 1e-12
          ? ((isLong ? effectiveStop - entryPrice : entryPrice - effectiveStop) / riskDist) *
            (remainingPercent / 100)
          : 0;
      realizedR += stopR;
      const exitedAtBe =
        breakevenTriggered &&
        breakevenPrice !== null &&
        Math.abs(effectiveStop - breakevenPrice) <= 1e-9;
      const side: 'TP' | 'SL' =
        (isLong ? effectiveStop >= entryPrice : effectiveStop <= entryPrice) ? 'TP' : 'SL';

      return {
        state: exitedAtBe ? 'exited_be' : side === 'TP' ? 'exited_tp' : 'exited_sl',
        direction,
        activationTime,
        activationIndex,
        exitTime: c.time,
        exitIndex: i,
        exitPrice: effectiveStop,
        currentSide: side,
        progressTime: c.time,
        progressPrice: effectiveStop,
        tpHits,
        remainingPercent: 0,
        effectiveStopPrice: effectiveStop,
        breakevenTriggered,
        breakevenTime,
        breakevenPrice,
        trailingStopPrice,
        realizedR,
        unrealizedR: 0,
        totalR: realizedR,
      };
    }

    // End-of-bar management updates (BE & Trailing Stop take effect for subsequent bars)
    if (isLong) {
      if (c.high > bestFavorablePrice) bestFavorablePrice = c.high;
    } else {
      if (c.low < bestFavorablePrice) bestFavorablePrice = c.low;
    }

    if (breakevenRule?.enabled && !breakevenTriggered) {
      const barFavR =
        riskDist > 1e-12
          ? (isLong ? c.high - entryPrice : entryPrice - c.low) / riskDist
          : 0;
      const shouldTriggerBe =
        (breakevenRule.triggerType === 'tp1' && tpHits.length > 0) ||
        (breakevenRule.triggerType === 'rr' && barFavR >= breakevenRule.triggerRR);

      if (shouldTriggerBe) {
        const offsetPrice = breakevenRule.offsetPips * safePip;
        const candidateBe = isLong ? entryPrice + offsetPrice : entryPrice - offsetPrice;
        if (isStopTighter(candidateBe, effectiveStop)) {
          effectiveStop = candidateBe;
          breakevenTriggered = true;
          breakevenTime = c.time;
          breakevenPrice = candidateBe;
        }
      }
    }

    if (trailingStopRule?.enabled && trailingStopRule.distancePips > 0) {
      const trailDist = trailingStopRule.distancePips * safePip;
      const stepDist = Math.max(0, trailingStopRule.stepPips) * safePip;
      const candidateTrail = isLong
        ? bestFavorablePrice - trailDist
        : bestFavorablePrice + trailDist;
      const improvement = isLong
        ? candidateTrail - effectiveStop
        : effectiveStop - candidateTrail;

      if (improvement >= Math.max(1e-9, stepDist) && isStopTighter(candidateTrail, effectiveStop)) {
        effectiveStop = candidateTrail;
        trailingStopPrice = candidateTrail;
      }
    }
  }

  const lastCandle = candles[lastValidIndex];
  const farthestTp = rawTargets[rawTargets.length - 1]?.price ?? targetPrice;
  const minBound = Math.min(farthestTp, stopPrice);
  const maxBound = Math.max(farthestTp, stopPrice);
  const clampedClose = Math.max(minBound, Math.min(maxBound, lastCandle.close));
  const currentSide: 'TP' | 'SL' = isLong
    ? lastCandle.close >= entryPrice
      ? 'TP'
      : 'SL'
    : lastCandle.close <= entryPrice
      ? 'TP'
      : 'SL';

  const unrealizedR =
    riskDist > 1e-12
      ? ((isLong ? lastCandle.close - entryPrice : entryPrice - lastCandle.close) / riskDist) *
        (remainingPercent / 100)
      : 0;

  return {
    state: 'active',
    direction,
    activationTime,
    activationIndex,
    exitTime: null,
    exitIndex: -1,
    exitPrice: null,
    currentSide,
    progressTime: lastCandle.time,
    progressPrice: clampedClose,
    tpHits,
    remainingPercent,
    effectiveStopPrice: effectiveStop,
    breakevenTriggered,
    breakevenTime,
    breakevenPrice,
    trailingStopPrice,
    realizedR,
    unrealizedR,
    totalR: realizedR + unrealizedR,
  };
}
