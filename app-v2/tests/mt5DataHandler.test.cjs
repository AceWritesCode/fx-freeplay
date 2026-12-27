const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DEFAULT_TIMEOUT_MS,
  _activeImportKeys,
  _activeImports,
  cancelImportById,
  cancelRefreshById,
  cancelTimeframeSwitchById,
  loadTimeframeDatasetBridge,
  registerMt5DataHandlers,
  restoreActiveChartBridge,
  runDataBridge,
  runGuardedDataMutation,
  runImportBridge,
  runRefreshBridge,
  runSwitchTimeframeBridge,
} = require('../electron/mt5DataHandler.cjs');

class FakeStdin extends EventEmitter {
  constructor() {
    super();
    this.writes = [];
    this.ended = false;
    this.destroyed = false;
    this.writable = true;
  }

  write(data) {
    this.writes.push(String(data));
    return true;
  }

  end() {
    this.ended = true;
  }
}

class FakeChildProcess extends EventEmitter {
  constructor() {
    super();
    this.stdin = new FakeStdin();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.killed = false;
    this.killSignals = [];
  }

  kill(signal) {
    this.killed = true;
    this.killSignals.push(signal || 'SIGTERM');
  }
}

function createFakeSender(id) {
  const sender = new EventEmitter();
  sender.id = id;
  sender.destroyed = false;
  sender.sentMessages = [];
  sender.isDestroyed = () => sender.destroyed;
  sender.send = (channel, payload) => {
    sender.sentMessages.push({ channel, payload });
  };
  return sender;
}

const VALID_PARAMS = {
  exePath: 'C:\\MT5\\terminal64.exe',
  login: 123456,
  server: 'Demo-Server',
  symbol: 'EURUSD.raw',
  timeframe: '1h',
};

