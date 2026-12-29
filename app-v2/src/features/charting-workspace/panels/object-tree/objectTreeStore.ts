import type { DrawingToolItem } from '../../types/workspace.ts';
import type { ObjectTreeRootNode } from './objectTreeSelection.ts';

export const OBJECT_TREE_META_PREFIX = 'fx_v2_object_tree_meta::';
export const CANDLES_NODE_ID = '__candles__';

export interface ObjectTreeFolderMeta {
  id: string;
  name: string;
  isCollapsed: boolean;
  isLocked: boolean;
  isVisible: boolean;
}

export interface ObjectTreeMetaState {
  folders: ObjectTreeFolderMeta[];
  folderByDrawingId: Record<string, string>;
  customNames: Record<string, string>;
  activeFolderId: string | null;
}

export interface ObjectTreeDrawingRow {
  id: string;
  type: string;
  group: DrawingToolItem['group'];
  label: string;
  paneId: string;
  zIndex: number;
  hidden: boolean;
  locked: boolean;
  folderId: string | null;
}

export interface PaneStackRange {
  front: number;
  back: number;
  price?: number;
}

export function createEmptyObjectTreeMeta(): ObjectTreeMetaState {
  return {
    folders: [],
    folderByDrawingId: {},
    customNames: {},
    activeFolderId: null,
  };
}

function getStorageKey(symbol: string): string {
  return `${OBJECT_TREE_META_PREFIX}${symbol.trim().toUpperCase()}`;
}

export function loadObjectTreeMeta(symbol: string | null | undefined): ObjectTreeMetaState {
  if (!symbol || typeof window === 'undefined' || !window.localStorage) {
    return createEmptyObjectTreeMeta();
  }
  try {
    const raw = window.localStorage.getItem(getStorageKey(symbol));
    if (!raw) return createEmptyObjectTreeMeta();
    const parsed = JSON.parse(raw) as Partial<ObjectTreeMetaState>;
    const folders: ObjectTreeFolderMeta[] = Array.isArray(parsed.folders)
      ? parsed.folders
          .filter(
            (f): f is ObjectTreeFolderMeta =>
              Boolean(f && typeof f.id === 'string' && typeof f.name === 'string')
          )
          .map((f) => ({
            id: f.id,
            name: f.name,
            isCollapsed: Boolean(f.isCollapsed),
            isLocked: Boolean(f.isLocked),
            isVisible: f.isVisible !== false,
          }))
      : [];
    const folderIds = new Set(folders.map((f) => f.id));
    const folderByDrawingId: Record<string, string> = {};
    if (parsed.folderByDrawingId && typeof parsed.folderByDrawingId === 'object') {
      for (const [dwId, fId] of Object.entries(parsed.folderByDrawingId)) {
        if (typeof fId === 'string' && folderIds.has(fId)) {
          folderByDrawingId[dwId] = fId;
        }
      }
    }
    const customNames: Record<string, string> = {};
    if (parsed.customNames && typeof parsed.customNames === 'object') {
      for (const [dwId, name] of Object.entries(parsed.customNames)) {
        if (typeof name === 'string' && name.trim()) {
          customNames[dwId] = name.trim();
        }
      }
    }
    const activeFolderId =
      typeof parsed.activeFolderId === 'string' && folderIds.has(parsed.activeFolderId)
        ? parsed.activeFolderId
        : null;
    return { folders, folderByDrawingId, customNames, activeFolderId };
  } catch {
    return createEmptyObjectTreeMeta();
  }
}

export function saveObjectTreeMeta(
  symbol: string | null | undefined,
  state: ObjectTreeMetaState
): void {
  if (!symbol || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(getStorageKey(symbol), JSON.stringify(state));
  } catch {
    // Ignore localStorage quota/access errors
  }
}

