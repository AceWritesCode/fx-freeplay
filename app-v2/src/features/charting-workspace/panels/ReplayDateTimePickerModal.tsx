import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  FastForward,
  Minus,
  Plus,
  Shuffle,
  X,
} from 'lucide-react';
import { formatTimestampInTimezone } from '../state/timezones';
import { getZoneOffsetMs } from '../vela/velaCanvasSettings';

interface ReplayDateTimePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTimestamp: number | null;
  activeSymbol: string | null;
  activeTimeframe: string;
  timezone: string;
  timeFormat: '12h' | '24h';
  hasData?: boolean;
  minTimestamp?: number | null;
  maxTimestamp?: number | null;
  candles?: ReadonlyArray<{ open_time_ms?: number; time?: number }> | null;
  onSelectTimestamp: (timestamp: number) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}

const DAYS_OF_WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface TimeUnitControlProps {
  label: string;
  value: number;
  max: number;
  onChange: (val: number) => void;
}

const TimeUnitControl: React.FC<TimeUnitControlProps> = ({
  label,
  value,
  max,
  onChange,
}) => {
  const [isFocused, setIsFocused] = useState(false);
  const [text, setText] = useState(() => String(value).padStart(2, '0'));

  const handleDecrement = () => {
    const next = value <= 0 ? max : value - 1;
    onChange(next);
    setText(String(next).padStart(2, '0'));
  };

  const handleIncrement = () => {
    const next = value >= max ? 0 : value + 1;
    onChange(next);
    setText(String(next).padStart(2, '0'));
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.deltaY < 0) {
      handleIncrement();
    } else if (e.deltaY > 0) {
      handleDecrement();
    }
  };

  const commitValue = (inputStr: string) => {
    const num = parseInt(inputStr, 10);
    const finalVal = Number.isNaN(num) ? 0 : Math.max(0, Math.min(max, num));
    onChange(finalVal);
    setText(String(finalVal).padStart(2, '0'));
  };

  return (
    <div className="space-y-1">
      <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted px-0.5">
        {label}
      </div>
      <div
        onWheel={handleWheel}
        className="flex items-center justify-between bg-surface-elevated border border-border-sub hover:border-border-def focus-within:border-accent rounded-lg p-1 transition-colors"
      >
        <button
          type="button"
          onClick={handleDecrement}
          className="w-7 h-7 flex items-center justify-center rounded-md bg-app-bg hover:bg-surface-hover text-txt-muted hover:text-txt-primary active:scale-95 transition-all cursor-pointer border border-border-sub/40 shadow-xs"
          title={`Decrement ${label.toLowerCase()}`}
          aria-label={`Decrement ${label.toLowerCase()}`}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <input
          type="text"
          inputMode="numeric"
          value={isFocused ? text : String(value).padStart(2, '0')}
          onFocus={(e) => {
            setIsFocused(true);
            setText(String(value).padStart(2, '0'));
            e.target.select();
          }}
          onBlur={(e) => {
            setIsFocused(false);
            commitValue(e.target.value);
          }}
          onChange={(e) => {
            const raw = e.target.value.replace(/\D/g, '').slice(0, 2);
            setText(raw);
            if (raw !== '') {
              const num = parseInt(raw, 10);
              if (!Number.isNaN(num)) {
                onChange(Math.max(0, Math.min(max, num)));
              }
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              handleIncrement();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              handleDecrement();
            } else if (e.key === 'Enter') {
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="w-12 text-center font-mono text-xs font-bold text-txt-primary bg-transparent focus:outline-hidden tracking-wider cursor-text select-text"
          aria-label={label}
        />

        <button
          type="button"
          onClick={handleIncrement}
          className="w-7 h-7 flex items-center justify-center rounded-md bg-app-bg hover:bg-surface-hover text-txt-muted hover:text-txt-primary active:scale-95 transition-all cursor-pointer border border-border-sub/40 shadow-xs"
          title={`Increment ${label.toLowerCase()}`}
          aria-label={`Increment ${label.toLowerCase()}`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export const ReplayDateTimePickerModal: React.FC<ReplayDateTimePickerModalProps> = ({
  isOpen,
  onClose,
  currentTimestamp,
  activeSymbol,
  activeTimeframe,
  timezone,
  timeFormat,
  hasData = false,
  minTimestamp = null,
  maxTimestamp = null,
  candles = null,
  onSelectTimestamp,
  anchorRef,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top?: number; bottom?: number; left: number }>({
    bottom: 60,
    left: 24,
  });

  const resolvedTz = timezone && timezone !== 'exchange' ? timezone : 'Europe/Athens';

  // Determine an effective starting timestamp within available data boundaries
  const clampTimestamp = (ts: number): number => {
    let clamped = ts;
    if (typeof minTimestamp === 'number' && !Number.isNaN(minTimestamp)) {
      clamped = Math.max(clamped, minTimestamp);
    }
    if (typeof maxTimestamp === 'number' && !Number.isNaN(maxTimestamp)) {
      clamped = Math.min(clamped, maxTimestamp);
    }
    return clamped;
  };

  const getEffectiveInitialTimestamp = (): number => {
    if (typeof currentTimestamp === 'number' && !Number.isNaN(currentTimestamp)) {
      return clampTimestamp(currentTimestamp);
    }
    if (typeof minTimestamp === 'number' && !Number.isNaN(minTimestamp)) {
      return minTimestamp;
    }
    return Date.now();
  };

  const initialTs = getEffectiveInitialTimestamp();
  const initialOffset = getZoneOffsetMs(initialTs, resolvedTz);
  const initialDate = new Date(initialTs + initialOffset);

  const [selectedDate, setSelectedDate] = useState<Date>(initialDate);
  const [viewYear, setViewYear] = useState<number>(initialDate.getUTCFullYear());
  const [viewMonth, setViewMonth] = useState<number>(initialDate.getUTCMonth());
  const [hour, setHour] = useState<number>(initialDate.getUTCHours());
  const [minute, setMinute] = useState<number>(initialDate.getUTCMinutes());

  // Synchronize state whenever modal opens or active data boundary shifts
  useEffect(() => {
    if (isOpen) {
      const ts = getEffectiveInitialTimestamp();
      const offset = getZoneOffsetMs(ts, resolvedTz);
      const syncedDate = new Date(ts + offset);
      setSelectedDate(syncedDate);
      setViewYear(syncedDate.getUTCFullYear());
      setViewMonth(syncedDate.getUTCMonth());
      setHour(syncedDate.getUTCHours());
      setMinute(syncedDate.getUTCMinutes());
    }
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      const anchor = anchorRef.current;
      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        const width = 330;
        const left = Math.max(
          12,
          Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2)
        );
        if (rect.top < 420) {
          setCoords({ top: Math.min(window.innerHeight - 120, rect.bottom + 8), left });
        } else {
          const bottom = Math.max(44, window.innerHeight - rect.top + 8);
          setCoords({ bottom, left });
        }
      }
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [isOpen, anchorRef]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        (!anchorRef.current || !anchorRef.current.contains(target))
      ) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, anchorRef]);

  if (!isOpen) return null;

  const commitDateTime = (date: Date, h: number, m: number) => {
    const targetTz = timezone && timezone !== 'exchange' ? timezone : 'Europe/Athens';
    const naiveUtc = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), h, m, 0);
    const offset = getZoneOffsetMs(naiveUtc, targetTz);
    const rawUtc = naiveUtc - offset;
    const targetUtc = clampTimestamp(rawUtc);

    if (targetUtc !== rawUtc) {
      const syncedOffset = getZoneOffsetMs(targetUtc, resolvedTz);
      const syncedDate = new Date(targetUtc + syncedOffset);
      setSelectedDate(syncedDate);
      setViewYear(syncedDate.getUTCFullYear());
      setViewMonth(syncedDate.getUTCMonth());
      setHour(syncedDate.getUTCHours());
      setMinute(syncedDate.getUTCMinutes());
    }
    onSelectTimestamp(targetUtc);
  };

  const handleStartFromFirst = () => {
    if (typeof minTimestamp !== 'number') return;
    const offset = getZoneOffsetMs(minTimestamp, resolvedTz);
    const syncedDate = new Date(minTimestamp + offset);
    setSelectedDate(syncedDate);
    setViewYear(syncedDate.getUTCFullYear());
    setViewMonth(syncedDate.getUTCMonth());
    setHour(syncedDate.getUTCHours());
    setMinute(syncedDate.getUTCMinutes());
    onSelectTimestamp(minTimestamp);
    onClose();
  };

  const handleRandomDate = () => {
    if (typeof minTimestamp !== 'number' || typeof maxTimestamp !== 'number') return;
    let chosenTs: number;
    if (Array.isArray(candles) && candles.length > 0) {
      const getCandleTime = (c: any) =>
        typeof c.open_time_ms === 'number'
          ? c.open_time_ms
          : typeof c.time === 'number'
          ? c.time
          : null;
      // Reserve at least 1 candle in front to replay forward when candles > 1
      const maxIdx = candles.length > 1 ? candles.length - 2 : 0;
      const randIdx = Math.floor(Math.random() * (maxIdx + 1));
      const candleTs = getCandleTime(candles[randIdx]);
      chosenTs = typeof candleTs === 'number' ? candleTs : minTimestamp;
    } else {
      chosenTs = Math.round(minTimestamp + Math.random() * (maxTimestamp - minTimestamp));
    }
    chosenTs = clampTimestamp(chosenTs);
    const offset = getZoneOffsetMs(chosenTs, resolvedTz);
    const syncedDate = new Date(chosenTs + offset);
    setSelectedDate(syncedDate);
    setViewYear(syncedDate.getUTCFullYear());
    setViewMonth(syncedDate.getUTCMonth());
    setHour(syncedDate.getUTCHours());
    setMinute(syncedDate.getUTCMinutes());
    onSelectTimestamp(chosenTs);
    onClose();
  };

  // Month navigation boundary checks
  const prevMonthLastDay = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
  const prevMonthEndNaive = Date.UTC(viewYear, viewMonth - 1, prevMonthLastDay, 23, 59, 59, 999);
  const prevMonthEndUtc = prevMonthEndNaive - getZoneOffsetMs(prevMonthEndNaive, resolvedTz);
  const isPrevMonthDisabled = typeof minTimestamp === 'number' && prevMonthEndUtc < minTimestamp;

  const nextMonthStartNaive = Date.UTC(viewYear, viewMonth + 1, 1, 0, 0, 0, 0);
  const nextMonthStartUtc = nextMonthStartNaive - getZoneOffsetMs(nextMonthStartNaive, resolvedTz);
  const isNextMonthDisabled = typeof maxTimestamp === 'number' && nextMonthStartUtc > maxTimestamp;

  // Calendar Matrix (Monday = 0, Sunday = 6)
  const firstDayOfMonth = new Date(Date.UTC(viewYear, viewMonth, 1));
  const lastDayOfMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0));
  let startDayOfWeek = firstDayOfMonth.getUTCDay() - 1;
  if (startDayOfWeek === -1) startDayOfWeek = 6;

  const daysInMonth = lastDayOfMonth.getUTCDate();

  const calendarDays: Array<{
    day: number;
    monthOffset: -1 | 0 | 1;
    date: Date;
    isSelected: boolean;
    isDisabled: boolean;
  }> = [];

  for (let i = startDayOfWeek - 1; i >= 0; i--) {
    const day = prevMonthLastDay - i;
    const date = new Date(Date.UTC(viewYear, viewMonth - 1, day));
    const dayStartNaive = Date.UTC(viewYear, viewMonth - 1, day, 0, 0, 0, 0);
    const dayStartUtc = dayStartNaive - getZoneOffsetMs(dayStartNaive, resolvedTz);
    const dayEndNaive = Date.UTC(viewYear, viewMonth - 1, day, 23, 59, 59, 999);
    const dayEndUtc = dayEndNaive - getZoneOffsetMs(dayEndNaive, resolvedTz);
    const isDisabled =
      (typeof minTimestamp === 'number' && dayEndUtc < minTimestamp) ||
      (typeof maxTimestamp === 'number' && dayStartUtc > maxTimestamp);
    calendarDays.push({
      day,
      monthOffset: -1,
      date,
      isSelected: false,
      isDisabled,
    });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(Date.UTC(viewYear, viewMonth, day));
    const isSelected =
      selectedDate.getUTCFullYear() === viewYear &&
      selectedDate.getUTCMonth() === viewMonth &&
      selectedDate.getUTCDate() === day;
    const dayStartNaive = Date.UTC(viewYear, viewMonth, day, 0, 0, 0, 0);
    const dayStartUtc = dayStartNaive - getZoneOffsetMs(dayStartNaive, resolvedTz);
    const dayEndNaive = Date.UTC(viewYear, viewMonth, day, 23, 59, 59, 999);
    const dayEndUtc = dayEndNaive - getZoneOffsetMs(dayEndNaive, resolvedTz);
    const isDisabled =
      (typeof minTimestamp === 'number' && dayEndUtc < minTimestamp) ||
      (typeof maxTimestamp === 'number' && dayStartUtc > maxTimestamp);
    calendarDays.push({
      day,
      monthOffset: 0,
      date,
      isSelected,
      isDisabled,
    });
  }

  const remainingCells = 42 - calendarDays.length;
  for (let day = 1; day <= remainingCells; day++) {
    const date = new Date(Date.UTC(viewYear, viewMonth + 1, day));
    const dayStartNaive = Date.UTC(viewYear, viewMonth + 1, day, 0, 0, 0, 0);
    const dayStartUtc = dayStartNaive - getZoneOffsetMs(dayStartNaive, resolvedTz);
    const dayEndNaive = Date.UTC(viewYear, viewMonth + 1, day, 23, 59, 59, 999);
    const dayEndUtc = dayEndNaive - getZoneOffsetMs(dayEndNaive, resolvedTz);
    const isDisabled =
      (typeof minTimestamp === 'number' && dayEndUtc < minTimestamp) ||
      (typeof maxTimestamp === 'number' && dayStartUtc > maxTimestamp);
    calendarDays.push({
      day,
      monthOffset: 1,
      date,
      isSelected: false,
      isDisabled,
    });
  }

  const targetTz = timezone && timezone !== 'exchange' ? timezone : 'Europe/Athens';
  const naiveUtcPreview = Date.UTC(
    selectedDate.getUTCFullYear(),
    selectedDate.getUTCMonth(),
    selectedDate.getUTCDate(),
    hour,
    minute,
    0
  );
  const previewOffset = getZoneOffsetMs(naiveUtcPreview, targetTz);
  const previewTimestamp = clampTimestamp(naiveUtcPreview - previewOffset);

  const formattedTargetPreview = formatTimestampInTimezone(
    previewTimestamp,
    timezone,
    timeFormat
  );

  const formatDateCompact = (ts: number) => {
    const offset = getZoneOffsetMs(ts, resolvedTz);
    const d = new Date(ts + offset);
    const monthShort = MONTH_NAMES[d.getUTCMonth()].slice(0, 3);
    return `${String(d.getUTCDate()).padStart(2, '0')} ${monthShort} ${d.getUTCFullYear()}`;
  };

  const rangeText =
    hasData && typeof minTimestamp === 'number' && typeof maxTimestamp === 'number'
      ? `${formatDateCompact(minTimestamp)} – ${formatDateCompact(maxTimestamp)}`
      : hasData
      ? 'Historical range loaded'
      : 'No data available';

  return (
    <div
      ref={popoverRef}
      style={{
        position: 'fixed',
        ...(typeof coords.top === 'number'
          ? { top: `${coords.top}px` }
          : { bottom: `${coords.bottom ?? 60}px` }),
        left: `${coords.left}px`,
      }}
      className={`bg-surface border border-border-def rounded-xl shadow-2xl z-50 w-[330px] overflow-hidden flex flex-col text-txt-secondary select-none ${
        typeof coords.top === 'number' ? 'origin-top' : 'origin-bottom'
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Popover Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-def bg-surface-elevated/40">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-accent" />
          <h2 className="text-xs font-bold text-txt-primary">Jump to Replay Date</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Data Range Subheader */}
      <div className="px-4 py-1.5 bg-app-bg/60 border-b border-border-sub/40 text-[10px] flex items-center justify-between text-txt-muted">
        <span className="font-semibold text-txt-secondary">
          {activeSymbol ?? 'No Symbol'} · {activeTimeframe}
        </span>
        <span className="truncate max-w-[170px]" title={rangeText}>
          {rangeText}
        </span>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-2 gap-2 p-2.5 bg-surface border-b border-border-sub/40">
        <button
          type="button"
          disabled={!hasData || typeof minTimestamp !== 'number'}
          onClick={handleStartFromFirst}
          data-testid="replay-start-from-first-btn"
          className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-surface-elevated hover:bg-surface-hover border border-border-sub text-[11px] font-medium text-txt-primary transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          title="Jump to start of data (leaves 1 candle visible)"
        >
          <FastForward className="w-3.5 h-3.5 rotate-180 text-accent" />
          <span>Start Date</span>
        </button>

        <button
          type="button"
          disabled={!hasData || typeof minTimestamp !== 'number' || typeof maxTimestamp !== 'number'}
          onClick={handleRandomDate}
          data-testid="replay-random-date-btn"
          className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-surface-elevated hover:bg-surface-hover border border-border-sub text-[11px] font-medium text-txt-primary transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          title="Pick a random date within available data"
        >
          <Shuffle className="w-3.5 h-3.5 text-accent" />
          <span>Random Date</span>
        </button>
      </div>

      {/* Calendar Navigation & Matrix */}
      <div className="p-3 space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-bold text-txt-primary">
            {MONTH_NAMES[viewMonth]} {viewYear}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isPrevMonthDisabled}
              onClick={() => {
                if (isPrevMonthDisabled) return;
                if (viewMonth === 0) {
                  setViewMonth(11);
                  setViewYear((y) => y - 1);
                } else {
                  setViewMonth((m) => m - 1);
                }
              }}
              className="p-1 rounded-md hover:bg-surface-hover text-txt-muted hover:text-txt-primary disabled:opacity-20 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Previous Month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={isNextMonthDisabled}
              onClick={() => {
                if (isNextMonthDisabled) return;
                if (viewMonth === 11) {
                  setViewMonth(0);
                  setViewYear((y) => y + 1);
                } else {
                  setViewMonth((m) => m + 1);
                }
              }}
              className="p-1 rounded-md hover:bg-surface-hover text-txt-muted hover:text-txt-primary disabled:opacity-20 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Next Month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div>
          <div className="grid grid-cols-7 text-center mb-1 text-[10px] font-bold text-txt-muted uppercase tracking-wider">
            {DAYS_OF_WEEK.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {calendarDays.map((item, idx) => {
              const isCurrentMonth = item.monthOffset === 0;
              return (
                <button
                  key={idx}
                  type="button"
                  disabled={item.isDisabled}
                  onClick={() => {
                    if (item.isDisabled) return;
                    setSelectedDate(item.date);
                    setViewYear(item.date.getUTCFullYear());
                    setViewMonth(item.date.getUTCMonth());
                    commitDateTime(item.date, hour, minute);
                    onClose();
                  }}
                  className={`h-7 w-full flex items-center justify-center rounded-md font-medium text-xs transition-all ${
                    item.isDisabled
                      ? 'opacity-20 cursor-not-allowed text-txt-muted/30 pointer-events-none'
                      : item.isSelected
                      ? 'bg-accent text-txt-inverse font-bold shadow-xs cursor-pointer'
                      : isCurrentMonth
                      ? 'text-txt-primary hover:bg-surface-hover cursor-pointer'
                      : 'text-txt-muted/65 hover:bg-surface-hover cursor-pointer'
                  }`}
                >
                  {item.day}
                </button>
              );
            })}
          </div>
        </div>

        {/* Time Picker Controls */}
        <div className="pt-2 border-t border-border-sub/40 space-y-2">
          <div className="flex items-center gap-1.5 text-xs text-txt-muted">
            <Clock className="w-3.5 h-3.5 text-accent" />
            <span className="font-semibold text-txt-primary">Time</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <TimeUnitControl
              label="Hours"
              value={hour}
              max={23}
              onChange={(nextH) => {
                setHour(nextH);
                commitDateTime(selectedDate, nextH, minute);
              }}
            />
            <TimeUnitControl
              label="Minutes"
              value={minute}
              max={59}
              onChange={(nextM) => {
                setMinute(nextM);
                commitDateTime(selectedDate, hour, nextM);
              }}
            />
          </div>
        </div>

        {/* Selected Target Preview */}
        <div className="py-1.5 px-2.5 rounded-lg bg-surface-elevated/50 border border-border-sub/30 flex items-center justify-between text-[11px]">
          <span className="text-txt-muted">Target:</span>
          <span className="font-mono font-semibold text-txt-primary">
            {formattedTargetPreview}
          </span>
        </div>
      </div>
    </div>
  );
};
