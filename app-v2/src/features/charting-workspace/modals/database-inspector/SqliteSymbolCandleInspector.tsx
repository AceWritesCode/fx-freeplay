import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  RefreshCw,
  Search,
  Table as TableIcon,
  X,
} from 'lucide-react';
import type {
  QueryTableRecordsResult,
} from '@v2/types/electron';
import { formatUtcTimestamp } from '../../import/importWizardLogic';

interface SqliteSymbolCandleInspectorProps {
  symbolName: string;
  symbolId: string;
  timeframeId: string;
  accountId: string;
  accountLabel?: string;
  totalCandles: number;
  earliestMs?: number | null;
  latestMs?: number | null;
  recordsResult: QueryTableRecordsResult | null;
  loading: boolean;
  currentPage: number;
  pageSize: number;
  searchQuery: string;
  sortDir: 'asc' | 'desc';
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onSearchChange: (q: string) => void;
  onSortToggle: () => void;
  onRefresh: () => void;
  onBackToPartition?: () => void;
  onViewRawTable?: () => void;
}

export const SqliteSymbolCandleInspector: React.FC<SqliteSymbolCandleInspectorProps> = ({
  symbolName,
  symbolId,
  timeframeId,
  accountId,
  accountLabel,
  totalCandles,
  earliestMs,
  latestMs,
  recordsResult,
  loading,
  currentPage,
  pageSize,
  searchQuery,
  sortDir,
  onPageChange,
  onPageSizeChange,
  onSearchChange,
  onSortToggle,
  onRefresh,
  onBackToPartition,
  onViewRawTable,
}) => {
  const [selectedCandle, setSelectedCandle] = useState<Record<string, unknown> | null>(null);

  const rows = recordsResult?.rows ?? [];
  const totalRows = recordsResult?.total_rows ?? totalCandles;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-modal-bg text-txt-secondary overflow-hidden select-none">
      {/* Header */}
      <div className="px-6 py-4 border-b border-border-def bg-surface/80 backdrop-blur-sm shrink-0 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {onBackToPartition && (
            <button
              type="button"
              onClick={onBackToPartition}
              className="p-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def transition-colors cursor-pointer shrink-0"
              title="Back to OHLCV Partition Overview"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-bold text-white text-base tracking-tight font-mono">{symbolName}</span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-accent/15 text-accent border border-accent/30 font-semibold">
                {timeframeId}
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {totalRows.toLocaleString()} candles
              </span>
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5 flex items-center gap-3 font-mono truncate">
              {accountLabel ? (
                <span>Account: {accountLabel}</span>
              ) : (
                <span>Account: {accountId}</span>
              )}
              <span className="text-txt-muted/40">•</span>
              <span>Symbol ID: {symbolId}</span>
              {earliestMs && latestMs && (
                <>
                  <span className="text-txt-muted/40">•</span>
                  <span className="text-slate-300">
                    {formatUtcTimestamp(earliestMs)} → {formatUtcTimestamp(latestMs)}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onViewRawTable && (
            <button
              type="button"
              onClick={onViewRawTable}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-def bg-surface hover:bg-surface-hover text-txt-secondary hover:text-white text-xs font-semibold transition-colors cursor-pointer"
              title="Inspect raw ohlcv_candles table schema and DDL"
            >
              <TableIcon className="w-3.5 h-3.5 text-accent" />
              <span>Table Schema</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="p-2 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def transition-colors cursor-pointer disabled:opacity-50"
            title="Refresh Candles"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Toolbar: Search, Sort, Page Size */}
      <div className="px-6 py-2.5 border-b border-border-sub bg-surface/40 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 flex-1 max-w-md">
          <div className="relative w-full">
            <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search candle records, dates, import IDs..."
              className="w-full pl-8 pr-3 py-1.5 bg-app-bg border border-border-sub rounded-lg text-xs font-mono text-txt-primary placeholder:text-txt-muted/50 focus:border-accent focus:outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-txt-muted hover:text-txt-primary cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onSortToggle}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer shrink-0 ${
              sortDir === 'desc'
                ? 'bg-accent/15 border-accent/40 text-accent'
                : 'bg-surface border-border-def text-txt-secondary hover:text-white'
            }`}
            title="Toggle chronological vs reverse chronological order"
          >
            <ArrowUpDown className="w-3 h-3" />
            <span>{sortDir === 'asc' ? 'Oldest First (Asc)' : 'Newest First (Desc)'}</span>
          </button>
        </div>

        {/* Pagination Controls */}
        <div className="flex items-center gap-3 shrink-0 text-xs font-mono">
          <div className="flex items-center gap-1.5 text-txt-muted">
            <span>Rows:</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="bg-app-bg border border-border-sub rounded px-2 py-1 text-txt-primary focus:outline-none focus:border-accent cursor-pointer"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={200}>200</option>
            </select>
          </div>

          <div className="h-4 w-px bg-border-sub" />

          <span className="text-txt-muted">
            Page <span className="text-txt-primary font-semibold">{currentPage}</span> of{' '}
            <span className="text-txt-primary font-semibold">{totalPages}</span>
            <span className="text-txt-muted/60 ml-1">({totalRows.toLocaleString()} rows)</span>
          </span>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={currentPage <= 1 || loading}
              onClick={() => onPageChange(currentPage - 1)}
              className="p-1 rounded bg-surface hover:bg-surface-hover text-txt-secondary hover:text-white border border-border-sub disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={currentPage >= totalPages || loading}
              onClick={() => onPageChange(currentPage + 1)}
              className="p-1 rounded bg-surface hover:bg-surface-hover text-txt-secondary hover:text-white border border-border-sub disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Records Table View */}
      <div className="flex-1 min-h-0 overflow-auto relative">
        {loading && (
          <div className="absolute inset-0 bg-app-bg/60 backdrop-blur-xs flex items-center justify-center z-10">
            <div className="flex items-center gap-2.5 px-4 py-2 bg-surface border border-border-def rounded-xl shadow-xl text-xs font-medium text-txt-primary">
              <RefreshCw className="w-4 h-4 text-accent animate-spin" />
              <span>Querying verified candles from SQLite...</span>
            </div>
          </div>
        )}

        {rows.length === 0 && !loading ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-8">
            <div className="w-12 h-12 rounded-2xl bg-surface border border-border-sub flex items-center justify-center mb-3">
              <TableIcon className="w-6 h-6 text-txt-muted" />
            </div>
            <p className="text-sm font-semibold text-white">No Candles Found</p>
            <p className="text-xs text-txt-muted mt-1 max-w-sm">
              {searchQuery
                ? `No candles matched the query "${searchQuery}".`
                : 'No historical candles are present for this symbol in this timeframe database.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 bg-surface border-b border-border-def z-5 shadow-xs">
              <tr className="text-[11px] font-mono text-txt-muted uppercase">
                <th className="px-3 py-2 font-semibold text-txt-muted/70 w-12 border-r border-border-sub/30">#</th>
                <th className="px-3 py-2 font-semibold text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Open Time (UTC)
                </th>
                <th className="px-3 py-2 font-semibold text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Open Time (Epoch ms)
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Open
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  High
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Low
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Close
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Tick Volume
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Spread
                </th>
                <th className="px-3 py-2 font-semibold text-txt-secondary border-r border-border-sub/30 whitespace-nowrap">
                  Import ID
                </th>
                <th className="px-3 py-2 font-semibold text-right text-txt-muted w-14">View</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-sub/40 font-mono text-[11px]">
              {rows.map((row, idx) => {
                const rowNumber = (currentPage - 1) * pageSize + idx + 1;
                const openTimeMs = Number(row['open_time_ms']);
                const openVal = Number(row['open']);
                const closeVal = Number(row['close']);
                const highVal = Number(row['high']);
                const lowVal = Number(row['low']);
                const tickVol = row['tick_volume'];
                const spreadVal = row['spread'];
                const importId = String(row['import_id'] ?? '');

                const isBull = closeVal >= openVal;
                const priceColor = isBull ? 'text-emerald-400' : 'text-rose-400';

                return (
                  <tr
                    key={`${openTimeMs}-${idx}`}
                    onClick={() => setSelectedCandle(row)}
                    className="hover:bg-surface-hover/80 transition-colors cursor-pointer group"
                  >
                    <td className="px-3 py-1.5 text-txt-muted/50 border-r border-border-sub/30 whitespace-nowrap">
                      {rowNumber}
                    </td>
                    <td className="px-3 py-1.5 text-slate-200 border-r border-border-sub/30 whitespace-nowrap font-semibold">
                      {Number.isFinite(openTimeMs) ? formatUtcTimestamp(openTimeMs) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-txt-muted border-r border-border-sub/30 whitespace-nowrap">
                      {openTimeMs}
                    </td>
                    <td className="px-3 py-1.5 text-right font-medium text-slate-300 border-r border-border-sub/30 whitespace-nowrap">
                      {Number.isFinite(openVal) ? openVal.toFixed(5) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-medium text-slate-300 border-r border-border-sub/30 whitespace-nowrap">
                      {Number.isFinite(highVal) ? highVal.toFixed(5) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-medium text-slate-300 border-r border-border-sub/30 whitespace-nowrap">
                      {Number.isFinite(lowVal) ? lowVal.toFixed(5) : '—'}
                    </td>
                    <td className={`px-3 py-1.5 text-right font-semibold ${priceColor} border-r border-border-sub/30 whitespace-nowrap`}>
                      {Number.isFinite(closeVal) ? closeVal.toFixed(5) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-slate-300 border-r border-border-sub/30 whitespace-nowrap">
                      {tickVol != null ? Number(tickVol).toLocaleString() : '0'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-slate-400 border-r border-border-sub/30 whitespace-nowrap">
                      {spreadVal != null ? String(spreadVal) : '0'}
                    </td>
                    <td className="px-3 py-1.5 text-txt-muted border-r border-border-sub/30 whitespace-nowrap truncate max-w-[140px]">
                      {importId || '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <span className="text-[10px] text-accent font-sans px-1.5 py-0.5 rounded bg-accent/10 opacity-70 group-hover:opacity-100 transition-opacity">
                        Details
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Record Details Modal */}
      {selectedCandle && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedCandle(null)}
        >
          <div
            className="w-full max-w-lg bg-modal-bg border border-border-def rounded-2xl shadow-2xl p-6 flex flex-col gap-4 text-xs font-mono max-h-[85vh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border-sub shrink-0">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-accent" />
                <span className="font-bold text-white text-sm">Candle Details</span>
                <span className="text-txt-muted">({symbolName} • {timeframeId})</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCandle(null)}
                className="text-txt-muted hover:text-white p-1 rounded-lg hover:bg-surface cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {Object.entries(selectedCandle).map(([key, val]) => {
                let formatted = String(val);
                if (key.includes('time') && typeof val === 'number') {
                  formatted = `${val} (${formatUtcTimestamp(val)})`;
                }
                return (
                  <div key={key} className="flex items-start justify-between gap-4 p-2 rounded-lg bg-surface/60 border border-border-sub/40">
                    <span className="font-semibold text-txt-secondary shrink-0">{key}</span>
                    <span className="text-txt-primary text-right break-all">{formatted}</span>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pt-2 border-t border-border-sub shrink-0">
              <button
                type="button"
                onClick={() => setSelectedCandle(null)}
                className="px-4 py-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover text-white text-xs font-sans font-semibold transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
