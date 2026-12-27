import React, { useMemo } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { calculateSymbolPerformanceTable, formatCurrency, formatPercent } from '../../utils/tradeCalculations';

export default function SymbolPerformanceTable() {
  const { filteredTrades, activeAccount } = useTradeData();
  const curr = activeAccount.currency || 'USD';

  const symbols = useMemo(() => {
    return calculateSymbolPerformanceTable(filteredTrades);
  }, [filteredTrades]);

  return (
    <div className="bento-card p-4 space-y-3 flex flex-col h-full select-none overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/60 pb-2.5 shrink-0">
        <h3 className="text-sm font-semibold text-primary">Symbol Table</h3>
        <span className="text-xs font-mono text-muted">{symbols.length} Assets Traded</span>
      </div>

      {/* Table */}
      <div className="flex-1 min-h-0 overflow-auto rounded border border-border/60">
        <table className="w-full text-left text-xs font-mono">
          <thead className="bg-surface-inset text-muted border-b border-border/60 uppercase tracking-wider text-[11px]">
            <tr>
              <th className="py-2.5 px-4 font-semibold">Symbol</th>
              <th className="py-2.5 px-4 text-center font-semibold">Wins</th>
              <th className="py-2.5 px-4 text-center font-semibold">Losses</th>
              <th className="py-2.5 px-4 text-center font-semibold">Total</th>
              <th className="py-2.5 px-4 text-center font-semibold">Winrate</th>
              <th className="py-2.5 px-4 text-right font-semibold">Total Lots</th>
              <th className="py-2.5 px-4 text-right font-semibold">Total Profit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/30 text-secondary">
            {symbols.length > 0 ? (
              symbols.map(s => {
                const isProfitable = s.totalProfit >= 0;

                return (
                  <tr key={s.symbol} className="hover:bg-surface-hover/50 transition">
                    <td className="py-3 px-4 font-bold text-primary">{s.symbol}</td>
                    <td className="py-3 px-4 text-center font-bold text-win">{s.wins}</td>
                    <td className="py-3 px-4 text-center font-bold text-loss">{s.losses}</td>
                    <td className="py-3 px-4 text-center font-bold text-primary">{s.total}</td>
                    <td className="py-3 px-4 text-center text-primary">{s.winRate.toFixed(1)}%</td>
                    <td className="py-3 px-4 text-right text-primary">{s.totalLots.toFixed(2)}</td>
                    <td className={`py-3 px-4 text-right font-bold ${
                      isProfitable ? 'text-win' : 'text-loss'
                    }`}>
                      {formatCurrency(s.totalProfit, curr, true)}
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={7} className="py-8 text-center text-muted">
                  No symbol performance data available.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
