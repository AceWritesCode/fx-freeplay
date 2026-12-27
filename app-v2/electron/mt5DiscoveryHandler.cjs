const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { centralLogger } = require('./logger.cjs');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');
const { lifecycleManager } = require('./lifecycleManager.cjs');
const { withLiveStreamPaused } = require('./mt5DataHandler.cjs');
const { resolveUnpackedPath } = require('./resolveUnpackedPath.cjs');

const BRIDGE_SCRIPT = resolveUnpackedPath(__dirname, '..', 'mt5-bridge', 'mt5_discovery_bridge.py');
const DEFAULT_TIMEOUT_MS = 18000;

// Active child processes keyed by requestId for cancellation & cleanup
const activeDiscoveryProcesses = new Map();

function killProcess(child) {
  if (!child) return;
  try {
    if (child.pid) {
      pythonProcessSupervisor.killProcessTree(child.pid);
    }
    child.kill();
  } catch (_) {}
}

function terminateAllDiscoveryProcesses() {
  if (activeDiscoveryProcesses.size > 0) {
    centralLogger.info(
      'MT5Discovery',
      `Terminating ${activeDiscoveryProcesses.size} active MT5 process(es)`
    );
    for (const child of activeDiscoveryProcesses.values()) {
      killProcess(child);
    }
    activeDiscoveryProcesses.clear();
  }
}

function resolvePythonCommand() {
  const candidates = [];
  if (process.env.FX_FREEPLAY_PYTHON) {
    candidates.push({ cmd: process.env.FX_FREEPLAY_PYTHON, prefixArgs: [] });
  }
  candidates.push({ cmd: 'python', prefixArgs: [] });
  candidates.push({ cmd: 'py', prefixArgs: ['-3'] });
  candidates.push({ cmd: 'python3', prefixArgs: [] });

  return new Promise((resolve) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= candidates.length) {
        resolve(null);
        return;
      }
      const cand = candidates[idx++];
      execFile(
        cand.cmd,
        [...cand.prefixArgs, '--version'],
        { timeout: 3000, windowsHide: true },
        (err, stdout) => {
          if (!err && String(stdout || '').trim().toLowerCase().includes('python')) {
            resolve(cand);
          } else {
            tryNext();
          }
        }
      );
    };
    tryNext();
  });
}

