import {
  registerRendererDefaults,
  Vela,
  type ChartConfig,
  type OHLCV,
  type VelaDeps,
  type VelaOptions,
  type VisibleRange,
} from '@luxalgo/vela';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { applyVelaStatuslineMeta, type VelaStatuslineCellLike } from './velaStatuslineSync.ts';
import {
  alignLiveBarWithPreviousClose,
  chartSettingsToVelaConfig,
  clearInlineMarketData,
  createVelaDataProvider,
  createVelaMarketDataFeed,
  type VelaPreparedDataset,
  type VelaVisualOptions,
} from './velaDatasetAdapter.ts';
import {
  installVelaPositionEnhancements,
  registerVelaPositionLayerContext,
} from '../tools/rr/velaPositionEnhancer.ts';
import {
  installVelaLineEnhancements,
  registerVelaLineEnhancements,
} from '../tools/line/velaLineEnhancer.ts';
import { registerVelaSettingsDialogStyler } from '../tools/velaSettingsDialogStyler.ts';
import { registerVelaFloatingToolbarStyler } from '../tools/velaFloatingToolbarStyler.ts';
import { installLeftEdgeBackfillOnChart } from './leftEdgeBackfill.ts';
import { loadVelaSymbolConfig } from './velaSymbolSettings.ts';
import {
  loadVelaCanvasConfig,
  applyVelaBackground,
  extractCustomMediaFromSources,
  applyCrosshairSettings,
  applyScaleSettings,
  resolveEffectiveBrokerTimezone,
  resolveEffectiveTimezone,
  type VelaCanvasExtras,
} from './velaCanvasSettings.ts';
import { disableVelaBuiltInHistoryShortcuts } from '../state/chartHistoryController.ts';
import {
  createPineEngine,
  registerPineEngineOnChart,
  terminatePineEngine,
  type ManagedPineEngine,
} from '../../pine-script/pineEngineFactory.ts';

export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends (infer U)[]
    ? DeepPartial<U>[]
    : T[P] extends readonly (infer U)[]
    ? readonly DeepPartial<U>[]
    : T[P] extends object
    ? DeepPartial<T[P]>
    : T[P];
};

export interface ResetRatioCalculation {
  status: 'ok' | 'out_of_viewport' | 'no_data' | 'no_renderer';
  ratio?: number;
  percent?: number;
  refX?: number;
  chartWidth?: number;
}

export interface VelaChartHandle {
  readonly datasetKey: string;
  readonly importId: string;
  readonly barCount: number;
  getChart(): VelaChartInstanceLike | null;
  getDataset(): VelaPreparedDataset;
  getRevealedBars(): readonly OHLCV[];
  updateFormingBar(bar: OHLCV): void;
  setStatuslineMeta(brokerName: string, isLive: boolean): void;
  getCanonicalReplayCursor?(): number | null;
  syncReplayCutPoint?(cursorTime: number, options?: { preserveSource?: boolean }): void;
  resolveReplayStepBackwardCursor?(prevBarTime: number): number;
  resize(): void;
  resetView(overrideRatio?: number, replayTimestamp?: number | null, instant?: boolean): void;
  calculateCurrentResetRatio(replayTimestamp?: number | null): ResetRatioCalculation;
  zoomIn(): void;
  zoomOut(): void;
  panLeft(): void;
  panRight(): void;
  getConfig(): ChartConfig | null;
  applyConfig(config: DeepPartial<ChartConfig>, extras?: VelaCanvasExtras): void;
  applyVisualOptions(options: VelaVisualOptions): void;
  updateDataset(nextDataset: VelaPreparedDataset, options?: { isTimeframeSwitch?: boolean }): Promise<void>;
  destroy(): void;
}

export type VelaChartInstanceLike = Pick<
  Vela,
  'ready' | 'resize' | 'setTheme' | 'on' | 'destroy' | 'renderer'
> &
  Partial<Pick<Vela, 'setMarket' | 'getVisibleRange' | 'setVisibleRange' | 'drawings'>> & {
    /** Returns a PNG data URL of the chart's current frame, re-rendered fresh by Vela. */
    screenshot?: () => string | null;
    /** Returns the raw offscreen canvas Vela used to render the screenshot. */
    screenshotCanvas?: () => HTMLCanvasElement | null;
  };

export interface VelaControllerDeps {
  createVela?: (
    container: HTMLElement,
    options: VelaOptions,
    deps: VelaDeps
  ) => VelaChartInstanceLike;
  registerDefaults?: (defaults: Record<string, unknown>) => void;
  observeResize?: (
    target: HTMLElement,
    onResize: (width: number, height: number) => void
  ) => () => void;
}

let defaultsRegistered = false;

function ensureRendererDefaults(
  registerFn?: (defaults: Record<string, unknown>) => void
): void {
  if (defaultsRegistered) return;
  try {
    (registerFn ?? registerRendererDefaults)({ attribution: false, settings: false });
    defaultsRegistered = true;
  } catch {
    // Non-fatal if already initialized or mocked without renderer defaults.
  }
}

export function resetRendererDefaultsFlagForTests(): void {
  defaultsRegistered = false;
}

export interface VelaCoordsLike {
  width: number;
  barCount: number;
  spacingScale: number;
  rightEdgeLogical: number;
  pxPerBar(): number;
  getViewport(): { barSpacing: number; rightOffset: number };
  setViewport(vp: { barSpacing: number; rightOffset: number }): void;
  timeToLogical(timeMs: number): number;
  logicalToTime(logical: number): number;
  logicalToX(logical: number): number;
  xToLogical(x: number): number;
  timeToX?(timeMs: number): number;
}

export interface VelaNativeRendererLike {
  coords?: VelaCoordsLike;
  animScroll?: { on?: boolean; tau?: number; set?(tau: number): void };
  animZoom?: { on?: boolean; tau?: number; set?(tau: number): void };
  zoomByStep?(dir: number): void;
  zoomTo?(target: number, anchorLogical: number, anchorX: number): void;
  applyViewport?(vp: { barSpacing: number; rightOffset: number }): void;
  clampViewport?(barSpacing: number, rightOffset: number): { barSpacing: number; rightOffset: number };
  glideRightOffset?(target: number): void;
  scrollToRealtime?(): void;
  resetView?(): void;
  reframeKeepZoom?(): void;
  panBy?(fraction: number): void;
  panByBars?(bars: number): void;
  applyFeature?(feature: string, val: unknown): void;
  applyConfig?(config: unknown): void;
  getConfig?(): ChartConfig;
  scene?: {
    panes?: Map<unknown, { manualScale: unknown }>;
    indicatorScales?: Map<unknown, { manualScale: unknown }>;
  };
  axisScaleButtons?: { reposition?(): void };
  scheduler?: { invalidate?(tier: number): void };
  emitViewportChange?(): void;
}

interface ChartContainerCandidate {
  coords?: VelaCoordsLike;
  rendererPort?: VelaNativeRendererLike;
  renderer?: VelaNativeRendererLike & { renderer?: VelaNativeRendererLike };
  panBy?(fraction: number): void;
  resize?(): void;
}

export function getNativeRenderer(chartInstance: unknown): VelaNativeRendererLike | null {
  if (!chartInstance || typeof chartInstance !== 'object') return null;
  const c = chartInstance as ChartContainerCandidate;
  let renderer: VelaNativeRendererLike | null = null;
  if (c.rendererPort?.coords) renderer = c.rendererPort;
  else if (c.renderer?.renderer?.coords) renderer = c.renderer.renderer;
  else if (c.renderer?.coords) renderer = c.renderer;
  else if (c.coords) renderer = c as unknown as VelaNativeRendererLike;

  if (renderer) {
    installUnrestrictedZoom(renderer);
  }
  return renderer;
}

const MIN_VISIBLE_BARS = 3;
const MIN_BAR_SPACING = 0.5;
const MAX_BAR_SPACING = 1000;

export function installUnrestrictedZoom(chartOrRenderer: unknown): void {
  const renderer =
    chartOrRenderer && typeof chartOrRenderer === 'object' && 'coords' in chartOrRenderer
      ? (chartOrRenderer as VelaNativeRendererLike)
      : getNativeRenderer(chartOrRenderer);

  if (!renderer || typeof renderer !== 'object') return;

  // 1. Patch prototype if available so all current and future NativeRenderer instances inherit the unrestricted clamp
  const proto = Object.getPrototypeOf(renderer);
  if (proto && typeof proto.clampViewport === 'function' && !(proto as any).__unrestrictedZoomInstalled) {
    (proto as any).__unrestrictedZoomInstalled = true;
    proto.clampViewport = function (this: any, barSpacing: number, rightOffset: number) {
      return clampViewportUnrestricted(this, barSpacing, rightOffset);
    };
  }

  // 2. Also patch directly on the instance to guarantee interception even if shadowed
  if (!(renderer as any).__unrestrictedZoomInstalled) {
    (renderer as any).__unrestrictedZoomInstalled = true;
    (renderer as any).clampViewport = function (this: any, barSpacing: number, rightOffset: number) {
      return clampViewportUnrestricted(this, barSpacing, rightOffset);
    };
  }
}

