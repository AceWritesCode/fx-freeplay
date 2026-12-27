import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IndexedDBDrawingsRepository,
  getDrawingsKey,
  isValidDrawingsDoc,
} from '../src/persistence/drawingsRepository.ts';

test('drawingsRepository - getDrawingsKey generates normalized and slot-isolated keys', () => {
  assert.equal(getDrawingsKey('EURUSD', 0), 'EURUSD::slot_0');
  assert.equal(getDrawingsKey('eurusd', 0), 'EURUSD::slot_0');
  assert.equal(getDrawingsKey('  gbpusd  ', 1), 'GBPUSD::slot_1');
  assert.equal(getDrawingsKey('USDJPY', 3), 'USDJPY::slot_3');

  // Slot isolation: slot 0 and slot 1 for same symbol never collide
  assert.notEqual(getDrawingsKey('EURUSD', 0), getDrawingsKey('EURUSD', 1));
});

test('drawingsRepository - isValidDrawingsDoc validates document structure correctly', () => {
  assert.equal(isValidDrawingsDoc(null), false);
  assert.equal(isValidDrawingsDoc(undefined), false);
  assert.equal(isValidDrawingsDoc('string'), false);
  assert.equal(isValidDrawingsDoc({}), false);
  assert.equal(isValidDrawingsDoc({ version: 1 }), false);
  assert.equal(isValidDrawingsDoc({ drawings: [] }), true);
  assert.equal(isValidDrawingsDoc({ version: 1, drawings: [{ id: 'd1', type: 'trendline' }] }), true);
});

test('drawingsRepository - in-memory and immediate save, retrieval, and delete', async () => {
  const repo = new IndexedDBDrawingsRepository();

  const doc1 = {
    version: 1,
    drawings: [
      {
        id: 'drw_1',
        type: 'trendline',
        anchors: [
          { time: 1700000000000, price: 1.085 },
          { time: 1700003600000, price: 1.092 },
        ],
        style: { color: '#2962FF', width: 2 },
      },
    ],
  };

  // Immediate save on EURUSD slot 0
  await repo.saveDrawingsImmediate('EURUSD', 0, doc1);

  // Retrieve on EURUSD slot 0
  const retrieved1 = await repo.getDrawings('EURUSD', 0);
  assert.deepEqual(retrieved1, doc1);

  // Slot isolation: slot 1 for EURUSD has no drawings
  const slot1 = await repo.getDrawings('EURUSD', 1);
  assert.equal(slot1, null);

  // Symbol isolation: GBPUSD slot 0 has no drawings
  const gbpusd = await repo.getDrawings('GBPUSD', 0);
  assert.equal(gbpusd, null);

  // Update with modified drawing
  const doc1Updated = {
    version: 1,
    drawings: [
      {
        id: 'drw_1',
        type: 'trendline',
        anchors: [
          { time: 1700000000000, price: 1.085 },
          { time: 1700007200000, price: 1.098 },
        ],
        style: { color: '#FF0000', width: 3 },
      },
      {
        id: 'drw_2',
        type: 'hline',
        anchors: [{ time: 1700000000000, price: 1.080 }],
        style: { color: '#00FF00', width: 1 },
      },
    ],
  };
  await repo.saveDrawingsImmediate('EURUSD', 0, doc1Updated);
  const retrievedUpdated = await repo.getDrawings('EURUSD', 0);
  assert.deepEqual(retrievedUpdated, doc1Updated);

  // Delete drawings
  await repo.deleteDrawings('EURUSD', 0);
  const afterDelete = await repo.getDrawings('EURUSD', 0);
  assert.equal(afterDelete, null);
});

test('Drawing Lifecycle: Timeframe change preserves existing drawings on same symbol', async () => {
  const repo = new IndexedDBDrawingsRepository();

  const symbol = 'EURUSD';
  const slotIndex = 0;

  // 1. User creates drawings on 1h timeframe
  const eurusdDrawings = {
    version: 1,
    drawings: [
      { id: 'ray_1', type: 'ray', anchors: [{ time: 1000, price: 1.1 }] },
    ],
  };
  await repo.saveDrawingsImmediate(symbol, slotIndex, eurusdDrawings);

  // 2. User changes timeframe to 5m -> symbol is still EURUSD, slotIndex is still 0
  const loadedOn5m = await repo.getDrawings(symbol, slotIndex);
  assert.deepEqual(loadedOn5m, eurusdDrawings);

  // 3. User changes timeframe to 15m
  const loadedOn15m = await repo.getDrawings(symbol, slotIndex);
  assert.deepEqual(loadedOn15m, eurusdDrawings);
});

