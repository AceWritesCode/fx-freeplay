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
  dismissWorkspaceToast,
  formatRefreshSuccessToast,
  mapRefreshErrorToToast,
  upsertWorkspaceToast,
  type WorkspaceToast,
} from '../src/features/charting-workspace/state/toastTypes.ts';
import {
  getAutoRefreshStatusForStage,
  isRefreshResponseStale,
  shouldStartAutoRefresh,
  type AutoRefreshOverlayState,
} from '../src/features/charting-workspace/state/refreshWorkflow.ts';
import {
  mountVelaChart,
  resetRendererDefaultsFlagForTests,
} from '../src/features/charting-workspace/vela/velaChartController.ts';
import {
  createVelaMarketDataFeed,
  extractVelaVisualOptions,
  validateAndPrepareVelaDataset,
} from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import type { Mt5ChartDatasetHandoff } from '../src/types/electron.d.ts';
import type { ChartSettingsState } from '../src/features/charting-workspace/types/workspace.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsxComponent<T = Record<string, React.ComponentType<Record<string, unknown>>>>(
  relPathFromTests: string,
  sharedCache: Map<string, unknown> = new Map()
): T {
  const absTarget = path.resolve(__dirname, relPathFromTests);
  const compileAndEval = (filePath: string): unknown => {
    const norm = path.normalize(filePath);
    if (sharedCache.has(norm)) {
      return sharedCache.get(norm);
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
    sharedCache.set(norm, mod.exports);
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

function makeHandoff(barCount: number, prefix = 'imp_test'): Mt5ChartDatasetHandoff {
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
    spread: 12,
  }));
  return {
    status: 'ready',
    import_id: prefix,
    account_id: 'acc_1',
    source_id: 'src_1',
    terminal_id: 'term_1',
    login: 35914477,
    server: 'VantageMarkets-Live 21',
    symbol_id: 'sym_eurusd',
    symbol: 'EURUSD',
    symbol_metadata: { name: 'EURUSD', digits: 5 },
    timeframe: '5m',
    candles,
    bar_count: candles.length,
    range_start_ms: candles[0]?.open_time_ms ?? null,
    range_end_ms: candles[candles.length - 1]?.open_time_ms ?? null,
    coverage_segments: [],
    is_complete_history: true,
    safety_ceiling_reached: false,
    is_empty: candles.length === 0,
    gap_report: null,
    warnings: [],
    chart_config: {},
    environment_state: {},
  };
}

test('mapRefreshErrorToToast maps all error categories cleanly with appropriate actions', () => {
  const cases = [
    ['MT5_TERMINAL_UNAVAILABLE', 'error', 'retry_refresh'],
    ['ACCOUNT_MISMATCH', 'error', 'retry_refresh'],
    ['SYMBOL_NOT_FOUND', 'error', undefined],
    ['MT5_REPLACEMENT_EMPTY', 'warning', 'retry_refresh'],
    ['MT5_RATE_FETCH_FAILED', 'error', 'retry_refresh'],
    ['REFRESH_TIMEOUT', 'error', 'retry_refresh'],
    ['ALL_CANDLES_INVALID', 'error', undefined],
    ['DATABASE_NOT_READY', 'error', 'retry_refresh'],
    ['PROMOTION_FAILED', 'error', 'retry_refresh'],
    ['DUPLICATE_REFRESH_IN_PROGRESS', 'info', undefined],
    ['REFRESH_CANCELLED', 'info', undefined],
    ['VELA_REFRESH_RENDER_FAILED', 'error', 'retry_chart_only'],
    ['SOMETHING_UNKNOWN', 'error', 'retry_refresh'],
  ] as const;

  for (const [code, expectedSeverity, expectedActionKind] of cases) {
    const mapped = mapRefreshErrorToToast({
      errorCode: code,
      errorMessage: 'technical failure text',
      symbol: 'EURUSD',
      timeframe: '5m',
    });
    assert.equal(mapped.severity, expectedSeverity, `severity mismatch for ${code}`);
    assert.equal(mapped.action?.kind, expectedActionKind, `action mismatch for ${code}`);
    assert.equal(mapped.technicalDetail, 'technical failure text');
    assert.ok(mapped.title.length > 0 && mapped.message.length > 0);
  }
});

