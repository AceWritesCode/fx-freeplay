import type { DrawingTypeKey, SerializedDrawing } from '@luxalgo/vela';
import {
  ChartHistoryManager,
  createCompositeHistoryCommand,
  type ChartHistoryId,
  type HistoryCommand,
} from './chartHistoryManager.ts';

export interface VelaDrawingsLike {
  all(): SerializedDrawing[];
  add(
    type: DrawingTypeKey,
    init?: {
      paneId?: string;
      anchors?: SerializedDrawing['anchors'];
      style?: SerializedDrawing['style'];
      text?: SerializedDrawing['text'];
      props?: SerializedDrawing['props'];
      zIndex?: number;
    }
  ): { id: string } | null;
  update(id: string, patch: Partial<SerializedDrawing>): unknown;
  remove(id: string): unknown;
  removeMany?(ids: readonly string[]): unknown;
  lock?(id: string, v?: boolean): unknown;
  show?(id: string, v?: boolean): unknown;
}

export interface DrawingHistoryChartLike {
  drawings?: VelaDrawingsLike;
  on?(event: string, listener: (payload: any) => void): (() => void) | void;
}

function cloneDrawing(d: SerializedDrawing): SerializedDrawing {
  return JSON.parse(JSON.stringify(d)) as SerializedDrawing;
}

let nextCmdCounter = 0;
function makeCmdId(prefix: string): string {
  nextCmdCounter += 1;
  return `${prefix}-${Date.now()}-${nextCmdCounter}`;
}

/**
 * Per-chart bridge connecting Vela `DrawingsControl` events and mutations to
 * `ChartHistoryManager` with before/after snapshot tracking, ID remapping across
 * delete/restore cycles, and composite batch removal.
 */
export class DrawingHistorySession {
  private readonly chartId: ChartHistoryId;
  private readonly drawings: VelaDrawingsLike;
  private readonly history: ChartHistoryManager;
  private readonly snapshots = new Map<string, SerializedDrawing>();
  private readonly idAliases = new Map<string, string>();
  private batchSuppressDepth = 0;
  private externalSuppressCheck?: () => boolean;

  constructor(params: {
    chartId: ChartHistoryId;
    drawings: VelaDrawingsLike;
    history: ChartHistoryManager;
    shouldIgnoreEvent?: () => boolean;
  }) {
    this.chartId = params.chartId;
    this.drawings = params.drawings;
    this.history = params.history;
    this.externalSuppressCheck = params.shouldIgnoreEvent;
    this.syncFromChart();
  }

  /**
   * Seeds the live snapshot cache from `drawings.all()` without recording history
   * (e.g., on initial mount or `fromJSON` restoration).
   */
  public syncFromChart(): void {
    this.snapshots.clear();
    const all = this.drawings.all?.() ?? [];
    for (const d of all) {
      this.snapshots.set(d.id, cloneDrawing(d));
    }
  }

  /**
   * Resolves a drawing ID through any ID remappings produced when deleted drawings
   * are restored via `drawings.add()`.
   */
  public resolveLiveId(id: string): string {
    let cur = id;
    const visited = new Set<string>();
    while (this.idAliases.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = this.idAliases.get(cur)!;
    }
    return cur;
  }

  private restoreDrawing(snapshot: SerializedDrawing): string {
    const beforeIds = new Set((this.drawings.all?.() ?? []).map((d) => d.id));
    const added = this.drawings.add(snapshot.type as DrawingTypeKey, {
      paneId: snapshot.paneId,
      anchors: cloneDrawing(snapshot).anchors,
      style: cloneDrawing(snapshot).style,
      text: cloneDrawing(snapshot).text,
      props: cloneDrawing(snapshot).props,
      zIndex: snapshot.zIndex,
    });

    let newId = added && typeof added.id === 'string' ? added.id : '';
    if (!newId) {
      const afterAll = this.drawings.all?.() ?? [];
      const diff = afterAll.find((d) => !beforeIds.has(d.id));
      newId = diff?.id ?? snapshot.id;
    }

    if (newId !== snapshot.id) {
      this.idAliases.set(snapshot.id, newId);
    }

    if (snapshot.locked) {
      if (typeof this.drawings.lock === 'function') {
        this.drawings.lock(newId, true);
      } else {
        this.drawings.update(newId, { locked: true });
      }
    }
    if (snapshot.visible === false) {
      if (typeof this.drawings.show === 'function') {
        this.drawings.show(newId, false);
      } else {
        this.drawings.update(newId, { visible: false });
      }
    }

    const restoredDoc = this.drawings.all?.().find((d) => d.id === newId);
    this.snapshots.set(
      newId,
      restoredDoc ? cloneDrawing(restoredDoc) : { ...cloneDrawing(snapshot), id: newId }
    );
    return newId;
  }