export function clampViewportUnrestricted(
  rendererInstance: any,
  barSpacing: number,
  rightOffset: number
): { barSpacing: number; rightOffset: number } {
  const coords = rendererInstance?.coords;
  if (!coords) {
    return {
      barSpacing: Math.max(MIN_BAR_SPACING, Math.min(MAX_BAR_SPACING, barSpacing)),
      rightOffset,
    };
  }

  const n = coords.barCount;
  const W = coords.width;
  if (W <= 0) {
    return {
      barSpacing: Math.max(MIN_BAR_SPACING, Math.min(MAX_BAR_SPACING, barSpacing)),
      rightOffset,
    };
  }

  if (n <= 0) {
    return {
      barSpacing: Math.max(MIN_BAR_SPACING, Math.min(MAX_BAR_SPACING, barSpacing)),
      rightOffset,
    };
  }

  // Ensure intervalMs is valid for logicalToTime if there's only 1 bar in memory
  if (coords.intervalMs <= 0) {
    const fallbackMs =
      (typeof rendererInstance.chart?.barIntervalMs === 'function' && rendererInstance.chart.barIntervalMs()) ||
      (typeof coords.barInterval === 'number' && coords.barInterval > 0 && coords.barInterval) ||
      60000;
    coords.intervalMs = fallbackMs;
  }

  const minVisible = Math.min(MIN_VISIBLE_BARS, Math.max(1, n));
  const scale = coords.spacingScale || 1;
  const maxBs = Math.min(MAX_BAR_SPACING, W / (minVisible * scale));
  // Unrestricted left-side zoom: Do NOT floor minBs at W / (n + 6).
  // Allow zooming out freely down to MIN_BAR_SPACING (0.5px) even near dataset start.
  const minBs = MIN_BAR_SPACING;
  const bs = Math.max(minBs, Math.min(maxBs, barSpacing));

  const visBars = W / (bs * scale);
  const maxRo = visBars - (minVisible - 1);
  const minRo = minVisible - n;
  const ro = Math.max(minRo, Math.min(maxRo, rightOffset));

  return { barSpacing: bs, rightOffset: ro };
}

export function calculateCurrentResetRatio(
  targetChart: unknown,
  replayTimestamp?: number | null,
  chartId?: string | number
): ResetRatioCalculation {
  const renderer = getNativeRenderer(targetChart);
  if (!renderer || !renderer.coords) {
    console.warn(`[ResetView:LongPress] [Chart ${chartId ?? 'active'}] Native renderer not found`);
    return { status: 'no_renderer' };
  }

  const coords = renderer.coords;
  const barCount = coords.barCount;
  if (barCount <= 0 || coords.width <= 0) {
    console.warn(
      `[ResetView:LongPress] [Chart ${chartId ?? 'active'}] No bars or width is zero (barCount=${barCount}, width=${coords.width})`
    );
    return { status: 'no_data' };
  }

  let refLogical = barCount - 1;
  let isReplayRef = false;
  const chartCandidate = targetChart as any;
  const replayObj = chartCandidate?.replay ?? chartCandidate?.chart?.replay;
  const isReplaying = Boolean(replayObj?.state?.active);
  const currentReplayTime = isReplaying
    ? (typeof replayObj?.state?.cursorTime === 'number' ? replayObj.state.cursorTime : null)
    : replayTimestamp;

  if (typeof currentReplayTime === 'number' && Number.isFinite(currentReplayTime) && currentReplayTime > 0) {
    const cutpointIndex = typeof coords.timeToLogical === 'function'
      ? coords.timeToLogical(currentReplayTime)
      : -1;
    if (cutpointIndex >= 0) {
      refLogical = cutpointIndex;
      isReplayRef = true;
    }
  }

  const refX = coords.logicalToX(refLogical);
  const chartWidth = coords.width;

  // Reject the reset operation if the reference candle is outside the visible viewport [0, chartWidth]
  if (refX < 0 || refX > chartWidth) {
    console.warn(
      `[ResetView:LongPress] [Chart ${chartId ?? 'active'}] Last candle is out of viewport: refLogical=${refLogical} (${isReplayRef ? 'replay' : 'latest'}), refX=${refX.toFixed(1)}px, chartWidth=${chartWidth}px`
    );
    return {
      status: 'out_of_viewport',
      refX,
      chartWidth,
    };
  }

  // Time-axis percentage from the left edge: (refX / width) * 100
  const rawPercent = (refX / chartWidth) * 100;
  const clampedPercent = Math.max(1, Math.min(100, Math.round(rawPercent)));
  const ratio = Math.round((clampedPercent / 100) * 1000) / 1000;


  return {
    status: 'ok',
    ratio,
    percent: clampedPercent,
    refX,
    chartWidth,
  };
}

export function performResetView(
  targetChart: unknown,
  containerWidth: number,
  overridePercentOrRatio?: number,
  replayTimestamp?: number | null,
  chartId?: string | number,
  instant?: boolean
): void {
  const renderer = getNativeRenderer(targetChart);
  if (!renderer || !renderer.coords) {
    console.warn(`[ResetView] [Chart ${chartId ?? 'active'}] Native renderer not found for reset view`);
    return;
  }

  const coords = renderer.coords;
  // coords.width is the physical usable width of the time-axis plot area (excluding the right price axis)
  const chartWidth = coords.width > 0 ? coords.width : containerWidth || 800;
  const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
  const barCount = coords.barCount;

  // 1. Reset automatic vertical price scaling across all panes (clears manualScale)
  try {
    if (renderer.scene) {
      if (renderer.scene.panes) {
        for (const pane of renderer.scene.panes.values()) {
          pane.manualScale = null;
        }
      }
      if (renderer.scene.indicatorScales) {
        for (const sl of renderer.scene.indicatorScales.values()) {
          sl.manualScale = null;
        }
      }
    }
    if (typeof renderer.applyFeature === 'function') {
      renderer.applyFeature('autoScale', true);
    }
  } catch (e) {
    console.warn('[ResetView] Failed to reset autoScale:', e);
  }

  if (barCount <= 0) return;

  // 2. Parse target percentage along the time axis (1% - 100%, default 75%)
  // A value of 75% positions the latest candle 75% across the visible time-axis area from the left,
  // leaving approximately 25% empty margin to its right.
  let percent: number;
  if (typeof overridePercentOrRatio === 'number' && Number.isFinite(overridePercentOrRatio)) {
    if (overridePercentOrRatio > 0 && overridePercentOrRatio < 1) {
      // Fractional ratio input (e.g. 0.75 -> 75%)
      percent = overridePercentOrRatio * 100;
    } else {
      // Percentage value (e.g. 1% to 100%)
      percent = overridePercentOrRatio;
    }
  } else {
    percent = 75;
  }
  const clampedPercent = Math.max(1, Math.min(100, percent));

  const targetLastBarX = chartWidth * (clampedPercent / 100);
  const distanceFromRightPx = chartWidth - targetLastBarX;
  let effectiveOffsetBars = distanceFromRightPx / pxPerBar;

  // 3. Replay candle positioning
  // In replay mode, the relevant candle is the current advancing replay candle, not future bars in the dataset.
  const chartCandidate = targetChart as any;
  const replayObj = chartCandidate?.replay ?? chartCandidate?.chart?.replay;
  const isReplaying = Boolean(replayObj?.state?.active);
  const currentReplayTime = isReplaying
    ? (typeof replayObj?.state?.cursorTime === 'number' ? replayObj.state.cursorTime : null)
    : replayTimestamp;

  if (typeof currentReplayTime === 'number' && Number.isFinite(currentReplayTime) && currentReplayTime > 0) {
    const cutpointIndex = typeof coords.timeToLogical === 'function'
      ? coords.timeToLogical(currentReplayTime)
      : -1;

    if (cutpointIndex >= 0) {
      const remainingCandles = Math.max(0, (barCount - 1) - cutpointIndex);
      effectiveOffsetBars = (distanceFromRightPx / pxPerBar) - remainingCandles;
    }
  }

  const currentVp = coords.getViewport();

  // 4. Smooth animation via glideRightOffset (or instant via applyViewport if instant requested)
  try {
    if (instant) {
      if (typeof renderer.applyViewport === 'function') {
        renderer.applyViewport({ barSpacing: currentVp.barSpacing, rightOffset: effectiveOffsetBars });
      } else if (typeof renderer.glideRightOffset === 'function') {
        renderer.glideRightOffset(effectiveOffsetBars);
      }
    } else {
      if (renderer.animScroll && typeof renderer.animScroll.set === 'function') {
        renderer.animScroll.set(220);
      }
      if (typeof renderer.glideRightOffset === 'function') {
        renderer.glideRightOffset(effectiveOffsetBars);
      } else if (typeof renderer.applyViewport === 'function') {
        renderer.applyViewport({ barSpacing: currentVp.barSpacing, rightOffset: effectiveOffsetBars });
      }
    }
    renderer.axisScaleButtons?.reposition?.();
    renderer.scheduler?.invalidate?.(4 /* Full */);
    if (instant) {
      renderer.emitViewportChange?.();
    }
  } catch (e) {
    console.warn('[ResetView] Error setting viewport offset:', e);
  }
}

