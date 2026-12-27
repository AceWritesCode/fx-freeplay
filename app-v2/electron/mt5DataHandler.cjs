const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { centralLogger } = require('./logger.cjs');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');
const { lifecycleManager } = require('./lifecycleManager.cjs');
const { LiveTickStreamManager } = require('./liveTickStreamManager.cjs');
const { PersistentDataBridgeWorker } = require('./persistentDataBridge.cjs');
const { resolveUnpackedPath } = require('./resolveUnpackedPath.cjs');

const DATA_BRIDGE_SCRIPT = resolveUnpackedPath(__dirname, '..', 'mt5-bridge', 'mt5_data_bridge.py');
const TIMEFRAMES_SPEC_PATH = resolveUnpackedPath(__dirname, '..', 'shared', 'timeframes.spec.json');
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_CONCURRENT_DATA_BRIDGES = 3;
let activeBridgeSlots = 0;
const pendingBridgeQueue = [];

function withDataBridgeSlot(bypass, fn) {
  if (bypass) return fn();
  return new Promise((resolve, reject) => {
    const run = () => {
      activeBridgeSlots += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeBridgeSlots = Math.max(0, activeBridgeSlots - 1);
          const next = pendingBridgeQueue.shift();
          if (next) next();
        });
    };
    if (activeBridgeSlots < MAX_CONCURRENT_DATA_BRIDGES) {
      run();
    } else {
      pendingBridgeQueue.push(run);
    }
  });
}
const DEFAULT_CANCEL_TIMEOUT_MS = 4000;
const DEFAULT_STARTUP_TIMEOUT_MS = 15000;
const DEFAULT_INACTIVITY_TIMEOUT_MS = 90000;
const MAX_STDERR_BYTES = 16384;

function safeWriteStdin(child, text) {
  if (!child || child.killed || child.exitCode != null || child.signalCode != null) {
    return false;
  }
  const stdin = child.stdin;
  if (!stdin || stdin.destroyed || !stdin.writable) {
    return false;
  }
  try {
    return Boolean(stdin.write(text));
  } catch (_) {
    return false;
  }
}

let cachedPythonCmd = null;
let cachedTimeframeAliases = null;
let activeDestructiveOp = null;
const activeDataProcesses = new Set();
const activeImports = new Map();
const activeImportKeys = new Map();

function loadTimeframeAliasMap() {
  if (cachedTimeframeAliases) {
    return cachedTimeframeAliases;
  }
  const map = new Map();
  try {
    if (fs.existsSync(TIMEFRAMES_SPEC_PATH)) {
      const spec = JSON.parse(fs.readFileSync(TIMEFRAMES_SPEC_PATH, 'utf8'));
      for (const tf of spec.canonical_timeframes || []) {
        const canonical = String(tf.id);
        map.set(canonical.toLowerCase(), canonical);
        for (const alias of tf.aliases || []) {
          map.set(String(alias).toLowerCase(), canonical);
        }
      }
    }
  } catch (_) {}
  cachedTimeframeAliases = map;
  return map;
}

function canonicalizeTimeframeHint(rawTf) {
  if (rawTf == null) return '';
  const trimmed = String(rawTf).trim();
  if (!trimmed) return '';
  // Preserve exact M1/1M ambiguity case distinction matching TimeframeService ('1M' stays distinct from '1m')
  if (trimmed === '1M') return '1M';
  const aliases = loadTimeframeAliasMap();
  return aliases.get(trimmed.toLowerCase()) || trimmed;
}

function buildImportLockKeys(params) {
  const dataRoot = typeof params?.dataRoot === 'string'
    ? path.normalize(path.resolve(params.dataRoot.trim())).toLowerCase()
    : (typeof params?.data_root === 'string'
        ? path.normalize(path.resolve(params.data_root.trim())).toLowerCase()
        : '');
  const server = String(params?.server || '').trim().toLowerCase();
  const login = Number(params?.login);
  const accountId = String(params?.accountId || params?.account_id || '').trim().toLowerCase();
  const symbol = String(params?.symbol || '').trim();
  const timeframe = canonicalizeTimeframeHint(params?.timeframe);
  if (!symbol || !timeframe) {
    return [];
  }
  const keys = [];
  if (server && Number.isInteger(login) && login > 0) {
    keys.push(`${dataRoot}::${server}::${login}::${symbol}::${timeframe}`);
  }
  if (accountId) {
    keys.push(`${dataRoot}::account::${accountId}::${symbol}::${timeframe}`);
  }
  return keys;
}

function buildImportLockKey(params) {
  return buildImportLockKeys(params)[0] || null;
}

function createImportId() {
  return `imp_${crypto.randomBytes(10).toString('hex')}`;
}

function createRefreshId() {
  return `ref_${crypto.randomBytes(10).toString('hex')}`;
}

function createSwitchId() {
  return `sw_${crypto.randomBytes(10).toString('hex')}`;
}

function killChildSafely(child, signal) {
  if (!child) return;
  try {
    if (child.pid) {
      pythonProcessSupervisor.killProcessTree(child.pid);
    }
    if (signal) {
      child.kill(signal);
    } else {
      child.kill();
    }
  } catch (_) {}
}

