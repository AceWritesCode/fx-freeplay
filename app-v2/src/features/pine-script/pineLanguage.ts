import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  Decoration,
  EditorView,
  type DecorationSet,
} from '@codemirror/view';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { tags as t } from '@lezer/highlight';
import type { Completion, CompletionContext } from '@codemirror/autocomplete';

const PINE_KEYWORDS = new Set([
  'if', 'else', 'for', 'to', 'by', 'in', 'while', 'switch', 'break', 'continue',
  'var', 'varip', 'const', 'simple', 'series', 'int', 'float', 'bool', 'string',
  'color', 'line', 'box', 'label', 'table', 'polyline', 'array', 'matrix', 'map',
  'type', 'method', 'export', 'import', 'as', 'and', 'or', 'not', 'return', 'enum',
]);

const PINE_DECLARATIONS = new Set([
  'indicator', 'strategy', 'library', 'plot', 'plotshape', 'plotchar', 'plotcandle',
  'plotbar', 'plotarrow', 'hline', 'fill', 'bgcolor', 'barcolor', 'alert',
  'alertcondition', 'log', 'input', 'na', 'nz', 'fixnan', 'timestamp', 'nz',
]);

const PINE_BUILTINS = new Set([
  'open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'hlcc4',
  'time', 'time_close', 'timenow', 'bar_index', 'last_bar_index', 'last_bar_time',
  'true', 'false', 'na', 'year', 'month', 'weekofyear', 'dayofmonth', 'dayofweek',
  'hour', 'minute', 'second',
]);

const PINE_NAMESPACES = new Set([
  'ta', 'math', 'str', 'array', 'matrix', 'map', 'request', 'strategy', 'input',
  'color', 'barstate', 'syminfo', 'timeframe', 'chart', 'line', 'box', 'label',
  'table', 'polyline', 'linefill', 'plot', 'hline', 'format', 'extend', 'size',
  'shape', 'location', 'position', 'text', 'display', 'order', 'currency',
  'session', 'dividends', 'splits', 'earnings', 'barmerge', 'xloc', 'yloc', 'font',
  'scale', 'adjustment', 'backadjustment',
]);

/**
 * CodeMirror 6 StreamLanguage tokenizer for Pine Script® v5 & v6.
 */
export const pineStreamLanguage = StreamLanguage.define({
  startState: () => ({}),
  token(stream) {
    if (stream.eatSpace()) return null;

    // Directives & single-line comments
    if (stream.match('//')) {
      if (stream.match(/\s*@\w+.*$/)) {
        return 'meta';
      }
      stream.skipToEnd();
      return 'comment';
    }

    // Strings
    if (stream.match(/"([^"\\]|\\.)*"/) || stream.match(/'([^'\\]|\\.)*'/)) {
      return 'string';
    }

    // Hex colors (#RRGGBB or #RRGGBBAA)
    if (stream.match(/#[0-9a-fA-F]{6,8}\b/)) {
      return 'color';
    }

    // Numbers
    if (stream.match(/\b\d+(\.\d+)?([eE][+-]?\d+)?\b/)) {
      return 'number';
    }

    // Operators / punctuation
    if (stream.match(/:=|=>|==|!=|<=|>=|&&|\|\||[+\-*/%=<>!?:.,()[\]{}]/)) {
      return 'operator';
    }

    // Identifiers & namespaced calls
    if (stream.match(/[A-Za-z_]\w*/)) {
      const word = stream.current();
      if (PINE_NAMESPACES.has(word) && stream.peek() === '.') {
        return 'namespace';
      }
      if (PINE_KEYWORDS.has(word)) return 'keyword';
      if (PINE_DECLARATIONS.has(word)) return 'def';
      if (PINE_BUILTINS.has(word)) return 'atom';
      if (stream.peek() === '(') return 'variableName';
      return 'variableName';
    }

    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '//' },
  },
});

