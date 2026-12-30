import type {
  ChartConfig,
  DataProvider,
  MarketDataFeed,
  OHLCV,
  PriceStyle,
  SymbolInfo,
  VelaTheme,
} from '@luxalgo/vela';
import type {
  Mt5ChartDatasetHandoff,
  Mt5NormalizedCandle,
  Mt5VelaCandle,
} from '../../../types/electron.d.ts';
import type { ChartSettingsState, ChartStyle } from '../types/workspace.ts';
import { chartTypeToChartStyle } from '../state/workspaceDefaults.ts';
import type { DeepPartial } from './velaChartController.ts';
import { loadVelaSymbolConfig } from './velaSymbolSettings.ts';
import { resolveEffectiveTimezone, resolveEffectiveBrokerTimezone, getZoneOffsetMs } from './velaCanvasSettings.ts';
import { getThemeChartBackground, getThemeTokens } from '../../../theme/tokens.ts';
import { TimeframeService } from '../../../shared/timeframes.ts';
import { validateChartDatasetHandoff } from '../import/importWizardLogic.ts';
import {
  deduplicatedDatasetLoad,
  serializedTimeframeImport,
} from '../live/datasetSyncCoordinator.ts';

export class VelaDatasetValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'VelaDatasetValidationError';
    this.code = code;
  }
}

export interface VelaPreparedDataset {
  readonly datasetKey: string;
  readonly importId: string;
  readonly accountId: string;
  readonly symbolId: string;
  readonly symbol: string;
  readonly canonicalTimeframe: string;
  readonly velaTimeframe: string;
  readonly bars: readonly OHLCV[];
  readonly barCount: number;
  readonly rangeStartMs: number | null;
  readonly rangeEndMs: number | null;
  readonly isCompleteHistory: boolean;
  readonly safetyCeilingReached: boolean;
  readonly isEmpty: boolean;
  readonly hasVolume: boolean;
  readonly warnings: readonly string[];
  readonly digits: number | undefined;
  readonly mintick: number | undefined;
  readonly pricescale: number | undefined;
}

export interface DatasetLoadQuery {
  symbol: string;
  timeframe: string;
  accountId?: string;
  accountFolder?: string;
}

/**
 * Clean chart-facing dataset loading contract decoupling Vela rendering from
 * storage mechanics (in-memory Stage 7 handoff today, SQLite IPC readback in
 * subsequent Phase 3 startup restoration).
 */
export interface AuthoritativeDatasetLoader {
  loadDataset(query: DatasetLoadQuery): Promise<VelaPreparedDataset | null>;
}

export interface VelaVisualOptions {
  readonly theme: VelaTheme;
  readonly upColor: string;
  readonly downColor: string;
  readonly priceStyle: PriceStyle;
  readonly currentPriceLine: boolean;
  readonly volume: boolean;
  readonly gridVertVisible?: boolean;
  readonly gridHorzVisible?: boolean;
  readonly resetViewOffsetRatio?: number;
  readonly chartConfig?: DeepPartial<ChartConfig>;
  readonly chartSettings?: ChartSettingsState;
}

const PREPARED_CACHE = new WeakMap<Mt5ChartDatasetHandoff, Map<string, VelaPreparedDataset>>();

export const VELA_PRICE_STYLE_MAP: Record<ChartStyle, PriceStyle> = {
  candles: 'candles',
  bars: 'bars',
  line: 'line',
  area: 'area',
  baseline: 'baseline',
  heikin_ashi: 'heikinashi',
};

/**
 * Maps FX Freeplay canonical timeframe IDs (`1m`, `5m`, ..., `1w`, `1M`) to the
 * exact string accepted by @luxalgo/vela 0.9.0's `timeframeToMs`.
 *
 * Specifically: Vela's parser treats `1M` case-insensitively as 1 minute, whereas
 * `'M'` resolves to a 1-month (`2592e6` ms) interval.
 */
export function toVelaTimeframe(canonicalTimeframe: string): string {
  const trimmed = canonicalTimeframe.trim();
  if (!trimmed) {
    throw new VelaDatasetValidationError(
      'INVALID_TIMEFRAME',
      'Timeframe must be a non-empty canonical string.'
    );
  }
  if (trimmed === '1M' || trimmed === 'M') {
    return 'M';
  }
  if (trimmed === '1d' || trimmed === 'D') {
    return 'D';
  }
  if (trimmed === '1w' || trimmed === 'W') {
    return 'W';
  }
  return trimmed;
}

