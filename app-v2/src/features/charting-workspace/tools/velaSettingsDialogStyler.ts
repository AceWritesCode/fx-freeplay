import {
  ENHANCED_LINE_TYPES,
  resolveLineTextPlace,
  resolveLineTextSide,
} from './line/velaLineEnhancer.ts';
import {
  captureFullTemplateSnapshot,
  getDrawingTemplateSnapshot,
  removeDrawingTemplateSnapshot,
  saveDrawingTemplateSnapshot,
  templateSnapshotToSettingsPatch,
} from '../state/drawingTemplatesBridge.ts';
import type { DrawingTemplateSnapshot } from '../../../persistence/schema.ts';

export type SettingsTabId = 'style' | 'text' | 'coordinates' | 'visibility';

export interface SettingsTabMeta {
  id: SettingsTabId;
  label: string;
}

export const SETTINGS_TAB_ORDER: readonly SettingsTabMeta[] = [
  { id: 'style', label: 'Style' },
  { id: 'text', label: 'Text' },
  { id: 'coordinates', label: 'Coordinates' },
  { id: 'visibility', label: 'Visibility' },
];

export interface TimeframeBandOption {
  key: string;
  label: string;
}

export const VELA_TIMEFRAME_BANDS: readonly TimeframeBandOption[] = [
  { key: 's', label: 'Seconds' },
  { key: '1', label: '1 minute' },
  { key: '5', label: '5 minutes' },
  { key: '15', label: '15 minutes' },
  { key: '60', label: '1 hour' },
  { key: '240', label: '4 hours' },
  { key: 'D', label: 'Days' },
  { key: 'W', label: 'Weeks' },
  { key: 'M', label: 'Months' },
];

export const TEXT_SIZE_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'tiny', label: '10' },
  { value: 'small', label: '12' },
  { value: 'normal', label: '14' },
  { value: 'large', label: '18' },
  { value: 'huge', label: '28' },
];

export const LINE_WIDTH_CHOICES = [1, 2, 3, 4] as const;

export const LINE_STYLE_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

export const EXTEND_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'none', label: "Don't extend" },
  { value: 'left', label: 'Extend left' },
  { value: 'right', label: 'Extend right' },
  { value: 'both', label: 'Extend both' },
];

export const VERTICAL_ALIGN_CHOICES: ReadonlyArray<{ value: 'above' | 'on' | 'below'; label: string }> = [
  { value: 'above', label: 'Top' },
  { value: 'on', label: 'Middle' },
  { value: 'below', label: 'Bottom' },
];

export const HORIZONTAL_ALIGN_CHOICES: ReadonlyArray<{ value: 'start' | 'middle' | 'end'; label: string }> = [
  { value: 'start', label: 'Left' },
  { value: 'middle', label: 'Center' },
  { value: 'end', label: 'Right' },
];

const DEFAULT_LINE_COLOR = '#2962ff';
const STYLE_ELEMENT_ID = 'fx-vela-dsp-theme';
const STYLE_REV = '9';
const SETTINGS_PORTAL_SELECTOR =
  '.fx-dsp-line-pop, .fx-dsp-dd-menu, .vela-popover, .vela-color-picker';

const NO_POINT_TOOL_TYPES = new Set(['freehand', 'highlighter', 'vline', 'position']);
const MAX_COORDINATE_POINTS = 8;

const CHEV_UP_SM_ICON =
  '<svg viewBox="0 0 10 6" width="10" height="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 4.5 5 1.5l3.5 3"/></svg>';
const CHEV_DOWN_SM_ICON =
  '<svg viewBox="0 0 10 6" width="10" height="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 1.5 5 4.5l3.5-3"/></svg>';

export function formatCoordinateLabel(index: number, hasPrice: boolean, hasBar: boolean): string {
  const num = index + 1;
  if (hasPrice && hasBar) return `#${num} (price, bar)`;
  if (hasPrice) return `#${num} (price)`;
  return `#${num} (bar)`;
}

export function computePriceStep(decimals: number): number {
  const d = Math.max(0, Math.min(10, Math.trunc(Number.isFinite(decimals) ? decimals : 2)));
  return d === 0 ? 1 : Number((10 ** -d).toFixed(d));
}

export function roundPriceToDecimals(value: number, decimals: number): number {
  const d = Math.max(0, Math.min(10, Math.trunc(Number.isFinite(decimals) ? decimals : 2)));
  return Number(value.toFixed(d));
}

interface CoordsLike {
  timeToLogical?: (ms: number) => number;
  logicalToTime?: (logical: number) => number;
}

interface RendererWithCoordsLike {
  coords?: CoordsLike;
}

const rendererByPanel = new WeakMap<object, RendererWithCoordsLike>();

const lastTabByToolType = new Map<string, SettingsTabId>();
let panelStylerPatched = false;
let activeLinePopoverCleanup: (() => void) | null = null;

export type VisibilityUnitKey = 'seconds' | 'minutes' | 'hours' | 'days' | 'weeks' | 'months';

export interface VisibilityUnitRange {
  show: boolean;
  min: number;
  max: number;
}

export interface VisibilityDialogState {
  ticks: boolean;
  seconds: VisibilityUnitRange;
  minutes: VisibilityUnitRange;
  hours: VisibilityUnitRange;
  days: VisibilityUnitRange;
  weeks: VisibilityUnitRange;
  months: VisibilityUnitRange;
}

export const VISIBILITY_UNIT_DEFS: ReadonlyArray<{
  key: VisibilityUnitKey;
  label: string;
  maxLimit: number;
}> = [
  { key: 'seconds', label: 'Seconds', maxLimit: 59 },
  { key: 'minutes', label: 'Minutes', maxLimit: 59 },
  { key: 'hours', label: 'Hours', maxLimit: 24 },
  { key: 'days', label: 'Days', maxLimit: 366 },
  { key: 'weeks', label: 'Weeks', maxLimit: 52 },
  { key: 'months', label: 'Months', maxLimit: 12 },
];

const visibilityStateByDrawing = new WeakMap<object, VisibilityDialogState>();

function defaultVisibilityState(): VisibilityDialogState {
  return {
    ticks: true,
    seconds: { show: true, min: 1, max: 59 },
    minutes: { show: true, min: 1, max: 59 },
    hours: { show: true, min: 1, max: 24 },
    days: { show: true, min: 1, max: 366 },
    weeks: { show: true, min: 1, max: 52 },
    months: { show: true, min: 1, max: 12 },
  };
}

export function velaBandsToVisibilityState(showOn?: readonly string[] | null): VisibilityDialogState {
  if (!showOn) return defaultVisibilityState();
  const set = new Set(showOn);
  const minBands = [1, 5, 15].filter((n) => set.has(String(n)));
  const hourBands = [
    ...(set.has('60') ? [1] : []),
    ...(set.has('240') ? [4] : []),
  ];
  return {
    ticks: set.has('s'),
    seconds: { show: set.has('s'), min: 1, max: 59 },
    minutes: {
      show: minBands.length > 0,
      min: minBands.length > 0 ? Math.min(...minBands) : 1,
      max: minBands.length > 0 ? (minBands.includes(15) ? 59 : Math.max(...minBands)) : 59,
    },
    hours: {
      show: hourBands.length > 0,
      min: hourBands.length > 0 ? Math.min(...hourBands) : 1,
      max: hourBands.length > 0 ? (hourBands.includes(4) ? 24 : Math.max(...hourBands)) : 24,
    },
    days: { show: set.has('D'), min: 1, max: 366 },
    weeks: { show: set.has('W'), min: 1, max: 52 },
    months: { show: set.has('M'), min: 1, max: 12 },
  };
}

const INTRADAY_BANDS = ['s', '1', '5', '15'] as const;
const HIGHER_BANDS = ['60', '240', 'D', 'W', 'M'] as const;

export type VisibilityPresetMode = 'all' | 'intraday' | 'higher' | 'custom';

/**
 * Resolves the active Visibility tab preset button. Explicit `Custom` selection takes precedence
 * even when the underlying `showOn` bands still match `All`, `Intraday`, or `1H+`.
 */
export function resolveVisibilityPresetMode(
  showOn?: readonly string[] | null,
  pickedCustom = false
): VisibilityPresetMode {
  if (pickedCustom) return 'custom';
  if (!showOn || showOn.length === VELA_TIMEFRAME_BANDS.length) return 'all';
  if (
    showOn.length === INTRADAY_BANDS.length &&
    INTRADAY_BANDS.every((k) => showOn.includes(k))
  ) {
    return 'intraday';
  }
  if (
    showOn.length === HIGHER_BANDS.length &&
    HIGHER_BANDS.every((k) => showOn.includes(k))
  ) {
    return 'higher';
  }
  return 'custom';
}

export function visibilityStateToVelaBands(state: VisibilityDialogState): string[] | undefined {
  const out: string[] = [];
  if (state.seconds.show && state.seconds.min <= state.seconds.max) {
    out.push('s');
  }
  if (state.minutes.show) {
    if (state.minutes.min <= 1 && 1 <= state.minutes.max) out.push('1');
    if (state.minutes.min <= 5 && 5 <= state.minutes.max) out.push('5');
    if (state.minutes.min <= 15 && 15 <= state.minutes.max) out.push('15');
  }
  if (state.hours.show) {
    if (state.hours.min <= 1 && 1 <= state.hours.max) out.push('60');
    if (state.hours.min <= 4 && 4 <= state.hours.max) out.push('240');
  }
  if (state.days.show && state.days.min <= state.days.max) out.push('D');
  if (state.weeks.show && state.weeks.min <= state.weeks.max) out.push('W');
  if (state.months.show && state.months.min <= state.months.max) out.push('M');

  if (out.length === VELA_TIMEFRAME_BANDS.length) {
    return undefined;
  }
  return out;
}

/**
 * Classifies a Vela settings panel section element into one of the four unified tabs.
 */
export function classifySettingsTab(input: {
  datasetTab?: string | null;
  foldTitle?: string | null;
}): SettingsTabId {
  const tag = (input.datasetTab ?? '').trim().toLowerCase();
  if (tag === 'style' || tag === 'text' || tag === 'coordinates' || tag === 'visibility') {
    return tag;
  }
  const title = (input.foldTitle ?? '').trim().toLowerCase();
  if (title === 'text' || title === 'label') return 'text';
  if (title === 'points' || title === 'coordinates') return 'coordinates';
  if (title === 'visibility' || title === 'timeframes' || title === 'show on') return 'visibility';
  return 'style';
}

