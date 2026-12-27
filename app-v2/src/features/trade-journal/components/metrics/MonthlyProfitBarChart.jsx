import React, { useState, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateYearlyPerformance, formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Tooltip
} from 'chart.js';
import { Bar } from 'react-chartjs-2';
import { ChevronLeft, ChevronRight } from 'lucide-react';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

export default function MonthlyProfitBarChart() {
  const { filteredTrades, activeAccount } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount.currency || 'USD';

  const [selectedYear, setSelectedYear] = useState(2026);

  const yearly = useMemo(() => {
    return calculateYearlyPerformance(selectedYear, filteredTrades, activeAccount.startingBalance || 10000);
  }, [selectedYear, filteredTrades, activeAccount.startingBalance]);

  const labels = yearly.months.map(m => m.name);
  const values = yearly.months.map(m => m.netPnL);
  const bgColors = values.map(v => (v >= 0 ? '#10B981' : '#F43F5E'));

  const data = {
    labels,
    datasets: [
      {
        data: values,
        backgroundColor: bgColors,
        borderRadius: 4,
        barPercentage: 0.75,
        categoryPercentage: 0.85,
      }
    ]
  };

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
          label: (ctx) => ` Profit: ${formatCurrency(ctx.parsed.y, curr, true)}`
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 9 },
          maxRotation: 0
        },
        border: { display: false }
      },
      y: {
        position: 'right',
        grid: {
          color: (ctx) => (ctx.tick.value === 0 ? chartTheme.borderDefault : chartTheme.borderSubdued),
          drawBorder: false,
          borderDash: (ctx) => (ctx.tick.value === 0 ? [] : [3, 3]),
          lineWidth: (ctx) => (ctx.tick.value === 0 ? 1.5 : 1)
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 9 },
          callback: (val) => `${Number(val).toFixed(0)}`
        },
        border: { display: false }
      }
    }
  };

  const isPositive = yearly.ytd.netPnL >= 0;

  return (
    <div className="bento-card p-4 flex flex-col h-full select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between shrink-0">
        <div>
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Monthly Profit</span>
          <div className={`text-xl font-mono font-bold tracking-tight mt-0.5 ${
            isPositive ? 'text-win' : 'text-loss'
          }`}>
            {formatCurrency(yearly.ytd.netPnL, curr, true)}
          </div>
        </div>

        {/* Year Selector (< 2026 >) */}
        <div className="flex items-center gap-1.5 bg-surface-inset border border-border px-2 py-0.5 rounded text-xs font-mono">
          <button
            onClick={() => setSelectedYear(y => y - 1)}
            className="text-muted hover:text-primary transition"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="text-primary font-semibold">{selectedYear}</span>
          <button
            onClick={() => setSelectedYear(y => y + 1)}
            className="text-muted hover:text-primary transition"
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>

      {/* Monthly Bar Canvas */}
      <div className="flex-1 w-full min-h-[120px] relative mt-2">
        <Bar data={data} options={options} />
      </div>
    </div>
  );
}