export interface ChartReplayCandidate {
  replay?: {
    start(opts: { from: number; cell?: string }): Promise<void> | void;
    stop(): void;
    state?: { cursorTime?: number | null; active?: boolean };
  };
}

export async function executeAnimatedReplayCutOnCharts(
  charts: unknown[],
  targetTime: number | ((chart: unknown, index: number) => number),
  resetRatio: number = 0.75,
  targetCellId?: string
): Promise<void> {
  if (!charts || charts.length === 0) return;

  // 1. Capture pre-transition screen pixel position of targetTime on every chart
  const preStates = new Map<
    unknown,
    { prevX: number; W: number; pitch: number; renderer: VelaNativeRendererLike }
  >();

  for (let i = 0; i < charts.length; i++) {
    const c = charts[i];
    const cutTime = typeof targetTime === 'function' ? targetTime(c, i) : targetTime;
    const renderer = getNativeRenderer(c);
    const coords = renderer?.coords;
    if (renderer && coords && coords.barCount > 0 && coords.width > 0) {
      const W = coords.width;
      const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
      const targetLogical =
        typeof coords.timeToLogical === 'function' ? coords.timeToLogical(cutTime) : -1;
      const prevX =
        typeof coords.timeToX === 'function'
          ? coords.timeToX(cutTime)
          : targetLogical >= 0
          ? coords.logicalToX(targetLogical)
          : -1;

      (renderer as any)._fxIsTransitioning = true;
      preStates.set(c, { prevX, W, pitch, renderer });
    }
  }

  // 2. Perform the actual replay cut (slicing the dataset)
  try {
    const promises = charts.map((c, i) => {
      const cutTime = typeof targetTime === 'function' ? targetTime(c, i) : targetTime;
      const cand = c as ChartReplayCandidate;
      return cand?.replay?.start?.({ from: cutTime, cell: targetCellId });
    });
    await Promise.all(promises);
  } catch (err) {
    console.warn('[VelaReplay] Error starting replay cut:', err);
  }

  // 3. Coordinate smooth glide animation on each chart
  for (const c of charts) {
    const state = preStates.get(c);
    if (!state) continue;
    const { prevX, W, pitch, renderer } = state;
    const coords = renderer.coords;
    if (!coords || coords.barCount <= 0 || coords.width <= 0) {
      (renderer as any)._fxIsTransitioning = false;
      continue;
    }

    const currentPitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : pitch;
    const currentW = coords.width > 0 ? coords.width : W;
    const targetX = currentW * resetRatio;
    const targetRO = (currentW - targetX) / currentPitch;

    let startX: number;
    if (Number.isFinite(prevX) && prevX >= -0.2 * currentW && prevX <= 1.2 * currentW) {
      // Candle was visible or near the viewport: anchor at its exact screen pixel
      startX = prevX;
    } else if (Number.isFinite(prevX) && prevX < -0.2 * currentW) {
      // Jumping far backward into history (e.g. Start Date): enter smoothly from left
      startX = 0.1 * currentW;
    } else {
      // Jumping far forward or off-screen right: enter smoothly from right
      startX = 0.9 * currentW;
    }

    const startRO = (currentW - startX) / currentPitch;

    // Apply startRO without animation so reference candle starts visually at startX
    if (Math.abs(startRO - targetRO) > 0.2) {
      renderer.applyViewport?.({
        barSpacing: coords.getViewport().barSpacing,
        rightOffset: startRO,
      });
    }

    // Set scroll ease duration for a visible, smooth transition (~350ms glide)
    if (renderer.animScroll && typeof renderer.animScroll.set === 'function') {
      renderer.animScroll.set(220);
    }

    // Glide smoothly to the calibrated reset point
    renderer.glideRightOffset?.(targetRO);

    // Keep _fxIsTransitioning active until the glide completes so reframeKeepZoom doesn't snap
    setTimeout(() => {
      (renderer as any)._fxIsTransitioning = false;
    }, 450);
  }
}

export async function executeAnimatedReplayStopOnCharts(
  charts: unknown[],
  resetRatio: number = 0.75
): Promise<void> {
  if (!charts || charts.length === 0) return;

  // 1. Capture current cursorTime and screen position before stopping replay
  const preStates = new Map<
    unknown,
    { cursorTime: number; currentX: number; W: number; pitch: number; renderer: VelaNativeRendererLike }
  >();

  for (const c of charts) {
    const cand = c as ChartReplayCandidate;
    const renderer = getNativeRenderer(c);
    const coords = renderer?.coords;
    const cursorTime = cand?.replay?.state?.cursorTime;
    if (renderer && coords && coords.barCount > 0 && typeof cursorTime === 'number') {
      const W = coords.width;
      const pitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
      const currentX = coords.logicalToX(coords.barCount - 1);

      (renderer as any)._fxIsTransitioning = true;
      preStates.set(c, { cursorTime, currentX, W, pitch, renderer });
    }
  }

  // 2. Stop replay across all charts
  for (const c of charts) {
    const cand = c as ChartReplayCandidate;
    try {
      cand?.replay?.stop?.();
    } catch (err) {
      console.warn('[VelaReplay] Error stopping replay:', err);
    }
  }

  // 3. Anchor cursor candle at previous screen position and glide forward to live market edge
  for (const c of charts) {
    const state = preStates.get(c);
    if (!state) continue;
    const { cursorTime, currentX, renderer } = state;
    const coords = renderer.coords;
    if (!coords || coords.barCount <= 0 || coords.width <= 0) {
      (renderer as any)._fxIsTransitioning = false;
      continue;
    }

    const currentPitch = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
    const currentW = coords.width > 0 ? coords.width : 800;
    const barCount = coords.barCount;
    const cursorLogical =
      typeof coords.timeToLogical === 'function' ? coords.timeToLogical(cursorTime) : -1;

    let startRO: number;
    if (cursorLogical >= 0) {
      const remainingBars = Math.max(0, barCount - 1 - cursorLogical);
      startRO = (currentW - currentX) / currentPitch - remainingBars;
    } else {
      const startX = 0.2 * currentW;
      startRO = (currentW - startX) / currentPitch;
    }

    const targetX = currentW * resetRatio;
    const targetRO = (currentW - targetX) / currentPitch;

    if (Math.abs(startRO - targetRO) > 0.2) {
      renderer.applyViewport?.({
        barSpacing: coords.getViewport().barSpacing,
        rightOffset: startRO,
      });
    }

    if (renderer.animScroll && typeof renderer.animScroll.set === 'function') {
      renderer.animScroll.set(220);
    }

    renderer.glideRightOffset?.(targetRO);

    setTimeout(() => {
      (renderer as any)._fxIsTransitioning = false;
    }, 450);
  }
}

export function performZoomIn(targetChart: unknown, chartId?: string | number): void {
  const renderer = getNativeRenderer(targetChart);
  if (!renderer || !renderer.coords) {
    console.warn(`[ResetView:Zoom] [Chart ${chartId ?? 'active'}] Native renderer not found for Zoom In`);
    return;
  }
  const coords = renderer.coords;
  const vp = coords.getViewport();
  const currentSpacing = vp.barSpacing;
  const nextSpacing = Math.min(100, currentSpacing * 1.25);

  const focalX = coords.width > 0 ? coords.width / 2 : 400;
  const focalLogical = coords.xToLogical(focalX);
  const pitch = nextSpacing * coords.spacingScale;
  const targetRO = focalLogical + (coords.width - focalX) / pitch - (coords.barCount - 1);


  if (typeof renderer.zoomTo === 'function') {
    if (renderer.animZoom && typeof renderer.animZoom.set === 'function') {
      renderer.animZoom.set(180);
    }
    renderer.zoomTo(nextSpacing, focalLogical, focalX);
  } else if (typeof renderer.applyViewport === 'function') {
    renderer.applyViewport({ barSpacing: nextSpacing, rightOffset: targetRO });
  }
}

