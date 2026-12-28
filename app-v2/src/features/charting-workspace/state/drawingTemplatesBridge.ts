import { readRecord, writeRecord } from '../../../persistence/db.ts';
import {
  V2_PREFERENCE_KEYS,
  V2_STORES,
  type DrawingToolDefaultsMap,
  type DrawingToolTemplatesMap,
  type PersistedDrawingToolTemplates,
} from '../../../persistence/schema.ts';

export interface DrawingTemplatesControlLike {
  toolTemplates?(): DrawingToolTemplatesMap;
  setToolTemplates?(map: DrawingToolTemplatesMap): void;
  toolDefaults?(): DrawingToolDefaultsMap;
  setToolDefaults?(map: DrawingToolDefaultsMap): void;
}

export interface DrawingTemplatesChartLike {
  drawings?: DrawingTemplatesControlLike;
  on?(event: string, listener: (payload: unknown) => void): (() => void) | void;
}

export interface DrawingTemplatesBundle {
  templates: DrawingToolTemplatesMap;
  defaults: DrawingToolDefaultsMap;
}

export interface DrawingTemplatesStorageLike {
  load(): Promise<DrawingTemplatesBundle | DrawingToolTemplatesMap | null>;
  save(bundle: DrawingTemplatesBundle): Promise<void>;
}

function isBundle(raw: unknown): raw is DrawingTemplatesBundle {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return 'templates' in r && typeof r.templates === 'object' && r.templates !== null;
}

const defaultStorage: DrawingTemplatesStorageLike = {
  async load(): Promise<DrawingTemplatesBundle | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const record = await readRecord<PersistedDrawingToolTemplates>(
        V2_STORES.PREFERENCES,
        V2_PREFERENCE_KEYS.DRAWING_TOOL_TEMPLATES
      );
      if (record && typeof record === 'object') {
        return {
          templates: normalizeDrawingToolTemplatesMap(record.templates),
          defaults: normalizeDrawingToolDefaultsMap(record.defaults),
        };
      }
      return null;
    } catch (err) {
      console.warn('[DrawingTemplates] Failed to read templates from IndexedDB:', err);
      return null;
    }
  },
  async save(bundle: DrawingTemplatesBundle): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const payload: PersistedDrawingToolTemplates = {
        version: 1,
        templates: bundle.templates,
        defaults: bundle.defaults,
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
      out[toolType] = clonePlain(valid);
    }
  }
  return out;
}

export function normalizeDrawingToolDefaultsMap(raw: unknown): DrawingToolDefaultsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: DrawingToolDefaultsMap = {};
  for (const [toolType, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!toolType || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    out[toolType] = clonePlain(value as Record<string, unknown>);
  }
  return out;
}

function normalizeBundle(
  raw: DrawingTemplatesBundle | DrawingToolTemplatesMap | null
): DrawingTemplatesBundle {
  if (!raw) return { templates: {}, defaults: {} };
  if (isBundle(raw)) {
    return {
      templates: normalizeDrawingToolTemplatesMap(raw.templates),
      defaults: normalizeDrawingToolDefaultsMap(raw.defaults),
    };
  }
  return {
    templates: normalizeDrawingToolTemplatesMap(raw),
    defaults: {},
  };
}

function clonePlain<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

const attachedCharts = new Set<DrawingTemplatesChartLike>();
let cachedTemplates: DrawingToolTemplatesMap | null = null;
let cachedDefaults: DrawingToolDefaultsMap | null = null;
let loadPromise: Promise<DrawingTemplatesBundle> | null = null;
let applyingTemplates = false;
let applyingDefaults = false;
let templatesMutationVersion = 0;
let defaultsMutationVersion = 0;
let writeQueue: Promise<void> = Promise.resolve();
let activeStorage: DrawingTemplatesStorageLike = defaultStorage;

function applyTemplatesToChart(
  chart: DrawingTemplatesChartLike,
  templates: DrawingToolTemplatesMap
): void {
  if (typeof chart.drawings?.setToolTemplates !== 'function') return;
  const prev = applyingTemplates;
  applyingTemplates = true;
  try {
    chart.drawings.setToolTemplates(clonePlain(templates));
  } finally {
    applyingTemplates = prev;
  }
}

function applyDefaultsToChart(
  chart: DrawingTemplatesChartLike,
  defaults: DrawingToolDefaultsMap
): void {
  if (typeof chart.drawings?.setToolDefaults !== 'function') return;
  const prev = applyingDefaults;
  applyingDefaults = true;
  try {
    chart.drawings.setToolDefaults(clonePlain(defaults));
  } finally {
    applyingDefaults = prev;
  }
}

function broadcastTemplatesToOthers(
  source: DrawingTemplatesChartLike,
  templates: DrawingToolTemplatesMap
): void {
  for (const chart of attachedCharts) {
    if (chart === source) continue;
    applyTemplatesToChart(chart, templates);
  }
}

function broadcastDefaultsToOthers(
  source: DrawingTemplatesChartLike,
  defaults: DrawingToolDefaultsMap
): void {
  for (const chart of attachedCharts) {
    if (chart === source) continue;
    applyDefaultsToChart(chart, defaults);
  }
}