  private removeDrawingById(id: string): void {
    const liveId = this.resolveLiveId(id);
    this.drawings.remove(liveId);
    this.snapshots.delete(liveId);
  }

  private applySnapshotToDrawing(targetId: string, snapshot: SerializedDrawing): void {
    const liveId = this.resolveLiveId(targetId);
    const cloned = cloneDrawing(snapshot);
    this.drawings.update(liveId, {
      anchors: cloned.anchors,
      style: cloned.style,
      text: cloned.text,
      props: cloned.props,
      zIndex: cloned.zIndex,
      locked: cloned.locked,
      visible: cloned.visible,
    });
    if (typeof this.drawings.lock === 'function') {
      this.drawings.lock(liveId, Boolean(cloned.locked));
    }
    if (typeof this.drawings.show === 'function') {
      this.drawings.show(liveId, cloned.visible !== false);
    }
    const updated = this.drawings.all?.().find((d) => d.id === liveId);
    this.snapshots.set(liveId, updated ? cloneDrawing(updated) : { ...cloned, id: liveId });
  }

  private makeCreateCommand(snapshot: SerializedDrawing): HistoryCommand {
    let trackedId = snapshot.id;
    const savedSnapshot = cloneDrawing(snapshot);
    return {
      id: makeCmdId('draw-create'),
      chartId: this.chartId,
      category: 'drawing',
      label: `Create ${snapshot.type}`,
      timestamp: Date.now(),
      undo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.removeDrawingById(trackedId);
        });
      },
      redo: () => {
        this.history.runSuppressed(this.chartId, () => {
          trackedId = this.restoreDrawing(savedSnapshot);
        });
      },
    };
  }

  private makeDeleteCommand(snapshot: SerializedDrawing): HistoryCommand {
    let trackedId = snapshot.id;
    const savedSnapshot = cloneDrawing(snapshot);
    return {
      id: makeCmdId('draw-delete'),
      chartId: this.chartId,
      category: 'drawing',
      label: `Delete ${snapshot.type}`,
      timestamp: Date.now(),
      undo: () => {
        this.history.runSuppressed(this.chartId, () => {
          trackedId = this.restoreDrawing(savedSnapshot);
        });
      },
      redo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.removeDrawingById(trackedId);
        });
      },
    };
  }

  private makeEditCommand(
    drawingId: string,
    before: SerializedDrawing,
    after: SerializedDrawing
  ): HistoryCommand {
    const beforeSnap = cloneDrawing(before);
    const afterSnap = cloneDrawing(after);
    return {
      id: makeCmdId('draw-edit'),
      chartId: this.chartId,
      category: 'drawing',
      label: `Edit ${after.type}`,
      timestamp: Date.now(),
      undo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.applySnapshotToDrawing(drawingId, beforeSnap);
        });
      },
      redo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.applySnapshotToDrawing(drawingId, afterSnap);
        });
      },
    };
  }

  private isSuppressed(): boolean {
    return (
      this.batchSuppressDepth > 0 ||
      this.history.isApplyingHistory(this.chartId) ||
      Boolean(this.externalSuppressCheck?.())
    );
  }

  public handleCreated(id: string): void {
    const doc = this.drawings.all?.().find((d) => d.id === id);
    if (!doc) return;
    const snap = cloneDrawing(doc);
    this.snapshots.set(id, snap);

    if (this.isSuppressed()) return;
    this.history.record(this.chartId, this.makeCreateCommand(snap), { source: 'user' });
  }

  public handleEdited(id: string): void {
    const before = this.snapshots.get(id);
    const doc = this.drawings.all?.().find((d) => d.id === id);
    if (!doc) return;
    const after = cloneDrawing(doc);
    this.snapshots.set(id, after);

    if (this.isSuppressed() || !before) return;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    this.history.record(this.chartId, this.makeEditCommand(id, before, after), { source: 'user' });
  }

  public handleRemoved(id: string): void {
    const before = this.snapshots.get(id);
    this.snapshots.delete(id);

    if (this.isSuppressed() || !before) return;
    this.history.record(this.chartId, this.makeDeleteCommand(before), { source: 'user' });
  }

  /**
   * Executes a batch removal (e.g., Remove All Drawings) and records it as a
   * single composite undo/redo entry without emitting N individual history entries.
   */
  public recordBatchRemove(ids: readonly string[], executeRemove: () => void): void {
    if (ids.length === 0) return;

    const idSet = new Set(ids);
    const allCurrent = this.drawings.all?.() ?? [];
    const targetSnapshots = allCurrent
      .filter((d) => idSet.has(d.id))
      .map((d) => cloneDrawing(this.snapshots.get(d.id) ?? d));

    this.batchSuppressDepth += 1;
    try {
      executeRemove();
      for (const id of ids) {
        this.snapshots.delete(id);
      }
    } finally {
      this.batchSuppressDepth -= 1;
    }

    if (targetSnapshots.length === 0 || this.history.isApplyingHistory(this.chartId)) {
      return;
    }

    const commands = targetSnapshots.map((snap) => this.makeDeleteCommand(snap));
    const composite = createCompositeHistoryCommand({
      id: makeCmdId('draw-batch-remove'),
      chartId: this.chartId,
      label: `Remove ${commands.length} drawing(s)`,
      commands,
    });
    this.history.record(this.chartId, composite, { source: 'user' });
  }
}

