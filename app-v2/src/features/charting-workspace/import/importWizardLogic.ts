import { TimeframeService } from '../../../shared/timeframes.ts';
import { getSlotCountForLayout } from '../layout/tradingViewLayouts.ts';
import type {
  ActiveChartRestorationResult,
  Mt5ChartDatasetHandoff,
  Mt5DataAPI,
  Mt5ImportProgressEvent,
  Mt5ImportRequest,
  Mt5ImportResult,
} from '../../../types/electron.d.ts';
import type {
  Mt5AccountRecord,
  Mt5ActiveChartDetectionResult,
  Mt5TerminalInstance,
} from '../../mt5-discovery/types.ts';
import type {
  ChartSlotState,
  ChartStyle,
  LayoutType,
  Mt5SymbolCatalogState,
  Mt5SymbolMetadata,
  SyncOptions,
} from '../types/workspace.ts';

export interface ImportReadinessInput {
  selectedTerminal: Mt5TerminalInstance | null;
  terminalVerified: boolean;
  brokerConnected: boolean;
  selectedAccount: Mt5AccountRecord | null;
  chartResult: Mt5ActiveChartDetectionResult | null;
  isBusy: boolean;
  isImporting: boolean;
  hasCompletedImport: boolean;
}

export interface ImportReadinessResult {
  canImport: boolean;
  exactSymbol: string | null;
  canonicalTimeframe: string | null;
  reason: string | null;
}

export interface ImportProgressDisplay {
  importId: string;
  stage: string;
  stageLabel: string;
  percentage: number;
  message: string;
  elapsed_ms?: number;
}

export const STAGE_DISPLAY_LABELS: Record<string, string> = {
  validating_request: 'Validating import request...',
  checking_account: 'Checking account information...',
  checking_databases: 'Checking databases...',
  discovering_symbols: 'Discovering symbols...',
  requesting_history: 'Requesting historical data...',
  validating_data: 'Validating received data...',
  saving_data: 'Saving data to databases...',
  verifying_data: 'Verifying stored data...',
};

export function getStageDisplayLabel(stage: string, fallbackMessage?: string): string {
  return STAGE_DISPLAY_LABELS[stage] ?? (fallbackMessage || 'Processing import...');
}

export function createImportId(): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `imp_${rand}`;
}

export function evaluateImportReadiness(
  input: ImportReadinessInput
): ImportReadinessResult {
  if (!input.selectedTerminal || !input.selectedTerminal.exe_path?.trim()) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason: 'Select a valid MT5 terminal before importing chart data.',
    };
  }

  if (!input.terminalVerified) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason: 'Terminal verification has not completed.',
    };
  }

  if (
    !input.selectedAccount ||
    !input.selectedAccount.is_authenticated ||
    !input.selectedAccount.is_connected ||
    !input.brokerConnected
  ) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason: 'Selected MT5 account must be authenticated and connected to the broker server.',
    };
  }

  if (input.isBusy || input.isImporting || input.hasCompletedImport) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason: input.isImporting
        ? 'An import operation is already running.'
        : 'Verification or import operation is in progress.',
    };
  }

  if (
    !input.chartResult ||
    !input.chartResult.detected ||
    input.chartResult.status !== 'detected' ||
    input.chartResult.account_disconnected ||
    !input.chartResult.chart
  ) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason:
        input.chartResult?.reason ||
        'Open a chart in MT5 and click Refresh Detection before importing.',
    };
  }

  const exactSymbol = input.chartResult.chart.symbol?.trim() || '';
  if (!exactSymbol) {
    return {
      canImport: false,
      exactSymbol: null,
      canonicalTimeframe: null,
      reason: 'Active MT5 chart did not report a valid broker symbol.',
    };
  }

  const tfResolution = TimeframeService.resolve(input.chartResult.chart.timeframe);
  if (!tfResolution.valid || !tfResolution.canonical_id || !tfResolution.mt5_native) {
    return {
      canImport: false,
      exactSymbol,
      canonicalTimeframe: null,
      reason:
        tfResolution.error_message ||
        `Detected chart timeframe '${input.chartResult.chart.timeframe}' is not supported for MT5 import.`,
    };
  }

  return {
    canImport: true,
    exactSymbol,
    canonicalTimeframe: tfResolution.canonical_id,
    reason: null,
  };
}