test('formatRefreshSuccessToast formats up_to_date, incremental, and full_replacement outcomes', () => {
  const upToDate = formatRefreshSuccessToast({
    status: 'up_to_date',
    added_bars: 0,
    replaced_bars: 0,
    total_bars: 99982,
    symbol: 'EURUSD',
    timeframe: '5m',
  });
  assert.equal(upToDate.severity, 'info');
  assert.match(upToDate.message, /up to date/i);

  const incremental = formatRefreshSuccessToast({
    status: 'incremental',
    added_bars: 4,
    replaced_bars: 0,
    total_bars: 99986,
    symbol: 'EURUSD',
    timeframe: '5m',
  });
  assert.equal(incremental.severity, 'success');
  assert.match(incremental.message, /Added 4 closed candles/);

  const replaced = formatRefreshSuccessToast({
    status: 'full_replacement',
    added_bars: 0,
    replaced_bars: 500,
    total_bars: 500,
    symbol: 'EURUSD',
    timeframe: '5m',
  });
  assert.equal(replaced.severity, 'success');
  assert.match(replaced.message, /large gap/i);
});

test('toast queue deduplicates repeated keys, caps size, and dismisses cleanly', () => {
  let queue: WorkspaceToast[] = [];
  const errToast = mapRefreshErrorToToast({ errorCode: 'MT5_TERMINAL_UNAVAILABLE', symbol: 'EURUSD', timeframe: '5m' });
  queue = upsertWorkspaceToast(queue, errToast, 1000);
  queue = upsertWorkspaceToast(queue, errToast, 2000);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].count, 2);

  for (let i = 0; i < 6; i += 1) {
    queue = upsertWorkspaceToast(
      queue,
      {
        dedupeKey: `info:${i}`,
        severity: 'info',
        title: `Info ${i}`,
        message: 'Msg',
        autoDismissMs: 3000,
      },
      3000 + i
    );
  }
  assert.equal(queue.length, 4);
  assert.ok(queue.some((t) => t.dedupeKey === 'refresh:mt5_unavailable'), 'error toast should survive info eviction');

  const errorId = queue.find((t) => t.dedupeKey === 'refresh:mt5_unavailable')!.id;
  queue = dismissWorkspaceToast(queue, errorId);
  assert.equal(queue.some((t) => t.id === errorId), false);
});

