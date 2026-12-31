import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import {
  ShieldCheck,
  Flame,
  DollarSign,
  Activity,
  ArrowRight,
  Info
} from 'lucide-react';
import { isPureTrade, formatPercent } from '../../utils/tradeCalculations';

function formatAccountCurrency(val, currency = 'USD', showSign = false) {
  const num = Number(val) || 0;
  const isNeg = num < 0;
  const absFormatted = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = isNeg ? '-' : (showSign && num > 0 ? '+' : '');
  return `${sign}${currency} ${absFormatted}`;
}

export default function LeftSummarySidebar() {
  const { activeAccount, metrics, filteredTrades, setCurrentTab } = useTradeData();
  const curr = activeAccount?.currency || 'USC';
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

  const isNetProfit = (metrics.netPnL || 0) >= 0;
  const netPnLClass = isNetProfit ? 'text-win' : 'text-loss';

  // Largest win and loss trades
  const { largestWinTrade, largestLossTrade } = useMemo(() => {
    let maxWin = 0;
    let maxLoss = 0;
    (filteredTrades || []).forEach(t => {
      if (!isPureTrade(t)) return;
      const net = (parseFloat(t.Profit) || 0) + (parseFloat(t.Commission) || 0) + (parseFloat(t.Swap) || 0);
      if (net > maxWin) maxWin = net;
      if (net < maxLoss) maxLoss = net;
    });
    return { largestWinTrade: maxWin, largestLossTrade: maxLoss };
  }, [filteredTrades]);

  // Breakeven bar calculations
  const winRate = Math.min(100, Math.max(0, metrics.winRate || 0));
  const beRate = Math.min(100, Math.max(0, metrics.breakevenWinRate || 0));
  const beDelta = metrics.breakevenDelta || 0;
  const bePtsDiff = Math.abs(beDelta).toFixed(1);
  const beStatusText = beDelta >= 0
    ? `${bePtsDiff} pts above breakeven`
    : `${bePtsDiff} pts under breakeven`;

  // Gross profit / loss proportion
  const grossWin = metrics.grossProfit || 0;
  const grossLoss = metrics.grossLoss || 0;
  const totalGross = grossWin + grossLoss;
  const winSplitPct = totalGross > 0 ? (grossWin / totalGross) * 100 : 50;

  // Drawdown percentages
  const maxDDPct = (metrics.maxDrawdownPct || 0).toFixed(2);
  const currentDDPct = (metrics.currentDrawdownPct || 0).toFixed(2);
  const equityDDPct = (metrics.relativeDrawdownPct || metrics.maxDrawdownPct || 0).toFixed(2);

  // Balances
  const balanceVal = metrics.balance || activeAccount?.balance || 0;
  const equityVal = activeAccount?.equity || balanceVal;
  const depositsVal = metrics.depositsTotal || activeAccount?.startingBalance || 10000;
  const withdrawalsVal = metrics.withdrawalsTotal || 0;
  const startingBal = metrics.startingBalance || activeAccount?.startingBalance || 10000;

  // Trading metrics
  const avgWinVal = metrics.avgWin || 0;
  const avgLossVal = metrics.avgLoss || 0;
  const avgHoldText = metrics.avgHoldFormatted || '0m';
  const volumeLots = (metrics.totalVolume || 0).toFixed(2);
  const commissionsVal = metrics.totalCommissions || 0;
  const swapsVal = metrics.totalSwaps || 0;
  const avgTrade = metrics.totalTrades > 0 ? (metrics.netPnL || 0) / metrics.totalTrades : 0;
  const recoveryFactor = metrics.maxDrawdownValue > 0 ? Math.abs((metrics.netPnL || 0) / metrics.maxDrawdownValue) : 0;

  // Reusable KPI card (Win rate, Avg R:R, Profit factor, Expectancy, Breakeven bar)
  const renderKpiCard = () => (
    <div className="bg-surface-inset/90 p-2.5 rounded-xl border border-border/70 space-y-2 shadow-inner">
      <div className="flex items-start justify-between gap-1.5">
        <div className="text-left min-w-0">
          <span className="text-[10px] text-muted block font-medium whitespace-nowrap">Win rate</span>
          <span className="font-mono text-sm xl:text-base font-bold text-primary mt-0.5 block whitespace-nowrap">
            {winRate.toFixed(1)}%
          </span>
        </div>

        <div className="text-center min-w-0">
          <span className="text-[10px] text-muted block font-medium truncate" title="Average Risk:Reward Ratio">Avg R:R</span>
          <span className="font-mono text-sm xl:text-base font-bold text-primary mt-0.5 block whitespace-nowrap">
            1:{(metrics.winLossRatio || 0).toFixed(2)}
          </span>
        </div>

        <div className="text-center min-w-0">
          <span className="text-[10px] text-muted block font-medium whitespace-nowrap">Profit factor</span>
          <span className={`font-mono text-sm xl:text-base font-bold mt-0.5 block whitespace-nowrap ${
            metrics.profitFactor >= 1.5 ? 'text-win' : (metrics.profitFactor >= 1.0 ? 'text-amber' : 'text-loss')
          }`}>
            {(metrics.profitFactor || 0).toFixed(2)}
          </span>
        </div>

        <div className="text-right min-w-0">
          <span className="text-[10px] text-muted block font-medium whitespace-nowrap">Expectancy</span>
          <span className={`font-mono text-sm xl:text-base font-bold mt-0.5 block truncate ${
            metrics.expectancy >= 0 ? 'text-win' : 'text-loss'
          }`}>
            {formatAccountCurrency(metrics.expectancy, curr)}
          </span>
        </div>
      </div>

      {/* Breakeven Progress Bar */}
      <div className="space-y-1 pt-1">
        <div className="relative h-1.5 w-full bg-surface-subtle rounded-full overflow-visible border border-border/50">
          <div
            className="h-full rounded-full bg-indigo-500 transition-all duration-300 shadow-sm shadow-indigo-500/50"
            style={{ width: `${winRate}%` }}
          />
          {/* Vertical breakeven threshold indicator */}
          <div
            className="absolute -top-1 -bottom-1 w-[2.5px] bg-slate-200 rounded-full shadow-md z-10"
            style={{ left: `${beRate}%` }}
            title={`Breakeven threshold: ${beRate.toFixed(1)}%`}
          />
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono text-muted">
          <span>{beStatusText}</span>
          <span>{beRate.toFixed(1)}% to break even</span>
        </div>
      </div>
    </div>
  );

  // RESPONSIVE LAYOUT DECISION:
  // When height is constrained (< 520px) and width is moderate-to-wide (>= 350px): use the multi-column compact layout.
  // When height has enough space (>= 520px) or width is very narrow (< 350px): use the rich single-column layout!
  const isCompactShort = dimensions.height > 0 && dimensions.height < 520 && dimensions.width >= 350;

  return (
    <div
      ref={containerRef}
      className="bento-card p-4 h-full flex flex-col gap-3 overflow-y-auto select-none"
    >
      {isCompactShort ? (
        /* ============================================================== */
        /* LAYOUT 1: COMPACT MULTI-COLUMN LAYOUT (Used ONLY when height is short) */
        /* ============================================================== */
        <div className="flex flex-col flex-1 min-h-0 gap-3 justify-start">
          {/* Top Row: Net P&L (left) and KPI Card (right) */}
          <div className="grid grid-cols-12 gap-3 items-center shrink-0">
            {/* Left: Net P&L */}
            <div className="col-span-5 flex flex-col justify-center space-y-1">
              <span className="text-[10.5px] font-medium text-muted uppercase tracking-wider">Net P&L</span>
              <div className={`text-2xl lg:text-3xl font-mono font-bold tracking-tight ${netPnLClass}`}>
                {formatAccountCurrency(metrics.netPnL, curr)}
              </div>
              <div className="flex items-center gap-1 text-[11px] text-muted font-sans">
                <span>—</span>
                <Info size={11} className="text-muted/80" />
                <span>return</span>
              </div>
            </div>

            {/* Right: Rounded KPI Card */}
            <div className="col-span-7">
              {renderKpiCard()}
            </div>
          </div>

          {/* Bottom Row: 2-Column Compact Key-Value Grid */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs font-mono pt-2 border-t border-border/40 flex-1 min-h-0">
            {/* Column 1: Risk & Capital */}
            <div className="space-y-1.5 flex flex-col justify-start">
              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Max drawdown</span>
                <span className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.maxDrawdownValue, curr)}</span>
                  <span className="text-loss font-semibold">{maxDDPct}%</span>
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Current drawdown</span>
                <span className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.currentDrawdownValue, curr)}</span>
                  <span className="text-muted font-medium">{currentDDPct}%</span>
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Max equity drawdown</span>
                <span className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.relativeDrawdownValue || metrics.maxDrawdownValue, curr)}</span>
                  <span className="text-loss font-semibold">{equityDDPct}%</span>
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Balance</span>
                <span className="text-primary font-bold">
                  {formatAccountCurrency(balanceVal, curr)}
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Equity</span>
                <span className="text-primary font-bold">
                  {formatAccountCurrency(equityVal, curr)}
                </span>
              </div>
            </div>

            {/* Column 2: Trades & Edge */}
            <div className="space-y-1.5 flex flex-col justify-start">
              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Avg win / loss</span>
                <div className="text-right">
                  <span className="text-win font-semibold mr-1">
                    {formatAccountCurrency(avgWinVal, curr)}
                  </span>
                  <span className="text-muted mr-1">/</span>
                  <span className="text-loss font-semibold">
                    {formatAccountCurrency(avgLossVal, curr)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Avg hold</span>
                <span className="text-primary font-medium">{avgHoldText}</span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Sharpe ratio</span>
                <span className="text-primary font-bold">
                  {(metrics.sharpeRatio || 0).toFixed(2)}
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Sortino ratio</span>
                <span className="text-primary font-bold">
                  {(metrics.sortinoRatio || 0).toFixed(2)}
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5">
                <span className="text-muted font-sans text-[11.5px]">Volume</span>
                <span className="text-primary font-medium">{volumeLots} lots</span>
              </div>
            </div>
          </div>

          {/* Footer Link: All metrics in Reports */}
          <div className="pt-1.5 border-t border-border/30 shrink-0">
            <button
              type="button"
              onClick={() => setCurrentTab && setCurrentTab('trades')}
              className="text-xs text-indigo-400 hover:text-indigo-300 font-medium inline-flex items-center gap-1 transition-colors group cursor-pointer"
            >
              <span>All metrics in Reports</span>
              <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>
      ) : (
        /* ============================================================== */
        /* LAYOUT 2: RICH SINGLE-COLUMN LAYOUT (Used when container has enough space) */
        /* Fills the container completely with rich quantitative info! */
        /* ============================================================== */
        <div className="flex flex-col flex-1 min-h-0 space-y-3 justify-start">
          {/* 1. Header: Net P&L, Return & Capital Progress */}
          <div className="flex items-start justify-between pb-2 border-b border-border/40 shrink-0">
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase tracking-wider">Net P&L</span>
              <div className={`text-2xl lg:text-3xl font-mono font-bold tracking-tight mt-0.5 ${netPnLClass}`}>
                {formatAccountCurrency(metrics.netPnL, curr)}
              </div>
              <div className="text-[10.5px] font-mono text-muted mt-0.5">
                Avg / Trade:{' '}
                <span className={avgTrade >= 0 ? 'text-win font-semibold' : 'text-loss font-semibold'}>
                  {formatAccountCurrency(avgTrade, curr, true)}
                </span>
              </div>
            </div>

            <div className="text-right">
              <span className="text-[10px] font-medium text-muted block uppercase tracking-wider">Return</span>
              <span className={`inline-block font-mono text-xs px-2 py-0.5 rounded font-semibold mt-0.5 ${
                (metrics.returnPct || 0) >= 0
                  ? 'bg-win-muted text-win border border-win-border'
                  : 'bg-loss-muted text-loss border border-loss-border'
              }`}>
                {formatPercent(metrics.returnPct || 0)}
              </span>
              <div className="text-[10px] text-muted font-mono mt-0.5">
                Initial: {formatAccountCurrency(startingBal, curr)}
              </div>
            </div>
          </div>

          {/* 2. Trade Outcome Breakdown Tiles (Deals / Wins / Losses / Breakeven) */}
          <div className="grid grid-cols-4 gap-2 text-center text-xs shrink-0">
            <div className="bg-surface-inset/80 p-2 rounded-lg border border-border/60">
              <span className="text-[9.5px] text-muted block uppercase tracking-wider">Deals</span>
              <span className="font-mono text-xs font-bold text-primary mt-0.5 block">{metrics.totalTrades || 0}</span>
            </div>
            <div className="bg-surface-inset/80 p-2 rounded-lg border border-border/60">
              <span className="text-[9.5px] text-muted block uppercase tracking-wider">Wins</span>
              <span className="font-mono text-xs font-bold text-win mt-0.5 block">{metrics.winningTrades || 0}</span>
            </div>
            <div className="bg-surface-inset/80 p-2 rounded-lg border border-border/60">
              <span className="text-[9.5px] text-muted block uppercase tracking-wider">Losses</span>
              <span className="font-mono text-xs font-bold text-loss mt-0.5 block">{metrics.losingTrades || 0}</span>
            </div>
            <div className="bg-surface-inset/80 p-2 rounded-lg border border-border/60">
              <span className="text-[9.5px] text-muted block uppercase tracking-wider">Breakeven</span>
              <span className="font-mono text-xs font-bold text-muted mt-0.5 block">{metrics.breakevenTrades || 0}</span>
            </div>
          </div>

          {/* 3. Gross P&L Split Strip & Extremes */}
          <div className="bg-surface-inset rounded-lg p-2.5 border border-border/80 space-y-2 shrink-0">
            <div className="flex items-center justify-between text-xs font-mono">
              <div className="text-left">
                <span className="text-[9px] text-muted uppercase tracking-wider block">Gross Profit</span>
                <span className="text-win font-semibold text-xs">+{formatAccountCurrency(grossWin, curr)}</span>
              </div>
              <div className="text-center">
                <span className="text-[9.5px] text-muted uppercase font-sans">P&L Share</span>
                <span className="text-[10px] font-mono text-primary block">{winSplitPct.toFixed(0)}% / {(100 - winSplitPct).toFixed(0)}%</span>
              </div>
              <div className="text-right">
                <span className="text-[9px] text-muted uppercase tracking-wider block">Gross Loss</span>
                <span className="text-loss font-semibold text-xs">-{formatAccountCurrency(grossLoss, curr)}</span>
              </div>
            </div>

            <div className="h-1.5 w-full bg-surface rounded-full overflow-hidden flex border border-border/60">
              <div className="h-full bg-win transition-all duration-300" style={{ width: `${winSplitPct}%` }} />
              <div className="h-full bg-loss transition-all duration-300" style={{ width: `${100 - winSplitPct}%` }} />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-border/40 text-[10px] font-mono">
              <div className="flex items-center justify-between flex-wrap gap-x-1 pr-2 border-r border-border/30 min-w-0">
                <span className="text-muted whitespace-nowrap">Largest Win:</span>
                <span className="text-win font-semibold whitespace-nowrap">+{formatAccountCurrency(largestWinTrade, curr)}</span>
              </div>
              <div className="flex items-center justify-between flex-wrap gap-x-1 pl-1 min-w-0">
                <span className="text-muted whitespace-nowrap">Largest Loss:</span>
                <span className="text-loss font-semibold whitespace-nowrap">{formatAccountCurrency(largestLossTrade, curr)}</span>
              </div>
            </div>
          </div>

          {/* 4. KPI Card */}
          <div className="shrink-0">
            {renderKpiCard()}
          </div>

          {/* 5. Grouped Key-Value Sections */}
          <div className="space-y-3 pt-1 text-xs">
            {/* Risk & Capital Protection Section */}
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted uppercase tracking-wider pb-0.5 border-b border-border/40">
                <ShieldCheck size={12} className="text-indigo-400" />
                <span>Risk & Capital Protection</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Max drawdown</span>
                <div className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.maxDrawdownValue, curr)}</span>
                  <span className="text-loss font-semibold">{maxDDPct}%</span>
                </div>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Current drawdown</span>
                <div className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.currentDrawdownValue, curr)}</span>
                  <span className="text-muted font-medium">{currentDDPct}%</span>
                </div>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Max equity drawdown</span>
                <div className="text-right">
                  <span className="text-primary mr-1.5">{formatAccountCurrency(metrics.relativeDrawdownValue || metrics.maxDrawdownValue, curr)}</span>
                  <span className="text-loss font-semibold">{equityDDPct}%</span>
                </div>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Sharpe / Sortino</span>
                <span className="text-primary font-bold">
                  {(metrics.sharpeRatio || 0).toFixed(2)} / {(metrics.sortinoRatio || 0).toFixed(2)}
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5 text-[11px] font-mono">
                <span className="text-secondary font-sans">Recovery factor</span>
                <span className="text-primary font-bold">{recoveryFactor.toFixed(2)}</span>
              </div>
            </div>

            {/* Consecutive Run Dynamics Section */}
            <div className="space-y-1 pt-1">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted uppercase tracking-wider pb-0.5 border-b border-border/40">
                <Flame size={12} className="text-amber-400" />
                <span>Consecutive Run Dynamics</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Max consecutive wins ($)</span>
                <span className="text-win font-medium">
                  {metrics.maxConsecutiveWinsCount || 0}{' '}
                  <span className="text-muted text-[10px]">({formatAccountCurrency(metrics.maxConsecutiveWinsProfit || 0, curr, true)})</span>
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Max consecutive losses ($)</span>
                <span className="text-loss font-medium">
                  {metrics.maxConsecutiveLossesCount || 0}{' '}
                  <span className="text-muted text-[10px]">(-{formatAccountCurrency(metrics.maxConsecutiveLossesLoss || 0, curr)})</span>
                </span>
              </div>

              <div className="flex items-center justify-between py-0.5 text-[11px] font-mono">
                <span className="text-secondary font-sans">Avg consecutive win / loss</span>
                <span className="text-primary font-medium">
                  {(metrics.avgConsecutiveWins || 0).toFixed(1)}{' '}
                  <span className="text-muted">/</span> {(metrics.avgConsecutiveLosses || 0).toFixed(1)}{' '}
                  <span className="text-muted text-[10px]">trades</span>
                </span>
              </div>
            </div>

            {/* Account Capital Section */}
            <div className="space-y-1 pt-1">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted uppercase tracking-wider pb-0.5 border-b border-border/40">
                <DollarSign size={12} className="text-emerald-400" />
                <span>Account Capital</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Balance</span>
                <span className="text-primary font-bold">{formatAccountCurrency(balanceVal, curr)}</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Equity</span>
                <span className="text-primary font-bold">{formatAccountCurrency(equityVal, curr)}</span>
              </div>

              <div className="flex items-center justify-between py-0.5 text-[11px] font-mono">
                <span className="text-secondary font-sans">Deposits / Withdrawals</span>
                <div className="text-right">
                  <span className="text-primary mr-1">{formatAccountCurrency(depositsVal, curr)}</span>
                  <span className="text-muted mr-1">/</span>
                  <span className="text-muted">{formatAccountCurrency(withdrawalsVal, curr)}</span>
                </div>
              </div>
            </div>

            {/* Trades Performance Section */}
            <div className="space-y-1 pt-1">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted uppercase tracking-wider pb-0.5 border-b border-border/40">
                <Activity size={12} className="text-sky-400" />
                <span>Trades & Execution</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Avg win / loss</span>
                <div className="text-right">
                  <span className="text-win font-semibold mr-1">{formatAccountCurrency(avgWinVal, curr)}</span>
                  <span className="text-muted mr-1">/</span>
                  <span className="text-loss font-semibold">{formatAccountCurrency(avgLossVal, curr)}</span>
                </div>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Avg hold</span>
                <span className="text-primary font-medium">{avgHoldText}</span>
              </div>

              <div className="flex items-center justify-between py-0.5 border-b border-border/30 text-[11px] font-mono">
                <span className="text-secondary font-sans">Volume</span>
                <span className="text-primary font-medium">{volumeLots} lots</span>
              </div>

              <div className="flex items-center justify-between py-0.5 text-[11px] font-mono">
                <span className="text-secondary font-sans">Commissions / Swaps</span>
                <div className="text-right">
                  <span className="text-muted mr-1">{formatAccountCurrency(commissionsVal, curr)}</span>
                  <span className="text-muted mr-1">/</span>
                  <span className="text-loss">{formatAccountCurrency(swapsVal, curr)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Footer Link: All metrics in Reports */}
          <div className="pt-2 border-t border-border/30 shrink-0">
            <button
              type="button"
              onClick={() => setCurrentTab && setCurrentTab('trades')}
              className="text-xs text-indigo-400 hover:text-indigo-300 font-medium inline-flex items-center gap-1 transition-colors group cursor-pointer"
            >
              <span>All metrics in Reports</span>
              <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