/**
 * Resolves which tab should be selected when opening a drawing settings dialog.
 */
export function resolveInitialSettingsTab(
  availableTabs: readonly SettingsTabId[],
  preferredTab?: SettingsTabId | null,
  textIsContent = false
): SettingsTabId {
  if (availableTabs.length === 0) return 'style';
  if (preferredTab && availableTabs.includes(preferredTab)) {
    return preferredTab;
  }
  if (textIsContent && availableTabs.includes('text')) {
    return 'text';
  }
  return availableTabs[0];
}

export function fontSizeValueToLabel(size?: string | null): string {
  return TEXT_SIZE_CHOICES.find((c) => c.value === size)?.label ?? '14';
}

export function lineDashArrayForStyle(style?: string | null): string {
  if (style === 'dashed') return '5 3';
  if (style === 'dotted') return '1.5 3.5';
  return '';
}

function makeLinePreviewSvg(width: number, style: string, svgWidth = 44): string {
  const safeW = Math.max(1, Math.min(4, Number(width) || 1));
  const dash = lineDashArrayForStyle(style);
  return `<svg viewBox="0 0 ${svgWidth} 14" width="${svgWidth}" height="14" fill="none" aria-hidden="true"><line x1="1" y1="7" x2="${svgWidth - 1}" y2="7" stroke="currentColor" stroke-width="${safeW}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/></svg>`;
}

const ARROW_START_ICON =
  '<svg viewBox="0 0 22 14" width="20" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="7" x2="18" y2="7"/><circle cx="18" cy="7" r="2"/><path d="M8.5 3.5 4.5 7l4 3.5"/></svg>';
const NO_ARROW_START_ICON =
  '<svg viewBox="0 0 22 14" width="20" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="7" x2="16" y2="7"/><circle cx="4" cy="7" r="2"/><circle cx="18" cy="7" r="2"/></svg>';
const ARROW_END_ICON =
  '<svg viewBox="0 0 22 14" width="20" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="7" x2="17" y2="7"/><circle cx="4" cy="7" r="2"/><path d="m13.5 3.5 4 3.5-4 3.5"/></svg>';
const NO_ARROW_END_ICON =
  '<svg viewBox="0 0 22 14" width="20" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="7" x2="16" y2="7"/><circle cx="4" cy="7" r="2"/><circle cx="18" cy="7" r="2"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 6.3 2.3 2.3 4.7-5"/></svg>';

