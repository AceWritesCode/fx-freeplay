import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VELA_TIMEFRAME_BANDS,
  classifySettingsTab,
  computePriceStep,
  fontSizeValueToLabel,
  formatCoordinateLabel,
  lineDashArrayForStyle,
  resolveInitialSettingsTab,
  resolveVisibilityPresetMode,
  roundPriceToDecimals,
  velaBandsToVisibilityState,
  visibilityStateToVelaBands,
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

test('velaSettingsDialogStyler - visibility slider state maps cleanly to and from Vela showOn bands', () => {
  const all = velaBandsToVisibilityState(undefined);
  assert.equal('ranges' in all, false);
  assert.equal(all.seconds.show, true);
  assert.equal(all.minutes.show, true);
  assert.equal(all.hours.show, true);
  assert.equal(all.days.show, true);
  assert.equal(all.weeks.show, true);
  assert.equal(all.months.show, true);
  assert.equal(visibilityStateToVelaBands(all), undefined);

  const custom = {
    ...all,
    seconds: { show: false, min: 1, max: 59 },
    minutes: { show: true, min: 5, max: 59 },
    weeks: { show: false, min: 1, max: 52 },
    months: { show: false, min: 1, max: 12 },
  };
  assert.deepEqual(visibilityStateToVelaBands(custom), ['5', '15', '60', '240', 'D']);

  const roundTrip = velaBandsToVisibilityState(['5', '15', '60', '240', 'D']);
  assert.equal(roundTrip.seconds.show, false);
  assert.equal(roundTrip.minutes.show, true);
  assert.equal(roundTrip.minutes.min, 5);
  assert.equal(roundTrip.days.show, true);
  assert.equal(roundTrip.weeks.show, false);
  assert.equal(roundTrip.months.show, false);
});

test('velaSettingsDialogStyler - Custom preset activates from All, Intraday, and 1H+', () => {
  assert.equal(resolveVisibilityPresetMode(undefined, false), 'all');
  assert.equal(resolveVisibilityPresetMode(undefined, true), 'custom');
  assert.equal(resolveVisibilityPresetMode(['s', '1', '5', '15'], false), 'intraday');
  assert.equal(resolveVisibilityPresetMode(['s', '1', '5', '15'], true), 'custom');
  assert.equal(resolveVisibilityPresetMode(['60', '240', 'D', 'W', 'M'], false), 'higher');
  assert.equal(resolveVisibilityPresetMode(['60', '240', 'D', 'W', 'M'], true), 'custom');
  assert.equal(resolveVisibilityPresetMode(['15', '60'], false), 'custom');
});

test('velaSettingsDialogStyler - coordinate labels and price step helpers handle precision cleanly', () => {
  assert.equal(formatCoordinateLabel(0, true, true), '#1 (price, bar)');
  assert.equal(formatCoordinateLabel(1, true, true), '#2 (price, bar)');
  assert.equal(formatCoordinateLabel(0, true, false), '#1 (price)');
  assert.equal(formatCoordinateLabel(0, false, true), '#1 (bar)');

  assert.equal(computePriceStep(2), 0.01);
  assert.equal(computePriceStep(5), 0.00001);
  assert.equal(computePriceStep(0), 1);

  assert.equal(roundPriceToDecimals(4078.98 + 0.01, 2), 4078.99);
  assert.equal(roundPriceToDecimals(1.08543 + 0.00001, 5), 1.08544);
});
