import assert from 'node:assert/strict';
import test from 'node:test';
import type { SerializedDrawing } from '@luxalgo/vela';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import {
  attachDrawingHistory,
  getDrawingHistorySession,
  removeAllDrawingsWithHistory,
  type DrawingHistoryChartLike,
  type VelaDrawingsLike,
} from '../src/features/charting-workspace/state/drawingHistoryBridge.ts';

function createMockNativeCellChart(): {
  chart: DrawingHistoryChartLike;
  drawings: VelaDrawingsLike;
  emit: (event: string, payload: { id: string }) => void;
  getListenerCount: (event: string) => number;
} {
  let seq = 0;
  let items: SerializedDrawing[] = [];
  const listeners = new Map<string, Set<(payload: { id: string }) => void>>();

  const emit = (event: string, payload: { id: string }) => {
    listeners.get(event)?.forEach((cb) => cb(payload));
  };

  const drawings: VelaDrawingsLike = {
    all: () => items.map((d) => JSON.parse(JSON.stringify(d)) as SerializedDrawing),
    add: (type, init = {}) => {
      const id = `nat_${++seq}`;
      const doc: SerializedDrawing = {
        id,
        type,
        paneId: init.paneId ?? 'main',
        anchors: init.anchors ? (JSON.parse(JSON.stringify(init.anchors)) as SerializedDrawing['anchors']) : [],
        style: init.style ? (JSON.parse(JSON.stringify(init.style)) as SerializedDrawing['style']) : { color: '#3b82f6', width: 2 },
        text: init.text,
        props: init.props ? (JSON.parse(JSON.stringify(init.props)) as SerializedDrawing['props']) : {},
        zIndex: init.zIndex ?? seq,
        locked: false,
        visible: true,
      };
      items.push(doc);
      emit('drawing:created', { id });
      return { id };
    },
    update: (id, patch) => {
      const idx = items.findIndex((d) => d.id === id);
      if (idx === -1) return false;
      items[idx] = { ...items[idx], ...JSON.parse(JSON.stringify(patch)) };
      emit('drawing:edited', { id });
      return true;
    },
    remove: (id) => {
      const idx = items.findIndex((d) => d.id === id);
      if (idx === -1) return false;
      items.splice(idx, 1);
      emit('drawing:removed', { id });
      return true;
    },
    removeMany: (ids) => {
      const idSet = new Set(ids);
      const removed = items.filter((d) => idSet.has(d.id)).map((d) => d.id);
      items = items.filter((d) => !idSet.has(d.id));
      for (const id of removed) {
        emit('drawing:removed', { id });
      }
      return removed.length;
    },
    lock: (id, v) => {
      const idx = items.findIndex((d) => d.id === id);
      if (idx === -1) return false;
      items[idx] = { ...items[idx], locked: v ?? !items[idx].locked };
      emit('drawing:edited', { id });
      return true;
    },
    show: (id, v) => {
      const idx = items.findIndex((d) => d.id === id);
      if (idx === -1) return false;
      items[idx] = { ...items[idx], visible: v ?? !items[idx].visible };
      emit('drawing:edited', { id });
      return true;
    },
  };

  const chart: DrawingHistoryChartLike = {
    drawings,
    on: (event, listener) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
  };

  return {
    chart,
    drawings,
    emit,
    getListenerCount: (event) => listeners.get(event)?.size ?? 0,
  };
}

test('Native cell supports create, move/resize, property edit, lock/unlock, hide/show, delete, and ID remapping', async () => {
  const history = new ChartHistoryManager();
  const cell1 = createMockNativeCellChart();
  const { unsubscribe } = attachDrawingHistory(cell1.chart, 'cell:c1', history);

  assert.ok(getDrawingHistorySession(cell1.chart));

  // 1. Create
  const added = cell1.drawings.add('trendline', {
    anchors: [
      { time: 1000, price: 1.1 },
      { time: 2000, price: 1.2 },
    ],
    style: { color: '#ef4444', width: 2 },
  });
  assert.ok(added?.id);
  const firstId = added.id;

  // 2. Move / resize + edit properties
  cell1.drawings.update(firstId, {
    anchors: [
      { time: 1100, price: 1.15 },
      { time: 2200, price: 1.25 },
    ],
    style: { color: '#22c55e', width: 4 },
  });

  // 3. Lock & hide
  cell1.drawings.lock?.(firstId, true);
  cell1.drawings.show?.(firstId, false);

  // 4. Delete
  cell1.drawings.remove(firstId);
  assert.equal(cell1.drawings.all().length, 0);
  assert.equal(history.getUndoCount('cell:c1'), 5);

  // Undo delete -> restores with a NEW generated ID (nat_2)
  assert.equal(await history.undo('cell:c1'), true);
  const restoredAfterDelete = cell1.drawings.all();
  assert.equal(restoredAfterDelete.length, 1);
  const remappedId = restoredAfterDelete[0].id;
  assert.notEqual(remappedId, firstId);
  assert.equal(restoredAfterDelete[0].locked, true);
  assert.equal(restoredAfterDelete[0].visible, false);

  // Undo hide -> visible: true on remappedId
  assert.equal(await history.undo('cell:c1'), true);
  assert.equal(cell1.drawings.all()[0].visible, true);

  // Undo lock -> locked: false on remappedId
  assert.equal(await history.undo('cell:c1'), true);
  assert.equal(cell1.drawings.all()[0].locked, false);

  // Undo move/style -> back to initial anchors & style
  assert.equal(await history.undo('cell:c1'), true);
  assert.deepEqual(cell1.drawings.all()[0].anchors, [
    { time: 1000, price: 1.1 },
    { time: 2000, price: 1.2 },
  ]);
  assert.equal(cell1.drawings.all()[0].style?.color, '#ef4444');

  // Redo forward back through delete
  assert.equal(await history.redo('cell:c1'), true);
  assert.equal(cell1.drawings.all()[0].style?.color, '#22c55e');
  assert.equal(await history.redo('cell:c1'), true);
  assert.equal(cell1.drawings.all()[0].locked, true);
  assert.equal(await history.redo('cell:c1'), true);
  assert.equal(cell1.drawings.all()[0].visible, false);
  assert.equal(await history.redo('cell:c1'), true);
  assert.equal(cell1.drawings.all().length, 0);

  unsubscribe();
  assert.equal(getDrawingHistorySession(cell1.chart), undefined);
  assert.equal(cell1.getListenerCount('drawing:created'), 0);
  assert.equal(cell1.getListenerCount('drawing:edited'), 0);
  assert.equal(cell1.getListenerCount('drawing:removed'), 0);
});

