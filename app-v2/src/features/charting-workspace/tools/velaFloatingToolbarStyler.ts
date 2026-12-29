const TOOLBAR_STYLE_ID = 'fx-vela-dpop-theme';
const TOOLBAR_STYLE_REV = '4';

// Exact TradingView floating toolbar SVG icons
const GRIP_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 12" width="8" height="12" fill="currentColor" aria-hidden="true">' +
  '<rect width="2" height="2" rx="1"></rect>' +
  '<rect width="2" height="2" rx="1" y="5"></rect>' +
  '<rect width="2" height="2" rx="1" y="10"></rect>' +
  '<rect width="2" height="2" rx="1" x="6"></rect>' +
  '<rect width="2" height="2" rx="1" x="6" y="5"></rect>' +
  '<rect width="2" height="2" rx="1" x="6" y="10"></rect>' +
  '</svg>';

const TEMPLATE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none" stroke="currentColor" aria-hidden="true">' +
  '<path stroke-linecap="round" d="M15.5 18.5h6m-3 3v-6"></path>' +
  '<rect width="6" height="6" rx="1.5" x="6.5" y="6.5"></rect>' +
  '<rect width="6" height="6" rx="1.5" x="15.5" y="6.5"></rect>' +
  '<rect width="6" height="6" rx="1.5" x="6.5" y="15.5"></rect>' +
  '</svg>';

const LINE_COLOR_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">' +
  '<path fill="currentColor" d="M10.62.72a2.47 2.47 0 0 1 3.5 0l1.16 1.16c.96.97.96 2.54 0 3.5l-.58.58-8.9 8.9-1 1-.14.14H0v-4.65l.14-.15 1-1 8.9-8.9.58-.58Zm2.8.7a1.48 1.48 0 0 0-2.1 0l-.23.23 3.26 3.26.23-.23c.58-.58.58-1.52 0-2.1l-1.16-1.16Zm.23 4.2-3.26-3.27-8.2 8.2 3.25 3.27 8.2-8.2Zm-8.9 8.9-3.27-3.26-.5.5V15h3.27l.5-.5Z"></path>' +
  '</svg>';

const TEXT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 13 15" width="13" height="15" fill="none" aria-hidden="true">' +
  '<path stroke="currentColor" d="M4 14.5h2.5m2.5 0H6.5m0 0V.5m0 0h-5a1 1 0 0 0-1 1V4m6-3.5h5a1 1 0 0 1 1 1V4"></path>' +
  '</svg>';

const SETTINGS_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="currentColor" aria-hidden="true">' +
  '<path fill-rule="evenodd" d="M18 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"></path>' +
  '<path fill-rule="evenodd" d="M8.5 5h11l5 9-5 9h-11l-5-9 5-9Zm-3.86 9L9.1 6h9.82l4.45 8-4.45 8H9.1l-4.45-8Z"></path>' +
  '</svg>';

const UNLOCK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">' +
  '<path fill="currentColor" fill-rule="evenodd" d="M14 6a3 3 0 0 0-3 3v3h8.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 6 21.5v-7A2.5 2.5 0 0 1 8.5 12H10V9a4 4 0 0 1 8 0h-1a3 3 0 0 0-3-3zm-1 11a1 1 0 1 1 2 0v2a1 1 0 1 1-2 0v-2zm-6-2.5c0-.83.67-1.5 1.5-1.5h11c.83 0 1.5.67 1.5 1.5v7c0 .83-.67 1.5-1.5 1.5h-11A1.5 1.5 0 0 1 7 21.5v-7z"></path>' +
  '</svg>';

const LOCK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">' +
  '<path fill="currentColor" fill-rule="evenodd" d="M14 6a3 3 0 0 0-3 3v3h6V9a3 3 0 0 0-3-3zm4 6h1.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 6 21.5v-7A2.5 2.5 0 0 1 8.5 12H10V9a4 4 0 0 1 8 0v3zm-5 5a1 1 0 1 1 2 0v2a1 1 0 1 1-2 0v-2zm-6-2.5c0-.83.67-1.5 1.5-1.5h11c.83 0 1.5.67 1.5 1.5v7c0 .83-.67 1.5-1.5 1.5h-11A1.5 1.5 0 0 1 7 21.5v-7z"></path>' +
  '</svg>';

