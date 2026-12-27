const path = require('path');
let electronModule = null;
try {
  electronModule = require('electron');
} catch (_) {}

const BrowserWindow = electronModule?.BrowserWindow;
const ipcMain = electronModule?.ipcMain;
const app = electronModule?.app;

const { centralLogger } = require('./logger.cjs');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');

/**
 * Application Lifecycle States
 * @readonly
 * @enum {string}
 */
const LifecycleState = {
  STARTING: 'STARTING',
  READY: 'READY',
  SHUTTING_DOWN: 'SHUTTING_DOWN',
  TERMINATED: 'TERMINATED',
};

const INITIAL_SHUTDOWN_STAGES = [
  { id: 'saving_state', label: 'Saving preferences and workspace state', status: 'pending', detail: null },
  { id: 'cancelling_ops', label: 'Cancelling active operations', status: 'pending', detail: null },
  { id: 'terminating_processes', label: 'Shutting down Python processes', status: 'pending', detail: null },
  { id: 'checkpointing_db', label: 'Closing database connections and checkpointing WAL', status: 'pending', detail: null },
];

/**
 * Operations explicitly authorized to execute internally while lifecycle is SHUTTING_DOWN.
 * External user-initiated operations remain strictly blocked.
 * @type {ReadonlySet<string>}
 */
const AUTHORIZED_SHUTDOWN_OPERATIONS = new Set(['checkpoint_wal_databases']);

/**
 * Sanitize error messages so users never see raw Python tracebacks or internal paths.
 * Full diagnostic details are preserved in the central logger.
 * @param {any} err
 * @returns {string}
 */
function sanitizeErrorMessage(err) {
  if (!err) return 'An unexpected error occurred.';
  const msg = typeof err === 'string' ? err : (err?.message || String(err));
  if (msg.includes('Traceback (most recent call last):')) {
    const lines = msg.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const lastLine = lines[lines.length - 1];
    if (lastLine) {
      const parts = lastLine.split(':');
      return (parts.length > 1 ? parts.slice(1).join(':').trim() : lastLine) || 'Internal script error.';
    }
  }
  const firstLine = msg.split('\n')[0].trim();
  return firstLine.length > 130 ? firstLine.slice(0, 127) + '...' : firstLine;
}

class LifecycleManager {
  constructor() {
    /** @type {string} */
    this.state = LifecycleState.STARTING;
    this.startupTime = Date.now();
    this.isShuttingDown = false;
    this.shutdownPromise = null;
    this.dataBridgeRunner = null;
    this.operationCanceller = null;
    this.dataRoot = null;
    this.ipc = ipcMain || null;
    this.shutdownStages = INITIAL_SHUTDOWN_STAGES.map((s) => ({ ...s }));
    this.currentStageId = 'saving_state';
    this.shutdownError = null;
    this.hasShutdownErrors = false;
    this.hasShutdownWarnings = false;
    this.targetWindow = null;
  }

  /**
   * Set IPC bus (for testing or explicit binding).
   * @param {any} ipc
   */
  setIpc(ipc) {
    this.ipc = ipc;
  }

  /**
   * Set the bridge runner function (e.g. from mt5DataHandler) for DB commands.
   * @param {Function} runner
   */
  setDataBridgeRunner(runner) {
    this.dataBridgeRunner = runner;
  }

  /**
   * Set the operation canceller hook (e.g. from mt5DataHandler).
   * @param {Function} canceller
   */
  setOperationCanceller(canceller) {
    this.operationCanceller = canceller;
  }

  /**
   * Set explicit data root directory (e.g. for testing).
   * @param {string|null} dataRoot
   */
  setDataRoot(dataRoot) {
    this.dataRoot = dataRoot;
  }

