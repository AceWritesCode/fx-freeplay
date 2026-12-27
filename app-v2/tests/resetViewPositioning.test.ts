import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  performResetView,
  calculateCurrentResetRatio,
  getNativeRenderer,
  installUnrestrictedZoom,
  clampViewportUnrestricted,
  executeAnimatedReplayCutOnCharts,
  executeAnimatedReplayStopOnCharts,
} from '../src/features/charting-workspace/vela/velaChartController.ts';
import { chartSettingsToVelaConfig } from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import {
  saveVelaCanvasConfig,
  loadVelaCanvasConfig,
} from '../src/features/charting-workspace/vela/velaCanvasSettings.ts';
import { normalizeChartSettings } from '../src/persistence/preferencesRepository.ts';
import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsxComponent<T = Record<string, React.ComponentType<Record<string, unknown>>>>(relPathFromTests: string): T {
  const absTarget = path.resolve(__dirname, relPathFromTests);
  const loadedCache = new Map<string, unknown>();

  const compileAndEval = (filePath: string): unknown => {
    const norm = path.normalize(filePath);
    if (loadedCache.has(norm)) {
      return loadedCache.get(norm);
    }

    const src = fs.readFileSync(norm, 'utf8');
    const out = ts.transpileModule(src, {
      fileName: norm,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        allowImportingTsExtensions: true,
      },
    });

    const mod = { exports: {} as Record<string, unknown> };
    loadedCache.set(norm, mod.exports);

    const localRequire = (spec: string): unknown => {
      if (spec.startsWith('.')) {
        let resolved = path.resolve(path.dirname(norm), spec);
        if (!fs.existsSync(resolved)) {
          for (const ext of ['.tsx', '.ts', '.cjs', '.js']) {
            if (fs.existsSync(resolved + ext)) {
              resolved += ext;
              break;
            }
          }
        }
        if (resolved.endsWith('.tsx') || resolved.endsWith('.ts')) {
          return compileAndEval(resolved);
        }
        return require(resolved);
      }
      return require(spec);
    };

    const fn = new Function('require', 'exports', 'module', '__filename', '__dirname', out.outputText);
    fn(localRequire, mod.exports, mod, norm, path.dirname(norm));
    return mod.exports;
  };

  return compileAndEval(absTarget) as T;
}

const { ResetViewOverlay } = loadTsxComponent<{
  ResetViewOverlay: React.ComponentType<any>;
}>('../src/features/charting-workspace/layout/ResetViewOverlay.tsx');

// Mock Vela NativeRenderer & Coords system for testing
function createMockVelaChart(options: {
  width: number;
  barCount: number;
  barSpacing: number;
  spacingScale?: number;
  rightOffset?: number;
}) {
  const { width, barCount, barSpacing, spacingScale = 1, rightOffset = 5 } = options;
  let currentVp = { barSpacing, rightOffset };
  let appliedVp: { barSpacing: number; rightOffset: number } | null = null;
  let glidedTargetRO: number | null = null;

  const times = Array.from({ length: barCount }, (_, i) => 1700000000000 + i * 60000);

  const coords = {
    width,
    dataHeight: 500,
    barCount,
    spacingScale,
    get rightEdgeLogical() {
      return barCount - 1 + currentVp.rightOffset;
    },
    pxPerBar() {
      return currentVp.barSpacing * spacingScale;
    },
    getViewport() {
      return { ...currentVp };
    },
    setViewport(vp: { barSpacing: number; rightOffset: number }) {
      currentVp = { ...vp };
    },
    logicalToX(logical: number) {
      return width - (this.rightEdgeLogical - logical) * this.pxPerBar();
    },
    xToLogical(x: number) {
      return this.rightEdgeLogical - (width - x) / this.pxPerBar();
    },
    timeToLogical(timeMs: number) {
      const idx = times.indexOf(timeMs);
      return idx >= 0 ? idx : -1;
    },
  };

  const renderer: any = {
    coords,
    scene: {
      panes: new Map([['price', { manualScale: { min: 1.0, max: 2.0 } }]]),
      indicatorScales: new Map(),
    },
    applyFeature: (feat: string, val: boolean) => {},
    applyViewport: (vp: { barSpacing: number; rightOffset: number }) => {
      appliedVp = { ...vp };
      currentVp = { ...vp };
    },
    glideRightOffset: (targetRO: number) => {
      glidedTargetRO = targetRO;
      currentVp.rightOffset = targetRO;
    },
    scheduler: { invalidate: () => {} },
    emitViewportChange: () => {},
  };

  const chart = {
    renderer,
  };

  return {
    chart,
    renderer,
    coords,
    times,
    getCurrentVp: () => currentVp,
    getAppliedVp: () => appliedVp,
    getGlidedTargetRO: () => glidedTargetRO,
  };
}

