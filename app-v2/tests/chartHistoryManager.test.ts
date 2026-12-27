import test from 'node:test';
import assert from 'node:assert';
import {
  ChartHistoryManager,
  createCompositeHistoryCommand,
  type HistoryCommand,
} from '../src/features/charting-workspace/state/chartHistoryManager.ts';

function makeCounterCommand(
  chartId: string,
  id: string,
  state: { value: number },
  delta: number
): HistoryCommand {
  return {
    id,
    chartId,
    category: 'drawing',
    label: `Add ${delta}`,
    timestamp: Date.now(),
    undo() {
      state.value -= delta;
    },
    redo() {
      state.value += delta;
    },
  };
}

test('ChartHistoryManager - independent histories for multiple charts and clear isolation', async () => {
  const mgr = new ChartHistoryManager();
  const s1 = { value: 1 };
  const s2 = { value: 10 };

  mgr.record('slot:1', makeCounterCommand('slot:1', 'c1', s1, 1));
  mgr.record('slot:2', makeCounterCommand('slot:2', 'c2', s2, 10));

  assert.strictEqual(await mgr.undo('slot:1'), true);
  assert.strictEqual(s1.value, 0);
  assert.strictEqual(s2.value, 10);
  assert.strictEqual(mgr.canUndo('slot:1'), false);
  assert.strictEqual(mgr.canRedo('slot:1'), true);
  assert.strictEqual(mgr.canUndo('slot:2'), true);

  mgr.clear('slot:1');
  assert.strictEqual(mgr.canRedo('slot:1'), false);
  assert.strictEqual(mgr.canUndo('slot:2'), true);
});

test('ChartHistoryManager - undo/redo ordering and recording new command clears redo stack', async () => {
  const mgr = new ChartHistoryManager();
  const log: string[] = [];

  const pushCmd = (id: string): HistoryCommand => ({
    id,
    chartId: 'slot:1',
    category: 'drawing',
    label: id,
    timestamp: 1,
    undo: () => {
      log.push(`undo:${id}`);
    },
    redo: () => {
      log.push(`redo:${id}`);
    },
  });

  mgr.record('slot:1', pushCmd('A'));
  mgr.record('slot:1', pushCmd('B'));

  await mgr.undo('slot:1');
  await mgr.undo('slot:1');
  assert.deepStrictEqual(log, ['undo:B', 'undo:A']);

  await mgr.redo('slot:1');
  assert.deepStrictEqual(log, ['undo:B', 'undo:A', 'redo:A']);

  // Recording C clears B from redo stack
  mgr.record('slot:1', pushCmd('C'));
  assert.strictEqual(mgr.canRedo('slot:1'), false);
  assert.strictEqual(mgr.getUndoCount('slot:1'), 2); // A, C
});

test('ChartHistoryManager - enforces maximum history depth', () => {
  const mgr = new ChartHistoryManager({ maxDepth: 3 });
  const state = { value: 0 };
  for (let i = 1; i <= 5; i++) {
    mgr.record('slot:1', makeCounterCommand('slot:1', `c${i}`, state, 1));
  }
  assert.strictEqual(mgr.getUndoCount('slot:1'), 3);
});

test('ChartHistoryManager - composite commands undo in reverse and redo in forward order', async () => {
  const mgr = new ChartHistoryManager();
  const order: string[] = [];

  const composite = createCompositeHistoryCommand({
    id: 'batch-1',
    chartId: 'slot:1',
    label: 'Batch',
    commands: [
      {
        id: '1',
        chartId: 'slot:1',
        category: 'drawing',
        label: '1',
        timestamp: 1,
        undo: () => order.push('u1'),
        redo: () => order.push('r1'),
      },
      {
        id: '2',
        chartId: 'slot:1',
        category: 'drawing',
        label: '2',
        timestamp: 1,
        undo: () => order.push('u2'),
        redo: () => order.push('r2'),
      },
    ],
  });

  mgr.record('slot:1', composite);
  await mgr.undo('slot:1');
  await mgr.redo('slot:1');
  assert.deepStrictEqual(order, ['u2', 'u1', 'r1', 'r2']);
});

