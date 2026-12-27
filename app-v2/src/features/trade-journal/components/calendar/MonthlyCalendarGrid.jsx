import React from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { generateMonthlyCalendarGrid, formatCurrency, formatPercent } from '../../utils/tradeCalculations';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function MonthlyCalendarGrid({ onSelectDay }) {
  const { activeAccount, calendarDate, setCalendarDate } = useTradeData();
  const curr = activeAccount.currency || 'USD';

  const { year, month } = calendarDate;

  // Month navigation
  const prevMonth = () => {
    if (month === 0) {
      setCalendarDate({ year: year - 1, month: 11 });
    } else {
      setCalendarDate({ year, month: month - 1 });
    }
  };

  const nextMonth = () => {
    if (month === 11) {
      setCalendarDate({ year: year + 1, month: 0 });
    } else {
      setCalendarDate({ year, month: month + 1 });
    }
  };

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const gridData = generateMonthlyCalendarGrid(
    year,
    month,
    activeAccount.trades || [],
    activeAccount.startingBalance || 10000
  );

  const { weeks, monthSummary } = gridData;

  // Check if date is today (anchored to Oct 14, 2026 for simulation)
  const isToday = (dayNum, isCurrentMonth) => {
    return isCurrentMonth && dayNum === 14 && month === 9 && year === 2026;
  };

  return (
    <div className="bento-card p-4 space-y-2.5 flex flex-col justify-start h-full overflow-hidden select-none">
      {/* Calendar Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Month Switcher (< October 2026 >) */}
        <div className="flex items-center gap-2">
          <button
            onClick={prevMonth}
            className="p-1 hover:text-white text-muted hover:bg-surface-hover rounded transition"
          >
            <ChevronLeft size={16} />
          </button>
          <span className="font-semibold text-sm text-primary tracking-tight font-sans">
            {monthNames[month]} {year}
          </span>
          <button
            onClick={nextMonth}
            className="p-1 hover:text-white text-muted hover:bg-surface-hover rounded transition"
          >
            <ChevronRight size={16} />
          </button>
        </div>

        {/* Compact Monthly Summary Pill */}
        <div className="flex items-center gap-3 px-3 py-1.5 bg-surface-inset border border-border rounded-md text-[11px] font-mono">
          <div>
            <span className="text-muted mr-1.5 font-sans">Trades</span>
            <span className="text-primary font-bold">{monthSummary.trades}</span>
          </div>
          <div className="h-3 w-px bg-border"></div>
          <div>
            <span className="text-muted mr-1.5 font-sans">Wins</span>
            <span className="text-primary font-bold">{monthSummary.wins}</span>
          </div>
          <div className="h-3 w-px bg-border"></div>
          <div>
            <span className="text-muted mr-1.5 font-sans">Net P&L</span>
            <span className={`font-bold ${monthSummary.netPnL >= 0 ? 'text-win' : 'text-loss'}`}>
              {formatCurrency(monthSummary.netPnL, curr, true)}
            </span>
          </div>
          <div className="h-3 w-px bg-border"></div>
          <div>
            <span className="text-muted mr-1.5 font-sans">Percent</span>
            <span className={`font-bold ${monthSummary.returnPct >= 0 ? 'text-win' : 'text-loss'}`}>
              {formatPercent(monthSummary.returnPct)}
            </span>
          </div>
        </div>
      </div>

      {/* 8-Column Grid Header: Mon - Sun + Total */}
      <div className="grid grid-cols-8 gap-1.5 text-center text-xs font-semibold text-secondary uppercase tracking-wider py-1 border-b border-border/60">
        <div>Mon</div>
        <div>Tue</div>
        <div>Wed</div>
        <div>Thu</div>
        <div>Fri</div>
        <div>Sat</div>
        <div>Sun</div>
        <div className="text-primary font-bold">Total</div>
      </div>

      {/* 8-Column Calendar Rows */}
      <div className="space-y-1.5 flex-1 flex flex-col justify-between">
        {weeks.map((week, wIdx) => (
          <div key={wIdx} className="grid grid-cols-8 gap-1.5 flex-1">
            {/* 7 Days (Mon - Sun) */}
            {week.days.map((day, dIdx) => {
              const todayClass = isToday(day.dayNumber, day.isCurrentMonth)
                ? 'ring-2 ring-accent border-accent/80 shadow-lg'
                : '';

              let cellClasses = 'bg-surface border-border text-muted';
              if (day.isCurrentMonth && day.hasTrades) {
                cellClasses = day.isPositive
                  ? 'bg-win-muted border-win-border hover:border-win'
                  : 'bg-loss-muted border-loss-border hover:border-loss';
              } else if (day.isCurrentMonth) {
                cellClasses = 'bg-surface border-border hover:border-border-light';
              } else {
                cellClasses = 'bg-surface-subtle/60 border-border-subtle opacity-35';
              }

              const isClickable = day.isCurrentMonth;

              return (
                <div
                  key={dIdx}
                  onClick={() => isClickable && onSelectDay && onSelectDay(day)}
                  className={`min-h-[38px] md:min-h-[42px] rounded border p-1.5 flex flex-col justify-between transition ${cellClasses} ${todayClass} ${
                    isClickable ? 'cursor-pointer' : ''
                  }`}
                  title={day.isCurrentMonth ? `Click to view ${day.dayNumber} ${monthNames[month]} trade analytics` : ''}
                >
                  {/* Day Number */}
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-mono font-medium ${
                      day.isCurrentMonth
                        ? (isToday(day.dayNumber, day.isCurrentMonth) ? 'text-primary font-bold' : 'text-primary/90')
                        : 'text-muted'
                    }`}>
                      {day.dayNumber}
                    </span>
                  </div>

                  {/* Day P&L & Return % */}
                  {day.hasTrades ? (
                    <div className="text-right font-mono">
                      <div className={`text-xs font-bold leading-tight ${day.isPositive ? 'text-win' : 'text-loss'}`}>
                        {formatCurrency(day.netPnL, curr, true)}
                      </div>
                      <div className={`text-[10px] leading-tight font-medium ${day.isPositive ? 'text-win/80' : 'text-loss/80'}`}>
                        {formatPercent(day.returnPct)}
                      </div>
                    </div>
                  ) : (
                    <div className="text-right text-[10px] text-muted font-mono">-</div>
                  )}
                </div>
              );
            })}

            {/* 8th Column: Weekly Total Summary */}
            <div className={`min-h-[38px] md:min-h-[42px] rounded border p-1.5 flex flex-col justify-between font-mono ${
              week.weeklyTotal.hasTrades
                ? (week.weeklyTotal.isPositive
                    ? 'bg-win-muted border-win-border'
                    : 'bg-loss-muted border-loss-border')
                : 'bg-surface border-border'
            }`}>
              <div className="text-[10px] uppercase font-sans text-secondary font-medium">Week</div>

              {week.weeklyTotal.hasTrades ? (
                <div className="text-right">
                  <div className={`text-xs font-bold leading-tight ${
                    week.weeklyTotal.isPositive ? 'text-win' : 'text-loss'
                  }`}>
                    {formatCurrency(week.weeklyTotal.netPnL, curr, true)}
                  </div>
                  <div className={`text-[10px] leading-tight font-medium ${
                    week.weeklyTotal.isPositive ? 'text-win/80' : 'text-loss/80'
                  }`}>
                    {formatPercent(week.weeklyTotal.returnPct)}
                  </div>
                </div>
              ) : (
                <div className="text-right text-xs text-muted">-</div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
