import {
  ENHANCED_LINE_TYPES,
  resolveLineTextPlace,
  resolveLineTextSide,
} from './line/velaLineEnhancer.ts';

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
const STYLE_REV = '2';

const lastTabByToolType = new Map<string, SettingsTabId>();
let panelStylerPatched = false;
let activeLinePopoverCleanup: (() => void) | null = null;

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
  color: var(--vela-fg-muted);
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
  color: var(--vela-fg) !important;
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

/* Line popover */
.fx-dsp-line-pop {
  position: fixed;
  z-index: 99999;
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
  color: var(--vela-fg-muted);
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

/* Clean rounded dropdown selects */
.fx-dsp-select {
  box-sizing: border-box;
  height: 36px;
  padding: 0 28px 0 12px;
  border-radius: 8px;
  border: 1px solid var(--vela-border-strong, var(--vela-border));
  background-color: var(--vela-bg);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%23848e9c' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.5 4.5 3.5 3.5 3.5-3.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  color: var(--vela-fg-bright);
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.fx-dsp-select:hover {
  background-color: var(--vela-hover);
}
.fx-dsp-select:focus {
  border-color: #2962ff;
  box-shadow: 0 0 0 1px #2962ff;
}
.fx-dsp-select[data-grow='true'] {
  flex: 1 1 auto;
  min-width: 140px;
}
.fx-dsp-select[data-size='sm'] {
  width: 72px;
}
.fx-dsp-select option {
  background: var(--vela-bg);
  color: var(--vela-fg-bright);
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
.fx-dsp-text-align-group .fx-dsp-select {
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
  color: var(--vela-fg-muted);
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

function makeSelect(
  options: ReadonlyArray<{ value: string; label: string }>,
  read: () => string,
  onChange: (value: string) => void,
  opts?: { grow?: boolean; size?: 'sm'; ariaLabel?: string }
): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.className = 'fx-dsp-select';
  if (opts?.grow) sel.dataset.grow = 'true';
  if (opts?.size) sel.dataset.size = opts.size;
  if (opts?.ariaLabel) sel.setAttribute('aria-label', opts.ariaLabel);
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    sel.appendChild(opt);
  }
  sel.value = read();
  sel.addEventListener('change', () => onChange(sel.value));
  sel.addEventListener('keydown', (e) => e.stopPropagation());
  return sel;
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
    const labelSpan = styleBtn.querySelector('span');
    if (
      labelSpan &&
      (!labelSpan.textContent?.trim() || labelSpan.textContent.trim().toLowerCase() === 'style')
    ) {
      labelSpan.textContent = 'Template';
    }
    footer.insertBefore(styleBtn, footer.firstChild);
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
}

interface SettingsFieldLike {
  path: string;
  kind?: string;
  min?: number;
}

interface SettingsBuilderLike {
  live: () => SettingsDrawingLike;
  edit: (patch: Record<string, unknown>) => void;
  watch: (fn: () => void) => void;
}

interface PanelProtoLike {
  el?: HTMLElement | null;
  ui?: { panel?: HTMLElement | null };
  env?: { chartBarMs?: () => number };
  open?: (drawing: unknown, actions: unknown, anchor: unknown) => void;
  close?: () => void;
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

function getCurrentTimeframeBandKey(barMs: number): string | null {
  if (!(barMs > 0)) return null;
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const thresholds: Array<[string, number]> = [
    ['s', 0],
    ['1', MIN],
    ['5', 5 * MIN],
    ['15', 15 * MIN],
    ['60', HOUR],
    ['240', 4 * HOUR],
    ['D', DAY],
    ['W', 7 * DAY],
    ['M', 28 * DAY],
  ];
  let key: string | null = null;
  for (const [k, from] of thresholds) {
    if (barMs >= from) key = k;
  }
  return key;
}

function buildCombinedLineControl(
  panel: PanelProtoLike,
  b: SettingsBuilderLike,
  hasColor: boolean,
  hasWidth: boolean,
  hasStyle: boolean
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
    pop.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 200)}px`;

    // Inherit Vela theme variables from the dialog panel
    const dialogPanel = trigger.closest('.vela-dialog.vela-dsp') as HTMLElement | null;
    if (dialogPanel) {
      const cs = getComputedStyle(dialogPanel);
      for (const v of ['--vela-bg', '--vela-fg', '--vela-fg-bright', '--vela-fg-muted', '--vela-border', '--vela-border-strong', '--vela-hover']) {
        const val = cs.getPropertyValue(v);
        if (val) pop.style.setProperty(v, val);
      }
    }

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
    if (hasWidth) {
      const lab = document.createElement('div');
      lab.className = 'fx-dsp-pop-lab';
      lab.textContent = 'Thickness';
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
      pop.append(lab, group);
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
      for (const { s, btn } of styleButtons) {
        btn.setAttribute('aria-pressed', String(curS === s));
      }
      syncTrigger();
    };
    syncPopState();

    document.body.appendChild(pop);

    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (pop.contains(target) || trigger.contains(target))) return;
      // Ignore clicks inside Vela's color picker popover spawned from the swatch inside our popover.
      if (target instanceof Element && target.closest('.vela-popover, .vela-color-picker')) return;
      closeActiveLinePopover();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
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
    const sel = makeSelect(
      TEXT_SIZE_CHOICES,
      () => b.live().text?.size ?? 'normal',
      (v) => b.edit({ 'text.size': v }),
      { size: 'sm', ariaLabel: 'Font size' }
    );
    b.watch(() => {
      const next = b.live().text?.size ?? 'normal';
      if (sel.value !== next) sel.value = next;
    });
    bar.appendChild(sel);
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
  if (panelStylerPatched) return;

  const c = chart as {
    rendererPort?: { userDrawings?: { popup?: { panel?: PanelProtoLike } } };
    renderer?: {
      renderer?: { userDrawings?: { popup?: { panel?: PanelProtoLike } } };
      userDrawings?: { popup?: { panel?: PanelProtoLike } };
    };
  } | null | undefined;
  const panel =
    c?.rendererPort?.userDrawings?.popup?.panel ??
    c?.renderer?.renderer?.userDrawings?.popup?.panel ??
    c?.renderer?.userDrawings?.popup?.panel;
  if (!panel) return;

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
          group.appendChild(buildCombinedLineControl(this, b, hasColor, hasWidth, hasStyle));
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
        const sel = makeSelect(
          EXTEND_CHOICES,
          readExtend,
          (v) =>
            b.edit({
              'style.extendLeft': v === 'left' || v === 'both',
              'style.extendRight': v === 'right' || v === 'both',
            }),
          { grow: true, ariaLabel: 'Extend line' }
        );
        b.watch(() => {
          const next = readExtend();
          if (sel.value !== next) sel.value = next;
        });
        rows.push(makeRow('Extend', sel));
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

        const sideSel = makeSelect(
          VERTICAL_ALIGN_CHOICES,
          () => resolveLineTextSide(b.live().text?.side),
          (v) => b.edit({ 'text.side': v }),
          { ariaLabel: 'Vertical alignment' }
        );
        const placeSel = makeSelect(
          HORIZONTAL_ALIGN_CHOICES,
          () => resolveLineTextPlace(b.live().type ?? '', b.live().text?.place),
          (v) => b.edit({ 'text.place': v }),
          { ariaLabel: 'Horizontal alignment' }
        );
        b.watch(() => {
          const nextSide = resolveLineTextSide(b.live().text?.side);
          const nextPlace = resolveLineTextPlace(b.live().type ?? '', b.live().text?.place);
          if (sideSel.value !== nextSide) sideSel.value = nextSide;
          if (placeSel.value !== nextPlace) placeSel.value = nextPlace;
        });
        alignGroup.append(sideSel, placeSel);
        children.push(makeRow('Text alignment', alignGroup));
      }

      return makeBlock('text', ...children);
    };
  }

  // 4. Coordinates tab
  if (typeof panelProto.pointsFold === 'function') {
    const orig = panelProto.pointsFold;
    panelProto.pointsFold = function (this: PanelProtoLike, b) {
      return tagSection(orig.call(this, b), 'coordinates');
    };
  }

  // 5. Visibility tab (exact Image 4 vertical checkbox list backed by Vela's real showOn bands)
  if (typeof panelProto.showOnFold === 'function') {
    panelProto.showOnFold = function (this: PanelProtoLike, b) {
      const list = document.createElement('div');
      list.className = 'fx-dsp-chk-list';

      const currentBand = getCurrentTimeframeBandKey(this.env?.chartBarMs?.() ?? 0);

      const allRow = document.createElement('button');
      allRow.type = 'button';
      allRow.className = 'fx-dsp-chk-row';
      allRow.setAttribute('role', 'checkbox');
      const allBox = document.createElement('span');
      allBox.className = 'fx-dsp-chk-box';
      allBox.innerHTML = CHECK_ICON;
      const allLabel = document.createElement('span');
      allLabel.className = 'fx-dsp-chk-label';
      allLabel.style.fontWeight = '600';
      allLabel.textContent = 'All timeframes';
      allRow.append(allBox, allLabel);

      allRow.addEventListener('click', () => {
        const cur = b.live().showOn;
        const allChecked = !cur || cur.length === VELA_TIMEFRAME_BANDS.length;
        b.edit({ showOn: allChecked ? [] : undefined });
      });

      const bandButtons: Array<{ key: string; btn: HTMLButtonElement }> = [];
      list.appendChild(allRow);
      const sep = document.createElement('div');
      sep.className = 'fx-dsp-chk-sep';
      list.appendChild(sep);

      for (const band of VELA_TIMEFRAME_BANDS) {
        const rowBtn = document.createElement('button');
        rowBtn.type = 'button';
        rowBtn.className = 'fx-dsp-chk-row';
        rowBtn.setAttribute('role', 'checkbox');

        const box = document.createElement('span');
        box.className = 'fx-dsp-chk-box';
        box.innerHTML = CHECK_ICON;

        const lab = document.createElement('span');
        lab.className = 'fx-dsp-chk-label';
        lab.textContent = band.label;

        rowBtn.append(box, lab);
        if (band.key === currentBand) {
          const badge = document.createElement('span');
          badge.className = 'fx-dsp-chk-badge';
          badge.textContent = 'Current';
          rowBtn.appendChild(badge);
        }

        rowBtn.addEventListener('click', () => {
          const cur = b.live().showOn;
          const nextSet = new Set(cur ?? VELA_TIMEFRAME_BANDS.map((t) => t.key));
          if (nextSet.has(band.key)) nextSet.delete(band.key);
          else nextSet.add(band.key);
          if (nextSet.size === VELA_TIMEFRAME_BANDS.length) {
            b.edit({ showOn: undefined });
          } else {
            b.edit({ showOn: VELA_TIMEFRAME_BANDS.map((t) => t.key).filter((k) => nextSet.has(k)) });
          }
        });

        list.appendChild(rowBtn);
        bandButtons.push({ key: band.key, btn: rowBtn });
      }

      const syncChecks = () => {
        const showOn = b.live().showOn;
        const isAll = !showOn || showOn.length === VELA_TIMEFRAME_BANDS.length;
        allRow.setAttribute('aria-checked', String(isAll));
        allBox.style.color = isAll ? 'var(--vela-bg)' : 'transparent';
        for (const { key, btn } of bandButtons) {
          const checked = !showOn || showOn.includes(key);
          btn.setAttribute('aria-checked', String(checked));
          const boxEl = btn.querySelector('.fx-dsp-chk-box') as HTMLElement | null;
          if (boxEl) boxEl.style.color = checked ? 'var(--vela-bg)' : 'transparent';
        }
      };
      syncChecks();
      b.watch(syncChecks);

      return makeBlock('visibility', list);
    };
  }

  const origOpen = panelProto.open;
  const origClose = panelProto.close;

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

  panelStylerPatched = true;
}
