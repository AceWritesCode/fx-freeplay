import React, { useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateYearlyPerformance, formatCurrency } from '../../utils/tradeCalculations';
import CustomSelect from '../common/CustomSelect';

export default function YearlyPerformanceStrip() {
  const { activeAccount } = useTradeData();
  const curr = activeAccount.currency || 'USD';

  const [selectedYear, setSelectedYear] = useState(2026);

  const yearlyData = calculateYearlyPerformance(
    selectedYear,
    activeAccount.trades || [],
    activeAccount.startingBalance || 10000
  );

  return (
    <div className="bento-card p-5 space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider">Yearly Performance</span>
          <div className="w-24">
            <CustomSelect
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              options={[
                { value: 2026, label: '2026' },
                { value: 2025, label: '2025' },
                { value: 2024, label: '2024' }
              ]}
              size="sm"
              className="py-0.5 text-xs font-mono font-medium"
            />
          </div>
        </div>
      </div>

      {/* 13-Column Grid Row (Jan - Dec + YTD) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 lg:grid-cols-13 gap-2 text-center text-xs">
        {yearlyData.months.map((m) => {
          let cellStyle = 'bg-surface-inset border-border text-muted';
          if (m.hasTrades) {
            cellStyle = m.netPnL >= 0
              ? 'bg-emerald-500/10 border-emerald-500/40'
              : 'bg-rose-500/10 border-rose-500/40';
          }

          return (
            <div
              key={m.name}
              className={`rounded border p-2 flex flex-col justify-between min-h-[72px] transition ${cellStyle}`}
            >
              <span className="text-[10px] font-semibold text-muted uppercase tracking-wider block">
                {m.name}
              </span>

              {m.hasTrades ? (
                <div className="font-mono mt-1">
                  <div className={`text-xs font-bold leading-tight ${m.netPnL >= 0 ? 'text-win' : 'text-loss'}`}>
                    {formatCurrency(m.netPnL, curr, true)}
                  </div>
                  <div className={`text-[9px] uppercase tracking-tighter mt-0.5 font-medium ${
                    m.netPnL >= 0 ? 'text-win/80' : 'text-loss/80'
                  }`}>
                    {m.tradesCount} TRADES
                  </div>
                </div>
              ) : (
                <div className="font-mono text-muted my-auto">-</div>
              )}
            </div>
          );
        })}

        {/* 13th Column: YTD */}
        <div className={`rounded border p-2 flex flex-col justify-between min-h-[72px] font-mono ${
          yearlyData.ytd.hasTrades
            ? (yearlyData.ytd.netPnL >= 0
                ? 'bg-emerald-500/10 border-emerald-500/60'
                : 'bg-rose-500/10 border-rose-500/60')
            : 'bg-surface-inset border-border text-muted'
        }`}>
          <span className="text-[10px] font-bold text-primary uppercase tracking-wider block font-sans">
            YTD
          </span>

          {yearlyData.ytd.hasTrades ? (
            <div className="mt-1">
              <div className={`text-xs font-bold leading-tight ${yearlyData.ytd.netPnL >= 0 ? 'text-win' : 'text-loss'}`}>
                {formatCurrency(yearlyData.ytd.netPnL, curr, true)}
              </div>
              <div className={`text-[9px] uppercase tracking-tighter mt-0.5 font-medium ${
                yearlyData.ytd.netPnL >= 0 ? 'text-win/80' : 'text-loss/80'
              }`}>
                {yearlyData.ytd.tradesCount} TRADES
              </div>
            </div>
          ) : (
            <div className="text-[#4B5563] my-auto">-</div>
          )}
        </div>
      </div>
    </div>
  );
}
