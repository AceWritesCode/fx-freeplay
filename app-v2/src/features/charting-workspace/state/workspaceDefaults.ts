import { TimeframeService } from '../../../shared/timeframes.ts';
import { resolveLayoutDefinition } from '../layout/tradingViewLayouts.ts';
import type {
  CaptureSettingsState,
  ChartSettingsState,
  ChartSlotState,
  ChartStyle,
  CustomPalette,
  DrawingToolItem,
  LayoutType,
  SyncOptions,
  TimeframePreset,
} from '../types/workspace.ts';

export const HEADER_TIMEFRAMES = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  'D',
  'W',
  'M',
] as const;

export const PRESET_TIMEFRAMES: TimeframePreset[] = TimeframeService.getStandardSelectorTimeframes()
  .filter((spec) => spec.mt5_native && spec.chart_engine_supported)
  .map((spec) => {
    const group: TimeframePreset['group'] = spec.id.endsWith('m')
      ? 'minutes'
      : spec.id.endsWith('h')
      ? 'hours'
      : 'days';
    return {
      label: spec.label,
      value: spec.id,
      group,
    };
  });

export const CHART_STYLES: Array<{ label: string; value: ChartStyle }> = [
  { label: 'Line', value: 'line' },
  { label: 'Candles', value: 'candles' },
  { label: 'Bars', value: 'bars' },
  { label: 'Area', value: 'area' },
  { label: 'Baseline', value: 'baseline' },
  { label: 'Heikin Ashi', value: 'heikin_ashi' },
];

export function chartTypeToChartStyle(chartType: ChartSettingsState['chartType']): ChartStyle {
  if (chartType === 'bars') return 'bars';
  if (chartType === 'line') return 'line';
  if (chartType === 'area') return 'area';
  if (chartType === 'baseline') return 'baseline';
  if (chartType === 'heikin_ashi') return 'heikin_ashi';
  return 'candles';
}

export function chartStyleToChartType(chartStyle: ChartStyle): ChartSettingsState['chartType'] {
  if (chartStyle === 'bars') return 'bars';
  if (chartStyle === 'line') return 'line';
  if (chartStyle === 'area') return 'area';
  if (chartStyle === 'baseline') return 'baseline';
  if (chartStyle === 'heikin_ashi') return 'heikin_ashi';
  return 'candlestick';
}

export const LAYOUT_DEFINITIONS: Array<{ type: LayoutType; label: string; slots: number }> = [
  { type: '1', label: 'Single Chart', slots: 1 },
  { type: '2v', label: '2 Columns', slots: 2 },
  { type: '2h', label: '2 Rows', slots: 2 },
  { type: '3v', label: '3 Columns', slots: 3 },
  { type: '3h', label: '3 Rows', slots: 3 },
  { type: '3g1', label: '1 Left, 2 Right', slots: 3 },
  { type: '3g2', label: '1 Top, 2 Bottom', slots: 3 },
  { type: '4g', label: '2x2 Grid', slots: 4 },
  { type: '4v', label: '4 Columns', slots: 4 },
  { type: '4h', label: '4 Rows', slots: 4 },
];

export function getSlotCountForLayout(layout: LayoutType): number {
  return resolveLayoutDefinition(layout).chartCount;
}

export const DEFAULT_LAYOUT_SIZES: Record<string, number[]> = {
  '2v': [50, 50],
  '2h': [50, 50],
  '3v': [33.33, 33.33, 33.34],
  '3h': [33.33, 33.33, 33.34],
  '3g1_main': [50, 50],
  '3g1_right': [50, 50],
  '3g2_main': [50, 50],
  '3g2_bottom': [50, 50],
  '4g_cols': [50, 50],
  '4g_rows': [50, 50],
  '4v': [25, 25, 25, 25],
  '4h': [25, 25, 25, 25],
};

