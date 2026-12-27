import React, { useState } from 'react';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Database,
  Eye,
  Key,
  Layers,
  RefreshCw,
  Search,
  Table as TableIcon,
  X,
} from 'lucide-react';
import type {
  DatabaseTableMeta,
  QueryTableRecordsResult,
} from '@v2/types/electron';

interface SqliteTableInspectorProps {
  tableMeta?: DatabaseTableMeta | null;
  recordsResult: QueryTableRecordsResult | null;
  loading: boolean;
  dbTitle: string;
  tableName: string;
  currentPage: number;
  pageSize: number;
  searchQuery: string;
  sortColumn?: string;
  sortDir: 'asc' | 'desc';
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onSearchChange: (search: string) => void;
  onSortChange: (column: string) => void;
  onRefresh: () => void;
}

export const SqliteTableInspector: React.FC<SqliteTableInspectorProps> = ({
  tableMeta,
  recordsResult,
  loading,
  dbTitle,
  tableName,
  currentPage,
  pageSize,
  searchQuery,
  sortColumn,
  sortDir,
  onPageChange,
  onPageSizeChange,
  onSearchChange,
  onSortChange,
  onRefresh,
}) => {
  const [activeTab, setActiveTab] = useState<'data' | 'schema'>('data');
  const [selectedRecord, setSelectedRecord] = useState<Record<string, unknown> | null>(null);

  const totalRows = recordsResult?.total_rows ?? tableMeta?.row_count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const columns = recordsResult?.columns ?? tableMeta?.columns ?? [];
  const rows = recordsResult?.rows ?? [];

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-modal-bg text-txt-secondary">
      {/* Table Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5 border-b border-border-def bg-surface/50 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <TableIcon className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-base font-bold text-txt-primary font-mono truncate">
              {tableName}
            </h2>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30 shrink-0">
              {totalRows.toLocaleString()} rows
            </span>
          </div>
          <p className="text-xs text-txt-muted mt-0.5 truncate font-mono">
            {dbTitle}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Sub-tabs */}
          <div className="flex items-center rounded-lg bg-surface-elevated p-0.5 border border-border-def text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('data')}
              className={`px-3 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                activeTab === 'data'
                  ? 'bg-accent text-white shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary'
              }`}
            >
              Data Records
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('schema')}
              className={`px-3 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                activeTab === 'schema'
                  ? 'bg-accent text-white shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary'
              }`}
            >
              Schema &amp; Structure
            </button>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="p-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover border border-border-def text-txt-muted hover:text-txt-primary transition-colors cursor-pointer disabled:opacity-50"
            title="Refresh Table Data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Main Tab Content */}
      {activeTab === 'data' ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Search & Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 border-b border-border-def/60 bg-surface/30 shrink-0">
            <div className="relative w-72 max-w-full">
              <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search across records..."
                className="w-full bg-surface-elevated border border-border-def focus:border-accent rounded-md pl-8 pr-3 py-1 text-xs text-txt-primary placeholder:text-txt-muted outline-none"
              />
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-txt-muted">Page Size:</span>
              <select
                value={pageSize}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
                className="bg-surface-elevated border border-border-def rounded px-2 py-1 text-xs text-txt-primary outline-none cursor-pointer"
              >
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
              </select>
            </div>
          </div>

          {/* Records Table Viewport */}
          <div className="flex-1 overflow-auto">
            {loading ? (
              <div className="h-64 flex flex-col items-center justify-center gap-2 text-txt-muted">
                <RefreshCw className="w-5 h-5 animate-spin text-accent" />
                <span className="text-xs">Querying database records...</span>
              </div>
            ) : rows.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center gap-1 text-txt-muted">
                <Database className="w-8 h-8 text-txt-muted/50 mb-1" />
                <p className="text-xs font-semibold text-slate-300">No records found</p>
                <p className="text-[11px] text-txt-muted">
                  {searchQuery ? 'Try a different search query' : 'This table is currently empty'}
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-surface border-b border-border-def select-none">
                  <tr>
                    <th className="px-3 py-2 text-[10px] font-mono text-txt-muted w-10 text-center border-r border-border-sub/40">
                      #
                    </th>
                    {columns.map((col) => {
                      const isSorted = sortColumn === col.name;
                      return (
                        <th
                          key={col.name}
                          onClick={() => onSortChange(col.name)}
                          className="px-3 py-2 text-[11px] font-mono font-semibold text-txt-secondary hover:text-white cursor-pointer transition-colors border-r border-border-sub/30 whitespace-nowrap"
                        >
                          <div className="flex items-center gap-1.5 justify-between">
                            <span className="flex items-center gap-1">
                              {col.pk > 0 && <Key className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
                              <span>{col.name}</span>
                            </span>
                            <span className="flex items-center gap-0.5">
                              {isSorted && (
                                <span className="text-[9px] text-accent font-bold">
                                  {sortDir === 'asc' ? '▲' : '▼'}
                                </span>
                              )}
                              <ArrowUpDown
                                className={`w-3 h-3 transition-opacity ${
                                  isSorted ? 'text-accent opacity-100' : 'opacity-30'
                                }`}
                              />
                            </span>
                          </div>
                        </th>
                      );
                    })}
                    <th className="px-3 py-2 text-[10px] font-mono text-txt-muted text-right w-12">
                      View
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-sub/50 font-mono text-[11px]">
                  {rows.map((row, idx) => {
                    const rowNumber = (currentPage - 1) * pageSize + idx + 1;
                    return (
                      <tr
                        key={idx}
                        onClick={() => setSelectedRecord(row)}
                        className="hover:bg-surface-elevated/60 cursor-pointer transition-colors"
                      >
                        <td className="px-3 py-1.5 text-txt-muted text-center border-r border-border-sub/30">
                          {rowNumber}
                        </td>
                        {columns.map((col) => {
                          const val = row[col.name];
                          const strVal =
                            val === null || val === undefined
                              ? 'NULL'
                              : typeof val === 'object'
                              ? JSON.stringify(val)
                              : String(val);
                          const isNull = val === null || val === undefined;

                          return (
                            <td
                              key={col.name}
                              className={`px-3 py-1.5 border-r border-border-sub/30 truncate max-w-xs ${
                                isNull ? 'text-txt-muted/50 italic' : 'text-slate-200'
                              }`}
                              title={strVal}
                            >
                              {strVal}
                            </td>
                          );
                        })}
                        <td className="px-3 py-1.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedRecord(row);
                            }}
                            className="p-1 text-txt-muted hover:text-white rounded hover:bg-surface-elevated"
                            title="Inspect Record"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 border-t border-border-def bg-surface/50 text-xs shrink-0 select-none">
            <div className="text-txt-muted text-[11px] font-mono">
              Showing {rows.length > 0 ? (currentPage - 1) * pageSize + 1 : 0}–
              {Math.min(currentPage * pageSize, totalRows)} of {totalRows.toLocaleString()} records
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={currentPage <= 1 || loading}
                onClick={() => onPageChange(1)}
                className="p-1 rounded bg-surface-elevated hover:bg-surface-hover border border-border-def disabled:opacity-40 disabled:cursor-not-allowed text-txt-secondary hover:text-white cursor-pointer"
                title="First Page"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={currentPage <= 1 || loading}
                onClick={() => onPageChange(currentPage - 1)}
                className="p-1 rounded bg-surface-elevated hover:bg-surface-hover border border-border-def disabled:opacity-40 disabled:cursor-not-allowed text-txt-secondary hover:text-white cursor-pointer"
                title="Previous Page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>

              <span className="px-2 text-txt-muted font-mono text-[11px]">
                Page {currentPage} of {totalPages}
              </span>

              <button
                type="button"
                disabled={currentPage >= totalPages || loading}
                onClick={() => onPageChange(currentPage + 1)}
                className="p-1 rounded bg-surface-elevated hover:bg-surface-hover border border-border-def disabled:opacity-40 disabled:cursor-not-allowed text-txt-secondary hover:text-white cursor-pointer"
                title="Next Page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={currentPage >= totalPages || loading}
                onClick={() => onPageChange(totalPages)}
                className="p-1 rounded bg-surface-elevated hover:bg-surface-hover border border-border-def disabled:opacity-40 disabled:cursor-not-allowed text-txt-secondary hover:text-white cursor-pointer"
                title="Last Page"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Schema & Structure Tab */
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Columns Section */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-txt-muted flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-accent" />
              <span>Table Columns ({columns.length})</span>
            </h3>
            <div className="border border-border-def rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-surface text-txt-muted border-b border-border-def">
                  <tr>
                    <th className="px-3 py-2">Column Name</th>
                    <th className="px-3 py-2">Data Type</th>
                    <th className="px-3 py-2">Primary Key</th>
                    <th className="px-3 py-2">Not Null</th>
                    <th className="px-3 py-2">Default Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-sub">
                  {columns.map((col) => (
                    <tr key={col.name} className="hover:bg-surface/50">
                      <td className="px-3 py-2 font-semibold text-white flex items-center gap-1.5">
                        {col.pk > 0 && <Key className="w-3 h-3 text-amber-400 shrink-0" />}
                        <span>{col.name}</span>
                      </td>
                      <td className="px-3 py-2 text-indigo-300 font-semibold">{col.type || 'ANY'}</td>
                      <td className="px-3 py-2">
                        {col.pk > 0 ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-bold border border-amber-500/30">
                            PK ({col.pk})
                          </span>
                        ) : (
                          <span className="text-txt-muted text-[10px]">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {col.notnull ? (
                          <span className="text-emerald-400 font-bold">YES</span>
                        ) : (
                          <span className="text-txt-muted">NO</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-txt-muted">
                        {col.dflt_value !== null && col.dflt_value !== undefined ? (
                          <span>{String(col.dflt_value)}</span>
                        ) : (
                          <span className="italic opacity-50">NULL</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Indexes Section */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-txt-muted flex items-center gap-1.5">
              <Key className="w-3.5 h-3.5 text-amber-400" />
              <span>Indexes ({tableMeta?.indexes.length ?? 0})</span>
            </h3>
            {(!tableMeta?.indexes || tableMeta.indexes.length === 0) ? (
              <div className="text-xs text-txt-muted italic bg-surface border border-border-def rounded-lg p-3">
                No explicit secondary indexes defined for this table.
              </div>
            ) : (
              <div className="border border-border-def rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-surface text-txt-muted border-b border-border-def">
                    <tr>
                      <th className="px-3 py-2">Index Name</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Indexed Columns</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-sub">
                    {tableMeta.indexes.map((idx) => (
                      <tr key={idx.name} className="hover:bg-surface/50">
                        <td className="px-3 py-2 font-semibold text-white">{idx.name}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              idx.unique
                                ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                                : 'bg-surface-elevated text-txt-muted border border-border-def'
                            }`}
                          >
                            {idx.unique ? 'UNIQUE' : 'INDEX'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-emerald-300 font-semibold">
                          {idx.columns.join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Foreign Keys Section */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-txt-muted flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              <span>Foreign Keys ({tableMeta?.foreign_keys.length ?? 0})</span>
            </h3>
            {(!tableMeta?.foreign_keys || tableMeta.foreign_keys.length === 0) ? (
              <div className="text-xs text-txt-muted italic bg-surface border border-border-def rounded-lg p-3">
                No foreign key constraints defined for this table.
              </div>
            ) : (
              <div className="border border-border-def rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-surface text-txt-muted border-b border-border-def">
                    <tr>
                      <th className="px-3 py-2">Source Column</th>
                      <th className="px-3 py-2">Referenced Table &amp; Column</th>
                      <th className="px-3 py-2">On Update / On Delete</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-sub">
                    {tableMeta.foreign_keys.map((fk, idx) => (
                      <tr key={idx} className="hover:bg-surface/50">
                        <td className="px-3 py-2 font-semibold text-white">{fk.from}</td>
                        <td className="px-3 py-2 text-indigo-300 font-semibold">
                          {fk.table} ({fk.to || 'id'})
                        </td>
                        <td className="px-3 py-2 text-txt-muted text-[11px]">
                          UPDATE: {fk.on_update} • DELETE: {fk.on_delete}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* DDL SQL Section */}
          {tableMeta?.sql && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-txt-muted">
                SQL DDL Definition
              </h3>
              <pre className="p-4 rounded-lg bg-surface border border-border-def text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
                {tableMeta.sql}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Record Details Modal Viewer */}
      {selectedRecord && (
        <div className="fixed top-8 inset-x-0 bottom-0 z-[70] backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-2xl w-full bg-modal-bg border border-border-def rounded-2xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border-def bg-surface">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-accent" />
                <h3 className="text-sm font-bold text-white font-mono">
                  Record Details ({tableName})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="p-1.5 rounded-lg text-txt-muted hover:text-white hover:bg-surface-elevated cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-3 font-mono text-xs">
              {Object.entries(selectedRecord).map(([key, value]) => {
                const strValue =
                  value === null || value === undefined
                    ? 'NULL'
                    : typeof value === 'object'
                    ? JSON.stringify(value, null, 2)
                    : String(value);

                return (
                  <div
                    key={key}
                    className="p-3 rounded-lg bg-surface border border-border-sub/60 space-y-1"
                  >
                    <div className="flex items-center justify-between text-txt-muted text-[11px]">
                      <span className="font-semibold text-accent">{key}</span>
                      <span className="text-[10px] text-txt-muted uppercase">
                        {value === null ? 'null' : typeof value}
                      </span>
                    </div>
                    <pre className="text-slate-200 text-xs break-all whitespace-pre-wrap font-mono">
                      {strValue}
                    </pre>
                  </div>
                );
              })}
            </div>

            <div className="px-6 py-3 border-t border-border-def bg-surface flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="px-4 py-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-secondary hover:text-white border border-border-def text-xs font-semibold cursor-pointer"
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
