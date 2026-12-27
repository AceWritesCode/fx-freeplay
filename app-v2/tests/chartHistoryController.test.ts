import assert from 'node:assert/strict';
import test from 'node:test';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import {
  areChartHistoryUiStatesEqual,
  disableVelaBuiltInHistoryShortcuts,
  executeActiveChartHistoryAction,
  getRedoShortcutLabel,
  getUndoShortcutLabel,
  hasBlockingModalOpen,
  isEditableEventTarget,
  matchHistoryShortcut,
  readChartHistoryUiState,
} from '../src/features/charting-workspace/state/chartHistoryController.ts';
import { DrawingHistorySession, type VelaDrawingsLike } from '../src/features/charting-workspace/state/drawingHistoryBridge.ts';
import { attachIndicatorHistory, type IndicatorHistoryChartLike, type VelaIndicatorHandleLike } from '../src/features/charting-workspace/state/indicatorHistoryBridge.ts';
import {
  recordChartSettingsCommitCommand,
  recordChartStyleChangeCommand,
  recordSymbolChangeCommand,
  recordTimeframeChangeCommand,
} from '../src/features/charting-workspace/state/chartStateHistoryBridge.ts';
import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';

test('Matches required Windows/Linux and macOS undo/redo keyboard shortcuts cleanly', () => {
  assert.equal(matchHistoryShortcut({ key: 'z', ctrlKey: true }, { isMac: false }), 'undo');
  assert.equal(matchHistoryShortcut({ key: 'y', ctrlKey: true }, { isMac: false }), 'redo');
  assert.equal(matchHistoryShortcut({ key: 'Z', ctrlKey: true, shiftKey: true }, { isMac: false }), 'redo');
  assert.equal(matchHistoryShortcut({ key: 'z', metaKey: true }, { isMac: false }), null);

  assert.equal(matchHistoryShortcut({ key: 'z', metaKey: true }, { isMac: true }), 'undo');
  assert.equal(matchHistoryShortcut({ key: 'z', metaKey: true, shiftKey: true }, { isMac: true }), 'redo');
  assert.equal(matchHistoryShortcut({ key: 'z', ctrlKey: true }, { isMac: true }), 'undo');
  assert.equal(matchHistoryShortcut({ key: 'y', ctrlKey: true }, { isMac: true }), 'redo');

  // Modifier edge cases
  assert.equal(matchHistoryShortcut({ key: 'z', ctrlKey: true, altKey: true }, { isMac: false }), null);
  assert.equal(matchHistoryShortcut({ key: 'z', ctrlKey: true, isComposing: true }, { isMac: false }), null);
  assert.equal(matchHistoryShortcut({ key: 'k', ctrlKey: true }, { isMac: false }), null);

  assert.equal(getUndoShortcutLabel(false), 'Ctrl+Z');
  assert.equal(getRedoShortcutLabel(false), 'Ctrl+Y / Ctrl+Shift+Z');
  assert.equal(getUndoShortcutLabel(true), '⌘Z');
  assert.equal(getRedoShortcutLabel(true), '⌘⇧Z');
});

