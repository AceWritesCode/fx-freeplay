const TOOLBAR_STYLE_ID = 'fx-vela-dpop-theme';
const TOOLBAR_STYLE_REV = '2';

// 2x2 grid with "+" icon matching TradingView's Templates toolbar button.
const TEMPLATE_ICON_SVG =
  '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2.75" y="2.75" width="5.5" height="5.5" rx="1.25"/>' +
  '<rect x="11.75" y="2.75" width="5.5" height="5.5" rx="1.25"/>' +
  '<rect x="2.75" y="11.75" width="5.5" height="5.5" rx="1.25"/>' +
  '<path d="M14.5 11.75v5.5M11.75 14.5h5.5"/>' +
  '</svg>';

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
  border-radius: 10px !important;
  border: 1px solid var(--vela-border-strong, var(--vela-border)) !important;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12) !important;
  padding: 0 !important;
  color: var(--vela-fg-bright) !important;
}

.vela-dpop > div {
  padding: 4px 6px !important;
  gap: 2px !important;
  align-items: center !important;
}

.vela-dpop-grip {
  width: 22px !important;
  height: 30px !important;
  color: var(--vela-fg-muted) !important;
  opacity: 0.6 !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
.vela-dpop-grip:hover {
  opacity: 0.95 !important;
}

.vela-dpop .vela-dpop-btn,
.vela-dpop .vela-dpop-btn span {
  color: var(--vela-fg-bright) !important;
  opacity: 1 !important;
}

.vela-dpop .vela-dpop-btn {
  min-width: 30px !important;
  height: 30px !important;
  border-radius: 6px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  vertical-align: middle !important;
  transition: background 120ms ease, color 120ms ease !important;
}
.vela-dpop .vela-dpop-btn svg {
  color: var(--vela-fg-bright) !important;
  stroke: currentColor;
  opacity: 1 !important;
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

/* Keep the divider centered & subtle */
.vela-dpop > div > div[style*="width:1px"],
.vela-dpop > div > span[style*="width:1px"],
.vela-dpop-sep {
  height: 20px !important;
  margin: 0 3px !important;
  align-self: center !important;
  opacity: 0.75 !important;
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
  open?: (
    drawings: Array<{ id?: string; type?: string }>,
    anchor: unknown,
    actions: PopupActionsLike,
    onClose?: unknown
  ) => void;
}

/**
 * Enhances Vela's floating drawing toolbar (`.vela-dpop`):
 * - Restores crisp high-contrast icons and aligned layout.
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

  const origOpen = proto.open;
  proto.open = function (this: PopupProtoLike, drawings, anchor, actions, onClose) {
    ensureToolbarStyles();
    origOpen.call(this, drawings, anchor, actions, onClose);

    const el = this.el;
    if (!el || !Array.isArray(drawings) || drawings.length !== 1) return;
    if (el.querySelector('.fx-dpop-template-btn')) return;
    if (typeof this.panel?.openStyleMenu !== 'function') return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vela-dpop-btn fx-dpop-template-btn';
    btn.title = 'Templates';
    btn.setAttribute('aria-label', 'Templates');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.style.cssText =
      'width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;border:none;border-radius:6px;padding:0;background:transparent;';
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
