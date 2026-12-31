import React, { useEffect, useMemo, useState } from 'react';
import { Keyboard, RotateCcw, Search, Trash2, AlertTriangle, ArrowLeftRight, Star } from 'lucide-react';
import { VELA_DRAWING_TOOLS } from '../state/workspaceDefaults';
import {
  bindingFromKeyboardEvent,
  findShortcutConflict,
  getDefaultShortcutBindings,
  getEffectiveShortcutDefinitions,
  loadShortcutBindings,
  saveShortcutBindings,
  splitBindingKeys,
  type ShortcutBindingsMap,
  type ShortcutCategory,
  type ShortcutDefinition,
} from './shortcutsConfig';

const CATEGORY_ORDER: readonly ShortcutCategory[] = [
  'General',
  'Panels & UI',
  'Drawing Modes',
  'Drawing Tools',
  'Bar Replay',
];

interface ShortcutsSettingsTabProps {
  favoriteTools?: readonly string[];
}

export const ShortcutsSettingsTab: React.FC<ShortcutsSettingsTabProps> = ({
  favoriteTools = [],
}) => {
  const definitions = useMemo(
    () => getEffectiveShortcutDefinitions(favoriteTools, VELA_DRAWING_TOOLS),
    [favoriteTools]
  );
  const defaults = useMemo(() => getDefaultShortcutBindings(definitions), [definitions]);
  const [bindings, setBindings] = useState<ShortcutBindingsMap>(() => loadShortcutBindings());
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [conflict, setConflict] = useState<{
    actionId: string;
    binding: string;
    other: ShortcutDefinition;
  } | null>(null);

  const hasAnyCustom = useMemo(
    () => definitions.some((def) => (bindings[def.id] ?? '') !== (defaults[def.id] ?? '')),
    [definitions, bindings, defaults]
  );

  const commitBindings = (next: ShortcutBindingsMap) => {
    setBindings(next);
    saveShortcutBindings(next);
  };

  useEffect(() => {
    if (!recordingId) return;

    const handleCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }

      if (e.key === 'Escape') {
        setRecordingId(null);
        setConflict(null);
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        const next = { ...bindings, [recordingId]: '' };
        commitBindings(next);
        setRecordingId(null);
        setConflict(null);
        return;
      }

      const candidate = bindingFromKeyboardEvent(e);
      if (!candidate) return;

      // Require a modifier for single letter/digit keys so typing still opens Symbol/Timeframe Search cleanly
      const parts = candidate.split('+');
      if (parts.length === 1 && /^[a-zA-Z0-9]$/.test(parts[0])) {
        return;
      }

      const existing = findShortcutConflict(definitions, bindings, recordingId, candidate);
      if (existing) {
        setConflict({ actionId: recordingId, binding: candidate, other: existing });
        setRecordingId(null);
        return;
      }

      const next = { ...bindings, [recordingId]: candidate };
      commitBindings(next);
      setRecordingId(null);
      setConflict(null);
    };

    window.addEventListener('keydown', handleCapture, true);
    return () => window.removeEventListener('keydown', handleCapture, true);
  }, [recordingId, bindings, definitions]);

  const handleSwapConflict = () => {
    if (!conflict) return;
    const prevForTarget = bindings[conflict.actionId] ?? '';
    const next: ShortcutBindingsMap = {
      ...bindings,
      [conflict.actionId]: conflict.binding,
      [conflict.other.id]: prevForTarget,
    };
    commitBindings(next);
    setConflict(null);
  };

  const handleAssignForce = () => {
    if (!conflict) return;
    const next: ShortcutBindingsMap = {
      ...bindings,
      [conflict.actionId]: conflict.binding,
      [conflict.other.id]: '',
    };
    commitBindings(next);
    setConflict(null);
  };

  const filteredDefs = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return definitions;
    return definitions.filter(
      (def) =>
        def.label.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q) ||
        def.category.toLowerCase().includes(q) ||
        (bindings[def.id] || '').toLowerCase().includes(q)
    );
  }, [filterText, bindings, definitions]);

  return (
    <div className="flex flex-col gap-4 select-none">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-txt-primary flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-accent" />
            Keyboard Shortcuts
          </h3>
          <p className="text-[11px] text-txt-muted mt-0.5">
            Click any shortcut badge to record a new key combination. Starred favorite drawing tools appear automatically below.
          </p>
        </div>
        <button
          type="button"
          disabled={!hasAnyCustom}
          onClick={() => {
            commitBindings(getDefaultShortcutBindings(definitions));
            setConflict(null);
            setRecordingId(null);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border-def bg-surface text-[11px] font-semibold text-txt-secondary hover:text-txt-primary hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          Reset All
        </button>
      </div>

      {/* Quick Filter */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-txt-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter shortcuts or keys..."
          className="w-full bg-surface border border-border-def focus:border-accent rounded-lg pl-8 pr-3 py-1.5 text-xs text-txt-primary placeholder-txt-muted outline-none transition-colors"
        />
      </div>

      {/* Conflict banner */}
      {conflict && (
        <div className="p-3 rounded-xl bg-status-warning/10 border border-status-warning/35 flex flex-col gap-2 text-[11px]">
          <div className="flex items-start gap-2 text-txt-primary">
            <AlertTriangle className="w-4 h-4 text-status-warning shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold font-mono">{conflict.binding}</span> is already bound to{' '}
              <span className="font-semibold">{conflict.other.label}</span>.
            </div>
          </div>
          <div className="flex items-center gap-2 pl-6">
            <button
              type="button"
              onClick={handleSwapConflict}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-accent text-txt-inverse font-semibold hover:bg-accent-hover cursor-pointer"
            >
              <ArrowLeftRight className="w-3 h-3" />
              Swap
            </button>
            <button
              type="button"
              onClick={handleAssignForce}
              className="px-2.5 py-1 rounded-md border border-border-def bg-surface text-txt-primary font-semibold hover:bg-surface-hover cursor-pointer"
            >
              Reassign & Clear Other
            </button>
            <button
              type="button"
              onClick={() => setConflict(null)}
              className="px-2.5 py-1 rounded-md text-txt-muted hover:text-txt-primary cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Shortcut Groups */}
      {CATEGORY_ORDER.map((category) => {
        const items = filteredDefs.filter((d) => d.category === category);
        if (!items.length) return null;

        return (
          <div key={category} className="flex flex-col gap-1.5">
            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider px-1">
              {category}
            </div>
            <div className="rounded-xl border border-border-def bg-surface divide-y divide-border-sub overflow-hidden">
              {items.map((def) => {
                const isRecording = recordingId === def.id;
                const current = bindings[def.id] ?? '';
                const defaultVal = defaults[def.id] ?? '';
                const isModified = current !== defaultVal;
                const keys = splitBindingKeys(current);

                return (
                  <div
                    key={def.id}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                      isRecording ? 'bg-accent/10' : 'hover:bg-surface-hover/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-txt-primary truncate">
                          {def.label}
                        </span>
                        {def.isFavoriteTool && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-status-warning/15 text-status-warning text-[9px] font-bold uppercase tracking-wide shrink-0">
                            <Star className="w-2.5 h-2.5 fill-current" />
                            Fav
                          </span>
                        )}
                        {isModified && (
                          <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[9px] font-bold uppercase tracking-wide shrink-0">
                            Custom
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px] text-txt-muted truncate mt-0.5">
                        {def.description}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setConflict(null);
                          setRecordingId((prev) => (prev === def.id ? null : def.id));
                        }}
                        className={`min-w-[100px] h-7 px-2.5 rounded-lg border inline-flex items-center justify-center gap-1 cursor-pointer transition-all ${
                          isRecording
                            ? 'border-accent bg-accent/15 text-accent ring-2 ring-accent/25 animate-pulse'
                            : 'border-border-def bg-surface-elevated hover:border-border-focus text-txt-primary'
                        }`}
                      >
                        {isRecording ? (
                          <span className="text-[10.5px] font-semibold">Press keys...</span>
                        ) : keys.length > 0 ? (
                          keys.map((k, idx) => (
                            <React.Fragment key={`${def.id}-${k}-${idx}`}>
                              {idx > 0 && <span className="text-[9px] text-txt-muted">+</span>}
                              <kbd className="px-1.5 py-0.5 rounded bg-modal-bg border border-border-def text-[10px] font-mono font-semibold text-txt-primary shadow-xs leading-none">
                                {k}
                              </kbd>
                            </React.Fragment>
                          ))
                        ) : (
                          <span className="text-[10.5px] text-txt-muted italic">Unbound</span>
                        )}
                      </button>

                      <button
                        type="button"
                        title="Unbind shortcut"
                        disabled={!current}
                        onClick={() => {
                          commitBindings({ ...bindings, [def.id]: '' });
                          setConflict(null);
                        }}
                        className="p-1.5 rounded-md text-txt-muted hover:text-status-error hover:bg-status-error/10 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        title={defaultVal ? `Reset to default (${defaultVal})` : 'Clear binding'}
                        disabled={!isModified}
                        onClick={() => {
                          commitBindings({ ...bindings, [def.id]: defaultVal });
                          setConflict(null);
                        }}
                        className="p-1.5 rounded-md text-txt-muted hover:text-txt-primary hover:bg-surface-hover disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {filteredDefs.length === 0 && (
        <div className="py-10 text-center text-xs text-txt-muted">
          No shortcuts match &ldquo;{filterText}&rdquo;.
        </div>
      )}

      {/* Fixed Typing Shortcuts Hint */}
      <div className="rounded-xl border border-border-sub bg-surface/60 px-3.5 py-2.5 text-[10.5px] text-txt-muted flex items-center justify-between gap-2">
        <span>Quick typing on chart:</span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-modal-bg border border-border-def text-[9.5px] font-mono text-txt-primary">A–Z</kbd>
            Symbol search
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="px-1.5 py-0.5 rounded bg-modal-bg border border-border-def text-[9.5px] font-mono text-txt-primary">0–9</kbd>
            Timeframe
          </span>
        </div>
      </div>
    </div>
  );
};
