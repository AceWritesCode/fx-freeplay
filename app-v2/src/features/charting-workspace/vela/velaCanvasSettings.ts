import type { ChartConfig } from '@luxalgo/vela';
import type { DeepPartial } from './velaChartController.ts';
import {
  getCachedCustomBackground,
  getCustomBackground,
} from './customBackgroundStore.ts';
import { formatBarCountdown } from './countdownFormat.ts';

const VELA_CANVAS_STORAGE_KEY = 'fx_v2_vela_canvas_config';

export interface VelaCustomBackgroundMedia {
  id?: string;
  url?: string;
  kind?: 'image' | 'video';
  opacity?: number;
  blur?: number;
  tintColor?: string;
  tintOpacity?: number;
}

export interface VelaCanvasExtras {
  backgroundType?: 'Solid' | 'Gradient' | 'None' | 'Custom Image';
  backgroundGradientStop?: string;
  backgroundImageId?: string;
  backgroundImageName?: string;
  backgroundImageUrl?: string;
  backgroundImageKind?: 'image' | 'video';
  backgroundImageOpacity?: number;
  backgroundImageBlur?: number;
  backgroundImageTintColor?: string;
  backgroundImageTintOpacity?: number;
  crosshairLineMode?: 'auto' | 'manual';
  crosshairLabelBgMode?: 'auto' | 'manual';
  crosshairTextMode?: 'auto' | 'manual';
  crosshairTextColorEnabled?: boolean;
  crosshairTextColor?: string;
  scaleWidthMode?: 'auto' | 'fixed';
  priceScalePosition?: 'right' | 'left';
  scaleBorderVisible?: boolean;
  scaleBorderColor?: string;
  scaleBorderColorManual?: boolean;
  priceLabelDensity?: 'compact' | 'normal' | 'dense';
  showPriceScaleCrosshairLabel?: boolean;
  showTimeScaleLabels?: boolean;
  showTimeScaleDayOfWeek?: boolean;
  showSessionBreaks?: boolean;
  sessionBreakColor?: string;
  sessionBreakStyle?: 'solid' | 'dashed' | 'dotted';
  sessionBreakWidth?: number;
  zoomMode?: 'last_candle' | 'cursor';
  showTimeScaleCrosshairLabel?: boolean;
  timezoneAdjustmentEnabled?: boolean;
  brokerTimezoneMode?: 'auto' | 'manual';
  brokerTimezoneLabel?: string;
  autoDetectedBrokerTimezone?: string;
  brokerTimezoneCalibrated?: boolean;
  calibratedBrokerTimezone?: string;
  brokerCalibrationStatus?: 'idle' | 'calibrating' | 'calibrated' | 'market_closed' | 'error';
  lastCalibrationTimestamp?: number;
  userTimezoneLabel?: string;
  timeFormat?: '12h' | '24h';
  activeChartBorderWidth?: number;
  activeChartBorderOpacity?: number;
  activeChartBorderColor?: string;
}

export interface VelaCanvasSavedConfig {
  config: DeepPartial<ChartConfig>;
  extras: VelaCanvasExtras;
}

const zoneParsers = new Map<string, Intl.DateTimeFormat | null>();

/**
 * Calculates timezone offset in milliseconds for a timestamp in a given IANA timezone.
 * Uses cached Intl.DateTimeFormat parsers for high-throughput chart rendering.
 */
export function getZoneOffsetMs(ms: number, timeZone: string): number {
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') return 0;
  let dtf = zoneParsers.get(timeZone);
  if (dtf === undefined) {
    try {
      dtf = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      dtf = null;
    }
    zoneParsers.set(timeZone, dtf);
  }
  if (!dtf) return 0;
  try {
    const parts = dtf.formatToParts(new Date(ms));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUTC = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') % 24,
      get('minute'),
      get('second')
    );
    return asUTC - ms;
  } catch {
    return 0;
  }
}

function getStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).window?.localStorage) {
    return (globalThis as any).window.localStorage;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
    return (globalThis as any).localStorage;
  }
  return null;
}

function sanitizeExtrasForStorage(extras?: VelaCanvasExtras): VelaCanvasExtras {
  if (!extras) return {};
  const cleaned: VelaCanvasExtras = { ...extras };
  // Never store multi-MB base64 data URLs inside localStorage (stored in IndexedDB instead).
  if (typeof cleaned.backgroundImageUrl === 'string' && cleaned.backgroundImageUrl.startsWith('data:')) {
    delete cleaned.backgroundImageUrl;
  }
  return cleaned;
}

/**
 * Loads the persisted native Vela Canvas config slice and minimal extras from localStorage.
 */
export function loadVelaCanvasConfig(): VelaCanvasSavedConfig | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(VELA_CANVAS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = (parsed.config as DeepPartial<ChartConfig>) || {};
    // Strip legacy margins.right so it never overrides percentage-based Reset View
    if (config.margins && 'right' in (config.margins as Record<string, unknown>)) {
      delete (config.margins as Record<string, unknown>).right;
    }
    return {
      config,
      extras: sanitizeExtrasForStorage((parsed.extras as VelaCanvasExtras) || {}),
    };
  } catch (err) {
    console.warn('[VelaCanvasSettings] Failed to load native canvas config from localStorage:', err);
    return null;
  }
}

/**
 * Persists the native Vela Canvas slice (layout, crosshair, grid, panes, margins)
 * and minimal extras (gradient stop & text override) directly to localStorage.
 */
export function saveVelaCanvasConfig(
  config: DeepPartial<ChartConfig>,
  extras?: VelaCanvasExtras
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const sanitizedMargins = config.margins
      ? {
          ...(config.margins.top !== undefined ? { top: config.margins.top } : {}),
          ...(config.margins.bottom !== undefined ? { bottom: config.margins.bottom } : {}),
        }
      : undefined;

    const canvasSlice: DeepPartial<ChartConfig> = {
      ...(config.layout ? { layout: config.layout } : {}),
      ...(config.crosshair ? { crosshair: config.crosshair } : {}),
      ...(config.grid ? { grid: config.grid } : {}),
      ...(config.panes ? { panes: config.panes } : {}),
      ...(sanitizedMargins ? { margins: sanitizedMargins } : {}),
      ...(config.priceScale ? { priceScale: config.priceScale } : {}),
      ...(config.timeScale ? { timeScale: config.timeScale } : {}),
    };
    const payload: VelaCanvasSavedConfig = {
      config: canvasSlice,
      extras: sanitizeExtrasForStorage(extras),
    };
    storage.setItem(VELA_CANVAS_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.error('[VelaCanvasSettings] Failed to save native canvas config to localStorage:', err);
  }
}

/**
 * Clears the persisted native Vela Canvas config from localStorage.
 */
