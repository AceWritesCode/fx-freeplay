import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Code2,
  Search,
  X,
} from 'lucide-react';
import {
  TIMEZONE_OPTIONS,
  findTimezoneOption,
} from '../state/timezones';
import { ReplayStepBackIcon } from '../components/ToolIcons';

interface VelaFooterProps {
  timezone: string;
  isReplayMode: boolean;
  onChangeTimezone: (tz: string) => void;
  onToggleReplayMode: () => void;
  isPineEditorOpen?: boolean;
  onTogglePineEditor?: () => void;
}

export const VelaFooter: React.FC<VelaFooterProps> = ({
  timezone,
  isReplayMode,
  onChangeTimezone,
  onToggleReplayMode,
  isPineEditorOpen = false,
  onTogglePineEditor,
}) => {
  // Timezone dropdown state + fixed coordinates so it is never clipped by footer/panels
  const [isTzOpen, setIsTzOpen] = useState(false);
  const [tzQuery, setTzQuery] = useState('');
  const [tzCoords, setTzCoords] = useState<{ bottom: number; left: number }>({
    bottom: 54,
    left: 16,
  });
  const tzTriggerRef = useRef<HTMLButtonElement>(null);
  const tzMenuRef = useRef<HTMLDivElement>(null);
  const tzSearchRef = useRef<HTMLInputElement>(null);

  const selectedTzOption = useMemo(() => findTimezoneOption(timezone), [timezone]);

  const filteredTimezones = useMemo(() => {
    const q = tzQuery.trim().toLowerCase();
    if (!q) return TIMEZONE_OPTIONS;
    return TIMEZONE_OPTIONS.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q)
    );
  }, [tzQuery]);

  useLayoutEffect(() => {
    if (!isTzOpen) return;
    const updatePos = () => {
      const btn = tzTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setTzCoords({
        bottom: Math.max(52, window.innerHeight - rect.top + 8),
        left: Math.max(8, Math.min(window.innerWidth - 310, rect.left)),
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [isTzOpen]);

  useEffect(() => {
    if (!isTzOpen) return;
    const focusTimer = window.setTimeout(() => tzSearchRef.current?.focus(), 30);
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        tzMenuRef.current &&
        !tzMenuRef.current.contains(target) &&
        tzTriggerRef.current &&
        !tzTriggerRef.current.contains(target)
      ) {
        setIsTzOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsTzOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isTzOpen]);

  return (
    <footer className="h-10 min-h-10 w-full flex-shrink-0 bg-surface border-t border-border-def flex items-center justify-between px-4 gap-2 z-20 select-none">
      {/* Left: Timezone Picker */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-[10px] text-txt-muted uppercase font-bold tracking-wider hidden sm:inline">
          Timezone:
        </span>
        <button
          ref={tzTriggerRef}
          type="button"
          aria-label="Timezone selector"
          aria-expanded={isTzOpen}
          aria-haspopup="listbox"
          onClick={() => {
            setTzQuery('');
            setIsTzOpen((prev) => !prev);
          }}
          className="h-7 flex items-center gap-1.5 bg-app-bg hover:bg-surface-elevated border border-border-sub hover:border-border-def focus:border-accent rounded-lg px-2.5 text-[10px] text-txt-secondary font-bold transition-all cursor-pointer uppercase tracking-wider"
          title={`Selected Timezone: ${selectedTzOption.label}`}
        >
          <span className="truncate max-w-[160px]">{selectedTzOption.label}</span>
          <ChevronDown
            className={`w-3 h-3 text-txt-muted transition-transform duration-200 flex-shrink-0 ${
              isTzOpen ? 'rotate-180 text-txt-primary' : ''
            }`}
          />
        </button>

        {isTzOpen && (
          <div
            ref={tzMenuRef}
            role="listbox"
            aria-label="Supported IANA Timezones"
            style={{
              position: 'fixed',
              bottom: `${tzCoords.bottom}px`,
              left: `${tzCoords.left}px`,
            }}
            className="w-[300px] max-w-[calc(100vw-16px)] max-h-[380px] bg-surface border border-border-def rounded-xl shadow-2xl z-50 flex flex-col overflow-hidden select-none"
          >
            {/* Search Bar for 400+ IANA Zones */}
            <div className="p-2 border-b border-border-sub bg-app-bg/50 flex-shrink-0">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 pointer-events-none" />
                <input
                  ref={tzSearchRef}
                  type="text"
                  value={tzQuery}
                  onChange={(e) => setTzQuery(e.target.value)}
                  placeholder="Search IANA timezone (e.g. America/New_York)..."
                  className="w-full h-7 bg-surface border border-border-def focus:border-accent rounded-lg pl-8 pr-7 text-[11px] text-txt-primary placeholder:text-txt-muted outline-none"
                />
                {tzQuery && (
                  <button
                    type="button"
                    onClick={() => setTzQuery('')}
                    className="absolute right-2 text-txt-muted hover:text-txt-primary cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-1 flex flex-col gap-0.5">
              {filteredTimezones.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-txt-muted">
                  No matching IANA timezone
                </div>
              ) : (
                filteredTimezones.map((opt) => {
                  const isSelected = selectedTzOption.value === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChangeTimezone(opt.value);
                        setIsTzOpen(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-xs rounded-lg transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                        isSelected
                          ? 'bg-accent text-txt-inverse font-semibold shadow-xs'
                          : 'text-txt-secondary hover:text-txt-primary hover:bg-surface-hover'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right: Pine Editor + Replay Toggle */}
      <div className="flex items-center gap-3 flex-shrink-0 text-[10px] text-txt-muted uppercase tracking-wider font-semibold">
        {onTogglePineEditor && (
          <button
            type="button"
            onClick={onTogglePineEditor}
            data-testid="pine-editor-toggle"
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors duration-150 text-xs font-semibold normal-case tracking-normal cursor-pointer flex-shrink-0 ${
              isPineEditorOpen
                ? 'bg-accent/15 text-accent'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="Toggle Pine Editor"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Pine Editor</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleReplayMode}
          className={`flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors duration-150 text-xs font-semibold normal-case tracking-normal cursor-pointer flex-shrink-0 ${
            isReplayMode
              ? 'bg-accent/15 text-accent'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          title={isReplayMode ? 'Exit Bar Replay' : 'Bar Replay'}
        >
          <ReplayStepBackIcon className="w-[16px] h-[16px]" />
          <span>Replay</span>
        </button>
      </div>
    </footer>
  );
};