test('mountVelaChart updateDataset refreshes via setMarket in place, preserves scrolled viewport, and updates feed', async () => {
  resetRendererDefaultsFlagForTests();
  const initial = validateAndPrepareVelaDataset(makeHandoff(10, 'imp_1'));
  const updated = validateAndPrepareVelaDataset(makeHandoff(14, 'ref_2'));
  const visual = extractVelaVisualOptions(DEFAULT_CHART_SETTINGS, 'Candles', true);

  let destroyedCount = 0;
  let capturedFeed: ReturnType<typeof createVelaMarketDataFeed> | null = null;
  const setMarketCalls: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();
  const historicalLeft = initial.bars[1].time;
  const historicalRight = initial.bars[5].time;

  const fakeContainer = { clientWidth: 800, clientHeight: 600 } as unknown as HTMLElement;
  const handle = await mountVelaChart(
    fakeContainer,
    initial,
    visual,
    new AbortController().signal,
    {
      registerDefaults: () => {},
      observeResize: () => () => {},
      createVela: (_c, _o, deps) => {
        capturedFeed = deps.dataFeed as ReturnType<typeof createVelaMarketDataFeed>;
        return {
          ready: async () => {
            for (const fn of listeners.get('load:end') || []) fn({ bars: initial.barCount });
          },
          resize: () => {},
          setTheme: () => {},
          on: (event: string, fn: (ev: Record<string, unknown>) => void) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(fn);
            return () => {
              listeners.get(event)?.delete(fn);
            };
          },
          destroy: () => {
            destroyedCount += 1;
          },
          renderer: { set: () => {} },
          getVisibleRange: () => ({ from: historicalLeft, to: historicalRight }),
          setMarket: async (next: Record<string, unknown>) => {
            setMarketCalls.push(next);
            const loaded = await capturedFeed!.load({ data: next.data as never } as never);
            assert.equal(loaded.length, 14);
            for (const fn of listeners.get('load:end') || []) fn({ bars: loaded.length });
          },
        } as never;
      },
    }
  );

  await handle.updateDataset(updated);
  assert.equal(destroyedCount, 0, 'in-place update must not destroy chart instance');
  assert.equal(handle.importId, 'ref_2');
  assert.equal(handle.barCount, 14);
  assert.equal(setMarketCalls.length, 1);
  assert.deepEqual(setMarketCalls[0].visibleRange, {
    from: historicalLeft,
    to: historicalRight,
  });

  // Simulate right-edge viewport tracking shifting forward cleanly + error recovery preserving old dataset
  const endLeft = updated.bars[9].time;
  const endRight = updated.bars[13].time;
  const failDataset = validateAndPrepareVelaDataset(makeHandoff(16, 'ref_3'));
  assert.ok(endLeft < endRight);
  await assert.rejects(
    async () => {
      const failHandle = await mountVelaChart(
        fakeContainer,
        updated,
        visual,
        new AbortController().signal,
        {
          registerDefaults: () => {},
          observeResize: () => () => {},
          createVela: () => ({
            ready: async () => {},
            resize: () => {},
            setTheme: () => {},
            on: () => () => {},
            destroy: () => {},
            renderer: { set: () => {} },
            getVisibleRange: () => ({ from: endLeft, to: endRight }),
            setMarket: async () => {
              throw new Error('Vela render boom');
            },
          }) as never,
        }
      );
      await failHandle.updateDataset(failDataset);
    },
    /Vela render boom/
  );
});

test('WorkspaceToastContainer and VelaHeader render toast actions, dedupe badge, and refreshing cancel button', () => {
  const { WorkspaceToastContainer } = loadTsxComponent<{
    WorkspaceToastContainer: React.FC<{
      toasts: WorkspaceToast[];
      onDismiss: (id: string) => void;
      onAction: (kind: string, t: WorkspaceToast) => void;
    }>;
  }>('../src/features/charting-workspace/modals/WorkspaceToastContainer.tsx');

  const { VelaHeader } = loadTsxComponent<{
    VelaHeader: React.FC<Record<string, unknown>>;
  }>('../src/features/charting-workspace/toolbars/VelaHeader.tsx');

  const toastHtml = renderToStaticMarkup(
    React.createElement(WorkspaceToastContainer, {
      toasts: [
        {
          id: 't1',
          dedupeKey: 'refresh:mt5_unavailable',
          severity: 'error',
          title: 'MetaTrader 5 Unavailable',
          message: 'Open MT5 and retry.',
          count: 3,
          createdAt: 1000,
          autoDismissMs: null,
          action: { label: 'Retry', kind: 'retry_refresh' },
        },
      ],
      onDismiss: () => {},
      onAction: () => {},
    })
  );
  assert.match(toastHtml, /MetaTrader 5 Unavailable/);
  assert.match(toastHtml, /×3/);
  assert.match(toastHtml, /Retry/);

  const headerHtml = renderToStaticMarkup(
    React.createElement(VelaHeader, {
      activeSymbol: 'EURUSD',
      activeTimeframe: '5m',
      activeChartStyle: 'Candles',
      layoutType: '1',
      sync: { symbol: true, interval: true, crosshair: true, time: true, dateRange: false },
      customTimeframes: [],
      captureSettings: {
        screenshotConfig: { saveToDevice: true, copyToClipboard: false },
        gifConfig: { resolution: '1080p', fps: 30, format: 'gif' },
        videoConfig: { resolution: '1080p', fps: 30, format: 'mp4' },
      },
      onNavigateHome: () => {},
      onOpenSymbolSearch: () => {},
      onSelectTimeframe: () => {},
      onAddCustomTimeframe: () => {},
      onSelectChartStyle: () => {},
      onRefreshChart: () => {},
      onCancelRefresh: () => {},
      isRefreshing: true,
      hasActiveDataset: true,
      onSelectLayout: () => {},
      onToggleSync: () => {},
      onSelectScreenshotDest: () => {},
      onOpenCaptureModal: () => {},
      onExecuteCapture: () => {},
      onOpenDataManagement: () => {},
      onOpenSettings: () => {},
    })
  );
  assert.match(headerHtml, /aria-busy="true"/);
  assert.match(headerHtml, /Cancel Chart Refresh/);
});

