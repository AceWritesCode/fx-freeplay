import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookOpen, Info, LineChart, RefreshCw, Sliders, Star } from 'lucide-react';
import { useAppContext } from '@v2/shell/useAppContext';
import {
  getRedoShortcutLabel,
  getUndoShortcutLabel,
} from '../state/chartHistoryController';
import {
  CursorToolIcon,
  DeleteAllDrawingsIcon,
  DrawingGroupIcon,
  FavoritesToolbarIcon,
  HideAllDrawingsIcon,
  HomeHubIcon,
  LockAllDrawingsIcon,
  MeasureIcon,
  NormalMagnetIcon,
  RedoTvIcon,
  StayInDrawingModeIcon,
  StrongMagnetIcon,
  ToolIconWrapper,
  UndoTvIcon,
  WeakMagnetIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '../components/ToolIcons';
import { VELA_DRAWING_TOOLS, VELA_TOOL_SECTIONS } from '../state/workspaceDefaults';
import type { CursorToolId, DrawingToolItem, MagnetMode } from '../types/workspace';

interface VelaDrawingToolbarProps {
  selectedCursor: CursorToolId;
  activeTool: string | null;
  lastSelectedByGroup: Record<string, string>;
  magnetMode: MagnetMode;
  stayInDrawingMode: boolean;
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  measureActive?: boolean;
  showFavoritesBar: boolean;
  favoriteTools: string[];
  onNavigateHome: () => void;
  onSelectCursor: (cursor: CursorToolId) => void;
  onSelectTool: (group: DrawingToolItem['group'], toolId: string) => void;
  onToggleFavorite: (toolId: string) => void;
  onChangeMagnetMode: (mode: MagnetMode) => void;
  onToggleStayInDrawingMode: () => void;
  onToggleLockDrawings: () => void;
  onToggleHideDrawings: () => void;
  onToggleFavoritesBar: () => void;
  onMeasureClick: () => void;
  onZoomInClick: () => void;
  onZoomOutClick: () => void;
  canZoomOut?: boolean;
  onRemoveAllDrawings: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

const CURSOR_ITEMS: Array<{ id: CursorToolId; label: string }> = [
  { id: 'cross', label: 'Cross' },
  { id: 'dot', label: 'Dot' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'eraser', label: 'Eraser' },
];

const GROUP_CONFIG: Array<{
  key: DrawingToolItem['group'];
  title: string;
  chevronTitle: string;
}> = [
  { key: 'lines', title: 'Trend Line Tools', chevronTitle: 'More line tools' },
  { key: 'fibonacci', title: 'Gann and Fibonacci Tools', chevronTitle: 'More Fibonacci & Gann tools' },
  { key: 'shapes', title: 'Geometric Shapes & Brushes', chevronTitle: 'More shapes & brushes' },
  { key: 'annotations', title: 'Annotation Tools', chevronTitle: 'More text tools' },
  { key: 'patterns', title: 'Patterns', chevronTitle: 'More chart patterns' },
  {
    key: 'forecast',
    title: 'Prediction and Measurement Tools',
    chevronTitle: 'More forecasting & smart money tools',
  },
];

type OpenFlyout =
  | { kind: 'hub'; x: number; y: number }
  | { kind: 'cursor'; top: number }
  | { kind: 'group'; group: DrawingToolItem['group']; title: string; top: number }
  | { kind: 'magnet'; top: number }
  | null;

function clampFlyoutTop(rectTop: number, maxFlyoutHeight = 360): number {
  if (typeof window === 'undefined') return Math.max(48, rectTop);
  return Math.max(48, Math.min(rectTop, window.innerHeight - maxFlyoutHeight));
}

const GroupChevronSvg: React.FC = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" className="w-2 h-2 text-current" aria-hidden="true">
    <path
      d="M5.5 3L10.5 8L5.5 13"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const VelaDrawingToolbar: React.FC<VelaDrawingToolbarProps> = ({
  selectedCursor,
  activeTool,
  lastSelectedByGroup,
  magnetMode,
  stayInDrawingMode,
  drawingsLocked,
  drawingsHidden,
  measureActive = false,
  showFavoritesBar,
  favoriteTools,
  onNavigateHome: _onNavigateHome,
  onSelectCursor,
  onSelectTool,
  onToggleFavorite,
  onChangeMagnetMode,
  onToggleStayInDrawingMode,
  onToggleLockDrawings,
  onToggleHideDrawings,
  onToggleFavoritesBar,
  onMeasureClick,
  onZoomInClick,
  onZoomOutClick,
  canZoomOut = false,
  onRemoveAllDrawings,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}) => {
  const undoTooltip = `Undo (${getUndoShortcutLabel()})`;
  const redoTooltip = `Redo (${getRedoShortcutLabel()})`;
  const { navigate, openSettings, mt5Connection, updateState } = useAppContext();
  const isJournalEnabled = Boolean(mt5Connection?.connected);
  const hasUpdateBadge =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'downloaded';

  const [flyout, setFlyout] = useState<OpenFlyout>(null);
  const [groupFlyoutBounds, setGroupFlyoutBounds] = useState<{
    top: number;
    maxHeight?: number;
  } | null>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (flyout?.kind !== 'group') {
      setGroupFlyoutBounds(null);
      return;
    }

    const updateBounds = () => {
      const el = flyoutRef.current;
      if (!el || typeof window === 'undefined') return;
      const margin = 12;
      const availableHeight = Math.max(160, window.innerHeight - margin * 2);
      const naturalHeight = el.scrollHeight;
      if (naturalHeight <= availableHeight) {
        const nextTop = Math.max(margin, Math.min(flyout.top, window.innerHeight - margin - naturalHeight));
        setGroupFlyoutBounds({ top: nextTop });
      } else {
        setGroupFlyoutBounds({ top: margin, maxHeight: availableHeight });
      }
    };

    updateBounds();
    window.addEventListener('resize', updateBounds);
    return () => window.removeEventListener('resize', updateBounds);
  }, [flyout]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (flyoutRef.current?.contains(target) || toolbarRef.current?.contains(target)) {
        return;
      }
      setFlyout(null);
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const activeGroupToolIds =
    flyout?.kind === 'group' ? VELA_TOOL_SECTIONS[flyout.group] ?? [] : [];

  const isCursorSectionActive = !measureActive && (!activeTool || activeTool === 'eraser');

  return (
    <>
      <aside
        ref={toolbarRef}
        data-testid="vela-drawing-toolbar"
        className="w-[52px] h-full bg-surface border-r border-border-def flex flex-col items-start pl-[8px] py-2 gap-1 z-40 overflow-y-auto overflow-x-hidden select-none shrink-0"
      >
        {/* 0. Hub & Module Selector Row (Classic V1 DrawingToolbarHeader) */}
        <div className="group relative flex items-center bg-transparent rounded-md shrink-0">
          <button
            type="button"
            title="FX Freeplay Hub"
            aria-label="FX Freeplay Hub"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.kind === 'hub'
                  ? null
                  : { kind: 'hub', x: rect.right, y: rect.top }
              );
            }}
            className={`relative rounded-md border border-transparent transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              flyout?.kind === 'hub'
                ? 'bg-accent-muted text-accent'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            style={{ width: '33px', height: '33px' }}
          >
            <ToolIconWrapper>
              <HomeHubIcon className="w-full h-full text-current" />
            </ToolIconWrapper>
            {hasUpdateBadge && (
              <span
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-accent ring-2 ring-surface"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            title="Module Navigation"
            aria-label="Module Navigation"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.kind === 'hub'
                  ? null
                  : { kind: 'hub', x: rect.right, y: rect.top }
              );
            }}
            className={`rounded-r-sm transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              flyout?.kind === 'hub'
                ? 'bg-accent-muted text-accent opacity-100 z-10'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
            }`}
            style={{ width: '9px', height: '33px' }}
          >
            <GroupChevronSvg />
          </button>
        </div>

        <div className="w-[33px] border-t border-border-def/60 my-0.5 ml-0 shrink-0" />

        {/* 1. Grouped Cursor Tools */}
        <div className="group relative flex items-center bg-transparent rounded-md shrink-0">
          <button
            type="button"
            title={`Cursor (${selectedCursor})`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onSelectCursor(selectedCursor);
              setFlyout(null);
            }}
            className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              isCursorSectionActive
                ? 'border-transparent bg-accent-muted text-accent z-10'
                : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            style={{ width: '33px', height: '33px' }}
          >
            <ToolIconWrapper>
              <CursorToolIcon cursorId={selectedCursor} className="w-full h-full text-current" />
            </ToolIconWrapper>
          </button>
          <button
            type="button"
            title="More cursor tools"
            aria-label="Cursor Options"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.kind === 'cursor'
                  ? null
                  : { kind: 'cursor', top: clampFlyoutTop(rect.top, 200) }
              );
            }}
            className={`rounded-r-sm transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              flyout?.kind === 'cursor'
                ? 'bg-accent-muted text-accent opacity-100 z-10'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
            }`}
            style={{ width: '9px', height: '33px' }}
          >
            <GroupChevronSvg />
          </button>
        </div>

        {/* 2..7. 6 Drawing Tool Groups (All 71 Vela Tools via Classic Chevron Flyouts) */}
        {GROUP_CONFIG.map(({ key, title, chevronTitle }) => {
          const currentId = lastSelectedByGroup[key] ?? VELA_TOOL_SECTIONS[key]?.[0] ?? key;
          const currentTool = VELA_DRAWING_TOOLS.find((t) => t.id === currentId);
          const groupTools = VELA_DRAWING_TOOLS.filter((t) => t.group === key);
          const isGroupActive =
            !measureActive && Boolean(activeTool && groupTools.some((t) => t.id === activeTool));
          const isOpen = flyout?.kind === 'group' && flyout.group === key;

          return (
            <div
              key={key}
              className="group relative flex items-center bg-transparent rounded-md shrink-0"
            >
              <button
                type="button"
                title={currentTool?.name ?? title}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelectTool(key, currentId);
                  setFlyout(null);
                }}
                className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
                  isGroupActive
                    ? 'border-transparent bg-accent-muted text-accent z-10'
                    : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
                style={{ width: '33px', height: '33px' }}
              >
                <ToolIconWrapper>
                  <DrawingGroupIcon
                    group={key}
                    toolId={currentId}
                    size={22}
                    className="w-full h-full text-current"
                  />
                </ToolIconWrapper>
              </button>
              <button
                type="button"
                title={chevronTitle}
                aria-label={`${title} Flyout`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setFlyout((prev) =>
                    prev?.kind === 'group' && prev.group === key
                      ? null
                      : {
                          kind: 'group',
                          group: key,
                          title,
                          top: Math.max(12, rect.top),
                        }
                  );
                }}
                className={`rounded-r-sm transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
                  isOpen
                    ? 'bg-accent-muted text-accent opacity-100 z-10'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
                }`}
                style={{ width: '9px', height: '33px' }}
              >
                <GroupChevronSvg />
              </button>
            </div>
          );
        })}

        {/* Divider 1: End of Drawing Tools */}
        <div className="w-[33px] border-t border-border-def/60 my-0.5 shrink-0" />

        {/* Utilities Group (Measure, Zoom In, Zoom Out) */}
        <button
          type="button"
          title="Measure (Shift + Click & Drag)"
          aria-label="Measure"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onMeasureClick();
          }}
          className={`rounded-md border border-transparent transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer ${
            measureActive
              ? 'bg-accent-muted text-accent'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <MeasureIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom In"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onZoomInClick();
          }}
          className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer ${
            activeTool === 'zoomIn'
              ? 'bg-accent/15 border-accent text-accent'
              : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <ZoomInIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        {canZoomOut && (
          <button
            type="button"
            title="Zoom out"
            aria-label="Zoom Out"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setFlyout(null);
              onZoomOutClick();
            }}
            className="rounded-md border border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer"
            style={{ width: '33px', height: '33px' }}
          >
            <ToolIconWrapper>
              <ZoomOutIcon className="w-full h-full text-current" />
            </ToolIconWrapper>
          </button>
        )}

        {/* Divider 2: End of Utilities */}
        <div className="w-[33px] border-t border-border-def/60 my-0.5 shrink-0" />

        {/* Magnet Mode Row */}
        <div className="group relative flex items-center bg-transparent rounded-md shrink-0">
          <button
            type="button"
            title={
              magnetMode === 'strong'
                ? 'Strong Magnet Active'
                : magnetMode === 'weak'
                  ? 'Weak Magnet Active'
                  : 'Magnet Mode (Snap to OHLC)'
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setFlyout(null);
              onChangeMagnetMode(magnetMode === 'normal' ? 'weak' : 'normal');
            }}
            className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              magnetMode !== 'normal'
                ? 'border-transparent bg-accent-muted text-accent z-10'
                : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            style={{ width: '33px', height: '33px' }}
          >
            <ToolIconWrapper>
              {magnetMode === 'strong' ? (
                <StrongMagnetIcon className="w-full h-full text-current" />
              ) : magnetMode === 'weak' ? (
                <WeakMagnetIcon className="w-full h-full text-current" />
              ) : (
                <NormalMagnetIcon className="w-full h-full text-current" />
              )}
            </ToolIconWrapper>
          </button>
          <button
            type="button"
            title="More magnet options"
            aria-label="Magnet Strength"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.kind === 'magnet'
                  ? null
                  : { kind: 'magnet', top: clampFlyoutTop(rect.top, 140) }
              );
            }}
            className={`rounded-r-sm transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              flyout?.kind === 'magnet'
                ? 'bg-accent-muted text-accent opacity-100 z-10'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
            }`}
            style={{ width: '9px', height: '33px' }}
          >
            <GroupChevronSvg />
          </button>
        </div>

        {/* Action Controls: Stay in Drawing Mode, Lock, Hide */}
        <button
          type="button"
          title={stayInDrawingMode ? 'Stay in Drawing Mode (Active)' : 'Stay in Drawing Mode'}
          aria-label="Stay in Drawing Mode"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onToggleStayInDrawingMode();
          }}
          className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer ${
            stayInDrawingMode
              ? 'border-transparent bg-accent-muted text-accent'
              : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <StayInDrawingModeIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        <button
          type="button"
          title={drawingsLocked ? 'Unlock All Drawing Tools' : 'Lock All Drawing Tools'}
          aria-label="Lock All Drawings"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onToggleLockDrawings();
          }}
          className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer ${
            drawingsLocked
              ? 'border-transparent bg-accent-muted text-accent'
              : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <LockAllDrawingsIcon locked={drawingsLocked} className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        <button
          type="button"
          title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
          aria-label="Hide All Drawings"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onToggleHideDrawings();
          }}
          className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer ${
            drawingsHidden
              ? 'border-transparent bg-accent-muted text-accent'
              : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <HideAllDrawingsIcon hidden={drawingsHidden} className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        {/* Divider 3: End of Action Tools */}
        <div className="w-[33px] border-t border-border-def/60 my-0.5 shrink-0" />

        {/* Remove All Drawings */}
        <button
          type="button"
          title="Remove All Drawings"
          aria-label="Remove All Drawings"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onRemoveAllDrawings();
          }}
          className="rounded-md border border-transparent text-txt-muted hover:text-status-error hover:bg-surface-hover transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 cursor-pointer"
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <DeleteAllDrawingsIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        {/* Divider 4: Undo / Redo History Controls */}
        <div className="w-[33px] border-t border-border-def/60 my-0.5 shrink-0" />

        <button
          type="button"
          data-testid="sidebar-undo-button"
          title={undoTooltip}
          aria-label={undoTooltip}
          disabled={!canUndo}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onUndo?.();
          }}
          className={`rounded-md border border-transparent transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 ${
            canUndo
              ? 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer'
              : 'text-txt-muted/35 cursor-not-allowed'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <UndoTvIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        <button
          type="button"
          data-testid="sidebar-redo-button"
          title={redoTooltip}
          aria-label={redoTooltip}
          disabled={!canRedo}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFlyout(null);
            onRedo?.();
          }}
          className={`rounded-md border border-transparent transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none shrink-0 ${
            canRedo
              ? 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer'
              : 'text-txt-muted/35 cursor-not-allowed'
          }`}
          style={{ width: '33px', height: '33px' }}
        >
          <ToolIconWrapper>
            <RedoTvIcon className="w-full h-full text-current" />
          </ToolIconWrapper>
        </button>

        {/* Bottom Favorites Toggle (Exact V1 layout) */}
        <div className="mt-auto w-[33px] flex items-center justify-center pt-1 pb-0.5 shrink-0">
          <button
            type="button"
            title="Favorite Drawing Tools Toolbar"
            aria-label="Favorite Drawing Tools Toolbar"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setFlyout(null);
              onToggleFavoritesBar();
            }}
            className={`rounded-md border transition-all flex items-center justify-center outline-none focus:outline-none focus:ring-0 focus-visible:outline-none select-none cursor-pointer ${
              showFavoritesBar
                ? 'bg-surface-elevated text-txt-primary border-border-def shadow-sm'
                : 'border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            style={{ width: '33px', height: '33px' }}
          >
            <ToolIconWrapper>
              <FavoritesToolbarIcon
                filled={showFavoritesBar}
                className="w-full h-full text-current"
              />
            </ToolIconWrapper>
          </button>
        </div>
      </aside>

      {/* Hub Flyout Menu */}
      {flyout?.kind === 'hub' && (
        <div
          ref={flyoutRef}
          style={{ left: `${flyout.x + 6}px`, top: `${flyout.y}px` }}
          className="fixed z-50 w-56 bg-modal-bg border border-border-def rounded-xl shadow-2xl py-2 text-xs select-none"
        >
          <div className="px-3.5 py-1 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
            FX Freeplay Hub
          </div>

          <div className="px-3.5 py-2 flex items-center justify-between bg-accent-muted text-accent font-semibold">
            <span className="flex items-center gap-2.5">
              <LineChart className="w-4 h-4" />
              <span>Charts</span>
            </span>
            <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-accent/20">
              Active
            </span>
          </div>

          <button
            type="button"
            disabled={!isJournalEnabled}
            aria-disabled={!isJournalEnabled}
            title={
              isJournalEnabled
                ? 'Open Trade Journal'
                : 'Connect MT5 in Charts to unlock Trade Journal'
            }
            onClick={() => {
              if (!isJournalEnabled) return;
              setFlyout(null);
              navigate('journal');
            }}
            className={`w-full px-3.5 py-2 flex items-center justify-between transition-colors ${
              isJournalEnabled
                ? 'text-txt-secondary hover:text-txt-primary hover:bg-surface-hover cursor-pointer'
                : 'text-txt-muted/60 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <BookOpen className="w-4 h-4" />
              <span className="font-medium">Journal</span>
            </span>
            {!isJournalEnabled && (
              <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-surface-elevated">
                MT5
              </span>
            )}
          </button>

          <div className="h-px bg-border-sub my-1.5" />

          <button
            type="button"
            onClick={() => {
              setFlyout(null);
              openSettings('general');
            }}
            className="w-full px-3.5 py-2 flex items-center gap-2.5 text-txt-secondary hover:text-txt-primary hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <Sliders className="w-4 h-4" />
            <span className="font-medium">App Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setFlyout(null);
              navigate('updates');
            }}
            className="w-full px-3.5 py-2 flex items-center justify-between text-txt-secondary hover:text-txt-primary hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <span className="flex items-center gap-2.5">
              <RefreshCw className="w-4 h-4" />
              <span className="font-medium">Updates</span>
            </span>
            {hasUpdateBadge && (
              <span className="w-2 h-2 rounded-full bg-accent" aria-label="Update available" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setFlyout(null);
              navigate('about');
            }}
            className="w-full px-3.5 py-2 flex items-center gap-2.5 text-txt-secondary hover:text-txt-primary hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <Info className="w-4 h-4" />
            <span className="font-medium">About</span>
          </button>
        </div>
      )}

      {/* Cursor Flyout */}
      {flyout?.kind === 'cursor' && (
        <div
          ref={flyoutRef}
          style={{ top: `${flyout.top}px` }}
          className="fixed left-[58px] z-50 w-52 bg-modal-bg border border-border-def rounded-lg shadow-2xl py-1 text-sm select-none"
        >
          {CURSOR_ITEMS.map((item) => {
            const isSelected =
              selectedCursor === item.id &&
              (item.id === 'eraser' ? activeTool === 'eraser' : !activeTool);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectCursor(item.id);
                  setFlyout(null);
                }}
                className={`w-full px-3.5 py-1.5 flex items-center gap-3 text-left cursor-pointer ${
                  isSelected
                    ? 'bg-surface-elevated text-txt-primary font-medium'
                    : 'text-txt-secondary hover:bg-surface-hover hover:text-txt-primary'
                }`}
              >
                <span className={`w-7 h-7 flex items-center justify-center shrink-0 ${isSelected ? 'text-accent' : 'text-txt-muted'}`}>
                  <CursorToolIcon cursorId={item.id} className="w-full h-full text-current" />
                </span>
                <span className="text-xs">{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Drawing Group Flyout with TradingView/Vela SVG Icons, Hotkeys & Favorite Stars */}
      {flyout?.kind === 'group' && (
        <div
          ref={flyoutRef}
          style={{
            top: `${groupFlyoutBounds?.top ?? flyout.top}px`,
            maxHeight: groupFlyoutBounds?.maxHeight ? `${groupFlyoutBounds.maxHeight}px` : undefined,
          }}
          className={`fixed left-[58px] z-50 min-w-[260px] ${
            groupFlyoutBounds?.maxHeight ? 'overflow-y-auto' : 'overflow-y-visible'
          } bg-modal-bg border border-border-def rounded-lg shadow-2xl py-1 text-sm select-none`}
        >
          <div className="px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-txt-muted border-b border-border-sub mb-1">
            {flyout.title}
          </div>

          {activeGroupToolIds.map((toolId) => {
            const tool = VELA_DRAWING_TOOLS.find((t) => t.id === toolId);
            if (!tool) return null;
            const isSelected = activeTool === tool.id;
            const isFav = favoriteTools.includes(tool.id);

            return (
              <div
                key={tool.id}
                className={`group/row flex items-center justify-between px-3.5 py-1.5 w-full text-left transition-colors ${
                  isSelected
                    ? 'bg-surface-elevated text-txt-primary font-medium'
                    : 'hover:bg-surface-hover text-txt-secondary'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectTool(tool.group, tool.id);
                    setFlyout(null);
                  }}
                  className="flex-1 flex items-center gap-3 text-left min-w-0 cursor-pointer"
                >
                  <span
                    className={`w-7 h-7 flex items-center justify-center rounded shrink-0 ${
                      isSelected ? 'text-accent' : 'text-txt-muted group-hover/row:text-txt-primary'
                    }`}
                  >
                    <DrawingGroupIcon group={tool.group} toolId={tool.id} size={20} />
                  </span>
                  <span className="text-xs truncate">{tool.name}</span>
                </button>

                <div className="flex items-center gap-2 shrink-0 ml-2">
                  {tool.hotkey && (
                    <span className="text-[10px] text-txt-muted font-mono pr-1">
                      {tool.hotkey}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(tool.id)}
                    className={`p-1 rounded cursor-pointer ${
                      isFav
                        ? 'text-amber-400'
                        : 'text-txt-muted opacity-30 group-hover/row:opacity-100 hover:text-amber-400'
                    }`}
                    title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
                  >
                    <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Magnet Strength Flyout */}
      {flyout?.kind === 'magnet' && (
        <div
          ref={flyoutRef}
          style={{ top: `${flyout.top}px` }}
          className="fixed left-[58px] z-50 w-52 bg-modal-bg border border-border-def rounded-lg shadow-2xl py-1 text-sm select-none"
        >
          <button
            type="button"
            onClick={() => {
              onChangeMagnetMode('weak');
              setFlyout(null);
            }}
            className={`w-full px-3.5 py-1.5 flex items-center gap-3 text-left cursor-pointer ${
              magnetMode === 'weak'
                ? 'bg-surface-elevated text-txt-primary font-medium'
                : 'text-txt-secondary hover:bg-surface-hover'
            }`}
          >
            <span className={`w-7 h-7 flex items-center justify-center shrink-0 ${magnetMode === 'weak' ? 'text-accent' : 'text-txt-muted'}`}>
              <WeakMagnetIcon className="w-full h-full text-current" />
            </span>
            <span className="text-xs">Weak Magnet</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeMagnetMode('strong');
              setFlyout(null);
            }}
            className={`w-full px-3.5 py-1.5 flex items-center gap-3 text-left cursor-pointer ${
              magnetMode === 'strong'
                ? 'bg-surface-elevated text-txt-primary font-medium'
                : 'text-txt-secondary hover:bg-surface-hover'
            }`}
          >
            <span className={`w-7 h-7 flex items-center justify-center shrink-0 ${magnetMode === 'strong' ? 'text-accent' : 'text-txt-muted'}`}>
              <StrongMagnetIcon className="w-full h-full text-current" />
            </span>
            <span className="text-xs">Strong Magnet</span>
          </button>
        </div>
      )}
    </>
  );
};