export const DEFAULT_SYNC_OPTIONS: SyncOptions = {
  symbol: false,
  interval: false,
  crosshair: true,
  time: false,
  dateRange: false,
  drawings: false,
  style: false,
};

export const DEFAULT_SLOTS: ChartSlotState[] = Array.from({ length: 16 }, (_, i) => ({
  id: i,
  symbol: null,
  timeframe: '15m',
  chartStyle: 'candles',
}));

export const VELA_DRAWING_TOOLS: DrawingToolItem[] = [
  // 1. Line Tools & Channels
  { id: 'trendline', name: 'Trend Line', group: 'lines', hotkey: 'Alt + T' },
  { id: 'ray', name: 'Ray', group: 'lines' },
  { id: 'infoline', name: 'Info Line', group: 'lines' },
  { id: 'extendedline', name: 'Extended Line', group: 'lines' },
  { id: 'trendangle', name: 'Trend Angle', group: 'lines' },
  { id: 'hline', name: 'Horizontal Line', group: 'lines', hotkey: 'Alt + H' },
  { id: 'hray', name: 'Horizontal Ray', group: 'lines', hotkey: 'Alt + J' },
  { id: 'vline', name: 'Vertical Line', group: 'lines', hotkey: 'Alt + V' },
  { id: 'crossline', name: 'Cross Line', group: 'lines' },
  { id: 'parallelchannel', name: 'Parallel Channel', group: 'lines' },
  { id: 'disjointchannel', name: 'Disjoint Channel', group: 'lines' },
  { id: 'flattopbottom', name: 'Flat Top/Bottom', group: 'lines' },
  { id: 'regressionchannel', name: 'Regression Trend', group: 'lines' },

  // 2. Gann & Fibonacci
  { id: 'fibretracement', name: 'Fib Retracement', group: 'fibonacci', hotkey: 'Alt + F' },
  { id: 'fibextensiontrend', name: 'Trend-Based Fib Extension', group: 'fibonacci' },
  { id: 'fibextension', name: 'Fib Extension', group: 'fibonacci' },
  { id: 'fibchannel', name: 'Fib Channel', group: 'fibonacci' },
  { id: 'fibtimezones', name: 'Fib Time Zone', group: 'fibonacci' },
  { id: 'fibfan', name: 'Fib Speed Resistance Fan', group: 'fibonacci' },
  { id: 'fibcircles', name: 'Fib Circles', group: 'fibonacci' },
  { id: 'fibspeedfan', name: 'Fib Speed Fan', group: 'fibonacci' },
  { id: 'fibarcs', name: 'Fib Speed Resistance Arcs', group: 'fibonacci' },
  { id: 'fibspiral', name: 'Fib Spiral', group: 'fibonacci' },
  { id: 'fibwedge', name: 'Fib Wedge', group: 'fibonacci' },
  { id: 'pitchfork', name: 'Pitchfork', group: 'fibonacci' },
  { id: 'schiffpitchfork', name: 'Schiff Pitchfork', group: 'fibonacci' },
  { id: 'modifiedschiffpitchfork', name: 'Modified Schiff Pitchfork', group: 'fibonacci' },
  { id: 'insidepitchfork', name: 'Inside Pitchfork', group: 'fibonacci' },
  { id: 'gannbox', name: 'Gann Box', group: 'fibonacci' },
  { id: 'gannfan', name: 'Gann Fan', group: 'fibonacci' },
  { id: 'gannsquare', name: 'Gann Square Fixed', group: 'fibonacci' },

  // 3. Shapes & Brushes
  { id: 'box', name: 'Rectangle', group: 'shapes', hotkey: 'Alt + B' },
  { id: 'rotatedrect', name: 'Rotated Rectangle', group: 'shapes' },
  { id: 'circle', name: 'Circle', group: 'shapes' },
  { id: 'ellipse', name: 'Ellipse', group: 'shapes' },
  { id: 'triangle', name: 'Triangle', group: 'shapes' },
  { id: 'polyline', name: 'Polyline', group: 'shapes' },
  { id: 'freehand', name: 'Brush', group: 'shapes' },
  { id: 'highlighter', name: 'Highlighter', group: 'shapes' },
  { id: 'path', name: 'Path', group: 'shapes' },
  { id: 'curve', name: 'Curve', group: 'shapes' },
  { id: 'arc', name: 'Arc', group: 'shapes' },
  { id: 'arrow', name: 'Arrow', group: 'shapes' },
  { id: 'arrowmarkup', name: 'Arrow Mark Up', group: 'shapes' },
  { id: 'arrowmarkdown', name: 'Arrow Mark Down', group: 'shapes' },

  // 4. Text & Annotations
  { id: 'text', name: 'Text', group: 'annotations', hotkey: 'Alt + N' },
  { id: 'callout', name: 'Callout', group: 'annotations' },
  { id: 'note', name: 'Note', group: 'annotations' },
  { id: 'pricenote', name: 'Price Note', group: 'annotations' },
  { id: 'comment', name: 'Comment', group: 'annotations' },
  { id: 'pricelabel', name: 'Price Label', group: 'annotations' },
  { id: 'signpost', name: 'Signpost', group: 'annotations' },

  // 5. Patterns
  { id: 'xabcd', name: 'XABCD Pattern', group: 'patterns' },
  { id: 'abcd', name: 'ABCD Pattern', group: 'patterns' },
  { id: 'headshoulders', name: 'Head and Shoulders', group: 'patterns' },
  { id: 'elliottimpulse', name: 'Elliott Impulse Wave (12345)', group: 'patterns' },
  { id: 'elliottcorrection', name: 'Elliott Correction Wave (ABC)', group: 'patterns' },
  { id: 'cypher', name: 'Cypher Pattern', group: 'patterns' },
  { id: 'gartley', name: 'Gartley Pattern', group: 'patterns' },
  { id: 'bat', name: 'Bat Pattern', group: 'patterns' },
  { id: 'butterfly', name: 'Butterfly Pattern', group: 'patterns' },
  { id: 'crab', name: 'Crab Pattern', group: 'patterns' },
  { id: 'shark', name: 'Shark Pattern', group: 'patterns' },

  // 6. Forecasting & Smart Money
  { id: 'position', name: 'Long Position', group: 'forecast' },
  { id: 'position_short', name: 'Short Position', group: 'forecast' },
  { id: 'datepricerange', name: 'Date and Price Range', group: 'forecast' },
  { id: 'fairvaluegap', name: 'Fair Value Gap', group: 'forecast' },
  { id: 'orderblock', name: 'Order Block', group: 'forecast' },
  { id: 'liquidity', name: 'Liquidity Sweep', group: 'forecast' },
  { id: 'anchoredvwap', name: 'Anchored VWAP', group: 'forecast' },
  { id: 'fixedrangevp', name: 'Fixed Range Volume Profile', group: 'forecast' },
  { id: 'magnifier', name: 'Magnifier', group: 'forecast' },
];

