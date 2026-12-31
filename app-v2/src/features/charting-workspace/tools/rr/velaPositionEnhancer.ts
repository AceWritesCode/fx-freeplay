import { createDrawing, getDrawingType, registerDrawingType } from '@luxalgo/vela';
import {
  calculateDistanceMetrics,
  calculateMultiTpMetrics,
  calculatePositionSizing,
  formatDistanceValue,
  formatPriceBySpec,
  resolveInstrumentSpec,
  type DistanceMetrics,
  type MultiTpMetrics,
  type PositionSizingResult,
} from './rrMath.ts';
import { simulatePositionTrade, type PositionSimulationResult, type SimCandle } from './rrSimulation.ts';
import {
  DEFAULT_POSITION_ENHANCEMENTS,
  normalizePositionEnhancements,
  type InstrumentSpec,
  type PositionEnhancementProps,
} from './rrTypes.ts';

export interface VelaPositionLayerContext {
  symbol?: string;
  mintick?: number | null;
  pricescale?: number | null;
  accountCurrency?: string;
}

export interface PositionEnhancedMetrics {
  spec: InstrumentSpec;
  distances: DistanceMetrics;
  sizing: PositionSizingResult;
  multiTp: MultiTpMetrics;
  enhancements: PositionEnhancementProps;
}

interface ControllerLike {
  selectedIds?: Set<string>;
  hoveredId?: string | null;
  interaction?: { state?: { kind?: string; draft?: unknown } };
}

const PAINTER_CONTEXT_MAP = new WeakMap<object, VelaPositionLayerContext>();
const PAINTER_CONTROLLER_MAP = new WeakMap<object, ControllerLike>();
const DRAWING_CONTEXT_MAP = new WeakMap<object, VelaPositionLayerContext>();
const SHIFT_RR_LOCK_MAP = new WeakMap<
  object,
  { shiftHeld: boolean; lockedRR: number | null; handle: number }
>();
let savedPopupPosition: { left: number; top: number } | null = null;
let savedPanelPosition: { left: number; top: number } | null = null;
let lastLayerContext: VelaPositionLayerContext | null = null;
let positionProtoPatched = false;
let painterProtoPatched = false;
let interactionProtoPatched = false;
let layerHoverProtoPatched = false;
let popupProtoPatched = false;
let panelProtoPatched = false;
let toolbarProtoPatched = false;
let noShadowStyleInjected = false;

const SHORT_POSITION_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="4.5" width="15" height="7.5" rx="1"/><rect x="4.5" y="12" width="15" height="7.5" rx="1" fill="currentColor" fill-opacity="0.25"/></svg>';

function injectNoOverlayShadowStyle(): void {
  if (noShadowStyleInjected || typeof document === 'undefined') return;
  if (document.getElementById('fx-vela-no-shadow')) {
    noShadowStyleInjected = true;
    return;
  }
  const style = document.createElement('style');
  style.id = 'fx-vela-no-shadow';
  style.textContent = `
    .vela-dpop,
    .vela-dpanel,
    .vela-dialog,
    .vela-dialog.vela-dsp,
    .vela-dsp,
    .vela-dpop-menu,
    .vela-color-pop,
    .vela-select-pop {
      box-shadow: none !important;
    }
    .vela-dialog.vela-dsp {
      cursor: move;
    }
    .vela-dialog.vela-dsp input,
    .vela-dialog.vela-dsp textarea {
      cursor: text;
    }
    .vela-dialog.vela-dsp button,
    .vela-dialog.vela-dsp select,
    .vela-dialog.vela-dsp label,
    .vela-dialog.vela-dsp [role="button"],
    .vela-dialog.vela-dsp .vela-chk,
    .vela-dialog.vela-dsp .vela-dsp-fold-h,
    .vela-dialog.vela-dsp .vela-dsp-seg,
    .vela-dialog.vela-dsp .vela-swatch,
    .vela-dialog.vela-dsp .vela-num,
    .vela-dialog.vela-dsp .vela-sel {
      cursor: pointer;
    }
  `;
  document.head.appendChild(style);
  noShadowStyleInjected = true;
}

function snapToTick(price: number, mintick?: number | null): number {
  if (!Number.isFinite(price)) return price;
  if (typeof mintick === 'number' && Number.isFinite(mintick) && mintick > 0) {
    return Math.round(price / mintick) * mintick;
  }
  return price;
}

/**
 * Pure Shift-drag R:R lock calculation:
 * - Dragging Stop (handleIndex === 1) adjusts Target to preserve `lockedRR`.
 * - Dragging Target (handleIndex === 2) adjusts Stop to preserve `lockedRR`.
 * - Entry price and trade direction are always preserved.
 */
export function applyShiftRrLock(params: {
  handleIndex: 1 | 2;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  lockedRR: number;
  mintick?: number | null;
}): { stopPrice: number; targetPrice: number } {
  const { handleIndex, entryPrice, stopPrice, targetPrice, lockedRR, mintick } = params;
  if (!Number.isFinite(lockedRR) || lockedRR <= 0) {
    return { stopPrice, targetPrice };
  }

  const minDist = typeof mintick === 'number' && mintick > 0 ? mintick : 1e-6;
  const isLong = targetPrice >= entryPrice;

  if (handleIndex === 1) {
    // Stop dragged -> keep Stop on loss side, adjust Target
    const rawRisk = Math.abs(entryPrice - stopPrice);
    const safeRisk = Math.max(minDist, rawRisk);
    const safeStop = snapToTick(
      isLong ? entryPrice - safeRisk : entryPrice + safeRisk,
      mintick
    );
    const actualRisk = Math.max(minDist, Math.abs(entryPrice - safeStop));
    const newTarget = snapToTick(
      isLong ? entryPrice + actualRisk * lockedRR : entryPrice - actualRisk * lockedRR,
      mintick
    );
    return { stopPrice: safeStop, targetPrice: newTarget };
  }

  // Target dragged -> keep Target on profit side, adjust Stop
  const rawReward = Math.abs(targetPrice - entryPrice);
  const safeReward = Math.max(minDist, rawReward);
  const safeTarget = snapToTick(
    isLong ? entryPrice + safeReward : entryPrice - safeReward,
    mintick
  );
  const actualReward = Math.max(minDist, Math.abs(safeTarget - entryPrice));
  const newRisk = Math.max(minDist, actualReward / lockedRR);
  const newStop = snapToTick(
    isLong ? entryPrice - newRisk : entryPrice + newRisk,
    mintick
  );
  return { stopPrice: newStop, targetPrice: safeTarget };
}

export function getPositionEnhancements(drawing: unknown): PositionEnhancementProps {
  const d = drawing as { fxPosition?: Record<string, unknown> } | null | undefined;
  return normalizePositionEnhancements(d?.fxPosition);
}

export function setPositionEnhancements(
  drawing: unknown,
  patch: Partial<PositionEnhancementProps>
): PositionEnhancementProps {
  const d = drawing as { fxPosition?: PositionEnhancementProps } | null | undefined;
  const next = normalizePositionEnhancements({
    ...(d?.fxPosition ?? DEFAULT_POSITION_ENHANCEMENTS),
    ...patch,
  });
  if (d) {
    d.fxPosition = next;
  }
  return next;
}

export function computePositionMetrics(
  drawing: unknown,
  ctx?: VelaPositionLayerContext | null
): PositionEnhancedMetrics | null {
  const d = drawing as {
    prices?: () => { entry: number; stop: number; target: number } | null;
    accountBalance?: number;
    riskPercent?: number;
    fxPosition?: Record<string, unknown>;
  } | null | undefined;
  const prices = d?.prices?.();
  if (!prices) return null;

  const enh = getPositionEnhancements(d);
  const spec = resolveInstrumentSpec({
    symbol: ctx?.symbol || enh.symbolHint || undefined,
    mintick: ctx?.mintick ?? enh.mintickHint,
    pricescale: ctx?.pricescale ?? enh.pricescaleHint,
    contractSizeOverride: enh.contractSizeOverride,
  });

  const distances = calculateDistanceMetrics(prices.entry, prices.stop, prices.target, spec);
  const sizing = calculatePositionSizing({
    entryPrice: prices.entry,
    stopPrice: prices.stop,
    targetPrice: prices.target,
    accountBalance: typeof d?.accountBalance === 'number' ? d.accountBalance : 10000,
    riskPercent: typeof d?.riskPercent === 'number' ? d.riskPercent : 1,
    riskMode: enh.riskMode,
    fixedRiskAmount: enh.fixedRiskAmount,
    accountCurrency: ctx?.accountCurrency || enh.accountCurrency,
    conversionRate: enh.conversionRate,
    lotSizeMode: enh.lotSizeMode,
    spec,
  });

  const multiTp = calculateMultiTpMetrics({
    entryPrice: prices.entry,
    stopPrice: prices.stop,
    primaryTargetPrice: prices.target,
    tpLevels: enh.tpLevels,
    sizing,
    spec,
  });

  return { spec, distances, sizing, multiTp, enhancements: enh };
}