export function clearVelaCanvasConfig(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(VELA_CANVAS_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Resolves the underlying NativeRenderer from any chart, cell, or wrapper object.
 * Vela charts wrap NativeRenderer in a RendererControl (chart.renderer), and cells wrap Vela.
 */
export function resolveNativeRenderer(target: any): any {
  if (!target) return null;
  // If target has an inner chart (e.g. Workspace Cell)
  if (target.chart) {
    return resolveNativeRenderer(target.chart);
  }
  // If target has rendererPort (Vela chart instance)
  if (target.rendererPort) {
    return target.rendererPort;
  }
  // If target is RendererControl (chart.renderer, has .renderer pointing to NativeRenderer)
  if (
    target.renderer &&
    (target.renderer.wrapper ||
      target.renderer.crosshairLayer ||
      typeof target.renderer.applyBackground === 'function')
  ) {
    return target.renderer;
  }
  // If target is already NativeRenderer
  if (
    target.wrapper ||
    target.crosshairLayer ||
    typeof target.applyBackground === 'function'
  ) {
    return target;
  }
  return target;
}

/**
 * Clean runtime extension for Vela's CrosshairRenderer to support an optional custom text color override.
 * When overrideColor is non-empty, both price-axis and time-axis crosshair label text are painted with this color.
 * When null/undefined, Vela's native automatic contrast algorithm readableText(bg, over) is retained.
 *
 * This extends Vela cleanly via method delegation on CrosshairRenderer without modifying bundled output.
 */
export function configureCrosshairTextOverride(
  targetRenderer: any,
  overrideColor: string | null | undefined
): void {
  const native = resolveNativeRenderer(targetRenderer);
  const layer = native?.crosshairLayer;
  if (!layer) return;

  const resolvedColor =
    typeof overrideColor === 'string' && overrideColor.trim().length > 0 ? overrideColor.trim() : null;

  layer._customCrosshairTextColor = resolvedColor;
  if (native) {
    native._customCrosshairTextColor = resolvedColor;
  }

  // Hook chip on the layer's prototype (or instance) so all crosshair chips inherit the color
  const proto = Object.getPrototypeOf(layer);
  const targetObj = proto && typeof proto.chip === 'function' ? proto : layer;

  if (!targetObj._originalChip) {
    targetObj._originalChip = targetObj.chip;
    targetObj.chip = function (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      text: string,
      bg: string,
      align: string,
      below = false,
      over = '#000000'
    ) {
      const hidePrice = this._hidePriceScaleCrosshairLabel ?? (native as any)?._hidePriceScaleCrosshairLabel;
      const hideTime = this._hideTimeScaleCrosshairLabel ?? (native as any)?._hideTimeScaleCrosshairLabel;
      if (align === 'left' && hidePrice) return;
      if (align === 'center' && hideTime) return;

      const customColor = this._customCrosshairTextColor || (native as any)?._customCrosshairTextColor;
      if (customColor) {
        const w = ctx.measureText(text).width + 8;
        const h = 16;
        const rx = align === 'left' ? x : x - w / 2;
        const ry = below ? y : y - h / 2;
        ctx.fillStyle = bg;
        ctx.fillRect(rx, ry, w, h);
        ctx.fillStyle = customColor;
        ctx.textAlign = 'center';
        ctx.fillText(text, rx + w / 2, ry + h / 2 + (below ? 2 : 0));
        ctx.textAlign = 'start';
        return;
      }
      return this._originalChip.call(this, ctx, x, y, text, bg, align, below, over);
    };
  }

  // Trigger a crosshair layer re-render if crosshair is visible
  if (typeof native.renderCrosshairLayer === 'function') {
    try {
      native.renderCrosshairLayer();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Applies all crosshair properties (Line Color, Label Background, Label Text Color)
 * supporting independent Auto / Manual modes.
 *
 * In Auto mode:
 * - Line Color uses Vela's native automatic theme text color.
 * - Label Background uses Vela's native theme border color.
 * - Label Text Color uses Vela's native readableText(bg, over) automatic contrast.
 *
 * In Manual mode:
 * - Applies the selected color to the corresponding crosshair property.
 */
export function applyCrosshairSettings(
  targetRenderer: any,
  config?: DeepPartial<ChartConfig>,
  extras?: VelaCanvasExtras
): void {
  const native = resolveNativeRenderer(targetRenderer);
  if (!native) return;

  const crosshairConfig = config?.crosshair;
  const styleCrosshair = native.scene?.style?.crosshair;

  if (styleCrosshair) {
    if (extras?.crosshairLineMode === 'auto') {
      styleCrosshair.color = undefined;
    } else if (extras?.crosshairLineMode === 'manual' && crosshairConfig?.color) {
      styleCrosshair.color = crosshairConfig.color;
    } else if (crosshairConfig?.color !== undefined) {
      styleCrosshair.color = crosshairConfig.color;
    }

    if (extras?.crosshairLabelBgMode === 'auto') {
      styleCrosshair.labelBackground = undefined;
    } else if (extras?.crosshairLabelBgMode === 'manual' && crosshairConfig?.labelBackground) {
      styleCrosshair.labelBackground = crosshairConfig.labelBackground;
    } else if (crosshairConfig?.labelBackground !== undefined) {
      styleCrosshair.labelBackground = crosshairConfig.labelBackground;
    }
  }

  // Label text color override
  const isTextManual = extras?.crosshairTextMode
    ? extras.crosshairTextMode === 'manual'
    : Boolean(extras?.crosshairTextColorEnabled);
  const textOverrideColor =
    isTextManual && extras?.crosshairTextColor
      ? extras.crosshairTextColor
      : null;

  configureCrosshairTextOverride(native, textOverrideColor);

  if (typeof native.renderCrosshairLayer === 'function') {
    try {
      native.renderCrosshairLayer();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Applies reliable background styling directly to Vela's root wrapper element
 * (renderer.wrapper), while providing the outer container element as a fallback.
 *
 * Hooks NativeRenderer.applyBackground so that Vela's rendering lifecycle
 * (setTheme, applyConfig, resize, repaints) preserves the gradient background
 * rather than overwriting it with the solid theme background.
 *
 * Hooks NativeRenderer.axisSurface so that in Gradient (and None) mode,
 * the price and time scale backgrounds render transparently, blending
 * seamlessly into the continuous chart background gradient.
 */
function syncCustomMediaLayer(
  wrapper: HTMLElement,
  opts: {
    active: boolean;
    baseColor: string;
    url: string;
    kind: 'image' | 'video';
    opacity: number;
    blur: number;
    tintColor: string;
    tintOpacity: number;
  }
): void {
  let mediaLayer = wrapper.querySelector('[data-fx-custom-bg="true"]') as HTMLElement | null;

  if (!opts.active || !opts.url) {
    if (mediaLayer) {
      // Stop any playing video cleanly before removing from DOM
      const oldVid = mediaLayer.querySelector('video');
      if (oldVid) {
        try {
          oldVid.pause();
          oldVid.removeAttribute('src');
          oldVid.load();
        } catch {
          /* ignore */
        }
      }
      mediaLayer.remove();
    }
    return;
  }

  // Ensure wrapper establishes a positioning context without interfering with Vela layout
  if (!wrapper.style.position) {
    wrapper.style.position = 'relative';
  }

  if (!mediaLayer) {
    mediaLayer = document.createElement('div');
    mediaLayer.setAttribute('data-fx-custom-bg', 'true');
    Object.assign(mediaLayer.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '0',
      pointerEvents: 'none',
      overflow: 'hidden',
    });
    wrapper.insertBefore(mediaLayer, wrapper.firstChild);
  }
  mediaLayer.style.backgroundColor = opts.baseColor;

  const needsVideo = opts.kind === 'video';
  let mediaEl = mediaLayer.querySelector('[data-fx-custom-media="true"]') as
    | HTMLImageElement
    | HTMLVideoElement
    | null;

  const isCorrectTag =
    mediaEl &&
    ((needsVideo && mediaEl.tagName === 'VIDEO') || (!needsVideo && mediaEl.tagName === 'IMG'));

  if (!isCorrectTag) {
    if (mediaEl) {
      if (mediaEl.tagName === 'VIDEO') {
        try {
          (mediaEl as HTMLVideoElement).pause();
          mediaEl.removeAttribute('src');
        } catch {
          /* ignore */
        }
      }
      mediaEl.remove();
    }
    if (needsVideo) {
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.loop = true;
      vid.muted = true;
      vid.playsInline = true;
      mediaEl = vid;
    } else {
      mediaEl = document.createElement('img');
      (mediaEl as HTMLImageElement).decoding = 'async';
      (mediaEl as HTMLImageElement).draggable = false;
    }
    mediaEl.setAttribute('data-fx-custom-media', 'true');
    Object.assign(mediaEl.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      display: 'block',
      zIndex: '0',
      pointerEvents: 'none',
      transformOrigin: 'center center',
    });
    mediaLayer.insertBefore(mediaEl, mediaLayer.firstChild);
  }

  if (mediaEl && mediaEl.getAttribute('src') !== opts.url) {
    mediaEl.setAttribute('src', opts.url);
    if (needsVideo) {
      void (mediaEl as HTMLVideoElement).play?.().catch(() => {});
    }
  }

  if (mediaEl) {
    const op = Math.max(0, Math.min(1, Number.isFinite(opts.opacity) ? opts.opacity / 100 : 1));
    const blurPx = Math.max(0, Math.min(30, Number.isFinite(opts.blur) ? opts.blur : 0));
    mediaEl.style.opacity = String(op);
    mediaEl.style.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    mediaEl.style.transform = blurPx > 0 ? `scale(${(1 + blurPx * 0.008).toFixed(3)})` : 'none';
  }

  let tintEl = mediaLayer.querySelector('[data-fx-custom-tint="true"]') as HTMLElement | null;
  if (!tintEl) {
    tintEl = document.createElement('div');
    tintEl.setAttribute('data-fx-custom-tint', 'true');
    Object.assign(tintEl.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '1',
      pointerEvents: 'none',
    });
    mediaLayer.appendChild(tintEl);
  }

  const tintOp = Math.max(
    0,
    Math.min(1, Number.isFinite(opts.tintOpacity) ? opts.tintOpacity / 100 : 0)
  );
  if (tintOp <= 0) {
    tintEl.style.display = 'none';
  } else {
    tintEl.style.display = 'block';
    tintEl.style.backgroundColor = opts.tintColor || '#000000';
    tintEl.style.opacity = String(tintOp);
  }
}

export function extractCustomMediaFromSources(
  primary?: {
    backgroundImageId?: string;
    backgroundImageUrl?: string;
    backgroundImageKind?: 'image' | 'video';
    backgroundImageOpacity?: number;
    backgroundImageBlur?: number;
    backgroundImageTintColor?: string;
    backgroundImageTintOpacity?: number;
  },
  fallback?: VelaCanvasExtras
): VelaCustomBackgroundMedia {
  return {
    id: primary?.backgroundImageId !== undefined ? primary.backgroundImageId : fallback?.backgroundImageId,
    url: primary?.backgroundImageUrl !== undefined ? primary.backgroundImageUrl : fallback?.backgroundImageUrl,
    kind: primary?.backgroundImageKind ?? fallback?.backgroundImageKind,
    opacity: primary?.backgroundImageOpacity ?? fallback?.backgroundImageOpacity,
    blur: primary?.backgroundImageBlur ?? fallback?.backgroundImageBlur,
    tintColor: primary?.backgroundImageTintColor ?? fallback?.backgroundImageTintColor,
    tintOpacity: primary?.backgroundImageTintOpacity ?? fallback?.backgroundImageTintOpacity,
  };
}

export function applyVelaBackground(
  targetRenderer: any,
  backgroundType: 'Solid' | 'Gradient' | 'None' | 'Custom Image',
  primaryBackground?: string,
  gradientStop?: string,
  containerEl?: HTMLElement | null,
  customMedia?: VelaCustomBackgroundMedia
): void {
  const native = resolveNativeRenderer(targetRenderer);
  const wrapper = native?.wrapper as HTMLElement | undefined;
  const primary = primaryBackground || native?._currentBgPrimary || native?.theme?.background || '#131722';
  const stop = gradientStop || native?._currentBgStop || (primary === '#131722' ? '#1e222d' : primary);

  const hasExplicitId = customMedia !== undefined && 'id' in customMedia && customMedia.id !== undefined;
  const mediaId = hasExplicitId
    ? (customMedia?.id ?? '')
    : (native?._customBgMediaId ?? '');

  // Resolve media URL from: explicit url > cached IndexedDB objectUrl by id > empty string
  const cachedById = mediaId ? getCachedCustomBackground(mediaId) : null;
  const resolvedUrl =
    backgroundType === 'Custom Image'
      ? (cachedById?.url ||
          (customMedia?.url && !customMedia.url.startsWith('blob:') ? customMedia.url : '') ||
          (mediaId && native?._customBgMediaId === mediaId ? (native?._customBgMediaUrl ?? '') : ''))
      : '';
  const mediaKind: 'image' | 'video' =
    cachedById?.kind ?? customMedia?.kind ?? native?._customBgMediaKind ?? 'image';
  const mediaOpacity = customMedia?.opacity ?? native?._customBgMediaOpacity ?? 100;
  const mediaBlur = customMedia?.blur ?? native?._customBgMediaBlur ?? 0;
  const mediaTintColor = customMedia?.tintColor ?? native?._customBgMediaTintColor ?? '#000000';
  const mediaTintOpacity = customMedia?.tintOpacity ?? native?._customBgMediaTintOpacity ?? 0;

  // For Solid/Gradient/None, keep fast early-return guard to avoid unnecessary repaints
  if (
    backgroundType !== 'Custom Image' &&
    native &&
    native._customBackgroundType === backgroundType &&
    native._currentBgPrimary === primary &&
    native._currentBgStop === stop &&
    !wrapper?.querySelector('[data-fx-custom-bg="true"]') &&
    wrapper?.style?.background
  ) {
    return;
  }

  let bgCss = primary;
  if (backgroundType === 'Gradient') {
    bgCss = `linear-gradient(180deg, ${primary} 0%, ${stop} 100%)`;
  } else if (backgroundType === 'None') {
    bgCss = 'var(--bg-slot, #131722)';
  }

  if (native) {
    native._customBackgroundType = backgroundType;
    native._customBackgroundCss =
      backgroundType === 'Gradient' || backgroundType === 'None' || backgroundType === 'Custom Image'
        ? bgCss
        : null;
    native._currentBgPrimary = primary;
    native._currentBgStop = stop;
    native._customBgMediaId = mediaId;
    native._customBgMediaUrl = resolvedUrl;
    native._customBgMediaKind = mediaKind;
    native._customBgMediaOpacity = mediaOpacity;
    native._customBgMediaBlur = mediaBlur;
    native._customBgMediaTintColor = mediaTintColor;
    native._customBgMediaTintOpacity = mediaTintOpacity;
  }

  // Hook applyBackground on NativeRenderer to prevent Vela's rendering lifecycle
  // from overwriting Gradient, None, or Custom Image base backgrounds
  if (native && typeof native.applyBackground === 'function' && !native._customBgHooked) {
    native._customBgHooked = true;
    native._originalApplyBackground = native.applyBackground;
    native.applyBackground = function () {
      if (this._customBackgroundCss) {
        if (this.wrapper) {
          this.wrapper.style.background = this._customBackgroundCss;
        }
        return;
      }
      this._originalApplyBackground?.call(this);
    };
  }

  // Hook axisSurface on NativeRenderer so that in Gradient, None, and Custom Image modes,
  // the scale areas rendered by ChromeRenderer are transparent.
  if (native && typeof native.axisSurface === 'function' && !native._customAxisSurfaceHooked) {
    native._customAxisSurfaceHooked = true;
    native._originalAxisSurface = native.axisSurface;
    native.axisSurface = function () {
      const surface = this._originalAxisSurface
        ? this._originalAxisSurface.call(this)
        : { background: this.theme.background, textColor: this.theme.textColor };
      if (
        this._customBackgroundType === 'Gradient' ||
        this._customBackgroundType === 'None' ||
        this._customBackgroundType === 'Custom Image'
      ) {
        return { ...surface, background: 'transparent' };
      }
      return surface;
    };
  }

  // Also hook ChromeRenderer.render so scale rects are never painted opaque.
  if (native?.chrome && typeof native.chrome.render === 'function' && !native.chrome._customRenderHooked) {
    native.chrome._customRenderHooked = true;
    native.chrome._originalRender = native.chrome.render;
    native.chrome.render = function (scene: any, coords: any, theme: any, surface: any) {
      let resolvedSurface = surface;
      if (
        native._customBackgroundType === 'Gradient' ||
        native._customBackgroundType === 'None' ||
        native._customBackgroundType === 'Custom Image'
      ) {
        if (resolvedSurface) {
          resolvedSurface = { ...resolvedSurface, background: 'transparent' };
        }
      }
      return this._originalRender.call(this, scene, coords, theme, resolvedSurface);
    };
  }

  if (wrapper) {
    wrapper.style.background = bgCss;
    syncCustomMediaLayer(wrapper, {
      active: backgroundType === 'Custom Image',
      baseColor: primary,
      url: resolvedUrl,
      kind: mediaKind,
      opacity: mediaOpacity,
      blur: mediaBlur,
      tintColor: mediaTintColor,
      tintOpacity: mediaTintOpacity,
    });
  }
  if (containerEl) {
    containerEl.style.background = bgCss;
  }

  // Cold-reload async hydration from IndexedDB when mediaId is set but not yet in memory cache
  if (backgroundType === 'Custom Image' && mediaId && !resolvedUrl && wrapper && native) {
    const seq = (native._customBgLoadSeq = (native._customBgLoadSeq ?? 0) + 1);
    void getCustomBackground(mediaId).then((loaded) => {
      if (!loaded) return;
      if (native._customBgLoadSeq !== seq) return;
      if (native._customBackgroundType !== 'Custom Image') return;
      if (native._customBgMediaId !== mediaId) return;
      native._customBgMediaUrl = loaded.url;
      native._customBgMediaKind = loaded.kind;
      syncCustomMediaLayer(wrapper, {
        active: true,
        baseColor: native._currentBgPrimary || primary,
        url: loaded.url,
        kind: loaded.kind,
        opacity: native._customBgMediaOpacity ?? 100,
        blur: native._customBgMediaBlur ?? 0,
        tintColor: native._customBgMediaTintColor ?? '#000000',
        tintOpacity: native._customBgMediaTintOpacity ?? 0,
      });
    });
  } else if (native) {
    // Cancel any stale in-flight IndexedDB load when switching/clearing
    native._customBgLoadSeq = (native._customBgLoadSeq ?? 0) + 1;
  }

  // Trigger immediate chrome / plot layer repaint
  if (native?.scheduler && typeof native.scheduler.flushNow === 'function') {
    try {
      native.scheduler.flushNow(4);
    } catch {
      /* ignore */
    }
  } else if (typeof native?.renderFrame === 'function') {
    try {
      native.renderFrame(4);
    } catch {
      /* ignore */
    }
  }
}

let textMeasureCanvasCtx: CanvasRenderingContext2D | null = null;
function measurePriceTextWidth(text: string, font: string): number {
  if (typeof document === 'undefined') return text.length * 7;
  if (!textMeasureCanvasCtx) {
    const c = document.createElement('canvas');
    textMeasureCanvasCtx = c.getContext('2d');
  }
  if (textMeasureCanvasCtx) {
    textMeasureCanvasCtx.font = font;
    return textMeasureCanvasCtx.measureText(text).width;
  }
  return text.length * 7;
}

/**
 * Applies native scale configurations and extensions:
 * 1. Left/Right Scale Position (actually relocates price scale to left/right).
 * 2. Scale Border Visibility and Color restoration (restores existing color without requiring change).
 * 3. Price label density (compact / normal / dense) via Vela's native PriceAxisTickSource hook.
 * 4. Time scale label controls (time scale visibility, day of week, crosshair label).
 */
export function applyScaleSettings(
  targetRenderer: any,
  config?: DeepPartial<ChartConfig>,
  extras?: VelaCanvasExtras
): void {
  const native = resolveNativeRenderer(targetRenderer);
  if (!native) return;

  // 1. Left/Right Scale Position & Zoom Mode
  const priceScalePos = extras?.priceScalePosition ?? native._priceScalePosition ?? 'right';
  native._priceScalePosition = priceScalePos;
  if (extras?.showSessionBreaks !== undefined) {
    native._sessionBreaksVisible = extras.showSessionBreaks;
  } else if (native._sessionBreaksVisible === undefined) {
    native._sessionBreaksVisible = false;
  }
  if (extras?.sessionBreakColor !== undefined) {
    native._sessionBreaksColor = extras.sessionBreakColor;
  } else if (!native._sessionBreaksColor) {
    native._sessionBreaksColor = '#363c4e';
  }
  if (extras?.sessionBreakStyle !== undefined) {
    native._sessionBreaksStyle = extras.sessionBreakStyle;
  } else if (!native._sessionBreaksStyle) {
    native._sessionBreaksStyle = 'dashed';
  }
  if (extras?.sessionBreakWidth !== undefined) {
    native._sessionBreaksWidth = extras.sessionBreakWidth;
  } else if (!native._sessionBreaksWidth) {
    native._sessionBreaksWidth = 1;
  }
  if (extras?.zoomMode) {
    native._zoomMode = extras.zoomMode;
  } else if (!native._zoomMode) {
    native._zoomMode = 'last_candle';
  }

  // Hook backdropRenderer.drawGrid to draw daily Session Break vertical lines on intraday timeframes
  if (
    native.backdropRenderer &&
    !native.backdropRenderer._customSessionBreaksHooked &&
    typeof native.backdropRenderer.drawGrid === 'function'
  ) {
    native.backdropRenderer._customSessionBreaksHooked = true;
    const origDrawGrid = native.backdropRenderer.drawGrid;
    native.backdropRenderer.drawGrid = function (
      this: any,
      ctx: CanvasRenderingContext2D,
      scene: any,
      coords: any,
      theme: any,
      dataW: number,
      gridAlpha: number
    ) {
      origDrawGrid.call(this, ctx, scene, coords, theme, dataW, gridAlpha);
      if (!native._sessionBreaksVisible) return;
      const bars = scene?.bars;
      if (!Array.isArray(bars) || bars.length < 2) return;
      const barInterval = coords?.barInterval ?? 0;
      if (barInterval <= 0 || barInterval >= 86400000) return;

      const tz = scene?.timezone || 'UTC';
      const tr = typeof coords.visibleTimeRange === 'function' ? coords.visibleTimeRange() : null;
      const fromTime = tr ? tr.from - barInterval : bars[0].time;
      const toTime = tr ? tr.to + barInterval : bars[bars.length - 1].time;

      const lineStyle: string = native._sessionBreaksStyle || 'dashed';
      const dash = lineStyle === 'solid' ? [] : lineStyle === 'dotted' ? [1, 3] : [4, 4];

      ctx.save();
      ctx.globalAlpha = gridAlpha ?? 1;
      ctx.strokeStyle = native._sessionBreaksColor || '#363c4e';
      ctx.lineWidth = Math.max(1, Math.min(4, Number(native._sessionBreaksWidth) || 1));
      ctx.setLineDash(dash);
      ctx.beginPath();

      let prevDay: number | null = null;
      let cachedHour = -Infinity;
      let cachedOffset = 0;
      for (let i = 0; i < bars.length; i++) {
        const t = bars[i].time;
        if (t < fromTime) {
          const hourBucket = Math.floor(t / 3600000);
          if (hourBucket !== cachedHour) {
            cachedHour = hourBucket;
            cachedOffset = tz === 'UTC' || tz === 'Etc/UTC' ? 0 : getZoneOffsetMs(t, tz);
          }
          prevDay = Math.floor((t + cachedOffset) / 86400000);
          continue;
        }
        if (t > toTime) break;
        const hourBucket = Math.floor(t / 3600000);
        if (hourBucket !== cachedHour) {
          cachedHour = hourBucket;
          cachedOffset = tz === 'UTC' || tz === 'Etc/UTC' ? 0 : getZoneOffsetMs(t, tz);
        }
        const dayKey = Math.floor((t + cachedOffset) / 86400000);
        if (prevDay !== null && dayKey !== prevDay) {
          const rawX = typeof coords.timeToX === 'function' ? coords.timeToX(t) : coords.indexToX(i);
          const x = Math.round(rawX) + 0.5;
          if (x >= 0 && x <= dataW) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, coords.height);
          }
        }
        prevDay = dayKey;
      }
      ctx.stroke();
      ctx.restore();
    };
  }

  // Hook wheel zoom to support 'last_candle' (stationary last candle + stationary future margin) and 'cursor' modes
  if (native.input && !native.input._customWheelZoomHooked && typeof native.input.onWheel === 'function') {
    native.input._customWheelZoomHooked = true;
    const origOnWheel = native.input.onWheel;
    const newOnWheel = function (this: any, e: WheelEvent) {
      e.preventDefault();
      this.deps.drawingsClearTransient?.();
      const { x, y } = this.local(e);
      if (this.regionAt(x, y) === 'price' && e.deltaY !== 0) {
        this.deps.beginPriceScale(x, y);
        this.deps.priceScaleBy(e.deltaY * 0.25);
        return;
      }
      const coords = this.deps.getCoords();
      const vp = coords.getViewport();
      const isHoriz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const pan = isHoriz ? e.deltaX : e.shiftKey ? e.deltaY : null;
      if (pan != null) {
        this.deps.apply({
          barSpacing: vp.barSpacing,
          rightOffset: vp.rightOffset + pan / coords.pxPerBar(),
        });
        return;
      }

      const mode: 'last_candle' | 'cursor' = native._zoomMode ?? 'last_candle';
      let anchorLogical: number;
      let anchorX: number;

      if (mode === 'cursor' || (e.ctrlKey || e.metaKey) || coords.barCount <= 0) {
        anchorLogical = coords.xToLogical(x);
        anchorX = x;
      } else {
        const lastBarLogical = coords.barCount - 1;
        const lastBarX = coords.logicalToX(lastBarLogical);
        if (lastBarX >= 0 && lastBarX <= coords.width) {
          anchorLogical = lastBarLogical;
          anchorX = lastBarX;
        } else {
          // Scrolled into older history where the chart is filled with candles: anchor rightmost visible candle
          anchorLogical = Math.max(0, Math.min(lastBarLogical, Math.floor(coords.xToLogical(coords.width))));
          anchorX = coords.logicalToX(anchorLogical);
        }
      }

      const target = Math.max(0.5, Math.min(1000, vp.barSpacing * Math.exp(-e.deltaY * 0.004)));
      this.deps.zoomTo(target, anchorLogical, anchorX);
    };

    const boundOnWheel = newOnWheel.bind(native.input);
    native.input.onWheel = boundOnWheel;
    if (native.input.el) {
      native.input.el.removeEventListener('wheel', origOnWheel);
      native.input.el.addEventListener('wheel', boundOnWheel, { passive: false });
    }
  }

  if (!native._customScalePosHooked && typeof native.syncSize === 'function') {
    native._customScalePosHooked = true;
    native._originalSyncSize = native.syncSize;
    native.syncSize = function () {
      this._originalSyncSize.call(this);
      const isLeft = this._priceScalePosition === 'left';
      const gutterW = this.rightAxisW || 64;
      const shiftCanvases = [
        this.backdropCanvas,
        this.dataCanvas,
        this.volumeCanvas,
        this.vpvrCanvas,
        this.drawingsCanvas,
        ...(this.extLayers || []).map((l: any) => l.canvas),
      ].filter(Boolean);

      for (const cv of shiftCanvases) {
        cv.style.transform = isLeft ? `translateX(${gutterW}px)` : '';
        cv.style.transformOrigin = 'left top';
      }
      if (this.cursorCanvas) {
        this.cursorCanvas.style.transform = '';
      }
    };
  }

  // Unify crosshair Y-axis price chip with the same full-width, dynamic-height scale badge framework
  if (native.crosshairLayer && !native.crosshairLayer._fxChipHooked && typeof native.crosshairLayer.chip === 'function') {
    native.crosshairLayer._fxChipHooked = true;
    native.crosshairLayer._origChip = native.crosshairLayer.chip;
    native.crosshairLayer.chip = function (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      text: string,
      bg: string,
      align: string,
      below = false,
      over = '#000000'
    ) {
      if (below) {
        return this._origChip.call(this, ctx, x, y, text, bg, align, below, over);
      }
      const dpr = native.coords?.dpr || 1;
      const fullW = ctx.canvas.width / dpr;
      const dataW = native.coords?.width ?? fullW - (native.rightAxisW || 64);
      const isLeft = native._priceScalePosition === 'left';
      const ownCols = typeof native.maxOwnScaleColumns === 'function' ? native.maxOwnScaleColumns() : 0;
      const totalAxisW = isLeft ? fullW - dataW : (native.rightAxisW || fullW - dataW);
      const masterW = Math.max(40, totalAxisW - 56 * ownCols);
      const rx = isLeft ? 0 : dataW;
      const w = masterW;

      const fontSize = Math.max(8, Math.min(15, native.scene?.style?.fontSize ?? 11));
      const h = Math.max(16, Math.round(fontSize + 8));
      const fontFamily = native.theme?.fontFamily ?? 'sans-serif';

      const pickTextColor = (colorStr: string): string => {
        const hex = colorStr.trim().replace('#', '');
        if (/^[0-9a-f]{6}$/i.test(hex)) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          return lum > 0.65 ? '#111827' : '#ffffff';
        }
        return '#ffffff';
      };

      ctx.save();
      ctx.font = `${fontSize}px ${fontFamily}`;
      ctx.fillStyle = bg;
      ctx.fillRect(rx, Math.round(y - h / 2), w, h);
      ctx.fillStyle = pickTextColor(bg);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, rx + w / 2, y);
      ctx.restore();
    };
  }

  // Hook crosshair rendering for left scale positioning
  if (native.crosshairLayer && !native.crosshairLayer._customRenderHooked && typeof native.crosshairLayer.render === 'function') {
    native.crosshairLayer._customRenderHooked = true;
    native.crosshairLayer._origRender = native.crosshairLayer.render;
    native.crosshairLayer.render = function (
      scene: any,
      coords: any,
      theme: any,
      separatorHoverY: any = null,
      external: any = null
    ) {
      if (native._priceScalePosition === 'left') {
        this.shade = null;
        const ctx = this.ctx;
        const canvas = this.canvas;
        if (!ctx || !canvas) return;
        const dpr = coords.dpr || 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);
        if (separatorHoverY !== null && typeof this.drawSeparatorHover === 'function') {
          this.drawSeparatorHover(ctx, canvas.width / dpr, theme, separatorHoverY);
        }
        if (external && typeof this.drawExternal === 'function') {
          this.drawExternal(ctx, external, scene, coords, theme);
        }
        const ch = scene.crosshair;
        const dataW = coords.width;
        const dataH = coords.height;
        if (!ch || ch.x < 0 || ch.x > dataW || ch.y < 0 || ch.y > dataH) return;
        const cs = scene.style.crosshair;
        const ov = scene.crosshairOverride;
        const vertical = ov?.vertical !== false;
        const horizontal = ov?.horizontal !== false;
        const gutterW = native.rightAxisW || 64;
        const fullW = canvas.width / dpr;

        ctx.font = `${scene.style.fontSize}px ${theme.fontFamily}`;
        ctx.textBaseline = 'middle';
        const logical = Math.round(coords.xToLogical(ch.x));
        const rawX = coords.logicalToX(logical);
        const wLine = ov?.width ?? cs.width ?? 1;
        const x = Math.round(rawX + gutterW) + (wLine % 2 === 1 ? 0.5 : 0);

        ctx.strokeStyle = ov?.color ?? cs.color ?? theme.textColor;
        ctx.lineWidth = wLine;
        ctx.globalAlpha = ov?.opacity ?? cs.opacity ?? 1;
        const st = ov?.style ?? cs.style;
        if (st === 'dashed') ctx.setLineDash([4, 4]);
        else if (st === 'dotted') ctx.setLineDash([1, 2]);
        else ctx.setLineDash([]);

        ctx.beginPath();
        if (vertical) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, dataH);
        }
        if (horizontal) {
          ctx.moveTo(gutterW, Math.round(ch.y) + 0.5);
          ctx.lineTo(fullW, Math.round(ch.y) + 0.5);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        ctx.globalAlpha = 1;

        let pane: any;
        for (const p of scene.panes.values()) {
          if (ch.y >= p.bounds.top && ch.y <= p.bounds.top + p.bounds.height) {
            pane = p;
            break;
          }
        }
        const chipBg = cs.labelBackground ?? theme.borderColor;
        if (horizontal && pane && pane.axisFormat !== 'none') {
          const price = coords.yToPrice(ch.y, pane.scale, pane.bounds);
          let priceText: string;
          if (typeof scene.format?.price === 'function') {
            priceText = scene.format.price(price, { surface: 'crosshair', mintick: scene.priceMintick });
          } else {
            priceText = String(price.toFixed(2));
          }
          const w = ctx.measureText(priceText).width + 8;
          const chipX = gutterW - w - 1;
          this.chip(ctx, chipX, ch.y, priceText, chipBg, 'left', false, theme.background);
        }
        if (vertical) {
          const time = coords.logicalToTime(logical);
          let timeText: string;
          if (typeof scene.format?.timeStamp === 'function') {
            timeText = scene.format.timeStamp(time, { timeZone: scene.timezone });
          } else {
            timeText = new Date(time).toISOString().slice(11, 19);
          }
          this.chip(ctx, x, dataH + 1, timeText, chipBg, 'center', true, theme.background);
        }
        return;
      }
      return this._origRender.call(this, scene, coords, theme, separatorHoverY, external);
    };
  }

  // Hook input coordinate translation when price scale is on the left
  if (native.input && !native.input._customLocalHooked && typeof native.input.local === 'function') {
    native.input._customLocalHooked = true;
    native.input._originalLocal = native.input.local;
    native.input.local = function (e: PointerEvent | MouseEvent) {
      const pt = this._originalLocal.call(this, e);
      if (native._priceScalePosition === 'left') {
        const gutterW = native.rightAxisW || 64;
        return { x: pt.x - gutterW, y: pt.y };
      }
      return pt;
    };
  }

  if (native.input && !native.input._customRegionAtHooked && typeof native.input.regionAt === 'function') {
    native.input._customRegionAtHooked = true;
    native.input._originalRegionAt = native.input.regionAt;
    native.input.regionAt = function (x: number, y: number) {
      if (native._priceScalePosition === 'left') {
        const c = this.deps.getCoords();
        if (this.paneResize && y <= c.height && this.deps.paneSeparatorAt(y)) return 'separator';
        if (this.axisDrag) {
          if (x < 0 && y <= c.height) return 'price';
          if (y > c.height && x >= 0) return 'time';
        }
        return 'data';
      }
      return this._originalRegionAt.call(this, x, y);
    };
  }

  // Clamp scale fontSize to 8px-15px
  if (native.scene?.style && typeof native.scene.style.fontSize === 'number') {
    native.scene.style.fontSize = Math.max(8, Math.min(15, native.scene.style.fontSize));
  }

  // Hook chrome price axes drawing for both left and right positioning (even centered margins)
  if (native.chrome && !native.chrome._customDrawPriceAxesHooked && typeof native.chrome.drawPriceAxes === 'function') {
    native.chrome._customDrawPriceAxesHooked = true;
    native.chrome._originalDrawPriceAxes = native.chrome.drawPriceAxes;
    native.chrome.drawPriceAxes = function (
      ctx: CanvasRenderingContext2D,
      scene: any,
      coords: any,
      theme: any,
      dataW: number,
      panes: any[]
    ) {
      const isLeft = native._priceScalePosition === 'left';
      const fullW = ctx.canvas.width / coords.dpr;
      const ownCols = typeof native.maxOwnScaleColumns === 'function' ? native.maxOwnScaleColumns() : 0;
      const totalAxisW = isLeft ? fullW - dataW : (native.rightAxisW || fullW - dataW);
      const masterW = Math.max(40, totalAxisW - 56 * ownCols);
      const borderX = isLeft ? fullW - dataW + 0.5 : dataW + 0.5;
      const textCenterX = isLeft ? masterW / 2 : dataW + masterW / 2;

      ctx.strokeStyle = scene.style.borderColor ?? theme.borderColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(borderX, 0);
      ctx.lineTo(borderX, coords.height);
      ctx.stroke();

      if (!scene.showAxisLabels) return;
      const clampedFs = Math.max(8, Math.min(15, scene.style?.fontSize ?? 11));
      ctx.fillStyle = this.axisTextColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const font = `${clampedFs}px ${theme.fontFamily}`;
      const majorFont = `600 ${font}`;
      ctx.font = font;
      const alpha = ctx.globalAlpha;
      for (const pane of panes) {
        if (pane.collapsed) continue;
        for (const t of this.axisTicks.ticksFor(scene, pane, coords)) {
          const y = coords.priceToY(t.price, pane.scale, pane.bounds);
          if (y < pane.bounds.top + 6 || y > pane.bounds.top + pane.bounds.height - 4) continue;
          if (t.major === true) ctx.font = majorFont;
          else if (t.major === false) ctx.globalAlpha = alpha * 0.5;
          ctx.fillText(t.label, textCenterX, y);
          if (t.major === true) ctx.font = font;
          else if (t.major === false) ctx.globalAlpha = alpha;
        }
        if (pane.axisBands) {
          for (const b of pane.axisBands) {
            const y = pane.bounds.top + b.frac * pane.bounds.height;
            if (y < pane.bounds.top + 6 || y > pane.bounds.top + pane.bounds.height - 4) continue;
            ctx.fillText(b.label, textCenterX, y);
          }
        }
      }
      ctx.textAlign = 'start';
    };
  }

  // Hook chrome price line, countdown, and drawing price labels on the price scale
  if (native.chrome && !native.chrome._customDrawPriceLineHooked && typeof native.chrome.drawPriceLineAndCountdown === 'function') {
    native.chrome._customDrawPriceLineHooked = true;
    native.chrome._originalDrawPriceLine = native.chrome.drawPriceLineAndCountdown;
    native.chrome.drawPriceLineAndCountdown = function (
      ctx: CanvasRenderingContext2D,
      scene: any,
      coords: any,
      theme: any,
      dataW: number,
      pricePane: any
    ) {
      if (!pricePane || pricePane.collapsed || pricePane.bounds.height <= 0) return;

      const isLeft = native._priceScalePosition === 'left';
      const fullW = ctx.canvas.width / coords.dpr;
      const ownCols = typeof native.maxOwnScaleColumns === 'function' ? native.maxOwnScaleColumns() : 0;
      const totalAxisW = isLeft ? fullW - dataW : (native.rightAxisW || fullW - dataW);
      const masterW = Math.max(40, totalAxisW - 56 * ownCols);
      const scaleX = isLeft ? 0 : dataW;
      const scaleW = Math.max(40, masterW);

      const fontSize = Math.max(8, Math.min(15, scene.style?.fontSize ?? 11));
      const badgeH = Math.max(16, Math.round(fontSize + 8));
      const font = `${fontSize}px ${theme.fontFamily}`;

      const pickTextColor = (bg: string): string => {
        const hex = bg.trim().replace('#', '');
        if (/^[0-9a-f]{6}$/i.test(hex)) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          return lum > 0.65 ? '#111827' : '#ffffff';
        }
        return '#ffffff';
      };

      const resolveDecimals = (): number => {
        if (typeof scene.priceMintick === 'number' && Number.isFinite(scene.priceMintick) && scene.priceMintick > 0) {
          return Math.max(0, Math.min(8, Math.round(-Math.log10(scene.priceMintick))));
        }
        const axisTicks: any[] | undefined = native.priceAxisTicks?.lastTicks;
        if (Array.isArray(axisTicks) && axisTicks.length > 0) {
          let maxDec = -1;
          for (const tick of axisTicks) {
            const lbl = typeof tick?.label === 'string' ? tick.label.trim() : '';
            const dotIdx = lbl.indexOf('.');
            if (dotIdx >= 0) {
              const frac = lbl.slice(dotIdx + 1).replace(/[^0-9]/g, '');
              if (frac.length > maxDec) maxDec = frac.length;
            } else if (lbl.length > 0 && maxDec < 0) {
              maxDec = 0;
            }
          }
          if (maxDec >= 0) return Math.min(8, maxDec);
        }
        const lastClose = scene.bars?.[scene.bars.length - 1]?.close;
        if (typeof lastClose === 'number' && Number.isFinite(lastClose)) {
          return Math.abs(lastClose) >= 500 ? 2 : Math.abs(lastClose) >= 20 ? 3 : 5;
        }
        return 5;
      };
      const decimals = resolveDecimals();

      // Always use toFixed for badge labels - Vela format.price adaptively shortens
      // values by surface/uniqueness (gives 1.09 instead of 1.09400).
      const formatPrice = (p: number): string => p.toFixed(decimals);

      // Guard Vela format.price against calls without options (prevents mode crash on init).
      if (scene.format && scene.format.price && !scene.format._fxOptionsGuarded) {
        scene.format._fxOptionsGuarded = true;
        const _origFmtPrice = scene.format.price.bind(scene.format);
        scene.format.price = (p: number, opts?: any) =>
          _origFmtPrice(p, opts != null ? opts : { surface: 'lastPrice', mintick: scene.priceMintick });
      }

      const drawScaleBadge = (yPos: number, text: string, bgColor: string) => {
        ctx.save();
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = bgColor;
        ctx.fillRect(scaleX, Math.round(yPos - badgeH / 2), scaleW, badgeH);
        ctx.fillStyle = pickTextColor(bgColor);
        ctx.fillText(text, scaleX + scaleW / 2, yPos);
        ctx.restore();
      };

      // 1. Render all visible drawings' price labels on the price scale (same style as current price label)
      const drawings: any[] = native.userDrawings?.drawings ?? [];
      for (const d of drawings) {
        if (!d || !d.visible) continue;
        if (d.paneId && pricePane.id && d.paneId !== pricePane.id) continue;

        const tags: Array<{ price: number; color: string }> = [];
        if (d.type === 'position' && Array.isArray(d.anchors) && d.anchors.length >= 3) {
          tags.push({ price: d.anchors[0].price, color: d.style?.lineColor || '#2962ff' });
          tags.push({ price: d.anchors[1].price, color: d.lossColor || '#ef4444' });
          tags.push({ price: d.anchors[2].price, color: d.profitColor || '#22c55e' });
        } else if (Array.isArray(d.anchors) && d.anchors.length > 0) {
          const lineColor = d.style?.lineColor || '#2962ff';
          const seenPrices: number[] = [];
          for (const a of d.anchors) {
            if (typeof a?.price !== 'number' || !Number.isFinite(a.price)) continue;
            if (seenPrices.some((sp) => Math.abs(sp - a.price) < 1e-9)) continue;
            seenPrices.push(a.price);
            tags.push({ price: a.price, color: lineColor });
          }
        }

        for (const tag of tags) {
          const py = coords.priceToY(tag.price, pricePane.scale, pricePane.bounds);
          if (!Number.isFinite(py) || py < pricePane.bounds.top || py > pricePane.bounds.top + pricePane.bounds.height) {
            continue;
          }
          drawScaleBadge(py, formatPrice(tag.price), tag.color);
        }
      }

      // 2. Render current price line + current price label (on top of drawing tags)
      const n = scene.bars.length;
      if (n === 0 || scene.candlesHidden) return;
      const last = scene.bars[n - 1];
      const y = coords.priceToY(last.close, pricePane.scale, pricePane.bounds);
      if (y < pricePane.bounds.top || y > pricePane.bounds.top + pricePane.bounds.height) return;

      const color =
        typeof this.priceElementColor === 'function'
          ? this.priceElementColor(scene, coords, theme, last)
          : theme.textColor || '#ffffff';

      if (scene.showPriceLine) {
        const yy = Math.round(y) + 0.5;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(isLeft ? masterW : 0, yy);
        ctx.lineTo(isLeft ? fullW : dataW, yy);
        ctx.stroke();
        ctx.restore();
      }

      let cdText: string | null = null;
      if (scene.showCountdown && coords.barInterval > 0) {
        const remaining = last.time + coords.barInterval - Date.now();
        if (remaining > 0) {
          const formatted = formatBarCountdown(remaining, coords.barInterval);
          cdText = formatted || null;
        }
      }

      if (!scene.showPriceLabel && cdText === null) return;
      if (scene.showPriceLabel && cdText !== null) {
        const top = Math.round(y - badgeH / 2);
        ctx.save();
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = color;
        ctx.fillRect(scaleX, top, scaleW, badgeH * 2);
        ctx.fillStyle = pickTextColor(color);
        ctx.fillText(formatPrice(last.close), scaleX + scaleW / 2, top + badgeH / 2);
        ctx.fillText(cdText, scaleX + scaleW / 2, top + badgeH * 1.5);
        ctx.restore();
        return;
      }
      drawScaleBadge(y, scene.showPriceLabel ? formatPrice(last.close) : cdText ?? '', color);
    };
  }

  // 2. Scale Border Color & Visibility (follows theme --border-default unless manually overridden)
  const scaleBorderVisible = extras?.scaleBorderVisible ?? true;
  const rawColor = extras?.scaleBorderColor || config?.priceScale?.borderColor;
  let themeBorder = '#262b3d';
  if (typeof document !== 'undefined') {
    const cssVal = getComputedStyle(document.documentElement).getPropertyValue('--border-default').trim();
    if (cssVal) themeBorder = cssVal;
  }
  const hasManualOverride =
    Boolean(extras?.scaleBorderColorManual) && Boolean(rawColor && rawColor !== 'rgba(0, 0, 0, 0)');
  const storedColor = hasManualOverride ? (rawColor as string) : themeBorder;
  if (!scaleBorderVisible) {
    if (native.scene?.style) {
      native.scene.style.borderColor = 'rgba(0, 0, 0, 0)';
    }
  } else {
    if (native.scene?.style) {
      native.scene.style.borderColor = storedColor;
    }
  }

  // 3. Automatic scale width based on displayed text and content size (with balanced margins)
  if (!native._customRefreshAxisWidthHooked && typeof native.refreshAxisWidth === 'function') {
    native._customRefreshAxisWidthHooked = true;
    native._originalRefreshAxisWidth = native.refreshAxisWidth;
    native.refreshAxisWidth = function () {
      const fontSize = Math.max(8, Math.min(15, this.scene?.style?.fontSize ?? 11));
      const fontFamily = this.theme?.fontFamily ?? 'sans-serif';
      const boldFont = `600 ${fontSize}px ${fontFamily}`;
      let sampleText = '1.00000';
      let maxMeasured = measurePriceTextWidth(sampleText, boldFont);

      if (
        this.priceAxisTicks &&
        Array.isArray(this.priceAxisTicks.lastTicks) &&
        this.priceAxisTicks.lastTicks.length > 0
      ) {
        for (const tick of this.priceAxisTicks.lastTicks) {
          if (tick.label) {
            const w = measurePriceTextWidth(tick.label, boldFont);
            if (w > maxMeasured) {
              maxMeasured = w;
              sampleText = tick.label;
            }
          }
        }
      }
      if (this.scene?.bars?.length > 0) {
        const lastClose = this.scene.bars[this.scene.bars.length - 1]?.close;
        if (typeof lastClose === 'number' && Number.isFinite(lastClose)) {
          const mt = this.scene.priceMintick;
          let decimals =
            typeof mt === 'number' && Number.isFinite(mt) && mt > 0
              ? Math.max(0, Math.min(8, Math.round(-Math.log10(mt))))
              : -1;
          if (decimals < 0 && Array.isArray(this.priceAxisTicks?.lastTicks)) {
            for (const tick of this.priceAxisTicks.lastTicks) {
              const lbl = typeof tick?.label === 'string' ? tick.label.trim() : '';
              const dotIdx = lbl.indexOf('.');
              if (dotIdx >= 0) {
                const frac = lbl.slice(dotIdx + 1).replace(/[^0-9]/g, '');
                if (frac.length > decimals) decimals = frac.length;
              }
            }
          }
          if (decimals < 0) {
            decimals = Math.abs(lastClose) >= 500 ? 2 : Math.abs(lastClose) >= 20 ? 3 : 5;
          }
          const lastText = lastClose.toFixed(decimals);
          const lw = measurePriceTextWidth(lastText, boldFont);
          if (lw > maxMeasured) maxMeasured = lw;
        }
        const lastBar = this.scene.bars[this.scene.bars.length - 1];
        if (
          this.scene.showCountdown &&
          this.coords?.barInterval > 0 &&
          typeof lastBar?.time === 'number'
        ) {
          const remaining = lastBar.time + this.coords.barInterval - Date.now();
          const cdText = remaining > 0 ? formatBarCountdown(remaining, this.coords.barInterval) : '';
          if (cdText) {
            const cdWidth = measurePriceTextWidth(cdText, `${fontSize}px ${fontFamily}`);
            if (cdWidth > maxMeasured) maxMeasured = cdWidth;
          }
        }
      }

      const masterW = Math.max(52, Math.min(140, Math.ceil(maxMeasured + 20)));
      const axisColW = 56;
      const w =
        masterW +
        axisColW *
          (typeof this.maxOwnScaleColumns === 'function' ? this.maxOwnScaleColumns() : 0);
      if (w === this.rightAxisW) return false;
      this.rightAxisW = w;
      this.publishGutters?.();
      if (this.coords?.width > 0) this.syncSize?.();
      return true;
    };
  }

  // Sync chrome price-scale drawing labels on every userDrawings.render() (60fps during drag)
  if (
    native.userDrawings &&
    !native.userDrawings._fxChromeSyncHooked &&
    typeof native.userDrawings.render === 'function'
  ) {
    native.userDrawings._fxChromeSyncHooked = true;
    let inPaintData = false;
    if (typeof native.paintData === 'function' && !native._fxPaintDataFlagHooked) {
      native._fxPaintDataFlagHooked = true;
      const origPaintData = native.paintData;
      native.paintData = function (...args: unknown[]) {
        inPaintData = true;
        try {
          return origPaintData.apply(this, args);
        } finally {
          inPaintData = false;
        }
      };
    }
    const origUserDrawingsRender = native.userDrawings.render;
    native.userDrawings.render = function (...args: unknown[]) {
      const res = origUserDrawingsRender.apply(this, args);
      if (
        !inPaintData &&
        native.paintedData &&
        native.chrome?.render &&
        native.scene &&
        native.coords &&
        native.theme
      ) {
        native.chrome.render(native.scene, native.coords, native.theme, native.axisSurface?.());
      }
      return res;
    };
  }

  // Always compute dynamic auto-width based on content
  native.refreshAxisWidth?.();
  native.syncSize?.();

  // 4. Time Scale Labels (All three controls)
  // 4A. Time Scale Labels visibility
  if (extras?.showTimeScaleLabels !== undefined) {
    native._hideTimeScaleLabels = !extras.showTimeScaleLabels;
  }

  if (native.chrome && !native.chrome._customDrawTimeAxisHooked && typeof native.chrome.drawTimeAxis === 'function') {
    native.chrome._customDrawTimeAxisHooked = true;
    native.chrome._originalDrawTimeAxis = native.chrome.drawTimeAxis;
    native.chrome.drawTimeAxis = function (
      ctx: CanvasRenderingContext2D,
      scene: any,
      coords: any,
      theme: any,
      dataW: number,
      dataH: number,
      fullH: number
    ) {
      const isLeft = native._priceScalePosition === 'left';
      const gutterW = isLeft ? (ctx.canvas.width / coords.dpr) - dataW : 0;
      const startX = isLeft ? gutterW : 0;
      const endX = isLeft ? ctx.canvas.width / coords.dpr : dataW;

      ctx.strokeStyle = scene.style.borderColor ?? theme.borderColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(startX, dataH + 0.5);
      ctx.lineTo(endX, dataH + 0.5);
      ctx.stroke();

      if (!scene.showAxisLabels || native._hideTimeScaleLabels) return;

      if (isLeft) {
        ctx.fillStyle = this.axisTextColor;
        ctx.textAlign = 'center';
        const y = dataH + (fullH - dataH) / 2;
        const tr = coords.visibleTimeRange();
        const tz = scene.timezone || native._resolvedTimezone || 'UTC';
        const offset = getZoneOffsetMs((tr.from + tr.to) / 2, tz);
        const target = Math.max(3, Math.min(8, Math.floor(dataW / 64)));
        const format = scene.format;
        const ticks = typeof this.timeTicks === 'function'
          ? this.timeTicks(tr.from, tr.to, target, offset, format)
          : [];
        for (const tick of ticks) {
          const x = coords.timeToX(tick.time) + gutterW;
          if (x >= gutterW + 20 && x <= endX - 20) {
            ctx.fillText(tick.label, x, y);
          }
        }
        ctx.textAlign = 'start';
        return;
      }
      return this._originalDrawTimeAxis.call(this, ctx, scene, coords, theme, dataW, dataH, fullH);
    };
  }

  // 4B. Day of week in time chips and date labels
  if (extras?.showTimeScaleDayOfWeek !== undefined) {
    native._showTimeScaleDayOfWeek = Boolean(extras.showTimeScaleDayOfWeek);
    if (native.scene?.format) {
      if (!native.scene.format._origTimeTick && typeof native.scene.format.timeTick === 'function') {
        native.scene.format._origTimeTick = native.scene.format.timeTick;
        native.scene.format.timeTick = function (t: number, opts: any) {
          let res = this._origTimeTick(t, opts);
          if (native._showTimeScaleDayOfWeek && typeof t === 'number' && !isNaN(t)) {
            try {
              const d = new Date(t + (opts?.offsetMs || 0));
              const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
              const dayName = days[d.getUTCDay()];
              if (typeof res === 'string' && !res.startsWith(dayName)) {
                res = `${dayName} ${res}`;
              }
            } catch {
              /* ignore */
            }
          }
          return res;
        };
      }
      if (!native.scene.format._origTimeStamp && typeof native.scene.format.timeStamp === 'function') {
        native.scene.format._origTimeStamp = native.scene.format.timeStamp;
        native.scene.format.timeStamp = function (ms: number, opts: any) {
          let res = this._origTimeStamp(ms, opts);
          if (native._showTimeScaleDayOfWeek && typeof ms === 'number' && !isNaN(ms)) {
            try {
              const d = new Date(ms);
              const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
              const dayName = days[d.getUTCDay()];
              if (typeof res === 'string' && !res.startsWith(dayName)) {
                res = `${dayName} ${res}`;
              }
            } catch {
              /* ignore */
            }
          }
          return res;
        };
      }
    }
  }

  // 4C. Crosshair chips visibility (price and time axis chips)
  if (extras?.showPriceScaleCrosshairLabel !== undefined) {
    const hidePrice = !extras.showPriceScaleCrosshairLabel;
    native._hidePriceScaleCrosshairLabel = hidePrice;
    if (native.crosshairLayer) {
      native.crosshairLayer._hidePriceScaleCrosshairLabel = hidePrice;
    }
  }
  if (extras?.showTimeScaleCrosshairLabel !== undefined) {
    const hideTime = !extras.showTimeScaleCrosshairLabel;
    native._hideTimeScaleCrosshairLabel = hideTime;
    if (native.crosshairLayer) {
      native.crosshairLayer._hideTimeScaleCrosshairLabel = hideTime;
    }
  }

  // 5. Price Label Density (Compact / Normal / Dense)
  const density = extras?.priceLabelDensity ?? 'normal';
  const tickSource = native.priceAxisTicks;
  if (tickSource && typeof tickSource.setHook === 'function') {
    if (density === 'normal') {
      tickSource.setHook(null);
    } else if (density === 'compact') {
      // Half density: filter out alternate ticks
      tickSource.setHook((ctx: any) => {
        const defaults = ctx.defaults || [];
        if (defaults.length <= 3) return defaults;
        const filtered = defaults.filter((_: any, i: number) => i % 2 === 0);
        return filtered.length >= 2 ? filtered : defaults;
      });
    } else if (density === 'dense') {
      // Double density: cleanly insert intermediate ticks
      tickSource.setHook((ctx: any) => {
        const defaults = ctx.defaults || [];
        if (defaults.length < 2) return defaults;
        const expanded: any[] = [];
        for (let i = 0; i < defaults.length; i++) {
          const curr = defaults[i];
          expanded.push(curr);
          if (i < defaults.length - 1) {
            const next = defaults[i + 1];
            const midPrice = (curr.price + next.price) / 2;
            const d1 = (curr.label.split('.')[1] || '').length;
            const d2 = (next.label.split('.')[1] || '').length;
            const decimals = Math.max(d1, d2) + (midPrice % 1 !== 0 ? 1 : 0);
            expanded.push({
              price: midPrice,
              label: midPrice.toFixed(decimals),
              major: false,
            });
          }
        }
        return expanded;
      });
    }
  }

  // Request redraw of all plot and cursor layers
  if (typeof native.renderCrosshairLayer === 'function') {
    try {
      native.renderCrosshairLayer();
    } catch {
      /* ignore */
    }
  }
  if (native.scheduler && typeof native.scheduler.invalidate === 'function') {
    native.scheduler.invalidate(4);
  } else if (typeof native.renderFrame === 'function') {
    native.renderFrame(4);
  }

  // 6. Native Timezone and 12h/24h hourCycle settings
  applyTimezoneSettings(native, config, extras);
}

