import {
  ChartHistoryManager,
  createCompositeHistoryCommand,
  type ChartHistoryId,
  type HistoryCommand,
} from './chartHistoryManager.ts';

export type IndicatorValue = string | number | boolean;

export interface VelaIndicatorHandleLike {
  readonly id: string;
  readonly title?: string;
  readonly source?: string;
  readonly nativeType?: string;
  readonly visible?: boolean;
  inputValues?(): Record<string, IndicatorValue>;
  propValues?(): Record<string, IndicatorValue>;
  setInputs?(values: Record<string, IndicatorValue>): void;
  setProps?(values: Record<string, IndicatorValue>): void;
  setVisible?(visible: boolean): void;
  moveTo?(target: 'price' | { pane: string } | { newPane: Record<string, unknown> }): void;
  remove?(): void;
}

export interface VelaPaneInfoLike {
  readonly id: string;
  readonly indicators?: readonly string[];
}

export interface VelaPanesControlLike {
  list?(): readonly VelaPaneInfoLike[];
  move?(paneId: string, dir: 'up' | 'down'): unknown;
  moveIndicator?(id: string, target: 'price' | { pane: string } | { newPane: Record<string, unknown> }): unknown;
}

export interface IndicatorHistoryChartLike {
  indicators?(): readonly VelaIndicatorHandleLike[];
  addIndicator?(
    source: string,
    options?: {
      inputs?: Record<string, IndicatorValue>;
      props?: Record<string, IndicatorValue>;
      visible?: boolean;
      pane?: 'price' | string;
    }
  ): VelaIndicatorHandleLike | null;
  addNativeIndicator?(
    type: string,
    options?: {
      inputs?: Record<string, IndicatorValue>;
    }
  ): VelaIndicatorHandleLike | null;
  panes?: VelaPanesControlLike;
  on?(event: string, listener: (payload: any) => void): (() => void) | void;
}

export interface IndicatorSnapshot {
  readonly id: string;
  readonly title: string;
  readonly nativeType?: string;
  readonly source?: string;
  readonly inputs: Record<string, IndicatorValue>;
  readonly props: Record<string, IndicatorValue>;
  readonly visible: boolean;
  readonly paneId: string;
}

function cloneRecord<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

let indCmdCounter = 0;
function makeIndCmdId(prefix: string): string {
  indCmdCounter += 1;
  return `${prefix}-${Date.now()}-${indCmdCounter}`;
}

const INDICATOR_SESSIONS_BY_CHART = new WeakMap<object, IndicatorHistorySession>();

export function getIndicatorHistorySession(chart: unknown): IndicatorHistorySession | null {
  if (!chart || typeof chart !== 'object') return null;
  return INDICATOR_SESSIONS_BY_CHART.get(chart) ?? null;
}

/**
 * Per-chart bridge connecting Vela indicator & pane events to `ChartHistoryManager`.
 * Works identically for both custom-layout charts and `vela_native` workspace cells.
 */
export class IndicatorHistorySession {
  private readonly chartId: ChartHistoryId;
  private readonly chart: IndicatorHistoryChartLike;
  private readonly history: ChartHistoryManager;
  private readonly snapshots = new Map<string, IndicatorSnapshot>();
  private readonly idAliases = new Map<string, string>();
  private batchSuppressDepth = 0;

  constructor(params: {
    chartId: ChartHistoryId;
    chart: IndicatorHistoryChartLike;
    history: ChartHistoryManager;
  }) {
    this.chartId = params.chartId;
    this.chart = params.chart;
    this.history = params.history;
    this.syncFromChart();
  }

  private resolvePaneIdForIndicator(indicatorId: string): string {
    const panes = this.chart.panes?.list?.() ?? [];
    for (const p of panes) {
      if (Array.isArray(p.indicators) && p.indicators.includes(indicatorId)) {
        return p.id;
      }
    }
    return 'price';
  }

  private captureHandleSnapshot(handle: VelaIndicatorHandleLike): IndicatorSnapshot {
    return {
      id: handle.id,
      title: handle.title ?? handle.nativeType ?? 'Indicator',
      nativeType: handle.nativeType,
      source: handle.source,
      inputs: cloneRecord(handle.inputValues?.() ?? {}),
      props: cloneRecord(handle.propValues?.() ?? {}),
      visible: handle.visible !== false,
      paneId: this.resolvePaneIdForIndicator(handle.id),
    };
  }

