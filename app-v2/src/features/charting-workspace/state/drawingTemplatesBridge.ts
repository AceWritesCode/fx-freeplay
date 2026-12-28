import { readRecord, writeRecord } from '../../../persistence/db.ts';
import {
  V2_PREFERENCE_KEYS,
  V2_STORES,
  type DrawingTemplateSnapshot,
  type DrawingTemplateSnapshotsMap,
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
  snapshots?: DrawingTemplateSnapshotsMap;
}

export interface DrawingTemplatesStorageLike {
  load(): Promise<DrawingTemplatesBundle | DrawingToolTemplatesMap | null>;
  save(bundle: DrawingTemplatesBundle): Promise<void>;
}

export interface SnapshotSourceDrawingLike {
  type?: string;
  style?: Record<string, unknown>;
  text?: Record<string, unknown>;
  showOn?: string[];
  serialize?: () => { props?: Record<string, unknown> };
}

function isBundle(raw: unknown): raw is DrawingTemplatesBundle {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return 'templates' in r && typeof r.templates === 'object' && r.templates !== null;
}

function makeSnapshotKey(toolType: string, name: string): string {
  return `${toolType.trim()}::${name.trim()}`;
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
          snapshots: normalizeDrawingTemplateSnapshotsMap(record.snapshots),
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
        snapshots: bundle.snapshots ?? {},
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

export function normalizeDrawingTemplateSnapshotsMap(raw: unknown): DrawingTemplateSnapshotsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: DrawingTemplateSnapshotsMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const snap: DrawingTemplateSnapshot = {};
    if (v.style && typeof v.style === 'object' && !Array.isArray(v.style)) {
      snap.style = clonePlain(v.style as Record<string, unknown>);
    }
    if (v.text && typeof v.text === 'object' && !Array.isArray(v.text)) {
      snap.text = clonePlain(v.text as Record<string, unknown>);
    }
    if (v.showOn === null) {
      snap.showOn = null;
    } else if (Array.isArray(v.showOn)) {
      snap.showOn = v.showOn.filter((item): item is string => typeof item === 'string');
    }
    if (v.props && typeof v.props === 'object' && !Array.isArray(v.props)) {
      snap.props = clonePlain(v.props as Record<string, unknown>);
    }
    out[key] = snap;
  }
  return out;
}

/**
 * Captures the full preset snapshot from a drawing, preserving properties that Vela's
 * native `captureToolDefaults` strips (`text.value` and `showOn` timeframe visibility).
 */
export function captureFullTemplateSnapshot(
  drawing: SnapshotSourceDrawingLike
): DrawingTemplateSnapshot {
  const snap: DrawingTemplateSnapshot = {};
  if (drawing.style && typeof drawing.style === 'object') {
    snap.style = clonePlain(drawing.style);
  }
  if (drawing.text && typeof drawing.text === 'object') {
    snap.text = clonePlain(drawing.text);
  }
  snap.showOn = Array.isArray(drawing.showOn) ? [...drawing.showOn] : null;
  const props = drawing.serialize?.()?.props;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    snap.props = clonePlain(props);
  }
  return snap;
}

/**
 * Converts a full preset snapshot into a Vela `d.applySettings(...)` patch object.
 */
export function templateSnapshotToSettingsPatch(
  snap: DrawingTemplateSnapshot
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (snap.style) {
    for (const [k, v] of Object.entries(snap.style)) {
      patch[`style.${k}`] = v;
    }
  }
  if (snap.text) {
    for (const [k, v] of Object.entries(snap.text)) {
      patch[`text.${k}`] = v;
    }
  }
  if (snap.showOn !== undefined) {
    patch.showOn = snap.showOn === null ? undefined : [...snap.showOn];
  }
  return patch;
}

