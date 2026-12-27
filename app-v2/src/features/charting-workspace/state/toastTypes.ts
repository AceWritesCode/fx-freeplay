export type WorkspaceToastSeverity = 'info' | 'success' | 'warning' | 'error';

export type WorkspaceToastActionKind =
  | 'retry_refresh'
  | 'retry_chart_only'
  | 'retry_timeframe_switch';

export interface WorkspaceToastAction {
  label: string;
  kind: WorkspaceToastActionKind;
  timeframe?: string;
}

export interface WorkspaceToast {
  id: string;
  dedupeKey: string;
  severity: WorkspaceToastSeverity;
  title: string;
  message: string;
  errorCode?: string;
  technicalDetail?: string;
  count: number;
  createdAt: number;
  autoDismissMs: number | null;
  action?: WorkspaceToastAction;
}

export type WorkspaceToastInput = Omit<WorkspaceToast, 'id' | 'count' | 'createdAt'> & {
  id?: string;
};

const MAX_VISIBLE_TOASTS = 4;

export function upsertWorkspaceToast(
  queue: WorkspaceToast[],
  input: WorkspaceToastInput,
  nowMs = Date.now()
): WorkspaceToast[] {
  const existingIdx = queue.findIndex((item) => item.dedupeKey === input.dedupeKey);
  if (existingIdx !== -1) {
    const existing = queue[existingIdx];
    const updated: WorkspaceToast = {
      ...existing,
      ...input,
      id: existing.id,
      count: existing.count + 1,
      createdAt: nowMs,
    };
    const next = [...queue];
    next.splice(existingIdx, 1);
    return [...next, updated].slice(-MAX_VISIBLE_TOASTS);
  }

  const created: WorkspaceToast = {
    ...input,
    id:
      input.id ||
      `toast_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    count: 1,
    createdAt: nowMs,
  };
  const combined = [...queue, created];
  if (combined.length <= MAX_VISIBLE_TOASTS) {
    return combined;
  }
  const evictIdx = combined.findIndex((t) => t.severity !== 'error');
  if (evictIdx !== -1) {
    combined.splice(evictIdx, 1);
    return combined;
  }
  return combined.slice(-MAX_VISIBLE_TOASTS);
}

export function dismissWorkspaceToast(
  queue: WorkspaceToast[],
  toastId: string
): WorkspaceToast[] {
  return queue.filter((t) => t.id !== toastId);
}

export interface RefreshErrorInput {
  errorCode?: string | null;
  errorMessage?: string | null;
  recoverable?: boolean;
  stage?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
}

export function mapRefreshErrorToToast(err: RefreshErrorInput): WorkspaceToastInput {
  const code = String(err.errorCode || 'UNEXPECTED_REFRESH_ERROR').trim().toUpperCase();
  const detail = err.errorMessage ? String(err.errorMessage).trim() : undefined;
  const chartLabel =
    err.symbol && err.timeframe ? `${err.symbol} (${err.timeframe})` : 'the active chart';

  switch (code) {
    case 'REFRESH_CANCELLED':
    case 'REFRESH_CANCELLED_FORCED':
      return {
        dedupeKey: 'refresh:cancelled',
        severity: 'info',
        title: 'Refresh Cancelled',
        message: `Cancelled refresh for ${chartLabel}. Existing chart data was kept intact.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: 4000,
      };

    case 'DUPLICATE_REFRESH_IN_PROGRESS':
    case 'DUPLICATE_IMPORT_IN_PROGRESS':
    case 'ACTIVE_IMPORT_IN_PROGRESS':
    case 'IMPORT_IN_PROGRESS':
    case 'DESTRUCTIVE_OP_IN_PROGRESS':
      return {
        dedupeKey: 'refresh:busy',
        severity: 'info',
        title: 'Database Operation Active',
        message: 'Another refresh, import, or database maintenance task is already running.',
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: 5000,
      };

    case 'MT5_TERMINAL_UNAVAILABLE':
    case 'MT5_CONNECTION_FAILED':
    case 'MT5_INITIALIZE_FAILED':
    case 'MT5_NOT_LOGGED_IN':
    case 'TERMINAL_NOT_FOUND':
    case 'REFRESH_STARTUP_TIMEOUT':
    case 'PYTHON_MISSING':
    case 'PYTHON_RESOLVE_ERROR':
    case 'BRIDGE_MISSING':
    case 'BRIDGE_SPAWN_ERROR':
      return {
        dedupeKey: 'refresh:mt5_unavailable',
        severity: 'error',
        title: 'MetaTrader 5 Unavailable',
        message:
          'Unable to reach the linked MetaTrader 5 terminal. Verify MT5 is open and logged in, then retry.',
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'ACCOUNT_MISMATCH':
    case 'MT5_ACCOUNT_MISMATCH':
    case 'SERVER_MISMATCH':
    case 'LOGIN_MISMATCH':
      return {
        dedupeKey: 'refresh:account_mismatch',
        severity: 'error',
        title: 'MT5 Account Mismatch',
        message:
          'MetaTrader 5 is signed into a different account or server than this stored dataset. Switch accounts in MT5 and retry.',
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'SYMBOL_NOT_FOUND':
    case 'SYMBOL_UNAVAILABLE':
    case 'MT5_SYMBOL_NOT_AVAILABLE':
    case 'INVALID_SYMBOL':
    case 'INVALID_TIMEFRAME':
    case 'TIMEFRAME_UNSUPPORTED':
      return {
        dedupeKey: 'refresh:symbol_unavailable',
        severity: 'error',
        title: 'Symbol Not Available in MT5',
        message: `MetaTrader 5 could not access ${chartLabel}. Confirm the symbol is enabled in Market Watch.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
      };

    case 'MT5_REPLACEMENT_EMPTY':
    case 'MT5_HISTORY_UNAVAILABLE':
    case 'MT5_NO_DATA':
    case 'NO_HISTORICAL_DATA':
      return {
        dedupeKey: 'refresh:history_unavailable',
        severity: 'warning',
        title: 'MT5 History Unavailable',
        message: `MetaTrader 5 returned no historical bars for ${chartLabel}. Your existing chart data was preserved safely.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'MT5_RATE_FETCH_FAILED':
    case 'MT5_PROBE_FAILED':
    case 'MT5_RATES_RANGE_FAILED':
    case 'MT5_RATES_POS_FAILED':
      return {
        dedupeKey: 'refresh:rate_fetch_failed',
        severity: 'error',
        title: 'Market Data Retrieval Failed',
        message: `Failed to download missing candles for ${chartLabel} from MetaTrader 5.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'REFRESH_TIMEOUT':
    case 'MT5_IPC_TIMEOUT':
    case 'TIMEOUT':
      return {
        dedupeKey: 'refresh:timeout',
        severity: 'error',
        title: 'Refresh Timed Out',
        message: `MetaTrader 5 did not finish refreshing ${chartLabel} in time. Check terminal responsiveness and retry.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'ALL_CANDLES_INVALID':
    case 'VALIDATION_FAILED':
    case 'OHLCV_VALIDATION_ERROR':
      return {
        dedupeKey: 'refresh:validation_failed',
        severity: 'error',
        title: 'Market Data Validation Failed',
        message:
          'Candles received from MetaTrader 5 failed integrity checks. Existing local data was kept unchanged.',
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
      };

    case 'DATABASE_NOT_READY':
    case 'DB_READINESS_FAILED':
    case 'SCHEMA_MISMATCH':
    case 'ACCOUNT_NOT_FOUND':
    case 'SYMBOL_NOT_IN_DATABASE':
    case 'INVALID_ACCOUNT_OR_SYMBOL':
      return {
        dedupeKey: 'refresh:db_readiness',
        severity: 'error',
        title: 'Dataset Storage Not Ready',
        message: `Local database metadata for ${chartLabel} is missing or uninitialized.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'STAGING_FAILED':
    case 'PROMOTION_FAILED':
    case 'REPLACEMENT_COMMIT_FAILED':
    case 'DB_WRITE_FAILED':
      return {
        dedupeKey: 'refresh:db_write_failed',
        severity: 'error',
        title: 'Database Save Failed',
        message: `Could not commit updated candles for ${chartLabel}. Previous verified history remains intact.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };

    case 'VELA_REFRESH_RENDER_FAILED':
      return {
        dedupeKey: 'refresh:vela_render_failed',
        severity: 'error',
        title: 'Chart Viewport Update Failed',
        message: `Database history for ${chartLabel} was updated, but the chart canvas failed to re-render.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Reload Chart', kind: 'retry_chart_only' },
      };

    default:
      return {
        dedupeKey: `refresh:${code}`,
        severity: 'error',
        title: 'Chart Refresh Failed',
        message: `Could not refresh ${chartLabel}. Existing chart state was preserved.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: { label: 'Retry', kind: 'retry_refresh' },
      };
  }
}

export function formatRefreshSuccessToast(outcome: {
  status: 'up_to_date' | 'incremental' | 'full_replacement';
  added_bars: number;
  replaced_bars: number;
  total_bars: number;
  symbol: string;
  timeframe: string;
}): WorkspaceToastInput {
  const label = `${outcome.symbol} · ${outcome.timeframe}`;
  if (outcome.status === 'up_to_date') {
    return {
      dedupeKey: 'refresh:result',
      severity: 'info',
      title: 'Already Up to Date',
      message: `${label} is up to date (${outcome.total_bars.toLocaleString()} verified candles).`,
      autoDismissMs: 4000,
    };
  }
  if (outcome.status === 'full_replacement') {
    return {
      dedupeKey: 'refresh:result',
      severity: 'success',
      title: 'History Synchronized',
      message: `Replaced ${label} with ${outcome.total_bars.toLocaleString()} latest verified candles from MT5 after detecting a large gap.`,
      autoDismissMs: 6000,
    };
  }
  const added = Math.max(0, outcome.added_bars);
  return {
    dedupeKey: 'refresh:result',
    severity: 'success',
    title: 'Chart Refreshed',
    message:
      added > 0
        ? `Added ${added.toLocaleString()} closed ${added === 1 ? 'candle' : 'candles'} to ${label}.`
        : `${label} verified and synchronized (${outcome.total_bars.toLocaleString()} candles).`,
    autoDismissMs: 4500,
  };
}