  public syncFromChart(): void {
    this.snapshots.clear();
    const list = this.chart.indicators?.() ?? [];
    for (const h of list) {
      this.snapshots.set(h.id, this.captureHandleSnapshot(h));
    }
  }

  public resolveLiveId(id: string): string {
    let cur = id;
    const visited = new Set<string>();
    while (this.idAliases.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = this.idAliases.get(cur)!;
    }
    return cur;
  }

  private findLiveHandle(id: string): VelaIndicatorHandleLike | undefined {
    const liveId = this.resolveLiveId(id);
    const list = this.chart.indicators?.() ?? [];
    return list.find((h) => h.id === liveId);
  }

  private restoreIndicator(snapshot: IndicatorSnapshot): string {
    let created: VelaIndicatorHandleLike | null | undefined = null;

    if (snapshot.nativeType && typeof this.chart.addNativeIndicator === 'function') {
      created = this.chart.addNativeIndicator(snapshot.nativeType, {
        inputs: cloneRecord(snapshot.inputs),
      });
      if (created) {
        if (Object.keys(snapshot.props).length > 0) {
          created.setProps?.(cloneRecord(snapshot.props));
        }
        if (snapshot.paneId && snapshot.paneId !== 'price') {
          const panes = this.chart.panes?.list?.() ?? [];
          const hasPane = panes.some((p) => p.id === snapshot.paneId);
          if (hasPane) {
            created.moveTo?.({ pane: snapshot.paneId });
          }
        }
        if (!snapshot.visible) {
          created.setVisible?.(false);
        }
      }
    } else if (snapshot.source && typeof this.chart.addIndicator === 'function') {
      const panes = this.chart.panes?.list?.() ?? [];
      const paneTarget =
        snapshot.paneId === 'price' || panes.some((p) => p.id === snapshot.paneId)
          ? snapshot.paneId
          : undefined;
      created = this.chart.addIndicator(snapshot.source, {
        inputs: cloneRecord(snapshot.inputs),
        props: cloneRecord(snapshot.props),
        visible: snapshot.visible,
        pane: paneTarget,
      });
    }

    const newId = created?.id ?? snapshot.id;
    if (newId !== snapshot.id) {
      this.idAliases.set(snapshot.id, newId);
    }

    const liveHandle = created ?? this.findLiveHandle(newId);
    this.snapshots.set(
      newId,
      liveHandle ? this.captureHandleSnapshot(liveHandle) : { ...cloneRecord(snapshot), id: newId }
    );
    return newId;
  }

  private removeIndicatorById(id: string): void {
    const handle = this.findLiveHandle(id);
    if (handle) {
      const liveId = handle.id;
      handle.remove?.();
      this.snapshots.delete(liveId);
    }
  }