export function extractSymbolPrecision(
  symbol: string,
  symbolMetadata: Record<string, unknown> | null | undefined
): { digits: number | undefined; mintick: number | undefined; pricescale: number | undefined } {
  const rawDigits = symbolMetadata?.digits;
  if (typeof rawDigits === 'number' && Number.isInteger(rawDigits) && rawDigits >= 0 && rawDigits <= 10) {
    return {
      digits: rawDigits,
      mintick: 10 ** -rawDigits,
      pricescale: 10 ** rawDigits,
    };
  }

  // Fallback only when broker metadata did not expose digits explicitly.
  const upper = symbol.toUpperCase();
  if (upper.includes('JPY')) {
    return { digits: 3, mintick: 0.001, pricescale: 1000 };
  }
  if (/^(EUR|GBP|AUD|NZD|USD|CAD|CHF){2}/.test(upper)) {
    return { digits: 5, mintick: 0.00001, pricescale: 100000 };
  }
  return { digits: undefined, mintick: undefined, pricescale: undefined };
}

function isValidOhlcTuple(
  time: unknown,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown
): boolean {
  if (
    typeof time !== 'number' ||
    !Number.isFinite(time) ||
    time <= 0 ||
    typeof open !== 'number' ||
    !Number.isFinite(open) ||
    typeof high !== 'number' ||
    !Number.isFinite(high) ||
    typeof low !== 'number' ||
    !Number.isFinite(low) ||
    typeof close !== 'number' ||
    !Number.isFinite(close)
  ) {
    return false;
  }
  const maxOC = open > close ? open : close;
  const minOC = open < close ? open : close;
  return high >= low && high >= maxOC && low <= minOC;
}

function pickVolume(c: Mt5NormalizedCandle): number | undefined {
  if (typeof c.real_volume === 'number' && Number.isFinite(c.real_volume) && c.real_volume > 0) {
    return c.real_volume;
  }
  if (typeof c.tick_volume === 'number' && Number.isFinite(c.tick_volume) && c.tick_volume >= 0) {
    return c.tick_volume;
  }
  return undefined;
}

