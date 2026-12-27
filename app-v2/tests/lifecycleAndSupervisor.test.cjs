const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');

process.env.FX_TEST_NO_EXIT = '1';

class FakeIpc extends EventEmitter {
  constructor() {
    super();
    this.handlers = new Map();
  }
  handle(channel, fn) {
    this.handlers.set(channel, fn);
  }
}

const { PythonProcessSupervisor } = require('../electron/pythonProcessSupervisor.cjs');
const { LifecycleManager, LifecycleState } = require('../electron/lifecycleManager.cjs');

class FakeStream extends EventEmitter {
  constructor() {
    super();
    this.writes = [];
    this.destroyed = false;
    this.writable = true;
  }
  write(chunk) {
    this.writes.push(String(chunk));
    return true;
  }
  end() {
    this.writable = false;
  }
}

class FakeProcess extends EventEmitter {
  constructor(pid = 12345) {
    super();
    this.pid = pid;
    this.killed = false;
    this.exitCode = null;
    this.signalCode = null;
    this.stdin = new FakeStream();
    this.stdout = new FakeStream();
    this.stderr = new FakeStream();
  }
  kill(signal) {
    this.killed = true;
    this.signalCode = signal || 'SIGTERM';
    this.exitCode = 0;
    this.emit('exit', 0, this.signalCode);
  }
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  send(channel, ...args) {
    this.sent.push({ channel, args });
    this.emit(channel, ...args);
  }
}

class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.webContents = new FakeWebContents();
    this.destroyed = false;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}

test('PythonProcessSupervisor tracks process registration, status, and exit', () => {
  const supervisor = new PythonProcessSupervisor();
  const fakeProc = new FakeProcess(101);

  const fakeSpawn = () => fakeProc;

  const rec = supervisor.spawnProcess({
    cmd: 'python',
    args: ['test.py'],
    opId: 'op_test_1',
    purpose: 'testing',
    spawnFn: fakeSpawn,
  });

  assert.equal(rec.opId, 'op_test_1');
  assert.equal(rec.purpose, 'testing');
  assert.equal(rec.status, 'running');
  assert.equal(supervisor.getActiveProcesses().length, 1);
  assert.equal(supervisor.getActiveProcesses()[0].pid, 101);

  // Trigger child exit
  fakeProc.emit('exit', 0, null);

  assert.equal(rec.status, 'exited');
  assert.equal(supervisor.getActiveProcesses().length, 0);
});

test('PythonProcessSupervisor cancels process via stdin protocol and tree-kills on timeout', async () => {
  const supervisor = new PythonProcessSupervisor();
  const fakeProc = new FakeProcess(202);

  const fakeSpawn = () => fakeProc;

  const rec = supervisor.spawnProcess({
    cmd: 'python',
    args: ['test.py'],
    opId: 'op_cancel_1',
    purpose: 'testing_cancel',
    spawnFn: fakeSpawn,
  });

  // Call cancel with short 50ms timeout
  const cancelPromise = supervisor.cancelProcess(rec.processId, 50);

  // Verify stdin received cancel message
  assert.equal(fakeProc.stdin.writes.length, 1);
  const sent = JSON.parse(fakeProc.stdin.writes[0]);
  assert.equal(sent.type, 'cancel');
  assert.equal(rec.status, 'cancelling');

  // Let timeout fire so force tree-kill triggers
  await cancelPromise;

  assert.ok(rec.status === 'killed' || rec.status === 'exited');
  assert.equal(supervisor.getActiveProcesses().length, 0);
});

