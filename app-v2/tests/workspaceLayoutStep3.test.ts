import test from 'node:test';
import assert from 'node:assert/strict';
import { LayoutReadinessCoordinator } from '../src/workspace/lifecycle/LayoutReadinessCoordinator.ts';

test('Step 3: 1 -> 2h requires both historicalReady and mountReady for newly created chart while preserving chart_1', () => {
  const coord = new LayoutReadinessCoordinator();

  const s1 = coord.beginTransition({
    transitionId: 1,
    layoutType: '2h',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2'],
    removedChartIds: [],
    timeoutMs: 0,
  });

  assert.equal(s1.isLayoutReady, false);
  assert.equal(s1.readyCount, 1);
  assert.equal(s1.totalCount, 2);
  assert.deepEqual(s1.pendingChartIds, ['chart_2']);

  coord.markLayoutRendered('2h', 1);
  coord.markChartInitializing('chart_2', 1);
  coord.markHistoricalReady('chart_2', 1);

  // Historical ready alone must NOT mark layout ready before mountReady
  assert.equal(coord.getSnapshot().isLayoutReady, false);

  coord.markChartMountedAndReady('chart_2', 1);
  const finalSnap = coord.getSnapshot();
  assert.equal(finalSnap.isLayoutReady, true);
  assert.equal(finalSnap.phase, 'ready');
  assert.equal(finalSnap.readyCount, 2);

  coord.dispose();
});

test('Step 3: 2h -> 2v with preserved charts retains readiness immediately without waiting', () => {
  const coord = new LayoutReadinessCoordinator();

  const snap = coord.beginTransition({
    transitionId: 2,
    layoutType: '2v',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1', 'chart_2'],
    createdChartIds: [],
    removedChartIds: [],
    timeoutMs: 0,
  });

  assert.equal(snap.isLayoutReady, true);
  assert.equal(snap.phase, 'ready');
  assert.equal(snap.readyCount, 2);
  assert.deepEqual(snap.pendingChartIds, []);

  coord.dispose();
});

test('Step 3: 2h -> 1 with chart removal tracks only remaining expected charts', () => {
  const coord = new LayoutReadinessCoordinator();

  const snap = coord.beginTransition({
    transitionId: 3,
    layoutType: '1',
    expectedChartIds: ['chart_1'],
    preservedChartIds: ['chart_1'],
    createdChartIds: [],
    removedChartIds: ['chart_2'],
    timeoutMs: 0,
  });

  assert.equal(snap.isLayoutReady, true);
  assert.equal(snap.totalCount, 1);
  assert.equal(snap.readyCount, 1);
  // Removed chart notifications must be ignored
  assert.equal(coord.markChartFailed('chart_2', 'late error', 3), false);
  assert.equal(coord.getSnapshot().isLayoutReady, true);

  coord.dispose();
});

test('Step 3: 1 -> 4 charts waits until all 3 created charts complete both historical and mount readiness', () => {
  const coord = new LayoutReadinessCoordinator();

  coord.beginTransition({
    transitionId: 4,
    layoutType: '4g',
    expectedChartIds: ['chart_1', 'chart_2', 'chart_3', 'chart_4'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2', 'chart_3', 'chart_4'],
    removedChartIds: [],
    timeoutMs: 0,
  });

  for (const id of ['chart_2', 'chart_3']) {
    coord.markHistoricalReady(id, 4);
    coord.markChartMountedAndReady(id, 4);
  }
  assert.equal(coord.getSnapshot().readyCount, 3);
  assert.equal(coord.getSnapshot().isLayoutReady, false);

  coord.markHistoricalReady('chart_4', 4);
  coord.markChartMountedAndReady('chart_4', 4);
  assert.equal(coord.getSnapshot().readyCount, 4);
  assert.equal(coord.getSnapshot().isLayoutReady, true);

  coord.dispose();
});

test('Step 3: rapid consecutive layout changes & superseded transition readiness reject stale transitionId notifications', () => {
  const coord = new LayoutReadinessCoordinator();

  coord.beginTransition({
    transitionId: 10,
    layoutType: '2h',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2'],
    removedChartIds: [],
    timeoutMs: 0,
  });

  // Newer transition supersedes transition 10 before chart_2 finishes
  coord.beginTransition({
    transitionId: 11,
    layoutType: '4g',
    expectedChartIds: ['chart_1', 'chart_3', 'chart_4', 'chart_5'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_3', 'chart_4', 'chart_5'],
    removedChartIds: ['chart_2'],
    timeoutMs: 0,
  });

  // Late notifications from transition 10 must be rejected
  assert.equal(coord.markHistoricalReady('chart_2', 10), false);
  assert.equal(coord.markChartMountedAndReady('chart_2', 10), false);
  assert.equal(coord.markChartFailed('chart_3', 'stale error', 10), false);

  const snap = coord.getSnapshot();
  assert.equal(snap.transitionId, 11);
  assert.equal(snap.isLayoutReady, false);
  assert.equal(snap.failedCharts.length, 0);

  coord.dispose();
});

test('Step 3: one chart failing while others succeed reports layout error without falsely marking ready', () => {
  const coord = new LayoutReadinessCoordinator();

  coord.beginTransition({
    transitionId: 20,
    layoutType: '2h',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2'],
    removedChartIds: [],
    timeoutMs: 0,
  });

  coord.markChartFailed('chart_2', 'Historical DB missing', 20);
  const snap = coord.getSnapshot();
  assert.equal(snap.isLayoutReady, false);
  assert.equal(snap.phase, 'error');
  assert.deepEqual(snap.failedCharts, [{ chartId: 'chart_2', error: 'Historical DB missing' }]);

  coord.dispose();
});

test('Step 3: missing readiness notification triggers timeout instead of waiting indefinitely', async () => {
  const coord = new LayoutReadinessCoordinator();

  coord.beginTransition({
    transitionId: 30,
    layoutType: '2h',
    expectedChartIds: ['chart_1', 'chart_2'],
    preservedChartIds: ['chart_1'],
    createdChartIds: ['chart_2'],
    removedChartIds: [],
    timeoutMs: 30,
  });

  coord.markHistoricalReady('chart_2', 30);
  // Simulate missing mount notification for chart_2
  await new Promise((r) => setTimeout(r, 60));

  const snap = coord.getSnapshot();
  assert.equal(snap.isLayoutReady, false);
  assert.equal(snap.phase, 'timeout');
  assert.equal(snap.failedCharts.length, 1);
  assert.equal(snap.failedCharts[0].chartId, 'chart_2');
  assert.match(snap.failedCharts[0].error, /Timed out/i);

  coord.dispose();
});