test('Reset View Phase 1 - Default 75% target positions latest candle at 75% across time axis', () => {
  const chartWidth = 1000;
  const mock = createMockVelaChart({
    width: chartWidth,
    barCount: 500,
    barSpacing: 10,
  });

  // Call performResetView with default settings (no override, should default to 75%)
  performResetView(mock.chart, chartWidth);

  // Target physical X must be 75% of chartWidth = 750px
  const lastBarLogical = mock.coords.barCount - 1;
  const actualLastBarX = mock.coords.logicalToX(lastBarLogical);

  assert.equal(actualLastBarX, 750, 'Latest candle must be at 750px (75% of 1000px)');
  assert.equal(mock.getGlidedTargetRO(), 25, 'targetRO must be 25 bars (250px / 10px per bar)');
});

test('Reset View Phase 1 - Zoom Independence: last candle lands at identical screen position across zoom levels', () => {
  const chartWidth = 800;
  // Test across wildly different zoom levels: 5px, 10px, 20px, 40px per bar
  const zoomLevels = [5, 10, 20, 40];

  for (const pxPerBar of zoomLevels) {
    const mock = createMockVelaChart({
      width: chartWidth,
      barCount: 300,
      barSpacing: pxPerBar,
    });

    performResetView(mock.chart, chartWidth, 75);

    const lastBarLogical = mock.coords.barCount - 1;
    const actualLastBarX = mock.coords.logicalToX(lastBarLogical);

    // 75% of 800px = 600px
    assert.equal(
      actualLastBarX,
      600,
      `At pxPerBar=${pxPerBar}, last candle X must be exactly 600px (75%), got ${actualLastBarX}px`
    );

    // Verify distance from right edge in pixels is constant 200px (25% of 800px)
    const distFromRightPx = chartWidth - actualLastBarX;
    assert.equal(
      distFromRightPx,
      200,
      `At pxPerBar=${pxPerBar}, distance from right edge must be exactly 200px`
    );
  }
});

test('Reset View Phase 1 - Replay cutpoint positioning respects replay candle at 75%', () => {
  const chartWidth = 1000;
  const barCount = 1000;
  // Cutpoint is at candle index 600 (400 future candles hidden)
  const cutpointIndex = 600;

  const mock = createMockVelaChart({
    width: chartWidth,
    barCount,
    barSpacing: 10,
  });

  const replayTimestamp = mock.times[cutpointIndex];

  // Perform reset view with replay timestamp active
  performResetView(mock.chart, chartWidth, 75, replayTimestamp);

  // The cutpoint candle must land at 75% of 1000px = 750px!
  const actualCutpointX = mock.coords.logicalToX(cutpointIndex);
  assert.equal(
    actualCutpointX,
    750,
    `Replay cutpoint candle must land at 750px (75%), got ${actualCutpointX}px`
  );

  // Effective offset bars must account for the 399 remaining future candles
  const remainingCandles = (barCount - 1) - cutpointIndex; // 999 - 600 = 399
  // 250px / 10px per bar = 25 bars. 25 - 399 = -374 bars
  assert.equal(mock.getGlidedTargetRO(), -374);
});