export function performZoomOut(targetChart: unknown, chartId?: string | number): void {
  const renderer = getNativeRenderer(targetChart);
  if (!renderer || !renderer.coords) {
    console.warn(`[ResetView:Zoom] [Chart ${chartId ?? 'active'}] Native renderer not found for Zoom Out`);
    return;
  }
  const coords = renderer.coords;
  const vp = coords.getViewport();
  const currentSpacing = vp.barSpacing;
  const nextSpacing = Math.max(0.5, currentSpacing / 1.25);

  const focalX = coords.width > 0 ? coords.width / 2 : 400;
  const focalLogical = coords.xToLogical(focalX);
  const pitch = nextSpacing * coords.spacingScale;
  const targetRO = focalLogical + (coords.width - focalX) / pitch - (coords.barCount - 1);


  if (typeof renderer.zoomTo === 'function') {
    if (renderer.animZoom && typeof renderer.animZoom.set === 'function') {
      renderer.animZoom.set(180);
    }
    renderer.zoomTo(nextSpacing, focalLogical, focalX);
  } else if (typeof renderer.applyViewport === 'function') {
    renderer.applyViewport({ barSpacing: nextSpacing, rightOffset: targetRO });
  }
}

export function performPanLeft(targetChart: unknown, _chartId?: string | number): void {
  const chart = (typeof targetChart === 'object' && targetChart !== null ? targetChart : null) as ChartContainerCandidate | null;
  if (typeof chart?.panBy === 'function') {
    chart.panBy(-0.25);
  } else {
    const renderer = getNativeRenderer(targetChart);
    if (typeof renderer?.panBy === 'function') {
      renderer.panBy(-0.25);
    } else if (typeof renderer?.panByBars === 'function') {
      renderer.panByBars(-15);
    }
  }
}

export function performPanRight(targetChart: unknown, _chartId?: string | number): void {
  const chart = (typeof targetChart === 'object' && targetChart !== null ? targetChart : null) as ChartContainerCandidate | null;
  if (typeof chart?.panBy === 'function') {
    chart.panBy(0.25);
  } else {
    const renderer = getNativeRenderer(targetChart);
    if (typeof renderer?.panBy === 'function') {
      renderer.panBy(0.25);
    } else if (typeof renderer?.panByBars === 'function') {
      renderer.panByBars(15);
    }
  }
}

function defaultObserveResize(
  target: HTMLElement,
  onResize: (width: number, height: number) => void
): () => void {
  let rafId: number | null = null;
  let observer: ResizeObserver | null = null;

  const scheduleNotify = () => {
    const notify = () => {
      rafId = null;
      onResize(target.clientWidth, target.clientHeight);
    };
    if (typeof requestAnimationFrame === 'function') {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(notify);
    } else {
      notify();
    }
  };

  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) {
        onResize(box.width, box.height);
      } else {
        scheduleNotify();
      }
    });
    observer.observe(target);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleNotify);
  }

  return () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('resize', scheduleNotify);
    }
  };
}

