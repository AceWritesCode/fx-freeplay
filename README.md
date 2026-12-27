# FX Freeplay

A desktop Forex charting, bar-replay, Pine Script®, and trading research platform powered by **Electron**, **Vela**, and a direct **MetaTrader 5** data bridge.

Connect directly to your local MetaTrader 5 terminal, sync verified historical OHLCV data into per-account SQLite databases, stream live candles, run custom Pine Script® indicators, replay price action bar by bar, manage positions with an enhanced Risk/Reward tool, and journal trades — all locally on your machine.

---

## Features (v2.0.0)

### MetaTrader 5 Integration & Local Database
- **Direct MT5 Discovery & Setup Wizard** — automatically detects installed MT5 terminals, verifies Python & `MetaTrader5` prerequisites, and connects to your active account.
- **Multi-Account Management** — switch between linked MT5 accounts from Settings, link additional accounts, configure auto-switching or mismatch prompts, and remove account data cleanly.
- **Local SQLite Storage** — historical OHLCV candles are stored per account and timeframe for fast offline access, with a Data Management screen to inspect or delete symbols, timeframes, accounts, or run a factory reset.
- **Live Streaming & Auto-Refresh** — real-time tick streaming, background gap recovery after minimize/restore, and minimized MT5 terminal launching so it stays out of your way.
- **Automatic Left-Edge History Backfill** — seamlessly loads older candles as you scroll left (SQLite first, MT5 fallback) while preserving your viewport, zoom, drawings, and indicators.
- **Transient MT5 Retry Handling** — retries cold higher-timeframe initial fetches automatically when MT5 is still syncing history from the broker server.
- **Optional Candle Gap Cleaning** — non-destructive display layer that aligns candle opens with the previous close without altering stored database records.

### Vela Charting Workspace
- **Multi-Chart Layouts** — up to 4 synchronized charts (vertical, horizontal, and grid) with symbol, interval, date-range, crosshair, and drawing sync.
- **Flexible Zoom & Navigation** — zoom down to 3 bars, choose between last-candle-anchored or cursor-anchored scroll zoom, hold `Ctrl` to temporarily switch modes, and configurable bar loading limits.
- **Themes & Custom Backgrounds** — Light and Dark themes across the entire app, session break lines, live countdown label, and optional **custom image / GIF / short animation** chart backgrounds with opacity, blur, tint, and background color controls.
- **Object Tree & Symbol Search** — inspect, select, lock, show/hide, or delete chart objects and search broker symbols scoped to the active account.

### Pine Script® & Indicators
- **77 Built-in Indicators** — native Vela studies (including Volume) accessible from the Indicators panel.
- **Pine Script® v5/v6 Engine** — runs custom scripts inside an isolated Web Worker via `@luxalgo/vela-pinets` and `pinets`.
- **Dockable VS Code–Style Pine Editor** — dock below or beside the chart, resize freely, work across multiple tabs with syntax highlighting, autocomplete, search (`Ctrl+F`), isolated undo/redo, clickable error lines, live `Add to chart` / `Update on chart` sync, and a persistent script library with starter examples.

### Position (Risk/Reward) Tool & Persistent Drawings
- **Enhanced Long & Short Position Tools** — separate toolbar options with interchangeable direction, multi-TP levels, partial-close allocations, break-even and trailing-stop simulation, floating quick-action toolbar, movable/persistent settings dialog, and real-time synced price-axis tags.
- **Full Drawing Persistence** — drawings are saved per symbol in IndexedDB (with synchronous `localStorage` backup) and survive app close/reopen, reloads, and timeframe switches. Drawings are removed only when deleted manually or when that symbol's OHLCV data is deleted from the database.
- **Undo / Redo History** — coordinated chart, drawing, and indicator undo/redo history.

### Bar Replay, Trade Journal & Capture
- **Bar Replay** — cut-point selection, adjustable playback speed, Auto Shift viewport anchoring (automatically disengages on manual pan), and smooth candle-forming animation.
- **Trade Journal** — integrated MT5-connected Trade Journal workspace and metrics dashboard.
- **Screenshots & Recording** — built-in chart screenshot preview, region/canvas selection, and GIF/video recording tools with a GIF editor.
- **Desktop Experience** — custom frameless title bar, splash animation, auto-updater (`electron-updater`), structured logging, supervised Python bridge processes, and startup crash recovery.

---

## Installation

### Windows Installer (Recommended)
Download `fx-freeplay-setup-2.0.0.exe` from the [GitHub Releases](https://github.com/AceWritesCode/fx-freeplay/releases) page and run it.

### Prerequisites for Live MT5 Data
- **Windows** with [MetaTrader 5](https://www.metatrader5.com/) installed
- **Python 3.10+ (x64)** available on `PATH`
- **`MetaTrader5` Python package** (`pip install MetaTrader5`)

The built-in **MT5 Discovery & Setup Wizard** checks these prerequisites and guides you through initial setup.

---

## Running from Source

**Additional Prerequisite:** [Node.js](https://nodejs.org/) (LTS).

```bash
git clone https://github.com/AceWritesCode/fx-freeplay.git
cd fx-freeplay
npm install
npm run build
npm start
```

On Windows, you can also double-click `fx-freeplay-electron.bat` to launch the V2 desktop app.

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite renderer dev server (`app-v2/vite.config.ts`) |
| `npm start` / `npm run dev:electron` | Launch the Electron desktop app |
| `npm run build` | Type-check and build V2 into `app-v2/dist/` |
| `npm run dist` | Build V2 and package the Windows NSIS installer into `release/` |
| `npm test` | Run the V2 Node test suite (`app-v2/tests/*.test.*`) |
| `npm run lint` | Run ESLint |

To run the Python MT5 bridge tests:

```bash
python -m unittest discover -s app-v2/mt5-bridge/tests
```

---

## Project Structure

```text
fx-freeplay/
├── app-v2/
│   ├── electron/       # Electron main process, IPC handlers, live stream & Python supervisor
│   ├── mt5-bridge/     # Python MT5 bridge, SQLite account/environment DBs, coordinators & tests
│   ├── shared/         # Shared timeframe specs
│   ├── src/            # React 19 UI (charting workspace, Pine editor, journal, capture, settings)
│   ├── tests/          # Node unit, integration, and Electron smoke tests
│   └── assets/         # Application icons
├── fx-freeplay-electron.bat
└── package.json        # Root scripts, dependencies, and electron-builder config
```

---

## Project Status

FX Freeplay is now at **Version 2.0.0** — the Electron + Vela + direct MT5 desktop platform.

This release is ready for daily use and testing. A few minor bugs and polish items are being tracked for upcoming `2.0.x` / `2.1` updates, including:
- `request.security()` caching and replay anti-lookahead clamping for Pine Script® (plus an optional Strategy Tester)
- Cancelling superseded cold-timeframe fetches when rapidly switching timeframes

---

## Tech Stack

- **Desktop & Packaging:** Electron 44 · `electron-builder` · `electron-updater`
- **Frontend:** React 19 · TypeScript · Vite 8 · Tailwind CSS v4 · Zustand · Lucide Icons · Chart.js · `react-grid-layout`
- **Charting & Pine Script®:** `@luxalgo/vela` · `@luxalgo/vela-pinets` · `pinets` · CodeMirror 6
- **Data & Capture:** Python 3.10+ (`MetaTrader5`) · SQLite · IndexedDB · `gifenc`

---

## License

MIT