function resolvePythonCommandCached() {
  if (cachedPythonCmd) {
    return Promise.resolve(cachedPythonCmd);
  }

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
            cachedPythonCmd = cand;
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

function cancelStreamingById(operationId, options = {}, meta = {}) {
  const cleanId = typeof operationId === 'string' ? operationId.trim() : '';
  const kind = meta.kind === 'refresh' || meta.kind === 'switch' ? meta.kind : 'import';
  const isRefresh = kind === 'refresh';
  const isSwitch = kind === 'switch';
  const invalidCode = isRefresh
    ? 'INVALID_REFRESH_ID'
    : (isSwitch ? 'INVALID_SWITCH_ID' : 'INVALID_IMPORT_ID');
  const idLabel = isRefresh ? 'refreshId' : (isSwitch ? 'switchId' : 'importId');
  const logTag = isRefresh ? 'MT5Refresh' : (isSwitch ? 'MT5TimeframeSwitch' : 'MT5Import');
  const label = isRefresh ? 'Refresh' : (isSwitch ? 'Timeframe switch' : 'Import');

  if (!cleanId) {
    return {
      ok: false,
      found: false,
      import_id: '',
      ...(isRefresh ? { refresh_id: '' } : {}),
      ...(isSwitch ? { switch_id: '' } : {}),
      error_code: invalidCode,
      error_message: `${idLabel} must be a non-empty string.`,
    };
  }

  const entry = activeImports.get(cleanId);
  if (!entry) {
    return {
      ok: true,
      found: false,
      alreadyCompleted: true,
      import_id: cleanId,
      ...(isRefresh ? { refresh_id: cleanId } : {}),
      ...(isSwitch ? { switch_id: cleanId } : {}),
    };
  }

  if (entry.cancelRequested) {
    return {
      ok: true,
      found: true,
      alreadyCancelling: true,
      import_id: cleanId,
      ...(isRefresh || entry.kind === 'refresh' ? { refresh_id: cleanId } : {}),
      ...(isSwitch || entry.kind === 'switch' ? { switch_id: cleanId } : {}),
    };
  }

  entry.cancelRequested = true;
  const cancelTimeoutMs =
    typeof options.cancelTimeoutMs === 'number' && options.cancelTimeoutMs > 0
      ? options.cancelTimeoutMs
      : entry.cancelTimeoutMs;
  const cancelCmd =
    entry.cancelCmd || (isRefresh ? 'cancel_refresh' : (isSwitch ? 'cancel_switch' : 'cancel_import'));
  const forcedCode =
    entry.forcedCancelCode ||
    (isRefresh
      ? 'REFRESH_CANCELLED_FORCED'
      : (isSwitch ? 'TIMEFRAME_SWITCH_CANCELLED_FORCED' : 'IMPORT_CANCELLED_FORCED'));

  safeWriteStdin(
    entry.child,
    `${JSON.stringify({ cmd: cancelCmd, import_id: cleanId, refresh_id: cleanId, switch_id: cleanId })}\n`
  );

  entry.cancelTimer = setTimeout(() => {
    centralLogger.warn(
      logTag,
      `${label} ${cleanId} did not exit within ${cancelTimeoutMs}ms after cancel request; forcing process termination.`
    );
    killChildSafely(entry.child, process.platform === 'win32' ? undefined : 'SIGKILL');
    entry.finalize({
      type: 'cancelled',
      ok: false,
      success: false,
      cancelled: true,
      forced: true,
      import_id: cleanId,
      ...(entry.kind === 'refresh' || isRefresh ? { refresh_id: cleanId } : {}),
      ...(entry.kind === 'switch' || isSwitch ? { switch_id: cleanId } : {}),
      stage: entry.lastStage || 'saving_data',
      error_code: forcedCode,
      error_message: `${label} cancelled and background process was forcefully terminated after timeout.`,
      recoverable: true,
    });
  }, cancelTimeoutMs);

  return {
    ok: true,
    found: true,
    cancelling: true,
    import_id: cleanId,
    ...(entry.kind === 'refresh' || isRefresh ? { refresh_id: cleanId } : {}),
    ...(entry.kind === 'switch' || isSwitch ? { switch_id: cleanId } : {}),
  };
}

function cancelImportById(importId, options = {}) {
  return cancelStreamingById(importId, options, { kind: 'import' });
}

function cancelRefreshById(refreshId, options = {}) {
  return cancelStreamingById(refreshId, options, { kind: 'refresh' });
}

function cancelTimeframeSwitchById(switchId, options = {}) {
  return cancelStreamingById(switchId, options, { kind: 'switch' });
}

function cancelAllActiveOperations() {
  const cancelledIds = [];
  for (const [opId] of activeImports.entries()) {
    try {
      cancelStreamingById(opId, { cancelTimeoutMs: 500 });
      cancelledIds.push(opId);
    } catch (_) {}
  }
  return cancelledIds;
}

function terminateAllDataProcesses() {
  if (activeImports.size > 0) {
    centralLogger.info('MT5Import', `Terminating ${activeImports.size} active import/refresh process(es)`);
    for (const entry of Array.from(activeImports.values())) {
      safeWriteStdin(
        entry.child,
        `${JSON.stringify({
          cmd: entry.cancelCmd || 'cancel_import',
          import_id: entry.importId,
          refresh_id: entry.importId,
          switch_id: entry.importId,
        })}\n`
      );
      killChildSafely(entry.child);
      entry.cleanupLocksAndTimers();
    }
    activeImports.clear();
    activeImportKeys.clear();
  }

  if (activeDataProcesses.size > 0) {
    centralLogger.info('MT5Data', `Terminating ${activeDataProcesses.size} active data bridge process(es)`);
    for (const child of activeDataProcesses) {
      killChildSafely(child);
    }
    activeDataProcesses.clear();
  }

  void liveTickStreamManager.stop();
}

async function runDataBridge(payload, timeoutOrDeps = DEFAULT_TIMEOUT_MS, depsArg = {}) {
  const deps =
    typeof timeoutOrDeps === 'object' && timeoutOrDeps !== null
      ? timeoutOrDeps
      : (typeof depsArg === 'object' && depsArg !== null ? depsArg : {});
  const timeoutMs =
    typeof timeoutOrDeps === 'number' && Number.isFinite(timeoutOrDeps) && timeoutOrDeps > 0
      ? timeoutOrDeps
      : typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
        ? deps.timeoutMs
        : DEFAULT_TIMEOUT_MS;

  const isInternalShutdown = Boolean(deps.isInternalShutdown || deps.internal);
  const gate = lifecycleManager.checkOperationAllowed(payload?.cmd || 'data_bridge', {
    isInternalShutdown,
  });
  if (!gate.allowed) {
    return gate.error;
  }

  const bridgeScript = deps.bridgeScript || DATA_BRIDGE_SCRIPT;
  const resolvePython = deps.resolvePython || resolvePythonCommandCached;
  const spawnFn = deps.spawnFn || spawn;

  // Use persistent Python DB worker for routine SQLite/timeframe commands when no test overrides are injected
  if (
    !deps.bridgeScript &&
    !deps.resolvePython &&
    !deps.spawnFn &&
    !isInternalShutdown &&
    persistentDataBridge.isEligible(payload?.cmd)
  ) {
    const fastRes = await persistentDataBridge.request(payload, timeoutMs);
    if (fastRes !== null && typeof fastRes === 'object') {
      return fastRes;
    }
  }

  if (!fs.existsSync(bridgeScript)) {
    return {
      ok: false,
      success: false,
      error_code: 'BRIDGE_MISSING',
      error_message: `MT5 data bridge script not found at ${bridgeScript}`,
    };
  }

  let py;
  try {
    py = await resolvePython();
  } catch (resolveErr) {
    return {
      ok: false,
      success: false,
      error_code: 'PYTHON_RESOLVE_ERROR',
      error_message: `Failed to locate Python 3 interpreter: ${resolveErr?.message || resolveErr}`,
    };
  }
  if (!py) {
    return {
      ok: false,
      success: false,
      error_code: 'PYTHON_MISSING',
      error_message: 'Python 3 interpreter was not found on system PATH.',
    };
  }

  return withDataBridgeSlot(isInternalShutdown, () => new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';

    const args = [...(py.prefixArgs || []), bridgeScript];
    let child;
    try {
      const procRecord = pythonProcessSupervisor.spawnProcess({
        cmd: py.cmd,
        args,
        opId: payload?.cmd || 'data_cmd',
        purpose: 'data_bridge',
        spawnOptions: { windowsHide: true },
        spawnFn,
      });
      child = procRecord.child;
    } catch (spawnErr) {
      resolve({
        ok: false,
        success: false,
        error_code: 'BRIDGE_SPAWN_ERROR',
        error_message: `Failed to start Python data bridge: ${spawnErr?.message || spawnErr}`,
      });
      return;
    }

    activeDataProcesses.add(child);

    const finalize = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeDataProcesses.delete(child);
      resolve(res);
    };

    const timer = setTimeout(() => {
      centralLogger.warn('MT5Data', `Data bridge command '${payload?.cmd}' timed out after ${timeoutMs}ms`);
      killChildSafely(child);
      finalize({
        ok: false,
        success: false,
        error_code: 'DATA_BRIDGE_TIMEOUT',
        error_message: `Database operation timed out after ${Math.round(timeoutMs / 1000)}s.`,
      });
    }, timeoutMs);

    try {
      if (child.stdin && typeof child.stdin.on === 'function') {
        child.stdin.on('error', () => {});
      }
      if (safeWriteStdin(child, JSON.stringify(payload))) {
        child.stdin.end();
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
        ok: false,
        success: false,
        error_code: 'BRIDGE_SPAWN_ERROR',
        error_message: `Failed to start Python data bridge: ${err?.message || err}`,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      const trimmed = stdout.trim();
      if (!trimmed) {
        finalize({
          ok: false,
          success: false,
          error_code: 'EMPTY_RESPONSE',
          error_message: stderr.trim() || `Data bridge exited with code ${code}.`,
        });
        return;
      }

      try {
        const lines = trimmed.split(/\r?\n/);
        const parsed = JSON.parse(lines[lines.length - 1]);
        finalize(parsed);
      } catch (parseErr) {
        finalize({
          ok: false,
          success: false,
          error_code: 'INVALID_JSON',
          error_message: `Invalid JSON from MT5 data bridge: ${parseErr?.message || parseErr}`,
        });
      }
    });
  }));
}

