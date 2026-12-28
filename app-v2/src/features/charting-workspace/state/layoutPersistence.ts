import type { LayoutType } from '../types/workspace.ts';

export const CUSTOM_LAYOUT_STORAGE_KEY = 'fx_v2_layout_type';
export const NATIVE_LAYOUT_STORAGE_KEY = 'fx_v2_native_layout_type';

const VALID_LAYOUT_ID_RE = /^[a-zA-Z0-9_-]{1,24}$/;

export function isValidPersistedLayoutId(value: unknown): value is string {
  return typeof value === 'string' && VALID_LAYOUT_ID_RE.test(value.trim());
}

export function normalizePersistedLayoutId(value: unknown): string {
  if (!isValidPersistedLayoutId(value)) return '1';
  return value.trim();
}

function readKey(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Ignore localStorage read failures
  }
  return null;
}

function writeKey(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore localStorage write failures
  }
}

export function hasPersistedCustomLayout(): boolean {
  return isValidPersistedLayoutId(readKey(CUSTOM_LAYOUT_STORAGE_KEY));
}

export function loadPersistedCustomLayout(): LayoutType {
  return normalizePersistedLayoutId(readKey(CUSTOM_LAYOUT_STORAGE_KEY)) as LayoutType;
}

export function savePersistedCustomLayout(layoutId: string): void {
  if (!isValidPersistedLayoutId(layoutId)) return;
  writeKey(CUSTOM_LAYOUT_STORAGE_KEY, layoutId.trim());
}

export function loadPersistedNativeLayout(): string {
  return normalizePersistedLayoutId(readKey(NATIVE_LAYOUT_STORAGE_KEY));
}

export function savePersistedNativeLayout(layoutId: string): void {
  if (!isValidPersistedLayoutId(layoutId)) return;
  writeKey(NATIVE_LAYOUT_STORAGE_KEY, layoutId.trim());
}