/**
 * Patches `PositionTool.prototype` once so all custom RR properties survive
 * `toJSON()` / `fromJSON()`, IndexedDB persistence, undo/redo, and multi-chart sync,
 * while remaining 100% backward-compatible with existing native `position` drawings.
 */
export function installVelaPositionEnhancements(): void {
  if (positionProtoPatched) return;
  const sample = createDrawing('position', { paneId: 'price' });
  const proto = (sample ? Object.getPrototypeOf(sample) : null) as {
    writeProps?: () => Record<string, unknown>;
    readProps?: (props: Record<string, unknown>) => void;
    constrainHandleDrag?: (index: number) => void;
    handlePoints?: (proj: unknown) => Array<[number, number]>;
    getEnhancedMetrics?: (ctx?: VelaPositionLayerContext | null) => PositionEnhancedMetrics | null;
  } | null;
  if (!proto) return;

  const origWriteProps = proto.writeProps;
  const origReadProps = proto.readProps;
  const origConstrainHandleDrag = proto.constrainHandleDrag;
  const origHandlePoints = proto.handlePoints;

  const roundToDecimals = (val: number, decimals: number) => {
    const f = Math.pow(10, Math.max(0, Math.min(8, decimals)));
    return Math.round(val * f) / f;
  };

  const getDecimalsFor = (d: unknown): number => {
    const ctx = ((d && typeof d === 'object' ? DRAWING_CONTEXT_MAP.get(d) : null) ?? lastLayerContext) ?? null;
    const enh = getPositionEnhancements(d);
    const spec = resolveInstrumentSpec({
      symbol: ctx?.symbol || enh.symbolHint || undefined,
      mintick: ctx?.mintick ?? enh.mintickHint,
      pricescale: ctx?.pricescale ?? enh.pricescaleHint,
      contractSizeOverride: enh.contractSizeOverride,
    });
    return Math.max(0, Math.min(8, Math.round(Math.log10(Math.max(1, spec.pricescale)))));
  };

  // Override quantity getter/setter so "Position size" matches lot size (e.g., 1.54 lots) 1:1
  const origQtyDesc = Object.getOwnPropertyDescriptor(proto, 'quantity');
  if (origQtyDesc) {
    Object.defineProperty(proto, 'quantity', {
      configurable: true,
      get(this: unknown) {
        const ctx = ((this && typeof this === 'object' ? DRAWING_CONTEXT_MAP.get(this) : null) ?? lastLayerContext) ?? null;
        const m = computePositionMetrics(this, ctx);
        if (!m) return origQtyDesc.get?.call(this) ?? 0;
        return Math.round(m.sizing.displaySize * 100) / 100;
      },
      set(this: {
        prices?: () => { entry: number; stop: number; target: number } | null;
        accountBalance?: number;
        riskPercent?: number;
      }, v: number) {
        if (!Number.isFinite(v) || v < 0) return;
        const ctx = ((this && typeof this === 'object' ? DRAWING_CONTEXT_MAP.get(this) : null) ?? lastLayerContext) ?? null;
        const m = computePositionMetrics(this, ctx);
        const p = this.prices?.();
        const bal = this.accountBalance ?? 0;
        if (!m || !p || bal <= 0) {
          origQtyDesc.set?.call(this, v);
          return;
        }
        const dist = Math.abs(p.entry - p.stop);
        if (dist < 1e-9) return;

        let units = v;
        if (m.spec.category === 'forex' || m.spec.category === 'metal') {
          if (m.enhancements.lotSizeMode === 'standard') units = v * m.spec.contractSize;
          else if (m.enhancements.lotSizeMode === 'mini') units = (v / 10) * m.spec.contractSize;
          else if (m.enhancements.lotSizeMode === 'micro') units = (v / 100) * m.spec.contractSize;
        }
        const rawRiskPct = (units * dist * m.sizing.quoteToAccountRate) / bal * 100;
        this.riskPercent = Math.round(rawRiskPct * 100) / 100;
      },
    });
  }

  // Override entryPrice / stopPrice / targetPrice getters & levelDisplayValue to respect symbol precision
  for (const [propKey, anchorIdx] of [
    ['entryPrice', 0],
    ['stopPrice', 1],
    ['targetPrice', 2],
  ] as const) {
    const desc = Object.getOwnPropertyDescriptor(proto, propKey);
    if (desc?.get && desc?.set) {
      Object.defineProperty(proto, propKey, {
        configurable: true,
        get(this: { anchors?: Array<{ price: number }> }) {
          const raw = this.anchors?.[anchorIdx]?.price ?? 0;
          return roundToDecimals(raw, getDecimalsFor(this));
        },
        set: desc.set,
      });
    }
  }

  const origLevelDisplayValue = (proto as unknown as {
    levelDisplayValue?: (level: 'stop' | 'target', mode: 'price' | 'points') => number;
  }).levelDisplayValue;
  if (typeof origLevelDisplayValue === 'function') {
    (proto as unknown as {
      levelDisplayValue: (level: 'stop' | 'target', mode: 'price' | 'points') => number;
    }).levelDisplayValue = function (this: unknown, level, mode) {
      const val = origLevelDisplayValue.call(this, level, mode);
      return roundToDecimals(val, mode === 'price' ? getDecimalsFor(this) : 1);
    };
  }

  const origResolved = (proto as unknown as {
    resolved?: () => Array<{ time: number; price: number }> | null;
  }).resolved;

  const DEFAULT_RR = 2;
  const MIN_DRAG_PX = 6;
  const DEFAULT_RISK_PX = 64;
  const DEFAULT_WIDTH_PX = 150;
  const MIN_WIDTH_PX = 48;

  // Smart first-interaction preview:
  // On the first move away from entry, `_fxAttachedAnchor` locks to 'tp' (anchor 2) or 'sl' (anchor 6):
  //   Long RR:  first move UP -> 'tp', first move DOWN -> 'sl'
  //   Short RR: first move DOWN -> 'tp', first move UP -> 'sl'
  // Once locked, the cursor stays attached to that anchor so crossing back over entry flips direction!
  if (typeof origResolved === 'function') {
    (proto as unknown as {
      resolved: () => Array<{ time: number; price: number }> | null;
    }).resolved = function (
      this: {
        _fxInitialDirection?: 'long' | 'short';
        _fxAttachedAnchor?: 'tp' | 'sl';
        anchors?: Array<{ time: number; price: number }>;
      }
    ) {
      if (!this.anchors || this.anchors.length !== 2) {
        return origResolved.call(this);
      }
      const e = this.anchors[0];
      const c = this.anchors[1];
      if (!e || !c) return null;
      const isLong = this._fxInitialDirection !== 'short';
      const attached: 'tp' | 'sl' =
        this._fxAttachedAnchor ??
        (isLong
          ? (c.price >= e.price ? 'tp' : 'sl')
          : (c.price <= e.price ? 'tp' : 'sl'));
      if (attached === 'tp') {
        const stop = {
          time: c.time,
          price: e.price - (c.price - e.price) / DEFAULT_RR,
        };
        return [e, stop, c];
      }
      const target = {
        time: c.time,
        price: e.price + (e.price - c.price) * DEFAULT_RR,
      };
      return [e, c, target];
    };
  }

  // Smart first-interaction placement:
  // Respects the anchor locked on first move (`_fxAttachedAnchor`) so crossing entry flips direction naturally.
  const origOnPlaced = (proto as unknown as { onPlaced?: (proj: unknown) => void }).onPlaced;
  if (typeof origOnPlaced === 'function') {
    (proto as unknown as { onPlaced: (proj: unknown) => void }).onPlaced = function (
      this: {
        paneId?: string;
        _fxInitialDirection?: 'long' | 'short';
        _fxAttachedAnchor?: 'tp' | 'sl';
        anchors?: Array<{ time: number; price: number }>;
      },
      proj: unknown
    ) {
      const p = proj as {
        xOf?: (t: number) => number;
        yOf?: (pr: number, paneId: string) => number | null;
        pxToPoint?: (x: number, y: number, paneId: string) => { time: number; price: number };
      };
      const e = this.anchors?.[0];
      if (!e || !p?.xOf || !p?.yOf || !p?.pxToPoint) {
        origOnPlaced.call(this, proj);
        return;
      }
      const paneId = this.paneId ?? 'price';
      const ex = p.xOf(e.time);
      const ey = p.yOf(e.price, paneId);
      if (ey == null) return;

      const c = this.anchors?.[1];
      const cy = c ? p.yOf(c.price, paneId) : null;
      const isLong = this._fxInitialDirection !== 'short';

      let targetPx: number;
      let stopPx: number;
      let endPx: number;

      if (c && cy != null && Math.abs(cy - ey) >= MIN_DRAG_PX) {
        endPx = ex + Math.max(Math.abs(p.xOf(c.time) - ex), MIN_WIDTH_PX);
        // Pixel Y increases downward: cy <= ey means cursor is ABOVE entry (UP)
        const attached: 'tp' | 'sl' =
          this._fxAttachedAnchor ??
          (isLong
            ? (cy <= ey ? 'tp' : 'sl')
            : (cy >= ey ? 'tp' : 'sl'));
        if (attached === 'tp') {
          // Cursor stays attached to TP (anchor 2); SL mirrors to opposite side of entry
          targetPx = cy;
          stopPx = ey - (cy - ey) / DEFAULT_RR;
        } else {
          // Cursor stays attached to SL (anchor 6); TP mirrors to opposite side of entry
          stopPx = cy;
          targetPx = ey - (cy - ey) * DEFAULT_RR;
        }
      } else {
        endPx = ex + DEFAULT_WIDTH_PX;
        if (isLong) {
          stopPx = ey + DEFAULT_RISK_PX;
          targetPx = ey - DEFAULT_RISK_PX * DEFAULT_RR;
        } else {
          stopPx = ey - DEFAULT_RISK_PX;
          targetPx = ey + DEFAULT_RISK_PX * DEFAULT_RR;
        }
      }

      const endTime = p.pxToPoint(endPx, ey, paneId).time;
      this.anchors = [
        { time: e.time, price: e.price },
        { time: endTime, price: p.pxToPoint(ex, stopPx, paneId).price },
        { time: endTime, price: p.pxToPoint(ex, targetPx, paneId).price },
      ];
    };
  }

  if (!getDrawingType('position_short')) {
    const baseMeta = getDrawingType('position');
    registerDrawingType({
      type: 'position_short',
      group: 'measure',
      label: 'Short Position',
      icon: SHORT_POSITION_ICON,
      defaultStyle: baseMeta?.defaultStyle ?? { lineColor: '#787b86', lineWidth: 1, lineStyle: 'solid' },
      create: (init: unknown) => {
        const d = createDrawing('position', init as never);
        if (d) (d as unknown as { _fxInitialDirection?: 'long' | 'short' })._fxInitialDirection = 'short';
        return d as never;
      },
    } as never);
  }

  if (typeof origHandlePoints === 'function') {
    proto.handlePoints = function (
      this: {
        paneId?: string;
        resolved?: () => Array<{ time: number; price: number }> | null;
      },
      proj: unknown
    ): Array<[number, number]> {
      const r = this.resolved?.();
      const p = proj as {
        xOf?: (t: number) => number;
        yOf?: (pr: number, paneId: string) => number | null;
      };
      if (!r || r.length < 3 || !p?.xOf || !p?.yOf) {
        return origHandlePoints.call(this, proj);
      }
      const paneId = this.paneId ?? 'price';
      const ey = p.yOf(r[0].price, paneId);
      const sy = p.yOf(r[1].price, paneId);
      const ty = p.yOf(r[2].price, paneId);
      if (ey == null || sy == null || ty == null) return [];
      const x1 = p.xOf(r[0].time);
      const x2 = p.xOf(Math.max(r[1].time, r[2].time));
      // 6 V1-style handles: [0: EntryL, 1: SL_R, 2: TP_R, 3: TP_L, 4: SL_L, 5: EntryR]
      return [
        [x1, ey],
        [x2, sy],
        [x2, ty],
        [x1, ty],
        [x1, sy],
        [x2, ey],
      ];
    };
  }

  proto.writeProps = function (this: Record<string, unknown>) {
    const base = typeof origWriteProps === 'function' ? origWriteProps.call(this) : {};
    return {
      ...base,
      fxPosition: normalizePositionEnhancements(this.fxPosition as Record<string, unknown> | undefined),
    };
  };

  proto.readProps = function (this: Record<string, unknown>, props: Record<string, unknown>) {
    if (typeof origReadProps === 'function') {
      origReadProps.call(this, props);
    }
    if (props && typeof props === 'object' && 'fxPosition' in props) {
      this.fxPosition = normalizePositionEnhancements(
        props.fxPosition as Record<string, unknown> | undefined
      );
    } else if (!this.fxPosition) {
      this.fxPosition = { ...DEFAULT_POSITION_ENHANCEMENTS };
    }
  };

  if (typeof origConstrainHandleDrag === 'function') {
    proto.constrainHandleDrag = function (
      this: object & {
        anchors?: Array<{ time: number; price: number }>;
        fxPosition?: Record<string, unknown>;
      },
      index: number
    ) {
      const lockState = SHIFT_RR_LOCK_MAP.get(this);
      const entry = this.anchors?.[0];
      const stop = this.anchors?.[1];
      const target = this.anchors?.[2];

      // Prevent crossing entry while Shift-RR lock is active
      if (lockState?.shiftHeld && lockState.lockedRR && entry && stop && target && (index === 1 || index === 2)) {
        const enh = getPositionEnhancements(this);
        const adjusted = applyShiftRrLock({
          handleIndex: index,
          entryPrice: entry.price,
          stopPrice: stop.price,
          targetPrice: target.price,
          lockedRR: lockState.lockedRR,
          mintick: enh.mintickHint,
        });
        stop.price = adjusted.stopPrice;
        target.price = adjusted.targetPrice;
        return;
      }

      origConstrainHandleDrag.call(this, index);
    };
  }

  proto.getEnhancedMetrics = function (ctx?: VelaPositionLayerContext | null) {
    return computePositionMetrics(this, ctx);
  };

  positionProtoPatched = true;
}

