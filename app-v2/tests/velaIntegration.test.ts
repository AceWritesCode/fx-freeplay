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
  createCompositeDatasetLoader,
  createVelaMarketDataFeed,
  extractSymbolPrecision,
  extractVelaVisualOptions,
  toVelaTimeframe,
  validateAndPrepareVelaDataset,
  VelaDatasetValidationError,
} from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import {
  mountVelaChart,
  resetRendererDefaultsFlagForTests,
} from '../src/features/charting-workspace/vela/velaChartController.ts';
import {
  applyRestorationResultToWorkspaceState,
  sanitizeRestorationErrorMessage,
} from '../src/features/charting-workspace/import/importWizardLogic.ts';
import { formatTimestampInTimezone } from '../src/features/charting-workspace/state/timezones.ts';
import type {
  ActiveChartRestorationResult,
  Mt5ChartDatasetHandoff,
} from '../src/types/electron.d.ts';
import type { ChartSettingsState, Mt5SymbolMetadata } from '../src/features/charting-workspace/types/workspace.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsxComponent<T = Record<string, React.ComponentType<Record<string, unknown>>>>(
  relPathFromTests: string,
  sharedCache: Map<string, unknown> = new Map()
): T {
  const absTarget = path.resolve(__dirname, relPathFromTests);
  const loadedCache = sharedCache;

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

  return compileAndEval(absTarget) as T;
}

const { DEFAULT_CHART_SETTINGS } = loadTsxComponent<{
  DEFAULT_CHART_SETTINGS: ChartSettingsState;
}>('../src/features/charting-workspace/state/workspaceDefaults.ts');

function makeHandoff(overrides: Partial<Mt5ChartDatasetHandoff> = {}): Mt5ChartDatasetHandoff {
  return {
    status: 'ready',
    import_id: 'imp_vela_1',
    account_id: 'acc_vela_1',
    source_id: 'src_mt5_1',
    terminal_id: 'term_1',
    login: 35914477,
    server: 'VantageMarkets-Live 21',
    symbol_id: 'sym_eurusd',
    symbol: 'EURUSD',
    symbol_metadata: { digits: 5, point: 0.00001 },
    timeframe: '5m',
    candles: [
      {
        open_time_ms: 1752128400000,
        open: 1.08412,
        high: 1.08465,
        low: 1.08391,
        close: 1.08444,
        tick_volume: 142,
        real_volume: null,
        spread: 8,
      },
      {
        open_time_ms: 1752128700000,
        open: 1.08444,
        high: 1.08498,
        low: 1.0843,
        close: 1.08481,
        tick_volume: 198,
        real_volume: null,
        spread: 7,
      },
    ],
    bar_count: 2,
    range_start_ms: 1752128400000,
    range_end_ms: 1752128700000,
    coverage_segments: [],
    is_complete_history: true,
    safety_ceiling_reached: false,
    is_empty: false,
    gap_report: null,
    warnings: [],
    chart_config: {},
    environment_state: {},
    ...overrides,
  };
}

