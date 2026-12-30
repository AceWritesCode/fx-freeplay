export type ShortcutCategory =
  | 'General'
  | 'Panels & UI'
  | 'Drawing Modes'
  | 'Drawing Tools'
  | 'Bar Replay';

export interface ShortcutDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: ShortcutCategory;
  readonly defaultBinding: string;
  readonly toolId?: string;
  readonly isFavoriteTool?: boolean;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  // General
  {
    id: 'symbolSearch',
    label: 'Symbol Search',
    description: 'Open quick symbol search dialog',
    category: 'General',
    defaultBinding: 'Ctrl+K',
  },
  {
    id: 'undo',
    label: 'Undo',
    description: 'Undo the last chart or drawing action',
    category: 'General',
    defaultBinding: 'Ctrl+Z',
  },
  {
    id: 'redo',
    label: 'Redo',
    description: 'Redo the previously undone action',
    category: 'General',
    defaultBinding: 'Ctrl+Y',
  },
  {
    id: 'openSettings',
    label: 'Chart Settings',
    description: 'Open the chart settings dialog',
    category: 'General',
    defaultBinding: 'Ctrl+,',
  },
  {
    id: 'openIndicators',
    label: 'Indicators',
    description: 'Open the indicators & templates dialog',
    category: 'General',
    defaultBinding: 'Ctrl+I',
  },
  {
    id: 'refreshChart',
    label: 'Refresh Chart Data',
    description: 'Check MT5 for newer bars on the active chart',
    category: 'General',
    defaultBinding: 'Alt+R',
  },
  {
    id: 'resetView',
    label: 'Reset Chart View',
    description: 'Recenter and reset zoom to your anchor point',
    category: 'General',
    defaultBinding: 'Alt+0',
  },
  {
    id: 'takeScreenshot',
    label: 'Take Screenshot',
    description: 'Capture a screenshot of the active chart',
    category: 'General',
    defaultBinding: 'Ctrl+Shift+S',
  },

  // Panels & UI
  {
    id: 'toggleWatchlist',
    label: 'Watchlist',
    description: 'Show or hide the Watchlist sidebar panel',
    category: 'Panels & UI',
    defaultBinding: 'Alt+W',
  },
  {
    id: 'toggleObjectTree',
    label: 'Object Tree',
    description: 'Show or hide the Object Tree sidebar panel',
    category: 'Panels & UI',
    defaultBinding: 'Alt+O',
  },
  {
    id: 'toggleFavoritesBar',
    label: 'Favorites Toolbar',
    description: 'Show or hide the floating favorite drawing tools bar',
    category: 'Panels & UI',
    defaultBinding: 'Alt+Q',
  },

  // Drawing Modes
  {
    id: 'toggleMagnet',
    label: 'Magnet Mode',
    description: 'Toggle OHLC magnet snapping while drawing',
    category: 'Drawing Modes',
    defaultBinding: 'Alt+M',
  },
  {
    id: 'toggleStayInDrawingMode',
    label: 'Stay in Drawing Mode',
    description: 'Keep the selected drawing tool active after placing a drawing',
    category: 'Drawing Modes',
    defaultBinding: 'Alt+S',
  },
  {
    id: 'toggleLockDrawings',
    label: 'Lock All Drawings',
    description: 'Lock or unlock all drawings on the chart',
    category: 'Drawing Modes',
    defaultBinding: 'Alt+L',
  },
  {
    id: 'toggleHideDrawings',
    label: 'Hide All Drawings',
    description: 'Hide or show all drawings on the chart',
    category: 'Drawing Modes',
    defaultBinding: 'Alt+E',
  },

  // Drawing Tools (core defaults; starred favorites are appended automatically)
  {
    id: 'tool_trendline',
    label: 'Trendline',
    description: 'Activate Trendline drawing tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+T',
    toolId: 'trendline',
  },
  {
    id: 'tool_hline',
    label: 'Horizontal Line',
    description: 'Activate Horizontal Line drawing tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+H',
    toolId: 'hline',
  },
  {
    id: 'tool_hray',
    label: 'Horizontal Ray',
    description: 'Activate Horizontal Ray drawing tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+J',
    toolId: 'hray',
  },
  {
    id: 'tool_vline',
    label: 'Vertical Line',
    description: 'Activate Vertical Line drawing tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+V',
    toolId: 'vline',
  },
  {
    id: 'tool_fibretracement',
    label: 'Fib Retracement',
    description: 'Activate Fibonacci Retracement tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+F',
    toolId: 'fibretracement',
  },
  {
    id: 'tool_box',
    label: 'Rectangle',
    description: 'Activate Rectangle box drawing tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+B',
    toolId: 'box',
  },
  {
    id: 'tool_text',
    label: 'Text',
    description: 'Activate Text annotation tool',
    category: 'Drawing Tools',
    defaultBinding: 'Alt+N',
    toolId: 'text',
  },

  // Bar Replay
  {
    id: 'replayToggleMode',
    label: 'Toggle Replay Mode',
    description: 'Enter or exit bar replay mode',
    category: 'Bar Replay',
    defaultBinding: 'Shift+R',
  },
  {
    id: 'replayPlayPause',
    label: 'Play / Pause Replay',
    description: 'Start or pause automatic bar replay playback',
    category: 'Bar Replay',
    defaultBinding: 'Shift+Space',
  },
  {
    id: 'replayStepForward',
    label: 'Step Forward',
    description: 'Advance bar replay by one candle',
    category: 'Bar Replay',
    defaultBinding: 'Shift+Right',
  },
  {
    id: 'replayStepBackward',
    label: 'Step Backward',
    description: 'Move bar replay back by one candle',
    category: 'Bar Replay',
    defaultBinding: 'Shift+Left',
  },
];