export const VELA_TOOL_SECTIONS: Record<DrawingToolItem['group'], string[]> = {
  lines: VELA_DRAWING_TOOLS.filter((t) => t.group === 'lines').map((t) => t.id),
  fibonacci: VELA_DRAWING_TOOLS.filter((t) => t.group === 'fibonacci').map((t) => t.id),
  shapes: VELA_DRAWING_TOOLS.filter((t) => t.group === 'shapes').map((t) => t.id),
  annotations: VELA_DRAWING_TOOLS.filter((t) => t.group === 'annotations').map((t) => t.id),
  patterns: VELA_DRAWING_TOOLS.filter((t) => t.group === 'patterns').map((t) => t.id),
  forecast: VELA_DRAWING_TOOLS.filter((t) => t.group === 'forecast').map((t) => t.id),
};

export { TIMEZONE_OPTIONS } from './timezones.ts';

export const DEFAULT_CAPTURE_SETTINGS: CaptureSettingsState = {
  rememberSettings: {
    screenshot: false,
    video: false,
  },
  screenshotConfig: {
    saveToDevice: true,
    copyToClipboard: false,
    format: 'png',
    quality: 0.92,
    resolutionScale: 1,
    feedbackMode: 'preview',
    includeWatermark: false,
  },
  videoConfig: {
    areaMode: 'canvas',
    format: 'webm',
    resolution: '1080p',
    fps: 30,
    quality: 'high',
    countdownSeconds: 3,
    includeMicrophone: false,
  },
  saveDirectories: {
    screenshot: null,
    video: null,
    gif: null,
  },
};