const STREAMING_CONFIGS = {
  import: {
    kind: 'import',
    label: 'Import',
    lowerLabel: 'import',
    logTag: 'MT5Import',
    cliFlag: '--stream-import',
    cmd: 'import_chart_data',
    cancelCmd: 'cancel_import',
    idField: 'import_id',
    createId: createImportId,
    progressChannel: 'v2:mt5-import-progress',
    initialStage: 'checking_account',
    invalidReqCode: 'INVALID_IMPORT_REQUEST',
    dupIdCode: 'DUPLICATE_IMPORT_ID',
    dupInProgressCode: 'DUPLICATE_IMPORT_IN_PROGRESS',
    startupErrorCode: 'IMPORT_STARTUP_TIMEOUT',
    timeoutErrorCode: 'IMPORT_TIMEOUT',
    cancelErrorCode: 'IMPORT_CANCELLED',
    forcedCancelCode: 'IMPORT_CANCELLED_FORCED',
  },
  refresh: {
    kind: 'refresh',
    label: 'Refresh',
    lowerLabel: 'refresh',
    logTag: 'MT5Refresh',
    cliFlag: '--stream-refresh',
    cmd: 'refresh_chart_data',
    cancelCmd: 'cancel_refresh',
    idField: 'refresh_id',
    createId: createRefreshId,
    progressChannel: 'v2:mt5-refresh-progress',
    initialStage: 'checking_account',
    invalidReqCode: 'INVALID_REFRESH_REQUEST',
    dupIdCode: 'DUPLICATE_REFRESH_ID',
    dupInProgressCode: 'DUPLICATE_REFRESH_IN_PROGRESS',
    startupErrorCode: 'REFRESH_STARTUP_TIMEOUT',
    timeoutErrorCode: 'REFRESH_TIMEOUT',
    cancelErrorCode: 'REFRESH_CANCELLED',
    forcedCancelCode: 'REFRESH_CANCELLED_FORCED',
  },
  switch: {
    kind: 'switch',
    label: 'Timeframe switch',
    lowerLabel: 'timeframe switch',
    logTag: 'MT5TimeframeSwitch',
    cliFlag: '--stream-switch-timeframe',
    cmd: 'switch_timeframe_import',
    cancelCmd: 'cancel_switch',
    idField: 'switch_id',
    createId: createSwitchId,
    progressChannel: 'v2:mt5-timeframe-progress',
    initialStage: 'checking_account',
    invalidReqCode: 'INVALID_TIMEFRAME_SWITCH_REQUEST',
    dupIdCode: 'DUPLICATE_SWITCH_ID',
    dupInProgressCode: 'DUPLICATE_SWITCH_IN_PROGRESS',
    startupErrorCode: 'TIMEFRAME_SWITCH_STARTUP_TIMEOUT',
    timeoutErrorCode: 'TIMEFRAME_SWITCH_TIMEOUT',
    cancelErrorCode: 'TIMEFRAME_SWITCH_CANCELLED',
    forcedCancelCode: 'TIMEFRAME_SWITCH_CANCELLED_FORCED',
  },
};

function resolveStreamingOperationId(kind, params) {
  const candidates = kind === 'refresh'
    ? [params.refreshId, params.refresh_id, params.importId, params.import_id]
    : (kind === 'switch'
        ? [params.switchId, params.switch_id, params.importId, params.import_id]
        : [params.importId, params.import_id]);
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return STREAMING_CONFIGS[kind].createId();
}

