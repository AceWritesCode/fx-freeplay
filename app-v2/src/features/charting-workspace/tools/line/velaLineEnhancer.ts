import { createDrawing, drawingTypes, registerDrawingType } from '@luxalgo/vela';

export type LineTextPlace = 'start' | 'middle' | 'end';
export type LineTextSide = 'above' | 'on' | 'below';

export interface LineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface LineLabelGeometry {
  anchorX: number;
  anchorY: number;
  angle: number;
  align: CanvasTextAlign;
  firstLineY: number;
  lineHeight: number;
  renderedLine: LineSegment;
  gapStartDist: number;
  gapEndDist: number;
}

export interface ComputeLineLabelParams {
  type: string;
  pts: Array<[number, number]>;
  extend?: 'none' | 'left' | 'right' | 'both';
  width: number;
  height: number;
  place?: string | null;
  side?: string | null;
  fontSize: number;
  lineCount: number;
  lineWidth?: number;
  textWidth: number;
}

export const ENHANCED_LINE_TYPES = new Set<string>([
  'trendline',
  'arrow',
  'ray',
  'extendedline',
  'hline',
  'hray',
  'infoline',
  'trendangle',
]);

export const SPLIT_LINE_TYPES = new Set<string>([
  'trendline',
  'arrow',
  'ray',
  'extendedline',
  'hline',
  'hray',
]);

export const LINE_TEXT_ANCHOR_OFFSET = 7.5;
export const LINE_TEXT_VERTICAL_GAP = 3;
export const LINE_TEXT_GAP_PAD = 3;
export const ANCHOR_HANDLE_RADIUS = 4.5;
export const ANCHOR_HANDLE_FILL = '#ffffff';
export const ANCHOR_HANDLE_BORDER = '#2196F3';
export const LINE_PLACEHOLDER_TEXT = '+ Add text';
export const LINE_PLACEHOLDER_COLOR = 'rgba(132, 142, 156, 0.85)';
export const DEFAULT_LINE_WIDTH = 1;

let trendLineProtoPatched = false;
let lineDefaultsPatched = false;
let painterProtoPatched = false;
let linePanelProtoPatched = false;
let lineLayerProtoPatched = false;

export function lineFontSize(size?: string | null): number {
  switch (size) {
    case 'tiny':
      return 10;
    case 'small':
      return 12;
    case 'large':
      return 18;
    case 'huge':
      return 28;
    case 'normal':
    default:
      return 14;
  }
}

export function lineTextLineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.2);
}

export function uprightAngle(x1: number, y1: number, x2: number, y2: number): number {
  let a = Math.atan2(y2 - y1, x2 - x1);
  if (a > Math.PI / 2) a -= Math.PI;
  if (a < -Math.PI / 2) a += Math.PI;
  return a;
}

export function resolveLineTextPlace(type: string, place?: string | null): LineTextPlace {
  if (place === 'start' || place === 'middle' || place === 'end') {
    return place;
  }
  return type === 'hline' || type === 'hray' ? 'start' : 'middle';
}

export function resolveLineTextSide(side?: string | null): LineTextSide {
  if (side === 'above' || side === 'on' || side === 'below') {
    return side;
  }
  return 'above';
}

export function extendLineEndpoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  extend: 'none' | 'left' | 'right' | 'both',
  width: number,
  height: number
): LineSegment {
  if (extend === 'none') {
    return { x1, y1, x2, y2 };
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const left = extend === 'left' || extend === 'both';
  const right = extend === 'right' || extend === 'both';

  if (Math.abs(dx) < 1e-6) {
    if (left && right) {
      return { x1, y1: 0, x2, y2: height };
    }
    const downward = y2 >= y1;
    if (right) {
      return { x1, y1, x2, y2: downward ? height : 0 };
    }
    return { x1, y1: downward ? 0 : height, x2, y2 };
  }

  const slope = dy / dx;
  const atX = (tx: number) => y1 + slope * (tx - x1);
  const rx1 = dx > 0 ? 0 : width;
  const rx2 = dx > 0 ? width : 0;

  return {
    x1: left ? rx1 : x1,
    y1: left ? atX(rx1) : y1,
    x2: right ? rx2 : x2,
    y2: right ? atX(rx2) : y2,
  };
}

/**
 * Splits a rendered line segment around a 1D gap `[gapStartDist, gapEndDist]`
 * measured from `(line.x1, line.y1)` toward `(line.x2, line.y2)`.
 */
export function splitLineAroundGap(
  line: LineSegment,
  gapStartDist: number,
  gapEndDist: number
): LineSegment[] {
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) {
    return [line];
  }

  const start = Math.max(0, Math.min(len, gapStartDist));
  const end = Math.max(0, Math.min(len, gapEndDist));
  if (end <= start) {
    return [line];
  }

  const ux = dx / len;
  const uy = dy / len;
  const segments: LineSegment[] = [];

  if (start > 0.5) {
    segments.push({
      x1: line.x1,
      y1: line.y1,
      x2: line.x1 + ux * start,
      y2: line.y1 + uy * start,
    });
  }
  if (end < len - 0.5) {
    segments.push({
      x1: line.x1 + ux * end,
      y1: line.y1 + uy * end,
      x2: line.x2,
      y2: line.y2,
    });
  }

  return segments;
}

/**
 * Computes exact text anchor, rotation, tight vertical baseline offset (for `textBaseline = 'middle'`),
 * rendered line segment, and text-gap interval for Vela line tools.
 */
