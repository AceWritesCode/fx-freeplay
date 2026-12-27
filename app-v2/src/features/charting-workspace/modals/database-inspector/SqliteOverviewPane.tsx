import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Database,
  FolderOpen,
  Layers,
  RefreshCw,
  Table as TableIcon,
  Trash2,
} from 'lucide-react';
import type {
  DataManagementInspectionResult,
  DataMgmtAccountReport,
  DatabaseTableMeta,
} from '@v2/types/electron';
import type { DbKind, InspectorSelection } from './types';
import { formatUtcTimestamp } from '../../import/importWizardLogic';

interface SqliteOverviewPaneProps {
  selection: InspectorSelection;
  inspection: DataManagementInspectionResult | null;
  selectedAccount?: DataMgmtAccountReport;
  selectedDbTables?: DatabaseTableMeta[];
  loadingTables: boolean;
  onSelect: (sel: InspectorSelection) => void;
  onRequestDeleteTimeframe: (accountId: string, accountLabel: string, timeframeId: string, candleCount: number) => void;
  onRequestDeleteSymbol: (accountId: string, accountLabel: string, symbolName: string, totalCandles: number, timeframes: string[]) => void;
  onRequestDeleteAccount: (accountId: string, accountLabel: string, totalCandles: number, databaseCount: number) => void;
  onRequestFactoryReset: () => void;
  onOpenFolder?: () => void;
  onRefresh?: () => void;
  formatBytes: (bytes: number) => string;
}

