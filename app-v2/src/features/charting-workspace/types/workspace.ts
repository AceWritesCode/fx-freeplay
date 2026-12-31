export type LayoutType =
  | 's'
  | '1'
  | '2v'
  | '2h'
  | '3v'
  | '3h'
  | '3s'
  | '3r'
  | '2-1'
  | '1-2'
  | '3g1'
  | '3g2'
  | '4'
  | '4g'
  | '4v'
  | '4h'
  | '4s'
  | '4s-l'
  | '1-3'
  | '3-1'
  | '2-2-l'
  | '2-2-r'
  | '2-2'
  | '1-4'
  | '5h'
  | '5v'
  | '5s'
  | '5s-l'
  | '2-3'
  | '3-2'
  | '4-1'
  | '2-3-l'
  | '2-3-r'
  | '6'
  | '6h'
  | '6v'
  | '6c'
  | '2-4'
  | '4-2'
  | '4-3'
  | '7h'
  | '7s'
  | '8'
  | '8c'
  | '8h'
  | '8v'
  | '9s'
  | '5-4'
  | '9h'
  | '9v'
  | '10c5'
  | '10h'
  | '10v'
  | '12c6'
  | '12c4'
  | '12h'
  | '14c7'
  | '16c8'
  | '16c4'
  | (string & {});

export type ChartStyle =
  | 'candles'
  | 'bars'
  | 'line'
  | 'area'
  | 'baseline'
  | 'heikin_ashi';

export type CustomIntervalUnit =
  | 'minutes'
  | 'hours'
  | 'days'
  | 'weeks'
  | 'months';

export interface TimeframePreset {
  label: string;
  value: string;
  group: 'minutes' | 'hours' | 'days' | 'custom';
}

export interface SyncOptions {
  symbol: boolean;
  interval: boolean;
  crosshair: boolean;
  time: boolean;
  dateRange: boolean;
  drawings: boolean;
  style?: boolean;
}

export interface ChartSlotState {
  id: number;
  symbol: string | null;
  timeframe: string;
  chartStyle: ChartStyle;
}

export type RightSidebarTab = 'watchlist' | 'objectTree';
export type ObjectTreeSubTab = 'objects' | 'dataWindow';

export type MagnetMode = 'normal' | 'weak' | 'strong';
export type CursorToolId = 'cross' | 'dot' | 'arrow' | 'eraser';

export interface WatchlistItem {
  symbol: string;
  description: string;
  bid: string;
  ask: string;
  spread: number;
}

/**
 * Future MT5 symbol metadata contract. Categories are derived dynamically
 * from the symbol records provided by the connected MT5 source.
 */
export interface Mt5SymbolMetadata {
  name: string;
  description: string;
  category: string;
  subCategory?: string;
  digits: number;
  spread: number;
  currencyBase?: string;
  currencyProfit?: string;
}

export interface Mt5SymbolCatalogState {
  connected: boolean;
  symbols: Mt5SymbolMetadata[];
}

export interface DrawingToolItem {
  id: string;
  name: string;
  group: 'lines' | 'fibonacci' | 'shapes' | 'annotations' | 'patterns' | 'forecast';
  hotkey?: string;
}

export type CaptureType = 'screenshot' | 'video' | 'gif';
export type ScreenshotDestination = 'device' | 'clipboard';

export interface ScreenshotConfig {
  saveToDevice: boolean;
  copyToClipboard: boolean;
  format: 'png' | 'jpeg' | 'webp';
  quality: number;
  resolutionScale: 1 | 2 | 4;
  feedbackMode: 'preview' | 'silent';
  includeWatermark: boolean;
}

export interface VideoConfig {
  areaMode: 'canvas' | 'custom';
  format: 'webm' | 'mp4';
  resolution: '720p' | '1080p' | '4k';
  fps: 30 | 60;
  quality: 'standard' | 'high' | 'ultra';
  countdownSeconds: 0 | 3 | 5;
  includeMicrophone: boolean;
}

export interface CaptureRememberState {
  screenshot: boolean;
  video: boolean;
}

export interface CaptureSaveDirectories {
  screenshot?: string | null;
  video?: string | null;
  gif?: string | null;
}

export interface CaptureSettingsState {
  rememberSettings: CaptureRememberState;
  screenshotConfig: ScreenshotConfig;
  videoConfig: VideoConfig;
  saveDirectories?: CaptureSaveDirectories;
}

export type ChartSettingsTab =
  | 'General'
  | 'Theme'
  | 'Symbol'
  | 'StatusLine'
  | 'Canvas'
  | 'CrosshairGrid'
  | 'Scales'
  | 'Timezone'
  | 'Replay'
  | 'Shortcuts'
  | 'QuickMenu'
  | 'Capture'
  | 'Account'
  | 'Advanced';

export interface CustomPalette {
  bgApp: string;
  bgSurface: string;
  bgSurfaceElevated: string;
  bgModal: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderDefault: string;
  accentPrimary: string;
  statusSuccess: string;
  statusWarning: string;
  statusError: string;
}

export type ChartSettingsChartType =
  | 'candlestick'
  | 'bars'
  | 'line'
  | 'area'
  | 'baseline'
  | 'heikin_ashi';