test('PythonProcessSupervisor terminateAll drains all running processes', async () => {
  const supervisor = new PythonProcessSupervisor();
  const proc1 = new FakeProcess(301);
  const proc2 = new FakeProcess(302);

  supervisor.spawnProcess({ cmd: 'python', args: [], opId: 'p1', spawnFn: () => proc1 });
  supervisor.spawnProcess({ cmd: 'python', args: [], opId: 'p2', spawnFn: () => proc2 });

  assert.equal(supervisor.getActiveProcesses().length, 2);

  // When cancel is called, simulate normal exit on proc1 immediately
  proc1.stdin.on('data', () => {});
  setTimeout(() => proc1.emit('exit', 0, null), 10);
  // proc2 will be timed out and force-killed
  const count = await supervisor.terminateAll(60);

  assert.equal(count, 2);
  assert.equal(supervisor.getActiveProcesses().length, 0);
});

test('LifecycleManager normal shutdown updates all stages and destroys window at completion', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  lifecycle.markReady();
  assert.equal(lifecycle.state, LifecycleState.READY);

  let walCheckpointCalled = false;
  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      walCheckpointCalled = true;
      return { success: true, checkpoints: [{ path: 'test.sqlite', ok: true }] };
    }
    return { success: true };
  });

  // Track progress broadcasts received by window and auto-respond to persistence request
  const broadcastedPayloads = [];
  fakeWin.webContents.on('v2:shutdown-progress', (payload) => {
    broadcastedPayloads.push(JSON.parse(JSON.stringify(payload)));
  });
  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });

  // Start shutdown
  const shutdownPromise = lifecycle.initiateShutdown(fakeWin);

  assert.equal(lifecycle.state, LifecycleState.SHUTTING_DOWN);
  assert.equal(fakeWin.isDestroyed(), false);

  // Verify new operations are rejected during shutdown
  const check = lifecycle.checkOperationAllowed('test_op');
  assert.equal(check.allowed, false);
  assert.equal(check.error.error_code, 'APP_SHUTTING_DOWN');

  await shutdownPromise;

  assert.equal(lifecycle.state, LifecycleState.TERMINATED);
  assert.equal(walCheckpointCalled, true);
  assert.equal(fakeWin.isDestroyed(), true);

  // Verify all 4 required stages reached completed
  const finalStages = lifecycle.shutdownStages;
  assert.equal(finalStages.length, 4);
  assert.equal(finalStages[0].id, 'saving_state');
  assert.equal(finalStages[0].status, 'completed');
  assert.equal(finalStages[1].id, 'cancelling_ops');
  assert.equal(finalStages[1].status, 'completed');
  assert.equal(finalStages[2].id, 'terminating_processes');
  assert.equal(finalStages[2].status, 'completed');
  assert.equal(finalStages[3].id, 'checkpointing_db');
  assert.equal(finalStages[3].status, 'completed');

  // Verify progress was broadcast to window
  assert.ok(broadcastedPayloads.length >= 4);
});

test('LifecycleManager handles repeated close-button clicks without duplicate execution', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  let checkpointCallCount = 0;
  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      checkpointCallCount++;
      await new Promise((r) => setTimeout(r, 20));
      return { success: true, checkpoints: [] };
    }
    return { success: true };
  });

  // Simulate user clicking close 4 times rapidly
  const p1 = lifecycle.initiateShutdown(fakeWin);
  const p2 = lifecycle.initiateShutdown(fakeWin);
  const p3 = lifecycle.initiateShutdown(fakeWin);
  const p4 = lifecycle.initiateShutdown(fakeWin);

  // All promises must be identical reference
  assert.strictEqual(p1, p2);
  assert.strictEqual(p2, p3);
  assert.strictEqual(p3, p4);

  await p1;

  assert.equal(checkpointCallCount, 1);
  assert.equal(lifecycle.state, LifecycleState.TERMINATED);
  assert.equal(fakeWin.isDestroyed(), true);
});