const DRAWING_SESSIONS_BY_CHART = new WeakMap<object, DrawingHistorySession>();

/**
 * Returns the `DrawingHistorySession` currently attached to a Vela chart instance, if any.
 */
export function getDrawingHistorySession(
  chart: DrawingHistoryChartLike | null | undefined
): DrawingHistorySession | undefined {
  if (!chart || typeof chart !== 'object') return undefined;
  return DRAWING_SESSIONS_BY_CHART.get(chart as object);
}

/**
 * Attaches a `DrawingHistorySession` to a Vela chart instance (`drawing:created`,
 * `drawing:edited`, `drawing:removed`), registers it for batch removal lookup, and
 * returns an idempotent `unsubscribe()` teardown callback.
 */
export function attachDrawingHistory(
  chart: DrawingHistoryChartLike,
  chartId: ChartHistoryId,
  history: ChartHistoryManager,
  options: { shouldIgnoreEvent?: () => boolean } = {}
): { session: DrawingHistorySession | null; unsubscribe: () => void } {
  if (!chart?.drawings) {
    return {
      session: null,
      unsubscribe: () => {},
    };
  }

  const session = new DrawingHistorySession({
    chartId,
    drawings: chart.drawings,
    history,
    shouldIgnoreEvent: options.shouldIgnoreEvent,
  });
  DRAWING_SESSIONS_BY_CHART.set(chart as object, session);

  const unsubs: Array<() => void> = [];
  const addSub = (maybeUnsub: (() => void) | void) => {
    if (typeof maybeUnsub === 'function') {
      unsubs.push(maybeUnsub);
    }
  };

  if (typeof chart.on === 'function') {
    addSub(
      chart.on('drawing:created', (event?: { id?: string }) => {
        if (event?.id) {
          session.handleCreated(event.id);
        }
      })
    );
    addSub(
      chart.on('drawing:edited', (event?: { id?: string }) => {
        if (event?.id) {
          session.handleEdited(event.id);
        }
      })
    );
    addSub(
      chart.on('drawing:removed', (event?: { id?: string }) => {
        if (event?.id) {
          session.handleRemoved(event.id);
        }
      })
    );
  }

  return {
    session,
    unsubscribe: () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      if (DRAWING_SESSIONS_BY_CHART.get(chart as object) === session) {
        DRAWING_SESSIONS_BY_CHART.delete(chart as object);
      }
    },
  };
}

/**
 * Removes all drawings on `chart` as a single composite undo/redo entry when
 * a `DrawingHistorySession` is attached, or removes directly otherwise.
 */
export function removeAllDrawingsWithHistory(
  chart: DrawingHistoryChartLike | null | undefined,
  fallbackSession?: DrawingHistorySession | null
): void {
  const drawingsApi = chart?.drawings;
  if (!drawingsApi) return;
  const ids = drawingsApi.all().map((d) => d.id);
  if (ids.length === 0) return;

  const executeRemove = () => {
    if (typeof drawingsApi.removeMany === 'function') {
      drawingsApi.removeMany(ids);
    } else {
      for (const id of ids) {
        drawingsApi.remove(id);
      }
    }
  };

  const session = getDrawingHistorySession(chart) ?? fallbackSession ?? null;
  if (session) {
    session.recordBatchRemove(ids, executeRemove);
  } else {
    executeRemove();
  }
}
