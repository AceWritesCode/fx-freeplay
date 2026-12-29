import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  Edit2,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Lock,
  Unlock,
} from 'lucide-react';
import { DeleteAllDrawingsIcon } from '../../components/ToolIcons';

export interface FolderTreeItemProps {
  id: string;
  name: string;
  isCollapsed: boolean;
  isLocked: boolean;
  isVisible: boolean;
  childCount: number;
  isSelected: boolean;
  isActiveFolder: boolean;
  isDragOverNest: boolean;
  isDragOverReorder: boolean;
  dragOverPosition: 'above' | 'below' | null;
  isDragging: boolean;
  isRenaming: boolean;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  onRenameValueChange: (val: string) => void;
  onFinishRename: (id: string, isFolder: boolean) => void;
  onCancelRename: () => void;
  onStartRename: (id: string, currentName: string) => void;
  onToggleCollapse: () => void;
  onSelect: (e: React.MouseEvent) => void;
  onToggleLock: () => void;
  onToggleVisible: () => void;
  onDelete: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragOverChildren: (e: React.DragEvent) => void;
  onDropOnChildren: (e: React.DragEvent) => void;
  children?: React.ReactNode;
}

export const FolderTreeItem: React.FC<FolderTreeItemProps> = ({
  id,
  name,
  isCollapsed,
  isLocked,
  isVisible,
  childCount,
  isSelected,
  isActiveFolder,
  isDragOverNest,
  isDragOverReorder,
  dragOverPosition,
  isDragging,
  isRenaming,
  renameValue,
  renameInputRef,
  onRenameValueChange,
  onFinishRename,
  onCancelRename,
  onStartRename,
  onToggleCollapse,
  onSelect,
  onToggleLock,
  onToggleVisible,
  onDelete,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragOverChildren,
  onDropOnChildren,
  children,
}) => {
  return (
    <div className="flex flex-col border border-transparent rounded-lg">
      <div
        data-object-tree-folder={id}
        draggable={!isRenaming}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onClick={onSelect}
        className={`group relative flex items-center justify-between px-1.5 py-1.5 rounded-lg border cursor-pointer transition-all ${
          isSelected
            ? 'bg-accent-muted border-accent/30 text-txt-primary'
            : isActiveFolder
            ? 'bg-status-success/10 border-status-success/30 text-txt-primary'
            : isDragOverNest
            ? 'bg-accent-muted border-accent/50 text-txt-primary'
            : 'border-transparent hover:bg-surface-hover text-txt-secondary'
        }`}
      >
        {isDragOverReorder && dragOverPosition && (
          <div
            className={`absolute left-0 right-0 h-0.5 bg-accent z-50 pointer-events-none ${
              dragOverPosition === 'above' ? '-top-[1.5px]' : '-bottom-[1.5px]'
            }`}
          />
        )}

        <div className={`flex items-center gap-1.5 min-w-0 ${isDragging ? 'pointer-events-none' : ''}`}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse();
            }}
            aria-label={isCollapsed ? 'Expand folder' : 'Collapse folder'}
            className="p-0.5 rounded hover:bg-surface-hover text-txt-muted hover:text-txt-primary cursor-pointer shrink-0"
          >
            {isCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>

          <span className="text-accent flex-shrink-0">
            {isCollapsed ? (
              <Folder className="w-3.5 h-3.5" />
            ) : (
              <FolderOpen className="w-3.5 h-3.5" />
            )}
          </span>

          {isActiveFolder && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-status-success flex-shrink-0"
              title="Active folder for new drawings"
            />
          )}

          {isRenaming ? (
            <input
              ref={renameInputRef}
              type="text"
              value={renameValue}
              onChange={(e) => onRenameValueChange(e.target.value)}
              onBlur={() => onFinishRename(id, true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onFinishRename(id, true);
                if (e.key === 'Escape') onCancelRename();
              }}
              onClick={(e) => e.stopPropagation()}
              className="bg-app-bg border border-accent rounded px-1.5 py-0.5 text-[11px] text-txt-primary outline-none w-28 font-normal"
            />
          ) : (
            <span
              onDoubleClick={(e) => {
                e.stopPropagation();
                onStartRename(id, name);
              }}
              className={`truncate text-[11px] font-semibold ${
                !isVisible ? 'line-through opacity-50' : ''
              }`}
            >
              {name}
            </span>
          )}

          {childCount > 0 && !isRenaming && (
            <span className="text-[10px] text-txt-muted font-bold bg-surface-elevated/60 px-1.5 py-0.2 rounded-full border border-border-sub shrink-0">
              {childCount}
            </span>
          )}
        </div>

        <div className={`flex items-center gap-0.5 shrink-0 ${isDragging ? 'pointer-events-none' : ''}`}>
          <button
            type="button"
            title="Rename folder"
            onClick={(e) => {
              e.stopPropagation();
              onStartRename(id, name);
            }}
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            <Edit2 className="w-3 h-3" />
          </button>

          <button
            type="button"
            title={isLocked ? 'Unlock folder' : 'Lock folder'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleLock();
            }}
            className={`p-1 rounded transition-colors cursor-pointer ${
              isLocked
                ? 'text-accent hover:text-accent/80 bg-accent-muted/40 opacity-100'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
            }`}
          >
            {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>

          <button
            type="button"
            title={isVisible ? 'Hide folder' : 'Show folder'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleVisible();
            }}
            className={`p-1 rounded transition-colors cursor-pointer ${
              !isVisible
                ? 'text-txt-muted hover:text-txt-primary bg-surface-elevated/60 opacity-100'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
            }`}
          >
            {isVisible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
          </button>

          <button
            type="button"
            title="Delete folder and drawings"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="p-1 rounded text-txt-muted hover:text-status-error hover:bg-status-error/10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            <DeleteAllDrawingsIcon className="w-3 h-3 text-current" />
          </button>
        </div>
      </div>

      {!isCollapsed && (
        <div
          className="pl-3 pr-0.5 py-0.5 space-y-0.5 border-l border-border-sub ml-3.5 mt-0.5"
          onDragOver={onDragOverChildren}
          onDrop={onDropOnChildren}
        >
          {childCount === 0 ? (
            <div className="text-[10px] text-txt-muted italic py-1 pl-2">Empty folder</div>
          ) : (
            children
          )}
        </div>
      )}
    </div>
  );
};