test('LifecycleManager shutdown during active Python processes terminates them with no orphans', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  // Create simulated running child processes via supervisor
  const p1 = new FakeProcess(501);
  const p2 = new FakeProcess(502);

  // Directly track with supervisor
  const { pythonProcessSupervisor } = require('../electron/pythonProcessSupervisor.cjs');
  pythonProcessSupervisor.spawnProcess({ cmd: 'python', args: [], opId: 'imp_active', spawnFn: () => p1 });
  pythonProcessSupervisor.spawnProcess({ cmd: 'python', args: [], opId: 'ref_active', spawnFn: () => p2 });

  assert.ok(pythonProcessSupervisor.getActiveProcesses().length >= 2);

  lifecycle.setDataBridgeRunner(async () => ({ success: true, checkpoints: [] }));

  // Simulate child processes exiting on cancel request
  p1.stdin.on('data', () => {
    setTimeout(() => p1.emit('exit', 0, null), 10);
  });
  p2.stdin.on('data', () => {
    setTimeout(() => p2.emit('exit', 0, null), 10);
  });

  await lifecycle.initiateShutdown(fakeWin);

  // Confirm zero orphan processes remain
  assert.equal(pythonProcessSupervisor.getActiveProcesses().length, 0);
  assert.equal(lifecycle.state, LifecycleState.TERMINATED);
});

test('LifecycleManager reports database checkpoint errors clearly without claiming false success', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      return {
        success: false,
        error_code: 'DATABASE_LOCKED',
        error_message: 'Cannot checkpoint: database file is locked by external process.',
        checkpoints: [{ path: 'sources.sqlite', ok: false, error: 'Database locked' }],
      };
    }
    return { success: true };
  });

  await lifecycle.initiateShutdown(fakeWin);

  const checkpointStage = lifecycle.shutdownStages.find((s) => s.id === 'checkpointing_db');
  assert.equal(checkpointStage.status, 'error');
  assert.ok(checkpointStage.detail.includes('locked') || checkpointStage.detail.includes('Failed'));
  assert.equal(lifecycle.hasShutdownErrors, true);
  assert.ok(lifecycle.shutdownError != null);

  // Window is still cleanly closed after safe error reporting
  assert.equal(fakeWin.isDestroyed(), true);
  assert.equal(lifecycle.state, LifecycleState.TERMINATED);
});

test('checkOperationAllowed enforces guard rules: blocks external during SHUTTING_DOWN, permits authorized internal, blocks all on TERMINATED', () => {
  const lifecycle = new LifecycleManager();

  // State: STARTING / READY -> normal operations permitted
  lifecycle.state = LifecycleState.READY;
  assert.equal(lifecycle.checkOperationAllowed('any_user_op').allowed, true);
  assert.equal(lifecycle.checkOperationAllowed('checkpoint_wal_databases').allowed, true);

  // Transition to SHUTTING_DOWN
  lifecycle.state = LifecycleState.SHUTTING_DOWN;

  // 1. External user operations must be rejected
  const extOp = lifecycle.checkOperationAllowed('import_candles');
  assert.equal(extOp.allowed, false);
  assert.equal(extOp.error.error_code, 'APP_SHUTTING_DOWN');
  assert.equal(extOp.error.isShutdownGuard, true);

  // 2. External (or non-internal) checkpoint_wal_databases must be rejected
  const extCp = lifecycle.checkOperationAllowed('checkpoint_wal_databases');
  assert.equal(extCp.allowed, false);
  assert.equal(extCp.error.error_code, 'APP_SHUTTING_DOWN');

  // 3. Internal unauthorized operation must be rejected
  const unauthInternal = lifecycle.checkOperationAllowed('unauthorized_db_cmd', { isInternalShutdown: true });
  assert.equal(unauthInternal.allowed, false);
  assert.equal(unauthInternal.error.error_code, 'APP_SHUTTING_DOWN');

  // 4. Authorized internal checkpoint_wal_databases MUST be permitted
  const authInternal = lifecycle.checkOperationAllowed('checkpoint_wal_databases', { isInternalShutdown: true });
  assert.equal(authInternal.allowed, true);

  // Transition to TERMINATED
  lifecycle.state = LifecycleState.TERMINATED;

  // All operations must be rejected once TERMINATED
  const termExt = lifecycle.checkOperationAllowed('import_candles');
  assert.equal(termExt.allowed, false);
  assert.equal(termExt.error.error_code, 'APP_TERMINATED');

  const termInternal = lifecycle.checkOperationAllowed('checkpoint_wal_databases', { isInternalShutdown: true });
  assert.equal(termInternal.allowed, false);
  assert.equal(termInternal.error.error_code, 'APP_TERMINATED');
});