export function computeLineLabelGeometry(params: ComputeLineLabelParams): LineLabelGeometry | null {
  const {
    type,
    pts,
    extend = 'none',
    width,
    height,
    fontSize,
    lineCount,
    lineWidth = 1,
    textWidth,
  } = params;

  if (!ENHANCED_LINE_TYPES.has(type) || pts.length === 0) {
    return null;
  }

  const place = resolveLineTextPlace(type, params.place);
  const side = resolveLineTextSide(params.side);
  const lines = Math.max(1, lineCount);
  const lh = lineTextLineHeight(fontSize);
  const halfLw = Math.max(0.5, lineWidth / 2);

  let firstLineY: number;
  if (side === 'on') {
    firstLineY = lines === 1 ? 0 : -((lines - 1) * lh) / 2;
  } else if (side === 'below') {
    firstLineY = halfLw + LINE_TEXT_VERTICAL_GAP + fontSize / 2;
  } else {
    const lastLineY = -(halfLw + LINE_TEXT_VERTICAL_GAP + fontSize / 2);
    firstLineY = lastLineY - (lines - 1) * lh;
  }

  const computeGap = (anchorDist: number): [number, number] => {
    if (side !== 'on' || textWidth <= 0) {
      return [0, 0];
    }
    if (place === 'start') {
      return [anchorDist - LINE_TEXT_GAP_PAD, anchorDist + textWidth + LINE_TEXT_GAP_PAD];
    }
    if (place === 'end') {
      return [anchorDist - textWidth - LINE_TEXT_GAP_PAD, anchorDist + LINE_TEXT_GAP_PAD];
    }
    const half = textWidth / 2 + LINE_TEXT_GAP_PAD;
    return [anchorDist - half, anchorDist + half];
  };

  if (type === 'hline' || type === 'hray') {
    const y = pts[0][1];
    const startX = type === 'hray' ? pts[0][0] : 0;
    const endX = width;
    const renderedLine: LineSegment = { x1: startX, y1: y, x2: endX, y2: y };
    const span = endX - startX;

    let anchorX: number;
    let align: CanvasTextAlign;
    if (span <= LINE_TEXT_ANCHOR_OFFSET * 2 || place === 'middle') {
      anchorX = startX + span / 2;
      align = 'center';
    } else if (place === 'start') {
      anchorX = startX + LINE_TEXT_ANCHOR_OFFSET;
      align = 'left';
    } else {
      anchorX = endX - LINE_TEXT_ANCHOR_OFFSET;
      align = 'right';
    }

    const [gapStartDist, gapEndDist] = computeGap(anchorX - startX);
    return {
      anchorX,
      anchorY: y,
      angle: 0,
      align,
      firstLineY,
      lineHeight: lh,
      renderedLine,
      gapStartDist,
      gapEndDist,
    };
  }

  if (pts.length < 2) {
    return null;
  }

  const [ax, ay] = pts[0];
  const [bx, by] = pts[1];
  const extSeg = extendLineEndpoints(ax, ay, bx, by, extend, width, height);

  // Order endpoints left-to-right (top-to-bottom when vertical) so start=left, end=right consistently
  const swap = ax > bx || (ax === bx && ay > by);
  const pLeftX = swap ? bx : ax;
  const pLeftY = swap ? by : ay;
  const pRightX = swap ? ax : bx;
  const pRightY = swap ? ay : by;

  const renderedLine: LineSegment = swap
    ? { x1: extSeg.x2, y1: extSeg.y2, x2: extSeg.x1, y2: extSeg.y1 }
    : extSeg;

  const segDx = pRightX - pLeftX;
  const segDy = pRightY - pLeftY;
  const segLen = Math.hypot(segDx, segDy);
  const angle = uprightAngle(pLeftX, pLeftY, pRightX, pRightY);

  let anchorX = (pLeftX + pRightX) / 2;
  let anchorY = (pLeftY + pRightY) / 2;
  let align: CanvasTextAlign = 'center';

  if (segLen > LINE_TEXT_ANCHOR_OFFSET * 2) {
    const ux = segDx / segLen;
    const uy = segDy / segLen;
    if (place === 'start') {
      anchorX = pLeftX + ux * LINE_TEXT_ANCHOR_OFFSET;
      anchorY = pLeftY + uy * LINE_TEXT_ANCHOR_OFFSET;
      align = 'left';
    } else if (place === 'end') {
      anchorX = pRightX - ux * LINE_TEXT_ANCHOR_OFFSET;
      anchorY = pRightY - uy * LINE_TEXT_ANCHOR_OFFSET;
      align = 'right';
    }
  }

  // Project anchor onto renderedLine so extended left/right tails stay intact around the text gap
  const rdx = renderedLine.x2 - renderedLine.x1;
  const rdy = renderedLine.y2 - renderedLine.y1;
  const rlen = Math.hypot(rdx, rdy);
  const anchorDist =
    rlen > 1e-4
      ? ((anchorX - renderedLine.x1) * rdx + (anchorY - renderedLine.y1) * rdy) / rlen
      : 0;

  const [gapStartDist, gapEndDist] = computeGap(anchorDist);

  return {
    anchorX,
    anchorY,
    angle,
    align,
    firstLineY,
    lineHeight: lh,
    renderedLine,
    gapStartDist,
    gapEndDist,
  };
}

interface PainterTargetsLike {
  selected?: Set<string>;
  hovered?: string | null;
  dragged?: string | null;
  mutedLabel?: string | null;
}

/**
 * Hit-tests a canvas point against a rotated line label / `+ Add text` placeholder box.
 */
export function hitTestLineLabel(
  px: number,
  py: number,
  geom: LineLabelGeometry,
  maxWidth: number,
  lineCount: number,
  fontSize: number,
  pad = 4
): boolean {
  const dx = px - geom.anchorX;
  const dy = py - geom.anchorY;
  const cos = Math.cos(-geom.angle);
  const sin = Math.sin(-geom.angle);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;

  const w = Math.max(8, maxWidth);
  let left = -w / 2;
  let right = w / 2;
  if (geom.align === 'left') {
    left = 0;
    right = w;
  } else if (geom.align === 'right') {
    left = -w;
    right = 0;
  }

  const lines = Math.max(1, lineCount);
  const top = geom.firstLineY - fontSize / 2;
  const bottom = geom.firstLineY + (lines - 1) * geom.lineHeight + fontSize / 2;

  return lx >= left - pad && lx <= right + pad && ly >= top - pad && ly <= bottom + pad;
}

