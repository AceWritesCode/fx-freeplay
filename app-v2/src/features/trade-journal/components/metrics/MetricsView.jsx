import React, { useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import CustomizableGridLayout from './CustomizableGridLayout';
import LeftSummarySidebar from './LeftSummarySidebar';
import SymbolsDonutChart from './SymbolsDonutChart';
import TradeCountChart from './TradeCountChart';
import WinstreakWidget from './WinstreakWidget';
import BalanceStepChart from './BalanceStepChart';
import ProfitStepChart from './ProfitStepChart';
import MonthlyCalendarGrid from '../calendar/MonthlyCalendarGrid';
import DayDetailModal from '../calendar/DayDetailModal';
import WinrateCard from './WinrateCard';
import DailyWinrateCard from './DailyWinrateCard';
import NetDailyPnLChart from '../calendar/NetDailyPnLChart';
import DurationVsProfitChart from './DurationVsProfitChart';
import SymbolPnLBarChart from './SymbolPnLBarChart';
import MonthlyProfitBarChart from './MonthlyProfitBarChart';
import SessionPerformanceWidget from './SessionPerformanceWidget';
import SymbolPerformanceTable from './SymbolPerformanceTable';

export default function MetricsView() {
  const { activeAccount } = useTradeData();
  const curr = activeAccount?.currency || 'USD';
  const [selectedDay, setSelectedDay] = useState(null);

  const renderWidget = (widgetId) => {
    switch (widgetId) {
      case 'account_summary':
        return <LeftSummarySidebar />;
      case 'symbols_donut':
        return <SymbolsDonutChart />;
      case 'trade_count':
        return <TradeCountChart />;
      case 'winstreaks':
        return <WinstreakWidget />;
      case 'balance_curve':
        return <BalanceStepChart />;
      case 'profit_curve':
        return <ProfitStepChart />;
      case 'calendar_grid':
        return <MonthlyCalendarGrid onSelectDay={(day) => setSelectedDay(day)} />;
      case 'winrate_card':
        return <WinrateCard />;
      case 'daily_winrate_card':
        return <DailyWinrateCard />;
      case 'net_daily_pnl':
        return <NetDailyPnLChart />;
      case 'duration_vs_profit':
        return <DurationVsProfitChart />;
      case 'symbol_pnl_bar':
        return <SymbolPnLBarChart />;
      case 'monthly_profit_bar':
        return <MonthlyProfitBarChart />;
      case 'session_performance':
        return <SessionPerformanceWidget />;
      case 'symbol_table':
        return <SymbolPerformanceTable />;
      default:
        return null;
    }
  };

  return (
    <div className="w-full min-w-[1280px] animate-in fade-in duration-200">
      {/* Dynamic Customizable Bento Grid */}
      <CustomizableGridLayout renderWidget={renderWidget} />

      {/* Drilldown Day Details Modal */}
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