function ensureDialogStyles(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (existing?.dataset.rev === STYLE_REV) return;
  const el = existing ?? document.createElement('style');
  el.id = STYLE_ELEMENT_ID;
  el.dataset.rev = STYLE_REV;
  el.textContent = `
.vela-dialog.vela-dsp {
  width: 380px !important;
  min-width: 320px !important;
  max-width: calc(100vw - 24px) !important;
  max-height: calc(100vh - 32px) !important;
  border-radius: 16px !important;
  background: var(--vela-bg) !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.24) !important;
  font-size: 13.5px !important;
  overflow: visible !important;
}

.vela-dsp .vela-dialog-header {
  padding: 18px 18px 10px 22px !important;
  gap: 8px !important;
  border-bottom: none !important;
  align-items: center !important;
}

.vela-dsp .vela-dialog-title {
  font-size: 19px !important;
  font-weight: 700 !important;
  line-height: 24px !important;
  letter-spacing: -0.015em !important;
  color: var(--vela-fg-bright) !important;
  flex: 1 1 auto !important;
}

.vela-dsp .vela-dialog-close,
.vela-dsp .vela-dialog-header > button {
  width: 28px !important;
  height: 28px !important;
  border-radius: 8px !important;
  color: var(--vela-fg-muted) !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
.vela-dsp .vela-dialog-close:hover,
.vela-dsp .vela-dialog-header > button:hover {
  background: var(--vela-hover) !important;
  color: var(--vela-fg-bright) !important;
}

/* Clean underline tabs */
.fx-dsp-tabs {
  display: flex;
  align-items: stretch;
  gap: 22px;
  padding: 0 22px;
  border-bottom: 1px solid var(--vela-border);
  flex: 0 0 auto;
  overflow-x: auto;
  scrollbar-width: none;
}
.fx-dsp-tabs::-webkit-scrollbar {
  display: none;
}
.fx-dsp-tab {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  position: relative;
  padding: 6px 0 11px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--vela-fg-muted);
  white-space: nowrap;
  transition: color 120ms ease;
}
.fx-dsp-tab:hover,
.fx-dsp-tab[aria-selected='true'] {
  color: var(--vela-fg-bright);
}
.fx-dsp-tab[aria-selected='true']::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2.5px;
  border-radius: 2px 2px 0 0;
  background: var(--vela-fg-bright);
}

/* Scroll container & sections */
.vela-dsp .vela-dsp-scroll {
  padding: 18px 22px !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 14px !important;
}
.vela-dsp .vela-dsp-scroll > [data-fx-tab-hidden='true'] {
  display: none !important;
}
.vela-dsp .vela-dsp-block {
  padding: 0 !important;
  gap: 14px !important;
  border-top: none !important;
}
.vela-dsp .vela-dsp-block[data-fx-divider='true'],
.vela-dsp .vela-dsp-fold[data-fx-divider='true'] {
  padding-top: 14px !important;
  border-top: 1px solid var(--vela-border) !important;
}
.vela-dsp .vela-dsp-fold {
  border-top: none !important;
}
.vela-dsp .vela-dsp-fold-h {
  display: none !important;
}
.vela-dsp .vela-dsp-fold-b {
  display: flex !important;
  flex-direction: column !important;
  gap: 14px !important;
  padding: 0 !important;
}
.vela-dsp .fx-dsp-subheading {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--vela-fg-bright);
  margin-bottom: 2px;
}

/* Rows */
.vela-dsp .vela-dsp-row {
  display: flex !important;
  align-items: center !important;
  min-height: 36px !important;
  gap: 12px !important;
}
.vela-dsp .vela-dsp-lab {
  flex: 0 0 108px !important;
  font-size: 13.5px !important;
  color: var(--vela-fg-bright) !important;
  font-weight: 450 !important;
}

/* Combined Line [color swatch + line preview] dropdown trigger */
.fx-dsp-line-combo {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.fx-dsp-line-trigger {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  height: 36px;
  padding: 0 10px 0 6px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  color: var(--vela-fg-bright);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  transition: border-color 120ms ease, background 120ms ease;
}
.fx-dsp-line-trigger:hover {
  background: var(--vela-hover);
}
.fx-dsp-line-trigger:focus-visible,
.fx-dsp-line-trigger[aria-expanded='true'] {
  border-color: #2962ff;
  box-shadow: 0 0 0 1px #2962ff;
}
.fx-dsp-line-swatch-dot {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid rgba(128, 128, 128, 0.25);
  flex: none;
}

/* Line popover (must stay below Vela's --vela-z-popover: 6000 so color picker opens on top) */
.fx-dsp-line-pop {
  position: fixed;
  z-index: 5000;
  width: 236px;
  padding: 12px;
  border-radius: 12px;
  background: var(--vela-bg);
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.26);
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--vela-fg);
}
.fx-dsp-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fx-dsp-pop-lab {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--vela-fg-bright);
}
.fx-dsp-pop-group {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.fx-dsp-pop-group[data-cols='3'] {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.fx-dsp-pop-btn {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  height: 30px;
  border-radius: 7px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--vela-fg-muted);
  font-size: 11.5px;
  font-weight: 600;
}
.fx-dsp-pop-btn:hover {
  background: var(--vela-hover);
  color: var(--vela-fg-bright);
}
.fx-dsp-pop-btn[aria-pressed='true'] {
  border-color: #2962ff;
  color: var(--vela-fg-bright);
  background: rgba(41, 98, 255, 0.12);
}

/* Arrow toggle square icon buttons */
.fx-dsp-icon-btn {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  color: var(--vela-fg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.fx-dsp-icon-btn:hover {
  background: var(--vela-hover);
  color: var(--vela-fg-bright);
}
.fx-dsp-icon-btn[aria-pressed='true'] {
  border-color: #2962ff;
  color: #2962ff;
  background: rgba(41, 98, 255, 0.1);
}

/* Custom dropdown (replaces native OS select popups) */
.fx-dsp-dd {
  position: relative;
  display: inline-flex;
}
.fx-dsp-dd[data-grow='true'] {
  flex: 1 1 auto;
  min-width: 140px;
}
.fx-dsp-dd[data-size='sm'] {
  width: 74px;
}
.fx-dsp-dd-trigger {
  all: unset;
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  padding: 0 10px 0 12px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  color: var(--vela-fg-bright);
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  transition: border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.fx-dsp-dd-trigger:hover {
  background: var(--vela-hover);
}
.fx-dsp-dd-trigger:focus-visible,
.fx-dsp-dd-trigger[aria-expanded='true'] {
  border-color: #2962ff;
  box-shadow: 0 0 0 1px #2962ff;
}
.fx-dsp-dd-trigger .fx-dsp-dd-chev {
  display: inline-flex;
  color: var(--vela-fg-muted);
  transition: transform 140ms ease;
  flex: none;
}
.fx-dsp-dd-trigger[aria-expanded='true'] .fx-dsp-dd-chev {
  transform: rotate(180deg);
}
.fx-dsp-dd-menu {
  position: fixed;
  z-index: 5500;
  padding: 5px;
  border-radius: 10px;
  background: var(--vela-bg);
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 112px;
  max-height: 260px;
  overflow-y: auto;
}
.fx-dsp-dd-opt {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  padding: 7px 10px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 500;
  color: var(--vela-fg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fx-dsp-dd-opt:hover,
.fx-dsp-dd-opt:focus-visible {
  background: var(--vela-hover);
  color: var(--vela-fg-bright);
}
.fx-dsp-dd-opt[aria-selected='true'] {
  background: var(--vela-hover-strong, rgba(41, 98, 255, 0.12));
  color: var(--vela-fg-bright);
  font-weight: 600;
}

/* Visibility tab dual-range sliders (exact Image 3 layout) */
.fx-dsp-vis-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fx-dsp-vis-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
}
.fx-dsp-vis-check {
  flex: 0 0 98px;
  display: flex;
  align-items: center;
}
.fx-dsp-vis-check .fx-dsp-chk-row {
  width: 100%;
  padding: 2px 0;
}
.fx-dsp-vis-check .fx-dsp-chk-row:hover {
  background: transparent;
}
.fx-dsp-vis-num {
  box-sizing: border-box;
  width: 58px;
  height: 32px !important;
  border-radius: 8px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  background: var(--vela-bg) !important;
  color: var(--vela-fg-bright) !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  text-align: left !important;
  padding: 0 8px !important;
  outline: none !important;
  flex: none;
  font-variant-numeric: tabular-nums;
  -moz-appearance: textfield;
}
.fx-dsp-vis-num::-webkit-outer-spin-button,
.fx-dsp-vis-num::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.fx-dsp-vis-num:focus {
  border-color: #2962ff !important;
  box-shadow: 0 0 0 1px #2962ff !important;
}
.fx-dsp-vis-num:disabled {
  opacity: 0.45 !important;
  cursor: not-allowed !important;
}
.fx-dsp-dual-range {
  position: relative;
  flex: 1 1 auto;
  height: 20px;
  display: flex;
  align-items: center;
  min-width: 72px;
}
.fx-dsp-dual-track {
  position: absolute;
  left: 0;
  right: 0;
  height: 6px;
  border-radius: 999px;
  background: var(--vela-border);
}
.fx-dsp-dual-fill {
  position: absolute;
  height: 6px;
  border-radius: 999px;
  background: var(--vela-fg-bright);
}
.fx-dsp-dual-range[data-disabled='true'] .fx-dsp-dual-fill {
  background: var(--vela-fg-muted);
  opacity: 0.55;
}
.fx-dsp-dual-range input[type='range'] {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 20px;
  margin: 0;
  padding: 0;
  background: transparent;
  pointer-events: none;
  appearance: none;
  -webkit-appearance: none;
  outline: none;
  border: none !important;
  box-shadow: none !important;
}
.fx-dsp-dual-range input[type='range']::-webkit-slider-thumb {
  pointer-events: auto;
  appearance: none;
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--vela-bg);
  border: 2px solid var(--vela-fg-bright);
  cursor: pointer;
}
.fx-dsp-dual-range[data-disabled='true'] input[type='range']::-webkit-slider-thumb {
  border-color: var(--vela-fg-muted);
  cursor: not-allowed;
}
.fx-dsp-dual-range input[type='range']::-moz-range-thumb {
  pointer-events: auto;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--vela-bg);
  border: 2px solid var(--vela-fg-bright);
  cursor: pointer;
}
.fx-dsp-dual-range[data-disabled='true'] input[type='range']::-moz-range-thumb {
  border-color: var(--vela-fg-muted);
  cursor: not-allowed;
}

/* Visibility presets */
.fx-dsp-vis-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 4px;
}
.fx-dsp-vis-preset {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  color: var(--vela-fg-muted);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.fx-dsp-vis-preset:hover {
  background: var(--vela-hover);
  color: var(--vela-fg-bright);
}
.fx-dsp-vis-preset[aria-pressed='true'] {
  background: var(--vela-fg-bright);
  border-color: var(--vela-fg-bright);
  color: var(--vela-bg);
}

/* Text tab */
.fx-dsp-text-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.fx-dsp-fmt-btn {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  color: var(--vela-fg);
  font-size: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fx-dsp-fmt-btn:hover {
  background: var(--vela-hover);
  color: var(--vela-fg-bright);
}
.fx-dsp-fmt-btn[aria-pressed='true'] {
  border-color: #2962ff;
  color: #2962ff;
  background: rgba(41, 98, 255, 0.1);
}
.fx-dsp-text-align-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
}
.fx-dsp-text-align-group .fx-dsp-dd {
  flex: 1 1 0;
  min-width: 0;
}

.vela-dsp textarea {
  box-sizing: border-box !important;
  width: 100% !important;
  min-height: 112px !important;
  padding: 12px 14px !important;
  border-radius: 10px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  background: var(--vela-bg) !important;
  color: var(--vela-fg-bright) !important;
  font-size: 13.5px !important;
  line-height: 1.45 !important;
  resize: vertical !important;
  outline: none !important;
}
.vela-dsp textarea:focus {
  border-color: #2962ff !important;
  box-shadow: 0 0 0 1px #2962ff !important;
}

/* Native swatches & inputs */
.vela-dsp .vela-swatch {
  width: 36px !important;
  height: 36px !important;
  border-radius: 8px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
}
.vela-dsp .vela-num input,
.vela-dsp input[type='text'],
.vela-dsp input[type='number'] {
  height: 36px !important;
  border-radius: 8px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  background: var(--vela-bg) !important;
  color: var(--vela-fg-bright) !important;
  padding: 0 10px !important;
  font-size: 13px !important;
  outline: none !important;
}
.vela-dsp .vela-num input:focus,
.vela-dsp input[type='text']:focus,
.vela-dsp input[type='number']:focus {
  border-color: #2962ff !important;
  box-shadow: 0 0 0 1px #2962ff !important;
}

/* Square rounded checkbox rows (Visibility + booleans) */
.fx-dsp-chk-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fx-dsp-chk-row {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 30px;
  color: var(--vela-fg-bright);
  font-size: 13.5px;
  border-radius: 6px;
  padding: 2px 4px;
}
.fx-dsp-chk-row:hover {
  background: var(--vela-hover);
}
.fx-dsp-chk-box {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1.5px solid var(--vela-border-strong, var(--vela-fg-muted));
  background: var(--vela-bg);
  color: var(--vela-bg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 110ms ease, border-color 110ms ease;
}
.fx-dsp-chk-row[aria-checked='true'] .fx-dsp-chk-box {
  background: var(--vela-fg-bright);
  border-color: var(--vela-fg-bright);
}
.fx-dsp-chk-row[aria-checked='false'] .fx-dsp-chk-label {
  color: var(--vela-fg-bright);
}
.vela-dsp .vela-field-label,
.vela-dsp .fx-dsp-chk-label {
  color: var(--vela-fg-bright) !important;
  opacity: 1 !important;
}
.vela-dsp .vela-dsp-grid .fx-dsp-chk-row {
  padding: 0 !important;
  gap: 8px !important;
  min-height: 22px !important;
  font-size: inherit !important;
}
.vela-dsp .vela-dsp-grid .fx-dsp-chk-row:hover {
  background: transparent !important;
}
.fx-dsp-chk-badge {
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 600;
  color: #2962ff;
  background: rgba(41, 98, 255, 0.1);
  border-radius: 999px;
  padding: 2px 7px;
}
.fx-dsp-chk-sep {
  height: 1px;
  background: var(--vela-border);
  margin: 4px 0;
}

/* Coordinates tab */
.fx-dsp-coords-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.fx-dsp-coords-row {
  display: grid;
  grid-template-columns: minmax(112px, 126px) minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  min-height: 36px;
}
.fx-dsp-coords-label {
  font-size: 13.5px;
  font-weight: 450;
  color: var(--vela-fg-bright);
  white-space: nowrap;
}
.fx-dsp-coords-field {
  position: relative;
  display: flex;
  align-items: center;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background: var(--vela-bg);
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.fx-dsp-coords-field:hover {
  border-color: var(--vela-fg-muted);
}
.fx-dsp-coords-field:focus-within {
  border-color: #2962ff;
  box-shadow: 0 0 0 1px #2962ff;
}
.vela-dsp .fx-dsp-coords-field input.fx-dsp-coords-input {
  box-sizing: border-box !important;
  width: 100% !important;
  height: 100% !important;
  border: none !important;
  box-shadow: none !important;
  background: transparent !important;
  padding: 0 26px 0 10px !important;
  font-size: 13.5px !important;
  font-variant-numeric: tabular-nums !important;
  color: var(--vela-fg-bright) !important;
  outline: none !important;
  -moz-appearance: textfield !important;
}
.vela-dsp .fx-dsp-coords-field input.fx-dsp-coords-input::-webkit-outer-spin-button,
.vela-dsp .fx-dsp-coords-field input.fx-dsp-coords-input::-webkit-inner-spin-button {
  -webkit-appearance: none !important;
  margin: 0 !important;
}
.fx-dsp-coords-spin {
  position: absolute;
  right: 4px;
  top: 3px;
  bottom: 3px;
  width: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 100ms ease;
}
.fx-dsp-coords-field:hover .fx-dsp-coords-spin,
.fx-dsp-coords-field:focus-within .fx-dsp-coords-spin {
  opacity: 1;
  pointer-events: auto;
}
.fx-dsp-coords-step {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  width: 18px;
  height: 12px;
  border-radius: 3px;
  color: var(--vela-fg-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fx-dsp-coords-step:hover {
  color: var(--vela-fg-bright);
  background: var(--vela-hover);
}
.fx-dsp-coords-ts {
  font-size: 12px;
  color: var(--vela-fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding-left: 4px;
}
.vela-dsp .vela-dsp-pt {
  grid-template-columns: 48px minmax(0, 132px) minmax(0, 1fr) !important;
  min-height: 38px !important;
  gap: 10px !important;
}
.vela-dsp .vela-dsp-pt-k {
  color: var(--vela-fg) !important;
  font-weight: 500 !important;
}

/* Footer */
.vela-dsp .vela-dialog-footer {
  padding: 14px 22px 18px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: flex-end !important;
  gap: 10px !important;
  border-top: 1px solid var(--vela-border) !important;
}
.vela-dsp .vela-dialog-footer .vela-dsp-style {
  margin-right: auto !important;
  height: 36px !important;
  padding: 0 12px 0 14px !important;
  border-radius: 8px !important;
  font-size: 13.5px !important;
  font-weight: 500 !important;
  border-color: var(--vela-border-strong, var(--vela-border)) !important;
  color: var(--vela-fg-bright) !important;
}
.vela-dsp .vela-dialog-btn {
  height: 36px !important;
  padding: 0 18px !important;
  border-radius: 8px !important;
  font-size: 13.5px !important;
  font-weight: 600 !important;
}
.vela-dsp .vela-dialog-btn:last-child {
  background: var(--vela-fg-bright) !important;
  color: var(--vela-bg) !important;
  border-color: transparent !important;
}
.vela-dsp .vela-dialog-btn:last-child:hover {
  opacity: 0.9 !important;
}
`;
  if (!existing) {
    document.head.appendChild(el);
  }
}

function makeRow(label: string, ...controls: HTMLElement[]): HTMLElement {
  const el = document.createElement('div');
  el.className = 'vela-dsp-row';
  const lab = document.createElement('span');
  lab.className = 'vela-dsp-lab';
  lab.textContent = label;
  lab.title = label;
  el.append(lab, ...controls);
  return el;
}

const CHEV_DOWN_ICON =
  '<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>';

