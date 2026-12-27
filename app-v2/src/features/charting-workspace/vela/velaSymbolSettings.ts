import type { ChartConfig } from '@luxalgo/vela';
import type { DeepPartial } from './velaChartController.ts';

const VELA_SYMBOL_STORAGE_KEY = 'fx_v2_vela_symbol_config';

function getStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).window?.localStorage) {
    return (globalThis as any).window.localStorage;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
    return (globalThis as any).localStorage;
  }
  return null;
}

/**
 * Loads the persisted native Vela ChartConfig symbol slice from localStorage.
 * Returns null if no custom symbol preferences have been saved yet.
 */
export function loadVelaSymbolConfig(): DeepPartial<ChartConfig> | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(VELA_SYMBOL_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as DeepPartial<ChartConfig>;
  } catch (err) {
    console.warn('[VelaSymbolSettings] Failed to load native symbol config from localStorage:', err);
    return null;
  }
}

/**
 * Persists the native Vela ChartConfig symbol slice directly to localStorage.
 */
export function saveVelaSymbolConfig(config: DeepPartial<ChartConfig>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const symbolSlice: DeepPartial<ChartConfig> = {
      ...(config.candles ? { candles: config.candles } : {}),
      ...(config.bars ? { bars: config.bars } : {}),
      ...(config.line ? { line: config.line } : {}),
      ...(config.area ? { area: config.area } : {}),
      ...(config.baseline ? { baseline: config.baseline } : {}),
      ...(config.series ? { series: config.series } : {}),
    };
    storage.setItem(VELA_SYMBOL_STORAGE_KEY, JSON.stringify(symbolSlice));
  } catch (err) {
    console.error('[VelaSymbolSettings] Failed to save native symbol config to localStorage:', err);
  }
}

/**
 * Clears the persisted native Vela ChartConfig symbol slice from localStorage.
 */
export function clearVelaSymbolConfig(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(VELA_SYMBOL_STORAGE_KEY);
  } catch {
    /* ignore removal error */
  }
}