function waitForValidContainerDimensions(
  container: HTMLElement,
  signal: AbortSignal,
  observeResize: (
    target: HTMLElement,
    onResize: (width: number, height: number) => void
  ) => () => void
): Promise<void> {
  if (container.clientWidth > 0 && container.clientHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Chart mount was aborted before container obtained dimensions.'));
      return;
    }

    let cleanupResize: (() => void) | null = null;
    const onAbort = () => {
      cleanupResize?.();
      signal.removeEventListener('abort', onAbort);
      reject(new Error('Chart mount was cancelled before container layout completed.'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    cleanupResize = observeResize(container, (w, h) => {
      if (w > 0 && h > 0) {
        cleanupResize?.();
        signal.removeEventListener('abort', onAbort);
        resolve();
      }
    });
  });
}

/**
 * Initializes `@luxalgo/vela` cleanly against a mounted DOM container with valid
 * dimensions, awaiting first paint (`chart.ready()`), fitting container bounds, and
 * guaranteeing full resource cleanup on destruction or failure.
 */
export async function mountVelaChart(
  container: HTMLElement,
  dataset: VelaPreparedDataset,
  visualOptions: VelaVisualOptions,
  signal: AbortSignal,
  deps?: VelaControllerDeps
): Promise<VelaChartHandle> {
  const observeResize = deps?.observeResize ?? defaultObserveResize;
  const useCustomFactory = typeof deps?.createVela === 'function';
  const createVela =
    deps?.createVela ??
    ((el, opts, velaDeps) => new Vela(el, opts, velaDeps));

  await waitForValidContainerDimensions(container, signal, observeResize);
  if (signal.aborted) {
    throw new Error('Chart initialization was cancelled.');
  }

  ensureRendererDefaults(deps?.registerDefaults);
  installVelaPositionEnhancements();
  installVelaLineEnhancements();

  const feed = createVelaMarketDataFeed(dataset);
  const providerAdapter = useCustomFactory ? null : createVelaDataProvider(dataset);

  let workspace: VelaWorkspace | null = null;
  let chart: VelaChartInstanceLike;
  const createdPineEngines: ManagedPineEngine[] = [];
  const spawnPineEngine = (): ManagedPineEngine => {
    const eng = createPineEngine();
    createdPineEngines.push(eng);
    return eng;
  };

  if (useCustomFactory) {
    const pineEngine = spawnPineEngine();
    chart = createVela(
      container,
      {
        symbol: dataset.symbol,
        timeframe: dataset.velaTimeframe,
        live: false,
        theme: visualOptions.theme,
        upColor: visualOptions.upColor,
        downColor: visualOptions.downColor,
        priceStyle: visualOptions.priceStyle,
        currentPriceLine: visualOptions.currentPriceLine,
        drawings: false,
        volume: visualOptions.volume,
        settings: { hidden: ['canvas', 'symbol', 'scales', 'events', 'trading', 'statusline', 'navigation'] },
        animations: { intro: false },
      },
      { dataFeed: feed, engines: [pineEngine] }
    );
    registerPineEngineOnChart(chart, pineEngine);
  } else {
    workspace = new VelaWorkspace(container, {
      layout: false,
      symbol: dataset.symbol,
      timeframe: dataset.velaTimeframe,
      data: dataset.bars as OHLCV[],
      bars: dataset.bars.length,
      priceStyle: visualOptions.priceStyle,
      upColor: visualOptions.upColor,
      downColor: visualOptions.downColor,
      currentPriceLine: visualOptions.currentPriceLine,
      live: false,
      theme: visualOptions.theme,
      volume: visualOptions.volume,
      settings: { hidden: ['canvas', 'symbol', 'scales', 'events', 'trading', 'statusline', 'navigation'] },
      animations: { intro: false },
      drawings: { toolbar: false },
      drawingToolbar: false,
      topbar: { left: [], right: [] },
      bottombar: false,
      statusline: true,
      watermark: true,
      persist: false,
      providers: providerAdapter ? { fxfreeplay: () => providerAdapter.provider } : undefined,
      engines: {
        pine: () => spawnPineEngine(),
      },
    });
    chart = workspace.chart;
    clearInlineMarketData(chart);
  }
  registerVelaPositionLayerContext(chart, {
    symbol: dataset.symbol,
    mintick: dataset.mintick,
    pricescale: dataset.pricescale,
  });
  registerVelaLineEnhancements(chart);
  registerVelaSettingsDialogStyler(chart);
  registerVelaFloatingToolbarStyler(chart);
  installLeftEdgeBackfillOnChart(chart, () => ({
    symbol: dataset.symbol,
    timeframe: dataset.velaTimeframe,
    brokerTimezone: resolveEffectiveBrokerTimezone(visualOptions.chartSettings),
    isReplayMode: Boolean((chart as { replay?: { state?: { active?: boolean } } })?.replay?.state?.active),
  }));

  try {
    chart.renderer?.set?.('settings', false);
    const nativeR = getNativeRenderer(chart);
    if (nativeR) {
      (nativeR as unknown as { setSettingsEnabled?: (enabled: boolean) => void }).setSettingsEnabled?.(false);
    }
    disableVelaBuiltInHistoryShortcuts(workspace ?? chart);
  } catch {
    /* ignore settings suppression error */
  }

  try {
    if (workspace?.active && visualOptions.chartSettings) {
      const cs = visualOptions.chartSettings;
      const cell = workspace.active as unknown as {
        setWatermarkVisible?: (v: boolean) => void;
        setReplayWatermarkVisible?: (v: boolean) => void;
        setStatuslinePart?: (part: string, v: boolean) => void;
        setIndicatorTitlesVisible?: (v: boolean) => void;
        setIndicatorValuesVisible?: (v: boolean) => void;
        watermark?: { el?: HTMLElement };
      };
      const watermarkVisible = Boolean(cs.symbolWatermark ?? cs.showWatermark);
      cell.setWatermarkVisible?.(watermarkVisible);
      cell.setReplayWatermarkVisible?.(cs.replayWatermark !== undefined ? cs.replayWatermark : true);
      if (cs.watermarkColor && cell.watermark?.el) {
        cell.watermark.el.style.color = cs.watermarkColor;
      }
    }
  } catch {
    /* ignore initial cell display preference error */
  }

  try {
    const savedSymbol = loadVelaSymbolConfig();
    const savedCanvas = loadVelaCanvasConfig();
    const config =
      visualOptions.chartConfig ??
      (visualOptions.chartSettings ? chartSettingsToVelaConfig(visualOptions.chartSettings) : null);
    if (config) {
      if (typeof chart.renderer?.applyConfig === 'function') {
        chart.renderer.applyConfig(config);
      }
    }
    if (savedSymbol && typeof chart.renderer?.applyConfig === 'function') {
      chart.renderer.applyConfig(savedSymbol);
    }
    const cs = visualOptions.chartSettings;
    const syncBgWithTheme = cs?.syncChartBackgroundWithTheme !== false;
    if (savedCanvas?.config && typeof chart.renderer?.applyConfig === 'function') {
      const savedCanvasToApply = { ...savedCanvas.config };
      // When theme sync is active or background is Custom Image, never let stale localStorage override the live theme background.
      if (savedCanvasToApply.layout && (syncBgWithTheme || cs?.backgroundType === 'Custom Image')) {
        const { background: _bg, ...layoutRest } = savedCanvasToApply.layout;
        savedCanvasToApply.layout = layoutRest;
      }
      // Keep price-scale countdown and label flags authoritative from chartSettings.
      if (savedCanvasToApply.priceScale && cs) {
        const { countdown: _cd, priceLabel: _pl, ...priceScaleRest } = savedCanvasToApply.priceScale;
        savedCanvasToApply.priceScale = priceScaleRest;
      }
      chart.renderer.applyConfig(savedCanvasToApply);
    }

    const bgType =
      cs?.backgroundType === 'Custom Image'
        ? 'Custom Image'
        : syncBgWithTheme
        ? 'Solid'
        : savedCanvas?.extras?.backgroundType ?? cs?.backgroundType ?? 'Solid';
    const bgPrimary = syncBgWithTheme
      ? (config?.layout?.background ?? cs?.background ?? '#131722')
      : (savedCanvas?.config?.layout?.background ?? config?.layout?.background ?? cs?.background ?? '#131722');
    const bgStop = savedCanvas?.extras?.backgroundGradientStop ?? cs?.backgroundGradientStop;
    applyVelaBackground(
      chart.renderer,
      bgType,
      bgPrimary,
      bgStop,
      container,
      extractCustomMediaFromSources(cs, savedCanvas?.extras)
    );
    applyCrosshairSettings(chart.renderer, savedCanvas?.config, savedCanvas?.extras);
    applyScaleSettings(chart.renderer, savedCanvas?.config, savedCanvas?.extras);

    const showGridlines = Boolean(
      savedCanvas?.config?.grid?.vertLines?.visible ??
        savedCanvas?.config?.grid?.horzLines?.visible ??
        visualOptions.gridVertVisible ??
        visualOptions.gridHorzVisible
    );
    chart.renderer?.set?.({
      gridlines: showGridlines,
      ...(cs
        ? {
            countdown: cs.showPriceScaleCountdown,
            priceLabel: cs.showPriceScalePriceLabels,
          }
        : {}),
    });
  } catch {
    /* ignore initial config application error */
  }

  let unresolvedErr: string | null = null;
  let unsubUnresolved: (() => void) | null = null;
  let loadedBars: number | null = null;
  let unsubLoadEnd: (() => void) | null = null;
  let stopResizeWatch: (() => void) | null = null;
  let destroyed = false;

  const cleanupInstance = () => {
    if (destroyed) return;
    destroyed = true;
    try {
      unsubUnresolved?.();
    } catch {
      /* ignore unsubscribe failure */
    }
    try {
      unsubLoadEnd?.();
    } catch {
      /* ignore unsubscribe failure */
    }
    try {
      stopResizeWatch?.();
    } catch {
      /* ignore observer disconnect failure */
    }
    unsubUnresolved = null;
    unsubLoadEnd = null;
    stopResizeWatch = null;
    for (const eng of createdPineEngines) {
      terminatePineEngine(eng);
    }
    createdPineEngines.length = 0;
    try {
      if (workspace) {
        workspace.destroy();
      } else {
        chart.destroy();
      }
    } catch {
      /* ignore destroy failure on already torn-down canvas */
    }
    workspace = null;
  };

  const onAbortDuringReady = () => {
    cleanupInstance();
  };
  signal.addEventListener('abort', onAbortDuringReady, { once: true });

  try {
    unsubUnresolved = chart.on('data:unresolved', (info) => {
      unresolvedErr = `Vela could not resolve dataset for symbol '${info.symbol}'.`;
    });
    unsubLoadEnd = chart.on('load:end', (ev) => {
      loadedBars = ev.bars;
    });

    await chart.ready();
    signal.removeEventListener('abort', onAbortDuringReady);

    if (signal.aborted || destroyed) {
      cleanupInstance();
      throw new Error('Chart initialization was superseded before completion.');
    }

    if (unresolvedErr) {
      cleanupInstance();
      throw new Error(unresolvedErr);
    }

    if (!dataset.isEmpty && loadedBars === 0) {
      cleanupInstance();
      throw new Error('Vela loaded zero candles for a non-empty verified dataset.');
    }

    try {
      unsubUnresolved?.();
      unsubLoadEnd?.();
    } catch {
      /* ignore post-ready unsubscribe errors */
    }
    unsubUnresolved = null;
    unsubLoadEnd = null;

    chart.resize();

    let currentVisualOptions = visualOptions;
    const initialResetRatio = visualOptions.resetViewOffsetRatio ?? 0.75;
    const activeChart = workspace?.chart ?? chart;

    // Single source of truth: intercept native Vela reset triggers so they route through performResetView
    const nativeR = getNativeRenderer(activeChart);
    if (nativeR && !(nativeR as unknown as { _fxResetIntercepted?: boolean })._fxResetIntercepted) {
      (nativeR as unknown as { _fxResetIntercepted?: boolean })._fxResetIntercepted = true;
      nativeR.scrollToRealtime = () => {
        if ((nativeR as any)._fxIsTransitioning || (nativeR as any)._fxIsTimeframeSwitch) {
          return;
        }
        performResetView(
          activeChart,
          container.clientWidth || 800,
          currentVisualOptions.resetViewOffsetRatio ?? 0.75,
          null,
          dataset.datasetKey,
          false
        );
      };
      nativeR.resetView = () => {
        if ((nativeR as any)._fxIsTransitioning || (nativeR as any)._fxIsTimeframeSwitch) {
          return;
        }
        performResetView(
          activeChart,
          container.clientWidth || 800,
          currentVisualOptions.resetViewOffsetRatio ?? 0.75,
          null,
          dataset.datasetKey,
          false
        );
      };
      nativeR.reframeKeepZoom = () => {
        if ((nativeR as any)._fxIsTransitioning || (nativeR as any)._fxIsTimeframeSwitch) {
          return;
        }
        performResetView(
          activeChart,
          container.clientWidth || 800,
          currentVisualOptions.resetViewOffsetRatio ?? 0.75,
          null,
          dataset.datasetKey,
          false
        );
      };
    }

    performResetView(
      activeChart,
      container.clientWidth || 800,
      initialResetRatio,
      null,
      dataset.datasetKey,
      true
    );
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!destroyed) {
          performResetView(
            activeChart,
            container.clientWidth || 800,
            initialResetRatio,
            null,
            dataset.datasetKey,
            true
          );
        }
      });
    }

    let lastObservedWidth = container.clientWidth;
    stopResizeWatch = observeResize(container, (w) => {
      if (!destroyed) {
        try {
          chart.resize();
          const targetWidth = w || container.clientWidth;
          const widthDiff = Math.abs(targetWidth - lastObservedWidth);
          if (widthDiff > 25) {
            lastObservedWidth = targetWidth;
            const r = getNativeRenderer(activeChart);
            const vp = r?.coords?.getViewport?.();
            // Preserve user's manual historical pan; only align if at or near reset point
            if (!vp || vp.rightOffset >= -5) {
              if ((r as any)?._fxIsTransitioning || (r as any)?._fxIsTimeframeSwitch) {
                return;
              }
              const resetRatio = currentVisualOptions.resetViewOffsetRatio ?? 0.75;
              performResetView(
                activeChart,
                lastObservedWidth || 800,
                resetRatio,
                null,
                dataset.datasetKey,
                true
              );
            }
          }
        } catch {
          /* ignore transient resize failure */
        }
      }
    });

    let currentDataset = dataset;

    const computeNextVisibleRange = (
      prevRange: VisibleRange | null | undefined,
      _prevDs: VelaPreparedDataset,
      nextDs: VelaPreparedDataset
    ): VisibleRange | undefined => {
      if (
        !prevRange ||
        !Number.isFinite(prevRange.from) ||
        !Number.isFinite(prevRange.to) ||
        prevRange.to <= prevRange.from ||
        nextDs.bars.length === 0
      ) {
        return undefined;
      }

      const firstMs = nextDs.bars[0].time;

      // Full replacement with non-overlapping newer window: let Vela fit cleanly unless still in bounds.
      if (prevRange.to < firstMs) {
        return undefined;
      }

      // Preserve existing visible range so candles load in place without an abrupt jump
      const shiftedFrom = Math.max(firstMs, prevRange.from);
      const shiftedTo = prevRange.to;
      if (!Number.isFinite(shiftedFrom) || !Number.isFinite(shiftedTo) || shiftedTo <= shiftedFrom) {
        return undefined;
      }
      return { from: shiftedFrom, to: shiftedTo };
    };



    return {
      datasetKey: dataset.datasetKey,
      get importId(): string {
        return currentDataset.importId;
      },
      get barCount(): number {
        return currentDataset.barCount;
      },
      getChart(): VelaChartInstanceLike | null {
        return destroyed ? null : (workspace?.chart ?? chart);
      },
      getDataset(): VelaPreparedDataset {
        return currentDataset;
      },
      getRevealedBars(): readonly OHLCV[] {
        if (destroyed) return [];
        const activeChart = workspace?.chart ?? chart;
        const rawBars = (activeChart as any)?.orchestrator?.rawBars;
        if (Array.isArray(rawBars) && rawBars.length > 0) {
          return rawBars;
        }
        return currentDataset.bars;
      },
      updateFormingBar(bar: OHLCV): void {
        if (destroyed) return;
        const activeChart = workspace?.chart ?? chart;
        if (!activeChart) return;
        const orchestrator = (activeChart as any).orchestrator;
        const existingBars = orchestrator?.bars ?? (activeChart as any).scene?.bars;
        const nextBar = alignLiveBarWithPreviousClose(bar, existingBars);
        if (orchestrator && typeof orchestrator.applyBar === 'function') {
          orchestrator.applyBar(nextBar, true);
          return;
        }
        const renderer = (activeChart as any).rendererPort ?? getNativeRenderer(activeChart);
        if (renderer && typeof (renderer as any).updateBar === 'function') {
          (renderer as any).updateBar(nextBar);
        }
      },
      setStatuslineMeta(brokerName: string, isLive: boolean): void {
        if (destroyed) return;
        try {
          applyVelaStatuslineMeta(
            workspace?.active as unknown as VelaStatuslineCellLike | null,
            brokerName,
            isLive
          );
        } catch {
          /* ignore */
        }
      },
      resize(): void {
        if (!destroyed) {
          if (workspace) {
            (workspace as unknown as { resize?: () => void }).resize?.();
          }
          chart.resize();
        }
      },
      resetView(overrideRatio?: number, replayTimestamp?: number | null, instant?: boolean): void {
        if (destroyed) return;
        performResetView(
          workspace?.chart ?? chart,
          container.clientWidth || 800,
          overrideRatio ?? currentVisualOptions.resetViewOffsetRatio ?? 0.75,
          replayTimestamp,
          dataset.datasetKey,
          instant
        );
      },
      calculateCurrentResetRatio(replayTimestamp?: number | null): ResetRatioCalculation {
        if (destroyed) return { status: 'no_renderer' };
        return calculateCurrentResetRatio(
          workspace?.chart ?? chart,
          replayTimestamp,
          dataset.datasetKey
        );
      },
      zoomIn(): void {
        if (destroyed) return;
        performZoomIn(workspace?.chart ?? chart, dataset.datasetKey);
      },
      zoomOut(): void {
        if (destroyed) return;
        performZoomOut(workspace?.chart ?? chart, dataset.datasetKey);
      },
      panLeft(): void {
        if (destroyed) return;
        performPanLeft(workspace?.chart ?? chart, dataset.datasetKey);
      },
      panRight(): void {
        if (destroyed) return;
        performPanRight(workspace?.chart ?? chart, dataset.datasetKey);
      },
      getConfig(): ChartConfig | null {
        if (destroyed) return null;
        const activeChart = workspace?.chart ?? chart;
        const nativeR = getNativeRenderer(activeChart);
        if (typeof nativeR?.getConfig === 'function') {
          return nativeR.getConfig();
        }
        return null;
      },
      applyConfig(config: DeepPartial<ChartConfig>, extras?: VelaCanvasExtras): void {
        if (destroyed) return;
        try {
          const activeChart = workspace?.chart ?? chart;
          if (typeof activeChart.renderer?.applyConfig === 'function') {
            activeChart.renderer.applyConfig(config);
          }
          if (extras) {
            if (
              extras.backgroundType !== undefined ||
              extras.backgroundGradientStop !== undefined ||
              extras.backgroundImageId !== undefined ||
              extras.backgroundImageUrl !== undefined ||
              extras.backgroundImageKind !== undefined ||
              extras.backgroundImageOpacity !== undefined ||
              extras.backgroundImageBlur !== undefined ||
              extras.backgroundImageTintColor !== undefined ||
              extras.backgroundImageTintOpacity !== undefined ||
              config.layout?.background
            ) {
              const bgType = extras.backgroundType ?? 'Solid';
              const bgPrimary = config.layout?.background;
              applyVelaBackground(
                activeChart.renderer,
                bgType,
                bgPrimary,
                extras.backgroundGradientStop,
                container,
                extractCustomMediaFromSources(extras)
              );
            }
            applyCrosshairSettings(activeChart.renderer, config, extras);
            applyScaleSettings(activeChart.renderer, config, extras);
          } else {
            if (config.layout?.background) {
              applyVelaBackground(activeChart.renderer, 'Solid', config.layout.background, undefined, container);
            }
            if (config.crosshair) {
              applyCrosshairSettings(activeChart.renderer, config);
            }
            if (config.priceScale) {
              applyScaleSettings(activeChart.renderer, config);
            }
          }
        } catch {
          /* ignore config application failure */
        }
      },
      applyVisualOptions(next: VelaVisualOptions): void {
        if (destroyed) return;
        currentVisualOptions = next;
        try {
          const activeChart = workspace?.chart ?? chart;
          if (workspace) {
            (workspace as unknown as { setTheme?: (t: unknown) => void }).setTheme?.(next.theme);
            workspace.active?.setPriceStyle(next.priceStyle);
            if (next.chartSettings) {
              const effectiveZone = resolveEffectiveTimezone(next.chartSettings);
              (workspace as unknown as { setTimezone?: (tz: string) => void }).setTimezone?.(
                effectiveZone
              );
              if (next.chartSettings.timeFormat) {
                const hourCycle = next.chartSettings.timeFormat === '12h' ? 'h12' : 'h23';
                (workspace as unknown as { setLocale?: (opts: unknown) => void }).setLocale?.({ hourCycle });
              }
            }
          } else {
            chart.setTheme(next.theme);
          }
          const showGridlines = Boolean(next.gridVertVisible || next.gridHorzVisible);
          const config =
            next.chartConfig ??
            (next.chartSettings ? chartSettingsToVelaConfig(next.chartSettings) : null);
          if (config) {
            if (typeof activeChart.renderer?.applyConfig === 'function') {
              activeChart.renderer.applyConfig(config);
            }
          }

          const targetRenderer = (activeChart as unknown as {
            renderer?: { set?: (featureOrObj: string | Record<string, unknown>, val?: unknown) => void };
          }).renderer;
          if (typeof targetRenderer?.set === 'function') {
            targetRenderer.set({
              upColor: next.upColor,
              downColor: next.downColor,
              priceStyle: next.priceStyle,
              currentPriceLine: next.chartSettings?.showLastPriceLine ?? next.currentPriceLine,
              gridlines: showGridlines,
              ...(next.chartSettings
                ? {
                    priceLabel: next.chartSettings.showPriceScalePriceLabels,
                    countdown: next.chartSettings.showPriceScaleCountdown,
                    logScale: next.chartSettings.scaleMode === 'log',
                    invertScale: Boolean(next.chartSettings.invertScale),
                    scaleMode: next.chartSettings.scaleMode === 'percent' ? 'percent' : 'normal',
                    axisLabels: next.chartSettings.showAxisLabels ?? next.chartSettings.showPriceScalePriceLabels,
                    fontSize: next.chartSettings.canvasFontSize ?? 11,
                  }
                : {}),
            });
          }

          if (workspace?.active && next.chartSettings) {
            const cs = next.chartSettings;
            const cell = workspace.active as unknown as {
              setWatermarkVisible?: (v: boolean) => void;
              setReplayWatermarkVisible?: (v: boolean) => void;
              setStatuslinePart?: (part: string, v: boolean) => void;
              setIndicatorTitlesVisible?: (v: boolean) => void;
              setIndicatorValuesVisible?: (v: boolean) => void;
              watermark?: { el?: HTMLElement };
              state?: { bars?: number };
              inner?: { setMarket?: (opts: { bars: number }) => Promise<void> };
            };
            cell.setWatermarkVisible?.(Boolean(cs.symbolWatermark ?? cs.showWatermark));
            cell.setReplayWatermarkVisible?.(cs.replayWatermark !== undefined ? cs.replayWatermark : true);
            if (cs.watermarkColor && cell.watermark?.el) {
              cell.watermark.el.style.color = cs.watermarkColor;
            }
            cell.setStatuslinePart?.('name', cs.statusLineSymbol !== false);
            cell.setStatuslinePart?.('market', cs.statusLineMarketStatus !== false);
            cell.setStatuslinePart?.('ohlc', cs.statusLineOHLC !== false);
            cell.setStatuslinePart?.('change', cs.statusLineBarChange !== false);
            cell.setIndicatorTitlesVisible?.(cs.statusLineIndicatorTitles !== false);
            cell.setIndicatorValuesVisible?.(cs.statusLineIndicatorValues !== false);
            if (cs.barsToFetch && cell.state && cell.state.bars !== cs.barsToFetch) {
              cell.state.bars = cs.barsToFetch;
              const setRes = cell.inner?.setMarket?.({ bars: cs.barsToFetch });
              if (setRes && typeof (setRes as Promise<unknown>).then === 'function') {
                void (setRes as Promise<unknown>).then(() => {
                  requestAnimationFrame(() => {
                    const ratio = currentVisualOptions.resetViewOffsetRatio ?? 0.75;
                    const cChart = activeChart;
                    const nr = getNativeRenderer(cChart);
                    const coords = nr?.coords;
                    if (!coords || coords.barCount <= 0 || coords.width <= 0) return;
                    const lastX = coords.logicalToX(coords.barCount - 1);
                    if (Math.abs(lastX - coords.width * ratio) > 3) {
                      performResetView(cChart, container.clientWidth || coords.width, ratio, null, 'active', false);
                    }
                  });
                });
              }
            }
          }

          // Volume indicator lifecycle directly on active chart instance
          if (next.chartSettings) {
            const chartWithInd = activeChart as unknown as {
              indicators?: () => Array<{ id: string; type?: string; source?: string; title?: string; remove?: () => void }>;
              addNativeIndicator?: (id: string) => void;
            };
            if (typeof chartWithInd.indicators === 'function') {
              const liveInds = chartWithInd.indicators() || [];
              const volHandle = liveInds.find(
                (h) => h.type === 'volume' || h.source === 'volume' || h.title === 'Volume'
              );
              if (next.volume && !volHandle) {
                chartWithInd.addNativeIndicator?.('volume');
              } else if (!next.volume && volHandle) {
                volHandle.remove?.();
              }
            }

            const savedCanvas = loadVelaCanvasConfig();
            const cs = next.chartSettings;
            const syncBgWithTheme = cs.syncChartBackgroundWithTheme !== false;
            const bgType =
              cs.backgroundType === 'Custom Image'
                ? 'Custom Image'
                : syncBgWithTheme
                ? 'Solid'
                : cs.backgroundType || 'Solid';
            const bgPrimary = syncBgWithTheme
              ? (config?.layout?.background ?? cs.background ?? '#131722')
              : (cs.background || '#131722');
            applyVelaBackground(
              targetRenderer ?? activeChart.renderer,
              bgType,
              bgPrimary,
              cs.backgroundGradientStop,
              container,
              extractCustomMediaFromSources(cs, savedCanvas?.extras)
            );
            applyCrosshairSettings(targetRenderer ?? activeChart.renderer, undefined, savedCanvas?.extras);
            applyScaleSettings(targetRenderer ?? activeChart.renderer, undefined, savedCanvas?.extras);
          }
        } catch {
          /* ignore visual option application failure */
        }
      },
      async updateDataset(
        nextDataset: VelaPreparedDataset,
        options?: { isTimeframeSwitch?: boolean }
      ): Promise<void> {
        if (destroyed) {
          throw new Error('Cannot update destroyed Vela chart instance.');
        }
        if (nextDataset.symbol !== currentDataset.symbol) {
          throw new Error(
            `Symbol mismatch during in-place update (${nextDataset.symbol} !== ${currentDataset.symbol}).`
          );
        }
        const activeChart = workspace?.chart ?? chart;
        if (typeof activeChart.setMarket !== 'function') {
          throw new Error('Vela instance does not expose setMarket for in-place refresh.');
        }

        const isTimeframeSwitch =
          nextDataset.canonicalTimeframe !== currentDataset.canonicalTimeframe ||
          Boolean(options?.isTimeframeSwitch);
        const timeframeChanged =
          nextDataset.canonicalTimeframe !== currentDataset.canonicalTimeframe;
        const renderer = getNativeRenderer(activeChart);
        if (renderer && isTimeframeSwitch) {
          (renderer as any)._fxIsTimeframeSwitch = true;
        }
        const prevViewport = renderer?.coords?.getViewport?.();
        const prevRange =
          !isTimeframeSwitch && typeof activeChart.getVisibleRange === 'function'
            ? activeChart.getVisibleRange()
            : null;
        const nextVisibleRange = isTimeframeSwitch
          ? undefined
          : computeNextVisibleRange(prevRange, currentDataset, nextDataset);

        feed.setDataset(nextDataset);
        providerAdapter?.setDataset(nextDataset);

        let updateUnresolvedErr: string | null = null;
        let updateLoadedBars: number | null = null;
        const offUnresolved = activeChart.on('data:unresolved', (info) => {
          updateUnresolvedErr = `Vela could not resolve dataset for symbol '${info.symbol}'.`;
        });
        const offLoadEnd = activeChart.on('load:end', (ev) => {
          updateLoadedBars = ev.bars;
        });

        try {
          await activeChart.setMarket({
            ...(timeframeChanged ? { timeframe: nextDataset.velaTimeframe } : {}),
            data: nextDataset.bars as OHLCV[],
            bars: nextDataset.bars.length,
            ...(nextVisibleRange ? { visibleRange: nextVisibleRange } : {}),
          });
          clearInlineMarketData(activeChart);
          registerVelaPositionLayerContext(activeChart, {
            symbol: nextDataset.symbol,
            mintick: nextDataset.mintick,
            pricescale: nextDataset.pricescale,
          });
        } catch (err) {
          // Restore feed pointer cleanly if setMarket failed synchronously or rejected.
          feed.setDataset(currentDataset);
          providerAdapter?.setDataset(currentDataset);
          throw err instanceof Error ? err : new Error(String(err));
        } finally {
          try {
            offUnresolved();
            offLoadEnd();
          } catch {
            /* ignore unsubscribe failure */
          }
        }

        if (destroyed) {
          return;
        }
        if (updateUnresolvedErr) {
          feed.setDataset(currentDataset);
          providerAdapter?.setDataset(currentDataset);
          throw new Error(updateUnresolvedErr);
        }
        if (!nextDataset.isEmpty && updateLoadedBars === 0) {
          feed.setDataset(currentDataset);
          providerAdapter?.setDataset(currentDataset);
          throw new Error('Vela loaded zero candles during in-place dataset refresh.');
        }

        currentDataset = nextDataset;
        try {
          if (workspace) {
            (workspace as unknown as { resize?: () => void }).resize?.();
          }
          activeChart.resize();
        } catch {
          /* ignore resize timing edge case */
        }

        if (timeframeChanged && prevViewport && renderer?.applyViewport && !options?.isTimeframeSwitch) {
          renderer.applyViewport({
            barSpacing: prevViewport.barSpacing,
            rightOffset: prevViewport.rightOffset,
          });
        }
      },
      destroy: cleanupInstance,
    };
  } catch (err) {
    signal.removeEventListener('abort', onAbortDuringReady);
    cleanupInstance();
    throw err instanceof Error ? err : new Error(String(err));
  }
}

