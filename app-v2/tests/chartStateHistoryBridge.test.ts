import assert from 'node:assert/strict';
import test from 'node:test';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import {
  recordChartSettingsCommitCommand,
  recordChartStyleChangeCommand,
  recordSymbolChangeCommand,
  recordTimeframeChangeCommand,
  recordTimezoneChangeCommand,
  type ChartSettingsHistorySnapshot,
} from '../src/features/charting-workspace/state/chartStateHistoryBridge.ts';
import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';

function makeSettingsSnapshot(
  overrides: Partial<ChartSettingsHistorySnapshot> = {}
): ChartSettingsHistorySnapshot {
  return {
    chartSettings: { ...DEFAULT_CHART_SETTINGS, ...(overrides.chartSettings ?? {}) },
    chartStyle: overrides.chartStyle ?? 'candles',
    symbolConfig: overrides.symbolConfig ?? { candles: { upColor: '#089981', downColor: '#F23645' } },
    canvasConfig: overrides.canvasConfig ?? { layout: { background: '#131722' } },
    canvasExtras: overrides.canvasExtras ?? { backgroundType: 'Solid', timeFormat: '24h' },
  };
}

test('Symbol and timeframe switches undo/redo cleanly and reject no-ops or empty-initial symbols', async () => {
  const history = new ChartHistoryManager();
  let currentSymbol = 'EURUSD';
  let currentTimeframe = '15m';

  const ignoredInitial = recordSymbolChangeCommand({
    history,
    chartId: 'slot:0',
    beforeSymbol: null,
    afterSymbol: 'EURUSD',
    applySymbol: (s) => {
      currentSymbol = s;
    },
  });
  assert.equal(ignoredInitial, false);
  assert.equal(history.getUndoCount('slot:0'), 0);

  const recordedSym = recordSymbolChangeCommand({
    history,
    chartId: 'slot:0',
    beforeSymbol: 'EURUSD',
    afterSymbol: 'GBPUSD',
    applySymbol: async (sym) => {
      currentSymbol = sym;
      return { status: 'switched_local' };
    },
  });
  assert.equal(recordedSym, true);
  currentSymbol = 'GBPUSD';

  const recordedTf = recordTimeframeChangeCommand({
    history,
    chartId: 'slot:0',
    beforeTimeframe: '15m',
    afterTimeframe: '1h',
    applyTimeframe: async (tf) => {
      currentTimeframe = tf;
      return { status: 'switched_import' };
    },
  });
  assert.equal(recordedTf, true);
  currentTimeframe = '1h';

  assert.equal(history.getUndoCount('slot:0'), 2);

  assert.equal(await history.undo('slot:0'), true);
  assert.equal(currentTimeframe, '15m');
  assert.equal(currentSymbol, 'GBPUSD');

  assert.equal(await history.undo('slot:0'), true);
  assert.equal(currentSymbol, 'EURUSD');

  assert.equal(await history.redo('slot:0'), true);
  assert.equal(currentSymbol, 'GBPUSD');

  assert.equal(await history.redo('slot:0'), true);
  assert.equal(currentTimeframe, '1h');
});

test('Failed or cancelled identity restore during undo preserves history stacks intact', async () => {
  const history = new ChartHistoryManager();
  let shouldFail = true;
  let currentSymbol = 'USDJPY';

  recordSymbolChangeCommand({
    history,
    chartId: 'cell:c1',
    beforeSymbol: 'EURUSD',
    afterSymbol: 'USDJPY',
    applySymbol: async (sym) => {
      if (shouldFail) {
        return { status: 'error' };
      }
      currentSymbol = sym;
      return { status: 'switched_local' };
    },
  });

  const failedUndo = await history.undo('cell:c1');
  assert.equal(failedUndo, false);
  assert.equal(currentSymbol, 'USDJPY');
  assert.equal(history.getUndoCount('cell:c1'), 1);
  assert.equal(history.getRedoCount('cell:c1'), 0);
  assert.equal(history.isApplyingHistory('cell:c1'), false);

  shouldFail = false;
  assert.equal(await history.undo('cell:c1'), true);
  assert.equal(currentSymbol, 'EURUSD');
  assert.equal(history.getUndoCount('cell:c1'), 0);
  assert.equal(history.getRedoCount('cell:c1'), 1);
});

