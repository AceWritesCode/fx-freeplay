import test from 'node:test';
import assert from 'node:assert';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import {
  attachIndicatorHistory,
  removeAllIndicatorsWithHistory,
  type IndicatorHistoryChartLike,
  type IndicatorValue,
  type VelaIndicatorHandleLike,
  type VelaPaneInfoLike,
} from '../src/features/charting-workspace/state/indicatorHistoryBridge.ts';

function createMockIndicatorChart() {
  let seq = 0;
  const items = new Map<
    string,
    {
      id: string;
      title: string;
      nativeType?: string;
      source?: string;
      inputs: Record<string, IndicatorValue>;
      props: Record<string, IndicatorValue>;
      visible: boolean;
      paneId: string;
    }
  >();
  let paneOrder = ['price', 'pane-1', 'pane-2'];
  const listeners = new Map<string, Array<(payload: any) => void>>();

  const emit = (evt: string, payload: any) => {
    for (const fn of listeners.get(evt) ?? []) fn(payload);
  };

  const makeHandle = (id: string): VelaIndicatorHandleLike => ({
    get id() {
      return id;
    },
    get title() {
      return items.get(id)?.title ?? '';
    },
    get nativeType() {
      return items.get(id)?.nativeType;
    },
    get source() {
      return items.get(id)?.source;
    },
    get visible() {
      return items.get(id)?.visible ?? true;
    },
    inputValues: () => ({ ...(items.get(id)?.inputs ?? {}) }),
    propValues: () => ({ ...(items.get(id)?.props ?? {}) }),
    setInputs: (vals) => {
      const rec = items.get(id);
      if (!rec) return;
      rec.inputs = { ...rec.inputs, ...vals };
      emit('indicator:inputs', { id });
    },
    setProps: (vals) => {
      const rec = items.get(id);
      if (!rec) return;
      rec.props = { ...rec.props, ...vals };
      emit('indicator:inputs', { id });
    },
    setVisible: (v) => {
      const rec = items.get(id);
      if (!rec) return;
      rec.visible = v;
      emit('indicator:visibility', { id, visible: v });
    },
    moveTo: (target) => {
      const rec = items.get(id);
      if (!rec) return;
      const paneId = target === 'price' ? 'price' : 'pane' in target ? target.pane : 'pane-1';
      rec.paneId = paneId;
      emit('indicator:moved', { id, paneId });
    },
    remove: () => {
      if (!items.delete(id)) return;
      emit('indicator:removed', { id });
    },
  });

  const chart: IndicatorHistoryChartLike = {
    indicators: () => Array.from(items.keys()).map((id) => makeHandle(id)),
    addNativeIndicator: (type, opts) => {
      seq += 1;
      const id = `ind-${seq}`;
      items.set(id, {
        id,
        title: type.toUpperCase(),
        nativeType: type,
        inputs: { length: 14, color: '#2962ff', ...(opts?.inputs ?? {}) },
        props: {},
        visible: true,
        paneId: type === 'rsi' ? 'pane-1' : 'price',
      });
      emit('indicator:added', { id });
      return makeHandle(id);
    },
    addIndicator: (source, opts) => {
      seq += 1;
      const id = `ind-${seq}`;
      items.set(id, {
        id,
        title: 'Custom Script',
        source,
        inputs: { ...(opts?.inputs ?? {}) },
        props: { ...(opts?.props ?? {}) },
        visible: opts?.visible ?? true,
        paneId: opts?.pane ?? 'price',
      });
      emit('indicator:added', { id });
      return makeHandle(id);
    },
    panes: {
      list: (): VelaPaneInfoLike[] =>
        paneOrder.map((pid) => ({
          id: pid,
          indicators: Array.from(items.values())
            .filter((x) => x.paneId === pid)
            .map((x) => x.id),
        })),
      move: (paneId, dir) => {
        const idx = paneOrder.indexOf(paneId);
        if (idx <= 0) return;
        const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
        if (swapIdx <= 0 || swapIdx >= paneOrder.length) return;
        [paneOrder[idx], paneOrder[swapIdx]] = [paneOrder[swapIdx], paneOrder[idx]];
        emit('pane:moved', { paneId, dir });
      },
    },
    on: (evt, fn) => {
      const arr = listeners.get(evt) ?? [];
      arr.push(fn);
      listeners.set(evt, arr);
      return () => {
        const cur = listeners.get(evt) ?? [];
        const i = cur.indexOf(fn);
        if (i >= 0) cur.splice(i, 1);
      };
    },
  };

  return {
    chart,
    getPaneOrder: () => [...paneOrder],
  };
}

