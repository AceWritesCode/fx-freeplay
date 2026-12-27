export interface Mt5Installation {
  name: string;
  install_dir: string;
  exe_path: string;
  profile_count: number;
  is_running: boolean;
  sources: string[];
}

export interface Mt5TerminalInstance {
  id: string;
  name: string;
  installation_name: string;
  install_dir: string;
  exe_path: string;
  data_path: string | null;
  is_portable: boolean;
  is_running: boolean;
  pids: number[];
  profile_index: number;
  sources: string[];
}

export interface Mt5EnvironmentDiscoveryResult {
  success: boolean;
  cancelled?: boolean;
  error?: string;
  python_installed: boolean;
  python_version: string | null;
  mt5_library_installed: boolean;
  mt5_library_version: string | null;
  installations: Mt5Installation[];
  installations_count: number;
  terminals: Mt5TerminalInstance[];
  terminals_count: number;
}

export interface Mt5AccountRecord {
  login: number;
  server: string;
  company: string | null;
  name: string | null;
  currency: string | null;
  leverage: number | null;
  trade_mode: 'Real' | 'Demo' | 'Contest' | null;
  is_connected: boolean;
  is_authenticated: boolean;
  source: 'live_mt5_api' | 'common_ini' | 'local_metadata';
}

export type Mt5AccountUiStatus =
  | 'connected'
  | 'local_profile'
  | 'activating'
  | 'auth_failed'
  | 'disconnected';

export interface Mt5TerminalInspectionResult {
  success: boolean;
  cancelled?: boolean;
  error: string | null;
  terminal_verified: boolean;
  broker_connected: boolean;
  data_path: string | null;
  accounts: Mt5AccountRecord[];
  active_account: Mt5AccountRecord | null;
  known_servers: string[];
}

export interface Mt5AuthRequest {
  exePath: string;
  dataPath?: string | null;
  login: number;
  server: string;
  password?: string;
  requestId?: string;
}

export interface Mt5AuthResult {
  success: boolean;
  cancelled?: boolean;
  error_code: string | null;
  error_message: string | null;
  requires_password: boolean;
  terminal_verified?: boolean;
  broker_connected?: boolean;
  data_path?: string | null;
  verified_account?: Mt5AccountRecord;
  accounts?: Mt5AccountRecord[];
  known_servers?: string[];
}

export interface Mt5ActiveChartInfo {
  symbol: string;
  timeframe: string;
}

export interface Mt5ActiveChartDetectionResult {
  detected: boolean;
  cancelled?: boolean;
  status: 'detected' | 'unavailable' | 'disconnected';
  account_disconnected?: boolean;
  method?: string | null;
  reason: string | null;
  chart: Mt5ActiveChartInfo | null;
}