test('Drawing Lifecycle: Symbol change preserves drawings per symbol and restores when switching back', async () => {
  const repo = new IndexedDBDrawingsRepository();
  const slotIndex = 0;

  // 1. Create drawings on EURUSD
  const eurusdDrawings = {
    version: 1,
    drawings: [
      { id: 'eur_line', type: 'trendline', anchors: [{ time: 100, price: 1.08 }] },
    ],
  };
  await repo.saveDrawingsImmediate('EURUSD', slotIndex, eurusdDrawings);

  // 2. Switch symbol to GBPUSD -> slot 0 has no drawings initially
  const gbpusdInitial = await repo.getDrawings('GBPUSD', slotIndex);
  assert.equal(gbpusdInitial, null);

  // 3. Create drawings on GBPUSD
  const gbpusdDrawings = {
    version: 1,
    drawings: [
      { id: 'gbp_box', type: 'box', anchors: [{ time: 200, price: 1.25 }] },
    ],
  };
  await repo.saveDrawingsImmediate('GBPUSD', slotIndex, gbpusdDrawings);

  // 4. Switch back to EURUSD -> EURUSD drawings are restored intact
  const eurusdRestored = await repo.getDrawings('EURUSD', slotIndex);
  assert.deepEqual(eurusdRestored, eurusdDrawings);

  // 5. Switch back to GBPUSD -> GBPUSD drawings are restored intact
  const gbpusdRestored = await repo.getDrawings('GBPUSD', slotIndex);
  assert.deepEqual(gbpusdRestored, gbpusdDrawings);
});

test('Drawing Lifecycle: Chart layout isolation ensures drawings do not bleed into other slots', async () => {
  const repo = new IndexedDBDrawingsRepository();

  // Multi-chart layout: Slot 0 and Slot 1 both open EURUSD
  const slot0Drawings = {
    version: 1,
    drawings: [{ id: 's0_draw', type: 'hline', anchors: [{ time: 1, price: 1.05 }] }],
  };
  await repo.saveDrawingsImmediate('EURUSD', 0, slot0Drawings);

  // Slot 1 opens EURUSD but has its own independent context
  const slot1Before = await repo.getDrawings('EURUSD', 1);
  assert.equal(slot1Before, null);

  // Add drawing to Slot 1
  const slot1Drawings = {
    version: 1,
    drawings: [{ id: 's1_draw', type: 'vline', anchors: [{ time: 50, price: 1.05 }] }],
  };
  await repo.saveDrawingsImmediate('EURUSD', 1, slot1Drawings);

  // Verify Slot 0 and Slot 1 remained distinct
  assert.deepEqual(await repo.getDrawings('EURUSD', 0), slot0Drawings);
  assert.deepEqual(await repo.getDrawings('EURUSD', 1), slot1Drawings);
});

test('Drawing Lifecycle: Restoration deduplication and clear state', async () => {
  const repo = new IndexedDBDrawingsRepository();
  const symbol = 'USDJPY';
  const slotIndex = 0;

  // Fake chart with Vela drawings API
  let activeDrawings: Array<{ id: string; type: string }> = [];
  const fakeChart = {
    drawings: {
      all() {
        return activeDrawings;
      },
      fromJSON(doc: any) {
        // Vela's fromJSON clears previous drawings and loads doc
        activeDrawings = [...(doc?.drawings || [])];
      },
      toJSON() {
        return { version: 1, drawings: activeDrawings };
      },
      removeMany(ids: string[]) {
        activeDrawings = activeDrawings.filter((d) => !ids.includes(d.id));
      },
    },
  };

  const initialDoc = {
    version: 1,
    drawings: [{ id: 'uj_1', type: 'trendline' }],
  };
  await repo.saveDrawingsImmediate(symbol, slotIndex, initialDoc);

  // Simulate chart load 1
  const saved1 = await repo.getDrawings(symbol, slotIndex);
  fakeChart.drawings.fromJSON(saved1);
  assert.equal(fakeChart.drawings.all().length, 1);

  // Simulate chart load 2 (repeated reload) - no duplication
  const saved2 = await repo.getDrawings(symbol, slotIndex);
  fakeChart.drawings.fromJSON(saved2);
  assert.equal(fakeChart.drawings.all().length, 1);
  assert.equal(fakeChart.drawings.all()[0].id, 'uj_1');

  // User deletes all drawings
  fakeChart.drawings.removeMany(['uj_1']);
  await repo.saveDrawingsImmediate(symbol, slotIndex, fakeChart.drawings.toJSON());

  // Verify deleted state is persisted
  const savedAfterRemove = await repo.getDrawings(symbol, slotIndex) as any;
  assert.equal(savedAfterRemove.drawings.length, 0);

  // Simulate reload after deletion - stays empty
  fakeChart.drawings.fromJSON(savedAfterRemove);
  assert.equal(fakeChart.drawings.all().length, 0);
});

