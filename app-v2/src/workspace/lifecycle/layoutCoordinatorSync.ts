import { resolveStepTimeframeInfo } from '../../features/charting-workspace/state/replayStepInterval.ts';
import type { ChartSlotState } from '../../features/charting-workspace/types/workspace.ts';
import type { ChartSwitchResult, LayoutTransitionResult, ManagedChartRecord } from '../contracts.ts';
import type { ChartSwitchCoordinator } from './ChartSwitchCoordinator.ts';
import type { WorkspaceLifecycleController } from './WorkspaceLifecycleController.ts';

export interface ChartInitObserver {
  onStart?: (chart: ManagedChartRecord, canonicalTf: string) => void;
  onResult?: (chart: ManagedChartRecord, canonicalTf: string, res: ChartSwitchResult) => void;
}

/**
 * Shared chart initialization path used by both initial workspace bootstrap
 * and newly created charts during layout expansion.
 */
export async function initializeChartsWithCoordinator(params: {
  charts: ManagedChartRecord[];
  switchCoord: ChartSwitchCoordinator;
  brokerTimezone: string | null;
  observer?: ChartInitObserver;
}): Promise<ChartSwitchResult[]> {
  const { charts, switchCoord, brokerTimezone, observer } = params;
  const tasks = charts.map(async (chart) => {
    const tfInfo = resolveStepTimeframeInfo(chart.timeframe);
    const canonicalTf = tfInfo?.canonicalId ?? chart.timeframe;
    observer?.onStart?.(chart, canonicalTf);
    const res = await switchCoord.switchChart({
      chartId: chart.chartId,
      symbol: chart.symbol,
      timeframe: canonicalTf,
      durationMs: tfInfo?.durationMs ?? null,
      brokerTimezone,
    });
    observer?.onResult?.(chart, canonicalTf, res);
    return res;
  });
  return Promise.all(tasks);
}

/**
 * Synchronize ChartSwitchCoordinator, SymbolStreamManager, and CandleAggregatorManager
 * with a committed WorkspaceLifecycleController layout transition:
 * - Releases removed charts cleanly.
 * - Preserves surviving charts untouched (no duplicate subscriptions).
 * - Initializes newly created charts through the shared ChartSwitchCoordinator path.
 */
export async function syncLayoutTransitionWithCoordinator(params: {
  transitionResult: LayoutTransitionResult;
  lifecycle: WorkspaceLifecycleController;
  switchCoord: ChartSwitchCoordinator;
  brokerTimezone: string | null;
  observer?: ChartInitObserver;
}): Promise<ChartSwitchResult[]> {
  const { transitionResult, lifecycle, switchCoord, brokerTimezone, observer } = params;
  if (!transitionResult.ok) {
    return [];
  }

  for (const removedId of transitionResult.removedChartIds) {
    await switchCoord.releaseChart(removedId);
  }

  const createdCharts = transitionResult.createdChartIds
    .map((id) => lifecycle.identity.getChart(id))
    .filter((rec): rec is ManagedChartRecord => Boolean(rec && !rec.disposed));

  if (createdCharts.length === 0) {
    return [];
  }

  return initializeChartsWithCoordinator({
    charts: createdCharts,
    switchCoord,
    brokerTimezone,
    observer,
  });
}

/**
 * Synchronize UI slot state (activeSlotIndex + per-slot symbol/timeframe) with
 * WorkspaceLifecycleController and ChartSwitchCoordinator using stable chartIds
 * keyed by each chart's visualSlotIndex.
 */
