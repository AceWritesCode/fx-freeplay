import assert from 'node:assert/strict';
import test from 'node:test';

import {
  attachDrawingTemplatesSync,
  normalizeDrawingToolTemplatesMap,
  resetDrawingTemplatesSyncForTests,
  type DrawingTemplatesChartLike,
  type DrawingTemplatesStorageLike,
} from '../src/features/charting-workspace/state/drawingTemplatesBridge.ts';
import type { DrawingToolTemplatesMap } from '../src/persistence/schema.ts';

function createMockChart(initial: DrawingToolTemplatesMap = {}) {
  let state: DrawingToolTemplatesMap = JSON.parse(JSON.stringify(initial));
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let setCalls = 0;

  const emit = (event: string, payload?: unknown) => {
    for (const fn of listeners.get(event) ?? []) {
      fn(payload);
    }
  };

  const chart: DrawingTemplatesChartLike = {
    drawings: {
      toolTemplates: () => JSON.parse(JSON.stringify(state)),
      setToolTemplates: (map) => {
        setCalls += 1;
        const next = JSON.parse(JSON.stringify(map));
        if (JSON.stringify(next) === JSON.stringify(state)) return;
        state = next;
        emit('drawing:templates', { type: 'trendline' });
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
    getState: () => state,
    getSetCalls: () => setCalls,
    saveTemplate: (toolType: string, name: string, settings: Record<string, unknown>) => {
      const list = (state[toolType] ?? []).filter(
        (t) => (t as { name?: string }).name !== name
      );
      state[toolType] = [...list, { name, settings }];
      emit('drawing:templates', { type: toolType });
    },
  };
}

function createMemoryStorage(initial: DrawingToolTemplatesMap | null = null) {
  let stored: DrawingToolTemplatesMap | null = initial
    ? JSON.parse(JSON.stringify(initial))
    : null;
  let saveCount = 0;

  const storage: DrawingTemplatesStorageLike = {
    load: async () => (stored ? JSON.parse(JSON.stringify(stored)) : null),
    save: async (templates) => {
      saveCount += 1;
      stored = JSON.parse(JSON.stringify(templates));
    },
  };

  return {
    storage,
    getStored: () => stored,
    getSaveCount: () => saveCount,
  };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test('drawingTemplatesBridge - normalizeDrawingToolTemplatesMap strips invalid entries', () => {
  assert.deepEqual(normalizeDrawingToolTemplatesMap(null), {});
  assert.deepEqual(normalizeDrawingToolTemplatesMap([]), {});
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
});

test('drawingTemplatesBridge - restores persisted templates onto newly mounted charts', async () => {
  const mem = createMemoryStorage({
    trendline: [{ name: 'Projection', settings: { style: { lineColor: '#2962ff' } } }],
  });
  resetDrawingTemplatesSyncForTests(mem.storage);

  const c1 = createMockChart();
  const c2 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);
  const off2 = attachDrawingTemplatesSync(c2.chart);

  await flushMicrotasks();

  assert.deepEqual(c1.getState(), {
    trendline: [{ name: 'Projection', settings: { style: { lineColor: '#2962ff' } } }],
  });
  assert.deepEqual(c2.getState(), c1.getState());
  assert.equal(mem.getSaveCount(), 0);

  off1();
  off2();
});

test('drawingTemplatesBridge - broadcasts saves across multi-chart cells and persists without loop', async () => {
  const mem = createMemoryStorage();
  resetDrawingTemplatesSyncForTests(mem.storage);

  const c1 = createMockChart();
  const c2 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);
  const off2 = attachDrawingTemplatesSync(c2.chart);
  await flushMicrotasks();

  c1.saveTemplate('trendline', 'Support', { style: { lineColor: '#00aa55', lineWidth: 2 } });
  await flushMicrotasks();

  assert.deepEqual(c2.getState(), {
    trendline: [{ name: 'Support', settings: { style: { lineColor: '#00aa55', lineWidth: 2 } } }],
  });
  assert.deepEqual(mem.getStored(), c2.getState());
  assert.equal(mem.getSaveCount(), 1);

  // A chart mounted later receives cached templates synchronously.
  const c3 = createMockChart();
  const off3 = attachDrawingTemplatesSync(c3.chart);
  assert.deepEqual(c3.getState(), c2.getState());

  // Unsubscribed charts stop receiving broadcasts.
  off2();
  c1.saveTemplate('hline', 'Key Level', { style: { lineColor: '#ff9800' } });
  await flushMicrotasks();

  assert.equal('hline' in c2.getState(), false);
  assert.equal('hline' in c3.getState(), true);
  assert.equal(mem.getSaveCount(), 2);

  off1();
  off3();
});

test('drawingTemplatesBridge - slow initial load never overwrites a newer user save', async () => {
  let resolveLoad!: (val: DrawingToolTemplatesMap | null) => void;
  let saved: DrawingToolTemplatesMap | null = null;
  const storage: DrawingTemplatesStorageLike = {
    load: () =>
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    save: async (t) => {
      saved = JSON.parse(JSON.stringify(t));
    },
  };
  resetDrawingTemplatesSyncForTests(storage);

  const c1 = createMockChart();
  const off1 = attachDrawingTemplatesSync(c1.chart);

  c1.saveTemplate('trendline', 'Newer', { style: { lineColor: '#111111' } });
  resolveLoad({ trendline: [{ name: 'Stale', settings: { style: { lineColor: '#999999' } } }] });
  await flushMicrotasks();

  assert.deepEqual(c1.getState(), {
    trendline: [{ name: 'Newer', settings: { style: { lineColor: '#111111' } } }],
  });
  assert.deepEqual(saved, c1.getState());

  off1();
});