test('Reset View - Replay playback advances: Reset View uses current advancing replay candle, not original cutpoint', () => {
  const chartWidth = 1000;
  const barCount = 1000;
  const cutpointIndex = 600;

  const mock = createMockVelaChart({
    width: chartWidth,
    barCount,
    barSpacing: 10,
  });

  const originalCutpointTs = mock.times[cutpointIndex];

  // Attach active replay state to chart
  (mock.chart as any).replay = {
    state: {
      active: true,
      cursorTime: originalCutpointTs,
    },
  };

  // 1. Initial reset at cutpoint
  performResetView(mock.chart, chartWidth, 75, originalCutpointTs);
  assert.equal(mock.coords.logicalToX(cutpointIndex), 750, 'Original cutpoint lands at 750px');

  // 2. Replay advances by 25 candles (cursor is now at candle index 625)
  const advancedIndex = 625;
  const advancedTs = mock.times[advancedIndex];
  (mock.chart as any).replay.state.cursorTime = advancedTs;

  // Clicking Reset View must use current advancing replay candle (625),
  // even if caller still passes the original cutpoint timestamp!
  performResetView(mock.chart, chartWidth, 75, originalCutpointTs);

  const actualAdvancedX = mock.coords.logicalToX(advancedIndex);
  assert.equal(
    actualAdvancedX,
    750,
    `Current advancing replay candle must land at 750px (75%), got ${actualAdvancedX}px`
  );
});

test('Reset View Phase 1 - Smooth animation via glideRightOffset without abrupt jumps', () => {
  const chartWidth = 800;
  const mock = createMockVelaChart({
    width: chartWidth,
    barCount: 200,
    barSpacing: 10,
    rightOffset: -50, // User panned deep into history
  });

  // Calling normal reset view should use glideRightOffset
  performResetView(mock.chart, chartWidth, 75, null, 'active', false);

  assert.notEqual(mock.getGlidedTargetRO(), null, 'Must call glideRightOffset for smooth animation');
  assert.equal(mock.getAppliedVp(), null, 'Must not call applyViewport directly for non-instant reset');
  assert.equal(mock.getGlidedTargetRO(), 20, 'Glides to targetRO of 20 bars (200px / 10px)');
});

test('Reset View Phase 1 - Instant positioning used for timeframe switch and initial mount', () => {
  const chartWidth = 800;
  const mock = createMockVelaChart({
    width: chartWidth,
    barCount: 200,
    barSpacing: 10,
  });

  // Calling reset view with instant = true
  performResetView(mock.chart, chartWidth, 75, null, 'active', true);

  assert.deepEqual(mock.getAppliedVp(), { barSpacing: 10, rightOffset: 20 }, 'Must call applyViewport instantly');
});

test('Reset View Phase 1 - Single source of truth delegates native scrollToRealtime, resetView, and reframeKeepZoom', () => {
  const chartWidth = 800;
  const mock = createMockVelaChart({
    width: chartWidth,
    barCount: 200,
    barSpacing: 10,
    rightOffset: -80,
  });

  // Attach single-source-of-truth delegation on renderer
  mock.renderer.scrollToRealtime = () => {
    performResetView(mock.chart, chartWidth, 75, null, 'active', false);
  };
  mock.renderer.resetView = () => {
    performResetView(mock.chart, chartWidth, 75, null, 'active', false);
  };
  mock.renderer.reframeKeepZoom = () => {
    performResetView(mock.chart, chartWidth, 75, null, 'active', true);
  };

  // 1. Native on-chart jump button triggers scrollToRealtime
  mock.renderer.scrollToRealtime();
  assert.equal(mock.coords.logicalToX(mock.coords.barCount - 1), 600, 'scrollToRealtime must position at 75%');

  // 2. Keyboard 0 / time-axis double-click triggers resetView
  mock.renderer.resetView();
  assert.equal(mock.coords.logicalToX(mock.coords.barCount - 1), 600, 'resetView must position at 75%');

  // 3. Timeframe switch triggers reframeKeepZoom
  mock.renderer.reframeKeepZoom();
  assert.equal(mock.coords.logicalToX(mock.coords.barCount - 1), 600, 'reframeKeepZoom must position at 75%');
});

test('Reset View Phase 2 - chartSettingsToVelaConfig never emits margins.right to Vela', () => {
  const config = chartSettingsToVelaConfig({
    ...DEFAULT_CHART_SETTINGS,
    marginTop: 12,
    marginBottom: 6,
    marginRight: 75,
  });

  assert.equal(config.margins?.top, 12, 'Top margin should be preserved');
  assert.equal(config.margins?.bottom, 6, 'Bottom margin should be preserved');
  assert.equal((config.margins as any)?.right, undefined, 'margins.right must NEVER be emitted to Vela');
});