function normalizeAndValidateBars(
  handoff: Mt5ChartDatasetHandoff,
  brokerTimezone: string = 'Europe/Athens'
): { bars: readonly OHLCV[]; hasVolume: boolean } {
  const prebuiltVela = Array.isArray(handoff.vela_candles) &&
    handoff.vela_candles.length > 0 &&
    (handoff.candles.length === 0 || handoff.vela_candles.length === handoff.candles.length)
    ? handoff.vela_candles
    : null;

  const sourceLen = prebuiltVela ? prebuiltVela.length : handoff.candles.length;
  if (sourceLen === 0) {
    if (handoff.is_empty || handoff.bar_count === 0) {
      return { bars: [], hasVolume: false };
    }
    throw new VelaDatasetValidationError(
      'EMPTY_CANDLE_ARRAY',
      'Dataset reported non-zero bar count but contained no candles.'
    );
  }

  const out: OHLCV[] = new Array(sourceLen);
  let hasVolume = false;
  let needsSortOrDedup = false;
  let prevTime = -Infinity;

  let lastMs = -Infinity;
  let lastOffset = 0;
  const getOffset = (ms: number): number => {
    if (!brokerTimezone || brokerTimezone === 'UTC' || brokerTimezone === 'Etc/UTC') return 0;
    if (
      Math.abs(ms - lastMs) < 3600000 &&
      Math.floor(ms / 3600000) === Math.floor(lastMs / 3600000)
    ) {
      return lastOffset;
    }
    lastMs = ms;
    lastOffset = getZoneOffsetMs(ms, brokerTimezone);
    return lastOffset;
  };

  if (prebuiltVela) {
    for (let i = 0; i < sourceLen; i++) {
      const c: Mt5VelaCandle = prebuiltVela[i];
      if (!c || !isValidOhlcTuple(c.time, c.open, c.high, c.low, c.close)) {
        throw new VelaDatasetValidationError(
          'INVALID_CANDLE_DATA',
          `Candle at index ${i} failed OHLCV timestamp or price invariant validation.`
        );
      }
      const rawTime = c.time;
      const offsetMs = getOffset(rawTime);
      const utcTime = rawTime - offsetMs;
      if (utcTime <= prevTime) {
        needsSortOrDedup = true;
      }
      prevTime = utcTime;

      const vol =
        typeof c.volume === 'number' && Number.isFinite(c.volume) && c.volume >= 0
          ? c.volume
          : undefined;
      if (vol !== undefined && vol > 0) {
        hasVolume = true;
      }
      out[i] = vol !== undefined
        ? { time: utcTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: vol }
        : { time: utcTime, open: c.open, high: c.high, low: c.low, close: c.close };
    }
  } else {
    for (let i = 0; i < sourceLen; i++) {
      const c: Mt5NormalizedCandle = handoff.candles[i];
      if (!c || !isValidOhlcTuple(c.open_time_ms, c.open, c.high, c.low, c.close)) {
        throw new VelaDatasetValidationError(
          'INVALID_CANDLE_DATA',
          `Candle at index ${i} failed OHLCV timestamp or price invariant validation.`
        );
      }
      const rawTime = c.open_time_ms;
      const offsetMs = getOffset(rawTime);
      const utcTime = rawTime - offsetMs;
      if (utcTime <= prevTime) {
        needsSortOrDedup = true;
      }
      prevTime = utcTime;

      const vol = pickVolume(c);
      if (vol !== undefined && vol > 0) {
        hasVolume = true;
      }
      out[i] = vol !== undefined
        ? {
            time: utcTime,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: vol,
          }
        : {
            time: utcTime,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          };
    }
  }

  if (!needsSortOrDedup) {
    return { bars: cleanCandlesEnabled ? cleanCandleSeries(out) : out, hasVolume };
  }

  out.sort((a, b) => a.time - b.time);
  const deduped: OHLCV[] = [];
  let dedupHasVol = false;
  for (let i = 0; i < out.length; i++) {
    const bar = out[i];
    const last = deduped[deduped.length - 1];
    if (last && last.time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
    if (typeof bar.volume === 'number' && bar.volume > 0) {
      dedupHasVol = true;
    }
  }
  return { bars: cleanCandlesEnabled ? cleanCandleSeries(deduped) : deduped, hasVolume: dedupHasVol };
}

/**
 * Normalizes an array of raw MT5 candles into True-UTC Vela OHLCV bars.
 */
let cleanCandlesEnabled = false;

export function setCleanCandlesEnabled(enabled: boolean): void {
  cleanCandlesEnabled = Boolean(enabled);
}

export function isCleanCandlesEnabled(): boolean {
  return cleanCandlesEnabled;
}

/**
 * Presentation-only candle gap cleaner: aligns each bar's open to the previous
 * bar's close (adjusting high/low if needed to preserve valid OHLC invariants)
 * without mutating stored database records.
 */
export function cleanCandleSeries(bars: readonly OHLCV[]): OHLCV[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const out: OHLCV[] = new Array(bars.length);
  out[0] = bars[0];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    const b = bars[i];
    if (b.open === prevClose) {
      out[i] = b;
    } else {
      out[i] = {
        ...b,
        open: prevClose,
        high: Math.max(b.high, prevClose),
        low: Math.min(b.low, prevClose),
      };
    }
  }
  return out;
}

/**
 * Aligns a live forming/closed bar with the previous bar's close when Clean Candles is enabled.
 */
export function alignLiveBarWithPreviousClose(bar: OHLCV, existingBars?: readonly OHLCV[] | null): OHLCV {
  if (!cleanCandlesEnabled || !Array.isArray(existingBars) || existingBars.length === 0) {
    return bar;
  }
  const last = existingBars[existingBars.length - 1];
  let prevClose: number | undefined;
  if (last && last.time < bar.time) {
    prevClose = last.close;
  } else if (existingBars.length >= 2 && last && last.time === bar.time) {
    prevClose = existingBars[existingBars.length - 2].close;
  }
  if (typeof prevClose !== 'number' || !Number.isFinite(prevClose) || bar.open === prevClose) {
    return bar;
  }
  return {
    ...bar,
    open: prevClose,
    high: Math.max(bar.high, prevClose),
    low: Math.min(bar.low, prevClose),
  };
}