test('Native cell batch removal records a single composite undo/redo entry', async () => {
  const history = new ChartHistoryManager();
  const cell1 = createMockNativeCellChart();
  const { unsubscribe } = attachDrawingHistory(cell1.chart, 'cell:c1', history);

  cell1.drawings.add('hline', { anchors: [{ time: 100, price: 1.05 }] });
  cell1.drawings.add('box', { anchors: [{ time: 100, price: 1.0 }, { time: 200, price: 1.2 }] });
  assert.equal(history.getUndoCount('cell:c1'), 2);

  removeAllDrawingsWithHistory(cell1.chart);
  assert.equal(cell1.drawings.all().length, 0);
  assert.equal(history.getUndoCount('cell:c1'), 3);

  // Single undo restores both drawings
  assert.equal(await history.undo('cell:c1'), true);
  assert.equal(cell1.drawings.all().length, 2);

  // Single redo removes both again
  assert.equal(await history.redo('cell:c1'), true);
  assert.equal(cell1.drawings.all().length, 0);

  unsubscribe();
});

test('Native cells isolate histories, respect sync suppression, and handle destruction/recreation cleanly', async () => {
  const history = new ChartHistoryManager();
  let wsDrawingSyncBusy = false;

  const cell1 = createMockNativeCellChart();
  const cell2 = createMockNativeCellChart();

  const sub1 = attachDrawingHistory(cell1.chart, 'cell:c1', history, {
    shouldIgnoreEvent: () => wsDrawingSyncBusy,
  });
  const sub2 = attachDrawingHistory(cell2.chart, 'cell:c2', history, {
    shouldIgnoreEvent: () => wsDrawingSyncBusy,
  });

  // Origin action on c1; simulate VelaWorkspace fanning copy out to c2 while drawingSyncBusy=true
  const d1 = cell1.drawings.add('trendline', { anchors: [{ time: 10, price: 1.1 }] })!;
  wsDrawingSyncBusy = true;
  const syncedCopy = cell2.drawings.add('trendline', { anchors: [{ time: 10, price: 1.1 }] })!;
  wsDrawingSyncBusy = false;

  assert.equal(history.getUndoCount('cell:c1'), 1);
  assert.equal(history.getUndoCount('cell:c2'), 0);

  // Direct user edit on cell:c2 still works with proper before-snapshot even for synced drawing!
  cell2.drawings.update(syncedCopy.id, { style: { color: '#f59e0b', width: 3 } });
  assert.equal(history.getUndoCount('cell:c2'), 1);

  // Undoing cell:c1 does not mutate cell:c2 (unless sync handles it), and leaves cell:c2's own stack intact
  assert.equal(await history.undo('cell:c1'), true);
  assert.equal(cell1.drawings.all().length, 0);
  assert.equal(history.getUndoCount('cell:c2'), 1);

  // Destroy c2 and replace chart handle on recreation
  sub2.unsubscribe();
  history.clear('cell:c2');
  assert.equal(history.getUndoCount('cell:c2'), 0);
  assert.equal(cell2.getListenerCount('drawing:created'), 0);

  // Events on old unsubscribed handle no longer record history
  cell2.drawings.add('hline', { anchors: [{ time: 50, price: 1.2 }] });
  assert.equal(history.getUndoCount('cell:c2'), 0);

  // Recreate c2 with new chart handle
  const cell2Recreated = createMockNativeCellChart();
  const sub2b = attachDrawingHistory(cell2Recreated.chart, 'cell:c2', history, {
    shouldIgnoreEvent: () => wsDrawingSyncBusy,
  });
  cell2Recreated.drawings.add('vline', { anchors: [{ time: 60, price: 1.3 }] });
  assert.equal(history.getUndoCount('cell:c2'), 1);
  assert.equal(history.getUndoCount('cell:c1'), 0);

  void d1;
  sub1.unsubscribe();
  sub2b.unsubscribe();
});
