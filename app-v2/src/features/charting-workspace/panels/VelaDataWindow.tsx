import React, { useEffect, useMemo, useState } from 'react';
import { CandlestickChart, ChevronDown, ChevronRight } from 'lucide-react';
import type { VelaChartInstanceLike } from '../vela/velaChartController.ts';

interface VelaDataWindowProps {
  chart?: VelaChartInstanceLike | null;
  activeSymbol: string | null;
  activeTimeframe: string;
  timezone: string;
  digits?: number;
  totalBars?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
}

interface CrosshairOhlc {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  time?: number;
}

function formatTimeframeDisplay(tf: string): string {
  if (!tf) return '';
  if (tf.endsWith('m')) return `M${tf.slice(0, -1)}`;
  if (tf.endsWith('h') || tf.endsWith('H')) return `H${tf.slice(0, -1)}`;
  if (tf === 'D' || tf === 'd') return 'D1';
  if (tf === 'W' || tf === 'w') return 'W1';
  if (tf === 'M') return 'MN';
  return tf.toUpperCase();
}

function formatCandleDate(ts: number | undefined, timezone: string): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-';
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '-';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (timezone && timezone !== 'exchange') {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
        month: 'short',
        day: '2-digit',
        year: 'numeric',
      }).formatToParts(date);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
      return `${get('weekday')} ${get('month')} ${get('day')}, ${get('year')}`;
    } catch {
      /* fallback to UTC/local components below */
    }
  }
  const dayName = days[date.getUTCDay()];
  const monthName = months[date.getUTCMonth()];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${dayName} ${monthName} ${day}, ${year}`;
}

function formatCandleTime(ts: number | undefined, timezone: string): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-';
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '-';
  if (timezone && timezone !== 'exchange') {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(date);
    } catch {
      /* fallback to UTC below */
    }
  }
  let hours = date.getUTCHours();
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}

function formatDataRangeDate(timestamp: number | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '-';
  const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '-';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = months[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${year} ${hours}:${minutes}`;
}

