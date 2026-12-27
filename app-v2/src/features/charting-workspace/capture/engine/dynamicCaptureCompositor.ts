/**
 * Dynamic Capture Compositor — FX Freeplay (Restored from V1, adapted for Vela WebGL)
 *
 * Renders active chart slots/cells onto an internal recording canvas by querying
 * a CaptureRectResolver per frame and outputting a MediaStream via canvas.captureStream(fps).
 *
 * For Vela WebGL charts, uses chart.renderer.screenshotCanvas() (or chart.screenshotCanvas())
 * to obtain fresh WebGL + 2D + drawing + overlay pixels on each frame, falling back to
 * DOM <canvas> compositing when unavailable.
 */

import type { CaptureRectResolver, DynamicCaptureRect } from './compositorUtils.ts';
import {
  normalizeCaptureRect,
  getSlotBackgroundColor,
  getChartSlotElements,
} from './compositorUtils.ts';

export type { DynamicCaptureRect, CaptureRectResolver };

export interface CompositorChartEntry {
  readonly element: HTMLElement;
  readonly chart?: {
    readonly renderer?: unknown;
    readonly screenshotCanvas?: () => HTMLCanvasElement | null;
  } | null;
}

export interface DynamicCaptureCompositorOptions {
  readonly fps?: 30 | 60;
  readonly scale?: number;
  readonly backgroundColor?: string;
  readonly chartsResolver?: () => ReadonlyArray<CompositorChartEntry>;
}

export type CompositorState = 'idle' | 'running' | 'destroyed';

function resolveVelaScreenshotCanvas(
  chart: CompositorChartEntry['chart']
): HTMLCanvasElement | null {
  if (!chart) return null;
  try {
    const renderer = chart.renderer as
      | {
          screenshotCanvas?: () => HTMLCanvasElement | null;
          renderer?: { screenshotCanvas?: () => HTMLCanvasElement | null };
        }
      | undefined;

    if (typeof renderer?.screenshotCanvas === 'function') {
      const c = renderer.screenshotCanvas();
      if (c && c.width > 0 && c.height > 0) return c;
    }
    if (typeof renderer?.renderer?.screenshotCanvas === 'function') {
      const c = renderer.renderer.screenshotCanvas();
      if (c && c.width > 0 && c.height > 0) return c;
    }
    if (typeof chart.screenshotCanvas === 'function') {
      const c = chart.screenshotCanvas();
      if (c && c.width > 0 && c.height > 0) return c;
    }
  } catch {
    // Non-fatal — fall back to DOM canvas compositing
  }
  return null;
}

export class DynamicCaptureCompositor {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private stream: MediaStream | null = null;
  private rectResolver: CaptureRectResolver;
  private chartsResolver: (() => ReadonlyArray<CompositorChartEntry>) | null;
  private options: { fps: 30 | 60; scale: number; backgroundColor: string };
  private state: CompositorState = 'idle';

  private rafId: number | null = null;
  private yieldTimerId: ReturnType<typeof setTimeout> | null = null;
  private lastFrameTimestamp: number = 0;
  private frameIntervalMs: number = 1000 / 60;

  private currentCanvasWidth: number = 0;
  private currentCanvasHeight: number = 0;

  private lastKnownRect: DynamicCaptureRect = { x: 0, y: 0, width: 800, height: 600 };