async function runStreamingBridge(kind, params, options = {}) {
  const cfg = STREAMING_CONFIGS[kind] || STREAMING_CONFIGS.import;
  const bridgeScript = options.dataBridgeScript || DATA_BRIDGE_SCRIPT;
  const sender = options.sender || null;
  const spawnFn = options.spawnFn || spawn;
  const resolvePyFn = options.resolvePythonFn || resolvePythonCommandCached;
  const cancelTimeoutMs =
    typeof options.cancelTimeoutMs === 'number' && options.cancelTimeoutMs > 0
      ? options.cancelTimeoutMs
      : (typeof params?.cancelTimeoutMs === 'number' && params.cancelTimeoutMs > 0
          ? params.cancelTimeoutMs
          : DEFAULT_CANCEL_TIMEOUT_MS);
  // Long-running operations do NOT inherit DEFAULT_TIMEOUT_MS (15s); 0 disables wall-clock cutoff unless configured.
  const operationTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : (typeof params?.timeoutMs === 'number' && params.timeoutMs > 0
          ? params.timeoutMs
          : 0);
  // Handshake guard ONLY until Python emits its first valid NDJSON message; cleared once streaming begins.
  const startupTimeoutMs =
    typeof options.startupTimeoutMs === 'number' && options.startupTimeoutMs >= 0
      ? options.startupTimeoutMs
      : (typeof params?.startupTimeoutMs === 'number' && params.startupTimeoutMs >= 0
          ? params.startupTimeoutMs
          : DEFAULT_STARTUP_TIMEOUT_MS);
  // Inactivity guard resets on every valid NDJSON progress event so long multi-chunk imports succeed
  // while genuinely stalled bridges cannot hang the UI indefinitely.
  const inactivityTimeoutMs =
    typeof options.inactivityTimeoutMs === 'number' && options.inactivityTimeoutMs >= 0
      ? options.inactivityTimeoutMs
      : (typeof params?.inactivityTimeoutMs === 'number' && params.inactivityTimeoutMs >= 0
          ? params.inactivityTimeoutMs
          : (operationTimeoutMs > 0 ? 0 : DEFAULT_INACTIVITY_TIMEOUT_MS));

  const attachIds = (obj, opId) => ({
    ...obj,
    import_id: opId,
    ...(cfg.kind === 'refresh' ? { refresh_id: opId } : {}),
    ...(cfg.kind === 'switch' ? { switch_id: opId } : {}),
  });

  const gate = lifecycleManager.checkOperationAllowed(cfg.label || 'streaming_operation');
  if (!gate.allowed) {
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'lifecycle',
      error_code: gate.error.error_code,
      error_message: gate.error.error_message,
      recoverable: false,
    }, params?.importId || params?.refreshId || params?.switchId || 'op_declined');
  }

  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return {
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'validating_request',
      error_code: cfg.invalidReqCode,
      error_message: `${cfg.label} request must be a plain object.`,
      recoverable: false,
    };
  }

  const opId = resolveStreamingOperationId(cfg.kind, params);

  if (activeImports.has(opId)) {
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: cfg.initialStage,
      error_code: cfg.dupIdCode,
      error_message: `${cfg.label} '${opId}' is already in progress.`,
      recoverable: true,
    }, opId);
  }

  if (activeDestructiveOp) {
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'checking_databases',
      error_code: 'DESTRUCTIVE_OP_IN_PROGRESS',
      error_message: `Cannot start ${cfg.lowerLabel} while database operation '${activeDestructiveOp}' is in progress.`,
      recoverable: true,
    }, opId);
  }

  const lockKeys = buildImportLockKeys(params);
  const lockKey = lockKeys[0] || null;
  const conflictingKey = lockKeys.find((k) => activeImportKeys.has(k));
  if (conflictingKey) {
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: cfg.initialStage,
      error_code: cfg.dupInProgressCode,
      error_message: `An active import or refresh for this account, symbol, and timeframe is already running.`,
      recoverable: true,
      details: { active_import_id: activeImportKeys.get(conflictingKey) },
    }, opId);
  }

  if (!fs.existsSync(bridgeScript)) {
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'bridge',
      error_code: 'BRIDGE_MISSING',
      error_message: `MT5 data bridge script not found at ${bridgeScript}`,
      recoverable: false,
    }, opId);
  }

  // Reserve lock synchronously before async Python resolution so simultaneous calls cannot race.
  const placeholderEntry = {
    kind: cfg.kind,
    cancelCmd: cfg.cancelCmd,
    forcedCancelCode: cfg.forcedCancelCode,
    importId: opId,
    lockKey,
    lockKeys,
    child: null,
    sender,
    cancelRequested: false,
    cancelTimeoutMs,
    cancelTimer: null,
    lastStage: cfg.initialStage,
    cleanupLocksAndTimers: () => {
      if (activeImports.get(opId) === placeholderEntry) {
        activeImports.delete(opId);
      }
      for (const k of lockKeys) {
        if (activeImportKeys.get(k) === opId) {
          activeImportKeys.delete(k);
        }
      }
    },
    finalize: () => {
      placeholderEntry.cleanupLocksAndTimers();
    },
  };
  activeImports.set(opId, placeholderEntry);
  for (const k of lockKeys) {
    activeImportKeys.set(k, opId);
  }

  let py;
  try {
    py = await resolvePyFn();
  } catch (resolveErr) {
    placeholderEntry.cleanupLocksAndTimers();
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'bridge',
      error_code: 'PYTHON_RESOLVE_ERROR',
      error_message: `Failed to locate Python 3 interpreter: ${resolveErr?.message || resolveErr}`,
      recoverable: false,
    }, opId);
  }
  if (!py) {
    placeholderEntry.cleanupLocksAndTimers();
    return attachIds({
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      stage: 'bridge',
      error_code: 'PYTHON_MISSING',
      error_message: 'Python 3 interpreter was not found on system PATH.',
      recoverable: false,
    }, opId);
  }

  const payload = {
    ...params,
    cmd: cfg.cmd,
    import_id: opId,
    ...(cfg.kind === 'refresh' ? { refresh_id: opId } : {}),
    ...(cfg.kind === 'switch' ? { switch_id: opId } : {}),
  };
  delete payload.cancelTimeoutMs;
  delete payload.timeoutMs;
  delete payload.startupTimeoutMs;
  delete payload.inactivityTimeoutMs;

  return new Promise((resolve) => {
    if (placeholderEntry.cancelRequested) {
      placeholderEntry.cleanupLocksAndTimers();
      resolve(attachIds({
        type: 'cancelled',
        ok: false,
        success: false,
        cancelled: true,
        stage: cfg.initialStage,
        error_code: cfg.cancelErrorCode,
        error_message: `${cfg.label} cancelled prior to Python process spawn.`,
        recoverable: true,
      }, opId));
      return;
    }
    const args = [...(py.prefixArgs || []), bridgeScript, cfg.cliFlag];
    let child;
    try {
      const procRecord = pythonProcessSupervisor.spawnProcess({
        cmd: py.cmd,
        args,
        opId,
        purpose: cfg.label || 'streaming_bridge',
        spawnOptions: { windowsHide: true },
        spawnFn,
      });
      child = procRecord.child;
    } catch (spawnErr) {
      placeholderEntry.cleanupLocksAndTimers();
      resolve(attachIds({
        type: 'error',
        ok: false,
        success: false,
        cancelled: false,
        stage: 'bridge',
        error_code: 'BRIDGE_SPAWN_ERROR',
        error_message: `Failed to spawn Python ${cfg.lowerLabel} bridge: ${spawnErr?.message || spawnErr}`,
        recoverable: false,
      }, opId));
      return;
    }

    const decoder = new StringDecoder('utf8');
    const startedAtMs = Date.now();
    let stdoutBuffer = '';
    let stderrTail = '';
    let settled = false;
    let firstEventReceived = false;
    let invalidJsonCount = 0;
    let terminalResult = null;
    let operationTimer = null;
    let inactivityTimer = null;
    let startupTimer = null;
    let onSenderDestroyed = null;

    const entry = {
      kind: cfg.kind,
      cancelCmd: cfg.cancelCmd,
      forcedCancelCode: cfg.forcedCancelCode,
      importId: opId,
      lockKey,
      child,
      sender,
      cancelRequested: false,
      cancelTimeoutMs,
      cancelTimer: null,
      lastStage: cfg.initialStage,
      cleanupLocksAndTimers: () => {
        if (entry.cancelTimer) {
          clearTimeout(entry.cancelTimer);
          entry.cancelTimer = null;
        }
        if (operationTimer) {
          clearTimeout(operationTimer);
          operationTimer = null;
        }
        if (inactivityTimer) {
          clearTimeout(inactivityTimer);
          inactivityTimer = null;
        }
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
        if (activeImports.get(opId) === entry) {
          activeImports.delete(opId);
        }
        for (const k of lockKeys) {
          if (activeImportKeys.get(k) === opId) {
            activeImportKeys.delete(k);
          }
        }
        if (sender && onSenderDestroyed && typeof sender.removeListener === 'function') {
          sender.removeListener('destroyed', onSenderDestroyed);
          onSenderDestroyed = null;
        }
        try {
          child.stdin?.removeAllListeners();
          child.stdout?.removeAllListeners();
          child.stderr?.removeAllListeners();
          child.removeAllListeners();
        } catch (_) {}
      },
      finalize: (result) => {
        if (settled) return;
        settled = true;
        entry.cleanupLocksAndTimers();
        try {
          if (child.stdin && !child.stdin.destroyed) {
            child.stdin.end();
          }
        } catch (_) {}
        resolve(result);
      },
    };

    activeImports.set(opId, entry);
    for (const k of lockKeys) {
      activeImportKeys.set(k, opId);
    }

    if (sender && typeof sender.once === 'function') {
      onSenderDestroyed = () => {
        centralLogger.info(cfg.logTag, `Originating renderer destroyed; cancelling ${cfg.lowerLabel} ${opId}`);
        cancelStreamingById(opId, {}, { kind: cfg.kind });
      };
      sender.once('destroyed', onSenderDestroyed);
    }

    if (startupTimeoutMs > 0) {
      startupTimer = setTimeout(() => {
        if (firstEventReceived || settled) return;
        const elapsedMs = Date.now() - startedAtMs;
        centralLogger.warn(
          cfg.logTag,
          `${cfg.label} ${opId} did not emit any initial progress or response within ${startupTimeoutMs}ms (elapsed=${elapsedMs}ms)`
        );
        killChildSafely(child);
        entry.finalize(attachIds({
          type: 'error',
          ok: false,
          success: false,
          cancelled: false,
          stage: entry.lastStage,
          error_code: cfg.startupErrorCode,
          error_message: `Python ${cfg.lowerLabel} bridge did not respond during startup. Verify MT5 terminal and retry.`,
          recoverable: true,
        }, opId));
      }, startupTimeoutMs);
    }

    if (operationTimeoutMs > 0) {
      operationTimer = setTimeout(() => {
        centralLogger.warn(cfg.logTag, `${cfg.label} ${opId} timed out after ${operationTimeoutMs}ms`);
        killChildSafely(child);
        entry.finalize(attachIds({
          type: 'error',
          ok: false,
          success: false,
          cancelled: false,
          stage: entry.lastStage,
          error_code: cfg.timeoutErrorCode,
          error_message: `${cfg.label} operation timed out after ${Math.round(operationTimeoutMs / 1000)}s.`,
          recoverable: true,
        }, opId));
      }, operationTimeoutMs);
    }

    const resetInactivityTimer = () => {
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
      if (inactivityTimeoutMs > 0 && !settled) {
        inactivityTimer = setTimeout(() => {
          if (settled) return;
          centralLogger.warn(
            cfg.logTag,
            `${cfg.label} ${opId} produced no progress for ${inactivityTimeoutMs}ms at stage=${entry.lastStage}; terminating stalled bridge.`
          );
          killChildSafely(child);
          entry.finalize(attachIds({
            type: 'error',
            ok: false,
            success: false,
            cancelled: false,
            stage: entry.lastStage,
            error_code: cfg.timeoutErrorCode,
            error_message: `${cfg.label} stalled with no progress for ${Math.round(inactivityTimeoutMs / 1000)}s. Verify MT5 terminal and retry.`,
            recoverable: true,
          }, opId));
        }, inactivityTimeoutMs);
      }
    };

    const markFirstEventReceived = () => {
      if (!firstEventReceived) {
        firstEventReceived = true;
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      }
      resetInactivityTimer();
    };

    const sendProgressToOriginatingRenderer = (msg) => {
      if (!sender) return;
      if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return;
      if (typeof sender.send === 'function') {
        sender.send(cfg.progressChannel, msg);
      }
    };

    const handleParsedLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (!trimmed.startsWith('{')) {
        invalidJsonCount += 1;
        centralLogger.warn(cfg.logTag, `Ignored non-JSON stdout line from ${cfg.lowerLabel} ${opId}`);
        return;
      }

      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        invalidJsonCount += 1;
        centralLogger.warn(
          cfg.logTag,
          `Ignored malformed JSON stdout line from ${cfg.lowerLabel} ${opId}: ${err?.message || err}`
        );
        return;
      }

      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        invalidJsonCount += 1;
        return;
      }

      const msgType = msg.type;
      const elapsedMs = typeof msg.elapsed_ms === 'number' ? msg.elapsed_ms : Date.now() - startedAtMs;
      if (msgType === 'progress') {
        const msgId = msg[cfg.idField] || msg.import_id || msg.refresh_id || msg.switch_id;
        if (msgId && String(msgId) !== opId) {
          return;
        }
        markFirstEventReceived();
        if (typeof msg.stage === 'string') {
          entry.lastStage = msg.stage;
        }
        centralLogger.info(
          cfg.logTag,
          `[${opId}] stage=${msg.stage} pct=${msg.percentage}% elapsed=${elapsedMs}ms`
        );
        sendProgressToOriginatingRenderer(attachIds({
          ...msg,
          elapsed_ms: elapsedMs,
        }, opId));
        return;
      }

      if (msgType === 'success' || msgType === 'error' || msgType === 'cancelled') {
        if (terminalResult !== null) {
          // Enforce strictly single terminal message semantics.
          return;
        }
        markFirstEventReceived();
        const detailParts = [];
        if (msg.details && typeof msg.details === 'object') {
          if (msg.details.mt5_error_code !== undefined && msg.details.mt5_error_code !== null) {
            detailParts.push(`mt5_code=${msg.details.mt5_error_code}`);
          }
          if (msg.details.mt5_error_message) {
            detailParts.push(`mt5_msg="${msg.details.mt5_error_message}"`);
          }
          if (msg.details.attempts !== undefined && msg.details.attempts !== null) {
            detailParts.push(`attempts=${msg.details.attempts}`);
          }
        }
        const detailSuffix = detailParts.length > 0 ? ` ${detailParts.join(' ')}` : '';
        centralLogger.info(
          cfg.logTag,
          `[${opId}] terminal=${msgType} stage=${entry.lastStage} elapsed=${elapsedMs}ms${msg.error_code ? ` code=${msg.error_code}` : ''}${detailSuffix}`
        );
        terminalResult = attachIds({
          ...msg,
        }, msg[cfg.idField] || msg.import_id || opId);
        entry.finalize(terminalResult);
      }
    };

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        if (settled) return;
        const decoded = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        stdoutBuffer += decoded;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || '';
        for (const line of lines) {
          if (settled) break;
          handleParsedLine(line);
        }
      });
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderrTail += text;
        if (stderrTail.length > MAX_STDERR_BYTES) {
          stderrTail = stderrTail.slice(-MAX_STDERR_BYTES);
        }
      });
    }

    child.on('error', (err) => {
      if (stderrTail.trim()) {
        centralLogger.warn(cfg.logTag, `${cfg.label} ${opId} stderr: ${stderrTail.trim()}`);
      }
      entry.finalize(attachIds({
        type: 'error',
        ok: false,
        success: false,
        cancelled: false,
        stage: entry.lastStage,
        error_code: 'BRIDGE_SPAWN_ERROR',
        error_message: `Failed to start Python ${cfg.lowerLabel} bridge: ${err?.message || err}`,
        recoverable: false,
      }, opId));
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      stdoutBuffer += decoder.end();
      if (stdoutBuffer.trim()) {
        handleParsedLine(stdoutBuffer);
      }
      if (settled || terminalResult !== null) return;

      const stderrSummary = stderrTail.trim();
      if (stderrSummary) {
        centralLogger.warn(cfg.logTag, `${cfg.label} ${opId} exited unexpectedly (${code ?? signal}): ${stderrSummary}`);
      }

      if (entry.cancelRequested) {
        entry.finalize(attachIds({
          type: 'cancelled',
          ok: false,
          success: false,
          cancelled: true,
          stage: entry.lastStage,
          error_code: cfg.cancelErrorCode,
          error_message: `${cfg.label} process terminated following cancellation request.`,
          recoverable: true,
        }, opId));
        return;
      }

      if (invalidJsonCount > 0) {
        entry.finalize(attachIds({
          type: 'error',
          ok: false,
          success: false,
          cancelled: false,
          stage: entry.lastStage,
          error_code: 'INVALID_JSON',
          error_message: `Python ${cfg.lowerLabel} bridge emitted invalid JSON without a valid terminal result.`,
          recoverable: false,
        }, opId));
        return;
      }

      entry.finalize(attachIds({
        type: 'error',
        ok: false,
        success: false,
        cancelled: false,
        stage: entry.lastStage,
        error_code: 'MISSING_TERMINAL_RESULT',
        error_message: stderrSummary || `Python ${cfg.lowerLabel} process exited unexpectedly (code=${code}, signal=${signal}) without a terminal result.`,
        recoverable: true,
      }, opId));
    });

    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', (writeErr) => {
        if (settled || entry.cancelRequested) return;
        centralLogger.warn(
          cfg.logTag,
          `${cfg.label} ${opId} stdin pipe error (${writeErr?.code || 'ERR'}): ${writeErr?.message || writeErr}`
        );
      });
    }

    try {
      if (!child.stdin || child.stdin.destroyed) {
        throw new Error('Child stdin is unavailable.');
      }
      if (!safeWriteStdin(child, `${JSON.stringify(payload)}\n`)) {
        throw new Error('Failed to write payload to child stdin.');
      }
    } catch (writeErr) {
      killChildSafely(child);
      entry.finalize(attachIds({
        type: 'error',
        ok: false,
        success: false,
        cancelled: false,
        stage: 'bridge',
        error_code: 'BRIDGE_STDIN_ERROR',
        error_message: `Failed to write request to Python ${cfg.lowerLabel} bridge: ${writeErr?.message || writeErr}`,
        recoverable: false,
      }, opId));
    }
  });
}

