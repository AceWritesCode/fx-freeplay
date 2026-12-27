import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { Chart as ChartJS, ArcElement, Tooltip } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';

ChartJS.register(ArcElement, Tooltip);

export default function DailyWinrateGauge() {
  const { metrics } = useTradeData();
  const chartTheme = useJournalChartTheme();

  // Calculate daily win rate across all trading days in dailyMap
  const { winDays, lossDays, totalDays, winratePct } = useMemo(() => {
    const map = metrics.dailyMap || {};
    let wins = 0;
    let losses = 0;

    Object.values(map).forEach(day => {
      if (day.netPnL > 0.0001) wins++;
      else if (day.netPnL < -0.0001) losses++;
    });

    const total = wins + losses;
    const rate = total > 0 ? (wins / total) * 100 : 0;
    return { winDays: wins, lossDays: losses, totalDays: total, winratePct: rate };
  }, [metrics.dailyMap]);

  const data = {
    labels: ['Winning Days', 'Losing Days'],
    datasets: [
      {
        data: [winDays || 1, lossDays || 1],
        backgroundColor: [chartTheme.win, chartTheme.loss],
        borderColor: chartTheme.bgSurface,
        borderWidth: 2,
        circumference: 180,
        rotation: 270,
        cutout: '78%'
      }
    ]
  };

  const options = {
    responsive: true,
    maintainAspectRatio: true,
    aspectRatio: 2,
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
          label: (ctx) => ` ${ctx.label}: ${ctx.raw} days`
        }
      }
    }
  };

  return (
    <div className="bento-card p-4 flex flex-col justify-between h-full">
      {/* Header */}
      <div className="flex items-start justify-between">
        <span className="text-[11px] font-medium text-muted uppercase tracking-wider">Daily Winrate</span>
        <span className="font-mono text-sm font-bold text-primary">{winratePct.toFixed(2)}%</span>
      </div>

      {/* Semicircular Gauge Centered in Container */}
      <div className="flex-1 flex flex-col items-center justify-center relative w-full my-auto pt-2">
        <div className="relative w-48 max-w-full flex items-center justify-center">
          <Doughnut data={data} options={options} />
          <div className="absolute bottom-0 inset-x-0 flex flex-col items-center justify-center pointer-events-none pb-1">
            <span className="text-xl font-mono font-bold text-primary leading-none">{totalDays}</span>
            <span className="text-[10px] text-muted uppercase tracking-wider font-medium mt-0.5">Days</span>
          </div>
        </div>
      </div>
    </div>
  );
}
