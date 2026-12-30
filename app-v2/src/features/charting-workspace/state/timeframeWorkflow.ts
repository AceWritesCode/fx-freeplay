import { TimeframeService } from '../../../shared/timeframes.ts';
import type {
  Mt5ChartDatasetHandoff,
  Mt5DataAPI,
  Mt5ImportProgressEvent,
} from '../../../types/electron.d.ts';
import { validateChartDatasetHandoff } from '../import/importWizardLogic.ts';
import type { ChartSlotState, ChartStyle } from '../types/workspace.ts';
import type { TimeframeSwitchStage } from './refreshWorkflow.ts';
import type { WorkspaceToastInput } from './toastTypes.ts';

export interface StandardTimeframeValidation {
  valid: boolean;
  canonicalId: string | null;
  isCustom?: boolean;
  sourceTimeframe?: string | null;
  errorCode?: string;
  errorMessage?: string;
}

export function validateStandardTimeframe(rawInput: string | null | undefined): StandardTimeframeValidation {
  const trimmed = rawInput === null || rawInput === undefined ? '' : String(rawInput).trim();
  // TradingView-style: bare positive integer (e.g. "45", "90", "7") means minutes unless it's a native alias (e.g. 60->1h)
  const direct = TimeframeService.resolve(trimmed);
  const res =
    !direct.valid && /^\d+$/.test(trimmed)
      ? TimeframeService.resolve(`${trimmed}m`)
      : direct;
  if (!res.valid || !res.canonical_id) {
    return {
      valid: false,
      canonicalId: null,
      errorCode: res.error_code || 'INVALID_TIMEFRAME',
      errorMessage: res.error_message || `Invalid timeframe '${String(rawInput ?? '')}'.`,
    };
  }
  const isNativeOk = Boolean(res.mt5_native && res.chart_engine_supported && res.selector_supported);
  const isCustomOk = Boolean(res.is_custom && res.chart_engine_supported && res.candidate_sources.length > 0);
  if (!isNativeOk && !isCustomOk) {
    return {
      valid: false,
      canonicalId: null,
      errorCode: 'TIMEFRAME_UNSUPPORTED',
      errorMessage: `Timeframe '${res.canonical_id}' is not supported by the chart engine.`,
    };
  }
  return {
    valid: true,
    canonicalId: res.canonical_id,
    isCustom: res.is_custom,
    sourceTimeframe: res.is_custom ? res.candidate_sources[0] ?? null : null,
  };
}

export function createTimeframeSwitchId(): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `sw_${rand}`;
}

export interface TimeframeSwitchSnapshot {
  seq: number;
  epoch: number;
  slotIndex: number;
  symbol: string;
  targetTimeframe: string;
  allowSymbolChange?: boolean;
}

export function isTimeframeSwitchStale(
  snapshot: TimeframeSwitchSnapshot,
  live: {
    mounted: boolean;
    seq: number;
    epoch: number;
    slots: ChartSlotState[];
  }
): boolean {
  if (!live.mounted) return true;
  if (live.seq !== snapshot.seq || live.epoch !== snapshot.epoch) return true;
  const currentSlot = live.slots[snapshot.slotIndex];
  if (!currentSlot) return true;
  if (snapshot.allowSymbolChange) return false;
  return (currentSlot.symbol?.trim() || '') !== snapshot.symbol;
}

export interface TimeframeSwitchErrorInput {
  errorCode?: string | null;
  errorMessage?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  stage?: string | null;
}

