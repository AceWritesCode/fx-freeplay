/**
 * Real Electron BrowserWindow integration smoke test for Phase 3A.
 *
 * 1. Reads the actual verified EURUSD 5m candles (99,976 bars) read-only from the
 *    existing %APPDATA%/FX Freeplay/Data SQLite database (falls back to 99,976 synthetic
 *    bars if no local DB is present).
 * 2. Serves the real V2 React app via Vite middleware + launches a real Electron BrowserWindow.
 * 3. Drives ChartingWorkspacePage -> Setup Wizard -> Import Chart Data -> Vela initialization:
 *    - Verifies Mt5ImportScreen appears, auto-closes ONLY after Vela initializes,
 *    - Confirms zero "Data Ready — Done" or "Verified Dataset Ready" placeholders exist,
 *    - Confirms real @luxalgo/vela <canvas> elements mount with non-zero size & painted pixels,
 *    - Confirms window resize updates canvas dimensions cleanly and unmounting destroys cleanly.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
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

function loadRealImportedEurusdDataset() {
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(APP_V2_DIR, 'mt5-bridge'))})
from db.environment_db import EnvironmentDatabaseManager
from db.account_db import AccountDatabaseManager
env = EnvironmentDatabaseManager()
summary = env.get_environment_summary()
accounts = summary.get("accounts") or []
for a in accounts:
    try:
        acct = AccountDatabaseManager()
        rd = acct.read_verified_ohlcv(a["account_id"], "EURUSD", "5m", account_folder=a["account_folder"])
        if rd["bar_count"] > 0:
            candles = rd["candles"]
            print(json.dumps({
                "source": "real_sqlite",
                "account": a,
                "bar_count": rd["bar_count"],
                "range_start_ms": rd["range_start_ms"],
                "range_end_ms": rd["range_end_ms"],
                "symbol_metadata": rd.get("symbol_metadata") or {"digits": 5},
                "candles": candles,
            }))
            sys.exit(0)
    except Exception:
        pass
print(json.dumps({"source": "fallback"}))
`;
  try {
    const out = execFileSync(process.env.FX_FREEPLAY_PYTHON || 'python', ['-c', pyCode], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(out.trim());
    if (parsed.source === 'real_sqlite' && Array.isArray(parsed.candles) && parsed.candles.length > 0) {
      return parsed;
    }
  } catch (err) {
    console.warn('[smoke] Could not read local SQLite dataset, using 99,976 synthetic bars:', err.message);
  }

  const count = 99976;
  const startMs = 1752128400000;
  const candles = new Array(count);
  for (let i = 0; i < count; i++) {
    const base = 1.08 + (i % 180) * 0.00005;
    candles[i] = {
      open_time_ms: startMs + i * 300000,
      open: base,
      high: base + 0.0004,
      low: base - 0.0003,
      close: base + 0.0001,
      tick_volume: 100 + (i % 40),
      real_volume: null,
      spread: 8,
    };
  }
  return {
    source: 'synthetic_99976',
    account: {
      account_id: 'acc_smoke',
      source_id: 'src_smoke',
      login: 35914477,
      server: 'VantageMarkets-Live 21',
      last_terminal_id: 'term_smoke',
    },
    bar_count: count,
    range_start_ms: startMs,
    range_end_ms: startMs + (count - 1) * 300000,
    symbol_metadata: { digits: 5 },
    candles,
  };
}

async function runSmoke() {
  const dataset = loadRealImportedEurusdDataset();
  console.log(
    `[smoke] Loaded dataset source=${dataset.source}, bars=${dataset.bar_count}, range=${dataset.range_start_ms}..${dataset.range_end_ms}`
  );

  const viteModUrl = pathToFileURL(path.join(ROOT_DIR, 'node_modules/vite/dist/node/index.js')).href;
  const { createServer } = await import(viteModUrl);

  const vite = await createServer({
    configFile: path.join(APP_V2_DIR, 'vite.config.ts'),
    server: {
      middlewareMode: true,
      hmr: false,
    },
    appType: 'custom',
    logLevel: 'silent',
  });

  const server = http.createServer((req, res) => {
    if (req.url === '/__vela_smoke_harness.tsx') {
      res.setHeader('Content-Type', 'application/javascript');
      res.end('');
      return;
    }
    vite.middlewares(req, res, async () => {
      try {
        const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vela Phase 3A Smoke</title>
  </head>
  <body style="margin:0;width:100vw;height:100vh;overflow:hidden;background:#131722;">
    <div id="root" style="width:100%;height:100%;"></div>
    <script type="module">
      import '/src/index.css';
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ChartingWorkspacePage } from '/src/features/charting-workspace/ChartingWorkspacePage.tsx';
      const rootEl = document.getElementById('root');
      const root = createRoot(rootEl);
      root.render(React.createElement(ChartingWorkspacePage, { onNavigateHome: () => {} }));
      window.__unmountSmokeWorkspace = () => root.unmount();
    </script>
  </body>
</html>`;
        const transformed = await vite.transformIndexHtml(req.url || '/', html);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html');
        res.end(transformed);
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err?.stack || err));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/`;

  // Wire mock IPC ONLY for discovery + returning the pre-read real 99,976-candle SQLite handoff
  ipcMain.handle('v2:mt5-discover-environment', async (_e, { requestId }) => ({
    requestId,
    ok: true,
    python_installed: true,
    mt5_library_installed: true,
    terminals: [
      {
        id: 'term_smoke',
        name: 'MetaTrader 5',
        exe_path: 'C:\\Program Files\\MetaTrader 5\\terminal64.exe',
        data_path: 'C:\\Users\\Smoke\\AppData\\Roaming\\MetaQuotes\\Terminal\\ABC',
        is_portable: false,
      },
    ],
  }));

  ipcMain.handle('v2:mt5-inspect-terminal', async (_e, { requestId }) => ({
    requestId,
    ok: true,
    terminal_verified: true,
    broker_connected: true,
    known_servers: ['VantageMarkets-Live 21'],
    active_account: {
      login: 35914477,
      server: 'VantageMarkets-Live 21',
      name: 'Smoke Account',
      company: 'Vantage Markets',
      is_authenticated: true,
      is_connected: true,
    },
    accounts: [
      {
        login: 35914477,
        server: 'VantageMarkets-Live 21',
        name: 'Smoke Account',
        company: 'Vantage Markets',
        is_authenticated: true,
        is_connected: true,
      },
    ],
  }));

  ipcMain.handle('v2:mt5-detect-active-chart', async (_e, { requestId }) => ({
    requestId,
    ok: true,
    detected: true,
    status: 'detected',
    account_disconnected: false,
    chart: {
      symbol: 'EURUSD',
      timeframe: '5m',
      raw_timeframe: 'M5',
    },
  }));

  ipcMain.handle('v2:mt5-import-chart', async (event, params) => {
    const sender = event.sender;
    sender.send('v2:mt5-import-progress', {
      type: 'progress',
      import_id: params.importId,
      stage: 'saving_data',
      percentage: 92,
      message: 'Verified SQLite candle batch ready.',
      elapsed_ms: 15,
    });
    // Hold briefly so Chromium paints the scoped in-canvas import screen for layout assertions
    await new Promise((r) => setTimeout(r, 250));
    return {
      type: 'success',
      ok: true,
      success: true,
      cancelled: false,
      import_id: params.importId,
      handoff: {
        status: 'ready',
        import_id: params.importId,
        account_id: dataset.account.account_id || 'acc_smoke',
        source_id: dataset.account.source_id || 'src_smoke',
        terminal_id: dataset.account.last_terminal_id || 'term_smoke',
        login: 35914477,
        server: 'VantageMarkets-Live 21',
        symbol_id: 'sym_eurusd',
        symbol: 'EURUSD',
        symbol_metadata: dataset.symbol_metadata,
        timeframe: '5m',
        candles: dataset.candles,
        bar_count: dataset.bar_count,
        range_start_ms: dataset.range_start_ms,
        range_end_ms: dataset.range_end_ms,
        coverage_segments: [],
        is_complete_history: true,
        safety_ceiling_reached: false,
        is_empty: false,
        gap_report: null,
        warnings: [],
        chart_config: {},
        environment_state: {},
      },
    };
  });

  ipcMain.handle('v2:mt5-cancel-import', async (_e, id) => ({
    ok: true,
    found: false,
    alreadyCompleted: true,
    import_id: id,
  }));

  // Force clean empty initial state so this smoke test specifically exercises fresh MT5 Wizard -> Import -> Vela mount
  ipcMain.handle('v2:db-restore-active-chart', async () => ({
    ok: true,
    success: true,
    status: 'empty',
    reason: 'SMOKE_FORCED_EMPTY',
    has_active_chart: false,
    handoff: null,
  }));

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
    if (details && details.level === 'error') {
      consoleErrors.push(details.message || String(details));
    }
  });

  try {
    await win.loadURL(baseUrl);

    // Wait for Connect MT5 button on empty workspace, click through Steps 1 -> 4 -> Import Chart Data
    await win.webContents.executeJavaScript(`
      (async () => {
        const waitForText = async (regex, timeoutMs = 15000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const buttons = Array.from(document.querySelectorAll('button'));
            const match = buttons.find((b) => !b.disabled && regex.test(b.textContent || ''));
            if (match) return match;
            await new Promise((r) => setTimeout(r, 40));
          }
          throw new Error(
            'Timed out waiting for button ' + regex + '; buttons=' +
            JSON.stringify(Array.from(document.querySelectorAll('button')).map((b) => ({ text: (b.textContent || '').trim(), disabled: b.disabled })))
          );
        };

        const waitForRoleMatch = async (selector, regex, timeoutMs = 15000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const items = Array.from(document.querySelectorAll(selector));
            const match = items.find((el) => regex.test(el.textContent || ''));
            if (match) return match;
            await new Promise((r) => setTimeout(r, 40));
          }
          throw new Error('Timed out waiting for ' + selector + ' matching ' + regex);
        };

        (await waitForText(/Connect MT5/)).click();
        (await waitForText(/^Continue$/)).click();
        (await waitForRoleMatch('[role="button"]', /terminal64\.exe/)).click();
        (await waitForText(/Verify Terminal & Account/)).click();
        (await waitForRoleMatch('[data-account-login="35914477"]', /35914477/)).click();
        (await waitForText(/Detect Active Chart/)).click();
        (await waitForText(/Import Chart Data/)).click();

        // Wait for scoped import screen to appear inside <main data-testid="workspace-chart-area">
        let importLayoutDuringImport = null;
        const importDeadline = Date.now() + 10000;
        while (Date.now() < importDeadline) {
          const importScreen = document.querySelector('[data-testid="standalone-import-screen"]');
          const chartArea = document.querySelector('[data-testid="workspace-chart-area"]');
          if (importScreen && chartArea) {
            const ir = importScreen.getBoundingClientRect();
            const mr = chartArea.getBoundingClientRect();
            const watchlistVisible = Array.from(document.querySelectorAll('h2, span, div')).some(
              (el) => (el.textContent || '').trim() === 'Watchlist' && el.getBoundingClientRect().width > 0
            );
            importLayoutDuringImport = {
              importRect: { top: Math.round(ir.top), left: Math.round(ir.left), right: Math.round(ir.right), bottom: Math.round(ir.bottom), w: Math.round(ir.width), h: Math.round(ir.height) },
              mainRect: { top: Math.round(mr.top), left: Math.round(mr.left), right: Math.round(mr.right), bottom: Math.round(mr.bottom), w: Math.round(mr.width), h: Math.round(mr.height) },
              watchlistVisible,
            };
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }

        // Wait directly for standalone import screen to auto-close AND Vela canvas to mount!
        let sawVelaLoading = false;
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          const importScreen = document.querySelector('[data-testid="standalone-import-screen"]');
          const velaHost = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          if (loading && !importScreen) {
            sawVelaLoading = true;
          }
          const canvases = velaHost ? velaHost.querySelectorAll('canvas') : [];
          if (!importScreen && velaHost && !loading && canvases.length > 0) {
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }

        // Wait 2 animation frames so Vela paints pixels cleanly
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        window.__smokeImportLayout = importLayoutDuringImport;
        window.__smokeSawVelaLoading = sawVelaLoading;
      })()
    `);

    const snapshotBeforeResize = await win.webContents.executeJavaScript(`
      (() => {
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const canvases = host ? Array.from(host.querySelectorAll('canvas')) : [];
        const rect = host ? host.getBoundingClientRect() : null;
        return {
          importLayoutDuringImport: window.__smokeImportLayout || null,
          sawVelaLoading: Boolean(window.__smokeSawVelaLoading),
          hasImportScreen: Boolean(document.querySelector('[data-testid="standalone-import-screen"]')),
          hasDataReadyButton: document.body.innerText.includes('Data Ready — Done'),
          hasVerifiedPlaceholder: document.body.innerText.includes('Verified Dataset Ready'),
          hasChartError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
          symbolAttr: host?.getAttribute('data-symbol'),
          tfAttr: host?.getAttribute('data-timeframe'),
          barCountAttr: Number(host?.getAttribute('data-bar-count') || '0'),
          hostRect: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
          canvasCount: canvases.length,
          canvasSizes: canvases.map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight })),
        };
      })()
    `);

    assert.ok(snapshotBeforeResize.importLayoutDuringImport, 'Must observe scoped import screen during active import');
    const { importRect, mainRect, watchlistVisible } = snapshotBeforeResize.importLayoutDuringImport;
    assert.ok(mainRect.top > 20, 'Top VelaHeader must remain above workspace-chart-area during import');
    assert.ok(mainRect.left > 20, 'Left drawing toolbar must remain to the left of workspace-chart-area during import');
    assert.equal(watchlistVisible, true, 'Right Watchlist sidebar must remain visible during import');
    assert.ok(
      importRect.top >= mainRect.top - 1 &&
        importRect.left >= mainRect.left - 1 &&
        importRect.right <= mainRect.right + 1 &&
        importRect.bottom <= mainRect.bottom + 1,
      `Import screen (${JSON.stringify(importRect)}) must stay scoped strictly inside workspace-chart-area (${JSON.stringify(mainRect)})`
    );

    assert.equal(snapshotBeforeResize.hasImportScreen, false, 'Import screen must auto-close after Vela init');
    assert.equal(snapshotBeforeResize.hasDataReadyButton, false, 'Must not show Data Ready — Done');
    assert.equal(snapshotBeforeResize.hasVerifiedPlaceholder, false, 'Must not show Verified Dataset Ready');
    assert.equal(snapshotBeforeResize.hasChartError, false, 'Must not show chart error');
    assert.equal(snapshotBeforeResize.symbolAttr, 'EURUSD');
    assert.equal(snapshotBeforeResize.tfAttr, '5m');
    assert.equal(snapshotBeforeResize.barCountAttr, dataset.bar_count);
    assert.ok(snapshotBeforeResize.hostRect.w > 400 && snapshotBeforeResize.hostRect.h > 300);
    assert.ok(snapshotBeforeResize.canvasCount >= 2, 'Expected Vela layered canvases');
    assert.ok(
      snapshotBeforeResize.canvasSizes.every((s) => s.w > 0 && s.h > 0),
      'Every Vela canvas must have positive backing size'
    );

    // Capture a real rendered window pixel bitmap to prove pixels are painted in Chromium
    const image = await win.webContents.capturePage();
    const scratchDir = 'C:/Users/Himanshu/.gemini/antigravity/brain/598df38b-66b0-4f34-a23f-f421567c4f0e/scratch';
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.writeFileSync(path.join(scratchDir, 'vela-workspace-smoke.png'), image.toPNG());
    const bitmap = image.toBitmap();
    let nonBackgroundPixels = 0;
    // Sample every 40th pixel checking for non-#131722 (R=19,G=23,B=34) painted canvas/UI pixels
    for (let i = 0; i < bitmap.length; i += 160) {
      const b = bitmap[i];
      const g = bitmap[i + 1];
      const r = bitmap[i + 2];
      if (Math.abs(r - 19) > 6 || Math.abs(g - 23) > 6 || Math.abs(b - 34) > 6) {
        nonBackgroundPixels += 1;
      }
    }
    assert.ok(nonBackgroundPixels > 200, 'Expected real painted chart & workspace pixels in Chromium');

    // Verify UI Restoration behaviors in live Chromium:
    // 1) Native Vela Statusline & hidden VelaWorkspace topbar & no duplicate custom CANDLES badge
    // 2) Watchlist shows imported EURUSD item
    // 3) Classic 52px Drawing Toolbar + flyout opens and arms Trend Line tool
    // 4) Native Vela right-click Context Menu opens and shows Settings..., opening Vela settings dialog
    const uiRestorationChecks = await win.webContents.executeJavaScript(`
      (async () => {
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const statusline = host?.querySelector('.vela-statusline');
        const statuslineText = (statusline?.textContent || '').trim();
        const velaTopbar = host?.querySelector('.vela-widget-topbar');
        const topbarHeight = velaTopbar ? Math.round(velaTopbar.getBoundingClientRect().height) : 0;

        // Check no duplicate V2 custom badge ("CANDLES" inside chart-slot-0)
        const slotEl = document.querySelector('[data-testid="chart-slot-0"]');
        const customBadgePresent = Array.from(slotEl?.querySelectorAll('span') || []).some(
          (s) => (s.textContent || '').trim() === 'CANDLES'
        );

        // Check Watchlist shows EURUSD
        const watchlistHasEurUsd = Array.from(document.querySelectorAll('[role="button"]')).some(
          (el) => /EURUSD/.test(el.textContent || '') && el.closest('[style*="width"]')
        );

        // Check Classic Drawing Toolbar width === 52px and arm Trend Line from flyout
        const toolbar = document.querySelector('[data-testid="vela-drawing-toolbar"]');
        const toolbarWidth = toolbar ? Math.round(toolbar.getBoundingClientRect().width) : 0;
        const linesFlyoutBtn = toolbar?.querySelector('button[aria-label="Trend Line Tools Flyout"]');
        linesFlyoutBtn?.click();
        await new Promise((r) => setTimeout(r, 60));
        const trendlineBtn = Array.from(document.querySelectorAll('button')).find((b) => /Trend Line/.test(b.textContent || '') && b.closest('.fixed'));
        const sawFlyoutTrendline = Boolean(trendlineBtn);
        trendlineBtn?.click();
        await new Promise((r) => setTimeout(r, 40));

        // Reset cursor via Escape before right-click context menu test
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));

        // Right-click inside Vela canvas to open native context menu
        const plotTarget = host?.querySelector('canvas');
        const plotRect = plotTarget?.getBoundingClientRect();
        let contextMenuOpened = false;
        let hasSettingsItem = false;
        let settingsOpened = false;
        if (plotTarget && plotRect) {
          plotTarget.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: Math.round(plotRect.left + plotRect.width / 2),
              clientY: Math.round(plotRect.top + plotRect.height / 2),
            })
          );
          await new Promise((r) => setTimeout(r, 120));
          const menuEls = Array.from(document.querySelectorAll('[role="menu"], .vela-menu, .vela-context-menu, [class*="menu"]'));
          const settingsMenuItem = Array.from(document.querySelectorAll('button, [role="menuitem"], div')).find(
            (el) => /^Settings(\.\.\.|…)?$/.test((el.textContent || '').trim()) && el.getBoundingClientRect().height > 0
          );
          contextMenuOpened = menuEls.some((el) => el.getBoundingClientRect().height > 0) || Boolean(settingsMenuItem);
          hasSettingsItem = Boolean(settingsMenuItem);
          if (settingsMenuItem) {
            settingsMenuItem.click();
            await new Promise((r) => setTimeout(r, 120));
            settingsOpened = Boolean(
              document.querySelector('[role="dialog"], .vela-dialog, .vela-settings') ||
                Array.from(document.querySelectorAll('div, span, h2')).some(
                  (el) => /^(Chart )?Settings$/i.test((el.textContent || '').trim()) && el.getBoundingClientRect().height > 0
                )
            );
            // Close settings cleanly
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await new Promise((r) => setTimeout(r, 60));
          }
        }

        return {
          hasStatusline: Boolean(statusline && statusline.getBoundingClientRect().height > 0),
          statuslineText,
          topbarHeight,
          customBadgePresent,
          watchlistHasEurUsd,
          toolbarWidth,
          sawFlyoutTrendline,
          contextMenuOpened,
          hasSettingsItem,
          settingsOpened,
        };
      })()
    `);
    assert.equal(uiRestorationChecks.hasStatusline, true, 'Expected native Vela statusline to render');
    assert.match(uiRestorationChecks.statuslineText, /EURUSD/i, 'Native statusline must show EURUSD');
    assert.equal(uiRestorationChecks.topbarHeight, 0, 'Duplicate VelaWorkspace topbar must be hidden (0px)');
    assert.equal(uiRestorationChecks.customBadgePresent, false, 'Custom V2 duplicate CANDLES badge must be removed');
    assert.equal(uiRestorationChecks.watchlistHasEurUsd, true, 'Watchlist must contain EURUSD after import');
    assert.equal(uiRestorationChecks.toolbarWidth, 52, 'Left drawing toolbar must match classic 52px width');
    assert.equal(uiRestorationChecks.sawFlyoutTrendline, true, 'Drawing flyout must display Trend Line tool');
    assert.equal(uiRestorationChecks.contextMenuOpened, true, 'Right-click on chart must open native Vela context menu');
    assert.equal(uiRestorationChecks.hasSettingsItem, true, 'Native Vela context menu must expose Settings...');
    assert.equal(uiRestorationChecks.settingsOpened, true, 'Clicking Settings... must open native Vela Settings dialog');

    // Verify container resize propagation
    win.setContentSize(960, 620);
    await new Promise((r) => setTimeout(r, 250));
    const snapshotAfterResize = await win.webContents.executeJavaScript(`
      (() => {
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const rect = host ? host.getBoundingClientRect() : null;
        return { w: Math.round(rect.width), h: Math.round(rect.height) };
      })()
    `);
    assert.ok(
      snapshotAfterResize.w < snapshotBeforeResize.hostRect.w &&
        snapshotAfterResize.h < snapshotBeforeResize.hostRect.h,
      'Expected Vela container to resize with workspace bounds'
    );

    // Verify clean React unmount teardown removes Vela wrapper cleanly
    const unmountClean = await win.webContents.executeJavaScript(`
      (() => {
        window.__unmountSmokeWorkspace();
        return document.querySelectorAll('canvas').length === 0;
      })()
    `);
    assert.equal(unmountClean, true, 'Expected clean canvas teardown on workspace unmount');
    assert.equal(
      consoleErrors.length,
      0,
      `Expected zero renderer console errors, saw: ${consoleErrors.join(' | ')}`
    );

    const summaryObj = {
      status: 'pass',
      datasetSource: dataset.source,
      barCount: snapshotBeforeResize.barCountAttr,
      symbol: snapshotBeforeResize.symbolAttr,
      timeframe: snapshotBeforeResize.tfAttr,
      importLayoutDuringImport: snapshotBeforeResize.importLayoutDuringImport,
      sawVelaLoading: snapshotBeforeResize.sawVelaLoading,
      hostBefore: snapshotBeforeResize.hostRect,
      hostAfter: snapshotAfterResize,
      canvasCount: snapshotBeforeResize.canvasCount,
      canvasSizes: snapshotBeforeResize.canvasSizes,
      nonBackgroundSampledPixels: nonBackgroundPixels,
    };
    writeReport(summaryObj);
    process.stderr.write(`ELECTRON_SMOKE_PASS ${JSON.stringify(summaryObj)}\n`);
  } finally {
    win.destroy();
    server.close();
    await vite.close();
  }
}

app.on('window-all-closed', () => {
  // Keep process alive until runSmoke explicitly completes cleanup and calls app.exit(...)
});

app.whenReady().then(async () => {
  writeReport({ status: 'started' });
  try {
    await runSmoke();
    app.exit(0);
  } catch (err) {
    const errText = err && err.stack ? err.stack : String(err);
    writeReport({ status: 'failed', error: errText });
    console.error('ELECTRON_SMOKE_FAIL:', errText);
    app.exit(1);
  }
});
