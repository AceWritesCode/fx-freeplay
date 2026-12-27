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
  applyHandoffToWorkspaceState,
  applyProgressEventUpdate,
  buildValidatedImportRequest,
  evaluateImportReadiness,
  executeImportWorkflow,
  formatUtcTimestamp,
  sanitizeUserErrorMessage,
  toMt5SymbolMetadata,
  validateChartDatasetHandoff,
} from '../src/features/charting-workspace/import/importWizardLogic.ts';
import type { Mt5ChartDatasetHandoff, Mt5ImportProgressEvent, Mt5ImportResult } from '../src/types/electron.d.ts';
import type { Mt5AccountRecord, Mt5ActiveChartDetectionResult, Mt5TerminalInstance } from '../src/features/mt5-discovery/types.ts';
import type { ChartSettingsState, ChartSlotState, SyncOptions } from '../src/features/charting-workspace/types/workspace.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

/**
 * Loads a real .tsx React component cleanly in Node using TypeScript's own
 * compiler so we verify genuine SSR DOM markup without needing a bundler.
 */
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
      if (spec.startsWith('@v2/')) {
        let resolved = path.resolve(__dirname, '../src', spec.slice(4));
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

    const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', out.outputText);
    fn(localRequire, mod, mod.exports, norm, path.dirname(norm));
    loadedCache.set(norm, mod.exports);
    return mod.exports;
  };

  return compileAndEval(absTarget) as T;
}

const {
  DEFAULT_CHART_SETTINGS,
  DEFAULT_SLOTS,
  DEFAULT_SYNC_OPTIONS,
} = loadTsxComponent<{
  DEFAULT_CHART_SETTINGS: ChartSettingsState;
  DEFAULT_SLOTS: ChartSlotState[];
  DEFAULT_SYNC_OPTIONS: SyncOptions;
}>('../src/features/charting-workspace/state/workspaceDefaults.ts');

const SAMPLE_TERMINAL: Mt5TerminalInstance = {
  id: 'term_1',
  name: 'MetaTrader 5',
  installation_name: 'Broker MT5',
  install_dir: 'C:\\Program Files\\MetaTrader 5',
  exe_path: 'C:\\Program Files\\MetaTrader 5\\terminal64.exe',
  data_path: 'C:\\Users\\Test\\AppData\\Roaming\\MetaQuotes\\Terminal\\ABC',
  is_portable: false,
  is_running: true,
  pids: [1024],
  profile_index: 0,
  sources: ['registry'],
};

const SAMPLE_ACCOUNT: Mt5AccountRecord = {
  login: 123456,
  server: 'Demo-Server',
  company: 'Demo Broker',
  name: 'Tester',
  currency: 'USD',
  leverage: 100,
  trade_mode: 'Demo',
  is_connected: true,
  is_authenticated: true,
  source: 'live_mt5_api',
};

const SAMPLE_CHART_OK: Mt5ActiveChartDetectionResult = {
  detected: true,
  status: 'detected',
  account_disconnected: false,
  method: 'window_title',
  reason: null,
  chart: { symbol: 'EURUSD.raw', timeframe: 'H1' },
};

const SAMPLE_HANDOFF: Mt5ChartDatasetHandoff = {
  status: 'ready',
  import_id: 'imp_sample_1',
  account_id: 'acct_1',
  source_id: 'src_1',
  terminal_id: 'term_abc',
  login: 123456,
  server: 'Demo-Server',
  symbol_id: 'sym_eu',
  symbol: 'EURUSD.raw',
  symbol_metadata: {
    digits: 5,
    point: 0.00001,
    spread: 4,
    currency_base: 'EUR',
    currency_profit: 'USD',
    raw: {
      category: 'Forex',
      sub_category: 'Majors',
      description: 'Euro vs US Dollar Raw',
    },
  },
  timeframe: '1h',
  candles: [
    {
      open_time_ms: 1700000000000,
      open: 1.1,
      high: 1.11,
      low: 1.09,
      close: 1.105,
      tick_volume: 100,
      real_volume: 0,
      spread: 4,
    },
  ],
  bar_count: 1,
  range_start_ms: 1700000000000,
  range_end_ms: 1700000000000,
  coverage_segments: [],
  is_complete_history: true,
  safety_ceiling_reached: false,
  is_empty: false,
  gap_report: null,
  warnings: [],
  chart_config: { chart_id: 'cht_1' },
  environment_state: { active_chart_id: 'cht_1' },
};