test('Input/editable and modal guards block workspace undo/redo shortcuts when unsafe', () => {
  assert.equal(isEditableEventTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isEditableEventTarget({ tagName: 'textarea' } as unknown as EventTarget), true);
  assert.equal(isEditableEventTarget({ tagName: 'SELECT' } as unknown as EventTarget), true);
  assert.equal(isEditableEventTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(
    isEditableEventTarget({
      tagName: 'SPAN',
      getAttribute: (n: string) => (n === 'role' ? 'textbox' : null),
    } as unknown as EventTarget),
    true
  );
  assert.equal(
    isEditableEventTarget({
      tagName: 'CANVAS',
      closest: () => null,
    } as unknown as EventTarget),
    false
  );

  assert.equal(hasBlockingModalOpen({ activeModal: 'settings' }), true);
  assert.equal(hasBlockingModalOpen({ activeModal: null, pendingDeleteSymbol: 'EURUSD' }), true);
  assert.equal(
    hasBlockingModalOpen({
      activeModal: null,
      pendingDeleteSymbol: null,
      doc: { querySelector: () => ({ nodeType: 1 }) } as unknown as Document,
    }),
    true
  );
  assert.equal(
    hasBlockingModalOpen({
      activeModal: null,
      pendingDeleteSymbol: null,
      doc: { querySelector: () => null } as unknown as Document,
    }),
    false
  );

  // Regression tests: pre-mounted closed/hidden Vela dialogs must NOT block shortcuts
  const makeDialogMock = (attrs: Record<string, string | boolean>, opts: { hiddenProp?: boolean; display?: string; closedAncestor?: boolean } = {}) => ({
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    hidden: Boolean(opts.hiddenProp),
    style: { display: opts.display ?? 'block', visibility: 'visible' },
    hasAttribute: (name: string) => name in attrs && attrs[name] !== false,
    getAttribute: (name: string) => (attrs[name] === undefined ? null : String(attrs[name])),
    closest: (sel: string) => (opts.closedAncestor && sel.includes('data-state="closed"') ? { nodeType: 1 } : null),
  });

  const closedVelaHidden = makeDialogMock({ hidden: true, 'data-state': 'closed', role: 'dialog', 'aria-modal': 'true' }, { hiddenProp: true, display: 'none' });
  const closedVelaDataState = makeDialogMock({ 'data-state': 'closed', role: 'dialog', 'aria-modal': 'true' });
  const closedVelaAriaHidden = makeDialogMock({ 'aria-hidden': 'true', role: 'dialog', 'aria-modal': 'true' });
  const closedByAncestor = makeDialogMock({ role: 'dialog', 'aria-modal': 'true' }, { closedAncestor: true });
  const openVelaDialog = makeDialogMock({ 'data-state': 'open', role: 'dialog', 'aria-modal': 'true' });

  assert.equal(
    hasBlockingModalOpen({
      activeModal: null,
      pendingDeleteSymbol: null,
      doc: { querySelectorAll: () => [closedVelaHidden, closedVelaDataState, closedVelaAriaHidden, closedByAncestor] } as unknown as Document,
    }),
    false
  );

  assert.equal(
    hasBlockingModalOpen({
      activeModal: null,
      pendingDeleteSymbol: null,
      doc: { querySelectorAll: () => [closedVelaHidden, openVelaDialog] } as unknown as Document,
    }),
    true
  );

  // Regression test: Vela built-in undo/redo keymap bindings and historyChords are disabled cleanly
  const unregisteredIds: string[] = [];
  const disabledFeatures: Array<[string, unknown]> = [];
  disableVelaBuiltInHistoryShortcuts({
    keymap: {
      unregister: (id: string) => {
        unregisteredIds.push(id);
      },
    },
    active: {
      chart: {
        renderer: {
          supports: (f: string) => f === 'historyChords',
          set: (f: string, val: unknown) => {
            disabledFeatures.push([f, val]);
          },
        },
      },
    },
    cells: () => [
      {
        chart: {
          renderer: {
            supports: (f: string) => f === 'historyChords',
            set: (f: string, val: unknown) => {
              disabledFeatures.push([f, val]);
            },
          },
        },
      },
    ],
  });
  assert.deepEqual(unregisteredIds, ['history.undo', 'history.redo']);
  assert.deepEqual(disabledFeatures, [
    ['historyChords', false],
    ['historyChords', false],
  ]);
});

test('UI state syncs per active chart, avoids redundant updates for other charts, and blocks overlapping async ops', async () => {
  const history = new ChartHistoryManager();
  let resolveSlowUndo: (() => void) | null = null;
  let undoCalls = 0;

  let uiNotificationsForChart0 = 0;
  let lastChart0Ui = readChartHistoryUiState(history, 'slot:0');
  const unsubscribe = history.subscribe(() => {
    const next = readChartHistoryUiState(history, 'slot:0');
    if (!areChartHistoryUiStatesEqual(lastChart0Ui, next)) {
      lastChart0Ui = next;
      uiNotificationsForChart0 += 1;
    }
  });

  // Unrelated chart slot:1 must not trigger UI state change for active slot:0
  history.record('slot:1', {
    id: 'other',
    chartId: 'slot:1',
    category: 'identity',
    label: 'Switch slot 1',
    timestamp: Date.now(),
    undo() {},
    redo() {},
  });
  assert.equal(uiNotificationsForChart0, 0);
  assert.equal(readChartHistoryUiState(history, 'slot:1').canUndo, true);
  assert.equal(readChartHistoryUiState(history, 'slot:0').canUndo, false);

  // Record async command on slot:0
  history.record('slot:0', {
    id: 'slow',
    chartId: 'slot:0',
    category: 'identity',
    label: 'Slow switch',
    timestamp: Date.now(),
    undo: () =>
      new Promise<void>((resolve) => {
        undoCalls += 1;
        resolveSlowUndo = resolve;
      }),
    redo() {},
  });
  assert.equal(uiNotificationsForChart0, 1);
  assert.equal(lastChart0Ui.canUndo, true);

  // Rapid repeated undo clicks / shortcuts must not start overlapping executions
  const p1 = executeActiveChartHistoryAction({ history, chartId: 'slot:0', action: 'undo' });
  const p2 = executeActiveChartHistoryAction({ history, chartId: 'slot:0', action: 'undo' });
  assert.equal(undoCalls, 1);
  assert.equal(readChartHistoryUiState(history, 'slot:0').isApplying, true);
  assert.equal(readChartHistoryUiState(history, 'slot:0').canUndo, false);

  resolveSlowUndo?.();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, true);
  assert.equal(r2, false);
  assert.equal(readChartHistoryUiState(history, 'slot:0').canUndo, false);
  assert.equal(readChartHistoryUiState(history, 'slot:0').canRedo, true);

  // Clear simulates chart removal / reset and updates UI state immediately
  history.clear('slot:0');
  assert.equal(readChartHistoryUiState(history, 'slot:0').canUndo, false);
  assert.equal(readChartHistoryUiState(history, 'slot:0').canRedo, false);

  unsubscribe();
});

