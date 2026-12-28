import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VELA_TIMEFRAME_BANDS,
  classifySettingsTab,
  fontSizeValueToLabel,
  lineDashArrayForStyle,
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

test('velaSettingsDialogStyler - control helpers map font sizes, dash styles, and Vela timeframe bands', () => {
  assert.equal(fontSizeValueToLabel('tiny'), '10');
  assert.equal(fontSizeValueToLabel('small'), '12');
  assert.equal(fontSizeValueToLabel('normal'), '14');
  assert.equal(fontSizeValueToLabel('large'), '18');
  assert.equal(fontSizeValueToLabel('huge'), '28');
  assert.equal(fontSizeValueToLabel(undefined), '14');

  assert.equal(lineDashArrayForStyle('solid'), '');
  assert.equal(lineDashArrayForStyle('dashed'), '5 3');
  assert.equal(lineDashArrayForStyle('dotted'), '1.5 3.5');

  assert.deepEqual(
    VELA_TIMEFRAME_BANDS.map((b) => b.key),
    ['s', '1', '5', '15', '60', '240', 'D', 'W', 'M']
  );
});
