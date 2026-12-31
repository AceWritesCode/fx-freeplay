import { nativeIndicatorDescriptors } from '@luxalgo/vela';
import { pineScriptsRepository } from '@v2/persistence/pineScriptsRepository';
import type { PersistedChartIndicator } from '@v2/persistence/schema';
import {
  associateIndicatorScriptId,
  persistChartIndicators,
  type IndicatorChartLike,
} from './indicatorBridge';

export const FAVORITES_STORAGE_KEY = 'fx_v2_favorite_indicators_v1';
export const TEMPLATES_STORAGE_KEY = 'fx_v2_indicator_templates_v1';

export interface FavoriteIndicatorStore {
  builtin: string[];
  templates: string[];
}

export interface IndicatorTemplate {
  id: string;
  name: string;
  createdAt: number;
  indicators: PersistedChartIndicator[];
}

export function resolveDescriptorText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'default' in value) {
    return String((value as { default?: unknown }).default ?? '');
  }
  return String(value ?? '');
}

export function loadFavoriteIndicators(): FavoriteIndicatorStore {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return { builtin: [], templates: [] };
    const parsed = JSON.parse(raw) as Partial<FavoriteIndicatorStore>;
    return {
      builtin: Array.isArray(parsed.builtin)
        ? parsed.builtin.filter((x) => typeof x === 'string')
        : [],
      templates: Array.isArray(parsed.templates)
        ? parsed.templates.filter((x) => typeof x === 'string')
        : [],
    };
  } catch {
    return { builtin: [], templates: [] };
  }
}

export function saveFavoriteIndicators(store: FavoriteIndicatorStore): void {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

export function loadIndicatorTemplates(): IndicatorTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is IndicatorTemplate =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        typeof t.name === 'string' &&
        Array.isArray(t.indicators)
    );
  } catch {
    return [];
  }
}

export function saveIndicatorTemplates(list: IndicatorTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

export function getBuiltInTitleMap(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    for (const d of nativeIndicatorDescriptors()) {
      map.set(d.type, resolveDescriptorText(d.title));
    }
  } catch {
    /* ignore */
  }
  return map;
}

export async function applyIndicatorTemplateToChart(
  chart: unknown,
  chartKey: string,
  tpl: IndicatorTemplate
): Promise<{ addedCount: number; failures: string[] }> {
  const c = chart as IndicatorChartLike | null;
  if (!c) {
    return { addedCount: 0, failures: tpl.indicators.map((i) => i.title) };
  }
  const sorted = [...tpl.indicators].sort((a, b) => a.order - b.order);
  let addedCount = 0;
  const failures: string[] = [];

  for (const item of sorted) {
    try {
      if (item.nativeType && typeof c.addNativeIndicator === 'function') {
        const created = c.addNativeIndicator(item.nativeType, {
          inputs: item.inputs,
        });
        if (created) {
          if (item.props && Object.keys(item.props).length > 0) {
            created.setProps?.(item.props);
          }
          if (item.visible === false) {
            created.setVisible?.(false);
          }
          addedCount += 1;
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
      if (!source.trim()) {
        failures.push(item.title);
        continue;
      }

      if (typeof c.runIndicator === 'function') {
        const res = await c.runIndicator(source, {
          inputs: item.inputs,
          props: item.props,
          visible: item.visible,
        });
        if (res.ok) {
          if (res.handle && item.scriptId) {
            associateIndicatorScriptId(c, res.handle.id, item.scriptId);
          }
          addedCount += 1;
        } else {
          failures.push(item.title);
        }
      } else if (typeof c.addIndicator === 'function') {
        const created = c.addIndicator(source, {
          inputs: item.inputs,
          props: item.props,
          visible: item.visible,
        });
        if (created) {
          if (item.scriptId) {
            associateIndicatorScriptId(c, created.id, item.scriptId);
          }
          addedCount += 1;
        } else {
          failures.push(item.title);
        }
      }
    } catch {
      failures.push(item.title);
    }
  }

  persistChartIndicators(chartKey, c);
  return { addedCount, failures };
}
