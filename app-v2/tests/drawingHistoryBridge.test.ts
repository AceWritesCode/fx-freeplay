import test from 'node:test';
import assert from 'node:assert';
import type { DrawingTypeKey, SerializedDrawing } from '@luxalgo/vela';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import {
  DrawingHistorySession,
  type VelaDrawingsLike,
} from '../src/features/charting-workspace/state/drawingHistoryBridge.ts';

function createMockDrawingsControl() {
  let seq = 0;
  const store = new Map<string, SerializedDrawing>();
  const listeners = new Map<string, Array<(ev: { id: string }) => void>>();

  const emit = (evt: string, id: string) => {
    for (const fn of listeners.get(evt) ?? []) {
      fn({ id });
    }
  };

  const api: VelaDrawingsLike = {
    all: () => Array.from(store.values()).map((d) => JSON.parse(JSON.stringify(d))),
    add: (type: DrawingTypeKey, init = {}) => {
      // Simulate Vela assigning a brand-new ID on every add() call
      seq += 1;
      const id = `draw-${seq}`;
      const doc: SerializedDrawing = {
        id,
        type,
        paneId: init.paneId ?? 'price',
        anchors: init.anchors ?? [{ time: 1000, price: 1.1 }],
        style: init.style ?? { color: '#2962ff', width: 2 },
        text: init.text,
        props: init.props,
        zIndex: init.zIndex ?? seq,
        locked: false,
        visible: true,
      } as SerializedDrawing;
      store.set(id, doc);
      emit('drawing:created', id);
      return { id };
    },
    update: (id: string, patch: Partial<SerializedDrawing>) => {
      const cur = store.get(id);
      if (!cur) return;
      store.set(id, { ...cur, ...patch });
      emit('drawing:edited', id);
    },
    remove: (id: string) => {
      if (!store.delete(id)) return;
      emit('drawing:removed', id);
    },
    removeMany: (ids: readonly string[]) => {
      for (const id of ids) {
        if (store.delete(id)) emit('drawing:removed', id);
      }
    },
    lock: (id: string, v = true) => {
      const cur = store.get(id);
      if (!cur) return;
      store.set(id, { ...cur, locked: v });
      emit('drawing:edited', id);
    },
    show: (id: string, v = true) => {
      const cur = store.get(id);
      if (!cur) return;
      store.set(id, { ...cur, visible: v });
      emit('drawing:edited', id);
    },
  };

  const on = (evt: string, fn: (ev: { id: string }) => void) => {
    const arr = listeners.get(evt) ?? [];
    arr.push(fn);
    listeners.set(evt, arr);
  };

  return { api, on };
}

function wireSession(chartId: string, history: ChartHistoryManager) {
  const mock = createMockDrawingsControl();
  const session = new DrawingHistorySession({
    chartId,
    drawings: mock.api,
    history,
  });
  mock.on('drawing:created', ({ id }) => session.handleCreated(id));
  mock.on('drawing:edited', ({ id }) => session.handleEdited(id));
  mock.on('drawing:removed', ({ id }) => session.handleRemoved(id));
  return { ...mock, session };
}

test('DrawingHistorySession - create, move/edit, lock, hide, undo, redo with no duplicate entries', async () => {
  const history = new ChartHistoryManager();
  const { api } = wireSession('slot:1', history);

  // 1. Create
  const created = api.add('trendline' as DrawingTypeKey, {
    anchors: [{ time: 1000, price: 1.1 }, { time: 2000, price: 1.2 }],
  });
  assert.ok(created);
  assert.strictEqual(history.getUndoCount('slot:1'), 1);

  // 2. Move / edit anchors & style
  api.update(created.id, {
    anchors: [{ time: 1500, price: 1.15 }, { time: 2500, price: 1.25 }],
  });
  assert.strictEqual(history.getUndoCount('slot:1'), 2);

  // 3. Lock & hide
  api.lock?.(created.id, true);
  api.show?.(created.id, false);
  assert.strictEqual(history.getUndoCount('slot:1'), 4);
  assert.strictEqual(api.all()[0].locked, true);
  assert.strictEqual(api.all()[0].visible, false);

  // Undo hide -> visible becomes true
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all()[0].visible, true);

  // Undo lock -> locked becomes false
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all()[0].locked, false);

  // Undo move -> original anchors restored
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual((api.all()[0].anchors[0] as any).price, 1.1);

  // Undo create -> drawing removed, no duplicate history recorded
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all().length, 0);
  assert.strictEqual(history.getUndoCount('slot:1'), 0);
  assert.strictEqual(history.getRedoCount('slot:1'), 4);

  // Redo create -> restored (new ID remapped seamlessly!)
  assert.strictEqual(await history.redo('slot:1'), true);
  assert.strictEqual(api.all().length, 1);

  // Redo move on remapped ID
  assert.strictEqual(await history.redo('slot:1'), true);
  assert.strictEqual((api.all()[0].anchors[0] as any).price, 1.15);
});

test('DrawingHistorySession - delete restoration remaps ID so earlier edits still undo cleanly', async () => {
  const history = new ChartHistoryManager();
  const { api } = wireSession('slot:1', history);

  const d = api.add('trendline' as DrawingTypeKey, {
    anchors: [{ time: 1000, price: 1.0 }],
  })!;
  api.update(d.id, { anchors: [{ time: 1000, price: 2.0 }] });
  api.lock?.(d.id, true);
  api.remove(d.id);

  assert.strictEqual(api.all().length, 0);
  assert.strictEqual(history.getUndoCount('slot:1'), 4);

  // Undo delete -> restores drawing with new ID ('draw-2'), preserving locked=true & price=2.0
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all().length, 1);
  assert.notStrictEqual(api.all()[0].id, d.id);
  assert.strictEqual(api.all()[0].locked, true);
  assert.strictEqual((api.all()[0].anchors[0] as any).price, 2.0);

  // Undo earlier lock & move -> must still target the remapped live ID!
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all()[0].locked, false);

  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual((api.all()[0].anchors[0] as any).price, 1.0);
});

test('DrawingHistorySession - batch remove all drawings creates one composite undo/redo step', async () => {
  const history = new ChartHistoryManager();
  const { api, session } = wireSession('slot:1', history);

  api.add('trendline' as DrawingTypeKey);
  api.add('horizontalLine' as DrawingTypeKey);
  api.add('fibRetracement' as DrawingTypeKey);
  assert.strictEqual(api.all().length, 3);
  assert.strictEqual(history.getUndoCount('slot:1'), 3);

  const ids = api.all().map((d) => d.id);
  session.recordBatchRemove(ids, () => {
    api.removeMany?.(ids);
  });

  assert.strictEqual(api.all().length, 0);
  // Batch removal recorded as ONE entry (3 creates + 1 composite delete = 4)
  assert.strictEqual(history.getUndoCount('slot:1'), 4);

  // Single undo restores all 3 drawings
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(api.all().length, 3);

  // Single redo removes all 3 drawings again
  assert.strictEqual(await history.redo('slot:1'), true);
  assert.strictEqual(api.all().length, 0);
});
