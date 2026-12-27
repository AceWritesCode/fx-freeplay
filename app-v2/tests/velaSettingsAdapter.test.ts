import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChartConfig } from '@luxalgo/vela';

import {
  chartSettingsToVelaConfig,
  extractVelaVisualOptions,
} from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import type { DeepPartial } from '../src/features/charting-workspace/vela/velaChartController.ts';
import {
  clearVelaSymbolConfig,
  loadVelaSymbolConfig,
  saveVelaSymbolConfig,
} from '../src/features/charting-workspace/vela/velaSymbolSettings.ts';
import {
  DEFAULT_CHART_SETTINGS,
  chartStyleToChartType,
  chartTypeToChartStyle,
} from '../src/features/charting-workspace/state/workspaceDefaults.ts';
import type { ChartSettingsState, ChartStyle } from '../src/features/charting-workspace/types/workspace.ts';

test('VelaSettingsAdapter - chartSettingsToVelaConfig correctly maps default candle, grid, crosshair, and scale settings', () => {
  const config = chartSettingsToVelaConfig(DEFAULT_CHART_SETTINGS, 'candles');

  // Series style
  assert.equal(config.series?.style, 'candles');

  // Grid (default vertGridStyle/horizGridStyle is 'none')
  assert.equal(config.grid?.vertLines?.visible, false);
  assert.equal(config.grid?.vertLines?.color, 'transparent');
  assert.equal(config.grid?.horzLines?.visible, false);
  assert.equal(config.grid?.horzLines?.color, 'transparent');

  // Crosshair
  assert.equal(config.crosshair?.color, '#848e9c');
  assert.equal(config.crosshair?.width, 1);
  assert.equal(config.crosshair?.style, 'dashed');
  assert.equal(config.crosshair?.labelBackground, '#363c4e');

  // Price Scale
  assert.equal(config.priceScale?.currentPriceLine, true);
  assert.equal(config.priceScale?.countdown, true);
  assert.equal(config.priceScale?.priceLabel, true);
  assert.equal(config.priceScale?.labelsVisible, true);
  assert.equal(config.priceScale?.mode, 'price');
  assert.equal(config.priceScale?.log, false);
  assert.equal(config.priceScale?.invert, false);

  // Layout
  assert.equal(config.layout?.background, '#ffffff');
  assert.equal(config.layout?.textColor, '#b2b5be');
});

test('VelaSettingsAdapter - maps custom native ChartConfig symbols directly', () => {
  const customSymbolConfig: DeepPartial<ChartConfig> = {
    candles: {
      bodyVisible: false,
      upColor: '#26a69a',
      downColor: '#ef5350',
      borderVisible: false,
      borderUpColor: '#00e676',
      borderDownColor: '#ff1744',
      wickVisible: false,
      wickUpColor: '#1de9b6',
      wickDownColor: '#ff5252',
    },
    line: {
      color: '#ffaa00',
    },
  };

  const config = chartSettingsToVelaConfig(DEFAULT_CHART_SETTINGS, 'line', customSymbolConfig);

  assert.equal(config.candles?.bodyVisible, false);
  assert.equal(config.candles?.upColor, '#26a69a');
  assert.equal(config.candles?.downColor, '#ef5350');
  assert.equal(config.candles?.borderVisible, false);
  assert.equal(config.candles?.borderUpColor, '#00e676');
  assert.equal(config.candles?.borderDownColor, '#ff1744');
  assert.equal(config.candles?.wickVisible, false);
  assert.equal(config.candles?.wickUpColor, '#1de9b6');
  assert.equal(config.candles?.wickDownColor, '#ff5252');

  assert.equal(config.line?.color, '#ffaa00');
  assert.equal(config.series?.style, 'line');
});