const REMOVE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">' +
  '<path fill="currentColor" d="M18 7h5v1h-2.01l-1.33 14.64a1.5 1.5 0 0 1-1.5 1.36H9.84a1.5 1.5 0 0 1-1.49-1.36L7.01 8H5V7h5V6c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v1Zm-6-2a1 1 0 0 0-1 1v1h6V6a1 1 0 0 0-1-1h-4ZM8.02 8l1.32 14.54a.5.5 0 0 0 .5.46h8.33a.5.5 0 0 0 .5-.46L19.99 8H8.02Z"></path>' +
  '</svg>';

const MORE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none" aria-hidden="true">' +
  '<path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M7.5 13a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM5 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0zm9.5-1.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0zm9.5-1.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM19 14.5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0z"></path>' +
  '</svg>';

function makeWidthIconSvg(w: number): string {
  const h = Math.max(1, Math.min(8, Number(w) || 1));
  const rx = h / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 ${h}" width="18" height="${h}" aria-hidden="true"><rect width="18" height="${h}" fill="currentColor" rx="${rx}"></rect></svg>`;
}

function makeStyleIconSvg(style: string): string {
  const s = String(style || 'solid').toLowerCase();
  const dash =
    s.includes('dot') ? ' stroke-dasharray="1.2 2.6" stroke-linecap="round"' :
    s.includes('dash') ? ' stroke-dasharray="4 3"' :
    '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true"><path stroke="currentColor" stroke-width="1"${dash} d="M4 13.5h20"></path></svg>`;
}

let popupStylerPatched = false;

