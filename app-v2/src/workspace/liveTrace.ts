export const UNIFIED_LIVE_DIAGNOSTICS_STORAGE_KEY = 'fx_v2_unified_live_diagnostics';

const listeners = new Set<(enabled: boolean) => void>();

export function isUnifiedLiveDiagnosticsEnabled(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(UNIFIED_LIVE_DIAGNOSTICS_STORAGE_KEY);
      if (raw === 'false') return false;
      if (raw === 'true') return true;
    }
  } catch {
    /* ignore storage access errors */
  }
  return true;
}

export function setUnifiedLiveDiagnosticsEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(UNIFIED_LIVE_DIAGNOSTICS_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    /* ignore storage errors */
  }
  for (const listener of listeners) {
    listener(enabled);
  }
}

export function subscribeUnifiedLiveDiagnostics(listener: (enabled: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function unifiedLiveLog(
  level: 'info' | 'warn' | 'error',
  message: string,
  details?: Record<string, unknown>
): void {
  if (level === 'info' && !isUnifiedLiveDiagnosticsEnabled()) {
    return;
  }
  const line = `[UNIFIED-LIVE] ${message}`;
  const hasDetails = details && Object.keys(details).length > 0;
  if (level === 'error') {
    if (hasDetails) console.error(line, details);
    else console.error(line);
  } else if (level === 'warn') {
    if (hasDetails) console.warn(line, details);
    else console.warn(line);
  } else {
    if (hasDetails) console.info(line, details);
    else console.info(line);
  }
}

/**
 * Deduplicates state-transition logs so unchanged states are never logged repeatedly
 * and no tick-by-tick flooding occurs.
 */
export class UnifiedLiveTransitionLogger {
  private readonly lastStates = new Map<string, string>();
  private readonly firedOnce = new Set<string>();

  once(
    key: string,
    level: 'info' | 'warn' | 'error',
    message: string,
    details?: Record<string, unknown>
  ): boolean {
    if (this.firedOnce.has(key)) return false;
    this.firedOnce.add(key);
    unifiedLiveLog(level, message, details);
    return true;
  }

  onChange(
    key: string,
    stateValue: string,
    level: 'info' | 'warn' | 'error',
    message: string,
    details?: Record<string, unknown>
  ): boolean {
    if (this.lastStates.get(key) === stateValue) return false;
    this.lastStates.set(key, stateValue);
    unifiedLiveLog(level, message, details);
    return true;
  }

  clear(keyPrefix?: string): void {
    if (!keyPrefix) {
      this.lastStates.clear();
      this.firedOnce.clear();
      return;
    }
    for (const k of Array.from(this.lastStates.keys())) {
      if (k.startsWith(keyPrefix)) this.lastStates.delete(k);
    }
    for (const k of Array.from(this.firedOnce.values())) {
      if (k.startsWith(keyPrefix)) this.firedOnce.delete(k);
    }
  }
}

export type LiveTraceStatus = 'START' | 'SUCCESS' | 'FAILURE' | 'SKIPPED';

function formatTraceValue(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (typeof val === 'string') {
    const clean = val.replace(/\s+/g, ' ').trim();
    return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    const json = JSON.stringify(val);
    return json.length > 180 ? `${json.slice(0, 177)}...` : json;
  } catch {
    return String(val);
  }
}

export function liveTrace(
  component: string,
  operation: string,
  status: LiveTraceStatus,
  fields?: Record<string, unknown>
): void {
  try {
    const ts = new Date().toISOString();
    const parts = [
      `[LIVE_TRACE]`,
      `timestamp=${ts}`,
      `component=${component}`,
      `operation=${operation}`,
      `status=${status}`,
    ];
    if (fields) {
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined) {
          parts.push(`${k}=${formatTraceValue(v)}`);
        }
      }
    }
    const line = parts.join(' ');
    if (status === 'FAILURE') {
      console.error(line);
    } else if (status === 'SKIPPED') {
      console.warn(line);
    } else {
      console.info(line);
    }
    if (typeof window !== 'undefined') {
      const logger = (window as unknown as {
        electronAPI?: {
          logger?: {
            info?: (cat: string, msg: string) => void;
            warn?: (cat: string, msg: string) => void;
            error?: (cat: string, msg: string) => void;
          };
        };
      }).electronAPI?.logger;
      if (status === 'FAILURE') {
        logger?.error?.('LIVE_TRACE', line);
      } else if (status === 'SKIPPED') {
        logger?.warn?.('LIVE_TRACE', line);
      } else {
        logger?.info?.('LIVE_TRACE', line);
      }
    }
  } catch {
    // Diagnostic logging must never throw or interrupt execution
  }
}
