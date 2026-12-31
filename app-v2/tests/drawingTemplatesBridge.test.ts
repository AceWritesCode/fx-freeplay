import assert from 'node:assert/strict';
import test from 'node:test';

import {
  attachDrawingTemplatesSync,
  captureFullTemplateSnapshot,
  getDrawingTemplateSnapshot,
  normalizeDrawingTemplateSnapshotsMap,
  normalizeDrawingToolDefaultsMap,
  normalizeDrawingToolTemplatesMap,
  removeDrawingTemplateSnapshot,
  resetDrawingTemplatesSyncForTests,
  saveDrawingTemplateSnapshot,
  templateSnapshotToSettingsPatch,
  type DrawingTemplatesBundle,
  type DrawingTemplatesChartLike,
  type DrawingTemplatesStorageLike,
} from '../src/features/charting-workspace/state/drawingTemplatesBridge.ts';
import type {
  DrawingToolDefaultsMap,
  DrawingToolTemplatesMap,
} from '../src/persistence/schema.ts';

function createMockChart(
  initialTemplates: DrawingToolTemplatesMap = {},
  initialDefaults: DrawingToolDefaultsMap = {}
) {
  let templates: DrawingToolTemplatesMap = JSON.parse(JSON.stringify(initialTemplates));
  let defaults: DrawingToolDefaultsMap = JSON.parse(JSON.stringify(initialDefaults));
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  const emit = (event: string, payload?: unknown) => {
    for (const fn of listeners.get(event) ?? []) {
      fn(payload);
    }
  };

  const chart: DrawingTemplatesChartLike = {
    drawings: {
      toolTemplates: () => JSON.parse(JSON.stringify(templates)),
      setToolTemplates: (map) => {
        const next = JSON.parse(JSON.stringify(map));
        if (JSON.stringify(next) === JSON.stringify(templates)) return;
        templates = next;
        emit('drawing:templates', { type: 'trendline' });
      },
      toolDefaults: () => JSON.parse(JSON.stringify(defaults)),
      setToolDefaults: (map) => {
        const next = JSON.parse(JSON.stringify(map));
        if (JSON.stringify(next) === JSON.stringify(defaults)) return;
        defaults = next;
        emit('drawing:defaults', { type: 'trendline' });
      },
    },
    on: (event, listener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return () => listeners.get(event)?.delete(listener);
    },
  };

  return {
    chart,
    getTemplates: () => templates,
    getDefaults: () => defaults,
    saveTemplate: (toolType: string, name: string, settings: Record<string, unknown>) => {
      const list = (templates[toolType] ?? []).filter(
        (t) => (t as { name?: string }).name !== name
      );
      templates[toolType] = [...list, { name, settings }];
      emit('drawing:templates', { type: toolType });
    },
    setDefault: (toolType: string, settings: Record<string, unknown>) => {
      defaults[toolType] = JSON.parse(JSON.stringify(settings));
      emit('drawing:defaults', { type: toolType });
    },
  };
}