export const SqliteOverviewPane: React.FC<SqliteOverviewPaneProps> = ({
  selection,
  inspection,
  selectedAccount,
  selectedDbTables = [],
  loadingTables,
  onSelect,
  onRequestDeleteTimeframe,
  onRequestDeleteSymbol,
  onRequestDeleteAccount,
  onRequestFactoryReset,
  onOpenFolder,
  formatBytes,
}) => {
  const totals = inspection?.totals;

  // Render for Environment DB
  if (selection.kind === 'environment') {
    const env = inspection?.environment;
    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-6 select-none text-txt-secondary">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold text-white font-mono">environment.sqlite</span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold font-mono">
                {env?.integrity_status === 'ok' ? 'Integrity Verified' : 'Environment DB'}
              </span>
            </div>
            <p className="text-xs text-txt-muted mt-1 font-mono truncate max-w-2xl">
              {env?.db_path || 'Shared system database for accounts, terminals, migrations, and layout configurations'}
            </p>
          </div>
          {onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-surface border border-border-def hover:bg-surface-hover text-txt-secondary hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <FolderOpen className="w-3.5 h-3.5 text-accent" />
              <span>Open Data Folder</span>
            </button>
          )}
        </div>

        {/* Top Metric Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">File Size</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">{formatBytes(env?.file_size_bytes ?? 0)}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">SQLite database file</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Schema Version</div>
            <div className="text-xl font-bold text-accent mt-1 font-mono">v{env?.schema_version ?? 1}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">PRAGMA user_version</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Accounts</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">{totals?.account_count ?? 0}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">{totals?.database_count ?? 0} total database files</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Stored Candles</div>
            <div className="text-xl font-bold text-emerald-400 mt-1 font-mono">
              {(totals?.total_candles ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">Across all accounts &amp; timeframes</div>
          </div>
        </div>

        {/* Tables in environment.sqlite */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <TableIcon className="w-4 h-4 text-emerald-400" />
              <span>Tables in environment.sqlite ({selectedDbTables.length})</span>
            </h2>
            {loadingTables && (
              <div className="flex items-center gap-1.5 text-xs text-txt-muted font-mono">
                <RefreshCw className="w-3 h-3 text-accent animate-spin" />
                <span>Scanning tables...</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {selectedDbTables.map((tbl) => (
              <div
                key={tbl.name}
                onClick={() =>
                  onSelect({
                    kind: 'table',
                    dbKind: 'environment',
                    tableName: tbl.name,
                  })
                }
                className="p-3.5 rounded-xl bg-surface/50 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group flex items-start justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <TableIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="font-mono font-bold text-white text-xs truncate group-hover:text-accent transition-colors">
                      {tbl.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-txt-muted font-mono mt-1.5 flex items-center gap-2.5">
                    <span className="text-slate-300">{tbl.row_count.toLocaleString()} rows</span>
                    <span className="text-txt-muted/40">•</span>
                    <span>{tbl.columns.length} columns</span>
                    {tbl.indexes.length > 0 && (
                      <>
                        <span className="text-txt-muted/40">•</span>
                        <span>{tbl.indexes.length} index(es)</span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="px-2.5 py-1 rounded bg-surface-elevated group-hover:bg-accent text-[11px] font-sans font-semibold text-txt-secondary group-hover:text-white transition-colors shrink-0 flex items-center gap-1"
                >
                  <span>Browse</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Global Danger Zone: Factory Reset */}
        <div className="pt-4 border-t border-border-sub">
          <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-rose-300 font-bold text-sm">
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                <span>Danger Zone: Factory Reset</span>
              </div>
              <p className="text-xs text-txt-muted mt-1 max-w-xl leading-relaxed">
                Permanently wipes all accounts, terminals, SQLite market datasets, and chart history.
                UI settings and license registrations remain preserved.
              </p>
            </div>
            <button
              type="button"
              onClick={onRequestFactoryReset}
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-lg transition-colors cursor-pointer shrink-0"
            >
              Factory Reset...
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Render for an Account overview
  if (selection.kind === 'account' && selectedAccount) {
    const accountLabel = `${selectedAccount.company} — ${selectedAccount.login}`;
    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-6 select-none text-txt-secondary">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold text-white font-mono">{accountLabel}</span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-accent/15 text-accent border border-accent/30 font-semibold font-mono">
                {selectedAccount.server}
              </span>
            </div>
            <div className="text-xs text-txt-muted mt-1 font-mono truncate max-w-2xl">
              Folder: {selectedAccount.account_folder} ({selectedAccount.account_id})
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onRequestDeleteAccount(
                selectedAccount.account_id,
                accountLabel,
                selectedAccount.total_candles,
                selectedAccount.database_count
              )
            }
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Account</span>
          </button>
        </div>

        {/* Account Metric Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Storage</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">{formatBytes(selectedAccount.total_size_bytes)}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">{selectedAccount.database_count} SQLite DBs</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Candles</div>
            <div className="text-xl font-bold text-emerald-400 mt-1 font-mono">
              {selectedAccount.total_candles.toLocaleString()}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">Across {selectedAccount.symbol_datasets.length} symbols</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Currency &amp; Leverage</div>
            <div className="text-xl font-bold text-accent mt-1 font-mono">
              {selectedAccount.currency} • 1:{selectedAccount.leverage}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">Trade mode: {selectedAccount.trade_mode || 'Real'}</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Timeframe DBs</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">
              {selectedAccount.ohlcv_partitions.length} partitions
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">sources.sqlite + assets.sqlite</div>
          </div>
        </div>

        {/* Databases in Account */}
        <div className="space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Database className="w-4 h-4 text-accent" />
            <span>Databases in Account ({2 + selectedAccount.ohlcv_partitions.length})</span>
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* sources.sqlite */}
            <div
              onClick={() => onSelect({ kind: 'sources', accountId: selectedAccount.account_id })}
              className="p-3.5 rounded-xl bg-surface/50 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-xs text-white group-hover:text-accent">sources.sqlite</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-elevated font-mono text-txt-muted">
                  {formatBytes(selectedAccount.sources_db.file_size_bytes)}
                </span>
              </div>
              <p className="text-[11px] text-txt-muted mt-1">Data sources, import runs, account metadata</p>
            </div>

            {/* assets.sqlite */}
            <div
              onClick={() => onSelect({ kind: 'assets', accountId: selectedAccount.account_id })}
              className="p-3.5 rounded-xl bg-surface/50 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-xs text-white group-hover:text-accent">assets.sqlite</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-elevated font-mono text-txt-muted">
                  {formatBytes(selectedAccount.assets_db.file_size_bytes)}
                </span>
              </div>
              <p className="text-[11px] text-txt-muted mt-1">Broker symbol catalog, tick rules, leverage specifications</p>
            </div>

            {/* OHLCV Partitions */}
            {selectedAccount.ohlcv_partitions.map((part) => (
              <div
                key={part.timeframe_id}
                onClick={() =>
                  onSelect({
                    kind: 'partition',
                    accountId: selectedAccount.account_id,
                    timeframeId: part.timeframe_id,
                  })
                }
                className="p-3.5 rounded-xl bg-surface/50 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-mono">
                    <span className="font-bold text-xs text-white group-hover:text-accent">OHLCV / {part.timeframe_id}</span>
                  </div>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-elevated font-mono text-txt-muted">
                    {formatBytes(part.file_size_bytes)}
                  </span>
                </div>
                <div className="text-[11px] text-emerald-400 font-mono mt-1">
                  {part.candle_count.toLocaleString()} candles • {part.symbols.length} symbol(s)
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* All Symbols in this Account */}
        <div className="space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <span>Market Symbols in Account ({selectedAccount.symbol_datasets.length})</span>
          </h2>

          <div className="border border-border-sub rounded-xl overflow-hidden bg-surface/40">
            <table className="w-full border-collapse text-left text-xs font-mono">
              <thead className="bg-surface/80 border-b border-border-sub text-[11px] text-txt-muted uppercase">
                <tr>
                  <th className="px-4 py-2 font-semibold">Symbol</th>
                  <th className="px-4 py-2 font-semibold text-right">Total Candles</th>
                  <th className="px-4 py-2 font-semibold">Timeframes</th>
                  <th className="px-4 py-2 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-sub/50">
                {selectedAccount.symbol_datasets.map((sym) => (
                  <tr key={sym.symbol_name} className="hover:bg-surface-hover/60 transition-colors">
                    <td className="px-4 py-2.5 font-bold text-white">{sym.symbol_name}</td>
                    <td className="px-4 py-2.5 text-right text-emerald-400 font-semibold">
                      {sym.total_candles.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {sym.timeframes.map((tf) => (
                          <button
                            key={tf}
                            type="button"
                            onClick={() => {
                              const matchSymbol = selectedAccount.ohlcv_partitions
                                .find((p) => p.timeframe_id === tf)
                                ?.symbols.find((s) => s.symbol_name === sym.symbol_name);
                              onSelect({
                                kind: 'symbol_candles',
                                accountId: selectedAccount.account_id,
                                timeframeId: tf,
                                symbolId: matchSymbol?.symbol_id || sym.symbol_name,
                                symbolName: sym.symbol_name,
                              });
                            }}
                            className="px-2 py-0.5 rounded bg-accent/15 text-accent hover:bg-accent hover:text-white border border-accent/30 text-[10px] font-semibold transition-colors cursor-pointer"
                            title={`Inspect ${sym.symbol_name} ${tf} candles`}
                          >
                            {tf}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          onRequestDeleteSymbol(
                            selectedAccount.account_id,
                            accountLabel,
                            sym.symbol_name,
                            sym.total_candles,
                            sym.timeframes
                          )
                        }
                        className="px-2 py-1 rounded border border-border-sub text-txt-muted hover:text-rose-400 hover:border-rose-500/40 text-[11px] font-sans transition-colors cursor-pointer inline-flex items-center gap-1"
                        title={`Delete ${sym.symbol_name} from all timeframes`}
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // Render for an OHLCV partition overview (e.g. OHLCV/1m.sqlite)
  if (selection.kind === 'partition' && selectedAccount) {
    const partition = selectedAccount.ohlcv_partitions.find((p) => p.timeframe_id === selection.timeframeId);
    const accountLabel = `${selectedAccount.company} — ${selectedAccount.login}`;

    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-6 select-none text-txt-secondary">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold text-white font-mono">OHLCV / {selection.timeframeId}.sqlite</span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-accent/15 text-accent border border-accent/30 font-semibold font-mono">
                {partition?.candle_count.toLocaleString() ?? 0} total candles
              </span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold font-mono">
                {partition?.integrity_status === 'ok' ? 'Integrity Verified' : 'Partition DB'}
              </span>
            </div>
            <p className="text-xs text-txt-muted mt-1 font-mono truncate max-w-2xl">
              Account: {accountLabel} • Timeframe partition: {selection.timeframeId}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onSelect({
                  kind: 'table',
                  dbKind: 'ohlcv',
                  tableName: 'ohlcv_candles',
                  accountId: selectedAccount.account_id,
                  timeframeId: selection.timeframeId,
                })
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-def bg-surface hover:bg-surface-hover text-txt-secondary hover:text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <TableIcon className="w-3.5 h-3.5 text-accent" />
              <span>Raw Table</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onRequestDeleteTimeframe(
                  selectedAccount.account_id,
                  accountLabel,
                  selection.timeframeId,
                  partition?.candle_count ?? 0
                )
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold transition-colors cursor-pointer shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Partition</span>
            </button>
          </div>
        </div>

        {/* Partition Metric Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">File Size</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">
              {formatBytes(partition?.file_size_bytes ?? 0)}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">SQLite database + WAL</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Symbols in Partition</div>
            <div className="text-xl font-bold text-accent mt-1 font-mono">{partition?.symbols.length ?? 0} symbols</div>
            <div className="text-[11px] text-txt-muted mt-0.5">Partitioned by symbol_id</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Candles</div>
            <div className="text-xl font-bold text-emerald-400 mt-1 font-mono">
              {(partition?.candle_count ?? 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">Verified closed bars</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Schema Version</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">v{partition?.schema_version ?? 1}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">PRAGMA user_version</div>
          </div>
        </div>

        {/* Symbols in this partition */}
        <div className="space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <span>Symbols in {selection.timeframeId}.sqlite ({partition?.symbols.length ?? 0})</span>
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {partition?.symbols.map((sym) => (
              <div
                key={sym.symbol_id}
                onClick={() =>
                  onSelect({
                    kind: 'symbol_candles',
                    accountId: selectedAccount.account_id,
                    timeframeId: selection.timeframeId,
                    symbolId: sym.symbol_id,
                    symbolName: sym.symbol_name,
                  })
                }
                className="p-4 rounded-xl bg-surface/60 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold font-mono text-sm text-white group-hover:text-accent transition-colors">
                        {sym.symbol_name}
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        {sym.candle_count.toLocaleString()} bars
                      </span>
                    </div>
                    <div className="text-[11px] text-txt-muted font-mono mt-1">ID: {sym.symbol_id}</div>
                  </div>

                  <button
                    type="button"
                    className="px-3 py-1 rounded bg-accent/15 group-hover:bg-accent text-accent group-hover:text-white border border-accent/30 text-xs font-semibold transition-colors flex items-center gap-1 shrink-0"
                  >
                    <span>Browse</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>

                <div className="pt-2 border-t border-border-sub/50 text-[11px] font-mono text-txt-muted flex items-center justify-between">
                  <span>Coverage:</span>
                  <span className="text-slate-300 truncate">
                    {sym.earliest_ms ? formatUtcTimestamp(sym.earliest_ms) : '—'} →{' '}
                    {sym.latest_ms ? formatUtcTimestamp(sym.latest_ms) : '—'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Tables in this partition */}
        <div className="space-y-3 pt-2">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <TableIcon className="w-4 h-4 text-emerald-400" />
            <span>Tables in {selection.timeframeId}.sqlite ({selectedDbTables.length})</span>
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {selectedDbTables.map((tbl) => (
              <div
                key={tbl.name}
                onClick={() =>
                  onSelect({
                    kind: 'table',
                    dbKind: 'ohlcv',
                    tableName: tbl.name,
                    accountId: selectedAccount.account_id,
                    timeframeId: selection.timeframeId,
                  })
                }
                className="p-3 rounded-xl bg-surface/40 border border-border-sub/50 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group flex items-center justify-between"
              >
                <div>
                  <span className="font-mono font-bold text-xs text-white group-hover:text-accent">
                    {tbl.name}
                  </span>
                  <div className="text-[11px] font-mono text-txt-muted mt-0.5">
                    {tbl.row_count.toLocaleString()} rows • {tbl.columns.length} columns
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-txt-muted group-hover:text-accent" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Render for sources.sqlite or assets.sqlite
  if ((selection.kind === 'sources' || selection.kind === 'assets') && selectedAccount) {
    const isSources = selection.kind === 'sources';
    const dbInfo = isSources ? selectedAccount.sources_db : selectedAccount.assets_db;
    const dbName = isSources ? 'sources.sqlite' : 'assets.sqlite';

    return (
      <div className="flex-1 overflow-y-auto p-6 space-y-6 select-none text-txt-secondary">
        {/* Header */}
        <div>
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold text-white font-mono">{dbName}</span>
            <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold font-mono">
              {dbInfo.integrity_status === 'ok' ? 'Integrity Verified' : 'Account DB'}
            </span>
          </div>
          <p className="text-xs text-txt-muted mt-1 font-mono truncate max-w-2xl">
            Account: {selectedAccount.company} — {selectedAccount.login} • Path: {dbInfo.db_path}
          </p>
        </div>

        {/* Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">File Size</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">{formatBytes(dbInfo.file_size_bytes)}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">SQLite database + WAL</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Schema Version</div>
            <div className="text-xl font-bold text-accent mt-1 font-mono">v{dbInfo.schema_version}</div>
            <div className="text-[11px] text-txt-muted mt-0.5">PRAGMA user_version</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Tables</div>
            <div className="text-xl font-bold text-white mt-1 font-mono">{selectedDbTables.length} tables</div>
            <div className="text-[11px] text-txt-muted mt-0.5">Fully indexed catalogs</div>
          </div>
          <div className="p-4 rounded-xl bg-surface/70 border border-border-sub/60">
            <div className="text-[11px] font-semibold text-txt-muted uppercase tracking-wider">Total Records</div>
            <div className="text-xl font-bold text-emerald-400 mt-1 font-mono">
              {selectedDbTables.reduce((acc, t) => acc + t.row_count, 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-txt-muted mt-0.5">Across all tables</div>
          </div>
        </div>

        {/* Tables */}
        <div className="space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <TableIcon className="w-4 h-4 text-emerald-400" />
            <span>Tables in {dbName} ({selectedDbTables.length})</span>
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {selectedDbTables.map((tbl) => (
              <div
                key={tbl.name}
                onClick={() =>
                  onSelect({
                    kind: 'table',
                    dbKind: selection.kind as DbKind,
                    tableName: tbl.name,
                    accountId: selectedAccount.account_id,
                  })
                }
                className="p-3.5 rounded-xl bg-surface/50 border border-border-sub/60 hover:border-accent/40 hover:bg-surface-hover transition-all cursor-pointer group flex items-start justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <TableIcon className="w-3.5 h-3.5 text-accent shrink-0" />
                    <span className="font-mono font-bold text-white text-xs truncate group-hover:text-accent transition-colors">
                      {tbl.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-txt-muted font-mono mt-1.5 flex items-center gap-2.5">
                    <span className="text-slate-300">{tbl.row_count.toLocaleString()} rows</span>
                    <span className="text-txt-muted/40">•</span>
                    <span>{tbl.columns.length} columns</span>
                    {tbl.indexes.length > 0 && (
                      <>
                        <span className="text-txt-muted/40">•</span>
                        <span>{tbl.indexes.length} index(es)</span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="px-2.5 py-1 rounded bg-surface-elevated group-hover:bg-accent text-[11px] font-sans font-semibold text-txt-secondary group-hover:text-white transition-colors shrink-0 flex items-center gap-1"
                >
                  <span>Browse</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center text-center p-8 text-txt-muted">
      Select a database, table, or symbol from the left hierarchy to inspect.
    </div>
  );
};
