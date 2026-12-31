import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers } from 'lucide-react';
import type { IndicatorHandle } from '@luxalgo/vela';
import { DrawingGroupIcon } from '../components/ToolIcons';
import type { VelaChartInstanceLike } from '../vela/velaChartController.ts';
import { VELA_DRAWING_TOOLS } from '../state/workspaceDefaults';
import type { DrawingToolItem, ObjectTreeSubTab } from '../types/workspace';
import { VelaDataWindow } from './VelaDataWindow';
import { persistChartIndicators, type IndicatorChartLike } from '../../pine-script/indicatorBridge';
import { ObjectTreeToolbar } from './object-tree/ObjectTreeToolbar';
import { FolderTreeItem } from './object-tree/FolderTreeItem';
import { DrawingTreeItem } from './object-tree/DrawingTreeItem';
import { CandlesTreeItem } from './object-tree/CandlesTreeItem';
import { IndicatorTreeItem } from './object-tree/IndicatorTreeItem';
import {
  getVisibleDrawingIds,
  resolveObjectTreeClickSelection,
  type ObjectTreeRootNode,
} from './object-tree/objectTreeSelection';
import {
  CANDLES_NODE_ID,
  buildUnifiedTreeHierarchy,
  computeUnifiedZWrites,
  createEmptyObjectTreeMeta,
  generateFolderId,
  getNextFolderName,
  loadObjectTreeMeta,
  moveRootNode,
  pruneOrphanedMeta,
  saveObjectTreeMeta,
  type ObjectTreeDrawingRow,
  type ObjectTreeIndicatorRow,
  type ObjectTreeMetaState,
} from './object-tree/objectTreeStore';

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

interface RawVelaDrawing {
  id: string;
  type: string;
  visible: boolean;
  locked?: boolean;
  zIndex?: number;
  paneId?: string;
}

interface DragPayload {
  kind: 'drawing' | 'folder' | 'indicator' | 'candles';
  id: string;
}

interface DropIndicator {
  targetId: string;
  kind: 'drawing' | 'folder-reorder' | 'folder-nest' | 'indicator' | 'candles';
  position: 'above' | 'below' | null;
}

interface VelaPaneLike {
  id: string;
  kind?: string;
  indicators?: Array<{ id: string }>;
}

interface VelaRendererZLike {
  get?: (key: string) => unknown;
  set?: (key: string, value: unknown) => void;
}

function resolveDrawingMeta(type: string): { label: string; group: DrawingToolItem['group'] } {
  const match = VELA_DRAWING_TOOLS.find((t) => t.id === type);
  if (match) return { label: match.name, group: match.group };
  return {
    label: type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Drawing',
    group: 'lines',
  };
}

function readRawDrawings(chart: VelaChartInstanceLike | null | undefined): RawVelaDrawing[] {
  const drawingsApi = chart?.drawings;
  if (!drawingsApi?.all) return [];
  try {
    return drawingsApi.all().map((item) => {
      const anyItem = item as unknown as RawVelaDrawing;
      return {
        id: anyItem.id,
        type: anyItem.type,
        visible: Boolean(anyItem.visible),
        locked: Boolean(anyItem.locked),
        zIndex: typeof anyItem.zIndex === 'number' && Number.isFinite(anyItem.zIndex) ? anyItem.zIndex : 0,
        paneId: typeof anyItem.paneId === 'string' ? anyItem.paneId : 'price',
      };
    });
  } catch {
    return [];
  }
}

function getRenderer(chart: VelaChartInstanceLike | null | undefined): VelaRendererZLike | null {
  return ((chart as unknown as { renderer?: VelaRendererZLike })?.renderer) ?? null;
}

function readCandlesVisible(chart: VelaChartInstanceLike | null | undefined): boolean {
  try {
    const renderer = getRenderer(chart);
    if (typeof renderer?.get === 'function') {
      return renderer.get('candleVisible') !== false;
    }
  } catch {
    /* ignore */
  }
  return true;
}

function readCandleZ(chart: VelaChartInstanceLike | null | undefined): number {
  try {
    const renderer = getRenderer(chart);
    const val = renderer?.get?.('candleZOrder');
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  } catch {
    /* ignore */
  }
  return 0;
}

