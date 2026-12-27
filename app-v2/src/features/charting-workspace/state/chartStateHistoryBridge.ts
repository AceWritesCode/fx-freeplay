import type { ChartConfig } from '@luxalgo/vela';
import {
  ChartHistoryManager,
  type ChartHistoryId,
  type HistoryCommand,
} from './chartHistoryManager.ts';
import type { DeepPartial } from '../vela/velaChartController.ts';
import type { VelaCanvasExtras } from '../vela/velaCanvasSettings.ts';
import type { ChartSettingsState, ChartStyle } from '../types/workspace.ts';

export type IdentitySwitchOutcomeStatus =
  | 'switched_local'
  | 'switched_import'
  | 'stale'
  | 'cancelled'
  | 'error';

export interface IdentitySwitchOutcome {
  readonly status: IdentitySwitchOutcomeStatus;
}

export interface ChartSettingsHistorySnapshot {
  readonly chartSettings: ChartSettingsState;
  readonly chartStyle: ChartStyle;
  readonly symbolConfig: DeepPartial<ChartConfig>;
  readonly canvasConfig: DeepPartial<ChartConfig>;
  readonly canvasExtras: VelaCanvasExtras;
}

export interface TimezoneHistorySnapshot {
  readonly timezoneAdjustmentEnabled: boolean;
  readonly userTimezoneLabel: string;
}

let commandSequence = 0;

function createHistoryCommandId(prefix: string): string {
  commandSequence += 1;
  return `${prefix}:${Date.now().toString(36)}:${commandSequence}`;
}

/**
 * Deep-clones JSON-serializable state so history snapshots cannot be mutated by
 * subsequent UI edits or chart modal previews.
 */
export function cloneHistoryValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    if (Array.isArray(value)) {
      return [...value] as unknown as T;
    }
    return { ...value };
  }
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
}

export function areChartSettingsSnapshotsEqual(
  a: ChartSettingsHistorySnapshot,
  b: ChartSettingsHistorySnapshot
): boolean {
  return stableSerialize(a) === stableSerialize(b);
}

export function isSuccessfulIdentitySwitchStatus(
  status: IdentitySwitchOutcomeStatus
): boolean {
  return status === 'switched_local' || status === 'switched_import';
}

function assertIdentityOutcomeSucceeded(
  outcome: IdentitySwitchOutcome | boolean | void,
  description: string
): void {
  if (outcome === false) {
    throw new Error(`Failed to ${description}`);
  }
  if (
    outcome &&
    typeof outcome === 'object' &&
    'status' in outcome &&
    !isSuccessfulIdentitySwitchStatus(outcome.status)
  ) {
    throw new Error(`Failed to ${description} (status=${outcome.status})`);
  }
}

export function recordSymbolChangeCommand(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  beforeSymbol: string | null | undefined;
  afterSymbol: string | null | undefined;
  applySymbol: (
    symbol: string
  ) => Promise<IdentitySwitchOutcome | boolean | void> | IdentitySwitchOutcome | boolean | void;
}): boolean {
  const { history, chartId, beforeSymbol, afterSymbol, applySymbol } = params;
  const prev = beforeSymbol?.trim() || null;
  const next = afterSymbol?.trim() || null;
  if (!prev || !next || prev === next) {
    return false;
  }
  if (history.isApplyingHistory(chartId)) {
    return false;
  }

  const command: HistoryCommand = {
    id: createHistoryCommandId('sym'),
    chartId,
    category: 'identity',
    label: `Change symbol ${prev} → ${next}`,
    timestamp: Date.now(),
    async undo() {
      const res = await applySymbol(prev);
      assertIdentityOutcomeSucceeded(res, `restore symbol ${prev}`);
    },
    async redo() {
      const res = await applySymbol(next);
      assertIdentityOutcomeSucceeded(res, `reapply symbol ${next}`);
    },
  };

  return history.record(chartId, command, { source: 'user' });
}

