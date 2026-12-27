/**
 * Real Electron BrowserWindow end-to-end smoke test for:
 * - Symbol Catalog one-time sync & local SQLite search
 * - Mode A (Top-bar & direct-typing Chart Activation) vs Mode B (Watchlist + Addition)
 * - Watchlist symbol selection, deletion preserving metadata/searchability, and failure preservation
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT_DIR = path.resolve(__dirname, '../..');
const APP_V2_DIR = path.resolve(__dirname, '..');
const REPORT_ARG = process.argv.find((a) => a.startsWith('--report='));
const REPORT_PATH = REPORT_ARG ? REPORT_ARG.slice('--report='.length) : process.env.SMOKE_REPORT_PATH;

function writeReport(obj) {
  if (REPORT_PATH) {
    fs.writeFileSync(REPORT_PATH, JSON.stringify(obj), 'utf8');
  }
}

function makeBars(count, basePrice = 1.08, startMs = 1752128400000, stepMs = 300000) {
  const candles = new Array(count);
  for (let i = 0; i < count; i++) {
    const base = basePrice + (i % 40) * 0.0002;
    candles[i] = {
      open_time_ms: startMs + i * stepMs,
      open: base,
      high: base + 0.0005,
      low: base - 0.0004,
      close: base + 0.0002,
      tick_volume: 100 + i,
      real_volume: null,
      spread: 8,
    };
  }
  return candles;
}

function makeHandoff(symbol, timeframe, candles) {
  return {
    status: 'ready',
    import_id: `imp_${symbol}_${timeframe}`,
    account_id: 'acc_smoke',
    source_id: 'src_smoke',
    terminal_id: 'term_smoke',
    login: 35914477,
    server: 'VantageMarkets-Live 21',
    symbol_id: `sym_${symbol.toLowerCase()}`,
    symbol,
    symbol_metadata: { digits: symbol === 'XAUUSD' ? 2 : 5, spread: 8, description: `${symbol} Spot` },
    timeframe,
    candles,
    bar_count: candles.length,
    range_start_ms: candles[0].open_time_ms,
    range_end_ms: candles[candles.length - 1].open_time_ms,
    coverage_segments: [],
    is_complete_history: true,
    safety_ceiling_reached: false,
    is_empty: false,
    gap_report: null,
    warnings: [],
    chart_config: {
      chart_id: 'chart_smoke',
      layout_id: 'layout_smoke',
      slot_index: 0,
      symbol_id: `sym_${symbol.toLowerCase()}`,
      symbol_name: symbol,
      timeframe_id: timeframe,
      chart_style: 'Candles',
      chart_settings_json: '{}',
    },
    environment_state: {
      active_account_id: 'acc_smoke',
      active_terminal_id: 'term_smoke',
      active_layout_id: 'layout_smoke',
      active_chart_id: 'chart_smoke',
      active_mode: 'chart',
    },
  };
}

async function runSmoke() {
  const { createServer } = await import(
    pathToFileURL(path.join(ROOT_DIR, 'node_modules/vite/dist/node/index.js')).href
  );

  const vite = await createServer({
    configFile: path.join(APP_V2_DIR, 'vite.config.ts'),
    server: { port: 0, strictPort: false, middlewareMode: true },
    appType: 'spa',
    logLevel: 'silent',
  });
  const server = http.createServer(vite.middlewares);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;

  const eurusdM5 = makeHandoff('EURUSD', '5m', makeBars(80, 1.08));
  const gbpusdM5 = makeHandoff('GBPUSD', '5m', makeBars(90, 1.27));
  const gbpusdPcM5 = makeHandoff('GBPUSD.pc', '5m', makeBars(120, 1.275));

  let catalogSyncCount = 0;
  let searchQueries = [];
  let loadCalls = [];
  let importCalls = [];
  let refreshCalls = [];
  let deletedWatchlistSymbols = [];

  const catalogSymbols = [
    { name: 'EURUSD', description: 'Euro vs US Dollar', category: 'Forex', digits: 5, spread: 8 },
    { name: 'GBPUSD', description: 'British Pound vs US Dollar', category: 'Forex', digits: 5, spread: 12 },
    { name: 'GBPUSD.pc', description: 'British Pound vs US Dollar (Pro)', category: 'Forex', digits: 5, spread: 6 },
    { name: 'XAUUSD', description: 'Gold vs US Dollar', category: 'Metals', digits: 2, spread: 25 },
    { name: 'US30', description: 'Dow Jones Index', category: 'Indices', digits: 1, spread: 30 },
  ];

  ipcMain.handle('v2:get-app-metadata', async () => ({
    version: '1.1.0',
    platform: process.platform,
    arch: process.arch,
    isPackaged: false,
    userDataPath: app.getPath('userData'),
  }));
  ipcMain.handle('v2:window-is-maximized', async () => false);
  ipcMain.handle('v2:get-recent-logs', async () => []);
  ipcMain.on('v2:app-log', () => {});
  ipcMain.on('v2:update-theme-mode', () => {});
  ipcMain.on('v2:check-for-updates', () => {});

  ipcMain.handle('v2:db-restore-active-chart', async () => ({
    ok: true,
    success: true,
    status: 'restored',
    handoff: eurusdM5,
    account_symbols: [], // Start empty in memory to test one-time syncSymbolCatalog!
  }));

  ipcMain.handle('v2:mt5-sync-symbol-catalog', async () => {
    catalogSyncCount += 1;
    return {
      ok: true,
      success: true,
      source: catalogSyncCount === 1 ? 'mt5' : 'sqlite',
      synced: catalogSyncCount === 1,
      symbols: catalogSymbols,
    };
  });

  ipcMain.handle('v2:db-search-symbol-catalog', async (_ev, params) => {
    const q = String(params?.query || '').trim().toLowerCase();
    const cat = String(params?.category || '').trim();
    searchQueries.push({ q, cat });
    const filtered = catalogSymbols.filter((s) => {
      if (cat && cat !== 'All' && s.category !== cat) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    });
    return { ok: true, success: true, source: 'sqlite', symbols: filtered };
  });

  ipcMain.handle('v2:mt5-load-timeframe-dataset', async (_ev, params) => {
    const sym = String(params?.symbol || '').trim();
    const tf = String(params?.timeframe || '').trim();
    loadCalls.push({ sym, tf });
    if (sym === 'EURUSD' && tf === '5m') {
      return { ok: true, success: true, status: 'ready', handoff: eurusdM5 };
    }
    if (sym === 'GBPUSD' && tf === '5m') {
      return { ok: true, success: true, status: 'ready', handoff: gbpusdM5 };
    }
    return { ok: true, success: true, status: 'needs_import', dataset_exists: false, needs_import: true };
  });

  ipcMain.handle('v2:mt5-switch-timeframe-import', async (ev, params) => {
    const sym = String(params?.symbol || '').trim();
    const tf = String(params?.timeframe || '').trim();
    const switchId = String(params?.switchId || '');
    importCalls.push({ sym, tf });
    if (sym === 'GBPUSD.pc' && tf === '5m') {
      ev?.sender?.send('v2:mt5-timeframe-progress', {
        type: 'progress',
        switch_id: switchId,
        import_id: switchId,
        stage: 'requesting_history',
        percentage: 55,
        message: 'Retrieving GBPUSD.pc (5m) history (chunk 1, 120 bars)...',
      });
      await new Promise((r) => setTimeout(r, 60));
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        handoff: gbpusdPcM5,
      };
    }
    return {
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      error_code: 'MT5_TERMINAL_UNAVAILABLE',
      error_message: `Simulated MT5 disconnect while importing ${sym} (${tf})`,
      recoverable: true,
    };
  });

  ipcMain.handle('v2:mt5-refresh-chart', async (_ev, params) => {
    const sym = String(params?.symbol || '').trim();
    const tf = String(params?.timeframe || '').trim();
    refreshCalls.push({ sym, tf });
    return {
      type: 'success',
      ok: true,
      success: true,
      cancelled: false,
      result: {
        status: 'up_to_date',
        updated: false,
        symbol: sym,
        timeframe: tf,
      },
    };
  });

  ipcMain.handle('v2:db-delete-watchlist-symbol', async (_ev, params) => {
    deletedWatchlistSymbols.push(String(params?.symbolName || ''));
    return { ok: true, success: true, deleted_candles: 90, metadata_preserved: true };
  });

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: '#131722',
    webPreferences: {
      preload: path.join(APP_V2_DIR, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    if (details && details.level === 'warning' && String(details.message).includes('DEBUG_SWITCH_STALE')) {
      console.error('RENDERER_WARN:', details.message);
    }
    if (details && details.level === 'error') {
      consoleErrors.push(details.message || String(details));
    }
  });

  try {
    await win.loadURL(baseUrl);

    // 1. Navigate Home -> Enter Charts -> wait for EURUSD 5m
    await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
          if (btn) { btn.click(); break; }
          await new Promise((r) => setTimeout(r, 40));
        }
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          if (host && !loading && host.getAttribute('data-symbol') === 'EURUSD') return true;
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error('Timed out waiting for initial EURUSD chart');
      })()
    `);

    // 2. Mode A: Open Symbol Search via Top Bar, search partial/case-insensitive "gbp", select GBPUSD
    const modeAResult = await win.webContents.executeJavaScript(`
      (async () => {
        const topSearchBtn = document.querySelector('button[title="Search Symbols (Ctrl+K)"]');
        if (!topSearchBtn) throw new Error('Top bar symbol search button not found');
        topSearchBtn.click();
        const deadline = Date.now() + 8000;
        let input = null;
        while (Date.now() < deadline) {
          input = document.querySelector('[role="dialog"][aria-label="Symbol Search"] input');
          const dialogText = document.querySelector('[role="dialog"][aria-label="Symbol Search"]')?.textContent || '';
          if (input && dialogText.includes('Switch Chart Symbol') && dialogText.includes('GBPUSD')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!input) throw new Error('SymbolSearchModal did not open with catalog');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'gbp');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 180));
        const gbpBtn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Symbol Search"] button')).find((b) => {
          const txt = b.textContent || '';
          return txt.includes('GBPUSD') && !txt.includes('GBPUSD.pc');
        });
        if (!gbpBtn) throw new Error('GBPUSD not found after partial lowercase search');
        gbpBtn.click();
        const switchDeadline = Date.now() + 12000;
        while (Date.now() < switchDeadline) {
          const dialogOpen = Boolean(document.querySelector('[role="dialog"][aria-label="Symbol Search"]'));
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const sidebarText = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
          if (!dialogOpen && host && host.getAttribute('data-symbol') === 'GBPUSD' && sidebarText.includes('GBPUSD')) {
            return {
              symbol: host.getAttribute('data-symbol'),
              tf: host.getAttribute('data-timeframe'),
              inWatchlist: sidebarText.includes('GBPUSD'),
              dialogClosed: true,
            };
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        const lastHost = document.querySelector('[data-testid="vela-chart-container"]');
        const lastDialog = document.querySelector('[role="dialog"][aria-label="Symbol Search"]');
        const lastSidebar = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
        throw new Error('Timed out switching to GBPUSD via Mode A. dialogOpen=' + Boolean(lastDialog) + ' symbol=' + lastHost?.getAttribute('data-symbol') + ' loading=' + Boolean(document.querySelector('[data-testid="vela-chart-loading"]')) + ' sidebar=' + JSON.stringify(lastSidebar));
      })()
    `);
    assert.equal(modeAResult.symbol, 'GBPUSD');
    assert.equal(modeAResult.tf, '5m');
    assert.equal(modeAResult.inWatchlist, true);
    assert.equal(catalogSyncCount, 1, 'Symbol catalog must sync once from MT5');

    // 3. Mode A Failure Preservation: Search US30 (missing + MT5 fails) -> GBPUSD stays intact, US30 NOT added to watchlist
    const modeAFailResult = await win.webContents.executeJavaScript(`
      (async () => {
        const topSearchBtn = document.querySelector('button[title="Search Symbols (Ctrl+K)"]');
        topSearchBtn.click();
        const deadline = Date.now() + 6000;
        let us30Btn = null;
        while (Date.now() < deadline) {
          us30Btn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Symbol Search"] button')).find((b) => (b.textContent || '').includes('US30'));
          if (us30Btn) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!us30Btn) throw new Error('US30 not found in catalog');
        us30Btn.click();
        await new Promise((r) => setTimeout(r, 350));
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const sidebarText = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
        return {
          symbolAfterFail: host?.getAttribute('data-symbol'),
          tfAfterFail: host?.getAttribute('data-timeframe'),
          us30InWatchlist: sidebarText.includes('US30'),
        };
      })()
    `);
    assert.equal(modeAFailResult.symbolAfterFail, 'GBPUSD');
    assert.equal(modeAFailResult.tfAfterFail, '5m');
    assert.equal(modeAFailResult.us30InWatchlist, false);

    // 4. Mode B (Watchlist + Button): Add XAUUSD -> adds to watchlist, NO load/import/refresh, GBPUSD chart untouched
    const loadsBeforePlus = loadCalls.length;
    const importsBeforePlus = importCalls.length;
    const refreshesBeforePlus = refreshCalls.length;
    const modeBResult = await win.webContents.executeJavaScript(`
      (async () => {
        const plusBtn = document.querySelector('button[title="Search & Add Symbol (MT5)"]');
        if (!plusBtn) throw new Error('Watchlist + button not found');
        plusBtn.click();
        const deadline = Date.now() + 5000;
        let xauBtn = null;
        while (Date.now() < deadline) {
          const dialogText = document.querySelector('[role="dialog"][aria-label="Symbol Search"]')?.textContent || '';
          xauBtn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Symbol Search"] button')).find((b) => (b.textContent || '').includes('XAUUSD'));
          if (dialogText.includes('Add to Watchlist') && xauBtn) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!xauBtn) throw new Error('XAUUSD not found in Mode B dialog');
        xauBtn.click();
        await new Promise((r) => setTimeout(r, 200));
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const sidebarText = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
        return {
          symbolAfterPlus: host?.getAttribute('data-symbol'),
          xauInWatchlist: sidebarText.includes('XAUUSD'),
          dialogClosed: !document.querySelector('[role="dialog"][aria-label="Symbol Search"]'),
        };
      })()
    `);
    assert.equal(modeBResult.symbolAfterPlus, 'GBPUSD');
    assert.equal(modeBResult.xauInWatchlist, true);
    assert.equal(modeBResult.dialogClosed, true);
    assert.equal(loadCalls.length, loadsBeforePlus, 'Mode B must not load OHLCV');
    assert.equal(importCalls.length, importsBeforePlus, 'Mode B must not import OHLCV');
    assert.equal(refreshCalls.length, refreshesBeforePlus, 'Mode B must not trigger refresh');
    assert.equal(catalogSyncCount, 1, 'Opening search again must not re-query MT5');

    // 5. Watchlist selection: click EURUSD in watchlist -> switches back to EURUSD 5m + triggers refresh
    const watchlistSelectResult = await win.webContents.executeJavaScript(`
      (async () => {
        const row = Array.from(document.querySelectorAll('[data-workspace-sidebar="true"] [role="button"]')).find((el) => (el.textContent || '').includes('EURUSD'));
        if (!row) throw new Error('EURUSD watchlist row not found');
        row.click();
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (host && host.getAttribute('data-symbol') === 'EURUSD') {
            return { symbol: host.getAttribute('data-symbol'), tf: host.getAttribute('data-timeframe') };
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error('Timed out switching to EURUSD from watchlist');
      })()
    `);
    assert.equal(watchlistSelectResult.symbol, 'EURUSD');
    assert.equal(watchlistSelectResult.tf, '5m');

    // 6. Direct typing shortcut opens Symbol Search in Chart Activation Mode
    const directTypeResult = await win.webContents.executeJavaScript(`
      (async () => {
        document.body.focus();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        const dialog = document.querySelector('[role="dialog"][aria-label="Symbol Search"]');
        const input = dialog?.querySelector('input');
        const res = {
          opened: Boolean(dialog),
          isChartMode: (dialog?.textContent || '').includes('Switch Chart Symbol'),
          prefilledValue: input?.value || '',
        };
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return res;
      })()
    `);
    assert.equal(directTypeResult.opened, true);
    assert.equal(directTypeResult.isChartMode, true);
    assert.equal(directTypeResult.prefilledValue, 'G');

    // 6B. Watchlist missing-history import (GBPUSD.pc), failure preservation (XAUUSD), and rapid selection (GBPUSD -> EURUSD)
    const watchlistImportAndRapidResult = await win.webContents.executeJavaScript(`
      (async () => {
        const plusBtn = document.querySelector('button[title="Search & Add Symbol (MT5)"]');
        plusBtn.click();
        const deadline = Date.now() + 8000;
        let pcBtn = null;
        while (Date.now() < deadline) {
          pcBtn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Symbol Search"] button')).find((b) => (b.textContent || '').includes('GBPUSD.pc'));
          if (pcBtn) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!pcBtn) throw new Error('GBPUSD.pc not found in Mode B dialog');
        pcBtn.click();
        await new Promise((r) => setTimeout(r, 120));

        const pcRow = Array.from(document.querySelectorAll('[data-workspace-sidebar="true"] [role="button"]')).find((el) => (el.textContent || '').includes('GBPUSD.pc'));
        if (!pcRow) throw new Error('GBPUSD.pc watchlist row not found');
        pcRow.click();
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          if (host && !loading && host.getAttribute('data-symbol') === 'GBPUSD.pc') break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const importedSymbol = document.querySelector('[data-testid="vela-chart-container"]')?.getAttribute('data-symbol');

        // Select failing watchlist symbol XAUUSD -> loading clears & GBPUSD.pc remains intact
        const xauRow = Array.from(document.querySelectorAll('[data-workspace-sidebar="true"] [role="button"]')).find((el) => (el.textContent || '').includes('XAUUSD'));
        xauRow.click();
        await new Promise((r) => setTimeout(r, 350));
        const symbolAfterFail = document.querySelector('[data-testid="vela-chart-container"]')?.getAttribute('data-symbol');
        const loadingAfterFail = Boolean(document.querySelector('[data-testid="vela-chart-loading"]'));

        // Rapidly select GBPUSD then EURUSD -> final chart is EURUSD & loading clears
        const gbpRow = Array.from(document.querySelectorAll('[data-workspace-sidebar="true"] [role="button"]')).find((el) => {
          const t = el.textContent || '';
          return t.includes('GBPUSD') && !t.includes('GBPUSD.pc');
        });
        const eurRow = Array.from(document.querySelectorAll('[data-workspace-sidebar="true"] [role="button"]')).find((el) => (el.textContent || '').includes('EURUSD'));
        gbpRow.click();
        eurRow.click();
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          if (host && !loading && host.getAttribute('data-symbol') === 'EURUSD') break;
          await new Promise((r) => setTimeout(r, 40));
        }
        return {
          importedSymbol,
          symbolAfterFail,
          loadingAfterFail,
          rapidFinalSymbol: document.querySelector('[data-testid="vela-chart-container"]')?.getAttribute('data-symbol'),
          rapidFinalLoading: Boolean(document.querySelector('[data-testid="vela-chart-loading"]')),
        };
      })()
    `);
    assert.equal(watchlistImportAndRapidResult.importedSymbol, 'GBPUSD.pc');
    assert.equal(watchlistImportAndRapidResult.symbolAfterFail, 'GBPUSD.pc');
    assert.equal(watchlistImportAndRapidResult.loadingAfterFail, false);
    assert.equal(watchlistImportAndRapidResult.rapidFinalSymbol, 'EURUSD');
    assert.equal(watchlistImportAndRapidResult.rapidFinalLoading, false);

    // 7. Watchlist removal: remove XAUUSD -> deletedWatchlistSymbols IPC called -> XAUUSD gone from watchlist -> still searchable in Symbol Search
    const deleteResult = await win.webContents.executeJavaScript(`
      (async () => {
        const removeBtn = document.querySelector('button[aria-label="Remove XAUUSD from watchlist"]');
        if (!removeBtn) throw new Error('Remove XAUUSD button not found');
        removeBtn.click();
        const deadline = Date.now() + 5000;
        let confirmBtn = null;
        while (Date.now() < deadline) {
          confirmBtn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Remove Watchlist Symbol"] button')).find((b) => (b.textContent || '').trim() === 'Remove');
          if (confirmBtn) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!confirmBtn) throw new Error('Remove confirmation button not found');
        confirmBtn.click();
        while (Date.now() < deadline) {
          const sidebarText = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
          if (!document.querySelector('[role="dialog"][aria-label="Remove Watchlist Symbol"]') && !sidebarText.includes('XAUUSD')) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const sidebarAfterDelete = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';

        // Verify XAUUSD metadata is still searchable in Symbol Search
        const plusBtn = document.querySelector('button[title="Search & Add Symbol (MT5)"]');
        plusBtn.click();
        let xauStillSearchable = false;
        while (Date.now() < deadline) {
          const xauBtn = Array.from(document.querySelectorAll('[role="dialog"][aria-label="Symbol Search"] button')).find((b) => (b.textContent || '').includes('XAUUSD'));
          if (xauBtn) { xauStillSearchable = true; break; }
          await new Promise((r) => setTimeout(r, 40));
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return {
          xauInWatchlistAfterDelete: sidebarAfterDelete.includes('XAUUSD'),
          xauStillSearchable,
        };
      })()
    `);
    assert.equal(deleteResult.xauInWatchlistAfterDelete, false);
    assert.equal(deleteResult.xauStillSearchable, true);
    assert.ok(deletedWatchlistSymbols.includes('XAUUSD'), 'deleteWatchlistSymbol IPC must be called for XAUUSD');

    // 8. Persistence across restart/reload: GBPUSD remains in watchlist, XAUUSD stays removed
    await win.webContents.reload();
    const restartResult = await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
          if (btn) { btn.click(); break; }
          await new Promise((r) => setTimeout(r, 40));
        }
        while (Date.now() < deadline) {
          const sidebarText = document.querySelector('[data-workspace-sidebar="true"]')?.textContent || '';
          if (sidebarText.includes('GBPUSD')) {
            return {
              gbpInWatchlistAfterReload: sidebarText.includes('GBPUSD'),
              xauInWatchlistAfterReload: sidebarText.includes('XAUUSD'),
            };
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error('Timed out waiting for persisted watchlist after reload');
      })()
    `);
    assert.equal(restartResult.gbpInWatchlistAfterReload, true);
    assert.equal(restartResult.xauInWatchlistAfterReload, false);

    assert.equal(consoleErrors.length, 0, `Expected 0 console errors, saw: ${consoleErrors.join(' | ')}`);
    const summary = {
      status: 'pass',
      catalogSyncCount,
      modeAResult,
      modeAFailResult,
      modeBResult,
      watchlistSelectResult,
      directTypeResult,
      deleteResult,
      restartResult,
    };
    writeReport(summary);
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    console.error('IPC_COUNTS:', JSON.stringify({ catalogSyncCount, searchQueries, loadCalls, importCalls, refreshCalls, consoleErrors }));
    throw err;
  } finally {
    win.destroy();
    server.close();
    await vite.close();
  }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    await runSmoke();
    app.exit(0);
  } catch (err) {
    const text = err && err.stack ? err.stack : String(err);
    writeReport({ status: 'failed', error: text });
    console.error('SYMBOL_SEARCH_SMOKE_FAIL:', text);
    app.exit(1);
  }
});