test('velaDatasetAdapter normalizes exact prices/timestamps, deduplicates out-of-order bars, and caches WeakMap output', async () => {
  const handoff = makeHandoff({
    symbol: 'EURUSD.raw',
    timeframe: '1M',
    candles: [
      {
        open_time_ms: 1752128700000,
        open: 1.08444,
        high: 1.08498,
        low: 1.0843,
        close: 1.08481,
        tick_volume: 198,
        real_volume: null,
        spread: 7,
      },
      {
        open_time_ms: 1752128400000,
        open: 1.08412,
        high: 1.08465,
        low: 1.08391,
        close: 1.08444,
        tick_volume: 142,
        real_volume: null,
        spread: 8,
      },
      // Duplicate timestamp (later occurrence wins cleanly)
      {
        open_time_ms: 1752128700000,
        open: 1.08444,
        high: 1.08505,
        low: 1.0843,
        close: 1.08492,
        tick_volume: 210,
        real_volume: null,
        spread: 7,
      },
    ],
    bar_count: 3,
  });

  const prepared = validateAndPrepareVelaDataset(handoff);
  assert.equal(prepared.symbol, 'EURUSD.raw');
  assert.equal(prepared.canonicalTimeframe, '1M');
  assert.equal(prepared.velaTimeframe, 'M');
  assert.equal(prepared.barCount, 2);
  assert.deepEqual(
    prepared.bars.map((b) => b.time),
    [1752128400000 - 10800000, 1752128700000 - 10800000]
  );
  assert.equal(prepared.bars[1].high, 1.08505);
  assert.equal(prepared.bars[1].close, 1.08492);
  assert.equal(prepared.mintick, 0.00001);
  assert.equal(prepared.pricescale, 100000);

  // WeakMap caching returns exact same reference without copying/rescanning
  assert.equal(validateAndPrepareVelaDataset(handoff), prepared);

  const feed = createVelaMarketDataFeed(prepared);
  const loaded = await feed.load({ symbol: 'EURUSD.raw', timeframe: prepared.velaTimeframe });
  assert.equal(loaded, prepared.bars);
  assert.equal(feed.symbolInfo?.({ symbol: 'EURUSD.raw' })?.mintick, 0.00001);
});

test('velaDatasetAdapter handles 99,976 candles cleanly in single fast pass without copying and maps timeframes accurately', async () => {
  const count = 99_976;
  const candles = new Array(count);
  const startMs = 1752128400000;
  for (let i = 0; i < count; i++) {
    const base = 1.08 + ((i % 200) * 0.00005);
    candles[i] = {
      open_time_ms: startMs + i * 300_000,
      open: base,
      high: base + 0.0004,
      low: base - 0.0003,
      close: base + 0.0001,
      tick_volume: 100 + (i % 50),
      real_volume: null,
      spread: 8,
    };
  }

  const handoff = makeHandoff({
    symbol: 'EURUSD',
    timeframe: '5m',
    candles,
    bar_count: count,
    range_start_ms: startMs,
    range_end_ms: startMs + (count - 1) * 300_000,
  });

  const t0 = performance.now();
  const prepared = validateAndPrepareVelaDataset(handoff, 'UTC');
  const elapsedMs = performance.now() - t0;

  assert.equal(prepared.barCount, count);
  assert.equal(prepared.bars.length, count);
  assert.equal(prepared.bars[0].time, startMs);
  assert.equal(prepared.bars[count - 1].time, startMs + (count - 1) * 300_000);
  assert.ok(elapsedMs < 1000, `Expected <1000ms for 99,976 candles, got ${elapsedMs}ms`);

  const feed = createVelaMarketDataFeed(prepared);
  assert.equal(await feed.load({ symbol: 'EURUSD', timeframe: '5m' }), prepared.bars);

  assert.equal(toVelaTimeframe('5m'), '5m');
  assert.equal(toVelaTimeframe('1h'), '1h');
  assert.equal(toVelaTimeframe('1d'), 'D');
  assert.equal(toVelaTimeframe('1w'), 'W');
  assert.equal(toVelaTimeframe('1M'), 'M');
  assert.deepEqual(extractSymbolPrecision('USDJPY.m', null), {
    digits: 3,
    mintick: 0.001,
    pricescale: 1000,
  });
});

