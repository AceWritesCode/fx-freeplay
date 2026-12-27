import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';

export default function DayWinLossBar() {
  const { metrics } = useTradeData();

  const { avgWinDay, avgLossDay, ratio, winPct } = useMemo(() => {
    const map = metrics.dailyMap || {};
    let winSum = 0;
    let winCount = 0;
    let lossSum = 0;
    let lossCount = 0;

    Object.values(map).forEach(day => {
      if (day.netPnL > 0.0001) {
        winSum += day.netPnL;
        winCount++;
      } else if (day.netPnL < -0.0001) {
        lossSum += Math.abs(day.netPnL);
        lossCount++;
      }
    });

    const avgW = winCount > 0 ? winSum / winCount : 0;
    const avgL = lossCount > 0 ? lossSum / lossCount : 0;
    const r = avgL > 0 ? avgW / avgL : (avgW > 0 ? 9.99 : 1.0);
    const total = avgW + avgL;
    const pct = total > 0 ? (avgW / total) * 100 : 50;

    return { avgWinDay: avgW, avgLossDay: avgL, ratio: r, winPct: pct };
  }, [metrics.dailyMap]);

  return (
    <div className="bento-card p-4 flex flex-col justify-between h-full">
      {/* Header */}
      <div>
        <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Day Win / Day Loss</span>
        <div className="text-2xl font-mono font-bold tracking-tight text-primary mt-0.5">
          {ratio.toFixed(2)}
        </div>
      </div>

      {/* Proportional Split Bar */}
      <div className="space-y-3 my-auto pt-3">
        <div className="h-4 w-full bg-surface-inset rounded-full overflow-hidden flex p-0.5 border border-border">
          <div
            className="h-full bg-win rounded-l-full transition-all duration-300"
            style={{ width: `${winPct}%` }}
          ></div>
          <div
            className="h-full bg-loss rounded-r-full transition-all duration-300"
            style={{ width: `${100 - winPct}%` }}
          ></div>
        </div>

        {/* Legend */}
        <div className="flex items-center justify-between text-[10px] font-mono text-muted">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm bg-win"></span>
            <span>Avg Win Day</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm bg-loss"></span>
            <span>Avg Loss Day</span>
          </div>
        </div>
      </div>
    </div>
  );
}