test('VelaSettingsAdapter - saves and loads native ChartConfig slice without conversion layers', () => {
  const localMap = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => localMap.set(k, v),
      removeItem: (k: string) => localMap.delete(k),
    },
  };

  const customConfig: DeepPartial<ChartConfig> = {
    series: {
      style: 'baseline',
      spacing: 1.5,
    },
    bars: {
      upColor: '#00ff00',
      downColor: '#ff0000',
    },
    area: {
      lineColor: '#112233',
      width: 3,
      topColor: 'rgba(0,255,0,0.5)',
      bottomColor: 'rgba(255,0,0,0.1)',
    },
    baseline: {
      topLineColor: '#00aa00',
      bottomLineColor: '#aa0000',
      topFillColor: '#00bb00',
      topFillColor2: '#00cc00',
      bottomFillColor2: '#bb0000',
      bottomFillColor: '#cc0000',
      baselineLevel: 65,
      width: 4,
    },
  };

  saveVelaSymbolConfig(customConfig);
  const loaded = loadVelaSymbolConfig();
  assert.ok(loaded);
  assert.equal(loaded?.series?.style, 'baseline');
  assert.equal(loaded?.baseline?.baselineLevel, 65);
  assert.equal(loaded?.baseline?.topLineColor, '#00aa00');
  assert.equal(loaded?.baseline?.width, 4);
  assert.equal(loaded?.bars?.upColor, '#00ff00');
  assert.equal(loaded?.area?.lineColor, '#112233');

  clearVelaSymbolConfig();
  assert.equal(loadVelaSymbolConfig(), null);
});

test('VelaSettingsAdapter - maps grid styles and colors accurately', () => {
  const gridSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    vertGridStyle: 'solid',
    vertGridColor: '#334155',
    horizGridStyle: 'dashed',
    horizGridColor: '#475569',
  };

  const config = chartSettingsToVelaConfig(gridSettings);

  assert.equal(config.grid?.vertLines?.visible, true);
  assert.equal(config.grid?.vertLines?.color, '#334155');
  assert.equal(config.grid?.horzLines?.visible, true);
  assert.equal(config.grid?.horzLines?.color, '#475569');
});

test('VelaSettingsAdapter - maps logarithmic and percentage scale modes and inverted scale', () => {
  const logSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    scaleMode: 'log',
    invertScale: true,
  };
  const logConfig = chartSettingsToVelaConfig(logSettings);
  assert.equal(logConfig.priceScale?.mode, 'price');
  assert.equal(logConfig.priceScale?.log, true);
  assert.equal(logConfig.priceScale?.invert, true);

  const percentSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    scaleMode: 'percent',
    invertScale: false,
  };
  const percentConfig = chartSettingsToVelaConfig(percentSettings);
  assert.equal(percentConfig.priceScale?.mode, 'percent');
  assert.equal(percentConfig.priceScale?.log, false);
  assert.equal(percentConfig.priceScale?.invert, false);

  const normalSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    scaleMode: 'normal',
    invertScale: false,
  };
  const normalConfig = chartSettingsToVelaConfig(normalSettings);
  assert.equal(normalConfig.priceScale?.mode, 'price');
  assert.equal(normalConfig.priceScale?.log, false);
  assert.equal(normalConfig.priceScale?.invert, false);
});

test('VelaSettingsAdapter - maps background types Solid, Gradient, and None', () => {
  const solidSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    syncChartBackgroundWithTheme: false,
    backgroundType: 'Solid',
    background: '#0a0d14',
  };
  const solidConfig = chartSettingsToVelaConfig(solidSettings);
  assert.equal(solidConfig.layout?.background, '#0a0d14');

  const noneSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    syncChartBackgroundWithTheme: false,
    backgroundType: 'None',
    background: '#ff0000',
  };
  const noneConfig = chartSettingsToVelaConfig(noneSettings);
  assert.equal(noneConfig.layout?.background, '#131722');
});