test('evaluateImportReadiness enforces terminal, verified connected account, active chart, exact symbol, and valid timeframe', () => {
  // 1. Missing terminal
  assert.equal(
    evaluateImportReadiness({
      selectedTerminal: null,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
      isBusy: false,
      isImporting: false,
      hasCompletedImport: false,
    }).canImport,
    false
  );

  // 2. Unverified / disconnected account
  assert.equal(
    evaluateImportReadiness({
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: { ...SAMPLE_ACCOUNT, is_authenticated: false },
      chartResult: SAMPLE_CHART_OK,
      isBusy: false,
      isImporting: false,
      hasCompletedImport: false,
    }).canImport,
    false
  );
  assert.equal(
    evaluateImportReadiness({
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: false,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
      isBusy: false,
      isImporting: false,
      hasCompletedImport: false,
    }).canImport,
    false
  );

  // 3. Failed active chart detection (strict active-chart rule)
  const failedChart = evaluateImportReadiness({
    selectedTerminal: SAMPLE_TERMINAL,
    terminalVerified: true,
    brokerConnected: true,
    selectedAccount: SAMPLE_ACCOUNT,
    chartResult: {
      detected: false,
      status: 'unavailable',
      reason: 'Open a chart in MT5 and click Refresh Detection.',
      chart: null,
    },
    isBusy: false,
    isImporting: false,
    hasCompletedImport: false,
  });
  assert.equal(failedChart.canImport, false);
  assert.match(failedChart.reason ?? '', /Refresh Detection/i);

  // 4. Unsupported / custom non-MT5-native timeframe
  const badTf = evaluateImportReadiness({
    selectedTerminal: SAMPLE_TERMINAL,
    terminalVerified: true,
    brokerConnected: true,
    selectedAccount: SAMPLE_ACCOUNT,
    chartResult: {
      detected: true,
      status: 'detected',
      reason: null,
      chart: { symbol: 'EURUSD.raw', timeframe: '45m' },
    },
    isBusy: false,
    isImporting: false,
    hasCompletedImport: false,
  });
  assert.equal(badTf.canImport, false);

  // 5. All requirements satisfied -> enabled with exact symbol & canonical timeframe ('H1' -> '1h')
  const { request, readiness } = buildValidatedImportRequest({
    selectedTerminal: SAMPLE_TERMINAL,
    terminalVerified: true,
    brokerConnected: true,
    selectedAccount: SAMPLE_ACCOUNT,
    chartResult: SAMPLE_CHART_OK,
  });
  assert.equal(readiness.canImport, true);
  assert.equal(readiness.exactSymbol, 'EURUSD.raw');
  assert.equal(readiness.canonicalTimeframe, '1h');
  assert.equal(request?.symbol, 'EURUSD.raw');
  assert.equal(request?.timeframe, '1h');
  assert.equal(request?.login, 123456);
});

