import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Tooltip } from 'chart.js';
import { Bar } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

export default function NetDailyPnLChart() {
  const { activeAccount, metrics } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount.currency || 'USD';

  const dailyData = useMemo(() => {
    const map = metrics.dailyMap || {};
    const sortedKeys = Object.keys(map).sort();
    const dates = sortedKeys.slice(-20); // Last 20 active trading days

    const labels = dates.map(d => {
      const parts = d.split('-');
      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const m = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      return `${monthNames[m]} ${day}`;
    });

    const values = dates.map(d => map[d].netPnL);
    const bgColors = values.map(v => (v >= 0 ? '#10B981' : '#F43F5E'));

    return { labels, values, bgColors };
  }, [metrics.dailyMap]);

  const data = {
    labels: dailyData.labels,
    datasets: [
      {
        data: dailyData.values,
        backgroundColor: dailyData.bgColors,
        borderRadius: 2,
        barPercentage: 0.8,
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
          label: (ctx) => ` P&L: ${formatCurrency(ctx.parsed.y, curr)}`
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 10 },
          maxRotation: 0,
          autoSkip: true,
          maxTicksLimit: 10
        },
        border: { display: false }
      },
      y: {
        position: 'right',
        grid: {
          color: (ctx) => (ctx.tick.value === 0 ? chartTheme.borderDefault : chartTheme.borderSubdued),
          drawBorder: false,
          borderDash: (ctx) => (ctx.tick.value === 0 ? [] : [3, 3])
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 10 },
          callback: (val) => `${Number(val).toFixed(0)}`
        },
        border: { display: false }
      }
    }
  };

  return (
    <div className="bento-card p-4 flex flex-col justify-start h-full space-y-2 select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Net Daily P&L</span>
          <div className={`text-2xl font-mono font-bold tracking-tight mt-0.5 ${
            metrics.netPnL >= 0 ? 'text-win' : 'text-loss'
          }`}>
            {formatCurrency(metrics.netPnL, curr)}
          </div>
        </div>

        <div className="w-6 h-6 rounded bg-surface-inset border border-border flex items-center justify-center text-xs text-muted font-mono">
          $
        </div>
      </div>

      {/* Diverging Daily Bar Canvas */}
      <div className="flex-1 min-h-0 w-full mt-2">
        {dailyData.values.length > 0 ? (
          <Bar data={data} options={options} />
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted font-mono">
            No daily data available
          </div>
        )}
      </div>
    </div>
  );
}
