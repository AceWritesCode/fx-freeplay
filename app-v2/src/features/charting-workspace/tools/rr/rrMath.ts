import type {
  DistanceUnit,
  InstrumentCategory,
  InstrumentSpec,
  LotSizeMode,
  RiskInputMode,
  TpLevelConfig,
} from './rrTypes.ts';

const FIAT_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
  'SEK', 'NOK', 'DKK', 'SGD', 'HKD', 'CNH', 'CNY', 'MXN',
  'ZAR', 'TRY', 'PLN', 'HUF', 'CZK',
]);

const METAL_PREFIXES = ['XAU', 'XAG', 'XPT', 'XPD', 'GOLD', 'SILVER'];
const CRYPTO_PREFIXES = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'ADA', 'DOGE', 'AVAX', 'DOT', 'LTC', 'LINK'];
const INDEX_TOKENS = ['US30', 'US100', 'US500', 'NAS100', 'SPX500', 'SPX', 'SP500', 'NDX', 'DJI', 'GER40', 'DAX', 'UK100', 'FTSE', 'JP225', 'NI225', 'AUS200', 'FRA40', 'HK50'];

function cleanTicker(symbol: string | undefined): string {
  if (!symbol) return '';
  const noPrefix = symbol.includes(':') ? symbol.split(':').pop() ?? '' : symbol;
  return noPrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function parseForexPair(ticker: string): { base: string; quote: string } | null {
  if (ticker.length < 6) return null;
  const base = ticker.slice(0, 3);
  const quote = ticker.slice(3, 6);
  if (FIAT_CURRENCIES.has(base) && FIAT_CURRENCIES.has(quote)) {
    return { base, quote };
  }
  return null;
}

export function resolveInstrumentSpec(params: {
  symbol?: string;
  mintick?: number | null;
  pricescale?: number | null;
  contractSizeOverride?: number | null;
}): InstrumentSpec {
  const ticker = cleanTicker(params.symbol);
  const rawMintick =
    typeof params.mintick === 'number' && Number.isFinite(params.mintick) && params.mintick > 0
      ? params.mintick
      : typeof params.pricescale === 'number' && Number.isFinite(params.pricescale) && params.pricescale > 0
        ? 1 / params.pricescale
        : null;

  let category: InstrumentCategory = 'other';
  let baseCurrency = '';
  let quoteCurrency = 'USD';
  let defaultContractSize = 1;
  let distanceUnit: DistanceUnit = 'points';
  let pipSize = rawMintick ?? 0.01;

  const fx = parseForexPair(ticker);
  if (METAL_PREFIXES.some((m) => ticker.startsWith(m))) {
    category = 'metal';
    baseCurrency = ticker.slice(0, 3);
    quoteCurrency = ticker.length >= 6 && FIAT_CURRENCIES.has(ticker.slice(3, 6)) ? ticker.slice(3, 6) : 'USD';
    defaultContractSize = baseCurrency === 'XAG' || ticker.startsWith('SILVER') ? 5000 : 100;
    distanceUnit = 'pips';
    if (baseCurrency === 'XAU' || ticker.startsWith('GOLD')) {
      pipSize = rawMintick && rawMintick <= 0.01 ? 0.1 : (rawMintick ?? 0.1);
    } else {
      pipSize = rawMintick && rawMintick <= 0.001 ? 0.01 : (rawMintick ?? 0.01);
    }
  } else if (fx) {
    category = 'forex';
    baseCurrency = fx.base;
    quoteCurrency = fx.quote;
    defaultContractSize = 100_000;
    distanceUnit = 'pips';
    if (rawMintick !== null) {
      // 5-digit non-JPY (0.00001) -> 0.0001 pip; 3-digit JPY (0.001) -> 0.01 pip.
      if (fx.quote === 'JPY') {
        pipSize = rawMintick <= 0.001 ? 0.01 : rawMintick;
      } else {
        pipSize = rawMintick <= 0.00001 ? 0.0001 : rawMintick;
      }
    } else {
      pipSize = fx.quote === 'JPY' ? 0.01 : 0.0001;
    }
  } else if (
    CRYPTO_PREFIXES.some((c) => ticker.startsWith(c)) ||
    ticker.endsWith('USDT') ||
    ticker.endsWith('USDC')
  ) {
    category = 'crypto';
    baseCurrency = CRYPTO_PREFIXES.find((c) => ticker.startsWith(c)) ?? ticker.slice(0, 3);
    quoteCurrency = ticker.endsWith('USDT') || ticker.endsWith('USDC') ? 'USD' : 'USD';
    defaultContractSize = 1;
    distanceUnit = 'points';
    pipSize = rawMintick ?? 1;
  } else if (INDEX_TOKENS.some((idx) => ticker.includes(idx))) {
    category = 'index';
    quoteCurrency = ticker.includes('GER') || ticker.includes('DAX') || ticker.includes('FRA')
      ? 'EUR'
      : ticker.includes('UK100') || ticker.includes('FTSE')
        ? 'GBP'
        : ticker.includes('JP225') || ticker.includes('NI225')
          ? 'JPY'
          : 'USD';
    defaultContractSize = 1;
    distanceUnit = 'points';
    pipSize = rawMintick && rawMintick < 1 ? 1 : (rawMintick ?? 1);
  } else {
    distanceUnit = rawMintick ? 'ticks' : 'points';
    pipSize = rawMintick ?? 0.01;
  }

  const mintick = rawMintick ?? (category === 'forex' ? (quoteCurrency === 'JPY' ? 0.001 : 0.00001) : pipSize);
  const pricescale =
    typeof params.pricescale === 'number' && Number.isFinite(params.pricescale) && params.pricescale > 0
      ? params.pricescale
      : Math.max(1, Math.round(1 / mintick));
  const contractSize =
    typeof params.contractSizeOverride === 'number' &&
    Number.isFinite(params.contractSizeOverride) &&
    params.contractSizeOverride > 0
      ? params.contractSizeOverride
      : defaultContractSize;

  return {
    symbol: params.symbol?.trim() || ticker || 'UNKNOWN',
    category,
    mintick,
    pricescale,
    pipSize,
    distanceUnit,
    contractSize,
    baseCurrency,
    quoteCurrency,
  };
}

export interface DistanceMetrics {
  stopDistancePrice: number;
  targetDistancePrice: number;
  stopDistanceUnits: number;
  targetDistanceUnits: number;
  distanceUnit: DistanceUnit;
  rrRatio: number;
  riskPctOfPrice: number;
  rewardPctOfPrice: number;
}

export function calculateDistanceMetrics(
  entryPrice: number,
  stopPrice: number,
  targetPrice: number,
  spec: InstrumentSpec
): DistanceMetrics {
  const stopDistancePrice = Math.abs(entryPrice - stopPrice);
  const targetDistancePrice = Math.abs(targetPrice - entryPrice);
  const divisor = spec.pipSize > 0 ? spec.pipSize : 1;

  const stopDistanceUnits = stopDistancePrice / divisor;
  const targetDistanceUnits = targetDistancePrice / divisor;
  const rrRatio = stopDistancePrice > 1e-12 ? targetDistancePrice / stopDistancePrice : 0;
  const riskPctOfPrice = entryPrice !== 0 ? (stopDistancePrice / Math.abs(entryPrice)) * 100 : 0;
  const rewardPctOfPrice = entryPrice !== 0 ? (targetDistancePrice / Math.abs(entryPrice)) * 100 : 0;

  return {
    stopDistancePrice,
    targetDistancePrice,
    stopDistanceUnits,
    targetDistanceUnits,
    distanceUnit: spec.distanceUnit,
    rrRatio,
    riskPctOfPrice,
    rewardPctOfPrice,
  };
}

export interface PositionSizingResult {
  riskAmount: number;
  projectedLoss: number;
  projectedProfit: number;
  units: number;
  standardLots: number;
  miniLots: number;
  microLots: number;
  displaySize: number;
  displaySizeLabel: string;
  quoteToAccountRate: number;
  isConversionEstimated: boolean;
  conversionNote: string | null;
}

export function calculatePositionSizing(params: {
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  accountBalance: number;
  riskPercent: number;
  riskMode: RiskInputMode;
  fixedRiskAmount: number;
  accountCurrency: string;
  conversionRate?: number | null;
  lotSizeMode: LotSizeMode;
  spec: InstrumentSpec;
}): PositionSizingResult {
  const {
    entryPrice,
    stopPrice,
    targetPrice,
    accountBalance,
    riskPercent,
    riskMode,
    fixedRiskAmount,
    accountCurrency,
    conversionRate,
    lotSizeMode,
    spec,
  } = params;

  const safeBalance = Math.max(0, Number.isFinite(accountBalance) ? accountBalance : 0);
  const riskAmount =
    riskMode === 'fixed'
      ? Math.max(0, Number.isFinite(fixedRiskAmount) ? fixedRiskAmount : 0)
      : safeBalance * (Math.max(0, Number.isFinite(riskPercent) ? riskPercent : 0) / 100);

  const dist = calculateDistanceMetrics(entryPrice, stopPrice, targetPrice, spec);
  const acctCcy = (accountCurrency || 'USD').trim().toUpperCase();

  let quoteToAccountRate = 1;
  let isConversionEstimated = false;
  let conversionNote: string | null = null;

  if (spec.quoteCurrency && spec.quoteCurrency !== acctCcy) {
    if (typeof conversionRate === 'number' && Number.isFinite(conversionRate) && conversionRate > 0) {
      quoteToAccountRate = conversionRate;
    } else if (spec.baseCurrency === acctCcy && entryPrice > 0) {
      // Exact for direct pairs where account currency is the base (e.g., USDJPY / USDCAD in USD account).
      quoteToAccountRate = 1 / entryPrice;
    } else {
      quoteToAccountRate = 1;
      isConversionEstimated = true;
      conversionNote = `Estimated 1:1 ${spec.quoteCurrency}/${acctCcy} conversion`;
    }
  }

  const perUnitRiskAccount = dist.stopDistancePrice * quoteToAccountRate;
  const units = perUnitRiskAccount > 1e-12 ? riskAmount / perUnitRiskAccount : 0;
  const standardLots = spec.contractSize > 0 ? units / spec.contractSize : 0;
  const miniLots = standardLots * 10;
  const microLots = standardLots * 100;

  let displaySize = units;
  let displaySizeLabel = `${formatCompactQty(units)} u`;
  if (spec.category === 'forex' || spec.category === 'metal') {
    if (lotSizeMode === 'standard') {
      displaySize = standardLots;
      displaySizeLabel = `${standardLots.toFixed(2)} lots`;
    } else if (lotSizeMode === 'mini') {
      displaySize = miniLots;
      displaySizeLabel = `${miniLots.toFixed(2)} mini`;
    } else if (lotSizeMode === 'micro') {
      displaySize = microLots;
      displaySizeLabel = `${microLots.toFixed(1)} micro`;
    }
  }

  const projectedLoss = riskAmount;
  const projectedProfit = riskAmount * dist.rrRatio;

  return {
    riskAmount,
    projectedLoss,
    projectedProfit,
    units,
    standardLots,
    miniLots,
    microLots,
    displaySize,
    displaySizeLabel,
    quoteToAccountRate,
    isConversionEstimated,
    conversionNote,
  };
}

export function formatDistanceValue(value: number, unit: DistanceUnit): string {
  if (!Number.isFinite(value)) return `0.0 ${unit}`;
  if (unit === 'pips') {
    return `${value.toFixed(1)} pips`;
  }
  if (unit === 'ticks') {
    return `${Math.round(value)} ticks`;
  }
  return `${value.toFixed(1)} pts`;
}

export function formatPriceBySpec(price: number, spec: InstrumentSpec): string {
  if (!Number.isFinite(price)) return '0';
  const decimals = Math.max(0, Math.min(8, Math.round(Math.log10(Math.max(1, spec.pricescale)))));
  return price.toFixed(decimals);
}

function formatCompactQty(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return Math.round(n).toLocaleString('en-US');
  if (n >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

export interface TpLevelMetrics {
  id: string;
  label: string;
  price: number;
  closePercent: number;
  distanceUnits: number;
  rr: number;
  projectedProfit: number;
  closedUnits: number;
  closedLots: number;
}

export interface MultiTpMetrics {
  levels: TpLevelMetrics[];
  totalClosePercent: number;
  remainingPercent: number;
  isValidAllocation: boolean;
  weightedRR: number;
  combinedProjectedProfit: number;
  remainingUnits: number;
  remainingLots: number;
}

/**
 * Computes per-TP metrics, partial-close allocations, weighted average R:R,
 * and combined projected P&L. Validates that total closePercent does not exceed 100%.
 */
export function calculateMultiTpMetrics(params: {
  entryPrice: number;
  stopPrice: number;
  primaryTargetPrice: number;
  tpLevels?: readonly TpLevelConfig[];
  sizing: PositionSizingResult;
  spec: InstrumentSpec;
}): MultiTpMetrics {
  const { entryPrice, stopPrice, primaryTargetPrice, tpLevels, sizing, spec } = params;
  const riskPrice = Math.abs(entryPrice - stopPrice);
  const divisor = spec.pipSize > 0 ? spec.pipSize : 1;

  const sourceLevels: readonly TpLevelConfig[] =
    Array.isArray(tpLevels) && tpLevels.length > 0
      ? tpLevels
      : [{ id: 'tp1', price: primaryTargetPrice, closePercent: 100, label: 'TP1' }];

  const rawTotal = sourceLevels.reduce((acc, l) => acc + Math.max(0, l.closePercent), 0);
  const isValidAllocation = rawTotal <= 100 + 1e-6;

  let remainingBudget = 100;
  const levels: TpLevelMetrics[] = sourceLevels.map((lvl, idx) => {
    const requested = Math.max(0, Number.isFinite(lvl.closePercent) ? lvl.closePercent : 0);
    const closePercent = Math.min(requested, remainingBudget);
    remainingBudget = Math.max(0, remainingBudget - closePercent);

    const distPrice = Math.abs(lvl.price - entryPrice);
    const distanceUnits = distPrice / divisor;
    const rr = riskPrice > 1e-12 ? distPrice / riskPrice : 0;
    const weight = closePercent / 100;
    const projectedProfit = sizing.riskAmount * rr * weight;
    const closedUnits = sizing.units * weight;
    const closedLots = sizing.standardLots * weight;

    return {
      id: lvl.id || `tp${idx + 1}`,
      label: lvl.label || `TP${idx + 1}`,
      price: lvl.price,
      closePercent,
      distanceUnits,
      rr,
      projectedProfit,
      closedUnits,
      closedLots,
    };
  });

  const totalClosePercent = levels.reduce((acc, l) => acc + l.closePercent, 0);
  const remainingPercent = Math.max(0, 100 - totalClosePercent);
  const weightedRR = levels.reduce((acc, l) => acc + (l.closePercent / 100) * l.rr, 0);
  const combinedProjectedProfit = levels.reduce((acc, l) => acc + l.projectedProfit, 0);

  return {
    levels,
    totalClosePercent,
    remainingPercent,
    isValidAllocation,
    weightedRR,
    combinedProjectedProfit,
    remainingUnits: sizing.units * (remainingPercent / 100),
    remainingLots: sizing.standardLots * (remainingPercent / 100),
  };
}