test('executeImportWorkflow handles real progress filtering by import_id, unsubscribe cleanup, and handoff completion', async () => {
  const listeners = new Set<(ev: Mt5ImportProgressEvent) => void>();
  let unsubscribedCount = 0;
  let capturedReq: unknown = null;
  const progressSnapshots: Array<{ pct: number; stage: string; label: string }> = [];
  let capturedHandoff: Mt5ChartDatasetHandoff | null = null;

  const res = await executeImportWorkflow(
    {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
    },
    {
      mt5DataAPI: {
        importChartData: async (req) => {
          capturedReq = req;
          // Emit stale foreign event -> MUST be ignored!
          for (const fn of listeners) {
            fn({
              type: 'progress',
              import_id: 'imp_stale_other',
              stage: 'saving_data',
              percentage: 90,
              message: 'Foreign progress',
            });
          }
          // Emit real monotonic events + verify stream cap below 100% until resolved handoff
          for (const fn of listeners) {
            fn({
              type: 'progress',
              import_id: req.importId!,
              stage: 'requesting_history',
              percentage: 55,
              message: 'Fetching chunks...',
            });
            fn({
              type: 'progress',
              import_id: req.importId!,
              stage: 'verifying_data',
              percentage: 100,
              message: 'Checking readback...',
            });
          }
          return {
            type: 'success',
            ok: true,
            success: true,
            cancelled: false,
            import_id: req.importId!,
            handoff: SAMPLE_HANDOFF,
          };
        },
        onImportProgress: (cb) => {
          listeners.add(cb);
          return () => {
            listeners.delete(cb);
            unsubscribedCount += 1;
          };
        },
        cancelImport: async (id) => ({ ok: true, found: false, import_id: id }),
      },
      revalidateChart: async () => SAMPLE_CHART_OK,
      onProgressUpdate: (p) => {
        if (p) progressSnapshots.push({ pct: p.percentage, stage: p.stage, label: p.stageLabel });
      },
      onSuccessHandoff: (h) => {
        capturedHandoff = h;
      },
      onError: (m) => assert.fail(`Unexpected error: ${m}`),
      onCancelled: (m) => assert.fail(`Unexpected cancel: ${m}`),
      isDisposed: () => false,
    },
    { importId: 'imp_active_42' }
  );

  assert.equal(res.ok, true);
  assert.equal(res.outcome, 'success');
  assert.equal((capturedReq as { symbol: string; timeframe: string }).symbol, 'EURUSD.raw');
  assert.equal((capturedReq as { symbol: string; timeframe: string }).timeframe, '1h');

  // Foreign event ignored; stream holds at 99% until verified DB handoff resolves 100%
  assert.deepEqual(
    progressSnapshots.map((s) => s.pct),
    [0, 55, 99, 100]
  );
  assert.equal(capturedHandoff?.symbol, 'EURUSD.raw');
  assert.equal(listeners.size, 0);
  assert.equal(unsubscribedCount, 1);

  // Confirm monotonic progress helper rejects mismatched IDs directly
  const stayed = applyProgressEventUpdate(
    { importId: 'imp_1', stage: 'checking_account', stageLabel: 'Checking account information...', percentage: 20, message: 'ok' },
    { type: 'progress', import_id: 'imp_other', stage: 'saving_data', percentage: 90, message: 'bad' },
    'imp_1'
  );
  assert.equal(stayed?.percentage, 20);
});

test('executeImportWorkflow handles all failure categories safely without exposing raw paths/tracebacks or mutating handoff', async () => {
  const errorCodes = [
    'MT5_TERMINAL_DISCONNECTED',
    'MT5_ACCOUNT_MISMATCH',
    'SYMBOL_NOT_FOUND',
    'INVALID_TIMEFRAME',
    'DATABASE_INTEGRITY_FAILED',
    'MT5_CHUNK_RATES_FAILED',
    'ALL_CANDLES_INVALID',
    'MISSING_TERMINAL_RESULT',
    'READBACK_RANGE_VERIFICATION_FAILED',
  ];

  for (const code of errorCodes) {
    let seenErr = '';
    let seenHandoff: Mt5ChartDatasetHandoff | null = null;
    const outcome = await executeImportWorkflow(
      {
        selectedTerminal: SAMPLE_TERMINAL,
        terminalVerified: true,
        brokerConnected: true,
        selectedAccount: SAMPLE_ACCOUNT,
        chartResult: SAMPLE_CHART_OK,
      },
      {
        mt5DataAPI: {
          importChartData: async (req) =>
            ({
              type: 'error',
              ok: false,
              success: false,
              cancelled: false,
              import_id: req.importId,
              stage: 'saving_data',
              error_code: code,
              error_message: 'C:\\secret\\path\\db.sqlite traceback line 99',
              recoverable: true,
            }) as Mt5ImportResult,
          onImportProgress: () => () => {},
          cancelImport: async (id) => ({ ok: true, found: false, import_id: id }),
        },
        revalidateChart: async () => SAMPLE_CHART_OK,
        onProgressUpdate: () => {},
        onSuccessHandoff: (h) => {
          seenHandoff = h;
        },
        onError: (msg) => {
          seenErr = msg;
        },
        onCancelled: () => {},
        isDisposed: () => false,
      }
    );

    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcome, 'error');
    assert.equal(seenHandoff, null);
    assert.ok(seenErr.length > 10);
    assert.equal(seenErr.includes('C:\\secret\\path'), false);
  }

  // Active chart closed right before import revalidation fails cleanly BEFORE calling importChartData
  let backendCalled = false;
  let chartLostCode = '';
  await executeImportWorkflow(
    {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
    },
    {
      mt5DataAPI: {
        importChartData: async () => {
          backendCalled = true;
          throw new Error('Must not reach backend');
        },
        onImportProgress: () => () => {},
        cancelImport: async (id) => ({ ok: true, found: false, import_id: id }),
      },
      revalidateChart: async () => ({
        detected: false,
        status: 'unavailable',
        reason: 'Chart window was closed.',
        chart: null,
      }),
      onProgressUpdate: () => {},
      onSuccessHandoff: () => {},
      onError: (_msg, code) => {
        chartLostCode = code;
      },
      onCancelled: () => {},
      isDisposed: () => false,
    }
  );
  assert.equal(backendCalled, false);
  assert.equal(chartLostCode, 'ACTIVE_CHART_LOST');

  // Invalid handoff status fails safely
  let invalidHandoffCode = '';
  await executeImportWorkflow(
    {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
    },
    {
      mt5DataAPI: {
        importChartData: async (req) =>
          ({
            type: 'success',
            ok: true,
            success: true,
            cancelled: false,
            import_id: req.importId!,
            handoff: { ...SAMPLE_HANDOFF, status: 'broken' } as unknown as Mt5ChartDatasetHandoff,
          }) as Mt5ImportResult,
        onImportProgress: () => () => {},
        cancelImport: async (id) => ({ ok: true, found: false, import_id: id }),
      },
      revalidateChart: async () => SAMPLE_CHART_OK,
      onProgressUpdate: () => {},
      onSuccessHandoff: () => assert.fail('Must reject invalid handoff'),
      onError: (_msg, code) => {
        invalidHandoffCode = code;
      },
      onCancelled: () => {},
      isDisposed: () => false,
    }
  );
  assert.equal(invalidHandoffCode, 'INVALID_HANDOFF');

  // Fallback error path sanitization strips Windows & POSIX file paths
  assert.equal(
    sanitizeUserErrorMessage('CUSTOM_ERR', 'Failed opening C:\\Users\\Alice\\Data\\x.sqlite').includes('C:\\Users'),
    false
  );
});

