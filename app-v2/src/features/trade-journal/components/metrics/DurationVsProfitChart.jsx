import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateDurationVsProfit, formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import {
  Chart as ChartJS,
  LinearScale,
  PointElement,
  Tooltip
} from 'chart.js';
import { Scatter } from 'react-chartjs-2';

ChartJS.register(LinearScale, PointElement, Tooltip);

export default function DurationVsProfitChart() {
  const { filteredTrades, activeAccount } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount.currency || 'USD';

  const points = useMemo(() => {
    return calculateDurationVsProfit(filteredTrades);
  }, [filteredTrades]);

  const winPoints = points.filter(p => p.isWin);
  const lossPoints = points.filter(p => !p.isWin);

  const data = {
    datasets: [
      {
        label: 'Winning Trades',
        data: winPoints.map(p => ({ x: p.x, y: p.y, meta: p })),
        backgroundColor: '#10B981',
        borderColor: '#10B981',
        pointRadius: 4,
        pointHoverRadius: 6,
      },
      {
        label: 'Losing Trades',
        data: lossPoints.map(p => ({ x: p.x, y: p.y, meta: p })),
        backgroundColor: '#F43F5E',
        borderColor: '#F43F5E',
        pointRadius: 4,
        pointHoverRadius: 6,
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
          label: (ctx) => {
            const m = ctx.raw.meta;
            return ` ${m.symbol} #${m.ticket}: ${formatCurrency(m.y, curr, true)} (${m.holdFormatted})`;
          }
        }
      }
    },
    scales: {
      x: {
        grid: {
          color: chartTheme.borderSubdued,
          drawBorder: false,
          borderDash: [3, 3]
        },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 10 },
          callback: (val) => `${val}h`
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
      <div className="flex items-start justify-between shrink-0">
        <div>
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Duration Vs Profit</span>
          <div className="text-xl font-mono font-bold tracking-tight mt-0.5 text-primary">
            {points.length}
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs font-mono text-muted">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
            <span>Wins</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-400"></span>
            <span>Losses</span>
          </div>
        </div>
      </div>

      {/* Scatter Chart Canvas - Fills remaining vertical space flush */}
      <div className="flex-1 w-full min-h-0 relative">
        {points.length > 0 ? (
          <Scatter data={data} options={options} />
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted font-mono">
            No duration data available
          </div>
        )}
      </div>
    </div>
  );
}
