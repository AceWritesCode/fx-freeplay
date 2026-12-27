import React, { useEffect, useMemo, useRef } from 'react';
import { formatCurrency, formatPercent, formatHoldDuration, formatDateTime, calculateTradeDuration, parseDateSafe } from '../../utils/tradeCalculations';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { X, Calendar, Clock, ArrowUpRight, ArrowDownRight, Layers } from 'lucide-react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  Tooltip
} from 'chart.js';
import { Line } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Filler, Tooltip);

export default function DayDetailModal({ dayData, currency = 'USD', onClose }) {
  const chartRef = useRef(null);
  const chartTheme = useJournalChartTheme();

  // Close on Escape key
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (!dayData) return null;

  const trades = dayData.trades || [];
  const dateObj = dayData.fullDate instanceof Date ? dayData.fullDate : new Date(dayData.fullDate);
  const formattedDate = dateObj.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  // Calculate day-specific analytics
  const dayStats = useMemo(() => {
    let grossWin = 0;
    let grossLoss = 0;
    let winsCount = 0;
    let lossesCount = 0;
    let totalLots = 0;
    let totalComm = 0;
    let totalSwap = 0;
    let totalHoldSecs = 0;
    let holdCount = 0;

    let runningPnL = 0;
    const curvePoints = [{ label: 'Day Open', pnl: 0 }];

    trades.forEach((t, idx) => {
      const profit = parseFloat(t.Profit) || 0;
      const comm = parseFloat(t.Commission) || 0;
      const swap = parseFloat(t.Swap) || 0;
      const net = profit + comm + swap;
      const lots = parseFloat(t.Lots) || 0;

      totalLots += lots;
      totalComm += comm;
      totalSwap += swap;

      if (net > 0) {
        grossWin += net;
        winsCount++;
      } else if (net < 0) {
        grossLoss += Math.abs(net);
        lossesCount++;
      }

      if (t.OpenTime && t.CloseTime) {
        const o = parseDateSafe(t.OpenTime);
        const c = parseDateSafe(t.CloseTime);
        const diff = (c.getTime() - o.getTime()) / 1000;
        if (diff > 0) {
          totalHoldSecs += diff;
          holdCount++;
        }
      }

      runningPnL += net;
      const timeStr = t.CloseTime ? t.CloseTime.split(' ')[1]?.slice(0, 5) : `#${idx + 1}`;
      curvePoints.push({
        label: timeStr || `#${idx + 1}`,
        pnl: Math.round(runningPnL * 100) / 100,
        netTrade: net,
        symbol: t.Symbol
      });
    });

    const totalTrades = trades.length;
    const winRate = totalTrades > 0 ? (winsCount / totalTrades) * 100 : 0;
    const avgHoldSec = holdCount > 0 ? totalHoldSecs / holdCount : 0;

    return {
      totalTrades,
      winsCount,
      lossesCount,
      winRate,
      grossWin,
      grossLoss,
      totalLots,
      totalFriction: totalComm + totalSwap,
      avgHoldFormatted: formatHoldDuration(avgHoldSec),
      curvePoints
    };
  }, [trades]);

  const isProfitable = dayData.netPnL >= 0;

  // Chart Setup
  const chartLabels = dayStats.curvePoints.map(p => p.label);
  const chartValues = dayStats.curvePoints.map(p => p.pnl);

  const chartConfig = {
    labels: chartLabels,
    datasets: [
      {
        label: 'Cumulative Day P&L',
        data: chartValues,
        stepped: 'after',
        borderColor: isProfitable ? '#10B981' : '#F43F5E',
        borderWidth: 2,
        pointRadius: chartValues.length > 1 ? 3 : 0,
        pointBackgroundColor: isProfitable ? '#10B981' : '#F43F5E',
        fill: true,
        backgroundColor: (context) => {
          const chart = context.chart;
          const { ctx, chartArea } = chart;
          if (!chartArea) return null;
          const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          if (isProfitable) {
            gradient.addColorStop(0, 'rgba(16, 185, 129, 0.25)');
            gradient.addColorStop(1, 'rgba(16, 185, 129, 0.00)');
          } else {
            gradient.addColorStop(0, 'rgba(244, 63, 94, 0.25)');
            gradient.addColorStop(1, 'rgba(244, 63, 94, 0.00)');
          }
          return gradient;
        },
      }
    ]
  };

  const chartOptions = {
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
          label: (ctx) => ` P&L: ${formatCurrency(ctx.parsed.y, currency)}`
        }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: chartTheme.textMuted,
          font: { family: 'JetBrains Mono', size: 10 }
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
          callback: (val) => `${Number(val).toFixed(2)}`
        },
        border: { display: false }
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bento-card border border-border shadow-2xl w-full max-w-4xl max-h-[92vh] overflow-y-auto p-6 space-y-6 animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-border pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-muted text-xs font-mono uppercase tracking-wider">
              <Calendar size={13} className="text-accent" />
              <span>Session Analytics</span>
            </div>
            <h2 className="text-xl font-bold tracking-tight text-primary">
              {formattedDate}
            </h2>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="flex items-center justify-end gap-2">
                <span className={`text-2xl font-mono font-bold ${isProfitable ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {formatCurrency(dayData.netPnL, currency, true)}
                </span>
                <span className={`text-xs font-mono font-semibold px-2 py-0.5 rounded border ${
                  isProfitable
                    ? 'bg-emerald-950/80 text-emerald-400 border-emerald-500/40'
                    : 'bg-rose-950/80 text-rose-400 border-rose-500/40'
                }`}>
                  {formatPercent(dayData.returnPct)}
                </span>
              </div>
              <span className="text-[11px] text-muted font-mono">
                {dayStats.totalTrades} Trade{dayStats.totalTrades !== 1 ? 's' : ''} ({dayStats.winsCount}W / {dayStats.lossesCount}L)
              </span>
            </div>

            <button
              onClick={onClose}
              className="p-1.5 rounded-md hover:bg-surface-hover text-muted hover:text-primary transition"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Day KPI Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="bg-surface-inset p-3.5 rounded-lg border border-border">
            <span className="text-muted block text-[10px] uppercase font-semibold tracking-wider">Win Rate</span>
            <span className="text-lg font-mono font-bold text-primary mt-0.5 block">
              {dayStats.winRate.toFixed(1)}%
            </span>
            <span className="text-[10px] text-muted font-mono">{dayStats.winsCount} Wins / {dayStats.lossesCount} Losses</span>
          </div>

          <div className="bg-surface-inset p-3.5 rounded-lg border border-border">
            <span className="text-muted block text-[10px] uppercase font-semibold tracking-wider">Gross Win / Loss</span>
            <div className="text-xs font-mono font-bold mt-1.5">
              <span className="text-emerald-400">+{dayStats.grossWin.toFixed(2)} {currency}</span>
              <span className="text-muted mx-1">/</span>
              <span className="text-rose-400">-{dayStats.grossLoss.toFixed(2)} {currency}</span>
            </div>
          </div>

          <div className="bg-surface-inset p-3.5 rounded-lg border border-border">
            <span className="text-muted block text-[10px] uppercase font-semibold tracking-wider">Volume & Hold</span>
            <span className="text-lg font-mono font-bold text-primary mt-0.5 block">
              {dayStats.totalLots.toFixed(2)} lots
            </span>
            <span className="text-[10px] text-muted font-mono">Avg hold: {dayStats.avgHoldFormatted}</span>
          </div>

          <div className="bg-surface-inset p-3.5 rounded-lg border border-border">
            <span className="text-muted block text-[10px] uppercase font-semibold tracking-wider">Friction (Fees)</span>
            <span className="text-lg font-mono font-bold text-amber mt-0.5 block">
              {formatCurrency(dayStats.totalFriction, currency)}
            </span>
            <span className="text-[10px] text-muted font-mono">Commissions & rollover</span>
          </div>
        </div>

        {/* Intra-day Step Chart */}
        {trades.length > 0 && (
          <div className="bg-surface-inset p-4 rounded-lg border border-border space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-secondary">
              <span>Intra-Day Net P&L Progression</span>
              <span className="font-mono text-[11px] text-muted">Closed Deals Progression</span>
            </div>
            <div className="h-44 w-full">
              <Line ref={chartRef} data={chartConfig} options={chartOptions} />
            </div>
          </div>
        )}

        {/* Trades Table for this Day */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-primary">
            <span>Executed Trades ({trades.length})</span>
          </div>

          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-surface-inset text-muted border-b border-border text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-2.5 px-3">#</th>
                  <th className="py-2.5 px-3">Symbol</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Lots</th>
                  <th className="py-2.5 px-3">Open Time</th>
                  <th className="py-2.5 px-3">Close Time</th>
                  <th className="py-2.5 px-3">Duration</th>
                  <th className="py-2.5 px-3 text-right">Price (In / Out)</th>
                  <th className="py-2.5 px-3 text-right">Net P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40 text-secondary">
                {trades.length > 0 ? (
                  trades.map(t => {
                    const profit = parseFloat(t.Profit) || 0;
                    const comm = parseFloat(t.Commission) || 0;
                    const swap = parseFloat(t.Swap) || 0;
                    const net = profit + comm + swap;
                    const isBuy = (t.Type || '').toUpperCase() === 'BUY';

                    return (
                      <tr key={t.Ticket || t.tradeNumber} className="hover:bg-surface-hover/50 transition">
                        <td className="py-2 px-3 text-primary font-bold" title={`Ticket: #${t.Ticket}`}>
                          #{t.tradeNumber || t.Ticket}
                        </td>
                        <td className="py-2 px-3 font-bold text-primary">{t.Symbol}</td>
                        <td className="py-2 px-3">
                          <span className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                            isBuy
                              ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-500/30'
                              : 'bg-rose-950/80 text-rose-400 border border-rose-500/30'
                          }`}>
                            {t.Type}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-primary">{Number(t.Lots || 0).toFixed(2)}</td>
                        <td className="py-2 px-3 text-muted text-[11px] whitespace-nowrap">{formatDateTime(t.OpenTime)}</td>
                        <td className="py-2 px-3 text-muted text-[11px] whitespace-nowrap">{formatDateTime(t.CloseTime)}</td>
                        <td className="py-2 px-3 text-secondary text-[11px] whitespace-nowrap">{calculateTradeDuration(t.OpenTime, t.CloseTime)}</td>
                        <td className="py-2 px-3 text-right text-[11px] whitespace-nowrap">
                          <span>{t.OpenPrice}</span>
                          <span className="text-muted mx-1">→</span>
                          <span className="text-primary">{t.ClosePrice}</span>
                        </td>
                        <td className={`py-2 px-3 text-right font-bold text-xs whitespace-nowrap ${net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {formatCurrency(net, currency, true)}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-muted">
                      No closed trades on this date.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="pt-2 border-t border-border flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-surface hover:bg-surface-hover border border-border rounded-md text-xs font-medium text-secondary hover:text-primary transition"
          >
            Close Drilldown
          </button>
        </div>
      </div>
    </div>
  );
}
