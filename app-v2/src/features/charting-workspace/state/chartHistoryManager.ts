export type ChartHistoryId = string;

export type HistoryCommandCategory = 'drawing' | 'indicator' | 'identity' | 'settings' | 'composite';

export interface HistoryCommand {
  readonly id: string;
  readonly chartId: ChartHistoryId;
  readonly category: HistoryCommandCategory;
  readonly label: string;
  readonly timestamp: number;
  undo(): Promise<void> | void;
  redo(): Promise<void> | void;
}

export interface ChartHistoryStack {
  undoStack: HistoryCommand[];
  redoStack: HistoryCommand[];
}

export interface ChartHistoryManagerOptions {
  readonly maxDepth?: number;
}

export type HistoryChangeListener = (chartId: ChartHistoryId) => void;

/**
 * Combines multiple commands into a single atomic undo/redo step.
 * Undo executes in reverse order; redo executes in forward order.
 */
export function createCompositeHistoryCommand(params: {
  id: string;
  chartId: ChartHistoryId;
  label: string;
  commands: readonly HistoryCommand[];
  timestamp?: number;
}): HistoryCommand {
  const { id, chartId, label, commands, timestamp = Date.now() } = params;
  return {
    id,
    chartId,
    category: 'composite',
    label,
    timestamp,
    async undo() {
      for (let i = commands.length - 1; i >= 0; i--) {
        await commands[i].undo();
      }
    },
    async redo() {
      for (let i = 0; i < commands.length; i++) {
        await commands[i].redo();
      }
    },
  };
}

export type HistoryRecordSource = 'event' | 'user';

export interface RecordHistoryOptions {
  readonly source?: HistoryRecordSource;
}

/**
 * Framework-independent, per-chart command history manager.
 * - Isolates undo/redo stacks by stable `ChartHistoryId`.
 * - Enforces single-flight execution per chart (concurrent undo/redo protection).
 * - Distinguishes history-generated events (`source: 'event'`) from genuine user actions (`source: 'user'`).
 * - Protects against `clear(chartId)` races during in-flight async operations via generation tokens.
 * - Preserves stack integrity if `undo()` or `redo()` throws.
 */
export class ChartHistoryManager {
  private readonly stacks = new Map<ChartHistoryId, ChartHistoryStack>();
  private readonly inFlight = new Set<ChartHistoryId>();
  private readonly suppressedDepth = new Map<ChartHistoryId, number>();
  private readonly generations = new Map<ChartHistoryId, number>();
  private readonly pendingUserCommands = new Map<ChartHistoryId, HistoryCommand[]>();
  private readonly listeners = new Set<HistoryChangeListener>();
  private readonly maxDepth: number;

  constructor(options: ChartHistoryManagerOptions = {}) {
    this.maxDepth = Math.max(1, options.maxDepth ?? 100);
  }

  private getGeneration(chartId: ChartHistoryId): number {
    return this.generations.get(chartId) ?? 0;
  }

  private getOrCreateStack(chartId: ChartHistoryId): ChartHistoryStack {
    let stack = this.stacks.get(chartId);
    if (!stack) {
      stack = { undoStack: [], redoStack: [] };
      this.stacks.set(chartId, stack);
    }
    return stack;
  }

  private pushUndoCommand(chartId: ChartHistoryId, command: HistoryCommand): void {
    const stack = this.getOrCreateStack(chartId);
    stack.undoStack.push(command);
    if (stack.undoStack.length > this.maxDepth) {
      stack.undoStack.splice(0, stack.undoStack.length - this.maxDepth);
    }
    stack.redoStack = [];
  }