function resolvePainter(chart: unknown): object | null {
  const c = chart as {
    renderer?: { userDrawings?: { painter?: object }; renderer?: { userDrawings?: { painter?: object } } };
    rendererPort?: { userDrawings?: { painter?: object } };
    orchestrator?: { renderer?: { userDrawings?: { painter?: object } } };
    userDrawings?: { painter?: object };
    chart?: {
      rendererPort?: { userDrawings?: { painter?: object } };
      renderer?: { userDrawings?: { painter?: object }; renderer?: { userDrawings?: { painter?: object } } };
    };
  } | null | undefined;
  return (
    c?.rendererPort?.userDrawings?.painter ??
    c?.renderer?.renderer?.userDrawings?.painter ??
    c?.renderer?.userDrawings?.painter ??
    c?.orchestrator?.renderer?.userDrawings?.painter ??
    c?.userDrawings?.painter ??
    c?.chart?.rendererPort?.userDrawings?.painter ??
    c?.chart?.renderer?.renderer?.userDrawings?.painter ??
    c?.chart?.renderer?.userDrawings?.painter ??
    null
  );
}

/**
 * Registers symbol metadata for a chart's `UserDrawingController` painter and
 * upgrades `DrawingPainter.prototype.paintPosition` once to render V1-grade
 * trade simulation, pip/lot/P&L labels, and price-axis tags.
 */
export function registerVelaPositionLayerContext(
  chart: unknown,
  ctx: VelaPositionLayerContext
): void {
  installVelaPositionEnhancements();
  lastLayerContext = ctx;

  const painter = resolvePainter(chart);
  if (!painter) {
    console.warn('[VelaPositionEnhancer] Could not locate UserDrawingController painter on chart.');
    return;
  }

  PAINTER_CONTEXT_MAP.set(painter, ctx);
  // Associate existing position drawings and controller (hover/selection state) with this painter
  const c = chart as {
    rendererPort?: { userDrawings?: ControllerLike & { drawings?: object[] } };
    renderer?: { renderer?: { userDrawings?: ControllerLike & { drawings?: object[] } } };
  } | null | undefined;
  const userDrawings =
    c?.rendererPort?.userDrawings ?? c?.renderer?.renderer?.userDrawings ?? null;
  if (userDrawings) {
    PAINTER_CONTROLLER_MAP.set(painter, userDrawings);
  }
  const drawings = userDrawings?.drawings;
  if (Array.isArray(drawings)) {
    for (const d of drawings) {
      if (d && typeof d === 'object') DRAWING_CONTEXT_MAP.set(d, ctx);
    }
  }

  if (painterProtoPatched) return;
  const painterProto = Object.getPrototypeOf(painter) as {
    paintPosition?: (
      ctx2d: CanvasRenderingContext2D,
      d: unknown,
      proj: unknown,
      theme: unknown
    ) => void;
  };
  if (!painterProto || typeof painterProto.paintPosition !== 'function') return;

  const origPaintPosition = painterProto.paintPosition;
  painterProto.paintPosition = function (
    this: object & {
      stroke?: (
        ctx2d: CanvasRenderingContext2D,
        style: { lineColor: string; lineWidth: number; lineStyle: string },
        drawFn: () => void
      ) => void;
    },
    ctx2d: CanvasRenderingContext2D,
    d: unknown,
    proj: unknown,
    theme: unknown
  ) {
    const layerCtx = PAINTER_CONTEXT_MAP.get(this) ?? null;
    try {
      paintEnhancedPosition(this, ctx2d, d, proj, theme, layerCtx);
    } catch (err) {
      console.warn('[VelaPositionEnhancer] Enhanced paintPosition failed, falling back:', err);
      origPaintPosition.call(this, ctx2d, d, proj, theme);
    }
  };

  painterProtoPatched = true;
  injectNoOverlayShadowStyle();
  installInstantHoverRepaint(chart);
  installShiftRrLockOnChart(chart);
  installPopupEnhancements(chart);
  installToolbarPositionSplit(chart);
}