test('Chart type, timezone, and multi-chart isolation work independently for slot and native cell IDs', async () => {
  const history = new ChartHistoryManager();
  let slotStyle = 'line';
  let cellStyle = 'candles';
  let tzZone = 'America/New_York';
  let tzEnabled = true;

  assert.equal(
    recordChartStyleChangeCommand({
      history,
      chartId: 'slot:1',
      beforeStyle: 'candles',
      afterStyle: 'line',
      applyStyle: (style) => {
        slotStyle = style;
      },
    }),
    true
  );

  assert.equal(
    recordTimezoneChangeCommand({
      history,
      chartId: 'cell:c2',
      before: { timezoneAdjustmentEnabled: false, userTimezoneLabel: 'exchange' },
      after: { timezoneAdjustmentEnabled: true, userTimezoneLabel: 'America/New_York' },
      applyTimezone: (snap) => {
        tzZone = snap.userTimezoneLabel;
        tzEnabled = snap.timezoneAdjustmentEnabled;
      },
    }),
    true
  );

  assert.equal(history.getUndoCount('slot:1'), 1);
  assert.equal(history.getUndoCount('cell:c2'), 1);

  assert.equal(await history.undo('cell:c2'), true);
  assert.equal(tzZone, 'exchange');
  assert.equal(tzEnabled, false);
  assert.equal(slotStyle, 'line');
  assert.equal(cellStyle, 'candles');

  assert.equal(await history.undo('slot:1'), true);
  assert.equal(slotStyle, 'candles');
  assert.equal(await history.redo('slot:1'), true);
  assert.equal(slotStyle, 'line');
  assert.equal(await history.redo('cell:c2'), true);
  assert.equal(tzZone, 'America/New_York');
  assert.equal(tzEnabled, true);
});

test('ChartSettingsModal commit records one atomic command only when settings change and isolates snapshots', async () => {
  const history = new ChartHistoryManager();
  const base = makeSettingsSnapshot();

  // Identical snapshots (no-op / Cancel rollback) must not record
  assert.equal(
    recordChartSettingsCommitCommand({
      history,
      chartId: 'slot:0',
      before: base,
      after: makeSettingsSnapshot(),
      applySnapshot: () => {},
    }),
    false
  );
  assert.equal(history.getUndoCount('slot:0'), 0);

  const mutableAfter = makeSettingsSnapshot({
    chartStyle: 'heikin_ashi',
    chartSettings: { ...DEFAULT_CHART_SETTINGS, chartType: 'heikin_ashi', bullColor: '#22c55e', showVolume: true },
    symbolConfig: { candles: { upColor: '#22c55e', downColor: '#ef4444' } },
    canvasConfig: { layout: { background: '#000000' } },
    canvasExtras: { backgroundType: 'Gradient', backgroundGradientStop: '#111827', timeFormat: '12h' },
  });

  let applied: ChartSettingsHistorySnapshot = mutableAfter;

  assert.equal(
    recordChartSettingsCommitCommand({
      history,
      chartId: 'slot:0',
      before: base,
      after: mutableAfter,
      applySnapshot: (snap) => {
        applied = snap;
      },
    }),
    true
  );

  // Mutating caller object afterwards must not corrupt recorded snapshot
  mutableAfter.chartSettings.bullColor = '#999999';

  assert.equal(history.getUndoCount('slot:0'), 1);
  assert.equal(await history.undo('slot:0'), true);
  assert.equal(applied.chartStyle, 'candles');
  assert.equal(applied.chartSettings.bullColor, '#089981');
  assert.equal(applied.canvasExtras.backgroundType, 'Solid');

  assert.equal(await history.redo('slot:0'), true);
  assert.equal(applied.chartStyle, 'heikin_ashi');
  assert.equal(applied.chartSettings.bullColor, '#22c55e');
  assert.equal(applied.canvasExtras.timeFormat, '12h');
});

test('Does not duplicate-record identity or settings commands triggered while history is applying', async () => {
  const history = new ChartHistoryManager();
  let duplicateRecorded: boolean | null = null;

  recordSymbolChangeCommand({
    history,
    chartId: 'slot:0',
    beforeSymbol: 'EURUSD',
    afterSymbol: 'GBPUSD',
    applySymbol: () => {
      duplicateRecorded = recordSymbolChangeCommand({
        history,
        chartId: 'slot:0',
        beforeSymbol: 'GBPUSD',
        afterSymbol: 'EURUSD',
        applySymbol: () => {},
      });
    },
  });

  assert.equal(await history.undo('slot:0'), true);
  assert.equal(duplicateRecorded, false);
  assert.equal(history.getUndoCount('slot:0'), 0);
  assert.equal(history.getRedoCount('slot:0'), 1);
});
