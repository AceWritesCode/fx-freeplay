export interface AppMetadata {
  version: string;
  name: string;
  platform: string;
  arch: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  isPackaged: boolean;
}

export interface LogEntry {
  id: number;
  timestamp: string;
  process: string;
  level: string;
  category: string;
  message: string;
}

export interface ElectronAPI {
  getAppMetadata: () => Promise<AppMetadata>;
  openExternal: (url: string) => void;
  setStartup: (settings: { login: boolean; hidden: boolean }) => void;
  setThemeMode: (mode: string) => void;
  minimizeWindow: () => void;
  toggleMaximizeWindow: () => void;
  closeWindow: () => void;
  isMaximized: () => Promise<boolean>;
  toggleFullScreen?: () => void;
  reloadWindow?: () => void;
  getUiScale?: () => Promise<{
    mode: 'auto' | number;
    factor: number;
    workArea: { width: number; height: number };
  }>;
  setUiScale?: (mode: 'auto' | number) => Promise<{
    mode: 'auto' | number;
    factor: number;
    workArea: { width: number; height: number };
  }>;
  onUiScaleChange?: (
    callback: (state: {
      mode: 'auto' | number;
      factor: number;
      workArea: { width: number; height: number };
    }) => void
  ) => () => void;
  onMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void;
  logger: {
    log: (level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR', category: string, message: unknown) => void;
    debug: (category: string, message: unknown) => void;
    info: (category: string, message: unknown) => void;
    warn: (category: string, message: unknown) => void;
    error: (category: string, message: unknown) => void;
    getRecentLogs: () => Promise<LogEntry[]>;
    onNewLog: (callback: (entry: LogEntry) => void) => () => void;
  };
  capture?: {
    getDefaultDirs: () => Promise<{ screenshots: string; videos: string; gifs: string }>;
    pickDirectory: (defaultPath?: string) => Promise<{ canceled: boolean; path: string | null }>;
    saveMedia: (payload: {
      mediaType: 'screenshot' | 'video' | 'gif';
      filename: string;
      buffer: ArrayBuffer | Uint8Array;
      customDir?: string | null;
    }) => Promise<{ ok: boolean; filePath?: string; dir?: string; filename?: string; error?: string }>;
  };
}

export interface Mt5AuthIpcPayload {
  requestId?: string;
  exePath: string;
  dataPath?: string | null;
  login: number;
  server: string;
  password?: string;
}

export interface Mt5DiscoveryAPI {
  discoverEnvironment: (requestId?: string) => Promise<unknown>;
  inspectTerminal: (exePath: string, dataPath?: string | null, requestId?: string) => Promise<unknown>;
  authenticateAccount: (payload: Mt5AuthIpcPayload) => Promise<unknown>;
  detectActiveChart: (
    exePath: string,
    expectedLogin?: number | null,
    expectedServer?: string | null,
    requestId?: string
  ) => Promise<unknown>;
  installPython?: () => Promise<{ success: boolean; python_path?: string; error?: string; error_code?: string }>;
  installMt5Terminal?: () => Promise<{ success: boolean; exe_path?: string; error?: string; error_code?: string }>;
  installMt5Library?: (
    requestId?: string
  ) => Promise<{ success: boolean; version?: string | null; error?: string; error_code?: string }>;
  onSetupProgress?: (
    callback: (payload: { target: 'python' | 'library' | 'terminal'; stage: string; percent: number; message: string }) => void
  ) => () => void;
  cancelDiscovery: (requestId?: string) => void;
}

export type Mt5ImportStage =
  | 'validating_request'
  | 'checking_account'
  | 'checking_databases'
  | 'discovering_symbols'
  | 'requesting_history'
  | 'validating_data'
  | 'saving_data'
  | 'verifying_data'
  | 'bridge';

export interface Mt5ImportRequest {
  importId?: string;
  exePath: string;
  dataPath?: string | null;
  terminalId?: string;
  terminalName?: string;
  isPortable?: boolean;
  login: number;
  server: string;
  symbol: string;
  timeframe: string;
  chunkSize?: number;
  maxChunks?: number;
  layoutId?: string;
  slotIndex?: number;
  chartStyle?: string;
  activeMode?: 'chart' | 'replay';
  chartSync?: Record<string, unknown>;
  chartSettings?: Record<string, unknown>;
  dataRoot?: string;
  strictValidation?: boolean;
  timeoutMs?: number;
  cancelTimeoutMs?: number;
  startupTimeoutMs?: number;
}

export interface Mt5ImportProgressEvent {
  type: 'progress';
  import_id: string;
  refresh_id?: string;
  switch_id?: string;
  stage: Mt5ImportStage | string;
  percentage: number;
  message: string;
  elapsed_ms?: number;
  account_id?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
}

export interface Mt5NormalizedCandle {
  open_time_ms: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume: number | null;
  real_volume: number | null;
  spread: number | null;
}

export interface Mt5VelaCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface Mt5CoverageSegment {
  segment_id: string;
  account_id: string;
  symbol_id: string;
  symbol_name?: string;
  timeframe_id: string;
  range_start_ms: number;
  range_end_ms: number;
  bar_count: number;
  is_complete_history: number | boolean;
  last_import_id: string;
  verified_at: number;
}

export interface Mt5GapEvent {
  gap_start_ms: number;
  gap_end_ms: number;
  previous_candle_ms: number;
  next_candle_ms: number;
  missing_bars_estimate: number | null;
  classification: 'known_market_closure' | 'unexplained_gap' | 'uncertain';
  reason: string;
}

export interface Mt5GapReport {
  canonical_timeframe: string;
  candle_count: number;
  earliest_ms: number | null;
  latest_ms: number | null;
  is_complete_history: boolean;
  schedule_available: boolean;
  schedule_status: 'available' | 'unavailable' | 'insufficient';
  known_closure_count: number;
  unexplained_gap_count: number;
  uncertain_gap_count: number;
  gaps: Mt5GapEvent[];
}

export interface Mt5ChartDatasetHandoff {
  status: 'ready';
  import_id: string;
  account_id: string;
  source_id: string;
  terminal_id: string;
  login: number;
  server: string;
  symbol_id: string;
  symbol: string;
  symbol_metadata: Record<string, unknown> | null;
  timeframe: string;
  candles: Mt5NormalizedCandle[];
  vela_candles?: Mt5VelaCandle[];
  bar_count: number;
  range_start_ms: number | null;
  range_end_ms: number | null;
  coverage_segments: Mt5CoverageSegment[];
  is_complete_history: boolean;
  safety_ceiling_reached: boolean;
  is_empty: boolean;
  gap_report: Mt5GapReport | null;
  warnings: string[];
  chart_config: Record<string, unknown>;
  environment_state: Record<string, unknown>;
  source_timeframe?: string | null;
  is_custom_timeframe?: boolean;
}

export interface Mt5ImportSuccessResult {
  type: 'success';
  ok: true;
  success: true;
  cancelled: false;
  import_id: string;
  handoff: Mt5ChartDatasetHandoff;
}

export interface Mt5ImportErrorResult {
  type: 'error';
  ok: false;
  success: false;
  cancelled: false;
  import_id?: string | null;
  stage?: Mt5ImportStage | string;
  error_code: string;
  error_message: string;
  recoverable: boolean;
  details?: Record<string, unknown>;
}

export interface Mt5ImportCancelledResult {
  type: 'cancelled';
  ok: false;
  success: false;
  cancelled: true;
  forced?: boolean;
  import_id?: string | null;
  stage?: Mt5ImportStage | string;
  error_code: string;
  error_message: string;
  recoverable: boolean;
}

export type Mt5ImportResult =
  | Mt5ImportSuccessResult
  | Mt5ImportErrorResult
  | Mt5ImportCancelledResult;

export interface Mt5CancelImportResult {
  ok: boolean;
  found: boolean;
  cancelling?: boolean;
  alreadyCancelling?: boolean;
  alreadyCompleted?: boolean;
  import_id: string;
  error_code?: string;
  error_message?: string;
}

export interface Mt5RefreshRequest {
  refreshId?: string;
  accountId: string;
  terminalId?: string;
  exePath?: string;
  login?: number;
  server?: string;
  symbol: string;
  timeframe: string;
  chunkSize?: number;
  maxChunks?: number;
  maxIncrementalBars?: number;
  overlapBars?: number;
  strictValidation?: boolean;
  dataRoot?: string;
  timeoutMs?: number;
  cancelTimeoutMs?: number;
  startupTimeoutMs?: number;
}

export interface Mt5RefreshProgressEvent {
  type: 'progress';
  import_id: string;
  refresh_id: string;
  stage: string;
  percentage: number;
  message: string;
  elapsed_ms?: number;
  account_id?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
}

export interface Mt5RefreshOutcomePayload {
  status: 'up_to_date' | 'incremental' | 'full_replacement';
  refresh_id: string;
  updated: boolean;
  account_id: string;
  symbol: string;
  timeframe: string;
  added_bars: number;
  replaced_bars: number;
  total_bars: number;
  range_start_ms: number | null;
  range_end_ms: number | null;
  handoff: Mt5ChartDatasetHandoff | null;
  warnings: string[];
  decision_reason: string;
}

export interface Mt5RefreshSuccessResult {
  type: 'success';
  ok: true;
  success: true;
  cancelled: false;
  import_id: string;
  refresh_id: string;
  result: Mt5RefreshOutcomePayload;
}

export interface Mt5RefreshErrorResult {
  type: 'error';
  ok: false;
  success: false;
  cancelled: false;
  import_id?: string | null;
  refresh_id?: string | null;
  stage?: string;
  error_code: string;
  error_message: string;
  recoverable: boolean;
  details?: Record<string, unknown>;
}

export interface Mt5RefreshCancelledResult {
  type: 'cancelled';
  ok: false;
  success: false;
  cancelled: true;
  forced?: boolean;
  import_id?: string | null;
  refresh_id?: string | null;
  stage?: string;
  error_code: string;
  error_message: string;
  recoverable: boolean;
}

export type Mt5RefreshResult =
  | Mt5RefreshSuccessResult
  | Mt5RefreshErrorResult
  | Mt5RefreshCancelledResult;

export interface Mt5CancelRefreshResult {
  ok: boolean;
  found: boolean;
  cancelling?: boolean;
  alreadyCancelling?: boolean;
  alreadyCompleted?: boolean;
  import_id: string;
  refresh_id?: string;
  error_code?: string;
  error_message?: string;
}

export interface DataMgmtEnvironmentReport {
  db_path: string;
  data_root: string;
  exists: boolean;
  file_size_bytes: number;
  schema_version: number;
  integrity_status: string;
  status: string;
  error: string | null;
  state: {
    active_account_id: string | null;
    active_terminal_id: string | null;
    active_layout_id: string | null;
    active_chart_id: string | null;
    active_mode: string;
  } | null;
  terminals: Array<{
    terminal_id: string;
    exe_path: string;
    data_path: string | null;
    name: string;
    is_portable: number;
    last_seen_at: number;
    linked_account_ids: string[];
    in_use: boolean;
  }>;
  accounts: Array<Record<string, unknown>>;
  workspace_layouts: Array<Record<string, unknown>>;
  chart_configs: Array<Record<string, unknown>>;
  database_resources: Array<{
    database_id: string;
    account_id: string | null;
    db_kind: string;
    timeframe_id: string;
    rel_path: string;
    schema_version: number;
    init_status: string;
    integrity_status: string;
  }>;
  coverage_segments: Array<Record<string, unknown>>;
}

export interface DataMgmtOhlcvPartitionReport {
  timeframe_id: string;
  db_path: string;
  rel_path: string;
  file_size_bytes: number;
  schema_version: number;
  integrity_status: string;
  status: string;
  error: string | null;
  candle_count: number;
  earliest_ms: number | null;
  latest_ms: number | null;
  symbols: Array<{
    symbol_id: string;
    symbol_name: string;
    timeframe_id: string;
    candle_count: number;
    earliest_ms: number | null;
    latest_ms: number | null;
    is_complete_history: boolean;
    coverage_segment_count: number;
  }>;
}

export interface DataMgmtAccountReport {
  account_id: string;
  source_id: string;
  login: number;
  server: string;
  company: string | null;
  account_name: string | null;
  currency: string | null;
  leverage: number | null;
  trade_mode: string | null;
  account_folder: string;
  folder_path: string;
  total_size_bytes: number;
  database_count: number;
  total_candles: number;
  sources_db: {
    db_path: string;
    rel_path: string;
    exists: boolean;
    file_size_bytes: number;
    schema_version: number;
    integrity_status: string;
    status: string;
    error: string | null;
    import_operations: Array<{
      import_id: string;
      symbol_name: string | null;
      timeframe_id: string | null;
      operation_type: string;
      status: string;
      checkpoint: string;
      bars_imported: number;
      started_at: number;
      completed_at: number | null;
      error_code: string | null;
    }>;
  };
  assets_db: {
    db_path: string;
    rel_path: string;
    exists: boolean;
    file_size_bytes: number;
    schema_version: number;
    integrity_status: string;
    status: string;
    error: string | null;
    symbol_count: number;
    symbols: Array<Record<string, unknown>>;
    coverage_segments: Array<Record<string, unknown>>;
  };
  ohlcv_partitions: DataMgmtOhlcvPartitionReport[];
  symbol_datasets: Array<{
    symbol_id: string;
    symbol_name: string;
    total_candles: number;
    timeframes: string[];
    earliest_ms: number | null;
    latest_ms: number | null;
  }>;
}

export interface DatabaseTableColumn {
  name: string;
  type: string;
  notnull: boolean;
  dflt_value: unknown;
  pk: number;
}

export interface DatabaseTableIndex {
  name: string;
  unique: boolean;
  origin: string;
  columns: string[];
}

export interface DatabaseTableForeignKey {
  id: number;
  table: string;
  from: string;
  to: string | null;
  on_update: string;
  on_delete: string;
}

export interface DatabaseTableMeta {
  name: string;
  type: string;
  row_count: number;
  columns: DatabaseTableColumn[];
  indexes: DatabaseTableIndex[];
  foreign_keys: DatabaseTableForeignKey[];
  sql: string | null;
}

export interface InspectDatabaseTablesResult {
  ok: boolean;
  success?: boolean;
  db_kind?: string;
  account_id?: string;
  timeframe_id?: string;
  db_path?: string;
  rel_path?: string;
  exists?: boolean;
  file_size_bytes?: number;
  schema_version?: number;
  integrity_status?: string;
  tables?: DatabaseTableMeta[];
  error_message?: string;
  error_code?: string;
}

export interface QueryTableRecordsResult {
  ok: boolean;
  success?: boolean;
  table_name?: string;
  total_rows?: number;
  page?: number;
  page_size?: number;
  columns?: DatabaseTableColumn[];
  rows?: Record<string, unknown>[];
  error_message?: string;
  error_code?: string;
}

export interface DataManagementInspectionResult {
  ok: boolean;
  success?: boolean;
  error_code?: string;
  error_message?: string;
  data_root?: string;
  environment?: DataMgmtEnvironmentReport;
  accounts?: DataMgmtAccountReport[];
  orphaned_folders?: string[];
  totals?: {
    total_size_bytes: number;
    database_count: number;
    total_candles: number;
    account_count: number;
    partition_count: number;
    symbol_dataset_count: number;
    terminal_count: number;
  };
}

export interface DataManagementMutationResult {
  ok: boolean;
  success?: boolean;
  error_code?: string;
  error_message?: string;
  [key: string]: unknown;
}

export interface RestoredAccountSymbol {
  name: string;
  description?: string;
  category?: string;
  subCategory?: string | null;
  digits?: number;
  spread?: number;
  currencyBase?: string;
  currencyProfit?: string;
}

export interface ActiveChartRestorationResult {
  ok: boolean;
  success?: boolean;
  status: 'restored' | 'empty' | 'error';
  reason?: string;
  has_active_chart?: boolean;
  restored_from?: string;
  mt5_required?: boolean;
  handoff?: Mt5ChartDatasetHandoff | null;
  account?: {
    account_id: string;
    login: number;
    server: string;
    company?: string | null;
    currency?: string | null;
  } | null;
  layout?: Record<string, unknown> | null;
  chart_config?: Record<string, unknown> | null;
  environment_state?: Record<string, unknown> | null;
  account_symbols?: RestoredAccountSymbol[];
  available_accounts?: number;
  error_code?: string;
  error_message?: string;
  recoverable?: boolean;
  data_preserved?: boolean;
  details?: Record<string, unknown>;
}

export interface Mt5TimeframeSwitchRequest {
  symbol: string;
  timeframe: string;
  accountId?: string;
  terminalId?: string;
  exePath?: string;
  login?: number;
  server?: string;
  switchId?: string;
  layoutId?: string;
  slotIndex?: number;
  chartStyle?: string;
  activeMode?: string;
  chartSync?: Record<string, unknown>;
  chartSettings?: Record<string, unknown>;
  chunkSize?: number;
  maxChunks?: number;
  strictValidation?: boolean;
  dataRoot?: string;
}

export interface Mt5LoadTimeframeDatasetResult {
  ok: boolean;
  success: boolean;
  status: 'ready' | 'needs_import' | 'error';
  dataset_exists?: boolean;
  needs_import?: boolean;
  account_id?: string;
  symbol?: string;
  timeframe?: string;
  ohlcv_exists?: boolean;
  reason?: string;
  handoff?: Mt5ChartDatasetHandoff | null;
  chart_config?: Record<string, unknown> | null;
  environment_state?: Record<string, unknown> | null;
  stage?: string;
  error_code?: string;
  error_message?: string;
  recoverable?: boolean;
  details?: Record<string, unknown>;
}

export interface Mt5TimeframeSwitchImportResult {
  type: 'success' | 'error' | 'cancelled';
  ok: boolean;
  success: boolean;
  cancelled: boolean;
  import_id?: string;
  switch_id?: string;
  stage?: string;
  error_code?: string;
  error_message?: string;
  recoverable?: boolean;
  details?: Record<string, unknown>;
  handoff?: Mt5ChartDatasetHandoff;
}

export interface SymbolCatalogEntry {
  name: string;
  description: string;
  category: string;
  subCategory?: string | null;
  groupPath?: string | null;
  digits: number;
  spread: number;
  currencyBase?: string;
  currencyProfit?: string;
  currencyMargin?: string;
  isTradable?: boolean;
}

export interface SymbolCatalogResult {
  ok: boolean;
  success: boolean;
  source?: 'sqlite' | 'mt5';
  synced?: boolean;
  account_id?: string;
  symbols?: SymbolCatalogEntry[];
  error_code?: string;
  error_message?: string;
  recoverable?: boolean;
}

export interface Mt5CancelTimeframeSwitchResult {
  ok: boolean;
  found: boolean;
  cancelling?: boolean;
  alreadyCompleted?: boolean;
  alreadyCancelling?: boolean;
  import_id: string;
  switch_id?: string;
  error_code?: string;
  error_message?: string;
}

export interface Mt5DataAPI {
  initializeEnvironment: (params?: { verifyFull?: boolean; dataRoot?: string }) => Promise<unknown>;
  getEnvironmentSummary: (params?: { dataRoot?: string }) => Promise<unknown>;
  validateActiveConsistency: (params?: { dataRoot?: string }) => Promise<unknown>;
  checkAccountReadiness: (params: {
    server?: string;
    login?: number;
    accountId?: string;
    accountFolder?: string;
    timeframeId?: string;
    fullIntegrity?: boolean;
    dataRoot?: string;
  }) => Promise<unknown>;
  reconcileAccount: (params: {
    accountId: string;
    accountFolder?: string;
    dataRoot?: string;
  }) => Promise<unknown>;
  resolveTimeframe: (params: {
    timeframe: string | number;
    availableSources?: string[];
  }) => Promise<unknown>;
  importChartData: (request: Mt5ImportRequest) => Promise<Mt5ImportResult>;
  onImportProgress: (callback: (event: Mt5ImportProgressEvent) => void) => () => void;
  cancelImport: (importId: string) => Promise<Mt5CancelImportResult>;
  refreshChartData: (request: Mt5RefreshRequest) => Promise<Mt5RefreshResult>;
  onRefreshProgress: (callback: (event: Mt5RefreshProgressEvent) => void) => () => void;
  cancelRefresh: (refreshId: string) => Promise<Mt5CancelRefreshResult>;
  loadTimeframeDataset: (request: Mt5TimeframeSwitchRequest) => Promise<Mt5LoadTimeframeDatasetResult>;
  switchTimeframeImport: (request: Mt5TimeframeSwitchRequest) => Promise<Mt5TimeframeSwitchImportResult>;
  onTimeframeSwitchProgress: (callback: (event: Mt5ImportProgressEvent) => void) => () => void;
  cancelTimeframeSwitch: (switchId: string) => Promise<Mt5CancelTimeframeSwitchResult>;
  syncSymbolCatalog: (params?: {
    accountId?: string;
    forceRefresh?: boolean;
    dataRoot?: string;
  }) => Promise<SymbolCatalogResult>;
  searchSymbolCatalog: (params?: {
    accountId?: string;
    query?: string;
    category?: string;
    dataRoot?: string;
  }) => Promise<SymbolCatalogResult>;
  deleteWatchlistSymbol: (params: {
    symbolName: string;
    accountId?: string;
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  inspectDataManagement: (params?: { dataRoot?: string }) => Promise<DataManagementInspectionResult>;
  inspectDatabaseTables: (params: {
    dbKind: string;
    accountId?: string;
    timeframeId?: string;
    dataRoot?: string;
  }) => Promise<InspectDatabaseTablesResult>;
  queryTableRecords: (params: {
    dbKind: string;
    tableName: string;
    accountId?: string;
    timeframeId?: string;
    page?: number;
    pageSize?: number;
    search?: string;
    sortColumn?: string;
    sortDir?: 'asc' | 'desc';
    filterSymbolId?: string;
    filterTimestampFromMs?: number;
    filterTimestampToMs?: number;
    dataRoot?: string;
  }) => Promise<QueryTableRecordsResult>;
  restoreActiveChart: (params?: { dataRoot?: string }) => Promise<ActiveChartRestorationResult>;
  queryCandleRange: (params: {
    symbol: string;
    timeframe: string;
    accountId?: string;
    beforeMs?: number;
    afterMs?: number;
    limit?: number;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    success?: boolean;
    account_id?: string;
    symbol?: string;
    timeframe?: string;
    candles?: Mt5NormalizedCandle[];
    bar_count?: number;
    range_start_ms?: number | null;
    range_end_ms?: number | null;
    has_more?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  probeMt5Account?: (params?: { exePath?: string; dataRoot?: string }) => Promise<{
    ok: boolean;
    login?: number;
    server?: string;
    broker_name?: string;
    matches_active?: boolean;
    active_account_id?: string | null;
    active_login?: number | null;
    active_server?: string | null;
    error_code?: string;
    error_message?: string;
  }>;
  switchActiveAccount?: (params: {
    accountId?: string;
    autoDetectMt5?: boolean;
    exePath?: string;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    account?: {
      account_id: string;
      login: number;
      server: string;
      broker_name?: string | null;
      account_folder?: string | null;
      terminal_id?: string | null;
      exe_path?: string | null;
    };
    has_imported_data?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  fetchOlderCandles?: (params: {
    symbol: string;
    timeframe: string;
    accountId?: string;
    beforeMs: number;
    limit?: number;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    success?: boolean;
    source?: 'sqlite' | 'mt5';
    candles?: Mt5NormalizedCandle[];
    has_more?: boolean;
    exhausted?: boolean;
    transient?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  probeMt5Account?: (params?: { exePath?: string; dataRoot?: string }) => Promise<{
    ok: boolean;
    login?: number;
    server?: string;
    broker_name?: string;
    matches_active?: boolean;
    active_account_id?: string | null;
    active_login?: number | null;
    active_server?: string | null;
    error_code?: string;
    error_message?: string;
  }>;
  switchActiveAccount?: (params: {
    accountId?: string;
    autoDetectMt5?: boolean;
    exePath?: string;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    account?: {
      account_id: string;
      login: number;
      server: string;
      broker_name?: string | null;
      account_folder?: string | null;
      terminal_id?: string | null;
      exe_path?: string | null;
    };
    has_imported_data?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  deleteTimeframeDataset: (params: {
    accountId: string;
    timeframeId: string;
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  deleteSymbolDataset: (params: {
    accountId: string;
    symbolName: string;
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  deleteAccount: (params: {
    accountId: string;
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  deleteTerminal: (params: {
    terminalId: string;
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  factoryReset: (params: {
    confirm: 'RESET';
    dataRoot?: string;
  }) => Promise<DataManagementMutationResult>;
  openDataFolder: () => Promise<{ ok: boolean; path: string; error_message: string | null }>;
  syncJournalHistory: (params: {
    exePath: string;
    since?: number | string | null;
    full?: boolean;
  }) => Promise<{
    success: boolean;
    error?: string;
    terminal?: string;
    account?: {
      login: string;
      name?: string;
      server?: string;
      broker?: string;
      currency?: string;
      balance?: number;
      equity?: number;
    };
    trades?: unknown[];
    balance_operations?: unknown[];
  }>;
  setLiveSubscriptions: (params: {
    symbols: string[];
    exePath?: string | null;
  }) => Promise<{ ok: boolean; count?: number; unchanged?: boolean; paused?: boolean }>;
  setLiveChartStream: (params: {
    symbol: string | null;
    timeframe: string | null;
    exePath?: string | null;
    forceHead?: boolean;
  }) => Promise<{
    ok: boolean;
    chart?: { symbol: string; timeframe: string } | null;
    unchanged?: boolean;
    paused?: boolean;
  }>;
  setLiveChartStreams: (params: {
    streams: Array<{ symbol: string; timeframe: string }>;
    exePath?: string | null;
    forceHead?: boolean;
  }) => Promise<{
    ok: boolean;
    count?: number;
    streams?: Array<{ symbol: string; timeframe: string }>;
    unchanged?: boolean;
    paused?: boolean;
  }>;
  upsertLiveClosedCandle: (params: {
    symbol: string;
    timeframe: string;
    candle: {
      open_time_ms: number;
      open: number;
      high: number;
      low: number;
      close: number;
      tick_volume?: number;
      real_volume?: number;
      spread?: number;
    };
    accountId?: string;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    success?: boolean;
    inserted?: boolean;
    preexisting?: boolean;
    open_time_ms?: number;
    bar_count?: number;
    range_start_ms?: number | null;
    range_end_ms?: number | null;
    error_code?: string;
    error_message?: string;
  }>;
  probeMt5Account?: (params?: { exePath?: string; dataRoot?: string }) => Promise<{
    ok: boolean;
    login?: number;
    server?: string;
    broker_name?: string;
    matches_active?: boolean;
    active_account_id?: string | null;
    active_login?: number | null;
    active_server?: string | null;
    error_code?: string;
    error_message?: string;
  }>;
  switchActiveAccount?: (params: {
    accountId?: string;
    autoDetectMt5?: boolean;
    exePath?: string;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    account?: {
      account_id: string;
      login: number;
      server: string;
      broker_name?: string | null;
      account_folder?: string | null;
      terminal_id?: string | null;
      exe_path?: string | null;
    };
    has_imported_data?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  fetchOlderCandles?: (params: {
    symbol: string;
    timeframe: string;
    accountId?: string;
    beforeMs: number;
    limit?: number;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    success?: boolean;
    source?: 'sqlite' | 'mt5';
    candles?: Mt5NormalizedCandle[];
    has_more?: boolean;
    exhausted?: boolean;
    transient?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  probeMt5Account?: (params?: { exePath?: string; dataRoot?: string }) => Promise<{
    ok: boolean;
    login?: number;
    server?: string;
    broker_name?: string;
    matches_active?: boolean;
    active_account_id?: string | null;
    active_login?: number | null;
    active_server?: string | null;
    error_code?: string;
    error_message?: string;
  }>;
  switchActiveAccount?: (params: {
    accountId?: string;
    autoDetectMt5?: boolean;
    exePath?: string;
    dataRoot?: string;
  }) => Promise<{
    ok: boolean;
    account?: {
      account_id: string;
      login: number;
      server: string;
      broker_name?: string | null;
      account_folder?: string | null;
      terminal_id?: string | null;
      exe_path?: string | null;
    };
    has_imported_data?: boolean;
    error_code?: string;
    error_message?: string;
  }>;
  stopLiveStream: () => Promise<{ ok: boolean }>;
  onLiveTickBatch: (
    callback: (payload: {
      items: Array<{
        symbol: string;
        bid: number;
        ask: number;
        bid_str: string;
        ask_str: string;
        spread: number;
        digits: number;
        time_msc: number;
      }>;
      poll_ms: number;
    }) => void
  ) => () => void;
  onLiveChartHead: (
    callback: (payload: {
      symbol: string;
      timeframe: string;
      latest_closed: {
        open_time_ms: number;
        open: number;
        high: number;
        low: number;
        close: number;
        tick_volume: number;
        real_volume: number;
        spread: number;
      } | null;
      forming: {
        open_time_ms: number;
        open: number;
        high: number;
        low: number;
        close: number;
        tick_volume: number;
        real_volume: number;
        spread: number;
      } | null;
      ts: number;
    }) => void
  ) => () => void;
  onLiveChartBar: (
    callback: (payload: {
      symbol: string;
      timeframe: string;
      forming: {
        open_time_ms: number;
        open: number;
        high: number;
        low: number;
        close: number;
        tick_volume: number;
        real_volume: number;
        spread: number;
      } | null;
      closed_bar: {
        open_time_ms: number;
        open: number;
        high: number;
        low: number;
        close: number;
        tick_volume: number;
        real_volume: number;
        spread: number;
      } | null;
      ts: number;
    }) => void
  ) => () => void;
  onLiveStreamStatus: (
    callback: (payload: {
      status: string;
      exe_path?: string | null;
      error?: string | null;
      ts: number;
    }) => void
  ) => () => void;
  onLiveSymbolError: (
    callback: (payload: {
      symbol: string;
      error_code: string;
      error_message: string;
    }) => void
  ) => () => void;
}

export interface UpdateReleaseInfo {
  version?: string;
  releaseDate?: string;
  releaseNotes?: unknown;
}

export interface UpdateProgressInfo {
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
}

export interface UpdaterAPI {
  checkForUpdates: () => void;
  downloadUpdate: () => void;
  installUpdate: () => void;
  onUpdateEvent: (callback: (eventName: string, data?: unknown) => void) => () => void;
}

export interface ShutdownStageItem {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'warning' | 'error';
  detail?: string | null;
}

export interface ShutdownProgressPayload {
  active: boolean;
  state: string;
  stages: ShutdownStageItem[];
  currentStageId: string;
  error?: string | null;
  canForceQuit?: boolean;
}

export interface LifecycleAPI {
  getState: () => Promise<{
    state: string;
    uptimeMs: number;
    activeProcesses: Record<string, unknown>[];
    shutdownProgress?: ShutdownProgressPayload;
  }>;
  runStartupRecovery: () => Promise<{ ok: boolean; summary?: Record<string, unknown> | null; error?: string }>;
  onShutdownProgress: (callback: (payload: ShutdownProgressPayload) => void) => () => void;
  onShutdownRequestPersistence: (callback: () => Promise<void> | void) => () => void;
  forceQuit: () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
    updaterAPI?: UpdaterAPI;
    mt5DiscoveryAPI?: Mt5DiscoveryAPI;
    mt5DataAPI?: Mt5DataAPI;
    lifecycleAPI?: LifecycleAPI;
  }
}
