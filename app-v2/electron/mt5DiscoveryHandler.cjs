const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn } = require('child_process');
const { centralLogger } = require('./logger.cjs');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');
const { lifecycleManager } = require('./lifecycleManager.cjs');
const { withLiveStreamPaused } = require('./mt5DataHandler.cjs');
const { resolveUnpackedPath } = require('./resolveUnpackedPath.cjs');
const { resolvePythonCommand, clearPythonCommandCache } = require('./pythonRuntime.cjs');

const BRIDGE_SCRIPT = resolveUnpackedPath(__dirname, '..', 'mt5-bridge', 'mt5_discovery_bridge.py');
const DEFAULT_TIMEOUT_MS = 18000;
const PYTHON_INSTALLER_URL = 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe';
const MT5_INSTALLER_URL = 'https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe';

function emitSetupProgress(sender, payload) {
  try {
    if (sender && typeof sender.isDestroyed === 'function' && !sender.isDestroyed()) {
      sender.send('v2:mt5-setup-progress', payload);
    }
  } catch (_) {}
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (_) {}
}

function downloadFileWithProgress(url, destPath, onProgress, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const attempt = (targetUrl, redirectsLeft) => {
      if (!/^https:\/\//i.test(targetUrl)) {
        reject(new Error('Refusing non-HTTPS installer download URL.'));
        return;
      }
      const req = https.get(targetUrl, { timeout: 30000 }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects while downloading installer.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          attempt(nextUrl, redirectsLeft - 1);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status}.`));
          return;
        }

        const total = Number(res.headers['content-length'] || 0) || 0;
        let received = 0;
        let lastPct = -1;
        const fileStream = fs.createWriteStream(destPath);
        let failed = false;

        const fail = (err) => {
          if (failed) return;
          failed = true;
          fileStream.destroy();
          safeUnlink(destPath);
          reject(err);
        };

        res.on('data', (chunk) => {
          received += chunk.length;
          if (typeof onProgress === 'function') {
            const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
            if (pct !== lastPct || total === 0) {
              lastPct = pct;
              onProgress({ received, total, percent: pct });
            }
          }
        });
        res.on('error', fail);
        fileStream.on('error', fail);
        fileStream.on('finish', () => {
          if (failed) return;
          fileStream.close(() => {
            if (received < 1024 * 100) {
              safeUnlink(destPath);
              reject(new Error('Downloaded installer file was incomplete.'));
              return;
            }
            resolve({ bytes: received });
          });
        });
        res.pipe(fileStream);
      });
      req.on('timeout', () => {
        req.destroy(new Error('Installer download timed out.'));
      });
      req.on('error', (err) => {
        safeUnlink(destPath);
        reject(err);
      });
    };
    attempt(url, maxRedirects);
  });
}

function runProcessWait(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: false, stdio: 'ignore' });
    } catch (err) {
      resolve({ ok: false, code: -1, error: String(err?.message || err) });
      return;
    }
    const finalize = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finalize({ ok: false, code: -2, error: 'Installer timed out.' });
    }, timeoutMs);
    child.on('error', (err) => finalize({ ok: false, code: -1, error: String(err?.message || err) }));
    child.on('close', (code) => finalize({ ok: code === 0, code }));
  });
}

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

  ipcMain.handle('v2:mt5-install-python', async (event) => {
    const gate = lifecycleManager.checkOperationAllowed('install_python');
    if (!gate.allowed) {
      return { success: false, error_code: gate.error.error_code, error: gate.error.error_message };
    }
    if (process.platform !== 'win32') {
      return { success: false, error_code: 'UNSUPPORTED_OS', error: 'Automatic Python install is only supported on Windows.' };
    }

    const tempPath = path.join(app.getPath('temp'), `fxfreeplay-python-3.12.10-${Date.now()}.exe`);
    try {
      centralLogger.info('MT5Discovery', 'Downloading official Python 3.12.10 (64-bit) installer');
      emitSetupProgress(event.sender, { target: 'python', stage: 'downloading', percent: 0, message: 'Downloading Python 3.12…' });
      await downloadFileWithProgress(PYTHON_INSTALLER_URL, tempPath, ({ percent }) => {
        emitSetupProgress(event.sender, {
          target: 'python',
          stage: 'downloading',
          percent,
          message: percent > 0 ? `Downloading Python 3.12… ${percent}%` : 'Downloading Python 3.12…',
        });
      });

      centralLogger.info('MT5Discovery', 'Running silent per-user Python 3.12.10 installer');
      emitSetupProgress(event.sender, { target: 'python', stage: 'installing', percent: 100, message: 'Installing Python 3.12 silently…' });
      const installRes = await runProcessWait(
        tempPath,
        ['/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_test=0', 'Include_pip=1'],
        300000
      );
      if (!installRes.ok) {
        centralLogger.error('MT5Discovery', `Python installer failed (code=${installRes.code}): ${installRes.error || ''}`);
        return {
          success: false,
          error_code: 'INSTALL_FAILED',
          error: 'Could not finish installing Python automatically. Please try again.',
        };
      }

      clearPythonCommandCache();
      const detected = await resolvePythonCommand();
      if (!detected) {
        return {
          success: false,
          error_code: 'VERIFY_FAILED',
          error: 'Python installed, but could not be detected yet. Please restart FX Freeplay and click Re-check.',
        };
      }
      centralLogger.info('MT5Discovery', `Python installed and detected at ${detected.cmd}`);
      emitSetupProgress(event.sender, { target: 'python', stage: 'done', percent: 100, message: 'Python installed.' });
      return { success: true, python_path: detected.cmd };
    } catch (err) {
      centralLogger.error('MT5Discovery', `Python auto-install error: ${err?.message || err}`);
      return {
        success: false,
        error_code: 'NETWORK_ERROR',
        error: 'Could not download Python. Please check your internet connection and try again.',
      };
    } finally {
      safeUnlink(tempPath);
    }
  });

  ipcMain.handle('v2:mt5-install-terminal', async (event) => {
    const gate = lifecycleManager.checkOperationAllowed('install_mt5_terminal');
    if (!gate.allowed) {
      return { success: false, error_code: gate.error.error_code, error: gate.error.error_message };
    }
    if (process.platform !== 'win32') {
      return { success: false, error_code: 'UNSUPPORTED_OS', error: 'Automatic MT5 install is only supported on Windows.' };
    }

    const tempPath = path.join(app.getPath('temp'), `fxfreeplay-mt5setup-${Date.now()}.exe`);
    try {
      centralLogger.info('MT5Discovery', 'Downloading official MetaTrader 5 installer');
      emitSetupProgress(event.sender, { target: 'terminal', stage: 'downloading', percent: 0, message: 'Downloading MetaTrader 5…' });
      await downloadFileWithProgress(MT5_INSTALLER_URL, tempPath, ({ percent }) => {
        emitSetupProgress(event.sender, {
          target: 'terminal',
          stage: 'downloading',
          percent,
          message: percent > 0 ? `Downloading MetaTrader 5… ${percent}%` : 'Downloading MetaTrader 5…',
        });
      });

      centralLogger.info('MT5Discovery', 'Launching MetaTrader 5 installer (/auto)');
      emitSetupProgress(event.sender, {
        target: 'terminal',
        stage: 'installing',
        percent: 100,
        message: 'Installing MetaTrader 5 (approve the Windows prompt if shown)…',
      });

      // Spawn detached so UI polling isn't blocked if the MT5 installer opens or keeps MT5 running after finish.
      try {
        const child = spawn(tempPath, ['/auto'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.on('error', (err) => {
          centralLogger.error('MT5Discovery', `MT5 installer spawn error: ${err?.message || err}`);
        });
        child.unref();
      } catch (spawnErr) {
        centralLogger.error('MT5Discovery', `MT5 installer launch failed: ${spawnErr?.message || spawnErr}`);
        return {
          success: false,
          error_code: 'LAUNCH_FAILED',
          error: 'Could not launch the MetaTrader 5 installer. If Windows blocked it, please approve the prompt and try again.',
        };
      }

      // Poll up to 3 minutes for MetaTrader 5 terminal to appear on disk / discovery.
      const deadline = Date.now() + 180000;
      const defaultExe = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'MetaTrader 5', 'terminal64.exe');
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2500));
        if (fs.existsSync(defaultExe)) {
          centralLogger.info('MT5Discovery', `Detected newly installed MT5 terminal at ${defaultExe}`);
          emitSetupProgress(event.sender, { target: 'terminal', stage: 'done', percent: 100, message: 'MetaTrader 5 installed.' });
          return { success: true, exe_path: defaultExe };
        }
        const probe = await runDiscoveryBridge({ cmd: 'discover_environment' }, `mt5_poll_${Date.now()}`, 10000);
        if (probe && Array.isArray(probe.terminals) && probe.terminals.length > 0) {
          centralLogger.info('MT5Discovery', `Detected newly installed MT5 terminal (${probe.terminals.length} found)`);
          emitSetupProgress(event.sender, { target: 'terminal', stage: 'done', percent: 100, message: 'MetaTrader 5 installed.' });
          return { success: true, exe_path: probe.terminals[0].exe_path };
        }
      }

      return {
        success: false,
        error_code: 'TIMEOUT',
        error: 'MetaTrader 5 installer was launched, but installation was not detected yet. Finish the installer and click Re-check.',
      };
    } catch (err) {
      centralLogger.error('MT5Discovery', `MT5 auto-install error: ${err?.message || err}`);
      return {
        success: false,
        error_code: 'NETWORK_ERROR',
        error: 'Could not download MetaTrader 5. Please check your internet connection and try again.',
      };
    } finally {
      // Leave temp installer in place briefly if detached installer might still be running.
      setTimeout(() => safeUnlink(tempPath), 5 * 60 * 1000);
    }
  });

  ipcMain.handle('v2:mt5-install-library', async (event, params) => {
    const requestId =
      typeof params?.requestId === 'string' && params.requestId.trim()
        ? params.requestId.trim()
        : `install_mt5_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const gate = lifecycleManager.checkOperationAllowed('install_mt5_library');
    if (!gate.allowed) {
      return {
        success: false,
        error_code: gate.error.error_code,
        error: gate.error.error_message,
      };
    }

    const py = await resolvePythonCommand();
    if (!py) {
      return {
        success: false,
        error_code: 'PYTHON_MISSING',
        error: 'Python 3 was not found. Please install Python first, then click Install Library.',
      };
    }

    const runPy = (args, opSuffix, timeoutMs = 180000) =>
      new Promise((resolve) => {
        const opKey = `${requestId}_${opSuffix}`;
        let settled = false;
        let stdout = '';
        let stderr = '';
        const MAX_BUF = 16384;
        const append = (cur, chunk) =>
          cur.length >= MAX_BUF ? cur : (cur + chunk.toString('utf8')).slice(0, MAX_BUF);

        let child;
        try {
          const procRecord = pythonProcessSupervisor.spawnProcess({
            cmd: py.cmd,
            args: [...py.prefixArgs, ...args],
            opId: opKey,
            purpose: `mt5_install_${opSuffix}`,
            spawnOptions: { windowsHide: true },
          });
          child = procRecord.child;
        } catch (spawnErr) {
          resolve({
            ok: false,
            code: -1,
            stdout: '',
            stderr: String(spawnErr?.message || spawnErr),
          });
          return;
        }

        activeDiscoveryProcesses.set(opKey, child);
        const finalize = (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeDiscoveryProcesses.delete(opKey);
          resolve(res);
        };

        const timer = setTimeout(() => {
          killProcess(child);
          finalize({ ok: false, code: -2, stdout, stderr: stderr + '\nTimed out.' });
        }, timeoutMs);

        if (child.stdout) child.stdout.on('data', (c) => { stdout = append(stdout, c); });
        if (child.stderr) child.stderr.on('data', (c) => { stderr = append(stderr, c); });
        child.on('error', (err) => {
          finalize({ ok: false, code: -1, stdout, stderr: stderr + '\n' + String(err?.message || err) });
        });
        child.on('close', (code) => {
          finalize({ ok: code === 0, code, stdout, stderr });
        });
      });

    centralLogger.info('MT5Discovery', `Installing MetaTrader5 Python package via ${py.cmd}`);
    emitSetupProgress(event.sender, {
      target: 'library',
      stage: 'installing',
      percent: 40,
      message: 'Installing MetaTrader5 Python library…',
    });
    const pipArgs = ['-m', 'pip', 'install', '--upgrade', '--prefer-binary', '--disable-pip-version-check', 'MetaTrader5'];
    let res = await runPy(pipArgs, 'pip');

    if (!res.ok && /no module named pip/i.test(res.stderr)) {
      centralLogger.info('MT5Discovery', 'pip missing; bootstrapping via ensurepip');
      const boot = await runPy(['-m', 'ensurepip', '--upgrade'], 'ensurepip', 60000);
      if (boot.ok) {
        res = await runPy(pipArgs, 'pip_retry');
      } else {
        centralLogger.error('MT5Discovery', `ensurepip failed: ${boot.stderr}`);
      }
    }

    if (!res.ok && /permission|access is denied|winerror 5|not writable/i.test(res.stderr)) {
      centralLogger.info('MT5Discovery', 'Retrying MetaTrader5 installation with --user');
      res = await runPy([...pipArgs, '--user'], 'pip_user');
    }

    if (!res.ok) {
      centralLogger.error('MT5Discovery', `MetaTrader5 install failed (code=${res.code}): ${res.stderr || res.stdout}`);
      if (/no matching distribution|could not find a version/i.test(res.stderr)) {
        return {
          success: false,
          error_code: 'INCOMPATIBLE_PYTHON',
          error:
            'No compatible MetaTrader5 package was found for this Python version. Please install 64-bit Python 3.10–3.12 from python.org.',
        };
      }
      if (/timed out|connection|temporary failure|sslerror|name or service not known/i.test(res.stderr)) {
        return {
          success: false,
          error_code: 'NETWORK_ERROR',
          error: 'Could not download MetaTrader5. Please check your internet connection and try again.',
        };
      }
      return {
        success: false,
        error_code: 'INSTALL_FAILED',
        error: 'Could not install the MetaTrader5 library automatically. Please try again.',
      };
    }

    const verify = await runPy(
      ['-c', 'import MetaTrader5 as mt5; print(getattr(mt5, "__version__", ""))'],
      'verify',
      15000
    );
    if (!verify.ok) {
      centralLogger.error('MT5Discovery', `MetaTrader5 post-install verify failed: ${verify.stderr}`);
      return {
        success: false,
        error_code: 'VERIFY_FAILED',
        error: 'MetaTrader5 installed, but Python could not load it. Try restarting FX Freeplay.',
      };
    }

    const version = String(verify.stdout || '').trim() || null;
    centralLogger.info('MT5Discovery', `MetaTrader5 library installed successfully (version=${version || 'unknown'})`);
    emitSetupProgress(event.sender, {
      target: 'library',
      stage: 'done',
      percent: 100,
      message: 'MetaTrader5 library installed.',
    });
    return { success: true, version };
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