export function buildValidatedImportRequest(
  input: Omit<ImportReadinessInput, 'isBusy' | 'isImporting' | 'hasCompletedImport'>,
  options?: { importId?: string; layoutId?: string; slotIndex?: number }
): { request: Mt5ImportRequest | null; readiness: ImportReadinessResult } {
  const readiness = evaluateImportReadiness({
    ...input,
    isBusy: false,
    isImporting: false,
    hasCompletedImport: false,
  });

  if (!readiness.canImport || !readiness.exactSymbol || !readiness.canonicalTimeframe) {
    return { request: null, readiness };
  }

  const terminal = input.selectedTerminal!;
  const account = input.selectedAccount!;

  return {
    readiness,
    request: {
      importId: options?.importId ?? createImportId(),
      exePath: terminal.exe_path,
      dataPath: terminal.data_path,
      terminalName: terminal.name,
      isPortable: terminal.is_portable,
      login: account.login,
      server: account.server,
      symbol: readiness.exactSymbol,
      timeframe: readiness.canonicalTimeframe,
      layoutId: options?.layoutId,
      slotIndex: options?.slotIndex,
    },
  };
}

export function applyProgressEventUpdate(
  current: ImportProgressDisplay | null,
  event: Mt5ImportProgressEvent,
  activeImportId: string | null
): ImportProgressDisplay | null {
  if (!activeImportId || event.import_id !== activeImportId) {
    return current;
  }

  const rawPct = Number.isFinite(event.percentage) ? Math.round(event.percentage) : 0;
  // Never display 100% purely from a stream progress event before the verified handoff resolves.
  const boundedPct = Math.max(0, Math.min(99, rawPct));
  const monotonicPct = current ? Math.max(current.percentage, boundedPct) : boundedPct;
  const stage = typeof event.stage === 'string' && event.stage ? event.stage : 'checking_account';

  return {
    importId: activeImportId,
    stage,
    stageLabel: getStageDisplayLabel(stage, event.message),
    percentage: monotonicPct,
    message: typeof event.message === 'string' && event.message.trim()
      ? event.message.trim()
      : getStageDisplayLabel(stage),
    elapsed_ms: typeof event.elapsed_ms === 'number' ? event.elapsed_ms : current?.elapsed_ms,
  };
}

export function validateChartDatasetHandoff(
  handoff: unknown
): handoff is Mt5ChartDatasetHandoff {
  if (!handoff || typeof handoff !== 'object') return false;
  const h = handoff as Partial<Mt5ChartDatasetHandoff>;
  if (h.status !== 'ready') return false;
  if (typeof h.import_id !== 'string' || !h.import_id.trim()) return false;
  if (typeof h.account_id !== 'string' || !h.account_id.trim()) return false;
  if (typeof h.symbol !== 'string' || !h.symbol.trim()) return false;
  if (typeof h.timeframe !== 'string' || !h.timeframe.trim()) return false;
  if (!Array.isArray(h.candles)) return false;
  if (typeof h.bar_count !== 'number' || !Number.isFinite(h.bar_count) || h.bar_count < 0) {
    return false;
  }
  if (typeof h.is_complete_history !== 'boolean') return false;
  return true;
}