function ensureToolbarStyles(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(TOOLBAR_STYLE_ID) as HTMLStyleElement | null;
  if (existing?.dataset.rev === TOOLBAR_STYLE_REV) return;
  const el = existing ?? document.createElement('style');
  el.id = TOOLBAR_STYLE_ID;
  el.dataset.rev = TOOLBAR_STYLE_REV;
  el.textContent = `
.vela-dpop {
  border-radius: 6px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14) !important;
  padding: 0 !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop > div {
  padding: 2px 4px !important;
  gap: 1px !important;
  align-items: center !important;
}

.vela-dpop-grip {
  width: 22px !important;
  height: 34px !important;
  color: var(--vela-fg-muted) !important;
  opacity: 0.72 !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
.vela-dpop-grip:hover {
  opacity: 1 !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop .vela-dpop-btn,
.vela-dpop .vela-dpop-btn span {
  color: var(--vela-fg-bright) !important;
  opacity: 1 !important;
}

.vela-dpop-item,
.vela-dpop-item span {
  color: var(--vela-fg-bright) !important;
  opacity: 1 !important;
}
.vela-dpop-item svg {
  color: var(--vela-fg-bright) !important;
  opacity: 1 !important;
  flex-shrink: 0;
}
.vela-dpop-item[data-active='1'],
.vela-dpop-item:hover {
  background: var(--vela-hover-strong, var(--vela-hover)) !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop .vela-dpop-btn {
  min-width: 34px !important;
  height: 34px !important;
  border-radius: 4px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  vertical-align: middle !important;
  background: transparent !important;
  transition: background 100ms ease, color 100ms ease !important;
}
.vela-dpop .vela-dpop-btn svg {
  color: currentColor;
  opacity: 1 !important;
  flex-shrink: 0;
}
.vela-dpop .vela-dpop-btn:hover {
  background: var(--vela-hover-strong, var(--vela-hover)) !important;
  color: var(--vela-fg-bright) !important;
}
.vela-dpop .vela-dpop-btn[data-active='1'],
.vela-dpop .vela-dpop-btn[aria-expanded='true'] {
  background: var(--vela-hover-strong, var(--vela-active)) !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop .fx-dpop-color-btn {
  width: 34px !important;
  height: 34px !important;
  display: inline-flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 2px !important;
  padding: 0 !important;
}
.vela-dpop .fx-dpop-color-bar {
  display: block !important;
  height: 3px !important;
  width: 20px !important;
  border-radius: 2px !important;
}

.vela-dpop .fx-dpop-width-btn {
  padding: 0 7px !important;
  gap: 6px !important;
}
.vela-dpop .fx-dpop-width-btn svg {
  width: 18px !important;
  height: auto !important;
}
.vela-dpop .fx-dpop-width-btn span:last-child {
  font-size: 13px !important;
  font-weight: 400 !important;
  line-height: 1 !important;
  opacity: 1 !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop .fx-dpop-style-btn {
  width: 34px !important;
  padding: 0 3px !important;
}
.vela-dpop .fx-dpop-style-btn svg {
  width: 28px !important;
  height: 28px !important;
}

.vela-dpop .fx-dpop-lock-btn svg {
  width: 28px !important;
  height: 28px !important;
}

.vela-dpop .fx-dpop-remove-btn:hover {
  color: var(--vela-danger, #ef4444) !important;
}
.vela-dpop .fx-dpop-remove-btn:hover svg {
  color: var(--vela-danger, #ef4444) !important;
}

/* Hide redundant divider inside the floating bar for a tighter TradingView pill */
.vela-dpop > div > div[style*="width:1px"],
.vela-dpop > div > div[style*="width: 1px"],
.vela-dpop > div > span[style*="width:1px"],
.vela-dpop > div > span[style*="width: 1px"],
.vela-dpop-sep {
  display: none !important;
}

.fx-dpop-template-btn {
  color: var(--vela-fg-bright) !important;
}

/* Styles for Vela's native templates menu (needed when opened before the settings dialog) */
.vela-dsp-menu {
  min-width: 210px !important;
  max-height: 320px !important;
  overflow-y: auto !important;
  padding: 5px !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 2px !important;
  border-radius: 10px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  background: var(--vela-bg) !important;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.2) !important;
  color: var(--vela-fg-bright) !important;
}
.vela-dsp-mh {
  padding: 6px 8px 4px !important;
  font-size: 10.5px !important;
  font-weight: 700 !important;
  letter-spacing: 0.05em !important;
  text-transform: uppercase !important;
  color: var(--vela-fg-muted) !important;
}
.vela-dsp-mi {
  all: unset;
  box-sizing: border-box !important;
  cursor: pointer !important;
  display: flex !important;
  align-items: center !important;
  gap: 8px !important;
  width: 100% !important;
  padding: 0 8px !important;
  height: 32px !important;
  border-radius: 7px !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  color: var(--vela-fg-bright) !important;
  text-align: left !important;
}
.vela-dsp-mi:hover,
.vela-dsp-mi:focus-visible {
  background: var(--vela-hover-strong, var(--vela-hover)) !important;
}
.vela-dsp-mi[data-current] {
  background: var(--vela-hover) !important;
  font-weight: 600 !important;
}
.vela-dsp-mi-t {
  flex: 1 1 auto !important;
  min-width: 0 !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}
.vela-dsp-mi-dot {
  flex: none !important;
  width: 14px !important;
  height: 14px !important;
  border-radius: 4px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
}
.vela-dsp-mi-x {
  all: unset;
  cursor: pointer !important;
  flex: none !important;
  width: 24px !important;
  height: 24px !important;
  border-radius: 5px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  color: var(--vela-fg-muted) !important;
}
.vela-dsp-mi-x:hover {
  background: var(--vela-hover) !important;
  color: #ef4444 !important;
}
.vela-dsp-msep {
  height: 1px !important;
  background: var(--vela-border) !important;
  margin: 4px 2px !important;
}
.vela-dsp-mname {
  display: flex !important;
  align-items: center !important;
  gap: 6px !important;
  padding: 4px !important;
}
.vela-dsp-mname > input {
  flex: 1 1 auto !important;
  min-width: 0 !important;
  height: 30px !important;
  box-sizing: border-box !important;
  padding: 0 8px !important;
  border-radius: 7px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  background: var(--vela-bg) !important;
  color: var(--vela-fg-bright) !important;
  font: inherit !important;
  outline: none !important;
}
.vela-dsp-mname > input:focus {
  border-color: #2962ff !important;
  box-shadow: 0 0 0 1px #2962ff !important;
}
`;
  if (!existing) {
    document.head.appendChild(el);
  }
}

interface PopupActionsLike {
  resolve?: () => unknown;
  templates?: () => unknown[];
  preview?: (settings: unknown) => void;
  applyToolSettings?: (settings: unknown) => void;
  saveTemplate?: (name: string) => void;
  removeTemplate?: (name: string) => void;
}

interface PopupPanelLike {
  menu?: { hide?: () => void } | null;
  openStyleMenu?: (
    anchor: HTMLElement,
    b: { live: () => unknown; actions: PopupActionsLike; rebuild: () => void },
    all: () => unknown[],
    refresh: () => void
  ) => void;
}

