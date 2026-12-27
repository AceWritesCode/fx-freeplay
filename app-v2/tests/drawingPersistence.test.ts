import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IndexedDBDrawingsRepository,
  getDrawingsKey,
} from '../src/persistence/drawingsRepository.ts';
import {
  attachDrawingPersistence,
  type DrawingPersistenceChartLike,
  type DrawingPersistenceRepositoryLike,
} from '../src/features/charting-workspace/state/drawingPersistenceBridge.ts';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

function createFakeChart(initialDoc: { version: number; drawings: Array<{ id: string }> } = { version: 1, drawings: [] }) {
  let doc = JSON.parse(JSON.stringify(initialDoc)) as { version: number; drawings: Array<{ id: string }> };
  const listeners = new Map<string, Set<(payload?: any) => void>>();
  let fromJSONCalls = 0;

  const chart: DrawingPersistenceChartLike = {
    drawings: {
      toJSON() {
        return JSON.parse(JSON.stringify(doc));
      },
      fromJSON(next: unknown) {
        fromJSONCalls += 1;
        doc = JSON.parse(JSON.stringify(next));
      },
    },
    on(event, listener) {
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
    getDoc: () => doc,
    getFromJSONCalls: () => fromJSONCalls,
    setDocSilently: (next: { version: number; drawings: Array<{ id: string }> }) => {
      doc = JSON.parse(JSON.stringify(next));
    },
    emit: (event: string, payload?: any) => {
      const set = listeners.get(event);
      if (!set) return;
      for (const cb of Array.from(set)) cb(payload);
    },
  };
}

function createFakeRepo(seed: Record<string, unknown> = {}) {
  const saved = new Map<string, unknown>(Object.entries(seed));
  const pending = new Map<string, unknown>();
  let flushCount = 0;
  let saveCalls = 0;

  const repo: DrawingPersistenceRepositoryLike = {
    async getDrawings(symbol, slotIndex) {
      const key = getDrawingsKey(symbol, slotIndex);
      if (pending.has(key)) return pending.get(key) ?? null;
      return saved.get(key) ?? null;
    },
    async saveDrawings(symbol, slotIndex, document) {
      saveCalls += 1;
      const key = getDrawingsKey(symbol, slotIndex);
      pending.set(key, JSON.parse(JSON.stringify(document)));
    },
    async flush() {
      flushCount += 1;
      for (const [k, v] of pending.entries()) {
        saved.set(k, v);
      }
      pending.clear();
    },
  };

  return {
    repo,
    saved,
    pending,
    getFlushCount: () => flushCount,
    getSaveCalls: () => saveCalls,
  };
}

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

test('IndexedDBDrawingsRepository persists across restart and deleteDrawingsForSymbol is isolated', async () => {
  const prevWindow = (globalThis as any).window;
  const localStorage = createMemoryStorage();
  (globalThis as any).window = { localStorage };

  try {
    const repo1 = new IndexedDBDrawingsRepository();
    const eurDoc = { version: 1, drawings: [{ id: 'dw-1', type: 'trendline' }] };
    const eurSlot2Doc = { version: 1, drawings: [{ id: 'dw-2', type: 'hline' }] };
    const gbpDoc = { version: 1, drawings: [{ id: 'dw-3', type: 'trendline' }] };

    await repo1.saveDrawingsImmediate('EURUSD.pc', 0, eurDoc);
    await repo1.saveDrawingsImmediate('eurusd.pc', 2, eurSlot2Doc);
    await repo1.saveDrawingsImmediate('GBPUSD.pc', 0, gbpDoc);
    // Queue a debounced write that should also be cancelled on symbol deletion
    void repo1.saveDrawings('EURUSD.pc', 1, { version: 1, drawings: [{ id: 'dw-pending' }] });

    // Simulate full app restart with a fresh repository instance (empty memCache)
    const repo2 = new IndexedDBDrawingsRepository();
    assert.deepEqual(await repo2.getDrawings('EURUSD.pc', 0), eurDoc);
    assert.deepEqual(await repo2.getDrawings('EURUSD.pc', 2), eurSlot2Doc);
    assert.deepEqual(await repo2.getDrawings('GBPUSD.pc', 0), gbpDoc);

    // Delete EURUSD.pc drawings across all slots
    await repo1.deleteDrawingsForSymbol('eurusd.pc');
    await repo2.deleteDrawingsForSymbol('eurusd.pc');

    assert.equal(await repo2.getDrawings('EURUSD.pc', 0), null);
    assert.equal(await repo2.getDrawings('EURUSD.pc', 1), null);
    assert.equal(await repo2.getDrawings('EURUSD.pc', 2), null);
    assert.deepEqual(await repo2.getDrawings('GBPUSD.pc', 0), gbpDoc);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
  }
});

test('attachDrawingPersistence restores on mount, persists mutations, and survives teardown', async () => {
  const initialSaved = { version: 1, drawings: [{ id: 'dw-10' }] };
  const fakeRepo = createFakeRepo({
    [getDrawingsKey('EURUSD.pc', 0)]: initialSaved,
  });
  const fakeChart = createFakeChart();
  const restoredSymbols: string[] = [];

  const detach = attachDrawingPersistence(fakeChart.chart, {
    getSymbol: () => 'EURUSD.pc',
    slotIndex: 0,
    repository: fakeRepo.repo,
    onRestored: (sym) => restoredSymbols.push(sym),
  });

  await flushMicrotasks();
  assert.deepEqual(fakeChart.getDoc(), initialSaved);
  assert.deepEqual(restoredSymbols, ['EURUSD.PC']);

  // Create a drawing -> persisted
  const withTwo = { version: 1, drawings: [{ id: 'dw-10' }, { id: 'dw-11' }] };
  fakeChart.setDocSilently(withTwo);
  fakeChart.emit('drawing:created', { id: 'dw-11' });
  assert.equal(fakeRepo.getSaveCalls(), 1);

  // Unsubscribe flushes pending writes and suppresses subsequent destroy-time events
  detach();
  await flushMicrotasks();
  assert.deepEqual(fakeRepo.saved.get(getDrawingsKey('EURUSD.pc', 0)), withTwo);

  // Simulate workspace destroy clearing drawings and firing drawing:removed
  fakeChart.setDocSilently({ version: 1, drawings: [] });
  fakeChart.emit('drawing:removed', { id: 'dw-10' });
  assert.equal(fakeRepo.getSaveCalls(), 1);
  assert.deepEqual(fakeRepo.saved.get(getDrawingsKey('EURUSD.pc', 0)), withTwo);
});

test('attachDrawingPersistence ignores timeframe-only changes and switches drawings per symbol', async () => {
  const eurSaved = { version: 1, drawings: [{ id: 'eur-1' }] };
  const gbpSaved = { version: 1, drawings: [{ id: 'gbp-1' }] };
  const fakeRepo = createFakeRepo({
    [getDrawingsKey('EURUSD.pc', 0)]: eurSaved,
    [getDrawingsKey('GBPUSD.pc', 0)]: gbpSaved,
  });
  let currentSym = 'EURUSD.pc';
  let ignore = false;
  const fakeChart = createFakeChart();

  const detach = attachDrawingPersistence(fakeChart.chart, {
    getSymbol: () => currentSym,
    slotIndex: 0,
    repository: fakeRepo.repo,
    shouldIgnoreEvent: () => ignore,
  });

  await flushMicrotasks();
  assert.deepEqual(fakeChart.getDoc(), eurSaved);
  const callsAfterMount = fakeChart.getFromJSONCalls();

  // Timeframe-only change must NOT reload or clear drawings
  fakeChart.emit('market:changed', { symbol: 'EURUSD.pc', timeframe: '15m' });
  await flushMicrotasks();
  assert.equal(fakeChart.getFromJSONCalls(), callsAfterMount);
  assert.deepEqual(fakeChart.getDoc(), eurSaved);

  // Ignored sync event must NOT trigger save
  ignore = true;
  fakeChart.emit('drawing:edited', { id: 'eur-1' });
  assert.equal(fakeRepo.getSaveCalls(), 0);
  ignore = false;

  // Symbol change loads GBPUSD drawings
  currentSym = 'GBPUSD.pc';
  fakeChart.emit('market:changed', { symbol: 'GBPUSD.pc', timeframe: '15m' });
  await flushMicrotasks();
  assert.deepEqual(fakeChart.getDoc(), gbpSaved);

  // Symbol with no saved drawings clears chart instead of bleeding GBPUSD drawings
  currentSym = 'USDJPY.pc';
  fakeChart.emit('market:changed', { symbol: 'USDJPY.pc', timeframe: '15m' });
  await flushMicrotasks();
  assert.deepEqual(fakeChart.getDoc(), { version: 1, drawings: [] });

  // Manual deletion on GBPUSD persists empty doc so it stays deleted
  currentSym = 'GBPUSD.pc';
  fakeChart.emit('market:changed', { symbol: 'GBPUSD.pc', timeframe: '15m' });
  await flushMicrotasks();
  assert.deepEqual(fakeChart.getDoc(), gbpSaved);
  fakeChart.setDocSilently({ version: 1, drawings: [] });
  fakeChart.emit('drawing:removed', { id: 'gbp-1' });
  detach();
  await flushMicrotasks();
  assert.deepEqual(fakeRepo.saved.get(getDrawingsKey('GBPUSD.pc', 0)), { version: 1, drawings: [] });
});
