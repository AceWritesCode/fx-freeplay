const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { centralLogger } = require('./logger.cjs');
const { pythonProcessSupervisor } = require('./pythonProcessSupervisor.cjs');
const { resolveUnpackedPath } = require('./resolveUnpackedPath.cjs');

const LIVE_STREAM_SCRIPT = resolveUnpackedPath(__dirname, '..', 'mt5-bridge', 'mt5_live_stream.py');
const RESPAWN_BACKOFF_MS = [1000, 2000, 5000, 10000];

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

class LiveTickStreamManager {
  /**
   * @param {{
   *   resolvePython: () => Promise<{ cmd: string, prefixArgs?: string[] } | null>,
   *   emitEvent: (channel: string, payload: unknown) => void,
   *   scriptPath?: string,
   *   spawnFn?: typeof spawn,
   *   supervisor?: typeof pythonProcessSupervisor,
   *   pollIntervalMs?: number,
   * }} deps
   */
  constructor(deps) {
    this.resolvePython = deps.resolvePython;
    this.emitEvent = deps.emitEvent;
    this.scriptPath = deps.scriptPath || LIVE_STREAM_SCRIPT;
    this.spawnFn = deps.spawnFn || spawn;
    this.supervisor = deps.supervisor || pythonProcessSupervisor;
    this.pollIntervalMs = deps.pollIntervalMs || 100;

    /** @type {Set<string>} */
    this.activeSymbols = new Set();
    /** @type {string | null} */
    this.exePath = null;
    /** @type {Set<string>} */
    this.pauseHolders = new Set();

    this.child = null;
    this.procRecord = null;
    this.spawningPromise = null;
    this.isStopping = false;
    this.respawnTimer = null;
    this.respawnAttempt = 0;
    this.chartStreams = new Map(); // "symbol::timeframe" -> { symbol, timeframe }
    this.lastSentSymbols = new Set();
    this.lastSentSymbolsExePath = null;
    this.lastSentChartStreamKeys = new Set();
    this.lastSentChartStreamsExePath = null;
    this.workerPaused = false;
  }

  /**
   * Configure the authoritative set of unique (symbol, timeframe) chart streams.
   * Deduplicates identical pairs across multiple charts.
   */
  async setChartStreams({ streams = [], exePath = null, forceHead = false } = {}) {
    const nextMap = new Map();
    if (Array.isArray(streams)) {
      for (const item of streams) {
        if (!item || typeof item !== 'object') continue;
        const cleanSym = typeof item.symbol === 'string' && item.symbol.trim() ? item.symbol.trim() : null;
        const cleanTf = typeof item.timeframe === 'string' && item.timeframe.trim() ? item.timeframe.trim() : null;
        if (cleanSym && cleanTf) {
          nextMap.set(`${cleanSym}::${cleanTf}`, { symbol: cleanSym, timeframe: cleanTf });
        }
      }
    }

    const normalizedExe = typeof exePath === 'string' && exePath.trim() ? exePath.trim() : this.exePath;
    const exeChanged = normalizedExe !== this.exePath;
    let mapChanged = nextMap.size !== this.chartStreams.size;
    if (!mapChanged) {
      for (const key of nextMap.keys()) {
        if (!this.chartStreams.has(key)) {
          mapChanged = true;
          break;
        }
      }
    }

    const nextStreamKeys = new Set(nextMap.keys());
    const alreadySyncedToWorker =
      Boolean(this.child && !this.child.killed && this.child.exitCode == null) &&
      this.pauseHolders.size === 0 &&
      normalizedExe === this.lastSentChartStreamsExePath &&
      setsEqual(nextStreamKeys, this.lastSentChartStreamKeys);

    if (!mapChanged && !exeChanged && !forceHead && (alreadySyncedToWorker || !normalizedExe)) {
      return { ok: true, count: this.chartStreams.size, streams: Array.from(this.chartStreams.values()), unchanged: true };
    }

    this.chartStreams = nextMap;
    this.exePath = normalizedExe;
    const streamList = Array.from(this.chartStreams.values());

    if (!this.exePath) {
      return { ok: true, count: streamList.length, streams: streamList };
    }

    if (this.pauseHolders.size > 0) {
      return { ok: true, count: streamList.length, streams: streamList, paused: true };
    }

    if (this.chartStreams.size === 0 && this.activeSymbols.size === 0) {
      if (this.child) {
        this._sendCommand({ cmd: 'set_chart_streams', streams: [] });
      }
      return { ok: true, count: 0, streams: [] };
    }

    await this._ensureWorkerStarted();
    if (this.isStopping || !this.exePath || this.pauseHolders.size > 0) {
      const currentStreams = Array.from(this.chartStreams.values());
      return { ok: true, count: currentStreams.length, streams: currentStreams, paused: this.pauseHolders.size > 0 };
    }
    const latestStreams = Array.from(this.chartStreams.values());
    if (this.workerPaused) {
      this._sendCommand({
        cmd: 'resume',
        exe_path: this.exePath,
      });
      this.workerPaused = false;
    }
    const okSent = this._sendCommand({
      cmd: 'set_chart_streams',
      streams: latestStreams,
      force_head: Boolean(forceHead),
      exe_path: this.exePath,
    });
    if (okSent) {
      this.lastSentChartStreamKeys = new Set(this.chartStreams.keys());
      this.lastSentChartStreamsExePath = this.exePath;
    }

    return { ok: true, count: latestStreams.length, streams: latestStreams };
  }