  private makeAddCommand(snapshot: IndicatorSnapshot): HistoryCommand {
    let trackedId = snapshot.id;
    const saved = cloneRecord(snapshot);
    return {
      id: makeIndCmdId('ind-add'),
      chartId: this.chartId,
      category: 'indicator',
      label: `Add ${snapshot.title}`,
      timestamp: Date.now(),
      undo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.removeIndicatorById(trackedId);
        });
      },
      redo: () => {
        this.history.runSuppressed(this.chartId, () => {
          trackedId = this.restoreIndicator(saved);
        });
      },
    };
  }

  private makeRemoveCommand(snapshot: IndicatorSnapshot): HistoryCommand {
    let trackedId = snapshot.id;
    const saved = cloneRecord(snapshot);
    return {
      id: makeIndCmdId('ind-remove'),
      chartId: this.chartId,
      category: 'indicator',
      label: `Remove ${snapshot.title}`,
      timestamp: Date.now(),
      undo: () => {
        this.history.runSuppressed(this.chartId, () => {
          trackedId = this.restoreIndicator(saved);
        });
      },
      redo: () => {
        this.history.runSuppressed(this.chartId, () => {
          this.removeIndicatorById(trackedId);
        });
      },
    };
  }

  private isSuppressed(): boolean {
    return this.batchSuppressDepth > 0 || this.history.isApplyingHistory(this.chartId);
  }

  public handleAdded(id: string): void {
    const list = this.chart.indicators?.() ?? [];
    const handle = list.find((h) => h.id === id);
    if (!handle) return;
    const snap = this.captureHandleSnapshot(handle);
    this.snapshots.set(id, snap);

    if (this.isSuppressed()) return;
    this.history.record(this.chartId, this.makeAddCommand(snap), { source: 'user' });
  }

  public handleRemoved(id: string): void {
    const before = this.snapshots.get(id);
    this.snapshots.delete(id);

    if (this.isSuppressed() || !before) return;
    this.history.record(this.chartId, this.makeRemoveCommand(before), { source: 'user' });
  }

  public handleInputsChanged(id: string): void {
    const handle = (this.chart.indicators?.() ?? []).find((h) => h.id === id);
    if (!handle) return;

    const before = this.snapshots.get(id);
    const after = this.captureHandleSnapshot(handle);
    this.snapshots.set(id, after);

    if (this.isSuppressed() || !before) return;
    const unchanged =
      JSON.stringify(before.inputs) === JSON.stringify(after.inputs) &&
      JSON.stringify(before.props) === JSON.stringify(after.props);
    if (unchanged) return;

    const beforeInputs = cloneRecord(before.inputs);
    const beforeProps = cloneRecord(before.props);
    const afterInputs = cloneRecord(after.inputs);
    const afterProps = cloneRecord(after.props);

    this.history.record(
      this.chartId,
      {
        id: makeIndCmdId('ind-inputs'),
        chartId: this.chartId,
        category: 'indicator',
        label: `Edit ${after.title}`,
        timestamp: Date.now(),
        undo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            if (!live) return;
            live.setInputs?.(cloneRecord(beforeInputs));
            if (Object.keys(beforeProps).length > 0) {
              live.setProps?.(cloneRecord(beforeProps));
            }
            this.snapshots.set(live.id, this.captureHandleSnapshot(live));
          });
        },
        redo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            if (!live) return;
            live.setInputs?.(cloneRecord(afterInputs));
            if (Object.keys(afterProps).length > 0) {
              live.setProps?.(cloneRecord(afterProps));
            }
            this.snapshots.set(live.id, this.captureHandleSnapshot(live));
          });
        },
      },
      { source: 'user' }
    );
  }

  public handleVisibilityChanged(id: string, visible: boolean): void {
    const before = this.snapshots.get(id);
    const handle = (this.chart.indicators?.() ?? []).find((h) => h.id === id);
    const prevVisible = before ? before.visible : !visible;

    if (handle) {
      this.snapshots.set(id, { ...this.captureHandleSnapshot(handle), visible });
    } else if (before) {
      this.snapshots.set(id, { ...before, visible });
    }

    if (this.isSuppressed() || prevVisible === visible) return;

    this.history.record(
      this.chartId,
      {
        id: makeIndCmdId('ind-vis'),
        chartId: this.chartId,
        category: 'indicator',
        label: `${visible ? 'Show' : 'Hide'} ${before?.title ?? 'Indicator'}`,
        timestamp: Date.now(),
        undo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            live?.setVisible?.(prevVisible);
            if (live) this.snapshots.set(live.id, { ...this.captureHandleSnapshot(live), visible: prevVisible });
          });
        },
        redo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            live?.setVisible?.(visible);
            if (live) this.snapshots.set(live.id, { ...this.captureHandleSnapshot(live), visible });
          });
        },
      },
      { source: 'user' }
    );
  }

  public handleIndicatorMoved(id: string, targetPaneId: string): void {
    const before = this.snapshots.get(id);
    const prevPaneId = before?.paneId ?? 'price';
    if (before) {
      this.snapshots.set(id, { ...before, paneId: targetPaneId });
    }

    if (this.isSuppressed() || !before || prevPaneId === targetPaneId) return;

    this.history.record(
      this.chartId,
      {
        id: makeIndCmdId('ind-move'),
        chartId: this.chartId,
        category: 'indicator',
        label: `Move ${before.title}`,
        timestamp: Date.now(),
        undo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            if (!live) return;
            const target = prevPaneId === 'price' ? 'price' : { pane: prevPaneId };
            live.moveTo?.(target);
            const cur = this.snapshots.get(live.id);
            if (cur) this.snapshots.set(live.id, { ...cur, paneId: prevPaneId });
          });
        },
        redo: () => {
          this.history.runSuppressed(this.chartId, () => {
            const live = this.findLiveHandle(id);
            if (!live) return;
            const target = targetPaneId === 'price' ? 'price' : { pane: targetPaneId };
            live.moveTo?.(target);
            const cur = this.snapshots.get(live.id);
            if (cur) this.snapshots.set(live.id, { ...cur, paneId: targetPaneId });
          });
        },
      },
      { source: 'user' }
    );
  }

  public handlePaneMoved(paneId: string, dir: 'up' | 'down'): void {
    if (this.isSuppressed()) return;
    const inverseDir: 'up' | 'down' = dir === 'up' ? 'down' : 'up';

    this.history.record(
      this.chartId,
      {
        id: makeIndCmdId('pane-move'),
        chartId: this.chartId,
        category: 'indicator',
        label: `Reorder pane ${dir}`,
        timestamp: Date.now(),
        undo: () => {
          this.history.runSuppressed(this.chartId, () => {
            this.chart.panes?.move?.(paneId, inverseDir);
          });
        },
        redo: () => {
          this.history.runSuppressed(this.chartId, () => {
            this.chart.panes?.move?.(paneId, dir);
          });
        },
      },
      { source: 'user' }
    );
  }

  public recordBatchRemoveAll(): void {
    const liveList = [...(this.chart.indicators?.() ?? [])];
    if (liveList.length === 0) return;

    const snapshotsToRemove = liveList.map((h) =>
      cloneRecord(this.snapshots.get(h.id) ?? this.captureHandleSnapshot(h))
    );

    this.batchSuppressDepth += 1;
    try {
      for (const h of liveList) {
        h.remove?.();
        this.snapshots.delete(h.id);
      }
    } finally {
      this.batchSuppressDepth -= 1;
    }

    if (snapshotsToRemove.length === 0 || this.history.isApplyingHistory(this.chartId)) {
      return;
    }

    const commands = snapshotsToRemove.map((snap) => this.makeRemoveCommand(snap));
    const composite = createCompositeHistoryCommand({
      id: makeIndCmdId('ind-batch-remove'),
      chartId: this.chartId,
      label: `Remove ${commands.length} indicator(s)`,
      commands,
    });
    this.history.record(this.chartId, composite, { source: 'user' });
  }
}

