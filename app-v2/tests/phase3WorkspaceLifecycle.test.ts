import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';
import type { ManagedChartRecord } from '../src/workspace/contracts.ts';

test('Phase 3: expansion without Sync Symbol preserves existing charts and inherits active chart market', async () => {
  const created: string[] = [];
  const disposed: string[] = [];

  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m' },
      { symbol: 'GBPUSD', timeframe: '5m', isActive: true },
    ],
    adapter: {
      createChart: (c) => { created.push(c.chartId); },
      disposeChart: (c) => { disposed.push(c.chartId); },
    },
  });

  const before = ctrl.getSnapshot();
  const activeId = before.activeChartId!;
  assert.equal(before.charts.length, 2);

  const res = await ctrl.selectLayout('4g', { syncSymbol: false });
  assert.equal(res.ok, true);
  assert.deepEqual(res.preservedChartIds, before.charts.map((c) => c.chartId));
  assert.equal(created.length, 2);
  assert.equal(disposed.length, 0);

  const after = ctrl.getSnapshot();
  assert.equal(after.charts.length, 4);
  assert.equal(after.activeChartId, activeId);
  assert.equal(after.charts[0].symbol, 'EURUSD');
  assert.equal(after.charts[1].symbol, 'GBPUSD');
  assert.equal(after.charts[2].symbol, 'GBPUSD');
  assert.equal(after.charts[2].timeframe, '5m');
  assert.equal(after.charts[3].symbol, 'GBPUSD');
  assert.equal(after.charts[3].timeframe, '5m');

  ctrl.dispose();
});

test('Phase 3: expansion with Sync Symbol preserves only active chart and retires others', async () => {
  const disposed: string[] = [];
  const ctrl = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '4g',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1' },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2', isActive: true },
      { symbol: 'EURUSD', timeframe: '15m', preferredChartId: 'c3' },
      { symbol: 'XAUUSD', timeframe: '1h', preferredChartId: 'c4' },
    ],
    adapter: {
      disposeChart: (c) => { disposed.push(c.chartId); },
    },
  });

  const res = await ctrl.selectLayout('6', { syncSymbol: true });
  assert.equal(res.ok, true);
  assert.deepEqual(res.preservedChartIds, ['c2']);
  assert.deepEqual(disposed, ['c4', 'c3', 'c1']);

  const snap = ctrl.getSnapshot();
  assert.equal(snap.charts.length, 6);
  assert.equal(snap.activeChartId, 'c2');
  assert.equal(snap.charts[0].chartId, 'c2');
  assert.equal(snap.charts[0].visualSlotIndex, 0);
  for (const c of snap.charts) {
    assert.equal(c.symbol, 'GBPUSD');
    assert.equal(c.timeframe, '5m');
  }

  ctrl.dispose();
});

test('Phase 3: reduction preserves active chart in every slot and removes others in reverse visual order', async () => {
  // Specific 6 -> 1 case with chart 5 (index 4) active: removes 6, 4, 3, 2, 1
  for (let activeIdx = 0; activeIdx < 6; activeIdx += 1) {
    const disposedOrder: string[] = [];
    const moved: Array<{ chartId: string; slot: number }> = [];
    const seedIds = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];

    const ctrl = new WorkspaceLifecycleController({
      mode: 'custom',
      initialLayout: '6',
      initialCharts: seedIds.map((id, i) => ({
        symbol: i === activeIdx ? 'GBPUSD' : 'EURUSD',
        timeframe: i === activeIdx ? '15m' : '1m',
        preferredChartId: id,
        isActive: i === activeIdx,
      })),
      adapter: {
        moveChartSlot: (c, slot) => { moved.push({ chartId: c.chartId, slot }); },
        disposeChart: (c) => { disposedOrder.push(c.chartId); },
      },
    });

    const activeSignal = ctrl.identity.getChartAbortSignal(seedIds[activeIdx])!;
    const otherId = seedIds[(activeIdx + 1) % 6];
    const otherSignal = ctrl.identity.getChartAbortSignal(otherId)!;

    const res = await ctrl.selectLayout('1', { syncSymbol: false });
    assert.equal(res.ok, true);
    assert.deepEqual(res.preservedChartIds, [seedIds[activeIdx]]);

    const expectedRemoved = [...seedIds].reverse().filter((id) => id !== seedIds[activeIdx]);
    assert.deepEqual(disposedOrder, expectedRemoved);
    assert.equal(activeSignal.aborted, false);
    assert.equal(otherSignal.aborted, true);

    const snap = ctrl.getSnapshot();
    assert.equal(snap.charts.length, 1);
    assert.equal(snap.charts[0].chartId, seedIds[activeIdx]);
    assert.equal(snap.charts[0].visualSlotIndex, 0);
    assert.equal(snap.activeChartId, seedIds[activeIdx]);
    if (activeIdx !== 0) {
      assert.ok(moved.some((m) => m.chartId === seedIds[activeIdx] && m.slot === 0));
    }

    ctrl.dispose();
  }
});