  private notify(chartId: ChartHistoryId): void {
    for (const listener of this.listeners) {
      try {
        listener(chartId);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  public subscribe(listener: HistoryChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public isApplyingHistory(chartId: ChartHistoryId): boolean {
    return this.inFlight.has(chartId) || (this.suppressedDepth.get(chartId) ?? 0) > 0;
  }

  public runSuppressed<T>(chartId: ChartHistoryId, fn: () => T): T {
    const prev = this.suppressedDepth.get(chartId) ?? 0;
    this.suppressedDepth.set(chartId, prev + 1);
    try {
      return fn();
    } finally {
      const cur = (this.suppressedDepth.get(chartId) ?? 1) - 1;
      if (cur <= 0) {
        this.suppressedDepth.delete(chartId);
      } else {
        this.suppressedDepth.set(chartId, cur);
      }
    }
  }

  public canUndo(chartId: ChartHistoryId): boolean {
    if (this.inFlight.has(chartId)) return false;
    const stack = this.stacks.get(chartId);
    return Boolean(stack && stack.undoStack.length > 0);
  }

  public canRedo(chartId: ChartHistoryId): boolean {
    if (this.inFlight.has(chartId)) return false;
    const stack = this.stacks.get(chartId);
    return Boolean(stack && stack.redoStack.length > 0);
  }

  public getUndoCount(chartId: ChartHistoryId): number {
    return this.stacks.get(chartId)?.undoStack.length ?? 0;
  }

  public getRedoCount(chartId: ChartHistoryId): number {
    return this.stacks.get(chartId)?.redoStack.length ?? 0;
  }

  public record(
    chartId: ChartHistoryId,
    command: HistoryCommand,
    options: RecordHistoryOptions = {}
  ): boolean {
    const source = options.source ?? 'event';

    if ((this.suppressedDepth.get(chartId) ?? 0) > 0) {
      return false;
    }

    if (this.inFlight.has(chartId)) {
      if (source === 'user') {
        const queue = this.pendingUserCommands.get(chartId) ?? [];
        queue.push(command);
        this.pendingUserCommands.set(chartId, queue);
        return true;
      }
      return false;
    }

    this.pushUndoCommand(chartId, command);
    this.notify(chartId);
    return true;
  }

  private flushPendingUserCommands(chartId: ChartHistoryId, genAtStart: number): void {
    const queue = this.pendingUserCommands.get(chartId);
    this.pendingUserCommands.delete(chartId);
    if (!queue || queue.length === 0) return;
    if (this.getGeneration(chartId) !== genAtStart) return;
    for (const cmd of queue) {
      this.pushUndoCommand(chartId, cmd);
    }
  }

  public async undo(chartId: ChartHistoryId): Promise<boolean> {
    if (this.inFlight.has(chartId)) return false;
    const stack = this.stacks.get(chartId);
    if (!stack || stack.undoStack.length === 0) return false;

    const genAtStart = this.getGeneration(chartId);
    const command = stack.undoStack[stack.undoStack.length - 1];
    this.inFlight.add(chartId);
    this.notify(chartId);

    try {
      await command.undo();
      if (this.getGeneration(chartId) !== genAtStart) {
        return false;
      }
      stack.undoStack.pop();
      stack.redoStack.push(command);
      return true;
    } catch {
      return false;
    } finally {
      this.inFlight.delete(chartId);
      this.flushPendingUserCommands(chartId, genAtStart);
      this.notify(chartId);
    }
  }

  public async redo(chartId: ChartHistoryId): Promise<boolean> {
    if (this.inFlight.has(chartId)) return false;
    const stack = this.stacks.get(chartId);
    if (!stack || stack.redoStack.length === 0) return false;

    const genAtStart = this.getGeneration(chartId);
    const command = stack.redoStack[stack.redoStack.length - 1];
    this.inFlight.add(chartId);
    this.notify(chartId);

    try {
      await command.redo();
      if (this.getGeneration(chartId) !== genAtStart) {
        return false;
      }
      stack.redoStack.pop();
      stack.undoStack.push(command);
      return true;
    } catch {
      return false;
    } finally {
      this.inFlight.delete(chartId);
      this.flushPendingUserCommands(chartId, genAtStart);
      this.notify(chartId);
    }
  }

  public clear(chartId: ChartHistoryId): void {
    this.generations.set(chartId, this.getGeneration(chartId) + 1);
    this.stacks.delete(chartId);
    this.pendingUserCommands.delete(chartId);
    this.notify(chartId);
  }
}

export const chartHistoryManager = new ChartHistoryManager();