export function shouldShowLinePlaceholder(
  d: DrawingLike | null | undefined,
  targets?: PainterTargetsLike
): boolean {
  if (!d?.id || !d.type || !ENHANCED_LINE_TYPES.has(d.type)) return false;
  if (d.text?.value && d.text.value.trim() !== '') return false;
  if (targets?.mutedLabel === d.id) return false;
  return Boolean(targets?.selected?.has(d.id) && targets?.hovered === d.id);
}

interface DrawingLike {
  id?: string;
  type?: string;
  locked?: boolean;
  visible?: boolean;
  style?: {
    lineColor?: string;
    lineWidth?: number;
    lineStyle?: string;
    extendLeft?: boolean;
    extendRight?: boolean;
    arrowLeft?: boolean;
    arrowRight?: boolean;
  };
  text?: {
    value?: string;
    color?: string;
    size?: string;
    bold?: boolean;
    italic?: boolean;
    place?: string;
    side?: string;
  };
  extension?: () => 'none' | 'left' | 'right' | 'both';
  handlePoints?: (proj: unknown) => Array<[number, number]>;
  applySettings?: (patch: Record<string, unknown>) => void;
  serialize?: () => unknown;
}

interface ProjectorLike {
  width: number;
  height: number;
}

interface ThemeLike {
  background: string;
  textColor: string;
  fontFamily: string;
}

function getLineExtension(d: DrawingLike): 'none' | 'left' | 'right' | 'both' {
  if (d.type === 'ray') return 'right';
  if (d.type === 'extendedline') return 'both';
  if (d.type === 'trendline') {
    if (typeof d.extension === 'function') return d.extension();
    const l = Boolean(d.style?.extendLeft);
    const r = Boolean(d.style?.extendRight);
    return l && r ? 'both' : l ? 'left' : r ? 'right' : 'none';
  }
  return 'none';
}

function measureDrawingText(
  ctx: CanvasRenderingContext2D,
  d: DrawingLike,
  theme: ThemeLike,
  overrideValue?: string
): { lines: string[]; font: string; fontSize: number; maxWidth: number } | null {
  const value = overrideValue !== undefined ? overrideValue : d.text?.value;
  if (!value || !value.trim()) return null;
  const fs = lineFontSize(d.text?.size);
  const font = `${d.text?.bold ? 'bold ' : ''}${d.text?.italic ? 'italic ' : ''}${fs}px ${theme.fontFamily}`;
  const lines = value.split('\n');
  ctx.save();
  ctx.font = font;
  let maxWidth = 0;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (w > maxWidth) maxWidth = w;
  }
  ctx.restore();
  return { lines, font, fontSize: fs, maxWidth };
}

/**
 * Sets default `lineWidth: 1` for all Vela line tools (`lines` group + `arrow`)
 * and patches `TrendLine.prototype.schema` once to expose `style.arrowLeft`
 * alongside `style.arrowRight`.
 */
export function installVelaLineEnhancements(): void {
  if (!lineDefaultsPatched) {
    try {
      for (const meta of drawingTypes()) {
        if (meta.group === 'lines' || meta.type === 'arrow') {
          registerDrawingType({
            ...meta,
            defaultStyle: {
              ...meta.defaultStyle,
              lineWidth: DEFAULT_LINE_WIDTH,
            },
          });
        }
      }
      lineDefaultsPatched = true;
    } catch {
      // Non-fatal if Vela drawing registry is unavailable
    }
  }

  if (trendLineProtoPatched) return;
  try {
    const sample = createDrawing('trendline', { paneId: 'price' });
    const proto = sample ? Object.getPrototypeOf(sample) : null;
    if (!proto || typeof proto.schema !== 'function') return;

    const origSchema = proto.schema;
    proto.schema = function (this: unknown) {
      const schema = origSchema.call(this);
      if (!schema || !Array.isArray(schema.fields)) return schema;
      const hasArrowLeft = schema.fields.some((f: { path?: string }) => f.path === 'style.arrowLeft');
      if (hasArrowLeft) return schema;

      const fields = schema.fields.map((f: Record<string, unknown>) =>
        f.path === 'style.arrowRight'
          ? { ...f, label: 'Arrow (end)' }
          : f
      );
      const rightIdx = fields.findIndex((f: { path?: string }) => f.path === 'style.arrowRight');
      const arrowLeftField = {
        path: 'style.arrowLeft',
        label: 'Arrow (start)',
        kind: 'boolean',
        group: 'line',
      };
      if (rightIdx >= 0) {
        fields.splice(rightIdx, 0, arrowLeftField);
      } else {
        fields.push(arrowLeftField);
      }
      return { ...schema, fields };
    };
    trendLineProtoPatched = true;
  } catch {
    // Non-fatal if Vela drawing registry is unavailable (e.g., node test environment)
  }
}

interface SettingsBuilderLike {
  live: () => DrawingLike;
  edit: (patch: Record<string, unknown>) => void;
  watch: (fn: () => void) => void;
}

interface SegOption {
  value: string;
  html: string;
}

function makeSettingsRow(label: string, control: HTMLElement): HTMLElement {
  const el = document.createElement('div');
  el.className = 'vela-dsp-row';
  const lab = document.createElement('span');
  lab.className = 'vela-dsp-lab';
  lab.textContent = label;
  lab.title = label;
  el.append(lab, control);
  return el;
}