export function recordTimeframeChangeCommand(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  beforeTimeframe: string | null | undefined;
  afterTimeframe: string | null | undefined;
  applyTimeframe: (
    timeframe: string
  ) => Promise<IdentitySwitchOutcome | boolean | void> | IdentitySwitchOutcome | boolean | void;
}): boolean {
  const { history, chartId, beforeTimeframe, afterTimeframe, applyTimeframe } = params;
  const prev = beforeTimeframe?.trim() || null;
  const next = afterTimeframe?.trim() || null;
  if (!prev || !next || prev === next) {
    return false;
  }
  if (history.isApplyingHistory(chartId)) {
    return false;
  }

  const command: HistoryCommand = {
    id: createHistoryCommandId('tf'),
    chartId,
    category: 'identity',
    label: `Change timeframe ${prev} → ${next}`,
    timestamp: Date.now(),
    async undo() {
      const res = await applyTimeframe(prev);
      assertIdentityOutcomeSucceeded(res, `restore timeframe ${prev}`);
    },
    async redo() {
      const res = await applyTimeframe(next);
      assertIdentityOutcomeSucceeded(res, `reapply timeframe ${next}`);
    },
  };

  return history.record(chartId, command, { source: 'user' });
}

export function recordChartStyleChangeCommand(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  beforeStyle: ChartStyle;
  afterStyle: ChartStyle;
  applyStyle: (style: ChartStyle) => Promise<void> | void;
}): boolean {
  const { history, chartId, beforeStyle, afterStyle, applyStyle } = params;
  if (beforeStyle === afterStyle) {
    return false;
  }
  if (history.isApplyingHistory(chartId)) {
    return false;
  }

  const command: HistoryCommand = {
    id: createHistoryCommandId('style'),
    chartId,
    category: 'settings',
    label: `Change chart type ${beforeStyle} → ${afterStyle}`,
    timestamp: Date.now(),
    async undo() {
      await applyStyle(beforeStyle);
    },
    async redo() {
      await applyStyle(afterStyle);
    },
  };

  return history.record(chartId, command, { source: 'user' });
}

export function recordTimezoneChangeCommand(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  before: TimezoneHistorySnapshot;
  after: TimezoneHistorySnapshot;
  applyTimezone: (snapshot: TimezoneHistorySnapshot) => Promise<void> | void;
}): boolean {
  const { history, chartId, before, after, applyTimezone } = params;
  if (
    before.userTimezoneLabel === after.userTimezoneLabel &&
    before.timezoneAdjustmentEnabled === after.timezoneAdjustmentEnabled
  ) {
    return false;
  }
  if (history.isApplyingHistory(chartId)) {
    return false;
  }

  const prevSnap = cloneHistoryValue(before);
  const nextSnap = cloneHistoryValue(after);

  const command: HistoryCommand = {
    id: createHistoryCommandId('tz'),
    chartId,
    category: 'settings',
    label: `Change timezone to ${nextSnap.userTimezoneLabel}`,
    timestamp: Date.now(),
    async undo() {
      await applyTimezone(cloneHistoryValue(prevSnap));
    },
    async redo() {
      await applyTimezone(cloneHistoryValue(nextSnap));
    },
  };

  return history.record(chartId, command, { source: 'user' });
}

export function recordChartSettingsCommitCommand(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  before: ChartSettingsHistorySnapshot;
  after: ChartSettingsHistorySnapshot;
  applySnapshot: (
    snapshot: ChartSettingsHistorySnapshot
  ) => Promise<void> | void;
}): boolean {
  const { history, chartId, before, after, applySnapshot } = params;
  const prevSnap = cloneHistoryValue(before);
  const nextSnap = cloneHistoryValue(after);
  if (areChartSettingsSnapshotsEqual(prevSnap, nextSnap)) {
    return false;
  }
  if (history.isApplyingHistory(chartId)) {
    return false;
  }

  const command: HistoryCommand = {
    id: createHistoryCommandId('settings'),
    chartId,
    category: 'settings',
    label: 'Update chart settings',
    timestamp: Date.now(),
    async undo() {
      await applySnapshot(cloneHistoryValue(prevSnap));
    },
    async redo() {
      await applySnapshot(cloneHistoryValue(nextSnap));
    },
  };

  return history.record(chartId, command, { source: 'user' });
}
