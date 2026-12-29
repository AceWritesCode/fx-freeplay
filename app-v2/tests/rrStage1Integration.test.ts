import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deserializeDrawing, createDrawing } from '@luxalgo/vela';
import {
  DrawingHistorySession,
  type VelaDrawingsLike,
} from '../src/features/charting-workspace/state/drawingHistoryBridge.ts';
import { ChartHistoryManager } from '../src/features/charting-workspace/state/chartHistoryManager.ts';
import { IndexedDBDrawingsRepository } from '../src/persistence/drawingsRepository.ts';
import {
  installVelaPositionEnhancements,
  registerVelaPositionLayerContext,
  setPositionEnhancements,
  getPositionEnhancements,
} from '../src/features/charting-workspace/tools/rr/velaPositionEnhancer.ts';
import type { SimCandle } from '../src/features/charting-workspace/tools/rr/rrSimulation.ts';

function createMockCanvas2D() {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => calls.push({ op: 'save', args: [] }),
    restore: () => calls.push({ op: 'restore', args: [] }),
    beginPath: () => calls.push({ op: 'beginPath', args: [] }),
    moveTo: (x: number, y: number) => calls.push({ op: 'moveTo', args: [x, y] }),
    lineTo: (x: number, y: number) => calls.push({ op: 'lineTo', args: [x, y] }),
    stroke: () => calls.push({ op: 'stroke', args: [] }),
    fill: () => calls.push({ op: 'fill', args: [] }),
    fillRect: (x: number, y: number, w: number, h: number) =>
      calls.push({ op: 'fillRect', args: [x, y, w, h] }),
    roundRect: (x: number, y: number, w: number, h: number, r: number) =>
      calls.push({ op: 'roundRect', args: [x, y, w, h, r] }),
    arc: (x: number, y: number, r: number, s: number, e: number) =>
      calls.push({ op: 'arc', args: [x, y, r, s, e] }),
    setLineDash: (d: number[]) => calls.push({ op: 'setLineDash', args: [d] }),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillText: (text: string, x: number, y: number) =>
      calls.push({ op: 'fillText', args: [text, x, y] }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('Stage 1 Integration — Persistence, Undo/Redo & Visual Rendering', () => {
  it('persists and restores enhanced PositionTool drawings via DrawingsRepository', async () => {
    installVelaPositionEnhancements();

    // Provide minimal localStorage mock for Node test environment
    const storage = new Map<string, string>();
    (globalThis as unknown as { window?: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, v),
        removeItem: (k: string) => void storage.delete(k),
        clear: () => storage.clear(),
        key: () => null,
        length: 0,
      } as unknown as Storage,
    };

    const repo = new IndexedDBDrawingsRepository();
    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.0975 },
        { time: 2000, price: 1.105 },
      ],
    });
    assert.ok(pos);
    setPositionEnhancements(pos, {
      riskMode: 'fixed',
      fixedRiskAmount: 300,
      accountCurrency: 'USD',
      lotSizeMode: 'standard',
      showYAxisTags: true,
    });

    await repo.saveDrawingsImmediate('EURUSD', 0, {
      version: 1,
      drawings: [pos.serialize()],
    });

    const loaded = (await repo.getDrawings('EURUSD', 0)) as { drawings: unknown[] };
    assert.ok(loaded && Array.isArray(loaded.drawings) && loaded.drawings.length === 1);

    const restored = deserializeDrawing(loaded.drawings[0] as Parameters<typeof deserializeDrawing>[0]);
    assert.ok(restored);
    const enh = getPositionEnhancements(restored);
    assert.equal(enh.riskMode, 'fixed');
    assert.equal(enh.fixedRiskAmount, 300);
    assert.equal(enh.showYAxisTags, true);
  });

  it('supports undo/redo of fxPosition property edits through DrawingHistorySession', async () => {
    installVelaPositionEnhancements();

    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.0975 },
        { time: 2000, price: 1.105 },
      ],
    });
    assert.ok(pos);

    const store = new Map<string, ReturnType<typeof pos.serialize>>();
    store.set(pos.id, pos.serialize());

    const drawingsMock: VelaDrawingsLike = {
      all: () => [...store.values()],
      add: (type, init) => {
        const created = createDrawing(type, {
          paneId: init.paneId,
          anchors: init.anchors as Array<{ time: number; price: number }>,
          style: init.style as Record<string, unknown>,
          props: init.props as Record<string, unknown>,
        });
        assert.ok(created);
        store.set(created.id, created.serialize());
        return { id: created.id };
      },
      update: (id, patch) => {
        const existing = store.get(id);
        if (!existing) return;
        const instance = deserializeDrawing(existing);
        if (!instance) return;
        if (patch.props) instance.applyProps(patch.props);
        if (patch.anchors) instance.anchors = patch.anchors as Array<{ time: number; price: number }>;
        store.set(id, instance.serialize());
      },
      remove: (id) => {
        store.delete(id);
      },
    };

    const history = new ChartHistoryManager();
    const session = new DrawingHistorySession({
      chartId: 'slot:0',
      drawings: drawingsMock,
      history,
    });
    session.handleCreated(pos.id);

    // Edit fxPosition -> record edit
    drawingsMock.update(pos.id, {
      props: {
        ...store.get(pos.id)!.props,
        fxPosition: { riskMode: 'fixed', fixedRiskAmount: 750 },
      },
    });
    session.handleEdited(pos.id);

    let current = deserializeDrawing(store.get(pos.id)!);
    assert.equal(getPositionEnhancements(current).fixedRiskAmount, 750);

    // Undo -> reverts to default (percent, 100)
    assert.equal(await history.undo('slot:0'), true);
    current = deserializeDrawing(store.get(pos.id)!);
    assert.equal(getPositionEnhancements(current).riskMode, 'percent');
    assert.equal(getPositionEnhancements(current).fixedRiskAmount, 100);

    // Redo -> restores fixed 750
    assert.equal(await history.redo('slot:0'), true);
    current = deserializeDrawing(store.get(pos.id)!);
    assert.equal(getPositionEnhancements(current).riskMode, 'fixed');
    assert.equal(getPositionEnhancements(current).fixedRiskAmount, 750);
  });

  it('renders enhanced simulation, pip/lot labels, and Y-axis tags via patched paintPosition', () => {
    const fakePainterProto = {
      paintPosition() {
        throw new Error('original paintPosition should be replaced');
      },
    };
    const fakePainter = Object.create(fakePainterProto);
    const fakeChart = {
      renderer: {
        userDrawings: {
          painter: fakePainter,
        },
      },
    };

    registerVelaPositionLayerContext(fakeChart, {
      symbol: 'EURUSD',
      mintick: 0.00001,
      pricescale: 100000,
      accountCurrency: 'USD',
    });

    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 4000, price: 1.0975 },
        { time: 4000, price: 1.105 },
      ],
    });
    assert.ok(pos);
    setPositionEnhancements(pos, { alwaysShowStats: true });

    const candles: SimCandle[] = [
      { time: 1000, open: 1.101, high: 1.1015, low: 1.0998, close: 1.1005 }, // activates
      { time: 2000, open: 1.1005, high: 1.1025, low: 1.1002, close: 1.102 }, // active
    ];

    const proj = {
      width: 600,
      xOf: (t: number) => 100 + (t - 1000) / 10,
      yOf: (p: number) => 200 - (p - 1.1) * 10000,
      barsInRange: () => candles,
    };

    const { ctx, calls } = createMockCanvas2D();
    fakePainter.paintPosition(
      ctx,
      pos,
      proj,
      { textColor: '#ffffff', fontFamily: 'Inter, sans-serif' }
    );

    const texts = calls
      .filter((c) => c.op === 'fillText')
      .map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t.includes('LONG · R:R 2.00 · 0.40 lots · +$80')));
    assert.ok(texts.some((t) => t.includes('0.40 lots')));
    assert.ok(texts.some((t) => t.includes('50.0 pips')));
    assert.ok(texts.some((t) => t.includes('25.0 pips')));
    assert.ok(calls.some((c) => c.op === 'arc'), 'Must draw entry/exit circle markers');
    assert.ok(calls.some((c) => c.op === 'roundRect'), 'Must draw badge pills');
  });
});
