import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  ExternalLink,
  HardDrive,
  ListOrdered,
  Palette,
  PenTool,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DatabaseTableMeta,
  QueryTableRecordsResult,
  DataManagementInspectionResult,
  DataManagementMutationResult,
} from '@v2/types/electron';
import { SqliteHierarchyTree } from './database-inspector/SqliteHierarchyTree.tsx';
import { SqliteOverviewPane } from './database-inspector/SqliteOverviewPane.tsx';
import { SqliteTableInspector } from './database-inspector/SqliteTableInspector.tsx';
import { SqliteSymbolCandleInspector } from './database-inspector/SqliteSymbolCandleInspector.tsx';
import type { DbKind, InspectorSelection } from './database-inspector/types.ts';

export interface DataMutationEvent {
  kind: 'factory_reset' | 'delete_account' | 'delete_symbol' | 'delete_timeframe' | 'delete_terminal';
  accountId?: string;
  symbolName?: string;
  timeframeId?: string;
}

interface DataManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDisconnectedAction?: (label: string) => void;
  onDataMutated?: (event: DataMutationEvent) => void;
}

type CategoryId =
  | 'vela_sqlite'
  | 'drawings'
  | 'watchlist'
  | 'workspace_layout'
  | 'settings'
  | 'drawing_templates';

type PendingDeleteAction =
  | { kind: 'delete_timeframe'; accountId: string; accountLabel: string; timeframeId: string; candleCount: number }
  | { kind: 'delete_symbol'; accountId: string; accountLabel: string; symbolName: string; totalCandles: number; timeframes: string[] }
  | { kind: 'delete_account'; accountId: string; accountLabel: string; totalCandles: number; databaseCount: number }
  | { kind: 'delete_terminal'; terminalId: string; name: string; exePath: string }
  | { kind: 'factory_reset'; accountCount: number; databaseCount: number; totalCandles: number };

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const scaled = bytes / k ** i;
  return `${scaled >= 100 || i === 0 ? scaled.toFixed(0) : scaled.toFixed(2)} ${units[i]}`;
}