function enqueueSave(storage: DrawingTemplatesStorageLike): void {
  const snapshot: DrawingTemplatesBundle = {
    templates: clonePlain(cachedTemplates ?? {}),
    defaults: clonePlain(cachedDefaults ?? {}),
  };
  writeQueue = writeQueue
    .then(() => storage.save(snapshot))
    .catch((err) => {
      console.warn('[DrawingTemplates] Template save queue error:', err);
    });
}

function ensureLoaded(storage: DrawingTemplatesStorageLike): Promise<DrawingTemplatesBundle> {
  if (cachedTemplates !== null && cachedDefaults !== null) {
    return Promise.resolve({ templates: cachedTemplates, defaults: cachedDefaults });
  }
  if (!loadPromise) {
    const startTemplatesVer = templatesMutationVersion;
    const startDefaultsVer = defaultsMutationVersion;
    loadPromise = storage
      .load()
      .then((loaded) => {
        const bundle = normalizeBundle(loaded);
        // Never let an older async load overwrite templates/defaults saved while loading.
        if (templatesMutationVersion === startTemplatesVer) {
          cachedTemplates = bundle.templates;
          for (const chart of attachedCharts) {
            applyTemplatesToChart(chart, bundle.templates);
          }
        }
        if (defaultsMutationVersion === startDefaultsVer) {
          cachedDefaults = bundle.defaults;
          for (const chart of attachedCharts) {
            applyDefaultsToChart(chart, bundle.defaults);
          }
        }
        return {
          templates: cachedTemplates ?? bundle.templates,
          defaults: cachedDefaults ?? bundle.defaults,
        };
      })
      .catch(() => ({
        templates: cachedTemplates ?? {},
        defaults: cachedDefaults ?? {},
      }))
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

/**
 * Globally persists Vela drawing style templates (`toolTemplates`) and remembered new-drawing
 * defaults (`toolDefaults`) in the existing V2 UI IndexedDB (`app_preferences` store, key
 * `drawing_tool_templates`) and keeps all mounted chart instances (single-chart and multi-chart
 * cells) synchronized in real time.
 */
export function attachDrawingTemplatesSync(
  chart: DrawingTemplatesChartLike,
  options?: { storage?: DrawingTemplatesStorageLike }
): () => void {
  const hasTemplatesApi =
    typeof chart.drawings?.toolTemplates === 'function' &&
    typeof chart.drawings?.setToolTemplates === 'function';
  const hasDefaultsApi =
    typeof chart.drawings?.toolDefaults === 'function' &&
    typeof chart.drawings?.setToolDefaults === 'function';
  if (!hasTemplatesApi && !hasDefaultsApi) {
    return () => {};
  }

  const storage = options?.storage ?? activeStorage;
  if (options?.storage) {
    activeStorage = options.storage;
  }

  let disposed = false;
  attachedCharts.add(chart);

  if (cachedTemplates !== null || cachedDefaults !== null) {
    if (cachedTemplates !== null) applyTemplatesToChart(chart, cachedTemplates);
    if (cachedDefaults !== null) applyDefaultsToChart(chart, cachedDefaults);
  }
  if (cachedTemplates === null || cachedDefaults === null) {
    void ensureLoaded(storage);
  }

  const unsubs: Array<() => void> = [];
  if (typeof chart.on === 'function') {
    if (hasTemplatesApi) {
      const u = chart.on('drawing:templates', () => {
        if (disposed || applyingTemplates) return;
        const next = normalizeDrawingToolTemplatesMap(chart.drawings!.toolTemplates!());
        templatesMutationVersion += 1;
        cachedTemplates = next;
        if (cachedDefaults === null && typeof chart.drawings?.toolDefaults === 'function') {
          cachedDefaults = normalizeDrawingToolDefaultsMap(chart.drawings.toolDefaults());
        }
        broadcastTemplatesToOthers(chart, next);
        enqueueSave(storage);
      });
      if (typeof u === 'function') unsubs.push(u);
    }

    if (hasDefaultsApi) {
      const u = chart.on('drawing:defaults', () => {
        if (disposed || applyingDefaults) return;
        const next = normalizeDrawingToolDefaultsMap(chart.drawings!.toolDefaults!());
        defaultsMutationVersion += 1;
        cachedDefaults = next;
        if (cachedTemplates === null && typeof chart.drawings?.toolTemplates === 'function') {
          cachedTemplates = normalizeDrawingToolTemplatesMap(chart.drawings.toolTemplates());
        }
        broadcastDefaultsToOthers(chart, next);
        enqueueSave(storage);
      });
      if (typeof u === 'function') unsubs.push(u);
    }
  }

  return () => {
    if (disposed) return;
    disposed = true;
    attachedCharts.delete(chart);
    for (const unsub of unsubs) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubs.length = 0;
  };
}

/** Resets module state between unit tests. */
export function resetDrawingTemplatesSyncForTests(storage?: DrawingTemplatesStorageLike): void {
  attachedCharts.clear();
  cachedTemplates = null;
  cachedDefaults = null;
  loadPromise = null;
  applyingTemplates = false;
  applyingDefaults = false;
  templatesMutationVersion = 0;
  defaultsMutationVersion = 0;
  writeQueue = Promise.resolve();
  activeStorage = storage ?? defaultStorage;
}