/**
 * Resolves the effective broker server timezone:
 * In manual mode, the user's manual selection is authoritative.
 * In auto mode, the auto-detected server timezone is used (falling back to Europe/Athens).
 */
export function resolveEffectiveBrokerTimezone(settings?: {
  timezoneAdjustmentEnabled?: boolean;
  brokerTimezoneMode?: 'auto' | 'manual';
  brokerTimezoneLabel?: string;
  autoDetectedBrokerTimezone?: string;
  calibratedBrokerTimezone?: string;
  brokerTimezoneCalibrated?: boolean;
}): string {
  if (settings?.timezoneAdjustmentEnabled || settings?.brokerTimezoneMode === 'manual') {
    return settings?.brokerTimezoneLabel || 'Europe/Athens';
  }
  if (settings?.brokerTimezoneCalibrated && settings?.calibratedBrokerTimezone) {
    return settings.calibratedBrokerTimezone;
  }
  return settings?.autoDetectedBrokerTimezone || settings?.brokerTimezoneLabel || 'Europe/Athens';
}

/**
 * Resolves the effective display timezone:
 * If the user has selected a specific target timezone (e.g. Asia/Kolkata, UTC, etc.), display in that timezone.
 * If target timezone is 'exchange' or unset, display in broker's server timezone.
 */