export const VelaDataWindow: React.FC<VelaDataWindowProps> = ({
  chart,
  activeSymbol,
  activeTimeframe,
  timezone,
  digits,
  totalBars,
  rangeStartMs,
  rangeEndMs,
}) => {
  const [hoveredCandle, setHoveredCandle] = useState<CrosshairOhlc | null>(null);
  const [isCandleOpen, setIsCandleOpen] = useState(true);
  const [isSymbolOpen, setIsSymbolOpen] = useState(true);

  const currentSymbol = activeSymbol || 'No Symbol';
  const currentTimeframe = activeTimeframe || '15m';

  const pricePrecision = useMemo(() => {
    if (typeof digits === 'number' && Number.isFinite(digits)) {
      return Math.min(8, Math.max(0, Math.round(digits)));
    }
    const sym = currentSymbol.toUpperCase();
    if (sym.includes('JPY')) return 3;
    if (sym.includes('XAU') || sym.includes('OIL') || sym.includes('US30') || sym.includes('NAS100')) {
      return 2;
    }
    return 5;
  }, [currentSymbol, digits]);

  useEffect(() => {
    const renderer = chart?.renderer as
      | {
          onCrosshairMove?: (
            cb: (ev: { ohlc?: CrosshairOhlc | null; time?: number } | null) => void
          ) => (() => void) | void;
        }
      | undefined;

    if (!renderer?.onCrosshairMove) {
      return;
    }

    const unsubscribe = renderer.onCrosshairMove((ev) => {
      if (!ev || !ev.ohlc) {
        setHoveredCandle(null);
        return;
      }
      setHoveredCandle({
        open: Number(ev.ohlc.open),
        high: Number(ev.ohlc.high),
        low: Number(ev.ohlc.low),
        close: Number(ev.ohlc.close),
        volume:
          ev.ohlc.volume !== undefined && ev.ohlc.volume !== null
            ? Number(ev.ohlc.volume)
            : undefined,
        time: typeof ev.time === 'number' ? ev.time : ev.ohlc.time,
      });
    });

    return () => {
      try {
        unsubscribe?.();
      } catch {
        /* ignore crosshair unsubscribe failure */
      }
    };
  }, [chart]);

  const activeHover = chart ? hoveredCandle : null;

  const candleMetrics = useMemo(() => {
    if (!activeHover) return null;
    const { open, high, low, close, volume, time } = activeHover;
    const change = (close ?? 0) - (open ?? 0);
    const percentChange = open ? (change / open) * 100 : 0;
    const isUp = (close ?? 0) >= (open ?? 0);

    return {
      date: formatCandleDate(time, timezone),
      time: formatCandleTime(time, timezone),
      open: Number.isFinite(open) ? open.toFixed(pricePrecision) : '-',
      high: Number.isFinite(high) ? high.toFixed(pricePrecision) : '-',
      low: Number.isFinite(low) ? low.toFixed(pricePrecision) : '-',
      close: Number.isFinite(close) ? close.toFixed(pricePrecision) : '-',
      change: `${isUp ? '+' : ''}${change.toFixed(pricePrecision)} (${isUp ? '+' : ''}${percentChange.toFixed(2)}%)`,
      volume:
        volume !== undefined && volume !== null && Number.isFinite(volume) && volume >= 0
          ? volume.toLocaleString()
          : '-',
      isUp,
    };
  }, [activeHover, pricePrecision, timezone]);

  const timezoneLabel = timezone === 'exchange' ? 'UTC' : timezone;

  return (
    <div className="flex-1 flex flex-col h-full overflow-y-auto text-xs select-none bg-surface">
      {/* ─── Candle Information Section ─────────────────────────────────── */}
      <div className="border-b border-border-def">
        <button
          type="button"
          onClick={() => setIsCandleOpen(!isCandleOpen)}
          className="w-full flex items-center justify-between py-2 px-3 bg-surface hover:bg-surface-hover/50 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-1.5 font-semibold text-txt-primary">
            {isCandleOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-txt-muted" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-txt-muted" />
            )}
            <span>Candle Information</span>
          </div>
        </button>

        {isCandleOpen && (
          <div className="pb-2">
            {/* Date & Time Header Rows */}
            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20">
              <span className="text-txt-muted">Date</span>
              <span className="font-mono text-txt-primary">{candleMetrics?.date ?? '-'}</span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/30">
              <span className="text-txt-muted">Time</span>
              <span className="font-mono text-txt-primary">{candleMetrics?.time ?? '-'}</span>
            </div>

            {/* Symbol & Timeframe Subheader */}
            <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-txt-primary bg-surface-elevated/20 border-b border-border-sub/30 mt-1">
              <CandlestickChart className="w-3.5 h-3.5 text-txt-muted" />
              <span>{currentSymbol}</span>
              <span className="text-txt-muted">·</span>
              <span className="text-txt-secondary font-medium">
                {formatTimeframeDisplay(currentTimeframe)}
              </span>
            </div>

            {/* OHLCV Rows */}
            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Open</span>
              <span className="font-mono font-medium text-txt-primary">
                {candleMetrics?.open ?? '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">High</span>
              <span className="font-mono font-medium text-txt-primary">
                {candleMetrics?.high ?? '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Low</span>
              <span className="font-mono font-medium text-txt-primary">
                {candleMetrics?.low ?? '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Close</span>
              <span
                className={`font-mono font-medium ${
                  candleMetrics
                    ? candleMetrics.isUp
                      ? 'text-status-success'
                      : 'text-status-error'
                    : 'text-txt-primary'
                }`}
              >
                {candleMetrics?.close ?? '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Change</span>
              <span
                className={`font-mono font-medium ${
                  candleMetrics
                    ? candleMetrics.isUp
                      ? 'text-status-success'
                      : 'text-status-error'
                    : 'text-txt-primary'
                }`}
              >
                {candleMetrics?.change ?? '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Vol</span>
              <span className="font-mono text-txt-primary">{candleMetrics?.volume ?? '-'}</span>
            </div>
          </div>
        )}
      </div>

      {/* ─── Symbol Information Section ─────────────────────────────────── */}
      <div className="border-b border-border-def">
        <button
          type="button"
          onClick={() => setIsSymbolOpen(!isSymbolOpen)}
          className="w-full flex items-center justify-between py-2 px-3 bg-surface hover:bg-surface-hover/50 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-1.5 font-semibold text-txt-primary">
            {isSymbolOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-txt-muted" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-txt-muted" />
            )}
            <span>Symbol Information</span>
          </div>
        </button>

        {isSymbolOpen && (
          <div className="pb-2">
            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Symbol</span>
              <span className="font-semibold text-txt-primary">{activeSymbol || '-'}</span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Timeframe</span>
              <span className="font-medium text-txt-primary">
                {currentTimeframe
                  ? `${formatTimeframeDisplay(currentTimeframe)} (${currentTimeframe})`
                  : '-'}
              </span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Price Precision</span>
              <span className="font-mono text-txt-primary">{pricePrecision} decimals</span>
            </div>

            <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
              <span className="text-txt-muted">Broker Timezone</span>
              <span
                className="font-medium text-txt-primary text-right max-w-[170px] truncate"
                title={timezoneLabel}
              >
                {timezoneLabel}
              </span>
            </div>

            {typeof totalBars === 'number' && totalBars > 0 && (
              <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
                <span className="text-txt-muted">Loaded Bars</span>
                <span className="font-mono text-txt-primary">{totalBars.toLocaleString()}</span>
              </div>
            )}

            {typeof rangeStartMs === 'number' && rangeStartMs > 0 && (
              <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
                <span className="text-txt-muted">Data Start</span>
                <span className="font-mono text-txt-primary text-[11px]">
                  {formatDataRangeDate(rangeStartMs)}
                </span>
              </div>
            )}

            {typeof rangeEndMs === 'number' && rangeEndMs > 0 && (
              <div className="flex items-center justify-between py-1 px-3 text-xs border-b border-border-sub/20 hover:bg-surface-hover/20">
                <span className="text-txt-muted">Data End</span>
                <span className="font-mono text-txt-primary text-[11px]">
                  {formatDataRangeDate(rangeEndMs)}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
