export interface PineExampleScript {
  id: string;
  name: string;
  description: string;
  kind: 'indicator' | 'strategy';
  overlay: boolean;
  pineVersion: 5 | 6;
  source: string;
}

export const PINE_EXAMPLE_SCRIPTS: readonly PineExampleScript[] = [
  {
    id: 'ex_ema_ribbon',
    name: 'EMA Ribbon (9 / 21 / 50)',
    description: 'Three configurable exponential moving averages plotted directly on price.',
    kind: 'indicator',
    overlay: true,
    pineVersion: 6,
    source: [
      '//@version=6',
      'indicator("EMA Ribbon", overlay=true)',
      'lenFast = input.int(9, "Fast EMA", minval=1)',
      'lenMid = input.int(21, "Mid EMA", minval=1)',
      'lenSlow = input.int(50, "Slow EMA", minval=1)',
      'emaFast = ta.ema(close, lenFast)',
      'emaMid = ta.ema(close, lenMid)',
      'emaSlow = ta.ema(close, lenSlow)',
      'plot(emaFast, "Fast EMA", color=color.new(#2962FF, 0), linewidth=2)',
      'plot(emaMid, "Mid EMA", color=color.new(#FF9800, 0), linewidth=2)',
      'plot(emaSlow, "Slow EMA", color=color.new(#F23645, 0), linewidth=2)',
    ].join('\n'),
  },
  {
    id: 'ex_rsi_zones',
    name: 'RSI with Overbought/Oversold',
    description: 'Classic Relative Strength Index with 70/30 levels in a separate pane.',
    kind: 'indicator',
    overlay: false,
    pineVersion: 6,
    source: [
      '//@version=6',
      'indicator("RSI Zones", overlay=false)',
      'len = input.int(14, "RSI Length", minval=2)',
      'ob = input.int(70, "Overbought", minval=50, maxval=100)',
      'os = input.int(30, "Oversold", minval=0, maxval=50)',
      'rsiVal = ta.rsi(close, len)',
      'plot(rsiVal, "RSI", color=color.new(#7E57C2, 0), linewidth=2)',
      'hline(ob, "Overbought", color=color.new(#F23645, 40))',
      'hline(50, "Midline", color=color.new(#787B86, 60))',
      'hline(os, "Oversold", color=color.new(#089981, 40))',
    ].join('\n'),
  },
  {
    id: 'ex_bb_squeeze',
    name: 'Bollinger Bands',
    description: 'SMA basis with upper and lower standard deviation bands.',
    kind: 'indicator',
    overlay: true,
    pineVersion: 6,
    source: [
      '//@version=6',
      'indicator("Bollinger Bands", overlay=true)',
      'len = input.int(20, "Length", minval=2)',
      'mult = input.float(2.0, "StdDev Multiplier", minval=0.5, step=0.1)',
      'basis = ta.sma(close, len)',
      'dev = mult * ta.stdev(close, len)',
      'upper = basis + dev',
      'lower = basis - dev',
      'plot(basis, "Basis", color=color.new(#FF9800, 0), linewidth=1)',
      'pUpper = plot(upper, "Upper", color=color.new(#2962FF, 0), linewidth=1)',
      'pLower = plot(lower, "Lower", color=color.new(#2962FF, 0), linewidth=1)',
      'fill(pUpper, pLower, color=color.new(#2962FF, 90), title="Band Fill")',
    ].join('\n'),
  },
  {
    id: 'ex_ema_cross_strategy',
    name: 'EMA Crossover Strategy',
    description: 'Simple long/short moving average crossover strategy with on-chart fills.',
    kind: 'strategy',
    overlay: true,
    pineVersion: 6,
    source: [
      '//@version=6',
      'strategy("EMA Crossover", overlay=true, initial_capital=10000)',
      'fastLen = input.int(9, "Fast Length", minval=1)',
      'slowLen = input.int(21, "Slow Length", minval=2)',
      'fast = ta.ema(close, fastLen)',
      'slow = ta.ema(close, slowLen)',
      'plot(fast, "Fast EMA", color=color.new(#089981, 0), linewidth=2)',
      'plot(slow, "Slow EMA", color=color.new(#F23645, 0), linewidth=2)',
      'if ta.crossover(fast, slow)',
      '    strategy.entry("Long", strategy.long)',
      'if ta.crossunder(fast, slow)',
      '    strategy.entry("Short", strategy.short)',
    ].join('\n'),
  },
];
