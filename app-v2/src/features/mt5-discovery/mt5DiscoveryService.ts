import type {
  Mt5ActiveChartDetectionResult,
  Mt5AuthRequest,
  Mt5AuthResult,
  Mt5EnvironmentDiscoveryResult,
  Mt5TerminalInspectionResult,
} from './types';

function nextRequestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export const mt5DiscoveryService = {
  createRequestId(prefix: string): string {
    return nextRequestId(prefix);
  },

  async discoverEnvironment(
    requestId?: string
  ): Promise<Mt5EnvironmentDiscoveryResult> {
    if (!window.mt5DiscoveryAPI) {
      return {
        success: false,
        python_installed: false,
        python_version: null,
        mt5_library_installed: false,
        mt5_library_version: null,
        installations: [],
        installations_count: 0,
        terminals: [],
        terminals_count: 0,
        error: 'MT5 discovery IPC is only available inside the FX Freeplay Electron desktop runtime.',
      };
    }

    const res = (await window.mt5DiscoveryAPI.discoverEnvironment(
      requestId
    )) as Partial<Mt5EnvironmentDiscoveryResult> | null;

    if (!res) {
      return {
        success: false,
        python_installed: false,
        python_version: null,
        mt5_library_installed: false,
        mt5_library_version: null,
        installations: [],
        installations_count: 0,
        terminals: [],
        terminals_count: 0,
        error: 'Empty response from MT5 environment discovery.',
      };
    }

    return {
      success: Boolean(res.success),
      cancelled: Boolean(res.cancelled),
      error: res.error,
      python_installed: Boolean(res.python_installed),
      python_version: res.python_version ?? null,
      mt5_library_installed: Boolean(res.mt5_library_installed),
      mt5_library_version: res.mt5_library_version ?? null,
      installations: Array.isArray(res.installations) ? res.installations : [],
      installations_count: Number(res.installations_count ?? 0),
      terminals: Array.isArray(res.terminals) ? res.terminals : [],
      terminals_count: Number(res.terminals_count ?? 0),
    };
  },

  async inspectTerminal(
    exePath: string,
    dataPath?: string | null,
    requestId?: string
  ): Promise<Mt5TerminalInspectionResult> {
    if (!window.mt5DiscoveryAPI) {
      return {
        success: false,
        error: 'MT5 discovery IPC unavailable.',
        terminal_verified: false,
        broker_connected: false,
        data_path: dataPath ?? null,
        accounts: [],
        active_account: null,
        known_servers: [],
      };
    }

    const res = (await window.mt5DiscoveryAPI.inspectTerminal(
      exePath,
      dataPath,
      requestId
    )) as Partial<Mt5TerminalInspectionResult> | null;

    if (!res) {
      return {
        success: false,
        error: 'No inspection response received for selected terminal.',
        terminal_verified: false,
        broker_connected: false,
        data_path: dataPath ?? null,
        accounts: [],
        active_account: null,
        known_servers: [],
      };
    }

    return {
      success: Boolean(res.success),
      cancelled: Boolean(res.cancelled),
      error: res.error ?? null,
      terminal_verified: Boolean(res.terminal_verified),
      broker_connected: Boolean(res.broker_connected),
      data_path: res.data_path ?? dataPath ?? null,
      accounts: Array.isArray(res.accounts) ? res.accounts : [],
      active_account: res.active_account ?? null,
      known_servers: Array.isArray(res.known_servers) ? res.known_servers : [],
    };
  },

  async authenticateAccount(req: Mt5AuthRequest): Promise<Mt5AuthResult> {
    if (!window.mt5DiscoveryAPI) {
      return {
        success: false,
        error_code: 'IPC_UNAVAILABLE',
        error_message: 'MT5 authentication IPC unavailable.',
        requires_password: false,
      };
    }

    const res = (await window.mt5DiscoveryAPI.authenticateAccount({
      requestId: req.requestId,
      exePath: req.exePath,
      dataPath: req.dataPath,
      login: req.login,
      server: req.server,
      password: req.password,
    })) as Partial<Mt5AuthResult> | null;

    if (!res) {
      return {
        success: false,
        error_code: 'EMPTY_RESPONSE',
        error_message: 'No authentication response received from MT5 bridge.',
        requires_password: false,
      };
    }

    return {
      success: Boolean(res.success),
      cancelled: Boolean(res.cancelled),
      error_code: res.error_code ?? null,
      error_message: res.error_message ?? null,
      requires_password: Boolean(res.requires_password),
      terminal_verified: res.terminal_verified,
      broker_connected: res.broker_connected,
      data_path: res.data_path,
      verified_account: res.verified_account,
      accounts: Array.isArray(res.accounts) ? res.accounts : undefined,
      known_servers: Array.isArray(res.known_servers) ? res.known_servers : undefined,
    };
  },

  async detectActiveChart(
    exePath: string,
    expectedLogin?: number | null,
    expectedServer?: string | null,
    requestId?: string
  ): Promise<Mt5ActiveChartDetectionResult> {
    if (!window.mt5DiscoveryAPI) {
      return {
        detected: false,
        status: 'unavailable',
        account_disconnected: false,
        reason: 'MT5 discovery IPC unavailable.',
        chart: null,
      };
    }

    const res = (await window.mt5DiscoveryAPI.detectActiveChart(
      exePath,
      expectedLogin,
      expectedServer,
      requestId
    )) as Partial<Mt5ActiveChartDetectionResult> | null;

    if (!res) {
      return {
        detected: false,
        status: 'unavailable',
        account_disconnected: false,
        reason: 'No active chart inspection response received.',
        chart: null,
      };
    }

    const status = res.account_disconnected
      ? 'disconnected'
      : res.detected
      ? 'detected'
      : 'unavailable';

    return {
      detected: Boolean(res.detected),
      cancelled: Boolean(res.cancelled),
      status,
      account_disconnected: Boolean(res.account_disconnected),
      method: res.method ?? null,
      reason: res.reason ?? null,
      chart: res.chart ?? null,
    };
  },

  async installPython(): Promise<{ success: boolean; python_path?: string; error?: string; error_code?: string }> {
    if (!window.mt5DiscoveryAPI?.installPython) {
      return {
        success: false,
        error_code: 'UNAVAILABLE',
        error: 'Automatic Python installation is only available inside the FX Freeplay desktop app.',
      };
    }
    const res = await window.mt5DiscoveryAPI.installPython();
    return res
      ? { success: Boolean(res.success), python_path: res.python_path, error: res.error, error_code: res.error_code }
      : { success: false, error_code: 'EMPTY_RESPONSE', error: 'No response received while installing Python.' };
  },

  async installMt5Terminal(): Promise<{ success: boolean; exe_path?: string; error?: string; error_code?: string }> {
    if (!window.mt5DiscoveryAPI?.installMt5Terminal) {
      return {
        success: false,
        error_code: 'UNAVAILABLE',
        error: 'Automatic MetaTrader 5 installation is only available inside the FX Freeplay desktop app.',
      };
    }
    const res = await window.mt5DiscoveryAPI.installMt5Terminal();
    return res
      ? { success: Boolean(res.success), exe_path: res.exe_path, error: res.error, error_code: res.error_code }
      : { success: false, error_code: 'EMPTY_RESPONSE', error: 'No response received while installing MetaTrader 5.' };
  },

  onSetupProgress(
    callback: (payload: { target: 'python' | 'library' | 'terminal'; stage: string; percent: number; message: string }) => void
  ): () => void {
    return window.mt5DiscoveryAPI?.onSetupProgress?.(callback) ?? (() => {});
  },

  async installMt5Library(
    requestId?: string
  ): Promise<{ success: boolean; version?: string | null; error?: string; error_code?: string }> {
    if (!window.mt5DiscoveryAPI?.installMt5Library) {
      return {
        success: false,
        error_code: 'UNAVAILABLE',
        error: 'Automatic library installation is only available inside the FX Freeplay desktop app.',
      };
    }
    const res = await window.mt5DiscoveryAPI.installMt5Library(requestId);
    if (!res) {
      return {
        success: false,
        error_code: 'EMPTY_RESPONSE',
        error: 'No response received while installing MetaTrader5.',
      };
    }
    return {
      success: Boolean(res.success),
      version: res.version ?? null,
      error: res.error,
      error_code: res.error_code,
    };
  },

  cancelDiscovery(requestId?: string): void {
    window.mt5DiscoveryAPI?.cancelDiscovery(requestId);
  },

  openExternal(url: string): void {
    window.electronAPI?.openExternal(url);
  },
};
