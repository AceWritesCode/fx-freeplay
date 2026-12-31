export type InstrumentCategory = 'forex' | 'metal' | 'index' | 'crypto' | 'other';

export type DistanceUnit = 'pips' | 'points' | 'ticks';

export type RiskInputMode = 'percent' | 'fixed';

export type LotSizeMode = 'standard' | 'mini' | 'micro' | 'units';

export type ActivationLineStyle = 'solid' | 'dashed' | 'dotted';

export interface TpLevelConfig {
  id: string;
  price: number;
  closePercent: number;
  label?: string;
}

export interface BreakevenRuleConfig {
  enabled: boolean;
  triggerType: 'tp1' | 'rr';
  triggerRR: number;
  offsetPips: number;
}

export interface TrailingStopRuleConfig {
  enabled: boolean;
  distancePips: number;
  stepPips: number;
}

export interface InstrumentSpec {
  symbol: string;
  category: InstrumentCategory;
  mintick: number;
  pricescale: number;
  pipSize: number;
  distanceUnit: DistanceUnit;
  contractSize: number;
  baseCurrency: string;
  quoteCurrency: string;
}

export interface PositionEnhancementProps {
  riskMode: RiskInputMode;
  fixedRiskAmount: number;
  accountCurrency: string;
  conversionRate: number | null;
  lotSizeMode: LotSizeMode;
  contractSizeOverride: number | null;
  symbolHint: string;
  mintickHint: number | null;
  pricescaleHint: number | null;
  showActivationLine: boolean;
  activationLineStyle: ActivationLineStyle;
  activationLineWidth: number;
  activationLineColor: string;
  showActivationHighlight: boolean;
  activationHighlightOpacity: number;
  showMarkers: boolean;
  showPips: boolean;
  showYAxisTags: boolean;
  alwaysShowStats: boolean;
  tpLevels?: TpLevelConfig[];
  breakevenRule?: BreakevenRuleConfig;
  trailingStopRule?: TrailingStopRuleConfig;
}

export const DEFAULT_POSITION_ENHANCEMENTS: PositionEnhancementProps = {
  riskMode: 'percent',
  fixedRiskAmount: 100,
  accountCurrency: 'USD',
  conversionRate: null,
  lotSizeMode: 'standard',
  contractSizeOverride: null,
  symbolHint: '',
  mintickHint: null,
  pricescaleHint: null,
  showActivationLine: true,
  activationLineStyle: 'dashed',
  activationLineWidth: 1,
  activationLineColor: '#808285',
  showActivationHighlight: true,
  activationHighlightOpacity: 0.28,
  showMarkers: true,
  showPips: true,
  showYAxisTags: true,
  alwaysShowStats: false,
};

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function normalizeTpLevels(raw: unknown): TpLevelConfig[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: TpLevelConfig[] = [];
  let usedPct = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item.price !== 'number' || !Number.isFinite(item.price)) continue;
    const rawPct =
      typeof item.closePercent === 'number' && Number.isFinite(item.closePercent)
        ? Math.max(0, Math.min(100, item.closePercent))
        : 0;
    const allowedPct = Math.max(0, Math.min(rawPct, 100 - usedPct));
    usedPct += allowedPct;
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : `tp${i + 1}`,
      price: item.price,
      closePercent: allowedPct,
      ...(typeof item.label === 'string' && item.label ? { label: item.label } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeBreakevenRule(raw: unknown): BreakevenRuleConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    enabled: Boolean(r.enabled),
    triggerType: r.triggerType === 'rr' ? 'rr' : 'tp1',
    triggerRR:
      typeof r.triggerRR === 'number' && Number.isFinite(r.triggerRR) && r.triggerRR > 0
        ? r.triggerRR
        : 1,
    offsetPips:
      typeof r.offsetPips === 'number' && Number.isFinite(r.offsetPips) ? r.offsetPips : 0,
  };
}

function normalizeTrailingStopRule(raw: unknown): TrailingStopRuleConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    enabled: Boolean(r.enabled),
    distancePips:
      typeof r.distancePips === 'number' && Number.isFinite(r.distancePips) && r.distancePips > 0
        ? r.distancePips
        : 20,
    stepPips:
      typeof r.stepPips === 'number' && Number.isFinite(r.stepPips) && r.stepPips >= 0
        ? r.stepPips
        : 5,
  };
}