export interface ChartSettingsState {
  activePresetKey: string;
  // Theme
  uiThemeMode: 'dark' | 'amoled' | 'light' | 'custom' | 'system';
  syncChartBackgroundWithTheme: boolean;
  customPalette: CustomPalette;
  // Symbol & Chart Styles
  chartType: ChartSettingsChartType;
  candleSpacing?: number;
  lineColor: string;
  lineWidth?: number;
  showBody: boolean;
  bullColor: string;
  bearColor: string;
  showBorders: boolean;
  bullBorderColor: string;
  bearBorderColor: string;
  showWick: boolean;
  bullWickColor: string;
  bearWickColor: string;
  barUpColor?: string;
  barDownColor?: string;
  areaLineColor?: string;
  areaLineWidth?: number;
  areaTopColor?: string;
  areaBottomColor?: string;
  baselineTopLineColor?: string;
  baselineBottomLineColor?: string;
  baselineTopFillColor1?: string;
  baselineTopFillColor2?: string;
  baselineBottomFillColor1?: string;
  baselineBottomFillColor2?: string;
  baselineLevel?: number;
  baselineLineWidth?: number;
  // Animation (Vela Symbol Tab)
  animateZoom?: boolean;
  panMomentum?: boolean;
  animatePriceScale?: boolean;
  animatePriceChanges?: boolean;
  zoomMode?: 'last_candle' | 'cursor';
  autoSwitchMt5Account?: boolean;
  cleanCandles?: boolean;
  revealOnLoad?: boolean;
  // Watermark (Vela Symbol / Canvas)
  symbolWatermark?: boolean;
  replayWatermark?: boolean;
  // Controls Visibility
  autoHideCornerControls?: boolean;
  autoHideResetViewButton?: boolean;
  autoMatchThemeToBackground?: boolean;
  autoMatchCandlesToBackground?: boolean;
  candleMatchVariant?: number;
  savedCandleColorsBeforeMatch?: {
    bullColor: string;
    bearColor: string;
    bullBorderColor: string;
    bearBorderColor: string;
    bullWickColor: string;
    bearWickColor: string;
  };
  appThemeMatchMode?: 'color' | 'full_media';
  chromeGlassEffect?: 'transparent' | 'blur' | 'opaque' | 'glass' | 'acrylic' | 'mica' | 'matte' | 'liquid';
  chromeGlassOpacity?: number;
  chromeGlassBlur?: number;
  // Status Line
  statusLineSymbol?: boolean;
  statusLineMarketStatus?: boolean;
  statusLineOHLC?: boolean;
  statusLineBarChange?: boolean;
  statusLineIndicatorTitles?: boolean;
  statusLineIndicatorValues?: boolean;
  // Indicators
  showVolume?: boolean;
  // Canvas
  backgroundType: 'Solid' | 'Gradient' | 'None' | 'Custom Image';
  background: string;
  backgroundGradientStop: string;
  backgroundImageId?: string;
  backgroundImageName?: string;
  backgroundImageUrl?: string;
  backgroundImageKind?: 'image' | 'video';
  backgroundImageOpacity?: number;
  backgroundImageBlur?: number;
  backgroundImageTintColor?: string;
  backgroundImageTintOpacity?: number;
  canvasTextColor?: string;
  canvasFontSize?: number;
  paneSeparatorColor?: string;
  marginTop?: number;
  marginBottom?: number;
  marginRight?: number;
  showWatermark: boolean;
  watermarkColor: string;
  showSessionBreaks?: boolean;
  sessionBreakColor?: string;
  sessionBreakStyle?: 'solid' | 'dashed' | 'dotted';
  sessionBreakWidth?: number;
  crosshairStyle: 'solid' | 'dashed' | 'dotted';
  crosshairSize: 1 | 2 | 3;
  crosshairColor: string;
  crosshairTextColor: string;
  crosshairTextColorEnabled?: boolean;
  crosshairLabelBgColor: string;
  vertGridStyle: 'solid' | 'dashed' | 'dotted' | 'none';
  vertGridColor: string;
  horizGridStyle: 'solid' | 'dashed' | 'dotted' | 'none';
  horizGridColor: string;
  // Active Chart Border
  activeChartBorderWidth?: number;
  activeChartBorderOpacity?: number;
  activeChartBorderColor?: string;
  // Scales
  priceScalePosition: 'right' | 'left';
  showPriceScalePriceLabels: boolean;
  showPriceScaleLastPriceLabel: boolean;
  showPriceScaleCrosshairLabel: boolean;
  showPriceScaleSymbolLabel: boolean;
  showPriceScaleCountdown: boolean;
  showLastPriceLine?: boolean;
  showAxisLabels?: boolean;
  scaleBorderColor?: string;
  scaleBorderVisible?: boolean;
  scaleWidthMode?: 'auto' | 'fixed';
  priceLabelDensity?: 'compact' | 'normal' | 'dense';
  scaleMode?: 'normal' | 'log' | 'percent';
  invertScale?: boolean;
  showTimeScaleLabels: boolean;
  showTimeScaleDayOfWeek: boolean;
  showTimeScaleCrosshairLabel: boolean;
  // Timezone
  timezoneAdjustmentEnabled: boolean;
  brokerTimezoneMode: 'auto' | 'manual';
  brokerTimezoneLabel: string;
  autoDetectedBrokerTimezone: string;
  brokerTimezoneCalibrated?: boolean;
  calibratedBrokerTimezone?: string;
  brokerCalibrationStatus?: 'idle' | 'calibrating' | 'calibrated' | 'market_closed' | 'error';
  lastCalibrationTimestamp?: number;
  userTimezoneLabel: string;
  timeFormat: '12h' | '24h';
  // Replay
  replayMaxDuration: number;
  replayMinDuration: number;
  replaySmoothAnimation?: boolean;
  // Advanced
  barsToFetch?: number;
  // Viewport
  resetViewOffsetRatio?: number;
}

export type WorkspaceModalType =
  | null
  | 'bridgeWizard'
  | 'symbolSearch'
  | 'timeframeSearch'
  | 'dataManagement'
  | 'settings'
  | 'captureModal';