  /**
   * Backward-compatible single-chart helper delegating to setChartStreams.
   */
  async setChartStream({ symbol = null, timeframe = null, exePath = null, forceHead = false } = {}) {
    const cleanSym = typeof symbol === 'string' && symbol.trim() ? symbol.trim() : null;
    const cleanTf = typeof timeframe === 'string' && timeframe.trim() ? timeframe.trim() : null;
    const streams = cleanSym && cleanTf ? [{ symbol: cleanSym, timeframe: cleanTf }] : [];
    const res = await this.setChartStreams({ streams, exePath, forceHead });
    return {
      ...res,
      chart: streams[0] ?? null,
    };
  }

  /**
   * Update the authoritative desired symbol set and optional terminal exePath.
   * Deduplicates symbols and only sends updates when the set or exePath changes.
   */
  async setSubscriptions({ symbols = [], exePath = null } = {}) {
    const nextSet = new Set();
    if (Array.isArray(symbols)) {
      for (const raw of symbols) {
        if (typeof raw === 'string') {
          const trimmed = raw.trim();
          if (trimmed) nextSet.add(trimmed);
        }
      }
    }

    const normalizedExe = typeof exePath === 'string' && exePath.trim() ? exePath.trim() : this.exePath;
    const exeChanged = normalizedExe !== this.exePath;
    const setChanged = !setsEqual(nextSet, this.activeSymbols);
    const alreadySyncedToWorker =
      Boolean(this.child && !this.child.killed && this.child.exitCode == null) &&
      this.pauseHolders.size === 0 &&
      normalizedExe === this.lastSentSymbolsExePath &&
      setsEqual(nextSet, this.lastSentSymbols);

    if (!exeChanged && !setChanged && (alreadySyncedToWorker || !normalizedExe || nextSet.size === 0)) {
      return { ok: true, count: this.activeSymbols.size, unchanged: true };
    }

    this.activeSymbols = nextSet;
    this.exePath = normalizedExe;

    if (this.activeSymbols.size === 0 || !this.exePath) {
      if (this.child) {
        this._sendCommand({ cmd: 'set_symbols', symbols: [] });
      }
      return { ok: true, count: 0 };
    }

    if (this.pauseHolders.size > 0) {
      // Worker is paused for a conflicting MT5 operation; symbols will sync on resume.
      return { ok: true, count: this.activeSymbols.size, paused: true };
    }

    await this._ensureWorkerStarted();
    if (this.isStopping || !this.exePath || this.pauseHolders.size > 0) {
      return { ok: true, count: this.activeSymbols.size, paused: this.pauseHolders.size > 0 };
    }
    if (this.workerPaused) {
      this._sendCommand({
        cmd: 'resume',
        exe_path: this.exePath,
      });
      this.workerPaused = false;
    }
    const okSentSym = this._sendCommand({
      cmd: 'set_symbols',
      symbols: Array.from(this.activeSymbols),
      exe_path: this.exePath,
    });
    if (okSentSym) {
      this.lastSentSymbols = new Set(this.activeSymbols);
      this.lastSentSymbolsExePath = this.exePath;
    }
    if (this.chartStreams.size > 0 && (exeChanged || this.lastSentChartStreamsExePath !== this.exePath)) {
      const okSentChart = this._sendCommand({
        cmd: 'set_chart_streams',
        streams: Array.from(this.chartStreams.values()),
        exe_path: this.exePath,
      });
      if (okSentChart) {
        this.lastSentChartStreamKeys = new Set(this.chartStreams.keys());
        this.lastSentChartStreamsExePath = this.exePath;
      }
    }

    return { ok: true, count: this.activeSymbols.size };
  }

