import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import {
  mapTimeframeSwitchErrorToToast,
  runTimeframeSwitchFlow,
  validateStandardTimeframe,
} from '../src/features/charting-workspace/state/timeframeWorkflow.ts';
import {
  mountVelaChart,
  resetRendererDefaultsFlagForTests,
} from '../src/features/charting-workspace/vela/velaChartController.ts';
import {
  toVelaTimeframe,
  validateAndPrepareVelaDataset,
} from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import type { ChartSettingsState, ChartSlotState } from '../src/features/charting-workspace/types/workspace.ts';
import type { Mt5ChartDatasetHandoff } from '../src/types/electron.d.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsModule<T = Record<string, unknown>>(relPathFromTests: string): T {
  const cache = new Map<string, unknown>();
  const compileAndEval = (filePath: string): unknown => {
    const norm = path.normalize(filePath);
    if (cache.has(norm)) return cache.get(norm);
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
    cache.set(norm, mod.exports);
    const localRequire = (spec: string): unknown => {
      if (spec.startsWith('.') || spec.startsWith('@v2/')) {
        let resolved = spec.startsWith('.')
          ? path.resolve(path.dirname(norm), spec)
          : path.resolve(__dirname, '../src', spec.slice(4));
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
    const fn = new Function('require', 'module', 'exports', out.outputText);
    fn(localRequire, mod, mod.exports);
    return mod.exports;
  };
  return compileAndEval(path.resolve(__dirname, relPathFromTests)) as T;
}

const ALL_9_STANDARD_TIMEFRAMES = [
  '1m', '5m', '15m', '30m', '1h', '4h', 'D', 'W', 'M',
] as const;

const UNEXPOSED_TIMEFRAMES = [
  '2m', '3m', '4m', '6m', '10m', '12m', '20m', '2h', '3h', '6h', '8h', '12h',
] as const;

const { DEFAULT_CHART_SETTINGS, PRESET_TIMEFRAMES } = loadTsModule<{
  DEFAULT_CHART_SETTINGS: ChartSettingsState;
  PRESET_TIMEFRAMES: Array<{ label: string; value: string; group: string }>;
}>('../src/features/charting-workspace/state/workspaceDefaults.ts');

const { TimeframePopover } = loadTsModule<{
  TimeframePopover: React.ComponentType<Record<string, unknown>>;
}>('../src/features/charting-workspace/menus/TimeframePopover.tsx');

function makeHandoff(
  symbol: string,
  timeframe: string,
  barCount = 6,
  prefix = 'imp_tf'
): Mt5ChartDatasetHandoff {
  const startMs = 1_762_000_200_000;
  const stepMs = 300_000;
  const candles = Array.from({ length: barCount }, (_, i) => ({
    open_time_ms: startMs + i * stepMs,
    open: 1.085 + i * 0.0001,
    high: 1.086 + i * 0.0001,
    low: 1.084 + i * 0.0001,
    close: 1.0855 + i * 0.0001,
    tick_volume: 100 + i,
    real_volume: 0,
    spread: 5,
  }));
  return {
    status: 'ready',
    import_id: `${prefix}_${symbol}_${timeframe}`,
    account_id: 'acc_test',
    source_id: 'src_test',
    terminal_id: 'term_test',
    login: 123456,
    server: 'Broker-Live',
    symbol_id: `sym_${symbol}`,
    symbol,
    symbol_metadata: { digits: 5 },
    timeframe,
    candles,
    bar_count: barCount,
    range_start_ms: candles[0].open_time_ms,
    range_end_ms: candles[candles.length - 1].open_time_ms,
    coverage_segments: [],
    is_complete_history: true,
    safety_ceiling_reached: false,
    is_empty: false,
    gap_report: null,
    warnings: [],
    chart_config: {},
    environment_state: {},
  };
}

test('PRESET_TIMEFRAMES and TimeframePopover expose exactly 9 standard MT5 timeframes with no custom or unexposed options', () => {
  assert.deepEqual(
    PRESET_TIMEFRAMES.map((p) => p.value),
    [...ALL_9_STANDARD_TIMEFRAMES]
  );

  for (const tf of ALL_9_STANDARD_TIMEFRAMES) {
    const val = validateStandardTimeframe(tf);
    assert.equal(val.valid, true, `Expected ${tf} to validate`);
    assert.equal(val.canonicalId, tf);
    assert.ok(toVelaTimeframe(tf).length > 0);
  }
  for (const unexposed of UNEXPOSED_TIMEFRAMES) {
    const res = validateStandardTimeframe(unexposed);
    assert.equal(res.valid, false, `Expected unexposed timeframe ${unexposed} to be rejected`);
    assert.equal(res.errorCode, 'TIMEFRAME_UNSUPPORTED');
  }
  assert.equal(validateStandardTimeframe('45m').valid, false);
  assert.equal(validateStandardTimeframe('1M').valid, false);
  assert.equal(validateStandardTimeframe('invalid').valid, false);

  const html = renderToStaticMarkup(
    React.createElement(TimeframePopover, {
      activeTimeframe: '15m',
      onSelectTimeframe: () => {},
      onClose: () => {},
    })
  );
  for (const tf of ALL_9_STANDARD_TIMEFRAMES) {
    assert.ok(
      html.includes(`data-testid="timeframe-option-${tf}"`),
      `TimeframePopover missing button for ${tf}`
    );
  }
  for (const unexposed of UNEXPOSED_TIMEFRAMES) {
    assert.equal(
      html.includes(`data-testid="timeframe-option-${unexposed}"`),
      false,
      `TimeframePopover must NOT expose ${unexposed}`
    );
  }
  assert.equal(html.includes('Add Custom Interval'), false);
  assert.equal(html.includes('45 minutes'), false);
});

test('mountVelaChart updateDataset switches timeframe in place cleanly without destroying chart or drawings', async () => {
  resetRendererDefaultsFlagForTests();
  const container = { clientWidth: 1024, clientHeight: 600 } as unknown as HTMLElement;
  const visualOptions = {
    theme: { name: 'fx-dark' } as never,
    upColor: DEFAULT_CHART_SETTINGS.upColor,
    downColor: DEFAULT_CHART_SETTINGS.downColor,
    priceStyle: 'candles' as const,
    currentPriceLine: true,
    volume: false,
  };

  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const setMarketCalls: Array<Record<string, unknown>> = [];
  const savedDrawings = [{ id: 'drw_1', type: 'trendline' }];
  let destroyCalls = 0;

  let appliedVp: { barSpacing: number; rightOffset: number } | null = null;
  const fakeVela = {
    market: { symbol: 'EURUSD', timeframe: '5m' },
    drawings: {
      all: () => savedDrawings,
    },
    on(ev: string, fn: (p: unknown) => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    async ready() {
      for (const fn of listeners.get('load:end') ?? []) fn({ bars: 6 });
    },
    resize() {},
    setTheme() {},
    renderer: {
      set() {},
      coords: {
        width: 1024,
        barCount: 6,
        pxPerBar: () => 14.5,
        getViewport: () => ({ barSpacing: 14.5, rightOffset: -42 }),
      },
      applyViewport(vp: { barSpacing: number; rightOffset: number }) {
        appliedVp = vp;
      },
    },
    getVisibleRange: () => ({ from: 100, to: 160 }),
    setVisibleRange() {},
    async setMarket(next: Record<string, unknown>) {
      setMarketCalls.push(next);
      if (typeof next.timeframe === 'string') {
        this.market.timeframe = next.timeframe;
      }
      for (const fn of listeners.get('load:end') ?? []) {
        fn({ bars: Number(next.bars || 0) });
      }
    },
    destroy() {
      destroyCalls += 1;
    },
  };

  const ds5m = validateAndPrepareVelaDataset(makeHandoff('EURUSD', '5m', 6));
  const dsM = validateAndPrepareVelaDataset(makeHandoff('EURUSD', 'M', 8));
  const handle = await mountVelaChart(container, ds5m, visualOptions, new AbortController().signal, {
    createVela: () => fakeVela as never,
    observeResize: () => () => {},
    registerDefaults: () => {},
  });

  await handle.updateDataset(dsM);
  assert.equal(destroyCalls, 0);
  assert.equal(setMarketCalls.length, 1);
  assert.equal(setMarketCalls[0].timeframe, 'M');
  assert.equal(setMarketCalls[0].bars, 8);
  assert.equal(setMarketCalls[0].visibleRange, undefined);
  assert.equal(fakeVela.drawings.all().length, 1);
  assert.deepEqual(appliedVp, { barSpacing: 14.5, rightOffset: -42 }, 'Must preserve user horizontal viewport on timeframe change');

  handle.destroy();
  assert.equal(destroyCalls, 1);
});

test('runTimeframeSwitchFlow executes Scenario A, Scenario B, Scenario C failure preservation, and stale-response cancellation', async () => {
  const handoff5m = makeHandoff('EURUSD', '5m', 5, 'imp_init');
  const handoff15m = makeHandoff('EURUSD', '15m', 10, 'local_15m');
  const handoff1h = makeHandoff('EURUSD', '1h', 12, 'sw_1h');

  // 1. Scenario A: Existing verified local dataset -> renders immediately and triggers post-switch refresh
  {
    const applied: Array<{ tf: string; mode: string }> = [];
    const postRefreshes: string[] = [];
    const toasts: string[] = [];
    const res = await runTimeframeSwitchFlow(
      {
        mt5DataAPI: {
          loadTimeframeDataset: async () => ({
            ok: true,
            success: true,
            status: 'ready',
            dataset_exists: true,
            needs_import: false,
            handoff: handoff15m,
          }),
          switchTimeframeImport: async () => {
            throw new Error('Should not import in Scenario A');
          },
          onTimeframeSwitchProgress: () => () => {},
          cancelTimeframeSwitch: async () => ({ ok: true, found: false, import_id: 'x' }),
        },
        getInMemoryHandoff: () => null,
        isStale: () => false,
        onOverlayUpdate: () => {},
        onClearOverlay: () => {},
        onTrackActiveSwitchId: () => {},
        onApplyVerifiedHandoff: (h, m) => applied.push({ tf: h.timeframe, mode: m }),
        onTriggerPostSwitchRefresh: (h) => postRefreshes.push(h.timeframe),
        onErrorToast: (t) => toasts.push(t.title),
      },
      { symbol: 'EURUSD', timeframe: '15m', slotIndex: 0, chartStyle: 'candles' }
    );
    assert.equal(res.status, 'switched_local');
    assert.deepEqual(applied, [{ tf: '15m', mode: 'local' }]);
    assert.deepEqual(postRefreshes, ['15m']);
    assert.deepEqual(toasts, []);
  }

  // 2. Scenario B: Missing local dataset -> streams MT5 import -> applies verified handoff
  {
    const applied: Array<{ tf: string; mode: string }> = [];
    const postRefreshes: string[] = [];
    let trackedSid: string | null = null;
    const res = await runTimeframeSwitchFlow(
      {
        mt5DataAPI: {
          loadTimeframeDataset: async () => ({
            ok: true,
            success: true,
            status: 'needs_import',
            dataset_exists: false,
            needs_import: true,
          }),
          switchTimeframeImport: async (req) => ({
            type: 'success',
            ok: true,
            success: true,
            cancelled: false,
            switch_id: req.switchId,
            handoff: handoff1h,
          }),
          onTimeframeSwitchProgress: () => () => {},
          cancelTimeframeSwitch: async () => ({ ok: true, found: false, import_id: 'x' }),
        },
        getInMemoryHandoff: () => null,
        isStale: () => false,
        onOverlayUpdate: () => {},
        onClearOverlay: () => {},
        onTrackActiveSwitchId: (sid) => {
          trackedSid = sid;
        },
        onApplyVerifiedHandoff: (h, m) => applied.push({ tf: h.timeframe, mode: m }),
        onTriggerPostSwitchRefresh: (h) => postRefreshes.push(h.timeframe),
        onErrorToast: () => {},
      },
      { symbol: 'EURUSD', timeframe: '1h', slotIndex: 0, chartStyle: 'candles' }
    );
    assert.equal(res.status, 'switched_import');
    assert.deepEqual(applied, [{ tf: '1h', mode: 'import' }]);
    assert.deepEqual(postRefreshes, []);
    assert.equal(trackedSid, null);
  }

  // 3. Scenario C: Failure preserves previous slot state and produces retryable toast
  {
    let activeSlot: ChartSlotState = { id: 0, symbol: 'EURUSD', timeframe: handoff5m.timeframe, chartStyle: 'candles' };
    const toasts: ReturnType<typeof mapTimeframeSwitchErrorToToast>[] = [];
    let overlayCleared = false;
    const res = await runTimeframeSwitchFlow(
      {
        mt5DataAPI: {
          loadTimeframeDataset: async () => ({
            ok: true,
            success: true,
            status: 'needs_import',
            dataset_exists: false,
            needs_import: true,
          }),
          switchTimeframeImport: async () => ({
            type: 'error',
            ok: false,
            success: false,
            cancelled: false,
            error_code: 'NO_HISTORICAL_DATA',
            error_message: 'Empty MT5 bars',
            recoverable: true,
          }),
          onTimeframeSwitchProgress: () => () => {},
          cancelTimeframeSwitch: async () => ({ ok: true, found: false, import_id: 'x' }),
        },
        getInMemoryHandoff: () => null,
        isStale: () => false,
        onOverlayUpdate: () => {},
        onClearOverlay: () => {
          overlayCleared = true;
        },
        onTrackActiveSwitchId: () => {},
        onApplyVerifiedHandoff: (h) => {
          activeSlot = { ...activeSlot, timeframe: h.timeframe };
        },
        onTriggerPostSwitchRefresh: () => {},
        onErrorToast: (t) => toasts.push(t),
      },
      { symbol: 'EURUSD', timeframe: '1m', slotIndex: 0, chartStyle: 'candles' }
    );
    assert.equal(res.status, 'error');
    assert.equal(overlayCleared, true);
    assert.equal(activeSlot.timeframe, '5m'); // previous timeframe preserved!
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].action?.kind, 'retry_timeframe_switch');
    assert.equal(toasts[0].action?.timeframe, '1m');
  }

  // 4. Rapid switching / symbol change mid-switch -> stale response MUST NOT overwrite current state
  {
    let seq = 1;
    let currentSymbol = 'EURUSD';
    let applied = false;
    const res = await runTimeframeSwitchFlow(
      {
        mt5DataAPI: {
          loadTimeframeDataset: async () => {
            // Simulate symbol change OR newer click happening mid-flight
            seq = 2;
            currentSymbol = 'GBPUSD';
            return {
              ok: true,
              success: true,
              status: 'ready',
              handoff: handoff15m,
            };
          },
          switchTimeframeImport: async () => {
            throw new Error('unexpected');
          },
          onTimeframeSwitchProgress: () => () => {},
          cancelTimeframeSwitch: async () => ({ ok: true, found: false, import_id: 'x' }),
        },
        getInMemoryHandoff: () => null,
        isStale: () => seq !== 1 || currentSymbol !== 'EURUSD',
        onOverlayUpdate: () => {},
        onClearOverlay: () => {},
        onTrackActiveSwitchId: () => {},
        onApplyVerifiedHandoff: () => {
          applied = true;
        },
        onTriggerPostSwitchRefresh: () => {},
        onErrorToast: () => {},
      },
      { symbol: 'EURUSD', timeframe: '15m', slotIndex: 0, chartStyle: 'candles' }
    );
    assert.equal(res.status, 'stale');
    assert.equal(applied, false);
  }
});
