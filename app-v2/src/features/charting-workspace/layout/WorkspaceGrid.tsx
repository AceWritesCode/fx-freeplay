import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { LayoutType } from '../types/workspace';
import { resolveLayoutDefinition } from './tradingViewLayouts';

export interface WorkspaceGridProps {
  layoutType: LayoutType;
  layoutSizes?: Record<string, number[]>;
  onUpdateSizes?: (key: string, sizes: number[]) => void;
  isLayoutUnlocked?: boolean;
  renderSlot: (index: number) => React.ReactNode;
}

interface DragState {
  type: 'col' | 'row';
  index: number;
  isSnapped: boolean;
  origPct: number;
}

interface SplitterSegment {
  key: string;
  index: number;
  style: React.CSSProperties;
  origPct: number;
}

export const WorkspaceGrid: React.FC<WorkspaceGridProps> = ({
  layoutType,
  layoutSizes,
  onUpdateSizes,
  isLayoutUnlocked = false,
  renderSlot,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [maximizedSlotIndex, setMaximizedSlotIndex] = useState<number | null>(null);
  const [nearMaxBtnSlot, setNearMaxBtnSlot] = useState<number | null>(null);

  const handleCellPointerMove = useCallback((idx: number, e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    // Anchor proximity around the button's position in the top-right corner of the plot (left of price scale)
    const cx = rect.right - 84;
    const cy = rect.top + 18;
    const isNear = Math.hypot(e.clientX - cx, e.clientY - cy) <= 110;
    setNearMaxBtnSlot((prev) => {
      if (isNear) return idx;
      return prev === idx ? null : prev;
    });
  }, []);

  const handleCellPointerLeave = useCallback((idx: number) => {
    setNearMaxBtnSlot((prev) => (prev === idx ? null : prev));
  }, []);

  const def = resolveLayoutDefinition(layoutType);
  const isMultiLayout = def.cells.length > 1;
  const activeMaximizedIndex =
    isMultiLayout && maximizedSlotIndex !== null && maximizedSlotIndex < def.cells.length
      ? maximizedSlotIndex
      : null;

  useEffect(() => {
    if (maximizedSlotIndex !== null && (!isMultiLayout || maximizedSlotIndex >= def.cells.length)) {
      setMaximizedSlotIndex(null);
    }
  }, [isMultiLayout, def.cells.length, maximizedSlotIndex]);

  useEffect(() => {
    if (activeMaximizedIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], .vela-modal, .vela-dlg')) {
        return;
      }
      e.preventDefault();
      setMaximizedSlotIndex(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMaximizedIndex]);

  useEffect(() => {
    if (!isMultiLayout) return;
    const raf = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeMaximizedIndex, isMultiLayout]);

  const defaultColSizes = useMemo(() => Array<number>(def.cols).fill(100 / def.cols), [def.cols]);
  const defaultRowSizes = useMemo(() => Array<number>(def.rows).fill(100 / def.rows), [def.rows]);

  const colKey = `${def.id}_cols`;
  const rowKey = `${def.id}_rows`;

  const colSizes = useMemo(() => {
    const raw = layoutSizes?.[colKey];
    if (raw && Array.isArray(raw) && raw.length === def.cols && raw.every((n) => typeof n === 'number' && n > 0)) {
      const sum = raw.reduce((a, b) => a + b, 0);
      if (sum > 0) return raw.map((n) => (n / sum) * 100);
    }
    return defaultColSizes;
  }, [layoutSizes, colKey, def.cols, defaultColSizes]);

  const rowSizes = useMemo(() => {
    const raw = layoutSizes?.[rowKey];
    if (raw && Array.isArray(raw) && raw.length === def.rows && raw.every((n) => typeof n === 'number' && n > 0)) {
      const sum = raw.reduce((a, b) => a + b, 0);
      if (sum > 0) return raw.map((n) => (n / sum) * 100);
    }
    return defaultRowSizes;
  }, [layoutSizes, rowKey, def.rows, defaultRowSizes]);

  const getCellAt = useCallback(
    (c: number, r: number) => {
      return def.cells.find(
        (cell) =>
          cell.colStart <= c + 1 &&
          cell.colEnd >= c + 2 &&
          cell.rowStart <= r + 1 &&
          cell.rowEnd >= r + 2
      );
    },
    [def.cells]
  );

  // Compute vertical splitter segments (dividing column i and i + 1)
  const verticalSplitters = useMemo(() => {
    if (!isLayoutUnlocked || def.cols <= 1) return [];

    const segments: SplitterSegment[] = [];

    for (let i = 0; i < def.cols - 1; i++) {
      const origPct = ((i + 1) / def.cols) * 100;
      const leftPct = colSizes.slice(0, i + 1).reduce((a, b) => a + b, 0);

      let segStart: number | null = null;
      for (let r = 0; r < def.rows; r++) {
        const leftCell = getCellAt(i, r);
        const rightCell = getCellAt(i + 1, r);
        const hasBorder = Boolean(leftCell && rightCell && leftCell !== rightCell);

        if (hasBorder) {
          if (segStart === null) segStart = r;
        } else if (segStart !== null) {
          const topPct = rowSizes.slice(0, segStart).reduce((a, b) => a + b, 0);
          const heightPct = rowSizes.slice(segStart, r).reduce((a, b) => a + b, 0);
          segments.push({
            key: `v-${i}-${segStart}-${r - 1}`,
            index: i,
            origPct,
            style: {
              left: `${leftPct}%`,
              top: `${topPct}%`,
              height: `${heightPct}%`,
            },
          });
          segStart = null;
        }
      }

      if (segStart !== null) {
        const topPct = rowSizes.slice(0, segStart).reduce((a, b) => a + b, 0);
        const heightPct = rowSizes.slice(segStart, def.rows).reduce((a, b) => a + b, 0);
        segments.push({
          key: `v-${i}-${segStart}-${def.rows - 1}`,
          index: i,
          origPct,
          style: {
            left: `${leftPct}%`,
            top: `${topPct}%`,
            height: `${heightPct}%`,
          },
        });
      }
    }

    return segments;
  }, [isLayoutUnlocked, def.cols, def.rows, colSizes, rowSizes, getCellAt]);

  // Compute horizontal splitter segments (dividing row j and j + 1)
  const horizontalSplitters = useMemo(() => {
    if (!isLayoutUnlocked || def.rows <= 1) return [];

    const segments: SplitterSegment[] = [];

    for (let j = 0; j < def.rows - 1; j++) {
      const origPct = ((j + 1) / def.rows) * 100;
      const topPct = rowSizes.slice(0, j + 1).reduce((a, b) => a + b, 0);

      let segStart: number | null = null;
      for (let c = 0; c < def.cols; c++) {
        const topCell = getCellAt(c, j);
        const bottomCell = getCellAt(c, j + 1);
        const hasBorder = Boolean(topCell && bottomCell && topCell !== bottomCell);

        if (hasBorder) {
          if (segStart === null) segStart = c;
        } else if (segStart !== null) {
          const leftPct = colSizes.slice(0, segStart).reduce((a, b) => a + b, 0);
          const widthPct = colSizes.slice(segStart, c).reduce((a, b) => a + b, 0);
          segments.push({
            key: `h-${j}-${segStart}-${c - 1}`,
            index: j,
            origPct,
            style: {
              top: `${topPct}%`,
              left: `${leftPct}%`,
              width: `${widthPct}%`,
            },
          });
          segStart = null;
        }
      }

      if (segStart !== null) {
        const leftPct = colSizes.slice(0, segStart).reduce((a, b) => a + b, 0);
        const widthPct = colSizes.slice(segStart, def.cols).reduce((a, b) => a + b, 0);
        segments.push({
          key: `h-${j}-${segStart}-${def.cols - 1}`,
          index: j,
          origPct,
          style: {
            top: `${topPct}%`,
            left: `${leftPct}%`,
            width: `${widthPct}%`,
          },
        });
      }
    }

    return segments;
  }, [isLayoutUnlocked, def.cols, def.rows, colSizes, rowSizes, getCellAt]);

  const startColDrag = useCallback(
    (dividerIndex: number, e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const origPct = ((dividerIndex + 1) / def.cols) * 100;

      const prevCumPct = colSizes.slice(0, dividerIndex).reduce((a, b) => a + b, 0);
      const nextCumPct = colSizes.slice(0, dividerIndex + 2).reduce((a, b) => a + b, 0);
      const combinedShare = nextCumPct - prevCumPct;
      const minShare = Math.min(10, combinedShare * 0.2);

      const onPointerMove = (moveEv: PointerEvent) => {
        const rawPx = moveEv.clientX - rect.left;
        let rawPct = (rawPx / rect.width) * 100;

        // Weak snap threshold: ±2.5% of container width
        const SNAP_THRESHOLD = 2.5;
        let isSnapped = false;
        if (Math.abs(rawPct - origPct) < SNAP_THRESHOLD) {
          rawPct = origPct;
          isSnapped = true;
        }

        setDragState({ type: 'col', index: dividerIndex, isSnapped, origPct });

        let leftShare = rawPct - prevCumPct;
        let rightShare = combinedShare - leftShare;

        if (leftShare < minShare) {
          leftShare = minShare;
          rightShare = combinedShare - minShare;
        } else if (rightShare < minShare) {
          rightShare = minShare;
          leftShare = combinedShare - minShare;
        }

        const next = [...colSizes];
        next[dividerIndex] = Number(leftShare.toFixed(2));
        next[dividerIndex + 1] = Number(rightShare.toFixed(2));
        onUpdateSizes?.(colKey, next);
      };

      const onPointerUp = () => {
        setDragState(null);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      setDragState({ type: 'col', index: dividerIndex, isSnapped: false, origPct });
    },
    [def.cols, colSizes, colKey, onUpdateSizes]
  );

  const startRowDrag = useCallback(
    (dividerIndex: number, e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const origPct = ((dividerIndex + 1) / def.rows) * 100;

      const prevCumPct = rowSizes.slice(0, dividerIndex).reduce((a, b) => a + b, 0);
      const nextCumPct = rowSizes.slice(0, dividerIndex + 2).reduce((a, b) => a + b, 0);
      const combinedShare = nextCumPct - prevCumPct;
      const minShare = Math.min(10, combinedShare * 0.2);

      const onPointerMove = (moveEv: PointerEvent) => {
        const rawPx = moveEv.clientY - rect.top;
        let rawPct = (rawPx / rect.height) * 100;

        // Weak snap threshold: ±2.5% of container height
        const SNAP_THRESHOLD = 2.5;
        let isSnapped = false;
        if (Math.abs(rawPct - origPct) < SNAP_THRESHOLD) {
          rawPct = origPct;
          isSnapped = true;
        }

        setDragState({ type: 'row', index: dividerIndex, isSnapped, origPct });

        let topShare = rawPct - prevCumPct;
        let bottomShare = combinedShare - topShare;

        if (topShare < minShare) {
          topShare = minShare;
          bottomShare = combinedShare - minShare;
        } else if (bottomShare < minShare) {
          bottomShare = minShare;
          topShare = combinedShare - minShare;
        }

        const next = [...rowSizes];
        next[dividerIndex] = Number(topShare.toFixed(2));
        next[dividerIndex + 1] = Number(bottomShare.toFixed(2));
        onUpdateSizes?.(rowKey, next);
      };

      const onPointerUp = () => {
        setDragState(null);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      setDragState({ type: 'row', index: dividerIndex, isSnapped: false, origPct });
    },
    [def.rows, rowSizes, rowKey, onUpdateSizes]
  );

  const resetColDivider = useCallback(
    (dividerIndex: number) => {
      const next = [...colSizes];
      const combinedShare = (colSizes[dividerIndex] ?? 0) + (colSizes[dividerIndex + 1] ?? 0);
      next[dividerIndex] = combinedShare / 2;
      next[dividerIndex + 1] = combinedShare / 2;
      onUpdateSizes?.(colKey, next);
    },
    [colSizes, colKey, onUpdateSizes]
  );

  const resetRowDivider = useCallback(
    (dividerIndex: number) => {
      const next = [...rowSizes];
      const combinedShare = (rowSizes[dividerIndex] ?? 0) + (rowSizes[dividerIndex + 1] ?? 0);
      next[dividerIndex] = combinedShare / 2;
      next[dividerIndex + 1] = combinedShare / 2;
      onUpdateSizes?.(rowKey, next);
    },
    [rowSizes, rowKey, onUpdateSizes]
  );

  // Clean up any stray pointer listeners on unmount
  useEffect(() => {
    return () => {
      setDragState(null);
    };
  }, []);

  return (
    <div ref={containerRef} className="relative w-full h-full min-w-0 min-h-0 select-none">
      {/* Dynamic CSS Grid — unified root structure so slot 0 never unmounts on 1 <-> multi */}
      <div
        className={def.chartCount === 1
          ? 'w-full h-full grid min-w-0 min-h-0 bg-app-bg'
          : 'w-full h-full p-1.5 gap-1.5 grid min-w-0 min-h-0 bg-app-bg'}
        style={{
          gridTemplateColumns: colSizes.map((s) => `${s}fr`).join(' '),
          gridTemplateRows: rowSizes.map((s) => `${s}fr`).join(' '),
        }}
      >
        {def.cells.map((cell, idx) => {
          const isThisMaximized = activeMaximizedIndex === idx;
          const isHiddenByMaximize = activeMaximizedIndex !== null && !isThisMaximized;
          const isNearBtn = nearMaxBtnSlot === idx;
          return (
            <div
              key={idx}
              data-chart-slot-index={idx}
              className="fx-grid-cell relative min-w-0 min-h-0 w-full h-full overflow-hidden"
              style={{
                gridColumn: activeMaximizedIndex !== null ? '1 / -1' : `${cell.colStart} / ${cell.colEnd}`,
                gridRow: activeMaximizedIndex !== null ? '1 / -1' : `${cell.rowStart} / ${cell.rowEnd}`,
                zIndex: isThisMaximized ? 20 : undefined,
                visibility: isHiddenByMaximize ? 'hidden' : undefined,
                pointerEvents: isHiddenByMaximize ? 'none' : undefined,
              }}
              onPointerMove={isMultiLayout ? (e) => handleCellPointerMove(idx, e) : undefined}
              onPointerLeave={isMultiLayout ? () => handleCellPointerLeave(idx) : undefined}
            >
              {renderSlot(idx)}
              {isMultiLayout && (
                <button
                  type="button"
                  className={`fx-cell-max-btn${isThisMaximized ? ' fx-cell-max-on' : isNearBtn ? ' fx-cell-max-visible' : ''}`}
                  title={isThisMaximized ? 'Restore multi-chart layout' : 'Maximize chart'}
                  aria-label={isThisMaximized ? 'Restore multi-chart layout' : 'Maximize chart'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    setMaximizedSlotIndex((prev) => (prev === idx ? null : idx));
                  }}
                >
                  {isThisMaximized ? (
                    <Minimize2 className="w-3 h-3" strokeWidth={1.75} />
                  ) : (
                    <Maximize2 className="w-3 h-3" strokeWidth={1.75} />
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Interactive Resizable Splitter Overlays when layout is unlocked */}
      {isLayoutUnlocked && activeMaximizedIndex === null && (
        <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
          {/* Vertical Splitters */}
          {verticalSplitters.map(({ key, index, style }) => {
            const isDraggingThis = dragState?.type === 'col' && dragState.index === index;
            const isSnapped = isDraggingThis && dragState.isSnapped;

            return (
              <div
                key={key}
                style={style}
                onPointerDown={(e) => startColDrag(index, e)}
                onDoubleClick={() => resetColDivider(index)}
                title="Drag to resize column (Weakly snaps to original layout | Double-click to reset)"
                className="pointer-events-auto absolute -translate-x-1/2 w-3 group cursor-col-resize flex items-center justify-center transition-colors"
              >
                {/* Visual Guide Line */}
                <div
                  className={`w-[2px] h-full transition-all duration-75 ${
                    isSnapped
                      ? 'w-[2px] bg-sky-400/90 shadow-[0_0_8px_rgba(56,189,248,0.7)]'
                      : isDraggingThis
                      ? 'w-[2px] bg-indigo-400/80 shadow-[0_0_6px_rgba(129,140,248,0.6)]'
                      : 'bg-transparent group-hover:bg-indigo-400/60 group-hover:shadow-[0_0_6px_rgba(129,140,248,0.4)]'
                  }`}
                />
              </div>
            );
          })}

          {/* Horizontal Splitters */}
          {horizontalSplitters.map(({ key, index, style }) => {
            const isDraggingThis = dragState?.type === 'row' && dragState.index === index;
            const isSnapped = isDraggingThis && dragState.isSnapped;

            return (
              <div
                key={key}
                style={style}
                onPointerDown={(e) => startRowDrag(index, e)}
                onDoubleClick={() => resetRowDivider(index)}
                title="Drag to resize row (Weakly snaps to original layout | Double-click to reset)"
                className="pointer-events-auto absolute -translate-y-1/2 h-3 group cursor-row-resize flex items-center justify-center transition-colors"
              >
                {/* Visual Guide Line */}
                <div
                  className={`h-[2px] w-full transition-all duration-75 ${
                    isSnapped
                      ? 'h-[2px] bg-sky-400/90 shadow-[0_0_8px_rgba(56,189,248,0.7)]'
                      : isDraggingThis
                      ? 'h-[2px] bg-indigo-400/80 shadow-[0_0_6px_rgba(129,140,248,0.6)]'
                      : 'bg-transparent group-hover:bg-indigo-400/60 group-hover:shadow-[0_0_6px_rgba(129,140,248,0.4)]'
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