function emitLiveStreamEvent(channel, payload) {
  try {
    const { BrowserWindow } = require('electron');
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  } catch {
    // Non-Electron test environment
  }
}

const liveTickStreamManager = new LiveTickStreamManager({
  resolvePython: resolvePythonCommandCached,
  emitEvent: emitLiveStreamEvent,
  supervisor: pythonProcessSupervisor,
});

const persistentDataBridge = new PersistentDataBridgeWorker({
  resolvePython: resolvePythonCommandCached,
  scriptPath: DATA_BRIDGE_SCRIPT,
});

async function withLiveStreamPaused(reason, fn) {
  return liveTickStreamManager.runPaused(reason, fn);
}

async function runImportBridge(params, options = {}) {
  return withLiveStreamPaused(`import:${Date.now()}`, () => runStreamingBridge('import', params, options));
}

async function runRefreshBridge(params, options = {}) {
  return withLiveStreamPaused(`refresh:${Date.now()}`, () => runStreamingBridge('refresh', params, options));
}

async function runSwitchTimeframeBridge(params, options = {}) {
  return withLiveStreamPaused(`switch:${Date.now()}`, () => runStreamingBridge('switch', params, options));
}

async function loadTimeframeDatasetBridge(params = {}, deps = {}) {
  if (activeDestructiveOp) {
    centralLogger.warn('DataMgmt', `Rejected load_timeframe_dataset: '${activeDestructiveOp}' in progress`);
    return {
      ok: false,
      success: false,
      status: 'error',
      error_code: 'DESTRUCTIVE_OP_IN_PROGRESS',
      error_message: `Cannot switch chart timeframe while database operation ('${activeDestructiveOp}') is in progress.`,
      recoverable: true,
    };
  }
  const res = await runDataBridge(
    {
      ...params,
      cmd: 'load_timeframe_dataset',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
  centralLogger.info(
    'TimeframeSwitch',
    `load_timeframe_dataset status=${res?.status || (res?.ok ? 'ok' : 'error')} symbol=${res?.symbol || res?.handoff?.symbol || 'NONE'} tf=${res?.timeframe || res?.handoff?.timeframe || 'NONE'} code=${res?.error_code || 'NONE'}`
  );
  return res;
}

async function fetchOlderCandlesBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  const beforeMs = typeof params?.beforeMs === 'number' ? params.beforeMs : Number(params?.beforeMs);
  const limit = typeof params?.limit === 'number' && params.limit > 0 ? Math.min(10000, Math.round(params.limit)) : 3000;
  if (!symbol || !timeframe || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return {
      ok: false,
      success: false,
      transient: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'fetchOlderCandles requires non-empty symbol, timeframe, and beforeMs > 0.',
    };
  }

  // 1. Check local SQLite first via persistent worker (no live stream pause)
  const sqlRes = await queryCandleRangeBridge(
    {
      symbol,
      timeframe,
      accountId: params?.accountId,
      beforeMs,
      limit,
      dataRoot: params?.dataRoot,
    },
    deps
  );
  if (sqlRes?.ok && Array.isArray(sqlRes.candles) && sqlRes.candles.length > 0) {
    return {
      ok: true,
      success: true,
      source: 'sqlite',
      candles: sqlRes.candles,
      has_more: Boolean(sqlRes.has_more),
      exhausted: false,
    };
  }

  // 2. Fallback to MT5 copy_rates_from and persist into SQLite
  return runDataBridge(
    {
      cmd: 'fetch_older_candles',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: Math.floor(beforeMs),
      limit,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
}

async function probeMt5AccountBridge(params = {}, deps = {}) {
  return runDataBridge(
    {
      cmd: 'probe_active_mt5_account',
      exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 15000, ...deps }
  );
}

async function switchActiveAccountBridge(params = {}, deps = {}) {
  return withLiveStreamPaused(`switch_account:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'switch_active_account',
        account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
        auto_detect_mt5: Boolean(params?.autoDetectMt5),
        exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 20000, ...deps }
    )
  );
}

async function queryCandleRangeBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  if (!symbol || !timeframe) {
    return {
      ok: false,
      success: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'queryCandleRange requires non-empty symbol and timeframe.',
    };
  }

  const res = await runDataBridge(
    {
      cmd: 'query_candle_range',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: typeof params?.beforeMs === 'number' ? params.beforeMs : undefined,
      after_ms: typeof params?.afterMs === 'number' ? params.afterMs : undefined,
      limit: typeof params?.limit === 'number' ? params.limit : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 30000, ...deps }
  );
  return res;
}

async function fetchOlderCandlesBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  const beforeMs = typeof params?.beforeMs === 'number' ? params.beforeMs : Number(params?.beforeMs);
  const limit = typeof params?.limit === 'number' && params.limit > 0 ? Math.min(10000, Math.round(params.limit)) : 3000;
  if (!symbol || !timeframe || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return {
      ok: false,
      success: false,
      transient: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'fetchOlderCandles requires non-empty symbol, timeframe, and beforeMs > 0.',
    };
  }

  // 1. Check local SQLite first via persistent worker (no live stream pause)
  const sqlRes = await queryCandleRangeBridge(
    {
      symbol,
      timeframe,
      accountId: params?.accountId,
      beforeMs,
      limit,
      dataRoot: params?.dataRoot,
    },
    deps
  );
  if (sqlRes?.ok && Array.isArray(sqlRes.candles) && sqlRes.candles.length > 0) {
    return {
      ok: true,
      success: true,
      source: 'sqlite',
      candles: sqlRes.candles,
      has_more: Boolean(sqlRes.has_more),
      exhausted: false,
    };
  }

  // 2. Fallback to MT5 copy_rates_from and persist into SQLite
  return runDataBridge(
    {
      cmd: 'fetch_older_candles',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: Math.floor(beforeMs),
      limit,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
}

async function probeMt5AccountBridge(params = {}, deps = {}) {
  return runDataBridge(
    {
      cmd: 'probe_active_mt5_account',
      exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 15000, ...deps }
  );
}

async function switchActiveAccountBridge(params = {}, deps = {}) {
  return withLiveStreamPaused(`switch_account:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'switch_active_account',
        account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
        auto_detect_mt5: Boolean(params?.autoDetectMt5),
        exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 20000, ...deps }
    )
  );
}

function requireNonEmptyString(val, fieldName) {
  if (typeof val !== 'string' || !val.trim()) {
    return null;
  }
  return val.trim();
}

async function syncSymbolCatalogBridge(params = {}, deps = {}) {
  const res = await withLiveStreamPaused(`sync_symbol_catalog:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'sync_symbol_catalog',
        account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
        force_refresh: Boolean(params?.forceRefresh),
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 45000, ...deps }
    )
  );
  centralLogger.info(
    'SymbolCatalog',
    `sync_symbol_catalog ok=${Boolean(res?.ok)} source=${res?.source || 'NONE'} synced=${Boolean(res?.synced)} count=${Array.isArray(res?.symbols) ? res.symbols.length : 0} code=${res?.error_code || 'NONE'}`
  );
  return res;
}

async function fetchOlderCandlesBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  const beforeMs = typeof params?.beforeMs === 'number' ? params.beforeMs : Number(params?.beforeMs);
  const limit = typeof params?.limit === 'number' && params.limit > 0 ? Math.min(10000, Math.round(params.limit)) : 3000;
  if (!symbol || !timeframe || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return {
      ok: false,
      success: false,
      transient: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'fetchOlderCandles requires non-empty symbol, timeframe, and beforeMs > 0.',
    };
  }

  // 1. Check local SQLite first via persistent worker (no live stream pause)
  const sqlRes = await queryCandleRangeBridge(
    {
      symbol,
      timeframe,
      accountId: params?.accountId,
      beforeMs,
      limit,
      dataRoot: params?.dataRoot,
    },
    deps
  );
  if (sqlRes?.ok && Array.isArray(sqlRes.candles) && sqlRes.candles.length > 0) {
    return {
      ok: true,
      success: true,
      source: 'sqlite',
      candles: sqlRes.candles,
      has_more: Boolean(sqlRes.has_more),
      exhausted: false,
    };
  }

  // 2. Fallback to MT5 copy_rates_from and persist into SQLite
  return runDataBridge(
    {
      cmd: 'fetch_older_candles',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: Math.floor(beforeMs),
      limit,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
}

async function probeMt5AccountBridge(params = {}, deps = {}) {
  return runDataBridge(
    {
      cmd: 'probe_active_mt5_account',
      exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 15000, ...deps }
  );
}

async function switchActiveAccountBridge(params = {}, deps = {}) {
  return withLiveStreamPaused(`switch_account:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'switch_active_account',
        account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
        auto_detect_mt5: Boolean(params?.autoDetectMt5),
        exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 20000, ...deps }
    )
  );
}

