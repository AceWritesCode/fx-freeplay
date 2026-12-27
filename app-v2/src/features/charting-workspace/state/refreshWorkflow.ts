import type { Mt5ChartDatasetHandoff } from '@v2/types/electron';
import { validateChartDatasetHandoff } from '../import/importWizardLogic.ts';
import type { ChartSlotState } from '../types/workspace';

export type RefreshTriggerSource = 'manual' | 'auto' | 'switch';

export type AutoRefreshStatus = 'idle' | 'checking' | 'updating' | 'awaiting_chart';

export type TimeframeSwitchStage =
  | 'idle'
  | 'loading_cached_data'
  | 'refreshing_market_data'
  | 'applying_updated_dataset'
  | 'ready'
  | 'error'
  | 'cancelled';

export interface AutoRefreshOverlayState {
  active: boolean;
  status: AutoRefreshStatus | TimeframeSwitchStage;
  stage?: TimeframeSwitchStage;
  message: string;
  symbol: string | null;
  timeframe: string | null;
  refreshId: string | null;
  awaitingImportId: string | null;
  targetSlotIndex?: number | null;
  targetSlotIndices?: number[] | null;
  progress?: number | null;
}

export const INITIAL_AUTO_REFRESH_STATE: AutoRefreshOverlayState = {
  active: false,
  status: 'idle',
  stage: 'idle',
  message: 'Checking for updates...',
  symbol: null,
  timeframe: null,
  refreshId: null,
  awaitingImportId: null,
  targetSlotIndex: null,
  targetSlotIndices: null,
  progress: null,
};

export interface AutoRefreshEligibilityInput {
  restorationStatus: 'restoring' | 'restored' | 'empty' | 'error';
  activeSlot: ChartSlotState | undefined;
  handoff: Mt5ChartDatasetHandoff | null;
  isRefreshing: boolean;
  alreadyTriggeredForEntry: boolean;
}

/**
 * Automatic refresh is permitted strictly when a verified, usable restored dataset
 * matches the active slot and no refresh is currently in flight or already initiated
 * for this workspace entry.
 */
export function shouldStartAutoRefresh(input: AutoRefreshEligibilityInput): boolean {
  if (input.alreadyTriggeredForEntry || input.isRefreshing) {
    return false;
  }
  if (input.restorationStatus !== 'restored') {
    return false;
  }
  const slotSymbol = input.activeSlot?.symbol?.trim() || '';
  const slotTimeframe = input.activeSlot?.timeframe?.trim() || '';
  if (!slotSymbol || !slotTimeframe || !input.handoff) {
    return false;
  }
  if (!validateChartDatasetHandoff(input.handoff)) {
    return false;
  }
  if (
    input.handoff.symbol !== slotSymbol ||
    input.handoff.timeframe !== slotTimeframe
  ) {
    return false;
  }
  return Boolean(input.handoff.account_id && input.handoff.account_id.trim());
}

/**
 * Maps Python RefreshCoordinator stages into concise user-facing overlay status copy.
 */
export function getAutoRefreshStatusForStage(stage?: string | null): {
  status: 'checking' | 'updating';
  message: string;
} {
  switch (stage) {
    case 'fetching_updates':
    case 'fetching_history':
    case 'validating_data':
    case 'saving_data':
    case 'verifying_data':
      return { status: 'updating', message: 'Updating chart data...' };
    default:
      return { status: 'checking', message: 'Checking for updates...' };
  }
}

export interface RefreshTargetSnapshot {
  epoch: number;
  slotIndex: number;
  symbol: string;
  timeframe: string;
}

export function isRefreshResponseStale(
  target: RefreshTargetSnapshot,
  live: { epoch: number; slots: ChartSlotState[] }
): boolean {
  if (live.epoch !== target.epoch) {
    return true;
  }
  const liveSlot = live.slots[target.slotIndex];
  if (!liveSlot) {
    return true;
  }
  return (
    liveSlot.symbol !== target.symbol ||
    liveSlot.timeframe !== target.timeframe
  );
}
