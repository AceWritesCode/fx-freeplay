import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateSessionPerformance, formatCurrency, parseDateSafe } from '../../utils/tradeCalculations';
import { Check, ChevronDown } from 'lucide-react';

export const METRIC_OPTIONS = [
  { id: 'netPnL', label: 'NET P&L' },
  { id: 'winRate', label: 'Win rate (%)' },
  { id: 'trades', label: 'Trades' },
  { id: 'expectancy', label: 'Expectancy' }
];

export default function SessionPerformanceWidget() {
  const { filteredTrades, activeAccount } = useTradeData();
  const curr = activeAccount?.currency || 'USD';

  const [mode, setMode] = useState('Full'); // 'Rolling' | 'Full'
  const [selectedMetric, setSelectedMetric] = useState('netPnL');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [showTable, setShowTable] = useState(true);
  const dropdownRef = useRef(null);
  const cardRef = useRef(null);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setShowTable(el.clientHeight >= 285);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const timezoneOffset = activeAccount?.timezoneOffset !== undefined ? activeAccount.timezoneOffset : 3;

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsDropdownOpen(false);
      }
    };
    if (isDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isDropdownOpen]);

  // Rolling mode filters for the latest 30-day window
  const activeTrades = useMemo(() => {
    if (mode === 'Rolling' && filteredTrades.length > 0) {
      const maxTime = Math.max(...filteredTrades.map(t => parseDateSafe(t.CloseTime || t.OpenTime).getTime()));
      const rollingCutoff = maxTime - 30 * 24 * 60 * 60 * 1000;
      const rollingList = filteredTrades.filter(t => parseDateSafe(t.CloseTime || t.OpenTime).getTime() >= rollingCutoff);
      return rollingList.length > 0 ? rollingList : filteredTrades;
    }
    return filteredTrades;
  }, [filteredTrades, mode]);

  const { sessions } = useMemo(() => {
    return calculateSessionPerformance(activeTrades, timezoneOffset);
  }, [activeTrades, timezoneOffset]);

  // Find best session dynamically based on selected metric
  const bestSession = useMemo(() => {
    if (!sessions.length) return null;
    let best = sessions[0];
    sessions.forEach(s => {
      if (selectedMetric === 'netPnL' && s.netPnL > best.netPnL) best = s;
      else if (selectedMetric === 'winRate' && s.winRate > best.winRate) best = s;
      else if (selectedMetric === 'trades' && s.trades > best.trades) best = s;
      else if (selectedMetric === 'expectancy' && s.expectancy > best.expectancy) best = s;
    });
    return best;
  }, [sessions, selectedMetric]);

  const bestValueText = useMemo(() => {
    if (!bestSession) return '';
    if (selectedMetric === 'netPnL') return formatCurrency(bestSession.netPnL || 0, curr, true);
    if (selectedMetric === 'winRate') return `${bestSession.winRate.toFixed(1)}%`;
    if (selectedMetric === 'trades') return `${bestSession.trades} trade${bestSession.trades === 1 ? '' : 's'}`;
    if (selectedMetric === 'expectancy') return formatCurrency(bestSession.expectancy || 0, curr, true);
    return '';
  }, [bestSession, selectedMetric, curr]);

  // Max values for horizontal bar scaling
  const maxAbsPnL = Math.max(...sessions.map(s => Math.abs(s.netPnL)), 1);
  const maxTrades = Math.max(...sessions.map(s => s.trades), 1);
  const maxAbsExpectancy = Math.max(...sessions.map(s => Math.abs(s.expectancy)), 1);

  const activeOption = METRIC_OPTIONS.find(o => o.id === selectedMetric) || METRIC_OPTIONS[0];

  return (
    <div ref={cardRef} className="bento-card p-4 flex flex-col justify-between gap-3 h-full select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between shrink-0">
        <div>
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider block">Session Performance</span>
          <div className="text-xs font-mono font-semibold text-primary mt-0.5">
            Best: <span className="text-win">{bestSession?.name || 'London'}</span> • {bestValueText}
          </div>
        </div>

        {/* Toggles + Metric Dropdown */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center bg-surface-inset p-0.5 rounded border border-border text-[10px]">
            {['Rolling', 'Full'].map(m => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                  mode === m ? 'bg-surface text-primary font-medium shadow-sm' : 'text-muted hover:text-secondary'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          {/* Metric Dropdown with Checkbox Options */}
          <div className="relative inline-block text-left" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-surface-inset text-primary border border-border/80 hover:bg-surface-hover hover:border-border transition cursor-pointer select-none"
              title="Select metric to display in chart"
            >
              <span>{activeOption.label}</span>
              <ChevronDown size={11} className={`text-muted transition-transform duration-150 ${isDropdownOpen ? 'rotate-180 text-primary' : ''}`} />
            </button>

            {isDropdownOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-44 rounded-xl bg-surface border border-border shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-150">
                <div className="flex flex-col space-y-0.5">
                  {METRIC_OPTIONS.map((opt) => {
                    const isSelected = selectedMetric === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSelectedMetric(opt.id);
                          setIsDropdownOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-mono transition-colors text-left cursor-pointer ${
                          isSelected
                            ? 'bg-accent/15 text-accent font-semibold'
                            : 'text-secondary hover:text-primary hover:bg-surface-hover/70'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded flex items-center justify-center transition-colors ${
                            isSelected
                              ? 'bg-accent text-txt-inverse'
                              : 'border border-border/80 bg-surface-inset/60'
                          }`}
                        >
                          {isSelected && <Check size={11} strokeWidth={3} className="text-white" />}
                        </div>
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Horizontal Progress Bars */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col justify-evenly gap-1.5 text-xs font-mono">
        {sessions.map(s => {
          let barWidth = 4;
          let barColor = 'bg-win';
          let textColor = 'text-primary';
          let displayVal = '';

          if (selectedMetric === 'netPnL') {
            const isProfitable = s.netPnL >= 0;
            barWidth = Math.min(100, Math.max(4, (Math.abs(s.netPnL) / maxAbsPnL) * 100));
            barColor = isProfitable ? 'bg-win' : 'bg-loss';
            textColor = isProfitable ? 'text-win' : 'text-loss';
            displayVal = formatCurrency(s.netPnL, curr, true);
          } else if (selectedMetric === 'winRate') {
            barWidth = Math.min(100, Math.max(4, s.winRate));
            barColor = s.winRate >= 50 ? 'bg-win' : 'bg-amber-400';
            textColor = s.winRate >= 50 ? 'text-win' : 'text-amber-400';
            displayVal = `${s.winRate.toFixed(1)}%`;
          } else if (selectedMetric === 'trades') {
            barWidth = Math.min(100, Math.max(4, (s.trades / maxTrades) * 100));
            barColor = 'bg-accent';
            textColor = 'text-primary';
            displayVal = `${s.trades} trade${s.trades === 1 ? '' : 's'}`;
          } else if (selectedMetric === 'expectancy') {
            const isProfitable = s.expectancy >= 0;
            barWidth = Math.min(100, Math.max(4, (Math.abs(s.expectancy) / maxAbsExpectancy) * 100));
            barColor = isProfitable ? 'bg-win' : 'bg-loss';
            textColor = isProfitable ? 'text-win' : 'text-loss';
            displayVal = formatCurrency(s.expectancy, curr, true);
          }

          return (
            <div key={s.name} className="flex items-center justify-between gap-2">
              <span className="w-16 text-[11px] text-secondary truncate">{s.name}</span>
              <div className="flex-1 h-2 bg-surface-inset rounded-full overflow-hidden border border-border/40">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                  style={{ width: `${barWidth}%` }}
                ></div>
              </div>
              <span className={`w-24 text-right text-[11px] font-semibold ${textColor}`}>
                {displayVal}
              </span>
            </div>
          );
        })}
      </div>

      {/* Statistical Matrix Table (auto-hides when card height is below 285px) */}
      {showTable && (
        <div className="flex-[1.35] min-h-0 overflow-auto rounded border border-border/60 flex flex-col">
          <table className="w-full h-full text-left text-[11px] font-mono">
            <thead className="bg-surface-inset text-muted border-b border-border/60 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-1 px-2">Session</th>
                <th className={`py-1 px-2 text-right transition-colors ${selectedMetric === 'netPnL' ? 'text-accent font-bold bg-accent/10' : ''}`}>Net P&L</th>
                <th className={`py-1 px-2 text-right transition-colors ${selectedMetric === 'winRate' ? 'text-accent font-bold bg-accent/10' : ''}`}>Win Rate</th>
                <th className={`py-1 px-2 text-right transition-colors ${selectedMetric === 'trades' ? 'text-accent font-bold bg-accent/10' : ''}`}>Trades</th>
                <th className={`py-1 px-2 text-right transition-colors ${selectedMetric === 'expectancy' ? 'text-accent font-bold bg-accent/10' : ''}`}>Expectancy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30 text-secondary">
              {sessions.map(s => (
                <tr key={s.name} className="hover:bg-surface-hover/40 transition">
                  <td className="py-1 px-2 text-primary font-medium">{s.name}</td>
                  <td className={`py-1 px-2 text-right font-bold ${
                    s.netPnL >= 0 ? 'text-win' : 'text-loss'
                  } ${selectedMetric === 'netPnL' ? 'bg-accent/5' : ''}`}>
                    {formatCurrency(s.netPnL, curr, true)}
                  </td>
                  <td className={`py-1 px-2 text-right ${selectedMetric === 'winRate' ? 'bg-accent/5 font-bold text-primary' : ''}`}>
                    {s.winRate.toFixed(1)}%
                  </td>
                  <td className={`py-1 px-2 text-right text-primary ${selectedMetric === 'trades' ? 'bg-accent/5 font-bold' : ''}`}>
                    {s.trades}
                  </td>
                  <td className={`py-1 px-2 text-right font-semibold ${
                    s.expectancy >= 0 ? 'text-win' : 'text-loss'
                  } ${selectedMetric === 'expectancy' ? 'bg-accent/5' : ''}`}>
                    {formatCurrency(s.expectancy, curr, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