export interface ReplayTypewriterState {
  animatingUntil: number;
}

/**
 * Updates the chart viewport on a replay step/tick.
 * - Auto Shift ON: keeps the latest candle inside the viewport, snapping to resetRatio if it leaves.
 * - Auto Shift OFF: keeps historical candles stationary (typewriter mode) and smoothly glides
 *   back to the Reset View position when the latest candle reaches or crosses the right edge.
 */
export function stepReplayViewport(
  chart: unknown,
  autoShiftEnabled: boolean,
  resetViewOffsetRatio: number = 0.75,
  typewriterState?: ReplayTypewriterState,
  now: number = Date.now(),
  smoothAnimation: boolean = true,
): void {
  const renderer = getNativeRenderer(chart);
  const coords = renderer?.coords;
  if (!renderer || !coords || coords.barCount <= 0 || coords.width <= 0) return;

  const rAny = renderer as any;
  if (!rAny._fxNaturalReplayHooked && typeof rAny.easeLiveBar === 'function') {
    rAny._fxNaturalReplayHooked = true;
    const origEaseLiveBar = rAny.easeLiveBar.bind(rAny);
    rAny.easeLiveBar = function (this: any, dtMs: number): boolean {
      const target = this.bars?.[this.bars.length - 1];
      const path = this._fxCandlePath as { time: number; elapsed: number; durationMs: number } | null | undefined;
      if (path && target && path.time === target.time && this.liveEaseTime === target.time) {
        path.elapsed += Math.max(1, Math.min(50, dtMs || 16));
        const t = Math.min(1, path.elapsed / Math.max(1, path.durationMs));
        if (t >= 1) {
          this._fxCandlePath = null;
          this.liveEaseHigh = target.high;
          this.liveEaseLow = target.low;
          this.liveEaseClose = target.close;
          return false;
        }
        const smoothstep = (u: number) => u * u * (3 - 2 * u);
        const { open, high, low, close } = target;
        const bullish = close >= open;
        let c = open;
        let h = open;
        let l = open;
        if (bullish) {
          if (t < 0.28) {
            const u = smoothstep(t / 0.28);
            c = open + (low - open) * u;
            h = open;
            l = Math.min(open, c);
          } else if (t < 0.72) {
            const u = smoothstep((t - 0.28) / 0.44);
            c = low + (high - low) * u;
            h = Math.max(open, c);
            l = low;
          } else {
            const u = smoothstep((t - 0.72) / 0.28);
            c = high + (close - high) * u;
            h = high;
            l = low;
          }
        } else {
          if (t < 0.28) {
            const u = smoothstep(t / 0.28);
            c = open + (high - open) * u;
            h = Math.max(open, c);
            l = open;
          } else if (t < 0.72) {
            const u = smoothstep((t - 0.28) / 0.44);
            c = high + (low - high) * u;
            h = high;
            l = Math.min(open, c);
          } else {
            const u = smoothstep((t - 0.72) / 0.28);
            c = low + (close - low) * u;
            h = high;
            l = low;
          }
        }
        this.liveEaseHigh = h;
        this.liveEaseLow = l;
        this.liveEaseClose = c;
        return true;
      }
      return origEaseLiveBar(dtMs);
    };
  }

  let shouldStartCandleAnim = false;
  if (smoothAnimation) {
    rAny.animLiveBar?.set?.(120);
    rAny.animAutoscale?.set?.(140);
    rAny.animScroll?.set?.(180);
    const barsArr = rAny.bars;
    const latestBar = Array.isArray(barsArr) && barsArr.length > 0 ? barsArr[barsArr.length - 1] : null;
    if (
      latestBar &&
      typeof latestBar.open === 'number' &&
      (rAny._fxReplayAnimatedBarTime == null ||
        rAny._fxReplayAnimatedBarTime !== latestBar.time)
    ) {
      const prevStepAt = typeof rAny._fxLastReplayStepAt === 'number' ? rAny._fxLastReplayStepAt : now - 260;
      const stepDelta = Math.max(80, Math.min(360, now - prevStepAt));
      rAny._fxLastReplayStepAt = now;
      rAny._fxReplayAnimatedBarTime = latestBar.time;
      rAny._fxCandlePath = {
        time: latestBar.time,
        elapsed: 0,
        durationMs: Math.max(70, Math.min(280, stepDelta * 0.78)),
      };
      rAny.liveEaseTime = latestBar.time;
      rAny.liveEaseHigh = latestBar.open;
      rAny.liveEaseLow = latestBar.open;
      rAny.liveEaseClose = latestBar.open;
      shouldStartCandleAnim = true;
    }
  } else {
    rAny.animLiveBar?.set?.(0);
    rAny._fxReplayAnimatedBarTime = null;
    rAny._fxCandlePath = null;
  }

  const ensureCandleAnimRunning = () => {
    if (smoothAnimation && (shouldStartCandleAnim || rAny._fxCandlePath)) {
      rAny.animator?.start?.();
    }
  };

  const currentVp = coords.getViewport();
  const pxPerBar = coords.pxPerBar() > 0 ? coords.pxPerBar() : 10;
  const latestX =
    typeof coords.logicalToX === 'function'
      ? coords.logicalToX(coords.barCount - 1)
      : coords.width - currentVp.rightOffset * pxPerBar;

  const rawRatio = Number.isFinite(resetViewOffsetRatio) ? resetViewOffsetRatio : 0.75;
  const resetRatio = rawRatio > 1 ? rawRatio / 100 : rawRatio;
  const clampedRatio = Math.max(0.01, Math.min(1, resetRatio));

  if (autoShiftEnabled) {
    if (latestX < 0 || latestX > coords.width) {
      const W = coords.width;
      const targetLastBarX = W * clampedRatio;
      const targetRO = (W - targetLastBarX) / pxPerBar;

      if (smoothAnimation && typeof rAny.glideRightOffset === 'function') {
        rAny.glideRightOffset(targetRO);
      } else {
        renderer.applyViewport?.({
          barSpacing: currentVp.barSpacing,
          rightOffset: targetRO,
        });
      }
      renderer.axisScaleButtons?.reposition?.();
      renderer.scheduler?.invalidate?.(4 /* Full */);
    }
    ensureCandleAnimRunning();
    return;
  }

  // Auto Shift OFF: Typewriter mechanism
  if (typewriterState && now < typewriterState.animatingUntil) {
    // Smooth glide animation is currently in progress; do not re-trigger or overwrite rightOffset.
    ensureCandleAnimRunning();
    return;
  }

  // Trigger smooth return to Reset View when the latest candle reaches/crosses the right boundary
  // (bounded to 2 bars past the right edge so manual far-left panning doesn't unexpectedly snap back).
  if (latestX >= coords.width && latestX <= coords.width + pxPerBar * 2) {
    const W = coords.width;
    const targetLastBarX = W * clampedRatio;
    const targetRO = (W - targetLastBarX) / pxPerBar;

    if (renderer.animScroll && typeof renderer.animScroll.set === 'function') {
      renderer.animScroll.set(220);
    }
    if (typeof renderer.glideRightOffset === 'function') {
      renderer.glideRightOffset(targetRO);
    } else {
      renderer.applyViewport?.({
        barSpacing: currentVp.barSpacing,
        rightOffset: targetRO,
      });
    }
    if (typewriterState) {
      typewriterState.animatingUntil = now + 260;
    }
    renderer.axisScaleButtons?.reposition?.();
    renderer.scheduler?.invalidate?.(4 /* Full */);
    ensureCandleAnimRunning();
    return;
  }

  // Otherwise keep existing historical candles stationary on screen.
  // Use applyViewport (not coords.setViewport) so any residual scrollTargetRO from glideRightOffset
  // is explicitly cleared and Vela's animator cannot pull rightOffset back toward the old target.
  const nextRightOffset = currentVp.rightOffset - 1;
  if (typeof renderer.applyViewport === 'function') {
    renderer.applyViewport({
      barSpacing: currentVp.barSpacing,
      rightOffset: nextRightOffset,
    });
  } else {
    coords.setViewport({
      ...currentVp,
      rightOffset: nextRightOffset,
    });
    renderer.axisScaleButtons?.reposition?.();
    renderer.scheduler?.invalidate?.(4 /* Full */);
  }
  // Re-start Vela's animator after applyViewport (which unconditionally calls animator.stop())
  // so the 3-phase forming-candle animation still runs on every replay step.
  ensureCandleAnimRunning();
}