test('Phase 3: failed transition rolls back partial creations and preserves previous valid state', async () => {
  const disposed: string[] = [];
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '15m', preferredChartId: 'root-1', isActive: true }],
    adapter: {
      createChart: (c) => {
        if (c.visualSlotIndex === 2) {
          throw new Error('WebGL context allocation failed');
        }
      },
      disposeChart: (c) => { disposed.push(c.chartId); },
    },
  });

  const res = await ctrl.selectLayout('3v');
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /WebGL context allocation failed/);

  const snap = ctrl.getSnapshot();
  assert.equal(snap.layoutType, '1');
  assert.equal(snap.charts.length, 1);
  assert.equal(snap.charts[0].chartId, 'root-1');
  assert.equal(disposed.length, 2); // Both partial slot-1 and slot-2 creations cleaned up

  ctrl.dispose();
});

test('Phase 3: concurrent layout requests supersede outdated transitions and reject stale readiness', async () => {
  const createdRecords: ManagedChartRecord[] = [];
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '15m', preferredChartId: 'c1', isActive: true }],
    adapter: {
      createChart: async (c, ctx) => {
        createdRecords.push(c);
        await new Promise((r) => setTimeout(r, 20));
        if (ctx.abortController.signal.aborted) {
          throw new Error('Aborted');
        }
      },
    },
  });

  const p1 = ctrl.selectLayout('4g'); // transition 1 (superseded)
  const p2 = ctrl.selectLayout('2v'); // transition 2 (final)

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r1.cancelled, true);
  assert.equal(r2.ok, true);

  const snap = ctrl.getSnapshot();
  assert.equal(snap.layoutType, '2v');
  assert.equal(snap.charts.length, 2);

  // Stale transitionId cannot mark a chart ready
  const newChartId = snap.charts[1].chartId;
  assert.equal(ctrl.markChartReady(newChartId, r1.transitionId, 1000), false);
  assert.equal(ctrl.markChartReady(newChartId, r2.transitionId, 1000), true);

  ctrl.dispose();
});

test('Phase 3: per-chart readiness isolates failures, supports retry, and blocks removed-chart updates', async () => {
  const ctrl = new WorkspaceLifecycleController({
    mode: 'vela_native',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1', isActive: true },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2' },
    ],
  });

  assert.equal(ctrl.markChartReady('c1', 0, 60_000), true);
  assert.equal(ctrl.markChartError('c2', 0, 'Dataset missing'), true);

  assert.equal(ctrl.readiness.getEntry('c1')?.status, 'ready');
  assert.equal(ctrl.readiness.getEntry('c2')?.status, 'error');
  assert.equal(ctrl.readiness.areAllReady(['c1', 'c2'], 0), false);

  // Retry c2 and mark ready
  assert.equal(ctrl.retryChart('c2'), true);
  assert.equal(ctrl.readiness.getEntry('c2')?.status, 'initializing');
  assert.equal(ctrl.markChartReady('c2', 0, 120_000), true);
  assert.equal(ctrl.readiness.areAllReady(['c1', 'c2'], 0), true);

  // Remove c2 via reduction to 1 -> late updates for c2 must be rejected
  const res = await ctrl.selectLayout('1');
  assert.equal(res.ok, true);
  assert.equal(ctrl.markChartReady('c2', 0, 180_000), false);
  assert.equal(ctrl.markChartError('c2', 0, 'Late error'), false);

  ctrl.dispose();
});

test('Phase 3 Review: failure during moveChartSlot and failure during rollback restore consistent state', async () => {
  const movedCalls: Array<{ chartId: string; slot: number }> = [];
  let failAllMoves = false;

  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '3v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1' },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2', isActive: true },
      { symbol: 'XAUUSD', timeframe: '15m', preferredChartId: 'c3' },
    ],
    adapter: {
      moveChartSlot: (c, slot) => {
        movedCalls.push({ chartId: c.chartId, slot });
        if (failAllMoves || slot === 0) {
          throw new Error('Slot move rejected');
        }
      },
    },
  });

  ctrl.markChartReady('c2', 0, 50_000);
  failAllMoves = true;

  // Reduction 3v -> 1 attempts to move c2 to slot 0, fails, and even rollback move throws -> must recover cleanly
  const res = await ctrl.selectLayout('1');
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /Slot move rejected/);

  const snap = ctrl.getSnapshot();
  assert.equal(snap.layoutType, '3v');
  assert.equal(snap.charts.length, 3);
  assert.equal(snap.activeChartId, 'c2');
  assert.equal(ctrl.identity.getChart('c2')?.visualSlotIndex, 1);
  assert.equal(ctrl.readiness.getEntry('c2')?.status, 'ready');
  assert.ok(movedCalls.some((m) => m.chartId === 'c2' && m.slot === 1));

  ctrl.dispose();
});

