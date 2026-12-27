const fs = require('fs');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');

const PERSISTENT_ELIGIBLE_CMDS = new Set([
  'query_candle_range',
  'load_timeframe_dataset',
  'upsert_live_closed_candle',
  'resolve_timeframe',
  'search_symbol_catalog',
]);

class PersistentDataBridgeWorker {
  constructor({ resolvePython, scriptPath, spawnFn = spawn }) {
    this.resolvePython = resolvePython;
    this.scriptPath = scriptPath;
    this.spawnFn = spawnFn;
    this.child = null;
    this.procRecord = null;
    this.startingPromise = null;
    this.reqSeq = 0;
    this.pending = new Map();
    this.isStopping = false;
  }

  isEligible(cmd) {
    return PERSISTENT_ELIGIBLE_CMDS.has(cmd);
  }

  async _ensureStarted() {
    if (this.child && !this.child.killed && this.child.exitCode == null) {
      return this.child;
    }
    if (this.startingPromise) {
      return this.startingPromise;
    }

    this.startingPromise = (async () => {
      if (this.isStopping || !fs.existsSync(this.scriptPath)) return null;
      const py = await this.resolvePython();
      if (!py || !py.cmd) return null;

      const args = [...(py.prefixArgs || []), this.scriptPath, '--persistent-db'];
      const procRecord = pythonProcessSupervisor.spawnProcess({
        cmd: py.cmd,
        args,
        opId: 'persistent_db_worker',
        purpose: 'data_bridge_persistent',
        spawnOptions: { windowsHide: true },
        spawnFn: this.spawnFn,
      });

      const child = procRecord.child;
      this.procRecord = procRecord;
      this.child = child;
      // Allow Node test runners to exit cleanly when no DB requests are pending
      if (typeof child.unref === 'function') child.unref();
      if (typeof child.stdin?.unref === 'function') child.stdin.unref();
      if (typeof child.stdout?.unref === 'function') child.stdout.unref();
      if (typeof child.stderr?.unref === 'function') child.stderr.unref();

      const decoder = new StringDecoder('utf8');
      let stdoutBuf = '';

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          stdoutBuf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() || '';
          for (const line of lines) {
            this._handleLine(line);
          }
        });
      }

      child.on('close', () => {
        if (this.child === child) {
          this.child = null;
          this.procRecord = null;
        }
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.resolve(null);
          this.pending.delete(id);
        }
      });

      return child;
    })().finally(() => {
      this.startingPromise = null;
    });

    return this.startingPromise;
  }

  _handleLine(rawLine) {
    const trimmed = String(rawLine || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    const reqId = msg?._req_id;
    const entry = this.pending.get(reqId);
    if (!entry) return;
    this.pending.delete(reqId);
    clearTimeout(entry.timer);
    entry.resolve(msg.result ?? null);
  }

  async request(payload, timeoutMs = 30000) {
    if (this.isStopping) return null;
    const child = await this._ensureStarted();
    if (!child || !child.stdin) return null;

    const reqId = ++this.reqSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.has(reqId)) {
          this.pending.delete(reqId);
          resolve(null);
        }
      }, timeoutMs);

      this.pending.set(reqId, { resolve, timer });
      try {
        pythonProcessSupervisor.safeWriteStdin(
          child,
          `${JSON.stringify({ ...payload, _req_id: reqId })}\n`
        );
      } catch {
        clearTimeout(timer);
        this.pending.delete(reqId);
        resolve(null);
      }
    });
  }

  async stop() {
    this.isStopping = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
      this.pending.delete(id);
    }
    if (this.procRecord) {
      await pythonProcessSupervisor.killProcessTree(this.procRecord);
      this.procRecord = null;
      this.child = null;
    }
  }
}

module.exports = {
  PersistentDataBridgeWorker,
  PERSISTENT_ELIGIBLE_CMDS,
};
