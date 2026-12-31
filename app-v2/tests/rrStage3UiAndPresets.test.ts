import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDrawing, deserializeDrawing } from '@luxalgo/vela';
import {
  applyShiftRrLock,
  getPositionEnhancements,
  installVelaPositionEnhancements,
  registerVelaPositionLayerContext,
  setPositionEnhancements,
} from '../src/features/charting-workspace/tools/rr/velaPositionEnhancer.ts';
import {
  DEFAULT_ACCOUNT_PROFILES,
  DEFAULT_POSITION_TEMPLATES,
  deleteAccountProfile,
  deletePositionTemplate,
  loadAccountProfiles,
  loadPositionTemplates,
  saveAccountProfile,
  savePositionTemplate,
} from '../src/features/charting-workspace/tools/rr/rrPresets.ts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

describe('Stage 3 — Shift-Drag R:R Lock (Long & Short)', () => {
  it('preserves R:R when dragging Stop or Target on a Long position with tick snapping', () => {
    // Entry 1.1000, SL 1.0980 (20 pips), TP 1.1040 (40 pips) -> RR = 2.0
    const stopDragged = applyShiftRrLock({
      handleIndex: 1,
      entryPrice: 1.1,
      stopPrice: 1.097, // moved SL to 30 pips
      targetPrice: 1.104,
      lockedRR: 2,
      mintick: 0.00001,
    });
    assert.ok(Math.abs(stopDragged.stopPrice - 1.097) < 1e-6);
    assert.ok(Math.abs(stopDragged.targetPrice - 1.106) < 1e-6); // 30 * 2 = 60 pips

    const targetDragged = applyShiftRrLock({
      handleIndex: 2,
      entryPrice: 1.1,
      stopPrice: 1.098,
      targetPrice: 1.108, // moved TP to 80 pips
      lockedRR: 2,
      mintick: 0.00001,
    });
    assert.ok(Math.abs(targetDragged.targetPrice - 1.108) < 1e-6);
    assert.ok(Math.abs(targetDragged.stopPrice - 1.096) < 1e-6); // 80 / 2 = 40 pips
  });

  it('preserves R:R when dragging Stop or Target on a Short position', () => {
    // Entry 1.1000, SL 1.1020 (20 pips), TP 1.0940 (60 pips) -> RR = 3.0
    const stopDragged = applyShiftRrLock({
      handleIndex: 1,
      entryPrice: 1.1,
      stopPrice: 1.101, // 10 pips
      targetPrice: 1.094,
      lockedRR: 3,
      mintick: 0.00001,
    });
    assert.ok(Math.abs(stopDragged.stopPrice - 1.101) < 1e-6);
    assert.ok(Math.abs(stopDragged.targetPrice - 1.097) < 1e-6); // 10 * 3 = 30 pips
  });
});

describe('Stage 3 — Account Profiles & Position Templates Persistence', () => {
  it('loads defaults and persists custom account profiles and position templates', () => {
    const storage = createMemoryStorage();
    assert.equal(loadAccountProfiles(storage).length, DEFAULT_ACCOUNT_PROFILES.length);
    assert.equal(loadPositionTemplates(storage).length, DEFAULT_POSITION_TEMPLATES.length);

    const savedProfiles = saveAccountProfile(
      {
        id: 'prof_custom',
        name: 'My 50k Account',
        accountBalance: 50000,
        accountCurrency: 'EUR',
        riskMode: 'fixed',
        riskPercent: 1,
        fixedRiskAmount: 250,
        lotSizeMode: 'mini',
        contractSizeOverride: null,
      },
      storage
    );
    assert.equal(savedProfiles.length, DEFAULT_ACCOUNT_PROFILES.length + 1);
    assert.equal(loadAccountProfiles(storage).find((p) => p.id === 'prof_custom')?.accountBalance, 50000);

    const afterDeleteProf = deleteAccountProfile('prof_custom', storage);
    assert.equal(afterDeleteProf.length, DEFAULT_ACCOUNT_PROFILES.length);

    const savedTpls = savePositionTemplate(
      {
        ...DEFAULT_POSITION_TEMPLATES[0],
        id: 'tpl_custom',
        name: '1:4 Runner',
        defaultRR: 4,
      },
      storage
    );
    assert.equal(savedTpls.length, DEFAULT_POSITION_TEMPLATES.length + 1);
    assert.equal(loadPositionTemplates(storage).find((t) => t.id === 'tpl_custom')?.defaultRR, 4);

    const afterDeleteTpl = deletePositionTemplate('tpl_custom', storage);
    assert.equal(afterDeleteTpl.length, DEFAULT_POSITION_TEMPLATES.length);
  });
});

