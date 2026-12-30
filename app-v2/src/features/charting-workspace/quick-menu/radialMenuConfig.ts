export type RadialMenuTrigger = 'left_hold' | 'middle_hold' | 'right_hold' | 'none';
export type RadialKeyTrigger = 'Space' | 'Backquote' | 'Tab' | 'none';

export type RadialCategoryId =
  | 'timeframes'
  | 'favTools'
  | 'symbols'
  | 'panels'
  | 'replay'
  | 'drawings'
  | 'actions';

export interface RadialCategoryConfig {
  readonly id: RadialCategoryId;
  readonly label: string;
  readonly enabled: boolean;
}

export interface RadialMenuConfig {
  readonly enabled: boolean;
  readonly trigger: RadialMenuTrigger;
  readonly keyTrigger: RadialKeyTrigger;
  readonly holdDelayMs: number;
  readonly radiusScale: number; // 0.85 .. 1.25
  readonly opacity: number; // 0.72 .. 0.98
  readonly showLabelsOnRing1: boolean;
  readonly categories: readonly RadialCategoryConfig[];
}

export const RADIAL_CATEGORY_META: Record<
  RadialCategoryId,
  { readonly label: string; readonly description: string }
> = {
  timeframes: { label: 'Timeframes', description: 'Switch chart timeframe (1m–M)' },
  favTools: { label: 'Fav Tools', description: 'Pick from your starred drawing tools' },
  symbols: { label: 'Symbols', description: 'Switch between watchlist symbols' },
  panels: { label: 'Panels', description: 'Watchlist, Object Tree, Settings, Indicators' },
  replay: { label: 'Replay', description: 'Toggle, Play/Pause, Step Forward/Back' },
  drawings: { label: 'Drawings', description: 'Magnet, Stay, Lock, Hide, Undo, Redo' },
  actions: { label: 'Actions', description: 'Reset View, Refresh, Screenshot' },
};

export function getDefaultRadialMenuConfig(): RadialMenuConfig {
  return {
    enabled: true,
    trigger: 'left_hold',
    keyTrigger: 'Space',
    holdDelayMs: 450,
    radiusScale: 1.0,
    opacity: 0.94,
    showLabelsOnRing1: false,
    categories: [
      { id: 'timeframes', label: 'Timeframes', enabled: true },
      { id: 'favTools', label: 'Fav Tools', enabled: true },
      { id: 'symbols', label: 'Symbols', enabled: true },
      { id: 'panels', label: 'Panels', enabled: true },
      { id: 'replay', label: 'Replay', enabled: true },
      { id: 'drawings', label: 'Drawings', enabled: true },
      { id: 'actions', label: 'Actions', enabled: true },
    ],
  };
}

