import { createDrawing } from '@luxalgo/vela';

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

let trendLineProtoPatched = false;
let painterProtoPatched = false;
let linePanelProtoPatched = false;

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

interface DrawingLike {
  id?: string;
  type?: string;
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
  theme: ThemeLike
): { lines: string[]; font: string; fontSize: number; maxWidth: number } | null {
  const value = d.text?.value;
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
 * Patches `TrendLine.prototype.schema` once to expose `style.arrowLeft`
 * alongside `style.arrowRight`.
 */
export function installVelaLineEnhancements(): void {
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
    paintOne?: (ctx: CanvasRenderingContext2D, d: DrawingLike, proj: ProjectorLike, theme: ThemeLike) => void;
    paintLabel?: (ctx: CanvasRenderingContext2D, d: DrawingLike, proj: ProjectorLike, theme: ThemeLike) => void;
    paintHandles?: (ctx: CanvasRenderingContext2D, points: Array<[number, number]>) => void;
    stroke?: (ctx: CanvasRenderingContext2D, style: DrawingLike['style'], build: () => void) => void;
    paintArrowhead?: (
      ctx: CanvasRenderingContext2D,
      from: [number, number],
      to: [number, number],
      style: DrawingLike['style']
    ) => void;
    targets?: { mutedLabel?: string | null };
  };
  if (!proto || typeof proto.paintOne !== 'function' || typeof proto.paintLabel !== 'function') {
    return;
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
    if (!d.text?.value || d.id === this.targets?.mutedLabel) return;
    const pts = d.handlePoints?.(proj) ?? [];
    const measured = measureDrawingText(ctx, d, theme);
    if (!measured) return;

    const geom = computeLineLabelGeometry({
      type: d.type,
      pts,
      extend: getLineExtension(d),
      width: proj.width,
      height: proj.height,
      place: d.text.place,
      side: d.text.side,
      fontSize: measured.fontSize,
      lineCount: measured.lines.length,
      lineWidth: d.style?.lineWidth ?? 1,
      textWidth: measured.maxWidth,
    });
    if (!geom) return;

    const side = resolveLineTextSide(d.text.side);
    const shouldHalo = side === 'on' && !SPLIT_LINE_TYPES.has(d.type);

    ctx.save();
    ctx.translate(geom.anchorX, geom.anchorY);
    if (geom.angle !== 0) {
      ctx.rotate(geom.angle);
    }
    ctx.font = measured.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = geom.align;

    if (shouldHalo) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = theme.background;
      measured.lines.forEach((line, i) => {
        ctx.strokeText(line, 0, geom.firstLineY + i * geom.lineHeight);
      });
    }

    ctx.fillStyle = d.text.color ?? theme.textColor;
    measured.lines.forEach((line, i) => {
      ctx.fillText(line, 0, geom.firstLineY + i * geom.lineHeight);
    });
    ctx.restore();
  };

  proto.paintOne = function (ctx, d, proj, theme) {
    const strokeFn = this.stroke;
    const canSplit =
      Boolean(d?.type) &&
      SPLIT_LINE_TYPES.has(d.type!) &&
      resolveLineTextSide(d.text?.side) === 'on' &&
      Boolean(d.text?.value?.trim()) &&
      d.id !== this.targets?.mutedLabel &&
      typeof strokeFn === 'function';

    if (!canSplit || !strokeFn) {
      return origPaintOne.call(this, ctx, d, proj, theme);
    }

    const pts = d.handlePoints?.(proj) ?? [];
    const measured = measureDrawingText(ctx, d, theme);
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

/**
 * Registers Vela line-tool enhancements on the given chart instance.
 * Safe to call repeatedly across mounts and multi-chart cells.
 */
export function registerVelaLineEnhancements(chart: unknown): void {
  installVelaLineEnhancements();
  const c = chart as {
    rendererPort?: { userDrawings?: { painter?: Record<string, unknown>; popup?: { panel?: object } } };
    renderer?: {
      renderer?: { userDrawings?: { painter?: Record<string, unknown>; popup?: { panel?: object } } };
      userDrawings?: { painter?: Record<string, unknown>; popup?: { panel?: object } };
    };
  } | null | undefined;
  const userDrawings =
    c?.rendererPort?.userDrawings ??
    c?.renderer?.renderer?.userDrawings ??
    c?.renderer?.userDrawings;
  if (!userDrawings) return;

  installPainterEnhancements(userDrawings);
  installLinePanelEnhancements(userDrawings);
}
