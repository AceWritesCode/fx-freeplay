import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CUSTOM_LAYOUT_STORAGE_KEY,
  NATIVE_LAYOUT_STORAGE_KEY,
  hasPersistedCustomLayout,
  isValidPersistedLayoutId,
  loadPersistedCustomLayout,
  loadPersistedNativeLayout,
  normalizePersistedLayoutId,
  savePersistedCustomLayout,
  savePersistedNativeLayout,
} from '../src/features/charting-workspace/state/layoutPersistence.ts';

function withMockLocalStorage(run: (store: Map<string, string>) => void): void {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    },
  };
  try {
    run(store);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

test('layoutPersistence - validates and normalizes layout IDs safely', () => {
  assert.equal(isValidPersistedLayoutId('1'), true);
  assert.equal(isValidPersistedLayoutId('2v'), true);
  assert.equal(isValidPersistedLayoutId('4g'), true);
  assert.equal(isValidPersistedLayoutId('g2x3'), true);
  assert.equal(isValidPersistedLayoutId(''), false);
  assert.equal(isValidPersistedLayoutId('  '), false);
  assert.equal(isValidPersistedLayoutId(null), false);
  assert.equal(isValidPersistedLayoutId('bad layout!'), false);

  assert.equal(normalizePersistedLayoutId(undefined), '1');
  assert.equal(normalizePersistedLayoutId(' 2h '), '2h');
  assert.equal(normalizePersistedLayoutId('bad!'), '1');
});

test('layoutPersistence - persists custom and native layout IDs independently', () => {
  withMockLocalStorage((store) => {
    assert.equal(hasPersistedCustomLayout(), false);
    assert.equal(loadPersistedCustomLayout(), '1');
    assert.equal(loadPersistedNativeLayout(), '1');

    savePersistedCustomLayout('4g');
    savePersistedNativeLayout('g2x2');

    assert.equal(hasPersistedCustomLayout(), true);
    assert.equal(store.get(CUSTOM_LAYOUT_STORAGE_KEY), '4g');
    assert.equal(store.get(NATIVE_LAYOUT_STORAGE_KEY), 'g2x2');
    assert.equal(loadPersistedCustomLayout(), '4g');
    assert.equal(loadPersistedNativeLayout(), 'g2x2');

    // Invalid IDs are ignored and never corrupt stored layout.
    savePersistedCustomLayout('invalid layout!');
    savePersistedNativeLayout('');
    assert.equal(loadPersistedCustomLayout(), '4g');
    assert.equal(loadPersistedNativeLayout(), 'g2x2');
  });
});
