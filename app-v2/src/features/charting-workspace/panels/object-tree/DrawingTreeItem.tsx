import React from 'react';
import { Edit2, Eye, EyeOff, Lock, Settings2, Unlock } from 'lucide-react';
import { DeleteAllDrawingsIcon } from '../../components/ToolIcons';

export interface DrawingTreeItemProps {
  id: string;
  label: string;
  icon: React.ReactNode;
  variant?: 'root' | 'folderChild';
  isSelected: boolean;
  isLocked: boolean;
  isVisible: boolean;
  isDragOver: boolean;
  dragOverPosition: 'above' | 'below' | null;
  isRenaming: boolean;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  onRenameValueChange: (val: string) => void;
  onFinishRename: (id: string, isFolder: boolean) => void;
  onCancelRename: () => void;
  onStartRename: (id: string, currentLabel: string) => void;
  onSelect: (e: React.MouseEvent) => void;
  onToggleLock: () => void;
  onToggleVisible: () => void;
  onOpenSettings?: () => void;
  onDelete: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
}

export const DrawingTreeItem: React.FC<DrawingTreeItemProps> = ({
  id,
  label,
  icon,
  variant = 'root',
  isSelected,
  isLocked,
  isVisible,
  isDragOver,
  dragOverPosition,
  isRenaming,
  renameValue,
  renameInputRef,
  onRenameValueChange,
  onFinishRename,
  onCancelRename,
  onStartRename,
  onSelect,
  onToggleLock,
  onToggleVisible,
  onOpenSettings,
  onDelete,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}) => {
  const paddingClass =
    variant === 'folderChild' ? 'px-2 py-1 rounded-md' : 'px-2.5 py-1.5 rounded-lg';

  return (
    <div
      data-object-tree-item={id}
      draggable={!isRenaming}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={onSelect}
      className={`group relative flex items-center justify-between border cursor-pointer transition-all ${paddingClass} ${
        isSelected
          ? 'bg-accent-muted border-accent/30 text-txt-primary'
          : 'border-transparent hover:bg-surface-hover text-txt-secondary'
      }`}
    >
      {isDragOver && dragOverPosition && (
        <div
          className={`absolute left-0 right-0 h-0.5 bg-accent z-50 pointer-events-none ${
            dragOverPosition === 'above' ? '-top-[1.5px]' : '-bottom-[1.5px]'
          }`}
        />
      )}

      <div className="flex items-center gap-1.5 min-w-0">
        <span className="flex-shrink-0 text-txt-muted">{icon}</span>

        {isRenaming ? (
          <input
            ref={renameInputRef}
            type="text"
            value={renameValue}
            onChange={(e) => onRenameValueChange(e.target.value)}
            onBlur={() => onFinishRename(id, false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onFinishRename(id, false);
              if (e.key === 'Escape') onCancelRename();
            }}
            onClick={(e) => e.stopPropagation()}
            className="bg-app-bg border border-accent rounded px-1.5 py-0.5 text-[11px] text-txt-primary outline-none w-28 font-normal"
          />
        ) : (
          <span
            onDoubleClick={(e) => {
              e.stopPropagation();
              onStartRename(id, label);
            }}
            className={`truncate text-[11px] ${!isVisible ? 'line-through opacity-50' : ''}`}
          >
            {label}
          </span>
        )}
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          title="Rename drawing"
          onClick={(e) => {
            e.stopPropagation();
            onStartRename(id, label);
          }}
          className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
        >
          <Edit2 className="w-3 h-3" />
        </button>
        {onOpenSettings && (
          <button
            type="button"
            title="Drawing settings"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSettings();
            }}
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            <Settings2 className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          title={isLocked ? 'Unlock drawing' : 'Lock drawing'}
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
          title={isVisible ? 'Hide drawing' : 'Show drawing'}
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
          title="Delete drawing"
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
  );
};