function inheritVelaThemeVars(target: HTMLElement, source: Element | null): void {
  const panel = source?.closest('.vela-dialog.vela-dsp') as HTMLElement | null;
  if (!panel) return;
  const cs = getComputedStyle(panel);
  for (const v of [
    '--vela-bg',
    '--vela-fg',
    '--vela-fg-bright',
    '--vela-fg-muted',
    '--vela-border',
    '--vela-border-strong',
    '--vela-hover',
    '--vela-hover-strong',
    '--vela-surface-sunken',
    '--vela-z-popover',
  ]) {
    const val = cs.getPropertyValue(v);
    if (val) target.style.setProperty(v, val);
  }
}

function makeCustomSelect(
  options: ReadonlyArray<{ value: string; label: string }>,
  read: () => string,
  onChange: (value: string) => void,
  opts?: { grow?: boolean; size?: 'sm'; ariaLabel?: string }
): { el: HTMLElement; setValue: (v: string) => void } {
  const wrap = document.createElement('div');
  wrap.className = 'fx-dsp-dd';
  if (opts?.grow) wrap.dataset.grow = 'true';
  if (opts?.size) wrap.dataset.size = opts.size;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'fx-dsp-dd-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (opts?.ariaLabel) trigger.setAttribute('aria-label', opts.ariaLabel);

  const labelSpan = document.createElement('span');
  const chev = document.createElement('span');
  chev.className = 'fx-dsp-dd-chev';
  chev.innerHTML = CHEV_DOWN_ICON;
  trigger.append(labelSpan, chev);
  wrap.appendChild(trigger);

  let currentVal = read();
  const syncLabel = () => {
    labelSpan.textContent = options.find((o) => o.value === currentVal)?.label ?? options[0]?.label ?? '';
  };
  syncLabel();

  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    closeActiveLinePopover();
    if (wasOpen) return;

    trigger.setAttribute('aria-expanded', 'true');
    const menu = document.createElement('div');
    menu.className = 'fx-dsp-dd-menu';
    menu.setAttribute('role', 'listbox');
    inheritVelaThemeVars(menu, trigger);

    const rect = trigger.getBoundingClientRect();
    menu.style.minWidth = `${Math.max(108, Math.round(rect.width))}px`;
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(120, rect.width) - 8))}px`;
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < 180 && rect.top > 180) {
      menu.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    } else {
      menu.style.top = `${rect.bottom + 4}px`;
    }

    const optButtons: HTMLButtonElement[] = [];
    for (const o of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fx-dsp-dd-opt';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(o.value === currentVal));
      btn.textContent = o.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        currentVal = o.value;
        syncLabel();
        onChange(o.value);
        closeActiveLinePopover();
      });
      menu.appendChild(btn);
      optButtons.push(btn);
    }

    document.body.appendChild(menu);

    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (menu.contains(target) || trigger.contains(target))) return;
      closeActiveLinePopover();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeActiveLinePopover();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = optButtons.findIndex((b) => b === document.activeElement);
        const nextIdx =
          e.key === 'ArrowDown'
            ? (curIdx + 1) % optButtons.length
            : (curIdx - 1 + optButtons.length) % optButtons.length;
        optButtons[nextIdx]?.focus();
      }
    };
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);

    activeLinePopoverCleanup = () => {
      trigger.setAttribute('aria-expanded', 'false');
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('keydown', onKey, true);
      menu.remove();
    };
  });

  return {
    el: wrap,
    setValue: (v: string) => {
      if (currentVal !== v) {
        currentVal = v;
        syncLabel();
      }
    },
  };
}

function makeBlock(tab: SettingsTabId, ...children: HTMLElement[]): HTMLElement {
  const el = document.createElement('div');
  el.className = 'vela-dsp-block';
  el.dataset.fxDspTab = tab;
  el.append(...children);
  return el;
}

function closeActiveLinePopover(): void {
  if (activeLinePopoverCleanup) {
    const fn = activeLinePopoverCleanup;
    activeLinePopoverCleanup = null;
    fn();
  }
}

function expandFoldIfNeeded(section: HTMLElement): void {
  if (!section.classList.contains('vela-dsp-fold')) return;
  if (section.hasAttribute('data-open')) return;
  const header = section.querySelector('.vela-dsp-fold-h') as HTMLButtonElement | null;
  if (header) {
    header.click();
  } else {
    section.setAttribute('data-open', '');
  }
}

function applyTabsToPanel(
  panelEl: HTMLElement,
  toolType: string,
  textIsContent: boolean
): void {
  const scroll = panelEl.querySelector('.vela-dsp-scroll') as HTMLElement | null;
  const header = panelEl.querySelector('.vela-dialog-header') as HTMLElement | null;
  const footer = panelEl.querySelector('.vela-dialog-footer') as HTMLElement | null;
  if (!scroll) return;

  // Move Vela's Template/Styles menu button into the footer left side
  const styleBtn = panelEl.querySelector('.vela-dsp-style') as HTMLElement | null;
  if (styleBtn && footer && styleBtn.parentElement !== footer) {
    footer.insertBefore(styleBtn, footer.firstChild);
  }
  // Never display built-in default preset names (`Support`, `Resistance`, `Projection`) on the button.
  if (styleBtn) {
    const labelSpan = styleBtn.querySelector('span');
    const txt = labelSpan?.textContent?.trim() ?? '';
    const lower = txt.toLowerCase();
    if (
      labelSpan &&
      (!txt || lower === 'style' || lower === 'support' || lower === 'resistance' || lower === 'projection')
    ) {
      labelSpan.textContent = 'Template';
    }
  }

  // Relabel Vela's "Done" button to "Ok" to match the design
  if (footer) {
    const btns = footer.querySelectorAll('.vela-dialog-btn');
    const okBtn = btns[btns.length - 1] as HTMLButtonElement | undefined;
    if (okBtn && okBtn.textContent?.trim().toLowerCase() === 'done') {
      okBtn.textContent = 'Ok';
    }
  }

  const sections = Array.from(scroll.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      (child.classList.contains('vela-dsp-block') || child.classList.contains('vela-dsp-fold'))
  );
  if (sections.length === 0) return;

  const grouped = new Map<SettingsTabId, HTMLElement[]>();
  for (const sec of sections) {
    const foldTitle = sec.querySelector('.vela-dsp-fold-t')?.textContent ?? null;
    const tabId = classifySettingsTab({
      datasetTab: sec.dataset.fxDspTab ?? null,
      foldTitle,
    });
    sec.dataset.fxDspTab = tabId;
    const list = grouped.get(tabId) ?? [];
    list.push(sec);
    grouped.set(tabId, list);
  }

  const availableTabs = SETTINGS_TAB_ORDER.map((t) => t.id).filter((id) =>
    (grouped.get(id)?.length ?? 0) > 0
  );
  if (availableTabs.length === 0) return;

  for (const sec of sections) {
    expandFoldIfNeeded(sec);
  }

  const styleSections = grouped.get('style') ?? [];
  styleSections.forEach((sec, idx) => {
    sec.dataset.fxDivider = idx > 0 ? 'true' : 'false';
    if (idx > 0 && sec.classList.contains('vela-dsp-fold')) {
      const body = sec.querySelector('.vela-dsp-fold-b') as HTMLElement | null;
      const title = sec.querySelector('.vela-dsp-fold-t')?.textContent?.trim();
      if (body && title && !body.querySelector(':scope > .fx-dsp-subheading')) {
        const sub = document.createElement('div');
        sub.className = 'fx-dsp-subheading';
        sub.textContent = title;
        body.insertBefore(sub, body.firstChild);
      }
    }
  });

  panelEl.querySelector('.fx-dsp-tabs')?.remove();
  const tabBar = document.createElement('div');
  tabBar.className = 'fx-dsp-tabs';
  tabBar.setAttribute('role', 'tablist');

  const activeTabRef = {
    current: resolveInitialSettingsTab(
      availableTabs,
      lastTabByToolType.get(toolType) ?? null,
      textIsContent
    ),
  };

  const tabButtons = new Map<SettingsTabId, HTMLButtonElement>();
  const syncActiveTab = (nextTab: SettingsTabId) => {
    closeActiveLinePopover();
    activeTabRef.current = nextTab;
    lastTabByToolType.set(toolType, nextTab);
    for (const [id, btn] of tabButtons.entries()) {
      btn.setAttribute('aria-selected', id === nextTab ? 'true' : 'false');
    }
    for (const sec of sections) {
      sec.dataset.fxTabHidden = sec.dataset.fxDspTab === nextTab ? 'false' : 'true';
    }
    scroll.scrollTop = 0;
  };

  for (const meta of SETTINGS_TAB_ORDER) {
    if (!availableTabs.includes(meta.id)) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fx-dsp-tab';
    btn.setAttribute('role', 'tab');
    btn.textContent = meta.label;
    btn.addEventListener('click', () => syncActiveTab(meta.id));
    tabBar.appendChild(btn);
    tabButtons.set(meta.id, btn);
  }

  if (header) {
    header.after(tabBar);
  } else {
    scroll.before(tabBar);
  }

  syncActiveTab(activeTabRef.current);
}

interface SettingsDrawingLike {
  type?: string;
  showOn?: string[];
  anchors?: Array<{ time: number; price: number }>;
  style?: {
    lineColor?: string;
    lineWidth?: number;
    lineStyle?: string;
    extendLeft?: boolean;
    extendRight?: boolean;
    arrowLeft?: boolean;
    arrowRight?: boolean;
    fillColor?: string;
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
  schema?: () => { textIsContent?: boolean };
  anchorSchema?: () => { slots?: Array<{ free?: string }> };
}

interface SettingsFieldLike {
  path: string;
  kind?: string;
  min?: number;
  max?: number;
  step?: number;
}

interface SettingsBuilderLike {
  live: () => SettingsDrawingLike;
  edit: (patch: Record<string, unknown>) => void;
  watch: (fn: () => void) => void;
}

interface StyleMenuActionsLike {
  templates?: () => Array<{ name: string; settings: Record<string, unknown> }>;
  saveTemplate?: (name: string) => void;
  removeTemplate?: (name: string) => void;
  applyToolSettings?: (settings: Record<string, unknown>) => void;
  preview?: (settings: Record<string, unknown> | null) => void;
  patch?: (patch: Record<string, unknown>) => void;
}

interface StyleMenuBuilderLike {
  live: () => SettingsDrawingLike & { serialize?: () => { props?: Record<string, unknown> } };
  actions: StyleMenuActionsLike;
  rebuild?: () => void;
}

interface PanelProtoLike {
  el?: HTMLElement | null;
  ui?: { panel?: HTMLElement | null };
  menu?: { el?: HTMLElement | null } | null;
  env?: {
    chartBarMs?: () => number;
    timeZone?: () => string;
    priceDecimals?: () => number | null;
  };
  open?: (drawing: unknown, actions: unknown, anchor: unknown) => void;
  close?: () => void;
  contains?: (node: Node | null) => boolean;
  openStyleMenu?: (
    anchor: HTMLElement,
    b: StyleMenuBuilderLike,
    all: () => Array<{ name: string; settings: Record<string, unknown> }>,
    refresh: () => void
  ) => unknown;
  styleMenuButton?: (b: StyleMenuBuilderLike) => { el: HTMLElement; refresh: () => void };
  styleBlock?: (b: SettingsBuilderLike, fields: SettingsFieldLike[], has: (p: string) => boolean) => unknown;
  textContentBlock?: (b: SettingsBuilderLike, has: (p: string) => boolean) => unknown;
  textFold?: (b: SettingsBuilderLike, has: (p: string) => boolean) => unknown;
  pointsFold?: (b: SettingsBuilderLike) => unknown;
  showOnFold?: (b: SettingsBuilderLike) => unknown;
  swatch?: (b: SettingsBuilderLike, label: string, read: () => string, path: string) => HTMLElement;
  textArea?: (b: SettingsBuilderLike, placeholder: string, rows: number) => HTMLElement;
  number?: (b: SettingsBuilderLike, label: string, read: () => number, path: string, field: SettingsFieldLike) => HTMLElement;
}

const activeObservers = new WeakMap<object, MutationObserver>();

function tagSection(result: unknown, tab: SettingsTabId): unknown {
  if (result && typeof HTMLElement !== 'undefined' && result instanceof HTMLElement) {
    result.dataset.fxDspTab = tab;
  }
  return result;
}

function buildCombinedLineControl(
  panel: PanelProtoLike,
  b: SettingsBuilderLike,
  hasColor: boolean,
  hasWidth: boolean,
  hasStyle: boolean,
  widthField?: SettingsFieldLike
): HTMLElement {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'fx-dsp-line-trigger';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', 'Line appearance');

  const dot = document.createElement('span');
  dot.className = 'fx-dsp-line-swatch-dot';
  const preview = document.createElement('span');
  preview.style.display = 'inline-flex';
  preview.style.alignItems = 'center';
  trigger.append(dot, preview);

  const syncTrigger = () => {
    const st = b.live().style;
    const color = st?.lineColor || DEFAULT_LINE_COLOR;
    dot.style.background = color;
    dot.style.display = hasColor ? 'block' : 'none';
    preview.innerHTML = makeLinePreviewSvg(st?.lineWidth ?? 1, st?.lineStyle ?? 'solid', 44);
  };
  syncTrigger();
  b.watch(syncTrigger);

  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    closeActiveLinePopover();
    if (wasOpen) return;

    trigger.setAttribute('aria-expanded', 'true');
    const pop = document.createElement('div');
    pop.className = 'fx-dsp-line-pop';
    const rect = trigger.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 248))}px`;
    pop.style.top = `${rect.bottom + 6}px`;

    inheritVelaThemeVars(pop, trigger);

    if (hasColor && typeof panel.swatch === 'function') {
      const row = document.createElement('div');
      row.className = 'fx-dsp-pop-row';
      const lab = document.createElement('span');
      lab.className = 'fx-dsp-pop-lab';
      lab.textContent = 'Color';
      const sw = panel.swatch(
        b,
        'Line color',
        () => b.live().style?.lineColor || DEFAULT_LINE_COLOR,
        'style.lineColor'
      );
      row.append(lab, sw);
      pop.appendChild(row);
    }

    const widthButtons: Array<{ w: number; btn: HTMLButtonElement }> = [];
    let widthNumInput: HTMLInputElement | null = null;
    if (hasWidth) {
      const minW = widthField?.min ?? 1;
      const maxW = widthField?.max ?? 10;
      const stepW = widthField?.step ?? 1;
      const lab = document.createElement('div');
      lab.className = 'fx-dsp-pop-lab';
      lab.textContent = 'Thickness';
      pop.appendChild(lab);

      if (minW <= 1) {
        const group = document.createElement('div');
        group.className = 'fx-dsp-pop-group';
        for (const w of LINE_WIDTH_CHOICES) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'fx-dsp-pop-btn';
          btn.title = `${w}px`;
          btn.innerHTML = makeLinePreviewSvg(w, 'solid', 24);
          btn.addEventListener('click', () => {
            b.edit({ 'style.lineWidth': w });
            syncPopState();
          });
          group.appendChild(btn);
          widthButtons.push({ w, btn });
        }
        pop.appendChild(group);
      }

      if (minW > 1 || maxW > 4) {
        const numRow = document.createElement('div');
        numRow.className = 'fx-dsp-pop-row';
        const numLab = document.createElement('span');
        numLab.style.fontSize = '12px';
        numLab.style.color = 'var(--vela-fg-muted)';
        numLab.textContent = `Custom (${minW}–${maxW}px)`;
        widthNumInput = document.createElement('input');
        widthNumInput.type = 'number';
        widthNumInput.className = 'fx-dsp-vis-num';
        widthNumInput.min = String(minW);
        widthNumInput.max = String(maxW);
        widthNumInput.step = String(stepW);
        widthNumInput.value = String(b.live().style?.lineWidth ?? minW);
        const applyWidthInput = () => {
          const raw = Number(widthNumInput!.value);
          if (!Number.isFinite(raw)) return;
          const clamped = Math.max(minW, Math.min(maxW, raw));
          b.edit({ 'style.lineWidth': clamped });
          syncPopState();
        };
        widthNumInput.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            applyWidthInput();
            widthNumInput!.blur();
          }
        });
        widthNumInput.addEventListener('input', applyWidthInput);
        widthNumInput.addEventListener('change', () => {
          const raw = Number(widthNumInput!.value);
          const clamped = Math.max(minW, Math.min(maxW, Number.isFinite(raw) ? raw : minW));
          widthNumInput!.value = String(clamped);
          b.edit({ 'style.lineWidth': clamped });
          syncPopState();
        });
        numRow.append(numLab, widthNumInput);
        pop.appendChild(numRow);
      }
    }

    const styleButtons: Array<{ s: string; btn: HTMLButtonElement }> = [];
    if (hasStyle) {
      const lab = document.createElement('div');
      lab.className = 'fx-dsp-pop-lab';
      lab.textContent = 'Style';
      const group = document.createElement('div');
      group.className = 'fx-dsp-pop-group';
      group.dataset.cols = '3';
      for (const item of LINE_STYLE_CHOICES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fx-dsp-pop-btn';
        btn.title = item.label;
        btn.innerHTML = makeLinePreviewSvg(2, item.value, 32);
        btn.addEventListener('click', () => {
          b.edit({ 'style.lineStyle': item.value });
          syncPopState();
        });
        group.appendChild(btn);
        styleButtons.push({ s: item.value, btn });
      }
      pop.append(lab, group);
    }

    const syncPopState = () => {
      const st = b.live().style;
      const curW = st?.lineWidth ?? 1;
      const curS = st?.lineStyle ?? 'solid';
      for (const { w, btn } of widthButtons) {
        btn.setAttribute('aria-pressed', String(curW === w));
      }
      if (widthNumInput && document.activeElement !== widthNumInput) {
        widthNumInput.value = String(curW);
      }
      for (const { s, btn } of styleButtons) {
        btn.setAttribute('aria-pressed', String(curS === s));
      }
      syncTrigger();
    };
    syncPopState();

    document.body.appendChild(pop);

    // Keep popover fully within the viewport (flip above trigger if needed).
    const popRect = pop.getBoundingClientRect();
    const maxTop = Math.max(8, window.innerHeight - popRect.height - 8);
    if (rect.bottom + 6 + popRect.height > window.innerHeight - 8 && rect.top - 6 - popRect.height >= 8) {
      pop.style.top = `${Math.round(rect.top - 6 - popRect.height)}px`;
    } else {
      pop.style.top = `${Math.round(Math.max(8, Math.min(rect.bottom + 6, maxTop)))}px`;
    }

    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (pop.contains(target) || trigger.contains(target))) return;
      // Ignore clicks inside Vela's color picker popover spawned from the swatch inside our popover.
      if (target instanceof Element && target.closest('.vela-popover, .vela-color-picker')) return;
      closeActiveLinePopover();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Let Vela's open color picker handle Escape first instead of detaching pop underneath it.
        if (document.querySelector('.vela-popover:not([hidden])')) return;
        e.stopPropagation();
        closeActiveLinePopover();
      }
    };
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);

    activeLinePopoverCleanup = () => {
      trigger.setAttribute('aria-expanded', 'false');
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('keydown', onKey, true);
      pop.remove();
    };
  });

  return trigger;
}

