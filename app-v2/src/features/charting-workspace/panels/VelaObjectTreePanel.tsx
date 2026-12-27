import React, { useEffect, useState } from 'react';
import { Code2, Eye, EyeOff, Layers, Lock, Settings2, Unlock } from 'lucide-react';
import type { IndicatorHandle } from '@luxalgo/vela';
import { DeleteAllDrawingsIcon, DrawingGroupIcon } from '../components/ToolIcons';
import type { VelaChartInstanceLike } from '../vela/velaChartController.ts';
import { VELA_DRAWING_TOOLS } from '../state/workspaceDefaults';
import type { DrawingToolItem, ObjectTreeSubTab } from '../types/workspace';
import { VelaDataWindow } from './VelaDataWindow';
import { persistChartIndicators, type IndicatorChartLike } from '../../pine-script/indicatorBridge';

interface VelaObjectTreePanelProps {
  activeSubTab: ObjectTreeSubTab;
  onSelectSubTab: (tab: ObjectTreeSubTab) => void;
  activeSymbol: string | null;
  activeTimeframe: string;
  timezone: string;
  chart?: VelaChartInstanceLike | null;
  digits?: number;
  totalBars?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
  chartKey?: string;
  onOpenIndicatorSettings?: (handle: IndicatorHandle) => void;
  onEditIndicatorCode?: (handle: IndicatorHandle) => void;
}

interface ObjectTreeDrawingRow {
  id: string;
  type: string;
  group: DrawingToolItem['group'];
  label: string;
  hidden: boolean;
  locked: boolean;
}

function resolveDrawingMeta(type: string): { label: string; group: DrawingToolItem['group'] } {
  const match = VELA_DRAWING_TOOLS.find((t) => t.id === type);
  if (match) return { label: match.name, group: match.group };
  return {
    label: type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Drawing',
    group: 'lines',
  };
}

function readDrawingRows(chart: VelaChartInstanceLike | null | undefined): ObjectTreeDrawingRow[] {
  const drawingsApi = chart?.drawings;
  if (!drawingsApi?.all) return [];
  try {
    return drawingsApi.all().map((item) => {
      const meta = resolveDrawingMeta(item.type);
      return {
        id: item.id,
        type: item.type,
        group: meta.group,
        label: meta.label,
        hidden: !item.visible,
        locked: Boolean(item.locked),
      };
    });
  } catch {
    return [];
  }
}

