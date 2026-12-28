import {
  drawingsRepository,
  isValidDrawingsDoc,
  type DrawingsRepository,
} from '../../../persistence/drawingsRepository.ts';
import {
  attachDrawingTemplatesSync,
  type DrawingTemplatesChartLike,
  type DrawingTemplatesControlLike,
} from './drawingTemplatesBridge.ts';

export interface DrawingPersistenceControlLike extends DrawingTemplatesControlLike {
  toJSON(): unknown;
  fromJSON(doc: unknown): void;
}

export interface DrawingPersistenceChartLike {
  drawings?: DrawingPersistenceControlLike;
  on?(event: string, listener: (payload: any) => void): (() => void) | void;
}

export type DrawingPersistenceRepositoryLike = Pick<
  DrawingsRepository,
  'getDrawings' | 'saveDrawings' | 'flush'
>;

export interface DrawingPersistenceOptions {
  /** Returns the current canonical symbol displayed by the chart. */
  getSymbol: () => string;
  /** Storage slot index (default 0 so drawings follow the symbol across timeframes/layouts). */
  slotIndex?: number;
  /** Repository override for tests. */
  repository?: DrawingPersistenceRepositoryLike;
  /** Skip saving when an external sync operation is mutating this chart. */
  shouldIgnoreEvent?: () => boolean;
  /** Called immediately after a saved drawings document is restored onto the chart. */
  onRestored?: (symbol: string) => void;
}

const EMPTY_DRAWINGS_DOC = { version: 1, drawings: [] as unknown[] };

function normalizeSymbol(raw: string | null | undefined): string {
  return (raw || '').trim().toUpperCase();
}

/**
 * Attaches persistent per-symbol drawing storage to a Vela chart instance.
 *
 * - Restores saved drawings for the active symbol on mount and on symbol change.
 * - Ignores timeframe-only `market:changed` events so drawings stay across timeframes.
 * - Debounce-saves on `drawing:created`, `drawing:edited`, and `drawing:removed`.
 * - Flushes pending writes on `beforeunload` and on returned cleanup() BEFORE chart destroy
 *   so closing the app or tearing down the workspace can never wipe saved drawings.
 */
export function attachDrawingPersistence(
  chart: DrawingPersistenceChartLike,
  options: DrawingPersistenceOptions
): () => void {
  const repo = options.repository ?? drawingsRepository;
  const slotIndex =
    typeof options.slotIndex === 'number' && Number.isFinite(options.slotIndex) && options.slotIndex >= 0
      ? options.slotIndex
      : 0;

  let currentSymbol = '';
  let restoredForSymbol: string | null = null;
  let restoreSeq = 0;
  let suppressSave = true;
  let disposed = false;

  const saveCurrent = () => {
    if (disposed || suppressSave) return;
    if (options.shouldIgnoreEvent?.()) return;
    if (!currentSymbol || restoredForSymbol !== currentSymbol) return;
    if (!chart.drawings || typeof chart.drawings.toJSON !== 'function') return;

    try {
      const doc = chart.drawings.toJSON();
      if (!isValidDrawingsDoc(doc)) return;
      void repo.saveDrawings(currentSymbol, slotIndex, doc);
    } catch (err) {
      console.warn(
        `[DrawingPersistence] Failed to serialize drawings for "${currentSymbol}":`,
        err
      );
    }
  };

  const loadForSymbol = async (
    rawSymbol: string | null | undefined,
    params: { clearIfMissing: boolean }
  ): Promise<void> => {
    if (disposed) return;
    const nextSymbol = normalizeSymbol(rawSymbol);

    if (!nextSymbol) {
      currentSymbol = '';
      restoredForSymbol = null;
      suppressSave = true;
      return;
    }

    // Ignore timeframe-only market updates or duplicate calls for the same loaded symbol.
    if (nextSymbol === currentSymbol && restoredForSymbol === nextSymbol) {
      return;
    }

    if (currentSymbol && restoredForSymbol === currentSymbol && currentSymbol !== nextSymbol) {
      void repo.flush();
    }

    const seq = ++restoreSeq;
    currentSymbol = nextSymbol;
    restoredForSymbol = null;
    suppressSave = true;

    try {
      const saved = await repo.getDrawings(nextSymbol, slotIndex);
      if (disposed || seq !== restoreSeq) return;

      if (chart.drawings && typeof chart.drawings.fromJSON === 'function') {
        if (isValidDrawingsDoc(saved)) {
          chart.drawings.fromJSON(saved);
          options.onRestored?.(nextSymbol);
        } else if (params.clearIfMissing) {
          chart.drawings.fromJSON({ ...EMPTY_DRAWINGS_DOC, drawings: [] });
          options.onRestored?.(nextSymbol);
        }
      }
    } catch (err) {
      console.warn(
        `[DrawingPersistence] Failed to restore drawings for "${nextSymbol}":`,
        err
      );
    } finally {
      if (!disposed && seq === restoreSeq) {
        restoredForSymbol = nextSymbol;
        suppressSave = false;
      }
    }
  };

  const unsubs: Array<() => void> = [];
  const addSub = (u: (() => void) | void) => {
    if (typeof u === 'function') {
      unsubs.push(u);
    }
  };

  addSub(attachDrawingTemplatesSync(chart as DrawingTemplatesChartLike));

  if (typeof chart.on === 'function') {
    addSub(chart.on('drawing:created', saveCurrent));
    addSub(chart.on('drawing:edited', saveCurrent));
    addSub(chart.on('drawing:removed', saveCurrent));
    addSub(
      chart.on('market:changed', (payload?: { symbol?: string }) => {
        if (disposed) return;
        const nextSym = normalizeSymbol(payload?.symbol ?? options.getSymbol());
        if (!nextSym || nextSym === currentSymbol) return;
        void loadForSymbol(nextSym, { clearIfMissing: true });
      })
    );
  }

  const onBeforeUnload = () => {
    void repo.flush();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', onBeforeUnload);
  }

  // Kick off initial restore for whatever symbol is currently loaded on the chart.
  const initialSymbol = normalizeSymbol(options.getSymbol());
  if (initialSymbol) {
    void loadForSymbol(initialSymbol, { clearIfMissing: false });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    suppressSave = true;

    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', onBeforeUnload);
    }

    for (const unsub of unsubs) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubs.length = 0;

    void repo.flush();
  };
}