test('Phase 3 Review: failure during chart removal rolls back new creations and slot moves', async () => {
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '2v',
    initialCharts: [
      { symbol: 'EURUSD', timeframe: '1m', preferredChartId: 'c1' },
      { symbol: 'GBPUSD', timeframe: '5m', preferredChartId: 'c2', isActive: true },
    ],
    adapter: {
      disposeChart: (c) => {
        if (c.chartId === 'c1') {
          throw new Error('Dispose failed for c1');
        }
      },
    },
  });

  const res = await ctrl.selectLayout('1');
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /Dispose failed for c1/);

  const snap = ctrl.getSnapshot();
  assert.equal(snap.layoutType, '2v');
  assert.equal(snap.charts.length, 2);
  assert.equal(ctrl.identity.getChart('c2')?.visualSlotIndex, 1);

  ctrl.dispose();
});

test('Phase 3 Review: earlier transition resolving after later transition cannot overwrite newer state', async () => {
  let resolveFirst!: () => void;
  const firstStarted = new Promise<void>((r) => { resolveFirst = r; });
  let firstAborted = false;

  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '15m', preferredChartId: 'c1', isActive: true }],
    adapter: {
      createChart: async (_c, ctx) => {
        if (ctx.transitionId === 1) {
          ctx.abortController.signal.addEventListener('abort', () => { firstAborted = true; }, { once: true });
          resolveFirst();
          await new Promise((r) => setTimeout(r, 40));
        }
      },
    },
  });

  const p1 = ctrl.selectLayout('4g');
  await firstStarted;
  const p2 = ctrl.selectLayout('2v');

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(firstAborted, true);
  assert.equal(r1.ok, false);
  assert.equal(r1.cancelled, true);
  assert.equal(r2.ok, true);
  assert.equal(ctrl.getSnapshot().layoutType, '2v');
  assert.equal(ctrl.getSnapshot().charts.length, 2);

  ctrl.dispose();
});

test('Phase 3 Review: repeated expansion/reduction preserves actual adapter instances and active-chart removal reassigns cleanly', async () => {
  const liveInstances = new Map<string, { id: string; slot: number }>();

  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '15m', preferredChartId: 'c1', isActive: true }],
    adapter: {
      createChart: (c) => { liveInstances.set(c.chartId, { id: c.chartId, slot: c.visualSlotIndex }); },
      moveChartSlot: (c, slot) => {
        const inst = liveInstances.get(c.chartId);
        if (inst) inst.slot = slot;
      },
      disposeChart: (c) => { liveInstances.delete(c.chartId); },
    },
  });
  liveInstances.set('c1', { id: 'c1', slot: 0 });
  const originalC1 = liveInstances.get('c1')!;

  await ctrl.selectLayout('4g');
  assert.equal(liveInstances.size, 4);
  assert.strictEqual(liveInstances.get('c1'), originalC1);

  await ctrl.selectLayout('2v');
  assert.equal(liveInstances.size, 2);
  assert.strictEqual(liveInstances.get('c1'), originalC1);

  await ctrl.selectLayout('6');
  assert.equal(liveInstances.size, 6);
  assert.strictEqual(liveInstances.get('c1'), originalC1);

  // Switch active to chart in slot 3 and reduce to 1 -> only that instance survives at slot 0
  const slot3Id = ctrl.getSnapshot().charts[3].chartId;
  const slot3Instance = liveInstances.get(slot3Id)!;
  ctrl.setActiveChart(slot3Id);

  await ctrl.selectLayout('1');
  assert.equal(liveInstances.size, 1);
  assert.strictEqual(liveInstances.get(slot3Id), slot3Instance);
  assert.equal(slot3Instance.slot, 0);

  // Explicit active chart removal reassigns activeChartId cleanly
  ctrl.identity.createChart({
    symbol: 'GBPUSD',
    timeframe: '1h',
    chartStyle: 'candles',
    mode: 'custom',
    visualSlotIndex: 1,
    preferredChartId: 'backup',
  });
  ctrl.identity.removeChart(slot3Id);
  assert.equal(ctrl.identity.getActiveChartId(), 'backup');

  ctrl.dispose();
});