const PINE_COMPLETIONS: readonly Completion[] = [
  // Declarations & plotting
  { label: 'indicator', type: 'function', info: 'Declare a Pine indicator', apply: 'indicator("My Indicator", overlay=true)' },
  { label: 'strategy', type: 'function', info: 'Declare a Pine strategy', apply: 'strategy("My Strategy", overlay=true, initial_capital=10000)' },
  { label: 'plot', type: 'function', info: 'Plot series values on chart' },
  { label: 'plotshape', type: 'function', info: 'Plot shapes on chart' },
  { label: 'plotcandle', type: 'function', info: 'Plot custom candles' },
  { label: 'hline', type: 'function', info: 'Draw horizontal level' },
  { label: 'fill', type: 'function', info: 'Fill between two plots or hlines' },
  { label: 'bgcolor', type: 'function', info: 'Highlight bar background color' },
  { label: 'barcolor', type: 'function', info: 'Color candle bars' },
  { label: 'alert', type: 'function', info: 'Trigger runtime alert message' },
  // Inputs
  { label: 'input.int', type: 'function', info: 'Integer user input' },
  { label: 'input.float', type: 'function', info: 'Float user input' },
  { label: 'input.bool', type: 'function', info: 'Boolean checkbox input' },
  { label: 'input.string', type: 'function', info: 'String/dropdown input' },
  { label: 'input.color', type: 'function', info: 'Color picker input' },
  { label: 'input.source', type: 'function', info: 'Price series source input' },
  { label: 'input.timeframe', type: 'function', info: 'Timeframe selector input' },
  // Technical Analysis
  { label: 'ta.sma', type: 'function', info: 'Simple moving average' },
  { label: 'ta.ema', type: 'function', info: 'Exponential moving average' },
  { label: 'ta.rma', type: 'function', info: 'Wilder moving average' },
  { label: 'ta.wma', type: 'function', info: 'Weighted moving average' },
  { label: 'ta.vwap', type: 'function', info: 'Volume-weighted average price' },
  { label: 'ta.rsi', type: 'function', info: 'Relative Strength Index' },
  { label: 'ta.macd', type: 'function', info: 'MACD tuple [macd, signal, hist]' },
  { label: 'ta.atr', type: 'function', info: 'Average True Range' },
  { label: 'ta.bb', type: 'function', info: 'Bollinger Bands tuple [mid, upper, lower]' },
  { label: 'ta.supertrend', type: 'function', info: 'SuperTrend tuple [line, dir]' },
  { label: 'ta.stoch', type: 'function', info: 'Stochastic oscillator' },
  { label: 'ta.stdev', type: 'function', info: 'Standard deviation' },
  { label: 'ta.highest', type: 'function', info: 'Highest value over length' },
  { label: 'ta.lowest', type: 'function', info: 'Lowest value over length' },
  { label: 'ta.crossover', type: 'function', info: 'True when a crosses above b' },
  { label: 'ta.crossunder', type: 'function', info: 'True when a crosses below b' },
  { label: 'ta.cross', type: 'function', info: 'True when a crosses b' },
  { label: 'ta.change', type: 'function', info: 'Difference from previous bar' },
  { label: 'ta.valuewhen', type: 'function', info: 'Value at nth occurrence' },
  { label: 'ta.barssince', type: 'function', info: 'Bars since condition was true' },
  // Requests
  { label: 'request.security', type: 'function', info: 'Fetch HTF/LTF or cross-symbol data' },
  // Strategy
  { label: 'strategy.entry', type: 'function', info: 'Open/reverse strategy position' },
  { label: 'strategy.exit', type: 'function', info: 'Attach SL/TP/trailing exit' },
  { label: 'strategy.close', type: 'function', info: 'Close entry by id' },
  { label: 'strategy.close_all', type: 'function', info: 'Close all open positions' },
  { label: 'strategy.long', type: 'constant', info: 'Long direction constant' },
  { label: 'strategy.short', type: 'constant', info: 'Short direction constant' },
  // Color helpers
  { label: 'color.new', type: 'function', info: 'Create color with transparency (0-100)' },
  { label: 'color.rgb', type: 'function', info: 'Create RGB(A) color' },
  { label: 'color.green', type: 'constant' },
  { label: 'color.red', type: 'constant' },
  { label: 'color.blue', type: 'constant' },
  { label: 'color.orange', type: 'constant' },
  { label: 'color.purple', type: 'constant' },
  { label: 'color.yellow', type: 'constant' },
  { label: 'color.gray', type: 'constant' },
  { label: 'color.white', type: 'constant' },
  // Built-in series
  { label: 'open', type: 'variable' },
  { label: 'high', type: 'variable' },
  { label: 'low', type: 'variable' },
  { label: 'close', type: 'variable' },
  { label: 'volume', type: 'variable' },
  { label: 'hl2', type: 'variable' },
  { label: 'hlc3', type: 'variable' },
  { label: 'ohlc4', type: 'variable' },
  { label: 'bar_index', type: 'variable' },
  { label: 'barstate.isconfirmed', type: 'variable' },
  { label: 'barstate.islast', type: 'variable' },
  { label: 'syminfo.ticker', type: 'variable' },
  { label: 'syminfo.mintick', type: 'variable' },
  { label: 'timeframe.period', type: 'variable' },
];

