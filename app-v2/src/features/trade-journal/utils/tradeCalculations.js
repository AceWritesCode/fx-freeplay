/**
 * Pure institutional quantitative trading calculation utilities
 */

export function parseDateSafe(str) {
  if (!str) return new Date();
  if (str instanceof Date) return str;
  // Handles MT5 format "YYYY.MM.DD HH:MM:SS" or ISO "YYYY-MM-DD HH:MM:SS"
  const normalized = String(str).trim().replace(/^(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3');
  const d = new Date(normalized);
  return isNaN(d.getTime()) ? new Date() : d;
}

export function formatCurrency(val, currency = 'USD', showSign = false) {
  const num = Number(val) || 0;
  const isNeg = num < 0;
  const absFormatted = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const sign = isNeg ? '-' : (showSign && num > 0 ? '+' : '');
  return `${sign}${absFormatted} ${currency}`;
}

export function formatPercent(val, showSign = true) {
  const num = Number(val) || 0;
  const sign = num > 0 && showSign ? '+' : '';
  return `${sign}${num.toFixed(2)}%`;
}

/**
 * Universal date-time formatter: "1 Jan 2026 10 : 56 : 15 PM"
 */
export function formatDateTime(dateInput) {
  if (!dateInput) return '-';
  const d = parseDateSafe(dateInput);
  if (isNaN(d.getTime())) return String(dateInput);

  const day = d.getDate();
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[d.getMonth()];
  const year = d.getFullYear();

  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;

  return `${day} ${month} ${year} ${hours} : ${minutes} : ${seconds} ${ampm}`;
}

/**
 * Precise trade hold duration formatter: "1 day 5 hours 4 min 5 sec"
 */
export function calculateTradeDuration(openTime, closeTime) {
  if (!openTime || !closeTime) return '-';
  const openD = parseDateSafe(openTime);
  const closeD = parseDateSafe(closeTime);
  const diffMs = closeD.getTime() - openD.getTime();
  if (diffMs < 0 || isNaN(diffMs)) return '0 sec';

  const totalSecs = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSecs / 86400);
  const hours = Math.floor((totalSecs % 86400) / 3600);
  const minutes = Math.floor((totalSecs % 3600) / 60);
  const seconds = totalSecs % 60;

  const parts = [];
  if (days > 0) parts.push(`${days} day${days > 1 ? 's' : ''}`);
  if (hours > 0) parts.push(`${hours} hour${hours > 1 ? 's' : ''}`);
  if (minutes > 0) parts.push(`${minutes} min`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} sec`);

  return parts.join(' ');
}

export function formatHoldDuration(seconds) {
  if (!seconds || seconds <= 0 || isNaN(seconds)) return '0m';
  const mins = Math.floor(seconds / 60);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    const remHours = hours % 24;
    return `${days}d ${remHours}h`;
  }
  if (hours > 0) {
    const remMins = mins % 60;
    return `${hours}h ${remMins}m`;
  }
  return `${mins}m`;
}

/**
 * Helper to identify pure trading positions and strictly exclude balance operations (deposits, withdrawals)
 */
export function isPureTrade(t) {
  if (!t) return false;
  if (t.isBalanceOperation) return false;
  const sym = (t.Symbol || '').toUpperCase();
  if (sym === 'BALANCE') return false;
  const type = (t.Type || '').toUpperCase();
  if (type === 'DEPOSIT' || type === 'WITHDRAWAL') return false;
  return true;
}

/**
 * Groups raw execution deals into institutional parent positions.
 * Handles partial closes/scale-outs cleanly:
 * - Deals sharing PositionId or Ticket (or Symbol + Type + OpenTime + OpenPrice) are combined into 1 position.
 * - Parent positions are numbered consecutively #1, #2, #3, ... strictly starting from 1 with NO jumps.
 * - Scale-outs/partials inside position N are numbered #N.1, #N.2, #N.3, ... sorted by CloseTime ascending.
 * - Aggregates Lots, Gross Profit, Commission, Swap, Net P&L, and volume-weighted average ClosePrice.
 */
export function groupTradesIntoPositions(rawTrades = []) {
  if (!Array.isArray(rawTrades) || rawTrades.length === 0) return [];

  // If already grouped positions, return as is
  if (rawTrades.some(t => Array.isArray(t?.partials))) {
    return rawTrades;
  }

  // Separate trading deals and balance operations
  const tradingDeals = [];
  const balanceOps = [];

  rawTrades.forEach(t => {
    if (t.isBalanceOperation || (t.Symbol || '').toUpperCase() === 'BALANCE' || t.Type === 'DEPOSIT' || t.Type === 'WITHDRAWAL') {
      const profitVal = parseFloat(t.Profit) || 0;
      const opType = (t.Type || (profitVal >= 0 ? 'DEPOSIT' : 'WITHDRAWAL')).toUpperCase();
      balanceOps.push({
        ...t,
        Symbol: 'BALANCE',
        Type: opType,
        isBalanceOperation: true,
        tradeNumber: opType === 'WITHDRAWAL' ? 'W/D' : 'DEP',
        hasPartials: false,
        Lots: 0,
        Commission: 0,
        Swap: 0,
        Profit: profitVal,
        NetPnL: profitVal
      });
    } else {
      tradingDeals.push(t);
    }
  });

  // Group raw deals by position key
  const groups = new Map();

  tradingDeals.forEach((t, origIdx) => {
    let key;
    if (t.PositionId) {
      key = `pos_${t.PositionId}`;
    } else if (t.Ticket && tradingDeals.filter(other => String(other.Ticket) === String(t.Ticket)).length > 1) {
      key = `ticket_${t.Ticket}`;
    } else {
      const sym = (t.Symbol || '').toUpperCase().trim();
      const type = (t.Type || '').toUpperCase().trim();
      const openTime = t.OpenTime || '';
      const openPrice = Number(t.OpenPrice || 0).toFixed(5);
      key = `sig_${sym}_${type}_${openTime}_${openPrice}`;
    }

    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push({ ...t, _origIdx: origIdx });
  });

  // Sort groups chronologically by OpenTime ascending (first placed position = Position 1)
  const groupList = Array.from(groups.values()).map(deals => {
    // Sort deals inside the position by CloseTime ascending
    deals.sort((a, b) => {
      const timeA = parseDateSafe(a.CloseTime || a.OpenTime).getTime();
      const timeB = parseDateSafe(b.CloseTime || b.OpenTime).getTime();
      if (timeA !== timeB) return timeA - timeB;
      return (a._origIdx || 0) - (b._origIdx || 0);
    });

    const firstDeal = deals[0];
    const openTimeMs = parseDateSafe(firstDeal.OpenTime || firstDeal.CloseTime).getTime();
    return {
      openTimeMs,
      deals
    };
  });

  // Sort parent positions ascending by OpenTime
  groupList.sort((a, b) => {
    if (a.openTimeMs !== b.openTimeMs) return a.openTimeMs - b.openTimeMs;
    const ticketA = String(a.deals[0]?.Ticket || '');
    const ticketB = String(b.deals[0]?.Ticket || '');
    return ticketA.localeCompare(ticketB);
  });

  // Construct consolidated positions with consecutive serial numbers starting strictly from 1
  const positions = groupList.map((g, idx) => {
    const posNum = idx + 1; // 1, 2, 3, 4, ... strictly sequential starting from 1 with NO jumps
    const deals = g.deals;
    const hasPartials = deals.length > 1;

    let totalLots = 0;
    let totalGrossProfit = 0;
    let totalComm = 0;
    let totalSwap = 0;
    let weightedClosePriceSum = 0;

    deals.forEach((d, dealIdx) => {
      const lots = parseFloat(d.Lots) || 0;
      const profit = parseFloat(d.Profit) || 0;
      const comm = parseFloat(d.Commission) || 0;
      const swap = parseFloat(d.Swap) || 0;
      const closePrice = parseFloat(d.ClosePrice) || 0;

      totalLots += lots;
      totalGrossProfit += profit;
      totalComm += comm;
      totalSwap += swap;
      weightedClosePriceSum += (closePrice * lots);

      // Assign sub-serial number
      d.parentTradeNumber = posNum;
      d.subSerial = dealIdx + 1;
      d.tradeNumber = hasPartials ? `${posNum}.${dealIdx + 1}` : posNum;
      d.dealTicket = d.DealTicket || d.Ticket || `${posNum}.${dealIdx + 1}`;
    });

    totalLots = Math.round(totalLots * 100) / 100;
    totalGrossProfit = Math.round(totalGrossProfit * 100) / 100;
    totalComm = Math.round(totalComm * 100) / 100;
    totalSwap = Math.round(totalSwap * 100) / 100;
    const netPnL = Math.round((totalGrossProfit + totalComm + totalSwap) * 100) / 100;

    const avgClosePrice = totalLots > 0
      ? (weightedClosePriceSum / totalLots)
      : parseFloat(deals[deals.length - 1].ClosePrice || 0);

    const firstDeal = deals[0];
    const lastDeal = deals[deals.length - 1];
    const posTicket = firstDeal.Ticket || `P-${posNum}`;

    return {
      tradeNumber: posNum,
      Ticket: posTicket,
      PositionId: firstDeal.PositionId || posTicket,
      Symbol: firstDeal.Symbol,
      Type: firstDeal.Type,
      Lots: totalLots,
      OpenTime: firstDeal.OpenTime,
      CloseTime: lastDeal.CloseTime, // Final closing time
      OpenPrice: firstDeal.OpenPrice,
      ClosePrice: Number(avgClosePrice.toFixed(5)),
      SL: firstDeal.SL || 0,
      TP: firstDeal.TP || 0,
      Profit: totalGrossProfit,
      Commission: totalComm,
      Swap: totalSwap,
      NetPnL: netPnL,
      Comment: firstDeal.Comment || lastDeal.Comment || '',
      hasPartials,
      partialCount: deals.length,
      partials: deals,
      isBalanceOperation: false
    };
  });

  // Combine trading positions and balance operations, maintaining chronological timeline
  const combined = [...positions, ...balanceOps].sort((a, b) => {
    const timeA = parseDateSafe(a.CloseTime || a.OpenTime).getTime();
    const timeB = parseDateSafe(b.CloseTime || b.OpenTime).getTime();
    return timeA - timeB;
  });

  return combined;
}

/**
 * Calculates complete institutional metrics from trade array and starting balance
 */
export function calculateAccountMetrics(trades = [], initialBalance = 10000) {
  if (!trades || trades.length === 0) {
    return {
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      breakevenTrades: 0,
      winRate: 0,
      lossRate: 0,
      netPnL: 0,
      returnPct: 0,
      grossProfit: 0,
      grossLoss: 0,
      profitFactor: 0,
      avgWin: 0,
      avgLoss: 0,
      winLossRatio: 0,
      expectancy: 0,
      breakevenWinRate: 50,
      breakevenDelta: -50,
      breakevenPctToBreakEven: 50,
      maxDrawdownValue: 0,
      maxDrawdownPct: 0,
      absoluteDrawdown: 0,
      relativeDrawdownPct: 0,
      relativeDrawdownValue: 0,
      longPositionsCount: 0,
      longPositionsWon: 0,
      longWinRate: 0,
      shortPositionsCount: 0,
      shortPositionsWon: 0,
      shortWinRate: 0,
      profitTradesPct: 0,
      lossTradesPct: 0,
      maxConsecutiveWinsCount: 0,
      maxConsecutiveWinsProfit: 0,
      maximalConsecutiveProfit: 0,
      maximalConsecutiveProfitCount: 0,
      maxConsecutiveLossesCount: 0,
      maxConsecutiveLossesLoss: 0,
      maximalConsecutiveLoss: 0,
      maximalConsecutiveLossCount: 0,
      avgConsecutiveWins: 0,
      avgConsecutiveLosses: 0,
      currentDrawdownValue: 0,
      currentDrawdownPct: 0,
      isAtMaxDrawdown: false,
      sharpeRatio: 0,
      sortinoRatio: 0,
      currentBalance: initialBalance,
      currentEquity: initialBalance,
      deposits: 0,
      withdrawals: 0,
      avgHoldSeconds: 0,
      avgHoldFormatted: '0m',
      totalVolume: 0,
      totalCommissions: 0,
      totalSwaps: 0,
      daysStreak: { current: 0, currentType: 'none', best: 0, worst: 0, sequence: [] },
      tradesStreak: { current: 0, currentType: 'none', best: 0, worst: 0, sequence: [] },
      balanceCurve: [],
      profitCurve: [],
      dailyMap: {},
      symbolBreakdown: []
    };
  }

  // Ensure positions are consolidated so statistical metrics evaluate true positions
  const positions = trades.some(t => Array.isArray(t?.partials))
    ? trades
    : groupTradesIntoPositions(trades);

  // Separate trading positions and balance operations
  const tradingPositions = positions.filter(p => !p.isBalanceOperation && (p.Symbol || '').toUpperCase() !== 'BALANCE');
  const balanceOperations = positions.filter(p => p.isBalanceOperation || (p.Symbol || '').toUpperCase() === 'BALANCE');

  let depositsTotal = 0;
  let withdrawalsTotal = 0;
  balanceOperations.forEach(b => {
    const val = parseFloat(b.Profit) || 0;
    if (val > 0) depositsTotal += val;
    else withdrawalsTotal += Math.abs(val);
  });

  // Sort positions and balance operations chronologically by CloseTime / OpenTime
  const sorted = [...positions].sort((a, b) => {
    const timeA = parseDateSafe(a.CloseTime || a.OpenTime).getTime();
    const timeB = parseDateSafe(b.CloseTime || b.OpenTime).getTime();
    return timeA - timeB;
  });

  const firstRec = sorted[0];
  const isFirstDeposit = firstRec && (firstRec.isBalanceOperation || (firstRec.Symbol || '').toUpperCase() === 'BALANCE') && (parseFloat(firstRec.Profit) > 0);

  // If the very first record is an initial funding deposit, it establishes the opening baseline balance.
  // We avoid double-counting by setting the baseline to that initial deposit amount.
  // Otherwise, use the passed initialBalance (e.g. for accounts where earlier history was pruned).
  const baselineBalance = isFirstDeposit ? (parseFloat(firstRec.Profit) || 0) : (initialBalance || 10000);
  let runningBalance = baselineBalance;
  let runningProfit = 0;
  let peakBalance = baselineBalance;
  let minBalance = baselineBalance;
  let maxDrawdownValue = 0;
  let maxDrawdownPct = 0;

  let longTradesCount = 0;
  let longTradesWon = 0;
  let shortTradesCount = 0;
  let shortTradesWon = 0;

  let curWinStreakCount = 0;
  let curWinStreakProfit = 0;
  let curLossStreakCount = 0;
  let curLossStreakLoss = 0;
  const winStreaks = [];
  const lossStreaks = [];

  let grossProfit = 0;
  let grossLoss = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let breakevenTrades = 0;
  let totalCommissions = 0;
  let totalSwaps = 0;
  let totalVolume = 0;
  let totalHoldSeconds = 0;
  let validHoldCount = 0;

  const balanceCurve = [{
    time: parseDateSafe(firstRec?.OpenTime || firstRec?.CloseTime || new Date()),
    balance: Math.round(runningBalance * 100) / 100,
    profit: 0,
    tradeIndex: 0,
    isBalanceOperation: !!isFirstDeposit,
    type: isFirstDeposit ? (firstRec.Type || 'DEPOSIT') : undefined,
    amount: isFirstDeposit ? baselineBalance : undefined,
    symbol: isFirstDeposit ? 'BALANCE' : undefined
  }];

  const symbolMap = {};
  const dailyPnLMap = {};

  // Trades streak tracking
  let currentTradeStreak = 0;
  let currentTradeStreakType = 'none'; // 'win' or 'loss'
  let bestTradeWinStreak = 0;
  let worstTradeLossStreak = 0;

  let tempWinStreak = 0;
  let tempLossStreak = 0;

  const returnSeries = [];
  const tradeSequence = [];

  sorted.forEach((t, idx) => {
    // If this is the initial funding deposit at index 0, it already seeded Point 0
    if (idx === 0 && isFirstDeposit) {
      return;
    }

    // Subsequent balance operations (top-up deposits or withdrawals)
    if (t.isBalanceOperation || (t.Symbol || '').toUpperCase() === 'BALANCE') {
      const amount = parseFloat(t.Profit) || 0;
      runningBalance += amount;
      if (runningBalance > peakBalance) peakBalance = runningBalance;
      if (runningBalance < minBalance) minBalance = runningBalance;
      const ddVal = peakBalance - runningBalance;
      const ddPct = peakBalance > 0 ? (ddVal / peakBalance) * 100 : 0;
      if (ddVal > maxDrawdownValue) maxDrawdownValue = ddVal;
      if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

      balanceCurve.push({
        time: parseDateSafe(t.CloseTime || t.OpenTime),
        balance: Math.round(runningBalance * 100) / 100,
        profit: Math.round(runningProfit * 100) / 100,
        netTrade: 0,
        isBalanceOperation: true,
        type: t.Type,
        amount,
        symbol: 'BALANCE',
        tradeIndex: idx + 1
      });
      return;
    }

    const profit = parseFloat(t.Profit) || 0;
    const comm = parseFloat(t.Commission) || 0;
    const swap = parseFloat(t.Swap) || 0;
    const net = profit + comm + swap;
    const lots = parseFloat(t.Lots) || 0;

    tradeSequence.push({
      symbol: t.Symbol || 'TRADE',
      netPnL: net,
      isWin: net > 0.0001,
      isLoss: net < -0.0001,
      isBreakeven: Math.abs(net) <= 0.0001,
      time: t.CloseTime || t.OpenTime
    });

    totalVolume += lots;
    totalCommissions += comm;
    totalSwaps += swap;

    // Long vs Short positions tracking
    const rawType = (t.Type || '').toUpperCase().trim();
    const isBuy = rawType === 'BUY' || rawType === '0';
    const isSell = rawType === 'SELL' || rawType === '1';

    if (isBuy) {
      longTradesCount++;
      if (net > 0.0001) longTradesWon++;
    } else if (isSell) {
      shortTradesCount++;
      if (net > 0.0001) shortTradesWon++;
    }

    if (net > 0.0001) {
      grossProfit += net;
      winningTrades++;
      tempWinStreak++;
      tempLossStreak = 0;
      if (tempWinStreak > bestTradeWinStreak) bestTradeWinStreak = tempWinStreak;
      currentTradeStreak = tempWinStreak;
      currentTradeStreakType = 'win';

      if (curLossStreakCount > 0) {
        lossStreaks.push({ count: curLossStreakCount, loss: curLossStreakLoss });
        curLossStreakCount = 0;
        curLossStreakLoss = 0;
      }
      curWinStreakCount++;
      curWinStreakProfit += net;
    } else if (net < -0.0001) {
      grossLoss += Math.abs(net);
      losingTrades++;
      tempLossStreak++;
      tempWinStreak = 0;
      if (tempLossStreak > worstTradeLossStreak) worstTradeLossStreak = tempLossStreak;
      currentTradeStreak = tempLossStreak;
      currentTradeStreakType = 'loss';

      if (curWinStreakCount > 0) {
        winStreaks.push({ count: curWinStreakCount, profit: curWinStreakProfit });
        curWinStreakCount = 0;
        curWinStreakProfit = 0;
      }
      curLossStreakCount++;
      curLossStreakLoss += Math.abs(net);
    } else {
      breakevenTrades++;
      tempWinStreak = 0;
      tempLossStreak = 0;

      if (curWinStreakCount > 0) {
        winStreaks.push({ count: curWinStreakCount, profit: curWinStreakProfit });
        curWinStreakCount = 0;
        curWinStreakProfit = 0;
      }
      if (curLossStreakCount > 0) {
        lossStreaks.push({ count: curLossStreakCount, loss: curLossStreakLoss });
        curLossStreakCount = 0;
        curLossStreakLoss = 0;
      }
    }

    // Hold duration
    if (t.OpenTime && t.CloseTime) {
      const openD = parseDateSafe(t.OpenTime);
      const closeD = parseDateSafe(t.CloseTime);
      const diffSec = (closeD.getTime() - openD.getTime()) / 1000;
      if (diffSec > 0) {
        totalHoldSeconds += diffSec;
        validHoldCount++;
      }
    }

    // Return series for Sharpe / Sortino
    const tradeReturn = runningBalance > 0 ? net / runningBalance : 0;
    returnSeries.push(tradeReturn);

    // Update balances
    runningProfit += net;
    runningBalance += net;

    // Peak & Drawdowns
    if (runningBalance > peakBalance) {
      peakBalance = runningBalance;
    }
    if (runningBalance < minBalance) {
      minBalance = runningBalance;
    }
    const ddValue = peakBalance - runningBalance;
    const ddPct = peakBalance > 0 ? (ddValue / peakBalance) * 100 : 0;
    if (ddValue > maxDrawdownValue) maxDrawdownValue = ddValue;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    // Curves
    balanceCurve.push({
      time: parseDateSafe(t.CloseTime || t.OpenTime),
      balance: Math.round(runningBalance * 100) / 100,
      profit: Math.round(runningProfit * 100) / 100,
      netTrade: net,
      symbol: t.Symbol,
      tradeIndex: idx + 1
    });

    // Symbols breakdown
    const sym = t.Symbol || 'UNKNOWN';
    if (!symbolMap[sym]) {
      symbolMap[sym] = { symbol: sym, count: 0, netPnL: 0, wins: 0, volume: 0 };
    }
    symbolMap[sym].count += 1;
    symbolMap[sym].netPnL += net;
    symbolMap[sym].volume += lots;
    if (net > 0) symbolMap[sym].wins += 1;

    // Daily grouping
    const closeDate = parseDateSafe(t.CloseTime || t.OpenTime);
    const dateKey = `${closeDate.getFullYear()}-${String(closeDate.getMonth() + 1).padStart(2, '0')}-${String(closeDate.getDate()).padStart(2, '0')}`;
    if (!dailyPnLMap[dateKey]) {
      dailyPnLMap[dateKey] = {
        dateStr: dateKey,
        date: closeDate,
        netPnL: 0,
        tradesCount: 0,
        wins: 0,
        losses: 0,
        trades: []
      };
    }
    dailyPnLMap[dateKey].netPnL += net;
    dailyPnLMap[dateKey].tradesCount += 1;
    if (net > 0) dailyPnLMap[dateKey].wins += 1;
    else if (net < 0) dailyPnLMap[dateKey].losses += 1;
    dailyPnLMap[dateKey].trades.push(t);
  });

  const totalTrades = tradingPositions.length;
  const netPnL = runningProfit;
  const returnPct = baselineBalance > 0 ? (netPnL / baselineBalance) * 100 : 0;
  const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
  const lossRate = totalTrades > 0 ? (losingTrades / totalTrades) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99.99 : 0);

  const avgWin = winningTrades > 0 ? grossProfit / winningTrades : 0;
  const avgLoss = losingTrades > 0 ? grossLoss / losingTrades : 0;
  const winLossRatio = avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? 99.99 : 0);

  const expectancy = totalTrades > 0
    ? ((winningTrades / totalTrades) * avgWin) - ((losingTrades / totalTrades) * avgLoss)
    : 0;

  // Breakeven winrate calculation: BE % = Avg Loss / (Avg Win + Avg Loss) * 100
  let breakevenWinRate = 50;
  if (avgWin + avgLoss > 0) {
    breakevenWinRate = (avgLoss / (avgWin + avgLoss)) * 100;
  }
  const breakevenDelta = winRate - breakevenWinRate; // e.g. -12.2 pts under breakeven
  const breakevenPctToBreakEven = breakevenWinRate;

  // Current drawdown
  const currentDrawdownValue = peakBalance - runningBalance;
  const currentDrawdownPct = peakBalance > 0 ? (currentDrawdownValue / peakBalance) * 100 : 0;
  const isAtMaxDrawdown = maxDrawdownValue > 0 && Math.abs(currentDrawdownValue - maxDrawdownValue) < 0.01;

  // Average hold time
  const avgHoldSeconds = validHoldCount > 0 ? totalHoldSeconds / validHoldCount : 0;
  const avgHoldFormatted = formatHoldDuration(avgHoldSeconds);

  // Daily Streak tracking
  const sortedDates = Object.keys(dailyPnLMap).sort();
  let bestDayWinStreak = 0;
  let worstDayLossStreak = 0;
  let tempDayWinStreak = 0;
  let tempDayLossStreak = 0;
  let currentDayStreak = 0;
  let currentDayStreakType = 'none';
  const daySequence = [];

  sortedDates.forEach(k => {
    const day = dailyPnLMap[k];
    daySequence.push({
      dateStr: k,
      netPnL: day.netPnL,
      isWin: day.netPnL > 0.0001,
      isLoss: day.netPnL < -0.0001,
      isBreakeven: Math.abs(day.netPnL) <= 0.0001,
      tradesCount: day.tradesCount
    });

    if (day.netPnL > 0.0001) {
      tempDayWinStreak++;
      tempDayLossStreak = 0;
      if (tempDayWinStreak > bestDayWinStreak) bestDayWinStreak = tempDayWinStreak;
      currentDayStreak = tempDayWinStreak;
      currentDayStreakType = 'win';
    } else if (day.netPnL < -0.0001) {
      tempDayLossStreak++;
      tempDayWinStreak = 0;
      if (tempDayLossStreak > worstDayLossStreak) worstDayLossStreak = tempDayLossStreak;
      currentDayStreak = tempDayLossStreak;
      currentDayStreakType = 'loss';
    } else {
      tempDayWinStreak = 0;
      tempDayLossStreak = 0;
    }
  });

  // Sharpe & Sortino (annualized with 252 factor)
  let sharpeRatio = 0;
  let sortinoRatio = 0;
  if (returnSeries.length > 1) {
    const meanReturn = returnSeries.reduce((s, r) => s + r, 0) / returnSeries.length;
    const variance = returnSeries.reduce((s, r) => s + Math.pow(r - meanReturn, 2), 0) / (returnSeries.length - 1);
    const stdDev = Math.sqrt(variance);

    const downsideDiffs = returnSeries.filter(r => r < 0).map(r => Math.pow(r, 2));
    const downsideVariance = downsideDiffs.length > 0
      ? downsideDiffs.reduce((s, d) => s + d, 0) / returnSeries.length
      : 0;
    const downsideStdDev = Math.sqrt(downsideVariance);

    const annualFactor = Math.sqrt(252);
    if (stdDev > 0) sharpeRatio = (meanReturn / stdDev) * annualFactor;
    if (downsideStdDev > 0) sortinoRatio = (meanReturn / downsideStdDev) * annualFactor;
  }

  // Symbol Breakdown array
  const symbolBreakdown = Object.values(symbolMap)
    .sort((a, b) => b.count - a.count)
    .map(s => ({
      ...s,
      sharePct: totalTrades > 0 ? (s.count / totalTrades) * 100 : 0
    }));

  if (curWinStreakCount > 0) {
    winStreaks.push({ count: curWinStreakCount, profit: curWinStreakProfit });
  }
  if (curLossStreakCount > 0) {
    lossStreaks.push({ count: curLossStreakCount, loss: curLossStreakLoss });
  }

  let maxConsecutiveWinsCount = 0;
  let maxConsecutiveWinsProfit = 0;
  let maximalConsecutiveProfit = 0;
  let maximalConsecutiveProfitCount = 0;

  winStreaks.forEach(s => {
    if (s.count > maxConsecutiveWinsCount) {
      maxConsecutiveWinsCount = s.count;
      maxConsecutiveWinsProfit = s.profit;
    }
    if (s.profit > maximalConsecutiveProfit) {
      maximalConsecutiveProfit = s.profit;
      maximalConsecutiveProfitCount = s.count;
    }
  });

  let maxConsecutiveLossesCount = 0;
  let maxConsecutiveLossesLoss = 0;
  let maximalConsecutiveLoss = 0;
  let maximalConsecutiveLossCount = 0;

  lossStreaks.forEach(s => {
    if (s.count > maxConsecutiveLossesCount) {
      maxConsecutiveLossesCount = s.count;
      maxConsecutiveLossesLoss = s.loss;
    }
    if (s.loss > maximalConsecutiveLoss) {
      maximalConsecutiveLoss = s.loss;
      maximalConsecutiveLossCount = s.count;
    }
  });

  const avgConsecutiveWins = winStreaks.length > 0
    ? winStreaks.reduce((sum, s) => sum + s.count, 0) / winStreaks.length
    : 0;

  const avgConsecutiveLosses = lossStreaks.length > 0
    ? lossStreaks.reduce((sum, s) => sum + s.count, 0) / lossStreaks.length
    : 0;

  const absoluteDrawdown = Math.max(0, baselineBalance - minBalance);
  const relativeDrawdownPct = maxDrawdownPct;
  const relativeDrawdownValue = maxDrawdownValue;

  const longWinRate = longTradesCount > 0 ? (longTradesWon / longTradesCount) * 100 : 0;
  const shortWinRate = shortTradesCount > 0 ? (shortTradesWon / shortTradesCount) * 100 : 0;
  const profitTradesPct = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
  const lossTradesPct = totalTrades > 0 ? (losingTrades / totalTrades) * 100 : 0;

  return {
    startingBalance: Math.round(baselineBalance * 100) / 100,
    totalTrades,
    winningTrades,
    losingTrades,
    breakevenTrades,
    winRate,
    lossRate,
    netPnL,
    returnPct,
    grossProfit,
    grossLoss,
    profitFactor,
    avgWin,
    avgLoss,
    winLossRatio,
    expectancy,
    breakevenWinRate,
    breakevenDelta,
    breakevenPctToBreakEven,
    maxDrawdownValue,
    maxDrawdownPct,
    absoluteDrawdown,
    relativeDrawdownPct,
    relativeDrawdownValue,
    longPositionsCount: longTradesCount,
    longPositionsWon: longTradesWon,
    longWinRate,
    shortPositionsCount: shortTradesCount,
    shortPositionsWon: shortTradesWon,
    shortWinRate,
    profitTradesPct,
    lossTradesPct,
    maxConsecutiveWinsCount,
    maxConsecutiveWinsProfit,
    maximalConsecutiveProfit,
    maximalConsecutiveProfitCount,
    maxConsecutiveLossesCount,
    maxConsecutiveLossesLoss,
    maximalConsecutiveLoss,
    maximalConsecutiveLossCount,
    avgConsecutiveWins,
    avgConsecutiveLosses,
    currentDrawdownValue,
    currentDrawdownPct,
    isAtMaxDrawdown,
    sharpeRatio,
    sortinoRatio,
    currentBalance: Math.round(runningBalance * 100) / 100,
    currentEquity: runningBalance,
    deposits: Math.round(depositsTotal * 100) / 100,
    withdrawals: Math.round(withdrawalsTotal * 100) / 100,
    avgHoldSeconds,
    avgHoldFormatted,
    totalVolume,
    totalCommissions,
    totalSwaps,
    daysStreak: {
      current: currentDayStreak,
      currentType: currentDayStreakType,
      best: bestDayWinStreak,
      worst: worstDayLossStreak,
      sequence: daySequence
    },
    tradesStreak: {
      current: currentTradeStreak,
      currentType: currentTradeStreakType,
      best: bestTradeWinStreak,
      worst: worstTradeLossStreak,
      sequence: tradeSequence
    },
    balanceCurve,
    dailyMap: dailyPnLMap,
    symbolBreakdown
  };
}

/**
 * Calculates 24-hour distribution of trades
 */
export function calculateHourlyDistribution(trades = [], timeField = 'OpenTime') {
  const hours = Array.from({ length: 24 }, (_, i) => ({
    hour: i,
    label: String(i).padStart(2, '0'),
    wins: 0,
    losses: 0,
    netPnL: 0,
    total: 0
  }));

  trades.filter(isPureTrade).forEach(t => {
    const rawDate = timeField === 'Exit' ? (t.CloseTime || t.OpenTime) : (t.OpenTime || t.CloseTime);
    const d = parseDateSafe(rawDate);
    const h = d.getHours();
    const profit = (parseFloat(t.Profit) || 0) + (parseFloat(t.Commission) || 0) + (parseFloat(t.Swap) || 0);

    if (h >= 0 && h < 24) {
      hours[h].total += 1;
      hours[h].netPnL += profit;
      if (profit > 0) hours[h].wins += 1;
      else if (profit < 0) hours[h].losses += 1;
    }
  });

  return hours;
}

/**
 * Calculates day-of-week distribution (Mon=0 through Sun=6)
 */
export function calculateDailyDistribution(trades = []) {
  const days = [
    { day: 1, label: 'Mon', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 2, label: 'Tue', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 3, label: 'Wed', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 4, label: 'Thu', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 5, label: 'Fri', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 6, label: 'Sat', wins: 0, losses: 0, netPnL: 0, total: 0 },
    { day: 0, label: 'Sun', wins: 0, losses: 0, netPnL: 0, total: 0 },
  ];

  trades.filter(isPureTrade).forEach(t => {
    const d = parseDateSafe(t.CloseTime || t.OpenTime);
    const dayIndex = d.getDay();
    const entry = days.find(x => x.day === dayIndex) || days[0];
    const profit = (parseFloat(t.Profit) || 0) + (parseFloat(t.Commission) || 0) + (parseFloat(t.Swap) || 0);

    entry.total += 1;
    entry.netPnL += profit;
    if (profit > 0) entry.wins += 1;
    else if (profit < 0) entry.losses += 1;
  });

  return days;
}

/**
 * Calculates monthly calendar grid with 8th 'Total' column for weekly summaries
 */
export function generateMonthlyCalendarGrid(year, month, trades = [], initialBalance = 10000) {
  // month is 0-indexed (0 = Jan, 9 = Oct)
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const daysInMonth = lastDay.getDate();

  // Day of week for first day (0 = Sunday, 1 = Monday, ...)
  // We want Monday = 0, ..., Sunday = 6
  let startOffset = firstDay.getDay() - 1;
  if (startOffset === -1) startOffset = 6; // Sunday becomes 6

  // Group pure trading deals for this month (excluding non-trade balance operations)
  const dayTradesMap = {};
  trades.filter(isPureTrade).forEach(t => {
    const d = parseDateSafe(t.CloseTime || t.OpenTime);
    if (d.getFullYear() === year && d.getMonth() === month) {
      const dayNum = d.getDate();
      if (!dayTradesMap[dayNum]) {
        dayTradesMap[dayNum] = { trades: [], netPnL: 0, wins: 0, losses: 0 };
      }
      const net = (parseFloat(t.Profit) || 0) + (parseFloat(t.Commission) || 0) + (parseFloat(t.Swap) || 0);
      dayTradesMap[dayNum].trades.push(t);
      dayTradesMap[dayNum].netPnL += net;
      if (net > 0) dayTradesMap[dayNum].wins++;
      else if (net < 0) dayTradesMap[dayNum].losses++;
    }
  });

  const weeks = [];
  let currentDay = 1;
  let prevMonthLastDate = new Date(year, month, 0).getDate();

  // Create up to 6 week rows
  for (let w = 0; w < 6; w++) {
    const weekDays = [];
    let weekNetPnL = 0;
    let weekTradesCount = 0;

    for (let d = 0; d < 7; d++) {
      if (w === 0 && d < startOffset) {
        // Prev month trailing days
        const prevDateNum = prevMonthLastDate - (startOffset - d - 1);
        weekDays.push({
          dayNumber: prevDateNum,
          isCurrentMonth: false,
          hasTrades: false,
          netPnL: 0,
          returnPct: 0,
          tradesCount: 0
        });
      } else if (currentDay > daysInMonth) {
        // Next month leading days
        const nextDateNum = currentDay - daysInMonth;
        currentDay++;
        weekDays.push({
          dayNumber: nextDateNum,
          isCurrentMonth: false,
          hasTrades: false,
          netPnL: 0,
          returnPct: 0,
          tradesCount: 0
        });
      } else {
        // Active month day
        const dayInfo = dayTradesMap[currentDay];
        const netPnL = dayInfo ? dayInfo.netPnL : 0;
        const returnPct = initialBalance > 0 ? (netPnL / initialBalance) * 100 : 0;
        const tradesCount = dayInfo ? dayInfo.trades.length : 0;

        if (dayInfo) {
          weekNetPnL += netPnL;
          weekTradesCount += tradesCount;
        }

        weekDays.push({
          dayNumber: currentDay,
          isCurrentMonth: true,
          hasTrades: tradesCount > 0,
          netPnL,
          returnPct,
          tradesCount,
          isPositive: netPnL > 0,
          isNegative: netPnL < 0,
          fullDate: new Date(year, month, currentDay),
          trades: dayInfo ? dayInfo.trades : []
        });
        currentDay++;
      }
    }

    const weekReturnPct = initialBalance > 0 ? (weekNetPnL / initialBalance) * 100 : 0;

    weeks.push({
      days: weekDays,
      weeklyTotal: {
        netPnL: weekNetPnL,
        returnPct: weekReturnPct,
        tradesCount: weekTradesCount,
        hasTrades: weekTradesCount > 0,
        isPositive: weekNetPnL > 0,
        isNegative: weekNetPnL < 0
      }
    });

    if (currentDay > daysInMonth && w >= 4) {
      break;
    }
  }

  // Calculate monthly summary
  let monthTrades = 0;
  let monthWins = 0;
  let monthNetPnL = 0;
  Object.values(dayTradesMap).forEach(d => {
    monthTrades += d.trades.length;
    monthWins += d.wins;
    monthNetPnL += d.netPnL;
  });
  const monthReturnPct = initialBalance > 0 ? (monthNetPnL / initialBalance) * 100 : 0;

  return {
    weeks,
    monthSummary: {
      trades: monthTrades,
      wins: monthWins,
      netPnL: monthNetPnL,
      returnPct: monthReturnPct
    }
  };
}

/**
 * Calculates yearly performance strip (12 months + YTD)
 */
export function calculateYearlyPerformance(year, trades = [], initialBalance = 10000) {
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const months = monthNames.map((name, idx) => ({
    monthIndex: idx,
    name,
    tradesCount: 0,
    netPnL: 0,
    hasTrades: false,
    returnPct: 0
  }));

  let ytdNetPnL = 0;
  let ytdTradesCount = 0;

  trades.filter(isPureTrade).forEach(t => {
    const d = parseDateSafe(t.CloseTime || t.OpenTime);
    if (d.getFullYear() === year) {
      const mIdx = d.getMonth();
      const net = (parseFloat(t.Profit) || 0) + (parseFloat(t.Commission) || 0) + (parseFloat(t.Swap) || 0);

      months[mIdx].tradesCount += 1;
      months[mIdx].netPnL += net;
      months[mIdx].hasTrades = true;

      ytdNetPnL += net;
      ytdTradesCount += 1;
    }
  });

  months.forEach(m => {
    m.returnPct = initialBalance > 0 ? (m.netPnL / initialBalance) * 100 : 0;
  });

  const ytdReturnPct = initialBalance > 0 ? (ytdNetPnL / initialBalance) * 100 : 0;

  return {
    year,
    months,
    ytd: {
      netPnL: ytdNetPnL,
      tradesCount: ytdTradesCount,
      returnPct: ytdReturnPct,
      hasTrades: ytdTradesCount > 0
    }
  };
}

/**
 * Calculates Duration vs Profit points for scatter plot
 */
export function calculateDurationVsProfit(trades = []) {
  return trades
    .filter(t => !t.isBalanceOperation && t.Symbol !== 'BALANCE')
    .map(t => {
      const profit = parseFloat(t.Profit) || 0;
      const comm = parseFloat(t.Commission) || 0;
      const swap = parseFloat(t.Swap) || 0;
      const net = profit + comm + swap;

      let holdHours = 0.5;
      let holdFormatted = '30m';
      if (t.OpenTime && t.CloseTime) {
        const openD = parseDateSafe(t.OpenTime);
        const closeD = parseDateSafe(t.CloseTime);
        const diffSec = (closeD.getTime() - openD.getTime()) / 1000;
        if (diffSec > 0) {
          holdHours = Math.round((diffSec / 3600) * 100) / 100;
          holdFormatted = formatHoldDuration(diffSec);
        }
      }

      return {
        x: holdHours,
        y: Math.round(net * 100) / 100,
        symbol: t.Symbol || 'UNKNOWN',
        ticket: t.Ticket || '',
        isWin: net >= 0,
        holdFormatted
      };
    });
}

/**
 * Calculates institutional trading session analytics
 * @param {Array} trades
 * @param {number} timezoneOffset - Broker server timezone offset from UTC (e.g. +3 for EEST)
 */
export function calculateSessionPerformance(trades = [], timezoneOffset = 3) {
  const sessions = {
    London: { name: 'London', netPnL: 0, wins: 0, losses: 0, trades: 0, lots: 0, grossWin: 0, grossLoss: 0 },
    Tokyo: { name: 'Tokyo', netPnL: 0, wins: 0, losses: 0, trades: 0, lots: 0, grossWin: 0, grossLoss: 0 },
    'New York': { name: 'New York', netPnL: 0, wins: 0, losses: 0, trades: 0, lots: 0, grossWin: 0, grossLoss: 0 },
    Sydney: { name: 'Sydney', netPnL: 0, wins: 0, losses: 0, trades: 0, lots: 0, grossWin: 0, grossLoss: 0 }
  };

  const offsetHours = Number(timezoneOffset) || 0;

  trades.filter(t => !t.isBalanceOperation && t.Symbol !== 'BALANCE').forEach(t => {
    const d = parseDateSafe(t.OpenTime || t.CloseTime);
    // Convert broker server time to UTC
    const brokerMs = d.getTime();
    const utcMs = brokerMs - (offsetHours * 3600 * 1000);
    const utcDate = new Date(utcMs);
    const hour = utcDate.getUTCHours();

    const profit = parseFloat(t.Profit) || 0;
    const comm = parseFloat(t.Commission) || 0;
    const swap = parseFloat(t.Swap) || 0;
    const net = profit + comm + swap;
    const lots = parseFloat(t.Lots) || 0;

    // Detect session in UTC
    const matched = [];
    if (hour >= 8 && hour < 16) matched.push('London');
    if (hour >= 0 && hour < 9) matched.push('Tokyo');
    if (hour >= 13 && hour < 21) matched.push('New York');
    if (hour >= 21 || hour < 6) matched.push('Sydney');
    if (matched.length === 0) matched.push('London');

    matched.forEach(sessKey => {
      const s = sessions[sessKey];
      s.trades += 1;
      s.netPnL += net;
      s.lots += lots;
      if (net > 0) {
        s.wins += 1;
        s.grossWin += net;
      } else if (net < 0) {
        s.losses += 1;
        s.grossLoss += Math.abs(net);
      }
    });
  });

  const sessionList = Object.values(sessions).map(s => {
    const winRate = s.trades > 0 ? (s.wins / s.trades) * 100 : 0;
    const avgWin = s.wins > 0 ? s.grossWin / s.wins : 0;
    const avgLoss = s.losses > 0 ? s.grossLoss / s.losses : 0;
    const expectancy = s.trades > 0
      ? ((s.wins / s.trades) * avgWin) - ((s.losses / s.trades) * avgLoss)
      : 0;

    return {
      name: s.name,
      netPnL: Math.round(s.netPnL * 100) / 100,
      winRate,
      trades: s.trades,
      expectancy: Math.round(expectancy * 100) / 100,
      lots: Math.round(s.lots * 100) / 100
    };
  });

  // Find best session
  let bestSession = sessionList[0];
  sessionList.forEach(s => {
    if (s.netPnL > bestSession.netPnL) bestSession = s;
  });

  return { sessions: sessionList, bestSession };
}

/**
 * Calculates detailed symbol table breakdown
 */
export function calculateSymbolPerformanceTable(trades = []) {
  const map = {};

  trades.filter(t => !t.isBalanceOperation && t.Symbol !== 'BALANCE').forEach(t => {
    const sym = t.Symbol || 'UNKNOWN';
    if (!map[sym]) {
      map[sym] = {
        symbol: sym,
        wins: 0,
        losses: 0,
        total: 0,
        totalLots: 0,
        totalProfit: 0
      };
    }

    const profit = parseFloat(t.Profit) || 0;
    const comm = parseFloat(t.Commission) || 0;
    const swap = parseFloat(t.Swap) || 0;
    const net = profit + comm + swap;
    const lots = parseFloat(t.Lots) || 0;

    map[sym].total += 1;
    map[sym].totalLots += lots;
    map[sym].totalProfit += net;
    if (net > 0) map[sym].wins += 1;
    else if (net < 0) map[sym].losses += 1;
  });

  return Object.values(map)
    .map(s => ({
      ...s,
      winRate: s.total > 0 ? (s.wins / s.total) * 100 : 0,
      totalLots: Math.round(s.totalLots * 100) / 100,
      totalProfit: Math.round(s.totalProfit * 100) / 100
    }))
    .sort((a, b) => b.total - a.total);
}

/**
 * Calculates largest loss and win symbols with P&L breakdown
 */
export function calculateSymbolPnLSummary(trades = []) {
  const table = calculateSymbolPerformanceTable(trades);
  if (table.length === 0) {
    return { list: [], largestLoss: null, largestWin: null };
  }

  const sortedByLoss = [...table].sort((a, b) => a.totalProfit - b.totalProfit);
  const largestLoss = sortedByLoss[0];
  const largestWin = sortedByLoss[sortedByLoss.length - 1];

  return {
    list: table,
    largestLoss,
    largestWin
  };
}

