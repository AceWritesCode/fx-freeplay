import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { DEFAULT_LAYOUT, WIDGET_REGISTRY } from '../config/widgetRegistry';

const BOARDS_STORAGE_KEY = 'trade_journal_dashboard_boards_v8';
const ACTIVE_BOARD_KEY = 'trade_journal_dashboard_active_board_id';

export function sanitizeLayout(layout) {
  if (!Array.isArray(layout)) return DEFAULT_LAYOUT;
  if (layout.length === 0) return [];

  const defaultMap = new Map(DEFAULT_LAYOUT.map(d => [d.i, d]));

  return layout.map(item => {
    const def = defaultMap.get(item.i);
    const regDef = WIDGET_REGISTRY[item.i]?.defaultLayout;
    const minW = regDef?.minW || def?.minW || 2;
    const minH = regDef?.minH || def?.minH || 30;

    // Height: enforce per-widget minimum up to 500 (2500px)
    const targetH = Math.min(500, Math.max(minH, item.h || def?.h || 44));
    // Y position: ensure non-negative
    const targetY = Math.max(0, item.y || 0);

    // Ensure width is strictly bounded by [minW, 12]
    const rawW = (item.w || 0) > 12 ? (def?.w || 4) : (item.w || def?.w || 4);
    const clampedW = Math.min(12, Math.max(minW, rawW));
    const rawX = (item.x || 0) > 11 ? (def?.x || 0) : (item.x || 0);
    const clampedX = Math.min(12 - clampedW, Math.max(0, rawX));

    return {
      ...item,
      x: clampedX,
      y: targetY,
      w: clampedW,
      h: targetH,
      minW,
      minH
    };
  });
}

const DashboardLayoutContext = createContext(null);