export function normalizeCandlesToUtcBars(
  candles: readonly Mt5NormalizedCandle[],
  brokerTimezone: string = 'Europe/Athens'
): OHLCV[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const out: OHLCV[] = new Array(candles.length);
  let lastMs = -Infinity;
  let lastOffset = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const rawTime = c.open_time_ms;
    let offset = lastOffset;
    if (
      !brokerTimezone || brokerTimezone === 'UTC' || brokerTimezone === 'Etc/UTC'
    ) {
      offset = 0;
    } else if (
      Math.abs(rawTime - lastMs) >= 3600000 ||
      Math.floor(rawTime / 3600000) !== Math.floor(lastMs / 3600000)
    ) {
      lastMs = rawTime;
      lastOffset = getZoneOffsetMs(rawTime, brokerTimezone);
      offset = lastOffset;
    }
    const utcTime = rawTime - offset;
    const vol = pickVolume(c);
    out[i] = vol !== undefined
      ? { time: utcTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: vol }
      : { time: utcTime, open: c.open, high: c.high, low: c.low, close: c.close };
  }
  return cleanCandlesEnabled ? cleanCandleSeries(out) : out;
}

/**
 * Validates a Stage 7 verified handoff and prepares the exact normalized dataset
 * structure consumed by Vela with True UTC timestamps. Results are cached weakly
 * by handoff reference and broker timezone.
 */
export function validateAndPrepareVelaDataset(
  handoff: Mt5ChartDatasetHandoff,
  brokerTimezone: string = 'Europe/Athens'
): VelaPreparedDataset {
  if (!handoff || typeof handoff !== 'object') {
    throw new VelaDatasetValidationError('INVALID_HANDOFF', 'Chart dataset handoff is missing.');
  }

  const effectiveBrokerTz = brokerTimezone || 'Europe/Athens';
  const cacheKey = `${effectiveBrokerTz}::${cleanCandlesEnabled ? 'clean' : 'raw'}`;
  let tzMap = PREPARED_CACHE.get(handoff);
  if (!tzMap) {
    tzMap = new Map<string, VelaPreparedDataset>();
    PREPARED_CACHE.set(handoff, tzMap);
  }
  const cached = tzMap.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (handoff.status !== 'ready') {
    throw new VelaDatasetValidationError(
      'DATASET_NOT_READY',
      `Dataset status must be 'ready', received '${String(handoff.status)}'.`
    );
  }
  if (typeof handoff.symbol !== 'string' || !handoff.symbol.trim()) {
    throw new VelaDatasetValidationError('INVALID_SYMBOL', 'Dataset symbol is missing or empty.');
  }
  if (typeof handoff.timeframe !== 'string' || !handoff.timeframe.trim()) {
    throw new VelaDatasetValidationError('INVALID_TIMEFRAME', 'Dataset timeframe is missing.');
  }
  if (!Array.isArray(handoff.candles)) {
    throw new VelaDatasetValidationError('INVALID_CANDLE_DATA', 'Dataset candles must be an array.');
  }

  const { bars, hasVolume } = normalizeAndValidateBars(handoff, effectiveBrokerTz);
  const precision = extractSymbolPrecision(handoff.symbol, handoff.symbol_metadata);
  const rangeStartOffset = handoff.range_start_ms ? getZoneOffsetMs(handoff.range_start_ms, effectiveBrokerTz) : 0;
  const rangeEndOffset = handoff.range_end_ms ? getZoneOffsetMs(handoff.range_end_ms, effectiveBrokerTz) : 0;
  const rangeStartMs = bars.length > 0
    ? bars[0].time
    : (handoff.range_start_ms ? handoff.range_start_ms - rangeStartOffset : null);
  const rangeEndMs = bars.length > 0
    ? bars[bars.length - 1].time
    : (handoff.range_end_ms ? handoff.range_end_ms - rangeEndOffset : null);

  const prepared: VelaPreparedDataset = {
    datasetKey: `${handoff.symbol}::${handoff.timeframe}`,
    importId: handoff.import_id,
    accountId: handoff.account_id,
    symbolId: handoff.symbol_id,
    symbol: handoff.symbol,
    canonicalTimeframe: handoff.timeframe,
    velaTimeframe: toVelaTimeframe(handoff.timeframe),
    bars,
    barCount: bars.length,
    rangeStartMs,
    rangeEndMs,
    isCompleteHistory: Boolean(handoff.is_complete_history),
    safetyCeilingReached: Boolean(handoff.safety_ceiling_reached),
    isEmpty: bars.length === 0,
    hasVolume,
    warnings: Array.isArray(handoff.warnings) ? handoff.warnings : [],
    digits: precision.digits,
    mintick: precision.mintick,
    pricescale: precision.pricescale,
  };

  tzMap.set(cacheKey, prepared);
  return prepared;
}

export const TV_CHART_FONT_FAMILY =
  "'Trebuchet MS', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Ubuntu, sans-serif";

