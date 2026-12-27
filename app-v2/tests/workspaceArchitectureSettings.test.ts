import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKSPACE_ARCHITECTURE_STORAGE_KEY,
  getArchitectureHandoffEpoch,
  getWorkspaceArchitectureMode,
  registerWorkspaceDrainHandler,
  resetRuntimeArchitectureOverrideForTests,
  subscribeWorkspaceArchitectureMode,
  switchWorkspaceArchitectureMode,
} from '../src/workspace/architectureMode.ts';

function createMockWindowStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    windowObj: {
      localStorage: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, val: string) => {
          store.set(key, String(val));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    },
  };
}

test('defaults to legacy for fresh and invalid persisted storage (backward compatibility)', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    resetRuntimeArchitectureOverrideForTests();
    const fresh = createMockWindowStorage();
    (globalThis as { window?: unknown }).window = fresh.windowObj;
    assert.equal(getWorkspaceArchitectureMode(), 'legacy');

    const invalid = createMockWindowStorage({
      [WORKSPACE_ARCHITECTURE_STORAGE_KEY]: 'unexpected-value',
    });
    (globalThis as { window?: unknown }).window = invalid.windowObj;
    assert.equal(getWorkspaceArchitectureMode(), 'legacy');
  } finally {
    resetRuntimeArchitectureOverrideForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('persists selection in localStorage across simulated application restarts', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    resetRuntimeArchitectureOverrideForTests();
    const mock = createMockWindowStorage();
    (globalThis as { window?: unknown }).window = mock.windowObj;

    await switchWorkspaceArchitectureMode('new');
    assert.equal(mock.store.get(WORKSPACE_ARCHITECTURE_STORAGE_KEY), 'new');
    assert.equal(getWorkspaceArchitectureMode(), 'new');

    // Simulate app restart by clearing in-memory override
    resetRuntimeArchitectureOverrideForTests();
    assert.equal(getWorkspaceArchitectureMode(), 'new');

    await switchWorkspaceArchitectureMode('legacy');
    assert.equal(mock.store.get(WORKSPACE_ARCHITECTURE_STORAGE_KEY), 'legacy');

    resetRuntimeArchitectureOverrideForTests();
    assert.equal(getWorkspaceArchitectureMode(), 'legacy');
  } finally {
    resetRuntimeArchitectureOverrideForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('runs registered drain handlers and freezeAndDrainOutgoing before committing switch', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const order: string[] = [];
  const unsubDrain = registerWorkspaceDrainHandler(async () => {
    order.push('registered-drain');
  });
  const unsubMode = subscribeWorkspaceArchitectureMode((m) => {
    order.push(`listener:${m}`);
  });

  try {
    resetRuntimeArchitectureOverrideForTests();
    const mock = createMockWindowStorage();
    (globalThis as { window?: unknown }).window = mock.windowObj;

    await switchWorkspaceArchitectureMode('new', {
      freezeAndDrainOutgoing: async () => {
        order.push('caller-drain');
      },
    });

    assert.deepEqual(order, ['registered-drain', 'caller-drain', 'listener:new']);
    assert.equal(getWorkspaceArchitectureMode(), 'new');
  } finally {
    unsubDrain();
    unsubMode();
    resetRuntimeArchitectureOverrideForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('preserves previous architecture and persisted value if handoff drain fails', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const notified: string[] = [];
  const unsub = subscribeWorkspaceArchitectureMode((m) => notified.push(m));

  try {
    resetRuntimeArchitectureOverrideForTests();
    const mock = createMockWindowStorage({
      [WORKSPACE_ARCHITECTURE_STORAGE_KEY]: 'legacy',
    });
    (globalThis as { window?: unknown }).window = mock.windowObj;

    const epochBefore = getArchitectureHandoffEpoch();
    await assert.rejects(
      switchWorkspaceArchitectureMode('new', {
        freezeAndDrainOutgoing: async () => {
          throw new Error('Active stream teardown failed');
        },
      }),
      /Active stream teardown failed/
    );

    assert.equal(getWorkspaceArchitectureMode(), 'legacy');
    assert.equal(mock.store.get(WORKSPACE_ARCHITECTURE_STORAGE_KEY), 'legacy');
    assert.deepEqual(notified, []);
    assert.equal(getArchitectureHandoffEpoch(), epochBefore + 1);

    // Subsequent valid switch recovers cleanly
    await switchWorkspaceArchitectureMode('new');
    assert.equal(getWorkspaceArchitectureMode(), 'new');
    assert.equal(mock.store.get(WORKSPACE_ARCHITECTURE_STORAGE_KEY), 'new');
    assert.deepEqual(notified, ['new']);
  } finally {
    unsub();
    resetRuntimeArchitectureOverrideForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('rejects invalid target mode without mutating state', async () => {
  resetRuntimeArchitectureOverrideForTests();
  await assert.rejects(
    switchWorkspaceArchitectureMode('invalid' as never),
    /Invalid workspace architecture mode/
  );
  assert.equal(getWorkspaceArchitectureMode(), 'legacy');
});
