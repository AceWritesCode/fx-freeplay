import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import {
  Calendar as CalendarIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  X,
  Check,
  MoreHorizontal
} from 'lucide-react';
import CustomSelect from '../common/CustomSelect';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

const WEEK_DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function padZero(num) {
  return String(num).padStart(2, '0');
}

function toDateString(year, month, day) {
  return `${year}-${padZero(month + 1)}-${padZero(day)}`;
}

function parseDateYMD(str) {
  if (!str) return new Date(2026, 9, 15);
  const parts = str.split('-');
  return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
}

function formatDisplayDate(dateStr, isToday = false) {
  if (!dateStr) return '';
  const d = parseDateYMD(dateStr);
  if (isToday) return 'Today';
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export default function DateRangeFilter() {
  const {
    dateRangePreset,
    setDateRangePreset,
    customDateRange,
    setCustomDateRange,
    autoSyncEnabled,
    setAutoSyncEnabled,
    selectedSymbol,
    setSelectedSymbol,
    selectedDirection,
    setSelectedDirection,
    availableSymbols,
    activeAccount
  } = useTradeData();

  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  // Earliest trade open date for "All Time"
  const earliestTradeDate = useMemo(() => {
    if (!activeAccount?.trades || activeAccount.trades.length === 0) {
      return '2026-06-01';
    }
    const dates = activeAccount.trades
      .map(t => (t.OpenTime || t.CloseTime || '').split(' ')[0].replace(/\./g, '-'))
      .filter(Boolean)
      .sort();
    return dates[0] || '2026-06-01';
  }, [activeAccount]);

  // Draft selection state inside popover
  const [draftPreset, setDraftPreset] = useState(dateRangePreset || 'ALL');
  const [draftStart, setDraftStart] = useState(() => {
    if (dateRangePreset === 'ALL') return earliestTradeDate;
    return customDateRange?.startDate || earliestTradeDate;
  });
  const [draftEnd, setDraftEnd] = useState(customDateRange?.endDate || '2026-10-15');
  const [selectingStep, setSelectingStep] = useState('start');
  const [draftAutoSync, setDraftAutoSync] = useState(autoSyncEnabled);

  // "In the last" interactive popover state
  const [inLastValue, setInLastValue] = useState('30');
  const [inLastUnit, setInLastUnit] = useState('days'); // 'days' | 'months'
  const [showInLastPopover, setShowInLastPopover] = useState(false);
  const [showUnitDropdown, setShowUnitDropdown] = useState(false);

  // "... More" dropdown state
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  // Month navigation views
  const [leftMonth, setLeftMonth] = useState(() => {
    const s = parseDateYMD(draftStart);
    return { year: s.getFullYear(), month: s.getMonth() };
  });

  const [rightMonth, setRightMonth] = useState(() => {
    const e = parseDateYMD(draftEnd);
    return { year: e.getFullYear(), month: e.getMonth() };
  });

  const containerRef = useRef(null);
  const filterRef = useRef(null);

  // Sync earliest trade start date when trades change in All Time preset
  useEffect(() => {
    if (dateRangePreset === 'ALL') {
      setDraftStart(earliestTradeDate);
      setCustomDateRange(prev => ({
        ...prev,
        startDate: earliestTradeDate
      }));
    }
  }, [earliestTradeDate, dateRangePreset]);

  // Click outside listener
  useEffect(() => {
    function handleClickOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsCalendarOpen(false);
      }
      if (filterRef.current && !filterRef.current.contains(event.target)) {
        setIsFilterOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleOpenCalendar = () => {
    const currentStart = dateRangePreset === 'ALL' ? earliestTradeDate : (customDateRange?.startDate || earliestTradeDate);
    const currentEnd = customDateRange?.endDate || '2026-10-15';

    setDraftPreset(dateRangePreset);
    setDraftStart(currentStart);
    setDraftEnd(currentEnd);
    setDraftAutoSync(autoSyncEnabled);
    setSelectingStep('start');
    setShowMoreMenu(false);
    setShowInLastPopover(false);

    const s = parseDateYMD(currentStart);
    const e = parseDateYMD(currentEnd);
    setLeftMonth({ year: s.getFullYear(), month: s.getMonth() });

    if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) {
      if (e.getMonth() === 11) {
        setRightMonth({ year: e.getFullYear() + 1, month: 0 });
      } else {
        setRightMonth({ year: e.getFullYear(), month: e.getMonth() + 1 });
      }
    } else {
      setRightMonth({ year: e.getFullYear(), month: e.getMonth() });
    }

    setIsCalendarOpen(!isCalendarOpen);
    setIsFilterOpen(false);
  };

  const handleApplyPreset = (presetId) => {
    const todayStr = '2026-10-15';
    let startStr = earliestTradeDate;

    if (presetId === 'TODAY') {
      startStr = todayStr;
      setLeftMonth({ year: 2026, month: 9 });
      setRightMonth({ year: 2026, month: 10 });
    } else if (presetId === '1_WEEK') {
      startStr = '2026-10-08';
      setLeftMonth({ year: 2026, month: 9 });
      setRightMonth({ year: 2026, month: 10 });
    } else if (presetId === '1_MONTH') {
      startStr = '2026-09-15';
      setLeftMonth({ year: 2026, month: 8 });
      setRightMonth({ year: 2026, month: 9 });
    } else if (presetId === '1_YEAR') {
      startStr = '2025-10-15';
      setLeftMonth({ year: 2025, month: 9 });
      setRightMonth({ year: 2026, month: 9 });
    } else if (presetId === 'ALL') {
      startStr = earliestTradeDate;
      const s = parseDateYMD(earliestTradeDate);
      setLeftMonth({ year: s.getFullYear(), month: s.getMonth() });
      setRightMonth({ year: 2026, month: 9 });
    }

    setDraftPreset(presetId);
    setDraftStart(startStr);
    setDraftEnd(todayStr);
    setShowMoreMenu(false);
    setShowInLastPopover(false);
  };

  // "In The Last" calculation
  const handleInTheLastChange = (valStr, unitStr) => {
    const num = parseInt(valStr, 10);
    if (isNaN(num) || num <= 0) return;

    const today = new Date(2026, 9, 15);
    let past = new Date(today.getTime());

    if (unitStr === 'days') {
      past = new Date(today.getTime() - num * 24 * 60 * 60 * 1000);
    } else if (unitStr === 'months') {
      past = new Date(today.getFullYear(), today.getMonth() - num, today.getDate());
    }

    const startStr = toDateString(past.getFullYear(), past.getMonth(), past.getDate());
    const endStr = '2026-10-15';

    setDraftPreset('CUSTOM');
    setDraftStart(startStr);
    setDraftEnd(endStr);
    setLeftMonth({ year: past.getFullYear(), month: past.getMonth() });
    setRightMonth({ year: 2026, month: 9 });
  };

  const handleMorePreset = (type) => {
    let startStr = '2026-10-01';
    let endStr = '2026-10-15';

    if (type === 'THIS_MONTH') {
      startStr = '2026-10-01';
      endStr = '2026-10-15';
      setLeftMonth({ year: 2026, month: 9 });
      setRightMonth({ year: 2026, month: 10 });
    } else if (type === 'LAST_MONTH') {
      startStr = '2026-09-01';
      endStr = '2026-09-30';
      setLeftMonth({ year: 2026, month: 8 });
      setRightMonth({ year: 2026, month: 9 });
    } else if (type === 'YTD') {
      startStr = '2026-01-01';
      endStr = '2026-10-15';
      setLeftMonth({ year: 2026, month: 0 });
      setRightMonth({ year: 2026, month: 9 });
    }

    setDraftPreset('CUSTOM');
    setDraftStart(startStr);
    setDraftEnd(endStr);
    setShowMoreMenu(false);
  };

  const handleDayClick = (year, month, day) => {
    const clickedStr = toDateString(year, month, day);

    if (selectingStep === 'start') {
      setDraftStart(clickedStr);
      setDraftEnd(clickedStr);
      setSelectingStep('end');
      setDraftPreset('CUSTOM');
    } else {
      if (clickedStr < draftStart) {
        setDraftEnd(draftStart);
        setDraftStart(clickedStr);
      } else {
        setDraftEnd(clickedStr);
      }
      setSelectingStep('start');
      setDraftPreset('CUSTOM');
    }
  };

  const handleApply = () => {
    setDateRangePreset(draftPreset);
    setCustomDateRange({
      startDate: draftStart,
      endDate: draftEnd
    });
    setAutoSyncEnabled(draftAutoSync);
    setIsCalendarOpen(false);
  };

  const handleCancel = () => {
    setIsCalendarOpen(false);
  };

  const prevMonth = (setter) => {
    setter(prev => {
      if (prev.month === 0) return { year: prev.year - 1, month: 11 };
      return { year: prev.year, month: prev.month - 1 };
    });
  };

  const nextMonth = (setter) => {
    setter(prev => {
      if (prev.month === 11) return { year: prev.year + 1, month: 0 };
      return { year: prev.year, month: prev.month + 1 };
    });
  };

  // Render a calendar grid with 100% continuous unbroken range ribbons
  const renderCalendarMonth = (monthState, setMonthState) => {
    const { year, month } = monthState;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstDayIndex = new Date(year, month, 1).getDay();

    const cells = [];

    // Empty lead spaces
    for (let i = 0; i < firstDayIndex; i++) {
      cells.push(<div key={`blank-${i}`} className="h-8 w-full" />);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = toDateString(year, month, day);
      const isStart = dateStr === draftStart;
      const isEnd = dateStr === draftEnd;
      const isInRange = dateStr > draftStart && dateStr < draftEnd;
      const dayOfWeek = (firstDayIndex + day - 1) % 7;

      const isWeekStart = dayOfWeek === 0;
      const isWeekEnd = dayOfWeek === 6;
      const isMonthFirst = day === 1;
      const isMonthLast = day === daysInMonth;

      cells.push(
        <div
          key={dateStr}
          onClick={() => handleDayClick(year, month, day)}
          className={`h-8 w-full flex items-center justify-center relative cursor-pointer text-xs select-none ${
            isInRange ? 'bg-accent/15' : ''
          } ${
            (isInRange && (isWeekStart || isMonthFirst)) ? 'rounded-l-md' : ''
          } ${
            (isInRange && (isWeekEnd || isMonthLast)) ? 'rounded-r-md' : ''
          }`}
        >
          {/* Continuous connector underlay behind start date */}
          {isStart && !isEnd && draftEnd > draftStart && (
            <div className="absolute right-0 top-0 bottom-0 w-1/2 bg-accent/15 z-0" />
          )}

          {/* Continuous connector underlay behind end date */}
          {isEnd && !isStart && draftEnd > draftStart && (
            <div className="absolute left-0 top-0 bottom-0 w-1/2 bg-accent/15 z-0" />
          )}

          {/* Centered circular badge */}
          <span
            className={`h-7 w-7 flex items-center justify-center rounded-full font-medium relative z-10 transition ${
              isStart || isEnd
                ? 'bg-accent text-txt-inverse font-bold shadow-md ring-2 ring-accent/30'
                : isInRange
                ? 'text-primary hover:text-primary'
                : 'text-muted hover:text-primary hover:bg-surface-hover'
            }`}
          >
            {day}
          </span>
        </div>
      );
    }

    return (
      <div className="w-[285px] space-y-3">
        {/* Month Header */}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1.5 font-semibold text-primary text-xs cursor-pointer hover:text-accent transition">
            <span>{MONTH_NAMES[month]} {year}</span>
            <ChevronDown size={12} className="text-muted" />
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => prevMonth(setMonthState)}
              className="p-1 text-muted hover:text-primary hover:bg-surface-hover rounded transition"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              onClick={() => nextMonth(setMonthState)}
              className="p-1 text-muted hover:text-primary hover:bg-surface-hover rounded transition"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* S M T W T F S Labels */}
        <div className="grid grid-cols-7 text-center text-[11px] font-semibold text-muted">
          {WEEK_DAYS.map((d, i) => (
            <span key={i} className="h-6 flex items-center justify-center">
              {d}
            </span>
          ))}
        </div>

        {/* Days Matrix with 0 horizontal gap for solid horizontal ribbons */}
        <div className="grid grid-cols-7 gap-y-1.5 gap-x-0 text-center">
          {cells}
        </div>
      </div>
    );
  };

  const isEndToday = customDateRange.endDate === '2026-10-15';
  const effectiveStart = dateRangePreset === 'ALL' ? earliestTradeDate : customDateRange.startDate;
  const displayRangeText = `${formatDisplayDate(effectiveStart)} – ${formatDisplayDate(customDateRange.endDate, isEndToday)}`;
  const presetPillText = dateRangePreset === 'ALL'
    ? 'All'
    : dateRangePreset === 'TODAY'
    ? 'Today'
    : dateRangePreset === '1_WEEK'
    ? '1W'
    : dateRangePreset === '1_MONTH'
    ? '1M'
    : dateRangePreset === '1_YEAR'
    ? '1Y'
    : 'Custom';

  const hasActiveFilters = selectedSymbol !== 'ALL' || selectedDirection !== 'ALL';

  return (
    <div className="flex items-center gap-1.5 text-xs shrink-0" ref={containerRef}>
      {/* Top Navbar Date Range Trigger Button */}
      <button
        onClick={handleOpenCalendar}
        className="flex items-center gap-1.5 px-2.5 py-1.5 bg-surface hover:bg-surface-hover border border-border hover:border-accent/50 rounded-lg text-primary transition shadow-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
      >
        <CalendarIcon size={13} className="text-accent shrink-0" />
        <span className="font-medium text-xs text-primary whitespace-nowrap">{displayRangeText}</span>
        <span className="px-1.5 py-0.5 rounded-full bg-accent/15 text-accent font-bold text-[10px] whitespace-nowrap shrink-0">
          {presetPillText}
        </span>
        <ChevronDown size={13} className={`text-muted shrink-0 transition-transform ${isCalendarOpen ? 'rotate-180' : ''}`} />
      </button>

      {/* Filter Button & Popover */}
      <div className="relative shrink-0" ref={filterRef}>
        <button
          onClick={() => {
            setIsFilterOpen(!isFilterOpen);
            setIsCalendarOpen(false);
          }}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 border rounded-lg transition font-medium whitespace-nowrap shrink-0 cursor-pointer ${
            hasActiveFilters
              ? 'bg-accent/15 border-accent text-accent'
              : 'bg-surface border-border hover:border-border-light text-secondary hover:text-primary'
          }`}
        >
          <Filter size={13} className="text-accent shrink-0" />
          <span>Filter</span>
          {hasActiveFilters && (
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse"></span>
          )}
        </button>

        {isFilterOpen && (
          <div className="absolute right-0 top-full mt-2 w-64 bg-surface border border-border rounded-xl shadow-2xl z-50 p-4 space-y-3 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <span className="text-xs font-semibold text-primary">Trade Filters</span>
              {hasActiveFilters && (
                <button
                  onClick={() => {
                    setSelectedSymbol('ALL');
                    setSelectedDirection('ALL');
                  }}
                  className="text-[11px] text-muted hover:text-loss transition flex items-center gap-1"
                >
                  <X size={11} /> Reset
                </button>
              )}
            </div>

            {/* Symbol Filter */}
            <div>
              <label className="text-[11px] text-muted block mb-1 font-medium">Symbol</label>
              <CustomSelect
                value={selectedSymbol}
                onChange={(e) => setSelectedSymbol(e.target.value)}
                options={[
                  { value: 'ALL', label: `All Symbols (${availableSymbols.length})` },
                  ...availableSymbols.map(s => ({ value: s, label: s }))
                ]}
                size="sm"
                className="py-1.5 text-xs"
              />
            </div>

            {/* Direction Filter */}
            <div>
              <label className="text-[11px] text-muted block mb-1 font-medium">Order Direction</label>
              <div className="grid grid-cols-3 gap-1 bg-surface-inset p-1 rounded-md border border-border">
                {['ALL', 'BUY', 'SELL'].map(dir => (
                  <button
                    key={dir}
                    onClick={() => setSelectedDirection(dir)}
                    className={`py-1 text-[11px] rounded text-center transition ${
                      selectedDirection === dir
                        ? 'bg-accent text-txt-inverse font-medium'
                        : 'text-muted hover:text-secondary'
                    }`}
                  >
                    {dir === 'ALL' ? 'Both' : dir}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Institutional Dual-Month Calendar Popover Modal */}
      {isCalendarOpen && (
        <div className="absolute right-6 top-14 w-[700px] max-w-[92vw] bg-surface border border-border rounded-2xl shadow-2xl z-50 p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
          {/* ROW 1: Title & Pill Badge (On its own dedicated row as in reference!) */}
          <div className="flex items-center gap-2">
            <span className="font-bold text-base text-primary tracking-tight">
              {formatDisplayDate(draftStart)} – {formatDisplayDate(draftEnd, draftEnd === '2026-10-15')}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-accent text-txt-inverse font-bold text-[11px]">
              {draftPreset === 'ALL' ? 'All' : draftPreset === 'CUSTOM' ? 'Custom' : draftPreset}
            </span>
          </div>

          {/* ROW 2: Presets & Auto-Sync (Clean single row on its own line) */}
          <div className="flex items-center justify-end gap-3">
            <div className="flex items-center bg-surface-inset p-1 rounded-xl border border-border">
              {[
                { id: 'TODAY', label: 'Today' },
                { id: '1_WEEK', label: '1 Week' },
                { id: '1_MONTH', label: '1 Month' },
                { id: '1_YEAR', label: '1 Year' },
                { id: 'ALL', label: 'All Time' }
              ].map(p => {
                const isActive = draftPreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleApplyPreset(p.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                      isActive
                        ? 'bg-accent text-txt-inverse font-semibold shadow-sm'
                        : 'text-muted hover:text-primary'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            {/* Auto Sync Toggle */}
            <div
              onClick={() => setDraftAutoSync(!draftAutoSync)}
              className="flex items-center gap-2 cursor-pointer select-none pl-1"
            >
              <div
                className={`w-9 h-5 flex items-center rounded-full p-0.5 transition duration-200 ${
                  draftAutoSync ? 'bg-accent' : 'bg-surface-subtle border border-border'
                }`}
              >
                <div
                  className={`bg-white w-4 h-4 rounded-full shadow-md transform transition duration-200 ${
                    draftAutoSync ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </div>
              <span className="text-xs font-medium text-secondary">Auto Sync</span>
            </div>
          </div>

          {/* ROW 3: Shortcuts Line (... More and In The Last ▾) */}
          <div className="flex items-center justify-end gap-6 text-xs text-muted relative pb-1">
            {/* ... More Dropdown (This Month, Last Month, YTD) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(!showMoreMenu);
                  setShowInLastPopover(false);
                }}
                className={`flex items-center gap-1 transition ${showMoreMenu ? 'text-primary' : 'hover:text-primary'}`}
              >
                <MoreHorizontal size={14} />
                <span>More</span>
              </button>

              {showMoreMenu && (
                <div className="absolute right-0 top-full mt-2 w-36 bg-surface border border-border rounded-xl shadow-2xl py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100">
                  <button
                    type="button"
                    onClick={() => handleMorePreset('THIS_MONTH')}
                    className="w-full px-3.5 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-hover transition"
                  >
                    This Month
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMorePreset('LAST_MONTH')}
                    className="w-full px-3.5 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-hover transition"
                  >
                    Last Month
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMorePreset('YTD')}
                    className="w-full px-3.5 py-1.5 text-left text-xs text-secondary hover:text-primary hover:bg-surface-hover transition"
                  >
                    YTD
                  </button>
                </div>
              )}
            </div>

            {/* In The Last Dropdown / Popover (Matching Mockup with Number Input + Days/Months Selector) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowInLastPopover(!showInLastPopover);
                  setShowMoreMenu(false);
                }}
                className={`flex items-center gap-1 transition ${showInLastPopover ? 'text-primary' : 'hover:text-primary'}`}
              >
                <span>In The Last</span>
                <ChevronDown size={12} className={`transition-transform ${showInLastPopover ? 'rotate-180' : ''}`} />
              </button>

              {showInLastPopover && (
                <div className="absolute right-0 top-full mt-2 w-72 bg-surface border border-border rounded-xl shadow-2xl p-4 z-50 space-y-3 animate-in fade-in zoom-in-95 duration-100">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted whitespace-nowrap">In the last</span>
                    <input
                      type="number"
                      min="1"
                      max="999"
                      value={inLastValue}
                      onChange={(e) => {
                        setInLastValue(e.target.value);
                        handleInTheLastChange(e.target.value, inLastUnit);
                      }}
                      className="w-20 bg-surface-inset border border-border rounded-lg px-2.5 py-1 text-xs text-primary font-mono text-center focus:outline-none focus:border-accent"
                    />

                    {/* Unit Dropdown (days / months) */}
                    <div className="relative flex-1">
                      <button
                        type="button"
                        onClick={() => setShowUnitDropdown(!showUnitDropdown)}
                        className="w-full flex items-center justify-between bg-surface-inset border border-accent rounded-lg px-2.5 py-1 text-xs text-primary focus:outline-none"
                      >
                        <span>{inLastUnit}</span>
                        <ChevronDown size={12} className={`transition-transform ${showUnitDropdown ? 'rotate-180' : ''}`} />
                      </button>

                      {showUnitDropdown && (
                        <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-xl overflow-hidden z-50">
                          {['days', 'months'].map(unit => (
                            <button
                              key={unit}
                              type="button"
                              onClick={() => {
                                setInLastUnit(unit);
                                setShowUnitDropdown(false);
                                handleInTheLastChange(inLastValue, unit);
                              }}
                              className={`w-full px-3 py-1.5 text-left text-xs transition ${
                                inLastUnit === unit
                                  ? 'bg-accent text-txt-inverse font-medium'
                                  : 'text-muted hover:text-primary hover:bg-surface-hover'
                              }`}
                            >
                              {unit}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <p className="text-[11px] text-muted">
                    Current end: <span className="text-primary font-medium">Today</span>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* ROW 4: Dual Calendars Side-by-Side */}
          <div className="flex items-start justify-between gap-6 pt-2">
            {renderCalendarMonth(leftMonth, setLeftMonth)}
            <div className="w-px h-64 bg-border self-stretch" />
            {renderCalendarMonth(rightMonth, setRightMonth)}
          </div>

          {/* ROW 5: Action Footer */}
          <div className="flex items-center justify-between pt-4 border-t border-border">
            <button
              type="button"
              onClick={handleCancel}
              className="px-5 py-2 bg-surface-subtle hover:bg-surface-hover border border-border text-secondary hover:text-primary rounded-lg font-medium transition"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleApply}
              className="px-6 py-2 bg-accent hover:bg-accent-hover active:scale-95 text-txt-inverse rounded-lg font-semibold shadow-lg transition"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
