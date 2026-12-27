import test from 'node:test';
import assert from 'node:assert';
import {
  calculateAccountMetrics,
  groupTradesIntoPositions,
} from '../src/features/trade-journal/utils/tradeCalculations.js';
import {
  parseTradingCSV,
  mergeDeduplicateTrades,
} from '../src/features/trade-journal/utils/csvParser.js';

test('tradeJournal - parseTradingCSV parses trades and mergeDeduplicateTrades deduplicates by Ticket', () => {
  const csv = [
    'Ticket,Symbol,Type,Lots,OpenTime,CloseTime,OpenPrice,ClosePrice,Commission,Swap,Profit,Comment',
    '1001,EURUSD,BUY,1.0,2026-10-01 09:00:00,2026-10-01 10:00:00,1.1000,1.1025,-5.0,0.0,250.0,Breakout',
    '1002,GBPUSD,SELL,0.5,2026-10-02 11:00:00,2026-10-02 12:30:00,1.2500,1.2516,-2.5,0.0,-80.0,Stop',
  ].join('\n');

  const parsed = parseTradingCSV(csv);
  assert.strictEqual(parsed.success, true);
  assert.strictEqual(parsed.count, 2);
  assert.strictEqual(parsed.trades[0].Symbol, 'EURUSD');
  assert.strictEqual(parsed.trades[1].Profit, -80);

  const merged = mergeDeduplicateTrades(parsed.trades, [parsed.trades[0]]);
  assert.strictEqual(merged.addedCount, 0);
  assert.strictEqual(merged.merged.length, 2);
});

test('tradeJournal - groupTradesIntoPositions and calculateAccountMetrics compute accurate KPIs', () => {
  const rawTrades = [
    {
      Ticket: '1001',
      PositionId: '1001',
      Symbol: 'EURUSD',
      Type: 'BUY',
      Lots: 1.0,
      OpenTime: '2026-10-01 09:00:00',
      CloseTime: '2026-10-01 10:00:00',
      OpenPrice: 1.1,
      ClosePrice: 1.1025,
      Commission: -5,
      Swap: 0,
      Profit: 250,
    },
    {
      Ticket: '1002',
      PositionId: '1002',
      Symbol: 'GBPUSD',
      Type: 'SELL',
      Lots: 0.5,
      OpenTime: '2026-10-02 11:00:00',
      CloseTime: '2026-10-02 12:30:00',
      OpenPrice: 1.25,
      ClosePrice: 1.2516,
      Commission: -2.5,
      Swap: 0,
      Profit: -80,
    },
  ];

  const positions = groupTradesIntoPositions(rawTrades);
  assert.strictEqual(positions.length, 2);
  assert.strictEqual(positions[0].tradeNumber, 1);
  assert.strictEqual(positions[1].tradeNumber, 2);

  const metrics = calculateAccountMetrics(positions, 10000);
  assert.strictEqual(metrics.totalTrades, 2);
  assert.strictEqual(metrics.winningTrades, 1);
  assert.strictEqual(metrics.losingTrades, 1);
  assert.strictEqual(metrics.winRate, 50);
  // Net PnL = (250 - 5) + (-80 - 2.5) = 245 - 82.5 = 162.5
  assert.strictEqual(metrics.netPnL, 162.5);
  assert.strictEqual(metrics.currentBalance, 10162.5);
});
