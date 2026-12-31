import React, { useRef, useState, useEffect } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { Flame, Zap, Calendar, Activity } from 'lucide-react';

function StreakIndicatorBar({ items = [], totalSlots = 14, type = 'day', isCompact = false }) {
  // If items >= totalSlots (14), take the most recent 14 items so the last box expresses the last trade/day.
  // If items < totalSlots, display all items in chronological order, followed by empty placeholder boxes.
  const displayItems = items.length >= totalSlots ? items.slice(-totalSlots) : items;
  const emptyCount = Math.max(0, totalSlots - displayItems.length);

  return (
    <div
      className={`grid w-full ${isCompact ? 'gap-1 my-1' : 'gap-1.5 my-1.5'}`}
      style={{ gridTemplateColumns: `repeat(${totalSlots}, minmax(0, 1fr))` }}
    >
      {displayItems.map((item, idx) => {
        let bgClass = 'bg-slate-600';
        let tooltip = '';
        const isLatest = idx === displayItems.length - 1;

        if (item.isWin) {
          bgClass = 'bg-win';
        } else if (item.isLoss) {
          bgClass = 'bg-loss';
        }

        if (type === 'day') {
          tooltip = `${item.dateStr}: ${item.netPnL >= 0 ? '+' : ''}${Number(item.netPnL).toFixed(2)} (${item.tradesCount} trade${item.tradesCount === 1 ? '' : 's'})${isLatest ? ' • Latest Day' : ''}`;
        } else {
          tooltip = `Trade #${item.index || (idx + 1)} (${item.symbol || 'Trade'}): ${item.netPnL >= 0 ? '+' : ''}${Number(item.netPnL).toFixed(2)}${isLatest ? ' • Latest Trade' : ''}`;
        }

        return (
          <div
            key={idx}
            className={`aspect-square w-full rounded-[4px] ${bgClass} cursor-default transition-all hover:opacity-90 ${
              isCompact ? 'max-h-4' : 'max-h-5'
            }`}
            title={tooltip}
          />
        );
      })}

      {Array.from({ length: emptyCount }).map((_, idx) => (
        <div
          key={`empty-${idx}`}
          className={`aspect-square w-full rounded-[4px] border border-border-subtle bg-surface-subtle ${
            isCompact ? 'max-h-4' : 'max-h-5'
          }`}
        />
      ))}
    </div>
  );
}