async function searchSymbolCatalogBridge(params = {}, deps = {}) {
  const res = await runDataBridge(
    {
      cmd: 'search_symbol_catalog',
      account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
      query: typeof params?.query === 'string' ? params.query : undefined,
      category: typeof params?.category === 'string' ? params.category : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 20000, ...deps }
  );
  return res;
}

async function fetchOlderCandlesBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  const beforeMs = typeof params?.beforeMs === 'number' ? params.beforeMs : Number(params?.beforeMs);
  const limit = typeof params?.limit === 'number' && params.limit > 0 ? Math.min(10000, Math.round(params.limit)) : 3000;
  if (!symbol || !timeframe || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return {
      ok: false,
      success: false,
      transient: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'fetchOlderCandles requires non-empty symbol, timeframe, and beforeMs > 0.',
    };
  }

  // 1. Check local SQLite first via persistent worker (no live stream pause)
  const sqlRes = await queryCandleRangeBridge(
    {
      symbol,
      timeframe,
      accountId: params?.accountId,
      beforeMs,
      limit,
      dataRoot: params?.dataRoot,
    },
    deps
  );
  if (sqlRes?.ok && Array.isArray(sqlRes.candles) && sqlRes.candles.length > 0) {
    return {
      ok: true,
      success: true,
      source: 'sqlite',
      candles: sqlRes.candles,
      has_more: Boolean(sqlRes.has_more),
      exhausted: false,
    };
  }

  // 2. Fallback to MT5 copy_rates_from and persist into SQLite
  return runDataBridge(
    {
      cmd: 'fetch_older_candles',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: Math.floor(beforeMs),
      limit,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
}

async function probeMt5AccountBridge(params = {}, deps = {}) {
  return runDataBridge(
    {
      cmd: 'probe_active_mt5_account',
      exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 15000, ...deps }
  );
}

async function switchActiveAccountBridge(params = {}, deps = {}) {
  return withLiveStreamPaused(`switch_account:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'switch_active_account',
        account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
        auto_detect_mt5: Boolean(params?.autoDetectMt5),
        exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 20000, ...deps }
    )
  );
}

async function restoreActiveChartBridge(params = {}, deps = {}) {
  if (activeDestructiveOp) {
    centralLogger.warn('DataMgmt', `Rejected restore_active_chart: '${activeDestructiveOp}' in progress`);
    return {
      ok: false,
      success: false,
      status: 'error',
      error_code: 'DESTRUCTIVE_OP_IN_PROGRESS',
      error_message: `Cannot restore workspace while database operation ('${activeDestructiveOp}') is in progress.`,
      recoverable: true,
      data_preserved: true,
    };
  }
  const res = await runDataBridge(
    {
      cmd: 'restore_active_chart',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
  centralLogger.info(
    'WorkspaceRestore',
    `restore_active_chart status=${res?.status || (res?.ok ? 'ok' : 'error')} symbol=${res?.handoff?.symbol || 'NONE'} bars=${res?.handoff?.bar_count ?? 0} code=${res?.error_code || 'NONE'}`
  );
  return res;
}

async function fetchOlderCandlesBridge(params = {}, deps = {}) {
  const symbol = typeof params?.symbol === 'string' ? params.symbol.trim() : '';
  const timeframe = typeof params?.timeframe === 'string' ? params.timeframe.trim() : '';
  const beforeMs = typeof params?.beforeMs === 'number' ? params.beforeMs : Number(params?.beforeMs);
  const limit = typeof params?.limit === 'number' && params.limit > 0 ? Math.min(10000, Math.round(params.limit)) : 3000;
  if (!symbol || !timeframe || !Number.isFinite(beforeMs) || beforeMs <= 0) {
    return {
      ok: false,
      success: false,
      transient: false,
      error_code: 'INVALID_PARAMETERS',
      error_message: 'fetchOlderCandles requires non-empty symbol, timeframe, and beforeMs > 0.',
    };
  }

  // 1. Check local SQLite first via persistent worker (no live stream pause)
  const sqlRes = await queryCandleRangeBridge(
    {
      symbol,
      timeframe,
      accountId: params?.accountId,
      beforeMs,
      limit,
      dataRoot: params?.dataRoot,
    },
    deps
  );
  if (sqlRes?.ok && Array.isArray(sqlRes.candles) && sqlRes.candles.length > 0) {
    return {
      ok: true,
      success: true,
      source: 'sqlite',
      candles: sqlRes.candles,
      has_more: Boolean(sqlRes.has_more),
      exhausted: false,
    };
  }

  // 2. Fallback to MT5 copy_rates_from and persist into SQLite
  return runDataBridge(
    {
      cmd: 'fetch_older_candles',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol,
      timeframe,
      before_ms: Math.floor(beforeMs),
      limit,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 45000, ...deps }
  );
}

async function probeMt5AccountBridge(params = {}, deps = {}) {
  return runDataBridge(
    {
      cmd: 'probe_active_mt5_account',
      exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    },
    { timeoutMs: 15000, ...deps }
  );
}

async function switchActiveAccountBridge(params = {}, deps = {}) {
  return withLiveStreamPaused(`switch_account:${Date.now()}`, () =>
    runDataBridge(
      {
        cmd: 'switch_active_account',
        account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
        auto_detect_mt5: Boolean(params?.autoDetectMt5),
        exe_path: typeof params?.exePath === 'string' ? params.exePath.trim() : undefined,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      },
      { timeoutMs: 20000, ...deps }
    )
  );
}

async function runGuardedDataMutation(opName, payload, deps = {}) {
  if (activeImports.size > 0) {
    centralLogger.warn('DataMgmt', `Rejected ${opName}: active MT5 import in progress (${activeImports.size})`);
    return {
      ok: false,
      success: false,
      error_code: 'ACTIVE_IMPORT_IN_PROGRESS',
      error_message: 'Cannot modify or delete databases while an MT5 import is active.',
    };
  }
  if (activeDestructiveOp) {
    centralLogger.warn('DataMgmt', `Rejected ${opName}: '${activeDestructiveOp}' already running`);
    return {
      ok: false,
      success: false,
      error_code: 'DESTRUCTIVE_OP_IN_PROGRESS',
      error_message: `Another database operation ('${activeDestructiveOp}') is already in progress.`,
    };
  }

  activeDestructiveOp = opName;
  centralLogger.info('DataMgmt', `Starting database operation: ${opName}`);
  try {
    const res = await withLiveStreamPaused(
      `data_mutation:${opName}`,
      () => runDataBridge(payload, deps)
    );
    centralLogger.info(
      'DataMgmt',
      `Completed ${opName}: ok=${Boolean(res?.ok || res?.success)} code=${res?.error_code || 'NONE'}`
    );
    return res;
  } catch (err) {
    centralLogger.error('DataMgmt', `Operation ${opName} failed: ${err?.message || err}`);
    return {
      ok: false,
      success: false,
      error_code: 'DATA_MGMT_FAILURE',
      error_message: err?.message || String(err),
    };
  } finally {
    activeDestructiveOp = null;
  }
}

function registerMt5DataHandlers(ipcMain, app) {
  lifecycleManager.setDataBridgeRunner((payload, opts) => runDataBridge(payload, opts));
  lifecycleManager.setOperationCanceller(() => cancelAllActiveOperations());

  ipcMain.handle('v2:db-initialize-environment', async (_event, params) => {
    return runDataBridge({
      cmd: 'initialize_environment',
      verify_full: Boolean(params?.verifyFull),
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-get-environment-summary', async (_event, params) => {
    return runDataBridge({
      cmd: 'get_environment_summary',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-validate-active-consistency', async (_event, params) => {
    return runDataBridge({
      cmd: 'validate_active_consistency',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-check-account-readiness', async (_event, params) => {
    return runDataBridge({
      cmd: 'check_account_readiness',
      server: typeof params?.server === 'string' ? params.server : undefined,
      login: params?.login,
      account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
      account_folder: typeof params?.accountFolder === 'string' ? params.accountFolder : undefined,
      timeframe_id: typeof params?.timeframeId === 'string' ? params.timeframeId : undefined,
      full_integrity: Boolean(params?.fullIntegrity),
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-reconcile-account', async (_event, params) => {
    return runDataBridge({
      cmd: 'reconcile_account',
      account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
      account_folder: typeof params?.accountFolder === 'string' ? params.accountFolder : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:tf-resolve', async (_event, params) => {
    return runDataBridge({
      cmd: 'resolve_timeframe',
      timeframe: params?.timeframe,
      available_sources: Array.isArray(params?.availableSources) ? params.availableSources : undefined,
    });
  });

  ipcMain.handle('v2:mt5-import-chart', async (event, params) => {
    return runImportBridge(params, { sender: event?.sender });
  });

  ipcMain.handle('v2:mt5-cancel-import', async (_event, importIdOrParams) => {
    const id =
      typeof importIdOrParams === 'string'
        ? importIdOrParams
        : importIdOrParams?.importId;
    return cancelImportById(id);
  });

  ipcMain.handle('v2:mt5-refresh-chart', async (event, params) => {
    return runRefreshBridge(params, { sender: event?.sender });
  });

  ipcMain.handle('v2:mt5-cancel-refresh', async (_event, refreshIdOrParams) => {
    const id =
      typeof refreshIdOrParams === 'string'
        ? refreshIdOrParams
        : (refreshIdOrParams?.refreshId || refreshIdOrParams?.importId);
    return cancelRefreshById(id);
  });

  ipcMain.handle('v2:mt5-load-timeframe-dataset', async (_event, params) => {
    return loadTimeframeDatasetBridge(params);
  });

  ipcMain.handle('v2:mt5-switch-timeframe-import', async (event, params) => {
    return runSwitchTimeframeBridge(params, { sender: event?.sender });
  });

  ipcMain.handle('v2:mt5-cancel-timeframe-switch', async (_event, switchIdOrParams) => {
    const id =
      typeof switchIdOrParams === 'string'
        ? switchIdOrParams
        : (switchIdOrParams?.switchId || switchIdOrParams?.importId);
    return cancelTimeframeSwitchById(id);
  });

  ipcMain.handle('v2:mt5-sync-symbol-catalog', async (_event, params) => {
    return syncSymbolCatalogBridge(params);
  });

  ipcMain.handle('v2:db-search-symbol-catalog', async (_event, params) => {
    return searchSymbolCatalogBridge(params);
  });

  ipcMain.handle('v2:db-delete-watchlist-symbol', async (_event, params) => {
    const symbolName = requireNonEmptyString(params?.symbolName, 'symbolName');
    if (!symbolName) {
      return {
        ok: false,
        success: false,
        error_code: 'INVALID_ARGUMENT',
        error_message: 'symbolName must be a non-empty string.',
      };
    }
    return runGuardedDataMutation('delete_watchlist_symbol', {
      cmd: 'delete_symbol_dataset',
      account_id: typeof params?.accountId === 'string' ? params.accountId.trim() : undefined,
      symbol_name: symbolName,
      preserve_metadata: true,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-restore-active-chart', async (_event, params) => {
    return restoreActiveChartBridge(params);
  });

  ipcMain.handle('v2:db-query-candle-range', async (_event, params) => {
    return queryCandleRangeBridge(params);
  });

  ipcMain.handle('v2:db-fetch-older-candles', async (_event, params) => {
    return fetchOlderCandlesBridge(params);
  });

  ipcMain.handle('v2:db-probe-mt5-account', async (_event, params) => {
    return probeMt5AccountBridge(params);
  });

  ipcMain.handle('v2:db-switch-active-account', async (_event, params) => {
    return switchActiveAccountBridge(params);
  });

  ipcMain.handle('v2:db-inspect-all', async (_event, params) => {
    return runDataBridge({
      cmd: 'inspect_data_management',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-inspect-tables', async (_event, params) => {
    return runDataBridge({
      cmd: 'inspect_database_tables',
      db_kind: typeof params?.dbKind === 'string' ? params.dbKind : '',
      account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
      timeframe_id: typeof params?.timeframeId === 'string' ? params.timeframeId : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-query-records', async (_event, params) => {
    return runDataBridge({
      cmd: 'query_table_records',
      db_kind: typeof params?.dbKind === 'string' ? params.dbKind : '',
      table_name: typeof params?.tableName === 'string' ? params.tableName : '',
      account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
      timeframe_id: typeof params?.timeframeId === 'string' ? params.timeframeId : undefined,
      page: typeof params?.page === 'number' ? params.page : 1,
      page_size: typeof params?.pageSize === 'number' ? params.pageSize : 50,
      search: typeof params?.search === 'string' ? params.search : undefined,
      sort_column: typeof params?.sortColumn === 'string' ? params.sortColumn : undefined,
      sort_dir: typeof params?.sortDir === 'string' ? params.sortDir : 'asc',
      filter_symbol_id: typeof params?.filterSymbolId === 'string' ? params.filterSymbolId : undefined,
      filter_timestamp_from_ms: typeof params?.filterTimestampFromMs === 'number' ? params.filterTimestampFromMs : undefined,
      filter_timestamp_to_ms: typeof params?.filterTimestampToMs === 'number' ? params.filterTimestampToMs : undefined,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-delete-timeframe', async (_event, params) => {
    const accountId = requireNonEmptyString(params?.accountId, 'accountId');
    const timeframeId = requireNonEmptyString(params?.timeframeId, 'timeframeId');
    if (!accountId || !timeframeId) {
      return {
        ok: false,
        success: false,
        error_code: 'INVALID_ARGUMENT',
        error_message: 'Both accountId and timeframeId must be non-empty strings.',
      };
    }
    return runGuardedDataMutation('delete_timeframe_dataset', {
      cmd: 'delete_timeframe_dataset',
      account_id: accountId,
      timeframe_id: timeframeId,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-delete-symbol', async (_event, params) => {
    const accountId = requireNonEmptyString(params?.accountId, 'accountId');
    const symbolName = requireNonEmptyString(params?.symbolName, 'symbolName');
    if (!accountId || !symbolName) {
      return {
        ok: false,
        success: false,
        error_code: 'INVALID_ARGUMENT',
        error_message: 'Both accountId and symbolName must be non-empty strings.',
      };
    }
    return runGuardedDataMutation('delete_symbol_dataset', {
      cmd: 'delete_symbol_dataset',
      account_id: accountId,
      symbol_name: symbolName,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-delete-account', async (_event, params) => {
    const accountId = requireNonEmptyString(params?.accountId, 'accountId');
    if (!accountId) {
      return {
        ok: false,
        success: false,
        error_code: 'INVALID_ARGUMENT',
        error_message: 'accountId must be a non-empty string.',
      };
    }
    return runGuardedDataMutation('delete_account', {
      cmd: 'delete_account',
      account_id: accountId,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-delete-terminal', async (_event, params) => {
    const terminalId = requireNonEmptyString(params?.terminalId, 'terminalId');
    if (!terminalId) {
      return {
        ok: false,
        success: false,
        error_code: 'INVALID_ARGUMENT',
        error_message: 'terminalId must be a non-empty string.',
      };
    }
    return runGuardedDataMutation('delete_terminal', {
      cmd: 'delete_terminal',
      terminal_id: terminalId,
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-factory-reset', async (_event, params) => {
    const confirm = typeof params?.confirm === 'string' ? params.confirm.trim().toUpperCase() : '';
    if (confirm !== 'RESET') {
      return {
        ok: false,
        success: false,
        error_code: 'CONFIRMATION_REQUIRED',
        error_message: "Factory reset requires explicit confirmation string 'RESET'.",
      };
    }
    return runGuardedDataMutation('factory_reset', {
      cmd: 'factory_reset',
      confirm: 'RESET',
      data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
    });
  });

  ipcMain.handle('v2:db-open-data-folder', async () => {
    const { shell } = require('electron');
    const dataRoot =
      typeof process.env.FX_FREEPLAY_DATA_DIR === 'string' && process.env.FX_FREEPLAY_DATA_DIR.trim()
        ? path.resolve(process.env.FX_FREEPLAY_DATA_DIR.trim())
        : path.join(app.getPath('appData'), 'FX Freeplay', 'Data');
    fs.mkdirSync(dataRoot, { recursive: true });
    const errMsg = await shell.openPath(dataRoot);
    return {
      ok: !errMsg,
      path: dataRoot,
      error_message: errMsg || null,
    };
  });

  ipcMain.handle('v2:mt5-sync-journal-history', async (_event, params) => {
    const exePath = typeof params?.exePath === 'string' ? params.exePath.trim() : '';
    if (!exePath) {
      return { success: false, error: 'Connected MT5 terminal path is required.' };
    }
    const { execFile } = require('node:child_process');
    const pythonExe = process.env.FX_PYTHON_PATH || 'python';
    const scriptPath = resolveUnpackedPath(__dirname, '..', 'mt5-bridge', 'mt5_journal_engine.py');
    const args = ['--action', 'sync', '--path', exePath];
    if (params?.full) {
      args.push('--full');
    } else if (typeof params?.since === 'string' && params.since.trim()) {
      args.push('--since', params.since.trim());
    }
    return withLiveStreamPaused(`sync_journal_history:${Date.now()}`, () => new Promise((resolve) => {
      execFile(pythonExe, args.includes('--path') ? [scriptPath, ...args] : [scriptPath], { maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          resolve({
            success: false,
            error: (stderr && stderr.trim()) || err.message || 'Failed to sync journal trade history from MT5.',
          });
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({ success: false, error: 'Invalid JSON from MT5 journal sync.', raw: stdout });
        }
      });
    }));
  });

  ipcMain.handle('v2:mt5-live-set-subscriptions', async (_event, params) => {
    const symbols = Array.isArray(params?.symbols) ? params.symbols : [];
    const exePath = typeof params?.exePath === 'string' ? params.exePath : null;
    return liveTickStreamManager.setSubscriptions({ symbols, exePath });
  });

  ipcMain.handle('v2:mt5-live-set-chart-stream', async (_event, params) => {
    const symbol = typeof params?.symbol === 'string' ? params.symbol : null;
    const timeframe = typeof params?.timeframe === 'string' ? params.timeframe : null;
    const exePath = typeof params?.exePath === 'string' ? params.exePath : null;
    const forceHead = Boolean(params?.forceHead);
    return liveTickStreamManager.setChartStream({ symbol, timeframe, exePath, forceHead });
  });

  ipcMain.handle('v2:mt5-live-set-chart-streams', async (_event, params) => {
    const streams = Array.isArray(params?.streams) ? params.streams : [];
    const exePath = typeof params?.exePath === 'string' ? params.exePath : null;
    const forceHead = Boolean(params?.forceHead);
    return liveTickStreamManager.setChartStreams({ streams, exePath, forceHead });
  });

  let liveCandleWriteQueue = Promise.resolve();
  ipcMain.handle('v2:mt5-upsert-live-closed-candle', (_event, params) => {
    const task = liveCandleWriteQueue.then(async () => {
      if (activeDestructiveOp) {
        return {
          ok: false,
          success: false,
          error_code: 'DESTRUCTIVE_OP_IN_PROGRESS',
          error_message: `Cannot persist live candle while '${activeDestructiveOp}' is running.`,
        };
      }
      return runDataBridge({
        cmd: 'upsert_live_closed_candle',
        account_id: typeof params?.accountId === 'string' ? params.accountId : undefined,
        symbol: typeof params?.symbol === 'string' ? params.symbol : '',
        timeframe: typeof params?.timeframe === 'string' ? params.timeframe : '',
        candle: params?.candle,
        data_root: typeof params?.dataRoot === 'string' ? params.dataRoot : undefined,
      });
    });
    liveCandleWriteQueue = task.catch(() => {});
    return task;
  });

  ipcMain.handle('v2:mt5-live-stop', async () => {
    return liveTickStreamManager.stop();
  });

  app.on('will-quit', () => {
    void persistentDataBridge.stop();
    terminateAllDataProcesses();
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_CANCEL_TIMEOUT_MS,
  registerMt5DataHandlers,
  withLiveStreamPaused,
  terminateAllDataProcesses,
  persistentDataBridge,
  runDataBridge,
  runImportBridge,
  runRefreshBridge,
  runSwitchTimeframeBridge,
  loadTimeframeDatasetBridge,
  syncSymbolCatalogBridge,
  searchSymbolCatalogBridge,
  restoreActiveChartBridge,
  queryCandleRangeBridge,
  fetchOlderCandlesBridge,
  runGuardedDataMutation,
  cancelImportById,
  cancelRefreshById,
  cancelTimeframeSwitchById,
  cancelAllActiveOperations,
  _activeImports: activeImports,
  _activeImportKeys: activeImportKeys,
};
