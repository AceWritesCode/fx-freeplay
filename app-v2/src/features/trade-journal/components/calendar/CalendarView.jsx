import React, { useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import MonthlyCalendarGrid from './MonthlyCalendarGrid';
import DailyWinrateGauge from './DailyWinrateGauge';
import DayWinLossBar from './DayWinLossBar';
import NetDailyPnLChart from './NetDailyPnLChart';
import TradeDistributionChart from './TradeDistributionChart';
import YearlyPerformanceStrip from './YearlyPerformanceStrip';
import DayDetailModal from './DayDetailModal';

export default function CalendarView() {
  const { activeAccount } = useTradeData();
  const curr = activeAccount.currency || 'USD';
  const [selectedDay, setSelectedDay] = useState(null);

  return (
    <div className="w-full flex-1 flex flex-col justify-between gap-5 animate-in fade-in duration-200">
      {/* Top Split Section: Left ~58% (7 cols), Right ~42% (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 flex-1 items-stretch">
        {/* Left Side: Monthly Calendar (7 cols) */}
        <div className="lg:col-span-7 flex flex-col h-full">
          <MonthlyCalendarGrid onSelectDay={(day) => setSelectedDay(day)} />
        </div>

        {/* Right Side: 4 Stacked Analytical Widgets (5 cols) */}
        <div className="lg:col-span-5 flex flex-col justify-between gap-4 h-full">
          {/* Top Row: Two Side-by-Side Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-[2] min-h-[155px]">
            <DailyWinrateGauge />
            <DayWinLossBar />
          </div>

          {/* Middle Card: Net Daily P&L Chart */}
          <div className="flex-[2.5] min-h-[185px]">
            <NetDailyPnLChart />
          </div>

          {/* Bottom Card: Trade Distribution Histogram */}
          <div className="flex-[2.5] min-h-[205px]">
            <TradeDistributionChart />
          </div>
        </div>
      </div>

      {/* Bottom Full-Width Section: Yearly Performance Strip */}
      <div className="w-full">
        <YearlyPerformanceStrip />
      </div>

      {/* Day Details Modal Drilldown */}
      {selectedDay && (
        <DayDetailModal
          dayData={selectedDay}
          currency={curr}
          onClose={() => setSelectedDay(null)}
        />
      )}
    </div>
  );
}