export default function WinstreakWidget() {
  const { metrics } = useTradeData();
  const containerRef = useRef(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });

  // 2D Container observer: track both width and height
  useEffect(() => {
    if (!containerRef.current) return;
    const ro = new ResizeObserver((entries) => {
      for (let entry of entries) {
        setDimensions({
          width: entry.contentRect.width,
          height: entry.contentRect.height
        });
      }
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  const daysStreak = metrics.daysStreak || { current: 0, currentType: 'none', best: 0, worst: 0, sequence: [] };
  const tradesStreak = metrics.tradesStreak || { current: 0, currentType: 'none', best: 0, worst: 0, sequence: [] };

  const isTradeWin = tradesStreak.currentType === 'win';
  const isDayWin = daysStreak.currentType === 'win';

  // Layout selection:
  // 1. 2-column side-by-side if height is short (< 280px) and width is wide (>= 360px).
  // 2. Single column layout if height allows (>= 280px) or width is narrow (< 360px).
  const isSideBySide = dimensions.height > 0 && dimensions.height < 280 && dimensions.width >= 360;
  // Compact scaling mode inside single-column when height is constrained (< 340px)
  const isCompact = dimensions.height > 0 && dimensions.height < 340;

  return (
    <div
      ref={containerRef}
      className="bento-card p-4 flex flex-col justify-start gap-2.5 h-full select-none overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 shrink-0 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Flame size={13} className="text-amber fill-amber shrink-0" />
          <span className="text-[10px] font-medium text-muted uppercase tracking-wider truncate">Winstreak & Streaks</span>
        </div>
        <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded font-medium border whitespace-nowrap shrink-0 ${
          isTradeWin
            ? 'bg-win-muted text-win border-win-border'
            : (tradesStreak.currentType === 'loss'
                ? 'bg-loss-muted text-loss border-loss-border'
                : 'bg-surface-inset text-muted border-border')
        }`}>
          {isTradeWin ? 'WIN STREAK' : (tradesStreak.currentType === 'loss' ? 'LOSS STREAK' : 'INACTIVE')}
        </span>
      </div>

      {/* Main Body: Staged layout sticking to top without artificial stretch gaps */}
      <div
        className={`w-full overflow-y-auto ${
          isSideBySide
            ? 'grid grid-cols-2 gap-2.5 items-start'
            : 'flex flex-col gap-2 justify-start'
        }`}
      >
        {/* Block 1: Daily Consecutive Streak */}
        <div className={`bg-surface-inset rounded-lg border border-border/80 flex flex-col justify-start shrink-0 ${
          isCompact ? 'p-2 gap-1' : 'p-2.5 gap-1.5'
        }`}>
          <div className="flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-xs text-secondary font-medium">
              <Calendar size={12} className="text-muted" />
              <span className="text-[11px]">Daily Sequence</span>
            </div>
            <div className="flex items-baseline gap-1 font-mono">
              <span className={`font-bold tracking-tight ${isCompact ? 'text-lg' : 'text-xl'} ${
                isDayWin ? 'text-win' : (daysStreak.currentType === 'loss' ? 'text-loss' : 'text-primary')
              }`}>
                {daysStreak.current}
              </span>
              <span className="text-[9.5px] text-muted uppercase font-sans">Days</span>
            </div>
          </div>

          {/* Daily Streak Indicator Bar (14 square boxes) */}
          <StreakIndicatorBar items={daysStreak.sequence || []} totalSlots={14} type="day" isCompact={isCompact} />

          {/* Best Win / Max Loss Tiles */}
          <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-border/50 text-center shrink-0">
            <div className={`bg-surface/70 rounded border border-border/40 flex flex-col items-center justify-center ${
              isCompact ? 'py-1 px-1' : 'py-1.5 px-1.5'
            }`}>
              <span className="text-[8.5px] text-muted block uppercase tracking-wider font-medium">Best Win</span>
              <span className="font-mono text-xs font-bold text-win">+{daysStreak.best} Days</span>
            </div>
            <div className={`bg-surface/70 rounded border border-border/40 flex flex-col items-center justify-center ${
              isCompact ? 'py-1 px-1' : 'py-1.5 px-1.5'
            }`}>
              <span className="text-[8.5px] text-muted block uppercase tracking-wider font-medium">Max Loss</span>
              <span className="font-mono text-xs font-bold text-loss">-{daysStreak.worst} Days</span>
            </div>
          </div>
        </div>

        {/* Block 2: Trade-by-Trade Streak */}
        <div className={`bg-surface-inset rounded-lg border border-border/80 flex flex-col justify-start shrink-0 ${
          isCompact ? 'p-2 gap-1' : 'p-2.5 gap-1.5'
        }`}>
          <div className="flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-xs text-secondary font-medium">
              <Zap size={12} className="text-muted" />
              <span className="text-[11px]">Trade Sequence</span>
            </div>
            <div className="flex items-baseline gap-1 font-mono">
              <span className={`font-bold tracking-tight ${isCompact ? 'text-lg' : 'text-xl'} ${
                isTradeWin ? 'text-win' : (tradesStreak.currentType === 'loss' ? 'text-loss' : 'text-primary')
              }`}>
                {tradesStreak.current}
              </span>
              <span className="text-[9.5px] text-muted uppercase font-sans">Trades</span>
            </div>
          </div>

          {/* Trade Streak Indicator Bar (14 square boxes) */}
          <StreakIndicatorBar items={tradesStreak.sequence || []} totalSlots={14} type="trade" isCompact={isCompact} />

          {/* Best Win / Max Loss Tiles */}
          <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-border/50 text-center shrink-0">
            <div className={`bg-surface/70 rounded border border-border/40 flex flex-col items-center justify-center ${
              isCompact ? 'py-1 px-1' : 'py-1.5 px-1.5'
            }`}>
              <span className="text-[8.5px] text-muted block uppercase tracking-wider font-medium">Best Win</span>
              <span className="font-mono text-xs font-bold text-win">+{tradesStreak.best} Trades</span>
            </div>
            <div className={`bg-surface/70 rounded border border-border/40 flex flex-col items-center justify-center ${
              isCompact ? 'py-1 px-1' : 'py-1.5 px-1.5'
            }`}>
              <span className="text-[8.5px] text-muted block uppercase tracking-wider font-medium">Max Loss</span>
              <span className="font-mono text-xs font-bold text-loss">-{tradesStreak.worst} Trades</span>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Info */}
      <div className="flex items-center justify-between text-[10px] font-mono text-muted pt-1.5 border-t border-border/40 shrink-0">
        <span className="flex items-center gap-1">
          <Activity size={11} className="text-muted" />
          <span>Momentum</span>
        </span>
        <span className="text-secondary font-medium">
          {isTradeWin ? 'Positive Winning Run' : (tradesStreak.currentType === 'loss' ? 'Drawdown Recovery Phase' : 'Neutral Status')}
        </span>
      </div>
    </div>
  );
}