test('mt5DataHandler executes initialize_environment, get_environment_summary, check_account_readiness, and resolve_timeframe in temp dir', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fxv2-data-bridge-'));
  const dataRoot = path.join(tmpRoot, 'Data');

  try {
    const initRes = await runDataBridge({
      cmd: 'initialize_environment',
      verify_full: true,
      data_root: dataRoot,
    });
    assert.equal(initRes.success, true);
    assert.equal(initRes.schema_version, 1);
    assert.equal(initRes.integrity_status, 'full_ok');
    assert.equal(fs.existsSync(path.join(dataRoot, 'environment.sqlite')), true);

    const summaryRes = await runDataBridge({
      cmd: 'get_environment_summary',
      data_root: dataRoot,
    });
    assert.equal(summaryRes.success, true);
    assert.equal(summaryRes.summary.layouts.length, 1);
    assert.equal(summaryRes.summary.layouts[0].layout_id, 'layout_default_single');

    const readyRes = await runDataBridge({
      cmd: 'check_account_readiness',
      server: 'Exness-Real',
      login: 12345,
      data_root: dataRoot,
    });
    assert.equal(readyRes.success, true);
    assert.equal(readyRes.readiness.ready, false);
    assert.equal(readyRes.readiness.databases.sources.status, 'missing');

    const tfOk = await runDataBridge({
      cmd: 'resolve_timeframe',
      timeframe: 'M15',
    });
    assert.equal(tfOk.success, true);
    assert.equal(tfOk.resolution.canonical_id, '15m');
    assert.equal(tfOk.resolution.mt5_constant, 'TIMEFRAME_M15');

    const tfBad = await runDataBridge({
      cmd: 'resolve_timeframe',
      timeframe: '1M',
    });
    assert.equal(tfBad.success, false);
    assert.equal(tfBad.resolution.error_code, 'AMBIGUOUS_TIMEFRAME');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('runImportBridge parses partial NDJSON chunks, multi-message chunks, diagnostic noise, and enforces single terminal result', async () => {
  const child = new FakeChildProcess();
  const sender = createFakeSender(101);

  const importPromise = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_chunk_test' },
    {
      sender,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => child,
    }
  );

  // Wait a microtask for spawn & listeners to wire
  await new Promise((r) => setImmediate(r));
  assert.equal(child.stdin.writes.length, 1);
  const sentPayload = JSON.parse(child.stdin.writes[0].trim());
  assert.equal(sentPayload.cmd, 'import_chart_data');
  assert.equal(sentPayload.import_id, 'imp_chunk_test');

  // 1. Partial line split across two stdout chunks + non-JSON diagnostic noise
  child.stdout.emit('data', Buffer.from('DIAGNOSTIC NOISE LINE\n{"type":"progress","import_id":"imp_chunk_test","stage":'));
  child.stdout.emit(
    'data',
    Buffer.from(
      '"checking_account","percentage":15,"message":"Verified"}\n' +
        '{"type":"progress","import_id":"imp_chunk_test","stage":"verifying_data","percentage":100,"message":"Ready"}\n' +
        '{"type":"success","ok":true,"success":true,"cancelled":false,"import_id":"imp_chunk_test","handoff":{"status":"ready","bar_count":2}}\n' +
        '{"type":"error","ok":false,"error_code":"DUPLICATE_IGNORED"}\n'
    )
  );
  child.emit('close', 0);

  const result = await importPromise;
  assert.equal(result.type, 'success');
  assert.equal(result.ok, true);
  assert.equal(result.handoff.bar_count, 2);

  assert.equal(sender.sentMessages.length, 2);
  assert.equal(sender.sentMessages[0].channel, 'v2:mt5-import-progress');
  assert.equal(sender.sentMessages[0].payload.stage, 'checking_account');
  assert.equal(sender.sentMessages[1].payload.percentage, 100);

  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('runImportBridge routes progress strictly to originating renderer and prevents duplicate concurrent imports', async () => {
  const childA = new FakeChildProcess();
  const childB = new FakeChildProcess();
  const senderA = createFakeSender(1);
  const senderB = createFakeSender(2);

  const pA = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_A' },
    {
      sender: senderA,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childA,
    }
  );
  await new Promise((r) => setImmediate(r));

  // Duplicate on same account/symbol/timeframe using alias 'H1' -> immediately rejected without spawning!
  let dupSpawned = false;
  const dupRes = await runImportBridge(
    { ...VALID_PARAMS, timeframe: 'H1', importId: 'imp_A_dup' },
    {
      sender: senderB,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => {
        dupSpawned = true;
        return new FakeChildProcess();
      },
    }
  );
  assert.equal(dupSpawned, false);
  assert.equal(dupRes.type, 'error');
  assert.equal(dupRes.error_code, 'DUPLICATE_IMPORT_IN_PROGRESS');

  // Concurrent import on a different account succeeds concurrently without blocking or leaking progress to senderA
  const pB = runImportBridge(
    { ...VALID_PARAMS, login: 999999, importId: 'imp_B' },
    {
      sender: senderB,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childB,
    }
  );
  await new Promise((r) => setImmediate(r));

  childA.stdout.emit(
    'data',
    Buffer.from('{"type":"progress","import_id":"imp_A","stage":"checking_account","percentage":10,"message":"A1"}\n')
  );
  childB.stdout.emit(
    'data',
    Buffer.from('{"type":"progress","import_id":"imp_B","stage":"saving_data","percentage":90,"message":"B1"}\n')
  );

  assert.equal(senderA.sentMessages.length, 1);
  assert.equal(senderA.sentMessages[0].payload.import_id, 'imp_A');
  assert.equal(senderB.sentMessages.length, 1);
  assert.equal(senderB.sentMessages[0].payload.import_id, 'imp_B');

  childA.stdout.emit('data', Buffer.from('{"type":"success","ok":true,"success":true,"import_id":"imp_A"}\n'));
  childB.stdout.emit('data', Buffer.from('{"type":"success","ok":true,"success":true,"import_id":"imp_B"}\n'));
  childA.emit('close', 0);
  childB.emit('close', 0);

  const [resA, resB] = await Promise.all([pA, pB]);
  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('runImportBridge allows long-running imports beyond old discovery timeout without timing out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const child = new FakeChildProcess();
    const sender = createFakeSender(42);
    const p = runImportBridge(
      { ...VALID_PARAMS, importId: 'imp_long' },
      {
        sender,
        resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
        spawnFn: () => child,
      }
    );
    await new Promise((r) => setImmediate(r));

    // Emit initial progress event so startup guard clears, then advance past DEFAULT_TIMEOUT_MS
    child.stdout.emit(
      'data',
      Buffer.from('{"type":"progress","import_id":"imp_long","stage":"connecting_terminal","percentage":5,"message":"Checking account information...","elapsed_ms":12}\n')
    );
    t.mock.timers.tick(DEFAULT_TIMEOUT_MS + 10000);
    assert.equal(child.killed, false);
    assert.equal(_activeImports.has('imp_long'), true);

    child.stdout.emit(
      'data',
      Buffer.from('{"type":"success","ok":true,"success":true,"import_id":"imp_long","handoff":{"status":"ready","bar_count":10}}\n')
    );
    child.emit('close', 0);

    const res = await p;
    assert.equal(res.type, 'success');
    assert.equal(res.handoff.bar_count, 10);
  } finally {
    t.mock.timers.reset();
  }
});

test('runImportBridge fails with IMPORT_STARTUP_TIMEOUT when Python emits no initial NDJSON events', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const child = new FakeChildProcess();
    const sender = createFakeSender(43);
    const p = runImportBridge(
      { ...VALID_PARAMS, importId: 'imp_stalled_start', startupTimeoutMs: 40 },
      {
        sender,
        resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
        spawnFn: () => child,
      }
    );
    await new Promise((r) => setImmediate(r));

    t.mock.timers.tick(60);
    assert.equal(child.killed, true);
    child.emit('close', null);

    const res = await p;
    assert.equal(res.type, 'error');
    assert.equal(res.error_code, 'IMPORT_STARTUP_TIMEOUT');
    assert.equal(_activeImports.size, 0);
    assert.equal(_activeImportKeys.size, 0);
  } finally {
    t.mock.timers.reset();
  }
});