/**
 * Ensures RR label hover/selection changes repaint interleaved cached slices immediately
 * instead of lingering until the next chart tick or pan/zoom.
 */
function installInstantHoverRepaint(chart: unknown): void {
  if (layerHoverProtoPatched) return;
  const c = chart as {
    rendererPort?: { userDrawings?: object };
    renderer?: { renderer?: { userDrawings?: object }; userDrawings?: object };
  } | null | undefined;
  const layer =
    c?.rendererPort?.userDrawings ??
    c?.renderer?.renderer?.userDrawings ??
    c?.renderer?.userDrawings;
  if (!layer) return;

  const proto = Object.getPrototypeOf(layer) as {
    hoveredId?: string | null;
    drawings?: Array<{ id?: string; type?: string }>;
    updateHover?: (x: number, y: number, mod?: boolean) => void;
    clearHover?: () => void;
    invalidateSlices?: () => void;
    render?: () => void;
  };
  if (!proto) return;

  const isPositionId = (inst: typeof proto, id: string | null | undefined): boolean => {
    if (!id || !Array.isArray(inst.drawings)) return false;
    return inst.drawings.some((d) => d.id === id && d.type === 'position');
  };

  if (typeof proto.updateHover === 'function') {
    const origUpdateHover = proto.updateHover;
    proto.updateHover = function (this: typeof proto, x, y, mod = false) {
      const prev = this.hoveredId ?? null;
      origUpdateHover.call(this, x, y, mod);
      const next = this.hoveredId ?? null;
      if (prev !== next && (isPositionId(this, prev) || isPositionId(this, next))) {
        this.invalidateSlices?.();
        this.render?.();
      }
    };
  }

  if (typeof proto.clearHover === 'function') {
    const origClearHover = proto.clearHover;
    proto.clearHover = function (this: typeof proto) {
      const prev = this.hoveredId ?? null;
      origClearHover.call(this);
      if (prev && isPositionId(this, prev)) {
        this.invalidateSlices?.();
        this.render?.();
      }
    };
  }

  layerHoverProtoPatched = true;
}

function installToolbarPositionSplit(chart: unknown): void {
  const c = chart as {
    rendererPort?: { userDrawings?: { toolbar?: { def?: unknown; setDefinition?: (d: unknown) => void } } };
    renderer?: {
      renderer?: { userDrawings?: { toolbar?: { def?: unknown; setDefinition?: (d: unknown) => void } } };
      userDrawings?: { toolbar?: { def?: unknown; setDefinition?: (d: unknown) => void } };
    };
  } | null | undefined;
  const toolbar =
    c?.rendererPort?.userDrawings?.toolbar ??
    c?.renderer?.renderer?.userDrawings?.toolbar ??
    c?.renderer?.userDrawings?.toolbar;
  if (!toolbar) return;

  type ToolbarTool = { type: string; label: string; icon: string };
  type ToolbarDef = {
    groups: Array<{
      id: string;
      label: string;
      tools: ToolbarTool[];
      sections?: Array<{ label: string; tools: ToolbarTool[] }>;
    }>;
  };

  const injectShortTool = (def: ToolbarDef): ToolbarDef => {
    const shortTool: ToolbarTool = {
      type: 'position_short',
      label: 'Short Position',
      icon: SHORT_POSITION_ICON,
    };
    const patchList = (list: ToolbarTool[]): ToolbarTool[] => {
      const idx = list.findIndex((t) => t.type === 'position');
      if (idx < 0) return list;
      const copy = list.map((t) => (t.type === 'position' ? { ...t, label: 'Long Position' } : t));
      if (!copy.some((t) => t.type === 'position_short')) {
        copy.splice(idx + 1, 0, shortTool);
      }
      return copy;
    };
    return {
      ...def,
      groups: (def.groups ?? []).map((g) => ({
        ...g,
        tools: patchList(g.tools ?? []),
        sections: g.sections?.map((s) => ({ ...s, tools: patchList(s.tools ?? []) })),
      })),
    };
  };

  if (!toolbarProtoPatched) {
    const proto = Object.getPrototypeOf(toolbar) as { setDefinition?: (d: ToolbarDef) => void };
    if (proto && typeof proto.setDefinition === 'function') {
      const origSetDef = proto.setDefinition;
      proto.setDefinition = function (this: unknown, def: ToolbarDef) {
        return origSetDef.call(this, def ? injectShortTool(def) : def);
      };
      toolbarProtoPatched = true;
    }
  }

  const curDef = toolbar.def as ToolbarDef | undefined;
  if (curDef?.groups?.length && typeof toolbar.setDefinition === 'function') {
    toolbar.setDefinition(curDef);
  }
}

