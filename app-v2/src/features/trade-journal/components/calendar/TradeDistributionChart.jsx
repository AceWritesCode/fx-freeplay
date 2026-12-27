import React, { useState, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateHourlyDistribution, calculateDailyDistribution, formatCurrency } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Tooltip } from 'chart.js';
import { Bar } from 'react-chartjs-2';
import CustomSelect from '../common/CustomSelect';

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

export default function TradeDistributionChart() {
  const { filteredTrades, activeAccount } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const curr = activeAccount.currency || 'USD';

  const [period, setPeriod] = useState('Hourly'); // 'Hourly' | 'Daily'
  const [timeType, setTimeType] = useState('Entry'); // 'Entry' | 'Exit'
  const [metricMode, setMetricMode] = useState('Wins vs Losses'); // 'Wins vs Losses' | 'Net P&L'

  const distData = useMemo(() => {
    if (period === 'Hourly') {
      return calculateHourlyDistribution(filteredTrades, timeType);
    } else {
      return calculateDailyDistribution(filteredTrades);
    }
  }, [filteredTrades, period, timeType]);

  const labels = distData.map(d => d.label);

  const chartData = useMemo(() => {
    if (metricMode === 'Wins vs Losses') {
      return {
        labels,
        datasets: [
          {
            label: 'Wins',
            data: distData.map(d => d.wins),
            backgroundColor: '#10B981',
            borderRadius: 2,
            barPercentage: 0.7,
          },
          {
            label: 'Losses',
            data: distData.map(d => -d.losses), // Diverging downwards
            backgroundColor: '#F43F5E',
            borderRadius: 2,
            barPercentage: 0.7,
          }
        ]
      };
    } else {
      return {
        labels,
        datasets: [
          {
            label: 'Net P&L',
            data: distData.map(d => d.netPnL),
            backgroundColor: distData.map(d => (d.netPnL >= 0 ? '#10B981' : '#F43F5E')),
            borderRadius: 2,
            barPercentage: 0.7,
          }
        ]
      };
    }
  }, [distData, labels, metricMode]);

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
            const rawVal = ctx.raw;
            if (metricMode === 'Wins vs Losses') {
              const absVal = Math.abs(rawVal);
              return ` ${ctx.dataset.label}: ${absVal} trade${absVal > 1 ? 's' : ''}`;
            }
            return ` Net P&L: ${formatCurrency(rawVal, curr)}`;
          }
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 9 },
          maxRotation: 0,
          autoSkip: false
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
          font: { family: 'JetBrains Mono', size: 9 },
          callback: (val) => `${Math.abs(val)}`
        },
        border: { display: false }
      }
    }
  };

  return (
    <div className="bento-card p-5 flex flex-col justify-between h-full">
      {/* Header with Control Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Trade Distribution</span>

        <div className="flex flex-wrap items-center gap-2">
          {/* Period Toggle */}
          <div className="flex items-center gap-1 text-[11px] bg-surface-inset p-0.5 rounded border border-border">
            <span className="text-muted px-1.5 font-sans">Period:</span>
            {['Hourly', 'Daily'].map(p => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-2 py-0.5 rounded transition ${
                  period === p ? 'bg-surface text-primary font-medium shadow-sm' : 'text-muted hover:text-secondary'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          {/* Time Toggle */}
          {period === 'Hourly' && (
            <div className="flex items-center gap-1 text-[11px] bg-surface-inset p-0.5 rounded border border-border">
              <span className="text-muted px-1.5 font-sans">Time:</span>
              {['Entry', 'Exit'].map(t => (
                <button
                  key={t}
                  onClick={() => setTimeType(t)}
                  className={`px-2 py-0.5 rounded transition ${
                    timeType === t ? 'bg-surface text-primary font-medium shadow-sm' : 'text-muted hover:text-secondary'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          )}

          {/* Metric Dropdown */}
          <div className="w-36">
            <CustomSelect
              value={metricMode}
              onChange={(e) => setMetricMode(e.target.value)}
              options={[
                { value: 'Wins vs Losses', label: 'Wins vs Losses' },
                { value: 'Net P&L', label: 'Net P&L' }
              ]}
              size="sm"
              className="py-1 text-[11px]"
            />
          </div>
        </div>
      </div>

      {/* Diverging Bar Canvas */}
      <div className="flex-1 min-h-[130px] w-full mt-2">
        <Bar data={chartData} options={options} />
      </div>
    </div>
  );
}