function createMemoryStorage(initial: DrawingTemplatesBundle | DrawingToolTemplatesMap | null = null) {
  let stored: DrawingTemplatesBundle | null = initial
    ? 'templates' in initial
      ? JSON.parse(JSON.stringify(initial))
      : { templates: JSON.parse(JSON.stringify(initial)), defaults: {} }
    : null;
  let saveCount = 0;

  const storage: DrawingTemplatesStorageLike = {
    load: async () => (stored ? JSON.parse(JSON.stringify(stored)) : null),
    save: async (bundle) => {
      saveCount += 1;
      stored = JSON.parse(JSON.stringify(bundle));
    },
  };

  return {
    storage,
    getStored: () => stored,
    getSaveCount: () => saveCount,
  };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test('drawingTemplatesBridge - normalizes templates and defaults maps safely', () => {
  assert.deepEqual(normalizeDrawingToolTemplatesMap(null), {});
  assert.deepEqual(
    normalizeDrawingToolTemplatesMap({
      trendline: [{ name: 'Red', settings: { style: { lineColor: '#ff0000' } } }, 'bad', null],
      empty: [],
      notArray: { name: 'x' },
    }),
    {
      trendline: [{ name: 'Red', settings: { style: { lineColor: '#ff0000' } } }],
    }
  );

  assert.deepEqual(normalizeDrawingToolDefaultsMap(null), {});
  assert.deepEqual(
    normalizeDrawingToolDefaultsMap({
      trendline: { style: { lineColor: '#00ff00', lineWidth: 2 } },
      bad: 'nope',
      arr: [],
    }),
    {
      trendline: { style: { lineColor: '#00ff00', lineWidth: 2 } },
    }
  );
});

test('drawingTemplatesBridge - restores persisted templates and defaults onto mounted charts', async () => {
  const mem = createMemoryStorage({
    templates: {
      trendline: [{ name: 'Projection', settings: { style: { lineColor: '#2962ff' } } }],
    },
    defaults: {
      trendline: { style: { lineColor: '#2962ff', lineWidth: 3 } },
    },
  });
  resetDrawingTemplatesSyncForTests(mem.storage);

  const c1 = createMockChart();
  const c2 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);
  const off2 = attachDrawingTemplatesSync(c2.chart);

  await flushMicrotasks();

  assert.deepEqual(c1.getTemplates(), {
    trendline: [{ name: 'Projection', settings: { style: { lineColor: '#2962ff' } } }],
  });
  assert.deepEqual(c1.getDefaults(), {
    trendline: { style: { lineColor: '#2962ff', lineWidth: 3 } },
  });
  assert.deepEqual(c2.getTemplates(), c1.getTemplates());
  assert.deepEqual(c2.getDefaults(), c1.getDefaults());
  assert.equal(mem.getSaveCount(), 0);

  off1();
  off2();
});

test('drawingTemplatesBridge - broadcasts templates and defaults across multi-chart cells without loops', async () => {
  const mem = createMemoryStorage();
  resetDrawingTemplatesSyncForTests(mem.storage);

  const c1 = createMockChart();
  const c2 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);
  const off2 = attachDrawingTemplatesSync(c2.chart);
  await flushMicrotasks();

  c1.saveTemplate('trendline', 'Support', { style: { lineColor: '#00aa55', lineWidth: 2 } });
  c1.setDefault('trendline', { style: { lineColor: '#00aa55', lineWidth: 2 } });
  await flushMicrotasks();

  assert.deepEqual(c2.getTemplates(), {
    trendline: [{ name: 'Support', settings: { style: { lineColor: '#00aa55', lineWidth: 2 } } }],
  });
  assert.deepEqual(c2.getDefaults(), {
    trendline: { style: { lineColor: '#00aa55', lineWidth: 2 } },
  });
  assert.deepEqual(mem.getStored(), {
    templates: c2.getTemplates(),
    defaults: c2.getDefaults(),
    snapshots: {},
  });
  assert.equal(mem.getSaveCount(), 2);

  // A chart mounted later receives both cached maps synchronously.
  const c3 = createMockChart();
  const off3 = attachDrawingTemplatesSync(c3.chart);
  assert.deepEqual(c3.getTemplates(), c2.getTemplates());
  assert.deepEqual(c3.getDefaults(), c2.getDefaults());

  // Unsubscribed charts stop receiving broadcasts.
  off2();
  c1.setDefault('hline', { style: { lineColor: '#ff9800', lineWidth: 1 } });
  await flushMicrotasks();

  assert.equal('hline' in c2.getDefaults(), false);
  assert.equal('hline' in c3.getDefaults(), true);

  off1();
  off3();
});