export const DataManagementModal: React.FC<DataManagementModalProps> = ({
  isOpen,
  onClose,
  onDisconnectedAction,
  onDataMutated,
}) => {
  // Default directly to sqliteInspector view per Phase 2 visualizer spec
  const [view, setView] = useState<'overview' | 'sqliteInspector' | 'categoryDetail'>('sqliteInspector');
  const [activeCategoryName, setActiveCategoryName] = useState<string>('');
  const [sqliteSearch, setSqliteSearch] = useState('');
  const [categorySearch, setCategorySearch] = useState('');

  const [inspection, setInspection] = useState<DataManagementInspectionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  // Inspector Selection & Hierarchical DB state
  const [selection, setSelection] = useState<InspectorSelection>({ kind: 'environment' });
  const [expandedDatabases, setExpandedDatabases] = useState<Record<string, boolean>>({ environment: true });
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});
  const [dbTablesMeta, setDbTablesMeta] = useState<Record<string, DatabaseTableMeta[]>>({});
  const [loadingTables, setLoadingTables] = useState(false);

  // Table records browsing state
  const [tableRecordsResult, setTableRecordsResult] = useState<QueryTableRecordsResult | null>(null);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [tablePage, setTablePage] = useState(1);
  const [tablePageSize, setTablePageSize] = useState(50);
  const [tableSearch, setTableSearch] = useState('');
  const [tableSortCol, setTableSortCol] = useState<string | undefined>(undefined);
  const [tableSortDir, setTableSortDir] = useState<'asc' | 'desc'>('asc');

  // Symbol candles browsing state
  const [candleRecordsResult, setCandleRecordsResult] = useState<QueryTableRecordsResult | null>(null);
  const [loadingCandles, setLoadingCandles] = useState(false);
  const [candlePage, setCandlePage] = useState(1);
  const [candlePageSize, setCandlePageSize] = useState(50);
  const [candleSearch, setCandleSearch] = useState('');
  const [candleSortDir, setCandleSortDir] = useState<'asc' | 'desc'>('asc');

  const [pendingAction, setPendingAction] = useState<PendingDeleteAction | null>(null);
  const [factoryResetText, setFactoryResetText] = useState('');
  const [mutating, setMutating] = useState(false);

  const loadDatabaseTables = useCallback(
    async (dbKey: string, dbKind: DbKind, accountId?: string, timeframeId?: string) => {
      const api = window.mt5DataAPI;
      if (!api || typeof api.inspectDatabaseTables !== 'function') return;
      setLoadingTables(true);
      try {
        const res = await api.inspectDatabaseTables({ dbKind, accountId, timeframeId });
        if (res.ok && Array.isArray(res.tables)) {
          const loadedTables: DatabaseTableMeta[] = res.tables;
          setDbTablesMeta((prev): Record<string, DatabaseTableMeta[]> => ({
            ...prev,
            [dbKey]: loadedTables,
          }));
        }
      } catch (err) {
        window.electronAPI?.logger?.warn('DataManagement', `Failed loading table schema for ${dbKey}: ${err}`);
      } finally {
        setLoadingTables(false);
      }
    },
    []
  );

  const handleToggleDbExpand = useCallback(
    (key: string, dbKind: DbKind, accountId?: string, timeframeId?: string) => {
      setExpandedDatabases((prev) => {
        const nextState = !prev[key];
        if (nextState && !dbTablesMeta[key]) {
          void loadDatabaseTables(key, dbKind, accountId, timeframeId);
        }
        return { ...prev, [key]: nextState };
      });
    },
    [dbTablesMeta, loadDatabaseTables]
  );

  const loadTableRecords = useCallback(
    async (
      dbKind: DbKind,
      tableName: string,
      page: number,
      pageSize: number,
      search: string,
      sortCol?: string,
      sortDir: 'asc' | 'desc' = 'asc',
      accountId?: string,
      timeframeId?: string
    ) => {
      const api = window.mt5DataAPI;
      if (!api || typeof api.queryTableRecords !== 'function') return;
      setLoadingRecords(true);
      try {
        const res = await api.queryTableRecords({
          dbKind,
          tableName,
          page,
          pageSize,
          search: search.trim() || undefined,
          sortColumn: sortCol,
          sortDir,
          accountId,
          timeframeId,
        });
        if (res.ok) {
          setTableRecordsResult(res);
        }
      } catch (err) {
        window.electronAPI?.logger?.warn('DataManagement', `Failed querying records for ${tableName}: ${err}`);
      } finally {
        setLoadingRecords(false);
      }
    },
    []
  );

  const loadCandleRecords = useCallback(
    async (
      accountId: string,
      timeframeId: string,
      symbolName: string,
      page: number,
      pageSize: number,
      search: string,
      sortDir: 'asc' | 'desc' = 'asc'
    ) => {
      const api = window.mt5DataAPI;
      if (!api || typeof api.queryTableRecords !== 'function') return;
      setLoadingCandles(true);
      try {
        const res = await api.queryTableRecords({
          dbKind: 'ohlcv',
          tableName: 'candles',
          accountId,
          timeframeId,
          page,
          pageSize,
          search: search.trim() || undefined,
          filterSymbolId: symbolName,
          sortColumn: 'timestamp_ms',
          sortDir,
        });
        if (res.ok) {
          setCandleRecordsResult(res);
        }
      } catch (err) {
        window.electronAPI?.logger?.warn('DataManagement', `Failed querying candles for ${symbolName}: ${err}`);
      } finally {
        setLoadingCandles(false);
      }
    },
    []
  );

  const handleSelectInspector = useCallback(
    (nextSel: InspectorSelection) => {
      setSelection(nextSel);
      setTablePage(1);
      setTableSearch('');
      setCandlePage(1);
      setCandleSearch('');

      if (nextSel.kind === 'table') {
        void loadTableRecords(
          nextSel.dbKind,
          nextSel.tableName,
          1,
          tablePageSize,
          '',
          undefined,
          'asc',
          nextSel.accountId,
          nextSel.timeframeId
        );
      } else if (nextSel.kind === 'symbol_candles') {
        void loadCandleRecords(
          nextSel.accountId,
          nextSel.timeframeId,
          nextSel.symbolName,
          1,
          candlePageSize,
          '',
          'asc'
        );
      } else if (nextSel.kind === 'environment') {
        if (!dbTablesMeta['environment']) {
          void loadDatabaseTables('environment', 'environment');
        }
      } else if (nextSel.kind === 'sources') {
        const key = `sources:${nextSel.accountId}`;
        if (!dbTablesMeta[key]) {
          void loadDatabaseTables(key, 'sources', nextSel.accountId);
        }
      } else if (nextSel.kind === 'assets') {
        const key = `assets:${nextSel.accountId}`;
        if (!dbTablesMeta[key]) {
          void loadDatabaseTables(key, 'assets', nextSel.accountId);
        }
      } else if (nextSel.kind === 'partition') {
        const key = `ohlcv:${nextSel.accountId}:${nextSel.timeframeId}`;
        if (!dbTablesMeta[key]) {
          void loadDatabaseTables(key, 'ohlcv', nextSel.accountId, nextSel.timeframeId);
        }
      }
    },
    [
      tablePageSize,
      candlePageSize,
      dbTablesMeta,
      loadDatabaseTables,
      loadTableRecords,
      loadCandleRecords,
    ]
  );

  const loadInspection = useCallback(async () => {
    const api = window.mt5DataAPI;
    if (!api || typeof api.inspectDataManagement !== 'function') {
      setErrorBanner('Electron database inspection bridge is unavailable in this environment.');
      return;
    }

    setLoading(true);
    setErrorBanner(null);
    try {
      const res = await api.inspectDataManagement();
      if (!res || res.ok === false || res.success === false) {
        setErrorBanner(res?.error_message || 'Failed to inspect FX Freeplay databases.');
        return;
      }
      setInspection(res);
      const firstAccount = res.accounts?.[0];
      if (firstAccount) {
        setExpandedAccounts((prev) =>
          Object.keys(prev).length === 0 ? { [firstAccount.account_id]: true } : prev
        );
      }
      // Prime environment table metadata
      void loadDatabaseTables('environment', 'environment');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed inspecting local SQLite storage.');
    } finally {
      setLoading(false);
    }
  }, [loadDatabaseTables]);

  useEffect(() => {
    if (!isOpen) return;
    const id = window.setTimeout(() => {
      void loadInspection();
    }, 0);
    return () => {
      window.clearTimeout(id);
    };
  }, [isOpen, loadInspection]);

  const totals = inspection?.totals;
  const environment = inspection?.environment;
  const accounts = useMemo(() => inspection?.accounts ?? [], [inspection]);

  const filteredAccounts = useMemo(() => {
    const q = sqliteSearch.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter((acc) => {
      const label = acc.account_name || acc.server || acc.account_id;
      if (acc.account_id.toLowerCase().includes(q)) return true;
      if (label.toLowerCase().includes(q)) return true;
      if (acc.server.toLowerCase().includes(q)) return true;
      if (acc.company && acc.company.toLowerCase().includes(q)) return true;
      if (acc.ohlcv_partitions.some((p) => p.timeframe_id.toLowerCase().includes(q))) return true;
      if (
        acc.ohlcv_partitions.some((p) =>
          p.symbols.some((s) => s.symbol_name.toLowerCase().includes(q))
        )
      ) {
        return true;
      }
      return false;
    });
  }, [accounts, sqliteSearch]);

  const selectedAccount = useMemo(() => {
    if ('accountId' in selection && selection.accountId) {
      return accounts.find((a) => a.account_id === selection.accountId);
    }
    return accounts[0];
  }, [accounts, selection]);

  const currentDbKey = useMemo(() => {
    if (selection.kind === 'environment') return 'environment';
    if (selection.kind === 'sources' || (selection.kind === 'table' && selection.dbKind === 'sources')) {
      return `sources:${selection.accountId}`;
    }
    if (selection.kind === 'assets' || (selection.kind === 'table' && selection.dbKind === 'assets')) {
      return `assets:${selection.accountId}`;
    }
    if (
      selection.kind === 'partition' ||
      (selection.kind === 'table' && selection.dbKind === 'ohlcv') ||
      selection.kind === 'symbol_candles'
    ) {
      return `ohlcv:${selection.accountId}:${selection.timeframeId}`;
    }
    return 'environment';
  }, [selection]);

  const currentDbTables = useMemo(
    () => dbTablesMeta[currentDbKey] ?? [],
    [dbTablesMeta, currentDbKey]
  );

  const activeTableMeta = useMemo(() => {
    if (selection.kind !== 'table') return null;
    return currentDbTables.find((t) => t.name === selection.tableName) ?? null;
  }, [selection, currentDbTables]);

  const activeDbTitle = useMemo(() => {
    if (selection.kind === 'table') {
      if (selection.dbKind === 'environment') return 'environment.sqlite';
      if (selection.dbKind === 'sources') return `sources.sqlite (${selection.accountId})`;
      if (selection.dbKind === 'assets') return `assets.sqlite (${selection.accountId})`;
      if (selection.dbKind === 'ohlcv') return `OHLCV/${selection.timeframeId}.sqlite (${selection.accountId})`;
    }
    return 'Database Inspector';
  }, [selection]);

  const activeSymbolInfo = useMemo(() => {
    if (selection.kind !== 'symbol_candles') return null;
    const acc = accounts.find((a) => a.account_id === selection.accountId);
    const part = acc?.ohlcv_partitions.find((p) => p.timeframe_id === selection.timeframeId);
    const sym = part?.symbols.find(
      (s) => s.symbol_name === selection.symbolName || s.symbol_id === selection.symbolId
    );
    return sym ?? null;
  }, [selection, accounts]);

  const activeSymbolCandlesCount = activeSymbolInfo?.candle_count ?? 0;
  const activeSymbolEarliestMs = activeSymbolInfo?.earliest_ms ?? null;
  const activeSymbolLatestMs = activeSymbolInfo?.latest_ms ?? null;

  const resetAndClose = () => {
    if (mutating) return;
    setView('sqliteInspector');
    setActiveCategoryName('');
    setPendingAction(null);
    setFactoryResetText('');
    setErrorBanner(null);
    setSuccessBanner(null);
    onClose();
  };

  const handleOpenFolder = async () => {
    const api = window.mt5DataAPI;
    if (!api || typeof api.openDataFolder !== 'function') {
      onDisconnectedAction?.('Open FX Freeplay Data Folder');
      return;
    }
    try {
      const res = await api.openDataFolder();
      if (!res.ok) {
        setErrorBanner(res.error_message || 'Unable to open FX Freeplay Data folder.');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to open Data folder.');
    }
  };

  const executePendingDelete = async () => {
    if (!pendingAction || mutating) return;
    const api = window.mt5DataAPI;
    if (!api) {
      setErrorBanner('Electron database bridge is unavailable.');
      return;
    }

    setMutating(true);
    setErrorBanner(null);
    setSuccessBanner(null);
    try {
      let res: DataManagementMutationResult;
      if (pendingAction.kind === 'delete_timeframe') {
        res = await api.deleteTimeframeDataset({
          accountId: pendingAction.accountId,
          timeframeId: pendingAction.timeframeId,
        });
        if (res.ok || res.success) {
          onDataMutated?.({
            kind: 'delete_timeframe',
            accountId: pendingAction.accountId,
            timeframeId: pendingAction.timeframeId,
          });
          setSelection({ kind: 'account', accountId: pendingAction.accountId });
          setSuccessBanner(
            `Deleted ${pendingAction.timeframeId} partition (${pendingAction.candleCount.toLocaleString()} candles removed).`
          );
        }
      } else if (pendingAction.kind === 'delete_symbol') {
        res = await api.deleteSymbolDataset({
          accountId: pendingAction.accountId,
          symbolName: pendingAction.symbolName,
        });
        if (res.ok || res.success) {
          onDataMutated?.({
            kind: 'delete_symbol',
            accountId: pendingAction.accountId,
            symbolName: pendingAction.symbolName,
          });
          setSuccessBanner(
            `Deleted ${pendingAction.symbolName} (${pendingAction.totalCandles.toLocaleString()} candles across ${pendingAction.timeframes.length} timeframe(s)).`
          );
        }
      } else if (pendingAction.kind === 'delete_account') {
        res = await api.deleteAccount({ accountId: pendingAction.accountId });
        if (res.ok || res.success) {
          onDataMutated?.({
            kind: 'delete_account',
            accountId: pendingAction.accountId,
          });
          setSelection({ kind: 'environment' });
          setSuccessBanner(`Deleted account ${pendingAction.accountLabel} and all its databases.`);
        }
      } else if (pendingAction.kind === 'delete_terminal') {
        res = await api.deleteTerminal({ terminalId: pendingAction.terminalId });
        if (res.ok || res.success) {
          onDataMutated?.({ kind: 'delete_terminal' });
          setSuccessBanner(`Removed unused terminal '${pendingAction.name}'.`);
        }
      } else {
        res = await api.factoryReset({ confirm: 'RESET' });
        if (res.ok || res.success) {
          onDataMutated?.({ kind: 'factory_reset' });
          setPendingAction(null);
          setFactoryResetText('');
          resetAndClose();
          return;
        }
      }

      if (!res.ok && !res.success) {
        setErrorBanner(
          res.error_message || `Database operation failed (${res.error_code || 'UNKNOWN'}).`
        );
        return;
      }

      setPendingAction(null);
      setFactoryResetText('');
      await loadInspection();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Database operation failed unexpectedly.');
    } finally {
      setMutating(false);
    }
  };

  const categories: Array<{
    id: CategoryId;
    name: string;
    description: string;
    recordText: string;
    sizeText: string;
    badgeLabel?: string;
    Icon: React.FC<{ className?: string }>;
    iconClass: string;
  }> = [
    {
      id: 'vela_sqlite',
      name: 'Market & Environment Databases',
      description:
        'Inspect environment.sqlite, account sources/assets catalogs, OHLCV timeframe partitions, and coverage.',
      recordText: totals
        ? `${totals.total_candles.toLocaleString()} candles • ${totals.database_count} DBs`
        : 'Scanning...',
      sizeText: totals ? formatStorageBytes(totals.total_size_bytes) : '—',
      badgeLabel: 'SQLite V2',
      Icon: Database,
      iconClass: 'text-emerald-400',
    },
    {
      id: 'drawings',
      name: 'Chart Drawings',
      description: 'Drawing persistence per symbol (managed separately from SQLite market data).',
      recordText: '0 records',
      sizeText: '0 B',
      Icon: PenTool,
      iconClass: 'text-purple-400',
    },
    {
      id: 'watchlist',
      name: 'Watchlist & Profiles',
      description: 'In-memory broker symbol profiles populated from MT5 account databases.',
      recordText: totals ? `${totals.symbol_dataset_count} symbol datasets` : '0 records',
      sizeText: '0 B',
      Icon: ListOrdered,
      iconClass: 'text-amber-400',
    },
    {
      id: 'workspace_layout',
      name: 'Workspace Layouts',
      description: `Saved window grid layouts (${environment?.workspace_layouts.length ?? 0} in environment DB).`,
      recordText: `${environment?.workspace_layouts.length ?? 0} saved presets`,
      sizeText: formatStorageBytes((environment?.workspace_layouts.length ?? 0) * 128),
      Icon: HardDrive,
      iconClass: 'text-blue-400',
    },
    {
      id: 'settings',
      name: 'Application Settings',
      description: `Workspace flags & chart configuration (${environment?.chart_configs.length ?? 0} rows).`,
      recordText: `${environment?.chart_configs.length ?? 0} settings stored`,
      sizeText: formatStorageBytes((environment?.chart_configs.length ?? 0) * 64),
      Icon: Database,
      iconClass: 'text-cyan-400',
    },
    {
      id: 'drawing_templates',
      name: 'Templates & Presets',
      description: 'Drawing style templates and color schemes.',
      recordText: '0 templates',
      sizeText: '0 B',
      Icon: Palette,
      iconClass: 'text-pink-400',
    },
  ];

  const isFactoryConfirmValid =
    pendingAction?.kind !== 'factory_reset' ||
    factoryResetText.trim().toUpperCase() === 'RESET';

  if (!isOpen) {
    return null;
  }

  return (
    <div
      data-testid="data-management-modal"
      style={{
        backgroundColor: 'rgba(19, 23, 34, 0.65)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        transform: 'translateZ(0)',
      }}
      className="fixed top-8 inset-x-0 bottom-0 z-50 flex items-center justify-center p-4 overflow-hidden select-none"
      onClick={resetAndClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Storage & Data Management"
        onClick={(e) => e.stopPropagation()}
        className="w-[88vw] h-[84vh] min-w-[360px] min-h-[340px] max-w-7xl max-h-full bg-modal-bg border border-border-def rounded-2xl shadow-2xl flex flex-col overflow-hidden relative text-txt-secondary"
      >
        {/* Status Banners */}
        {(errorBanner || successBanner) && (
          <div className="px-6 pt-3 shrink-0">
            {errorBanner && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span className="truncate">{errorBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  className="text-rose-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {successBanner && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">{successBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSuccessBanner(null)}
                  className="text-emerald-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* ─── VIEW 1: V2 SQLITE STORAGE INSPECTOR ──────────────────────────── */}
        {view === 'sqliteInspector' && (
          <div className="w-full flex-1 min-h-0 flex flex-col text-txt-secondary select-none overflow-hidden bg-modal-bg">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border-def bg-surface/80 backdrop-blur-sm shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setView('overview')}
                  className="p-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def transition-colors cursor-pointer shrink-0"
                  title="Storage Dashboard Overview"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <h1 className="text-base font-bold text-txt-primary flex items-center gap-2 truncate">
                    <Database className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>SQLite Environment &amp; Account Inspector</span>
                  </h1>
                  <div className="text-[11px] text-txt-muted truncate font-mono">
                    {inspection?.data_root || '%APPDATA%\\FX Freeplay\\Data'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-secondary hover:text-txt-primary border border-border-def transition-colors cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-accent" />
                  <span>Open Folder</span>
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadInspection()}
                  className="p-2 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def transition-colors cursor-pointer disabled:opacity-50"
                  title="Refresh Databases & Records"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={resetAndClose}
                  className="p-2 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def transition-colors cursor-pointer ml-1"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
              <SqliteHierarchyTree
                inspection={inspection}
                filteredAccounts={filteredAccounts}
                selection={selection}
                onSelect={handleSelectInspector}
                expandedDatabases={expandedDatabases}
                onToggleDbExpand={handleToggleDbExpand}
                expandedAccounts={expandedAccounts}
                onToggleAccountExpand={(accId) =>
                  setExpandedAccounts((prev) => ({ ...prev, [accId]: !prev[accId] }))
                }
                dbTablesMeta={dbTablesMeta}
                searchQuery={sqliteSearch}
                onSearchChange={setSqliteSearch}
                formatBytes={formatStorageBytes}
              />

              {selection.kind === 'table' ? (
                <SqliteTableInspector
                  tableMeta={activeTableMeta}
                  recordsResult={tableRecordsResult}
                  loading={loadingRecords}
                  dbTitle={activeDbTitle}
                  tableName={selection.tableName}
                  currentPage={tablePage}
                  pageSize={tablePageSize}
                  searchQuery={tableSearch}
                  sortColumn={tableSortCol}
                  sortDir={tableSortDir}
                  onPageChange={(p) => {
                    setTablePage(p);
                    void loadTableRecords(
                      selection.dbKind,
                      selection.tableName,
                      p,
                      tablePageSize,
                      tableSearch,
                      tableSortCol,
                      tableSortDir,
                      selection.accountId,
                      selection.timeframeId
                    );
                  }}
                  onPageSizeChange={(s) => {
                    setTablePageSize(s);
                    setTablePage(1);
                    void loadTableRecords(
                      selection.dbKind,
                      selection.tableName,
                      1,
                      s,
                      tableSearch,
                      tableSortCol,
                      tableSortDir,
                      selection.accountId,
                      selection.timeframeId
                    );
                  }}
                  onSearchChange={(q) => {
                    setTableSearch(q);
                    setTablePage(1);
                    void loadTableRecords(
                      selection.dbKind,
                      selection.tableName,
                      1,
                      tablePageSize,
                      q,
                      tableSortCol,
                      tableSortDir,
                      selection.accountId,
                      selection.timeframeId
                    );
                  }}
                  onSortChange={(col) => {
                    const nextDir = tableSortCol === col && tableSortDir === 'asc' ? 'desc' : 'asc';
                    setTableSortCol(col);
                    setTableSortDir(nextDir);
                    void loadTableRecords(
                      selection.dbKind,
                      selection.tableName,
                      tablePage,
                      tablePageSize,
                      tableSearch,
                      col,
                      nextDir,
                      selection.accountId,
                      selection.timeframeId
                    );
                  }}
                  onRefresh={() => {
                    void loadTableRecords(
                      selection.dbKind,
                      selection.tableName,
                      tablePage,
                      tablePageSize,
                      tableSearch,
                      tableSortCol,
                      tableSortDir,
                      selection.accountId,
                      selection.timeframeId
                    );
                  }}
                />
              ) : selection.kind === 'symbol_candles' ? (
                <SqliteSymbolCandleInspector
                  symbolName={selection.symbolName}
                  symbolId={selection.symbolId}
                  timeframeId={selection.timeframeId}
                  accountId={selection.accountId}
                  accountLabel={selectedAccount?.account_name || selectedAccount?.server || selectedAccount?.account_id}
                  totalCandles={activeSymbolCandlesCount}
                  earliestMs={activeSymbolEarliestMs}
                  latestMs={activeSymbolLatestMs}
                  recordsResult={candleRecordsResult}
                  loading={loadingCandles}
                  currentPage={candlePage}
                  pageSize={candlePageSize}
                  searchQuery={candleSearch}
                  sortDir={candleSortDir}
                  onPageChange={(p) => {
                    setCandlePage(p);
                    void loadCandleRecords(
                      selection.accountId,
                      selection.timeframeId,
                      selection.symbolName,
                      p,
                      candlePageSize,
                      candleSearch,
                      candleSortDir
                    );
                  }}
                  onPageSizeChange={(s) => {
                    setCandlePageSize(s);
                    setCandlePage(1);
                    void loadCandleRecords(
                      selection.accountId,
                      selection.timeframeId,
                      selection.symbolName,
                      1,
                      s,
                      candleSearch,
                      candleSortDir
                    );
                  }}
                  onSearchChange={(q) => {
                    setCandleSearch(q);
                    setCandlePage(1);
                    void loadCandleRecords(
                      selection.accountId,
                      selection.timeframeId,
                      selection.symbolName,
                      1,
                      candlePageSize,
                      q,
                      candleSortDir
                    );
                  }}
                  onSortToggle={() => {
                    const nextDir = candleSortDir === 'asc' ? 'desc' : 'asc';
                    setCandleSortDir(nextDir);
                    void loadCandleRecords(
                      selection.accountId,
                      selection.timeframeId,
                      selection.symbolName,
                      candlePage,
                      candlePageSize,
                      candleSearch,
                      nextDir
                    );
                  }}
                  onRefresh={() => {
                    void loadCandleRecords(
                      selection.accountId,
                      selection.timeframeId,
                      selection.symbolName,
                      candlePage,
                      candlePageSize,
                      candleSearch,
                      candleSortDir
                    );
                  }}
                  onBackToPartition={() => {
                    setSelection({
                      kind: 'partition',
                      accountId: selection.accountId,
                      timeframeId: selection.timeframeId,
                    });
                  }}
                  onViewRawTable={() => {
                    setSelection({
                      kind: 'table',
                      dbKind: 'ohlcv',
                      tableName: 'candles',
                      accountId: selection.accountId,
                      timeframeId: selection.timeframeId,
                    });
                  }}
                />
              ) : (
                <SqliteOverviewPane
                  selection={selection}
                  inspection={inspection}
                  selectedAccount={selectedAccount}
                  selectedDbTables={currentDbTables}
                  loadingTables={loadingTables}
                  onSelect={handleSelectInspector}
                  onRequestDeleteTimeframe={(accId, accLbl, tf, count) =>
                    setPendingAction({
                      kind: 'delete_timeframe',
                      accountId: accId,
                      accountLabel: accLbl,
                      timeframeId: tf,
                      candleCount: count,
                    })
                  }
                  onRequestDeleteSymbol={(accId, accLbl, sym, count, tfs) =>
                    setPendingAction({
                      kind: 'delete_symbol',
                      accountId: accId,
                      accountLabel: accLbl,
                      symbolName: sym,
                      totalCandles: count,
                      timeframes: tfs,
                    })
                  }
                  onRequestDeleteAccount={(accId, accLbl, count, dbCount) =>
                    setPendingAction({
                      kind: 'delete_account',
                      accountId: accId,
                      accountLabel: accLbl,
                      totalCandles: count,
                      databaseCount: dbCount,
                    })
                  }
                  onRequestFactoryReset={() =>
                    setPendingAction({
                      kind: 'factory_reset',
                      accountCount: totals?.account_count ?? accounts.length,
                      databaseCount: totals?.database_count ?? 0,
                      totalCandles: totals?.total_candles ?? 0,
                    })
                  }
                  onOpenFolder={() => void handleOpenFolder()}
                  onRefresh={() => void loadInspection()}
                  formatBytes={formatStorageBytes}
                />
              )}
            </div>
          </div>
        )}

        {/* ─── VIEW 2: NON-SQLITE CATEGORY DETAIL VIEW ─────────────────────────── */}
        {view === 'categoryDetail' && (
          <div className="w-full flex-1 min-h-0 flex flex-col text-txt-secondary overflow-hidden bg-modal-bg">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border-def bg-surface shrink-0">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setView('overview')}
                  className="p-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div>
                  <h2 className="text-base font-bold text-txt-primary">{activeCategoryName}</h2>
                  <p className="text-xs text-txt-muted">
                    Managed separately outside SQLite market databases.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={resetAndClose}
                className="p-2 rounded-lg bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary border border-border-def cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 max-w-4xl w-full mx-auto flex-1 flex flex-col gap-4 overflow-hidden">
              <div className="relative">
                <Search className="w-4 h-4 text-txt-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                  placeholder={`Search items in ${activeCategoryName}...`}
                  className="w-full bg-surface border border-border-def focus:border-accent rounded-lg pl-9 pr-4 py-2 text-xs text-txt-primary placeholder:text-txt-muted outline-none"
                />
              </div>
              <div className="flex-1 rounded-xl border border-border-def bg-surface flex flex-col items-center justify-center p-8 text-center">
                <Database className="w-9 h-9 text-txt-muted opacity-30 mb-2" />
                <p className="text-sm font-semibold text-txt-primary">
                  Local UI preferences &amp; presets are preserved across database resets
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ─── VIEW 3: MAIN DATA MANAGEMENT DASHBOARD ──────────────────────────── */}
        {view === 'overview' && (
          <div className="w-full flex-1 min-h-0 p-6 space-y-6 text-txt-secondary overflow-y-auto">
            <div className="flex items-center justify-between border-b border-border-def pb-4">
              <div>
                <h1 className="text-xl font-bold text-txt-primary flex items-center gap-2">
                  <HardDrive className="w-6 h-6 text-accent" />
                  Storage &amp; Data Management
                </h1>
                <p className="text-xs text-txt-muted mt-1">
                  Inspect, verify, and manage real FX Freeplay V2 SQLite databases in{' '}
                  <code className="font-mono text-txt-secondary">
                    {inspection?.data_root || '%APPDATA%\\FX Freeplay\\Data'}
                  </code>
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="text-right">
                  <span className="text-[11px] text-txt-muted block tracking-wider uppercase font-medium">
                    Total Footprint
                  </span>
                  <span className="text-sm font-mono font-semibold text-txt-primary">
                    {totals ? formatStorageBytes(totals.total_size_bytes) : '0 B'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pl-2 border-l border-border-sub">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadInspection()}
                    className="p-2 bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary rounded-lg transition-colors cursor-pointer border border-border-def disabled:opacity-50"
                    title="Refresh Storage Metrics"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={resetAndClose}
                    className="p-2 bg-surface-elevated hover:bg-surface-hover text-txt-muted hover:text-txt-primary rounded-lg transition-colors cursor-pointer border border-border-def"
                    title="Close Data Management"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Category Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {categories.map((cat) => {
                const { Icon } = cat;
                return (
                  <div
                    key={cat.id}
                    className="bg-surface border border-border-def rounded-lg p-4 flex flex-col justify-between hover:border-border-sub transition-all group"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <div className="p-2 bg-surface-elevated rounded-lg">
                          <Icon className={`w-5 h-5 ${cat.iconClass}`} />
                        </div>
                        {cat.badgeLabel && (
                          <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30 font-mono">
                            {cat.badgeLabel}
                          </span>
                        )}
                      </div>
                      <h2 className="text-sm font-bold text-txt-primary group-hover:text-accent transition-colors">
                        {cat.name}
                      </h2>
                      <p className="text-xs text-txt-muted mt-1 leading-relaxed">
                        {cat.description}
                      </p>
                    </div>

                    <div className="pt-4 mt-4 border-t border-border-sub flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-txt-primary block font-mono text-[11px]">
                          {cat.recordText}
                        </span>
                        <span className="text-[10px] text-txt-muted font-mono">{cat.sizeText}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (cat.id === 'vela_sqlite') {
                            setView('sqliteInspector');
                          } else {
                            setActiveCategoryName(cat.name);
                            setView('categoryDetail');
                          }
                        }}
                        className="px-2.5 py-1 bg-surface-elevated hover:bg-surface-hover text-txt-secondary hover:text-txt-primary rounded border border-border-def text-xs font-medium transition-colors cursor-pointer"
                      >
                        {cat.id === 'vela_sqlite' ? 'Inspect Databases' : 'Inspect Category'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Dangerous Actions: Factory Reset */}
            <div className="border border-rose-500/20 bg-rose-500/5 rounded-xl p-4 flex items-center justify-between gap-4 mt-6">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-rose-300">Factory Reset Market Data</h3>
                  <p className="text-xs text-rose-200/70 mt-0.5">
                    Deletes all MT5 account registries, sources, assets, and OHLCV databases. UI
                    preferences &amp; window presets remain intact.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  setPendingAction({
                    kind: 'factory_reset',
                    accountCount: totals?.account_count ?? accounts.length,
                    databaseCount: totals?.database_count ?? 0,
                    totalCandles: totals?.total_candles ?? 0,
                  })
                }
                className="px-4 py-2 rounded-lg bg-rose-600/80 hover:bg-rose-600 text-white text-xs font-semibold shrink-0 transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Factory Reset</span>
              </button>
            </div>
          </div>
        )}

        {/* ─── MODAL DIALOG: DELETE CONFIRMATION ──────────────────────────── */}
        {pendingAction && (
          <div className="fixed inset-0 z-[60] backdrop-blur-xs flex items-center justify-center p-4">
            <div className="max-w-md w-full bg-[#181b26] border border-rose-500/40 rounded-2xl p-6 shadow-2xl space-y-4 text-left">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-rose-200">
                    {pendingAction.kind === 'factory_reset'
                      ? 'Confirm Full Factory Reset'
                      : pendingAction.kind === 'delete_account'
                      ? 'Confirm Account Deletion'
                      : pendingAction.kind === 'delete_symbol'
                      ? 'Confirm Symbol Deletion'
                      : pendingAction.kind === 'delete_terminal'
                      ? 'Remove Disconnected Terminal'
                      : 'Confirm Partition Deletion'}
                  </h3>
                  <p className="text-xs text-[#d3d8e2] mt-1 leading-relaxed">
                    {pendingAction.kind === 'factory_reset'
                      ? `This will permanently wipe ${pendingAction.databaseCount} SQLite database file(s) containing ${pendingAction.totalCandles.toLocaleString()} verified historical candle(s) across ${pendingAction.accountCount} registered account(s). This action cannot be undone.`
                      : pendingAction.kind === 'delete_account'
                      ? `Permanently remove account ${pendingAction.accountLabel} (${pendingAction.accountId}), wiping ${pendingAction.databaseCount} database(s) and ${pendingAction.totalCandles.toLocaleString()} candle(s).`
                      : pendingAction.kind === 'delete_symbol'
                      ? `Permanently remove all candles for ${pendingAction.symbolName} (${pendingAction.totalCandles.toLocaleString()} bars across ${pendingAction.timeframes.join(', ')}).`
                      : pendingAction.kind === 'delete_terminal'
                      ? `Unregister terminal '${pendingAction.name}' (${pendingAction.terminalId}) from the environment database.`
                      : `Delete partition OHLCV/${pendingAction.timeframeId}.sqlite (${pendingAction.candleCount.toLocaleString()} candles) for account ${pendingAction.accountLabel}.`}
                  </p>
                </div>
              </div>

              {pendingAction.kind === 'factory_reset' && (
                <div className="space-y-1.5 pt-2 border-t border-border-def">
                  <label htmlFor="factory-confirm-input" className="block text-[11px] font-semibold text-rose-300">
                    Type <code className="font-mono text-white bg-rose-500/20 px-1 py-0.5 rounded">RESET</code> to confirm:
                  </label>
                  <input
                    id="factory-confirm-input"
                    type="text"
                    value={factoryResetText}
                    onChange={(e) => setFactoryResetText(e.target.value)}
                    placeholder="RESET"
                    autoFocus
                    className="w-full bg-[#131722] border border-rose-500/50 focus:border-rose-400 rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-txt-muted outline-none font-mono"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border-def">
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => {
                    setPendingAction(null);
                    setFactoryResetText('');
                  }}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-txt-secondary hover:text-white hover:bg-surface-elevated transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={mutating || !isFactoryConfirmValid}
                  onClick={() => void executePendingDelete()}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 disabled:bg-rose-900/50 disabled:text-rose-400/50 text-white transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  {mutating ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <span>
                      {pendingAction.kind === 'factory_reset'
                        ? 'Wipe & Reset Everything'
                        : 'Confirm Delete'}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
