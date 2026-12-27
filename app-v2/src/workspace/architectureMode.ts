import type { WorkspaceArchitectureMode } from './contracts.ts';

export const WORKSPACE_ARCHITECTURE_STORAGE_KEY = 'fx_v2_workspace_architecture_mode';

let runtimeModeOverride: WorkspaceArchitectureMode | null = null;
let handoffEpoch = 0;
let handoffQueue: Promise<unknown> = Promise.resolve();
const listeners = new Set<(mode: WorkspaceArchitectureMode) => void>();
const drainHandlers = new Set<() => Promise<void> | void>();

/**
 * Resolve the active workspace architecture mode.
 * Always defaults to 'legacy' unless explicitly switched to 'new'.
 */
export function getWorkspaceArchitectureMode(): WorkspaceArchitectureMode {
  if (runtimeModeOverride) {
    return runtimeModeOverride;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(WORKSPACE_ARCHITECTURE_STORAGE_KEY);
      if (raw === 'new' || raw === 'legacy') {
        return raw;
      }
    }
  } catch {
    /* ignore storage access errors */
  }
  return 'legacy';
}

export function getArchitectureHandoffEpoch(): number {
  return handoffEpoch;
}

/**
 * Register a cleanup/drain callback invoked before any architecture handoff commits.
 */
export function registerWorkspaceDrainHandler(
  handler: () => Promise<void> | void
): () => void {
  drainHandlers.add(handler);
  return () => {
    drainHandlers.delete(handler);
  };
}

/**
 * Test-only helper to clear in-memory runtime override and simulate a fresh restart.
 */
export function resetRuntimeArchitectureOverrideForTests(): void {
  runtimeModeOverride = null;
}

/**
 * Perform an exclusive ownership handoff between 'legacy' and 'new':
 * 1. Bumps handoffEpoch to invalidate any pending async operations from the outgoing owner.
 * 2. Runs registered drain handlers and caller freezeAndDrainOutgoing before mutating state.
 * 3. Updates the exclusive mode flag, persists to localStorage, and notifies subscribers.
 */
export async function switchWorkspaceArchitectureMode(
  targetMode: WorkspaceArchitectureMode,
  options: {
    freezeAndDrainOutgoing?: () => Promise<void> | void;
    persist?: boolean;
  } = {}
): Promise<{ mode: WorkspaceArchitectureMode; epoch: number }> {
  if (targetMode !== 'legacy' && targetMode !== 'new') {
    throw new Error(`Invalid workspace architecture mode: ${String(targetMode)}`);
  }

  const run = handoffQueue
    .catch(() => {})
    .then(async () => {
      if (targetMode === getWorkspaceArchitectureMode() && !options.freezeAndDrainOutgoing) {
        return { mode: targetMode, epoch: handoffEpoch };
      }

      handoffEpoch += 1;
      for (const drain of drainHandlers) {
        await drain();
      }
      if (options.freezeAndDrainOutgoing) {
        await options.freezeAndDrainOutgoing();
      }
      runtimeModeOverride = targetMode;
      if (options.persist !== false) {
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(WORKSPACE_ARCHITECTURE_STORAGE_KEY, targetMode);
          }
        } catch {
          /* ignore storage errors */
        }
      }
      for (const listener of listeners) {
        listener(targetMode);
      }
      return { mode: targetMode, epoch: handoffEpoch };
    });

  handoffQueue = run.catch(() => {});
  return run;
}

export function subscribeWorkspaceArchitectureMode(
  listener: (mode: WorkspaceArchitectureMode) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