test('ChartHistoryManager - failed undo/redo preserves stacks and resets guard', async () => {
  const mgr = new ChartHistoryManager();
  let shouldFail = true;

  mgr.record('slot:1', {
    id: 'fail-cmd',
    chartId: 'slot:1',
    category: 'identity',
    label: 'Switch',
    timestamp: 1,
    async undo() {
      if (shouldFail) throw new Error('Network/DB error');
    },
    async redo() {
      if (shouldFail) throw new Error('Redo error');
    },
  });

  assert.strictEqual(await mgr.undo('slot:1'), false);
  assert.strictEqual(mgr.getUndoCount('slot:1'), 1);
  assert.strictEqual(mgr.getRedoCount('slot:1'), 0);
  assert.strictEqual(mgr.isApplyingHistory('slot:1'), false);

  shouldFail = false;
  assert.strictEqual(await mgr.undo('slot:1'), true);
  assert.strictEqual(mgr.getUndoCount('slot:1'), 0);
  assert.strictEqual(mgr.getRedoCount('slot:1'), 1);
});

test('ChartHistoryManager - concurrent operation protection and async re-entrancy guard', async () => {
  const mgr = new ChartHistoryManager();
  let recordedDuringUndo = false;
  let resolveUndo!: () => void;

  mgr.record('slot:1', {
    id: 'async-cmd',
    chartId: 'slot:1',
    category: 'identity',
    label: 'Async',
    timestamp: 1,
    undo: () =>
      new Promise<void>((resolve) => {
        resolveUndo = () => {
          // Attempt re-entrant record while applying history
          recordedDuringUndo = mgr.record(
            'slot:1',
            makeCounterCommand('slot:1', 'dup', { value: 0 }, 1)
          );
          resolve();
        };
      }),
    redo: () => {},
  });

  const p1 = mgr.undo('slot:1');
  assert.strictEqual(mgr.isApplyingHistory('slot:1'), true);
  // Concurrent undo on same chart is rejected
  assert.strictEqual(await mgr.undo('slot:1'), false);

  resolveUndo();
  assert.strictEqual(await p1, true);
  assert.strictEqual(recordedDuringUndo, false);
  assert.strictEqual(mgr.isApplyingHistory('slot:1'), false);
});

test('ChartHistoryManager - queues genuine user actions during async undo without losing ordering', async () => {
  const mgr = new ChartHistoryManager();
  let releaseUndo!: () => void;

  mgr.record('slot:1', {
    id: 'c1',
    chartId: 'slot:1',
    category: 'identity',
    label: 'Switch',
    timestamp: 1,
    undo: () => new Promise<void>((r) => { releaseUndo = r; }),
    redo: () => {},
  });

  const undoPromise = mgr.undo('slot:1');
  assert.strictEqual(mgr.isApplyingHistory('slot:1'), true);

  // Genuine user action queued while undo is in-flight
  const userAccepted = mgr.record(
    'slot:1',
    makeCounterCommand('slot:1', 'user-cmd', { value: 0 }, 5),
    { source: 'user' }
  );
  assert.strictEqual(userAccepted, true);

  releaseUndo();
  assert.strictEqual(await undoPromise, true);
  // Undo moved c1 to redoStack, then queued user-cmd flushed to undoStack (clearing redoStack)
  assert.strictEqual(mgr.getUndoCount('slot:1'), 1);
  assert.strictEqual(mgr.getRedoCount('slot:1'), 0);
});

test('ChartHistoryManager - clear(chartId) during async undo prevents stale repopulation', async () => {
  const mgr = new ChartHistoryManager();
  let releaseUndo!: () => void;

  mgr.record('slot:1', {
    id: 'c1',
    chartId: 'slot:1',
    category: 'identity',
    label: 'Switch',
    timestamp: 1,
    undo: () => new Promise<void>((r) => { releaseUndo = r; }),
    redo: () => {},
  });

  const undoPromise = mgr.undo('slot:1');
  mgr.clear('slot:1');
  releaseUndo();

  assert.strictEqual(await undoPromise, false);
  assert.strictEqual(mgr.getUndoCount('slot:1'), 0);
  assert.strictEqual(mgr.getRedoCount('slot:1'), 0);
});