test('runImportBridge handles invalid JSON, spawn errors, and unexpected process exit cleanly', async () => {
  // 1. Invalid JSON output with no terminal message
  const childInvalid = new FakeChildProcess();
  const pInvalid = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_invalid_json' },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childInvalid,
    }
  );
  await new Promise((r) => setImmediate(r));
  childInvalid.stdout.emit('data', Buffer.from('{bad_json}\n'));
  childInvalid.emit('close', 1);
  const rInvalid = await pInvalid;
  assert.equal(rInvalid.type, 'error');
  assert.equal(rInvalid.error_code, 'INVALID_JSON');

  // 2. Python process startup failure (spawn throws / emits error)
  const pSpawnErr = await runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_spawn_err' },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => {
        throw new Error('ENOENT mock');
      },
    }
  );
  assert.equal(pSpawnErr.type, 'error');
  assert.equal(pSpawnErr.error_code, 'BRIDGE_SPAWN_ERROR');

  // 3. Unexpected subprocess exit missing terminal message
  const childCrash = new FakeChildProcess();
  const pCrash = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_crash' },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childCrash,
    }
  );
  await new Promise((r) => setImmediate(r));
  childCrash.stderr.emit('data', Buffer.from('Segmentation fault'));
  childCrash.emit('close', 139);
  const rCrash = await pCrash;
  assert.equal(rCrash.type, 'error');
  assert.equal(rCrash.error_code, 'MISSING_TERMINAL_RESULT');
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('cancellation works cooperatively first and force-terminates after cancel timeout with idempotency', async () => {
  // 1. Cooperative cancellation succeeds via stdin cancel_import
  const childCoop = new FakeChildProcess();
  const pCoop = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_coop_cancel' },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childCoop,
      cancelTimeoutMs: 500,
    }
  );
  await new Promise((r) => setImmediate(r));

  const c1 = cancelImportById('imp_coop_cancel');
  const c2 = cancelImportById('imp_coop_cancel'); // Repeat cancel is safe & idempotent
  assert.equal(c1.ok, true);
  assert.equal(c1.cancelling, true);
  assert.equal(c2.alreadyCancelling, true);
  assert.equal(
    JSON.parse(childCoop.stdin.writes[1].trim()).cmd,
    'cancel_import'
  );

  childCoop.stdout.emit(
    'data',
    Buffer.from('{"type":"cancelled","ok":false,"success":false,"cancelled":true,"import_id":"imp_coop_cancel","error_code":"IMPORT_CANCELLED"}\n')
  );
  childCoop.emit('close', 0);

  const resCoop = await pCoop;
  assert.equal(resCoop.type, 'cancelled');
  assert.equal(childCoop.killed, false);
  assert.equal(_activeImports.size, 0);

  // 2. Forced termination after short cancelTimeoutMs if process refuses to exit
  const childStuck = new FakeChildProcess();
  const pForced = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_forced_cancel' },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => childStuck,
      cancelTimeoutMs: 40,
    }
  );
  await new Promise((r) => setImmediate(r));
  cancelImportById('imp_forced_cancel');

  const resForced = await pForced;
  assert.equal(resForced.type, 'cancelled');
  assert.equal(resForced.forced, true);
  assert.equal(resForced.error_code, 'IMPORT_CANCELLED_FORCED');
  assert.equal(childStuck.killed, true);
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('preload exposes backward-compatible mt5DataAPI plus validated importChartData, onImportProgress, cancelImport and discovery intact', async () => {
  const exposed = {};
  const handlers = new Map();
  const listeners = new Map();

  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld: (key, api) => {
        exposed[key] = api;
      },
    },
    ipcRenderer: {
      invoke: async (channel, payload) => {
        handlers.set('lastInvoke', { channel, payload });
        return { ok: true, channel, payload };
      },
      send: (channel, payload) => {
        handlers.set('lastSend', { channel, payload });
      },
      on: (channel, fn) => {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel).add(fn);
      },
      removeListener: (channel, fn) => {
        listeners.get(channel)?.delete(fn);
      },
    },
  };

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const preloadPath = require.resolve('../electron/preload.cjs');
    delete require.cache[preloadPath];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
  }

  // Existing discovery API remains intact
  assert.equal(typeof exposed.mt5DiscoveryAPI.discoverEnvironment, 'function');
  assert.equal(typeof exposed.mt5DiscoveryAPI.authenticateAccount, 'function');

  // Existing mt5DataAPI methods remain intact
  const dataApi = exposed.mt5DataAPI;
  assert.equal(typeof dataApi.initializeEnvironment, 'function');
  assert.equal(typeof dataApi.getEnvironmentSummary, 'function');
  assert.equal(typeof dataApi.validateActiveConsistency, 'function');
  assert.equal(typeof dataApi.checkAccountReadiness, 'function');
  assert.equal(typeof dataApi.reconcileAccount, 'function');
  assert.equal(typeof dataApi.resolveTimeframe, 'function');

  // New streaming API methods & validation
  await assert.rejects(() => dataApi.importChartData(null), /TypeError|valid request/);
  await assert.rejects(() => dataApi.importChartData({ symbol: 'EURUSD' }), /TypeError|exePath/);
  const invokedImport = await dataApi.importChartData(VALID_PARAMS);
  assert.equal(invokedImport.channel, 'v2:mt5-import-chart');

  await assert.rejects(() => dataApi.cancelImport(''), /TypeError|non-empty/);
  const invokedCancel = await dataApi.cancelImport('imp_123');
  assert.equal(invokedCancel.channel, 'v2:mt5-cancel-import');
  assert.equal(invokedCancel.payload, 'imp_123');

  assert.throws(() => dataApi.onImportProgress('not-a-fn'), TypeError);
  const received = [];
  const unsub = dataApi.onImportProgress((ev) => received.push(ev));
  for (const fn of listeners.get('v2:mt5-import-progress')) {
    fn({ sender: 'raw-ipc-event' }, { type: 'progress', import_id: 'imp_1', stage: 'checking_account', percentage: 10, message: 'hi' });
  }
  assert.equal(received.length, 1);
  assert.equal(received[0].percentage, 10);
  unsub();
  assert.equal(listeners.get('v2:mt5-import-progress').size, 0);

  // Verify registerMt5DataHandlers wires all expected IPC channels + validation
  const ipcHandlers = new Map();
  const appListeners = [];
  registerMt5DataHandlers(
    { handle: (ch, fn) => ipcHandlers.set(ch, fn) },
    { on: (ev) => appListeners.push(ev), getPath: () => os.tmpdir() }
  );
  assert.equal(ipcHandlers.has('v2:mt5-import-chart'), true);
  assert.equal(ipcHandlers.has('v2:mt5-cancel-import'), true);
  assert.equal(ipcHandlers.has('v2:mt5-refresh-chart'), true);
  assert.equal(ipcHandlers.has('v2:mt5-cancel-refresh'), true);

  await assert.rejects(() => dataApi.refreshChartData(null), TypeError);
  await assert.rejects(() => dataApi.refreshChartData({ accountId: '', symbol: 'EURUSD', timeframe: '5m' }), TypeError);
  await assert.rejects(() => dataApi.cancelRefresh(''), TypeError);
  const invokedRefresh = await dataApi.refreshChartData({ accountId: 'acc_1', symbol: 'EURUSD', timeframe: '5m' });
  assert.equal(invokedRefresh.channel, 'v2:mt5-refresh-chart');
  const invokedCancelRefresh = await dataApi.cancelRefresh('ref_123');
  assert.equal(invokedCancelRefresh.channel, 'v2:mt5-cancel-refresh');
  assert.equal(invokedCancelRefresh.payload, 'ref_123');

  assert.throws(() => dataApi.onRefreshProgress('not-a-fn'), TypeError);
  const refreshEvents = [];
  const unsubRefresh = dataApi.onRefreshProgress((ev) => refreshEvents.push(ev));
  for (const fn of listeners.get('v2:mt5-refresh-progress')) {
    fn({ sender: 'raw-ipc-event' }, { type: 'progress', import_id: 'ref_1', refresh_id: 'ref_1', stage: 'checking_account', percentage: 15, message: 'Checking' });
  }
  assert.equal(refreshEvents.length, 1);
  assert.equal(refreshEvents[0].refresh_id, 'ref_1');
  unsubRefresh();
  assert.equal(listeners.get('v2:mt5-refresh-progress').size, 0);

  assert.equal(ipcHandlers.has('v2:mt5-load-timeframe-dataset'), true);
  assert.equal(ipcHandlers.has('v2:mt5-switch-timeframe-import'), true);
  assert.equal(ipcHandlers.has('v2:mt5-cancel-timeframe-switch'), true);

  await assert.rejects(() => dataApi.loadTimeframeDataset(null), TypeError);
  await assert.rejects(() => dataApi.loadTimeframeDataset({ symbol: '', timeframe: '5m' }), TypeError);
  await assert.rejects(() => dataApi.switchTimeframeImport({ symbol: 'EURUSD', timeframe: '' }), TypeError);
  await assert.rejects(() => dataApi.cancelTimeframeSwitch(''), TypeError);

  const invokedLoadTf = await dataApi.loadTimeframeDataset({ symbol: 'EURUSD', timeframe: '1h' });
  assert.equal(invokedLoadTf.channel, 'v2:mt5-load-timeframe-dataset');
  const invokedSwitchTf = await dataApi.switchTimeframeImport({ symbol: 'EURUSD', timeframe: '1h' });
  assert.equal(invokedSwitchTf.channel, 'v2:mt5-switch-timeframe-import');
  const invokedCancelSwitch = await dataApi.cancelTimeframeSwitch('sw_123');
  assert.equal(invokedCancelSwitch.channel, 'v2:mt5-cancel-timeframe-switch');
  assert.equal(invokedCancelSwitch.payload, 'sw_123');

  assert.throws(() => dataApi.onTimeframeSwitchProgress('not-a-fn'), TypeError);
  const switchEvents = [];
  const unsubSwitch = dataApi.onTimeframeSwitchProgress((ev) => switchEvents.push(ev));
  for (const fn of listeners.get('v2:mt5-timeframe-progress')) {
    fn({ sender: 'raw-ipc-event' }, { type: 'progress', import_id: 'sw_1', switch_id: 'sw_1', stage: 'saving_data', percentage: 85, message: 'Saving' });
  }
  assert.equal(switchEvents.length, 1);
  assert.equal(switchEvents[0].switch_id, 'sw_1');
  unsubSwitch();
  assert.equal(listeners.get('v2:mt5-timeframe-progress').size, 0);
  assert.equal(ipcHandlers.has('v2:db-initialize-environment'), true);
  assert.equal(ipcHandlers.has('v2:db-restore-active-chart'), true);
  assert.equal(ipcHandlers.has('v2:db-inspect-all'), true);
  assert.equal(ipcHandlers.has('v2:db-delete-timeframe'), true);
  assert.equal(ipcHandlers.has('v2:db-delete-symbol'), true);
  assert.equal(ipcHandlers.has('v2:db-delete-account'), true);
  assert.equal(ipcHandlers.has('v2:db-delete-terminal'), true);
  assert.equal(ipcHandlers.has('v2:db-factory-reset'), true);
  assert.equal(ipcHandlers.has('v2:db-open-data-folder'), true);

  // Preload argument validation for Data Management API
  await assert.rejects(() => dataApi.deleteTimeframeDataset('', '5m'), /TypeError|accountId/);
  await assert.rejects(() => dataApi.deleteTimeframeDataset('acct_1', ''), /TypeError|timeframeId/);
  await assert.rejects(() => dataApi.deleteSymbolDataset('acct_1', ''), /TypeError|symbolName/);
  await assert.rejects(() => dataApi.deleteAccount(''), /TypeError|accountId/);
  await assert.rejects(() => dataApi.deleteTerminal(''), /TypeError|terminalId/);
  await assert.rejects(() => dataApi.factoryReset({ confirm: 'WRONG' }), /TypeError|RESET/);

  const invokedReset = await dataApi.factoryReset({ confirm: 'RESET' });
  assert.equal(invokedReset.channel, 'v2:db-factory-reset');

  const invokedRestore = await dataApi.restoreActiveChart({ dataRoot: 'C:\\tmp\\restore_test' });
  assert.equal(invokedRestore.channel, 'v2:db-restore-active-chart');
  assert.equal(invokedRestore.payload.dataRoot, 'C:\\tmp\\restore_test');

  // queryCandleRange API & IPC validation
  assert.equal(typeof dataApi.queryCandleRange, 'function');
  assert.equal(ipcHandlers.has('v2:db-query-candle-range'), true);
  await assert.rejects(() => dataApi.queryCandleRange(null), TypeError);
  await assert.rejects(() => dataApi.queryCandleRange({ symbol: '', timeframe: '1m' }), TypeError);
  await assert.rejects(() => dataApi.queryCandleRange({ symbol: 'EURUSD', timeframe: '' }), TypeError);
  const invokedRange = await dataApi.queryCandleRange({
    symbol: 'EURUSD',
    timeframe: '1m',
    beforeMs: 1700000000000,
    limit: 500,
  });
  assert.equal(invokedRange.channel, 'v2:db-query-candle-range');
  assert.equal(invokedRange.payload.symbol, 'EURUSD');
  assert.equal(invokedRange.payload.timeframe, '1m');
  assert.equal(invokedRange.payload.beforeMs, 1700000000000);
  assert.equal(invokedRange.payload.limit, 500);

  // IPC handler-level guards
  const badTfRes = await ipcHandlers.get('v2:db-delete-timeframe')({}, { accountId: '', timeframeId: '5m' });
  assert.equal(badTfRes.error_code, 'INVALID_ARGUMENT');

  const unconfirmedReset = await ipcHandlers.get('v2:db-factory-reset')({}, { confirm: 'NOPE' });
  assert.equal(unconfirmedReset.error_code, 'CONFIRMATION_REQUIRED');
});

