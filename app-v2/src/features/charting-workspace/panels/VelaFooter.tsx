import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Search,
  X,
} from 'lucide-react';
import {
  TIMEZONE_OPTIONS,
  findTimezoneOption,
  formatLiveClockInTimezone,
} from '../state/timezones';

interface VelaFooterProps {
  timezone: string;
  timeFormat?: '12h' | '24h';
  onChangeTimezone: (tz: string) => void;
}

export const VelaFooter: React.FC<VelaFooterProps> = ({
  timezone,
  timeFormat = '12h',
  onChangeTimezone,
}) => {
  // Live clock tick (once per second)
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Timezone dropdown state + right-aligned fixed coordinates so it never clips off-screen
  const [isTzOpen, setIsTzOpen] = useState(false);
  const [tzQuery, setTzQuery] = useState('');
  const [tzCoords, setTzCoords] = useState<{ bottom: number; right: number }>({
    bottom: 48,
    right: 12,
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
        opt.city.toLowerCase().includes(q) ||
        opt.offsetLabel.toLowerCase().includes(q) ||
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q)
    );
  }, [tzQuery]);

  useLayoutEffect(() => {
    if (!isTzOpen) return;
    const updatePos = () => {
      const btn = tzTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setTzCoords({
        bottom: Math.max(44, window.innerHeight - rect.top + 8),
        right: Math.max(8, Math.min(window.innerWidth - 310, window.innerWidth - rect.right)),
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

  const liveClockText = useMemo(
    () => formatLiveClockInTimezone(now, timezone, timeFormat),
    [now, timezone, timeFormat]
  );

  return (
    <footer className="h-9 min-h-9 w-full flex-shrink-0 bg-surface border-t border-border-def flex items-center justify-end px-3 gap-2 z-20 select-none">
      {/* Right: Live Clock + Timezone Selector */}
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
        className={`h-7 px-2.5 rounded-md flex items-center text-[11px] font-medium tabular-nums tracking-tight whitespace-nowrap transition-colors cursor-pointer ${
          isTzOpen
            ? 'bg-surface-hover text-txt-primary'
            : 'text-txt-secondary hover:text-txt-primary hover:bg-surface-hover'
        }`}
        title={`Live time · ${selectedTzOption.label} (Click to change timezone)`}
      >
        {liveClockText}
      </button>

      {isTzOpen && (
        <div
          ref={tzMenuRef}
          role="listbox"
          aria-label="Supported IANA Timezones"
          style={{
            position: 'fixed',
            bottom: `${tzCoords.bottom}px`,
            right: `${tzCoords.right}px`,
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
                placeholder="Search city or offset (e.g. Kolkata, UTC+5:30)..."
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
                    className={`w-full text-left px-3 py-1.5 text-xs rounded-lg transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                      isSelected
                        ? 'bg-accent text-txt-inverse font-semibold shadow-xs'
                        : 'text-txt-primary hover:bg-surface-hover'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0 truncate">
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                      <span className="truncate">{opt.city}</span>
                    </span>
                    {opt.offsetLabel && (
                      <span
                        className={`text-[11px] font-mono tabular-nums shrink-0 ${
                          isSelected ? 'text-txt-inverse/85' : 'text-txt-muted'
                        }`}
                      >
                        {opt.offsetLabel}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </footer>
  );
};