function readIndicatorZMap(chart: VelaChartInstanceLike | null | undefined): Record<string, number> {
  const map: Record<string, number> = {};
  try {
    const renderer = getRenderer(chart);
    const order = renderer?.get?.('seriesOrder');
    if (Array.isArray(order)) {
      for (const entry of order) {
        if (entry && typeof entry.id === 'string' && typeof entry.z === 'number' && Number.isFinite(entry.z)) {
          map[entry.id] = entry.z;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return map;
}

function readPricePaneIndicatorIds(
  chart: VelaChartInstanceLike | null | undefined,
  handles: IndicatorHandle[]
): Set<string> {
  try {
    const panesApi = (chart as unknown as { panes?: { list?: () => VelaPaneLike[] } })?.panes;
    const panes = panesApi?.list?.();
    if (Array.isArray(panes) && panes.length > 0) {
      const pricePane = panes.find((p) => p.kind === 'price' || p.id === 'price');
      if (pricePane && Array.isArray(pricePane.indicators)) {
        return new Set(pricePane.indicators.map((i) => i.id));
      }
    }
  } catch {
    /* ignore */
  }
  // Fallback when panes API is unavailable: include all handles in the main stack
  return new Set(handles.map((h) => h.id));
}

function applyUpdateMany(
  chart: VelaChartInstanceLike | null | undefined,
  patches: Array<{ id: string; patch: Record<string, unknown> }>
): void {
  if (!chart?.drawings || patches.length === 0) return;
  const api = chart.drawings as unknown as {
    updateMany?: (p: Array<{ id: string; patch: Record<string, unknown> }>) => void;
    update?: (id: string, patch: Record<string, unknown>) => void;
  };
  if (typeof api.updateMany === 'function') {
    api.updateMany(patches);
    return;
  }
  if (typeof api.update === 'function') {
    for (const item of patches) {
      api.update(item.id, item.patch);
    }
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
  const [rawDrawings, setRawDrawings] = useState<RawVelaDrawing[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [selectedIndicatorId, setSelectedIndicatorId] = useState<string | null>(null);
  const [candlesVisible, setCandlesVisible] = useState<boolean>(true);
  const [indicatorHandles, setIndicatorHandles] = useState<IndicatorHandle[]>([]);
  const [zOrderRev, setZOrderRev] = useState<number>(0);
  const [meta, setMeta] = useState<ObjectTreeMetaState>(() => loadObjectTreeMeta(activeSymbol));

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingIsFolder, setRenamingIsFolder] = useState<boolean>(false);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const selectionAnchorRef = useRef<string | null>(null);
  const panelRootRef = useRef<HTMLDivElement | null>(null);

  // Stop native pointerdown from reaching document so Vela's floating drawing toolbar
  // outside-click handler does NOT clear selectedIds before Object Tree toolbar clicks fire.
  useEffect(() => {
    const el = panelRootRef.current;
    if (!el) return;
    const stopOutsideDismiss = (e: PointerEvent) => {
      e.stopPropagation();
    };
    el.addEventListener('pointerdown', stopOutsideDismiss);
    return () => el.removeEventListener('pointerdown', stopOutsideDismiss);
  }, []);

  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);

  const updateMeta = useCallback(
    (updater: (prev: ObjectTreeMetaState) => ObjectTreeMetaState) => {
      setMeta((prev) => {
        const next = updater(prev);
        if (next !== prev) {
          saveObjectTreeMeta(activeSymbol, next);
        }
        return next;
      });
    },
    [activeSymbol]
  );

  // Load folder/name metadata when symbol changes
  useEffect(() => {
    setMeta(activeSymbol ? loadObjectTreeMeta(activeSymbol) : createEmptyObjectTreeMeta());
    setSelectedFolderId(null);
    setSelectedIndicatorId(null);
    setRenamingId(null);
    selectionAnchorRef.current = null;
  }, [activeSymbol]);

  // Focus inline rename input when entering rename mode
  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  // Sync indicators list
  useEffect(() => {
    const indChart = chart as unknown as IndicatorChartLike | null;
    if (!indChart?.indicators) {
      setIndicatorHandles([]);
      return;
    }
    const syncInds = () => {
      try {
        const list = [...(indChart.indicators?.() ?? [])];
        setIndicatorHandles(list);
        setSelectedIndicatorId((prev) => (prev && list.some((i) => i.id === prev) ? prev : null));
        setZOrderRev((v) => v + 1);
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

  // Sync drawings, selection, and candle visibility from Vela chart
  useEffect(() => {
    if (!chart?.drawings) {
      const clearTimer = setTimeout(() => {
        setRawDrawings([]);
        setSelectedIds([]);
      }, 0);
      return () => clearTimeout(clearTimer);
    }

    const syncFromChart = (allowPrune: boolean) => {
      const rows = readRawDrawings(chart);
      setRawDrawings(rows);
      setCandlesVisible(readCandlesVisible(chart));
      setSelectedIds((prev) => prev.filter((id) => rows.some((r) => r.id === id)));

      if (allowPrune) {
        const liveIds = new Set(rows.map((r) => r.id));
        updateMeta((prev) => {
          const { next, changed } = pruneOrphanedMeta(prev, liveIds);
          return changed ? next : prev;
        });
      }
    };

    const initialTimer = setTimeout(() => {
      syncFromChart(false);
      const currentSelected = (chart.drawings as unknown as { ctrl?: { selectedIds?: string[] } })
        ?.ctrl?.selectedIds;
      if (Array.isArray(currentSelected) && currentSelected.length > 0) {
        setSelectedIds(currentSelected);
      }
    }, 0);

    const unsubs: Array<(() => void) | undefined> = [];

    if (chart.on) {
      for (const evt of ['drawing:created', 'drawing:edited'] as const) {
        try {
          unsubs.push(chart.on(evt, () => syncFromChart(false)));
        } catch {
          /* ignore */
        }
      }
      try {
        unsubs.push(chart.on('drawing:removed', () => syncFromChart(true)));
      } catch {
        /* ignore */
      }
      try {
        const offSelected = chart.on('drawing:selected', (e: { id: string | null; ids?: string[] }) => {
          const nextIds = Array.isArray(e?.ids) ? e.ids : e?.id ? [e.id] : [];
          setSelectedIds((prev) => {
            if (prev.length === nextIds.length && prev.every((id, idx) => id === nextIds[idx])) {
              return prev;
            }
            return nextIds;
          });
          if (nextIds.length > 0) {
            setSelectedFolderId(null);
            setSelectedIndicatorId(null);
          }
        });
        unsubs.push(offSelected);
      } catch {
        /* ignore */
      }
    }

    try {
      const store = (chart.drawings as unknown as { ctrl?: { store?: { onChange?: (fn: () => void) => () => void } } })
        ?.ctrl?.store;
      if (typeof store?.onChange === 'function') {
        const offStore = store.onChange(() => syncFromChart(false));
        if (typeof offStore === 'function') unsubs.push(offStore);
      }
    } catch {
      /* ignore */
    }

    return () => {
      clearTimeout(initialTimer);
      for (const unsub of unsubs) {
        try {
          unsub?.();
        } catch {
          /* ignore */
        }
      }
    };
  }, [chart, updateMeta]);

  const drawingRows = useMemo<ObjectTreeDrawingRow[]>(() => {
    return rawDrawings.map((item) => {
      const def = resolveDrawingMeta(item.type);
      return {
        id: item.id,
        type: item.type,
        group: def.group,
        label: meta.customNames[item.id] || def.label,
        paneId: item.paneId ?? 'price',
        zIndex: item.zIndex ?? 0,
        hidden: !item.visible,
        locked: Boolean(item.locked),
        folderId: meta.folderByDrawingId[item.id] ?? null,
      };
    });
  }, [rawDrawings, meta.customNames, meta.folderByDrawingId]);

  const indicatorsById = useMemo(() => {
    const map: Record<string, IndicatorHandle> = {};
    for (const h of indicatorHandles) map[h.id] = h;
    return map;
  }, [indicatorHandles]);

  const indicatorZById = useMemo(
    () => readIndicatorZMap(chart),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chart, indicatorHandles, zOrderRev]
  );

  const candleZ = useMemo(
    () => readCandleZ(chart),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chart, zOrderRev]
  );

  const { pricePaneIndicators, separatePaneIndicators } = useMemo(() => {
    const priceIds = readPricePaneIndicatorIds(chart, indicatorHandles);
    const price: ObjectTreeIndicatorRow[] = [];
    const separate: IndicatorHandle[] = [];
    for (const h of indicatorHandles) {
      if (priceIds.has(h.id)) {
        price.push({ id: h.id, zIndex: indicatorZById[h.id] ?? 0 });
      } else {
        separate.push(h);
      }
    }
    return { pricePaneIndicators: price, separatePaneIndicators: separate };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, indicatorHandles, indicatorZById, zOrderRev]);

  const { rootNodes, groupedDrawings, drawingsById, foldersById } = useMemo(
    () => buildUnifiedTreeHierarchy(drawingRows, pricePaneIndicators, candleZ, meta),
    [drawingRows, pricePaneIndicators, candleZ, meta]
  );

  const visibleDrawingIds = useMemo(() => getVisibleDrawingIds(rootNodes), [rootNodes]);

  const currentDrawingZ = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of drawingRows) {
      map[row.id] = row.zIndex;
    }
    return map;
  }, [drawingRows]);

  const commitUnifiedOrder = useCallback(
    (nextRootNodes: ObjectTreeRootNode[], nextGrouped: Record<string, ObjectTreeDrawingRow[]>) => {
      if (!chart) return;
      const writes = computeUnifiedZWrites(
        nextRootNodes,
        nextGrouped,
        currentDrawingZ,
        indicatorZById,
        candleZ
      );
      const renderer = getRenderer(chart);
      if (writes.candleZ !== null) {
        try {
          renderer?.set?.('candleZOrder', writes.candleZ);
        } catch {
          /* ignore */
        }
      }
      for (const s of writes.seriesWrites) {
        try {
          renderer?.set?.('seriesOrder', { id: s.id, z: s.z });
        } catch {
          /* ignore */
        }
      }
      if (writes.drawingPatches.length > 0) {
        applyUpdateMany(chart, writes.drawingPatches);
        setRawDrawings(readRawDrawings(chart));
      }
      if (writes.candleZ !== null || writes.seriesWrites.length > 0) {
        setZOrderRev((v) => v + 1);
        if (chartKey) persistChartIndicators(chartKey, chart);
      }
    },
    [chart, chartKey, currentDrawingZ, indicatorZById, candleZ]
  );

  // ── Selection handlers ──────────────────────────────────────
  const handleSelectDrawing = (e: React.MouseEvent, row: ObjectTreeDrawingRow) => {
    const result = resolveObjectTreeClickSelection({
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      targetId: row.id,
      currentSelectedIds: selectedIds,
      currentAnchorId: selectionAnchorRef.current,
      visibleDrawingIds,
    });
    selectionAnchorRef.current = result.nextAnchorId;
    setSelectedFolderId(null);
    setSelectedIndicatorId(null);
    setSelectedIds(result.nextSelectedIds);
    try {
      chart?.drawings?.select?.(result.nextSelectedIds);
    } catch {
      /* ignore */
    }
  };

  const handleSelectFolder = (folderId: string) => {
    const children = groupedDrawings[folderId] ?? [];
    const childIds = children.map((c) => c.id);
    setSelectedFolderId(folderId);
    setSelectedIndicatorId(null);
    setSelectedIds(childIds);
    updateMeta((prev) => ({
      ...prev,
      activeFolderId: prev.activeFolderId === folderId ? null : folderId,
    }));
    try {
      chart?.drawings?.select?.(childIds);
    } catch {
      /* ignore */
    }
  };

  const handleSelectIndicator = (id: string) => {
    setSelectedIndicatorId((prev) => (prev === id ? null : id));
    setSelectedFolderId(null);
    setSelectedIds([]);
    try {
      chart?.drawings?.select?.([]);
    } catch {
      /* ignore */
    }
  };

  const handleContainerClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      setSelectedIds([]);
      setSelectedFolderId(null);
      setSelectedIndicatorId(null);
      selectionAnchorRef.current = null;
      try {
        chart?.drawings?.select?.([]);
      } catch {
        /* ignore */
      }
    }
  };

  // ── Drawing actions ─────────────────────────────────────────
  const handleToggleVisible = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.show(row.id, row.hidden);
      setRawDrawings(readRawDrawings(chart));
    } catch {
      /* ignore */
    }
  };

  const handleToggleLocked = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.lock(row.id, !row.locked);
      setRawDrawings(readRawDrawings(chart));
    } catch {
      /* ignore */
    }
  };

  const handleOpenSettings = (row: ObjectTreeDrawingRow) => {
    try {
      const api = chart?.drawings as unknown as { openSettings?: (id: string) => void };
      api?.openSettings?.(row.id);
    } catch {
      /* ignore */
    }
  };

  const handleRemove = (row: ObjectTreeDrawingRow) => {
    try {
      chart?.drawings?.remove(row.id);
      const nextRows = readRawDrawings(chart);
      setRawDrawings(nextRows);
      setSelectedIds((prev) => prev.filter((id) => id !== row.id));
      const liveIds = new Set(nextRows.map((r) => r.id));
      updateMeta((prev) => pruneOrphanedMeta(prev, liveIds).next);
    } catch {
      /* ignore */
    }
  };

  // ── Indicator actions ───────────────────────────────────────
  const handleToggleIndicatorVisible = (ind: IndicatorHandle) => {
    const isHidden = ind.visible === false;
    ind.setVisible?.(isHidden);
    setIndicatorHandles((prev) => [...prev]);
    if (chartKey) persistChartIndicators(chartKey, chart);
  };

  const handleRemoveIndicator = (ind: IndicatorHandle) => {
    ind.remove?.();
    setIndicatorHandles((prev) => prev.filter((x) => x.id !== ind.id));
    if (selectedIndicatorId === ind.id) setSelectedIndicatorId(null);
    if (chartKey) persistChartIndicators(chartKey, chart);
  };

  // ── Candles visibility ──────────────────────────────────────
  const handleToggleCandlesVisible = () => {
    const next = !candlesVisible;
    try {
      getRenderer(chart)?.set?.('candleVisible', next);
      setCandlesVisible(next);
    } catch {
      /* ignore */
    }
  };

  // ── Folder actions ──────────────────────────────────────────
  const handleCreateFolderFromSelection = () => {
    const liveIds = new Set(rawDrawings.map((r) => r.id));
    const drawingIdsToGroup = selectedIds.filter((id) => liveIds.has(id));
    if (drawingIdsToGroup.length === 0) return;
    const newFolderId = generateFolderId();
    updateMeta((prev) => {
      const newFolder = {
        id: newFolderId,
        name: getNextFolderName(prev.folders),
        isCollapsed: false,
        isLocked: false,
        isVisible: true,
      };
      const nextMap = { ...prev.folderByDrawingId };
      for (const id of drawingIdsToGroup) {
        nextMap[id] = newFolderId;
      }
      const nextState: ObjectTreeMetaState = {
        ...prev,
        folders: [...prev.folders, newFolder],
        folderByDrawingId: nextMap,
        activeFolderId: newFolderId,
      };
      // Auto-delete any previous folder that became empty after moving these drawings
      return pruneOrphanedMeta(nextState, liveIds).next;
    });
    setSelectedFolderId(newFolderId);
    setSelectedIndicatorId(null);
  };

  const handleToggleFolderCollapse = (folderId: string) => {
    updateMeta((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.id === folderId ? { ...f, isCollapsed: !f.isCollapsed } : f
      ),
    }));
  };

  const handleToggleFolderLock = (folderId: string) => {
    const folder = foldersById[folderId];
    if (!folder) return;
    const nextLocked = !folder.isLocked;
    const children = groupedDrawings[folderId] ?? [];
    if (children.length > 0) {
      applyUpdateMany(
        chart,
        children.map((c) => ({ id: c.id, patch: { locked: nextLocked } }))
      );
      setRawDrawings(readRawDrawings(chart));
    }
    updateMeta((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.id === folderId ? { ...f, isLocked: nextLocked } : f
      ),
    }));
  };

  const handleToggleFolderVisible = (folderId: string) => {
    const folder = foldersById[folderId];
    if (!folder) return;
    const nextVisible = !folder.isVisible;
    const children = groupedDrawings[folderId] ?? [];
    if (children.length > 0) {
      applyUpdateMany(
        chart,
        children.map((c) => ({ id: c.id, patch: { visible: nextVisible } }))
      );
      setRawDrawings(readRawDrawings(chart));
    }
    updateMeta((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.id === folderId ? { ...f, isVisible: nextVisible } : f
      ),
    }));
  };

  const handleDeleteFolder = (folderId: string) => {
    const children = groupedDrawings[folderId] ?? [];
    const childIds = children.map((c) => c.id);
    try {
      if (childIds.length > 0 && chart?.drawings?.removeMany) {
        chart.drawings.removeMany(childIds);
      } else {
        for (const id of childIds) {
          chart?.drawings?.remove(id);
        }
      }
      setRawDrawings(readRawDrawings(chart));
    } catch {
      /* ignore */
    }
    setSelectedIds((prev) => prev.filter((id) => !childIds.includes(id)));
    if (selectedFolderId === folderId) setSelectedFolderId(null);
    updateMeta((prev) => {
      const nextMap = { ...prev.folderByDrawingId };
      for (const id of childIds) delete nextMap[id];
      return {
        ...prev,
        folders: prev.folders.filter((f) => f.id !== folderId),
        folderByDrawingId: nextMap,
        activeFolderId: prev.activeFolderId === folderId ? null : prev.activeFolderId,
      };
    });
  };

  // ── Inline Rename ───────────────────────────────────────────
  const handleStartRename = (id: string, currentName: string, isFolder: boolean) => {
    setRenamingId(id);
    setRenamingIsFolder(isFolder);
    setRenameValue(currentName);
  };

  const handleFinishRename = (id: string, isFolder: boolean) => {
    const trimmed = renameValue.trim();
    setRenamingId(null);
    if (!trimmed) return;
    if (isFolder) {
      updateMeta((prev) => ({
        ...prev,
        folders: prev.folders.map((f) => (f.id === id ? { ...f, name: trimmed } : f)),
      }));
    } else {
      updateMeta((prev) => ({
        ...prev,
        customNames: { ...prev.customNames, [id]: trimmed },
      }));
    }
  };

  const handleCancelRename = () => {
    setRenamingId(null);
  };

  // ── Bulk Toolbar Actions ────────────────────────────────────
  const handleLockSelected = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedRows = drawingRows.filter((d) => selectedIds.includes(d.id));
    const shouldLock = selectedRows.some((d) => !d.locked);
    applyUpdateMany(
      chart,
      selectedIds.map((id) => ({ id, patch: { locked: shouldLock } }))
    );
    setRawDrawings(readRawDrawings(chart));
  };

  const handleHideSelected = () => {
    if (selectedIndicatorId) {
      const ind = indicatorsById[selectedIndicatorId];
      if (ind) handleToggleIndicatorVisible(ind);
      return;
    }
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedRows = drawingRows.filter((d) => selectedIds.includes(d.id));
    const shouldHide = selectedRows.some((d) => !d.hidden);
    applyUpdateMany(
      chart,
      selectedIds.map((id) => ({ id, patch: { visible: !shouldHide } }))
    );
    setRawDrawings(readRawDrawings(chart));
  };

  const handleBringSelectedToFront = () => {
    if (selectedIndicatorId) {
      const target = rootNodes.find((n) => n.type === 'indicator' && n.id === selectedIndicatorId);
      if (target) {
        const rest = rootNodes.filter((n) => !(n.type === 'indicator' && n.id === selectedIndicatorId));
        commitUnifiedOrder([target, ...rest], groupedDrawings);
      }
      return;
    }
    if (selectedIds.length === 0) return;
    const selectedSet = new Set(selectedIds);
    const movedNodes: ObjectTreeRootNode[] = [];
    const nextRoots: ObjectTreeRootNode[] = [];
    const nextGrouped: Record<string, ObjectTreeDrawingRow[]> = {};
    for (const [fId, list] of Object.entries(groupedDrawings)) {
      nextGrouped[fId] = list.filter((c) => !selectedSet.has(c.id));
    }
    for (const node of rootNodes) {
      if (node.type === 'drawing' && selectedSet.has(node.id)) {
        movedNodes.push(node);
      } else {
        nextRoots.push(node);
      }
    }
    for (const row of drawingRows) {
      if (selectedSet.has(row.id) && row.folderId) {
        movedNodes.push({ type: 'drawing', id: row.id });
        assignDrawingToFolder(row.id, null);
      }
    }
    if (movedNodes.length > 0) {
      commitUnifiedOrder([...movedNodes, ...nextRoots], nextGrouped);
    }
  };

  const handleSendSelectedToBack = () => {
    if (selectedIndicatorId) {
      const target = rootNodes.find((n) => n.type === 'indicator' && n.id === selectedIndicatorId);
      if (target) {
        const rest = rootNodes.filter((n) => !(n.type === 'indicator' && n.id === selectedIndicatorId));
        commitUnifiedOrder([...rest, target], groupedDrawings);
      }
      return;
    }
    if (selectedIds.length === 0) return;
    const selectedSet = new Set(selectedIds);
    const movedNodes: ObjectTreeRootNode[] = [];
    const nextRoots: ObjectTreeRootNode[] = [];
    const nextGrouped: Record<string, ObjectTreeDrawingRow[]> = {};
    for (const [fId, list] of Object.entries(groupedDrawings)) {
      nextGrouped[fId] = list.filter((c) => !selectedSet.has(c.id));
    }
    for (const node of rootNodes) {
      if (node.type === 'drawing' && selectedSet.has(node.id)) {
        movedNodes.push(node);
      } else {
        nextRoots.push(node);
      }
    }
    for (const row of drawingRows) {
      if (selectedSet.has(row.id) && row.folderId) {
        movedNodes.push({ type: 'drawing', id: row.id });
        assignDrawingToFolder(row.id, null);
      }
    }
    if (movedNodes.length > 0) {
      commitUnifiedOrder([...nextRoots, ...movedNodes], nextGrouped);
    }
  };

  const handleDeleteSelected = () => {
    if (selectedIndicatorId) {
      const ind = indicatorsById[selectedIndicatorId];
      if (ind) handleRemoveIndicator(ind);
      return;
    }
    if (selectedIds.length === 0 || !chart?.drawings) return;
    try {
      const idsToDelete = [...selectedIds];
      if (typeof chart.drawings.removeMany === 'function') {
        chart.drawings.removeMany(idsToDelete);
      } else {
        for (const id of idsToDelete) {
          chart.drawings.remove(id);
        }
      }
      const nextRows = readRawDrawings(chart);
      setRawDrawings(nextRows);
      setSelectedIds([]);
      setSelectedFolderId(null);
      const liveIds = new Set(nextRows.map((r) => r.id));
      updateMeta((prev) => pruneOrphanedMeta(prev, liveIds).next);
    } catch {
      /* ignore */
    }
  };

  // ── Drag-and-Drop Handlers ──────────────────────────────────
  const clearDragState = () => {
    setDragPayload(null);
    setDropIndicator(null);
  };

  const startDrag = (e: React.DragEvent, payload: DragPayload) => {
    setDragPayload(payload);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  };

  const readDragPayload = (e: React.DragEvent): DragPayload | null => {
    if (dragPayload) return dragPayload;
    try {
      const raw = e.dataTransfer.getData('text/plain');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as DragPayload;
      if (
        parsed &&
        parsed.id &&
        (parsed.kind === 'drawing' ||
          parsed.kind === 'folder' ||
          parsed.kind === 'indicator' ||
          parsed.kind === 'candles')
      ) {
        return parsed;
      }
    } catch {
      /* ignore */
    }
    return null;
  };

  const getPointerHalf = (e: React.DragEvent): 'above' | 'below' => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY - rect.top < rect.height / 2 ? 'above' : 'below';
  };

  const assignDrawingToFolder = (drawingId: string, folderId: string | null) => {
    const liveIds = new Set(rawDrawings.map((r) => r.id));
    updateMeta((prev) => {
      const nextMap = { ...prev.folderByDrawingId };
      if (folderId) {
        nextMap[drawingId] = folderId;
      } else {
        delete nextMap[drawingId];
      }
      const nextState: ObjectTreeMetaState = { ...prev, folderByDrawingId: nextMap };
      return pruneOrphanedMeta(nextState, liveIds).next;
    });
  };

  const placeDrawingRelativeToRoot = (
    drawingId: string,
    targetNodeId: string,
    position: 'above' | 'below'
  ) => {
    const sourceRow = drawingsById[drawingId];
    if (!sourceRow) return;
    const nextGrouped = { ...groupedDrawings };
    if (sourceRow.folderId) {
      nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
        (c) => c.id !== sourceRow.id
      );
      assignDrawingToFolder(sourceRow.id, null);
    }
    const nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
    const targetIdx = nextRoots.findIndex((n) => n.id === targetNodeId);
    if (targetIdx >= 0) {
      nextRoots.splice(position === 'above' ? targetIdx : targetIdx + 1, 0, {
        type: 'drawing',
        id: sourceRow.id,
      });
    } else {
      nextRoots.unshift({ type: 'drawing', id: sourceRow.id });
    }
    commitUnifiedOrder(nextRoots, nextGrouped);
  };

  const handleDropOnDrawing = (e: React.DragEvent, targetRow: ObjectTreeDrawingRow) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = readDragPayload(e);
    const position = getPointerHalf(e);
    clearDragState();
    if (!payload || payload.id === targetRow.id) return;

    if (payload.kind === 'drawing') {
      const sourceRow = drawingsById[payload.id];
      if (!sourceRow) return;
      const targetFolderId = targetRow.folderId;

      if (targetFolderId) {
        const nextGrouped = { ...groupedDrawings };
        const destChildren = (nextGrouped[targetFolderId] ?? []).filter((c) => c.id !== sourceRow.id);
        const targetIdx = destChildren.findIndex((c) => c.id === targetRow.id);
        const insertIdx = position === 'above' ? targetIdx : targetIdx + 1;
        destChildren.splice(insertIdx, 0, { ...sourceRow, folderId: targetFolderId });
        nextGrouped[targetFolderId] = destChildren;
        if (sourceRow.folderId && sourceRow.folderId !== targetFolderId) {
          nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
            (c) => c.id !== sourceRow.id
          );
        }
        assignDrawingToFolder(sourceRow.id, targetFolderId);
        commitUnifiedOrder(rootNodes, nextGrouped);
      } else {
        placeDrawingRelativeToRoot(sourceRow.id, targetRow.id, position);
      }
      return;
    }

    if (!targetRow.folderId) {
      const nextRoots = moveRootNode(rootNodes, payload.id, targetRow.id, position);
      commitUnifiedOrder(nextRoots, groupedDrawings);
    }
  };

  const handleDropOnFolderHeader = (e: React.DragEvent, targetFolderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = readDragPayload(e);
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    clearDragState();
    if (!payload || payload.id === targetFolderId) return;

    if (payload.kind === 'drawing' && ratio >= 0.25 && ratio <= 0.75) {
      const sourceRow = drawingsById[payload.id];
      if (!sourceRow || sourceRow.folderId === targetFolderId) return;
      const nextGrouped = { ...groupedDrawings };
      if (sourceRow.folderId) {
        nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
          (c) => c.id !== sourceRow.id
        );
      }
      nextGrouped[targetFolderId] = [
        { ...sourceRow, folderId: targetFolderId },
        ...(nextGrouped[targetFolderId] ?? []).filter((c) => c.id !== sourceRow.id),
      ];
      const nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
      assignDrawingToFolder(sourceRow.id, targetFolderId);
      commitUnifiedOrder(nextRoots, nextGrouped);
      return;
    }

    const position: 'above' | 'below' = ratio < 0.5 ? 'above' : 'below';
    if (payload.kind === 'drawing') {
      placeDrawingRelativeToRoot(payload.id, targetFolderId, position);
      return;
    }

    const nextRoots = moveRootNode(rootNodes, payload.id, targetFolderId, position);
    commitUnifiedOrder(nextRoots, groupedDrawings);
  };

  const handleDropOnFolderChildren = (e: React.DragEvent, targetFolderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = readDragPayload(e);
    clearDragState();
    if (!payload || payload.kind !== 'drawing') return;
    const sourceRow = drawingsById[payload.id];
    if (!sourceRow || sourceRow.folderId === targetFolderId) return;

    const nextGrouped = { ...groupedDrawings };
    if (sourceRow.folderId) {
      nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
        (c) => c.id !== sourceRow.id
      );
    }
    nextGrouped[targetFolderId] = [
      ...(nextGrouped[targetFolderId] ?? []).filter((c) => c.id !== sourceRow.id),
      { ...sourceRow, folderId: targetFolderId },
    ];
    const nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
    assignDrawingToFolder(sourceRow.id, targetFolderId);
    commitUnifiedOrder(nextRoots, nextGrouped);
  };

  const handleDropOnRootTarget = (
    e: React.DragEvent,
    targetId: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = readDragPayload(e);
    const position = getPointerHalf(e);
    clearDragState();
    if (!payload || payload.id === targetId) return;

    if (payload.kind === 'drawing') {
      placeDrawingRelativeToRoot(payload.id, targetId, position);
      return;
    }

    const nextRoots = moveRootNode(rootNodes, payload.id, targetId, position);
    commitUnifiedOrder(nextRoots, groupedDrawings);
  };

  const handleDropOnRoot = (e: React.DragEvent) => {
    e.preventDefault();
    const payload = readDragPayload(e);
    clearDragState();
    if (!payload) return;

    if (payload.kind === 'drawing') {
      const sourceRow = drawingsById[payload.id];
      if (!sourceRow) return;
      const nextGrouped = { ...groupedDrawings };
      if (sourceRow.folderId) {
        nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
          (c) => c.id !== sourceRow.id
        );
        assignDrawingToFolder(sourceRow.id, null);
      }
      const nextRoots: ObjectTreeRootNode[] = [
        ...rootNodes.filter((n) => n.id !== sourceRow.id),
        { type: 'drawing', id: sourceRow.id },
      ];
      commitUnifiedOrder(nextRoots, nextGrouped);
      return;
    }

    const movingNode = rootNodes.find((n) => n.id === payload.id);
    if (!movingNode) return;
    const nextRoots = [...rootNodes.filter((n) => n.id !== payload.id), movingNode];
    commitUnifiedOrder(nextRoots, groupedDrawings);
  };

  const renderDrawingRow = (row: ObjectTreeDrawingRow, variant: 'root' | 'folderChild') => {
    const isSelected = selectedIds.includes(row.id);
    const isDragTarget =
      dropIndicator?.kind === 'drawing' && dropIndicator.targetId === row.id;

    return (
      <DrawingTreeItem
        key={row.id}
        id={row.id}
        label={row.label}
        variant={variant}
        icon={<DrawingGroupIcon group={row.group} toolId={row.type} className="w-3.5 h-3.5" />}
        isSelected={isSelected}
        isLocked={row.locked}
        isVisible={!row.hidden}
        isDragOver={isDragTarget}
        dragOverPosition={isDragTarget ? dropIndicator.position : null}
        isRenaming={renamingId === row.id && !renamingIsFolder}
        renameValue={renameValue}
        renameInputRef={renameInputRef}
        onRenameValueChange={setRenameValue}
        onFinishRename={handleFinishRename}
        onCancelRename={handleCancelRename}
        onStartRename={(id, label) => handleStartRename(id, label, false)}
        onSelect={(e) => handleSelectDrawing(e, row)}
        onToggleLock={() => handleToggleLocked(row)}
        onToggleVisible={() => handleToggleVisible(row)}
        onOpenSettings={() => handleOpenSettings(row)}
        onDelete={() => handleRemove(row)}
        onDragStart={(e) => {
          e.stopPropagation();
          startDrag(e, { kind: 'drawing', id: row.id });
        }}
        onDragEnd={clearDragState}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (dragPayload?.id === row.id) return;
          setDropIndicator({
            targetId: row.id,
            kind: 'drawing',
            position: getPointerHalf(e),
          });
        }}
        onDragLeave={() => {
          setDropIndicator((prev) =>
            prev?.targetId === row.id && prev.kind === 'drawing' ? null : prev
          );
        }}
        onDrop={(e) => handleDropOnDrawing(e, row)}
      />
    );
  };

  const hasDrawingSelection = selectedIds.length > 0;
  const hasToolbarSelection = hasDrawingSelection || selectedIndicatorId !== null;
  const isEmpty = drawingRows.length === 0 && indicatorHandles.length === 0;

  return (
    <div ref={panelRootRef} className="flex-1 flex flex-col h-full overflow-hidden bg-surface select-none">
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
          {!isEmpty && (
            <ObjectTreeToolbar
              hasSelection={hasToolbarSelection}
              canCreateFolder={hasDrawingSelection}
              canLock={hasDrawingSelection}
              onGroupSelected={handleCreateFolderFromSelection}
              onLockSelected={handleLockSelected}
              onHideSelected={handleHideSelected}
              onBringToFront={handleBringSelectedToFront}
              onSendToBack={handleSendSelectedToBack}
              onDeleteSelected={handleDeleteSelected}
            />
          )}

          <div
            className="flex-1 overflow-y-auto px-1 py-1.5 space-y-0.5 flex flex-col"
            onClick={handleContainerClick}
            onDragOver={(e) => {
              e.preventDefault();
              if (e.target === e.currentTarget && dragPayload) {
                setDropIndicator({
                  targetId: '__root_bottom__',
                  kind: 'drawing',
                  position: 'below',
                });
              }
            }}
            onDragLeave={(e) => {
              if (e.target === e.currentTarget) {
                setDropIndicator((prev) =>
                  prev?.targetId === '__root_bottom__' ? null : prev
                );
              }
            }}
            onDrop={handleDropOnRoot}
          >
            {isEmpty ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-txt-muted px-6">
                <Layers className="w-8 h-8 text-txt-muted mb-2 opacity-50" />
                <p className="text-[11px] leading-relaxed">No indicators or drawings on the chart.</p>
              </div>
            ) : (
              <>
                {rootNodes.map((node) => {
                  if (node.type === 'candles') {
                    const isCandlesTarget =
                      dropIndicator?.kind === 'candles' && dropIndicator.targetId === CANDLES_NODE_ID;
                    return (
                      <CandlesTreeItem
                        key={CANDLES_NODE_ID}
                        activeSymbol={activeSymbol}
                        activeTimeframe={activeTimeframe}
                        isVisible={candlesVisible}
                        isDragOver={isCandlesTarget}
                        dragOverPosition={isCandlesTarget ? dropIndicator.position : null}
                        onToggleVisible={handleToggleCandlesVisible}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          startDrag(e, { kind: 'candles', id: CANDLES_NODE_ID });
                        }}
                        onDragEnd={clearDragState}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragPayload?.kind === 'candles') return;
                          setDropIndicator({
                            targetId: CANDLES_NODE_ID,
                            kind: 'candles',
                            position: getPointerHalf(e),
                          });
                        }}
                        onDragLeave={() => {
                          setDropIndicator((prev) =>
                            prev?.kind === 'candles' ? null : prev
                          );
                        }}
                        onDrop={(e) => handleDropOnRootTarget(e, CANDLES_NODE_ID)}
                      />
                    );
                  }

                  if (node.type === 'indicator') {
                    const ind = indicatorsById[node.id];
                    if (!ind) return null;
                    const isIndTarget =
                      dropIndicator?.kind === 'indicator' && dropIndicator.targetId === ind.id;
                    return (
                      <IndicatorTreeItem
                        key={ind.id}
                        id={ind.id}
                        title={ind.title || ind.nativeType || 'Indicator'}
                        isPine={Boolean(ind.source)}
                        isHidden={ind.visible === false}
                        isSelected={selectedIndicatorId === ind.id}
                        draggable
                        isDragOver={isIndTarget}
                        dragOverPosition={isIndTarget ? dropIndicator.position : null}
                        onSelect={() => handleSelectIndicator(ind.id)}
                        onToggleVisible={() => handleToggleIndicatorVisible(ind)}
                        onEditCode={
                          ind.source && onEditIndicatorCode
                            ? () => onEditIndicatorCode(ind)
                            : undefined
                        }
                        onOpenSettings={
                          onOpenIndicatorSettings
                            ? () => onOpenIndicatorSettings(ind)
                            : undefined
                        }
                        onRemove={() => handleRemoveIndicator(ind)}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          startDrag(e, { kind: 'indicator', id: ind.id });
                        }}
                        onDragEnd={clearDragState}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragPayload?.id === ind.id) return;
                          setDropIndicator({
                            targetId: ind.id,
                            kind: 'indicator',
                            position: getPointerHalf(e),
                          });
                        }}
                        onDragLeave={() => {
                          setDropIndicator((prev) =>
                            prev?.kind === 'indicator' && prev.targetId === ind.id ? null : prev
                          );
                        }}
                        onDrop={(e) => handleDropOnRootTarget(e, ind.id)}
                      />
                    );
                  }

                  if (node.type === 'folder') {
                    const folder = foldersById[node.id];
                    if (!folder) return null;
                    const children = groupedDrawings[folder.id] ?? [];
                    const isNestTarget =
                      dropIndicator?.kind === 'folder-nest' && dropIndicator.targetId === folder.id;
                    const isReorderTarget =
                      dropIndicator?.kind === 'folder-reorder' && dropIndicator.targetId === folder.id;

                    return (
                      <FolderTreeItem
                        key={folder.id}
                        id={folder.id}
                        name={folder.name}
                        isCollapsed={folder.isCollapsed}
                        isLocked={folder.isLocked}
                        isVisible={folder.isVisible}
                        childCount={children.length}
                        isSelected={selectedFolderId === folder.id}
                        isActiveFolder={meta.activeFolderId === folder.id}
                        isDragOverNest={isNestTarget}
                        isDragOverReorder={isReorderTarget}
                        dragOverPosition={isReorderTarget ? dropIndicator.position : null}
                        isDragging={Boolean(dragPayload)}
                        isRenaming={renamingId === folder.id && renamingIsFolder}
                        renameValue={renameValue}
                        renameInputRef={renameInputRef}
                        onRenameValueChange={setRenameValue}
                        onFinishRename={handleFinishRename}
                        onCancelRename={handleCancelRename}
                        onStartRename={(id, name) => handleStartRename(id, name, true)}
                        onToggleCollapse={() => handleToggleFolderCollapse(folder.id)}
                        onSelect={() => handleSelectFolder(folder.id)}
                        onToggleLock={() => handleToggleFolderLock(folder.id)}
                        onToggleVisible={() => handleToggleFolderVisible(folder.id)}
                        onDelete={() => handleDeleteFolder(folder.id)}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          startDrag(e, { kind: 'folder', id: folder.id });
                        }}
                        onDragEnd={clearDragState}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragPayload?.id === folder.id) return;
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
                          if (dragPayload?.kind === 'drawing' && ratio >= 0.25 && ratio <= 0.75) {
                            setDropIndicator({
                              targetId: folder.id,
                              kind: 'folder-nest',
                              position: null,
                            });
                          } else {
                            setDropIndicator({
                              targetId: folder.id,
                              kind: 'folder-reorder',
                              position: ratio < 0.5 ? 'above' : 'below',
                            });
                          }
                        }}
                        onDragLeave={() => {
                          setDropIndicator((prev) =>
                            prev?.targetId === folder.id ? null : prev
                          );
                        }}
                        onDrop={(e) => handleDropOnFolderHeader(e, folder.id)}
                        onDragOverChildren={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragPayload?.kind === 'drawing') {
                            setDropIndicator({
                              targetId: folder.id,
                              kind: 'folder-nest',
                              position: null,
                            });
                          }
                        }}
                        onDropOnChildren={(e) => handleDropOnFolderChildren(e, folder.id)}
                      >
                        {children.map((child) => renderDrawingRow(child, 'folderChild'))}
                      </FolderTreeItem>
                    );
                  }

                  const row = drawingsById[node.id];
                  if (!row) return null;
                  return renderDrawingRow(row, 'root');
                })}

                {dropIndicator?.targetId === '__root_bottom__' && (
                  <div className="h-0.5 bg-accent rounded-full mx-1 mt-0.5 pointer-events-none" />
                )}

                {separatePaneIndicators.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-border-sub/60 space-y-0.5">
                    <div className="px-2.5 pt-0.5 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
                      Separate Panes ({separatePaneIndicators.length})
                    </div>
                    {separatePaneIndicators.map((ind) => (
                      <IndicatorTreeItem
                        key={ind.id}
                        id={ind.id}
                        title={ind.title || ind.nativeType || 'Indicator'}
                        isPine={Boolean(ind.source)}
                        isHidden={ind.visible === false}
                        isSelected={selectedIndicatorId === ind.id}
                        onSelect={() => handleSelectIndicator(ind.id)}
                        onToggleVisible={() => handleToggleIndicatorVisible(ind)}
                        onEditCode={
                          ind.source && onEditIndicatorCode
                            ? () => onEditIndicatorCode(ind)
                            : undefined
                        }
                        onOpenSettings={
                          onOpenIndicatorSettings
                            ? () => onOpenIndicatorSettings(ind)
                            : undefined
                        }
                        onRemove={() => handleRemoveIndicator(ind)}
                      />
                    ))}
                  </div>
                )}
              </>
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