export const TV_MONO_FONT_FAMILY =
  "Menlo, Monaco, 'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', 'Courier New', monospace";

/**
 * Maps FX Freeplay unified `ChartSettingsState` to a partial `@luxalgo/vela` `ChartConfig`
 * for dynamic in-place updates via `chart.applyConfig(...)` without indicator re-run.
 */
export function chartSettingsToVelaConfig(
  settings: ChartSettingsState,
  chartStyle?: ChartStyle,
  symbolConfig: DeepPartial<ChartConfig> | null = loadVelaSymbolConfig()
): DeepPartial<ChartConfig> {
  const vertVisible = settings.vertGridStyle !== 'none';
  const horzVisible = settings.horizGridStyle !== 'none';
  const vertColor = vertVisible
    ? (settings.vertGridColor && settings.vertGridColor !== 'rgba(0, 0, 0, 0)'
        ? settings.vertGridColor
        : '#242832')
    : 'transparent';
  const horzColor = horzVisible
    ? (settings.horizGridColor && settings.horizGridColor !== 'rgba(0, 0, 0, 0)'
        ? settings.horizGridColor
        : '#242832')
    : 'transparent';

  const background =
    settings.backgroundType === 'Custom Image'
      ? settings.background || '#131722'
      : settings.syncChartBackgroundWithTheme
      ? getThemeChartBackground(settings.uiThemeMode, settings.customPalette)
      : settings.backgroundType === 'None'
      ? '#131722'
      : settings.background || '#131722';

  const effectiveStyle = chartStyle ?? chartTypeToChartStyle(settings.chartType);
  const velaStyle = VELA_PRICE_STYLE_MAP[effectiveStyle] ?? 'candles';

  const themeTokens = getThemeTokens(settings.uiThemeMode, settings.customPalette);
  const defaultBorderColor = themeTokens.borderDefault;

  const isDefaultScaleBorder =
    !settings.scaleBorderColor ||
    settings.scaleBorderColor === '#262b3d' ||
    settings.scaleBorderColor === '#cbd5e1' ||
    settings.scaleBorderColor === '#363c4e' ||
    settings.scaleBorderColor === '#e0e3eb';
  const resolvedScaleBorderColor = isDefaultScaleBorder
    ? defaultBorderColor
    : settings.scaleBorderColor;

  const isDefaultPaneSeparator =
    !settings.paneSeparatorColor ||
    settings.paneSeparatorColor === '#262b3d' ||
    settings.paneSeparatorColor === '#cbd5e1' ||
    settings.paneSeparatorColor === '#363c4e' ||
    settings.paneSeparatorColor === '#e0e3eb';
  const resolvedPaneSeparatorColor = isDefaultPaneSeparator
    ? defaultBorderColor
    : settings.paneSeparatorColor;

  return {
    ...(symbolConfig ?? {}),
    series: {
      style: velaStyle,
      ...(effectiveStyle === 'baseline' ? { baseline: null } : {}),
      ...(symbolConfig?.series ?? {}),
    },
    animations: {
      zoom: settings.animateZoom ?? true,
      pan: settings.panMomentum ?? true,
      autoscale: settings.animatePriceScale ?? true,
      intro: settings.revealOnLoad ?? false,
    },
    grid: {
      vertLines: {
        visible: vertVisible,
        color: vertColor,
      },
      horzLines: {
        visible: horzVisible,
        color: horzColor,
      },
    },
    crosshair: {
      color: settings.crosshairColor || '#848e9c',
      width: settings.crosshairSize || 1,
      style: settings.crosshairStyle || 'dashed',
      opacity: 1,
      labelBackground: settings.crosshairLabelBgColor || '#363c4e',
    },
    priceScale: {
      mode: settings.scaleMode === 'percent' ? 'percent' : 'price',
      log: settings.scaleMode === 'log',
      invert: Boolean(settings.invertScale),
      borderColor: resolvedScaleBorderColor,
      labelsVisible: settings.showAxisLabels ?? settings.showPriceScalePriceLabels,
      currentPriceLine: settings.showLastPriceLine ?? settings.showPriceScaleLastPriceLabel,
      priceLabel: settings.showPriceScalePriceLabels,
      countdown: settings.showPriceScaleCountdown,
      animateLastPrice: settings.animatePriceChanges ?? false,
    },
    timeScale: {
      timezone: resolveEffectiveTimezone(settings),
    },
    panes: {
      separatorColor: resolvedPaneSeparatorColor,
    },
    margins: {
      top: settings.marginTop ?? 10,
      bottom: settings.marginBottom ?? 8,
    } as unknown as NonNullable<ChartConfig['margins']>,
    layout: {
      background,
      textColor: settings.canvasTextColor || '#b2b5be',
      fontFamily: TV_CHART_FONT_FAMILY,
      fontSize: settings.canvasFontSize ?? 11,
    },
  };
}