test('drawingTemplatesBridge - slow initial load never overwrites newer saves or defaults', async () => {
  let resolveLoad!: (val: DrawingTemplatesBundle | null) => void;
  let saved: DrawingTemplatesBundle | null = null;
  const storage: DrawingTemplatesStorageLike = {
    load: () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    save: async (b) => {
      saved = JSON.parse(JSON.stringify(b));
    },
  };
  resetDrawingTemplatesSyncForTests(storage);

  const c1 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);

  c1.saveTemplate('trendline', 'Newer', { style: { lineColor: '#111111' } });
  c1.setDefault('trendline', { style: { lineColor: '#111111', lineWidth: 4 } });
  resolveLoad({
    templates: { trendline: [{ name: 'Stale', settings: { style: { lineColor: '#999999' } } }] },
    defaults: { trendline: { style: { lineColor: '#999999', lineWidth: 1 } } },
  });
  await flushMicrotasks();

  assert.deepEqual(c1.getTemplates(), {
    trendline: [{ name: 'Newer', settings: { style: { lineColor: '#111111' } } }],
  });
  assert.deepEqual(c1.getDefaults(), {
    trendline: { style: { lineColor: '#111111', lineWidth: 4 } },
  });
  assert.deepEqual(saved, {
    templates: c1.getTemplates(),
    defaults: c1.getDefaults(),
    snapshots: {},
  });

  off1();
});

test('drawingTemplatesBridge - captures, persists, and patches full preset properties (text value + showOn)', async () => {
  const mem = createMemoryStorage();
  resetDrawingTemplatesSyncForTests(mem.storage);

  const c1 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);
  await flushMicrotasks();

  const fullSnap = captureFullTemplateSnapshot({
    type: 'trendline',
    style: { lineColor: '#ff5722', lineWidth: 2, lineStyle: 'dashed', extendRight: true },
    text: { value: 'Key Resistance', color: '#ff5722', size: 'large', bold: true, side: 'on', place: 'middle' },
    showOn: ['60', '240', 'D'],
    serialize: () => ({ props: { customFlag: true } }),
  });

  saveDrawingTemplateSnapshot('trendline', 'Res Zone', fullSnap);
  await flushMicrotasks();

  const restored = getDrawingTemplateSnapshot('trendline', 'Res Zone');
  assert.deepEqual(restored, fullSnap);

  const patch = templateSnapshotToSettingsPatch(restored!);
  assert.equal(patch['style.lineColor'], '#ff5722');
  assert.equal(patch['style.lineWidth'], 2);
  assert.equal(patch['style.lineStyle'], 'dashed');
  assert.equal(patch['style.extendRight'], true);
  assert.equal(patch['text.value'], 'Key Resistance');
  assert.equal(patch['text.color'], '#ff5722');
  assert.equal(patch['text.size'], 'large');
  assert.equal(patch['text.bold'], true);
  assert.equal(patch['text.side'], 'on');
  assert.equal(patch['text.place'], 'middle');
  assert.deepEqual(patch.showOn, ['60', '240', 'D']);

  // Saving showOn: null explicitly clears visibility restriction back to all timeframes.
  const allTfSnap = captureFullTemplateSnapshot({
    type: 'trendline',
    style: { lineColor: '#2962ff' },
    showOn: undefined,
  });
  assert.equal(allTfSnap.showOn, null);
  assert.equal('showOn' in templateSnapshotToSettingsPatch(allTfSnap), true);
  assert.equal(templateSnapshotToSettingsPatch(allTfSnap).showOn, undefined);

  // Removing a snapshot clears it and persists.
  removeDrawingTemplateSnapshot('trendline', 'Res Zone');
  await flushMicrotasks();
  assert.equal(getDrawingTemplateSnapshot('trendline', 'Res Zone'), undefined);

  assert.deepEqual(
    normalizeDrawingTemplateSnapshotsMap({
      'trendline::Valid': { style: { lineWidth: 1 }, text: { value: 'Hi' }, showOn: null },
      'trendline::Bad': 'nope',
    }),
    {
      'trendline::Valid': { style: { lineWidth: 1 }, text: { value: 'Hi' }, showOn: null },
    }
  );

  off1();
});