test('executeImportWorkflow handles cancellation and unmount disposal safely', async () => {
  let cancelledMsg = '';
  let unsubscribed = false;

  const resCancel = await executeImportWorkflow(
    {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
    },
    {
      mt5DataAPI: {
        importChartData: async (req) => ({
          type: 'cancelled',
          ok: false,
          success: false,
          cancelled: true,
          import_id: req.importId!,
          stage: 'requesting_history',
          error_code: 'IMPORT_CANCELLED',
          error_message: 'Cancelled by user.',
          recoverable: true,
        }),
        onImportProgress: () => () => {
          unsubscribed = true;
        },
        cancelImport: async (id) => ({ ok: true, found: true, import_id: id }),
      },
      revalidateChart: async () => SAMPLE_CHART_OK,
      onProgressUpdate: () => {},
      onSuccessHandoff: () => assert.fail('Cancelled must not deliver handoff'),
      onError: () => assert.fail('Cancelled must not invoke onError'),
      onCancelled: (m) => {
        cancelledMsg = m;
      },
      isDisposed: () => false,
    }
  );
  assert.equal(resCancel.outcome, 'cancelled');
  assert.match(cancelledMsg, /cancelled safely/i);
  assert.equal(unsubscribed, true);

  // Unmount mid-import ignores late success & still unsubscribes
  let disposed = false;
  let unmountUnsubscribed = false;
  let mutatedAfterUnmount = false;

  const resDisposed = await executeImportWorkflow(
    {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
    },
    {
      mt5DataAPI: {
        importChartData: async (req) => {
          disposed = true;
          return {
            type: 'success',
            ok: true,
            success: true,
            cancelled: false,
            import_id: req.importId!,
            handoff: SAMPLE_HANDOFF,
          };
        },
        onImportProgress: () => () => {
          unmountUnsubscribed = true;
        },
        cancelImport: async (id) => ({ ok: true, found: false, import_id: id }),
      },
      revalidateChart: async () => SAMPLE_CHART_OK,
      onProgressUpdate: () => {
        if (disposed) mutatedAfterUnmount = true;
      },
      onSuccessHandoff: () => {
        mutatedAfterUnmount = true;
      },
      onError: () => {
        mutatedAfterUnmount = true;
      },
      onCancelled: () => {},
      isDisposed: () => disposed,
    }
  );

  assert.equal(resDisposed.outcome, 'cancelled');
  assert.equal(unmountUnsubscribed, true);
  assert.equal(mutatedAfterUnmount, false);
});