interface PopupProtoLike {
  el?: HTMLElement | null;
  panel?: PopupPanelLike;
  closeColorPopover?: () => void;
  closeMenu?: () => void;
  hideTip?: () => void;
  dragHandle?: () => HTMLElement;
  kebabButton?: (actions: PopupActionsLike) => HTMLElement;
  iconBtn?: (tip: string, icon: string, onClick: (e: MouseEvent) => void) => HTMLElement;
  toggle?: (
    tip: string,
    icon: string,
    active: unknown,
    onChange: (v: unknown) => void,
    off?: string
  ) => HTMLElement;
  colorButton?: (
    tip: string,
    icon: string,
    color: unknown,
    onChange: (v: string) => void,
    iconSize?: number,
    used?: string[]
  ) => HTMLElement;
  dropdown?: (
    tip: string,
    values: unknown[],
    current: unknown,
    render: (v: unknown) => string,
    onChange: (v: unknown) => void,
    opts?: { label?: (v: unknown) => string; labelInTrigger?: boolean }
  ) => HTMLElement;
  open?: (
    drawings: Array<{ id?: string; type?: string }>,
    anchor: unknown,
    actions: PopupActionsLike,
    onClose?: unknown
  ) => void;
}

/**
 * Enhances Vela's floating drawing toolbar (`.vela-dpop`):
 * - Applies TradingView's exact icon set and compact crisp styling.
 * - Adds ONLY the Templates button right after the grip dots, reusing Vela's native template menu.
 */
