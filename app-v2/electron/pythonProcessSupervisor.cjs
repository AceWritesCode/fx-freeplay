const { spawn, execFile } = require('child_process');
const { centralLogger } = require('./logger.cjs');

/**
 * Supervised Python Process Registry & Lifecycle Supervisor
 *
 * Enforces per-operation process tracking, graceful stdin cancellation,
 * Windows process-tree termination (taskkill /pid <pid> /T /F), and
 * broken pipe (EPIPE) suppression.
 */
class PythonProcessSupervisor {
  constructor() {
    /** @type {Map<string, SupervisedProcessRecord>} */
    this.processes = new Map();
    this.processCounter = 0;
  }

  /**
   * Safely write text to a child's stdin without throwing EPIPE or crashing.
   * @param {import('child_process').ChildProcess} child
   * @param {string} text
   * @returns {boolean}
   */
  safeWriteStdin(child, text) {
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

  /**
   * Terminate a process tree completely. On Windows uses `taskkill /pid <pid> /T /F`.
   * On Unix/POSIX, kills the process or process group.
   * @param {number} pid
   * @returns {Promise<void>}
   */
  async killProcessTree(pid) {
    if (!pid || typeof pid !== 'number' || pid <= 0) return;

    if (process.platform === 'win32') {
      return new Promise((resolve) => {
        execFile(
          'taskkill',
          ['/pid', String(pid), '/T', '/F'],
          { windowsHide: true },
          (err) => {
            if (err) {
              centralLogger.debug('Supervisor', `taskkill /pid ${pid} returned: ${err.message}`);
            }
            resolve();
          }
        );
      });
    }

    // POSIX fallback
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (_) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (_) {}
    }
  }

  /**
   * Spawn a supervised Python subprocess.
   * @param {Object} options
   * @param {string} options.cmd
   * @param {string[]} options.args
   * @param {string} [options.opId]
   * @param {string} [options.purpose]
   * @param {Object} [options.spawnOptions]
   * @param {Function} [options.spawnFn]
   * @returns {SupervisedProcessRecord}
   */
  spawnProcess(options) {
    const {
      cmd,
      args,
      opId = `op_${Date.now()}_${++this.processCounter}`,
      purpose = 'general',
      spawnOptions = {},
      spawnFn = spawn,
    } = options;

    const processId = `py_${Date.now()}_${++this.processCounter}`;

    const child = spawnFn(cmd, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...spawnOptions,
    });

    // Suppress EPIPE on stdio streams so broken pipes never crash Electron
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      if (stream && typeof stream.on === 'function') {
        stream.on('error', (err) => {
          if (err && (err.code === 'EPIPE' || err.code === 'EOF')) return;
          centralLogger.warn('Supervisor', `Child stream error (${processId}): ${err?.message || err}`);
        });
      }
    }

    /** @type {SupervisedProcessRecord} */
    const record = {
      processId,
      opId,
      purpose,
      pid: child.pid,
      child,
      startTime: Date.now(),
      status: 'running',
      cancelTimer: null,
      exitCode: null,
      signalCode: null,
    };

    this.processes.set(processId, record);
    centralLogger.debug(
      'Supervisor',
      `Registered supervised Python process ${processId} (PID: ${child.pid}, Op: ${opId}, Purpose: ${purpose})`
    );

    const cleanup = (code, signal) => {
      if (record.cancelTimer) {
        clearTimeout(record.cancelTimer);
        record.cancelTimer = null;
      }
      record.status = 'exited';
      record.exitCode = code;
      record.signalCode = signal;
      this.processes.delete(processId);
      centralLogger.debug(
        'Supervisor',
        `Supervised process ${processId} exited (code: ${code}, signal: ${signal})`
      );
    };

    child.once('exit', cleanup);
    child.once('error', (err) => {
      centralLogger.warn('Supervisor', `Supervised process ${processId} error: ${err?.message || err}`);
      cleanup(-1, null);
    });

    return record;
  }

  /**
   * Request graceful cancellation of a supervised process via stdin protocol.
   * If the process does not terminate within `timeoutMs`, forcefully kills the process tree.
   * @param {string} processId
   * @param {number} [timeoutMs=3000]
   * @returns {Promise<boolean>}
   */
  async cancelProcess(processId, timeoutMs = 3000) {
    const record = this.processes.get(processId);
    if (!record || record.status === 'exited' || record.status === 'killed') {
      return false;
    }

    record.status = 'cancelling';
    centralLogger.info(
      'Supervisor',
      `Requesting cancellation for process ${processId} (PID: ${record.pid}, Op: ${record.opId})`
    );

    // Send stdin cancel message
    const wrote = this.safeWriteStdin(record.child, JSON.stringify({ type: 'cancel' }) + '\n');
    if (!wrote) {
      // If stdin could not be written, close it to signal EOF
      try {
        record.child.stdin?.end();
      } catch (_) {}
    }

    return new Promise((resolve) => {
      const onExit = () => {
        if (record.cancelTimer) {
          clearTimeout(record.cancelTimer);
          record.cancelTimer = null;
        }
        resolve(true);
      };

      record.child.once('exit', onExit);

      record.cancelTimer = setTimeout(async () => {
        if (this.processes.has(processId) && record.status === 'cancelling') {
          centralLogger.warn(
            'Supervisor',
            `Process ${processId} (PID: ${record.pid}) did not exit within ${timeoutMs}ms; executing tree-kill.`
          );
          record.status = 'killed';
          await this.killProcessTree(record.pid);
          try {
            record.child.kill('SIGKILL');
          } catch (_) {}
          this.processes.delete(processId);
          resolve(true);
        }
      }, timeoutMs);
    });
  }

  /**
   * Terminate all active supervised processes during application shutdown.
   * First requests graceful cancellation with a bounded grace period (default 3s),
   * then force-terminates any remaining process trees via taskkill.
   * @param {number} [graceMs=3000]
   * @returns {Promise<number>} Number of terminated processes
   */
  async terminateAll(graceMs = 3000) {
    const active = Array.from(this.processes.values()).filter(
      (p) => p.status === 'running' || p.status === 'cancelling'
    );
    if (active.length === 0) {
      return 0;
    }

    centralLogger.info(
      'Supervisor',
      `Terminating ${active.length} active Python processes (grace period: ${graceMs}ms)...`
    );

    // 1. Send stdin cancellation to all active processes concurrently
    const cancelPromises = active.map((proc) => this.cancelProcess(proc.processId, graceMs));
    await Promise.allSettled(cancelPromises);

    // 2. Force-kill any lingering processes that didn't clean up
    for (const proc of this.processes.values()) {
      if (proc.status !== 'exited') {
        centralLogger.warn('Supervisor', `Force-killing lingering process PID ${proc.pid}`);
        await this.killProcessTree(proc.pid);
        try {
          proc.child.kill('SIGKILL');
        } catch (_) {}
      }
    }

    const count = active.length;
    this.processes.clear();
    centralLogger.info('Supervisor', `All ${count} Python processes successfully terminated.`);
    return count;
  }

  /**
   * Return summaries of currently active supervised processes.
   * @returns {Array<{ processId: string, opId: string, purpose: string, pid: number, startTime: number, status: string }>}
   */
  getActiveProcesses() {
    return Array.from(this.processes.values()).map((p) => ({
      processId: p.processId,
      opId: p.opId,
      purpose: p.purpose,
      pid: p.pid,
      startTime: p.startTime,
      status: p.status,
    }));
  }
}

const pythonProcessSupervisor = new PythonProcessSupervisor();

module.exports = {
  PythonProcessSupervisor,
  pythonProcessSupervisor,
};
