import React from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Eye,
  FolderPlus,
  Lock,
} from 'lucide-react';
import { DeleteAllDrawingsIcon } from '../../components/ToolIcons';

export interface ObjectTreeToolbarProps {
  hasSelection: boolean;
  canCreateFolder?: boolean;
  onGroupSelected: () => void;
  onLockSelected: () => void;
  onHideSelected: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onDeleteSelected: () => void;
}

export const ObjectTreeToolbar: React.FC<ObjectTreeToolbarProps> = ({
  hasSelection,
  canCreateFolder = true,
  onGroupSelected,
  onLockSelected,
  onHideSelected,
  onBringToFront,
  onSendToBack,
  onDeleteSelected,
}) => {
  const btnCls =
    'w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-txt-secondary hover:text-txt-primary hover:bg-surface-hover disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-txt-secondary disabled:cursor-not-allowed transition-all select-none cursor-pointer';

  return (
    <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-sub bg-surface flex-shrink-0">
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          disabled={!canCreateFolder}
          onClick={onGroupSelected}
          title={hasSelection ? 'Create a group from selected drawings' : 'Create a new folder'}
          aria-label="Create folder"
          className={btnCls}
        >
          <FolderPlus className="w-4 h-4 text-current" />
        </button>

        <button
          type="button"
          disabled={!hasSelection}
          onClick={onLockSelected}
          title="Toggle lock selected"
          aria-label="Toggle lock selected"
          className={btnCls}
        >
          <Lock className="w-3.5 h-3.5 text-current" />
        </button>

        <button
          type="button"
          disabled={!hasSelection}
          onClick={onHideSelected}
          title="Toggle hide/show selected"
          aria-label="Toggle visibility selected"
          className={btnCls}
        >
          <Eye className="w-4 h-4 text-current" />
        </button>

        <div className="h-4 w-px bg-border-sub mx-1" />

        <button
          type="button"
          disabled={!hasSelection}
          onClick={onBringToFront}
          title="Bring selected to front"
          aria-label="Bring selected to front"
          className={btnCls}
        >
          <ArrowUpToLine className="w-3.5 h-3.5 text-current" />
        </button>

        <button
          type="button"
          disabled={!hasSelection}
          onClick={onSendToBack}
          title="Send selected to back"
          aria-label="Send selected to back"
          className={btnCls}
        >
          <ArrowDownToLine className="w-3.5 h-3.5 text-current" />
        </button>

        <div className="h-4 w-px bg-border-sub mx-1" />

        <button
          type="button"
          disabled={!hasSelection}
          onClick={onDeleteSelected}
          title="Delete selected"
          aria-label="Delete selected"
          className="w-7 h-7 flex items-center justify-center rounded-md border border-transparent text-txt-secondary hover:text-status-error hover:bg-status-error/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-txt-secondary disabled:cursor-not-allowed transition-all select-none cursor-pointer"
        >
          <DeleteAllDrawingsIcon className="w-4 h-4 text-current" />
        </button>
      </div>
    </div>
  );
};