test('velaDatasetAdapter rejects malformed candles/status and AuthoritativeDatasetLoader loads both in-memory and DB datasets', async () => {
  assert.throws(
    () =>
      validateAndPrepareVelaDataset(
        makeHandoff({
          candles: [
            {
              open_time_ms: 1752128400000,
              open: 1.09,
              high: 1.08, // Invalid: high < open
              low: 1.07,
              close: 1.085,
              tick_volume: 10,
              real_volume: null,
              spread: 5,
            },
          ],
          bar_count: 1,
        })
      ),
    (err: unknown) =>
      err instanceof VelaDatasetValidationError && err.code === 'INVALID_CANDLE_DATA'
  );

  const memHandoff = makeHandoff({ symbol: 'GBPUSD', timeframe: '1h' });
  const dbHandoff = makeHandoff({ import_id: 'imp_db_existing', symbol: 'XAUUSD', timeframe: '15m' });
  const loader = createCompositeDatasetLoader({
    getInMemoryHandoff: (s, tf) => (s === 'GBPUSD' && tf === '1h' ? memHandoff : null),
    loadFromDatabase: async (q) => (q.symbol === 'XAUUSD' && q.timeframe === '15m' ? dbHandoff : null),
  });

  const memLoaded = await loader.loadDataset({ symbol: 'GBPUSD', timeframe: '1h' });
  assert.equal(memLoaded?.symbol, 'GBPUSD');

  const dbLoaded = await loader.loadDataset({ symbol: 'XAUUSD', timeframe: '15m' });
  assert.equal(dbLoaded?.importId, 'imp_db_existing');
  assert.equal(dbLoaded?.symbol, 'XAUUSD');

  assert.equal(await loader.loadDataset({ symbol: 'USDCHF', timeframe: '1m' }), null);
});