const sharedPainterProto = { paintPosition() {} };

describe('Stage 3 — High-Contrast Pill Badges & Multi-Chart Sync Serialization', () => {
  it('draws high-contrast pill badges in both Light and Dark themes', () => {
    const fakePainter = Object.create(sharedPainterProto);
    registerVelaPositionLayerContext(
      { rendererPort: { userDrawings: { painter: fakePainter } } },
      { symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000, accountCurrency: 'USD' }
    );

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

    const proj = {
      width: 600,
      xOf: (t: number) => 100 + (t - 1000) / 10,
      yOf: (p: number) => 200 - (p - 1.1) * 10000,
      barsInRange: () => [],
    };

    for (const theme of [
      { textColor: '#131722', fontFamily: 'Inter' }, // Light theme
      { textColor: '#d1d4dc', fontFamily: 'Inter' }, // Dark theme
    ]) {
      let roundRects = 0;
      let fillTexts = 0;
      const ctx = {
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        fillRect() {},
        roundRect() {
          roundRects += 1;
        },
        arc() {},
        setLineDash() {},
        measureText: (t: string) => ({ width: t.length * 6 }),
        fillText() {
          fillTexts += 1;
        },
      } as unknown as CanvasRenderingContext2D;

      fakePainter.paintPosition(ctx, pos, proj, theme);
      // 3 badge pills = 3 roundRect calls (Y-axis tags render on the price scale chrome)
      assert.ok(roundRects >= 3, `Expected >= 3 pill roundRects, got ${roundRects}`);
      assert.ok(fillTexts >= 3, `Expected >= 3 fillTexts, got ${fillTexts}`);
    }
  });

  it('round-trips template & UI updates cleanly for multi-chart sync', () => {
    installVelaPositionEnhancements();
    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.098 },
        { time: 2000, price: 1.106 },
      ],
    });
    assert.ok(pos);
    setPositionEnhancements(pos, {
      riskMode: 'fixed',
      fixedRiskAmount: 400,
      tpLevels: [
        { id: 'tp1', price: 1.102, closePercent: 50, label: 'TP1' },
        { id: 'tp2', price: 1.106, closePercent: 50, label: 'TP2' },
      ],
      breakevenRule: { enabled: true, triggerType: 'tp1', triggerRR: 1, offsetPips: 1 },
    });

    const doc = pos.serialize();
    const peerCopy = deserializeDrawing(JSON.parse(JSON.stringify(doc)));
    assert.ok(peerCopy);
    const enh = getPositionEnhancements(peerCopy);
    assert.equal(enh.fixedRiskAmount, 400);
    assert.equal(enh.tpLevels?.length, 2);
    assert.equal(enh.breakevenRule?.offsetPips, 1);
  });

  it('exposes all 6 V1-style box handles on PositionTool.handlePoints', () => {
    installVelaPositionEnhancements();
    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 4000, price: 1.098 },
        { time: 4000, price: 1.104 },
      ],
    });
    assert.ok(pos);
    const pts = pos.handlePoints({
      xOf: (t: number) => t / 10,
      yOf: (p: number) => 200 - p * 100,
    } as never);
    assert.equal(pts.length, 6);
  });

  it('syncs PositionTool.quantity with lot size and rounds prices to symbol precision', () => {
    installVelaPositionEnhancements();
    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.09588126 },
        { time: 4000, price: 1.0966924 },
        { time: 4000, price: 1.09425899 },
      ],
    }) as any;
    assert.ok(pos);

    const fakePainterProto = { paintPosition() {} };
    const fakePainter = Object.create(fakePainterProto);
    registerVelaPositionLayerContext(
      { rendererPort: { userDrawings: { painter: fakePainter, drawings: [pos] } } },
      {
        symbol: 'EURUSD',
        mintick: 0.00001,
        pricescale: 100000,
        accountCurrency: 'USD',
      }
    );

    pos.accountBalance = 10000;
    pos.riskPercent = 1;

    // 1.09588126 -> 1.09588 (5 decimals for EURUSD)
    assert.equal(pos.entryPrice, 1.09588);
    assert.equal(pos.stopPrice, 1.09669);
    assert.equal(pos.targetPrice, 1.09426);
    assert.equal(pos.levelDisplayValue('stop', 'price'), 1.09669);

    // ~8.11 pips on $10,000 at 1% ($100) -> ~1.23 lots (not raw units)
    const initialLots = pos.quantity;
    assert.ok(initialLots > 1 && initialLots < 2, `Expected lot size ~1.23, got ${initialLots}`);

    // Setting quantity to 2.00 lots should back-solve riskPercent (rounded to 2 decimals)
    pos.quantity = 2;
    assert.ok(Math.abs(pos.riskPercent - 1.62) <= 0.02, `Expected riskPercent ~1.62, got ${pos.riskPercent}`);
    assert.equal(Math.round(pos.riskPercent * 100) / 100, pos.riskPercent);
  });

  it('registers position_short tool that places a Short RR box and remains interchangeable', () => {
    installVelaPositionEnhancements();
    const shortPos = createDrawing('position_short' as any, {
      paneId: 'price',
      anchors: [{ time: 1000, price: 1.1 }],
    }) as any;
    assert.ok(shortPos);
    assert.equal(shortPos.type, 'position');

    shortPos.onPlaced({
      xOf: (t: number) => t / 10,
      yOf: (p: number) => 200 - (p - 1.1) * 10000,
      pxToPoint: (x: number, y: number) => ({
        time: x * 10,
        price: 1.1 + (200 - y) / 10000,
      }),
    });

    assert.equal(shortPos.direction, 'short');
    assert.ok(shortPos.stopPrice > shortPos.entryPrice);
    assert.ok(shortPos.targetPrice < shortPos.entryPrice);

    // Interchangeable flip back to long
    shortPos.direction = 'long';
    assert.equal(shortPos.direction, 'long');
    assert.ok(shortPos.stopPrice < shortPos.entryPrice);
    assert.ok(shortPos.targetPrice > shortPos.entryPrice);
  });

  it('attaches cursor to TP or SL smartly on first interaction for Long and Short', () => {
    installVelaPositionEnhancements();
    const proj = {
      xOf: (t: number) => t / 10,
      yOf: (p: number) => 200 - (p - 1.1) * 10000,
      pxToPoint: (x: number, y: number) => ({
        time: x * 10,
        price: 1.1 + (200 - y) / 10000,
      }),
    };

    // Long + cursor UP -> cursor attaches to TP (anchor 2), SL derived below
    const longUp = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.11 },
      ],
    }) as any;
    const prevLongUp = longUp.resolved();
    assert.ok(Math.abs(prevLongUp[2].price - 1.11) < 1e-9);
    assert.ok(prevLongUp[1].price < 1.1);
    longUp.onPlaced(proj);
    assert.equal(longUp.direction, 'long');
    assert.ok(Math.abs(longUp.anchors[2].price - 1.11) < 1e-6);
    assert.ok(Math.abs(longUp.anchors[1].price - 1.095) < 1e-6);

    // Long + cursor DOWN -> cursor attaches to SL (anchor 6), TP derived above
    const longDown = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.095 },
      ],
    }) as any;
    const prevLongDown = longDown.resolved();
    assert.ok(Math.abs(prevLongDown[1].price - 1.095) < 1e-9);
    assert.ok(Math.abs(prevLongDown[2].price - 1.11) < 1e-9);
    longDown.onPlaced(proj);
    assert.equal(longDown.direction, 'long');
    assert.ok(Math.abs(longDown.anchors[1].price - 1.095) < 1e-6);
    assert.ok(Math.abs(longDown.anchors[2].price - 1.11) < 1e-6);

    // Short + cursor DOWN -> cursor attaches to TP (anchor 2), SL derived above
    const shortDown = createDrawing('position_short' as any, {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.09 },
      ],
    }) as any;
    const prevShortDown = shortDown.resolved();
    assert.ok(Math.abs(prevShortDown[2].price - 1.09) < 1e-9);
    assert.ok(Math.abs(prevShortDown[1].price - 1.105) < 1e-9);
    shortDown.onPlaced(proj);
    assert.equal(shortDown.direction, 'short');
    assert.ok(Math.abs(shortDown.anchors[2].price - 1.09) < 1e-6);
    assert.ok(Math.abs(shortDown.anchors[1].price - 1.105) < 1e-6);

    // Short + cursor UP -> cursor attaches to SL (anchor 6), TP derived below
    const shortUp = createDrawing('position_short' as any, {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.105 },
      ],
    }) as any;
    const prevShortUp = shortUp.resolved();
    assert.ok(Math.abs(prevShortUp[1].price - 1.105) < 1e-9);
    assert.ok(Math.abs(prevShortUp[2].price - 1.09) < 1e-9);
    shortUp.onPlaced(proj);
    assert.equal(shortUp.direction, 'short');
    assert.ok(Math.abs(shortUp.anchors[1].price - 1.105) < 1e-6);
    assert.ok(Math.abs(shortUp.anchors[2].price - 1.09) < 1e-6);

    // Once locked on first move, crossing back over entry flips direction naturally:
    // Long locked to SL (moved down first), then dragged UP past entry -> flips to SHORT!
    const longFlipped = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.105 },
      ],
    }) as any;
    longFlipped._fxAttachedAnchor = 'sl';
    const flippedPreview = longFlipped.resolved();
    assert.ok(Math.abs(flippedPreview[1].price - 1.105) < 1e-9); // SL is now above entry
    assert.ok(Math.abs(flippedPreview[2].price - 1.09) < 1e-9);  // TP flipped below entry
    longFlipped.onPlaced(proj);
    assert.equal(longFlipped.direction, 'short');
    assert.ok(Math.abs(longFlipped.anchors[1].price - 1.105) < 1e-6);
    assert.ok(Math.abs(longFlipped.anchors[2].price - 1.09) < 1e-6);

    // Short locked to TP (moved down first), then dragged UP past entry -> flips to LONG!
    const shortFlipped = createDrawing('position_short' as any, {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 2000, price: 1.11 },
      ],
    }) as any;
    shortFlipped._fxAttachedAnchor = 'tp';
    const shortFlippedPreview = shortFlipped.resolved();
    assert.ok(Math.abs(shortFlippedPreview[2].price - 1.11) < 1e-9); // TP is now above entry
    assert.ok(Math.abs(shortFlippedPreview[1].price - 1.095) < 1e-9); // SL flipped below entry
    shortFlipped.onPlaced(proj);
    assert.equal(shortFlipped.direction, 'long');
    assert.ok(Math.abs(shortFlipped.anchors[2].price - 1.11) < 1e-6);
    assert.ok(Math.abs(shortFlipped.anchors[1].price - 1.095) < 1e-6);
  });

  it('auto-hides RR labels when inactive and shows on hover, selection, or when alwaysShowStats is on', () => {
    const painterCtrlRef = {
      hoveredId: null as string | null,
      selectedIds: new Set<string>(),
    };
    const fakePainter = Object.create(sharedPainterProto);
    registerVelaPositionLayerContext(
      { rendererPort: { userDrawings: Object.assign(painterCtrlRef, { painter: fakePainter }) } },
      { symbol: 'EURUSD', mintick: 0.00001, pricescale: 100000, accountCurrency: 'USD' }
    );

    const pos = createDrawing('position', {
      paneId: 'price',
      anchors: [
        { time: 1000, price: 1.1 },
        { time: 4000, price: 1.0975 },
        { time: 4000, price: 1.105 },
      ],
    })!;
    const proj = {
      width: 600,
      xOf: (t: number) => 100 + (t - 1000) / 10,
      yOf: (p: number) => 200 - (p - 1.1) * 10000,
      barsInRange: () => [],
    };
    const paintAndCount = () => {
      let roundRects = 0;
      const ctx = {
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        fillRect() {},
        roundRect() { roundRects += 1; },
        arc() {},
        setLineDash() {},
        measureText: (t: string) => ({ width: t.length * 6 }),
        fillText() {},
      } as unknown as CanvasRenderingContext2D;
      fakePainter.paintPosition(ctx, pos, proj, { textColor: '#131722', fontFamily: 'Inter' });
      return roundRects;
    };

    // Default: inactive -> hidden
    assert.equal(getPositionEnhancements(pos).alwaysShowStats, false);
    assert.equal(paintAndCount(), 0);

    // Hover -> visible
    painterCtrlRef.hoveredId = pos.id;
    assert.equal(paintAndCount(), 3);
    painterCtrlRef.hoveredId = null;
    assert.equal(paintAndCount(), 0);

    // Selected -> visible
    painterCtrlRef.selectedIds.add(pos.id);
    assert.equal(paintAndCount(), 3);
    painterCtrlRef.selectedIds.clear();
    assert.equal(paintAndCount(), 0);

    // Always show labels ON -> visible even when inactive
    setPositionEnhancements(pos, { alwaysShowStats: true });
    assert.equal(paintAndCount(), 3);
  });
});
