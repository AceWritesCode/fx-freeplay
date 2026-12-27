import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateSymbolPerformanceTable, formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { Chart as ChartJS, ArcElement, Tooltip, Legend } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';
import { Trophy } from 'lucide-react';
import CustomSelect from '../common/CustomSelect';

ChartJS.register(ArcElement, Tooltip, Legend);

const DONUT_COLORS = [
  '#3B82F6', // Blue
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#8B5CF6', // Purple
  '#EC4899', // Pink
  '#06B6D4', // Cyan
];

export default function SymbolsDonutChart() {
  const { metrics, filteredTrades, activeAccount, selectedSymbol, setSelectedSymbol, availableSymbols } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount?.currency || 'USD';
  const cardRef = useRef(null);
  const bodyRef = useRef(null);
  const [showBreakdown, setShowBreakdown] = useState(true);
  const [donutSize, setDonutSize] = useState(160);

  useEffect(() => {
    const cardEl = cardRef.current;
    const bodyEl = bodyRef.current;
    if (!cardEl || !bodyEl || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const cw = cardEl.clientWidth;
      const ch = cardEl.clientHeight;
      const canShowBreakdown = cw >= 340 && ch >= 210;
      setShowBreakdown(canShowBreakdown);

      const bw = bodyEl.clientWidth;
      const bh = bodyEl.clientHeight;
      if (bw > 0 && bh > 0) {
        const maxByWidth = canShowBreakdown ? bw * 0.44 : bw - 16;
        const maxByHeight = bh - 12;
        setDonutSize(Math.max(100, Math.min(maxByWidth, maxByHeight, 340)));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(cardEl);
    ro.observe(bodyEl);
    return () => ro.disconnect();
  }, []);

  const symbols = metrics.symbolBreakdown || [];
  const totalTrades = metrics.totalTrades || 0;

  // Detailed performance per symbol
  const detailedSymbols = useMemo(() => {
    return calculateSymbolPerformanceTable(filteredTrades);
  }, [filteredTrades]);

  // Total volume lots
  const totalLots = useMemo(() => {
    return detailedSymbols.reduce((sum, s) => sum + (s.totalLots || 0), 0);
  }, [detailedSymbols]);

  const topPerformer = detailedSymbols[0] || null;

  const chartData = useMemo(() => {
    return {
      labels: symbols.map(s => s.symbol),
      datasets: [
        {
          data: symbols.map(s => s.count),
          backgroundColor: symbols.map((_, i) => DONUT_COLORS[i % DONUT_COLORS.length]),
          borderColor: chartTheme.bgSurface,
          borderWidth: 3,
          hoverOffset: 4,
          cutout: '72%'
        }
      ]
    };
  }, [symbols, chartTheme.bgSurface]);

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: chartTheme.bgElevated,
        borderColor: chartTheme.borderDefault,
        borderWidth: 1,
        titleColor: chartTheme.textPrimary,
        bodyColor: chartTheme.textSecondary,
        padding: 8,
        callbacks: {
          label: (ctx) => {
            const sym = symbols[ctx.dataIndex];
            return ` ${sym.symbol}: ${sym.count} trades (${sym.sharePct.toFixed(1)}%)`;
          }
        }
      }
    }
  };

  return (
    <div ref={cardRef} className="bento-card p-4 h-full flex flex-col justify-start gap-3 overflow-hidden select-none">
      {/* Header */}
      <div className="flex items-center justify-between pb-2 shrink-0">
        <div>
          <span className="text-[10px] font-medium text-muted block uppercase tracking-wider">Symbols Traded</span>
          <div className="flex items-baseline gap-2 mt-0.5">
            <span className="text-xl font-mono font-bold tracking-tight text-primary">{symbols.length}</span>
            <span className="text-[11px] text-muted font-sans font-normal">Active Assets • {totalLots.toFixed(2)} Lots Traded</span>
          </div>
        </div>

        {/* Quick Filter */}
        <div className="w-32">
          <CustomSelect
            value={selectedSymbol}
            onChange={(e) => setSelectedSymbol(e.target.value)}
            options={[
              { value: 'ALL', label: `All (${availableSymbols.length})` },
              ...availableSymbols.map(s => ({ value: s, label: s }))
            ]}
            size="sm"
            className="py-1 text-[10.5px]"
          />
        </div>
      </div>

      {/* Responsive Donut + Performance Breakdown Layout */}
      <div ref={bodyRef} className="flex-1 min-h-0 flex items-center gap-4 pt-2 border-t border-border/40 overflow-hidden">
        {/* Left: Dynamic Donut Chart (scales to available space) */}
        <div className={`${showBreakdown ? 'flex-1' : 'w-full'} h-full min-h-0 flex items-center justify-center overflow-hidden`}>
          <div
            className="relative flex items-center justify-center shrink-0"
            style={{ width: `${donutSize}px`, height: `${donutSize}px` }}
          >
            {symbols.length > 0 ? (
              <>
                <Doughnut data={chartData} options={options} />
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-2xl font-mono font-bold text-primary leading-none">{totalTrades}</span>
                  <span className="text-[9.5px] text-muted uppercase font-sans mt-1 font-medium">Trades</span>
                </div>
              </>
            ) : (
              <div className="text-xs text-muted font-mono">No data</div>
            )}
          </div>
        </div>

        {/* Right: Top Asset & Detailed Instrument List (auto-hides when shrunk) */}
        {showBreakdown && (
        <div className="flex-[1.15] min-w-0 min-h-0 flex flex-col justify-center space-y-2 h-full overflow-hidden">
          {topPerformer && (
            <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-surface-inset border border-border/70 text-xs shrink-0">
              <div className="flex items-center gap-1.5 font-mono">
                <Trophy size={13} className="text-amber" />
                <span className="text-primary font-semibold">{topPerformer.symbol}</span>
              </div>
              <span className={`font-mono font-bold ${topPerformer.totalProfit >= 0 ? 'text-win' : 'text-loss'}`}>
                {formatCurrency(topPerformer.totalProfit, curr, true)}
              </span>
            </div>
          )}

          {/* Instrument Performance Rows - Dynamic list without hardcoded 110px clamp */}
          <div className="min-h-0 max-h-full overflow-y-auto space-y-1 text-xs font-mono">
            {detailedSymbols.map((sym, idx) => (
              <div
                key={sym.symbol}
                className="flex items-center justify-between py-1 border-b border-border/20 last:border-none hover:bg-surface-inset/40 px-1 rounded transition-colors"
              >
                <div className="flex items-center gap-2 truncate">
                  <span
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: DONUT_COLORS[idx % DONUT_COLORS.length] }}
                  />
                  <span className="truncate text-secondary font-medium text-[11px]">{sym.symbol}</span>
                </div>

                <div className="flex items-center gap-3 text-right text-[11px]">
                  <span className="text-muted">{sym.winRate.toFixed(0)}% win</span>
                  <span className="text-muted">{sym.totalLots.toFixed(2)}L</span>
                  <span className={`font-bold ${sym.totalProfit >= 0 ? 'text-win' : 'text-loss'}`}>
                    {formatCurrency(sym.totalProfit, curr, true)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