  /**
   * Pause the persistent MT5 worker (releasing MT5 terminal handle) while
   * import, refresh, or account/terminal mutations run.
   */
  acquirePause(reason = 'operation') {
    const key = String(reason || 'operation');
    const wasPaused = this.pauseHolders.size > 0;
    this.pauseHolders.add(key);
    if (!wasPaused && this.child) {
      this.workerPaused = true;
      this._sendCommand({ cmd: 'pause', release_mt5: true });
    }
  }

  async runPaused(reason, fn) {
    this.acquirePause(reason);
    try {
      return await fn();
    } finally {
      void this.releasePause(reason);
    }
  }

  /**
   * Release a pause hold; resumes streaming if no holds remain and symbols are active.
   */
  async releasePause(reason = 'operation') {
    const key = String(reason || 'operation');
    this.pauseHolders.delete(key);
    if (this.pauseHolders.size > 0) return;
    if (this.isStopping) return;

    if (this.child && this.workerPaused) {
      this._sendCommand({
        cmd: 'resume',
        exe_path: this.exePath,
      });
      this.workerPaused = false;
    }

    if ((this.activeSymbols.size === 0 && this.chartStreams.size === 0) || !this.exePath) return;

    await this._ensureWorkerStarted();
    this._sendCommand({
      cmd: 'resume',
      exe_path: this.exePath,
    });
    this.workerPaused = false;
    if (this.activeSymbols.size > 0) {
      const okSym = this._sendCommand({
        cmd: 'set_symbols',
        symbols: Array.from(this.activeSymbols),
        exe_path: this.exePath,
      });
      if (okSym) {
        this.lastSentSymbols = new Set(this.activeSymbols);
        this.lastSentSymbolsExePath = this.exePath;
      }
    }
    if (this.chartStreams.size > 0) {
      const okChart = this._sendCommand({
        cmd: 'set_chart_streams',
        streams: Array.from(this.chartStreams.values()),
        exe_path: this.exePath,
      });
      if (okChart) {
        this.lastSentChartStreamKeys = new Set(this.chartStreams.keys());
        this.lastSentChartStreamsExePath = this.exePath;
      }
    }
  }