function buildTextToolbar(panel: PanelProtoLike, b: SettingsBuilderLike, has: (p: string) => boolean): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'fx-dsp-text-toolbar';

  if (has('text.color') && typeof panel.swatch === 'function') {
    const sw = panel.swatch(
      b,
      'Text color',
      () => b.live().text?.color || DEFAULT_LINE_COLOR,
      'text.color'
    );
    bar.appendChild(sw);
  }

  if (has('text.size')) {
    const sel = makeCustomSelect(
      TEXT_SIZE_CHOICES,
      () => b.live().text?.size ?? 'normal',
      (v) => b.edit({ 'text.size': v }),
      { size: 'sm', ariaLabel: 'Font size' }
    );
    b.watch(() => sel.setValue(b.live().text?.size ?? 'normal'));
    bar.appendChild(sel.el);
  }

  if (has('text.bold')) {
    const boldBtn = document.createElement('button');
    boldBtn.type = 'button';
    boldBtn.className = 'fx-dsp-fmt-btn';
    boldBtn.style.fontWeight = '700';
    boldBtn.textContent = 'B';
    boldBtn.title = 'Bold';
    boldBtn.addEventListener('click', () => b.edit({ 'text.bold': !b.live().text?.bold }));
    b.watch(() => boldBtn.setAttribute('aria-pressed', String(Boolean(b.live().text?.bold))));
    bar.appendChild(boldBtn);
  }

  if (has('text.italic')) {
    const italicBtn = document.createElement('button');
    italicBtn.type = 'button';
    italicBtn.className = 'fx-dsp-fmt-btn';
    italicBtn.style.fontStyle = 'italic';
    italicBtn.style.fontFamily = 'Georgia, serif';
    italicBtn.textContent = 'I';
    italicBtn.title = 'Italic';
    italicBtn.addEventListener('click', () => b.edit({ 'text.italic': !b.live().text?.italic }));
    b.watch(() => italicBtn.setAttribute('aria-pressed', String(Boolean(b.live().text?.italic))));
    bar.appendChild(italicBtn);
  }

  return bar;
}