test('applyHandoffToWorkspaceState updates active slot, preserves dataset in memory, updates symbol catalog, and rejects invalid handoffs', () => {
  const initialState = {
    slots: DEFAULT_SLOTS.map((s) => ({ ...s })),
    activeSlotIndex: 0,
    sync: { ...DEFAULT_SYNC_OPTIONS },
    symbolCatalog: { connected: false, symbols: [] },
    importedDatasets: {},
  };

  // Invalid handoff leaves state completely unchanged
  const bad = applyHandoffToWorkspaceState(initialState, { status: 'error' });
  assert.equal(bad.applied, false);
  assert.equal(bad.next.slots[0].symbol, null);
  assert.equal(bad.next.symbolCatalog.connected, false);

  // Valid handoff updates active slot, preserves dataset, and populates SymbolSearchModal metadata
  const ok = applyHandoffToWorkspaceState(initialState, SAMPLE_HANDOFF);
  assert.equal(ok.applied, true);
  assert.equal(ok.next.slots[0].symbol, 'EURUSD.raw');
  assert.equal(ok.next.slots[0].timeframe, '1h');
  assert.equal(ok.next.symbolCatalog.connected, true);
  assert.equal(ok.next.symbolCatalog.symbols.length, 1);
  assert.equal(ok.next.symbolCatalog.symbols[0].name, 'EURUSD.raw');
  assert.equal(ok.next.symbolCatalog.symbols[0].category, 'Forex');
  assert.equal(validateChartDatasetHandoff(ok.next.importedDatasets['EURUSD.raw::1h']), true);
  assert.equal(toMt5SymbolMetadata(SAMPLE_HANDOFF).digits, 5);
});

