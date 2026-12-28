import { readRecord, writeRecord } from '../../../persistence/db.ts';
import {
  V2_PREFERENCE_KEYS,
  V2_STORES,
  type DrawingToolTemplatesMap,
  type PersistedDrawingToolTemplates,
} from '../../../persistence/schema.ts';

export interface DrawingTemplatesControlLike {
  toolTemplates?(): DrawingToolTemplatesMap;
  setToolTemplates?(map: DrawingToolTemplatesMap): void;
}

export interface DrawingTemplatesChartLike {
  drawings?: DrawingTemplatesControlLike;
  on?(event: string, listener: (payload: unknown) => void): (() => void) | void;
}

export interface DrawingTemplatesStorageLike {
  load(): Promise<DrawingToolTemplatesMap | null>;
  save(templates: DrawingToolTemplatesMap): Promise<void>;
}

const defaultStorage: DrawingTemplatesStorageLike = {
  async load(): Promise<DrawingToolTemplatesMap | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const record = await readRecord<PersistedDrawingToolTemplates>(
        V2_STORES.PREFERENCES,
        V2_PREFERENCE_KEYS.DRAWING_TOOL_TEMPLATES
      );
      if (record && typeof record === 'object' && record.templates) {
        return normalizeDrawingToolTemplatesMap(record.templates);
      }
      return null;
    } catch (err) {
      console.warn('[DrawingTemplates] Failed to read templates from IndexedDB:', err);
      return null;
    }
  },
  async save(templates: DrawingToolTemplatesMap): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const payload: PersistedDrawingToolTemplates = {
        version: 1,
        templates,
        updatedAt: Date.now(),
      };
      await writeRecord(
        V2_STORES.PREFERENCES,
        V2_PREFERENCE_KEYS.DRAWING_TOOL_TEMPLATES,
        payload
      );
    } catch (err) {
      console.warn('[DrawingTemplates] Failed to persist templates to IndexedDB:', err);
    }
  },
};

export function normalizeDrawingToolTemplatesMap(raw: unknown): DrawingToolTemplatesMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: DrawingToolTemplatesMap = {};
  for (const [toolType, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!toolType || !Array.isArray(list)) continue;
    const valid = list.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry));
    if (valid.length > 0) {
      out[toolType] = clonePlainTemplates(valid);
    }
  }
  return out;
}

function clonePlainTemplates<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

const attachedCharts = new Set<DrawingTemplatesChartLike>();
let cachedTemplates: DrawingToolTemplatesMap | null = null;
let loadPromise: Promise<DrawingToolTemplatesMap> | null = null;
let applyingTemplates = false;
let mutationVersion = 0;
let writeQueue: Promise<void> = Promise.resolve();
let activeStorage: DrawingTemplatesStorageLike = defaultStorage;

function applyToChart(chart: DrawingTemplatesChartLike, templates: DrawingToolTemplatesMap): void {
  if (typeof chart.drawings?.setToolTemplates !== 'function') return;
  const prev = applyingTemplates;
  applyingTemplates = true;
  try {
    chart.drawings.setToolTemplates(clonePlainTemplates(templates));
  } finally {
    applyingTemplates = prev;
  }
}

function broadcastToOthers(
  source: DrawingTemplatesChartLike,
  templates: DrawingToolTemplatesMap
): void {
  for (const chart of attachedCharts) {
    if (chart === source) continue;
    applyToChart(chart, templates);
  }
}

function enqueueSave(storage: DrawingTemplatesStorageLike, templates: DrawingToolTemplatesMap): void {
  const snapshot = clonePlainTemplates(templates);
  writeQueue = writeQueue
    .then(() => storage.save(snapshot))
    .catch((err) => {
      console.warn('[DrawingTemplates] Template save queue error:', err);
    });
}

function ensureLoaded(storage: DrawingTemplatesStorageLike): Promise<DrawingToolTemplatesMap> {
  if (cachedTemplates !== null) {
    return Promise.resolve(cachedTemplates);
  }
  if (!loadPromise) {
    const startVersion = mutationVersion;
    loadPromise = storage
      .load()
      .then((loaded) => {
        const normalized = normalizeDrawingToolTemplatesMap(loaded);
        // Never let an older async load overwrite templates saved while loading.
        if (mutationVersion === startVersion) {
          cachedTemplates = normalized;
          for (const chart of attachedCharts) {
            applyToChart(chart, normalized);
          }
          return normalized;
        }
        return cachedTemplates ?? normalized;
      })
      .catch(() => cachedTemplates ?? {})
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

/**
 * Globally persists Vela drawing style templates/presets in the existing V2 UI IndexedDB
 * (`app_preferences` store, key `drawing_tool_templates`) and keeps all mounted chart
 * instances (single-chart and multi-chart cells) synchronized in real time.
 */
export function attachDrawingTemplatesSync(
  chart: DrawingTemplatesChartLike,
  options?: { storage?: DrawingTemplatesStorageLike }
): () => void {
  if (
    typeof chart.drawings?.toolTemplates !== 'function' ||
    typeof chart.drawings?.setToolTemplates !== 'function'
  ) {
    return () => {};
  }

  const storage = options?.storage ?? activeStorage;
  if (options?.storage) {
    activeStorage = options.storage;
  }

  let disposed = false;
  attachedCharts.add(chart);

  if (cachedTemplates !== null) {
    applyToChart(chart, cachedTemplates);
  } else {
    void ensureLoaded(storage);
  }

  const unsub =
    typeof chart.on === 'function'
      ? chart.on('drawing:templates', () => {
          if (disposed || applyingTemplates) return;
          if (typeof chart.drawings?.toolTemplates !== 'function') return;
          const next = normalizeDrawingToolTemplatesMap(chart.drawings.toolTemplates());
          mutationVersion += 1;
          cachedTemplates = next;
          broadcastToOthers(chart, next);
          enqueueSave(storage, next);
        })
      : undefined;

  return () => {
    if (disposed) return;
    disposed = true;
    attachedCharts.delete(chart);
    if (typeof unsub === 'function') {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
  };
}

/** Resets module state between unit tests. */
export function resetDrawingTemplatesSyncForTests(storage?: DrawingTemplatesStorageLike): void {
  attachedCharts.clear();
  cachedTemplates = null;
  loadPromise = null;
  applyingTemplates = false;
  mutationVersion = 0;
  writeQueue = Promise.resolve();
  activeStorage = storage ?? defaultStorage;
}
