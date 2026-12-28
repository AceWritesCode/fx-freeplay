import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifySettingsTab,
  resolveInitialSettingsTab,
} from '../src/features/charting-workspace/tools/velaSettingsDialogStyler.ts';

test('velaSettingsDialogStyler - classifySettingsTab respects explicit tags and fold titles', () => {
  assert.equal(classifySettingsTab({ datasetTab: 'text' }), 'text');
  assert.equal(classifySettingsTab({ datasetTab: 'coordinates' }), 'coordinates');
  assert.equal(classifySettingsTab({ datasetTab: 'visibility' }), 'visibility');
  assert.equal(classifySettingsTab({ datasetTab: 'style' }), 'style');

  assert.equal(classifySettingsTab({ foldTitle: 'Label' }), 'text');
  assert.equal(classifySettingsTab({ foldTitle: 'Text' }), 'text');
  assert.equal(classifySettingsTab({ foldTitle: 'Points' }), 'coordinates');
  assert.equal(classifySettingsTab({ foldTitle: 'Visibility' }), 'visibility');
  assert.equal(classifySettingsTab({ foldTitle: 'Timeframes' }), 'visibility');
  assert.equal(classifySettingsTab({ foldTitle: 'Position' }), 'style');
  assert.equal(classifySettingsTab({}), 'style');
});

test('velaSettingsDialogStyler - resolveInitialSettingsTab picks preferred, textIsContent, or first available', () => {
  assert.equal(
    resolveInitialSettingsTab(['style', 'text', 'coordinates', 'visibility'], 'coordinates'),
    'coordinates'
  );
  assert.equal(
    resolveInitialSettingsTab(['style', 'visibility'], 'text'),
    'style'
  );
  assert.equal(
    resolveInitialSettingsTab(['style', 'text', 'visibility'], null, true),
    'text'
  );
  assert.equal(
    resolveInitialSettingsTab(['style', 'text', 'visibility'], null, false),
    'style'
  );
  assert.equal(resolveInitialSettingsTab([]), 'style');
});