test('VelaSettingsAdapter - extractVelaVisualOptions produces both chartConfig and backward-compatible properties', () => {
  const visualOptions = extractVelaVisualOptions(DEFAULT_CHART_SETTINGS, 'candles', true);

  assert.ok(visualOptions.chartConfig);
  assert.ok(visualOptions.chartSettings);
  assert.equal(visualOptions.upColor, '#089981');
  assert.equal(visualOptions.downColor, '#F23645');
  assert.equal(visualOptions.priceStyle, 'candles');
  assert.equal(visualOptions.currentPriceLine, true);
  assert.equal(visualOptions.resetViewOffsetRatio, 0.75);
  assert.equal(visualOptions.chartConfig.priceScale?.mode, 'price');

  // When saved native symbol preferences exist, extractVelaVisualOptions merges them
  saveVelaSymbolConfig({ candles: { upColor: '#123456', downColor: '#654321' } });
  const customVisual = extractVelaVisualOptions(DEFAULT_CHART_SETTINGS, 'candles', true);
  assert.equal(customVisual.chartConfig.candles?.upColor, '#123456');
  assert.equal(customVisual.upColor, '#123456');
  assert.equal(customVisual.downColor, '#654321');
  clearVelaSymbolConfig();
});

test('VelaSettingsAdapter - chartType and chartStyle bidirectional mapping', () => {
  // chartType -> chartStyle
  assert.equal(chartTypeToChartStyle('candlestick'), 'candles');
  assert.equal(chartTypeToChartStyle('line'), 'line');
  assert.equal(chartTypeToChartStyle('heikin_ashi'), 'heikin_ashi');
  assert.equal(chartTypeToChartStyle('unknown' as any), 'candles');

  // chartStyle -> chartType
  assert.equal(chartStyleToChartType('candles'), 'candlestick');
  assert.equal(chartStyleToChartType('line'), 'line');
  assert.equal(chartStyleToChartType('heikin_ashi'), 'heikin_ashi');
  assert.equal(chartStyleToChartType('unknown' as any), 'candlestick');

  // Bidirectional consistency
  const styles: ChartStyle[] = ['candles', 'line', 'heikin_ashi'];
  for (const style of styles) {
    assert.equal(chartTypeToChartStyle(chartStyleToChartType(style)), style);
  }

  const types: ChartSettingsState['chartType'][] = ['candlestick', 'line', 'heikin_ashi'];
  for (const type of types) {
    assert.equal(chartStyleToChartType(chartTypeToChartStyle(type)), type);
  }
});

test('VelaSettingsAdapter - dynamically resolves theme-matching border colors for light, dark, and custom themes', () => {
  // Light mode (default)
  const lightConfig = chartSettingsToVelaConfig({
    ...DEFAULT_CHART_SETTINGS,
    uiThemeMode: 'light',
  });
  assert.equal(lightConfig.priceScale?.borderColor, '#cbd5e1');
  assert.equal(lightConfig.panes?.separatorColor, '#cbd5e1');

  const lightVisual = extractVelaVisualOptions(
    { ...DEFAULT_CHART_SETTINGS, uiThemeMode: 'light' },
    'candles',
    false
  );
  assert.equal(lightVisual.theme.borderColor, '#cbd5e1');

  // Dark mode
  const darkConfig = chartSettingsToVelaConfig({
    ...DEFAULT_CHART_SETTINGS,
    uiThemeMode: 'dark',
  });
  assert.equal(darkConfig.priceScale?.borderColor, '#363c4e');
  assert.equal(darkConfig.panes?.separatorColor, '#363c4e');

  const darkVisual = extractVelaVisualOptions(
    { ...DEFAULT_CHART_SETTINGS, uiThemeMode: 'dark' },
    'candles',
    false
  );
  assert.equal(darkVisual.theme.borderColor, '#363c4e');

  // Explicit user customization is preserved
  const customBorderConfig = chartSettingsToVelaConfig({
    ...DEFAULT_CHART_SETTINGS,
    uiThemeMode: 'light',
    scaleBorderColor: '#FF0000',
    paneSeparatorColor: '#00FF00',
  });
  assert.equal(customBorderConfig.priceScale?.borderColor, '#FF0000');
  assert.equal(customBorderConfig.panes?.separatorColor, '#00FF00');
});