test('runGuardedDataMutation and runImportBridge mutually exclude concurrent imports and destructive operations', async () => {
  // 1. While an import is active, destructive operations must be rejected cleanly
  const importChild = new FakeChildProcess();
  const importPromise = runImportBridge(
    { ...VALID_PARAMS, importId: 'imp_guard_1' },
    {
      resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => importChild,
      startupTimeoutMs: 2000,
      timeoutMs: 5000,
    }
  );
  await new Promise((r) => setImmediate(r));
  const blockedMutation = await runGuardedDataMutation('delete_account', { cmd: 'delete_account', account_id: 'acc_1' });
  assert.equal(blockedMutation.ok, false);
  assert.equal(blockedMutation.error_code, 'ACTIVE_IMPORT_IN_PROGRESS');

  // Complete the active import cleanly
  importChild.stdout.emit(
    'data',
    Buffer.from(JSON.stringify({ type: 'success', ok: true, success: true, import_id: 'imp_guard_1', handoff: {} }) + '\n')
  );
  importChild.emit('close', 0, null);
  const doneImport = await importPromise;
  assert.equal(doneImport.ok, true);

  // 2. While a destructive operation is active, both new imports and second destructive ops are blocked
  const dbChild = new FakeChildProcess();
  const guardedPromise = runGuardedDataMutation(
    'factory_reset',
    { cmd: 'factory_reset', confirm: 'RESET' },
    {
      resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => dbChild,
      timeoutMs: 5000,
    }
  );
  await new Promise((r) => setImmediate(r));

  const blockedImport = await runImportBridge({ ...VALID_PARAMS, importId: 'imp_during_reset' });
  assert.equal(blockedImport.ok, false);
  assert.equal(blockedImport.error_code, 'DESTRUCTIVE_OP_IN_PROGRESS');

  const blockedSecondMutation = await runGuardedDataMutation('delete_timeframe_dataset', {
    cmd: 'delete_timeframe_dataset',
  });
  assert.equal(blockedSecondMutation.ok, false);
  assert.equal(blockedSecondMutation.error_code, 'DESTRUCTIVE_OP_IN_PROGRESS');

  const blockedRestore = await restoreActiveChartBridge();
  assert.equal(blockedRestore.ok, false);
  assert.equal(blockedRestore.status, 'error');
  assert.equal(blockedRestore.error_code, 'DESTRUCTIVE_OP_IN_PROGRESS');

  dbChild.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, success: true, deleted_accounts: 1 }) + '\n'));
  dbChild.emit('close', 0, null);
  const finishedReset = await guardedPromise;
  assert.equal(finishedReset.ok, true);
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('restoreActiveChartBridge restores empty state cleanly from isolated temp dataRoot via real Python bridge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-restore-ipc-'));
  try {
    const res = await restoreActiveChartBridge({ dataRoot: tmpDir });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'empty');
    assert.equal(res.has_active_chart, false);
    assert.equal(res.reason, 'NO_ACTIVE_ACCOUNT');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runRefreshBridge streams NDJSON progress to originating sender and returns single terminal result', async () => {
  const child = new FakeChildProcess();
  let capturedSpawnArgs = null;
  const senderEvents = [];
  const sender = {
    isDestroyed: () => false,
    send: (ch, msg) => senderEvents.push({ ch, msg }),
    once: () => {},
    removeListener: () => {},
  };

  const promise = runRefreshBridge(
    {
      refreshId: 'ref_stream_1',
      accountId: 'acc_1',
      server: 'Broker-Live',
      login: 123456,
      symbol: 'EURUSD',
      timeframe: '5m',
    },
    {
      sender,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: (_cmd, args) => {
        capturedSpawnArgs = args;
        return child;
      },
      startupTimeoutMs: 2000,
      timeoutMs: 5000,
    }
  );

  await new Promise((r) => setImmediate(r));
  assert.ok(capturedSpawnArgs.includes('--stream-refresh'));
  const written = JSON.parse(child.stdin.writes[0].trim());
  assert.equal(written.cmd, 'refresh_chart_data');
  assert.equal(written.refresh_id, 'ref_stream_1');

  child.stdout.emit(
    'data',
    Buffer.from(
      `${JSON.stringify({
        type: 'progress',
        import_id: 'ref_stream_1',
        refresh_id: 'ref_stream_1',
        stage: 'checking_account',
        percentage: 10,
        message: 'Checking MT5 head...',
      })}\n`
    )
  );
  child.stdout.emit(
    'data',
    Buffer.from(
      `${JSON.stringify({
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: 'ref_stream_1',
        refresh_id: 'ref_stream_1',
        result: {
          status: 'up_to_date',
          refresh_id: 'ref_stream_1',
          updated: false,
          account_id: 'acc_1',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 0,
          replaced_bars: 0,
          total_bars: 100,
          range_start_ms: 1000,
          range_end_ms: 2000,
          handoff: null,
          warnings: [],
          decision_reason: 'already_up_to_date',
        },
      })}\n`
    )
  );
  child.emit('close', 0, null);

  const res = await promise;
  assert.equal(res.ok, true);
  assert.equal(res.refresh_id, 'ref_stream_1');
  assert.equal(res.result.status, 'up_to_date');
  assert.equal(senderEvents.length, 1);
  assert.equal(senderEvents[0].ch, 'v2:mt5-refresh-progress');
  assert.equal(senderEvents[0].msg.refresh_id, 'ref_stream_1');
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('runRefreshBridge cancellation and mutual exclusion against duplicate refresh, import, and Data Management ops', async () => {
  const child = new FakeChildProcess();
  const refreshPromise = runRefreshBridge(
    {
      refreshId: 'ref_lock_1',
      accountId: 'acc_1',
      server: 'Broker-Live',
      login: 123456,
      symbol: 'EURUSD',
      timeframe: '5m',
    },
    {
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => child,
      startupTimeoutMs: 2000,
      timeoutMs: 5000,
    }
  );
  await new Promise((r) => setImmediate(r));

  // Concurrent refresh on same account/symbol/tf blocked
  const dupRefresh = await runRefreshBridge({
    refreshId: 'ref_lock_2',
    accountId: 'acc_1',
    server: 'Broker-Live',
    login: 123456,
    symbol: 'EURUSD',
    timeframe: '5m',
  });
  assert.equal(dupRefresh.ok, false);
  assert.equal(dupRefresh.error_code, 'DUPLICATE_REFRESH_IN_PROGRESS');

  // Concurrent import on same account/symbol/tf blocked
  const blockedImport = await runImportBridge({
    ...VALID_PARAMS,
    server: 'Broker-Live',
    login: 123456,
    symbol: 'EURUSD',
    timeframe: '5m',
  });
  assert.equal(blockedImport.ok, false);
  assert.equal(blockedImport.error_code, 'DUPLICATE_IMPORT_IN_PROGRESS');

  // Concurrent Data Management op blocked
  const blockedMutation = await runGuardedDataMutation('delete_account', { cmd: 'delete_account', account_id: 'acc_1' });
  assert.equal(blockedMutation.ok, false);
  assert.equal(blockedMutation.error_code, 'ACTIVE_IMPORT_IN_PROGRESS');

  // Cancel refresh cleanly via stdin control
  const cancelRes = cancelRefreshById('ref_lock_1', { cancelTimeoutMs: 2000 });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.found, true);
  const cancelCmd = JSON.parse(child.stdin.writes[child.stdin.writes.length - 1].trim());
  assert.equal(cancelCmd.cmd, 'cancel_refresh');
  assert.equal(cancelCmd.refresh_id, 'ref_lock_1');

  child.stdout.emit(
    'data',
    Buffer.from(
      `${JSON.stringify({
        type: 'cancelled',
        ok: false,
        success: false,
        cancelled: true,
        import_id: 'ref_lock_1',
        refresh_id: 'ref_lock_1',
        stage: 'fetching_missing_candles',
        error_code: 'REFRESH_CANCELLED',
        error_message: 'Cancelled',
        recoverable: true,
      })}\n`
    )
  );
  child.emit('close', 0, null);
  const terminal = await refreshPromise;
  assert.equal(terminal.cancelled, true);
  assert.equal(terminal.error_code, 'REFRESH_CANCELLED');
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('runSwitchTimeframeBridge streams NDJSON progress, supports cancellation, and blocks during destructive ops', async () => {
  const child = new FakeChildProcess();
  const sender = createFakeSender(88);
  const switchPromise = runSwitchTimeframeBridge(
    {
      switchId: 'sw_stream_1',
      accountId: 'acc_1',
      server: 'Broker-Live',
      login: 123456,
      symbol: 'EURUSD',
      timeframe: '1m',
    },
    {
      sender,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => child,
      startupTimeoutMs: 2000,
      timeoutMs: 5000,
    }
  );
  await new Promise((r) => setImmediate(r));

  const sentReq = JSON.parse(child.stdin.writes[0].trim());
  assert.equal(sentReq.cmd, 'switch_timeframe_import');
  assert.equal(sentReq.switch_id, 'sw_stream_1');

  // Mutual exclusion against duplicate switch or destructive Data Management op
  const dupSwitch = await runSwitchTimeframeBridge({
    switchId: 'sw_stream_2',
    accountId: 'acc_1',
    server: 'Broker-Live',
    login: 123456,
    symbol: 'EURUSD',
    timeframe: '1m',
  });
  assert.equal(dupSwitch.ok, false);
  assert.equal(dupSwitch.error_code, 'DUPLICATE_SWITCH_IN_PROGRESS');

  const blockedReset = await runGuardedDataMutation('factory_reset', { cmd: 'factory_reset', confirm: 'RESET' });
  assert.equal(blockedReset.ok, false);
  assert.equal(blockedReset.error_code, 'ACTIVE_IMPORT_IN_PROGRESS');

  child.stdout.emit(
    'data',
    Buffer.from(`${JSON.stringify({ type: 'progress', switch_id: 'sw_stream_1', stage: 'checking_databases', percentage: 25, message: 'Checking DB' })}\n`)
  );
  assert.equal(sender.sentMessages.length, 1);
  assert.equal(sender.sentMessages[0].channel, 'v2:mt5-timeframe-progress');
  assert.equal(sender.sentMessages[0].payload.switch_id, 'sw_stream_1');

  // Cooperative cancel
  const cancelRes = cancelTimeframeSwitchById('sw_stream_1', { cancelTimeoutMs: 2000 });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.found, true);
  const cancelCmd = JSON.parse(child.stdin.writes[child.stdin.writes.length - 1].trim());
  assert.equal(cancelCmd.cmd, 'cancel_switch');
  assert.equal(cancelCmd.switch_id, 'sw_stream_1');

  child.stdout.emit(
    'data',
    Buffer.from(`${JSON.stringify({ type: 'cancelled', ok: false, success: false, cancelled: true, switch_id: 'sw_stream_1', stage: 'checking_databases', error_code: 'TIMEFRAME_SWITCH_CANCELLED', error_message: 'Cancelled', recoverable: true })}\n`)
  );
  child.emit('close', 0, null);
  const done = await switchPromise;
  assert.equal(done.cancelled, true);
  assert.equal(done.error_code, 'TIMEFRAME_SWITCH_CANCELLED');
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);

  // Also test loadTimeframeDatasetBridge against missing DB in temp dir via real Python bridge
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fxv2-tf-load-'));
  try {
    const loadMissing = await loadTimeframeDatasetBridge({
      symbol: 'EURUSD',
      timeframe: '1h',
      dataRoot: path.join(tmpRoot, 'Data'),
    });
    assert.equal(loadMissing.ok, false);
    assert.equal(loadMissing.error_code, 'MISSING_ENVIRONMENT_DB');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('runSwitchTimeframeBridge handles child.stdin EPIPE error on renderer destroy without crashing', async () => {
  const child = new FakeChildProcess();
  child.stdin.write = (chunk) => {
    child.stdin.writes.push(String(chunk));
    if (String(chunk).includes('cancel_switch')) {
      process.nextTick(() => {
        const err = new Error('write EPIPE');
        err.code = 'EPIPE';
        child.stdin.emit('error', err);
      });
    }
    return true;
  };

  const sender = createFakeSender(99);
  const switchPromise = runSwitchTimeframeBridge(
    { switchId: 'sw_epipe_1', symbol: 'GBPUSD.pc', timeframe: '5m' },
    {
      sender,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => child,
      startupTimeoutMs: 2000,
      inactivityTimeoutMs: 2000,
      cancelTimeoutMs: 50,
    }
  );

  await new Promise((r) => setImmediate(r));
  sender.emit('destroyed');
  const res = await switchPromise;
  assert.equal(res.cancelled, true);
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});

test('runSwitchTimeframeBridge terminates stalled bridge on inactivity timeout and handles unexpected exit', async () => {
  // 1. Stalled bridge after initial progress -> inactivityTimeoutMs fires cleanly
  const stalledChild = new FakeChildProcess();
  const stalledPromise = runSwitchTimeframeBridge(
    { switchId: 'sw_stall_1', symbol: 'GBPUSD.pc', timeframe: '5m' },
    {
      sender: createFakeSender(100),
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => stalledChild,
      startupTimeoutMs: 500,
      inactivityTimeoutMs: 40,
    }
  );
  await new Promise((r) => setImmediate(r));
  stalledChild.stdout.emit(
    'data',
    Buffer.from(`${JSON.stringify({ type: 'progress', switch_id: 'sw_stall_1', stage: 'requesting_history', percentage: 50, message: 'Fetching...' })}\n`)
  );
  const stalledRes = await stalledPromise;
  assert.equal(stalledRes.ok, false);
  assert.equal(stalledRes.error_code, 'TIMEFRAME_SWITCH_TIMEOUT');
  assert.equal(stalledRes.recoverable, true);
  assert.equal(stalledChild.killed, true);

  // 2. Unexpected process exit mid-import -> MISSING_TERMINAL_RESULT
  const crashedChild = new FakeChildProcess();
  const crashedPromise = runSwitchTimeframeBridge(
    { switchId: 'sw_crash_1', symbol: 'GBPUSD.pc', timeframe: '5m' },
    {
      sender: createFakeSender(101),
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => crashedChild,
      startupTimeoutMs: 500,
      inactivityTimeoutMs: 500,
    }
  );
  await new Promise((r) => setImmediate(r));
  crashedChild.stderr.emit('data', Buffer.from('MT5 worker terminated'));
  crashedChild.emit('close', 1, null);
  const crashedRes = await crashedPromise;
  assert.equal(crashedRes.ok, false);
  assert.equal(crashedRes.error_code, 'MISSING_TERMINAL_RESULT');
  assert.equal(crashedRes.recoverable, true);
  assert.equal(_activeImports.size, 0);
});

test('runDataBridge respects lifecycle shutdown guard: blocks external calls, allows internal checkpoint_wal_databases', async () => {
  const { lifecycleManager, LifecycleState } = require('../electron/lifecycleManager.cjs');
  const prevLifecycleState = lifecycleManager.state;

  try {
    lifecycleManager.state = LifecycleState.SHUTTING_DOWN;

    // 1. External operation during shutdown is blocked
    const blockedRes = await runDataBridge({ cmd: 'query_candle_range' });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.error_code, 'APP_SHUTTING_DOWN');

    // 2. checkpoint_wal_databases without isInternalShutdown is blocked
    const blockedCp = await runDataBridge({ cmd: 'checkpoint_wal_databases' });
    assert.equal(blockedCp.ok, false);
    assert.equal(blockedCp.error_code, 'APP_SHUTTING_DOWN');

    // 3. checkpoint_wal_databases WITH isInternalShutdown passes lifecycle guard
    // (We supply a mock bridgeScript that exits immediately with JSON to test through to spawn)
    const fakeChild = new FakeChildProcess();
    const allowedPromise = runDataBridge(
      { cmd: 'checkpoint_wal_databases' },
      {
        isInternalShutdown: true,
        bridgeScript: __filename, // exists
        resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
        spawnFn: () => fakeChild,
      }
    );
    await new Promise((r) => setImmediate(r));
    fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, success: true, checkpoints: [] })));
    fakeChild.emit('close', 0, null);

    const allowedRes = await allowedPromise;
    assert.equal(allowedRes.ok, true);
    assert.equal(allowedRes.success, true);
  } finally {
    lifecycleManager.state = prevLifecycleState;
  }
});

