import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayoutInitSnapshot } from '../src/features/charting-workspace/live/useLayoutInitializationCoordinator.ts';
import { deduplicatedCandleQuery } from '../src/features/charting-workspace/live/datasetSyncCoordinator.ts';

describe('Layout Initialization Coordinator & Candle Query Deduplication', () => {
  it('stays ready immediately for single-chart layouts', () => {
    const snap = computeLayoutInitSnapshot(['0'], new Set(), new Set(), new Map(), false);
    assert.equal(snap.phase, 'ready');
    assert.equal(snap.isBlockingOverlayVisible, false);
    assert.equal(snap.isLiveAllowed, true);
  });

  it('tracks multi-chart initialization from initializing -> loading -> activating_live -> ready', () => {
    const targets = ['c1', 'c2', 'c3', 'c4'];
    const ready = new Set<string>();
    const loading = new Set<string>();
    const errors = new Map<string, string>();

    let snap = computeLayoutInitSnapshot(targets, ready, loading, errors, false);
    assert.equal(snap.phase, 'initializing_charts');
    assert.equal(snap.isBlockingOverlayVisible, true);
    assert.equal(snap.isLiveAllowed, false);

    loading.add('c1');
    ready.add('c2');
    snap = computeLayoutInitSnapshot(targets, ready, loading, errors, false);
    assert.equal(snap.phase, 'loading_history');
    assert.equal(snap.readyCount, 1);
    assert.equal(snap.isLiveAllowed, false);

    ready.add('c1');
    ready.add('c3');
    ready.add('c4');
    loading.clear();
    snap = computeLayoutInitSnapshot(targets, ready, loading, errors, false);
    assert.equal(snap.phase, 'activating_live');
    assert.equal(snap.isLiveAllowed, true);
    assert.equal(snap.isBlockingOverlayVisible, true);

    snap = computeLayoutInitSnapshot(targets, ready, loading, errors, true);
    assert.equal(snap.phase, 'ready');
    assert.equal(snap.isBlockingOverlayVisible, false);
  });

  it('surfaces failed charts without discarding already-ready charts', () => {
    const targets = ['0', '1', '2', '3'];
    const ready = new Set(['0', '1', '2']);
    const loading = new Set<string>();
    const errors = new Map([['3', 'MT5_TIMEOUT']]);

    const snap = computeLayoutInitSnapshot(targets, ready, loading, errors, false);
    assert.equal(snap.phase, 'error');
    assert.equal(snap.readyCount, 3);
    assert.deepEqual(snap.failedKeys, ['3']);
    assert.equal(snap.isLiveAllowed, false);
    assert.equal(snap.isBlockingOverlayVisible, true);
  });

  it('deduplicates concurrent queryCandleRange calls for the same symbol/timeframe/limit', async () => {
    let calls = 0;
    const [a, b] = await Promise.all([
      deduplicatedCandleQuery('EURUSD', '1m', 5000, async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return [1, 2, 3];
      }),
      deduplicatedCandleQuery('EURUSD', '1m', 5000, async () => {
        calls += 1;
        return [9];
      }),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(a, [1, 2, 3]);
    assert.deepEqual(b, [1, 2, 3]);
  });
});