test('Shutdown sequence with lifecycle-gated dataBridgeRunner permits authorized checkpoint and completes cleanly', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  let checkpointExecuted = false;
  let blockedOpCount = 0;

  // Simulate production runner that calls lifecycle.checkOperationAllowed
  lifecycle.setDataBridgeRunner(async (payload, opts) => {
    const isInternal = Boolean(opts?.isInternalShutdown || opts?.internal);
    const gate = lifecycle.checkOperationAllowed(payload?.cmd || 'data_bridge', {
      isInternalShutdown: isInternal,
    });
    if (!gate.allowed) {
      blockedOpCount++;
      return gate.error;
    }
    if (payload.cmd === 'checkpoint_wal_databases') {
      checkpointExecuted = true;
      return {
        ok: true,
        success: true,
        checkpoints: [
          { path: 'environment.sqlite', ok: true },
          { path: 'sources.sqlite', ok: true },
        ],
      };
    }
    return { ok: true, success: true };
  });

  // Start shutdown
  const shutdownPromise = lifecycle.initiateShutdown(fakeWin);

  // Concurrently attempt an external user operation while shutting down
  const userOp = await lifecycle.dataBridgeRunner({ cmd: 'query_candle_range' });
  assert.equal(userOp.success, false);
  assert.equal(userOp.error_code, 'APP_SHUTTING_DOWN');
  assert.equal(blockedOpCount, 1);

  await shutdownPromise;

  // Verify checkpoint ran and succeeded without guard rejection
  assert.equal(checkpointExecuted, true);
  assert.equal(lifecycle.hasShutdownErrors, false);
  assert.equal(lifecycle.shutdownError, null);

  const checkpointStage = lifecycle.shutdownStages.find((s) => s.id === 'checkpointing_db');
  assert.equal(checkpointStage.status, 'completed');
  assert.equal(fakeWin.isDestroyed(), true);
  assert.equal(lifecycle.state, LifecycleState.TERMINATED);
});

test('Shutdown sequence distinguishes shutdown guard rejection from genuine DB failure in Stage 4', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  // Case: DB returns genuine partial failure in checkpoints array
  lifecycle.setDataBridgeRunner(async (payload, opts) => {
    const isInternal = Boolean(opts?.isInternalShutdown || opts?.internal);
    const gate = lifecycle.checkOperationAllowed(payload?.cmd || 'data_bridge', {
      isInternalShutdown: isInternal,
    });
    if (!gate.allowed) return gate.error;

    if (payload.cmd === 'checkpoint_wal_databases') {
      return {
        ok: true,
        success: true,
        checkpoints: [
          { path: 'environment.sqlite', ok: true },
          { path: 'corrupted.sqlite', ok: false, error: 'disk I/O error' },
        ],
      };
    }
    return { ok: true, success: true };
  });

  await lifecycle.initiateShutdown(fakeWin);

  const checkpointStage = lifecycle.shutdownStages.find((s) => s.id === 'checkpointing_db');
  assert.equal(checkpointStage.status, 'error');
  // Must distinguish genuine failure detail from APP_SHUTTING_DOWN rejection
  assert.ok(checkpointStage.detail.includes('Failed to checkpoint 1 database(s)'));
  assert.ok(checkpointStage.detail.includes('corrupted.sqlite'));
  assert.ok(!checkpointStage.detail.includes('APP_SHUTTING_DOWN'));
  assert.equal(lifecycle.hasShutdownErrors, true);
});