export function mapTimeframeSwitchErrorToToast(
  err: TimeframeSwitchErrorInput
): WorkspaceToastInput {
  const code = String(err.errorCode || 'TIMEFRAME_SWITCH_FAILED').trim().toUpperCase();
  const detail = err.errorMessage ? String(err.errorMessage).trim() : undefined;
  const tf = err.timeframe?.trim() || undefined;
  const chartLabel =
    err.symbol && tf ? `${err.symbol} (${tf})` : tf ? `timeframe ${tf}` : 'the selected timeframe';

  switch (code) {
    case 'TIMEFRAME_SWITCH_CANCELLED':
    case 'TIMEFRAME_SWITCH_CANCELLED_FORCED':
    case 'IMPORT_CANCELLED':
    case 'IMPORT_CANCELLED_FORCED':
      return {
        dedupeKey: 'timeframe:cancelled',
        severity: 'info',
        title: 'Timeframe Switch Cancelled',
        message: `Cancelled loading ${chartLabel}. Previous chart data was kept intact.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: 3500,
      };

    case 'DUPLICATE_SWITCH_IN_PROGRESS':
    case 'DUPLICATE_IMPORT_IN_PROGRESS':
    case 'DUPLICATE_REFRESH_IN_PROGRESS':
    case 'ACTIVE_IMPORT_IN_PROGRESS':
    case 'DESTRUCTIVE_OP_IN_PROGRESS':
      return {
        dedupeKey: 'timeframe:busy',
        severity: 'info',
        title: 'Database Operation Active',
        message: 'Another database import or maintenance task is currently in progress.',
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: 4500,
      };

    case 'MT5_TERMINAL_UNAVAILABLE':
    case 'MT5_CONNECTION_FAILED':
    case 'MT5_INITIALIZE_FAILED':
    case 'MT5_NOT_LOGGED_IN':
    case 'MT5_EXE_PATH_MISSING':
    case 'TERMINAL_NOT_FOUND':
    case 'TIMEFRAME_SWITCH_STARTUP_TIMEOUT':
    case 'TIMEFRAME_SWITCH_TIMEOUT':
    case 'PYTHON_MISSING':
    case 'PYTHON_RESOLVE_ERROR':
    case 'BRIDGE_MISSING':
    case 'BRIDGE_SPAWN_ERROR':
      return {
        dedupeKey: 'timeframe:mt5_unavailable',
        severity: 'error',
        title: 'MetaTrader 5 Unavailable',
        message: `Unable to load ${chartLabel} because MetaTrader 5 is unavailable or disconnected. Previous chart preserved.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: tf
          ? { label: 'Retry', kind: 'retry_timeframe_switch', timeframe: tf }
          : undefined,
      };

    case 'ACCOUNT_MISMATCH':
    case 'MT5_ACCOUNT_MISMATCH':
    case 'SERVER_MISMATCH':
    case 'LOGIN_MISMATCH':
      return {
        dedupeKey: 'timeframe:account_mismatch',
        severity: 'error',
        title: 'MT5 Account Mismatch',
        message: `MetaTrader 5 is signed into a different account than this workspace. Switch accounts in MT5 and retry ${chartLabel}.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: tf
          ? { label: 'Retry', kind: 'retry_timeframe_switch', timeframe: tf }
          : undefined,
      };

    case 'NO_HISTORICAL_DATA':
    case 'MT5_NO_DATA':
    case 'MT5_HISTORY_UNAVAILABLE':
    case 'ALL_CANDLES_INVALID':
      return {
        dedupeKey: `timeframe:no_data:${tf || 'unknown'}`,
        severity: 'warning',
        title: 'Timeframe History Unavailable',
        message: `MetaTrader 5 did not return valid historical bars for ${chartLabel}. Previous chart and timeframe were preserved.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: tf
          ? { label: 'Retry', kind: 'retry_timeframe_switch', timeframe: tf }
          : undefined,
      };

    case 'INVALID_TIMEFRAME':
    case 'AMBIGUOUS_TIMEFRAME':
    case 'TIMEFRAME_UNSUPPORTED':
    case 'SYMBOL_NOT_FOUND':
    case 'SYMBOL_UNAVAILABLE':
    case 'INVALID_SYMBOL':
      return {
        dedupeKey: `timeframe:unsupported:${tf || 'unknown'}`,
        severity: 'error',
        title: 'Unsupported Symbol or Timeframe',
        message: detail || `Cannot switch to ${chartLabel}. Previous chart preserved.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: 6000,
      };

    case 'MISSING_ENVIRONMENT_DB':
    case 'ACTIVE_ACCOUNT_NOT_FOUND':
    case 'ACCOUNT_DATABASE_NOT_READY':
    case 'DATABASE_NOT_READY':
    case 'DATABASE_INTEGRITY_FAILED':
    case 'ENVIRONMENT_SYNC_FAILED':
    case 'ACTIVE_WORKSPACE_INCONSISTENT':
    case 'INVALID_OHLCV_DATA':
    case 'READBACK_IDENTITY_MISMATCH':
    case 'READBACK_RANGE_VERIFICATION_FAILED':
      return {
        dedupeKey: `timeframe:db_error:${tf || 'unknown'}`,
        severity: 'error',
        title: 'Timeframe Dataset Not Ready',
        message: `Database verification failed while preparing ${chartLabel}. Previous chart data was kept intact.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: tf
          ? { label: 'Retry', kind: 'retry_timeframe_switch', timeframe: tf }
          : undefined,
      };

    default:
      return {
        dedupeKey: `timeframe:error:${code}`,
        severity: 'error',
        title: 'Timeframe Switch Failed',
        message: `Could not switch to ${chartLabel}. Previous chart dataset and timeframe were preserved.`,
        errorCode: code,
        technicalDetail: detail,
        autoDismissMs: null,
        action: tf
          ? { label: 'Retry', kind: 'retry_timeframe_switch', timeframe: tf }
          : undefined,
      };
  }
}

