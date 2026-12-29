import React from 'react';
import { Code2, Eye, EyeOff, Settings2 } from 'lucide-react';
import { DeleteAllDrawingsIcon } from '../../components/ToolIcons';

export interface IndicatorTreeItemProps {
  id: string;
  title: string;
  isPine: boolean;
  isHidden: boolean;
  isSelected?: boolean;
  draggable?: boolean;
  isDragOver?: boolean;
  dragOverPosition?: 'above' | 'below' | null;
  onSelect?: () => void;
  onToggleVisible: () => void;
  onEditCode?: () => void;
  onOpenSettings?: () => void;
  onRemove: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: React.DragEvent) => void;
}

export const IndicatorTreeItem: React.FC<IndicatorTreeItemProps> = ({
  title,
  isPine,
  isHidden,
  isSelected = false,
  draggable = false,
  isDragOver = false,
  dragOverPosition = null,
  onSelect,
  onToggleVisible,
  onEditCode,
  onOpenSettings,
  onRemove,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}) => {
  return (
    <div
      data-object-tree-indicator="true"
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={onSelect}
      className={`group relative flex items-center justify-between px-2.5 py-1.5 border rounded-lg transition-all ${
        draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
      } ${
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
        <Code2
          className={`w-3.5 h-3.5 shrink-0 ${isPine ? 'text-accent' : 'text-txt-muted'}`}
        />
        <span
          className={`truncate text-[11px] font-medium ${
            isHidden ? 'line-through opacity-50' : 'text-txt-primary'
          }`}
        >
          {title}
        </span>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          title={isHidden ? 'Show indicator' : 'Hide indicator'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleVisible();
          }}
          className={`p-1 rounded transition-colors cursor-pointer ${
            isHidden
              ? 'text-txt-muted hover:text-txt-primary bg-surface-elevated/60 opacity-100'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100'
          }`}
        >
          {isHidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
        </button>
        {isPine && onEditCode && (
          <button
            type="button"
            title="Edit source in Pine Editor"
            onClick={(e) => {
              e.stopPropagation();
              onEditCode();
            }}
            className="p-1 rounded text-txt-muted hover:text-accent opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            <Code2 className="w-3 h-3" />
          </button>
        )}
        {onOpenSettings && (
          <button
            type="button"
            title="Indicator settings"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSettings();
            }}
            className="p-1 rounded text-txt-muted hover:text-txt-primary opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            <Settings2 className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          title="Remove indicator"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="p-1 rounded text-txt-muted hover:text-status-error hover:bg-status-error/10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
        >
          <DeleteAllDrawingsIcon className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