  constructor(
    rectResolver: CaptureRectResolver,
    options: DynamicCaptureCompositorOptions = {}
  ) {
    this.rectResolver = rectResolver;
    this.chartsResolver = options.chartsResolver ?? null;
    this.options = {
      fps: options.fps ?? 60,
      scale: options.scale ?? 1,
      backgroundColor: options.backgroundColor ?? '#131722',
    };

    this.frameIntervalMs = 1000 / this.options.fps;

    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', {
      alpha: false,
      desynchronized: true,
      willReadFrequently: false,
    });

    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
    }
  }

  public getState(): CompositorState {
    return this.state;
  }

  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  public start(): MediaStream {
    if (this.state === 'running' && this.stream) {
      return this.stream;
    }

    if (this.state === 'destroyed') {
      throw new Error('Cannot start a destroyed DynamicCaptureCompositor');
    }

    const initialRect = this.rectResolver() ?? this.lastKnownRect;
    const maxW = typeof window !== 'undefined' ? window.innerWidth : 1920;
    const maxH = typeof window !== 'undefined' ? window.innerHeight : 1080;
    const normRect = normalizeCaptureRect(initialRect, maxW, maxH);

    this.lastKnownRect = normRect;
    this.updateCanvasDimensions(normRect.width, normRect.height);

    this.renderFrame();

    const canvasWithCapture = this.canvas as HTMLCanvasElement & {
      captureStream?: (fps?: number) => MediaStream;
    };

    if (typeof canvasWithCapture.captureStream === 'function') {
      this.stream = canvasWithCapture.captureStream(this.options.fps);
    } else {
      throw new Error('HTMLCanvasElement.captureStream is not supported in this environment');
    }

    this.state = 'running';
    this.lastFrameTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.scheduleNextFrame();

    return this.stream;
  }

  public setRectResolver(resolver: CaptureRectResolver): void {
    this.rectResolver = resolver;
  }

  public setChartsResolver(resolver: (() => ReadonlyArray<CompositorChartEntry>) | null): void {
    this.chartsResolver = resolver;
  }

  public setFps(fps: 30 | 60): void {
    this.options.fps = fps;
    this.frameIntervalMs = 1000 / fps;
  }

  public pause(): void {
    if (this.state === 'running') {
      this.state = 'idle';
      if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.yieldTimerId !== null) {
        clearTimeout(this.yieldTimerId);
        this.yieldTimerId = null;
      }
    }
  }

  public resume(): void {
    if (this.state === 'idle' && this.stream) {
      this.state = 'running';
      this.lastFrameTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.scheduleNextFrame();
    }
  }

  public stop(): void {
    this.pause();
  }

  public destroy(): void {
    if (this.state === 'destroyed') return;
    this.stop();
    this.state = 'destroyed';

    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      this.stream = null;
    }

    this.ctx = null;
    this.canvas.width = 1;
    this.canvas.height = 1;
  }

  private updateCanvasDimensions(width: number, height: number): void {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effectiveScale = this.options.scale * dpr;

    let targetWidth = Math.max(2, Math.round(width * effectiveScale));
    let targetHeight = Math.max(2, Math.round(height * effectiveScale));
    if (targetWidth % 2 !== 0) targetWidth -= 1;
    if (targetHeight % 2 !== 0) targetHeight -= 1;

    if (this.currentCanvasWidth !== targetWidth || this.currentCanvasHeight !== targetHeight) {
      this.canvas.width = Math.max(2, targetWidth);
      this.canvas.height = Math.max(2, targetHeight);
      this.currentCanvasWidth = Math.max(2, targetWidth);
      this.currentCanvasHeight = Math.max(2, targetHeight);

      if (this.ctx) {
        this.ctx.imageSmoothingEnabled = true;
        this.ctx.imageSmoothingQuality = 'high';
      }
    }
  }

  private scheduleNextFrame = (): void => {
    if (this.state !== 'running') return;
    if (typeof requestAnimationFrame !== 'function') return;

    this.rafId = requestAnimationFrame((timestamp) => {
      if (this.state !== 'running') return;

      const elapsed = timestamp - this.lastFrameTimestamp;
      if (elapsed >= this.frameIntervalMs - 1) {
        this.lastFrameTimestamp = timestamp;
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.renderFrame();
        const renderMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

        // If multi-chart WebGL compositing consumed most of the frame budget,
        // yield briefly before scheduling the next RAF so UI/Stop events stay responsive.
        if (renderMs > this.frameIntervalMs * 0.75) {
          const yieldMs = Math.min(25, Math.max(4, Math.round(renderMs * 0.4)));
          this.yieldTimerId = setTimeout(() => {
            this.yieldTimerId = null;
            this.scheduleNextFrame();
          }, yieldMs);
          return;
        }
      }

      this.scheduleNextFrame();
    });
  };

  public renderFrame(): void {
    if (!this.ctx) return;

    const rawRect = this.rectResolver();
    const activeRect = rawRect ? normalizeCaptureRect(rawRect) : this.lastKnownRect;
    this.lastKnownRect = activeRect;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effectiveScale = this.options.scale * dpr;

    this.updateCanvasDimensions(activeRect.width, activeRect.height);

    const destW = this.canvas.width;
    const destH = this.canvas.height;

    this.ctx.fillStyle = this.options.backgroundColor;
    this.ctx.fillRect(0, 0, destW, destH);

    if (typeof document === 'undefined') return;

    const entries: ReadonlyArray<CompositorChartEntry> = this.chartsResolver
      ? this.chartsResolver()
      : getChartSlotElements().map((element) => ({ element, chart: null }));

    for (const entry of entries) {
      const slotEl = entry.element;
      if (!slotEl || typeof slotEl.getBoundingClientRect !== 'function') continue;

      const slotRect = slotEl.getBoundingClientRect();
      if (slotRect.width <= 0 || slotRect.height <= 0) continue;

      const intersects =
        slotRect.right > activeRect.x &&
        slotRect.left < activeRect.x + activeRect.width &&
        slotRect.bottom > activeRect.y &&
        slotRect.top < activeRect.y + activeRect.height;

      if (!intersects) continue;

      const slotDestX = Math.round((slotRect.left - activeRect.x) * effectiveScale);
      const slotDestY = Math.round((slotRect.top - activeRect.y) * effectiveScale);
      const slotDestW = Math.round(slotRect.width * effectiveScale);
      const slotDestH = Math.round(slotRect.height * effectiveScale);

      const bg = getSlotBackgroundColor(slotEl);
      if (bg && bg !== 'transparent') {
        this.ctx.fillStyle = bg;
        this.ctx.fillRect(slotDestX, slotDestY, slotDestW, slotDestH);
      }

      // 1. Prefer Vela's screenshotCanvas() for WebGL candlestick + 2D + drawing + overlay composite
      const velaComposite = resolveVelaScreenshotCanvas(entry.chart);
      if (velaComposite) {
        try {
          this.ctx.drawImage(
            velaComposite,
            0,
            0,
            velaComposite.width,
            velaComposite.height,
            slotDestX,
            slotDestY,
            slotDestW,
            slotDestH
          );
          continue;
        } catch {
          // Fall through to DOM canvas compositing
        }
      }

      // 2. Fallback: composite DOM <canvas> elements in DOM order
      const internalCanvases = Array.from(slotEl.querySelectorAll<HTMLCanvasElement>('canvas'));
      for (const internalCanvas of internalCanvases) {
        if (internalCanvas.width === 0 || internalCanvas.height === 0) continue;
        const style = typeof window !== 'undefined' ? window.getComputedStyle(internalCanvas) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
          continue;
        }
        const cRect = internalCanvas.getBoundingClientRect();
        if (cRect.width <= 0 || cRect.height <= 0) continue;

        const dx = Math.round((cRect.left - activeRect.x) * effectiveScale);
        const dy = Math.round((cRect.top - activeRect.y) * effectiveScale);
        const dw = Math.round(cRect.width * effectiveScale);
        const dh = Math.round(cRect.height * effectiveScale);

        try {
          this.ctx.drawImage(
            internalCanvas,
            0,
            0,
            internalCanvas.width,
            internalCanvas.height,
            dx,
            dy,
            dw,
            dh
          );
        } catch {
          // Ignore drawing errors if canvas was detached or mid-resize
        }
      }
    }
  }
}