export type ShortcutBindingsMap = Record<string, string>;

const SHORTCUTS_STORAGE_KEY = 'fx_v2_keyboard_shortcuts_v1';
const shortcutListeners = new Set<() => void>();

export function getEffectiveShortcutDefinitions(
  favoriteToolIds: readonly string[],
  allTools: readonly { readonly id: string; readonly name: string }[]
): ShortcutDefinition[] {
  const existingToolIds = new Set<string>();
  const list: ShortcutDefinition[] = SHORTCUT_DEFINITIONS.map((def) => {
    if (def.toolId) existingToolIds.add(def.toolId);
    return def;
  });

  if (favoriteToolIds.length > 0 && allTools.length > 0) {
    const toolMap = new Map(allTools.map((t) => [t.id, t]));
    for (const toolId of favoriteToolIds) {
      if (existingToolIds.has(toolId)) continue;
      const meta = toolMap.get(toolId);
      if (!meta) continue;
      existingToolIds.add(toolId);
      list.push({
        id: `tool_${meta.id}`,
        label: meta.name,
        description: `Activate favorite ${meta.name} drawing tool`,
        category: 'Drawing Tools',
        defaultBinding: '',
        toolId: meta.id,
        isFavoriteTool: true,
      });
    }
  }

  return list;
}

export function getDefaultShortcutBindings(
  defs: readonly ShortcutDefinition[] = SHORTCUT_DEFINITIONS
): ShortcutBindingsMap {
  const map: ShortcutBindingsMap = {};
  for (const def of defs) {
    map[def.id] = def.defaultBinding;
  }
  return map;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function loadShortcutBindings(): ShortcutBindingsMap {
  const map = getDefaultShortcutBindings();
  const storage = getStorage();
  if (!storage) return map;
  try {
    const raw = storage.getItem(SHORTCUTS_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return map;
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'string') {
        map[key] = normalizeBindingString(val);
      }
    }
  } catch {
    /* ignore corrupted shortcut storage */
  }
  return map;
}

export function saveShortcutBindings(bindings: ShortcutBindingsMap): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    /* ignore */
  }
  for (const cb of shortcutListeners) {
    try {
      cb();
    } catch {
      /* ignore */
    }
  }
}

export function subscribeShortcutBindings(listener: () => void): () => void {
  shortcutListeners.add(listener);
  return () => {
    shortcutListeners.delete(listener);
  };
}

const MODIFIER_KEYS = new Set(['control', 'alt', 'shift', 'meta', 'os']);

export function formatKeyToken(key: string): string {
  const k = key.toLowerCase();
  if (k === ' ') return 'Space';
  if (k === 'arrowup') return 'Up';
  if (k === 'arrowdown') return 'Down';
  if (k === 'arrowleft') return 'Left';
  if (k === 'arrowright') return 'Right';
  if (k === 'escape') return 'Esc';
  if (k.length === 1) return k.toUpperCase();
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function normalizeBindingString(binding: string): string {
  const trimmed = binding.trim();
  if (!trimmed) return '';
  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return '';

  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let mainKey = '';

  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'cmd' || low === 'meta' || low === 'cmdorctrl') {
      hasCtrl = true;
    } else if (low === 'alt' || low === 'option') {
      hasAlt = true;
    } else if (low === 'shift') {
      hasShift = true;
    } else {
      mainKey = formatKeyToken(part);
    }
  }

  if (!mainKey) return '';
  const out: string[] = [];
  if (hasCtrl) out.push('Ctrl');
  if (hasAlt) out.push('Alt');
  if (hasShift) out.push('Shift');
  out.push(mainKey);
  return out.join('+');
}

export function bindingFromKeyboardEvent(e: {
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): string | null {
  const rawKey = (e.key ?? '').trim();
  if (!rawKey) return null;
  if (MODIFIER_KEYS.has(rawKey.toLowerCase())) {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(formatKeyToken(rawKey));
  return parts.join('+');
}

export function splitBindingKeys(binding: string): string[] {
  const normalized = normalizeBindingString(binding);
  if (!normalized) return [];
  return normalized.split('+');
}

export function matchesShortcutEvent(
  e: {
    key?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  },
  binding: string | undefined
): boolean {
  if (!binding) return false;
  const normalized = normalizeBindingString(binding);
  if (!normalized) return false;
  const eventBinding = bindingFromKeyboardEvent(e);
  if (!eventBinding) return false;
  return eventBinding.toLowerCase() === normalized.toLowerCase();
}

export function findShortcutConflict(
  defs: readonly ShortcutDefinition[],
  bindings: ShortcutBindingsMap,
  actionId: string,
  candidateBinding: string
): ShortcutDefinition | null {
  const normalized = normalizeBindingString(candidateBinding);
  if (!normalized) return null;
  for (const def of defs) {
    if (def.id === actionId) continue;
    if (normalizeBindingString(bindings[def.id] ?? '').toLowerCase() === normalized.toLowerCase()) {
      return def;
    }
  }
  return null;
}