export function DashboardLayoutProvider({ children }) {
  const [isEditMode, setIsEditMode] = useState(false);
  const [isCatalogueOpen, setIsCatalogueOpen] = useState(false);

  // Load saved boards or fallback to default
  const [boards, setBoards] = useState(() => {
    try {
      // Actively purge all legacy keys that could hold corrupted inflated layouts
      localStorage.removeItem('trade_journal_dashboard_boards_v1');
      localStorage.removeItem('trade_journal_dashboard_boards_v2');
      localStorage.removeItem('trade_journal_dashboard_boards_v3');
      localStorage.removeItem('trade_journal_dashboard_boards_v4');
      localStorage.removeItem('trade_journal_dashboard_boards_v5');
      localStorage.removeItem('trade_journal_dashboard_boards_v6');
      localStorage.removeItem('trade_journal_dashboard_layout_v1');

      const stored = localStorage.getItem(BOARDS_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sanitized = parsed.map(b => ({
            ...b,
            layout: sanitizeLayout(b.layout)
          }));
          if (sanitized.every(b => b.layout.every(it => (it.h || 0) <= 500))) {
            return sanitized;
          }
        }
      }

      return [
        { id: 'board_1', name: 'Board 1', isPinned: true, layout: DEFAULT_LAYOUT }
      ];
    } catch {
      return [
        { id: 'board_1', name: 'Board 1', isPinned: true, layout: DEFAULT_LAYOUT }
      ];
    }
  });

  const [activeBoardId, setActiveBoardId] = useState(() => {
    try {
      const storedId = localStorage.getItem(ACTIVE_BOARD_KEY);
      if (storedId) return storedId;
    } catch {}
    return 'board_1';
  });

  const activeBoard = boards.find(b => b.id === activeBoardId) || boards[0] || {
    id: 'board_1',
    name: 'Board 1',
    layout: DEFAULT_LAYOUT
  };

  const [currentLayout, setCurrentLayout] = useState(() => sanitizeLayout(activeBoard.layout) || DEFAULT_LAYOUT);
  const layoutRef = useRef(currentLayout);

  useEffect(() => {
    layoutRef.current = currentLayout;
  }, [currentLayout]);

  // Sync current layout when active board changes
  useEffect(() => {
    const target = boards.find(b => b.id === activeBoardId) || boards[0];
    if (target && target.layout) {
      const sanitized = sanitizeLayout(target.layout);
      layoutRef.current = sanitized;
      setCurrentLayout(sanitized);
    }
  }, [activeBoardId, boards]);

  const persistBoards = (updatedBoards, nextActiveId) => {
    try {
      localStorage.setItem(BOARDS_STORAGE_KEY, JSON.stringify(updatedBoards));
      if (nextActiveId) {
        localStorage.setItem(ACTIVE_BOARD_KEY, nextActiveId);
      }
    } catch (e) {
      console.error('Failed to persist boards:', e);
    }
  };

  const handleSelectBoard = (boardId) => {
    const target = boards.find(b => b.id === boardId);
    if (!target) return;
    setActiveBoardId(boardId);
    setCurrentLayout(target.layout || DEFAULT_LAYOUT);
    persistBoards(boards, boardId);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleCreateBoard = () => {
    let maxNum = 0;
    boards.forEach(b => {
      const match = (b.name || '').match(/Board\s+(\d+)/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    });
    const nextNum = Math.max(boards.length + 1, maxNum + 1);
    const newBoard = {
      id: `board_${Date.now()}`,
      name: `Board ${nextNum}`,
      isPinned: false,
      layout: [] // Empty canvas so user can add widgets one by one
    };
    const updated = [...boards, newBoard];
    setBoards(updated);
    setActiveBoardId(newBoard.id);
    layoutRef.current = [];
    setCurrentLayout([]);
    setIsEditMode(true);
    setIsCatalogueOpen(true);
    persistBoards(updated, newBoard.id);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleRenameBoard = (boardId, newName) => {
    const updated = boards.map(b => (b.id === boardId ? { ...b, name: newName } : b));
    setBoards(updated);
    persistBoards(updated, activeBoardId);
  };

  const handleDeleteBoard = (boardId) => {
    if (boards.length <= 1) return;
    const updated = boards.filter(b => b.id !== boardId);
    let nextActive = activeBoardId;
    if (activeBoardId === boardId) {
      nextActive = updated[0].id;
      setCurrentLayout(updated[0].layout || DEFAULT_LAYOUT);
    }
    setBoards(updated);
    setActiveBoardId(nextActive);
    persistBoards(updated, nextActive);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleTogglePinBoard = (boardId) => {
    const updated = boards.map(b => (b.id === boardId ? { ...b, isPinned: !b.isPinned } : b));
    setBoards(updated);
    persistBoards(updated, activeBoardId);
  };

  const handleLayoutChange = useCallback((newLayout) => {
    if (!isEditMode) return;
    layoutRef.current = sanitizeLayout(newLayout);
  }, [isEditMode]);

  const handleCommitLayout = useCallback((finalLayout) => {
    if (!isEditMode) return;
    const cleanLayout = sanitizeLayout(finalLayout || layoutRef.current);
    layoutRef.current = cleanLayout;
    setCurrentLayout(cleanLayout);
  }, [isEditMode]);

  const handleSave = () => {
    const layoutToSave = sanitizeLayout(layoutRef.current || currentLayout);
    const updated = boards.map(b =>
      b.id === activeBoardId ? { ...b, layout: layoutToSave } : b
    );
    setBoards(updated);
    persistBoards(updated, activeBoardId);
    setIsEditMode(false);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleCancel = () => {
    const target = boards.find(b => b.id === activeBoardId);
    const fallback = sanitizeLayout(target?.layout || DEFAULT_LAYOUT);
    layoutRef.current = fallback;
    setCurrentLayout(fallback);
    setIsEditMode(false);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleToggleEditMode = () => {
    if (isEditMode) {
      handleSave();
    } else {
      setIsEditMode(true);
    }
  };

  const handleResetToDefault = () => {
    if (window.confirm(`Reset "${activeBoard.name}" to the default institutional layout?`)) {
      const sanitized = sanitizeLayout(DEFAULT_LAYOUT);
      layoutRef.current = sanitized;
      setCurrentLayout(sanitized);
      const updated = boards.map(b =>
        b.id === activeBoardId ? { ...b, layout: sanitized } : b
      );
      setBoards(updated);
      persistBoards(updated, activeBoardId);
      setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
    }
  };

  const handleRemoveWidget = (widgetId) => {
    const next = (layoutRef.current || currentLayout).filter((item) => item.i !== widgetId);
    layoutRef.current = next;
    setCurrentLayout(next);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const handleAddWidget = (widgetMeta) => {
    const currentList = layoutRef.current || currentLayout;
    if (currentList.some((item) => item.i === widgetMeta.id)) return;

    let maxY = 0;
    currentList.forEach((item) => {
      const bottom = (item.y || 0) + (item.h || 0);
      if (bottom > maxY) maxY = bottom;
    });

    const minW = widgetMeta.defaultLayout?.minW || 2;
    const minH = widgetMeta.defaultLayout?.minH || 30;
    const defaultW = Math.min(12, Math.max(minW, widgetMeta.defaultLayout?.w || 4));
    const defaultH = Math.min(500, Math.max(minH, widgetMeta.defaultLayout?.h || 44));

    const newItem = {
      i: widgetMeta.id,
      x: 0,
      y: maxY,
      w: defaultW,
      h: defaultH,
      minW,
      minH
    };

    const next = [...currentList, newItem];
    layoutRef.current = next;
    setCurrentLayout(next);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
  };

  const value = {
    isEditMode,
    setIsEditMode,
    handleToggleEditMode,
    isCatalogueOpen,
    setIsCatalogueOpen,
    boards,
    activeBoardId,
    activeBoard,
    currentLayout,
    setCurrentLayout,
    layoutRef,
    handleSelectBoard,
    handleCreateBoard,
    handleRenameBoard,
    handleDeleteBoard,
    handleTogglePinBoard,
    handleLayoutChange,
    handleCommitLayout,
    handleSave,
    handleCancel,
    handleResetToDefault,
    handleRemoveWidget,
    handleAddWidget
  };

  return (
    <DashboardLayoutContext.Provider value={value}>
      {children}
    </DashboardLayoutContext.Provider>
  );
}

export function useDashboardLayout() {
  const context = useContext(DashboardLayoutContext);
  if (!context) {
    throw new Error('useDashboardLayout must be used within a DashboardLayoutProvider');
  }
  return context;
}