export const VelaObjectTreePanel: React.FC<VelaObjectTreePanelProps> = ({
  activeSubTab,
  onSelectSubTab,
  activeSymbol,
  activeTimeframe,
  timezone,
  chart = null,
  digits,
  totalBars,
  rangeStartMs,
  rangeEndMs,
  chartKey = '',
  onOpenIndicatorSettings,
  onEditIndicatorCode,
}) => {
  const [drawings, setDrawings] = useState<ObjectTreeDrawingRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [indicatorHandles, setIndicatorHandles] = useState<IndicatorHandle[]>([]);

  useEffect(() => {
    const indChart = chart as unknown as IndicatorChartLike | null;
    if (!indChart?.indicators) {
      setIndicatorHandles([]);
      return;
    }
    const syncInds = () => {
      try {
        setIndicatorHandles([...(indChart.indicators?.() ?? [])]);
      } catch {
        setIndicatorHandles([]);
      }
    };
    syncInds();
    const unsubs: Array<(() => void) | undefined> = [];
    if (indChart.on) {
      for (const evt of ['indicator:added', 'indicator:removed', 'indicator:visibility', 'indicator:moved']) {
        try {
          const u = indChart.on(evt, syncInds);
          if (typeof u === 'function') unsubs.push(u);
        } catch {
          /* ignore */
        }
      }
    }
    return () => {
      for (const u of unsubs) {
        try {
          u?.();
        } catch {
          /* ignore */
        }
      }
    };
  }, [chart]);

  useEffect(() => {
    if (!chart?.drawings) {
      const clearTimer = setTimeout(() => {
        setDrawings([]);
        setSelectedIds([]);
      }, 0);
      return () => clearTimeout(clearTimer);
    }

    const syncRows = () => {
      const rows = readDrawingRows(chart);
      setDrawings(rows);
      setSelectedIds((prev) => prev.filter((id) => rows.some((r) => r.id === id)));
    };

    const initialTimer = setTimeout(() => {
      syncRows();
      const currentSelected = (chart.drawings as any)?.ctrl?.selectedIds;
      if (Array.isArray(currentSelected) && currentSelected.length > 0) {
        setSelectedIds(currentSelected);
      }
    }, 0);
    const unsubs: Array<(() => void) | undefined> = [];

    if (chart.on) {
      for (const evt of ['drawing:created', 'drawing:removed', 'drawing:edited'] as const) {
        try {
          unsubs.push(
            chart.on(evt, () => {
              syncRows();
            })
          );
        } catch {
          /* ignore unsupported event name */
        }
      }

      try {
        const offSelected = chart.on('drawing:selected', (e: { id: string | null; ids?: string[] }) => {
          const nextIds = Array.isArray(e?.ids) ? e.ids : (e?.id ? [e.id] : []);
          setSelectedIds((prev) => {
            if (prev.length === nextIds.length && prev.every((id, idx) => id === nextIds[idx])) {
              return prev;
            }
            return nextIds;
          });
        });
        unsubs.push(offSelected);
      } catch {
        /* ignore unsupported event name */
      }
    }

    try {
      const store = (chart.drawings as any)?.ctrl?.store;
      if (typeof store?.onChange === 'function') {
        const offStore = store.onChange(() => {
          syncRows();
        });
        if (typeof offStore === 'function') {
          unsubs.push(offStore);
        }
      }
    } catch {
      /* ignore store subscription error */
    }

    return () => {
      clearTimeout(initialTimer);
      for (const unsub of unsubs) {
        try {
          unsub?.();
        } catch {
          /* ignore cleanup failure */
        }
      }
    };
  }, [chart]);

  const handleToggleSelect = (e: React.MouseEvent, row: ObjectTreeDrawingRow) => {
    const nextSelected =
      e.ctrlKey || e.metaKey
        ? selectedIds.includes(row.id)
          ? selectedIds.filter((id) => id !== row.id)
          : [...selectedIds, row.id]
        : [row.id];
    setSelectedIds(nextSelected);
    try {
      chart?.drawings?.select?.(nextSelected);
    } catch {
      /* ignore */
    }
  };

  const handleToggleVisible = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.show(row.id, row.hidden);
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleToggleLocked = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.lock(row.id, !row.locked);
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleRemove = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.remove(row.id);
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleLockSelected = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedRows = drawings.filter((d) => selectedIds.includes(d.id));
    const shouldLock = selectedRows.some((d) => !d.locked);
    try {
      for (const id of selectedIds) {
        chart.drawings.lock(id, shouldLock);
      }
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleHideSelected = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedRows = drawings.filter((d) => selectedIds.includes(d.id));
    const shouldHide = selectedRows.some((d) => !d.hidden);
    try {
      for (const id of selectedIds) {
        chart.drawings.show(id, !shouldHide);
      }
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    try {
      chart.drawings.removeMany(selectedIds);
      setSelectedIds([]);
      setDrawings(readDrawingRows(chart));
    } catch {
      /* ignore */
    }
  };

  const handleContainerClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      setSelectedIds([]);
      try {
        chart?.drawings?.select?.([]);
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-surface select-none">
      {/* ── Top Tabs (Object Tree / Data Window) ── */}
      <div className="p-2 border-b border-border-def flex-shrink-0">
        <div className="flex bg-surface-elevated/40 p-0.5 rounded-lg border border-border-sub/30">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'objects'}
            onClick={() => onSelectSubTab('objects')}
            className={`flex-1 text-center py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
              activeSubTab === 'objects'
                ? 'bg-surface-elevated text-txt-primary shadow-sm'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            Object tree
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'dataWindow'}
            onClick={() => onSelectSubTab('dataWindow')}
            className={`flex-1 text-center py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
              activeSubTab === 'dataWindow'
                ? 'bg-surface-elevated text-txt-primary shadow-sm'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            Data window
          </button>
        </div>
      </div>

      {activeSubTab === 'objects' ? (
        <div className="flex-1 flex flex-col h-full overflow-hidden">
          {drawings.length > 0 && (
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-sub bg-surface flex-shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={selectedIds.length === 0}
                  onClick={handleLockSelected}
                  title="Toggle Lock selected"
                  className="w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-txt-secondary hover:text-txt-primary hover:bg-surface-hover disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-txt-secondary disabled:cursor-not-allowed transition-all select-none cursor-pointer"
                >
                  <Lock className="w-4 h-4 text-current" />
                </button>
                <button
                  type="button"
                  disabled={selectedIds.length === 0}
                  onClick={handleHideSelected}
                  title="Toggle Hide/Show selected"
                  className="w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-txt-secondary hover:text-txt-primary hover:bg-surface-hover disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-txt-secondary disabled:cursor-not-allowed transition-all select-none cursor-pointer"
                >
                  <Eye className="w-4 h-4 text-current" />
                </button>
                <button
                  type="button"
                  disabled={selectedIds.length === 0}
                  onClick={handleDeleteSelected}
                  title="Delete selected"
                  className="w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-txt-secondary hover:text-status-error hover:bg-status-error/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-txt-secondary disabled:cursor-not-allowed transition-all select-none cursor-pointer"
                >
                  <DeleteAllDrawingsIcon className="w-4 h-4 text-current" />
                </button>
              </div>
            </div>
          )}

          <div
            className="flex-1 overflow-y-auto px-1 py-1.5 space-y-1"
            onClick={handleContainerClick}
          >
            {indicatorHandles.length > 0 && (
              <div className="mb-2 pb-2 border-b border-border-sub/60 space-y-1">
                <div className="px-2.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
                  Indicators ({indicatorHandles.length})
                </div>
                {indicatorHandles.map((ind) => {
                  const isHidden = ind.visible === false;
                  const isPine = Boolean(ind.source);
                  return (
                    <div
                      key={ind.id}
                      className="group flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-surface-hover text-txt-secondary transition-colors"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Code2
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isPine ? 'text-accent' : 'text-txt-muted'
                          }`}
                        />
                        <span
                          className={`truncate text-[11px] font-medium ${
                            isHidden ? 'line-through opacity-50' : 'text-txt-primary'
                          }`}
                        >
                          {ind.title || ind.nativeType || 'Indicator'}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          title={isHidden ? 'Show indicator' : 'Hide indicator'}
                          onClick={(e) => {
                            e.stopPropagation();
                            ind.setVisible?.(isHidden);
                            setIndicatorHandles((prev) => [...prev]);
                            if (chartKey) persistChartIndicators(chartKey, chart);
                          }}
                          className={`p-1 rounded transition-colors cursor-pointer ${
                            isHidden
                              ? 'text-txt-muted hover:text-txt-primary opacity-100'
                              : 'text-txt-muted hover:text-txt-primary opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          {isHidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        </button>
                        {isPine && onEditIndicatorCode && (
                          <button
                            type="button"
                            title="Edit source in Pine Editor"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditIndicatorCode(ind);
                            }}
                            className="p-1 rounded text-txt-muted hover:text-accent opacity-0 group-hover:opacity-100 transition-colors cursor-pointer"
                          >
                            <Code2 className="w-3 h-3" />
                          </button>
                        )}
                        {onOpenIndicatorSettings && (
                          <button
                            type="button"
                            title="Indicator settings"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenIndicatorSettings(ind);
                            }}
                            className="p-1 rounded text-txt-muted hover:text-txt-primary opacity-0 group-hover:opacity-100 transition-colors cursor-pointer"
                          >
                            <Settings2 className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          title="Remove indicator"
                          onClick={(e) => {
                            e.stopPropagation();
                            ind.remove?.();
                            setIndicatorHandles((prev) => prev.filter((x) => x.id !== ind.id));
                            if (chartKey) persistChartIndicators(chartKey, chart);
                          }}
                          className="p-1 rounded text-txt-muted hover:text-status-error hover:bg-status-error/10 opacity-0 group-hover:opacity-100 transition-colors cursor-pointer"
                        >
                          <DeleteAllDrawingsIcon className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {drawings.length === 0 && indicatorHandles.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center text-txt-muted px-6">
                <Layers className="w-8 h-8 text-txt-muted mb-2 opacity-50" />
                <p className="text-[11px] leading-relaxed">No indicators or drawings on the chart.</p>
              </div>
            ) : drawings.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-txt-muted">
                No drawings on the chart.
              </div>
            ) : (
              drawings.map((row) => {
                const isSelected = selectedIds.includes(row.id);
                return (
                  <div
                    key={row.id}
                    data-object-tree-item={row.id}
                    onClick={(e) => handleToggleSelect(e, row)}
                    className={`group relative flex items-center justify-between border cursor-pointer transition-all px-2.5 py-1.5 rounded-lg ${
                      isSelected
                        ? 'bg-accent-muted border-accent/30 text-txt-primary'
                        : 'border-transparent hover:bg-surface-hover text-txt-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="flex-shrink-0 text-txt-muted">
                        <DrawingGroupIcon
                          group={row.group}
                          toolId={row.type}
                          className="w-3.5 h-3.5"
                        />
                      </span>
                      <span
                        className={`truncate text-[11px] ${
                          row.hidden ? 'line-through opacity-50' : ''
                        }`}
                      >
                        {row.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        title={row.locked ? 'Unlock drawing' : 'Lock drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleLocked(row);
                        }}
                        className={`p-1 rounded transition-colors cursor-pointer ${
                          row.locked
                            ? 'text-accent hover:text-accent/80 bg-accent-muted/40 opacity-100'
                            : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        {row.locked ? (
                          <Lock className="w-3 h-3" />
                        ) : (
                          <Unlock className="w-3 h-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        title={row.hidden ? 'Show drawing' : 'Hide drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleVisible(row);
                        }}
                        className={`p-1 rounded transition-colors cursor-pointer ${
                          row.hidden
                            ? 'text-txt-muted hover:text-txt-primary bg-surface-elevated/60 opacity-100'
                            : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        {row.hidden ? (
                          <EyeOff className="w-3 h-3" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        title="Delete drawing"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemove(row);
                        }}
                        className="p-1 rounded text-txt-muted hover:text-status-error hover:bg-status-error/10 opacity-0 group-hover:opacity-100 transition-colors cursor-pointer"
                      >
                        <DeleteAllDrawingsIcon className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <VelaDataWindow
          chart={chart}
          activeSymbol={activeSymbol}
          activeTimeframe={activeTimeframe}
          timezone={timezone}
          digits={digits}
          totalBars={totalBars}
          rangeStartMs={rangeStartMs}
          rangeEndMs={rangeEndMs}
        />
      )}
    </div>
  );
};