test('mountVelaChart waits for valid dimensions, initializes, handles resize, replaces cleanly, and cleans up on destroy/failure', async () => {
  resetRendererDefaultsFlagForTests();
  const eventsLog: string[] = [];
  let resizeTrigger: ((w: number, h: number) => void) | null = null;
  let containerWidth = 0;
  let containerHeight = 0;

  const fakeContainer = {
    get clientWidth() {
      return containerWidth;
    },
    get clientHeight() {
      return containerHeight;
    },
  } as unknown as HTMLElement;

  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  let mockDestroyCount = 0;
  let mockResizeCount = 0;
  let mockSetThemeCount = 0;
  let shouldUnresolve = false;

  const controllerDeps = {
    registerDefaults: (d: Record<string, unknown>) => {
      eventsLog.push(`defaults:${String(d.attribution)}`);
    },
    observeResize: (_target: HTMLElement, cb: (w: number, h: number) => void) => {
      resizeTrigger = cb;
      return () => {
        eventsLog.push('resize:unobserve');
      };
    },
    createVela: (_el: HTMLElement, opts: Record<string, unknown>, deps: Record<string, unknown>) => {
      eventsLog.push(`create:${opts.symbol}:${opts.timeframe}`);
      const feed = deps.dataFeed as { load: (cfg: unknown) => Promise<unknown[]> };
      return {
        renderer: { set: () => {} },
        on(event: string, cb: (p: unknown) => void) {
          if (!handlers.has(event)) handlers.set(event, new Set());
          handlers.get(event)!.add(cb);
          return () => {
            handlers.get(event)?.delete(cb);
          };
        },
        async ready() {
          const bars = await feed.load({ symbol: opts.symbol, timeframe: opts.timeframe });
          if (shouldUnresolve) {
            for (const cb of handlers.get('data:unresolved') ?? []) {
              cb({ symbol: opts.symbol, providers: [] });
            }
          }
          for (const cb of handlers.get('load:end') ?? []) {
            cb({ symbol: opts.symbol, timeframe: opts.timeframe, bars: bars.length });
          }
        },
        resize() {
          mockResizeCount += 1;
        },
        setTheme() {
          mockSetThemeCount += 1;
        },
        destroy() {
          mockDestroyCount += 1;
        },
      } as never;
    },
  };

  const prepared = validateAndPrepareVelaDataset(makeHandoff());
  const visual = extractVelaVisualOptions(DEFAULT_CHART_SETTINGS, 'candles', prepared.hasVolume);
  const abort1 = new AbortController();

  // Start mounting while container has 0x0 size — Vela must NOT initialize yet
  const pendingMount = mountVelaChart(
    fakeContainer,
    prepared,
    visual,
    abort1.signal,
    controllerDeps
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(eventsLog.some((e) => e.startsWith('create:')), false);

  // Container receives valid layout dimensions -> mounts & finishes ready()
  containerWidth = 1024;
  containerHeight = 640;
  resizeTrigger?.(1024, 640);
  const handle = await pendingMount;
  assert.equal(mockResizeCount, 1);
  assert.ok(eventsLog.includes('defaults:false'));
  assert.ok(eventsLog.includes('create:EURUSD:5m'));

  // Subsequent container resize forwards to Vela
  resizeTrigger?.(800, 500);
  assert.equal(mockResizeCount, 2);

  // Live theme update works without re-creating instance
  handle.applyVisualOptions(visual);
  assert.equal(mockSetThemeCount, 1);

  // Cleanup destroys instance & unobserves ResizeObserver
  handle.destroy();
  assert.equal(mockDestroyCount, 1);
  assert.ok(eventsLog.includes('resize:unobserve'));

  // Failure path destroys partially created Vela instance and throws clear error
  shouldUnresolve = true;
  await assert.rejects(
    mountVelaChart(fakeContainer, prepared, visual, new AbortController().signal, controllerDeps),
    /could not resolve dataset/
  );
  assert.equal(mockDestroyCount, 2);
});

test('VelaChartCanvas renders chart container + error retry without placeholder; VelaBridgeWizardModal & ChartingWorkspacePage preserve layout and omit Data Ready screens', () => {
  const { VelaChartCanvas } = loadTsxComponent<{
    VelaChartCanvas: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/layout/VelaChartCanvas.tsx');
  const { ChartingWorkspacePage } = loadTsxComponent<{
    ChartingWorkspacePage: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/ChartingWorkspacePage.tsx');

  // 1. Valid dataset handoff immediately displays Vela's loading overlay while chart initializes
  const validLoadingHtml = renderToStaticMarkup(
    React.createElement(VelaChartCanvas, {
      slot: { id: 0, symbol: 'EURUSD', timeframe: '5m', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      datasetHandoff: makeHandoff(),
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(validLoadingHtml, /data-testid="vela-chart-loading"/);
  assert.match(validLoadingHtml, /Initializing chart engine/);
  // Custom top-left badge card was removed in favor of Vela native Statusline
  assert.doesNotMatch(validLoadingHtml, />CANDLES</);

  // 2. Corrupt dataset renders clear chart-init error + Retry Chart Load without repeating MT5 import
  const badHandoff = makeHandoff({
    candles: [
      {
        open_time_ms: -5, // invalid negative timestamp
        open: 1.1,
        high: 1.2,
        low: 1.0,
        close: 1.15,
        tick_volume: 10,
        real_volume: null,
        spread: 4,
      },
    ],
    bar_count: 1,
  });
  const errCanvasHtml = renderToStaticMarkup(
    React.createElement(VelaChartCanvas, {
      slot: { id: 0, symbol: 'EURUSD', timeframe: '5m', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      datasetHandoff: badHandoff,
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(errCanvasHtml, /data-testid="vela-chart-error"/);
  assert.match(errCanvasHtml, /Retry Chart Load/);
  assert.doesNotMatch(errCanvasHtml, /Verified Dataset Ready/);

  // 3. Full ChartingWorkspacePage preserves surrounding toolbars/watchlist/footer + workspace-chart-area
  const workspaceHtml = renderToStaticMarkup(
    React.createElement(ChartingWorkspacePage, {
      onNavigateHome: () => {},
    })
  );
  assert.match(workspaceHtml, /data-testid="workspace-chart-area"/);
  assert.match(workspaceHtml, /data-testid="vela-drawing-toolbar"/);
  assert.match(workspaceHtml, /w-\[52px\]/);
  assert.match(workspaceHtml, /w-\[33px\] h-\[33px\]/);
  assert.match(workspaceHtml, /Watchlist/);
  assert.match(workspaceHtml, /No Market Data Imported Yet/);
  assert.doesNotMatch(workspaceHtml, /Verified Dataset Ready/);
  assert.doesNotMatch(workspaceHtml, /Data Ready — Done/);

  // 3b. Classic V1 Right Sidebar renders Watchlist items and segmented Object Tree / Data Window switcher
  const { VelaRightSidebar } = loadTsxComponent<{
    VelaRightSidebar: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/panels/VelaRightSidebar.tsx');
  const watchlistSidebarHtml = renderToStaticMarkup(
    React.createElement(VelaRightSidebar, {
      activeTab: 'watchlist',
      panelWidth: 290,
      objectTreeSubTab: 'objects',
      watchlistSymbols: [{ symbol: 'EURUSD', description: 'Euro', bid: '1.08500', ask: '1.08508', spread: 8 }],
      activeSymbol: 'EURUSD',
      activeTimeframe: '5m',
      timezone: 'exchange',
      onToggleTab: () => {},
      onResizeWidth: () => {},
      onSelectObjectSubTab: () => {},
      onOpenSymbolSearch: () => {},
      onRequestDeleteWatchlist: () => {},
    })
  );
  assert.match(watchlistSidebarHtml, /EURUSD/);
  assert.match(watchlistSidebarHtml, /1\.08500/);
  assert.match(watchlistSidebarHtml, /Remove EURUSD from watchlist/);

  const objectTreeSidebarHtml = renderToStaticMarkup(
    React.createElement(VelaRightSidebar, {
      activeTab: 'objectTree',
      panelWidth: 290,
      objectTreeSubTab: 'dataWindow',
      watchlistSymbols: [],
      activeSymbol: 'EURUSD',
      activeTimeframe: '5m',
      timezone: 'exchange',
      onToggleTab: () => {},
      onResizeWidth: () => {},
      onSelectObjectSubTab: () => {},
      onOpenSymbolSearch: () => {},
      onRequestDeleteWatchlist: () => {},
    })
  );
  assert.match(objectTreeSidebarHtml, /Object tree/);
  assert.match(objectTreeSidebarHtml, /Data window/);
  assert.match(objectTreeSidebarHtml, /Candle Info/);
  assert.match(objectTreeSidebarHtml, /Symbol Info/);

  // 4. DataManagementModal renders cleanly without crashing when open
  const { DataManagementModal } = loadTsxComponent<{
    DataManagementModal: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/modals/DataManagementModal.tsx');
  const dmHtml = renderToStaticMarkup(
    React.createElement(DataManagementModal, {
      isOpen: true,
      onClose: () => {},
    })
  );
  assert.match(dmHtml, /Storage &amp; Data Management|Storage & Data Management/);
  assert.match(dmHtml, /Factory Reset/);

  // 5. Phase 3B: Restoration loading overlay & recoverable error overlay inside VelaChartCanvas (no empty-state flash / no auto-import)
  const restoringHtml = renderToStaticMarkup(
    React.createElement(VelaChartCanvas, {
      slot: { id: 0, symbol: null, timeframe: '15m', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      restorationStatus: 'restoring',
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(restoringHtml, /data-testid="workspace-restoration-loading"/);
  assert.doesNotMatch(restoringHtml, /No Market Data Imported Yet/);

  const restoreErrorHtml = renderToStaticMarkup(
    React.createElement(VelaChartCanvas, {
      slot: { id: 0, symbol: null, timeframe: '15m', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      restorationStatus: 'error',
      restorationError: {
        code: 'MISSING_TIMEFRAME_PARTITION',
        message: sanitizeRestorationErrorMessage('MISSING_TIMEFRAME_PARTITION'),
        recoverable: true,
      },
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
      onOpenDataManagement: () => {},
      onRetryRestoration: () => {},
    })
  );
  assert.match(restoreErrorHtml, /data-testid="workspace-restoration-error"/);
  assert.match(restoreErrorHtml, /MISSING_TIMEFRAME_PARTITION/);
  assert.match(restoreErrorHtml, /Retry Restore/);
  assert.match(restoreErrorHtml, /Data Management/);
  assert.doesNotMatch(restoreErrorHtml, /No Market Data Imported Yet/);

  // 6. ChartingWorkspacePage wrapped in AppContext pre-restored state renders EURUSD M5 directly without Connect MT5 flash
  const sharedModCache = new Map<string, unknown>();
  const { ChartingWorkspacePage: SharedChartingWorkspacePage } = loadTsxComponent<{
    ChartingWorkspacePage: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/ChartingWorkspacePage.tsx', sharedModCache);
  const { AppContext } = loadTsxComponent<{
    AppContext: React.Context<Record<string, unknown> | null>;
  }>('../src/shell/useAppContext.ts', sharedModCache);
  const restoredHandoff = makeHandoff({ symbol: 'EURUSD', timeframe: '5m', bar_count: 2 });
  const restoredWorkspaceHtml = renderToStaticMarkup(
    React.createElement(
      AppContext.Provider,
      {
        value: {
          startupRestoration: {
            status: 'restored',
            result: {
              ok: true,
              status: 'restored',
              has_active_chart: true,
              handoff: restoredHandoff,
              layout: { layout_type: '1', sizes: {} },
              chart_config: { slot_index: 0, chart_style: 'candles', sync: { crosshair: true } },
              account_symbols: [{ name: 'EURUSD', category: 'Forex', digits: 5 }],
            },
          },
          invalidateStartupRestoration: () => {},
        },
      },
      React.createElement(SharedChartingWorkspacePage, {
        onNavigateHome: () => {},
      })
    )
  );
  assert.match(restoredWorkspaceHtml, /data-testid="vela-chart-container"/);
  assert.match(restoredWorkspaceHtml, /data-symbol="EURUSD"/);
  assert.match(restoredWorkspaceHtml, /data-timeframe="5m"/);
  assert.doesNotMatch(restoredWorkspaceHtml, /No Market Data Imported Yet/);
  assert.doesNotMatch(restoredWorkspaceHtml, /MetaTrader 5 Discovery/);
});

test('Phase 3B applyRestorationResultToWorkspaceState handles restored, empty, and all error categories cleanly', () => {
  const { DEFAULT_SLOTS, DEFAULT_SYNC_OPTIONS } = loadTsxComponent<{
    DEFAULT_SLOTS: Array<{ id: number; symbol: string | null; timeframe: string; chartStyle: 'candles' }>;
    DEFAULT_SYNC_OPTIONS: Record<string, boolean>;
  }>('../src/features/charting-workspace/state/workspaceDefaults.ts');

  const base = {
    slots: DEFAULT_SLOTS,
    activeSlotIndex: 0,
    sync: DEFAULT_SYNC_OPTIONS as never,
    symbolCatalog: { connected: false, symbols: [] as Mt5SymbolMetadata[] },
    importedDatasets: {},
  };

  const handoff = makeHandoff({ symbol: 'EURUSD', timeframe: '5m' });
  const restoredRes: ActiveChartRestorationResult = {
    ok: true,
    status: 'restored',
    has_active_chart: true,
    handoff,
    layout: { layout_type: '2v', sizes: { '2v': [60, 40] } },
    chart_config: { slot_index: 0, chart_style: 'candles', sync: { crosshair: true, symbol: false } },
    account_symbols: [
      { name: 'EURUSD', category: 'Forex', digits: 5 },
      { name: 'EURUSD.raw', category: 'Forex', digits: 5 },
    ],
  };

  const applied = applyRestorationResultToWorkspaceState(base, restoredRes);
  assert.equal(applied.status, 'restored');
  assert.equal(applied.layoutType, '2v');
  assert.deepEqual(applied.layoutSizes, { '2v': [60, 40] });
  assert.equal(applied.next.slots[0].symbol, 'EURUSD');
  assert.equal(applied.next.slots[0].timeframe, '5m');
  assert.equal(applied.next.symbolCatalog.connected, false);
  assert.equal(applied.next.symbolCatalog.symbols.length, 2);

  // Verify defensive slot bounding:
  // If restored chart config specifies slot_index: 2 but layout is '1' (single chart),
  // it must be clamped to slot 0 and populated into slots[0].
  const outOfBoundsRes: ActiveChartRestorationResult = {
    ok: true,
    status: 'restored',
    has_active_chart: true,
    handoff,
    layout: { layout_type: '1' },
    chart_config: { slot_index: 2, chart_style: 'candles' },
  };
  const clampedApplied = applyRestorationResultToWorkspaceState(base, outOfBoundsRes);
  assert.equal(clampedApplied.status, 'restored');
  assert.equal(clampedApplied.activeSlotIndex, 0);
  assert.equal(clampedApplied.next.slots[0].symbol, 'EURUSD');
  assert.equal(clampedApplied.next.slots[0].timeframe, '5m');

  const emptyApplied = applyRestorationResultToWorkspaceState(base, {
    ok: true,
    status: 'empty',
    has_active_chart: false,
    handoff: null,
  });
  assert.equal(emptyApplied.status, 'empty');

  for (const code of [
    'DATABASE_MIGRATION_REQUIRED',
    'INCOMPATIBLE_SCHEMA',
    'DATABASE_CORRUPTED',
    'MISSING_ACCOUNT_DATABASE',
    'MISSING_TIMEFRAME_PARTITION',
    'MISSING_SYMBOL',
    'MISSING_COVERAGE_REGISTRY',
    'INVALID_OHLCV_DATA',
  ]) {
    const errApplied = applyRestorationResultToWorkspaceState(base, {
      ok: false,
      status: 'error',
      error_code: code,
      error_message: 'raw internal error C:\\secret\\path',
      recoverable: true,
    });
    assert.equal(errApplied.status, 'error');
    assert.equal(errApplied.errorCode, code);
    assert.ok(errApplied.errorMessage && !errApplied.errorMessage.includes('C:\\secret\\path'));
  }
});

test('velaDatasetAdapter converts naive MT5 broker time to True UTC matching TradingView and Broker clocks', async () => {
  // User candle:
  // Broker server time: 20 Nov 2026 23:43:00 (1795218180000)
  // Broker timezone: Europe/Athens (EET in winter: UTC+2)
  const brokerCandleTime = 1795218180000;
  const handoff = makeHandoff({
    candles: [
      {
        open_time_ms: brokerCandleTime,
        open: 1.085,
        high: 1.086,
        low: 1.084,
        close: 1.0855,
        tick_volume: 50,
        real_volume: null,
        spread: 5,
      },
    ],
    bar_count: 1,
  });

  const prepared = validateAndPrepareVelaDataset(handoff, 'Europe/Athens');
  // True UTC: 20 Nov 2026 21:43:00 (1795210980000)
  assert.equal(prepared.bars[0].time, 1795210980000);

  // When formatted in IST (Asia/Kolkata):
  const istFormatted = formatTimestampInTimezone(prepared.bars[0].time, 'Asia/Kolkata', '12h');
  // Must be 21 Nov 2026, 03:13 am (matches TradingView!)
  assert.ok(istFormatted.includes('03:13'), `Expected 03:13 in IST, got ${istFormatted}`);

  // When formatted in Broker Time (Europe/Athens):
  const brokerFormatted = formatTimestampInTimezone(prepared.bars[0].time, 'Europe/Athens', '24h');
  // Must be 20 Nov 2026, 23:43 (matches MT5 Broker!)
  assert.ok(brokerFormatted.includes('23:43'), `Expected 23:43 in Athens, got ${brokerFormatted}`);
});