  /**
   * Resolve authoritative data root directory for internal shutdown commands.
   * @returns {string|undefined}
   */
  resolveDataRoot() {
    if (this.dataRoot && typeof this.dataRoot === 'string' && this.dataRoot.trim()) {
      return path.resolve(this.dataRoot.trim());
    }
    if (typeof process.env.FX_FREEPLAY_DATA_DIR === 'string' && process.env.FX_FREEPLAY_DATA_DIR.trim()) {
      return path.resolve(process.env.FX_FREEPLAY_DATA_DIR.trim());
    }
    if (app && typeof app.getPath === 'function') {
      try {
        return path.join(app.getPath('appData'), 'FX Freeplay', 'Data');
      } catch (_) {}
    }
    return undefined;
  }

  /**
   * Check if a new operation is allowed to start.
   * User-initiated operations are rejected when SHUTTING_DOWN or TERMINATED.
   * Explicitly authorized internal shutdown operations (e.g. checkpoint_wal_databases)
   * are permitted during SHUTTING_DOWN when marked with isInternalShutdown.
   *
   * @param {string} opName
   * @param {{ isInternalShutdown?: boolean, internal?: boolean }} [options]
   * @returns {{ allowed: boolean, error?: { ok: false, success: false, error_code: string, error_message: string, isShutdownGuard?: boolean } }}
   */
  checkOperationAllowed(opName, options = {}) {
    const isInternal = Boolean(options && (options.isInternalShutdown || options.internal));

    if (this.state === LifecycleState.SHUTTING_DOWN) {
      if (isInternal && AUTHORIZED_SHUTDOWN_OPERATIONS.has(opName)) {
        centralLogger.info('Lifecycle', `Permitting authorized internal shutdown operation '${opName}' during ${this.state}`);
        return { allowed: true };
      }

      centralLogger.warn('Lifecycle', `Rejected operation '${opName}': application is ${this.state}`);
      return {
        allowed: false,
        error: {
          ok: false,
          success: false,
          error_code: 'APP_SHUTTING_DOWN',
          error_message: `Operation '${opName}' was rejected because the application is shutting down.`,
          isShutdownGuard: true,
        },
      };
    }

    if (this.state === LifecycleState.TERMINATED) {
      centralLogger.warn('Lifecycle', `Rejected operation '${opName}': application is ${this.state}`);
      return {
        allowed: false,
        error: {
          ok: false,
          success: false,
          error_code: 'APP_TERMINATED',
          error_message: `Operation '${opName}' was rejected because the application is terminated.`,
          isShutdownGuard: true,
        },
      };
    }

    return { allowed: true };
  }