export function extractVelaVisualOptions(
  chartSettings: ChartSettingsState,
  chartStyle: ChartStyle,
  _hasVolume: boolean
): VelaVisualOptions {
  const vertVisible = chartSettings.vertGridStyle !== 'none';
  const horzVisible = chartSettings.horizGridStyle !== 'none';
  const vertColor = vertVisible
    ? (chartSettings.vertGridColor && chartSettings.vertGridColor !== 'rgba(0, 0, 0, 0)'
        ? chartSettings.vertGridColor
        : '#242832')
    : 'rgba(0, 0, 0, 0)';
  const isTransparentGrid = !vertVisible && !horzVisible;

  const background =
    chartSettings.backgroundType === 'Custom Image'
      ? chartSettings.background || '#131722'
      : chartSettings.syncChartBackgroundWithTheme
      ? getThemeChartBackground(chartSettings.uiThemeMode, chartSettings.customPalette)
      : chartSettings.backgroundType === 'None'
      ? '#131722'
      : chartSettings.background || '#131722';

  // Volume is managed through the Indicators panel and persisted per chart rather than Chart Settings.
  const showVolume = false;

  const symbolConfig = loadVelaSymbolConfig();
  const upColor = symbolConfig?.candles?.upColor ?? '#089981';
  const downColor = symbolConfig?.candles?.downColor ?? '#F23645';
  const chartConfig = chartSettingsToVelaConfig(chartSettings, chartStyle, symbolConfig);
  const themeTokens = getThemeTokens(chartSettings.uiThemeMode, chartSettings.customPalette);
  const defaultBorderColor = themeTokens.borderDefault;

  return {
    theme: {
      background,
      textColor: chartSettings.canvasTextColor || '#b2b5be',
      gridColor: isTransparentGrid ? 'rgba(0,0,0,0)' : vertColor,
      borderColor: defaultBorderColor,
      upColor,
      downColor,
      fontFamily: TV_CHART_FONT_FAMILY,
    },
    upColor,
    downColor,
    priceStyle: VELA_PRICE_STYLE_MAP[chartStyle] ?? 'candles',
    currentPriceLine: chartSettings.showPriceScaleLastPriceLabel,
    volume: showVolume,
    gridVertVisible: chartSettings.vertGridStyle !== 'none',
    gridHorzVisible: chartSettings.horizGridStyle !== 'none',
    resetViewOffsetRatio: chartSettings.resetViewOffsetRatio ?? 0.5,
    chartConfig,
    chartSettings,
  };
}

export interface MutableVelaMarketDataFeed extends MarketDataFeed {
  setDataset(next: VelaPreparedDataset): void;
}

/**
 * Vela `MarketDataFeed` adapter serving pre-verified candles without copying the
 * array across reloads or performing unauthorized direct SQLite/network access.
 */
export function createVelaMarketDataFeed(
  dataset: VelaPreparedDataset
): MutableVelaMarketDataFeed {
  let currentDataset = dataset;
  const symInfo: SymbolInfo = {
    ticker: dataset.symbol,
    name: dataset.symbol,
    description: `${dataset.symbol} (${dataset.canonicalTimeframe})`,
    type: 'forex',
    ...(typeof dataset.mintick === 'number' ? { mintick: dataset.mintick } : {}),
    ...(typeof dataset.pricescale === 'number' ? { pricescale: dataset.pricescale } : {}),
  };

  return {
    setDataset(next: VelaPreparedDataset): void {
      currentDataset = next;
    },
    async load(request?: { data?: OHLCV[] }): Promise<OHLCV[]> {
      // Honor explicit `setMarket({ data })` payloads first, else serve current prepared bars.
      if (Array.isArray(request?.data)) {
        return request.data;
      }
      return currentDataset.bars as OHLCV[];
    },
    subscribe(): () => void {
      // Live market streaming is intentionally excluded from Phase 3A.
      return () => {};
    },
    symbolInfo(): SymbolInfo {
      return symInfo;
    },
    destroy(): void {
      // Stateless adapter over weak-cached prepared dataset.
    },
  };
}