test('IndicatorHistory - add, inputs/style edit, visibility, ID remapping across remove+undo', async () => {
  const history = new ChartHistoryManager();
  const { chart } = createMockIndicatorChart();
  attachIndicatorHistory(chart, 'slot:1', history);

  const sma = chart.addNativeIndicator!('sma', { inputs: { length: 20, color: '#ff0000' } })!;
  assert.strictEqual(history.getUndoCount('slot:1'), 1);

  sma.setInputs!({ length: 50, color: '#00ff00' });
  sma.setVisible!(false);
  sma.remove!();
  assert.strictEqual(chart.indicators!().length, 0);
  assert.strictEqual(history.getUndoCount('slot:1'), 4);

  // Undo remove -> restored with a brand-new ID, preserving length=50, color=#00ff00, visible=false
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(chart.indicators!().length, 1);
  const restored = chart.indicators!()[0];
  assert.notStrictEqual(restored.id, sma.id);
  assert.strictEqual(restored.inputValues!().length, 50);
  assert.strictEqual(restored.inputValues!().color, '#00ff00');
  assert.strictEqual(restored.visible, false);

  // Undo visibility & inputs on the remapped ID -> no duplicate history created
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(chart.indicators!()[0].visible, true);

  assert.strictEqual(await history.undo('slot:1'), true);
  assert.strictEqual(chart.indicators!()[0].inputValues!().length, 20);
  assert.strictEqual(chart.indicators!()[0].inputValues!().color, '#ff0000');

  // Redo inputs
  assert.strictEqual(await history.redo('slot:1'), true);
  assert.strictEqual(chart.indicators!()[0].inputValues!().length, 50);
});

test('IndicatorHistory - pane move, pane reorder, and independent multi-chart isolation', async () => {
  const history = new ChartHistoryManager();
  const c1 = createMockIndicatorChart();
  const c2 = createMockIndicatorChart();
  attachIndicatorHistory(c1.chart, 'slot:1', history);
  attachIndicatorHistory(c2.chart, 'cell:cell-2', history);

  const rsi = c1.chart.addNativeIndicator!('rsi')!;
  c2.chart.addNativeIndicator!('ema')!;

  rsi.moveTo!('price');
  c1.chart.panes!.move!('pane-2', 'up');
  assert.deepStrictEqual(c1.getPaneOrder(), ['price', 'pane-2', 'pane-1']);

  // Undo pane reorder on slot:1 does not affect cell:cell-2
  assert.strictEqual(await history.undo('slot:1'), true);
  assert.deepStrictEqual(c1.getPaneOrder(), ['price', 'pane-1', 'pane-2']);
  assert.strictEqual(c2.chart.indicators!().length, 1);

  // Undo indicator moveTo('price') -> back to 'pane-1'
  assert.strictEqual(await history.undo('slot:1'), true);
  const pane1 = c1.chart.panes!.list!().find((p) => p.id === 'pane-1');
  assert.ok(pane1?.indicators?.includes(rsi.id));
});

test('IndicatorHistory - batch remove all indicators creates one composite undo/redo entry', async () => {
  const history = new ChartHistoryManager();
  const { chart } = createMockIndicatorChart();
  attachIndicatorHistory(chart, 'cell:main', history);

  chart.addNativeIndicator!('sma');
  chart.addIndicator!('//@version=5\nindicator("My")');
  assert.strictEqual(chart.indicators!().length, 2);
  assert.strictEqual(history.getUndoCount('cell:main'), 2);

  removeAllIndicatorsWithHistory(chart);
  assert.strictEqual(chart.indicators!().length, 0);
  assert.strictEqual(history.getUndoCount('cell:main'), 3);

  assert.strictEqual(await history.undo('cell:main'), true);
  assert.strictEqual(chart.indicators!().length, 2);

  assert.strictEqual(await history.redo('cell:main'), true);
  assert.strictEqual(chart.indicators!().length, 0);
});