test('runRefreshBridge blocks concurrent refresh even when one caller passes server+login and another passes accountId only', async () => {
  const child = new FakeChildProcess();
  const firstRefresh = runRefreshBridge(
    {
      refreshId: 'ref_tf_1',
      accountId: 'acc_shared_1',
      server: 'Broker-Live',
      login: 987654,
      symbol: 'EURUSD.pc',
      timeframe: '1m',
    },
    {
      dataBridgeScript: __filename,
      resolvePythonFn: async () => ({ cmd: 'python', prefixArgs: [] }),
      spawnFn: () => child,
      startupTimeoutMs: 2000,
      timeoutMs: 5000,
    }
  );

  await new Promise((r) => setImmediate(r));

  const secondRefresh = await runRefreshBridge({
    refreshId: 'ref_u_2',
    accountId: 'acc_shared_1',
    symbol: 'EURUSD.pc',
    timeframe: '1m',
  });

  assert.equal(secondRefresh.ok, false);
  assert.equal(secondRefresh.error_code, 'DUPLICATE_REFRESH_IN_PROGRESS');

  child.stdout.emit(
    'data',
    Buffer.from(
      `${JSON.stringify({
        type: 'success',
        ok: true,
        success: true,
        refresh_id: 'ref_tf_1',
        result: { status: 'up_to_date', updated: false },
      })}\n`
    )
  );
  child.emit('close', 0, null);
  const done = await firstRefresh;
  assert.equal(done.ok, true);
  assert.equal(_activeImports.size, 0);
  assert.equal(_activeImportKeys.size, 0);
});