export interface VelaRangeFetchOptions {
  symbol: string;
  timeframe: string;
  fromMs: number;
  toMs: number;
  brokerTimezone?: string;
  getInMemoryHandoff?: (symbol: string, timeframe: string) => Mt5ChartDatasetHandoff | null;
}

/**
 * Clears inline `config.market.data` on a Vela chart/cell/orchestrator so Vela's
 * `DrawingSeriesService` (Magnifier) and history heal keep using the DataProvider feed.
 */
export function clearInlineMarketData(target: unknown): void {
  const root = target as {
    config?: { market?: { data?: OHLCV[] } };
    orchestrator?: { config?: { market?: { data?: OHLCV[] } } };
    inner?: {
      config?: { market?: { data?: OHLCV[] } };
      orchestrator?: { config?: { market?: { data?: OHLCV[] } } };
    };
  } | null | undefined;
  const markets = [
    root?.config?.market,
    root?.orchestrator?.config?.market,
    root?.inner?.config?.market,
    root?.inner?.orchestrator?.config?.market,
  ];
  for (const market of markets) {
    if (market && 'data' in market) {
      delete market.data;
    }
  }
}

/**
 * Resolves historical OHLCV bars for a UTC `[fromMs, toMs]` range on a given symbol/timeframe
 * (used by Vela's Magnifier / `DrawingSeriesService` via `DataProvider.getBars`).
 */
export async function fetchVelaRangeBars(opts: VelaRangeFetchOptions): Promise<OHLCV[]> {
  const canonicalTf = TimeframeService.resolve(opts.timeframe).canonical_id || opts.timeframe;
  const brokerTz = opts.brokerTimezone || resolveEffectiveBrokerTimezone();
  const fromMs = Math.min(opts.fromMs, opts.toMs);
  const toMs = Math.max(opts.fromMs, opts.toMs);

  const inMemRange = opts.getInMemoryHandoff?.(opts.symbol, canonicalTf);
  if (inMemRange && validateChartDatasetHandoff(inMemRange) && inMemRange.candles.length > 0) {
    const prep = validateAndPrepareVelaDataset(inMemRange, brokerTz);
    const sliced = prep.bars.filter((b) => b.time >= fromMs && b.time <= toMs);
    if (sliced.length > 0) {
      return sliced as OHLCV[];
    }
  }

  const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
  if (!api) return [];

  const isUtc = !brokerTz || brokerTz === 'UTC' || brokerTz === 'Etc/UTC';
  const fromOffset = isUtc ? 0 : getZoneOffsetMs(fromMs, brokerTz);
  const toOffset = isUtc ? 0 : getZoneOffsetMs(toMs, brokerTz);
  const afterMs = Math.floor(fromMs + fromOffset) - 1;
  const beforeMs = Math.ceil(toMs + toOffset) + 1;

  if (api.queryCandleRange) {
    try {
      const res = await api.queryCandleRange({
        symbol: opts.symbol,
        timeframe: canonicalTf,
        afterMs,
        beforeMs,
        limit: (opts as { limit?: number }).limit ?? 5000,
      });
      if (res?.ok && Array.isArray(res.candles) && res.candles.length > 0) {
        return normalizeCandlesToUtcBars(res.candles, brokerTz);
      }
    } catch {
      // Fall through to dataset load / MT5 import
    }
  }

  if (api.loadTimeframeDataset) {
    try {
      const loadRes = await deduplicatedDatasetLoad(opts.symbol, canonicalTf, () =>
        api.loadTimeframeDataset({
          symbol: opts.symbol,
          timeframe: canonicalTf,
        })
      );
      if (loadRes?.ok && loadRes?.status === 'ready' && loadRes?.handoff?.candles?.length) {
        const prep = validateAndPrepareVelaDataset(loadRes.handoff, brokerTz);
        return prep.bars.filter((b) => b.time >= fromMs && b.time <= toMs) as OHLCV[];
      }
      if (loadRes?.status === 'needs_import' && typeof api.switchTimeframeImport === 'function') {
        const importRes = await serializedTimeframeImport(opts.symbol, canonicalTf, () =>
          api.switchTimeframeImport({
            symbol: opts.symbol,
            timeframe: canonicalTf,
          })
        );
        if (importRes?.ok && importRes?.handoff?.candles?.length) {
          if (api.queryCandleRange) {
            const reQuery = await api.queryCandleRange({
              symbol: opts.symbol,
              timeframe: canonicalTf,
              afterMs,
              beforeMs,
              limit: (opts as { limit?: number }).limit ?? 5000,
            });
            if (reQuery?.ok && Array.isArray(reQuery.candles) && reQuery.candles.length > 0) {
              return normalizeCandlesToUtcBars(reQuery.candles, brokerTz);
            }
          }
          const prep = validateAndPrepareVelaDataset(importRes.handoff, brokerTz);
          return prep.bars.filter((b) => b.time >= fromMs && b.time <= toMs) as OHLCV[];
        }
      }
    } catch {
      // Return empty array cleanly on failure
    }
  }

  return [];
}