test('Reset View Phase 2 - saveVelaCanvasConfig and loadVelaCanvasConfig sanitize and strip margins.right', () => {
  const store = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  };

  try {
    saveVelaCanvasConfig({
      margins: {
        top: 15,
        bottom: 10,
        right: 50,
      } as any,
    });

    const loaded = loadVelaCanvasConfig();
    assert.ok(loaded, 'Saved canvas config should load');
    assert.equal(loaded.config.margins?.top, 15, 'Top margin should be loaded');
    assert.equal(loaded.config.margins?.bottom, 10, 'Bottom margin should be loaded');
    assert.equal((loaded.config.margins as any)?.right, undefined, 'margins.right must be stripped from saved config');

    // Simulate legacy storage that already contained margins.right
    store.set(
      'fx_v2_vela_canvas_config',
      JSON.stringify({
        config: { margins: { top: 10, bottom: 8, right: 30 } },
        extras: {},
      })
    );

    const legacyLoaded = loadVelaCanvasConfig();
    assert.ok(legacyLoaded);
    assert.equal(
      (legacyLoaded.config.margins as any)?.right,
      undefined,
      'Legacy margins.right in storage must be stripped on load'
    );
  } finally {
    delete (globalThis as any).window;
  }
});

test('Reset View Phase 2 - normalizeChartSettings handles percentage and fractional ratios with 1-100% clamping', () => {
  // 1. Default fallback
  const dflt = normalizeChartSettings(undefined);
  assert.equal(dflt.settings.resetViewOffsetRatio, 0.75, 'Default must be 0.75');

  // 2. Fractional ratio (0.8)
  const frac = normalizeChartSettings({ settings: { resetViewOffsetRatio: 0.8 } as any });
  assert.equal(frac.settings.resetViewOffsetRatio, 0.8, 'Fractional ratio preserved');

  // 3. Percentage integer (60 -> 0.6)
  const pct = normalizeChartSettings({ settings: { resetViewOffsetRatio: 60 } as any });
  assert.equal(pct.settings.resetViewOffsetRatio, 0.6, 'Percentage integer normalized to fractional ratio');

  // 4. Clamped to 100% max (150 -> 1.0)
  const over = normalizeChartSettings({ settings: { resetViewOffsetRatio: 150 } as any });
  assert.equal(over.settings.resetViewOffsetRatio, 1.0, 'Values above 100 clamped to 1.0');

  // 5. Clamped to 1% min (0.005 -> 0.01)
  const under = normalizeChartSettings({ settings: { resetViewOffsetRatio: 0.005 } as any });
  assert.equal(under.settings.resetViewOffsetRatio, 0.01, 'Values below 0.01 clamped to 0.01');
});

test('Reset View Phase 2 - localStorage migration converts legacy percentage or ratio to normalized offset ratio', () => {
  const store = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  };

  try {
    // Legacy storage with percentage integer '70'
    store.set('fx_v2_reset_view_offset_ratio', '70');
    const migratedPct = normalizeChartSettings(undefined);
    assert.equal(migratedPct.settings.resetViewOffsetRatio, 0.7, 'Percentage integer migrated to 0.7');

    // Legacy storage with ratio '0.65'
    store.set('fx_v2_reset_view_offset_ratio', '0.65');
    const migratedRatio = normalizeChartSettings(undefined);
    assert.equal(migratedRatio.settings.resetViewOffsetRatio, 0.65, 'Fractional ratio migrated to 0.65');
  } finally {
    delete (globalThis as any).window;
  }
});

test('Reset View Phase 3 - calculateCurrentResetRatio returns ok when last candle is within viewport', () => {
  const mock = createMockVelaChart({
    width: 800,
    barCount: 100,
    barSpacing: 10,
    rightOffset: 20, // (800 - 20 * 10) = 600px -> 600/800 = 75%
  });

  const result = calculateCurrentResetRatio(mock.chart);
  assert.equal(result.status, 'ok');
  assert.equal(result.percent, 75);
  assert.equal(result.ratio, 0.75);
});