const STORAGE_KEY = 'fx_v2_radial_menu_config_v1';
const listeners = new Set<() => void>();

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function loadRadialMenuConfig(): RadialMenuConfig {
  const defaults = getDefaultRadialMenuConfig();
  const storage = getStorage();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<RadialMenuConfig>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const trigger: RadialMenuTrigger =
      parsed.trigger === 'middle_hold' ||
      parsed.trigger === 'right_hold' ||
      parsed.trigger === 'left_hold' ||
      parsed.trigger === 'none'
        ? parsed.trigger
        : defaults.trigger;

    const keyTrigger: RadialKeyTrigger =
      parsed.keyTrigger === 'Space' ||
      parsed.keyTrigger === 'Backquote' ||
      parsed.keyTrigger === 'Tab' ||
      parsed.keyTrigger === 'none'
        ? parsed.keyTrigger
        : defaults.keyTrigger;

    const holdDelayMs =
      typeof parsed.holdDelayMs === 'number' && Number.isFinite(parsed.holdDelayMs)
        ? Math.max(200, Math.min(1000, Math.round(parsed.holdDelayMs)))
        : defaults.holdDelayMs;

    const radiusScale =
      typeof parsed.radiusScale === 'number' && Number.isFinite(parsed.radiusScale)
        ? Math.max(0.85, Math.min(1.25, Number(parsed.radiusScale.toFixed(2))))
        : defaults.radiusScale;

    const opacity =
      typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity)
        ? Math.max(0.72, Math.min(0.98, Number(parsed.opacity.toFixed(2))))
        : defaults.opacity;

    // Reconcile categories preserving saved order & enabled state while ensuring all known IDs exist.
    const validIds = new Set<RadialCategoryId>(Object.keys(RADIAL_CATEGORY_META) as RadialCategoryId[]);
    const seen = new Set<RadialCategoryId>();
    const categories: RadialCategoryConfig[] = [];
    if (Array.isArray(parsed.categories)) {
      for (const item of parsed.categories) {
        if (!item || typeof item.id !== 'string' || !validIds.has(item.id as RadialCategoryId)) continue;
        const catId = item.id as RadialCategoryId;
        if (seen.has(catId)) continue;
        seen.add(catId);
        categories.push({
          id: catId,
          label: RADIAL_CATEGORY_META[catId].label,
          enabled: item.enabled !== false,
        });
      }
    }
    for (const def of defaults.categories) {
      if (!seen.has(def.id)) {
        categories.push(def);
      }
    }

    return {
      enabled: parsed.enabled !== false,
      trigger,
      keyTrigger,
      holdDelayMs,
      radiusScale,
      opacity,
      showLabelsOnRing1: Boolean(parsed.showLabelsOnRing1),
      categories,
    };
  } catch {
    return defaults;
  }
}

export function saveRadialMenuConfig(config: RadialMenuConfig): void {
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      /* ignore */
    }
  }
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* ignore */
    }
  }
}

export function subscribeRadialMenuConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ── Pure Polar / SVG Annular Wedge Geometry Helpers ──────────────────────

export function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number
): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

/**
 * Generates an SVG path for an annular ring wedge (donut slice) from `startDeg` to `endDeg`
 * where 0° is straight up (12 o'clock) and angles increase clockwise.
 */