export interface MutableVelaDataProvider {
  provider: DataProvider;
  setDataset(next: VelaPreparedDataset): void;
}

/**
 * Vela `DataProvider` adapter wrapping the current authoritative SQLite-verified
 * dataset for `VelaWorkspace`, preserving zero-copy bar arrays and broker precision.
 */
export function createVelaDataProvider(
  initialDataset: VelaPreparedDataset
): MutableVelaDataProvider {
  let currentDataset = initialDataset;

  const buildSymbolInfo = (ds: VelaPreparedDataset): SymbolInfo => ({
    ticker: ds.symbol,
    name: ds.symbol,
    description: `${ds.symbol} (${ds.canonicalTimeframe})`,
    type: 'forex',
    ...(typeof ds.mintick === 'number' ? { mintick: ds.mintick } : {}),
    ...(typeof ds.pricescale === 'number' ? { pricescale: ds.pricescale } : {}),
  });

  const provider: DataProvider = {
    info() {
      return {
        name: 'fxfreeplay',
        displayName: 'FX Freeplay SQLite',
        capabilities: {
          enumerate: true,
          stream: false,
          symbolInfo: true,
        },
        supportedTimeframes: ['1', '3', '5', '15', '30', '60', '240', '1D', '1W', '1M'],
      };
    },
    async listSymbols() {
      return [
        {
          ticker: currentDataset.symbol,
          description: `${currentDataset.symbol} (${currentDataset.canonicalTimeframe})`,
          type: 'forex',
        },
      ];
    },
    async getSymbolInfo() {
      return buildSymbolInfo(currentDataset);
    },
    async getBars(
      ticker?: string,
      timeframe?: string,
      range?: { limit?: number; from?: number; to?: number }
    ): Promise<OHLCV[]> {
      if (typeof range?.from === 'number' && typeof range?.to === 'number') {
        return fetchVelaRangeBars({
          symbol: ticker || currentDataset.symbol,
          timeframe: timeframe || currentDataset.canonicalTimeframe,
          fromMs: range.from,
          toMs: range.to,
        });
      }
      return currentDataset.bars as OHLCV[];
    },
    subscribe(): () => void {
      return () => {};
    },
  };

  return {
    provider,
    setDataset(next: VelaPreparedDataset): void {
      currentDataset = next;
    },
  };
}

/**
 * Creates an `AuthoritativeDatasetLoader` resolving in-memory handoffs first and
 * seamlessly delegating to an optional IPC database reader (used when later phases
 * restore existing SQLite datasets at startup).
 */
export function createCompositeDatasetLoader(deps: {
  getInMemoryHandoff: (symbol: string, timeframe: string) => Mt5ChartDatasetHandoff | null;
  loadFromDatabase?: (
    query: DatasetLoadQuery
  ) => Promise<Mt5ChartDatasetHandoff | null>;
  getBrokerTimezone?: () => string;
}): AuthoritativeDatasetLoader {
  return {
    async loadDataset(query: DatasetLoadQuery): Promise<VelaPreparedDataset | null> {
      const symbol = query.symbol.trim();
      const timeframe = query.timeframe.trim();
      if (!symbol || !timeframe) return null;

      const brokerTz = deps.getBrokerTimezone ? deps.getBrokerTimezone() : 'Europe/Athens';

      const inMemory = deps.getInMemoryHandoff(symbol, timeframe);
      if (inMemory) {
        return validateAndPrepareVelaDataset(inMemory, brokerTz);
      }

      if (deps.loadFromDatabase) {
        const persisted = await deps.loadFromDatabase({
          ...query,
          symbol,
          timeframe,
        });
        if (persisted) {
          return validateAndPrepareVelaDataset(persisted, brokerTz);
        }
      }

      return null;
    },
  };
}