export function syncSlotMarketsWithRuntime(params: {
  slots: ChartSlotState[];
  activeSlotIndex: number;
  lifecycle: WorkspaceLifecycleController;
  switchCoord: ChartSwitchCoordinator;
  brokerTimezone: string | null;
  lastDispatchedMarketByChart: Map<string, string>;
  onSwitchStart?: (chart: ManagedChartRecord, targetSymbol: string, targetTf: string) => void;
  onSwitchResult?: (chart: ManagedChartRecord, targetSymbol: string, targetTf: string, res: ChartSwitchResult) => void;
}): Promise<ChartSwitchResult[]> {
  const {
    slots,
    activeSlotIndex,
    lifecycle,
    switchCoord,
    brokerTimezone,
    lastDispatchedMarketByChart,
    onSwitchStart,
    onSwitchResult,
  } = params;

  const activeChartAtSlot = lifecycle.identity.getChartBySlot(activeSlotIndex);
  if (activeChartAtSlot && lifecycle.identity.getActiveChartId() !== activeChartAtSlot.chartId) {
    lifecycle.identity.setActiveChart(activeChartAtSlot.chartId);
  }

  const charts = lifecycle.identity.getAllCharts();
  const activeIdSet = new Set(charts.map((c) => c.chartId));
  for (const key of Array.from(lastDispatchedMarketByChart.keys())) {
    if (!activeIdSet.has(key)) {
      lastDispatchedMarketByChart.delete(key);
    }
  }

  const tasks: Array<Promise<ChartSwitchResult>> = [];
  for (const chart of charts) {
    const slot = slots[chart.visualSlotIndex];
    const slotSymbol = typeof slot?.symbol === 'string' ? slot.symbol.trim() : '';
    if (!slotSymbol) continue;

    const tfInfo = resolveStepTimeframeInfo(slot.timeframe);
    const slotTf = tfInfo?.canonicalId ?? slot.timeframe;
    const currentTf = resolveStepTimeframeInfo(chart.timeframe)?.canonicalId ?? chart.timeframe;
    const targetKey = `${slotSymbol}::${slotTf}`;
    const committedKey = `${chart.symbol}::${currentTf}`;

    // If committed identity already matches and no different request is pending, skip
    if (committedKey === targetKey && lastDispatchedMarketByChart.get(chart.chartId) === targetKey) {
      continue;
    }
    // Avoid re-dispatching identical target while already dispatched
    if (lastDispatchedMarketByChart.get(chart.chartId) === targetKey) {
      continue;
    }
    // Skip if committed state already matches on initial seed
    if (committedKey === targetKey && !lastDispatchedMarketByChart.has(chart.chartId)) {
      lastDispatchedMarketByChart.set(chart.chartId, targetKey);
      continue;
    }

    lastDispatchedMarketByChart.set(chart.chartId, targetKey);
    onSwitchStart?.(chart, slotSymbol, slotTf);
    console.info(
      `[SYMBOL-SWITCH] Requested | chartId=${chart.chartId} | slot=${chart.visualSlotIndex} | ${chart.symbol}/${currentTf} -> ${slotSymbol}/${slotTf}`
    );

    const p = switchCoord
      .switchChart({
        chartId: chart.chartId,
        symbol: slotSymbol,
        timeframe: slotTf,
        durationMs: tfInfo?.durationMs ?? null,
        brokerTimezone,
      })
      .then((res) => {
        if (res.ok) {
          console.info(
            `[SYMBOL-SWITCH] Committed | chartId=${chart.chartId} | switchId=${res.switchId} | symbol=${res.symbol} | timeframe=${res.timeframe}`
          );
        } else if (res.cancelled) {
          console.warn(
            `[SYMBOL-SWITCH] Superseded/cancelled | chartId=${chart.chartId} | switchId=${res.switchId} | target=${slotSymbol}/${slotTf}`
          );
        } else {
          // Allow re-dispatch on retry if switch failed and rolled back
          const latest = lifecycle.identity.getChart(chart.chartId);
          if (latest) {
            const latestTf = resolveStepTimeframeInfo(latest.timeframe)?.canonicalId ?? latest.timeframe;
            lastDispatchedMarketByChart.set(chart.chartId, `${latest.symbol}::${latestTf}`);
          } else {
            lastDispatchedMarketByChart.delete(chart.chartId);
          }
          console.error(
            `[SYMBOL-SWITCH] Failed | chartId=${chart.chartId} | switchId=${res.switchId} | target=${slotSymbol}/${slotTf} | error=${res.error}`
          );
        }
        onSwitchResult?.(chart, slotSymbol, slotTf, res);
        return res;
      });
    tasks.push(p);
  }

  return Promise.all(tasks);
}