test('Reset View Phase 3 - calculateCurrentResetRatio rejects reset when last candle is scrolled out of viewport', () => {
  // Scrolled off to the left (refX < 0)
  const mockLeft = createMockVelaChart({
    width: 800,
    barCount: 100,
    barSpacing: 10,
    rightOffset: 90, // 800 - (90 * 10) = -100px < 0
  });

  const resLeft = calculateCurrentResetRatio(mockLeft.chart);
  assert.equal(resLeft.status, 'out_of_viewport');
  assert.ok((resLeft.refX ?? 0) < 0, 'refX must be negative');

  // Scrolled off to the right (refX > width)
  const mockRight = createMockVelaChart({
    width: 800,
    barCount: 100,
    barSpacing: 10,
    rightOffset: -10, // 800 - (-10 * 10) = 900px > 800
  });

  const resRight = calculateCurrentResetRatio(mockRight.chart);
  assert.equal(resRight.status, 'out_of_viewport');
  assert.ok((resRight.refX ?? 0) > 800, 'refX must be beyond chart width');
});

test('Reset View Phase 3 - calculateCurrentResetRatio respects replay cutpoint timestamp within viewport', () => {
  const mock = createMockVelaChart({
    width: 800,
    barCount: 100,
    barSpacing: 10,
    rightOffset: 10,
  });

  // Pick candle 50 as replay timestamp
  const cutpointTime = mock.times[50];
  // refLogical = 50. rightEdgeLogical = 99 + 10 = 109.
  // refX = 800 - (109 - 50) * 10 = 800 - 590 = 210px.
  // 210 / 800 = 26.25% -> 26%
  const result = calculateCurrentResetRatio(mock.chart, cutpointTime);
  assert.equal(result.status, 'ok');
  assert.equal(result.percent, 26);
  assert.equal(result.ratio, 0.26);

  // Pick an earlier cutpoint that is off-screen left (candle 10)
  // refX = 800 - (109 - 10) * 10 = 800 - 990 = -190px < 0
  const offscreenTime = mock.times[10];
  const offscreenResult = calculateCurrentResetRatio(mock.chart, offscreenTime);
  assert.equal(offscreenResult.status, 'out_of_viewport');
});

test('Reset View Phase 3 - ResetViewOverlay renders clean controls group with hold-to-set state and no manual selector banner', () => {
  const normalHtml = renderToStaticMarkup(
    React.createElement(ResetViewOverlay, {
      hasData: true,
      isVisible: true,
      isHoldingResetView: false,
      onResetPointerDown: () => {},
      onResetPointerUp: () => {},
      onResetPointerLeave: () => {},
      onResetPointerCancel: () => {},
      onZoomIn: () => {},
      onZoomOut: () => {},
      onPanLeft: () => {},
      onPanRight: () => {},
    })
  );

  assert.ok(normalHtml.includes('data-testid="chart-controls-group"'), 'Controls group must be present');
  assert.ok(normalHtml.includes('data-testid="reset-view-button"'), 'Reset view button must be present');
  assert.ok(normalHtml.includes('data-testid="chart-control-zoom-in"'), 'Zoom in must be present');
  assert.ok(normalHtml.includes('data-testid="chart-control-zoom-out"'), 'Zoom out must be present');
  assert.ok(normalHtml.includes('data-testid="chart-control-pan-left"'), 'Pan left must be present');
  assert.ok(normalHtml.includes('data-testid="chart-control-pan-right"'), 'Pan right must be present');
  assert.ok(!normalHtml.includes('reset-view-calibration-banner'), 'Manual selector banner must not be present');
  assert.ok(!normalHtml.includes('reset-view-calibration-overlay'), 'Manual crosshair plane must not be present');

  // Holding state renders animated hold indicator
  const holdingHtml = renderToStaticMarkup(
    React.createElement(ResetViewOverlay, {
      hasData: true,
      isVisible: true,
      isHoldingResetView: true,
      onResetPointerDown: () => {},
      onResetPointerUp: () => {},
      onResetPointerLeave: () => {},
      onResetPointerCancel: () => {},
      onZoomIn: () => {},
      onZoomOut: () => {},
      onPanLeft: () => {},
      onPanRight: () => {},
    })
  );

  assert.ok(holdingHtml.includes('animate-spin'), 'Reset icon should have spinning animation while holding');
});

