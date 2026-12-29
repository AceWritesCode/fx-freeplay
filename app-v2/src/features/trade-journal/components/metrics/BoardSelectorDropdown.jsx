import React, { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Plus,
  Pencil,
  Pin,
  PlusCircle,
  Trash2
} from 'lucide-react';

export default function BoardSelectorDropdown({
  boards = [],
  activeBoardId,
  isEditMode = false,
  onSelectBoard,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
  onTogglePinBoard,
  onToggleEditMode
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const dropdownRef = useRef(null);

  const activeBoard = boards.find(b => b.id === activeBoardId) || boards[0] || { id: 'board_1', name: 'Board 1' };

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
        setRenamingId(null);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleStartRename = (id, currentName, e) => {
    if (e) e.stopPropagation();
    setRenamingId(id);
    setRenameValue(currentName);
  };

  const handleSaveRename = (id) => {
    if (renameValue.trim()) {
      onRenameBoard(id, renameValue.trim());
    }
    setRenamingId(null);
  };

  const handleKeyDown = (e, id) => {
    if (e.key === 'Enter') {
      handleSaveRename(id);
    } else if (e.key === 'Escape') {
      setRenamingId(null);
    }
  };

  return (
    <div className="relative inline-flex items-center shrink-0" ref={dropdownRef}>
      {/* Trigger Group: [Board Name v] [+] [Pencil (Edit Layout)] */}
      <div className="flex items-center gap-0.5 bg-surface-inset p-0.5 rounded-xl border border-border/80 shadow-xs shrink-0">
        {/* Main Board Dropdown Button (Opens downward) */}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-txt-inverse font-mono text-xs font-bold whitespace-nowrap shrink-0 transition-all active:scale-95 shadow-sm cursor-pointer"
          title="Switch dashboard board"
        >
          <span>{activeBoard.name}</span>
          <ChevronDown
            size={13}
            className={`shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {/* Quick New Board Button */}
        <button
          type="button"
          onClick={() => {
            onCreateBoard();
            setIsOpen(false);
          }}
          className="p-1.5 text-muted hover:text-primary hover:bg-surface rounded-lg transition-colors"
          title="Create new board"
        >
          <Plus size={14} />
        </button>

        {/* Edit Layout Button (Replaces rename button, toggles edit mode) */}
        <button
          type="button"
          onClick={() => onToggleEditMode && onToggleEditMode()}
          className={`p-1.5 rounded-lg transition-all ${
            isEditMode
              ? 'bg-accent text-txt-inverse shadow-xs'
              : 'text-muted hover:text-primary hover:bg-surface'
          }`}
          title={isEditMode ? 'Exit edit layout mode' : 'Edit layout'}
        >
          <Pencil size={13} className={isEditMode ? 'text-white' : ''} />
        </button>
      </div>

      {/* Popover Dropdown Menu (Opens DOWNWARD) */}
      {isOpen && (
        <div className="absolute top-full mt-2 left-0 min-w-[210px] w-max bg-surface border border-border rounded-xl shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-150">
          {/* List of Boards */}
          <div className="space-y-0.5 max-h-64 overflow-y-auto scrollbar-none">
            {boards.map((b) => {
              const isActive = b.id === activeBoardId;
              const isRenaming = renamingId === b.id;

              return (
                <div
                  key={b.id}
                  onClick={() => {
                    if (!isRenaming) {
                      onSelectBoard(b.id);
                      setIsOpen(false);
                    }
                  }}
                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-all ${
                    isActive
                      ? 'bg-surface-subtle text-primary font-semibold'
                      : 'text-secondary hover:text-primary hover:bg-surface-hover'
                  }`}
                >
                  {/* Board Title or Inline Rename Input */}
                  <div className="flex-1 min-w-0 pr-2">
                    {isRenaming ? (
                      <input
                        autoFocus
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => handleSaveRename(b.id)}
                        onKeyDown={(e) => handleKeyDown(e, b.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="w-full bg-surface-inset border border-indigo-500 rounded px-1.5 py-0.5 text-xs text-primary focus:outline-none"
                      />
                    ) : (
                      <span className="truncate block font-mono">{b.name}</span>
                    )}
                  </div>

                  {/* Actions: Pin & Pencil for Rename */}
                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    {/* Pin button */}
                    <button
                      type="button"
                      onClick={() => onTogglePinBoard && onTogglePinBoard(b.id)}
                      className={`p-1 rounded hover:bg-surface-hover transition-colors ${
                        b.isPinned
                          ? 'text-indigo-400 fill-indigo-400'
                          : 'text-muted hover:text-indigo-300'
                      }`}
                      title={b.isPinned ? 'Pinned board' : 'Pin board to top'}
                    >
                      <Pin size={13} className={b.isPinned ? 'fill-indigo-400' : ''} />
                    </button>

                    {/* Pencil rename button */}
                    <button
                      type="button"
                      onClick={(e) => handleStartRename(b.id, b.name, e)}
                      className="p-1 rounded text-indigo-400 hover:text-indigo-300 hover:bg-surface-hover transition-colors"
                      title="Rename board"
                    >
                      <Pencil size={13} />
                    </button>

                    {/* Delete button (only if > 1 board exists) */}
                    {boards.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Delete "${b.name}"?`)) {
                            onDeleteBoard(b.id);
                          }
                        }}
                        className="p-1 rounded text-muted hover:text-rose-400 hover:bg-rose-950/40 transition-colors"
                        title="Delete board"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Bottom Divider & "New Board" button */}
          <div className="border-t border-[#232738] mt-1 pt-1">
            <button
              type="button"
              onClick={() => {
                onCreateBoard();
                setIsOpen(false);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold text-primary hover:text-indigo-300 hover:bg-surface transition-colors text-left"
            >
              <PlusCircle size={15} className="text-indigo-400" />
              <span>New board</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