export const DEFAULT_CUSTOM_PALETTE: CustomPalette = {
  bgApp: '#131722',
  bgSurface: '#1e222d',
  bgSurfaceElevated: '#2a2e39',
  bgModal: '#1e222d',
  textPrimary: '#ffffff',
  textSecondary: '#b2b5be',
  textMuted: '#6b7280',
  borderDefault: '#363c4e',
  accentPrimary: '#6366f1',
  statusSuccess: '#089981',
  statusWarning: '#FF6D00',
  statusError: '#F23645',
};

export const BUILTIN_PRESETS: Record<
  string,
  { label: string; values: Partial<ChartSettingsState> }
> = {
  classic: {
    label: 'TradingView Classic',
    values: {
      bullColor: '#089981',
      bearColor: '#F23645',
      bullBorderColor: '#089981',
      bearBorderColor: '#F23645',
      bullWickColor: '#089981',
      bearWickColor: '#F23645',
      backgroundType: 'Solid',
      background: '#131722',
      vertGridColor: '#242832',
      horizGridColor: '#242832',
      crosshairColor: '#848e9c',
    },
  },
  obsidian: {
    label: 'Midnight Obsidian',
    values: {
      bullColor: '#26a69a',
      bearColor: '#ef5350',
      bullBorderColor: '#26a69a',
      bearBorderColor: '#ef5350',
      bullWickColor: '#26a69a',
      bearWickColor: '#ef5350',
      backgroundType: 'Gradient',
      background: '#05070e',
      backgroundGradientStop: '#111629',
      vertGridColor: '#1a1f2e',
      horizGridColor: '#1a1f2e',
      crosshairColor: '#6366f1',
    },
  },
  matrix: {
    label: 'Matrix High-Contrast',
    values: {
      bullColor: '#00ff88',
      bearColor: '#ff3366',
      bullBorderColor: '#00ff88',
      bearBorderColor: '#ff3366',
      bullWickColor: '#00ff88',
      bearWickColor: '#ff3366',
      backgroundType: 'Solid',
      background: '#000000',
      vertGridColor: '#122219',
      horizGridColor: '#122219',
      crosshairColor: '#00ff88',
    },
  },
};

