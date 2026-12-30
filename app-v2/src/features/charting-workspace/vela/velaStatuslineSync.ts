import { resolveCustomTimeframeInfo } from '../state/customTimeframes.ts';

export interface VelaStatuslineLike {
  meta?: { timeframe: string; provider: string };
  metaEl?: HTMLElement | null;
  fit?: () => void;
  setMeta?: (timeframe: string, provider: string) => void;
  setMarketStatus?: (status: 'open' | 'closed' | 'pre' | 'post' | 'extended' | 'holiday') => void;
  marketTip?: { setContent?: (text: string) => void };
  __fxOrigSetMeta?: (timeframe: string, provider: string) => void;
  __fxOrigSetMarketStatus?: (
    status: 'open' | 'closed' | 'pre' | 'post' | 'extended' | 'holiday'
  ) => void;
  __fxBrokerName?: string;
  __fxIsLive?: boolean;
}

export interface VelaStatuslineCellLike {
  timeframe?: string;
  statusline?: VelaStatuslineLike | null;
  marketStatus?: { stop?: () => void } | null;
}

function resolveProviderLabel(rawProvider: string, brokerName: string): string {
  const cleanBroker = brokerName.trim();
  if (cleanBroker) return cleanBroker;
  return rawProvider;
}

function formatCanonicalTimeframeLabel(rawTf: string): string {
  const info = resolveCustomTimeframeInfo(rawTf);
  return info.valid && info.canonicalId ? info.canonicalId : rawTf;
}

function applyCanonicalMetaText(
  sl: VelaStatuslineLike,
  timeframe: string,
  provider: string
): void {
  if (!sl.metaEl) return;
  const prov = provider ? `· ${provider.toUpperCase()} ` : '';
  sl.metaEl.textContent = `${prov}· ${formatCanonicalTimeframeLabel(timeframe)}`;
  sl.fit?.();
}

/**
 * Syncs a Vela ChartCell's statusline to display the real MT5 broker name instead of
 * the internal `fxfreeplay` provider id, preserves canonical lowercase/uppercase
 * timeframe casing (e.g. `1m`, `36m`, `1h`, `D`, `W`, `M`), and reflects actual live
 * stream connectivity (`open`/green "Live" only when connected, `closed`/muted "Offline" otherwise).
 *
 * Wraps `setMeta` and `setMarketStatus` once so Vela's async `data.ready()`,
 * `setSymbol()`, `setTimeframe()`, and `MarketStatusTracker` cannot overwrite them.
 */
export function applyVelaStatuslineMeta(
  cell: VelaStatuslineCellLike | null | undefined,
  brokerName: string,
  isLiveStreamConnected: boolean
): void {
  const sl = cell?.statusline;
  if (!sl) return;

  const cleanBroker = (brokerName || '').trim();
  sl.__fxBrokerName = cleanBroker;
  sl.__fxIsLive = Boolean(isLiveStreamConnected);

  // Stop Vela's built-in wall-clock market hours tracker so it never flips offline -> open
  try {
    cell?.marketStatus?.stop?.();
  } catch {
    /* ignore */
  }

  if (typeof sl.setMeta === 'function' && !sl.__fxOrigSetMeta) {
    const origSetMeta = sl.setMeta.bind(sl);
    sl.__fxOrigSetMeta = origSetMeta;
    sl.setMeta = (timeframe: string, provider: string) => {
      const resolvedProv = resolveProviderLabel(provider, sl.__fxBrokerName || '');
      origSetMeta(timeframe, resolvedProv);
      applyCanonicalMetaText(sl, timeframe, resolvedProv);
    };
  }

  if (typeof sl.setMarketStatus === 'function' && !sl.__fxOrigSetMarketStatus) {
    const origSetMarketStatus = sl.setMarketStatus.bind(sl);
    sl.__fxOrigSetMarketStatus = origSetMarketStatus;
    sl.setMarketStatus = () => {
      const live = Boolean(sl.__fxIsLive);
      origSetMarketStatus(live ? 'open' : 'closed');
      sl.marketTip?.setContent?.(live ? 'Live stream connected' : 'Offline');
    };
  }

  const tf = sl.meta?.timeframe ?? cell?.timeframe ?? '';
  const currentProvider = sl.meta?.provider ?? '';
  if (tf && sl.__fxOrigSetMeta) {
    const resolvedProv = resolveProviderLabel(currentProvider, cleanBroker);
    sl.__fxOrigSetMeta(tf, resolvedProv);
    applyCanonicalMetaText(sl, tf, resolvedProv);
  }

  if (sl.__fxOrigSetMarketStatus) {
    const live = Boolean(sl.__fxIsLive);
    sl.__fxOrigSetMarketStatus(live ? 'open' : 'closed');
    sl.marketTip?.setContent?.(live ? 'Live stream connected' : 'Offline');
  }
}