test('Rendered React components enforce Import button state, progress/incomplete warnings, Data Ready confirmation, SymbolSearchModal, and EmptyChartCanvas handoff', () => {
  const { WizardStep4ConfirmationPanel } = loadTsxComponent<{
    WizardStep4ConfirmationPanel: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/import/WizardStep4ConfirmationPanel.tsx');
  const { Mt5ImportScreen } = loadTsxComponent<{
    Mt5ImportScreen: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/import/Mt5ImportScreen.tsx');
  const { EmptyChartCanvas } = loadTsxComponent<{
    EmptyChartCanvas: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/layout/EmptyChartCanvas.tsx');
  const { SymbolSearchModal } = loadTsxComponent<{
    SymbolSearchModal: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/modals/SymbolSearchModal.tsx');

  // 1. Step 4 with failed active chart -> Import disabled + Refresh Detection guidance, no inline progress bar
  const disabledHtml = renderToStaticMarkup(
    React.createElement(WizardStep4ConfirmationPanel, {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: { detected: false, status: 'unavailable', reason: null, chart: null },
      detectingChart: false,
      isAccountBusy: false,
      isImporting: false,
      onRefreshDetection: () => {},
      onStepBack: () => {},
      onStartImport: () => {},
    })
  );
  assert.match(disabledHtml, /disabled=""[^>]*>.*Import Chart Data|Import Chart Data/);
  assert.match(disabledHtml, /aria-disabled="true"/);
  assert.match(disabledHtml, /Refresh Detection/);
  assert.doesNotMatch(disabledHtml, /role="progressbar"/);

  // 2. Step 4 enabled when all verified -> Import enabled
  const enabledHtml = renderToStaticMarkup(
    React.createElement(WizardStep4ConfirmationPanel, {
      selectedTerminal: SAMPLE_TERMINAL,
      terminalVerified: true,
      brokerConnected: true,
      selectedAccount: SAMPLE_ACCOUNT,
      chartResult: SAMPLE_CHART_OK,
      detectingChart: false,
      isAccountBusy: false,
      isImporting: false,
      onRefreshDetection: () => {},
      onStepBack: () => {},
      onStartImport: () => {},
    })
  );
  assert.match(enabledHtml, /aria-disabled="false"/);
  assert.match(enabledHtml, /EURUSD\.raw/);

  // 3. Standalone Mt5ImportScreen during import -> Zero 4-step wizard chrome, progress bar, stage message, %, Cancel Import
  const importingHtml = renderToStaticMarkup(
    React.createElement(Mt5ImportScreen, {
      symbol: 'EURUSD.raw',
      timeframe: '1h',
      accountLogin: SAMPLE_ACCOUNT.login,
      accountServer: SAMPLE_ACCOUNT.server,
      isImporting: true,
      isCancelling: false,
      importProgress: {
        importId: 'imp_1',
        stage: 'saving_data',
        stageLabel: 'Saving data to databases...',
        percentage: 85,
        message: 'Promoting verified bars...',
        elapsed_ms: 3200,
      },
      importError: null,
      importCancelledMessage: null,
      onCancelImport: () => {},
      onRetryImport: () => {},
      onBackToConfirmation: () => {},
    })
  );
  assert.match(importingHtml, /data-testid="standalone-import-screen"/);
  assert.doesNotMatch(importingHtml, /fixed inset-0/);
  assert.doesNotMatch(importingHtml, /MetaTrader 5 Discovery/);
  assert.doesNotMatch(importingHtml, /System Prerequisites/);
  assert.doesNotMatch(importingHtml, /Data Ready — Done/);
  assert.doesNotMatch(importingHtml, /Data Ready — Import Verified/);
  assert.match(importingHtml, /Historical Market Data Import/);
  assert.match(importingHtml, /role="progressbar"/);
  assert.match(importingHtml, /85%/);
  assert.match(importingHtml, /Saving data to databases\.\.\./);
  assert.match(importingHtml, /Promoting verified bars\.\.\./);
  assert.match(importingHtml, /Cancel Import/);

  // 4. Standalone Mt5ImportScreen MT5 error state -> Retry Import + Back to Confirmation
  const errorHtml = renderToStaticMarkup(
    React.createElement(Mt5ImportScreen, {
      symbol: 'EURUSD.raw',
      timeframe: '1h',
      accountLogin: SAMPLE_ACCOUNT.login,
      accountServer: SAMPLE_ACCOUNT.server,
      isImporting: false,
      isCancelling: false,
      importProgress: null,
      importError: {
        code: 'IMPORT_STARTUP_TIMEOUT',
        message: 'MT5 import startup did not begin streaming within the expected startup window.',
      },
      importCancelledMessage: null,
      onCancelImport: () => {},
      onRetryImport: () => {},
      onBackToConfirmation: () => {},
    })
  );
  assert.match(errorHtml, /Historical Import Failed/);
  assert.match(errorHtml, /Retry Import/);
  assert.match(errorHtml, /Back to Confirmation/);

  // 5. Chart canvas renders empty state without dataset, mounts Vela container + loading animation immediately on valid dataset (no placeholder)
  assert.match(formatUtcTimestamp(SAMPLE_HANDOFF.range_start_ms!), /UTC/);
  const missingCanvasHtml = renderToStaticMarkup(
    React.createElement(EmptyChartCanvas, {
      slot: { id: 0, symbol: 'EURUSD.raw', timeframe: '1h', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      datasetHandoff: null,
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
      onResetView: () => {},
    })
  );
  assert.match(missingCanvasHtml, /No Market Data Imported Yet/);

  const readyCanvasHtml = renderToStaticMarkup(
    React.createElement(EmptyChartCanvas, {
      slot: { id: 0, symbol: 'EURUSD.raw', timeframe: '1h', chartStyle: 'candles' },
      slotIndex: 0,
      isActive: true,
      activeToolLabel: null,
      chartSettings: DEFAULT_CHART_SETTINGS,
      datasetHandoff: SAMPLE_HANDOFF,
      onSelectSlot: () => {},
      onNavigateHome: () => {},
      onOpenBridgeWizard: () => {},
      onResetView: () => {},
    })
  );
  assert.match(readyCanvasHtml, /data-testid="vela-chart-container"/);
  assert.match(readyCanvasHtml, /Initializing chart engine\.\.\./);
  assert.match(readyCanvasHtml, /EURUSD\.raw/);
  assert.doesNotMatch(readyCanvasHtml, /Verified Dataset Ready/);
  assert.doesNotMatch(readyCanvasHtml, /deferred to Phase 3/);

  // 6. SymbolSearchModal renders populated dynamic broker symbol catalog
  const symbolHtml = renderToStaticMarkup(
    React.createElement(SymbolSearchModal, {
      isOpen: true,
      symbols: [toMt5SymbolMetadata(SAMPLE_HANDOFF)],
      onClose: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(symbolHtml, /EURUSD\.raw/);
  assert.match(symbolHtml, /Forex/);

  // 7. VelaBridgeWizardModal mounts cleanly on Step 1 preserving existing discovery wizard
  const { VelaBridgeWizardModal } = loadTsxComponent<{
    VelaBridgeWizardModal: React.ComponentType<Record<string, unknown>>;
  }>('../src/features/charting-workspace/import/VelaBridgeWizardModal.tsx');
  const wizardHtml = renderToStaticMarkup(
    React.createElement(VelaBridgeWizardModal, {
      isOpen: true,
      onClose: () => {},
      onCompleteImport: () => {},
    })
  );
  assert.match(wizardHtml, /MetaTrader 5 Discovery/);
  assert.match(wizardHtml, /System Prerequisites/);
});