function installPainterEnhancements(userDrawings: { painter?: Record<string, unknown> }): void {
  if (painterProtoPatched) return;
  const painter = userDrawings.painter;
  if (!painter) return;
  const proto = Object.getPrototypeOf(painter) as {
    paintAll?: (
      ctx: CanvasRenderingContext2D,
      drawings: DrawingLike[],
      proj: ProjectorLike,
      theme: ThemeLike,
      targets?: PainterTargetsLike
    ) => void;
    paintHighlights?: (
      ctx: CanvasRenderingContext2D,
      drawings: DrawingLike[],
      proj: ProjectorLike,
      highlightIds: Set<string>
    ) => void;
    paintOne?: (ctx: CanvasRenderingContext2D, d: DrawingLike, proj: ProjectorLike, theme: ThemeLike) => void;
    paintLabel?: (ctx: CanvasRenderingContext2D, d: DrawingLike, proj: ProjectorLike, theme: ThemeLike) => void;
    paintHandles?: (ctx: CanvasRenderingContext2D, points: Array<[number, number]>) => void;
    paintClipped?: (
      ctx: CanvasRenderingContext2D,
      d: DrawingLike,
      proj: ProjectorLike,
      paint: () => void
    ) => void;
    stroke?: (ctx: CanvasRenderingContext2D, style: DrawingLike['style'], build: () => void) => void;
    paintArrowhead?: (
      ctx: CanvasRenderingContext2D,
      from: [number, number],
      to: [number, number],
      style: DrawingLike['style']
    ) => void;
    targets?: PainterTargetsLike;
    _fxMutedLineLabelId?: string | null;
  };
  if (!proto || typeof proto.paintOne !== 'function' || typeof proto.paintLabel !== 'function') {
    return;
  }

  let lastPaintTheme: ThemeLike | null = null;
  let lastPaintMutedId: string | null = null;
  let lastPaintSelected: Set<string> | null = null;
  let lastPaintHovered: string | null = null;

  const paintLineText = (
    ctx: CanvasRenderingContext2D,
    d: DrawingLike,
    proj: ProjectorLike,
    theme: ThemeLike,
    options: { isPlaceholder: boolean; forceHalo?: boolean }
  ) => {
    if (!d.type) return;
    const pts = d.handlePoints?.(proj) ?? [];
    const measured = measureDrawingText(
      ctx,
      d,
      theme,
      options.isPlaceholder ? LINE_PLACEHOLDER_TEXT : undefined
    );
    if (!measured) return;

    const geom = computeLineLabelGeometry({
      type: d.type,
      pts,
      extend: getLineExtension(d),
      width: proj.width,
      height: proj.height,
      place: d.text?.place,
      side: d.text?.side,
      fontSize: measured.fontSize,
      lineCount: measured.lines.length,
      lineWidth: d.style?.lineWidth ?? 1,
      textWidth: measured.maxWidth,
    });
    if (!geom) return;

    const side = resolveLineTextSide(d.text?.side);
    const shouldHalo = side === 'on' && (options.forceHalo || !SPLIT_LINE_TYPES.has(d.type));

    ctx.save();
    ctx.translate(geom.anchorX, geom.anchorY);
    if (geom.angle !== 0) {
      ctx.rotate(geom.angle);
    }
    ctx.font = measured.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = geom.align;

    if (shouldHalo) {
      // Fill the exact rotated text box with background color so an underlying interleaved
      // line never bleeds through `+ Add text` or `on`-line text on infoline/trendangle.
      const padX = LINE_TEXT_GAP_PAD;
      const padY = 2;
      const w = measured.maxWidth;
      const lines = measured.lines.length;
      const left = geom.align === 'left' ? -padX : geom.align === 'right' ? -w - padX : -w / 2 - padX;
      const top = geom.firstLineY - measured.fontSize / 2 - padY;
      const h = (lines - 1) * geom.lineHeight + measured.fontSize + padY * 2;
      ctx.fillStyle = theme.background;
      ctx.fillRect(left, top, w + padX * 2, h);
    }

    ctx.fillStyle = options.isPlaceholder ? LINE_PLACEHOLDER_COLOR : (d.text?.color ?? theme.textColor);
    measured.lines.forEach((line, i) => {
      ctx.fillText(line, 0, geom.firstLineY + i * geom.lineHeight);
    });
    ctx.restore();
  };

  if (typeof proto.paintAll === 'function') {
    const origPaintAll = proto.paintAll;
    proto.paintAll = function (ctx, drawings, proj, theme, targets) {
      if (theme) lastPaintTheme = theme;
      lastPaintMutedId = targets?.mutedLabel ?? null;
      lastPaintSelected = targets?.selected ?? null;
      lastPaintHovered = targets?.hovered ?? null;
      return origPaintAll.call(this, ctx, drawings, proj, theme, targets);
    };
  }

  // Vela paints interleaved drawings (behind candles) with empty targets into sliceCache,
  // so hovered+selected `+ Add text` placeholders must also be drawn on the top highlight layer.
  if (typeof proto.paintHighlights === 'function') {
    const origPaintHighlights = proto.paintHighlights;
    proto.paintHighlights = function (ctx, drawings, proj, highlightIds) {
      origPaintHighlights.call(this, ctx, drawings, proj, highlightIds);
      if (!highlightIds || highlightIds.size === 0 || !lastPaintTheme) return;
      const targets: PainterTargetsLike = {
        selected: lastPaintSelected ?? undefined,
        hovered: lastPaintHovered,
        mutedLabel: this._fxMutedLineLabelId ?? lastPaintMutedId,
      };
      for (const d of drawings) {
        if (!d?.visible || !d.id || !highlightIds.has(d.id)) continue;
        if (!shouldShowLinePlaceholder(d, targets)) continue;
        const drawPlaceholder = () =>
          paintLineText(ctx, d, proj, lastPaintTheme!, { isPlaceholder: true, forceHalo: true });
        if (typeof this.paintClipped === 'function') {
          this.paintClipped(ctx, d, proj, drawPlaceholder);
        } else {
          drawPlaceholder();
        }
      }
    };
  }

  // Render anchor handles with solid white fill and blue outline for every drawing tool.
  if (typeof proto.paintHandles === 'function') {
    proto.paintHandles = function (ctx, points) {
      if (!Array.isArray(points) || points.length === 0) return;
      ctx.save();
      ctx.setLineDash([]);
      ctx.lineWidth = 1.5;
      ctx.fillStyle = ANCHOR_HANDLE_FILL;
      ctx.strokeStyle = ANCHOR_HANDLE_BORDER;
      for (const [x, y] of points) {
        ctx.beginPath();
        ctx.arc(x, y, ANCHOR_HANDLE_RADIUS, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    };
  }

  const origPaintOne = proto.paintOne;
  const origPaintLabel = proto.paintLabel;

  proto.paintLabel = function (ctx, d, proj, theme) {
    if (!d?.type || !ENHANCED_LINE_TYPES.has(d.type)) {
      return origPaintLabel.call(this, ctx, d, proj, theme);
    }
    if (d.id === this.targets?.mutedLabel || d.id === this._fxMutedLineLabelId) return;
    const hasActualText = Boolean(d.text?.value && d.text.value.trim() !== '');
    const isPlaceholder = !hasActualText && shouldShowLinePlaceholder(d, this.targets);
    if (!hasActualText && !isPlaceholder) return;
    paintLineText(ctx, d, proj, theme, { isPlaceholder });
  };

  proto.paintOne = function (ctx, d, proj, theme) {
    const strokeFn = this.stroke;
    const isMuted = d.id === this.targets?.mutedLabel || d.id === this._fxMutedLineLabelId;
    const hasActualText = Boolean(d.text?.value && d.text.value.trim() !== '');
    const isPlaceholder = !hasActualText && !isMuted && shouldShowLinePlaceholder(d, this.targets);
    // Keep the line split around the active text/placeholder while editing so the line never shows through.
    const measureTextOverride = isMuted
      ? (hasActualText ? d.text?.value : LINE_PLACEHOLDER_TEXT)
      : (isPlaceholder ? LINE_PLACEHOLDER_TEXT : undefined);
    const canSplit =
      Boolean(d?.type) &&
      SPLIT_LINE_TYPES.has(d.type!) &&
      resolveLineTextSide(d.text?.side) === 'on' &&
      (hasActualText || isPlaceholder || isMuted) &&
      typeof strokeFn === 'function';

    if (!canSplit || !strokeFn) {
      return origPaintOne.call(this, ctx, d, proj, theme);
    }

    const pts = d.handlePoints?.(proj) ?? [];
    const measured = measureDrawingText(ctx, d, theme, measureTextOverride);
    if (!measured) {
      return origPaintOne.call(this, ctx, d, proj, theme);
    }

    const geom = computeLineLabelGeometry({
      type: d.type!,
      pts,
      extend: getLineExtension(d),
      width: proj.width,
      height: proj.height,
      place: d.text?.place,
      side: d.text?.side,
      fontSize: measured.fontSize,
      lineCount: measured.lines.length,
      lineWidth: d.style?.lineWidth ?? 1,
      textWidth: measured.maxWidth,
    });
    if (!geom) {
      return origPaintOne.call(this, ctx, d, proj, theme);
    }

    const segments = splitLineAroundGap(geom.renderedLine, geom.gapStartDist, geom.gapEndDist);
    if (segments.length > 0) {
      strokeFn.call(this, ctx, d.style, () => {
        for (const seg of segments) {
          ctx.moveTo(seg.x1, seg.y1);
          ctx.lineTo(seg.x2, seg.y2);
        }
      });
    }

    if ((d.type === 'trendline' || d.type === 'arrow') && pts.length >= 2 && typeof this.paintArrowhead === 'function') {
      if (d.style?.arrowRight) this.paintArrowhead(ctx, pts[0], pts[1], d.style);
      if (d.style?.arrowLeft) this.paintArrowhead(ctx, pts[1], pts[0], d.style);
    }

    this.paintLabel?.(ctx, d, proj, theme);
  };

  painterProtoPatched = true;
}

function installLinePanelEnhancements(userDrawings: { popup?: { panel?: object } }): void {
  if (linePanelProtoPatched) return;
  const panel = userDrawings.popup?.panel;
  if (!panel) return;

  const panelProto = Object.getPrototypeOf(panel) as {
    textFold?: (b: SettingsBuilderLike, has: (path: string) => boolean) => unknown;
    seg?: (
      b: SettingsBuilderLike,
      label: string,
      options: SegOption[],
      read: () => string,
      pick: (v: string) => void,
      full?: boolean
    ) => HTMLElement;
    fold?: (
      b: SettingsBuilderLike,
      key: string,
      title: string,
      summary: () => string,
      buildBody: () => HTMLElement[]
    ) => unknown;
  };

  if (
    !panelProto ||
    typeof panelProto.textFold !== 'function' ||
    typeof panelProto.seg !== 'function' ||
    typeof panelProto.fold !== 'function'
  ) {
    return;
  }

  const origTextFold = panelProto.textFold;
  const origSeg = panelProto.seg;
  const origFold = panelProto.fold;

  panelProto.textFold = function (this: typeof panelProto, b, has) {
    const drawingType = b.live()?.type ?? '';
    if (!ENHANCED_LINE_TYPES.has(drawingType) || !has('text.value')) {
      return origTextFold.call(this, b, has);
    }

    let injectedSide = false;
    const wrappedSeg: typeof origSeg = function (
      this: typeof panelProto,
      sb,
      label,
      options,
      read,
      pick,
      full
    ) {
      const isSideControl =
        Array.isArray(options) &&
        options.some((o) => o.value === 'above') &&
        options.some((o) => o.value === 'below') &&
        !options.some((o) => o.value === 'on');
      if (isSideControl) {
        injectedSide = true;
        const above = options.find((o) => o.value === 'above')!;
        const below = options.find((o) => o.value === 'below')!;
        const nextOptions: SegOption[] = [above, { value: 'on', html: 'On' }, below];
        return origSeg.call(
          this,
          sb,
          label,
          nextOptions,
          () => resolveLineTextSide(read()),
          pick,
          full
        );
      }
      return origSeg.call(this, sb, label, options, read, pick, full);
    };

    const wrappedFold: typeof origFold = function (
      this: typeof panelProto,
      fb,
      key,
      title,
      summary,
      buildBody
    ) {
      return origFold.call(this, fb, key, title, summary, () => {
        const prevSeg = this.seg;
        this.seg = wrappedSeg;
        let rows: HTMLElement[];
        try {
          rows = buildBody();
        } finally {
          this.seg = prevSeg;
        }

        // Vela omits Place/Side rows for `hline`, `hray`, and `arrow` — add them cleanly.
        if (!injectedSide) {
          const words = () => fb.live().text?.value?.trim() ?? '';
          const placeRow = makeSettingsRow(
            'Place',
            origSeg.call(
              this,
              fb,
              'Position along the line',
              [
                { value: 'start', html: 'Start' },
                { value: 'middle', html: 'Middle' },
                { value: 'end', html: 'End' },
              ],
              () => resolveLineTextPlace(fb.live().type ?? '', fb.live().text?.place),
              (v) => fb.edit({ 'text.place': v }),
              true
            )
          );
          const sideRow = makeSettingsRow(
            'Side',
            origSeg.call(
              this,
              fb,
              'Side of the line',
              [
                { value: 'above', html: 'Above' },
                { value: 'on', html: 'On' },
                { value: 'below', html: 'Below' },
              ],
              () => resolveLineTextSide(fb.live().text?.side),
              (v) => fb.edit({ 'text.side': v }),
              true
            )
          );
          fb.watch(() => {
            const hidden = words() === '';
            placeRow.hidden = hidden;
            sideRow.hidden = hidden;
          });
          rows.push(placeRow, sideRow);
        }
        return rows;
      });
    };

    const prevFold = this.fold;
    this.fold = wrappedFold;
    try {
      return origTextFold.call(this, b, has);
    } finally {
      this.fold = prevFold;
    }
  };

  linePanelProtoPatched = true;
}

interface LineInlineEditorState {
  el: HTMLTextAreaElement;
  id: string;
  initial: string;
  stored: string;
  openedAt: number;
}

interface DrawingLayerLike {
  painter?: { _fxMutedLineLabelId?: string | null };
  popup?: { panel?: object; contains?: (target: EventTarget | null) => boolean };
  ctx?: CanvasRenderingContext2D | null;
  overlayHost?: HTMLElement | null;
  activeTool?: string | null;
  eraserMode?: boolean;
  measureMode?: boolean;
  hoveredId?: string | null;
  selectedIds?: Set<string>;
  drawings?: DrawingLike[];
  deps?: {
    projector?: () => ProjectorLike;
    theme?: () => ThemeLike;
  };
  interaction?: {
    isPlacing?: () => boolean;
    isDragging?: () => boolean;
  };
  onScreen?: () => DrawingLike[];
  render?: () => void;
  invalidateSlices?: () => void;
  prepareSlices?: (...args: unknown[]) => unknown;
  emit?: (event: { kind: string; doc?: unknown }) => void;
  claim?: (x: number, y: number) => boolean;
  updateHover?: (x: number, y: number, mod?: boolean) => void;
  cursorAt?: (x: number, y: number) => string | null;
  pointerDown?: (x: number, y: number, snap?: string, shift?: boolean, mod?: boolean) => void;
  pointerUp?: (x: number, y: number, snap?: string) => void;
}

const activeLineEditors = new WeakMap<object, LineInlineEditorState>();
const swallowNextPointerUp = new WeakSet<object>();

/**
 * Finds a selected + hovered enhanced line whose label (either `+ Add text` placeholder
 * or existing saved text) contains `(x, y)`.
 */
function findEditableLineLabelAt(
  layer: DrawingLayerLike,
  x: number,
  y: number,
  extraHoveredId?: string | null
): DrawingLike | null {
  const ctx = layer.ctx;
  const proj = layer.deps?.projector?.();
  const theme = layer.deps?.theme?.();
  const drawings = layer.onScreen?.();
  if (!ctx || !proj || !theme || !Array.isArray(drawings)) return null;

  const selected = layer.selectedIds;
  if (!selected || selected.size === 0) return null;
  const hovered = layer.hoveredId ?? extraHoveredId ?? null;

  for (let i = drawings.length - 1; i >= 0; i -= 1) {
    const d = drawings[i];
    if (!d?.visible || d.locked || !d.id || !d.type || !ENHANCED_LINE_TYPES.has(d.type)) continue;
    if (!selected.has(d.id)) continue;

    const hasActualText = Boolean(d.text?.value && d.text.value.trim() !== '');
    // Empty `+ Add text` placeholder only appears and responds when the line is both selected and hovered;
    // saved text on a selected line can be hovered and clicked directly even outside the line stroke.
    if (!hasActualText && hovered !== d.id) continue;
    const textForBox = hasActualText ? d.text!.value! : LINE_PLACEHOLDER_TEXT;
    const pts = d.handlePoints?.(proj) ?? [];
    const measured = measureDrawingText(ctx, d, theme, textForBox);
    if (!measured) continue;
    const geom = computeLineLabelGeometry({
      type: d.type,
      pts,
      extend: getLineExtension(d),
      width: proj.width,
      height: proj.height,
      place: d.text?.place,
      side: d.text?.side,
      fontSize: measured.fontSize,
      lineCount: measured.lines.length,
      lineWidth: d.style?.lineWidth ?? 1,
      textWidth: measured.maxWidth,
    });
    if (geom && hitTestLineLabel(x, y, geom, measured.maxWidth, measured.lines.length, measured.fontSize, 5)) {
      return d;
    }
  }
  return null;
}

function positionLineEditorEl(
  layer: DrawingLayerLike,
  el: HTMLTextAreaElement,
  d: DrawingLike
): boolean {
  const ctx = layer.ctx;
  const proj = layer.deps?.projector?.();
  const theme = layer.deps?.theme?.();
  if (!ctx || !proj || !theme || !d.type) return false;

  const displayText = el.value || LINE_PLACEHOLDER_TEXT;
  const measured = measureDrawingText(ctx, d, theme, displayText);
  if (!measured) return false;

  const pts = d.handlePoints?.(proj) ?? [];
  const geom = computeLineLabelGeometry({
    type: d.type,
    pts,
    extend: getLineExtension(d),
    width: proj.width,
    height: proj.height,
    place: d.text?.place,
    side: d.text?.side,
    fontSize: measured.fontSize,
    lineCount: measured.lines.length,
    lineWidth: d.style?.lineWidth ?? 1,
    textWidth: measured.maxWidth,
  });
  if (!geom) return false;

  const lineCount = measured.lines.length;
  const widthPx = Math.max(40, Math.ceil(measured.maxWidth + 10));
  const heightPx = Math.max(measured.fontSize + 4, lineCount * geom.lineHeight);
  const topOffset = geom.firstLineY - geom.lineHeight / 2;
  const tx = geom.align === 'left' ? '0%' : geom.align === 'right' ? '-100%' : '-50%';
  const originX = geom.align === 'left' ? '0%' : geom.align === 'right' ? '100%' : '50%';

  const side = resolveLineTextSide(d.text?.side);
  el.style.position = 'absolute';
  el.style.left = `${geom.anchorX}px`;
  el.style.top = `${geom.anchorY}px`;
  el.style.width = `${widthPx}px`;
  el.style.height = `${heightPx}px`;
  el.style.transformOrigin = `${originX} 0%`;
  el.style.transform = `rotate(${geom.angle}rad) translate(${tx}, ${topOffset}px)`;
  el.style.font = measured.font;
  el.style.lineHeight = `${geom.lineHeight}px`;
  // When empty, left-align the placeholder so the caret sits cleanly at the start (`|+ Add text`).
  el.style.textAlign = el.value.length === 0 ? 'left' : geom.align;
  el.style.color = d.text?.color ?? theme.textColor;
  el.style.caretColor = d.text?.color ?? theme.textColor;
  // Cover any underlying interleaved line segment while actively editing `on`-line text.
  el.style.background = side === 'on' ? theme.background : 'transparent';
  el.style.border = 'none';
  el.style.outline = 'none';
  el.style.padding = '0';
  el.style.margin = '0';
  el.style.resize = 'none';
  el.style.overflow = 'hidden';
  el.style.whiteSpace = 'pre';
  el.style.zIndex = '25';
  el.style.pointerEvents = 'auto';
  el.style.boxSizing = 'border-box';
  el.style.setProperty('-webkit-font-smoothing', 'antialiased');
  return true;
}

function closeLineInlineEditor(layer: DrawingLayerLike, commit: boolean): void {
  const ed = activeLineEditors.get(layer);
  if (!ed) return;
  activeLineEditors.delete(layer);
  ed.el.remove();

  const d = layer.drawings?.find((item) => item.id === ed.id);
  if (d) {
    const nextValue = commit ? ed.el.value : ed.initial;
    d.applySettings?.({ 'text.value': nextValue });
    if (nextValue !== ed.stored) {
      layer.emit?.({ kind: 'edit', doc: d.serialize?.() });
    }
  }
  layer.invalidateSlices?.();
  layer.render?.();
}

function openLineInlineEditor(layer: DrawingLayerLike, d: DrawingLike): void {
  if (!d.id || !layer.overlayHost) return;
  closeLineInlineEditor(layer, true);

  const initial = d.text?.value ?? '';
  const ta = document.createElement('textarea');
  ta.value = initial;
  ta.placeholder = LINE_PLACEHOLDER_TEXT;
  ta.spellcheck = false;

  if (!positionLineEditorEl(layer, ta, d)) return;

  const syncLive = () => {
    const ed = activeLineEditors.get(layer);
    const liveDrawing = layer.drawings?.find((item) => item.id === ed?.id);
    if (!ed || !liveDrawing) return;
    liveDrawing.applySettings?.({ 'text.value': ta.value });
    positionLineEditorEl(layer, ta, liveDrawing);
    layer.invalidateSlices?.();
    layer.render?.();
  };

  const openedAt = Date.now();
  const caretPos = initial.length === 0 ? 0 : initial.length;
  const focusEditor = () => {
    if (activeLineEditors.get(layer)?.el !== ta) return;
    ta.focus();
    ta.setSelectionRange(caretPos, caretPos);
  };

  ta.addEventListener('input', syncLive);
  ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  ta.addEventListener('mousedown', (e) => e.stopPropagation());
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      closeLineInlineEditor(layer, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeLineInlineEditor(layer, false);
    }
  });
  ta.addEventListener('blur', (e) => {
    const ed = activeLineEditors.get(layer);
    if (!ed || ed.el !== ta) return;
    // Ignore spurious blur triggered by the initiating canvas mousedown/pointerup sequence.
    if (Date.now() - ed.openedAt < 180) {
      requestAnimationFrame(focusEditor);
      return;
    }
    if (layer.popup?.contains?.(e.relatedTarget)) {
      const liveDrawing = layer.drawings?.find((item) => item.id === ed.id);
      if (liveDrawing) {
        liveDrawing.applySettings?.({ 'text.value': ta.value });
        if (ta.value !== ed.stored) {
          ed.stored = ta.value;
          layer.emit?.({ kind: 'edit', doc: liveDrawing.serialize?.() });
        }
      }
      return;
    }
    closeLineInlineEditor(layer, true);
  });

  layer.overlayHost.appendChild(ta);
  activeLineEditors.set(layer, { el: ta, id: d.id, initial, stored: initial, openedAt });
  layer.invalidateSlices?.();
  layer.render?.();
  focusEditor();
  requestAnimationFrame(focusEditor);
  setTimeout(focusEditor, 0);
}

