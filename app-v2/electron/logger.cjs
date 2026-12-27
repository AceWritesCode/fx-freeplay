const fs = require('fs');
const path = require('path');

const MAX_LOG_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_ARCHIVES = 3;
const MAX_BUFFER_SIZE = 1000;

function isSensitiveKey(key) {
  if (typeof key !== 'string') return false;
  const k = key.toLowerCase();
  return (
    k.includes('password') ||
    k.includes('pass') ||
    k.includes('secret') ||
    k.includes('token') ||
    k.includes('api_key') ||
    k.includes('apikey') ||
    k.includes('auth') ||
    k.includes('bearer')
  );
}

function sanitizeString(str) {
  if (typeof str !== 'string') return String(str);
  let s = str;
  s = s.replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer ***MASKED***');
  const sensitiveRegex = /(["']?(?:password|pass|secret|token|api[_-]?key|apiKey|auth|bearer)["']?\s*[:=]\s*["']?)([^"'\s,;}{]+)(["']?)/gi;
  s = s.replace(sensitiveRegex, '$1***MASKED***$3');
  s = s.replace(/\beyJ[A-Za-z0-9-_]+\.eyJ[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+/gi, '***MASKED_JWT***');

  if (s.length > 2500) {
    s = s.slice(0, 2500) + `... [TRUNCATED ${s.length - 2500} bytes]`;
  }
  return s;
}

function sanitizeObject(obj, depth = 0) {
  if (depth > 8) return '[MAX_DEPTH_REACHED]';
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== 'object') {
    return typeof obj === 'string' ? sanitizeString(obj) : obj;
  }

  if (Array.isArray(obj)) {
    if (obj.length > 15) {
      const sample = obj.slice(0, 3).map((item) => sanitizeObject(item, depth + 1));
      sample.push(`... [TRUNCATED ${obj.length - 3} items]`);
      return sample;
    }
    return obj.map((item) => sanitizeObject(item, depth + 1));
  }

  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    clean[k] = isSensitiveKey(k) ? '***MASKED***' : sanitizeObject(v, depth + 1);
  }
  return clean;
}

class CentralLogger {
  constructor() {
    const baseDir =
      process.env.APPDATA ||
      (process.platform === 'darwin'
        ? path.join(process.env.HOME || '.', 'Library', 'Application Support')
        : path.join(process.env.HOME || '.', '.config'));

    this.logsDir = path.join(baseDir, 'FX Freeplay', 'logs-v2');
    this.appLogFile = path.join(this.logsDir, 'app.log');
    this.crashLogFile = path.join(this.logsDir, 'crash.log');

    this.buffer = [];
    this.nextId = 1;
    this.broadcastCallback = null;

    this.ensureDirectory();
  }

  ensureDirectory() {
    try {
      if (!fs.existsSync(this.logsDir)) {
        fs.mkdirSync(this.logsDir, { recursive: true });
      }
    } catch (err) {
      console.error('[V2 Logger] Failed to create log directory:', err);
    }
  }

  setBroadcastCallback(fn) {
    this.broadcastCallback = fn;
  }

  sanitize(payload) {
    if (payload === null || payload === undefined) return '';
    if (typeof payload === 'object') {
      try {
        return sanitizeString(JSON.stringify(sanitizeObject(payload)));
      } catch (_) {
        return sanitizeString(String(payload));
      }
    }
    return sanitizeString(String(payload));
  }

  rotateLogsIfNeeded() {
    try {
      if (!fs.existsSync(this.appLogFile)) return;
      const stats = fs.statSync(this.appLogFile);
      if (stats.size < MAX_LOG_SIZE) return;

      for (let i = MAX_ARCHIVES; i >= 1; i--) {
        const curFile = path.join(this.logsDir, `app.${i}.log`);
        if (i === MAX_ARCHIVES) {
          if (fs.existsSync(curFile)) fs.unlinkSync(curFile);
        } else {
          const nextFile = path.join(this.logsDir, `app.${i + 1}.log`);
          if (fs.existsSync(curFile)) fs.renameSync(curFile, nextFile);
        }
      }
      fs.renameSync(this.appLogFile, path.join(this.logsDir, 'app.1.log'));
    } catch (err) {
      console.error('[V2 Logger] Log rotation error:', err);
    }
  }

  writeEntry(processName, level, category, message) {
    const timestamp = new Date().toISOString();
    const cleanMessage = this.sanitize(message);
    const proc = String(processName || 'MAIN').toUpperCase();
    const lvl = String(level || 'INFO').toUpperCase();
    const cat = String(category || 'App');
    const formattedLine = `[${timestamp}] [${proc}] [${lvl}] [${cat}] ${cleanMessage}\n`;

    const entry = {
      id: this.nextId++,
      timestamp,
      process: proc,
      level: lvl,
      category: cat,
      message: cleanMessage,
    };

    this.buffer.push(entry);
    if (this.buffer.length > MAX_BUFFER_SIZE) {
      this.buffer.shift();
    }

    try {
      this.ensureDirectory();
      this.rotateLogsIfNeeded();
      fs.appendFileSync(this.appLogFile, formattedLine, 'utf8');
    } catch (err) {
      console.error('[V2 Logger] File write error:', err);
    }

    if (lvl === 'ERROR') {
      console.error(formattedLine.trimEnd());
    } else if (lvl === 'WARN') {
      console.warn(formattedLine.trimEnd());
    } else {
      console.log(formattedLine.trimEnd());
    }

    if (this.broadcastCallback) {
      try {
        this.broadcastCallback(entry);
      } catch (_) {}
    }

    return entry;
  }

  debug(category, message) {
    return this.writeEntry('MAIN', 'DEBUG', category, message);
  }

  info(category, message) {
    return this.writeEntry('MAIN', 'INFO', category, message);
  }

  warn(category, message) {
    return this.writeEntry('MAIN', 'WARN', category, message);
  }

  error(category, message) {
    return this.writeEntry('MAIN', 'ERROR', category, message);
  }

  writeCrash(crashType, error) {
    const timestamp = new Date().toISOString();
    const errorDetails = error && error.stack ? error.stack : String(error);
    const dump = [
      '================================================================================',
      `FATAL CRASH (V2): ${crashType}`,
      `Timestamp: ${timestamp}`,
      `Platform: ${process.platform} (${process.arch})`,
      `Node: ${process.versions.node}, Electron: ${process.versions.electron}`,
      '--------------------------------------------------------------------------------',
      errorDetails,
      '================================================================================\n\n',
    ].join('\n');

    try {
      this.ensureDirectory();
      fs.appendFileSync(this.crashLogFile, dump, 'utf8');
      this.writeEntry('MAIN', 'ERROR', 'CrashHandler', `${crashType}: ${errorDetails}`);
    } catch (err) {
      console.error('[V2 Logger] Failed to write crash dump:', err);
    }
  }

  getRecentLogs() {
    return [...this.buffer];
  }
}

const centralLogger = new CentralLogger();
module.exports = { centralLogger };