export function resolveEffectiveTimezone(settings?: {
  timezoneAdjustmentEnabled?: boolean;
  brokerTimezoneLabel?: string;
  userTimezoneLabel?: string;
  brokerTimezoneMode?: 'auto' | 'manual';
  autoDetectedBrokerTimezone?: string;
  calibratedBrokerTimezone?: string;
  brokerTimezoneCalibrated?: boolean;
}): string {
  const userTz = settings?.userTimezoneLabel;
  if (userTz && userTz !== 'exchange') {
    return userTz;
  }
  return resolveEffectiveBrokerTimezone(settings);
}

/**
 * Applies native timezone and 12h/24h hourCycle settings directly to Vela's native APIs.
 */
export function applyTimezoneSettings(
  targetRendererOrChart: any,
  config?: DeepPartial<ChartConfig>,
  extras?: VelaCanvasExtras
): void {
  const native = resolveNativeRenderer(targetRendererOrChart);
  if (!native) return;

  const effectiveZone = resolveEffectiveTimezone({
    timezoneAdjustmentEnabled: extras?.timezoneAdjustmentEnabled,
    brokerTimezoneLabel: extras?.brokerTimezoneLabel,
    userTimezoneLabel: extras?.userTimezoneLabel || config?.timeScale?.timezone,
    brokerTimezoneMode: extras?.brokerTimezoneMode,
    autoDetectedBrokerTimezone: extras?.autoDetectedBrokerTimezone,
    calibratedBrokerTimezone: extras?.calibratedBrokerTimezone,
    brokerTimezoneCalibrated: extras?.brokerTimezoneCalibrated,
  });

  native._effectiveTimezone = effectiveZone;
  native._resolvedTimezone = effectiveZone;

  if (native.scene) {
    native.scene.timezone = effectiveZone;
  }

  // Apply hourCycle to localeState if chart/workspace exposes setLocale
  const timeFormat = extras?.timeFormat ?? '24h';
  const hourCycle = timeFormat === '12h' ? 'h12' : 'h23';

  if (native.chart && typeof native.chart.setLocale === 'function') {
    try {
      native.chart.setLocale({ hourCycle });
    } catch {
      /* ignore */
    }
  } else if (typeof native.setLocale === 'function') {
    try {
      native.setLocale({ hourCycle });
    } catch {
      /* ignore */
    }
  } else if (native.workspace && typeof native.workspace.setLocale === 'function') {
    try {
      native.workspace.setLocale({ hourCycle });
    } catch {
      /* ignore */
    }
  }

  if (native.i18n && typeof native.i18n.update === 'function') {
    try {
      native.i18n.update({ hourCycle });
      if (typeof native.setLocalization === 'function' && native.rootAttrs) {
        native.setLocalization(native.i18n, native.rootAttrs);
      }
    } catch {
      /* ignore */
    }
  }

  // Invalidate scheduler to repaint time axis ticks and crosshair immediately
  if (native.scheduler && typeof native.scheduler.invalidate === 'function') {
    native.scheduler.invalidate(4);
  } else if (typeof native.renderFrame === 'function') {
    native.renderFrame(4);
  }
  if (typeof native.renderCrosshairLayer === 'function') {
    try {
      native.renderCrosshairLayer();
    } catch {
      /* ignore */
    }
  }
}
