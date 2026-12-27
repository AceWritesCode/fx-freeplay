import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { useJournalChartTheme } from '../../utils/journalTheme';
import { Chart as ChartJS, ArcElement, Tooltip } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';

ChartJS.register(ArcElement, Tooltip);

export default function DailyWinrateCard() {
  const { metrics } = useTradeData();
  const chartTheme = useJournalChartTheme();
  const cardRef = useRef(null);
  const slotRef = useRef(null);
  const [showRatioBar, setShowRatioBar] = useState(true);
  const [gaugeWidth, setGaugeWidth] = useState(176);

  useEffect(() => {
    const cardEl = cardRef.current;
    const slotEl = slotRef.current;
    if (!cardEl || !slotEl || typeof ResizeObserver === 'undefined') return;

    const update = () => {
      const cardH = cardEl.clientHeight;
      setShowRatioBar(cardH >= 200);
      const w = slotEl.clientWidth;
      const h = slotEl.clientHeight;
      if (w > 0 && h > 0) {
        setGaugeWidth(Math.max(100, Math.min(w, h * 2, 380)));
      }
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(cardEl);
    ro.observe(slotEl);
    return () => ro.disconnect();
  }, []);

  const { winDays, lossDays, totalDays, winratePct, avgWinDay, avgLossDay, ratio, winRatioPct } = useMemo(() => {
    const map = metrics.dailyMap || {};
    let wins = 0;
    let losses = 0;
    let winSum = 0;
    let lossSum = 0;

    Object.values(map).forEach(day => {
      if (day.netPnL > 0.0001) {
        wins++;
        winSum += day.netPnL;
      } else if (day.netPnL < -0.0001) {
        losses++;
        lossSum += Math.abs(day.netPnL);
      }
    });

    const total = wins + losses;
    const rate = total > 0 ? (wins / total) * 100 : 0;
    const avgW = wins > 0 ? winSum / wins : 0;
    const avgL = losses > 0 ? lossSum / losses : 0;
    const r = avgL > 0 ? avgW / avgL : (avgW > 0 ? 9.99 : 1.0);
    const splitTotal = avgW + avgL;
    const splitPct = splitTotal > 0 ? (avgW / splitTotal) * 100 : 50;

    return {
      winDays: wins,
      lossDays: losses,
      totalDays: total,
      winratePct: rate,
      avgWinDay: avgW,
      avgLossDay: avgL,
      ratio: r,
      winRatioPct: splitPct
    };
  }, [metrics.dailyMap]);

  const data = {
    labels: ['Winning Days', 'Losing Days'],
    datasets: [
      {
        data: [winDays || 1, lossDays || (winDays === 0 ? 1 : 0)],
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
    <div ref={cardRef} className="bento-card p-4 flex flex-col justify-between gap-2 h-full select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between shrink-0">
        <span className="text-[11px] font-medium text-muted uppercase tracking-wider">Daily Winrate</span>
        <span className="font-mono text-sm font-bold text-primary">{winratePct.toFixed(2)}%</span>
      </div>

      {/* Semicircle Gauge */}
      <div ref={slotRef} className="flex-1 min-h-0 flex items-center justify-center w-full overflow-hidden">
        <div
          className="relative flex items-center justify-center shrink-0"
          style={{ width: `${gaugeWidth}px`, height: `${Math.round(gaugeWidth / 2)}px` }}
        >
          <Doughnut data={data} options={options} />
          <div className="absolute bottom-0.5 inset-x-0 flex flex-col items-center justify-center pointer-events-none">
            <span className="text-xl font-mono font-bold text-primary leading-none">{totalDays}</span>
            <span className="text-[10px] text-muted uppercase tracking-wider font-medium mt-0.5">Days</span>
          </div>
        </div>
      </div>

      {/* Ratio Bar (auto-hides when card is shrunk vertically) */}
      {showRatioBar && (
        <div className="space-y-1.5 pt-2 border-t border-border/40 shrink-0">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[11px] font-medium text-muted uppercase tracking-wider">Avg Day Win / Avg Day Loss</span>
            <span className="font-mono font-bold text-primary">{ratio.toFixed(2)}</span>
          </div>
          <div className="h-2 w-full bg-surface-inset rounded-full overflow-hidden flex border border-border">
            <div
              className="h-full bg-win rounded-l-full transition-all duration-300"
              style={{ width: `${winRatioPct}%` }}
            ></div>
            <div
              className="h-full bg-loss rounded-r-full transition-all duration-300"
              style={{ width: `${100 - winRatioPct}%` }}
            ></div>
          </div>
        </div>
      )}
    </div>
  );
}
