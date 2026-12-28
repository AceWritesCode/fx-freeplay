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

const STYLE_ELEMENT_ID = 'fx-vela-dsp-theme';
const STYLE_REV = '1';

const lastTabByToolType = new Map<string, SettingsTabId>();
let panelStylerPatched = false;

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
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.22) !important;
  font-size: 13px !important;
  overflow: hidden !important;
}

.vela-dsp .vela-dialog-header {
  padding: 16px 16px 10px 20px !important;
  gap: 8px !important;
  border-bottom: none !important;
  align-items: center !important;
}

.vela-dsp .vela-dialog-title {
  font-size: 18px !important;
  font-weight: 700 !important;
  line-height: 24px !important;
  letter-spacing: -0.01em !important;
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

/* Clean underline tabs bar */
.fx-dsp-tabs {
  display: flex;
  align-items: stretch;
  gap: 20px;
  padding: 0 20px;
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
.fx-dsp-tab:hover {
  color: var(--vela-fg-bright);
}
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
.fx-dsp-tab:focus-visible {
  outline: 2px solid var(--vela-selected-bg);
  outline-offset: 2px;
  border-radius: 4px;
}

/* Tab content scroll area */
.vela-dsp .vela-dsp-scroll {
  padding: 16px 20px !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 14px !important;
}

.vela-dsp .vela-dsp-scroll > [data-fx-tab-hidden='true'] {
  display: none !important;
}

.vela-dsp .vela-dsp-block {
  padding: 0 !important;
  gap: 12px !important;
  border-top: none !important;
}

.vela-dsp .vela-dsp-block[data-fx-divider='true'] {
  padding-top: 14px !important;
  border-top: 1px solid var(--vela-border) !important;
}

/* Hide accordion chrome on tabbed folds; keep subtle uppercase heading for secondary folds in Style */
.vela-dsp .vela-dsp-fold {
  border-top: none !important;
}
.vela-dsp .vela-dsp-fold[data-fx-divider='true'] {
  padding-top: 14px !important;
  border-top: 1px solid var(--vela-border) !important;
}
.vela-dsp .vela-dsp-fold-h {
  display: none !important;
}
.vela-dsp .vela-dsp-fold-b {
  display: flex !important;
  flex-direction: column !important;
  gap: 12px !important;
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

/* Clean row & control alignment */
.vela-dsp .vela-dsp-row {
  min-height: 34px !important;
  gap: 12px !important;
}
.vela-dsp .vela-dsp-lab {
  flex: 0 0 108px !important;
  font-size: 13px !important;
  color: var(--vela-fg) !important;
}

.vela-dsp .vela-dsp-seg {
  border-radius: 8px !important;
  border-color: var(--vela-border-strong, var(--vela-border)) !important;
}
.vela-dsp .vela-dsp-seg > button {
  height: 32px !important;
  font-size: 12.5px !important;
}
.vela-dsp .vela-dsp-seg > button[aria-pressed='true'] {
  background: var(--vela-hover-strong, var(--vela-active)) !important;
  color: var(--vela-fg-bright) !important;
  font-weight: 600 !important;
}

.vela-dsp .vela-swatch {
  width: 32px !important;
  height: 32px !important;
  border-radius: 8px !important;
  border-color: var(--vela-border-strong, var(--vela-border)) !important;
}

.vela-dsp .vela-sel,
.vela-dsp .vela-num,
.vela-dsp input[type='text'],
.vela-dsp input[type='number'],
.vela-dsp textarea {
  border-radius: 8px !important;
  border-color: var(--vela-border-strong, var(--vela-border)) !important;
}

.vela-dsp textarea {
  min-height: 92px !important;
  padding: 10px 12px !important;
  font-size: 13px !important;
  line-height: 1.45 !important;
}

.vela-dsp .vela-dsp-pt {
  grid-template-columns: 44px minmax(0, 128px) minmax(0, 1fr) !important;
  min-height: 36px !important;
  gap: 10px !important;
}

.vela-dsp .vela-dsp-tf {
  gap: 6px !important;
}
.vela-dsp .vela-dsp-tf > button {
  height: 32px !important;
  border-radius: 8px !important;
  font-size: 12px !important;
}

/* Footer: Template menu left, Cancel + solid Ok right */
.vela-dsp .vela-dialog-footer {
  padding: 12px 20px 16px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: flex-end !important;
  gap: 10px !important;
  border-top: 1px solid var(--vela-border) !important;
}

.vela-dsp .vela-dialog-footer .vela-dsp-style {
  margin-right: auto !important;
  height: 34px !important;
  padding: 0 10px 0 12px !important;
  border-radius: 8px !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  border-color: var(--vela-border-strong, var(--vela-border)) !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dsp .vela-dialog-btn {
  height: 34px !important;
  padding: 0 16px !important;
  border-radius: 8px !important;
  font-size: 13px !important;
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

  // Move Vela's Template/Styles button from header to footer left side
  const styleBtn = panelEl.querySelector('.vela-dsp-style') as HTMLElement | null;
  if (styleBtn && footer && styleBtn.parentElement !== footer) {
    const labelSpan = styleBtn.querySelector('span');
    if (labelSpan && (!labelSpan.textContent?.trim() || labelSpan.textContent.trim().toLowerCase() === 'style')) {
      labelSpan.textContent = 'Template';
    }
    footer.insertBefore(styleBtn, footer.firstChild);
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

  // Ensure folds are expanded so lazy Vela controls (and line-tool Place/Side rows) populate immediately.
  for (const sec of sections) {
    expandFoldIfNeeded(sec);
  }

  // Add subtle uppercase sub-headings for secondary folds stacked inside the Style tab (e.g., Position/RR).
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

  // Remove any stale tab bar and mount a fresh one right below the header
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
    activeTabRef.current = nextTab;
    lastTabByToolType.set(toolType, nextTab);
    for (const [id, btn] of tabButtons.entries()) {
      btn.setAttribute('aria-selected', id === nextTab ? 'true' : 'false');
    }
    for (const sec of sections) {
      const matches = sec.dataset.fxDspTab === nextTab;
      sec.dataset.fxTabHidden = matches ? 'false' : 'true';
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

interface PanelProtoLike {
  el?: HTMLElement | null;
  ui?: { panel?: HTMLElement | null };
  open?: (drawing: unknown, actions: unknown, anchor: unknown) => void;
  close?: () => void;
  textContentBlock?: (b: unknown, has: unknown) => unknown;
  textFold?: (b: unknown, has: unknown) => unknown;
  pointsFold?: (b: unknown) => unknown;
  showOnFold?: (b: unknown) => unknown;
}

const activeObservers = new WeakMap<object, MutationObserver>();

function tagSection(result: unknown, tab: SettingsTabId): unknown {
  if (result && typeof HTMLElement !== 'undefined' && result instanceof HTMLElement) {
    result.dataset.fxDspTab = tab;
  }
  return result;
}

/**
 * Installs the unified tabbed settings dialog skin across all Vela drawing tools.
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

  // Tag native sections deterministically so tab assignment never depends on i18n text.
  if (typeof panelProto.textContentBlock === 'function') {
    const orig = panelProto.textContentBlock;
    panelProto.textContentBlock = function (this: PanelProtoLike, b, has) {
      return tagSection(orig.call(this, b, has), 'text');
    };
  }
  if (typeof panelProto.textFold === 'function') {
    const orig = panelProto.textFold;
    panelProto.textFold = function (this: PanelProtoLike, b, has) {
      return tagSection(orig.call(this, b, has), 'text');
    };
  }
  if (typeof panelProto.pointsFold === 'function') {
    const orig = panelProto.pointsFold;
    panelProto.pointsFold = function (this: PanelProtoLike, b) {
      return tagSection(orig.call(this, b), 'coordinates');
    };
  }
  if (typeof panelProto.showOnFold === 'function') {
    const orig = panelProto.showOnFold;
    panelProto.showOnFold = function (this: PanelProtoLike, b) {
      return tagSection(orig.call(this, b), 'visibility');
    };
  }

  const origOpen = panelProto.open;
  const origClose = panelProto.close;

  panelProto.open = function (this: PanelProtoLike, drawing, actions, anchor) {
    ensureDialogStyles();
    activeObservers.get(this)?.disconnect();
    activeObservers.delete(this);

    origOpen.call(this, drawing, actions, anchor);

    const panelEl = this.ui?.panel ?? this.el;
    if (!panelEl) return;

    const dObj = drawing as { type?: string; schema?: () => { textIsContent?: boolean } } | null;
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

    // Re-apply tabs if Vela rebuilds `.vela-dsp-scroll` (e.g., applying a template or resetting style).
    const scroll = panelEl.querySelector('.vela-dsp-scroll');
    if (scroll && typeof MutationObserver === 'function') {
      const obs = new MutationObserver(() => organize());
      obs.observe(scroll, { childList: true });
      activeObservers.set(this, obs);
    }
  };

  if (typeof origClose === 'function') {
    panelProto.close = function (this: PanelProtoLike) {
      activeObservers.get(this)?.disconnect();
      activeObservers.delete(this);
      return origClose.call(this);
    };
  }

  panelStylerPatched = true;
}