export function pineCompletionSource(context: CompletionContext) {
  const word = context.matchBefore(/[\w.]+/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  return {
    from: word.from,
    options: PINE_COMPLETIONS,
    validFor: /^[\w.]*$/,
  };
}

/** Error-line highlight decoration (1-based line number, or null to clear). */
export const setErrorLineEffect = StateEffect.define<number | null>();

const errorLineDecoration = Decoration.line({ class: 'cm-fx-error-line' });

export const errorLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    decorations = decorations.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setErrorLineEffect)) {
        if (e.value == null || e.value < 1 || e.value > tr.state.doc.lines) {
          decorations = Decoration.none;
        } else {
          const line = tr.state.doc.line(e.value);
          decorations = Decoration.set([errorLineDecoration.range(line.from)]);
        }
      }
    }
    return decorations;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function createPineHighlightExtension(isDark: boolean): Extension {
  const style = isDark
    ? HighlightStyle.define([
        { tag: t.comment, color: '#6A9955', fontStyle: 'italic' },
        { tag: t.meta, color: '#9CDCFE', fontWeight: '600' },
        { tag: t.keyword, color: '#C586C0', fontWeight: '500' },
        { tag: t.definitionKeyword, color: '#DCDCAA' },
        { tag: t.namespace, color: '#4EC9B0' },
        { tag: t.atom, color: '#569CD6' },
        { tag: t.string, color: '#CE9178' },
        { tag: t.number, color: '#B5CEA8' },
        { tag: t.color, color: '#4FC1FF' },
        { tag: t.operator, color: '#D4D4D4' },
        { tag: t.variableName, color: '#9CDCFE' },
      ])
    : HighlightStyle.define([
        { tag: t.comment, color: '#008000', fontStyle: 'italic' },
        { tag: t.meta, color: '#0070C1', fontWeight: '600' },
        { tag: t.keyword, color: '#AF00DB', fontWeight: '500' },
        { tag: t.definitionKeyword, color: '#795E26' },
        { tag: t.namespace, color: '#267F99' },
        { tag: t.atom, color: '#0000FF' },
        { tag: t.string, color: '#A31515' },
        { tag: t.number, color: '#098658' },
        { tag: t.color, color: '#0451A5' },
        { tag: t.operator, color: '#3B3B3B' },
        { tag: t.variableName, color: '#001080' },
      ]);
  return syntaxHighlighting(style);
}

export function createPineEditorTheme(isDark: boolean): Extension {
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        fontSize: '12.5px',
        backgroundColor: isDark ? 'var(--bg-app, #000000)' : '#ffffff',
        color: isDark ? '#d4d4d4' : '#1e293b',
        fontFamily:
          "Menlo, Monaco, 'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', 'Courier New', monospace",
      },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily:
          "Menlo, Monaco, 'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', 'Courier New', monospace",
        lineHeight: '1.55',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? 'var(--bg-app, #000000)' : '#f8fafc',
        color: isDark ? '#6e7681' : '#94a3b8',
        borderRight: isDark ? '1px solid var(--border-subtle, #1f1f1f)' : '1px solid #e2e8f0',
        userSelect: 'none',
      },
      '.cm-activeLine': {
        backgroundColor: isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.035)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.05)',
        color: isDark ? '#c6c6c6' : '#334155',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: isDark ? '#264f78 !important' : '#add6ff !important',
      },
      '.cm-cursor': {
        borderLeftColor: isDark ? '#aeafad' : '#0f172a',
      },
      '.cm-fx-error-line': {
        backgroundColor: isDark ? 'rgba(242, 54, 69, 0.18) !important' : 'rgba(242, 54, 69, 0.12) !important',
      },
      '.cm-tooltip.cm-tooltip-autocomplete': {
        backgroundColor: isDark ? 'var(--bg-elevated, #111111)' : '#ffffff',
        border: isDark ? '1px solid var(--border-default, #2b2b2b)' : '1px solid #cbd5e1',
        borderRadius: '6px',
      },
    },
    { dark: isDark }
  );
}

/**
 * Extracts a 1-based line number from common PineTS error messages.
 */
export function parsePineErrorLine(message: string): number | null {
  if (!message) return null;
  const match =
    message.match(/\bline\s+(\d+)/i) ??
    message.match(/:(\d+):\d+/) ??
    message.match(/\((\d+):\d+\)/);
  if (!match) return null;
  const line = Number(match[1]);
  return Number.isFinite(line) && line >= 1 ? line : null;
}
