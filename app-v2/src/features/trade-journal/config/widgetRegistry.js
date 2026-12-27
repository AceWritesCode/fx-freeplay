/**
 * Central Widget Registry for the Customizable Dashboard
 * Defines widget metadata, component mappings, default grid dimensions, and tags.
 */

export const WIDGET_CATEGORIES = [
  'All',
  'Recommended',
  'Performance',
  'Timing',
  'Symbols',
  'Risk',
  'Calendar & News',
  'Tables'
];

export const WIDGET_REGISTRY = {
  account_summary: {
    id: 'account_summary',
    title: 'Account Capital & Risk',
    question: 'What are my key trading KPIs?',
    description: 'Complete breakdown of Win Rate, Profit Factor, Avg R:R, and Drawdown.',
    category: 'Risk',
    tags: ['KPI', 'Risk', 'Summary'],
    defaultLayout: { w: 4, h: 190, minW: 3, minH: 48 },
    recommended: true
  },
  symbols_donut: {
    id: 'symbols_donut',
    title: 'Symbol Allocation',
    question: 'Which assets do I trade most?',
    description: 'Donut chart breakdown of trades and volume per currency pair/symbol.',
    category: 'Symbols',
    tags: ['Symbols', 'Volume', 'Diversity'],
    defaultLayout: { w: 4, h: 85, minW: 2, minH: 38 },
    recommended: false
  },
  trade_count: {
    id: 'trade_count',
    title: 'Trade Count',
    question: 'How much am I trading?',
    description: 'Visualize the number of trades taken over time with TradingView zoom.',
    category: 'Timing',
    tags: ['Activity', 'Trades', 'Volume'],
    defaultLayout: { w: 5, h: 48, minW: 3, minH: 36 },
    recommended: true
  },
  winstreaks: {
    id: 'winstreaks',
    title: 'Winstreak & Streaks',
    question: 'Am I currently on a hot or cold run?',
    description: 'Track daily and trade-by-trade consecutive winning and losing streaks.',
    category: 'Performance',
    tags: ['Streaks', 'Momentum', 'Risk'],
    defaultLayout: { w: 3, h: 48, minW: 3, minH: 40 },
    recommended: true
  },
  balance_curve: {
    id: 'balance_curve',
    title: 'Balance',
    question: 'How is my account equity growing?',
    description: 'Step-line cumulative balance curve with deposits and drawdowns.',
    category: 'Performance',
    tags: ['Balance', 'Equity', 'P&L'],
    defaultLayout: { w: 8, h: 110, minW: 4, minH: 36 },
    recommended: true
  },
  profit_curve: {
    id: 'profit_curve',
    title: 'Profit',
    question: 'How much profit did I make?',
    description: 'See total net profit movement across your selected period.',
    category: 'Performance',
    tags: ['P&L', 'Performance'],
    defaultLayout: { w: 8, h: 116, minW: 4, minH: 36 },
    recommended: true
  },
  calendar_grid: {
    id: 'calendar_grid',
    title: 'Trading Calendar',
    question: 'How did each day perform?',
    description: 'Monthly calendar view with drill-down day details and trade inspection.',
    category: 'Calendar & News',
    tags: ['Calendar', 'Daily', 'P&L'],
    defaultLayout: { w: 4, h: 159, minW: 3, minH: 76 },
    recommended: true
  },
  winrate_card: {
    id: 'winrate_card',
    title: 'Win Rate',
    question: 'Am I winning more trades than I lose?',
    description: 'Gauge showing percentage of winning closed positions.',
    category: 'Performance',
    tags: ['Win rate', 'Performance'],
    defaultLayout: { w: 3, h: 73, minW: 2, minH: 36 },
    recommended: false
  },
  daily_winrate_card: {
    id: 'daily_winrate_card',
    title: 'Daily Win Rate',
    question: 'How often do I finish the day green?',
    description: 'Measure the percentage of days that end in positive net P&L.',
    category: 'Performance',
    tags: ['Daily', 'Win rate'],
    defaultLayout: { w: 3, h: 68, minW: 2, minH: 36 },
    recommended: false
  },
  net_daily_pnl: {
    id: 'net_daily_pnl',
    title: 'Net Daily P&L',
    question: 'Which days made or lost money?',
    description: 'Review daily profit and loss after fees, commissions, and swaps.',
    category: 'Performance',
    tags: ['P&L', 'Daily'],
    defaultLayout: { w: 5, h: 140, minW: 2, minH: 36 },
    recommended: true
  },
  duration_vs_profit: {
    id: 'duration_vs_profit',
    title: 'Duration vs Profit',
    question: 'Do longer trades make more money?',
    description: 'Scatter plot analyzing trade holding times versus net outcome.',
    category: 'Timing',
    tags: ['Timing', 'Hold Time', 'Scatter'],
    defaultLayout: { w: 8, h: 112, minW: 4, minH: 36 },
    recommended: false
  },
  symbol_pnl_bar: {
    id: 'symbol_pnl_bar',
    title: 'Symbol P&L Breakdown',
    question: 'Which instruments generate the most profit?',
    description: 'Bar chart ranking profitability and losses by symbol.',
    category: 'Symbols',
    tags: ['Symbols', 'P&L', 'Bar Chart'],
    defaultLayout: { w: 4, h: 93, minW: 3, minH: 38 },
    recommended: true
  },
  monthly_profit_bar: {
    id: 'monthly_profit_bar',
    title: 'Monthly Profit',
    question: 'Which months were most profitable?',
    description: 'Compare month-over-month performance across the active year.',
    category: 'Performance',
    tags: ['Monthly', 'P&L'],
    defaultLayout: { w: 4, h: 93, minW: 3, minH: 38 },
    recommended: false
  },
  session_performance: {
    id: 'session_performance',
    title: 'Trading Sessions',
    question: 'Which market session suits my edge?',
    description: 'Breakdown across London, New York, Tokyo, and Sydney market hours.',
    category: 'Timing',
    tags: ['Sessions', 'Timing', 'Global'],
    defaultLayout: { w: 8, h: 93, minW: 3, minH: 42 },
    recommended: true
  },
  symbol_table: {
    id: 'symbol_table',
    title: 'Symbol Performance Table',
    question: 'What are the detailed statistics per asset?',
    description: 'Tabular report of trade counts, win rate, lots, volume, and total P&L.',
    category: 'Tables',
    tags: ['Tables', 'Symbols', 'Data'],
    defaultLayout: { w: 12, h: 81, minW: 5, minH: 36 },
    recommended: false
  }
};

