import type { WatchlistItem } from '@v2/features/charting-workspace/types/workspace';
import type { Mt5ChartDatasetHandoff } from '@v2/types/electron';
import { readRecord, writeRecord } from '@v2/persistence/db';
import { V2_STORES, V2_WATCHLIST_KEYS } from '@v2/persistence/schema';

function formatPriceDigits(price: number | undefined, digits: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    return '—';
  }
  const safeDigits = Math.min(8, Math.max(0, Math.round(digits)));
  return price.toFixed(safeDigits);
}

export function buildWatchlistItemFromHandoff(
  handoff: Mt5ChartDatasetHandoff
): WatchlistItem {
  const meta = handoff.symbol_metadata ?? {};
  const digits = typeof meta.digits === 'number' ? meta.digits : 5;
  const spread = typeof meta.spread === 'number' && Number.isFinite(meta.spread) ? meta.spread : 0;
  const lastBar =
    Array.isArray(handoff.candles) && handoff.candles.length > 0
      ? handoff.candles[handoff.candles.length - 1]
      : null;
  const bidPrice = lastBar?.close;
  const point = Math.pow(10, -digits);
  const askPrice =
    typeof bidPrice === 'number' && Number.isFinite(bidPrice)
      ? bidPrice + spread * point
      : undefined;

  const rawObj =
    typeof meta.raw === 'object' && meta.raw !== null
      ? (meta.raw as Record<string, unknown>)
      : {};
  const description =
    typeof meta.description === 'string'
      ? meta.description
      : typeof rawObj.description === 'string'
        ? rawObj.description
        : '';

  return {
    symbol: handoff.symbol,
    description,
    bid: formatPriceDigits(bidPrice, digits),
    ask: formatPriceDigits(askPrice, digits),
    spread,
  };
}

export function normalizeWatchlistItems(raw: unknown): WatchlistItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: WatchlistItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<WatchlistItem>;
    const sym = typeof item.symbol === 'string' ? item.symbol.trim() : '';
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push({
      symbol: sym,
      description: typeof item.description === 'string' ? item.description : '',
      bid: typeof item.bid === 'string' && item.bid ? item.bid : '—',
      ask: typeof item.ask === 'string' && item.ask ? item.ask : '—',
      spread:
        typeof item.spread === 'number' && Number.isFinite(item.spread)
          ? item.spread
          : 0,
    });
  }
  return out;
}

export function mergeWatchlistWithHandoff(
  existing: WatchlistItem[],
  handoff: Mt5ChartDatasetHandoff | null | undefined
): WatchlistItem[] {
  const cleanExisting = normalizeWatchlistItems(existing);
  if (!handoff || !handoff.symbol || !handoff.symbol.trim()) {
    return cleanExisting;
  }
  const derived = buildWatchlistItemFromHandoff(handoff);
  const idx = cleanExisting.findIndex((item) => item.symbol === derived.symbol);
  if (idx === -1) {
    return [...cleanExisting, derived];
  }
  const next = [...cleanExisting];
  next[idx] = {
    ...next[idx],
    description: derived.description || next[idx].description,
    bid: derived.bid !== '—' ? derived.bid : next[idx].bid,
    ask: derived.ask !== '—' ? derived.ask : next[idx].ask,
    spread: derived.spread || next[idx].spread,
  };
  return next;
}

export const watchlistService = {
  async loadWatchlist(): Promise<WatchlistItem[]> {
    try {
      const stored = await readRecord<unknown>(
        V2_STORES.WATCHLIST,
        V2_WATCHLIST_KEYS.SYMBOLS
      );
      return normalizeWatchlistItems(stored);
    } catch {
      return [];
    }
  },

  async saveWatchlist(items: WatchlistItem[]): Promise<void> {
    try {
      const normalized = normalizeWatchlistItems(items);
      await writeRecord(V2_STORES.WATCHLIST, V2_WATCHLIST_KEYS.SYMBOLS, normalized);
    } catch {
      /* ignore non-fatal UI IndexedDB write errors in headless preview */
    }
  },
};