export const DEFAULT_CHART_SETTINGS: ChartSettingsState = {
  activePresetKey: 'classic',
  uiThemeMode: 'light',
  syncChartBackgroundWithTheme: true,
  customPalette: DEFAULT_CUSTOM_PALETTE,
  chartType: 'candlestick',
  candleSpacing: 1,
  lineColor: '#2962FF',
  lineWidth: 2,
  showBody: true,
  bullColor: '#089981',
  bearColor: '#F23645',
  showBorders: true,
  bullBorderColor: '#089981',
  bearBorderColor: '#F23645',
  showWick: true,
  bullWickColor: '#089981',
  bearWickColor: '#F23645',
  barUpColor: '#089981',
  barDownColor: '#F23645',
  areaLineColor: '#2962FF',
  areaLineWidth: 2,
  areaTopColor: 'rgba(41, 98, 255, 0.28)',
  areaBottomColor: 'rgba(41, 98, 255, 0.05)',
  baselineTopLineColor: '#089981',
  baselineBottomLineColor: '#F23645',
  baselineTopFillColor1: 'rgba(8, 153, 129, 0.28)',
  baselineTopFillColor2: 'rgba(8, 153, 129, 0.05)',
  baselineBottomFillColor1: 'rgba(242, 54, 69, 0.05)',
  baselineBottomFillColor2: 'rgba(242, 54, 69, 0.28)',
  baselineLevel: 50,
  baselineLineWidth: 2,
  animateZoom: true,
  panMomentum: true,
  animatePriceScale: true,
  animatePriceChanges: false,
  zoomMode: 'last_candle',
  autoSwitchMt5Account: false,
  cleanCandles: false,
  revealOnLoad: false,
  symbolWatermark: false,
  replayWatermark: true,
  statusLineSymbol: true,
  statusLineMarketStatus: true,
  statusLineOHLC: true,
  statusLineBarChange: true,
  statusLineIndicatorTitles: true,
  statusLineIndicatorValues: true,
  showVolume: false,
  backgroundType: 'Solid',
  background: '#ffffff',
  backgroundGradientStop: '#1e222d',
  backgroundImageId: '',
  backgroundImageName: '',
  backgroundImageUrl: '',
  backgroundImageKind: 'image',
  backgroundImageOpacity: 100,
  backgroundImageBlur: 0,
  backgroundImageTintColor: '#000000',
  backgroundImageTintOpacity: 0,
  canvasTextColor: '#b2b5be',
  canvasFontSize: 11,
  paneSeparatorColor: '#cbd5e1',
  marginTop: 10,
  marginBottom: 8,
  marginRight: 75,
  showWatermark: true,
  watermarkColor: 'rgba(255, 255, 255, 0.05)',
  autoHideCornerControls: false,
  autoHideResetViewButton: true,
  crosshairStyle: 'dashed',
  crosshairSize: 1,
  crosshairColor: '#848e9c',
  crosshairTextColor: '#ffffff',
  crosshairTextColorEnabled: false,
  crosshairLabelBgColor: '#363c4e',
  vertGridStyle: 'none',
  vertGridColor: 'rgba(0, 0, 0, 0)',
  horizGridStyle: 'none',
  horizGridColor: 'rgba(0, 0, 0, 0)',
  showSessionBreaks: false,
  sessionBreakColor: '#363c4e',
  sessionBreakStyle: 'dashed',
  sessionBreakWidth: 1,
  activeChartBorderWidth: 1.5,
  activeChartBorderOpacity: 25,
  activeChartBorderColor: '#818cf8',
  priceScalePosition: 'right',
  showPriceScalePriceLabels: true,
  showPriceScaleLastPriceLabel: true,
  showPriceScaleCrosshairLabel: true,
  showPriceScaleSymbolLabel: true,
  showPriceScaleCountdown: true,
  showLastPriceLine: true,
  showAxisLabels: true,
  scaleBorderColor: '#cbd5e1',
  scaleBorderVisible: true,
  scaleWidthMode: 'fixed',
  priceLabelDensity: 'normal',
  scaleMode: 'normal',
  invertScale: false,
  showTimeScaleLabels: true,
  showTimeScaleDayOfWeek: false,
  showTimeScaleCrosshairLabel: true,
  timezoneAdjustmentEnabled: true,
  brokerTimezoneMode: 'auto',
  brokerTimezoneLabel: 'Europe/Athens',
  autoDetectedBrokerTimezone: 'Europe/Athens',
  brokerTimezoneCalibrated: false,
  calibratedBrokerTimezone: undefined,
  brokerCalibrationStatus: 'idle',
  lastCalibrationTimestamp: undefined,
  userTimezoneLabel: 'exchange',
  timeFormat: '24h',
  replayMaxDuration: 3.0,
  replayMinDuration: 0.05,
  replaySmoothAnimation: true,
  barsToFetch: 5000,
  resetViewOffsetRatio: 0.75,
};