function installPopupEnhancements(chart: unknown): void {
  if (popupProtoPatched && panelProtoPatched) return;
  const c = chart as {
    rendererPort?: { userDrawings?: { popup?: { panel?: object } } };
    renderer?: {
      renderer?: { userDrawings?: { popup?: { panel?: object } } };
      userDrawings?: { popup?: { panel?: object } };
    };
  } | null | undefined;
  const popup =
    c?.rendererPort?.userDrawings?.popup ??
    c?.renderer?.renderer?.userDrawings?.popup ??
    c?.renderer?.userDrawings?.popup;
  if (!popup) return;

  if (!popupProtoPatched) {
    const proto = Object.getPrototypeOf(popup) as {
      open?: (drawings: unknown[], anchor: { x: number; y: number; w: number; h: number } | null, actions: unknown, onClose?: unknown) => void;
    };
    if (proto && typeof proto.open === 'function') {
      const origOpen = proto.open;

      proto.open = function (
        this: { el?: HTMLElement | null; host?: HTMLElement | null },
        drawings: unknown[],
        anchor: { x: number; y: number; w: number; h: number } | null,
        actions: unknown,
        onClose?: unknown
      ) {
        const first = drawings?.[0] as { type?: string } | undefined;
        const adjustedAnchor =
          anchor && first?.type === 'position'
            ? { ...anchor, y: anchor.y - 24 }
            : anchor;
        origOpen.call(this, drawings, adjustedAnchor, actions, onClose);

        const el = this.el;
        const host = this.host;
        if (!el || !host) return;
        el.style.boxShadow = 'none';

        // Restore remembered user-dragged position if available
        if (savedPopupPosition) {
          const hostRect = host.getBoundingClientRect();
          const w = el.offsetWidth || 260;
          const h = el.offsetHeight || 36;
          el.style.left = `${Math.max(4, Math.min(savedPopupPosition.left, Math.max(4, hostRect.width - w - 4)))}px`;
          el.style.top = `${Math.max(4, Math.min(savedPopupPosition.top, Math.max(4, hostRect.height - h - 4)))}px`;
        }

        // Track drag end on the grip handle so the popup remembers its location
        const grip = el.querySelector('.vela-dpop-grip');
        if (grip) {
          const onGripUp = () => {
            const left = parseFloat(el.style.left);
            const top = parseFloat(el.style.top);
            if (Number.isFinite(left) && Number.isFinite(top)) {
              savedPopupPosition = { left, top };
            }
            window.removeEventListener('pointerup', onGripUp);
          };
          grip.addEventListener('pointerdown', () => {
            window.addEventListener('pointerup', onGripUp);
          });
        }
      };

      popupProtoPatched = true;
    }
  }

  // Make Position section retractable (using Vela's native fold()) and format Risk % to 2 decimals
  const panel = popup.panel;
  if (panel && !panelProtoPatched) {
    const panelProto = Object.getPrototypeOf(panel) as {
      el?: HTMLElement | null;
      open?: (drawing: unknown, actions: unknown, anchor: unknown) => void;
      sections?: (b: { live: () => { type?: string; directionLabel?: () => string; rr?: () => number } }) => unknown[];
      richBlock?: (title: string, fill: (grid: HTMLElement) => void) => unknown;
      fold?: (
        b: unknown,
        key: string,
        title: string,
        summary: () => string,
        buildBody: () => HTMLElement[]
      ) => unknown;
    };
    if (
      panelProto &&
      typeof panelProto.sections === 'function' &&
      typeof panelProto.richBlock === 'function' &&
      typeof panelProto.fold === 'function'
    ) {
      const origSections = panelProto.sections;
      const origRichBlock = panelProto.richBlock;
      const origPanelOpen = panelProto.open;
      let activeBuilder: { live: () => { type?: string; directionLabel?: () => string; rr?: () => number; riskPercent?: number } } | null = null;

      panelProto.sections = function (this: typeof panelProto, b) {
        activeBuilder = b;
        try {
          const out = origSections.call(this, b);
          if (b.live()?.type === 'position' && Array.isArray(out) && typeof this.fold === 'function') {
            // Merge top style block (Line, Style, Text) and color options block (Profit zone, Loss zone)
            // into one retractable "Style" fold with no divider above Profit/Loss zone.
            const posIdx = out.findIndex(
              (el) => el instanceof HTMLElement && el.classList.contains('vela-dsp-fold')
            );
            const styleEl = out[0] instanceof HTMLElement && out[0].classList.contains('vela-dsp-block') ? out[0] : null;
            const colorsEl =
              posIdx >= 0 && posIdx + 1 < out.length && out[posIdx + 1] instanceof HTMLElement && (out[posIdx + 1] as HTMLElement).classList.contains('vela-dsp-block')
                ? (out[posIdx + 1] as HTMLElement)
                : null;

            if (styleEl || colorsEl) {
              const rows: HTMLElement[] = [];
              if (styleEl) rows.push(...(Array.from(styleEl.children) as HTMLElement[]));
              if (colorsEl) rows.push(...(Array.from(colorsEl.children) as HTMLElement[]));

              const styleFold = this.fold(
                b,
                'style',
                'Style',
                () => '',
                () => rows
              );

              if (colorsEl) out.splice(posIdx + 1, 1);
              if (styleEl) out.splice(0, 1, styleFold);
              else out.unshift(styleFold);
            }
          }
          return out;
        } finally {
          activeBuilder = null;
        }
      };

      panelProto.richBlock = function (this: typeof panelProto, title, fill) {
        const cur = activeBuilder?.live?.();
        if (activeBuilder && cur?.type === 'position' && typeof this.fold === 'function') {
          const bRef = activeBuilder;
          return this.fold(
            bRef,
            'position',
            title,
            () => {
              const liveD = bRef.live();
              return `${liveD.directionLabel?.() ?? 'LONG'} · R:R ${(liveD.rr?.() ?? 0).toFixed(2)}`;
            },
            () => {
              const blk = origRichBlock.call(this, title, fill) as HTMLElement;
              const grid = (blk.querySelector('.vela-dsp-grid') as HTMLElement | null) ?? blk;
              // Remove trailing summary & divider line below the last checkbox (without touching boolean toggles)
              for (const span of Array.from(grid.querySelectorAll('.vela-field-span')) as HTMLElement[]) {
                if (
                  span.parentElement === grid &&
                  !span.classList.contains('vela-field-bool') &&
                  !span.classList.contains('vela-field-section') &&
                  span === grid.lastElementChild
                ) {
                  span.remove();
                }
              }

              // Remove individual label toggles (Show direction & ratio, Show target label, Show stop label)
              const removedLabels = new Set([
                'show direction & ratio',
                'show target label',
                'show stop label',
              ]);
              let showTextRow: HTMLElement | null = null;
              for (const row of Array.from(grid.querySelectorAll('.vela-field-bool')) as HTMLElement[]) {
                if (row.parentElement !== grid) continue;
                const txt = (row.textContent ?? '').trim().toLowerCase();
                if (removedLabels.has(txt)) {
                  row.remove();
                } else if (txt === 'show text') {
                  showTextRow = row;
                }
              }

              // Add single "Always show labels" toggle matching the dialog's custom checkmark style:
              // ON  -> labels always stay visible even when inactive
              // OFF -> labels only show on hover or while selected
              if (!grid.querySelector('[data-fx-always-show-labels]')) {
                const liveAny = bRef.live() as {
                  fxPosition?: Record<string, unknown>;
                  showText?: boolean;
                };
                const initialChecked = getPositionEnhancements(liveAny).alwaysShowStats;
                const row = document.createElement('button');
                row.type = 'button';
                row.dataset.fxAlwaysShowLabels = '1';
                row.className = 'fx-dsp-chk-row vela-field-span vela-field-bool';
                row.style.cssText = 'grid-column: 1 / -1; width: 100%; padding: 0; gap: 8px; min-height: 22px; font-size: inherit;';
                row.setAttribute('role', 'checkbox');
                row.setAttribute('aria-checked', String(initialChecked));
                row.title = 'When off, labels only appear on hover or while the RR box is selected';

                const box = document.createElement('span');
                box.className = 'fx-dsp-chk-box';
                const checkSvg =
                  '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 6.3 2.3 2.3 4.7-5"/></svg>';
                box.innerHTML = initialChecked ? checkSvg : '';

                const lbl = document.createElement('span');
                lbl.className = 'fx-dsp-chk-label vela-field-label';
                lbl.textContent = 'Always show labels';

                row.addEventListener('click', () => {
                  const target = bRef.live() as {
                    fxPosition?: Record<string, unknown>;
                    showText?: boolean;
                  };
                  const curEnh = getPositionEnhancements(target);
                  const nextChecked = !curEnh.alwaysShowStats;
                  target.fxPosition = { ...curEnh, alwaysShowStats: nextChecked };
                  row.setAttribute('aria-checked', String(nextChecked));
                  box.innerHTML = nextChecked ? checkSvg : '';
                  const actionsObj = (bRef as { actions?: { patch?: (p: Record<string, unknown>) => void } }).actions;
                  actionsObj?.patch?.({ showText: target.showText !== false });
                });
                row.append(box, lbl);
                if (showTextRow) {
                  showTextRow.after(row);
                } else {
                  grid.appendChild(row);
                }
              }

              return [grid];
            }
          );
        }
        return origRichBlock.call(this, title, fill);
      };

      if (typeof origPanelOpen === 'function') {
        panelProto.open = function (
          this: {
            el?: HTMLElement | null;
            host?: HTMLElement | null;
            ui?: { panel?: HTMLElement | null };
          },
          drawing,
          actions,
          anchor
        ) {
          if (drawing && typeof drawing === 'object') {
            const painterObj =
              (c?.rendererPort?.userDrawings as { painter?: object } | undefined)?.painter ??
              (c?.renderer?.renderer?.userDrawings as { painter?: object } | undefined)?.painter ??
              {};
            const pCtx = PAINTER_CONTEXT_MAP.get(painterObj) ?? lastLayerContext;
            if (pCtx) DRAWING_CONTEXT_MAP.set(drawing, pCtx);
            // Round riskPercent to 2 decimals for display
            const dAny = drawing as { riskPercent?: number };
            if (typeof dAny.riskPercent === 'number' && Number.isFinite(dAny.riskPercent)) {
              dAny.riskPercent = Math.round(dAny.riskPercent * 100) / 100;
            }
          }
          origPanelOpen.call(this, drawing, actions, anchor);

          const panelEl = this.ui?.panel ?? this.el;
          if (!panelEl) return;
          panelEl.style.boxShadow = 'none';

          const positionerEl =
            (this.ui as { positioner?: HTMLElement | null } | undefined)?.positioner ??
            panelEl.parentElement;
          const hostEl = this.host ?? positionerEl?.parentElement ?? panelEl.parentElement;

          const getHostBounds = () => {
            if (hostEl) {
              const r = hostEl.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return r;
            }
            return {
              left: 0,
              top: 0,
              right: window.innerWidth,
              bottom: window.innerHeight,
              width: window.innerWidth,
              height: window.innerHeight,
            };
          };

          // Use explicit top/left positioning with top-aligned anchor so expanding/collapsing
          // sections keeps the dialog's top edge static and only grows/shrinks the bottom.
          if (positionerEl) {
            positionerEl.style.display = 'block';
            positionerEl.style.padding = '0';
          }
          panelEl.style.position = 'absolute';
          panelEl.style.margin = '0';
          panelEl.style.transform = 'none';

          const pad = 8;
          const applyPanelPos = (left: number, top: number) => {
            const hb = getHostBounds();
            const pw = panelEl.offsetWidth || 360;
            const maxLeft = Math.max(pad, hb.width - pw - pad);
            const clampedLeft = Math.max(pad, Math.min(left, maxLeft));
            // Keep top inside host; maxHeight ensures bottom never overflows host
            const maxTop = Math.max(pad, hb.height - 160);
            const clampedTop = Math.max(pad, Math.min(top, maxTop));
            panelEl.style.left = `${Math.round(clampedLeft)}px`;
            panelEl.style.top = `${Math.round(clampedTop)}px`;
            panelEl.style.maxHeight = `${Math.max(160, Math.floor(hb.height - clampedTop - pad))}px`;
          };

          const initPosition = () => {
            const hb = getHostBounds();
            const pw = panelEl.offsetWidth || 360;
            const ph = panelEl.offsetHeight || 420;
            if (savedPanelPosition) {
              applyPanelPos(savedPanelPosition.left, savedPanelPosition.top);
              return;
            }
            const defaultLeft = Math.max(pad, Math.round((hb.width - pw) / 2));
            const defaultTop = Math.max(pad, Math.round((hb.height - ph) / 2));
            applyPanelPos(defaultLeft, defaultTop);
          };

          initPosition();
          requestAnimationFrame(() => {
            if (!savedPanelPosition) initPosition();
            else applyPanelPos(savedPanelPosition.left, savedPanelPosition.top);
          });

          if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => {
              const curLeft = parseFloat(panelEl.style.left);
              const curTop = parseFloat(panelEl.style.top);
              if (Number.isFinite(curLeft) && Number.isFinite(curTop)) {
                applyPanelPos(curLeft, curTop);
              }
            });
            ro.observe(panelEl);
          }

          // Unified drag on both header & body (capture phase prevents Vela's internal header drag from snapping back)
          if (!(panelEl as { _fxBodyDragWired?: boolean })._fxBodyDragWired) {
            (panelEl as { _fxBodyDragWired?: boolean })._fxBodyDragWired = true;
            panelEl.addEventListener(
              'pointerdown',
              (ev: PointerEvent) => {
                if (ev.button !== 0) return;
                const target = ev.target as HTMLElement | null;
                if (!target) return;
                if (
                  target.closest(
                    'input, select, textarea, button, a, label, [role="button"], .vela-chk, .vela-dsp-fold-h, .vela-dsp-seg, .vela-swatch, .vela-num, .vela-sel'
                  )
                ) {
                  return;
                }
                ev.stopPropagation();

                const startX = ev.clientX;
                const startY = ev.clientY;
                const startLeft = parseFloat(panelEl.style.left) || 12;
                const startTop = parseFloat(panelEl.style.top) || 12;
                const hb = getHostBounds();
                const pw = panelEl.offsetWidth || 360;
                const ph = panelEl.offsetHeight || 200;
                const maxLeft = Math.max(pad, hb.width - pw - pad);
                const maxTop = Math.max(pad, hb.height - ph - pad);

                const onMove = (moveEv: PointerEvent) => {
                  const nextLeft = Math.max(pad, Math.min(maxLeft, startLeft + (moveEv.clientX - startX)));
                  const nextTop = Math.max(pad, Math.min(maxTop, startTop + (moveEv.clientY - startY)));
                  panelEl.style.left = `${Math.round(nextLeft)}px`;
                  panelEl.style.top = `${Math.round(nextTop)}px`;
                  panelEl.style.maxHeight = `${Math.max(160, Math.floor(hb.height - nextTop - pad))}px`;
                };
                const onUp = () => {
                  const finalLeft = parseFloat(panelEl.style.left);
                  const finalTop = parseFloat(panelEl.style.top);
                  if (Number.isFinite(finalLeft) && Number.isFinite(finalTop)) {
                    savedPanelPosition = { left: finalLeft, top: finalTop };
                  }
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
              },
              { capture: true }
            );
          }
        };
      }

      panelProtoPatched = true;
    }
  }
}