test('Replay Zoom Restriction - installUnrestrictedZoom allows zoom out into empty space with few candles', () => {
  // Mock NativeRenderer with 1 candle (e.g. replay at Start Date)
  class MockNativeRenderer {
    coords: any;
    chart: any;
    constructor(barCount: number = 1, width: number = 1200) {
      this.coords = {
        barCount,
        width,
        spacingScale: 1,
        intervalMs: 0,
        pxPerBar() {
          return 10;
        },
        getViewport() {
          return { barSpacing: 10, rightOffset: 0 };
        },
        setViewport() {},
        timeToLogical() {
          return 0;
        },
        logicalToTime(logical: number) {
          return 1700000000000 + logical * (this.intervalMs || 60000);
        },
        logicalToX(logical: number) {
          return width - (barCount - 1 + 0 - logical) * 10;
        },
        xToLogical(x: number) {
          return (barCount - 1) - (width - x) / 10;
        },
      };
      this.chart = {
        barIntervalMs() {
          return 60000;
        },
      };
    }

    clampViewport(barSpacing: number, rightOffset: number) {
      // Simulate Vela's native restrictive behavior
      const n = this.coords.barCount;
      const W = this.coords.width;
      if (n <= 1 || W <= 0) return { barSpacing: Math.max(0.5, Math.min(1000, barSpacing)), rightOffset };
      const minVisible = Math.min(2, n);
      const scale = this.coords.spacingScale;
      const maxBs = Math.min(1000, W / (minVisible * scale));
      const minBs = Math.max(0.5, Math.min(maxBs, W / ((n + 6) * scale)));
      const bs = Math.max(minBs, Math.min(maxBs, barSpacing));
      const visBars = W / (bs * scale);
      const maxRo = visBars - (minVisible - 1);
      const minRo = minVisible - n;
      const ro = Math.max(minRo, Math.min(maxRo, rightOffset));
      return { barSpacing: bs, rightOffset: ro };
    }
  }

  // With n=5 candles and zoom-out target barSpacing=2:
  const renderer5 = new MockNativeRenderer(5, 1200);
  // Without fix: standard Vela clamps barSpacing to W / (5 + 6) = 1200 / 11 = 109.09px floor!
  const restrictiveResult = renderer5.clampViewport(2, 0);
  assert.ok(
    restrictiveResult.barSpacing > 100,
    'Standard Vela must have restricted barSpacing to ~109 due to (n + 6) floor'
  );

  // Install unrestricted zoom
  installUnrestrictedZoom(renderer5);

  // With fix: barSpacing zooms out freely down to 2 without restriction
  const unrestrictedResult = renderer5.clampViewport(2, 0);
  assert.strictEqual(
    unrestrictedResult.barSpacing,
    2,
    'Unrestricted zoom must permit barSpacing of 2 even with only 5 candles'
  );

  // Verify MAX_BAR_SPACING clamp (100)
  const zoomedInResult = renderer5.clampViewport(400, 0);
  assert.strictEqual(
    zoomedInResult.barSpacing,
    100,
    'Zoom in clamps at MAX_BAR_SPACING of 100'
  );

  // When n=1 (Start Date):
  const renderer1 = new MockNativeRenderer(1, 1200);
  installUnrestrictedZoom(renderer1);
  const result1 = renderer1.clampViewport(1.5, 0);
  assert.strictEqual(
    result1.barSpacing,
    1.5,
    'Unrestricted zoom must permit barSpacing of 1.5 with exactly 1 candle'
  );
  assert.strictEqual(
    renderer1.coords.intervalMs,
    60000,
    'coords.intervalMs must be guarded from chart.barIntervalMs() to extrapolate historical empty space timestamps'
  );

  // Verify that empty space to the left of the first candle is permitted:
  // With bs=2, visBars=600. maxRo=600, minRo=0.
  // When rightOffset is set to 0, candle 0 is at x = 1200px (1200px of empty space to the left).
  const candle0AtRight = renderer1.clampViewport(2, 0);
  assert.strictEqual(candle0AtRight.rightOffset, 0);
  const candle0AtLeft = renderer1.clampViewport(2, 600);
  assert.strictEqual(candle0AtLeft.rightOffset, 600);
});

