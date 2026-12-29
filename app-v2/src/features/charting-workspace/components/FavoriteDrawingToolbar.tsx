import React, { useRef } from 'react';
import { DrawingGroupIcon, FavoritesToolbarIcon } from './ToolIcons';
import { VELA_DRAWING_TOOLS } from '../state/workspaceDefaults';
import type { DrawingToolItem } from '../types/workspace';

interface FavoriteDrawingToolbarProps {
  favoriteToolIds: string[];
  activeTool: string | null;
  position: { x: number; y: number };
  onChangePosition: (pos: { x: number; y: number }) => void;
  onSelectTool: (group: DrawingToolItem['group'], toolId: string) => void;
  onHideBar: () => void;
}

const TV_GRIP_ICON = (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 8 12"
    width="8"
    height="12"
    fill="currentColor"
    aria-hidden="true"
  >
    <rect width="2" height="2" rx="1" />
    <rect width="2" height="2" rx="1" y="5" />
    <rect width="2" height="2" rx="1" y="10" />
    <rect width="2" height="2" rx="1" x="6" />
    <rect width="2" height="2" rx="1" x="6" y="5" />
    <rect width="2" height="2" rx="1" x="6" y="10" />
  </svg>
);

export const FavoriteDrawingToolbar: React.FC<FavoriteDrawingToolbarProps> = ({
  favoriteToolIds,
  activeTool,
  position,
  onChangePosition,
  onSelectTool,
  onHideBar,
}) => {
  const dragOriginRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  const tools = favoriteToolIds
    .map((id) => VELA_DRAWING_TOOLS.find((t) => t.id === id))
    .filter((t): t is DrawingToolItem => Boolean(t));

  if (tools.length === 0) return null;

  const handleGripPointerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragOriginRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
    };

    const handleMove = (mv: MouseEvent) => {
      if (!dragOriginRef.current) return;
      const dx = mv.clientX - dragOriginRef.current.startX;
      const dy = mv.clientY - dragOriginRef.current.startY;
      onChangePosition({
        x: Math.max(8, dragOriginRef.current.origX + dx),
        y: Math.max(8, dragOriginRef.current.origY + dy),
      });
    };

    const handleUp = () => {
      dragOriginRef.current = null;
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  return (
    <div
      style={{ left: `${position.x}px`, top: `${position.y}px` }}
      className="absolute z-20 flex items-center gap-[1px] px-1 py-[2px] rounded-[6px] bg-surface border border-border-def shadow-[0_2px_6px_rgba(0,0,0,0.14)] select-none"
    >
      <div
        onMouseDown={handleGripPointerDown}
        className="w-[22px] h-[34px] flex items-center justify-center cursor-grab active:cursor-grabbing text-txt-muted/75 hover:text-txt-primary transition-colors shrink-0"
        title="Drag Favorite Drawing Toolbar"
        aria-hidden="true"
      >
        {TV_GRIP_ICON}
      </div>

      {tools.map((tool) => {
        const isActive = activeTool === tool.id;
        return (
          <button
            key={tool.id}
            type="button"
            onClick={() => onSelectTool(tool.group, tool.id)}
            title={tool.hotkey ? `${tool.name} (${tool.hotkey})` : tool.name}
            aria-label={tool.name}
            aria-pressed={isActive}
            className={`h-[34px] w-[34px] rounded-[4px] flex items-center justify-center transition-colors duration-100 cursor-pointer shrink-0 ${
              isActive
                ? 'bg-accent/15 text-accent'
                : 'text-txt-primary hover:bg-surface-hover'
            }`}
          >
            <DrawingGroupIcon group={tool.group} toolId={tool.id} size={28} className="w-7 h-7" />
          </button>
        );
      })}

      <div className="h-5 w-px bg-border-sub mx-0.5 shrink-0" />

      <button
        type="button"
        onClick={onHideBar}
        className="h-[34px] w-[30px] rounded-[4px] flex items-center justify-center text-amber-400 hover:bg-surface-hover transition-colors duration-100 cursor-pointer shrink-0"
        title="Hide Favorite Drawing Tools Toolbar"
        aria-label="Hide Favorite Drawing Tools Toolbar"
      >
        <FavoritesToolbarIcon filled className="w-[18px] h-[18px]" />
      </button>
    </div>
  );
};