function installShiftRrLockOnChart(chart: unknown): void {
  if (interactionProtoPatched) return;
  const c = chart as {
    rendererPort?: { userDrawings?: { interaction?: object } };
    renderer?: {
      renderer?: { userDrawings?: { interaction?: object } };
      userDrawings?: { interaction?: object };
    };
  } | null | undefined;
  const interaction =
    c?.rendererPort?.userDrawings?.interaction ??
    c?.renderer?.renderer?.userDrawings?.interaction ??
    c?.renderer?.userDrawings?.interaction;
  if (!interaction) return;

  const proto = Object.getPrototypeOf(interaction) as {
    move?: (x: number, y: number, mode: unknown, shift: boolean) => void;
    up?: (x: number, y: number) => void;
    ghost?: () => (object & {
      _fxInitialDirection?: 'long' | 'short';
      _fxAttachedAnchor?: 'tp' | 'sl';
    }) | null;
  };
  if (!proto || typeof proto.move !== 'function' || typeof proto.up !== 'function') return;

  const origMove = proto.move;
  const origUp = proto.up;
  const origGhost = proto.ghost;

  if (typeof origGhost === 'function') {
    proto.ghost = function (
      this: {
        state?: {
          kind?: string;
          draft?: {
            type?: string;
            _fxInitialDirection?: 'long' | 'short';
            _fxAttachedAnchor?: 'tp' | 'sl';
          };
        };
      }
    ) {
      const g = origGhost.call(this);
      const draft = this.state?.kind === 'placing' ? this.state.draft : null;
      if (g && draft?.type === 'position') {
        if (draft._fxInitialDirection) {
          g._fxInitialDirection = draft._fxInitialDirection;
        }
        if (draft._fxAttachedAnchor) {
          g._fxAttachedAnchor = draft._fxAttachedAnchor;
        }
      }
      return g;
    };
  }

  proto.move = function (
    this: {
      state?: {
        kind?: string;
        id?: string;
        handle?: number;
        moved?: boolean;
        draft?: {
          type?: string;
          paneId?: string;
          anchors?: Array<{ time: number; price: number }>;
          _fxInitialDirection?: 'long' | 'short';
          _fxAttachedAnchor?: 'tp' | 'sl';
        };
        cursor?: { time: number; price: number } | null;
      };
      byId?: (id: string) => (object & {
        type?: string;
        paneId?: string;
        locked?: boolean;
        anchors?: Array<{ time: number; price: number }>;
        rr?: () => number;
        constrainHandleDrag?: (idx: number) => void;
      }) | undefined;
      resolve?: (x: number, y: number, paneId: string, mode: unknown) => { time: number; price: number };
      deps?: {
        changed?: () => void;
        projector?: () => { yOf?: (p: number, paneId: string) => number | null };
      };
    },
    x: number,
    y: number,
    mode: unknown,
    shift: boolean
  ) {
    if (this.state?.kind === 'pressed' && this.state.id && typeof this.state.handle === 'number') {
      const h = this.state.handle;
      const d = this.byId?.(this.state.id);
      if (d && d.type === 'position' && !d.locked && d.anchors && d.anchors.length >= 3) {
        const rrHandle = h === 1 || h === 4 ? 1 : h === 2 || h === 3 ? 2 : -1;
        if (rrHandle === 1 || rrHandle === 2) {
          const prev = SHIFT_RR_LOCK_MAP.get(d);
          if (shift) {
            const lockedRR =
              prev?.lockedRR && prev.handle === rrHandle
                ? prev.lockedRR
                : (d.rr?.() ?? null);
            SHIFT_RR_LOCK_MAP.set(d, {
              shiftHeld: true,
              lockedRR: lockedRR && lockedRR > 0 ? lockedRR : null,
              handle: rrHandle,
            });
          } else if (prev) {
            SHIFT_RR_LOCK_MAP.set(d, { ...prev, shiftHeld: false });
          }
        }

        // Handle extra V1 handles (3: TP_L, 4: SL_L, 5: EntryR) directly
        if (h >= 3 && h <= 5 && this.resolve) {
          this.state.moved = true;
          const pt = this.resolve(x, y, d.paneId ?? 'price', mode);
          if (h === 3) {
            d.anchors[2].price = pt.price;
            d.constrainHandleDrag?.(2);
          } else if (h === 4) {
            d.anchors[1].price = pt.price;
            d.constrainHandleDrag?.(1);
          } else if (h === 5) {
            d.anchors[1].time = pt.time;
            d.anchors[2].time = pt.time;
          }
          this.deps?.changed?.();
          return;
        }
      }
    }

    origMove.call(this, x, y, mode, shift);

    // Lock the attached anchor ('tp' or 'sl') ONCE on the first meaningful move away from entry
    // during 2-click placement. Once locked, crossing back over entry flips direction naturally.
    if (
      this.state?.kind === 'placing' &&
      this.state.draft?.type === 'position' &&
      !this.state.draft._fxAttachedAnchor &&
      this.state.draft.anchors?.length === 1 &&
      this.state.cursor
    ) {
      const draft = this.state.draft;
      const entry = draft.anchors?.[0];
      const cursor = this.state.cursor;
      if (!entry) return;
      const proj = this.deps?.projector?.();
      const paneId = draft.paneId ?? 'price';
      const ey = proj?.yOf?.(entry.price, paneId);
      const cy = proj?.yOf?.(cursor.price, paneId);
      const movedFarEnough =
        ey != null && cy != null
          ? Math.abs(cy - ey) >= 4
          : Math.abs(cursor.price - entry.price) > 0;
      if (movedFarEnough) {
        const isInitialLong = draft._fxInitialDirection !== 'short';
        const cursorAboveEntry = cursor.price > entry.price;
        draft._fxAttachedAnchor = isInitialLong
          ? (cursorAboveEntry ? 'tp' : 'sl')
          : (cursorAboveEntry ? 'sl' : 'tp');
      }
    }

    // Keep right edge vertical when dragging handles 1 (SL_R) or 2 (TP_R)
    if (this.state?.kind === 'pressed' && this.state.id && (this.state.handle === 1 || this.state.handle === 2)) {
      const d = this.byId?.(this.state.id);
      if (d?.type === 'position' && d.anchors && d.anchors.length >= 3) {
        const rightTime = this.state.handle === 1 ? d.anchors[1].time : d.anchors[2].time;
        d.anchors[1].time = rightTime;
        d.anchors[2].time = rightTime;
      }
    }
  };

  proto.up = function (
    this: {
      state?: { kind?: string; id?: string };
      byId?: (id: string) => object | undefined;
    },
    x: number,
    y: number
  ) {
    if (this.state?.kind === 'pressed' && this.state.id) {
      const d = this.byId?.(this.state.id);
      if (d) SHIFT_RR_LOCK_MAP.delete(d);
    }
    origUp.call(this, x, y);
  };

  interactionProtoPatched = true;
}

