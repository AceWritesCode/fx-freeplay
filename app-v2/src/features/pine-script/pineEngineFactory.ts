import { PineEngine, PineWorkerEngine, type PineWorkerOptions } from '@luxalgo/vela-pinets';
import type { ScriptingEngine } from '@luxalgo/vela';

export type ManagedPineEngine = (PineWorkerEngine | PineEngine) & {
  terminate?: () => void;
};

export interface PineDeclarationMeta {
  title: string;
  pineVersion: 5 | 6;
  kind: 'indicator' | 'strategy';
  overlay: boolean;
}

export interface CreatePineEngineOptions {
  /** Force in-process execution (useful for unit tests or debugging). */
  inProcess?: boolean;
  /** Optional custom worker options (e.g. hosted workerUrl under strict CSP). */
  workerOptions?: PineWorkerOptions;
}

/**
 * Creates a Pine Script® v5/v6 scripting engine compatible with Vela's `ScriptingEngine` port.
 * Defaults to `PineWorkerEngine` (off-main-thread Web Worker) whenever `Worker` is available
 * so heavy indicators and loops never block 60fps chart rendering or replay.
 */
export function createPineEngine(options: CreatePineEngineOptions = {}): ManagedPineEngine {
  const canUseWorker = !options.inProcess && typeof Worker !== 'undefined';
  if (canUseWorker) {
    return new PineWorkerEngine(options.workerOptions) as ManagedPineEngine;
  }
  return new PineEngine() as ManagedPineEngine;
}

/**
 * Safely terminates a worker-backed Pine engine on chart/workspace teardown.
 */
export function terminatePineEngine(engine: ManagedPineEngine | null | undefined): void {
  if (!engine) return;
  if (typeof engine.terminate === 'function') {
    try {
      engine.terminate();
    } catch {
      /* ignore teardown errors */
    }
  }
}

/**
 * Registers the Pine engine on a Vela chart instance if it exposes `registerEngine`.
 */
export function registerPineEngineOnChart(
  chart: unknown,
  engine?: ManagedPineEngine
): ManagedPineEngine | null {
  const target = chart as { registerEngine?: (lang: string, eng: ScriptingEngine) => unknown } | null;
  if (!target || typeof target.registerEngine !== 'function') {
    return null;
  }
  const instance = engine ?? createPineEngine();
  target.registerEngine('pine', instance);
  return instance;
}

/**
 * Extracts lightweight declaration metadata from raw Pine Script source for library listing
 * and starter persistence without spinning up a worker compile.
 */
export function extractPineDeclarationMeta(source: string): PineDeclarationMeta {
  const versionMatch = source.match(/\/\/\s*@version\s*=\s*([56])/);
  const pineVersion: 5 | 6 = versionMatch?.[1] === '5' ? 5 : 6;

  const declMatch = source.match(/\b(indicator|strategy)\s*\(([\s\S]*?)\)/);
  const kind: 'indicator' | 'strategy' = declMatch?.[1] === 'strategy' ? 'strategy' : 'indicator';
  const args = declMatch?.[2] ?? '';

  const titleMatch =
    args.match(/(?:title\s*=\s*)?(["'])([^"']+)\1/) ?? null;
  const title = titleMatch?.[2]?.trim() || (kind === 'strategy' ? 'Untitled Strategy' : 'Untitled Indicator');

  const overlayMatch = args.match(/\boverlay\s*=\s*(true|false)/);
  const overlay = overlayMatch ? overlayMatch[1] === 'true' : false;

  return { title, pineVersion, kind, overlay };
}