export function describeAnnularWedge(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number
): string {
  const span = endDeg - startDeg;
  const clampedSpan = Math.min(359.99, Math.max(0.01, span));
  const safeEnd = startDeg + clampedSpan;
  const largeArc = clampedSpan > 180 ? 1 : 0;

  const pOuterStart = polarToCartesian(cx, cy, outerRadius, startDeg);
  const pOuterEnd = polarToCartesian(cx, cy, outerRadius, safeEnd);
  const pInnerEnd = polarToCartesian(cx, cy, innerRadius, safeEnd);
  const pInnerStart = polarToCartesian(cx, cy, innerRadius, startDeg);

  return [
    `M ${pOuterStart.x.toFixed(2)} ${pOuterStart.y.toFixed(2)}`,
    `A ${outerRadius.toFixed(2)} ${outerRadius.toFixed(2)} 0 ${largeArc} 1 ${pOuterEnd.x.toFixed(2)} ${pOuterEnd.y.toFixed(2)}`,
    `L ${pInnerEnd.x.toFixed(2)} ${pInnerEnd.y.toFixed(2)}`,
    `A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 ${largeArc} 0 ${pInnerStart.x.toFixed(2)} ${pInnerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * Generates an SVG path for a softly rounded, gapped annular wedge segment
 * matching modern floating radial menus.
 */
export function describeRoundedAnnularWedge(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number,
  gapPx: number = 4,
  cornerPx: number = 8
): string {
  const spanDeg = Math.min(359.99, Math.max(1, endDeg - startDeg));
  const halfOuterGapDeg = ((gapPx / 2) / Math.max(1, outerRadius)) * (180 / Math.PI);
  const halfInnerGapDeg = ((gapPx / 2) / Math.max(1, innerRadius)) * (180 / Math.PI);

  const oStart = startDeg + halfOuterGapDeg;
  const oEnd = startDeg + spanDeg - halfOuterGapDeg;
  const iStart = startDeg + halfInnerGapDeg;
  const iEnd = startDeg + spanDeg - halfInnerGapDeg;

  if (oEnd <= oStart + 0.5 || iEnd <= iStart + 0.5) {
    return describeAnnularWedge(cx, cy, innerRadius, outerRadius, startDeg, endDeg);
  }

  const maxCorner = Math.min(
    cornerPx,
    (outerRadius - innerRadius) * 0.4,
    ((oEnd - oStart) * Math.PI / 180) * outerRadius * 0.3,
    ((iEnd - iStart) * Math.PI / 180) * innerRadius * 0.3
  );
  const rC = Math.max(1, maxCorner);

  const oCornerDeg = (rC / outerRadius) * (180 / Math.PI);
  const iCornerDeg = (rC / innerRadius) * (180 / Math.PI);

  const pOStartA = polarToCartesian(cx, cy, outerRadius - rC, oStart);
  const pOStartQ = polarToCartesian(cx, cy, outerRadius, oStart);
  const pOStartB = polarToCartesian(cx, cy, outerRadius, oStart + oCornerDeg);

  const pOEndA = polarToCartesian(cx, cy, outerRadius, oEnd - oCornerDeg);
  const pOEndQ = polarToCartesian(cx, cy, outerRadius, oEnd);
  const pOEndB = polarToCartesian(cx, cy, outerRadius - rC, oEnd);

  const pIEndA = polarToCartesian(cx, cy, innerRadius + rC, iEnd);
  const pIEndQ = polarToCartesian(cx, cy, innerRadius, iEnd);
  const pIEndB = polarToCartesian(cx, cy, innerRadius, iEnd - iCornerDeg);

  const pIStartA = polarToCartesian(cx, cy, innerRadius, iStart + iCornerDeg);
  const pIStartQ = polarToCartesian(cx, cy, innerRadius, iStart);
  const pIStartB = polarToCartesian(cx, cy, innerRadius + rC, iStart);

  const outerLargeArc = oEnd - oStart - 2 * oCornerDeg > 180 ? 1 : 0;
  const innerLargeArc = iEnd - iStart - 2 * iCornerDeg > 180 ? 1 : 0;

  return [
    `M ${pOStartA.x.toFixed(2)} ${pOStartA.y.toFixed(2)}`,
    `Q ${pOStartQ.x.toFixed(2)} ${pOStartQ.y.toFixed(2)} ${pOStartB.x.toFixed(2)} ${pOStartB.y.toFixed(2)}`,
    `A ${outerRadius.toFixed(2)} ${outerRadius.toFixed(2)} 0 ${outerLargeArc} 1 ${pOEndA.x.toFixed(2)} ${pOEndA.y.toFixed(2)}`,
    `Q ${pOEndQ.x.toFixed(2)} ${pOEndQ.y.toFixed(2)} ${pOEndB.x.toFixed(2)} ${pOEndB.y.toFixed(2)}`,
    `L ${pIEndA.x.toFixed(2)} ${pIEndA.y.toFixed(2)}`,
    `Q ${pIEndQ.x.toFixed(2)} ${pIEndQ.y.toFixed(2)} ${pIEndB.x.toFixed(2)} ${pIEndB.y.toFixed(2)}`,
    `A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 ${innerLargeArc} 0 ${pIStartA.x.toFixed(2)} ${pIStartA.y.toFixed(2)}`,
    `Q ${pIStartQ.x.toFixed(2)} ${pIStartQ.y.toFixed(2)} ${pIStartB.x.toFixed(2)} ${pIStartB.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * Generates a single SVG arc path (used for the crisp outer highlight indicator on the active slice).
 */
export function describeOuterArc(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number
): string {
  const span = Math.min(359.99, Math.max(0.01, endDeg - startDeg));
  const safeEnd = startDeg + span;
  const largeArc = span > 180 ? 1 : 0;
  const pStart = polarToCartesian(cx, cy, radius, startDeg);
  const pEnd = polarToCartesian(cx, cy, radius, safeEnd);
  return `M ${pStart.x.toFixed(2)} ${pStart.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${pEnd.x.toFixed(2)} ${pEnd.y.toFixed(2)}`;
}

/**
 * Normalizes an angle difference to the range [-180, 180).
 */
export function normalizeAngleDeg(angle: number): number {
  let a = angle % 360;
  if (a < 0) a += 360;
  return a;
}

/**
 * Returns angle in degrees [0, 360) where 0° is 12 o'clock (clockwise) and radial distance from `(cx, cy)`.
 */
export function pointerToPolar(
  px: number,
  py: number,
  cx: number,
  cy: number
): { distance: number; angleDeg: number } {
  const dx = px - cx;
  const dy = py - cy;
  const distance = Math.hypot(dx, dy);
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  return {
    distance,
    angleDeg: normalizeAngleDeg(rawDeg),
  };
}

/**
 * Checks whether `angleDeg` falls inside the clockwise angular interval `[startDeg, endDeg)`.
 */
export function isAngleInArc(angleDeg: number, startDeg: number, endDeg: number): boolean {
  const a = normalizeAngleDeg(angleDeg);
  const s = normalizeAngleDeg(startDeg);
  const span = Math.min(360, Math.max(0, endDeg - startDeg));
  if (span >= 360) return true;
  const offset = normalizeAngleDeg(a - s);
  return offset >= 0 && offset < span;
}

/**
 * Computes evenly distributed angular slots for `count` Ring 1 wedges centered at 12 o'clock.
 */
export function computeRing1Slices(count: number): Array<{ startDeg: number; endDeg: number; midDeg: number }> {
  if (count <= 0) return [];
  const step = 360 / count;
  const slices: Array<{ startDeg: number; endDeg: number; midDeg: number }> = [];
  for (let i = 0; i < count; i++) {
    const startDeg = normalizeAngleDeg(i * step - step / 2);
    const endDeg = startDeg + step;
    const midDeg = normalizeAngleDeg(startDeg + step / 2);
    slices.push({ startDeg, endDeg, midDeg });
  }
  return slices;
}

/**
 * Computes a centered fan arc for Ring 2 / Ring 3 child slices around `parentMidDeg`.
 * Limits angular span per child so labels remain readable even with few or many items.
 */
export function computeChildArcSlices(
  count: number,
  parentMidDeg: number,
  perSliceDeg: number = 28,
  maxTotalDeg: number = 210
): Array<{ startDeg: number; endDeg: number; midDeg: number }> {
  if (count <= 0) return [];
  const step = Math.min(perSliceDeg, maxTotalDeg / count);
  const totalSpan = step * count;
  const firstStart = parentMidDeg - totalSpan / 2;
  const slices: Array<{ startDeg: number; endDeg: number; midDeg: number }> = [];
  for (let i = 0; i < count; i++) {
    const startDeg = firstStart + i * step;
    const endDeg = startDeg + step;
    const midDeg = startDeg + step / 2;
    slices.push({
      startDeg,
      endDeg,
      midDeg,
    });
  }
  return slices;
}

/**
 * Clamps the radial menu center `(x, y)` so the full menu fits cleanly inside the viewport.
 */
export function clampRadialCenter(
  x: number,
  y: number,
  maxRadius: number,
  viewportW: number,
  viewportH: number
): { x: number; y: number } {
  const pad = 12;
  const minX = Math.min(viewportW / 2, maxRadius + pad);
  const maxX = Math.max(viewportW / 2, viewportW - maxRadius - pad);
  const minY = Math.min(viewportH / 2, maxRadius + pad + 28); // leave room for titlebar
  const maxY = Math.max(viewportH / 2, viewportH - maxRadius - pad);
  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y)),
  };
}