function installLineInteractionEnhancements(userDrawings: DrawingLayerLike): void {
  if (lineLayerProtoPatched) return;
  const proto = Object.getPrototypeOf(userDrawings) as DrawingLayerLike;
  if (
    !proto ||
    typeof proto.updateHover !== 'function' ||
    typeof proto.cursorAt !== 'function' ||
    typeof proto.pointerDown !== 'function' ||
    typeof proto.render !== 'function'
  ) {
    return;
  }

  const origClaim = proto.claim;
  const origUpdateHover = proto.updateHover;
  const origCursorAt = proto.cursorAt;
  const origPointerDown = proto.pointerDown;
  const origPointerUp = proto.pointerUp;
  const origRender = proto.render;
  const origPrepareSlices = proto.prepareSlices;

  // Claim presses landing on `+ Add text` or saved line text (including above/below labels outside
  // Vela's 6px line HIT_TOLERANCE) so `pointerDown` is invoked instead of panning the chart.
  if (typeof origClaim === 'function') {
    proto.claim = function (this: DrawingLayerLike, x, y) {
      if (this.activeTool == null && !this.eraserMode && !this.measureMode) {
        if (findEditableLineLabelAt(this, x, y)) {
          return true;
        }
      }
      return origClaim.call(this, x, y);
    };
  }

  proto.updateHover = function (this: DrawingLayerLike, x, y, mod = false) {
    const prevHovered = this.hoveredId ?? null;
    if (
      !mod &&
      this.activeTool == null &&
      !this.interaction?.isPlacing?.() &&
      !this.interaction?.isDragging?.()
    ) {
      const labelOwner = findEditableLineLabelAt(this, x, y, prevHovered);
      if (labelOwner?.id) {
        if (this.hoveredId !== labelOwner.id) {
          this.hoveredId = labelOwner.id;
          this.render?.();
        }
        return;
      }
    }
    origUpdateHover.call(this, x, y, mod);
  };

  proto.cursorAt = function (this: DrawingLayerLike, x, y) {
    if (this.activeTool == null && !this.eraserMode && !this.measureMode) {
      if (findEditableLineLabelAt(this, x, y)) {
        return 'text';
      }
    }
    return origCursorAt.call(this, x, y);
  };

  proto.pointerDown = function (this: DrawingLayerLike, x, y, snap = 'off', shift = false, mod = false) {
    if (this.activeTool == null && !this.eraserMode && !this.measureMode && !mod) {
      const hitLabel = findEditableLineLabelAt(this, x, y);
      if (hitLabel) {
        swallowNextPointerUp.add(this);
        openLineInlineEditor(this, hitLabel);
        return;
      }
    }
    return origPointerDown.call(this, x, y, snap, shift, mod);
  };

  if (typeof origPointerUp === 'function') {
    proto.pointerUp = function (this: DrawingLayerLike, x, y, snap = 'off') {
      if (swallowNextPointerUp.has(this)) {
        swallowNextPointerUp.delete(this);
        return;
      }
      return origPointerUp.call(this, x, y, snap);
    };
  }

  // Mute the edited line label inside interleaved sliceCache too so canvas text never
  // doubles up underneath the inline textarea (which made text appear bold during typing).
  if (typeof origPrepareSlices === 'function') {
    proto.prepareSlices = function (this: DrawingLayerLike, ...args: unknown[]) {
      const ed = activeLineEditors.get(this);
      const painter = this.painter;
      if (ed && painter) {
        const prevMuted = painter._fxMutedLineLabelId ?? null;
        painter._fxMutedLineLabelId = ed.id;
        try {
          return origPrepareSlices.apply(this, args);
        } finally {
          painter._fxMutedLineLabelId = prevMuted;
        }
      }
      return origPrepareSlices.apply(this, args);
    };
  }

  proto.render = function (this: DrawingLayerLike) {
    const ed = activeLineEditors.get(this);
    const painter = this.painter;
    if (ed && painter) {
      const prevMuted = painter._fxMutedLineLabelId ?? null;
      painter._fxMutedLineLabelId = ed.id;
      try {
        origRender.call(this);
      } finally {
        painter._fxMutedLineLabelId = prevMuted;
      }
      const liveDrawing = this.drawings?.find((item) => item.id === ed.id);
      if (!liveDrawing) {
        closeLineInlineEditor(this, false);
      } else {
        positionLineEditorEl(this, ed.el, liveDrawing);
      }
      return;
    }
    return origRender.call(this);
  };

  lineLayerProtoPatched = true;
}

/**
 * Registers Vela line-tool enhancements on the given chart instance.
 * Safe to call repeatedly across mounts and multi-chart cells.
 */
export function registerVelaLineEnhancements(chart: unknown): void {
  installVelaLineEnhancements();
  const c = chart as {
    rendererPort?: { userDrawings?: DrawingLayerLike };
    renderer?: {
      renderer?: { userDrawings?: DrawingLayerLike };
      userDrawings?: DrawingLayerLike;
    };
  } | null | undefined;
  const userDrawings =
    c?.rendererPort?.userDrawings ??
    c?.renderer?.renderer?.userDrawings ??
    c?.renderer?.userDrawings;
  if (!userDrawings) return;

  installPainterEnhancements(userDrawings);
  installLinePanelEnhancements(userDrawings);
  installLineInteractionEnhancements(userDrawings);
}