/**
 * Default factory board layout configuration.
 */
export const DEFAULT_LAYOUT = [
  { i: 'account_summary', x: 0, y: 0, w: 4, h: 190, minW: 3, minH: 48 },
  { i: 'symbols_donut', x: 0, y: 190, w: 4, h: 85, minW: 2, minH: 38 },
  { i: 'trade_count', x: 4, y: 0, w: 5, h: 48, minW: 3, minH: 36 },
  { i: 'winstreaks', x: 9, y: 0, w: 3, h: 48, minW: 3, minH: 40 },
  { i: 'balance_curve', x: 4, y: 48, w: 8, h: 110, minW: 4, minH: 36 },
  { i: 'profit_curve', x: 4, y: 158, w: 8, h: 116, minW: 4, minH: 36 },
  { i: 'calendar_grid', x: 0, y: 275, w: 4, h: 159, minW: 3, minH: 76 },
  { i: 'winrate_card', x: 4, y: 274, w: 3, h: 73, minW: 2, minH: 36 },
  { i: 'daily_winrate_card', x: 4, y: 347, w: 3, h: 68, minW: 2, minH: 36 },
  { i: 'net_daily_pnl', x: 7, y: 274, w: 5, h: 140, minW: 2, minH: 36 },
  { i: 'duration_vs_profit', x: 4, y: 415, w: 8, h: 112, minW: 4, minH: 36 },
  { i: 'symbol_pnl_bar', x: 0, y: 434, w: 4, h: 93, minW: 3, minH: 38 },
  { i: 'monthly_profit_bar', x: 0, y: 527, w: 4, h: 93, minW: 3, minH: 38 },
  { i: 'session_performance', x: 4, y: 527, w: 8, h: 93, minW: 3, minH: 42 },
  { i: 'symbol_table', x: 0, y: 620, w: 12, h: 81, minW: 5, minH: 36 }
];