/**
 * Shared attachment helper for both custom-layout charts (`slot:<id>`) and
 * `vela_native` workspace cells (`cell:<id>`).
 */
export function attachIndicatorHistory(
  chart: IndicatorHistoryChartLike,
  chartId: ChartHistoryId,
  history: ChartHistoryManager
): { session: IndicatorHistorySession; unsubscribe: () => void } {
  const session = new IndicatorHistorySession({ chartId, chart, history });
  INDICATOR_SESSIONS_BY_CHART.set(chart as object, session);

  const unsubs: Array<() => void> = [];
  if (typeof chart.on === 'function') {
    const addSub = (u: (() => void) | void) => {
      if (typeof u === 'function') unsubs.push(u);
    };
    addSub(chart.on('indicator:added', (ev: { id: string }) => ev?.id && session.handleAdded(ev.id)));
    addSub(chart.on('indicator:removed', (ev: { id: string }) => ev?.id && session.handleRemoved(ev.id)));
    addSub(chart.on('indicator:inputs', (ev: { id: string }) => ev?.id && session.handleInputsChanged(ev.id)));
    addSub(
      chart.on('indicator:visibility', (ev: { id: string; visible: boolean }) => {
        if (ev?.id) session.handleVisibilityChanged(ev.id, Boolean(ev.visible));
      })
    );
    addSub(
      chart.on('indicator:moved', (ev: { id: string; paneId: string }) => {
        if (ev?.id && ev?.paneId) session.handleIndicatorMoved(ev.id, ev.paneId);
      })
    );
    addSub(
      chart.on('pane:moved', (ev: { paneId: string; dir: 'up' | 'down' }) => {
        if (ev?.paneId && ev?.dir) session.handlePaneMoved(ev.paneId, ev.dir);
      })
    );
  }

  return {
    session,
    unsubscribe: () => {
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // ignore
        }
      }
      if (INDICATOR_SESSIONS_BY_CHART.get(chart as object) === session) {
        INDICATOR_SESSIONS_BY_CHART.delete(chart as object);
      }
    },
  };
}

/**
 * Removes all indicators on `chart` as a single composite undo/redo entry when
 * an `IndicatorHistorySession` is attached, or removes directly otherwise.
 */
export function removeAllIndicatorsWithHistory(chart: IndicatorHistoryChartLike | null | undefined): void {
  if (!chart) return;
  const session = getIndicatorHistorySession(chart);
  if (session) {
    session.recordBatchRemoveAll();
    return;
  }
  const list = [...(chart.indicators?.() ?? [])];
  for (const ind of list) {
    ind.remove?.();
  }
}
