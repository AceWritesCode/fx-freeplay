import type { ChartSettingsTab } from '../types/workspace';

export interface SettingsSearchEntry {
  readonly tab: ChartSettingsTab;
  readonly tabLabel: string;
  readonly section: string;
  readonly label: string;
  readonly keywords?: string;
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  // General
  { tab: 'General', tabLabel: 'General', section: 'Animation', label: 'Animate zoom', keywords: 'smooth glide zoom' },
  { tab: 'General', tabLabel: 'General', section: 'Animation', label: 'Pan momentum', keywords: 'inertia drag scroll glide' },
  { tab: 'General', tabLabel: 'General', section: 'Animation', label: 'Animate price scale', keywords: 'smooth y axis scale' },
  { tab: 'General', tabLabel: 'General', section: 'Animation', label: 'Animate price changes', keywords: 'live bar tick glide' },
  { tab: 'General', tabLabel: 'General', section: 'Animation', label: 'Reveal on load', keywords: 'intro candle draw animation' },
  { tab: 'General', tabLabel: 'General', section: 'Controls', label: 'Auto-hide fullscreen & pane controls', keywords: 'maximize expand button corner indicator hover visibility' },
  { tab: 'General', tabLabel: 'General', section: 'Controls', label: 'Auto-hide reset view controls', keywords: 'zoom pan reset view button pill bottom hover visibility' },
  { tab: 'General', tabLabel: 'General', section: 'Interaction', label: 'Scroll Zoom Mode', keywords: 'wheel anchor last candle cursor' },
  { tab: 'General', tabLabel: 'General', section: 'Watermark', label: 'Symbol watermark', keywords: 'ticker background text opacity color' },
  { tab: 'General', tabLabel: 'General', section: 'Watermark', label: 'Replay watermark', keywords: 'bar replay overlay' },

  // Theme
  { tab: 'Theme', tabLabel: 'Theme', section: 'Theme', label: 'App Theme', keywords: 'dark light amoled custom system palette colors' },
  { tab: 'Theme', tabLabel: 'Theme', section: 'Theme', label: 'Sync Chart Background with Theme', keywords: 'background dark light' },

  // Symbol
  { tab: 'Symbol', tabLabel: 'Symbol', section: 'Candles', label: 'Clean Candles', keywords: 'open close gap align' },
  { tab: 'Symbol', tabLabel: 'Symbol', section: 'Candles', label: 'Candle Body', keywords: 'up down color bullish bearish' },
  { tab: 'Symbol', tabLabel: 'Symbol', section: 'Candles', label: 'Candle Borders', keywords: 'outline stroke color' },
  { tab: 'Symbol', tabLabel: 'Symbol', section: 'Candles', label: 'Candle Wicks', keywords: 'shadow high low color' },
  { tab: 'Symbol', tabLabel: 'Symbol', section: 'Style', label: 'Price Style', keywords: 'candles bars line area baseline heikin ashi' },

  // Status Line
  { tab: 'StatusLine', tabLabel: 'Status line', section: 'Status Line', label: 'Symbol Title', keywords: 'logo ticker name' },
  { tab: 'StatusLine', tabLabel: 'Status line', section: 'Status Line', label: 'OHLC Values', keywords: 'open high low close bar change' },
  { tab: 'StatusLine', tabLabel: 'Status line', section: 'Status Line', label: 'Indicator Titles & Values', keywords: 'legend arguments' },

  // Canvas
  { tab: 'Canvas', tabLabel: 'Canvas', section: 'Canvas Background', label: 'Background Type', keywords: 'solid gradient image none color opacity blur' },
  { tab: 'Canvas', tabLabel: 'Canvas', section: 'Active Chart Border', label: 'Active Chart Border', keywords: 'highlight outline multi chart color width opacity' },
  { tab: 'Canvas', tabLabel: 'Canvas', section: 'Margins', label: 'Top Margin', keywords: 'padding space above' },
  { tab: 'Canvas', tabLabel: 'Canvas', section: 'Margins', label: 'Bottom Margin', keywords: 'padding space below' },

  // Crosshair & Grid
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Crosshair', label: 'Crosshair Line', keywords: 'dashed solid dotted width style' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Crosshair', label: 'Line Color', keywords: 'crosshair color auto manual' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Crosshair', label: 'Label Background', keywords: 'crosshair badge chip background' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Crosshair', label: 'Label Text Color', keywords: 'crosshair font text color' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Grid Lines', label: 'Vertical Grid Lines', keywords: 'time grid lines color' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Grid Lines', label: 'Horizontal Grid Lines', keywords: 'price grid lines color' },
  { tab: 'CrosshairGrid', tabLabel: 'Crosshair & Grid', section: 'Session Breaks', label: 'Session Breaks', keywords: 'daily divider dashed color type thickness width' },

  // Scales
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Price Scale Placement', keywords: 'left right axis position' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Scale Mode', keywords: 'normal percent logarithmic log invert' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Last Price Line', keywords: 'current price dashed line' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Price Labels', keywords: 'axis labels visibility' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Countdown to Bar Close', keywords: 'timer remaining candle' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Scale Text & Font Size', keywords: 'font size text color' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Scales', label: 'Scale Border', keywords: 'axis divider border color' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Time Scale', label: 'Time Scale Labels', keywords: 'dates timestamps axis' },
  { tab: 'Scales', tabLabel: 'Scales', section: 'Time Scale', label: 'Day of Week in Date Label', keywords: 'mon tue wed' },
  { tab: 'Scales', tabLabel: 'Time Scale', section: 'Time Scale', label: 'Time Scale Crosshair Label', keywords: 'date time chip' },

  // Timezone
  { tab: 'Timezone', tabLabel: 'Timezone', section: 'Timezone', label: 'Display Timezone', keywords: 'utc exchange kolkata new york london 12h 24h' },
  { tab: 'Timezone', tabLabel: 'Timezone', section: 'Timezone', label: 'Broker Timezone Calibration', keywords: 'auto detect server offset' },

  // Replay
  { tab: 'Replay', tabLabel: 'Replay', section: 'Replay', label: 'Smooth Replay Animation', keywords: 'bar replay speed reveal autoscale' },
  { tab: 'Replay', tabLabel: 'Replay', section: 'Replay', label: 'Replay Speed Steps', keywords: 'min max duration' },

  // Shortcuts
  { tab: 'Shortcuts', tabLabel: 'Shortcuts', section: 'Shortcuts', label: 'Keyboard Shortcuts', keywords: 'hotkeys keybindings undo redo trendline symbol search' },

  // Quick Menu
  { tab: 'QuickMenu', tabLabel: 'Quick Menu', section: 'Quick Menu', label: 'Radial Quick Navigation Menu', keywords: 'radial pie wheel hold left click navigate timeframe tools symbols' },

  // Capture
  { tab: 'Capture', tabLabel: 'Capture & Recording', section: 'Capture', label: 'Screenshot & Video Recording', keywords: 'gif countdown directory folder' },

  // Account
  { tab: 'Account', tabLabel: 'Account', section: 'Account', label: 'MT5 Account Management', keywords: 'login broker server switch terminal' },

  // Advanced
  { tab: 'Advanced', tabLabel: 'Advanced', section: 'Advanced', label: 'Bars to Fetch', keywords: 'history depth limit candles 5000 100000' },
];