export function normalizePositionEnhancements(
  raw: Record<string, unknown> | null | undefined
): PositionEnhancementProps {
  const src = raw ?? {};
  const lineStyle = src.activationLineStyle;
  const riskMode = src.riskMode;
  const lotMode = src.lotSizeMode;
  const tpLevels = normalizeTpLevels(src.tpLevels);
  const breakevenRule = normalizeBreakevenRule(src.breakevenRule);
  const trailingStopRule = normalizeTrailingStopRule(src.trailingStopRule);

  return {
    riskMode: riskMode === 'fixed' ? 'fixed' : 'percent',
    fixedRiskAmount:
      typeof src.fixedRiskAmount === 'number' && Number.isFinite(src.fixedRiskAmount) && src.fixedRiskAmount >= 0
        ? src.fixedRiskAmount
        : DEFAULT_POSITION_ENHANCEMENTS.fixedRiskAmount,
    accountCurrency:
      typeof src.accountCurrency === 'string' && src.accountCurrency.trim()
        ? src.accountCurrency.trim().toUpperCase()
        : DEFAULT_POSITION_ENHANCEMENTS.accountCurrency,
    conversionRate: isFinitePositive(src.conversionRate) ? src.conversionRate : null,
    lotSizeMode:
      lotMode === 'mini' || lotMode === 'micro' || lotMode === 'units' ? lotMode : 'standard',
    contractSizeOverride: isFinitePositive(src.contractSizeOverride) ? src.contractSizeOverride : null,
    symbolHint: typeof src.symbolHint === 'string' ? src.symbolHint : '',
    mintickHint: isFinitePositive(src.mintickHint) ? src.mintickHint : null,
    pricescaleHint: isFinitePositive(src.pricescaleHint) ? src.pricescaleHint : null,
    showActivationLine:
      typeof src.showActivationLine === 'boolean'
        ? src.showActivationLine
        : DEFAULT_POSITION_ENHANCEMENTS.showActivationLine,
    activationLineStyle:
      lineStyle === 'solid' || lineStyle === 'dotted' || lineStyle === 'dashed'
        ? lineStyle
        : DEFAULT_POSITION_ENHANCEMENTS.activationLineStyle,
    activationLineWidth:
      isFinitePositive(src.activationLineWidth)
        ? Math.min(6, src.activationLineWidth)
        : DEFAULT_POSITION_ENHANCEMENTS.activationLineWidth,
    activationLineColor:
      typeof src.activationLineColor === 'string' && src.activationLineColor
        ? src.activationLineColor
        : DEFAULT_POSITION_ENHANCEMENTS.activationLineColor,
    showActivationHighlight:
      typeof src.showActivationHighlight === 'boolean'
        ? src.showActivationHighlight
        : DEFAULT_POSITION_ENHANCEMENTS.showActivationHighlight,
    activationHighlightOpacity:
      typeof src.activationHighlightOpacity === 'number' &&
      Number.isFinite(src.activationHighlightOpacity)
        ? Math.max(0, Math.min(1, src.activationHighlightOpacity))
        : DEFAULT_POSITION_ENHANCEMENTS.activationHighlightOpacity,
    showMarkers:
      typeof src.showMarkers === 'boolean'
        ? src.showMarkers
        : DEFAULT_POSITION_ENHANCEMENTS.showMarkers,
    showPips:
      typeof src.showPips === 'boolean'
        ? src.showPips
        : DEFAULT_POSITION_ENHANCEMENTS.showPips,
    showYAxisTags:
      typeof src.showYAxisTags === 'boolean'
        ? src.showYAxisTags
        : DEFAULT_POSITION_ENHANCEMENTS.showYAxisTags,
    alwaysShowStats:
      typeof src.alwaysShowStats === 'boolean'
        ? src.alwaysShowStats
        : DEFAULT_POSITION_ENHANCEMENTS.alwaysShowStats,
    ...(tpLevels ? { tpLevels } : {}),
    ...(breakevenRule ? { breakevenRule } : {}),
    ...(trailingStopRule ? { trailingStopRule } : {}),
  };
}
