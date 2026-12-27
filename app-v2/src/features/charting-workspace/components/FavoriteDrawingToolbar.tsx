import React, { useRef } from 'react';
import { GripVertical, Star } from 'lucide-react';
import { DrawingGroupIcon } from './ToolIcons';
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
      className="absolute z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-modal-bg/95 border border-border-def shadow-2xl backdrop-blur-md select-none"
    >
      <div
        onMouseDown={handleGripPointerDown}
        className="px-1 py-1 cursor-grab active:cursor-grabbing text-txt-muted hover:text-txt-primary"
        title="Drag Favorite Drawing Toolbar"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </div>

      {tools.map((tool) => {
        const isActive = activeTool === tool.id;
        return (
          <button
            key={tool.id}
            type="button"
            onClick={() => onSelectTool(tool.group, tool.id)}
            title={tool.hotkey ? `${tool.name} (${tool.hotkey})` : tool.name}
            className={`h-7 w-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
              isActive
                ? 'bg-accent text-txt-inverse shadow-xs'
                : 'text-txt-secondary hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            <DrawingGroupIcon group={tool.group} toolId={tool.id} className="w-3.5 h-3.5" />
          </button>
        );
      })}

      <div className="h-4 w-px bg-border-sub mx-0.5" />

      <button
        type="button"
        onClick={onHideBar}
        className="p-1 rounded text-amber-400 hover:bg-surface-hover cursor-pointer"
        title="Hide Favorite Drawing Tools Toolbar"
      >
        <Star className="w-3 h-3 fill-amber-400" />
      </button>
    </div>
  );
};