export interface TimeframeSwitchFlowDeps {
  mt5DataAPI?: Pick<
    Mt5DataAPI,
    | 'loadTimeframeDataset'
    | 'switchTimeframeImport'
    | 'onTimeframeSwitchProgress'
    | 'cancelTimeframeSwitch'
    | 'refreshChartData'
    | 'onRefreshProgress'
  >;
  getInMemoryHandoff: (symbol: string, timeframe: string) => Mt5ChartDatasetHandoff | null;
  isStale: () => boolean;
  onOverlayUpdate: (state: {
    active: boolean;
    status: 'checking' | 'updating' | 'awaiting_chart' | TimeframeSwitchStage;
    stage?: TimeframeSwitchStage;
    message: string;
    symbol: string;
    timeframe: string;
    switchId: string | null;
    awaitingImportId: string | null;
    progress?: number | null;
  }) => void;
  onClearOverlay: () => void;
  onTrackActiveSwitchId: (switchId: string | null) => void;
  onApplyVerifiedHandoff: (handoff: Mt5ChartDatasetHandoff, mode: 'local' | 'import' | 'refresh') => void;
  onVerifyAndRefresh?: (handoff: Mt5ChartDatasetHandoff) => Promise<Mt5ChartDatasetHandoff | null>;
  onTriggerPostSwitchRefresh?: (handoff: Mt5ChartDatasetHandoff) => void;
  onErrorToast: (toast: WorkspaceToastInput) => void;
  log?: {
    debug?: (cat: string, msg: string) => void;
    info?: (cat: string, msg: string) => void;
    warn?: (cat: string, msg: string) => void;
    error?: (cat: string, msg: string) => void;
  };
}

export interface TimeframeSwitchFlowInput {
  symbol: string;
  timeframe: string;
  slotIndex: number;
  chartStyle: ChartStyle;
}

