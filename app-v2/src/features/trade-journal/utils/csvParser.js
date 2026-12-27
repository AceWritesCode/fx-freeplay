/**
 * MT5 / Universal Trading CSV Parser & Exporter
 */

export function parseTradingCSV(csvText) {
  if (!csvText || typeof csvText !== 'string') {
    return { success: false, error: 'CSV file is empty or invalid.' };
  }

  // Detect line splits
  const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    return { success: false, error: 'CSV file must contain a header and at least one trade row.' };
  }

  // Detect delimiter (, or ; or \t)
  const firstLine = lines[0];
  let delimiter = ',';
  if (firstLine.includes('\t')) delimiter = '\t';
  else if (firstLine.includes(';') && !firstLine.includes(',')) delimiter = ';';

  // Parse header
  const rawHeaders = splitCsvLine(firstLine, delimiter).map(h => h.trim().replace(/^["']|["']$/g, ''));
  
  // Normalization map
  const headerMap = {};
  rawHeaders.forEach((h, idx) => {
    const lower = h.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (lower === 'ticket' || lower === 'deal' || lower === 'order' || lower === 'id') headerMap.ticket = idx;
    else if (lower === 'symbol' || lower === 'item' || lower === 'instrument') headerMap.symbol = idx;
    else if (lower === 'type' || lower === 'direction' || lower === 'side' || lower === 'action') headerMap.type = idx;
    else if (lower === 'lots' || lower === 'volume' || lower === 'size') headerMap.lots = idx;
    else if (lower === 'opentime' || lower === 'open' || (lower.includes('open') && lower.includes('time'))) headerMap.openTime = idx;
    else if (lower === 'closetime' || lower === 'close' || (lower.includes('close') && lower.includes('time')) || lower === 'time') headerMap.closeTime = idx;
    else if (lower === 'openprice' || (lower.includes('open') && lower.includes('price'))) headerMap.openPrice = idx;
    else if (lower === 'closeprice' || (lower.includes('close') && lower.includes('price')) || lower === 'price') headerMap.closePrice = idx;
    else if (lower === 'profit' || lower === 'pnl' || lower === 'netprofit') headerMap.profit = idx;
    else if (lower === 'commission' || lower === 'comm') headerMap.commission = idx;
    else if (lower === 'swap' || lower === 'rollover') headerMap.swap = idx;
    else if (lower === 'sl' || lower === 'stoploss') headerMap.sl = idx;
    else if (lower === 'tp' || lower === 'takeprofit') headerMap.tp = idx;
    else if (lower === 'comment' || lower === 'notes') headerMap.comment = idx;
  });

  // Validate essential fields
  if (headerMap.profit === undefined) {
    return { success: false, error: 'Could not find a "Profit" or "PnL" column in CSV header.' };
  }

  const parsedTrades = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter).map(c => c.trim().replace(/^["']|["']$/g, ''));
    if (cols.length < 2) continue;

    const ticket = headerMap.ticket !== undefined ? cols[headerMap.ticket] : `T-${i}`;
    const symbol = headerMap.symbol !== undefined ? cols[headerMap.symbol] : 'UNKNOWN';
    let type = headerMap.type !== undefined ? cols[headerMap.type].toUpperCase() : 'BUY';
    if (type.includes('BUY') || type === '0') type = 'BUY';
    else if (type.includes('SELL') || type === '1') type = 'SELL';

    const lots = headerMap.lots !== undefined ? parseFloat(cols[headerMap.lots]) || 0 : 0.1;
    const openTime = headerMap.openTime !== undefined ? cols[headerMap.openTime] : '';
    const closeTime = headerMap.closeTime !== undefined ? cols[headerMap.closeTime] : openTime;
    const openPrice = headerMap.openPrice !== undefined ? parseFloat(cols[headerMap.openPrice]) || 0 : 0;
    const closePrice = headerMap.closePrice !== undefined ? parseFloat(cols[headerMap.closePrice]) || 0 : 0;
    const profit = parseFloat(cols[headerMap.profit]) || 0;
    const commission = headerMap.commission !== undefined ? parseFloat(cols[headerMap.commission]) || 0 : 0;
    const swap = headerMap.swap !== undefined ? parseFloat(cols[headerMap.swap]) || 0 : 0;
    const sl = headerMap.sl !== undefined ? parseFloat(cols[headerMap.sl]) || 0 : 0;
    const tp = headerMap.tp !== undefined ? parseFloat(cols[headerMap.tp]) || 0 : 0;
    const comment = headerMap.comment !== undefined ? cols[headerMap.comment] : '';

    parsedTrades.push({
      Ticket: String(ticket),
      Symbol: symbol.toUpperCase(),
      Type: type,
      Lots: lots,
      OpenTime: openTime,
      CloseTime: closeTime,
      OpenPrice: openPrice,
      ClosePrice: closePrice,
      SL: sl,
      TP: tp,
      Commission: commission,
      Swap: swap,
      Profit: profit,
      Comment: comment
    });
  }

  return {
    success: true,
    trades: parsedTrades,
    count: parsedTrades.length
  };
}

/**
 * Split CSV line respecting quotes
 */
function splitCsvLine(line, delimiter = ',') {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' || char === "'") {
      inQuotes = !inQuotes;
    } else if (char === delimiter && !inQuotes) {
      result.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  result.push(current);
  return result;
}

/**
 * Merges new trades into existing trades array, deduplicating safely while preserving partial closes
 */
export function mergeDeduplicateTrades(existingTrades = [], newTrades = []) {
  const map = new Map();

  const getDedupeKey = (t) => {
    if (t.DealTicket) return `deal_${t.DealTicket}`;
    return `${t.Ticket || ''}_${t.Symbol || ''}_${t.CloseTime || t.OpenTime || ''}_${t.Lots || ''}_${t.Profit || ''}`;
  };

  // Retain existing
  existingTrades.forEach(t => {
    map.set(getDedupeKey(t), t);
  });

  let addedCount = 0;
  newTrades.forEach(t => {
    const key = getDedupeKey(t);
    if (!map.has(key)) {
      addedCount++;
    }
    map.set(key, t);
  });

  return {
    merged: Array.from(map.values()),
    addedCount,
    totalCount: map.size
  };
}

/**
 * Exports trades to downloadable CSV
 */
export function exportTradesToCSV(trades = [], filename = 'trade_history.csv') {
  const header = 'Ticket,Symbol,Type,Lots,OpenTime,OpenPrice,CloseTime,ClosePrice,SL,TP,Commission,Swap,Profit,Comment\n';
  const rows = trades.map(t =>
    [
      t.Ticket || '',
      t.Symbol || '',
      t.Type || 'BUY',
      t.Lots || 0,
      t.OpenTime || '',
      t.OpenPrice || 0,
      t.CloseTime || '',
      t.ClosePrice || 0,
      t.SL || 0,
      t.TP || 0,
      t.Commission || 0,
      t.Swap || 0,
      t.Profit || 0,
      `"${(t.Comment || '').replace(/"/g, '""')}"`
    ].join(',')
  ).join('\n');

  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
