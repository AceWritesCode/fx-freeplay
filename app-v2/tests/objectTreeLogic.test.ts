import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getVisibleDrawingIds,
  resolveObjectTreeClickSelection,
} from '../src/features/charting-workspace/panels/object-tree/objectTreeSelection.ts';
import {
  CANDLES_NODE_ID,
  buildObjectTreeHierarchy,
  buildUnifiedTreeHierarchy,
  computeUnifiedZWrites,
  computeZIndexPatchesForOrder,
  flattenOrderAroundCandles,
  moveRootNode,
  pruneOrphanedMeta,
  type ObjectTreeDrawingRow,
  type ObjectTreeMetaState,
} from '../src/features/charting-workspace/panels/object-tree/objectTreeStore.ts';

function row(id: string, zIndex: number, folderId: string | null = null): ObjectTreeDrawingRow {
  return {
    id,
    type: 'trendline',
    group: 'lines',
    label: id,
    paneId: 'main',
    zIndex,
    hidden: false,
    locked: false,
    folderId,
  };
}

describe('Object Tree selection', () => {
  it('excludes collapsed folder children from visible IDs and Shift-range selection', () => {
    const visible = getVisibleDrawingIds([
      { type: 'drawing', id: 'd1' },
      { type: 'folder', id: 'f1', isCollapsed: true, childIds: ['c1', 'c2'] },
      { type: 'candles', id: CANDLES_NODE_ID },
      { type: 'folder', id: 'f2', isCollapsed: false, childIds: ['c3', 'c4'] },
      { type: 'drawing', id: 'd2' },
    ]);

    assert.deepEqual(visible, ['d1', 'c3', 'c4', 'd2']);

    // Shift-click forward from d1 to c4 selects d1, c3, c4 (skips collapsed c1, c2 and candles)
    const forward = resolveObjectTreeClickSelection({
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      targetId: 'c4',
      currentSelectedIds: ['d1'],
      currentAnchorId: 'd1',
      visibleDrawingIds: visible,
    });
    assert.deepEqual(forward.nextSelectedIds, ['d1', 'c3', 'c4']);
    assert.equal(forward.nextAnchorId, 'd1');

    // Shift-click backward from d2 to c3
    const backward = resolveObjectTreeClickSelection({
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      targetId: 'c3',
      currentSelectedIds: ['d2'],
      currentAnchorId: 'd2',
      visibleDrawingIds: visible,
    });
    assert.deepEqual(backward.nextSelectedIds, ['c3', 'c4', 'd2']);
  });

  it('supports Ctrl/Meta toggle selection', () => {
    const added = resolveObjectTreeClickSelection({
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
      targetId: 'd2',
      currentSelectedIds: ['d1'],
      currentAnchorId: 'd1',
      visibleDrawingIds: ['d1', 'd2', 'd3'],
    });
    assert.deepEqual(added.nextSelectedIds, ['d1', 'd2']);

    const removed = resolveObjectTreeClickSelection({
      shiftKey: false,
      ctrlKey: false,
      metaKey: true,
      targetId: 'd1',
      currentSelectedIds: ['d1', 'd2'],
      currentAnchorId: 'd2',
      visibleDrawingIds: ['d1', 'd2', 'd3'],
    });
    assert.deepEqual(removed.nextSelectedIds, ['d2']);
  });
});