async function runDiscoveryBridge(payload, requestId, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const gate = lifecycleManager.checkOperationAllowed(payload?.cmd || 'discovery');
  if (!gate.allowed) {
    return {
      success: false,
      error_code: gate.error.error_code,
      error: gate.error.error_message,
    };
  }

  if (!fs.existsSync(BRIDGE_SCRIPT)) {
    return {
      success: false,
      error: `MT5 discovery bridge script not found at ${BRIDGE_SCRIPT}`,
    };
  }

  const py = await resolvePythonCommand();
  if (!py) {
    return {
      success: false,
      python_installed: false,
      mt5_library_installed: false,
      installations: [],
      terminals: [],
      error: 'Python 3 interpreter was not found on system PATH.',
    };
  }

  return withLiveStreamPaused(
    `discovery:${payload?.cmd || 'probe'}:${Date.now()}`,
    () => new Promise((resolve) => {
    const reqKey = requestId || `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    let stdout = '';
    let stderr = '';

    // Send payload via stdin so sensitive authentication fields never appear in process argv
    const args = [...py.prefixArgs, BRIDGE_SCRIPT];
    let child;
    try {
      const procRecord = pythonProcessSupervisor.spawnProcess({
        cmd: py.cmd,
        args,
        opId: reqKey,
        purpose: `discovery_${payload?.cmd || 'probe'}`,
        spawnOptions: { windowsHide: true },
      });
      child = procRecord.child;
    } catch (spawnErr) {
      resolve({
        success: false,
        error_code: 'BRIDGE_SPAWN_ERROR',
        error: `Failed to spawn discovery bridge: ${spawnErr?.message || spawnErr}`,
      });
      return;
    }

    activeDiscoveryProcesses.set(reqKey, child);

    const finalize = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeDiscoveryProcesses.delete(reqKey);
      resolve(result);
    };

    const timer = setTimeout(() => {
      centralLogger.warn('MT5Discovery', `Request ${reqKey} timed out (${payload.cmd})`);
      killProcess(child);
      finalize({
        success: false,
        cancelled: false,
        error_code: 'NETWORK_TIMEOUT',
        error_message: `Operation timed out after ${Math.round(timeoutMs / 1000)}s.`,
        error: `MT5 operation timed out after ${Math.round(timeoutMs / 1000)}s.`,
      });
    }, timeoutMs);

    try {
      if (child.stdin) {
        child.stdin.on('error', () => {});
        if (!child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(JSON.stringify(payload));
          child.stdin.end();
        }
      }
    } catch (_) {}

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      finalize({
        success: false,
        error_code: 'BRIDGE_SPAWN_ERROR',
        error_message: `Failed to start Python bridge: ${err?.message || err}`,
        error: `Failed to start Python bridge: ${err?.message || err}`,
      });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        finalize({
          success: false,
          cancelled: true,
          error_code: 'CANCELLED',
          error_message: 'Operation was cancelled.',
          error: 'Operation was cancelled.',
        });
        return;
      }

      const trimmed = stdout.trim();
      if (!trimmed) {
        const msg = stderr.trim() || `Discovery process exited with code ${code}.`;
        finalize({
          success: false,
          error_code: 'EMPTY_RESPONSE',
          error_message: msg,
          error: msg,
        });
        return;
      }

      try {
        const lines = trimmed.split(/\r?\n/);
        const lastJson = lines[lines.length - 1];
        const parsed = JSON.parse(lastJson);
        finalize(parsed);
      } catch (parseErr) {
        const msg = `Invalid JSON output from MT5 discovery bridge: ${parseErr?.message || parseErr}`;
        finalize({
          success: false,
          error_code: 'INVALID_JSON',
          error_message: msg,
          error: msg,
        });
      }
    });
  })
  );
}

function registerMt5DiscoveryHandlers(ipcMain, app) {
  ipcMain.handle('v2:mt5-discover-environment', async (_event, params) => {
    const requestId = typeof params?.requestId === 'string' ? params.requestId : undefined;
    centralLogger.info('MT5Discovery', 'Running MT5 environment discovery');
    return runDiscoveryBridge({ cmd: 'discover_environment' }, requestId);
  });

  ipcMain.handle('v2:mt5-inspect-terminal', async (_event, params) => {
    const requestId = typeof params?.requestId === 'string' ? params.requestId : undefined;
    const exePath = typeof params?.exePath === 'string' ? params.exePath : '';
    const dataPath = typeof params?.dataPath === 'string' ? params.dataPath : undefined;

    if (!exePath) {
      return {
        success: false,
        terminal_verified: false,
        broker_connected: false,
        accounts: [],
        active_account: null,
        known_servers: [],
        error: 'Terminal executable path is required.',
      };
    }

    centralLogger.info('MT5Discovery', `Inspecting selected MT5 terminal: ${path.basename(exePath)}`);
    return runDiscoveryBridge(
      {
        cmd: 'inspect_terminal',
        exe_path: exePath,
        data_path: dataPath || null,
      },
      requestId
    );
  });

  ipcMain.handle('v2:mt5-authenticate-account', async (_event, params) => {
    const requestId = typeof params?.requestId === 'string' ? params.requestId : undefined;
    const exePath = typeof params?.exePath === 'string' ? params.exePath : '';
    const dataPath = typeof params?.dataPath === 'string' ? params.dataPath : undefined;
    const login = Number(params?.login);
    const server = typeof params?.server === 'string' ? params.server.trim() : '';
    const password = typeof params?.password === 'string' ? params.password : undefined;

    if (!exePath) {
      return {
        success: false,
        error_code: 'TERMINAL_REQUIRED',
        error_message: 'Selected terminal executable path is required.',
        requires_password: false,
      };
    }
    if (!Number.isInteger(login) || login <= 0) {
      return {
        success: false,
        error_code: 'INVALID_PARAMS',
        error_message: 'Account login ID must be a positive integer.',
        requires_password: false,
      };
    }
    if (!server) {
      return {
        success: false,
        error_code: 'INVALID_SERVER',
        error_message: 'Broker server name is required.',
        requires_password: false,
      };
    }

    // Security rule: never log passwords or sensitive credentials
    centralLogger.info(
      'MT5Discovery',
      `Authenticating account on terminal=${path.basename(exePath)} login=${login} server=${server}`
    );

    return runDiscoveryBridge(
      {
        cmd: 'authenticate_account',
        exe_path: exePath,
        data_path: dataPath || null,
        login,
        server,
        ...(password ? { password } : {}),
      },
      requestId,
      20000
    );
  });

  ipcMain.handle('v2:mt5-detect-active-chart', async (_event, params) => {
    const requestId = typeof params?.requestId === 'string' ? params.requestId : undefined;
    const exePath = typeof params?.exePath === 'string' ? params.exePath : '';
    const expectedLogin =
      params?.expectedLogin !== undefined && params?.expectedLogin !== null
        ? Number(params.expectedLogin)
        : null;
    const expectedServer =
      typeof params?.expectedServer === 'string' ? params.expectedServer : null;

    if (!exePath) {
      return {
        detected: false,
        status: 'unavailable',
        account_disconnected: false,
        reason: 'Terminal executable path is required for active chart detection.',
        chart: null,
      };
    }

    centralLogger.info('MT5Discovery', 'Detecting active chart window in selected MT5 terminal');
    return runDiscoveryBridge(
      {
        cmd: 'detect_active_chart',
        exe_path: exePath,
        expected_login: expectedLogin,
        expected_server: expectedServer,
      },
      requestId
    );
  });

  ipcMain.on('v2:mt5-cancel-discovery', (_event, requestId) => {
    if (!requestId || requestId === 'all') {
      terminateAllDiscoveryProcesses();
      return;
    }
    const child = activeDiscoveryProcesses.get(requestId);
    if (child) {
      activeDiscoveryProcesses.delete(requestId);
      killProcess(child);
    }
  });

  app.on('will-quit', () => {
    terminateAllDiscoveryProcesses();
  });
}

module.exports = {
  registerMt5DiscoveryHandlers,
  terminateAllDiscoveryProcesses,
};
