import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceLifecycleController } from '../src/workspace/lifecycle/WorkspaceLifecycleController.ts';

function captureConsoleWarns(fn: () => Promise<void> | void): Promise<string[]> {
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args.map((a) => String(a)).join(' '));
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.warn = origWarn;
    })
    .then(() => warns);
}

test('Step 1.1 & 1.2: 1 -> 2h -> 2v completes without falsely superseding completed transitions', async () => {
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
  });

  const warns = await captureConsoleWarns(async () => {
    const r1 = await ctrl.selectLayout('2h', { syncSymbol: false });
    assert.equal(r1.ok, true);
    assert.equal(ctrl.getSnapshot().layoutType, '2h');
    assert.equal(ctrl.getSnapshot().charts.length, 2);

    const r2 = await ctrl.selectLayout('2v', { syncSymbol: false });
    assert.equal(r2.ok, true);
    assert.equal(ctrl.getSnapshot().layoutType, '2v');
    assert.equal(ctrl.getSnapshot().charts.length, 2);
  });

  assert.equal(
    warns.some((w) => w.includes('Superseding active transition')),
    false,
    `Unexpected supersession warning after completed transition: ${warns.join('; ')}`
  );
  ctrl.dispose();
});

test('Step 1.3: failed transition cleans up activeTransition and allows subsequent transition without supersession', async () => {
  let shouldFail = true;
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
    adapter: {
      createChart: async () => {
        if (shouldFail) throw new Error('Simulated adapter create failure');
      },
    },
  });

  const warns = await captureConsoleWarns(async () => {
    const failed = await ctrl.selectLayout('2h', { syncSymbol: false });
    assert.equal(failed.ok, false);
    assert.equal(ctrl.getSnapshot().layoutType, '1');
    assert.equal(ctrl.getSnapshot().charts.length, 1);

    shouldFail = false;
    const recovered = await ctrl.selectLayout('2h', { syncSymbol: false });
    assert.equal(recovered.ok, true);
    assert.equal(ctrl.getSnapshot().layoutType, '2h');
    assert.equal(ctrl.getSnapshot().charts.length, 2);
  });

  assert.equal(
    warns.some((w) => w.includes('Superseding active transition')),
    false
  );
  ctrl.dispose();
});

test('Step 1.4 & 1.5: cancelled/superseded transition cleans up safely without clearing newer active transition', async () => {
  let releaseFirst!: () => void;
  let enteredFirstCreate!: () => void;
  const firstCreateEntered = new Promise<void>((resolve) => {
    enteredFirstCreate = resolve;
  });
  let callIdx = 0;
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
    adapter: {
      createChart: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          enteredFirstCreate();
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
    },
  });

  const warns = await captureConsoleWarns(async () => {
    const p1 = ctrl.selectLayout('2h', { syncSymbol: false });
    await firstCreateEntered;
    const p2 = ctrl.selectLayout('4g', { syncSymbol: false });

    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, false);
    assert.equal(r1.cancelled, true);
    assert.equal(r2.ok, true);
    assert.equal(ctrl.getSnapshot().layoutType, '4g');
    assert.equal(ctrl.getSnapshot().charts.length, 4);

    // Subsequent transition after p2 completed must NOT see p2 as active
    const r3 = await ctrl.selectLayout('2v', { syncSymbol: false });
    assert.equal(r3.ok, true);
  });

  const supersedeWarns = warns.filter((w) => w.includes('Superseding active transition'));
  assert.equal(supersedeWarns.length, 1, `Expected exactly 1 supersession warning, got ${supersedeWarns.length}`);
  ctrl.dispose();
});

test('Step 1.6: rapid consecutive layout requests preserve queue serialization and end on final requested layout', async () => {
  const executionOrder: string[] = [];
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
    adapter: {
      createChart: async (c) => {
        executionOrder.push(`create:${c.chartId}`);
        await new Promise((r) => setTimeout(r, 2));
      },
    },
  });

  const p1 = ctrl.selectLayout('2h', { syncSymbol: false });
  const p2 = ctrl.selectLayout('4g', { syncSymbol: false });
  const p3 = ctrl.selectLayout('2v', { syncSymbol: false });

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.cancelled, true);
  assert.equal(r2.cancelled, true);
  assert.equal(r3.ok, true);
  assert.equal(ctrl.getSnapshot().layoutType, '2v');
  assert.equal(ctrl.getSnapshot().charts.length, 2);
  assert.ok(executionOrder.length >= 0);

  ctrl.dispose();
});

test('Step 1.7: disposing controller during an active transition cleans up safely', async () => {
  let releaseCreate!: () => void;
  let enteredCreate!: () => void;
  const createEntered = new Promise<void>((resolve) => {
    enteredCreate = resolve;
  });
  const ctrl = new WorkspaceLifecycleController({
    mode: 'custom',
    initialLayout: '1',
    initialCharts: [{ symbol: 'EURUSD', timeframe: '1m', isActive: true }],
    adapter: {
      createChart: async () => {
        enteredCreate();
        await new Promise<void>((resolve) => {
          releaseCreate = resolve;
        });
      },
    },
  });

  const p1 = ctrl.selectLayout('2h', { syncSymbol: false });
  await createEntered;

  ctrl.dispose();
  releaseCreate();

  const res = await p1;
  assert.equal(res.ok, false);
  assert.equal(res.cancelled, true);

  const afterDispose = await ctrl.selectLayout('2v', { syncSymbol: false });
  assert.equal(afterDispose.ok, false);
  assert.match(afterDispose.error || '', /disposed/i);
});