export function sanitizeUserErrorMessage(
  code?: string | null,
  rawMessage?: string | null,
  stage?: string | null
): string {
  switch (code) {
    case 'MT5_TERMINAL_DISCONNECTED':
    case 'MT5_TERMINAL_INFO_UNAVAILABLE':
    case 'MT5_ACCOUNT_INFO_UNAVAILABLE':
      return 'The selected MT5 terminal is disconnected from the broker server. Reconnect MT5 and try again.';
    case 'MT5_ACCOUNT_MISMATCH':
    case 'MT5_ACCOUNT_IDENTITY_INCOMPLETE':
      return 'The active MT5 terminal account changed or no longer matches the selected account. Re-verify your account before importing.';
    case 'ACTIVE_CHART_LOST':
      return 'No active chart was detected in MT5. Open a chart window in MT5 and click Refresh Detection.';
    case 'SYMBOL_NOT_FOUND':
    case 'MT5_SYMBOL_SELECT_FAILED':
    case 'MT5_SYMBOL_INFO_UNAVAILABLE':
      return 'The exact broker symbol could not be found or selected in MT5 Market Watch.';
    case 'INVALID_TIMEFRAME':
      return 'The detected chart timeframe is invalid or not supported by MT5.';
    case 'DATABASE_INTEGRITY_FAILED':
    case 'SCHEMA_MIGRATION_FAILED':
    case 'INCOMPATIBLE_SCHEMA':
    case 'ACCOUNT_DATABASE_NOT_READY':
    case 'ACCOUNT_FOLDER_COLLISION':
    case 'ACTIVE_ACCOUNT_INCONSISTENCY':
    case 'ENVIRONMENT_SYNC_FAILED':
      return 'Account database readiness or integrity verification failed. Run recovery or check database status before retrying.';
    case 'MT5_INITIAL_RATES_FAILED':
    case 'MT5_CHUNK_RATES_FAILED':
      return 'Failed to retrieve historical candle data from MT5. Verify broker connectivity and retry.';
    case 'ALL_CANDLES_INVALID':
      return 'MT5 returned invalid or malformed OHLCV candle data that failed integrity validation.';
    case 'IMPORT_CANCELLED':
    case 'IMPORT_CANCELLED_FORCED':
      return 'Historical data import was cancelled safely. Any previously verified data remains intact.';
    case 'BRIDGE_SPAWN_ERROR':
    case 'MISSING_TERMINAL_RESULT':
    case 'INVALID_JSON':
    case 'PYTHON_MISSING':
    case 'PYTHON_RESOLVE_ERROR':
    case 'BRIDGE_MISSING':
    case 'IMPORT_BRIDGE_FAILURE':
      return 'The local Python import process terminated unexpectedly or could not start. Check Python/MT5 setup and try again.';
    case 'IMPORT_STARTUP_TIMEOUT':
      return 'The MT5 import backend did not respond during terminal startup. Ensure MetaTrader 5 is running cleanly and retry.';
    case 'INVALID_HANDOFF':
    case 'READBACK_IDENTITY_MISMATCH':
    case 'READBACK_RANGE_VERIFICATION_FAILED':
    case 'POST_IMPORT_CONSISTENCY_FAILED':
      return 'Imported data failed final database verification. Previously verified data was preserved.';
    case 'DUPLICATE_IMPORT_IN_PROGRESS':
    case 'DUPLICATE_IMPORT_ID':
      return 'An import for this account, symbol, and timeframe is already in progress.';
    default: {
      // Strip potential file paths or Python tracebacks from fallback messages.
      const cleaned = (rawMessage || '')
        .split(/\r?\n/)[0]
        .replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
        .replace(/\/(?:Users|home|tmp|var|app)[^\s'"]+/g, '<path>')
        .trim();
      if (cleaned && cleaned.length <= 220) {
        return cleaned;
      }
      return `Historical import failed during stage '${stage || 'unknown'}'. Please verify MT5 connection and retry.`;
    }
  }
}

export function formatUtcTimestamp(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return 'N/A';
  }
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function toMt5SymbolMetadata(
  handoff: Mt5ChartDatasetHandoff
): Mt5SymbolMetadata {
  const meta = handoff.symbol_metadata ?? {};
  const rawObj =
    typeof meta.raw === 'object' && meta.raw !== null
      ? (meta.raw as Record<string, unknown>)
      : {};
  const category =
    typeof rawObj.category === 'string' && rawObj.category.trim()
      ? rawObj.category.trim()
      : typeof rawObj.path === 'string' && rawObj.path.trim()
      ? rawObj.path.split('\\')[0] || ''
      : '';
  const subCategory =
    typeof rawObj.sub_category === 'string' && rawObj.sub_category.trim()
      ? rawObj.sub_category.trim()
      : undefined;
  const description =
    typeof rawObj.description === 'string' ? rawObj.description : '';

  return {
    name: handoff.symbol,
    description,
    category,
    subCategory,
    digits: typeof meta.digits === 'number' ? meta.digits : 0,
    spread: typeof meta.spread === 'number' ? meta.spread : 0,
    currencyBase:
      typeof meta.currency_base === 'string' ? meta.currency_base : undefined,
    currencyProfit:
      typeof meta.currency_profit === 'string' ? meta.currency_profit : undefined,
  };
}

export interface WorkspaceHandoffSnapshot {
  slots: ChartSlotState[];
  activeSlotIndex: number;
  sync: SyncOptions;
  symbolCatalog: Mt5SymbolCatalogState;
  importedDatasets: Record<string, Mt5ChartDatasetHandoff>;
}

export function makeDatasetKey(symbol: string, timeframe: string): string {
  return `${symbol}::${timeframe}`;
}

export function applyHandoffToWorkspaceState(
  prev: WorkspaceHandoffSnapshot,
  handoff: unknown
): { applied: boolean; next: WorkspaceHandoffSnapshot } {
  if (!validateChartDatasetHandoff(handoff)) {
    return { applied: false, next: prev };
  }

  const key = makeDatasetKey(handoff.symbol, handoff.timeframe);
  const nextSlots = prev.slots.map((slot, idx) => {
    const isTarget = idx === prev.activeSlotIndex;
    const nextSymbol =
      isTarget || prev.sync.symbol ? handoff.symbol : slot.symbol;
    const nextTimeframe =
      isTarget || prev.sync.interval ? handoff.timeframe : slot.timeframe;
    if (nextSymbol === slot.symbol && nextTimeframe === slot.timeframe) {
      return slot;
    }
    return {
      ...slot,
      symbol: nextSymbol,
      timeframe: nextTimeframe,
    };
  });

  const symMeta = toMt5SymbolMetadata(handoff);
  const existingIdx = prev.symbolCatalog.symbols.findIndex(
    (s) => s.name === symMeta.name
  );
  const nextSymbols =
    existingIdx >= 0
      ? prev.symbolCatalog.symbols.map((s, idx) => (idx === existingIdx ? symMeta : s))
      : [...prev.symbolCatalog.symbols, symMeta];

  return {
    applied: true,
    next: {
      ...prev,
      slots: nextSlots,
      symbolCatalog: {
        connected: true,
        symbols: nextSymbols,
      },
      importedDatasets: {
        ...prev.importedDatasets,
        [key]: handoff,
      },
    },
  };
}

export interface ExecuteImportWorkflowDeps {
  mt5DataAPI: Pick<
    Mt5DataAPI,
    'importChartData' | 'onImportProgress' | 'cancelImport'
  >;
  revalidateChart: () => Promise<Mt5ActiveChartDetectionResult>;
  onProgressUpdate: (progress: ImportProgressDisplay | null) => void;
  onSuccessHandoff: (handoff: Mt5ChartDatasetHandoff) => void;
  onError: (message: string, code: string) => void;
  onCancelled: (message: string) => void;
  onChartUpdated?: (freshChart: Mt5ActiveChartDetectionResult) => void;
  isDisposed: () => boolean;
  shouldAbort?: () => boolean;
}

export async function executeImportWorkflow(
  readinessInput: Omit<ImportReadinessInput, 'isBusy' | 'isImporting' | 'hasCompletedImport'>,
  deps: ExecuteImportWorkflowDeps,
  options?: { importId?: string }
): Promise<{ ok: boolean; importId: string | null; outcome: 'success' | 'error' | 'cancelled' }> {
  const { request: initialRequest, readiness: initialCheck } =
    buildValidatedImportRequest(readinessInput, options);

  if (!initialRequest || !initialCheck.canImport) {
    deps.onError(
      initialCheck.reason || 'Import prerequisites are not satisfied.',
      'INVALID_IMPORT_REQUEST'
    );
    return { ok: false, importId: null, outcome: 'error' };
  }

  let freshChart: Mt5ActiveChartDetectionResult;
  try {
    freshChart = await deps.revalidateChart();
  } catch {
    if (!deps.isDisposed()) {
      deps.onError(
        sanitizeUserErrorMessage('MT5_TERMINAL_DISCONNECTED'),
        'MT5_TERMINAL_DISCONNECTED'
      );
    }
    return { ok: false, importId: null, outcome: 'error' };
  }

  if (deps.isDisposed()) {
    return { ok: false, importId: null, outcome: 'cancelled' };
  }

  if (deps.shouldAbort?.()) {
    deps.onCancelled(sanitizeUserErrorMessage('IMPORT_CANCELLED'));
    return { ok: false, importId: initialRequest.importId ?? null, outcome: 'cancelled' };
  }

  deps.onChartUpdated?.(freshChart);

  if (freshChart.account_disconnected || freshChart.status === 'disconnected') {
    deps.onError(
      sanitizeUserErrorMessage('MT5_TERMINAL_DISCONNECTED', freshChart.reason),
      'MT5_TERMINAL_DISCONNECTED'
    );
    return { ok: false, importId: null, outcome: 'error' };
  }

  if (!freshChart.detected || !freshChart.chart) {
    deps.onError(
      sanitizeUserErrorMessage('ACTIVE_CHART_LOST', freshChart.reason),
      'ACTIVE_CHART_LOST'
    );
    return { ok: false, importId: null, outcome: 'error' };
  }

  const recheck = buildValidatedImportRequest(
    {
      ...readinessInput,
      chartResult: freshChart,
    },
    { importId: initialRequest.importId }
  );

  if (!recheck.request || !recheck.readiness.canImport) {
    deps.onError(
      recheck.readiness.reason || 'Detected MT5 chart is no longer valid for import.',
      'INVALID_TIMEFRAME'
    );
    return { ok: false, importId: null, outcome: 'error' };
  }

  const request = recheck.request;
  const activeImportId = String(request.importId);
  let latestProgress: ImportProgressDisplay = {
    importId: activeImportId,
    stage: 'checking_account',
    stageLabel: getStageDisplayLabel('checking_account'),
    percentage: 0,
    message: getStageDisplayLabel('checking_account'),
  };
  deps.onProgressUpdate(latestProgress);

  const unsubscribe = deps.mt5DataAPI.onImportProgress((ev) => {
    if (deps.isDisposed()) return;
    const next = applyProgressEventUpdate(latestProgress, ev, activeImportId);
    if (next && next !== latestProgress) {
      latestProgress = next;
      deps.onProgressUpdate(next);
    }
  });

  try {
    const result: Mt5ImportResult = await deps.mt5DataAPI.importChartData(request);
    if (deps.isDisposed()) {
      return { ok: false, importId: activeImportId, outcome: 'cancelled' };
    }

    if (result.type === 'cancelled' || result.cancelled) {
      const msg = sanitizeUserErrorMessage(
        result.error_code || 'IMPORT_CANCELLED',
        result.error_message,
        result.stage
      );
      deps.onCancelled(msg);
      return { ok: false, importId: activeImportId, outcome: 'cancelled' };
    }

    if (result.type !== 'success' || !result.ok || !result.success) {
      const errRes = result as Exclude<Mt5ImportResult, { type: 'success' }>;
      const msg = sanitizeUserErrorMessage(
        errRes.error_code,
        errRes.error_message,
        errRes.stage
      );
      deps.onError(msg, errRes.error_code || 'IMPORT_BRIDGE_FAILURE');
      return { ok: false, importId: activeImportId, outcome: 'error' };
    }

    if (!validateChartDatasetHandoff(result.handoff)) {
      deps.onError(
        sanitizeUserErrorMessage('INVALID_HANDOFF'),
        'INVALID_HANDOFF'
      );
      return { ok: false, importId: activeImportId, outcome: 'error' };
    }

    deps.onProgressUpdate({
      importId: activeImportId,
      stage: 'verifying_data',
      stageLabel: 'Verifying stored data...',
      percentage: 100,
      message: 'Verified historical dataset stored cleanly. Opening chart workspace...',
    });
    deps.onSuccessHandoff(result.handoff);
    return { ok: true, importId: activeImportId, outcome: 'success' };
  } catch (err) {
    if (!deps.isDisposed()) {
      deps.onError(
        sanitizeUserErrorMessage(
          'IMPORT_BRIDGE_FAILURE',
          err instanceof Error ? err.message : String(err)
        ),
        'IMPORT_BRIDGE_FAILURE'
      );
    }
    return { ok: false, importId: activeImportId, outcome: 'error' };
  } finally {
    unsubscribe();
  }
}

export function sanitizeRestorationErrorMessage(
  code?: string | null,
  rawMessage?: string | null
): string {
  switch (code) {
    case 'DATABASE_MIGRATION_REQUIRED':
      return 'Stored database requires schema migration before automatic restoration. Existing market data was preserved.';
    case 'INCOMPATIBLE_SCHEMA':
      return 'Stored database uses a newer schema version than this application build supports. Existing market data was preserved.';
    case 'DATABASE_CORRUPTED':
      return 'Stored workspace or account SQLite database failed integrity verification. Existing files were preserved safely — inspect or recover via Data Management.';
    case 'MISSING_ENVIRONMENT_DB':
      return 'Environment registry database is missing while local account folders remain on disk. Existing files were preserved safely.';
    case 'MISSING_ACCOUNT_DATABASE':
      return 'Active account database files (sources.sqlite or assets.sqlite) are missing on disk.';
    case 'MISSING_TIMEFRAME_PARTITION':
      return 'Verified coverage exists for this chart, but its OHLCV timeframe SQLite partition file is missing.';
    case 'MISSING_SYMBOL':
      return 'The previously active broker symbol was not found in the account assets database.';
    case 'MISSING_COVERAGE_REGISTRY':
      return 'Environment coverage registry entry is missing or out of sync for the active chart. Open Data Management to inspect or retry.';
    case 'INVALID_OHLCV_DATA':
      return 'Restored OHLCV candle records failed numeric or chronological validation. Existing database was preserved.';
    case 'DESTRUCTIVE_OP_IN_PROGRESS':
      return 'A Data Management operation is currently running. Retry restoration once it finishes.';
    default: {
      const cleaned = (rawMessage || '')
        .split(/\r?\n/)[0]
        .replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
        .replace(/\/(?:Users|home|tmp|var|app)[^\s'"]+/g, '<path>')
        .trim();
      return cleaned || 'Failed to restore workspace chart from local SQLite storage. Existing data was preserved.';
    }
  }
}

const VALID_LAYOUT_TYPES: ReadonlySet<string> = new Set([
  '1', '2v', '2h', '3v', '3h', '3g1', '3g2', '4g', '4v', '4h',
]);
const VALID_CHART_STYLES: ReadonlySet<string> = new Set([
  'candles', 'bars', 'line', 'area', 'baseline', 'heikin_ashi',
]);

export function applyRestorationResultToWorkspaceState(
  prev: WorkspaceHandoffSnapshot,
  result: ActiveChartRestorationResult | null | undefined
): {
  status: 'restored' | 'empty' | 'error';
  next: WorkspaceHandoffSnapshot;
  layoutType?: LayoutType;
  layoutSizes?: Record<string, number[]>;
  syncPatch?: Partial<SyncOptions>;
  activeSlotIndex?: number;
  errorCode?: string;
  errorMessage?: string;
  recoverable?: boolean;
} {
  if (!result || typeof result !== 'object') {
    return {
      status: 'error',
      next: prev,
      errorCode: 'RESTORATION_INVALID_RESPONSE',
      errorMessage: sanitizeRestorationErrorMessage('RESTORATION_INVALID_RESPONSE'),
      recoverable: true,
    };
  }

  if (result.status === 'empty') {
    let nextSymbolCatalog = prev.symbolCatalog;
    if (Array.isArray(result.account_symbols) && result.account_symbols.length > 0) {
      const byName = new Map<string, Mt5SymbolMetadata>();
      for (const s of result.account_symbols) {
        if (s && typeof s.name === 'string' && s.name.trim()) {
          byName.set(s.name, {
            name: s.name,
            description: s.description || '',
            category: s.category || '',
            subCategory: s.subCategory || undefined,
            digits: typeof s.digits === 'number' ? s.digits : 0,
            spread: typeof s.spread === 'number' ? s.spread : 0,
            currencyBase: s.currencyBase,
            currencyProfit: s.currencyProfit,
          });
        }
      }
      nextSymbolCatalog = {
        connected: true,
        symbols: Array.from(byName.values()),
      };
    }
    return {
      status: 'empty',
      next: {
        ...prev,
        symbolCatalog: nextSymbolCatalog,
      },
    };
  }

  if (result.status !== 'restored' || !result.ok) {
    const code = result.error_code || 'RESTORATION_FAILED';
    return {
      status: 'error',
      next: prev,
      errorCode: code,
      errorMessage: sanitizeRestorationErrorMessage(code, result.error_message),
      recoverable: result.recoverable !== false,
    };
  }

  if (!validateChartDatasetHandoff(result.handoff)) {
    return {
      status: 'error',
      next: prev,
      errorCode: 'INVALID_OHLCV_DATA',
      errorMessage: sanitizeRestorationErrorMessage('INVALID_OHLCV_DATA'),
      recoverable: true,
    };
  }

  const handoff = result.handoff;
  const cfg = (result.chart_config || handoff.chart_config || {}) as Record<string, unknown>;
  const layoutObj = (result.layout || {}) as Record<string, unknown>;
  const rawLayoutType = typeof layoutObj.layout_type === 'string' && VALID_LAYOUT_TYPES.has(layoutObj.layout_type)
    ? (layoutObj.layout_type as LayoutType)
    : undefined;

  const maxVisibleSlots = getSlotCountForLayout(rawLayoutType || '1');

  const cfgSlotIdx = typeof cfg.slot_index === 'number' && Number.isInteger(cfg.slot_index) && cfg.slot_index >= 0
    ? cfg.slot_index
    : prev.activeSlotIndex;

  // Clamp slot to visible layout bounds. For single chart ('1') or if restored slot is out of bounds, target slot 0.
  const targetSlotIdx = (rawLayoutType === '1' || cfgSlotIdx >= maxVisibleSlots || cfgSlotIdx >= prev.slots.length)
    ? 0
    : cfgSlotIdx;

  const rawStyle = typeof cfg.chart_style === 'string' && VALID_CHART_STYLES.has(cfg.chart_style)
    ? (cfg.chart_style as ChartStyle)
    : undefined;

  const baseApplied = applyHandoffToWorkspaceState(
    { ...prev, activeSlotIndex: targetSlotIdx },
    handoff
  );
  if (!baseApplied.applied) {
    return {
      status: 'error',
      next: prev,
      errorCode: 'INVALID_OHLCV_DATA',
      errorMessage: sanitizeRestorationErrorMessage('INVALID_OHLCV_DATA'),
      recoverable: true,
    };
  }

  const nextSlots = rawStyle
    ? baseApplied.next.slots.map((s, idx) =>
        idx === targetSlotIdx ? { ...s, chartStyle: rawStyle } : s
      )
    : baseApplied.next.slots;

  // Merge offline account symbol catalog from SQLite if returned
  let mergedSymbols = baseApplied.next.symbolCatalog.symbols;
  if (Array.isArray(result.account_symbols) && result.account_symbols.length > 0) {
    const byName = new Map<string, Mt5SymbolMetadata>();
    for (const s of result.account_symbols) {
      if (s && typeof s.name === 'string' && s.name.trim()) {
        byName.set(s.name, {
          name: s.name,
          description: s.description || '',
          category: s.category || '',
          subCategory: s.subCategory || undefined,
          digits: typeof s.digits === 'number' ? s.digits : 0,
          spread: typeof s.spread === 'number' ? s.spread : 0,
          currencyBase: s.currencyBase,
          currencyProfit: s.currencyProfit,
        });
      }
    }
    for (const s of baseApplied.next.symbolCatalog.symbols) {
      byName.set(s.name, s);
    }
    mergedSymbols = Array.from(byName.values());
  }

  const rawSizes = typeof layoutObj.sizes === 'object' && layoutObj.sizes !== null && !Array.isArray(layoutObj.sizes)
    ? (layoutObj.sizes as Record<string, number[]>)
    : undefined;

  const syncObj = typeof cfg.sync === 'object' && cfg.sync !== null && !Array.isArray(cfg.sync)
    ? (cfg.sync as Partial<SyncOptions>)
    : undefined;

  return {
    status: 'restored',
    next: {
      ...baseApplied.next,
      slots: nextSlots,
      symbolCatalog: {
        connected: false,
        symbols: mergedSymbols,
      },
    },
    activeSlotIndex: targetSlotIdx,
    layoutType: rawLayoutType,
    layoutSizes: rawSizes && Object.keys(rawSizes).length > 0 ? rawSizes : undefined,
    syncPatch: syncObj,
  };
}