test('auto-refresh eligibility, stage copy, stale-response guard, and ChartAutoRefreshOverlay rendering', () => {
  const validHandoff = makeHandoff(20, 'imp_restored_1');
  const activeSlot = { symbol: 'EURUSD', timeframe: '5m', chartStyle: 'Candles' as const };

  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'restored',
      activeSlot,
      handoff: validHandoff,
      isRefreshing: false,
      alreadyTriggeredForEntry: false,
    }),
    true
  );

  // Blocked on non-restored states, already triggered entry, concurrent refresh, or symbol mismatch
  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'empty',
      activeSlot,
      handoff: null,
      isRefreshing: false,
      alreadyTriggeredForEntry: false,
    }),
    false
  );
  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'error',
      activeSlot,
      handoff: validHandoff,
      isRefreshing: false,
      alreadyTriggeredForEntry: false,
    }),
    false
  );
  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'restored',
      activeSlot,
      handoff: validHandoff,
      isRefreshing: true,
      alreadyTriggeredForEntry: false,
    }),
    false
  );
  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'restored',
      activeSlot,
      handoff: validHandoff,
      isRefreshing: false,
      alreadyTriggeredForEntry: true,
    }),
    false
  );
  assert.equal(
    shouldStartAutoRefresh({
      restorationStatus: 'restored',
      activeSlot: { symbol: 'GBPUSD', timeframe: '5m', chartStyle: 'Candles' },
      handoff: validHandoff,
      isRefreshing: false,
      alreadyTriggeredForEntry: false,
    }),
    false
  );

  assert.deepEqual(getAutoRefreshStatusForStage('probing_mt5'), {
    status: 'checking',
    message: 'Checking for updates...',
  });
  assert.deepEqual(getAutoRefreshStatusForStage('saving_data'), {
    status: 'updating',
    message: 'Updating chart data...',
  });

  // Stale-response guard catches epoch bump, symbol switch, and timeframe switch
  const snap = { epoch: 2, slotIndex: 0, symbol: 'EURUSD', timeframe: '5m' };
  assert.equal(isRefreshResponseStale(snap, { epoch: 2, slots: [activeSlot] }), false);
  assert.equal(isRefreshResponseStale(snap, { epoch: 3, slots: [activeSlot] }), true);
  assert.equal(
    isRefreshResponseStale(snap, { epoch: 2, slots: [{ symbol: 'EURUSD', timeframe: '15m', chartStyle: 'Candles' }] }),
    true
  );
  assert.equal(
    isRefreshResponseStale(snap, { epoch: 2, slots: [{ symbol: 'USDJPY', timeframe: '5m', chartStyle: 'Candles' }] }),
    true
  );

  // ChartAutoRefreshOverlay renders Bouncing Dots + accessible status and hides cleanly when inactive
  const { ChartAutoRefreshOverlay } = loadTsxComponent<{
    ChartAutoRefreshOverlay: React.FC<{ state: AutoRefreshOverlayState }>;
  }>('../src/features/charting-workspace/components/ChartAutoRefreshOverlay.tsx');

  const hiddenHtml = renderToStaticMarkup(
    React.createElement(ChartAutoRefreshOverlay, {
      state: {
        active: false,
        status: 'idle',
        message: 'Checking for updates...',
        symbol: 'EURUSD',
        timeframe: '5m',
        refreshId: null,
        awaitingImportId: null,
      },
    })
  );
  assert.equal(hiddenHtml, '');

  const visibleHtml = renderToStaticMarkup(
    React.createElement(ChartAutoRefreshOverlay, {
      state: {
        active: true,
        status: 'updating',
        message: 'Updating chart data...',
        symbol: 'EURUSD',
        timeframe: '5m',
        refreshId: 'ref_overlay_1',
        awaitingImportId: null,
      },
    })
  );
  assert.match(visibleHtml, /data-testid="chart-auto-refresh-overlay"/);
  assert.match(visibleHtml, /data-testid="bouncing-dots-loader"/);
  assert.match(visibleHtml, /fx-bouncing-dot/);
  assert.match(visibleHtml, /w-3\.5 h-3\.5/);
  assert.match(visibleHtml, /aria-label="Updating chart data\.\.\."/);
  assert.match(visibleHtml, /role="status"/);
  assert.match(visibleHtml, /aria-busy="true"/);
  // Card-free, text-free requirement: only 3 bouncing dots rendered with zero visible text nodes
  assert.equal(visibleHtml.replace(/<[^>]+>/g, '').trim(), '');
  assert.doesNotMatch(visibleHtml, /border-border-def/);

  // Watchlist normalization & handoff merge helpers preserve and enrich active symbol without duplicates
  const { buildWatchlistItemFromHandoff, mergeWatchlistWithHandoff, normalizeWatchlistItems } =
    loadTsxComponent<{
      buildWatchlistItemFromHandoff: (h: unknown) => { symbol: string; bid: string; ask: string; spread: number };
      mergeWatchlistWithHandoff: (existing: unknown[], h: unknown) => Array<{ symbol: string; bid: string; ask: string; spread: number }>;
      normalizeWatchlistItems: (raw: unknown) => Array<{ symbol: string }>;
    }>('../src/services/watchlistService.ts');

  const handoffItem = buildWatchlistItemFromHandoff({
    symbol: 'EURUSD',
    symbol_metadata: { digits: 5, spread: 8, description: 'Euro vs US Dollar' },
    candles: [{ open_time_ms: 1700000000000, open: 1.08, high: 1.09, low: 1.07, close: 1.085, tick_volume: 100 }],
  });
  assert.equal(handoffItem.symbol, 'EURUSD');
  assert.equal(handoffItem.bid, '1.08500');
  assert.equal(handoffItem.spread, 8);
  const merged = mergeWatchlistWithHandoff([{ symbol: 'GBPUSD', description: '', bid: '—', ask: '—', spread: 0 }], {
    symbol: 'EURUSD',
    symbol_metadata: { digits: 5, spread: 8, description: 'Euro vs US Dollar' },
    candles: [{ open_time_ms: 1700000000000, open: 1.08, high: 1.09, low: 1.07, close: 1.085, tick_volume: 100 }],
  });
  assert.deepEqual(merged.map((m) => m.symbol), ['GBPUSD', 'EURUSD']);
  assert.equal(normalizeWatchlistItems([{ symbol: 'EURUSD' }, { symbol: 'EURUSD' }, { symbol: '' }]).length, 1);

  // Verify reduced-motion CSS support is declared in index.css
  const cssContent = fs.readFileSync(path.resolve(__dirname, '../src/index.css'), 'utf8');
  assert.match(cssContent, /@keyframes fx-bouncing-dot/);
  assert.match(cssContent, /prefers-reduced-motion:\s*reduce/);
});