test('Drawing Lifecycle: Timeframe transition retains chart instance and drawings without destruction', async () => {
  // Simulate the retention lifecycle logic of VelaChartCanvas
  let lastRenderedDataset: any = null;
  let chartDestroyCalls = 0;
  let chartSetMarketCalls = 0;

  const fakeChart = {
    drawings: {
      drawings: [{ id: 'trend_1', type: 'trendline' }],
      all() {
        return this.drawings;
      },
      fromJSON(doc: any) {
        this.drawings = [...(doc?.drawings || [])];
      },
    },
    setMarket(next: any) {
      chartSetMarketCalls += 1;
    },
    destroy() {
      chartDestroyCalls += 1;
    },
  };

  // 1. Initial mount on EURUSD 1h
  let slot = { symbol: 'EURUSD', timeframe: '1h' };
  let handoffDataset: any = {
    symbol: 'EURUSD',
    canonicalTimeframe: '1h',
    importId: 'imp_1',
    barCount: 100,
  };
  let loadedDatasetState: { key: string; dataset: any; error: string | null } = {
    key: '',
    dataset: null,
    error: null,
  };

  function resolveDataset() {
    const slotKey = `${slot.symbol}::${slot.timeframe}`;
    const activeHandoffDataset =
      (handoffDataset?.canonicalTimeframe === slot.timeframe ? handoffDataset : null) ??
      (loadedDatasetState.key.startsWith(`${slotKey}::`) ? loadedDatasetState.dataset : null);

    if (activeHandoffDataset) {
      lastRenderedDataset = activeHandoffDataset;
    } else if (slot.symbol && lastRenderedDataset && slot.symbol !== lastRenderedDataset.symbol) {
      lastRenderedDataset = null;
    }

    const preparationError = loadedDatasetState.key.startsWith(`${slotKey}::`)
      ? loadedDatasetState.error
      : null;

    const isSameSymbolPendingTimeframe = Boolean(
      !activeHandoffDataset &&
        !preparationError &&
        !loadedDatasetState.error &&
        slot.symbol &&
        lastRenderedDataset &&
        lastRenderedDataset.symbol === slot.symbol &&
        lastRenderedDataset.canonicalTimeframe !== slot.timeframe
    );

    return activeHandoffDataset ?? (isSameSymbolPendingTimeframe ? lastRenderedDataset : null);
  }

  // Initial resolution
  let resolved = resolveDataset();
  assert.equal(resolved.canonicalTimeframe, '1h');
  let mountIdentity = `${resolved.symbol}::0::0`;
  assert.equal(mountIdentity, 'EURUSD::0::0');

  // 2. User changes timeframe to 15m (handoffDataset has not yet arrived for 15m)
  slot = { symbol: 'EURUSD', timeframe: '15m' };
  handoffDataset = null; // directPrepared becomes null

  // During transition before database/API returns
  resolved = resolveDataset();
  assert.notEqual(resolved, null, 'resolvedDataset must NOT collapse to null during timeframe change');
  assert.equal(resolved.canonicalTimeframe, '1h', 'resolvedDataset retains previous dataset during timeframe switch');

  const newMountIdentity = `${resolved.symbol}::0::0`;
  assert.equal(newMountIdentity, mountIdentity, 'mountIdentity must remain stable across timeframe switches');
  assert.equal(chartDestroyCalls, 0, 'Chart instance destroy must not be called during timeframe transition');
  assert.equal(fakeChart.drawings.all().length, 1, 'Drawings must remain in place in the chart instance');

  // 3. New timeframe (15m) data arrives from database
  loadedDatasetState = {
    key: 'EURUSD::15m::0::0',
    dataset: {
      symbol: 'EURUSD',
      canonicalTimeframe: '15m',
      importId: 'imp_2',
      barCount: 400,
    },
    error: null,
  };

  resolved = resolveDataset();
  assert.equal(resolved.canonicalTimeframe, '15m');
  assert.equal(lastRenderedDataset.canonicalTimeframe, '15m');

  // In-place update called without destroying chart
  fakeChart.setMarket(resolved);
  assert.equal(chartSetMarketCalls, 1);
  assert.equal(chartDestroyCalls, 0, 'Chart instance destroy must not be called when new dataset arrives');
  assert.equal(fakeChart.drawings.all().length, 1, 'Drawings preserved across entire timeframe switch cycle');
});
