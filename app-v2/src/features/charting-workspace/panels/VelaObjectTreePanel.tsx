import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, EyeOff, Layers, Settings2 } from 'lucide-react';
import type { IndicatorHandle } from '@luxalgo/vela';
import { DeleteAllDrawingsIcon, DrawingGroupIcon } from '../components/ToolIcons';
import type { VelaChartInstanceLike } from '../vela/velaChartController.ts';
import { VELA_DRAWING_TOOLS } from '../state/workspaceDefaults';
import type { DrawingToolItem, ObjectTreeSubTab } from '../types/workspace';
import { VelaDataWindow } from './VelaDataWindow';
import { persistChartIndicators, type IndicatorChartLike } from '../../pine-script/indicatorBridge';
import { ObjectTreeToolbar } from './object-tree/ObjectTreeToolbar';
import { FolderTreeItem } from './object-tree/FolderTreeItem';
import { DrawingTreeItem } from './object-tree/DrawingTreeItem';
import { CandlesTreeItem } from './object-tree/CandlesTreeItem';
import {
  getVisibleDrawingIds,
  resolveObjectTreeClickSelection,
  type ObjectTreeRootNode,
} from './object-tree/objectTreeSelection';
import {
  CANDLES_NODE_ID,
  buildObjectTreeHierarchy,
  computeZIndexPatchesForOrder,
  createEmptyObjectTreeMeta,
  flattenOrderAroundCandles,
  generateFolderId,
  getNextFolderName,
  loadObjectTreeMeta,
  moveRootNode,
  pruneOrphanedMeta,
  saveObjectTreeMeta,
  type ObjectTreeDrawingRow,
  type ObjectTreeMetaState,
  type PaneStackRange,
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
  kind: 'drawing' | 'folder' | 'candles';
  id: string;
}

interface DropIndicator {
  targetId: string;
  kind: 'drawing' | 'folder-reorder' | 'folder-nest' | 'candles';
  position: 'above' | 'below' | null;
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
        paneId: typeof anyItem.paneId === 'string' ? anyItem.paneId : 'main',
      };
    });
  } catch {
    return [];
  }
}

function readStackRange(
  chart: VelaChartInstanceLike | null | undefined,
  paneId: string
): PaneStackRange {
  try {
    const port = (chart?.drawings as unknown as { ctrl?: { port?: { stackRange?: (p: string) => PaneStackRange } } })
      ?.ctrl?.port;
    const range = port?.stackRange?.(paneId);
    if (range && typeof range.front === 'number' && typeof range.back === 'number') {
      return range;
    }
  } catch {
    /* ignore */
  }
  return { front: 1, back: 0, price: 1 };
}

