import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDesiredLiveSymbols,
  mergeLiveTicksIntoWatchlist,
  type LiveTickQuote,
} from '../src/features/charting-workspace/state/useLiveSubscriptionCoordinator.ts';

describe('useLiveSubscriptionCoordinator helpers', () => {
  it('subscribes to all unique watchlist symbols when watchlist is visible', () => {
    const res = computeDesiredLiveSymbols({
      isActiveView: true,
      isConnected: true,
      isWatchlistVisible: true,
      watchlistSymbols: [
        { symbol: 'EURUSD.pc' },
        { symbol: 'GBPUSD.pc' },
        { symbol: 'EURUSD.pc' },
      ],
      visibleChartSymbols: ['XAUUSD.pc'],
    });
    assert.deepEqual(res, ['EURUSD.pc', 'GBPUSD.pc']);
  });

  it('subscribes only to visible chart symbols (deduplicated) when watchlist is hidden', () => {
    const res = computeDesiredLiveSymbols({
      isActiveView: true,
      isConnected: true,
      isWatchlistVisible: false,
      watchlistSymbols: [{ symbol: 'EURUSD.pc' }, { symbol: 'GBPUSD.pc' }, { symbol: 'USDJPY.pc' }],
      visibleChartSymbols: ['EURUSD.pc', 'EURUSD.pc', 'XAUUSD.pc'],
    });
    assert.deepEqual(res, ['EURUSD.pc', 'XAUUSD.pc']);
  });

  it('returns empty list when disconnected or outside charts view', () => {
    assert.deepEqual(
      computeDesiredLiveSymbols({
        isActiveView: false,
        isConnected: true,
        isWatchlistVisible: true,
        watchlistSymbols: [{ symbol: 'EURUSD.pc' }],
        visibleChartSymbols: ['EURUSD.pc'],
      }),
      []
    );
    assert.deepEqual(
      computeDesiredLiveSymbols({
        isActiveView: true,
        isConnected: false,
        isWatchlistVisible: true,
        watchlistSymbols: [{ symbol: 'EURUSD.pc' }],
        visibleChartSymbols: ['EURUSD.pc'],
      }),
      []
    );
  });

  it('merges live ticks into watchlist without mutating unchanged references', () => {
    const prev = [
      { symbol: 'EURUSD.pc', description: 'Euro', bid: '1.09500', ask: '1.09510', spread: 10 },
      { symbol: 'GBPUSD.pc', description: 'Pound', bid: '1.26500', ask: '1.26512', spread: 12 },
    ];
    const map = new Map<string, LiveTickQuote>([
      [
        'EURUSD.pc',
        {
          symbol: 'EURUSD.pc',
          bid: 1.0952,
          ask: 1.09531,
          bid_str: '1.09520',
          ask_str: '1.09531',
          spread: 11,
          digits: 5,
          time_msc: 1000,
        },
      ],
    ]);

    const next = mergeLiveTicksIntoWatchlist(prev, map);
    assert.notEqual(next, prev);
    assert.equal(next[0].bid, '1.09520');
    assert.equal(next[0].ask, '1.09531');
    assert.equal(next[0].spread, 11);
    assert.equal(next[1], prev[1]);

    // Applying identical values again preserves array identity
    const same = mergeLiveTicksIntoWatchlist(next, map);
    assert.equal(same, next);
  });
});
