export interface ObjectTreeFolderNode {
  type: 'folder';
  id: string;
  isCollapsed: boolean;
  childIds: string[];
}

export interface ObjectTreeDrawingNode {
  type: 'drawing';
  id: string;
}

export interface ObjectTreeCandlesNode {
  type: 'candles';
  id: '__candles__';
}

export interface ObjectTreeIndicatorNode {
  type: 'indicator';
  id: string;
}

export type ObjectTreeRootNode =
  | ObjectTreeFolderNode
  | ObjectTreeDrawingNode
  | ObjectTreeIndicatorNode
  | ObjectTreeCandlesNode;

/**
 * Extracts drawing IDs in visual top-to-bottom order in the Object Tree.
 * - Root drawings are included at their position.
 * - Folder children are included only when the folder is expanded.
 * - The Main Series ('candles') sentinel is excluded.
 */
export function getVisibleDrawingIds(rootNodes: ObjectTreeRootNode[]): string[] {
  const visibleIds: string[] = [];
  for (const node of rootNodes) {
    if (node.type === 'folder') {
      if (!node.isCollapsed) {
        for (const childId of node.childIds) {
          visibleIds.push(childId);
        }
      }
    } else if (node.type === 'drawing') {
      visibleIds.push(node.id);
    }
  }
  return visibleIds;
}

/**
 * Inclusive range selection between anchorId and targetId in either direction.
 */
export function calculateRangeSelection(
  visibleIds: string[],
  anchorId: string | null,
  targetId: string
): { selectedIds: string[]; newAnchorId: string } {
  if (!visibleIds.includes(targetId)) {
    return { selectedIds: [targetId], newAnchorId: targetId };
  }
  if (!anchorId || !visibleIds.includes(anchorId)) {
    return { selectedIds: [targetId], newAnchorId: targetId };
  }
  const anchorIdx = visibleIds.indexOf(anchorId);
  const targetIdx = visibleIds.indexOf(targetId);
  const startIdx = Math.min(anchorIdx, targetIdx);
  const endIdx = Math.max(anchorIdx, targetIdx);
  return {
    selectedIds: visibleIds.slice(startIdx, endIdx + 1),
    newAnchorId: anchorId,
  };
}

export interface ResolveSelectionOptions {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  targetId: string;
  currentSelectedIds: string[];
  currentAnchorId: string | null;
  visibleDrawingIds: string[];
}

export interface ResolveSelectionResult {
  nextSelectedIds: string[];
  nextAnchorId: string;
}

/**
 * Pure reducer for Object Tree click selection supporting Shift-range,
 * Ctrl/Meta-toggle, and standard single-select.
 */
export function resolveObjectTreeClickSelection({
  shiftKey,
  ctrlKey,
  metaKey,
  targetId,
  currentSelectedIds,
  currentAnchorId,
  visibleDrawingIds,
}: ResolveSelectionOptions): ResolveSelectionResult {
  if (shiftKey) {
    let effectiveAnchor = currentAnchorId;
    if (!effectiveAnchor || !visibleDrawingIds.includes(effectiveAnchor)) {
      effectiveAnchor = currentSelectedIds.find((id) => visibleDrawingIds.includes(id)) ?? null;
    }
    const { selectedIds, newAnchorId } = calculateRangeSelection(
      visibleDrawingIds,
      effectiveAnchor,
      targetId
    );
    return {
      nextSelectedIds: selectedIds,
      nextAnchorId: newAnchorId,
    };
  }

  if (ctrlKey || metaKey) {
    const isAlreadySelected = currentSelectedIds.includes(targetId);
    const nextSelectedIds = isAlreadySelected
      ? currentSelectedIds.filter((id) => id !== targetId)
      : [...currentSelectedIds, targetId];
    return {
      nextSelectedIds,
      nextAnchorId: targetId,
    };
  }

  return {
    nextSelectedIds: [targetId],
    nextAnchorId: targetId,
  };
}
