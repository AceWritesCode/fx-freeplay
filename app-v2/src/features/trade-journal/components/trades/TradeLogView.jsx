import React, { useState } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { formatCurrency, formatDateTime, calculateTradeDuration, parseDateSafe } from '../../utils/tradeCalculations';
import { exportTradesToCSV } from '../../utils/csvParser';
import { Download, Trash2, Search, ArrowUpDown, ChevronDown, ChevronRight, Layers } from 'lucide-react';

export default function TradeLogView() {
  const { filteredTrades, activeAccount, clearActiveAccountTrades } = useTradeData();
  const curr = activeAccount.currency || 'USD';

  const [searchTerm, setSearchTerm] = useState('');
  const [sortField, setSortField] = useState('tradeNumber');
  const [sortOrder, setSortOrder] = useState('asc'); // 'asc' | 'desc'
  const [expandedPositions, setExpandedPositions] = useState(() => new Set());

  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder('desc');
    }
  };

  const toggleExpand = (posNum) => {
    setExpandedPositions(prev => {
      const next = new Set(prev);
      if (next.has(posNum)) {
        next.delete(posNum);
      } else {
        next.add(posNum);
      }
      return next;
    });
  };

  const toggleExpandAll = () => {
    const hasAnyCollapsed = filteredTrades.some(t => t.hasPartials && !expandedPositions.has(t.tradeNumber));
    if (hasAnyCollapsed) {
      const allWithPartials = new Set(filteredTrades.filter(t => t.hasPartials).map(t => t.tradeNumber));
      setExpandedPositions(allWithPartials);
    } else {
      setExpandedPositions(new Set());
    }
  };

  const searched = filteredTrades.filter(t => {
    if (!searchTerm) return true;
    const term = searchTerm.toLowerCase();
    const tradeNumStr = String(t.tradeNumber || '');

    // Check balance ops
    if (t.isBalanceOperation || t.Symbol === 'BALANCE') {
      return (
        'balance'.includes(term) ||
        'deposit'.includes(term) ||
        'withdrawal'.includes(term) ||
        (t.Type || '').toLowerCase().includes(term) ||
        tradeNumStr.toLowerCase().includes(term) ||
        String(t.Ticket || '').toLowerCase().includes(term) ||
        (t.Comment || '').toLowerCase().includes(term)
      );
    }
    
    // Check parent
    const matchParent = (
      (t.Symbol || '').toLowerCase().includes(term) ||
      `#${tradeNumStr}`.includes(term) ||
      tradeNumStr.includes(term) ||
      String(t.Ticket || '').toLowerCase().includes(term) ||
      (t.Type || '').toLowerCase().includes(term) ||
      (t.Comment || '').toLowerCase().includes(term)
    );
    if (matchParent) return true;

    // Check partials
    if (t.hasPartials && Array.isArray(t.partials)) {
      return t.partials.some(p => {
        const subNumStr = String(p.tradeNumber || '');
        return (
          `#${subNumStr}`.includes(term) ||
          subNumStr.includes(term) ||
          String(p.dealTicket || p.Ticket || '').toLowerCase().includes(term) ||
          (p.Comment || '').toLowerCase().includes(term)
        );
      });
    }

    return false;
  });

  const sortedTrades = [...searched].sort((a, b) => {
    let valA = a[sortField];
    let valB = b[sortField];

    if (sortField === 'tradeNumber') {
      const timeA = parseDateSafe(a.CloseTime || a.OpenTime).getTime();
      const timeB = parseDateSafe(b.CloseTime || b.OpenTime).getTime();
      if (timeA !== timeB) {
        return sortOrder === 'asc' ? timeA - timeB : timeB - timeA;
      }
      const numA = typeof a.tradeNumber === 'number' ? a.tradeNumber : (sortOrder === 'asc' ? -1 : 999999);
      const numB = typeof b.tradeNumber === 'number' ? b.tradeNumber : (sortOrder === 'asc' ? -1 : 999999);
      return sortOrder === 'asc' ? numA - numB : numB - numA;
    }

    if (sortField === 'Ticket') {
      return sortOrder === 'asc'
        ? String(a.Ticket || '').localeCompare(String(b.Ticket || ''))
        : String(b.Ticket || '').localeCompare(String(a.Ticket || ''));
    }

    if (sortField === 'GrossProfit') {
      const gA = parseFloat(a.Profit) || 0;
      const gB = parseFloat(b.Profit) || 0;
      return sortOrder === 'asc' ? gA - gB : gB - gA;
    }

    if (sortField === 'Profit') {
      const netA = (parseFloat(a.Profit) || 0) + (parseFloat(a.Commission) || 0) + (parseFloat(a.Swap) || 0);
      const netB = (parseFloat(b.Profit) || 0) + (parseFloat(b.Commission) || 0) + (parseFloat(b.Swap) || 0);
      return sortOrder === 'asc' ? netA - netB : netB - netA;
    }

    if (sortField === 'Lots') {
      return sortOrder === 'asc' ? (a.Lots || 0) - (b.Lots || 0) : (b.Lots || 0) - (a.Lots || 0);
    }

    if (sortField === 'duration') {
      const durA = parseDateSafe(a.CloseTime).getTime() - parseDateSafe(a.OpenTime).getTime();
      const durB = parseDateSafe(b.CloseTime).getTime() - parseDateSafe(b.OpenTime).getTime();
      return sortOrder === 'asc' ? durA - durB : durB - durA;
    }

    if (sortField === 'CloseTime' || sortField === 'OpenTime') {
      const timeA = parseDateSafe(a[sortField]).getTime();
      const timeB = parseDateSafe(b[sortField]).getTime();
      return sortOrder === 'asc' ? timeA - timeB : timeB - timeA;
    }

    return sortOrder === 'asc' ? String(valA).localeCompare(String(valB)) : String(valB).localeCompare(String(valA));
  });

  const hasAnyPartials = filteredTrades.some(t => t.hasPartials);

  // Flatten trades for export
  const handleExportCSV = () => {
    const dealsToExport = [];
    filteredTrades.forEach(t => {
      if (t.hasPartials && Array.isArray(t.partials)) {
        t.partials.forEach(p => dealsToExport.push(p));
      } else {
        dealsToExport.push(t);
      }
    });
    exportTradesToCSV(dealsToExport, `${activeAccount.name || 'Account'}_Trades.csv`);
  };

  return (
    <div className="bento-card p-5 space-y-4 animate-in fade-in duration-200">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-primary">Trade Execution Log</h2>
          <p className="text-[11px] text-muted">Chronological closed positions with scale-out sub-serials, gross P&L, duration, and friction drag</p>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Expand/Collapse All Partials Toggle */}
          {hasAnyPartials && (
            <button
              onClick={toggleExpandAll}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-surface hover:bg-surface-hover border border-border rounded-md text-xs text-secondary hover:text-primary transition"
              title="Expand/Collapse all partial exits"
            >
              <Layers size={13} className="text-accent" />
              <span className="hidden sm:inline">
                {filteredTrades.some(t => t.hasPartials && !expandedPositions.has(t.tradeNumber)) ? 'Expand All' : 'Collapse All'}
              </span>
            </button>
          )}

          {/* Search Box */}
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-2.5 text-muted pointer-events-none" />
            <input
              type="text"
              placeholder="Search ticket, symbol, #1 or #3.1..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="bg-surface-inset border border-border rounded-md pl-8 pr-3 py-1.5 text-xs text-primary focus:outline-none focus:border-accent w-48 sm:w-60"
            />
          </div>

          {/* Export CSV */}
          <button
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-surface hover:bg-surface-hover border border-border rounded-md text-xs text-secondary hover:text-primary transition"
          >
            <Download size={13} />
            <span className="hidden sm:inline">Export</span>
          </button>

          {/* Clear Log */}
          <button
            onClick={() => {
              if (confirm('Clear all trades in this account?')) {
                clearActiveAccountTrades();
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-surface hover:bg-loss-muted border border-border hover:border-loss-border rounded-md text-xs text-muted hover:text-loss transition"
          >
            <Trash2 size={13} />
            <span className="hidden sm:inline">Clear</span>
          </button>
        </div>
      </div>

      {/* Trades Table */}
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-left text-xs font-mono">
          <thead className="bg-surface-inset text-muted border-b border-border text-[11px] uppercase tracking-wider">
            <tr>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('tradeNumber')}>
                <div className="flex items-center gap-1"># <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('Ticket')}>
                <div className="flex items-center gap-1">Ticket <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('Symbol')}>
                <div className="flex items-center gap-1">Symbol <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3">Type</th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('Lots')}>
                <div className="flex items-center gap-1">Lots <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('OpenTime')}>
                <div className="flex items-center gap-1">Open Time <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('CloseTime')}>
                <div className="flex items-center gap-1">Close Time <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 cursor-pointer" onClick={() => handleSort('duration')}>
                <div className="flex items-center gap-1">Duration <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 text-right">Price (In / Out)</th>
              <th className="py-2.5 px-3 text-right cursor-pointer" onClick={() => handleSort('GrossProfit')}>
                <div className="flex items-center justify-end gap-1">P&L <ArrowUpDown size={10} /></div>
              </th>
              <th className="py-2.5 px-3 text-right">Comm + Swap</th>
              <th className="py-2.5 px-3 text-right cursor-pointer" onClick={() => handleSort('Profit')}>
                <div className="flex items-center justify-end gap-1">Net P&L <ArrowUpDown size={10} /></div>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/40 text-secondary">
            {sortedTrades.length > 0 ? (
              sortedTrades.map((t, idx) => {
                const profit = parseFloat(t.Profit) || 0;
                const comm = parseFloat(t.Commission) || 0;
                const swap = parseFloat(t.Swap) || 0;
                const net = profit + comm + swap;
                const isBuy = (t.Type || '').toUpperCase() === 'BUY';
                const isExpanded = expandedPositions.has(t.tradeNumber) || (searchTerm && searchTerm.length > 1);

                // Balance Operation Row (Deposit / Withdrawal)
                if (t.isBalanceOperation || t.Symbol === 'BALANCE') {
                  const isDeposit = (t.Type || '').toUpperCase() === 'DEPOSIT' || profit >= 0;
                  return (
                    <tr key={`bal-${t.Ticket || t.CloseTime || idx}`} className={`bg-surface-inset/30 hover:bg-surface-hover/40 transition border-l-2 ${
                      isDeposit ? 'border-win/70' : 'border-white/60'
                    }`}>
                      <td className="py-2.5 px-3">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold font-mono ${
                          isDeposit ? 'bg-win-muted text-win border border-win-border' : 'bg-surface-inset text-primary border border-border'
                        }`}>
                          {isDeposit ? 'DEP' : 'W/D'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-muted text-[11px] font-mono">
                        {t.Ticket || t.DealTicket || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-muted font-medium text-[11px] tracking-wide">
                        BALANCE
                      </td>
                      <td className="py-2.5 px-3">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          isDeposit ? 'bg-win-muted text-win border border-win-border' : 'bg-surface-inset text-primary border border-border'
                        }`}>
                          {t.Type || (isDeposit ? 'DEPOSIT' : 'WITHDRAWAL')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-muted">-</td>
                      <td className="py-2.5 px-3 text-muted text-[11px] whitespace-nowrap">
                        {formatDateTime(t.OpenTime || t.CloseTime)}
                      </td>
                      <td className="py-2.5 px-3 text-muted text-[11px] whitespace-nowrap">
                        {formatDateTime(t.CloseTime || t.OpenTime)}
                      </td>
                      <td className="py-2.5 px-3 text-muted text-[11px]">-</td>
                      <td className="py-2.5 px-3 text-right text-muted text-[11px]">-</td>
                      <td className={`py-2.5 px-3 text-right font-medium text-xs whitespace-nowrap ${isDeposit ? 'text-win' : 'text-primary'}`}>
                        {formatCurrency(profit, curr, true)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-muted text-[11px]">-</td>
                      <td className={`py-2.5 px-3 text-right font-bold text-xs whitespace-nowrap ${isDeposit ? 'text-win' : 'text-primary'}`}>
                        {formatCurrency(profit, curr, true)}
                      </td>
                    </tr>
                  );
                }

                return (
                  <React.Fragment key={`pos-${t.tradeNumber}-${t.Ticket}`}>
                    {/* Master Position Row */}
                    <tr className="hover:bg-surface-hover/50 transition">
                      <td className="py-2.5 px-3 text-primary font-bold">
                        <div className="flex items-center gap-1.5">
                          {t.hasPartials ? (
                            <button
                              onClick={() => toggleExpand(t.tradeNumber)}
                              className="p-0.5 hover:bg-surface-hover rounded text-muted hover:text-accent transition"
                              title={isExpanded ? 'Collapse partial exits' : 'Expand partial exits'}
                            >
                              {isExpanded ? <ChevronDown size={13} className="text-accent" /> : <ChevronRight size={13} />}
                            </button>
                          ) : (
                            <span className="w-3.5 inline-block" />
                          )}
                          <span>#{t.tradeNumber}</span>
                          {t.hasPartials && (
                            <span
                              onClick={() => toggleExpand(t.tradeNumber)}
                              className="cursor-pointer px-1.5 py-0.2 rounded-full text-[9px] bg-accent/15 text-accent border border-accent/30 font-sans font-medium"
                              title="Click to toggle partial exits"
                            >
                              {t.partialCount} exits
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-secondary text-[11px] font-mono">
                        {t.Ticket || '-'}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-primary">{t.Symbol}</td>
                      <td className="py-2.5 px-3">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          isBuy ? 'bg-win-muted text-win border border-win-border' : 'bg-loss-muted text-loss border border-loss-border'
                        }`}>
                          {t.Type}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-primary">{Number(t.Lots || 0).toFixed(2)}</td>
                      <td className="py-2.5 px-3 text-muted text-[11px] whitespace-nowrap">
                        {formatDateTime(t.OpenTime)}
                      </td>
                      <td className="py-2.5 px-3 text-muted text-[11px] whitespace-nowrap">
                        {formatDateTime(t.CloseTime)}
                      </td>
                      <td className="py-2.5 px-3 text-secondary text-[11px] whitespace-nowrap">
                        {calculateTradeDuration(t.OpenTime, t.CloseTime)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[11px] font-medium whitespace-nowrap">
                        <span>{t.OpenPrice}</span>
                        <span className="text-muted mx-1">→</span>
                        <span className="text-primary">{t.ClosePrice}</span>
                      </td>
                      <td className={`py-2.5 px-3 text-right font-medium text-xs whitespace-nowrap ${profit >= 0 ? 'text-win' : 'text-loss'}`}>
                        {formatCurrency(profit, curr, true)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-amber text-[11px] whitespace-nowrap">
                        {formatCurrency(comm + swap, curr)}
                      </td>
                      <td className={`py-2.5 px-3 text-right font-bold text-xs whitespace-nowrap ${net >= 0 ? 'text-win' : 'text-loss'}`}>
                        {formatCurrency(net, curr, true)}
                      </td>
                    </tr>

                    {/* Sub-Rows for Partial Exits (Scale-outs: 3.1, 3.2, etc.) */}
                    {t.hasPartials && isExpanded && t.partials?.map((p) => {
                      const pProfit = parseFloat(p.Profit) || 0;
                      const pComm = parseFloat(p.Commission) || 0;
                      const pSwap = parseFloat(p.Swap) || 0;
                      const pNet = pProfit + pComm + pSwap;

                      return (
                        <tr
                          key={`deal-${p.tradeNumber}-${p.dealTicket || p.Ticket}`}
                          className="bg-surface-inset/50 hover:bg-surface-hover/60 transition text-[11px] border-l-2 border-accent/60"
                        >
                          <td className="py-2 px-3 pl-8 text-accent font-semibold">
                            <span className="text-muted mr-1">↳</span>
                            #{p.tradeNumber}
                          </td>
                          <td className="py-2 px-3 text-muted font-mono">
                            {p.dealTicket || p.Ticket || '-'}
                          </td>
                          <td className="py-2 px-3 text-muted">{p.Symbol}</td>
                          <td className="py-2 px-3">
                            <span className="text-[10px] text-muted font-mono">{p.Type}</span>
                          </td>
                          <td className="py-2 px-3 text-secondary">{Number(p.Lots || 0).toFixed(2)}</td>
                          <td className="py-2 px-3 text-muted whitespace-nowrap">{formatDateTime(p.OpenTime)}</td>
                          <td className="py-2 px-3 text-muted whitespace-nowrap">{formatDateTime(p.CloseTime)}</td>
                          <td className="py-2 px-3 text-muted whitespace-nowrap">{calculateTradeDuration(p.OpenTime, p.CloseTime)}</td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            <span className="text-muted">{p.OpenPrice}</span>
                            <span className="text-muted mx-1">→</span>
                            <span className="text-secondary">{p.ClosePrice}</span>
                          </td>
                          <td className={`py-2 px-3 text-right font-medium whitespace-nowrap ${pProfit >= 0 ? 'text-win' : 'text-loss'}`}>
                            {formatCurrency(pProfit, curr, true)}
                          </td>
                          <td className="py-2 px-3 text-right text-amber/80 whitespace-nowrap">
                            {formatCurrency(pComm + pSwap, curr)}
                          </td>
                          <td className={`py-2 px-3 text-right font-semibold whitespace-nowrap ${pNet >= 0 ? 'text-win' : 'text-loss'}`}>
                            {formatCurrency(pNet, curr, true)}
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })
            ) : (
              <tr>
                <td colSpan={12} className="py-8 text-center text-muted">
                  No trades matched current filter criteria.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