test('Shutdown Stage 2 invokes registered operationCanceller to abort in-flight work', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  let cancellerCalled = false;
  lifecycle.setOperationCanceller(() => {
    cancellerCalled = true;
    return ['op_stream_1', 'op_stream_2'];
  });

  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      return { ok: true, success: true, checkpoints: [] };
    }
    return { ok: true, success: true };
  });

  await lifecycle.initiateShutdown(fakeWin);

  assert.equal(cancellerCalled, true);
  const cancelStage = lifecycle.shutdownStages.find((s) => s.id === 'cancelling_ops');
  assert.equal(cancelStage.status, 'completed');
});

test('Shutdown Stage 1 marks warning instead of crashing on persistence timeout', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  // Persistence listener never completes or replies with failure
  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: false, error: 'IndexedDB blocked by browser lock' });
  });
  lifecycle.markReady();

  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      return { ok: true, success: true, checkpoints: [] };
    }
    return { ok: true, success: true };
  });

  await lifecycle.initiateShutdown(fakeWin);

  const persistStage = lifecycle.shutdownStages.find((s) => s.id === 'saving_state');
  assert.equal(persistStage.status, 'warning');
  assert.ok(persistStage.detail.includes('IndexedDB blocked'));
  assert.equal(lifecycle.hasShutdownWarnings, true);
});

test('Shutdown Stage 4 sanitizes Python tracebacks to prevent raw traceback leakage to UI', async () => {
  const lifecycle = new LifecycleManager();
  const fakeWin = new FakeWindow();
  const fakeIpc = new FakeIpc();
  lifecycle.setIpc(fakeIpc);

  fakeWin.webContents.on('v2:shutdown-request-persistence', () => {
    fakeIpc.emit('v2:shutdown-persistence-complete', {}, { ok: true });
  });
  lifecycle.markReady();

  const rawTraceback = `Traceback (most recent call last):
  File "mt5_data_bridge.py", line 915, in _dispatch
    if os.path.isdir(data_root):
TypeError: _path_isdir: path should be string, bytes, os.PathLike or integer, not NoneType`;

  lifecycle.setDataBridgeRunner(async (payload) => {
    if (payload.cmd === 'checkpoint_wal_databases') {
      return {
        ok: false,
        success: false,
        error_code: 'PYTHON_EXCEPTION',
        error_message: rawTraceback,
      };
    }
    return { ok: true, success: true };
  });

  await lifecycle.initiateShutdown(fakeWin);

  const cpStage = lifecycle.shutdownStages.find((s) => s.id === 'checkpointing_db');
  assert.equal(cpStage.status, 'error');
  // Must NOT include raw Traceback text in UI detail
  assert.ok(!cpStage.detail.includes('Traceback'));
  assert.ok(cpStage.detail.includes('_path_isdir') || cpStage.detail.includes('TypeError'));
  assert.equal(lifecycle.hasShutdownErrors, true);
});

test('LifecycleManager resolves dataRoot from explicit setter, env var, or fallback', () => {
  const lifecycle = new LifecycleManager();
  assert.equal(lifecycle.resolveDataRoot(), undefined);

  // 1. Explicit setter
  lifecycle.setDataRoot('C:\\Explicit\\DataRoot');
  assert.ok(lifecycle.resolveDataRoot().includes('Explicit'));

  // 2. Clear explicit, test env override
  lifecycle.setDataRoot(null);
  const prevEnv = process.env.FX_FREEPLAY_DATA_DIR;
  try {
    process.env.FX_FREEPLAY_DATA_DIR = 'C:\\Env\\DataRoot';
    assert.ok(lifecycle.resolveDataRoot().includes('Env'));
  } finally {
    process.env.FX_FREEPLAY_DATA_DIR = prevEnv;
  }
});