test('Mixed sequence across drawings, indicators, symbols, timeframes, styles, and settings undoes/redoes with per-chart isolation', async () => {
  const history = new ChartHistoryManager();

  // Minimal mock Vela chart supporting drawings & indicators for cell:c1
  const listeners = new Map<string, Set<(p: any) => void>>();
  const emit = (ev: string, p: any) => {
    listeners.get(ev)?.forEach((fn) => fn(p));
  };
  let drawings: any[] = [];
  let indSeq = 0;
  let indicators: VelaIndicatorHandleLike[] = [];
  const createIndHandle = (source: string): VelaIndicatorHandleLike => {
    const id = `ind_${++indSeq}`;
    let visible = true;
    const h: VelaIndicatorHandleLike = {
      id,
      title: source.toUpperCase(),
      source,
      nativeType: source,
      paneId: 'main',
      get visible() {
        return visible;
      },
      inputValues: () => ({ period: 14 }),
      propValues: () => ({}),
      setInputs: () => {},
      setProps: () => {},
      setVisible: (v: boolean) => {
        visible = v;
      },
      remove: () => {
        indicators = indicators.filter((x) => x.id !== id);
        emit('indicator:removed', { id });
      },
    };
    return h;
  };

  const drawingsApi: VelaDrawingsLike = {
    all: () => drawings,
    add: (type, opts = {}) => {
      const id = `drw_${drawings.length + 1}`;
      const doc = { id, type, anchors: [], locked: false, visible: true, ...opts };
      drawings.push(doc);
      emit('drawing:created', { id });
      return doc;
    },
    remove: (id) => {
      drawings = drawings.filter((d) => d.id !== id);
      emit('drawing:removed', { id });
    },
    update: (id, patch) => {
      drawings = drawings.map((d) => (d.id === id ? { ...d, ...patch } : d));
      emit('drawing:edited', { id });
    },
    lock: () => {},
    show: () => {},
    clear: () => {
      drawings = [];
    },
  };

  const chart: IndicatorHistoryChartLike = {
    on: (ev, cb) => {
      let set = listeners.get(ev);
      if (!set) {
        set = new Set();
        listeners.set(ev, set);
      }
      set.add(cb);
      return () => set?.delete(cb);
    },
    indicators: () => indicators,
    addNativeIndicator: (source) => {
      const h = createIndHandle(source);
      indicators.push(h);
      emit('indicator:added', { id: h.id });
      return h.id;
    },
  };

  const drawingSession = new DrawingHistorySession({
    chartId: 'cell:c1',
    drawings: drawingsApi,
    history,
  });
  const offDrawingCreated = chart.on('drawing:created', (p) => drawingSession.handleCreated(p.id));
  const indAttach = attachIndicatorHistory(chart, 'cell:c1', history);

  let c1Symbol = 'EURUSD';
  let c1Tf = '15m';
  let c1Style = 'candles';
  let c1Bg = '#131722';

  // Isolated second chart cell:c2 state
  let c2Symbol = 'XAUUSD';

  // 1. Add drawing on cell:c1
  drawingsApi.add('trendline', { anchors: [] });
  // 2. Add indicator on cell:c1
  chart.addNativeIndicator?.('rsi');
  // 3. Switch symbol EURUSD -> GBPUSD on cell:c1
  recordSymbolChangeCommand({
    history,
    chartId: 'cell:c1',
    beforeSymbol: c1Symbol,
    afterSymbol: 'GBPUSD',
    applySymbol: (s) => {
      c1Symbol = s;
      return { status: 'switched_local' };
    },
  });
  c1Symbol = 'GBPUSD';
  // 4. Switch timeframe 15m -> 1h on cell:c1
  recordTimeframeChangeCommand({
    history,
    chartId: 'cell:c1',
    beforeTimeframe: c1Tf,
    afterTimeframe: '1h',
    applyTimeframe: (tf) => {
      c1Tf = tf;
      return { status: 'switched_local' };
    },
  });
  c1Tf = '1h';
  // 5. Switch style & settings on cell:c1
  recordChartStyleChangeCommand({
    history,
    chartId: 'cell:c1',
    beforeStyle: 'candles',
    afterStyle: 'line',
    applyStyle: (s) => {
      c1Style = s;
    },
  });
  c1Style = 'line';
  recordChartSettingsCommitCommand({
    history,
    chartId: 'cell:c1',
    before: {
      chartSettings: { ...DEFAULT_CHART_SETTINGS, background: '#131722' },
      chartStyle: 'line',
      symbolConfig: {},
      canvasConfig: { layout: { background: '#131722' } },
      canvasExtras: {},
    },
    after: {
      chartSettings: { ...DEFAULT_CHART_SETTINGS, background: '#000000' },
      chartStyle: 'line',
      symbolConfig: {},
      canvasConfig: { layout: { background: '#000000' } },
      canvasExtras: {},
    },
    applySnapshot: (snap) => {
      c1Bg = snap.chartSettings.background;
    },
  });
  c1Bg = '#000000';

  // Unrelated action on cell:c2
  recordSymbolChangeCommand({
    history,
    chartId: 'cell:c2',
    beforeSymbol: c2Symbol,
    afterSymbol: 'USDJPY',
    applySymbol: (s) => {
      c2Symbol = s;
      return { status: 'switched_local' };
    },
  });
  c2Symbol = 'USDJPY';

  assert.equal(readChartHistoryUiState(history, 'cell:c1').undoCount, 6);
  assert.equal(readChartHistoryUiState(history, 'cell:c2').undoCount, 1);

  // Undo all 6 steps on cell:c1 sequentially via controller
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(c1Bg, '#131722');
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(c1Style, 'candles');
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(c1Tf, '15m');
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(c1Symbol, 'EURUSD');
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(indicators.length, 0);
  assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'undo' }), true);
  assert.equal(drawings.length, 0);

  // cell:c2 remained isolated
  assert.equal(c2Symbol, 'USDJPY');
  assert.equal(readChartHistoryUiState(history, 'cell:c1').canUndo, false);
  assert.equal(readChartHistoryUiState(history, 'cell:c1').redoCount, 6);

  // Redo all 6 steps back
  for (let i = 0; i < 6; i++) {
    assert.equal(await executeActiveChartHistoryAction({ history, chartId: 'cell:c1', action: 'redo' }), true);
  }
  assert.equal(drawings.length, 1);
  assert.equal(indicators.length, 1);
  assert.equal(c1Symbol, 'GBPUSD');
  assert.equal(c1Tf, '1h');
  assert.equal(c1Style, 'line');
  assert.equal(c1Bg, '#000000');
  assert.equal(c2Symbol, 'USDJPY');

  offDrawingCreated();
  indAttach.unsubscribe();
});