test('Replay Animated Transitions - executeAnimatedReplayCutOnCharts anchors pre-cut screen position and glides to targetRO', async () => {
  let appliedViewport: any = null;
  let glidedTargetRO: number | null = null;
  let replayStartedWith: any = null;

  const mockRenderer: any = {
    coords: {
      width: 1000,
      barCount: 100,
      pxPerBar() {
        return 10;
      },
      timeToLogical(time: number) {
        return time === 1500 ? 50 : 99;
      },
      logicalToX(logical: number) {
        return logical * 10;
      },
      getViewport() {
        return { barSpacing: 10, rightOffset: 25 };
      },
    },
    animScroll: {
      on: false,
      tau: 130,
      set(tau: number) {
        this.tau = tau;
        this.on = true;
      },
    },
    applyViewport(vp: any) {
      appliedViewport = vp;
    },
    glideRightOffset(target: number) {
      glidedTargetRO = target;
    },
  };

  const mockChart: any = {
    renderer: mockRenderer,
    replay: {
      state: { active: false },
      async start(opts: any) {
        replayStartedWith = opts;
        this.state.active = true;
        // Mock bar series slicing
        mockRenderer.coords.barCount = 51;
      },
    },
  };

  await executeAnimatedReplayCutOnCharts([mockChart], 1500, 0.75);

  assert.ok(mockChart.replay.state.active, 'Replay must be started');
  assert.strictEqual(replayStartedWith?.from, 1500, 'Replay start opts must match');
  assert.strictEqual(mockRenderer.animScroll.tau, 220, 'animScroll tau must be configured to 220ms for visible glide');
  assert.strictEqual(mockRenderer.animScroll.on, true, 'animScroll must be enabled');

  // Pre-cut logical 50 is at X = 500px.
  // After slicing to 51 bars (0..50), candle 50 is the newest bar.
  // Start rightOffset: (1000 - 500) / 10 = 50 bars.
  assert.ok(appliedViewport !== null, 'Initial anchor viewport must be applied before glide');
  assert.strictEqual(appliedViewport.rightOffset, 50, 'Initial rightOffset anchors cut candle at its pre-cut pixel coordinate');

  // Target rightOffset: (1000 - 1000 * 0.75) / 10 = 25 bars.
  assert.strictEqual(glidedTargetRO, 25, 'glideRightOffset targets 75% screen position (25 bars offset)');
});

test('Replay Animated Transitions - executeAnimatedReplayStopOnCharts glides forward from replay position to live market edge', async () => {
  let appliedViewport: any = null;
  let glidedTargetRO: number | null = null;
  let replayStopped = false;

  const mockRenderer: any = {
    coords: {
      width: 1000,
      barCount: 50,
      pxPerBar() {
        return 10;
      },
      logicalToX(logical: number) {
        return logical * 10;
      },
      getViewport() {
        return { barSpacing: 10, rightOffset: 25 };
      },
    },
    animScroll: {
      on: false,
      tau: 130,
      set(tau: number) {
        this.tau = tau;
        this.on = true;
      },
    },
    applyViewport(vp: any) {
      appliedViewport = vp;
    },
    glideRightOffset(target: number) {
      glidedTargetRO = target;
    },
  };

  const mockChart: any = {
    renderer: mockRenderer,
    replay: {
      state: { active: true, cursorTime: 1200 },
      stop() {
        replayStopped = true;
        this.state.active = false;
        // Full series restored to 100 bars
        mockRenderer.coords.barCount = 100;
      },
    },
  };

  await executeAnimatedReplayStopOnCharts([mockChart], 0.75);

  assert.strictEqual(replayStopped, true, 'Replay stop must be called');
  assert.strictEqual(mockRenderer.animScroll.tau, 220, 'animScroll tau set to 220ms');
  assert.strictEqual(glidedTargetRO, 25, 'Glides to 75% target right offset at live market edge');
});


