import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateSymbolPnLSummary, formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Tooltip
} from 'chart.js';
import { Bar } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

export default function SymbolPnLBarChart() {
  const { filteredTrades, activeAccount } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount.currency || 'USD';

  const { list, largestLoss, largestWin } = useMemo(() => {
    return calculateSymbolPnLSummary(filteredTrades);
  }, [filteredTrades]);

  // Take up to 6 symbols
  const displayedSymbols = list.slice(0, 6);

  const labels = displayedSymbols.map(s => s.symbol);
  const values = displayedSymbols.map(s => s.totalProfit);
  const bgColors = values.map(v => (v >= 0 ? '#10B981' : '#F43F5E'));

  const data = {
    labels,
    datasets: [
      {
        data: values,
        backgroundColor: bgColors,
        borderRadius: 4,
        barPercentage: 0.7,
        categoryPercentage: 0.85,
      }
    ]
  };

  const options = {
    indexAxis: 'y', // Horizontal bars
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
          label: (ctx) => ` Net P&L: ${formatCurrency(ctx.parsed.x, curr, true)}`
        }
      }
    },
    scales: {
      x: {
        grid: {
          color: (ctx) => (ctx.tick.value === 0 ? chartTheme.borderDefault : chartTheme.borderSubdued),
          drawBorder: false,
          borderDash: (ctx) => (ctx.tick.value === 0 ? [] : [3, 3])
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 9 },
          callback: (val) => `${Number(val).toFixed(0)}`
        },
        border: { display: false }
      },
      y: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textSecondary,
          font: { family: 'JetBrains Mono', size: 9 }
        },
        border: { display: false }
      }
    }
  };

  // Header display
  const highlightSymbol = largestLoss && largestLoss.totalProfit < 0 ? largestLoss : largestWin;
  const highlightLabel = highlightSymbol && highlightSymbol.totalProfit < 0 ? 'Largest Loss' : 'Top Symbol';

  return (
    <div className="bento-card p-4 flex flex-col h-full select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between shrink-0">
        <div>
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">
            {highlightLabel}: {highlightSymbol?.symbol || 'None'}
          </span>
          <div className={`text-xl font-mono font-bold tracking-tight mt-0.5 ${
            highlightSymbol && highlightSymbol.totalProfit < 0 ? 'text-loss' : 'text-win'
          }`}>
            {highlightSymbol ? formatCurrency(highlightSymbol.totalProfit, curr, true) : `${curr} 0.00`}
          </div>
        </div>

        <div className="text-[11px] font-mono text-muted bg-surface-inset border border-border px-2 py-0.5 rounded">
          Profit
        </div>
      </div>

      {/* Horizontal Bar Canvas */}
      <div className="flex-1 w-full min-h-[120px] relative mt-2">
        {displayedSymbols.length > 0 ? (
          <Bar data={data} options={options} />
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted font-mono">
            No symbol data
          </div>
        )}
      </div>
    </div>
  );
}
