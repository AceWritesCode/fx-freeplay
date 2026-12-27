import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Search,
  Server,
  Table as TableIcon,
} from 'lucide-react';
import type {
  DataManagementInspectionResult,
  DataMgmtAccountReport,
  DatabaseTableMeta,
} from '@v2/types/electron';
import type { DbKind, InspectorSelection } from './types';

interface SqliteHierarchyTreeProps {
  inspection: DataManagementInspectionResult | null;
  filteredAccounts: DataMgmtAccountReport[];
  selection: InspectorSelection;
  onSelect: (sel: InspectorSelection) => void;
  expandedDatabases: Record<string, boolean>;
  onToggleDbExpand: (key: string, dbKind: DbKind, accountId?: string, timeframeId?: string) => void;
  expandedAccounts: Record<string, boolean>;
  onToggleAccountExpand: (accountId: string) => void;
  dbTablesMeta: Record<string, DatabaseTableMeta[]>;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  formatBytes: (bytes: number) => string;
}

export const SqliteHierarchyTree: React.FC<SqliteHierarchyTreeProps> = ({
  inspection,
  filteredAccounts,
  selection,
  onSelect,
  expandedDatabases,
  onToggleDbExpand,
  expandedAccounts,
  onToggleAccountExpand,
  dbTablesMeta,
  searchQuery,
  onSearchChange,
  formatBytes,
}) => {
  const environment = inspection?.environment;

  const isSelected = (candidate: InspectorSelection): boolean => {
    if (selection.kind !== candidate.kind) return false;
    if (selection.kind === 'environment' && candidate.kind === 'environment') return true;
    if (selection.kind === 'account' && candidate.kind === 'account') {
      return selection.accountId === candidate.accountId;
    }
    if (selection.kind === 'sources' && candidate.kind === 'sources') {
      return selection.accountId === candidate.accountId;
    }
    if (selection.kind === 'assets' && candidate.kind === 'assets') {
      return selection.accountId === candidate.accountId;
    }
    if (selection.kind === 'partition' && candidate.kind === 'partition') {
      return (
        selection.accountId === candidate.accountId &&
        selection.timeframeId === candidate.timeframeId
      );
    }
    if (selection.kind === 'table' && candidate.kind === 'table') {
      return (
        selection.dbKind === candidate.dbKind &&
        selection.tableName === candidate.tableName &&
        selection.accountId === candidate.accountId &&
        selection.timeframeId === candidate.timeframeId
      );
    }
    if (selection.kind === 'symbol_candles' && candidate.kind === 'symbol_candles') {
      return (
        selection.accountId === candidate.accountId &&
        selection.timeframeId === candidate.timeframeId &&
        selection.symbolId === candidate.symbolId
      );
    }
    return false;
  };

  const envTables = dbTablesMeta['environment'] ?? [];

  return (
    <div className="w-80 shrink-0 border-r border-border-def bg-surface flex flex-col min-h-0 select-none">
      {/* Search Bar */}
      <div className="p-3 border-b border-border-def shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter databases, tables, symbols..."
            className="w-full bg-surface-elevated border border-border-def focus:border-accent rounded-md pl-8 pr-3 py-1.5 text-xs text-txt-primary placeholder:text-txt-muted outline-none"
          />
        </div>
      </div>

      {/* Hierarchy Tree Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4 font-sans text-xs">
        {/* 1. Environment Database */}
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase text-txt-muted px-2 mb-1.5">
            <Server className="w-3 h-3 text-accent" />
            <span>Environment Registry</span>
          </div>

          <div className="space-y-1">
            <div
              className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 transition-colors ${
                isSelected({ kind: 'environment' })
                  ? 'bg-accent/15 border-accent text-white'
                  : 'bg-surface-elevated/60 border-border-def hover:border-border-sub text-txt-secondary'
              }`}
            >
              <button
                type="button"
                onClick={() => onToggleDbExpand('environment', 'environment')}
                className="p-0.5 text-txt-muted hover:text-white cursor-pointer"
                title={expandedDatabases['environment'] ? 'Collapse tables' : 'Expand tables'}
              >
                {expandedDatabases['environment'] ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => onSelect({ kind: 'environment' })}
                className="flex-1 text-left min-w-0 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold truncate">environment.sqlite</span>
                  <span className="text-[10px] font-mono text-txt-muted shrink-0">
                    {environment ? formatBytes(environment.file_size_bytes) : '0 B'}
                  </span>
                </div>
                <div className="text-[10px] text-txt-muted mt-0.5 flex items-center justify-between">
                  <span>Schema v{environment?.schema_version ?? 0}</span>
                  <span className="capitalize">{environment?.integrity_status ?? 'missing'}</span>
                </div>
              </button>
            </div>

            {/* Environment Tables List */}
            {expandedDatabases['environment'] && (
              <div className="pl-5 space-y-0.5 border-l border-border-sub/40 ml-3 mt-1">
                {envTables.length === 0 ? (
                  <div className="text-[11px] text-txt-muted italic px-2 py-1">
                    Loading tables...
                  </div>
                ) : (
                  envTables.map((tbl) => {
                    const sel = isSelected({
                      kind: 'table',
                      dbKind: 'environment',
                      tableName: tbl.name,
                    });
                    return (
                      <button
                        key={tbl.name}
                        type="button"
                        onClick={() =>
                          onSelect({
                            kind: 'table',
                            dbKind: 'environment',
                            tableName: tbl.name,
                          })
                        }
                        className={`w-full text-left text-[11px] flex items-center justify-between px-2 py-1 rounded transition-colors cursor-pointer ${
                          sel
                            ? 'bg-accent/20 text-white font-semibold'
                            : 'text-txt-muted hover:text-txt-primary hover:bg-surface-elevated/50'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 font-mono truncate">
                          <TableIcon className="w-3 h-3 text-accent shrink-0" />
                          <span className="truncate">{tbl.name}</span>
                        </span>
                        <span className="text-[10px] font-mono text-txt-muted shrink-0 ml-1">
                          {tbl.row_count.toLocaleString()}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        {/* 2. Account Databases */}
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase text-txt-muted px-2 mb-1.5">
            <FolderOpen className="w-3 h-3 text-emerald-400" />
            <span>Accounts ({filteredAccounts.length})</span>
          </div>

          {filteredAccounts.length === 0 ? (
            <div className="px-2 py-2 text-[11px] text-txt-muted italic">
              No registered MT5 account databases found.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredAccounts.map((acc) => {
                const isAccExpanded = Boolean(expandedAccounts[acc.account_id]);
                const isAccSel = isSelected({ kind: 'account', accountId: acc.account_id });

                return (
                  <div key={acc.account_id} className="space-y-1">
                    {/* Account Root Node */}
                    <div
                      className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 transition-colors ${
                        isAccSel
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-white'
                          : 'bg-surface-elevated/60 border-border-def hover:border-border-sub text-txt-secondary'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onToggleAccountExpand(acc.account_id)}
                        className="p-0.5 text-txt-muted hover:text-white cursor-pointer"
                        title={isAccExpanded ? 'Collapse account' : 'Expand account'}
                      >
                        {isAccExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelect({ kind: 'account', accountId: acc.account_id })}
                        className="flex-1 text-left min-w-0 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold truncate">{acc.login}</span>
                          <span className="text-[10px] font-mono text-txt-muted shrink-0">
                            {formatBytes(acc.total_size_bytes)}
                          </span>
                        </div>
                        <div className="text-[10px] text-txt-muted truncate">
                          {acc.server} • {acc.total_candles.toLocaleString()} candles
                        </div>
                      </button>
                    </div>

                    {/* Account Databases Children */}
                    {isAccExpanded && (
                      <div className="pl-4 space-y-1.5 border-l border-border-sub/40 ml-3">
                        {/* A. sources.sqlite */}
                        <div>
                          <div
                            className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer ${
                              isSelected({ kind: 'sources', accountId: acc.account_id })
                                ? 'bg-accent/15 border-accent text-white'
                                : 'bg-surface-elevated/40 border-border-sub hover:border-border-def text-txt-secondary'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                onToggleDbExpand(
                                  `sources_${acc.account_id}`,
                                  'sources',
                                  acc.account_id
                                )
                              }
                              className="p-0.5 text-txt-muted hover:text-white cursor-pointer mr-1"
                            >
                              {expandedDatabases[`sources_${acc.account_id}`] ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onSelect({ kind: 'sources', accountId: acc.account_id })
                              }
                              className="flex-1 flex items-center justify-between gap-1 text-left cursor-pointer"
                            >
                              <span className="font-mono font-medium">sources.sqlite</span>
                              <span className="text-[10px] font-mono text-txt-muted">
                                {formatBytes(acc.sources_db.file_size_bytes)}
                              </span>
                            </button>
                          </div>

                          {/* sources.sqlite Tables */}
                          {expandedDatabases[`sources_${acc.account_id}`] && (
                            <div className="pl-4 space-y-0.5 border-l border-border-sub/30 ml-2 mt-1">
                              {(dbTablesMeta[`sources_${acc.account_id}`] ?? []).map((tbl) => {
                                const sel = isSelected({
                                  kind: 'table',
                                  dbKind: 'sources',
                                  tableName: tbl.name,
                                  accountId: acc.account_id,
                                });
                                return (
                                  <button
                                    key={tbl.name}
                                    type="button"
                                    onClick={() =>
                                      onSelect({
                                        kind: 'table',
                                        dbKind: 'sources',
                                        tableName: tbl.name,
                                        accountId: acc.account_id,
                                      })
                                    }
                                    className={`w-full text-left text-[10.5px] flex items-center justify-between px-2 py-0.5 rounded cursor-pointer ${
                                      sel
                                        ? 'bg-accent/20 text-white font-semibold'
                                        : 'text-txt-muted hover:text-txt-primary hover:bg-surface-elevated/40'
                                    }`}
                                  >
                                    <span className="font-mono truncate">{tbl.name}</span>
                                    <span className="font-mono text-[9.5px] text-txt-muted">
                                      {tbl.row_count.toLocaleString()}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* B. assets.sqlite */}
                        <div>
                          <div
                            className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer ${
                              isSelected({ kind: 'assets', accountId: acc.account_id })
                                ? 'bg-accent/15 border-accent text-white'
                                : 'bg-surface-elevated/40 border-border-sub hover:border-border-def text-txt-secondary'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                onToggleDbExpand(
                                  `assets_${acc.account_id}`,
                                  'assets',
                                  acc.account_id
                                )
                              }
                              className="p-0.5 text-txt-muted hover:text-white cursor-pointer mr-1"
                            >
                              {expandedDatabases[`assets_${acc.account_id}`] ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onSelect({ kind: 'assets', accountId: acc.account_id })
                              }
                              className="flex-1 flex items-center justify-between gap-1 text-left cursor-pointer"
                            >
                              <span className="font-mono font-medium">assets.sqlite</span>
                              <span className="text-[10px] font-mono text-txt-muted">
                                {acc.assets_db.symbol_count} syms •{' '}
                                {formatBytes(acc.assets_db.file_size_bytes)}
                              </span>
                            </button>
                          </div>

                          {/* assets.sqlite Tables */}
                          {expandedDatabases[`assets_${acc.account_id}`] && (
                            <div className="pl-4 space-y-0.5 border-l border-border-sub/30 ml-2 mt-1">
                              {(dbTablesMeta[`assets_${acc.account_id}`] ?? []).map((tbl) => {
                                const sel = isSelected({
                                  kind: 'table',
                                  dbKind: 'assets',
                                  tableName: tbl.name,
                                  accountId: acc.account_id,
                                });
                                return (
                                  <button
                                    key={tbl.name}
                                    type="button"
                                    onClick={() =>
                                      onSelect({
                                        kind: 'table',
                                        dbKind: 'assets',
                                        tableName: tbl.name,
                                        accountId: acc.account_id,
                                      })
                                    }
                                    className={`w-full text-left text-[10.5px] flex items-center justify-between px-2 py-0.5 rounded cursor-pointer ${
                                      sel
                                        ? 'bg-accent/20 text-white font-semibold'
                                        : 'text-txt-muted hover:text-txt-primary hover:bg-surface-elevated/40'
                                    }`}
                                  >
                                    <span className="font-mono truncate">{tbl.name}</span>
                                    <span className="font-mono text-[9.5px] text-txt-muted">
                                      {tbl.row_count.toLocaleString()}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* C. OHLCV Timeframe Databases */}
                        <div className="space-y-1 pt-1">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-txt-muted px-1">
                            OHLCV Databases ({acc.ohlcv_partitions.length})
                          </div>
                          {acc.ohlcv_partitions.map((part) => {
                            const partKey = `ohlcv_${acc.account_id}_${part.timeframe_id}`;
                            const isPartExpanded = Boolean(expandedDatabases[partKey]);
                            const isPartSel = isSelected({
                              kind: 'partition',
                              accountId: acc.account_id,
                              timeframeId: part.timeframe_id,
                            });

                            return (
                              <div key={part.timeframe_id}>
                                <div
                                  className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer ${
                                    isPartSel
                                      ? 'bg-accent/15 border-accent text-white'
                                      : 'bg-surface-elevated/40 border-border-sub hover:border-border-def text-txt-secondary'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onToggleDbExpand(
                                        partKey,
                                        'ohlcv',
                                        acc.account_id,
                                        part.timeframe_id
                                      )
                                    }
                                    className="p-0.5 text-txt-muted hover:text-white cursor-pointer mr-1"
                                  >
                                    {isPartExpanded ? (
                                      <ChevronDown className="w-3 h-3" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onSelect({
                                        kind: 'partition',
                                        accountId: acc.account_id,
                                        timeframeId: part.timeframe_id,
                                      })
                                    }
                                    className="flex-1 flex items-center justify-between gap-1 text-left cursor-pointer"
                                  >
                                    <span className="font-mono font-semibold">
                                      OHLCV/{part.timeframe_id}.sqlite
                                    </span>
                                    <span className="text-[10px] font-mono text-txt-muted">
                                      {part.candle_count.toLocaleString()} •{' '}
                                      {formatBytes(part.file_size_bytes)}
                                    </span>
                                  </button>
                                </div>

                                {/* Partitions Children: Symbols & Tables */}
                                {isPartExpanded && (
                                  <div className="pl-4 space-y-1 border-l border-border-sub/30 ml-2 mt-1">
                                    {/* Symbols in this timeframe database */}
                                    <div className="text-[9.5px] uppercase tracking-wider text-txt-muted px-1 font-semibold">
                                      Symbols ({part.symbols.length})
                                    </div>
                                    {part.symbols.map((sym) => {
                                      const isSymSel = isSelected({
                                        kind: 'symbol_candles',
                                        accountId: acc.account_id,
                                        timeframeId: part.timeframe_id,
                                        symbolId: sym.symbol_id,
                                        symbolName: sym.symbol_name,
                                      });
                                      return (
                                        <button
                                          key={sym.symbol_id}
                                          type="button"
                                          onClick={() =>
                                            onSelect({
                                              kind: 'symbol_candles',
                                              accountId: acc.account_id,
                                              timeframeId: part.timeframe_id,
                                              symbolId: sym.symbol_id,
                                              symbolName: sym.symbol_name,
                                            })
                                          }
                                          className={`w-full text-left text-[10.5px] flex items-center justify-between px-2 py-0.5 rounded cursor-pointer ${
                                            isSymSel
                                              ? 'bg-accent/25 text-white font-semibold'
                                              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-elevated/40'
                                          }`}
                                        >
                                          <span className="font-mono truncate text-slate-200">
                                            {sym.symbol_name}
                                          </span>
                                          <span className="font-mono text-[9.5px] text-emerald-300">
                                            {sym.candle_count.toLocaleString()}
                                          </span>
                                        </button>
                                      );
                                    })}

                                    {/* Tables in this partition database */}
                                    <div className="text-[9.5px] uppercase tracking-wider text-txt-muted px-1 font-semibold pt-1">
                                      Tables
                                    </div>
                                    {(dbTablesMeta[partKey] ?? []).map((tbl) => {
                                      const sel = isSelected({
                                        kind: 'table',
                                        dbKind: 'ohlcv',
                                        tableName: tbl.name,
                                        accountId: acc.account_id,
                                        timeframeId: part.timeframe_id,
                                      });
                                      return (
                                        <button
                                          key={tbl.name}
                                          type="button"
                                          onClick={() =>
                                            onSelect({
                                              kind: 'table',
                                              dbKind: 'ohlcv',
                                              tableName: tbl.name,
                                              accountId: acc.account_id,
                                              timeframeId: part.timeframe_id,
                                            })
                                          }
                                          className={`w-full text-left text-[10.5px] flex items-center justify-between px-2 py-0.5 rounded cursor-pointer ${
                                            sel
                                              ? 'bg-accent/20 text-white font-semibold'
                                              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-elevated/40'
                                          }`}
                                        >
                                          <span className="flex items-center gap-1 font-mono truncate">
                                            <TableIcon className="w-2.5 h-2.5 text-accent" />
                                            <span>{tbl.name}</span>
                                          </span>
                                          <span className="font-mono text-[9.5px] text-txt-muted">
                                            {tbl.row_count.toLocaleString()}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
