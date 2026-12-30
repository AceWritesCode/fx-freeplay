export type ShortcutCategory = 'General' | 'Drawing Tools';

export type ShortcutActionId =
  | 'undo'
  | 'redo'
  | 'symbolSearch'
  | 'tool_trendline'
  | 'tool_hline'
  | 'tool_hray'
  | 'tool_vline'
  | 'tool_fibretracement'
  | 'tool_box'
  | 'tool_text';

export interface ShortcutDefinition {
  readonly id: ShortcutActionId;
  readonly label: string;
  readonly description: string;
  readonly category: ShortcutCategory;
  readonly defaultBinding: string;
  readonly toolId?: string;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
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
];

export type ShortcutBindingsMap = Record<ShortcutActionId, string>;

const SHORTCUTS_STORAGE_KEY = 'fx_v2_keyboard_shortcuts_v1';
const shortcutListeners = new Set<() => void>();

export function getDefaultShortcutBindings(): ShortcutBindingsMap {
  const map = {} as ShortcutBindingsMap;
  for (const def of SHORTCUT_DEFINITIONS) {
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
  const defaults = getDefaultShortcutBindings();
  const storage = getStorage();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(SHORTCUTS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return defaults;
    for (const def of SHORTCUT_DEFINITIONS) {
      const val = parsed[def.id];
      if (typeof val === 'string') {
        defaults[def.id] = normalizeBindingString(val);
      }
    }
  } catch {
    /* ignore corrupted shortcut storage */
  }
  return defaults;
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
  binding: string
): boolean {
  const normalized = normalizeBindingString(binding);
  if (!normalized) return false;
  const eventBinding = bindingFromKeyboardEvent(e);
  if (!eventBinding) return false;
  return eventBinding.toLowerCase() === normalized.toLowerCase();
}

export function findShortcutConflict(
  bindings: ShortcutBindingsMap,
  actionId: ShortcutActionId,
  candidateBinding: string
): ShortcutDefinition | null {
  const normalized = normalizeBindingString(candidateBinding);
  if (!normalized) return null;
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === actionId) continue;
    if (normalizeBindingString(bindings[def.id]).toLowerCase() === normalized.toLowerCase()) {
      return def;
    }
  }
  return null;
}