  /**
   * Run startup verification and crash recovery.
   * Reconciles stale unpromoted import operations and purges orphaned staging.
   * @returns {Promise<{ ok: boolean, summary?: any, error?: string }>}
   */
  async runStartupRecovery() {
    centralLogger.info('Lifecycle', 'Running startup database verification & crash recovery...');
    if (!this.dataBridgeRunner) {
      centralLogger.warn('Lifecycle', 'Data bridge runner not yet configured for startup recovery');
      return { ok: true, summary: null };
    }

    try {
      const res = await this.dataBridgeRunner({
        cmd: 'reconcile_startup_recovery',
        data_root: this.resolveDataRoot(),
      }, { timeoutMs: 15000 });

      if (res && res.success) {
        centralLogger.info(
          'Lifecycle',
          `Startup crash recovery complete. Accounts checked: ${res.accounts_count}, Interrupted ops recovered: ${res.total_interrupted_recovered}`
        );
        return { ok: true, summary: res };
      } else {
        centralLogger.warn(
          'Lifecycle',
          `Startup recovery reported non-fatal warning: ${res?.error_message || JSON.stringify(res)}`
        );
        return { ok: true, summary: res };
      }
    } catch (err) {
      centralLogger.error('Lifecycle', `Failed to run startup crash recovery: ${err?.message || err}`);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  /**
   * Transition to READY state once startup checks finish.
   */
  markReady() {
    this.state = LifecycleState.READY;
    centralLogger.info('Lifecycle', 'Application state transitioned to READY');
  }

  /**
   * Broadcast current shutdown progress to renderer window(s).
   * @param {import('electron').BrowserWindow | null} [targetWin]
   */
  broadcastShutdownProgress(targetWin) {
    const payload = {
      active: this.isShuttingDown,
      state: this.state,
      stages: this.shutdownStages,
      currentStageId: this.currentStageId,
      error: this.shutdownError,
      canForceQuit: Boolean(this.shutdownError || this.hasShutdownErrors),
    };

    const win = targetWin || this.targetWindow;
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('v2:shutdown-progress', payload);
      } catch (_) {}
    } else {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) {
          try {
            w.webContents.send('v2:shutdown-progress', payload);
          } catch (_) {}
        }
      }
    }
  }

  /**
   * Update a specific shutdown stage status and broadcast progress.
   * @param {string} stageId
   * @param {'pending'|'running'|'completed'|'warning'|'error'} status
   * @param {string|null} [detail]
   */
  updateStage(stageId, status, detail = null) {
    const stage = this.shutdownStages.find((s) => s.id === stageId);
    if (stage) {
      stage.status = status;
      if (detail != null) {
        stage.detail = detail;
      }
    }
    this.currentStageId = stageId;
    if (status === 'error') {
      this.hasShutdownErrors = true;
      this.shutdownError = detail || `Error in ${stageId}`;
    } else if (status === 'warning') {
      this.hasShutdownWarnings = true;
    }
    this.broadcastShutdownProgress();
  }

  /**
   * Execute controlled shutdown sequence with visible UI progress:
   * 1. Intercept close, keep window alive, show shutdown screen
   * 2. Request renderer state persistence
   * 3. Cancel active streaming/bridge operations
   * 4. Terminate Python subprocesses (bounded 3s grace period + taskkill tree-kill)
   * 5. Close database connections and checkpoint SQLite WAL
   * 6. Once complete, destroy window and exit cleanly
   *
   * Idempotent: repeated calls safely return existing promise.
   * @param {import('electron').BrowserWindow | null} [win]
   * @returns {Promise<void>}
   */
  initiateShutdown(win = null) {
    if (this.shutdownPromise) {
      centralLogger.info('Lifecycle', 'Shutdown already in progress; reusing existing sequence.');
      return this.shutdownPromise;
    }

    if (win && !win.isDestroyed()) {
      this.targetWindow = win;
    } else {
      const wins = BrowserWindow.getAllWindows();
      this.targetWindow = wins.find((w) => !w.isDestroyed()) || null;
    }

    this.isShuttingDown = true;
    this.state = LifecycleState.SHUTTING_DOWN;
    this.shutdownStages = INITIAL_SHUTDOWN_STAGES.map((s) => ({ ...s }));
    centralLogger.info('Lifecycle', 'Initiating controlled application shutdown sequence...');

    this.shutdownPromise = (async () => {
      // Broadcast initial shutdown screen activation
      this.broadcastShutdownProgress();

      try {
        // --- Stage 1: Saving preferences and workspace state ---
        this.updateStage('saving_state', 'running');
        centralLogger.info('Lifecycle', 'Stage 1: Saving preferences and workspace state...');

        const ipc = this.ipc || ipcMain;
        if (this.targetWindow && !this.targetWindow.isDestroyed() && ipc && typeof ipc.on === 'function') {
          try {
            let persistenceHandled = false;
            const persistencePromise = new Promise((resolve) => {
              const onDone = (_event, res) => {
                persistenceHandled = true;
                ipc.removeListener('v2:shutdown-persistence-complete', onDone);
                resolve(res || { ok: true });
              };
              ipc.on('v2:shutdown-persistence-complete', onDone);
            });

            this.targetWindow.webContents.send('v2:shutdown-request-persistence');

            const persistResult = await Promise.race([
              persistencePromise,
              new Promise((r) => setTimeout(() => r({ ok: false, error: 'Persistence timed out after 2000ms' }), 2000)),
            ]);

            if (persistResult && persistResult.ok) {
              this.updateStage('saving_state', 'completed');
            } else {
              const reason = persistResult?.error || 'Failed to verify persistence save.';
              centralLogger.warn('Lifecycle', `State persistence warning: ${reason}`);
              this.updateStage('saving_state', 'warning', sanitizeErrorMessage(reason));
            }
          } catch (persistErr) {
            this.updateStage('saving_state', 'warning', sanitizeErrorMessage(persistErr?.message || String(persistErr)));
          }
        } else {
          // Headless or window already detached or no ipc emitter
          this.updateStage('saving_state', 'completed');
        }

        // --- Stage 2: Cancelling active operations ---
        this.updateStage('cancelling_ops', 'running');
        centralLogger.info('Lifecycle', 'Stage 2: Cancelling active operations...');
        if (this.operationCanceller) {
          try {
            const cancelled = this.operationCanceller();
            centralLogger.info('Lifecycle', `Requested cancellation for ${cancelled?.length || 0} active operations.`);
          } catch (cancelErr) {
            centralLogger.warn('Lifecycle', `Operation cancellation warning: ${cancelErr?.message || cancelErr}`);
          }
        }
        // Yield to allow background bridges to catch cancellation signals
        await new Promise((r) => setTimeout(r, 200));
        this.updateStage('cancelling_ops', 'completed');

        // --- Stage 3: Shutting down Python processes ---
        this.updateStage('terminating_processes', 'running');
        centralLogger.info('Lifecycle', 'Stage 3: Shutting down Python processes...');
        try {
          const activeCount = await pythonProcessSupervisor.terminateAll(3000);
          centralLogger.info('Lifecycle', `Terminated ${activeCount} Python process(es).`);
          this.updateStage('terminating_processes', 'completed');
        } catch (procErr) {
          centralLogger.error('Lifecycle', `Python termination error: ${procErr?.message || procErr}`);
          this.updateStage('terminating_processes', 'error', sanitizeErrorMessage(procErr?.message || 'Process termination timeout'));
        }

        // --- Stage 4: Closing database connections and checkpointing WAL ---
        this.updateStage('checkpointing_db', 'running');
        centralLogger.info('Lifecycle', 'Stage 4: Closing database connections and checkpointing WAL...');
        if (this.dataBridgeRunner) {
          try {
            const resolvedRoot = this.resolveDataRoot();
            const cpRes = await Promise.race([
              this.dataBridgeRunner(
                {
                  cmd: 'checkpoint_wal_databases',
                  data_root: resolvedRoot,
                },
                { timeoutMs: 5000, isInternalShutdown: true }
              ),
              new Promise((_, reject) => setTimeout(() => reject(new Error('WAL checkpoint timed out after 5000ms')), 5000)),
            ]);

            if (cpRes?.isShutdownGuard || cpRes?.error_code === 'APP_SHUTTING_DOWN' || cpRes?.error_code === 'APP_TERMINATED') {
              const guardMsg = cpRes.error_message || 'Database checkpoint rejected by lifecycle shutdown guard';
              centralLogger.error('Lifecycle', `Shutdown guard rejection: ${guardMsg}`);
              this.updateStage('checkpointing_db', 'error', guardMsg);
            } else if (cpRes && cpRes.success) {
              const failedDbs = Array.isArray(cpRes.checkpoints)
                ? cpRes.checkpoints.filter((c) => !c.ok)
                : [];
              if (failedDbs.length > 0) {
                const failDetails = failedDbs
                  .map((d) => `${d.name || path.basename(d.path)}: ${sanitizeErrorMessage(d.error || 'checkpoint failed')}`)
                  .join('; ');
                const failMsg = `Failed to checkpoint ${failedDbs.length} database(s): ${failDetails}`;
                centralLogger.warn('Lifecycle', failMsg);
                this.updateStage('checkpointing_db', 'error', failMsg);
              } else {
                this.updateStage('checkpointing_db', 'completed');
              }
            } else {
              const errDetail = sanitizeErrorMessage(cpRes?.error_message || 'WAL checkpoint returned failure');
              centralLogger.warn('Lifecycle', `Database checkpoint failed: ${cpRes?.error_message || errDetail}`);
              this.updateStage('checkpointing_db', 'error', errDetail);
            }
          } catch (cpErr) {
            centralLogger.error('Lifecycle', `Database checkpoint error: ${cpErr?.message || cpErr}`);
            this.updateStage('checkpointing_db', 'error', sanitizeErrorMessage(cpErr?.message || 'Database checkpoint error'));
          }
        } else {
          this.updateStage('checkpointing_db', 'completed');
        }
      } catch (err) {
        centralLogger.error('Lifecycle', `Unexpected error during shutdown: ${err?.message || err}`);
        this.shutdownError = sanitizeErrorMessage(err?.message || String(err));
      } finally {
        this.currentStageId = 'completed';
        this.broadcastShutdownProgress();

        // If errors occurred, allow a brief pause so user can inspect error status
        const holdDelay = this.hasShutdownErrors ? 1200 : 350;
        await new Promise((r) => setTimeout(r, holdDelay));

        this.state = LifecycleState.TERMINATED;
        centralLogger.info('Lifecycle', 'Controlled shutdown completed; closing window and exiting application.');

        if (this.targetWindow && !this.targetWindow.isDestroyed()) {
          try {
            this.targetWindow.destroy();
          } catch (_) {}
        }

        if (app && typeof app.exit === 'function' && !process.env.FX_TEST_NO_EXIT) {
          app.exit(this.hasShutdownErrors ? 1 : 0);
        } else if (typeof process.exit === 'function' && !process.env.FX_TEST_NO_EXIT) {
          process.exit(this.hasShutdownErrors ? 1 : 0);
        }
      }
    })();

    return this.shutdownPromise;
  }

  /**
   * Backwards-compatible shutdown alias delegating to initiateShutdown.
   * @returns {Promise<void>}
   */
  async shutdown() {
    return this.initiateShutdown();
  }

  /**
   * Register Electron lifecycle and OS signal hooks.
   * @param {import('electron').App} electronApp
   */
  registerHooks(electronApp) {
    if (!electronApp) return;

    // Handle before-quit event
    electronApp.on('before-quit', async (event) => {
      if (this.state === LifecycleState.TERMINATED) {
        return;
      }

      event.preventDefault();
      await this.initiateShutdown();
    });

    // Handle OS signals
    const handleSignal = async (sig) => {
      centralLogger.info('Lifecycle', `Received signal ${sig}`);
      await this.initiateShutdown();
    };

    try {
      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    } catch (_) {}
  }

  /**
   * Register IPC handlers for lifecycle queries.
   */
  registerIpc(ipc = ipcMain) {
    if (ipc) this.ipc = ipc;
    if (!ipc || typeof ipc.handle !== 'function') return;

    ipc.handle('v2:lifecycle-get-state', () => ({
      state: this.state,
      uptimeMs: Date.now() - this.startupTime,
      activeProcesses: pythonProcessSupervisor.getActiveProcesses(),
      shutdownProgress: {
        active: this.isShuttingDown,
        stages: this.shutdownStages,
        currentStageId: this.currentStageId,
        error: this.shutdownError,
        canForceQuit: Boolean(this.shutdownError || this.hasShutdownErrors),
      },
    }));

    ipc.handle('v2:lifecycle-startup-recovery', async () => {
      return this.runStartupRecovery();
    });

    ipc.on('v2:shutdown-force-quit', () => {
      centralLogger.warn('Lifecycle', 'User requested force quit during shutdown.');
      if (this.targetWindow && !this.targetWindow.isDestroyed()) {
        try {
          this.targetWindow.destroy();
        } catch (_) {}
      }
      if (app && typeof app.exit === 'function') {
        app.exit(1);
      } else if (typeof process.exit === 'function') {
        process.exit(1);
      }
    });
  }
}

const lifecycleManager = new LifecycleManager();

module.exports = {
  LifecycleState,
  AUTHORIZED_SHUTDOWN_OPERATIONS,
  LifecycleManager,
  lifecycleManager,
};