export function generateFolderId(): string {
  return `folder_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getNextFolderName(existingFolders: ObjectTreeFolderMeta[]): string {
  let maxNum = 0;
  for (const f of existingFolders) {
    const m = /^Group\s+(\d+)$/i.exec(f.name.trim());
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `Group ${maxNum + 1}`;
}

/**
 * Returns the z-index threshold separating drawings in front of Main Series (candles)
 * from drawings behind Main Series.
 */
export function getCandlesSplitZ(stackRange: PaneStackRange | null | undefined): number {
  if (!stackRange) return 0;
  if (typeof stackRange.price === 'number' && Number.isFinite(stackRange.price)) {
    return stackRange.price;
  }
  return stackRange.front;
}

/**
 * Drops folders that no longer contain any live drawing IDs and prunes stale mappings.
 */
export function pruneOrphanedMeta(
  meta: ObjectTreeMetaState,
  liveDrawingIds: Set<string>
): { next: ObjectTreeMetaState; changed: boolean } {
  let changed = false;
  const nextFolderByDrawingId: Record<string, string> = {};
  const referencedFolders = new Set<string>();

  for (const [dwId, fId] of Object.entries(meta.folderByDrawingId)) {
    if (liveDrawingIds.has(dwId)) {
      nextFolderByDrawingId[dwId] = fId;
      referencedFolders.add(fId);
    } else {
      changed = true;
    }
  }

  const nextCustomNames: Record<string, string> = {};
  for (const [dwId, name] of Object.entries(meta.customNames)) {
    if (liveDrawingIds.has(dwId)) {
      nextCustomNames[dwId] = name;
    } else {
      changed = true;
    }
  }

  const nextFolders = meta.folders.filter((f) => referencedFolders.has(f.id));
  if (nextFolders.length !== meta.folders.length) {
    changed = true;
  }

  const nextActiveFolderId =
    meta.activeFolderId && referencedFolders.has(meta.activeFolderId)
      ? meta.activeFolderId
      : null;
  if (nextActiveFolderId !== meta.activeFolderId) {
    changed = true;
  }

  if (!changed) {
    return { next: meta, changed: false };
  }

  return {
    next: {
      folders: nextFolders,
      folderByDrawingId: nextFolderByDrawingId,
      customNames: nextCustomNames,
      activeFolderId: nextActiveFolderId,
    },
    changed: true,
  };
}

/**
 * Builds the visual top-to-bottom Object Tree hierarchy sorted by live Vela zIndex.
 * Front-most items appear at the top; the Main Series ('candles') row sits between
 * drawings with zIndex >= splitZ and drawings with zIndex < splitZ.
 * Each folder is positioned at its front-most child's zIndex.
 */
export function buildObjectTreeHierarchy(
  drawings: ObjectTreeDrawingRow[],
  meta: ObjectTreeMetaState,
  stackRange: PaneStackRange | null | undefined
): {
  rootNodes: ObjectTreeRootNode[];
  groupedDrawings: Record<string, ObjectTreeDrawingRow[]>;
  drawingsById: Record<string, ObjectTreeDrawingRow>;
  foldersById: Record<string, ObjectTreeFolderMeta>;
} {
  const splitZ = getCandlesSplitZ(stackRange);
  const drawingsById: Record<string, ObjectTreeDrawingRow> = {};
  const foldersById: Record<string, ObjectTreeFolderMeta> = {};
  const groupedDrawings: Record<string, ObjectTreeDrawingRow[]> = {};

  for (const f of meta.folders) {
    foldersById[f.id] = f;
    groupedDrawings[f.id] = [];
  }

  const rootEntries: Array<{
    node: ObjectTreeRootNode;
    zIndex: number;
    tieBreak: string;
  }> = [];

  for (const row of drawings) {
    drawingsById[row.id] = row;
    const fId = row.folderId && foldersById[row.folderId] ? row.folderId : null;
    if (fId) {
      groupedDrawings[fId].push(row);
    } else {
      rootEntries.push({
        node: { type: 'drawing', id: row.id },
        zIndex: row.zIndex,
        tieBreak: row.id,
      });
    }
  }

  for (const folder of meta.folders) {
    const children = groupedDrawings[folder.id];
    if (!children || children.length === 0) continue;
    // Sort folder children front-most (highest zIndex) to back-most
    children.sort((a, b) => {
      if (b.zIndex !== a.zIndex) return b.zIndex - a.zIndex;
      return b.id.localeCompare(a.id, undefined, { numeric: true });
    });
    const maxChildZ = children[0].zIndex;
    rootEntries.push({
      node: {
        type: 'folder',
        id: folder.id,
        isCollapsed: folder.isCollapsed,
        childIds: children.map((c) => c.id),
      },
      zIndex: maxChildZ,
      tieBreak: folder.id,
    });
  }

  // Sort root entries front-most (highest zIndex) first
  rootEntries.sort((a, b) => {
    if (b.zIndex !== a.zIndex) return b.zIndex - a.zIndex;
    return b.tieBreak.localeCompare(a.tieBreak, undefined, { numeric: true });
  });

  const above: ObjectTreeRootNode[] = [];
  const below: ObjectTreeRootNode[] = [];
  for (const entry of rootEntries) {
    if (entry.zIndex >= splitZ) {
      above.push(entry.node);
    } else {
      below.push(entry.node);
    }
  }

  const rootNodes: ObjectTreeRootNode[] = [
    ...above,
    { type: 'candles', id: CANDLES_NODE_ID },
    ...below,
  ];

  return { rootNodes, groupedDrawings, drawingsById, foldersById };
}

/**
 * Flattens a visual root-node order (containing 'candles') into front-of-candles
 * and behind-candles drawing ID lists, each ordered front-most to back-most.
 */
export function flattenOrderAroundCandles(
  rootNodes: ObjectTreeRootNode[],
  groupedDrawings: Record<string, ObjectTreeDrawingRow[]>
): { frontIds: string[]; behindIds: string[] } {
  const frontIds: string[] = [];
  const behindIds: string[] = [];
  let seenCandles = false;

  for (const node of rootNodes) {
    if (node.type === 'candles') {
      seenCandles = true;
      continue;
    }
    const target = seenCandles ? behindIds : frontIds;
    if (node.type === 'drawing') {
      target.push(node.id);
    } else if (node.type === 'folder') {
      const children = groupedDrawings[node.id] ?? [];
      for (const c of children) {
        target.push(c.id);
      }
    }
  }

  return { frontIds, behindIds };
}

/**
 * Computes Vela drawing zIndex patches for front-of-candles and behind-candles
 * drawing lists (each ordered front-most -> back-most).
 * Only emits patches for drawings whose zIndex actually changes.
 */
export function computeZIndexPatchesForOrder(
  frontIds: string[],
  behindIds: string[],
  currentZById: Record<string, number>,
  stackRange: PaneStackRange | null | undefined
): Array<{ id: string; patch: { zIndex: number } }> {
  const frontFloor = stackRange
    ? Math.ceil(Math.max(stackRange.front, stackRange.price ?? stackRange.front)) + 1
    : 1;
  const backCeil = stackRange
    ? Math.floor(Math.min(stackRange.back, stackRange.price ?? stackRange.back)) - 1
    : -1;

  const patches: Array<{ id: string; patch: { zIndex: number } }> = [];

  for (let i = 0; i < frontIds.length; i += 1) {
    const id = frontIds[i];
    const targetZ = frontFloor + (frontIds.length - 1 - i);
    if (currentZById[id] !== targetZ) {
      patches.push({ id, patch: { zIndex: targetZ } });
    }
  }

  for (let i = 0; i < behindIds.length; i += 1) {
    const id = behindIds[i];
    const targetZ = backCeil - i;
    if (currentZById[id] !== targetZ) {
      patches.push({ id, patch: { zIndex: targetZ } });
    }
  }

  return patches;
}

export interface ObjectTreeIndicatorRow {
  id: string;
  zIndex: number;
}

export interface UnifiedZWrites {
  candleZ: number | null;
  seriesWrites: Array<{ id: string; z: number }>;
  drawingPatches: Array<{ id: string; patch: { zIndex: number } }>;
}

/**
 * Builds the unified top-to-bottom Object Tree hierarchy combining drawings, folders,
 * price-pane overlay indicators, and Main Series (candles) sorted by live Vela zIndex.
 *
 * When zIndex ties (e.g. default indicator z=0 vs candles z=0), Vela paints:
 *   drawings (front) -> indicators -> candles (back)
 */
export function buildUnifiedTreeHierarchy(
  drawings: ObjectTreeDrawingRow[],
  priceIndicators: ObjectTreeIndicatorRow[],
  candleZ: number,
  meta: ObjectTreeMetaState
): {
  rootNodes: ObjectTreeRootNode[];
  groupedDrawings: Record<string, ObjectTreeDrawingRow[]>;
  drawingsById: Record<string, ObjectTreeDrawingRow>;
  foldersById: Record<string, ObjectTreeFolderMeta>;
} {
  const drawingsById: Record<string, ObjectTreeDrawingRow> = {};
  const foldersById: Record<string, ObjectTreeFolderMeta> = {};
  const groupedDrawings: Record<string, ObjectTreeDrawingRow[]> = {};

  for (const f of meta.folders) {
    foldersById[f.id] = f;
    groupedDrawings[f.id] = [];
  }

  // Higher rank paints in front on zIndex ties
  const KIND_RANK: Record<ObjectTreeRootNode['type'], number> = {
    drawing: 3,
    folder: 3,
    indicator: 2,
    candles: 1,
  };

  const rootEntries: Array<{
    node: ObjectTreeRootNode;
    zIndex: number;
    rank: number;
    tieBreak: string;
  }> = [];

  for (const row of drawings) {
    drawingsById[row.id] = row;
    const fId = row.folderId && foldersById[row.folderId] ? row.folderId : null;
    if (fId) {
      groupedDrawings[fId].push(row);
    } else {
      rootEntries.push({
        node: { type: 'drawing', id: row.id },
        zIndex: row.zIndex,
        rank: KIND_RANK.drawing,
        tieBreak: row.id,
      });
    }
  }

  for (const folder of meta.folders) {
    const children = groupedDrawings[folder.id];
    if (!children || children.length === 0) continue;
    children.sort((a, b) => {
      if (b.zIndex !== a.zIndex) return b.zIndex - a.zIndex;
      return b.id.localeCompare(a.id, undefined, { numeric: true });
    });
    rootEntries.push({
      node: {
        type: 'folder',
        id: folder.id,
        isCollapsed: folder.isCollapsed,
        childIds: children.map((c) => c.id),
      },
      zIndex: children[0].zIndex,
      rank: KIND_RANK.folder,
      tieBreak: folder.id,
    });
  }

  for (const ind of priceIndicators) {
    rootEntries.push({
      node: { type: 'indicator', id: ind.id },
      zIndex: ind.zIndex,
      rank: KIND_RANK.indicator,
      tieBreak: ind.id,
    });
  }

  rootEntries.push({
    node: { type: 'candles', id: CANDLES_NODE_ID },
    zIndex: candleZ,
    rank: KIND_RANK.candles,
    tieBreak: CANDLES_NODE_ID,
  });

  rootEntries.sort((a, b) => {
    if (b.zIndex !== a.zIndex) return b.zIndex - a.zIndex;
    if (b.rank !== a.rank) return b.rank - a.rank;
    return b.tieBreak.localeCompare(a.tieBreak, undefined, { numeric: true });
  });

  return {
    rootNodes: rootEntries.map((e) => e.node),
    groupedDrawings,
    drawingsById,
    foldersById,
  };
}

/**
 * Assigns strictly descending integer z-index keys across all unified main-pane layers
 * (drawings, folder children, price-pane overlay indicators, and Main Series candles).
 * Only emits writes for layers whose zIndex actually changes.
 */
export function computeUnifiedZWrites(
  rootNodes: ObjectTreeRootNode[],
  groupedDrawings: Record<string, ObjectTreeDrawingRow[]>,
  currentDrawingZ: Record<string, number>,
  currentIndicatorZ: Record<string, number>,
  currentCandleZ: number
): UnifiedZWrites {
  const flat: Array<{ kind: 'drawing' | 'indicator' | 'candles'; id: string }> = [];

  for (const node of rootNodes) {
    if (node.type === 'candles') {
      flat.push({ kind: 'candles', id: CANDLES_NODE_ID });
    } else if (node.type === 'indicator') {
      flat.push({ kind: 'indicator', id: node.id });
    } else if (node.type === 'drawing') {
      flat.push({ kind: 'drawing', id: node.id });
    } else if (node.type === 'folder') {
      const children = groupedDrawings[node.id] ?? [];
      for (const child of children) {
        flat.push({ kind: 'drawing', id: child.id });
      }
    }
  }

  let nextCandleZ: number | null = null;
  const seriesWrites: Array<{ id: string; z: number }> = [];
  const drawingPatches: Array<{ id: string; patch: { zIndex: number } }> = [];

  const total = flat.length;
  for (let i = 0; i < total; i += 1) {
    const item = flat[i];
    const targetZ = total - i; // 1..total ascending back-to-front
    if (item.kind === 'candles') {
      if (currentCandleZ !== targetZ) {
        nextCandleZ = targetZ;
      }
    } else if (item.kind === 'indicator') {
      if (currentIndicatorZ[item.id] !== targetZ) {
        seriesWrites.push({ id: item.id, z: targetZ });
      }
    } else if (currentDrawingZ[item.id] !== targetZ) {
      drawingPatches.push({ id: item.id, patch: { zIndex: targetZ } });
    }
  }

  return { candleZ: nextCandleZ, seriesWrites, drawingPatches };
}

/**
 * Moves a root item (drawing, folder, indicator, or candles sentinel) relative to a target root item.
 * Returns a new root node order array without mutating the input.
 */
export function moveRootNode(
  rootNodes: ObjectTreeRootNode[],
  sourceNodeId: string,
  targetNodeId: string,
  position: 'above' | 'below'
): ObjectTreeRootNode[] {
  if (sourceNodeId === targetNodeId) return rootNodes;
  const sourceIdx = rootNodes.findIndex((n) => n.id === sourceNodeId);
  const targetIdx = rootNodes.findIndex((n) => n.id === targetNodeId);
  if (sourceIdx < 0 || targetIdx < 0) return rootNodes;

  const next = [...rootNodes];
  const [moved] = next.splice(sourceIdx, 1);
  const adjustedTargetIdx = next.findIndex((n) => n.id === targetNodeId);
  const insertIdx = position === 'above' ? adjustedTargetIdx : adjustedTargetIdx + 1;
  next.splice(insertIdx, 0, moved);
  return next;
}
