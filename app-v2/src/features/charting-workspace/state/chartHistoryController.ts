import type { ChartHistoryId, ChartHistoryManager } from './chartHistoryManager.ts';
import type { WorkspaceModalType } from '../types/workspace.ts';

export type HistoryShortcutAction = 'undo' | 'redo' | null;

export interface ChartHistoryUiState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly isApplying: boolean;
}

export interface HistoryShortcutEventLike {
  readonly key?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
}

export function isMacPlatform(platformOverride?: string): boolean {
  if (typeof platformOverride === 'string') {
    return /mac|iphone|ipad|ipod/i.test(platformOverride);
  }
  if (typeof navigator === 'undefined') return false;
  const raw =
    (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent ||
    '';
  return /mac|iphone|ipad|ipod/i.test(raw);
}

export function getUndoShortcutLabel(isMac = isMacPlatform()): string {
  return isMac ? '⌘Z' : 'Ctrl+Z';
}

export function getRedoShortcutLabel(isMac = isMacPlatform()): string {
  return isMac ? '⌘⇧Z' : 'Ctrl+Y / Ctrl+Shift+Z';
}

export function readChartHistoryUiState(
  history: ChartHistoryManager,
  chartId: ChartHistoryId
): ChartHistoryUiState {
  return {
    canUndo: history.canUndo(chartId),
    canRedo: history.canRedo(chartId),
    undoCount: history.getUndoCount(chartId),
    redoCount: history.getRedoCount(chartId),
    isApplying: history.isApplyingHistory(chartId),
  };
}

export function areChartHistoryUiStatesEqual(
  a: ChartHistoryUiState,
  b: ChartHistoryUiState
): boolean {
  return (
    a.canUndo === b.canUndo &&
    a.canRedo === b.canRedo &&
    a.undoCount === b.undoCount &&
    a.redoCount === b.redoCount &&
    a.isApplying === b.isApplying
  );
}

/**
 * Matches global Undo/Redo keyboard shortcuts:
 * - Ctrl+Z / Cmd+Z -> undo
 * - Ctrl+Y / Ctrl+Shift+Z / Cmd+Shift+Z -> redo
 */
export function matchHistoryShortcut(
  event: HistoryShortcutEventLike,
  options: { isMac?: boolean } = {}
): HistoryShortcutAction {
  if (event.isComposing || event.altKey) {
    return null;
  }

  const key = (event.key || '').toLowerCase();
  const isMac = options.isMac ?? isMacPlatform();
  const ctrlOnly = Boolean(event.ctrlKey) && !event.metaKey;
  const cmdOnly = isMac && Boolean(event.metaKey) && !event.ctrlKey;

  if (key === 'z') {
    if (ctrlOnly) {
      return event.shiftKey ? 'redo' : 'undo';
    }
    if (cmdOnly) {
      return event.shiftKey ? 'redo' : 'undo';
    }
    return null;
  }

  if (key === 'y' && ctrlOnly && !event.shiftKey) {
    return 'redo';
  }

  return null;
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (el.getAttribute?.('role') === 'textbox') {
    return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')
    );
  }
  return false;
}

function isDialogElementOpenAndVisible(
  el: unknown,
  doc: Document
): boolean {
  if (!el || typeof el !== 'object') {
    return false;
  }
  const node = el as {
    tagName?: string;
    hidden?: boolean;
    style?: { display?: string; visibility?: string };
    hasAttribute?: (name: string) => boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
    isConnected?: boolean;
  };

  if (node.isConnected === false) {
    return false;
  }
  if (node.hidden === true || node.hasAttribute?.('hidden')) {
    return false;
  }
  if (node.getAttribute?.('aria-hidden') === 'true') {
    return false;
  }
  if (node.getAttribute?.('data-state') === 'closed') {
    return false;
  }
  if ((node.tagName || '').toUpperCase() === 'DIALOG' && node.hasAttribute && !node.hasAttribute('open')) {
    return false;
  }
  if (node.style?.display === 'none' || node.style?.visibility === 'hidden') {
    return false;
  }
  if (typeof node.closest === 'function') {
    if (node.closest('[hidden], [aria-hidden="true"], [data-state="closed"]')) {
      return false;
    }
  }

  const getComputed = doc.defaultView?.getComputedStyle;
  if (typeof getComputed === 'function' && typeof Element !== 'undefined' && el instanceof Element) {
    const cs = getComputed(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      return false;
    }
  }

  return true;
}

export function hasBlockingModalOpen(params: {
  activeModal: WorkspaceModalType;
  pendingDeleteSymbol?: string | null;
  doc?: Document | null;
}): boolean {
  if (params.activeModal !== null || Boolean(params.pendingDeleteSymbol)) {
    return true;
  }
  const doc = params.doc;
  if (!doc) {
    return false;
  }
  const selector = '[role="dialog"][aria-modal="true"], dialog[open]';
  if (typeof doc.querySelectorAll === 'function') {
    const matches = doc.querySelectorAll(selector);
    for (let i = 0; i < matches.length; i += 1) {
      if (isDialogElementOpenAndVisible(matches[i], doc)) {
        return true;
      }
    }
    return false;
  }
  if (typeof doc.querySelector === 'function') {
    return isDialogElementOpenAndVisible(doc.querySelector(selector), doc);
  }
  return false;
}

export async function executeActiveChartHistoryAction(params: {
  history: ChartHistoryManager;
  chartId: ChartHistoryId;
  action: 'undo' | 'redo';
}): Promise<boolean> {
  const { history, chartId, action } = params;
  if (!chartId || history.isApplyingHistory(chartId)) {
    return false;
  }
  return action === 'undo' ? history.undo(chartId) : history.redo(chartId);
}

/**
 * Disables Vela's built-in internal undo/redo shortcuts (`historyChords` on chart renderers
 * and `history.undo` / `history.redo` on `VelaWorkspace.keymap`) so FX Freeplay's centralized
 * `chartHistoryManager` exclusively handles Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Cmd+Z / Cmd+Shift+Z.
 */
export function disableVelaBuiltInHistoryShortcuts(target: unknown): void {
  if (!target || typeof target !== 'object') {
    return;
  }

  const visited = new Set<object>();
  const disableChartRendererChords = (candidate: unknown) => {
    if (!candidate || typeof candidate !== 'object' || visited.has(candidate)) {
      return;
    }
    visited.add(candidate);
    const chartLike = candidate as {
      renderer?: {
        supports?: (feature: string) => boolean;
        set?: (feature: string, value: unknown) => void;
      };
      chart?: unknown;
    };
    if (chartLike.chart) {
      disableChartRendererChords(chartLike.chart);
    }
    try {
      const renderer = chartLike.renderer;
      if (renderer && (!renderer.supports || renderer.supports('historyChords'))) {
        renderer.set?.('historyChords', false);
      }
    } catch {
      /* ignore mock/unsupported renderer */
    }
  };

  const wsLike = target as {
    keymap?: { unregister?: (id: string) => void };
    active?: unknown;
    cells?: () => unknown[];
    chart?: unknown;
  };

  try {
    wsLike.keymap?.unregister?.('history.undo');
    wsLike.keymap?.unregister?.('history.redo');
  } catch {
    /* ignore keymap unregister error */
  }

  disableChartRendererChords(wsLike);
  disableChartRendererChords(wsLike.active);

  if (typeof wsLike.cells === 'function') {
    try {
      for (const cell of wsLike.cells()) {
        disableChartRendererChords(cell);
      }
    } catch {
      /* ignore cell iteration error */
    }
  }
}