function normalizeBundle(
  raw: DrawingTemplatesBundle | DrawingToolTemplatesMap | null
): Required<DrawingTemplatesBundle> {
  if (!raw) return { templates: {}, defaults: {}, snapshots: {} };
  if (isBundle(raw)) {
    return {
      templates: normalizeDrawingToolTemplatesMap(raw.templates),
      defaults: normalizeDrawingToolDefaultsMap(raw.defaults),
      snapshots: normalizeDrawingTemplateSnapshotsMap(raw.snapshots),
    };
  }
  return {
    templates: normalizeDrawingToolTemplatesMap(raw),
    defaults: {},
    snapshots: {},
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
let cachedSnapshots: DrawingTemplateSnapshotsMap | null = null;
let loadPromise: Promise<Required<DrawingTemplatesBundle>> | null = null;
let applyingTemplates = false;
let applyingDefaults = false;
let templatesMutationVersion = 0;
let defaultsMutationVersion = 0;
let snapshotsMutationVersion = 0;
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
    snapshots: clonePlain(cachedSnapshots ?? {}),
  };
  writeQueue = writeQueue
    .then(() => storage.save(snapshot))
    .catch((err) => {
      console.warn('[DrawingTemplates] Template save queue error:', err);
    });
}

export function getDrawingTemplateSnapshot(
  toolType: string | undefined,
  name: string | undefined
): DrawingTemplateSnapshot | undefined {
  if (!toolType || !name || !cachedSnapshots) return undefined;
  const found = cachedSnapshots[makeSnapshotKey(toolType, name)];
  return found ? clonePlain(found) : undefined;
}

export function saveDrawingTemplateSnapshot(
  toolType: string | undefined,
  name: string | undefined,
  snapshot: DrawingTemplateSnapshot
): void {
  if (!toolType || !name || !name.trim()) return;
  snapshotsMutationVersion += 1;
  cachedSnapshots = {
    ...(cachedSnapshots ?? {}),
    [makeSnapshotKey(toolType, name)]: clonePlain(snapshot),
  };
  enqueueSave(activeStorage);
}

export function removeDrawingTemplateSnapshot(
  toolType: string | undefined,
  name: string | undefined
): void {
  if (!toolType || !name || !cachedSnapshots) return;
  const key = makeSnapshotKey(toolType, name);
  if (!(key in cachedSnapshots)) return;
  snapshotsMutationVersion += 1;
  const next = { ...cachedSnapshots };
  delete next[key];
  cachedSnapshots = next;
  enqueueSave(activeStorage);
}

function ensureLoaded(
  storage: DrawingTemplatesStorageLike
): Promise<Required<DrawingTemplatesBundle>> {
  if (cachedTemplates !== null && cachedDefaults !== null && cachedSnapshots !== null) {
    return Promise.resolve({
      templates: cachedTemplates,
      defaults: cachedDefaults,
      snapshots: cachedSnapshots,
    });
  }
  if (!loadPromise) {
    const startTemplatesVer = templatesMutationVersion;
    const startDefaultsVer = defaultsMutationVersion;
    const startSnapshotsVer = snapshotsMutationVersion;
    loadPromise = storage
      .load()
      .then((loaded) => {
        const bundle = normalizeBundle(loaded);
        // Never let an older async load overwrite templates/defaults/snapshots saved while loading.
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
        if (snapshotsMutationVersion === startSnapshotsVer) {
          cachedSnapshots = bundle.snapshots;
        }
        return {
          templates: cachedTemplates ?? bundle.templates,
          defaults: cachedDefaults ?? bundle.defaults,
          snapshots: cachedSnapshots ?? bundle.snapshots,
        };
      })
      .catch(() => ({
        templates: cachedTemplates ?? {},
        defaults: cachedDefaults ?? {},
        snapshots: cachedSnapshots ?? {},
      }))
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

/**
 * Globally persists Vela drawing style templates (`toolTemplates`), remembered new-drawing
 * defaults (`toolDefaults`), and full preset snapshots (including `text.value` and `showOn`
 * timeframe visibility) in the existing V2 UI IndexedDB (`app_preferences` store, key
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
  if (cachedTemplates === null || cachedDefaults === null || cachedSnapshots === null) {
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
  cachedSnapshots = null;
  loadPromise = null;
  applyingTemplates = false;
  applyingDefaults = false;
  templatesMutationVersion = 0;
  defaultsMutationVersion = 0;
  snapshotsMutationVersion = 0;
  writeQueue = Promise.resolve();
  activeStorage = storage ?? defaultStorage;
}