  async _ensureWorkerStarted() {
    if (this.child && !this.child.killed && this.child.exitCode == null) {
      return this.child;
    }
    if (this.spawningPromise) {
      return this.spawningPromise;
    }

    this.spawningPromise = (async () => {
      if (this.respawnTimer) {
        clearTimeout(this.respawnTimer);
        this.respawnTimer = null;
      }

      if (!fs.existsSync(this.scriptPath)) {
        this.emitEvent('v2:mt5-live-status', {
          status: 'disconnected',
          error: `Live stream script not found at ${this.scriptPath}`,
          ts: Date.now(),
        });
        return null;
      }

      const py = await this.resolvePython();
      if (!py || !py.cmd) {
        this.emitEvent('v2:mt5-live-status', {
          status: 'disconnected',
          error: 'Python 3 interpreter not found on PATH.',
          ts: Date.now(),
        });
        return null;
      }

      const args = [
        ...(py.prefixArgs || []),
        this.scriptPath,
        '--interval-ms',
        String(this.pollIntervalMs),
      ];
      if (this.exePath) {
        args.push('--exe-path', this.exePath);
      }

      this.isStopping = false;
      const procRecord = this.supervisor.spawnProcess({
        cmd: py.cmd,
        args,
        purpose: 'live_tick_stream',
        spawnOptions: { windowsHide: true },
        spawnFn: this.spawnFn,
      });

      const child = procRecord.child;
      this.procRecord = procRecord;
      this.child = child;
      this.respawnAttempt = 0;

      const decoder = new StringDecoder('utf8');
      let stdoutBuffer = '';
      let stderrTail = '';

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          const decoded = typeof chunk === 'string' ? chunk : decoder.write(chunk);
          stdoutBuffer += decoded;
          const lines = stdoutBuffer.split(/\r?\n/);
          stdoutBuffer = lines.pop() || '';
          for (const line of lines) {
            this._handleWorkerLine(line);
          }
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            centralLogger.warn('LiveTickStreamManager', trimmed);
          }
          stderrTail += text;
          if (stderrTail.length > 4096) stderrTail = stderrTail.slice(-4096);
        });
      }

      child.on('close', (code, signal) => {
        if (code !== 0 && !this.isStopping) {
          centralLogger.warn(
            'LiveTickStreamManager',
            `Worker exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'}): ${stderrTail.trim() || 'no stderr'}`
          );
        }
        stdoutBuffer += decoder.end();
        if (stdoutBuffer.trim()) {
          this._handleWorkerLine(stdoutBuffer);
        }

        if (this.child === child) {
          this.child = null;
          this.procRecord = null;
          this.workerPaused = false;
          this.lastSentSymbols.clear();
          this.lastSentSymbolsExePath = null;
          this.lastSentChartStreamKeys.clear();
          this.lastSentChartStreamsExePath = null;
        }

        if (!this.isStopping && (this.activeSymbols.size > 0 || this.chartStreams.size > 0) && this.pauseHolders.size === 0) {
          centralLogger.warn(
            'MT5LiveStream',
            `Live tick worker exited unexpectedly (code=${code}, signal=${signal})${stderrTail ? `: ${stderrTail.trim()}` : ''}`
          );
          this.emitEvent('v2:mt5-live-status', {
            status: 'reconnecting',
            error: 'Live tick worker exited unexpectedly; restarting...',
            ts: Date.now(),
          });
          this._scheduleRespawn();
        }
      });

      return child;
    })();

    try {
      return await this.spawningPromise;
    } finally {
      this.spawningPromise = null;
    }
  }

  _scheduleRespawn() {
    if (this.respawnTimer || this.isStopping) return;
    const delay = RESPAWN_BACKOFF_MS[Math.min(this.respawnAttempt, RESPAWN_BACKOFF_MS.length - 1)];
    this.respawnAttempt = Math.min(this.respawnAttempt + 1, RESPAWN_BACKOFF_MS.length - 1);
    this.respawnTimer = setTimeout(() => {
      this.respawnTimer = null;
      if (this.isStopping || (this.activeSymbols.size === 0 && this.chartStreams.size === 0) || !this.exePath || this.pauseHolders.size > 0) {
        return;
      }
      void this._ensureWorkerStarted().then(() => {
        if (this.activeSymbols.size > 0 && this.exePath) {
          this._sendCommand({
            cmd: 'set_symbols',
            symbols: Array.from(this.activeSymbols),
            exe_path: this.exePath,
          });
        }
        if (this.chartStreams.size > 0 && this.exePath) {
          this._sendCommand({
            cmd: 'set_chart_streams',
            streams: Array.from(this.chartStreams.values()),
            exe_path: this.exePath,
          });
        }
      });
    }, delay);
  }

  _handleWorkerLine(rawLine) {
    const trimmed = String(rawLine || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ticks' && Array.isArray(msg.items) && msg.items.length > 0) {
      this.emitEvent('v2:mt5-live-ticks', {
        items: msg.items,
        poll_ms: msg.poll_ms ?? 0,
      });
    } else if (msg.type === 'chart_head') {
      this.emitEvent('v2:mt5-live-chart-head', {
        symbol: msg.symbol,
        timeframe: msg.timeframe,
        latest_closed: msg.latest_closed ?? null,
        forming: msg.forming ?? null,
        ts: msg.ts || Date.now(),
      });
    } else if (msg.type === 'chart_bar') {
      this.emitEvent('v2:mt5-live-chart-bar', {
        symbol: msg.symbol,
        timeframe: msg.timeframe,
        forming: msg.forming ?? null,
        closed_bar: msg.closed_bar ?? null,
        ts: msg.ts || Date.now(),
      });
    } else if (msg.type === 'status') {
      this.emitEvent('v2:mt5-live-status', {
        status: msg.status || 'unknown',
        exe_path: msg.exe_path ?? this.exePath,
        error: msg.error || null,
        ts: msg.ts || Date.now(),
      });
    } else if (msg.type === 'symbol_error') {
      this.emitEvent('v2:mt5-live-symbol-error', {
        symbol: msg.symbol,
        error_code: msg.error_code || 'SYMBOL_UNAVAILABLE',
        error_message: msg.error_message || 'Symbol unavailable',
      });
    }
  }

  _sendCommand(payload) {
    if (!this.child) {
      return false;
    }
    return this.supervisor.safeWriteStdin(this.child, `${JSON.stringify(payload)}\n`);
  }

  async stop() {
    this.isStopping = true;
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
    this.activeSymbols.clear();
    this.workerPaused = false;
    this.lastSentSymbols.clear();
    this.lastSentSymbolsExePath = null;
    this.lastSentChartStreamKeys.clear();
    this.lastSentChartStreamsExePath = null;
    const child = this.child;
    if (!child) return { ok: true };

    this._sendCommand({ cmd: 'stop' });
    const pid = child.pid;
    this.child = null;
    this.procRecord = null;
    if (pid) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          void this.supervisor.killProcessTree(pid).finally(resolve);
        }, 400);
        child.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return { ok: true };
  }
}

module.exports = {
  LiveTickStreamManager,
};
