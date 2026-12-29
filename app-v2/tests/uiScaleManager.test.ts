import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  computeAutoScaleFactor,
  normalizeUiScaleMode,
  resolveEffectiveScaleFactor,
} = require('../electron/uiScaleManager.cjs');

test('uiScaleManager - computes proportional scale factor across common displays', () => {
  // 4K, 1440p, and 1080p (at 100%, 125%, and 150% Windows DPI) stay crisp at 1.0
  assert.equal(computeAutoScaleFactor({ width: 2560, height: 1400 }), 1.0);
  assert.equal(computeAutoScaleFactor({ width: 1920, height: 1040 }), 1.0);
  assert.equal(computeAutoScaleFactor({ width: 1536, height: 824 }), 1.0);
  assert.equal(computeAutoScaleFactor({ width: 1280, height: 680 }), 1.0);
  // Genuinely smaller displays scale down gently
  assert.equal(computeAutoScaleFactor({ width: 1024, height: 600 }), 0.8);
  assert.equal(computeAutoScaleFactor({ width: 800, height: 500 }), 0.75);
});

test('uiScaleManager - normalizes auto and manual scale modes safely', () => {
  assert.equal(normalizeUiScaleMode('auto'), 'auto');
  assert.equal(normalizeUiScaleMode(null), 'auto');
  assert.equal(normalizeUiScaleMode('invalid'), 'auto');
  assert.equal(normalizeUiScaleMode(0.85), 0.85);
  assert.equal(normalizeUiScaleMode(0.2), 0.6);
  assert.equal(normalizeUiScaleMode(2.5), 1.5);

  assert.equal(resolveEffectiveScaleFactor('auto', { width: 1536, height: 824 }), 1.0);
  assert.equal(resolveEffectiveScaleFactor('auto', { width: 1024, height: 600 }), 0.8);
  assert.equal(resolveEffectiveScaleFactor(0.9, { width: 1536, height: 824 }), 0.9);
  assert.equal(resolveEffectiveScaleFactor(1.1, { width: 2560, height: 1400 }), 1.1);
});