export async function runTimeframeSwitchFlow(
  deps: TimeframeSwitchFlowDeps,
  input: TimeframeSwitchFlowInput
): Promise<{ status: 'switched_local' | 'switched_import' | 'stale' | 'cancelled' | 'error'; handoff?: Mt5ChartDatasetHandoff }> {
  const { symbol, timeframe, slotIndex, chartStyle } = input;
  const api = deps.mt5DataAPI;

  deps.onOverlayUpdate({
    active: true,
    status: 'loading_cached_data',
    stage: 'loading_cached_data',
    message: 'Loading cached data...',
    symbol,
    timeframe,
    switchId: null,
    awaitingImportId: null,
  });

  // Fallback for non-Electron browser preview / purely in-memory tests when IPC bridge is absent.
  if (!api || typeof api.loadTimeframeDataset !== 'function') {
    const inMemory = deps.getInMemoryHandoff(symbol, timeframe);
    if (deps.isStale()) {
      return { status: 'stale' };
    }
    if (inMemory && validateChartDatasetHandoff(inMemory) && !inMemory.is_empty && inMemory.bar_count > 0) {
      deps.onApplyVerifiedHandoff(inMemory, 'local');
      deps.onClearOverlay();
      return { status: 'switched_local', handoff: inMemory };
    }
    deps.onClearOverlay();
    deps.onErrorToast(
      mapTimeframeSwitchErrorToToast({
        errorCode: 'MT5_TERMINAL_UNAVAILABLE',
        errorMessage: 'Desktop MT5 data bridge is unavailable in this environment.',
        symbol,
        timeframe,
      })
    );
    return { status: 'error' };
  }

  let unsubscribeProgress: (() => void) | null = null;
  let activeSwitchId: string | null = null;

  try {
    const loadRes = await api.loadTimeframeDataset({
      symbol,
      timeframe,
      slotIndex,
      chartStyle,
    });

    if (deps.isStale()) {
      return { status: 'stale' };
    }

    if (!loadRes.ok || loadRes.status === 'error') {
      deps.onClearOverlay();
      deps.onErrorToast(
        mapTimeframeSwitchErrorToToast({
          errorCode: loadRes.error_code || 'DATABASE_NOT_READY',
          errorMessage: loadRes.error_message || `Failed to verify local dataset for ${symbol} (${timeframe}).`,
          stage: loadRes.stage,
          symbol,
          timeframe,
        })
      );
      return { status: 'error' };
    }

    // Scenario A: Verified populated local dataset exists in SQLite -> render cached, then verify with MT5
    if (loadRes.status === 'ready') {
      const handoff = loadRes.handoff;
      if (
        !handoff ||
        !validateChartDatasetHandoff(handoff) ||
        handoff.symbol !== symbol ||
        handoff.timeframe !== timeframe ||
        handoff.is_empty ||
        handoff.bar_count <= 0 ||
        handoff.candles.length <= 0
      ) {
        deps.onClearOverlay();
        deps.onErrorToast(
          mapTimeframeSwitchErrorToToast({
            errorCode: 'READBACK_IDENTITY_MISMATCH',
            errorMessage: `Loaded dataset for ${symbol} (${timeframe}) failed verification checks.`,
            symbol,
            timeframe,
          })
        );
        return { status: 'error' };
      }

      deps.log?.info?.(
        'TimeframeSwitch',
        `[TimeframeSwitch] Cached SQLite data loaded: ${handoff.candles.length} bars for ${symbol} (${timeframe})`
      );

      // Stage cached handoff into chart
      deps.onApplyVerifiedHandoff(handoff, 'local');

      if ((loadRes as { from_other_account?: boolean }).from_other_account) {
        deps.onClearOverlay();
        return { status: 'switched_local', handoff };
      }

      // Coordinate MT5 verification without dropping the loading overlay
      if (typeof deps.onVerifyAndRefresh === 'function') {
        deps.log?.info?.('TimeframeSwitch', `[TimeframeSwitch] MT5 verification started: ${symbol} (${timeframe})`);
        deps.onOverlayUpdate({
          active: true,
          status: 'refreshing_market_data',
          stage: 'refreshing_market_data',
          message: 'Verifying MT5 data...',
          symbol,
          timeframe,
          switchId: null,
          awaitingImportId: handoff.import_id,
        });

        try {
          const refreshedHandoff = await deps.onVerifyAndRefresh(handoff);
          if (deps.isStale()) {
            return { status: 'stale' };
          }
          if (refreshedHandoff) {
            deps.log?.info?.(
              'TimeframeSwitch',
              `[TimeframeSwitch] Applying updated dataset to Vela: ${refreshedHandoff.candles.length} bars`
            );
            deps.onOverlayUpdate({
              active: true,
              status: 'applying_updated_dataset',
              stage: 'applying_updated_dataset',
              message: 'Updating chart data...',
              symbol,
              timeframe,
              switchId: null,
              awaitingImportId: refreshedHandoff.import_id,
            });
            deps.onApplyVerifiedHandoff(refreshedHandoff, 'refresh');
            return { status: 'switched_local', handoff: refreshedHandoff };
          }
        } catch (refreshErr) {
          deps.log?.warn?.(
            'TimeframeSwitch',
            `[TimeframeSwitch] MT5 verification encountered error: ${String(refreshErr)}; keeping cached data.`
          );
        }

        // Verified up-to-date or gracefully handled error:
        // Clear overlay immediately since cached data is already verified & rendered!
        deps.onClearOverlay();
        return { status: 'switched_local', handoff };
      } else if (typeof deps.onTriggerPostSwitchRefresh === 'function') {
        deps.onTriggerPostSwitchRefresh(handoff);
      }

      deps.onClearOverlay();
      return { status: 'switched_local', handoff };
    }

    // Scenario B: Missing/empty timeframe dataset -> stream verified initial import from MT5.
    if (typeof api.switchTimeframeImport !== 'function') {
      deps.onClearOverlay();
      deps.onErrorToast(
        mapTimeframeSwitchErrorToToast({
          errorCode: 'MT5_TERMINAL_UNAVAILABLE',
          errorMessage: 'Timeframe import bridge is unavailable.',
          symbol,
          timeframe,
        })
      );
      return { status: 'error' };
    }

    activeSwitchId = createTimeframeSwitchId();
    deps.onTrackActiveSwitchId(activeSwitchId);

    if (typeof api.onTimeframeSwitchProgress === 'function') {
      unsubscribeProgress = api.onTimeframeSwitchProgress((ev: Mt5ImportProgressEvent) => {
        const evId = ev.switch_id || ev.import_id;
        if (evId && evId !== activeSwitchId) return;
        if (deps.isStale()) return;
        deps.log?.debug?.('TimeframeSwitch', `[${activeSwitchId}] ${ev.stage} (${ev.percentage}%): ${ev.message}`);
        deps.onOverlayUpdate({
          active: true,
          status: 'refreshing_market_data',
          stage: 'refreshing_market_data',
          message: ev.message || `Importing ${symbol} (${timeframe})...`,
          symbol,
          timeframe,
          switchId: activeSwitchId,
          awaitingImportId: null,
          progress: typeof ev.percentage === 'number' ? ev.percentage : null,
        });
      });
    }

    deps.onOverlayUpdate({
      active: true,
      status: 'refreshing_market_data',
      stage: 'refreshing_market_data',
      message: `Importing ${symbol} (${timeframe}) history from MT5...`,
      symbol,
      timeframe,
      switchId: activeSwitchId,
      awaitingImportId: null,
    });

    const importRes = await api.switchTimeframeImport({
      switchId: activeSwitchId,
      symbol,
      timeframe,
      slotIndex,
      chartStyle,
    });

    if (deps.isStale()) {
      return { status: 'stale' };
    }

    if (importRes.cancelled || importRes.type === 'cancelled') {
      deps.onClearOverlay();
      return { status: 'cancelled' };
    }

    if (!importRes.ok || importRes.type !== 'success' || !importRes.handoff) {
      deps.onClearOverlay();
      deps.onErrorToast(
        mapTimeframeSwitchErrorToToast({
          errorCode: importRes.error_code || 'TIMEFRAME_SWITCH_FAILED',
          errorMessage: importRes.error_message,
          stage: importRes.stage,
          symbol,
          timeframe,
        })
      );
      return { status: 'error' };
    }

    const handoff = importRes.handoff;
    if (
      !validateChartDatasetHandoff(handoff) ||
      handoff.symbol !== symbol ||
      handoff.timeframe !== timeframe ||
      handoff.is_empty ||
      handoff.bar_count <= 0 ||
      handoff.candles.length <= 0
    ) {
      deps.onClearOverlay();
      deps.onErrorToast(
        mapTimeframeSwitchErrorToToast({
          errorCode: 'NO_HISTORICAL_DATA',
          errorMessage: `Imported dataset for ${symbol} (${timeframe}) contained no verified historical bars.`,
          symbol,
          timeframe,
        })
      );
      return { status: 'error' };
    }

    deps.onOverlayUpdate({
      active: true,
      status: 'applying_updated_dataset',
      stage: 'applying_updated_dataset',
      message: 'Updating chart data...',
      symbol,
      timeframe,
      switchId: activeSwitchId,
      awaitingImportId: handoff.import_id,
    });
    deps.onApplyVerifiedHandoff(handoff, 'import');
    deps.onClearOverlay();
    return { status: 'switched_import', handoff };
  } catch (err) {
    if (deps.isStale()) {
      return { status: 'stale' };
    }
    const msg = err instanceof Error ? err.message : String(err);
    deps.log?.error?.('TimeframeSwitch', `Unexpected failure switching to ${symbol} (${timeframe}): ${msg}`);
    deps.onClearOverlay();
    deps.onErrorToast(
      mapTimeframeSwitchErrorToToast({
        errorCode: 'TIMEFRAME_SWITCH_FAILED',
        errorMessage: msg,
        symbol,
        timeframe,
      })
    );
    return { status: 'error' };
  } finally {
    try {
      unsubscribeProgress?.();
    } catch {
      /* ignore unsubscribe failure */
    }
    if (!deps.isStale()) {
      deps.onTrackActiveSwitchId(null);
    }
  }
}