/**
 * Installs the TradingView-style tabbed settings dialog UI across all Vela drawing tools.
 * Must be called AFTER `registerVelaPositionLayerContext` and `registerVelaLineEnhancements`.
 */
export function registerVelaSettingsDialogStyler(chart: unknown): void {
  ensureDialogStyles();

  const c = chart as {
    rendererPort?: RendererWithCoordsLike & { userDrawings?: { popup?: { panel?: PanelProtoLike } } };
    renderer?: RendererWithCoordsLike & {
      renderer?: RendererWithCoordsLike & { userDrawings?: { popup?: { panel?: PanelProtoLike } } };
      userDrawings?: { popup?: { panel?: PanelProtoLike } };
    };
  } | null | undefined;
  const renderer = c?.rendererPort ?? c?.renderer?.renderer ?? c?.renderer;
  const panel =
    c?.rendererPort?.userDrawings?.popup?.panel ??
    c?.renderer?.renderer?.userDrawings?.popup?.panel ??
    c?.renderer?.userDrawings?.popup?.panel;
  if (!panel) return;

  // Bind every chart's panel instance to its live renderer coords (multi-chart safe).
  if (renderer) {
    rendererByPanel.set(panel, renderer);
  }
  if (panelStylerPatched) return;

  const panelProto = Object.getPrototypeOf(panel) as PanelProtoLike;
  if (!panelProto || typeof panelProto.open !== 'function') return;

  // 1. Style block: combined [■ ───] Line dropdown + icon arrow toggles + Extend dropdown
  if (typeof panelProto.styleBlock === 'function') {
    const origStyleBlock = panelProto.styleBlock;
    panelProto.styleBlock = function (this: PanelProtoLike, b, fields, has) {
      const rows: HTMLElement[] = [];
      const hasColor = has('style.lineColor');
      const hasWidth = has('style.lineWidth');
      const hasStyle = has('style.lineStyle');
      const hasArrowLeft = has('style.arrowLeft');
      const hasArrowRight = has('style.arrowRight');

      if (hasColor || hasWidth || hasStyle || hasArrowLeft || hasArrowRight) {
        const group = document.createElement('div');
        group.className = 'fx-dsp-line-combo';

        if (hasColor || hasWidth || hasStyle) {
          const widthField = fields.find((f) => f.path === 'style.lineWidth');
          group.appendChild(buildCombinedLineControl(this, b, hasColor, hasWidth, hasStyle, widthField));
        }

        if (hasArrowLeft) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'fx-dsp-icon-btn';
          btn.title = 'Start arrow';
          const sync = () => {
            const on = Boolean(b.live().style?.arrowLeft);
            btn.setAttribute('aria-pressed', String(on));
            btn.innerHTML = on ? ARROW_START_ICON : NO_ARROW_START_ICON;
          };
          sync();
          b.watch(sync);
          btn.addEventListener('click', () => b.edit({ 'style.arrowLeft': !b.live().style?.arrowLeft }));
          group.appendChild(btn);
        }

        if (hasArrowRight) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'fx-dsp-icon-btn';
          btn.title = 'End arrow';
          const sync = () => {
            const on = Boolean(b.live().style?.arrowRight);
            btn.setAttribute('aria-pressed', String(on));
            btn.innerHTML = on ? ARROW_END_ICON : NO_ARROW_END_ICON;
          };
          sync();
          b.watch(sync);
          btn.addEventListener('click', () => b.edit({ 'style.arrowRight': !b.live().style?.arrowRight }));
          group.appendChild(btn);
        }

        rows.push(makeRow('Line', group));
      }

      if (has('style.extendLeft') && has('style.extendRight')) {
        const readExtend = () => {
          const st = b.live().style;
          const l = Boolean(st?.extendLeft);
          const r = Boolean(st?.extendRight);
          return l && r ? 'both' : l ? 'left' : r ? 'right' : 'none';
        };
        const sel = makeCustomSelect(
          EXTEND_CHOICES,
          readExtend,
          (v) =>
            b.edit({
              'style.extendLeft': v === 'left' || v === 'both',
              'style.extendRight': v === 'right' || v === 'both',
            }),
          { grow: true, ariaLabel: 'Extend line' }
        );
        b.watch(() => sel.setValue(readExtend()));
        rows.push(makeRow('Extend', sel.el));
      }

      if (has('style.fillColor') && typeof this.swatch === 'function') {
        rows.push(
          makeRow(
            'Fill',
            this.swatch(
              b,
              'Fill color',
              () => b.live().style?.fillColor || DEFAULT_LINE_COLOR,
              'style.fillColor'
            )
          )
        );
      }

      if (!has('text.value') && has('text.color')) {
        rows.push(makeRow('Text', buildTextToolbar(this, b, has)));
      }

      if (rows.length > 0) {
        return makeBlock('style', ...rows);
      }
      return tagSection(origStyleBlock.call(this, b, fields, has), 'style');
    };
  }

  // 2. Text content block (for text, callout, note tools)
  if (typeof panelProto.textContentBlock === 'function') {
    const orig = panelProto.textContentBlock;
    panelProto.textContentBlock = function (this: PanelProtoLike, b, has) {
      if (typeof this.textArea !== 'function') {
        return tagSection(orig.call(this, b, has), 'text');
      }
      const toolbar = buildTextToolbar(this, b, has);
      const area = this.textArea(b, 'Add text', 4);
      return makeBlock('text', toolbar, area);
    };
  }

  // 3. Text tab for lines & shapes (exact Image 2 layout: toolbar, textarea, Text alignment dropdowns)
  if (typeof panelProto.textFold === 'function') {
    const orig = panelProto.textFold;
    panelProto.textFold = function (this: PanelProtoLike, b, has) {
      if (!has('text.value') || typeof this.textArea !== 'function') {
        return tagSection(orig.call(this, b, has), 'text');
      }
      const children: HTMLElement[] = [
        buildTextToolbar(this, b, has),
        this.textArea(b, 'Add text', 4),
      ];

      const drawingType = b.live().type ?? '';
      if (ENHANCED_LINE_TYPES.has(drawingType)) {
        const alignGroup = document.createElement('div');
        alignGroup.className = 'fx-dsp-text-align-group';

        const sideSel = makeCustomSelect(
          VERTICAL_ALIGN_CHOICES,
          () => resolveLineTextSide(b.live().text?.side),
          (v) => b.edit({ 'text.side': v }),
          { ariaLabel: 'Vertical alignment' }
        );
        const placeSel = makeCustomSelect(
          HORIZONTAL_ALIGN_CHOICES,
          () => resolveLineTextPlace(b.live().type ?? '', b.live().text?.place),
          (v) => b.edit({ 'text.place': v }),
          { ariaLabel: 'Horizontal alignment' }
        );
        b.watch(() => {
          sideSel.setValue(resolveLineTextSide(b.live().text?.side));
          placeSel.setValue(resolveLineTextPlace(b.live().type ?? '', b.live().text?.place));
        });
        alignGroup.append(sideSel.el, placeSel.el);
        children.push(makeRow('Text alignment', alignGroup));
      }

      return makeBlock('text', ...children);
    };
  }

  // 4. Coordinates tab: TradingView-style `#1 (price, bar)` inputs with custom chevron steppers
  if (typeof panelProto.pointsFold === 'function') {
    const origPointsFold = panelProto.pointsFold;
    const formatTsTitle = (ms: number, timeZone: string, barMs: number): string => {
      try {
        const opts: Intl.DateTimeFormatOptions = {
          timeZone: timeZone || 'UTC',
          year: 'numeric',
          month: 'short',
          day: '2-digit',
          ...(barMs < 86_400_000 ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
        };
        return new Intl.DateTimeFormat(undefined, opts).format(new Date(ms));
      } catch {
        return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
      }
    };

    const makeCoordInput = (params: {
      ariaLabel: string;
      initial: string;
      onStep: (deltaDir: 1 | -1, multiplier: number) => void;
      onCommit: (raw: string) => void;
      getResetValue: () => string;
    }) => {
      const wrap = document.createElement('div');
      wrap.className = 'fx-dsp-coords-field';

      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'fx-dsp-coords-input';
      input.value = params.initial;
      input.setAttribute('aria-label', params.ariaLabel);
      input.step = 'any';

      const spin = document.createElement('div');
      spin.className = 'fx-dsp-coords-spin';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'fx-dsp-coords-step';
      upBtn.tabIndex = -1;
      upBtn.setAttribute('aria-label', `Increase ${params.ariaLabel}`);
      upBtn.innerHTML = CHEV_UP_SM_ICON;

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'fx-dsp-coords-step';
      downBtn.tabIndex = -1;
      downBtn.setAttribute('aria-label', `Decrease ${params.ariaLabel}`);
      downBtn.innerHTML = CHEV_DOWN_SM_ICON;

      const preventBlur = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
      };
      upBtn.addEventListener('pointerdown', preventBlur);
      downBtn.addEventListener('pointerdown', preventBlur);
      upBtn.addEventListener('mousedown', preventBlur);
      downBtn.addEventListener('mousedown', preventBlur);
      upBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        params.onStep(1, e.shiftKey ? 10 : 1);
      });
      downBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        params.onStep(-1, e.shiftKey ? 10 : 1);
      });

      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          params.onStep(1, e.shiftKey ? 10 : 1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          params.onStep(-1, e.shiftKey ? 10 : 1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          params.onCommit(input.value);
          input.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          input.value = params.getResetValue();
          input.blur();
        }
      });
      input.addEventListener('focus', () => {
        requestAnimationFrame(() => input.select());
      });
      input.addEventListener('change', () => params.onCommit(input.value));
      input.addEventListener('blur', () => params.onCommit(input.value));

      spin.append(upBtn, downBtn);
      wrap.append(input, spin);
      return { wrap, input };
    };

    panelProto.pointsFold = function (this: PanelProtoLike, b) {
      const d = b.live();
      const anchors = d?.anchors;
      if (
        !d?.type ||
        NO_POINT_TOOL_TYPES.has(d.type) ||
        !Array.isArray(anchors) ||
        anchors.length === 0 ||
        anchors.length > MAX_COORDINATE_POINTS
      ) {
        return null;
      }
      const slots = d.anchorSchema?.().slots;
      if (!Array.isArray(slots)) {
        return tagSection(origPointsFold.call(this, b), 'coordinates');
      }
      const free = (i: number) => slots[i]?.free ?? slots[slots.length - 1]?.free ?? 'both';
      const shown = anchors.map((_, i) => i).filter((i) => free(i) !== 'none');
      if (shown.length === 0) return null;

      const list = document.createElement('div');
      list.className = 'fx-dsp-coords-list';

      const getDecimals = () => {
        const raw = this.env?.priceDecimals?.();
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          return Math.max(0, Math.min(10, Math.trunc(raw)));
        }
        return 2;
      };
      const getCoords = () => rendererByPanel.get(this)?.coords ?? null;
      const getTz = () => this.env?.timeZone?.() ?? 'UTC';
      const getBarMs = () => this.env?.chartBarMs?.() ?? 0;

      shown.forEach((anchorIdx, displayIdx) => {
        const slotFree = free(anchorIdx);
        const hasPrice = slotFree !== 'x';
        const hasBarSlot = slotFree !== 'y';
        const coords = getCoords();
        const hasEditableBar =
          hasBarSlot &&
          typeof coords?.timeToLogical === 'function' &&
          typeof coords?.logicalToTime === 'function';

        const row = document.createElement('div');
        row.className = 'fx-dsp-coords-row';

        const label = document.createElement('span');
        label.className = 'fx-dsp-coords-label';
        label.textContent = formatCoordinateLabel(displayIdx, hasPrice, hasBarSlot && hasEditableBar);
        row.appendChild(label);

        if (hasPrice) {
          const fmtPrice = (val: number) => {
            const dec = getDecimals();
            return roundPriceToDecimals(val, dec).toFixed(dec);
          };
          const commitPrice = (val: number) => {
            if (!Number.isFinite(val)) return;
            const dec = getDecimals();
            const rounded = roundPriceToDecimals(val, dec);
            const cur = b.live().anchors?.[anchorIdx]?.price;
            if (cur === rounded) return;
            b.edit({ [`anchors.${anchorIdx}.price`]: rounded });
          };
          const priceCtl = makeCoordInput({
            ariaLabel: `Point ${displayIdx + 1} price`,
            initial: fmtPrice(anchors[anchorIdx]?.price ?? 0),
            onStep: (dir, mult) => {
              const dec = getDecimals();
              const step = computePriceStep(dec) * mult;
              const base = Number(priceCtl.input.value);
              const current = Number.isFinite(base) ? base : (b.live().anchors?.[anchorIdx]?.price ?? 0);
              const next = roundPriceToDecimals(current + dir * step, dec);
              priceCtl.input.value = next.toFixed(dec);
              b.edit({ [`anchors.${anchorIdx}.price`]: next });
            },
            onCommit: (raw) => {
              const parsed = Number(raw);
              if (Number.isFinite(parsed)) {
                commitPrice(parsed);
                priceCtl.input.value = fmtPrice(parsed);
              } else {
                priceCtl.input.value = fmtPrice(b.live().anchors?.[anchorIdx]?.price ?? 0);
              }
            },
            getResetValue: () => fmtPrice(b.live().anchors?.[anchorIdx]?.price ?? 0),
          });
          b.watch(() => {
            if (document.activeElement !== priceCtl.input) {
              priceCtl.input.value = fmtPrice(b.live().anchors?.[anchorIdx]?.price ?? 0);
            }
          });
          row.appendChild(priceCtl.wrap);
        } else {
          row.appendChild(document.createElement('span'));
        }

        if (hasEditableBar) {
          const readBarIndex = () => {
            const liveCoords = getCoords();
            const t = b.live().anchors?.[anchorIdx]?.time;
            if (t == null || typeof liveCoords?.timeToLogical !== 'function') return 0;
            const idx = liveCoords.timeToLogical(t);
            return Number.isFinite(idx) ? Math.round(idx) : 0;
          };
          const commitBarIndex = (barIdx: number) => {
            const liveCoords = getCoords();
            if (!Number.isFinite(barIdx) || typeof liveCoords?.logicalToTime !== 'function') return;
            const nextBar = Math.round(barIdx);
            const nextTime = liveCoords.logicalToTime(nextBar);
            if (!Number.isFinite(nextTime)) return;
            const curTime = b.live().anchors?.[anchorIdx]?.time;
            if (curTime === nextTime) return;
            b.edit({ [`anchors.${anchorIdx}.time`]: nextTime });
          };
          const barCtl = makeCoordInput({
            ariaLabel: `Point ${displayIdx + 1} bar`,
            initial: String(readBarIndex()),
            onStep: (dir, mult) => {
              const base = Number(barCtl.input.value);
              const current = Number.isFinite(base) ? Math.round(base) : readBarIndex();
              const next = current + dir * mult;
              barCtl.input.value = String(next);
              commitBarIndex(next);
            },
            onCommit: (raw) => {
              const parsed = Number(raw);
              if (Number.isFinite(parsed)) {
                const rounded = Math.round(parsed);
                commitBarIndex(rounded);
                barCtl.input.value = String(rounded);
              } else {
                barCtl.input.value = String(readBarIndex());
              }
            },
            getResetValue: () => String(readBarIndex()),
          });
          const syncBar = () => {
            const t = b.live().anchors?.[anchorIdx]?.time;
            if (document.activeElement !== barCtl.input) {
              barCtl.input.value = String(readBarIndex());
            }
            barCtl.wrap.title = t != null ? formatTsTitle(t, getTz(), getBarMs()) : '';
          };
          syncBar();
          b.watch(syncBar);
          row.appendChild(barCtl.wrap);
        } else if (hasBarSlot) {
          const ts = document.createElement('span');
          ts.className = 'fx-dsp-coords-ts';
          const syncTs = () => {
            const t = b.live().anchors?.[anchorIdx]?.time;
            ts.textContent = t != null ? formatTsTitle(t, getTz(), getBarMs()) : '';
          };
          syncTs();
          b.watch(syncTs);
          row.appendChild(ts);
        } else {
          row.appendChild(document.createElement('span'));
        }

        list.appendChild(row);
      });

      return makeBlock('coordinates', list);
    };
  }

  // 5. Visibility tab: clean dual-range sliders + quick presets (no Ranges, no Timeframe Bands)
  if (typeof panelProto.showOnFold === 'function') {
    panelProto.showOnFold = function (this: PanelProtoLike, b) {
      const list = document.createElement('div');
      list.className = 'fx-dsp-vis-list';

      let pickedCustom = false;

      const getState = (): VisibilityDialogState => {
        const d = b.live();
        if (d && typeof d === 'object') {
          const cached = visibilityStateByDrawing.get(d);
          if (cached) return cached;
          const initial = velaBandsToVisibilityState(d.showOn);
          visibilityStateByDrawing.set(d, initial);
          return initial;
        }
        return defaultVisibilityState();
      };

      const commitState = (next: VisibilityDialogState) => {
        const d = b.live();
        if (d && typeof d === 'object') {
          visibilityStateByDrawing.set(d, next);
        }
        b.edit({ showOn: visibilityStateToVelaBands(next) });
      };

      const applyRawBands = (bands: string[] | undefined) => {
        pickedCustom = false;
        const d = b.live();
        if (d && typeof d === 'object') {
          visibilityStateByDrawing.set(d, velaBandsToVisibilityState(bands));
        }
        b.edit({ showOn: bands });
      };

      // Quick preset bar (All / Intraday / 1H+ / Custom) restored from Vela's default dialog
      const presetBar = document.createElement('div');
      presetBar.className = 'fx-dsp-vis-presets';
      const presets: ReadonlyArray<{ id: 'all' | 'intraday' | 'higher' | 'custom'; label: string }> = [
        { id: 'all', label: 'All' },
        { id: 'intraday', label: 'Intraday' },
        { id: 'higher', label: '1H+' },
        { id: 'custom', label: 'Custom' },
      ];
      const presetButtons = new Map<string, HTMLButtonElement>();
      for (const p of presets) {
        const pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = 'fx-dsp-vis-preset';
        pBtn.textContent = p.label;
        pBtn.addEventListener('click', () => {
          if (p.id === 'all') applyRawBands(undefined);
          else if (p.id === 'intraday') applyRawBands([...INTRADAY_BANDS]);
          else if (p.id === 'higher') applyRawBands([...HIGHER_BANDS]);
          else {
            pickedCustom = true;
            const cur = b.live().showOn ?? VELA_TIMEFRAME_BANDS.map((t) => t.key);
            b.edit({ showOn: [...cur] });
          }
          syncAll();
        });
        presetBar.appendChild(pBtn);
        presetButtons.set(p.id, pBtn);
      }
      list.appendChild(presetBar);

      const makeCheckButton = (label: string, onToggle: () => void) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fx-dsp-chk-row';
        btn.setAttribute('role', 'checkbox');
        const box = document.createElement('span');
        box.className = 'fx-dsp-chk-box';
        box.innerHTML = CHECK_ICON;
        const lab = document.createElement('span');
        lab.className = 'fx-dsp-chk-label';
        lab.textContent = label;
        btn.append(box, lab);
        btn.addEventListener('click', onToggle);
        const setChecked = (checked: boolean) => {
          btn.setAttribute('aria-checked', String(checked));
          box.style.color = checked ? 'var(--vela-bg)' : 'transparent';
        };
        return { btn, setChecked };
      };

      // Ticks row
      const ticksCtl = makeCheckButton('Ticks', () => {
        const cur = getState();
        commitState({ ...cur, ticks: !cur.ticks });
        syncAll();
      });
      list.appendChild(ticksCtl.btn);

      const unitSyncers: Array<(s: VisibilityDialogState) => void> = [];

      for (const def of VISIBILITY_UNIT_DEFS) {
        const row = document.createElement('div');
        row.className = 'fx-dsp-vis-row';

        const checkWrap = document.createElement('div');
        checkWrap.className = 'fx-dsp-vis-check';
        const chk = makeCheckButton(def.label, () => {
          const cur = getState();
          const unit = cur[def.key];
          commitState({
            ...cur,
            [def.key]: { ...unit, show: !unit.show },
          });
          syncAll();
        });
        checkWrap.appendChild(chk.btn);

        const minInput = document.createElement('input');
        minInput.type = 'number';
        minInput.className = 'fx-dsp-vis-num';
        minInput.min = '1';
        minInput.max = String(def.maxLimit);

        const maxInput = document.createElement('input');
        maxInput.type = 'number';
        maxInput.className = 'fx-dsp-vis-num';
        maxInput.min = '1';
        maxInput.max = String(def.maxLimit);

        const rangeWrap = document.createElement('div');
        rangeWrap.className = 'fx-dsp-dual-range';
        const track = document.createElement('div');
        track.className = 'fx-dsp-dual-track';
        const fill = document.createElement('div');
        fill.className = 'fx-dsp-dual-fill';
        const minSlider = document.createElement('input');
        minSlider.type = 'range';
        minSlider.min = '1';
        minSlider.max = String(def.maxLimit);
        minSlider.step = '1';
        const maxSlider = document.createElement('input');
        maxSlider.type = 'range';
        maxSlider.min = '1';
        maxSlider.max = String(def.maxLimit);
        maxSlider.step = '1';
        rangeWrap.append(track, fill, minSlider, maxSlider);

        const updateRange = (rawMin: number, rawMax: number) => {
          const clampedMin = Math.max(1, Math.min(def.maxLimit, Math.round(rawMin || 1)));
          const clampedMax = Math.max(clampedMin, Math.min(def.maxLimit, Math.round(rawMax || def.maxLimit)));
          pickedCustom = true;
          const cur = getState();
          commitState({
            ...cur,
            [def.key]: { ...cur[def.key], min: clampedMin, max: clampedMax },
          });
          syncAll();
        };

        minInput.addEventListener('keydown', (e) => e.stopPropagation());
        maxInput.addEventListener('keydown', (e) => e.stopPropagation());
        minInput.addEventListener('change', () => updateRange(Number(minInput.value), getState()[def.key].max));
        maxInput.addEventListener('change', () => updateRange(getState()[def.key].min, Number(maxInput.value)));
        minSlider.addEventListener('input', () => {
          const nextMin = Math.min(Number(minSlider.value), getState()[def.key].max);
          updateRange(nextMin, getState()[def.key].max);
        });
        maxSlider.addEventListener('input', () => {
          const nextMax = Math.max(Number(maxSlider.value), getState()[def.key].min);
          updateRange(getState()[def.key].min, nextMax);
        });

        row.append(checkWrap, minInput, rangeWrap, maxInput);
        list.appendChild(row);

        unitSyncers.push((state) => {
          const u = state[def.key];
          chk.setChecked(u.show);
          minInput.disabled = !u.show;
          maxInput.disabled = !u.show;
          minSlider.disabled = !u.show;
          maxSlider.disabled = !u.show;
          rangeWrap.dataset.disabled = String(!u.show);
          if (document.activeElement !== minInput) minInput.value = String(u.min);
          if (document.activeElement !== maxInput) maxInput.value = String(u.max);
          minSlider.value = String(u.min);
          maxSlider.value = String(u.max);
          const span = Math.max(1, def.maxLimit - 1);
          const leftPct = ((u.min - 1) / span) * 100;
          const rightPct = ((u.max - 1) / span) * 100;
          fill.style.left = `${leftPct}%`;
          fill.style.width = `${Math.max(0, rightPct - leftPct)}%`;
        });
      }

      const syncAll = () => {
        const showOn = b.live().showOn;
        const mode = resolveVisibilityPresetMode(showOn, pickedCustom);
        for (const [id, pBtn] of presetButtons.entries()) {
          pBtn.setAttribute('aria-pressed', String(id === mode));
        }
        const state = getState();
        ticksCtl.setChecked(state.ticks);
        for (const fn of unitSyncers) fn(state);
      };
      syncAll();
      b.watch(syncAll);

      return makeBlock('visibility', list);
    };
  }

  const origOpen = panelProto.open;
  const origClose = panelProto.close;
  const origContains = panelProto.contains;

  // Treat our portaled Line popover, custom dropdown menus, and Vela's color picker popover
  // as part of the open settings panel so Vela's outside-click listener doesn't call `panel.close()`
  // before the clicked option applies.
  if (typeof origContains === 'function') {
    panelProto.contains = function (this: PanelProtoLike, node: Node | null) {
      const el =
        typeof Element !== 'undefined' && node instanceof Element
          ? node
          : node?.parentElement ?? null;
      if (el?.closest?.(SETTINGS_PORTAL_SELECTOR)) {
        return true;
      }
      return origContains.call(this, node);
    };
  }

  panelProto.open = function (this: PanelProtoLike, drawing, actions, anchor) {
    ensureDialogStyles();
    closeActiveLinePopover();
    activeObservers.get(this)?.disconnect();
    activeObservers.delete(this);

    origOpen.call(this, drawing, actions, anchor);

    const panelEl = this.ui?.panel ?? this.el;
    if (!panelEl) return;

    const dObj = drawing as SettingsDrawingLike | null;
    const toolType = dObj?.type ?? 'default';
    const textIsContent = Boolean(dObj?.schema?.()?.textIsContent);

    let organizing = false;
    const organize = () => {
      if (organizing) return;
      organizing = true;
      try {
        applyTabsToPanel(panelEl, toolType, textIsContent);
      } finally {
        organizing = false;
      }
    };

    organize();

    const scroll = panelEl.querySelector('.vela-dsp-scroll');
    if (scroll && typeof MutationObserver === 'function') {
      const obs = new MutationObserver(() => organize());
      obs.observe(scroll, { childList: true });
      activeObservers.set(this, obs);
    }
  };

  if (typeof origClose === 'function') {
    panelProto.close = function (this: PanelProtoLike) {
      closeActiveLinePopover();
      activeObservers.get(this)?.disconnect();
      activeObservers.delete(this);
      return origClose.call(this);
    };
  }

  // Intercept Vela's template menu (used by BOTH the Settings Dialog Template button and the
  // floating toolbar Templates button) so presets capture and apply ALL properties — line styles,
  // text content (`text.value`), text styles, and timeframe visibility (`showOn`).
  if (typeof panelProto.openStyleMenu === 'function') {
    const origOpenStyleMenu = panelProto.openStyleMenu;
    panelProto.openStyleMenu = function (
      this: PanelProtoLike,
      anchor,
      b,
      all,
      refresh
    ) {
      const origActions = b.actions ?? {};
      const snapshotBySettings = new WeakMap<object, DrawingTemplateSnapshot>();

      const wrappedActions: StyleMenuActionsLike = {
        ...origActions,
        templates: () => {
          const list = origActions.templates?.() ?? [];
          const toolType = b.live()?.type;
          return list.map((tpl) => {
            const snap = getDrawingTemplateSnapshot(toolType, tpl.name);
            if (!snap) return tpl;
            const settingsRef = { ...tpl.settings };
            snapshotBySettings.set(settingsRef, snap);
            return { ...tpl, settings: settingsRef };
          });
        },
        saveTemplate: (name: string) => {
          const d = b.live();
          if (d?.type && name.trim()) {
            const fullSnap = captureFullTemplateSnapshot(d);
            saveDrawingTemplateSnapshot(d.type, name, fullSnap);
          }
          origActions.saveTemplate?.(name);
        },
        removeTemplate: (name: string) => {
          const d = b.live();
          if (d?.type) {
            removeDrawingTemplateSnapshot(d.type, name);
          }
          origActions.removeTemplate?.(name);
        },
        applyToolSettings: (settings: Record<string, unknown>) => {
          const snap = settings ? snapshotBySettings.get(settings) : undefined;
          if (snap) {
            if (snap.props) {
              origActions.applyToolSettings?.({ props: snap.props });
            }
            const patch = templateSnapshotToSettingsPatch(snap);
            if (Object.keys(patch).length > 0 && typeof origActions.patch === 'function') {
              origActions.patch(patch);
              const liveDrawing = b.live();
              if (liveDrawing && typeof liveDrawing === 'object') {
                visibilityStateByDrawing.set(
                  liveDrawing,
                  velaBandsToVisibilityState(
                    snap.showOn === undefined ? liveDrawing.showOn : (snap.showOn ?? undefined)
                  )
                );
              }
              return;
            }
          }
          origActions.applyToolSettings?.(settings);
        },
      };

      const wrappedBuilder: StyleMenuBuilderLike = {
        ...b,
        actions: wrappedActions,
      };
      const result = origOpenStyleMenu.call(this, anchor, wrappedBuilder, all, refresh);

      // Strip Vela's built-in default presets (Support, Resistance, Projection, etc.) from the menu,
      // keeping only user-saved templates, "Save as style…", and "Reset to default".
      const menuEl = this.menu?.el;
      if (menuEl) {
        let stripping = false;
        const stripBuiltins = () => {
          if (stripping) return;
          stripping = true;
          try {
            const headings = Array.from(menuEl.querySelectorAll(':scope > .vela-dsp-mh'));
            for (const h of headings) {
              if (h.textContent?.trim().toLowerCase() !== 'presets') continue;
              let cursor: Element | null = h.nextElementSibling;
              h.remove();
              while (cursor && cursor.classList.contains('vela-dsp-mi') && !cursor.querySelector('.vela-dsp-mi-x')) {
                const next = cursor.nextElementSibling;
                cursor.remove();
                cursor = next;
              }
            }
            const first = menuEl.firstElementChild;
            if (first && first.classList.contains('vela-dsp-msep')) {
              first.remove();
            }
          } finally {
            stripping = false;
          }
        };
        stripBuiltins();
        if (typeof MutationObserver === 'function') {
          const obs = new MutationObserver(stripBuiltins);
          obs.observe(menuEl, { childList: true });
        }
      }
      return result;
    };
  }

  if (typeof panelProto.styleMenuButton === 'function') {
    const origStyleMenuButton = panelProto.styleMenuButton;
    panelProto.styleMenuButton = function (this: PanelProtoLike, b) {
      const created = origStyleMenuButton.call(this, b);
      const origRefresh = created.refresh;
      const syncLabel = () => {
        const labelSpan = created.el.querySelector('span');
        if (!labelSpan) return;
        const saved = b.actions?.templates?.() ?? [];
        const savedNames = new Set(saved.map((t) => t.name.trim().toLowerCase()));
        const cur = labelSpan.textContent?.trim() ?? '';
        if (!cur || !savedNames.has(cur.toLowerCase())) {
          labelSpan.textContent = 'Template';
        }
      };
      created.refresh = () => {
        origRefresh();
        syncLabel();
      };
      syncLabel();
      return created;
    };
  }

  panelStylerPatched = true;
}