/**
 * Computes screen bounding box (`{ left, top, width, height }`) for a drawing
 * on a Vela chart instance so React floating toolbars can anchor cleanly to it.
 */
export function getPositionScreenBounds(
  chart: unknown,
  drawingId: string
): { x: number; y: number; w: number; h: number } | null {
  const c = chart as {
    rendererPort?: {
      userDrawings?: { drawings?: Array<{ id: string; bounds?: (p: unknown) => { x: number; y: number; w: number; h: number } | null }> };
      coords?: unknown;
      scene?: { panes?: Map<string, { scale: unknown; bounds: unknown; collapsed: boolean }> };
    };
    renderer?: {
      renderer?: {
        userDrawings?: { drawings?: Array<{ id: string; bounds?: (p: unknown) => { x: number; y: number; w: number; h: number } | null }> };
        coords?: unknown;
        scene?: { panes?: Map<string, { scale: unknown; bounds: unknown; collapsed: boolean }> };
      };
    };
  } | null | undefined;

  const r = c?.rendererPort ?? c?.renderer?.renderer;
  const drawings = r?.userDrawings?.drawings;
  const coords = r?.coords as {
    xOf?: (t: number) => number;
    timeToX?: (t: number) => number;
    priceToY?: (p: number, scale: unknown) => number;
  } | undefined;
  const drawing = drawings?.find((d) => d.id === drawingId);
  if (!drawing || !coords || !r?.scene?.panes) return null;

  const pricePane = r.scene.panes.get('price');
  if (!pricePane) return null;

  // Use Vela's drawing bounds if projector-compatible, or compute from anchors
  const dAny = drawing as unknown as {
    resolved?: () => Array<{ time: number; price: number }> | null;
  };
  const resolved = dAny.resolved?.();
  if (!resolved || resolved.length < 3) return null;

  const xFn =
    typeof coords.xOf === 'function'
      ? (t: number) => coords.xOf!(t)
      : typeof coords.timeToX === 'function'
        ? (t: number) => coords.timeToX!(t)
        : null;
  const yFn =
    typeof coords.priceToY === 'function'
      ? (p: number) => coords.priceToY!(p, pricePane.scale)
      : null;
  if (!xFn || !yFn) return null;

  const xs = resolved.map((a) => xFn(a.time));
  const ys = resolved.map((a) => yFn(a.price));
  if (xs.some((v) => !Number.isFinite(v)) || ys.some((v) => !Number.isFinite(v))) return null;

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function formatMoneyCompact(n: number, currency: string): string {
  const abs = Math.abs(n);
  const symbol = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : currency === 'JPY' ? '¥' : '$';
  const rounded = abs >= 100 ? Math.round(abs).toLocaleString('en-US') : abs.toFixed(2);
  return `${symbol}${rounded}`;
}

function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  if (!color) return `rgba(128,130,133,${a})`;
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    const norm = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
    if (norm.length >= 6) {
      const r = parseInt(norm.slice(0, 2), 16);
      const g = parseInt(norm.slice(2, 4), 16);
      const b = parseInt(norm.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r},${g},${b},${a})`;
      }
    }
  }
  const rgbaMatch = color.match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbaMatch) {
    return `rgba(${rgbaMatch[1]},${rgbaMatch[2]},${rgbaMatch[3]},${a})`;
  }
  return color;
}

function strokeLine(
  ctx2d: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number,
  style: string
): void {
  ctx2d.save();
  ctx2d.strokeStyle = color;
  ctx2d.lineWidth = Math.max(1, width);
  if (style === 'dashed') ctx2d.setLineDash([4, 3]);
  else if (style === 'dotted') ctx2d.setLineDash([2, 2]);
  else ctx2d.setLineDash([]);
  ctx2d.beginPath();
  ctx2d.moveTo(x1, y1);
  ctx2d.lineTo(x2, y2);
  ctx2d.stroke();
  ctx2d.restore();
}

function drawCircleMarker(
  ctx2d: CanvasRenderingContext2D,
  x: number,
  y: number,
  borderColor: string
): void {
  ctx2d.save();
  ctx2d.fillStyle = '#ffffff';
  ctx2d.strokeStyle = borderColor;
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.arc(x, y, 4, 0, Math.PI * 2);
  ctx2d.fill();
  ctx2d.stroke();
  ctx2d.restore();
}

function paintEnhancedPosition(
  painter: {
    stroke?: (
      ctx2d: CanvasRenderingContext2D,
      style: { lineColor: string; lineWidth: number; lineStyle: string },
      drawFn: () => void
    ) => void;
  },
  ctx2d: CanvasRenderingContext2D,
  drawing: unknown,
  projector: unknown,
  themeObj: unknown,
  layerCtx: VelaPositionLayerContext | null
): void {
  const d = drawing as {
    id?: string;
    paneId: string;
    anchors?: Array<{ time: number; price: number }>;
    profitColor: string;
    lossColor: string;
    showText: boolean;
    showHeader: boolean;
    showLossSize: boolean;
    showTargetLabel: boolean;
    showStopLabel: boolean;
    showPrices: boolean;
    directionLabel: () => 'LONG' | 'SHORT';
    direction: 'long' | 'short';
    style: { lineColor: string; lineWidth: number; lineStyle: string };
    text?: { color?: string; size?: string };
    resolved: () => Array<{ time: number; price: number }> | null;
    layout: (p: unknown) => { x1: number; x2: number; ey: number; sy: number; ty: number } | null;
    prices: () => { entry: number; stop: number; target: number } | null;
  };
  const proj = projector as {
    width: number;
    xOf: (t: number) => number;
    yOf: (p: number, paneId: string) => number | null;
    barsInRange?: (from: number, to: number) => SimCandle[];
  };
  const theme = themeObj as { textColor: string; fontFamily: string };

  const L = d.layout(proj);
  const resolved = d.resolved();
  const prices = d.prices();
  if (!L || !resolved || resolved.length < 3 || !prices) return;
  if (layerCtx) DRAWING_CONTEXT_MAP.set(d, layerCtx);

  const { x1, x2, ey, sy, ty } = L;
  const w = x2 - x1;
  const enh = getPositionEnhancements(d);
  const metrics = computePositionMetrics(d, layerCtx);

  // Label visibility:
  // When alwaysShowStats is ON -> always visible (respecting global showText)
  // When alwaysShowStats is OFF -> only visible on hover, when selected, or while placing this box
  const ctrl = PAINTER_CONTROLLER_MAP.get(painter);
  const isSelected = Boolean(d.id && ctrl?.selectedIds?.has?.(d.id));
  const isHovered = Boolean(d.id && ctrl?.hoveredId === d.id);
  const isPlacingThis =
    !Array.isArray(d.anchors) ||
    d.anchors.length < 3 ||
    ctrl?.interaction?.state?.draft === d;
  const shouldShowLabels = d.showText && (enh.alwaysShowStats || isSelected || isHovered || isPlacingThis);

  // 1. Base profit & loss zones
  const fillZone = (yA: number, yB: number, color: string, alphaFactor: number) => {
    ctx2d.save();
    ctx2d.globalAlpha = alphaFactor * ctx2d.globalAlpha;
    ctx2d.fillStyle = color;
    ctx2d.fillRect(x1, Math.min(yA, yB), w, Math.abs(yB - yA));
    ctx2d.restore();
  };
  fillZone(ey, ty, d.profitColor, 0.13);
  fillZone(ey, sy, d.lossColor, 0.13);

  // 2. Trade activation & exit simulation (replay-bounded via proj.barsInRange)
  const entryTime = Math.min(resolved[0].time, resolved[1].time, resolved[2].time);
  const endTime = Math.max(resolved[0].time, resolved[1].time, resolved[2].time);
  // Look back slightly before entryTime so mid-bar clicks still include the containing candle
  const lookbackMs = Math.max(86_400_000, endTime - entryTime);
  const candles = proj.barsInRange ? proj.barsInRange(entryTime - lookbackMs, endTime) : [];
  const sim: PositionSimulationResult = simulatePositionTrade({
    direction: d.direction,
    entryPrice: prices.entry,
    stopPrice: prices.stop,
    targetPrice: prices.target,
    entryTime,
    endTime,
    candles,
    tpLevels: enh.tpLevels,
    breakevenRule: enh.breakevenRule,
    trailingStopRule: enh.trailingStopRule,
    pipSize: metrics?.spec.pipSize,
  });

  if (
    sim.state !== 'inactive' &&
    sim.activationTime !== null &&
    sim.progressTime !== null &&
    sim.progressPrice !== null
  ) {
    const actX = Math.max(x1, Math.min(x2, proj.xOf(sim.activationTime)));
    const progX = Math.max(x1, Math.min(x2, proj.xOf(sim.progressTime)));
    const progY = proj.yOf(sim.progressPrice, d.paneId);

    if (enh.showActivationHighlight && sim.currentSide) {
      const highlightColor = sim.currentSide === 'TP' ? d.profitColor : d.lossColor;
      if (sim.state === 'exited_tp' || sim.state === 'exited_sl' || sim.state === 'exited_be') {
        const aw = progX - actX;
        if (aw > 0) {
          const targetY =
            sim.state === 'exited_be'
              ? (proj.yOf(sim.effectiveStopPrice, d.paneId) ?? ey)
              : sim.currentSide === 'TP'
                ? ty
                : sy;
          ctx2d.save();
          ctx2d.fillStyle = withAlpha(highlightColor, enh.activationHighlightOpacity);
          ctx2d.fillRect(actX, Math.min(ey, targetY), aw, Math.abs(targetY - ey));
          ctx2d.restore();
        }
      } else if (progY != null) {
        const aw = x2 - actX;
        if (aw > 0 && Math.abs(progY - ey) > 0) {
          ctx2d.save();
          ctx2d.fillStyle = withAlpha(highlightColor, enh.activationHighlightOpacity);
          ctx2d.fillRect(actX, Math.min(ey, progY), aw, Math.abs(progY - ey));
          ctx2d.restore();
        }
      }
    }

    if (enh.showActivationLine && progY != null) {
      strokeLine(
        ctx2d,
        actX,
        ey,
        progX,
        progY,
        enh.activationLineColor,
        enh.activationLineWidth,
        enh.activationLineStyle
      );
    }

    if (enh.showMarkers) {
      drawCircleMarker(ctx2d, actX, ey, d.direction === 'long' ? d.profitColor : d.lossColor);
      for (const hit of sim.tpHits) {
        const hx = Math.max(x1, Math.min(x2, proj.xOf(hit.time)));
        const hy = proj.yOf(hit.price, d.paneId);
        if (hy != null) {
          drawCircleMarker(ctx2d, hx, hy, d.profitColor);
        }
      }
      if (progY != null) {
        drawCircleMarker(
          ctx2d,
          progX,
          progY,
          sim.currentSide === 'TP' ? d.profitColor : d.lossColor
        );
      }
    }
  }

  // 3. Entry, TP, SL border lines + multi-TP & moved BE/TSL stop lines
  const drawBorder = (y: number, color: string) => {
    if (painter.stroke) {
      painter.stroke(ctx2d, { ...d.style, lineColor: color }, () => {
        ctx2d.moveTo(x1, y);
        ctx2d.lineTo(x2, y);
      });
    } else {
      strokeLine(ctx2d, x1, y, x2, y, color, d.style.lineWidth, d.style.lineStyle);
    }
  };
  drawBorder(ty, d.profitColor);
  drawBorder(sy, d.lossColor);
  drawBorder(ey, d.style.lineColor);

  if (metrics && enh.tpLevels && enh.tpLevels.length > 1) {
    for (const lvl of metrics.multiTp.levels) {
      const ly = proj.yOf(lvl.price, d.paneId);
      if (ly == null) continue;
      strokeLine(ctx2d, x1, ly, x2, ly, withAlpha(d.profitColor, 0.8), 1, 'dashed');
      if (shouldShowLabels) {
        ctx2d.save();
        ctx2d.font = `600 10px ${theme.fontFamily}`;
        ctx2d.fillStyle = d.text?.color ?? theme.textColor;
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'bottom';
        ctx2d.fillText(
          `${lvl.label} (${lvl.closePercent}%) · +${formatDistanceValue(lvl.distanceUnits, metrics.spec.distanceUnit)}`,
          x1 + 6,
          ly - 2
        );
        ctx2d.restore();
      }
    }
  }

  if (
    sim.state !== 'inactive' &&
    Math.abs(sim.effectiveStopPrice - prices.stop) > 1e-9
  ) {
    const effY = proj.yOf(sim.effectiveStopPrice, d.paneId);
    if (effY != null) {
      const beColor = '#f59e0b';
      strokeLine(ctx2d, x1, effY, x2, effY, beColor, 1, 'dashed');
      if (shouldShowLabels) {
        ctx2d.save();
        ctx2d.font = `600 10px ${theme.fontFamily}`;
        ctx2d.fillStyle = beColor;
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'bottom';
        ctx2d.fillText(
          sim.trailingStopPrice !== null ? 'TSL' : 'BE',
          x1 + 6,
          effY - 2
        );
        ctx2d.restore();
      }
    }
  }

  // Y-axis price tags are now rendered directly on the price scale in velaCanvasSettings.ts

function drawTextBadge(
  ctx2d: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  bgColor: string,
  textColor: string,
  font: string
): void {
  ctx2d.save();
  ctx2d.font = font;
  const tw = ctx2d.measureText(text).width;
  const padX = 7;
  const h = 18;
  const w = tw + padX * 2;
  ctx2d.fillStyle = bgColor;
  ctx2d.beginPath();
  ctx2d.roundRect(cx - w / 2, cy - h / 2, w, h, 4);
  ctx2d.fill();
  ctx2d.fillStyle = textColor;
  ctx2d.textAlign = 'center';
  ctx2d.textBaseline = 'middle';
  ctx2d.fillText(text, cx, cy);
  ctx2d.restore();
}

  // 5. Text readouts (Clean 3-badge V1 layout: TP on ty, SL on sy, R:R + Lot Size on ey)
  // Individual header/target/stop toggles were replaced by the single auto-show/hide control.
  if (shouldShowLabels && metrics) {
    const fs =
      d.text?.size === 'tiny'
        ? 10
        : d.text?.size === 'small'
          ? 10.5
          : d.text?.size === 'large'
            ? 13
            : d.text?.size === 'huge'
              ? 15
              : 11;

    const cx = x1 + w / 2;
    const statusSuffix =
      sim.state === 'exited_tp'
        ? ` · TP +${formatMoneyCompact(Math.abs(sim.totalR) * metrics.sizing.riskAmount, enh.accountCurrency)}`
        : sim.state === 'exited_be'
          ? ` · BE ${sim.totalR >= 0 ? '+' : '-'}${formatMoneyCompact(Math.abs(sim.totalR) * metrics.sizing.riskAmount, enh.accountCurrency)}`
          : sim.state === 'exited_sl'
            ? ` · SL -${formatMoneyCompact(Math.abs(sim.totalR) * metrics.sizing.riskAmount, enh.accountCurrency)}`
            : sim.state === 'active'
              ? ` · ${sim.totalR >= 0 ? '+' : '-'}${formatMoneyCompact(Math.abs(sim.totalR) * metrics.sizing.riskAmount, enh.accountCurrency)}`
              : '';

    const effectiveRR =
      enh.tpLevels && enh.tpLevels.length > 0
        ? metrics.multiTp.weightedRR
        : metrics.distances.rrRatio;

    const badgeTextColor = d.text?.color && d.text.color !== theme.textColor ? d.text.color : '#ffffff';
    const headerFont = `600 ${fs}px ${theme.fontFamily}`;
    const subFont = `600 ${Math.max(10, fs - 0.5)}px ${theme.fontFamily}`;

    const estMark = metrics.sizing.isConversionEstimated ? '~' : '';
    const sizePart = d.showLossSize ? ` · ${estMark}${metrics.sizing.displaySizeLabel}` : '';
    const headerText = `${d.directionLabel()} · R:R ${effectiveRR.toFixed(2)}${sizePart}${statusSuffix}`;
    drawTextBadge(
      ctx2d,
      cx,
      ey,
      headerText,
      '#455a64',
      badgeTextColor,
      headerFont
    );

    {
      const distStr = enh.showPips
        ? `${formatDistanceValue(metrics.distances.targetDistanceUnits, metrics.distances.distanceUnit)} `
        : '';
      const targetProfit =
        enh.tpLevels && enh.tpLevels.length > 0
          ? metrics.multiTp.combinedProjectedProfit
          : metrics.sizing.projectedProfit;
      const profitStr = formatMoneyCompact(targetProfit, enh.accountCurrency);
      const priceSuffix = d.showPrices
        ? ` @ ${formatPriceBySpec(prices.target, metrics.spec)}`
        : '';
      drawTextBadge(
        ctx2d,
        cx,
        ty,
        `TP: +${distStr}(+${metrics.distances.rewardPctOfPrice.toFixed(2)}%) · +${profitStr}${priceSuffix}`,
        withAlpha(d.profitColor || '#089981', 0.95),
        badgeTextColor,
        subFont
      );
    }

    {
      const distStr = enh.showPips
        ? `${formatDistanceValue(metrics.distances.stopDistanceUnits, metrics.distances.distanceUnit)} `
        : '';
      const lossPart = d.showLossSize
        ? ` · -${formatMoneyCompact(metrics.sizing.projectedLoss, enh.accountCurrency)}`
        : '';
      const priceSuffix = d.showPrices
        ? ` @ ${formatPriceBySpec(prices.stop, metrics.spec)}`
        : '';
      drawTextBadge(
        ctx2d,
        cx,
        sy,
        `SL: -${distStr}(-${metrics.distances.riskPctOfPrice.toFixed(2)}%)${lossPart}${priceSuffix}`,
        withAlpha(d.lossColor || '#f23645', 0.95),
        badgeTextColor,
        subFont
      );
    }
  }
}