describe('Object Tree hierarchy & z-index patches', () => {
  it('orders drawings and folders front-to-back around Main Series candles', () => {
    const meta: ObjectTreeMetaState = {
      folders: [
        { id: 'f1', name: 'Group 1', isCollapsed: false, isLocked: false, isVisible: true },
      ],
      folderByDrawingId: { d2: 'f1', d3: 'f1' },
      customNames: {},
      activeFolderId: 'f1',
    };
    const drawings = [
      row('d_back', -5),
      row('d1', 10),
      row('d2', 5, 'f1'),
      row('d3', 15, 'f1'),
    ];
    const stackRange = { front: 2, back: 0, price: 2 };

    const { rootNodes, groupedDrawings } = buildObjectTreeHierarchy(drawings, meta, stackRange);
    // f1 inherits max child zIndex (15) so it sits above d1 (10), both above candles (2), d_back (-5) below
    assert.deepEqual(
      rootNodes.map((n) => n.id),
      ['f1', 'd1', CANDLES_NODE_ID, 'd_back']
    );
    assert.deepEqual(
      groupedDrawings.f1.map((c) => c.id),
      ['d3', 'd2']
    );
  });

  it('computes z-index patches when moving a folder below candles', () => {
    const meta: ObjectTreeMetaState = {
      folders: [
        { id: 'f1', name: 'Group 1', isCollapsed: false, isLocked: false, isVisible: true },
      ],
      folderByDrawingId: { d2: 'f1', d3: 'f1' },
      customNames: {},
      activeFolderId: null,
    };
    const drawings = [row('d1', 10), row('d2', 5, 'f1'), row('d3', 15, 'f1')];
    const stackRange = { front: 2, back: 0, price: 2 };
    const { rootNodes, groupedDrawings } = buildObjectTreeHierarchy(drawings, meta, stackRange);

    const moved = moveRootNode(rootNodes, 'f1', CANDLES_NODE_ID, 'below');
    assert.deepEqual(
      moved.map((n) => n.id),
      ['d1', CANDLES_NODE_ID, 'f1']
    );

    const { frontIds, behindIds } = flattenOrderAroundCandles(moved, groupedDrawings);
    assert.deepEqual(frontIds, ['d1']);
    assert.deepEqual(behindIds, ['d3', 'd2']);

    const patches = computeZIndexPatchesForOrder(
      frontIds,
      behindIds,
      { d1: 10, d2: 5, d3: 15 },
      stackRange
    );
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.patch.zIndex]));
    assert.ok(byId.d1 >= 3, 'front drawing stays strictly above candles');
    assert.ok(byId.d3 <= -1, 'first folder child moves strictly behind candles');
    assert.ok(byId.d2 < byId.d3, 'folder child order is preserved behind candles');
  });

  it('prunes stale drawing metadata while preserving explicitly created folders', () => {
    const meta: ObjectTreeMetaState = {
      folders: [
        { id: 'f1', name: 'Group 1', isCollapsed: false, isLocked: false, isVisible: true },
        { id: 'f2', name: 'Group 2', isCollapsed: false, isLocked: false, isVisible: true },
      ],
      folderByDrawingId: { d1: 'f1', d_gone: 'f2' },
      customNames: { d1: 'Trend', d_gone: 'Old' },
      activeFolderId: 'f2',
    };

    const { next, changed } = pruneOrphanedMeta(meta, new Set(['d1']));
    assert.equal(changed, true);
    assert.deepEqual(next.folders.map((f) => f.id), ['f1', 'f2']);
    assert.deepEqual(next.folderByDrawingId, { d1: 'f1' });
    assert.deepEqual(next.customNames, { d1: 'Trend' });
    assert.equal(next.activeFolderId, 'f2');
  });

  it('keeps newly created empty folders visible at the top of the unified tree', () => {
    const meta: ObjectTreeMetaState = {
      folders: [
        { id: 'f_empty', name: 'Group 1', isCollapsed: false, isLocked: false, isVisible: true },
      ],
      folderByDrawingId: {},
      customNames: {},
      activeFolderId: 'f_empty',
    };

    const { rootNodes } = buildUnifiedTreeHierarchy([row('dw1', 1)], [], 0, meta);
    assert.deepEqual(
      rootNodes.map((n) => n.id),
      ['f_empty', 'dw1', CANDLES_NODE_ID]
    );
  });

  it('orders drawings, indicators, and candles in a unified z-stack and swaps candles above indicator', () => {
    const meta: ObjectTreeMetaState = {
      folders: [],
      folderByDrawingId: {},
      customNames: {},
      activeFolderId: null,
    };
    // Default Vela state: drawing z=1, EMA z=0, candles z=0
    const { rootNodes, groupedDrawings } = buildUnifiedTreeHierarchy(
      [row('dw1', 1)],
      [{ id: 'ema1', zIndex: 0 }],
      0,
      meta
    );
    assert.deepEqual(
      rootNodes.map((n) => n.id),
      ['dw1', 'ema1', CANDLES_NODE_ID]
    );

    // Drag candles above EMA
    const moved = moveRootNode(rootNodes, CANDLES_NODE_ID, 'ema1', 'above');
    assert.deepEqual(
      moved.map((n) => n.id),
      ['dw1', CANDLES_NODE_ID, 'ema1']
    );

    const writes = computeUnifiedZWrites(
      moved,
      groupedDrawings,
      { dw1: 1 },
      { ema1: 0 },
      0
    );
    assert.equal(writes.candleZ, 2);
    assert.deepEqual(writes.seriesWrites, [{ id: 'ema1', z: 1 }]);
    assert.deepEqual(writes.drawingPatches, [{ id: 'dw1', patch: { zIndex: 3 } }]);
  });
});