export function registerVelaFloatingToolbarStyler(chart: unknown): void {
  ensureToolbarStyles();
  if (popupStylerPatched) return;

  const c = chart as {
    rendererPort?: { userDrawings?: { popup?: PopupProtoLike } };
    renderer?: {
      renderer?: { userDrawings?: { popup?: PopupProtoLike } };
      userDrawings?: { popup?: PopupProtoLike };
    };
  } | null | undefined;
  const popup =
    c?.rendererPort?.userDrawings?.popup ??
    c?.renderer?.renderer?.userDrawings?.popup ??
    c?.renderer?.userDrawings?.popup;
  if (!popup) return;

  const proto = Object.getPrototypeOf(popup) as PopupProtoLike;
  if (!proto || typeof proto.open !== 'function') return;

  if (typeof proto.dragHandle === 'function') {
    const origDragHandle = proto.dragHandle;
    proto.dragHandle = function (this: PopupProtoLike) {
      const btn = origDragHandle.call(this);
      btn.innerHTML = GRIP_ICON_SVG;
      return btn;
    };
  }

  if (typeof proto.kebabButton === 'function') {
    const origKebab = proto.kebabButton;
    proto.kebabButton = function (this: PopupProtoLike, actions) {
      const btn = origKebab.call(this, actions);
      btn.innerHTML = MORE_ICON_SVG;
      return btn;
    };
  }

  if (typeof proto.iconBtn === 'function') {
    const origIconBtn = proto.iconBtn;
    proto.iconBtn = function (this: PopupProtoLike, tip, icon, onClick) {
      const t = String(tip || '').toLowerCase();
      let nextIcon = icon;
      let isRemove = false;
      if (t === 'settings' || t.includes('setting')) {
        nextIcon = SETTINGS_ICON_SVG;
      } else if (t === 'delete' || t === 'remove' || t.includes('delete') || t.includes('remove')) {
        nextIcon = REMOVE_ICON_SVG;
        isRemove = true;
      } else if (t === 'text') {
        nextIcon = TEXT_ICON_SVG;
      }
      const btn = origIconBtn.call(this, tip, nextIcon, onClick);
      btn.innerHTML = nextIcon;
      if (isRemove) {
        btn.classList.add('fx-dpop-remove-btn');
        btn.style.color = '';
      }
      return btn;
    };
  }

  if (typeof proto.toggle === 'function') {
    const origToggle = proto.toggle;
    proto.toggle = function (this: PopupProtoLike, tip, icon, active, onChange, off) {
      const t = String(tip || '').toLowerCase();
      const isLock = Boolean(off) && (t.includes('lock') || t === '');
      if (isLock) {
        const btn = origToggle.call(this, tip, LOCK_ICON_SVG, active, onChange, UNLOCK_ICON_SVG);
        btn.classList.add('fx-dpop-lock-btn');
        // Replace Vela's sized() duplicate width/height so the padlock stays full 28x28
        const syncLockIcon = () => {
          btn.innerHTML = btn.dataset.active === '1' ? LOCK_ICON_SVG : UNLOCK_ICON_SVG;
        };
        syncLockIcon();
        btn.addEventListener('click', () => queueMicrotask(syncLockIcon));
        return btn;
      }
      return origToggle.call(this, tip, icon, active, onChange, off);
    };
  }

  if (typeof proto.colorButton === 'function') {
    const origColorButton = proto.colorButton;
    proto.colorButton = function (this: PopupProtoLike, tip, icon, color, onChange, iconSize, used) {
      const t = String(tip || '').toLowerCase();
      const isTextColor = t.includes('text');
      const isFill = t.includes('fill') || t.includes('zone') || t.includes('candle');
      const nextIcon = isTextColor
        ? TEXT_ICON_SVG
        : !isFill && t.includes('color')
        ? LINE_COLOR_ICON_SVG
        : icon;
      const btn = origColorButton.call(this, tip, nextIcon, color, onChange, iconSize, used);
      if (nextIcon !== icon) {
        const isCompactPanel = typeof iconSize === 'number' && iconSize < 16;
        const ic = btn.children[0] as HTMLElement | undefined;
        const bar = btn.children[1] as HTMLElement | undefined;
        if (ic) {
          ic.innerHTML = nextIcon;
          if (isCompactPanel) {
            const svg = ic.querySelector('svg');
            if (svg) {
              svg.setAttribute('width', '12');
              svg.setAttribute('height', '13');
            }
          }
        }
        if (bar && !isCompactPanel) {
          btn.classList.add('fx-dpop-color-btn');
          bar.classList.add('fx-dpop-color-bar');
        }
      }
      return btn;
    };
  }

  if (typeof proto.dropdown === 'function') {
    const origDropdown = proto.dropdown;
    proto.dropdown = function (this: PopupProtoLike, tip, values, current, render, onChange, opts) {
      const t = String(tip || '').toLowerCase();
      const isWidth = t.includes('width') || t.includes('thickness');
      const isLineStyle = t.includes('style') && !t.includes('text');
      if (!isWidth && !isLineStyle) {
        return origDropdown.call(this, tip, values, current, render, onChange, opts);
      }
      const nextRender = isWidth
        ? (v: unknown) => makeWidthIconSvg(Number(v))
        : (v: unknown) => makeStyleIconSvg(String(v));
      const btn = origDropdown.call(this, tip, values, current, nextRender, onChange, opts);
      btn.classList.add(isWidth ? 'fx-dpop-width-btn' : 'fx-dpop-style-btn');

      // Remove the trailing dropdown chevron to match TradingView's clean width/style buttons
      const stripChevron = () => {
        const last = btn.lastElementChild as HTMLElement | null;
        if (last && last.style.opacity === '0.55' && last.querySelector('svg')) {
          last.remove();
        }
      };
      stripChevron();
      const mo = new MutationObserver(stripChevron);
      mo.observe(btn, { childList: true });
      return btn;
    };
  }

  const origOpen = proto.open;
  proto.open = function (this: PopupProtoLike, drawings, anchor, actions, onClose) {
    ensureToolbarStyles();
    origOpen.call(this, drawings, anchor, actions, onClose);

    const el = this.el;
    if (!el || !Array.isArray(drawings) || drawings.length !== 1) return;
    if (el.querySelector('.fx-dpop-template-btn')) return;
    if (typeof this.panel?.openStyleMenu !== 'function') return;

    // Clear inline red tint on delete button so it matches TradingView's monochrome bar (red on hover)
    const delBtn = el.querySelector('.fx-dpop-remove-btn') as HTMLElement | null;
    if (delBtn) delBtn.style.color = '';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vela-dpop-btn fx-dpop-template-btn';
    btn.title = 'Templates';
    btn.setAttribute('aria-label', 'Templates');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.style.cssText =
      'width:34px;height:34px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;border:none;border-radius:4px;padding:0;background:transparent;';
    btn.innerHTML = TEMPLATE_ICON_SVG;

    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hideTip?.();
      this.closeColorPopover?.();
      this.closeMenu?.();
      const panel = this.panel;
      if (!panel || typeof panel.openStyleMenu !== 'function') return;
      if (panel.menu) {
        panel.menu.hide?.();
        btn.setAttribute('aria-expanded', 'false');
        return;
      }
      const builder = {
        live: () => actions?.resolve?.() ?? drawings[0],
        actions: actions ?? {},
        rebuild: () => {
          btn.setAttribute('aria-expanded', 'false');
        },
      };
      btn.setAttribute('aria-expanded', 'true');
      panel.openStyleMenu(
        btn,
        builder,
        () => (typeof actions?.templates === 'function' ? actions.templates() : []),
        () => {}
      );
    });

    const grip = el.querySelector('.vela-dpop-grip');
    if (grip) {
      grip.after(btn);
    } else {
      el.insertBefore(btn, el.firstChild);
    }
  };

  popupStylerPatched = true;
}