function readCandlesVisible(chart: VelaChartInstanceLike | null | undefined): boolean {
  try {
    const renderer = (chart as unknown as { renderer?: { get?: (key: string) => unknown } })?.renderer;
    if (typeof renderer?.get === 'function') {
      return renderer.get('candleVisible') !== false;
    }
  } catch {
    /* ignore */
  }
  return true;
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
  const [candlesVisible, setCandlesVisible] = useState<boolean>(true);
  const [indicatorHandles, setIndicatorHandles] = useState<IndicatorHandle[]>([]);
  const [meta, setMeta] = useState<ObjectTreeMetaState>(() => loadObjectTreeMeta(activeSymbol));

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingIsFolder, setRenamingIsFolder] = useState<boolean>(false);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const selectionAnchorRef = useRef<string | null>(null);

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

      // Avoid wiping saved folders before drawings finish restoring on a fresh symbol mount
      if (allowPrune && rows.length > 0) {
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
        paneId: item.paneId ?? 'main',
        zIndex: item.zIndex ?? 0,
        hidden: !item.visible,
        locked: Boolean(item.locked),
        folderId: meta.folderByDrawingId[item.id] ?? null,
      };
    });
  }, [rawDrawings, meta.customNames, meta.folderByDrawingId]);

  const primaryPaneId = drawingRows[0]?.paneId ?? 'main';
  const stackRange = useMemo(
    () => readStackRange(chart, primaryPaneId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chart, primaryPaneId, rawDrawings.length]
  );

  const { rootNodes, groupedDrawings, drawingsById, foldersById } = useMemo(
    () => buildObjectTreeHierarchy(drawingRows, meta, stackRange),
    [drawingRows, meta, stackRange]
  );

  const visibleDrawingIds = useMemo(() => getVisibleDrawingIds(rootNodes), [rootNodes]);

  const currentZById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of drawingRows) {
      map[row.id] = row.zIndex;
    }
    return map;
  }, [drawingRows]);

  const commitOrderPatches = useCallback(
    (nextRootNodes: ObjectTreeRootNode[], nextGrouped: Record<string, ObjectTreeDrawingRow[]>) => {
      if (!chart?.drawings) return;
      const { frontIds, behindIds } = flattenOrderAroundCandles(nextRootNodes, nextGrouped);
      const patches = computeZIndexPatchesForOrder(frontIds, behindIds, currentZById, stackRange);
      if (patches.length > 0) {
        applyUpdateMany(chart, patches);
        setRawDrawings(readRawDrawings(chart));
      }
    },
    [chart, currentZById, stackRange]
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

  const handleContainerClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      setSelectedIds([]);
      setSelectedFolderId(null);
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

  // ── Candles visibility ──────────────────────────────────────
  const handleToggleCandlesVisible = () => {
    const next = !candlesVisible;
    try {
      const renderer = (chart as unknown as { renderer?: { set?: (k: string, v: unknown) => void } })?.renderer;
      renderer?.set?.('candleVisible', next);
      setCandlesVisible(next);
    } catch {
      /* ignore */
    }
  };

  // ── Folder actions ──────────────────────────────────────────
  const handleCreateFolderFromSelection = () => {
    if (selectedIds.length === 0) return;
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
      for (const id of selectedIds) {
        if (drawingsById[id]) {
          nextMap[id] = newFolderId;
        }
      }
      return {
        ...prev,
        folders: [...prev.folders, newFolder],
        folderByDrawingId: nextMap,
        activeFolderId: newFolderId,
      };
    });
    setSelectedFolderId(newFolderId);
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
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedSet = new Set(selectedIds);
    const { frontIds, behindIds } = flattenOrderAroundCandles(rootNodes, groupedDrawings);
    const allOrdered = [...frontIds, ...behindIds];
    const moved = allOrdered.filter((id) => selectedSet.has(id));
    const restFront = frontIds.filter((id) => !selectedSet.has(id));
    const restBehind = behindIds.filter((id) => !selectedSet.has(id));
    const patches = computeZIndexPatchesForOrder(
      [...moved, ...restFront],
      restBehind,
      currentZById,
      stackRange
    );
    if (patches.length > 0) {
      applyUpdateMany(chart, patches);
      setRawDrawings(readRawDrawings(chart));
    }
  };

  const handleSendSelectedToBack = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    const selectedSet = new Set(selectedIds);
    const { frontIds, behindIds } = flattenOrderAroundCandles(rootNodes, groupedDrawings);
    const allOrdered = [...frontIds, ...behindIds];
    const moved = allOrdered.filter((id) => selectedSet.has(id));
    const restFront = frontIds.filter((id) => !selectedSet.has(id));
    const restBehind = behindIds.filter((id) => !selectedSet.has(id));
    const patches = computeZIndexPatchesForOrder(
      restFront,
      [...restBehind, ...moved],
      currentZById,
      stackRange
    );
    if (patches.length > 0) {
      applyUpdateMany(chart, patches);
      setRawDrawings(readRawDrawings(chart));
    }
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0 || !chart?.drawings) return;
    try {
      chart.drawings.removeMany(selectedIds);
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
      if (parsed && parsed.id && (parsed.kind === 'drawing' || parsed.kind === 'folder' || parsed.kind === 'candles')) {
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
      return folderId === null ? pruneOrphanedMeta(nextState, liveIds).next : nextState;
    });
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
        // Reorder into/within target drawing's folder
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
        commitOrderPatches(rootNodes, nextGrouped);
      } else {
        // Target is a root drawing: pull source out to root at target position
        const nextGrouped = { ...groupedDrawings };
        if (sourceRow.folderId) {
          nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
            (c) => c.id !== sourceRow.id
          );
          assignDrawingToFolder(sourceRow.id, null);
        }
        let nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
        const movedNode: ObjectTreeRootNode = { type: 'drawing', id: sourceRow.id };
        const targetIdx = nextRoots.findIndex((n) => n.id === targetRow.id);
        if (targetIdx >= 0) {
          nextRoots.splice(position === 'above' ? targetIdx : targetIdx + 1, 0, movedNode);
        } else {
          nextRoots = [movedNode, ...nextRoots];
        }
        commitOrderPatches(nextRoots, nextGrouped);
      }
      return;
    }

    // Folder or Main Series dropped above/below a root drawing
    if (!targetRow.folderId) {
      const nextRoots = moveRootNode(rootNodes, payload.id, targetRow.id, position);
      commitOrderPatches(nextRoots, groupedDrawings);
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
      // Nest drawing inside target folder at the top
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
      commitOrderPatches(nextRoots, nextGrouped);
      return;
    }

    const position: 'above' | 'below' = ratio < 0.5 ? 'above' : 'below';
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
      const nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
      const targetIdx = nextRoots.findIndex((n) => n.id === targetFolderId);
      if (targetIdx >= 0) {
        nextRoots.splice(position === 'above' ? targetIdx : targetIdx + 1, 0, {
          type: 'drawing',
          id: sourceRow.id,
        });
      }
      commitOrderPatches(nextRoots, nextGrouped);
      return;
    }

    const nextRoots = moveRootNode(rootNodes, payload.id, targetFolderId, position);
    commitOrderPatches(nextRoots, groupedDrawings);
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
    commitOrderPatches(nextRoots, nextGrouped);
  };

  const handleDropOnCandles = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = readDragPayload(e);
    const position = getPointerHalf(e);
    clearDragState();
    if (!payload || payload.kind === 'candles') return;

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
      const nextRoots = rootNodes.filter((n) => n.id !== sourceRow.id);
      const candlesIdx = nextRoots.findIndex((n) => n.id === CANDLES_NODE_ID);
      if (candlesIdx >= 0) {
        nextRoots.splice(position === 'above' ? candlesIdx : candlesIdx + 1, 0, {
          type: 'drawing',
          id: sourceRow.id,
        });
      }
      commitOrderPatches(nextRoots, nextGrouped);
      return;
    }

    const nextRoots = moveRootNode(rootNodes, payload.id, CANDLES_NODE_ID, position);
    commitOrderPatches(nextRoots, groupedDrawings);
  };

  const handleDropOnRoot = (e: React.DragEvent) => {
    e.preventDefault();
    const payload = readDragPayload(e);
    clearDragState();
    if (!payload || payload.kind !== 'drawing') return;
    const sourceRow = drawingsById[payload.id];
    if (!sourceRow || !sourceRow.folderId) return;

    const nextGrouped = { ...groupedDrawings };
    nextGrouped[sourceRow.folderId] = (nextGrouped[sourceRow.folderId] ?? []).filter(
      (c) => c.id !== sourceRow.id
    );
    assignDrawingToFolder(sourceRow.id, null);
    const nextRoots: ObjectTreeRootNode[] = [{ type: 'drawing', id: sourceRow.id }, ...rootNodes];
    commitOrderPatches(nextRoots, nextGrouped);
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
          {drawingRows.length > 0 && (
            <ObjectTreeToolbar
              hasSelection={selectedIds.length > 0}
              onGroupSelected={handleCreateFolderFromSelection}
              onLockSelected={handleLockSelected}
              onHideSelected={handleHideSelected}
              onBringToFront={handleBringSelectedToFront}
              onSendToBack={handleSendSelectedToBack}
              onDeleteSelected={handleDeleteSelected}
            />
          )}

          <div
            className="flex-1 overflow-y-auto px-1 py-1.5 space-y-1"
            onClick={handleContainerClick}
            onDragOver={(e) => {
              e.preventDefault();
            }}
            onDrop={handleDropOnRoot}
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

            {drawingRows.length === 0 && indicatorHandles.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-txt-muted px-6">
                <Layers className="w-8 h-8 text-txt-muted mb-2 opacity-50" />
                <p className="text-[11px] leading-relaxed">No indicators or drawings on the chart.</p>
              </div>
            ) : (
              rootNodes.map((node) => {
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
                      onDrop={handleDropOnCandles}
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
