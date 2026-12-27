import type { IndicatorHandle, InputValue, RunIndicatorResult } from '@luxalgo/vela';
import { chartIndicatorsRepository } from '../../persistence/chartIndicatorsRepository.ts';
import { pineScriptsRepository } from '../../persistence/pineScriptsRepository.ts';
import type { PersistedChartIndicator } from '../../persistence/schema.ts';

export interface IndicatorChartLike {
  indicators?(): readonly IndicatorHandle[];
  addNativeIndicator?(
    type: string,
    options?: { inputs?: Record<string, InputValue> }
  ): IndicatorHandle | null;
  runIndicator?(
    source: string,
    options?: {
      id?: string;
      inputs?: Record<string, InputValue>;
      props?: Record<string, InputValue>;
      visible?: boolean;
      pane?: 'price' | string;
    }
  ): Promise<RunIndicatorResult>;
  addIndicator?(
    source: string,
    options?: {
      id?: string;
      inputs?: Record<string, InputValue>;
      props?: Record<string, InputValue>;
      visible?: boolean;
      pane?: 'price' | string;
    }
  ): IndicatorHandle | null;
  panes?: {
    list?(): readonly { id: string; indicators?: readonly string[] }[];
  };
  on?(event: string, listener: (payload: unknown) => void): (() => void) | void;
}

const scriptIdByInstance = new WeakMap<object, Map<string, string>>();

export function associateIndicatorScriptId(chart: unknown, instanceId: string, scriptId: string): void {
  if (!chart || typeof chart !== 'object' || !instanceId || !scriptId) return;
  let map = scriptIdByInstance.get(chart);
  if (!map) {
    map = new Map();
    scriptIdByInstance.set(chart, map);
  }
  map.set(instanceId, scriptId);
}

export function getAssociatedScriptId(chart: unknown, instanceId: string): string | undefined {
  if (!chart || typeof chart !== 'object' || !instanceId) return undefined;
  return scriptIdByInstance.get(chart)?.get(instanceId);
}

function resolvePaneId(chart: IndicatorChartLike, indicatorId: string): string {
  try {
    const panes = chart.panes?.list?.() ?? [];
    for (const p of panes) {
      if (Array.isArray(p.indicators) && p.indicators.includes(indicatorId)) {
        return p.id;
      }
    }
  } catch {
    /* ignore */
  }
  return 'price';
}

function safeCloneValues(val: unknown): Record<string, string | number | boolean> {
  if (!val || typeof val !== 'object') return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

export function snapshotChartIndicators(chart: unknown): PersistedChartIndicator[] {
  const c = chart as IndicatorChartLike | null;
  if (!c?.indicators) return [];
  const list = c.indicators() ?? [];
  return list.map((h, idx) => ({
    instanceId: h.id,
    title: h.title || h.nativeType || 'Indicator',
    scriptId: getAssociatedScriptId(c, h.id),
    nativeType: h.nativeType,
    sourceSnapshot: h.source,
    inputs: safeCloneValues(h.inputValues?.()),
    props: safeCloneValues(h.propValues?.()),
    visible: h.visible !== false,
    paneId: resolvePaneId(c, h.id),
    order: idx,
  }));
}

export function persistChartIndicators(chartKey: string, chart: unknown): void {
  if (!chartKey || !chart) return;
  const items = snapshotChartIndicators(chart);
  chartIndicatorsRepository.saveChartIndicators(chartKey, items);
}

export async function restoreChartIndicators(chartKey: string, chart: unknown): Promise<void> {
  const c = chart as IndicatorChartLike | null;
  if (!chartKey || !c) return;

  const saved = await chartIndicatorsRepository.getChartIndicators(chartKey);
  if (!saved.length) return;

  const liveIds = new Set((c.indicators?.() ?? []).map((h) => h.id));
  const sorted = [...saved].sort((a, b) => a.order - b.order);

  for (const item of sorted) {
    if (liveIds.has(item.instanceId)) continue;
    try {
      if (item.nativeType && typeof c.addNativeIndicator === 'function') {
        const created = c.addNativeIndicator(item.nativeType, {
          inputs: item.inputs,
        });
        if (created) {
          if (Object.keys(item.props).length > 0) {
            created.setProps?.(item.props);
          }
          if (!item.visible) {
            created.setVisible?.(false);
          }
        }
        continue;
      }

      let source = item.sourceSnapshot || '';
      if (item.scriptId) {
        const libScript = await pineScriptsRepository.getScript(item.scriptId);
        if (libScript?.source) {
          source = libScript.source;
        }
      }
      if (!source.trim()) continue;

      if (typeof c.runIndicator === 'function') {
        const res = await c.runIndicator(source, {
          id: item.instanceId,
          inputs: item.inputs,
          props: item.props,
          visible: item.visible,
        });
        if (res.ok && res.handle && item.scriptId) {
          associateIndicatorScriptId(c, res.handle.id, item.scriptId);
        }
      } else if (typeof c.addIndicator === 'function') {
        const created = c.addIndicator(source, {
          id: item.instanceId,
          inputs: item.inputs,
          props: item.props,
          visible: item.visible,
        });
        if (created && item.scriptId) {
          associateIndicatorScriptId(c, created.id, item.scriptId);
        }
      }
    } catch (err) {
      console.warn('[IndicatorBridge] Failed restoring indicator:', item.title, err);
    }
  }
}

export function attachIndicatorPersistence(chartKey: string, chart: unknown): () => void {
  const c = chart as IndicatorChartLike | null;
  if (!chartKey || !c?.on) return () => {};
  const unsubs: Array<(() => void) | undefined> = [];
  const onChange = () => persistChartIndicators(chartKey, c);
  for (const evt of [
    'indicator:added',
    'indicator:removed',
    'indicator:inputs',
    'indicator:visibility',
    'indicator:moved',
  ]) {
    try {
      const u = c.on(evt, onChange);
      if (typeof u === 'function') unsubs.push(u);
    } catch {
      /* ignore unsupported event */
    }
  }
  return () => {
    for (const u of unsubs) {
      try {
        u?.();
      } catch {
        /* ignore */
      }
    }
  };
}
