/**
 * Real Electron BrowserWindow integration smoke test for Phase 1 Chart Refresh.
 *
 * Verifies real `@luxalgo/vela` 0.9.0 `setMarket({ data })` in-place update behavior
 * plus header button states, toast queue, and chart preservation on failure:
 * 1. Startup restoration mounts real `@luxalgo/vela` chart with 200 synthetic EURUSD 5m bars.
 * 2. Up-to-date refresh shows info toast and preserves exact DOM <canvas> identity (zero remount).
 * 3. Incremental refresh (+5 closed bars) updates `data-bar-count` to 205 via `setMarket({ data })`
 *    in place with zero canvas replacement and non-blank Chromium pixels.
 * 4. Considerable-gap automatic full replacement (150 newer bars) updates `data-bar-count` to 150.
 * 5. Failed refresh (`MT5_TERMINAL_UNAVAILABLE`) shows error toast with Retry button and leaves chart intact.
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

function makeBars(count, startMs = 1752128400000, stepMs = 300000) {
  const candles = new Array(count);
  for (let i = 0; i < count; i++) {
    const base = 1.08 + (i % 60) * 0.0001;
    candles[i] = {
      open_time_ms: startMs + i * stepMs,
      open: base,
      high: base + 0.0004,
      low: base - 0.0003,
      close: base + 0.00015,
      tick_volume: 100 + (i % 40),
      real_volume: null,
      spread: 8,
    };
  }
  return candles;
}

function makeHandoff(importId, candles) {
  return {
    status: 'ready',
    import_id: importId,
    account_id: 'acc_smoke',
    source_id: 'src_smoke',
    terminal_id: 'term_smoke',
    login: 35914477,
    server: 'VantageMarkets-Live 21',
    symbol_id: 'sym_eurusd',
    symbol: 'EURUSD',
    symbol_metadata: { digits: 5 },
    timeframe: '5m',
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
      symbol_id: 'sym_eurusd',
      symbol_name: 'EURUSD',
      timeframe_id: '5m',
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
  const initialBars = makeBars(200);
  const incrementalBars = makeBars(205);
  const replacedBars = makeBars(150, 1752128400000 + 300 * 300000);

  const viteModUrl = pathToFileURL(path.join(ROOT_DIR, 'node_modules/vite/dist/node/index.js')).href;
  const { createServer } = await import(viteModUrl);
  const vite = await createServer({
    configFile: path.join(APP_V2_DIR, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
  });

  const server = http.createServer((req, res) => {
    vite.middlewares(req, res, async () => {
      try {
        const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vela Phase 1 Refresh Smoke</title>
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

  const initialHandoff = makeHandoff('imp_initial_200', initialBars);
  ipcMain.handle('v2:db-restore-active-chart', async () => ({
    ok: true,
    success: true,
    status: 'restored',
    reason: 'SMOKE_RESTORED',
    has_active_chart: true,
    handoff: initialHandoff,
    account: { account_id: 'acc_smoke', login: 35914477, server: 'VantageMarkets-Live 21' },
    layout: { layout_id: 'layout_smoke', layout_type: '1', active_slot_index: 0, slot_sizes_json: '{}', sync_options_json: '{}' },
    chart_config: initialHandoff.chart_config,
    environment_state: initialHandoff.environment_state,
    account_symbols: [{ name: 'EURUSD', digits: 5 }],
  }));

  let entryAutoRefreshed = false;
  let refreshStep = 0;
  ipcMain.handle('v2:mt5-refresh-chart', async (event, params) => {
    if (!entryAutoRefreshed) {
      entryAutoRefreshed = true;
      const rid = params.refreshId || 'ref_auto_entry';
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: rid,
        refresh_id: rid,
        result: {
          status: 'up_to_date',
          refresh_id: rid,
          updated: false,
          account_id: 'acc_smoke',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 0,
          replaced_bars: 0,
          total_bars: 200,
          range_start_ms: initialBars[0].open_time_ms,
          range_end_ms: initialBars[199].open_time_ms,
          handoff: null,
          warnings: [],
          decision_reason: 'already_up_to_date',
        },
      };
    }

    refreshStep += 1;
    const rid = params.refreshId || `ref_step_${refreshStep}`;
    event.sender.send('v2:mt5-refresh-progress', {
      type: 'progress',
      import_id: rid,
      refresh_id: rid,
      stage: 'checking_account',
      percentage: 15,
      message: 'Checking MT5 head...',
    });

    if (refreshStep === 1) {
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: rid,
        refresh_id: rid,
        result: {
          status: 'up_to_date',
          refresh_id: rid,
          updated: false,
          account_id: 'acc_smoke',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 0,
          replaced_bars: 0,
          total_bars: 200,
          range_start_ms: initialBars[0].open_time_ms,
          range_end_ms: initialBars[199].open_time_ms,
          handoff: null,
          warnings: [],
          decision_reason: 'already_up_to_date',
        },
      };
    }

    if (refreshStep === 2) {
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: rid,
        refresh_id: rid,
        result: {
          status: 'incremental',
          refresh_id: rid,
          updated: true,
          account_id: 'acc_smoke',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 5,
          replaced_bars: 0,
          total_bars: 205,
          range_start_ms: incrementalBars[0].open_time_ms,
          range_end_ms: incrementalBars[204].open_time_ms,
          handoff: makeHandoff(rid, incrementalBars),
          warnings: [],
          decision_reason: 'incremental_append',
        },
      };
    }

    if (refreshStep === 3) {
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: rid,
        refresh_id: rid,
        result: {
          status: 'full_replacement',
          refresh_id: rid,
          updated: true,
          account_id: 'acc_smoke',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 0,
          replaced_bars: 150,
          total_bars: 150,
          range_start_ms: replacedBars[0].open_time_ms,
          range_end_ms: replacedBars[149].open_time_ms,
          handoff: makeHandoff(rid, replacedBars),
          warnings: [],
          decision_reason: 'considerable_gap_replacement',
        },
      };
    }

    return {
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      import_id: rid,
      refresh_id: rid,
      stage: 'connecting_terminal',
      error_code: 'MT5_TERMINAL_UNAVAILABLE',
      error_message: 'MT5 terminal is not running.',
      recoverable: true,
    };
  });

  ipcMain.handle('v2:mt5-cancel-refresh', async (_e, id) => ({
    ok: true,
    found: false,
    alreadyCompleted: true,
    import_id: id,
    refresh_id: id,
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

    // Wait for initial Vela mount and completion of initial automatic entry refresh
    const initSnapshot = await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          const autoOverlay = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const refreshBtn = document.querySelector('[data-testid="refresh-chart-button"]');
          const isBusy = refreshBtn?.getAttribute('aria-busy') === 'true';
          const canvases = host ? host.querySelectorAll('canvas') : [];
          if (host && !loading && !autoOverlay && !isBusy && canvases.length > 0) {
            window.__initialVelaCanvasRef = canvases[0];
            return {
              barCount: Number(host.getAttribute('data-bar-count') || '0'),
              canvasCount: canvases.length,
            };
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        throw new Error('Timed out waiting for initial Vela chart mount');
      })()
    `);
    assert.equal(initSnapshot.barCount, 200);
    assert.ok(initSnapshot.canvasCount >= 2);

    // Step 1: Up-to-date refresh -> info toast + zero canvas replacement
    const upToDateSnap = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="refresh-chart-button"]').click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (document.body.innerText.includes('Already Up to Date')) {
            const host = document.querySelector('[data-testid="vela-chart-container"]');
            return {
              barCount: Number(host.getAttribute('data-bar-count') || '0'),
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
              hasError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for Already Up to Date toast');
      })()
    `);
    assert.equal(upToDateSnap.barCount, 200);
    assert.equal(upToDateSnap.sameCanvas, true);
    assert.equal(upToDateSnap.hasError, false);

    // Step 2: Incremental refresh (+5 bars) via real Vela.setMarket({ data }) in-place
    const incSnap = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="refresh-chart-button"]').click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (
            host &&
            Number(host.getAttribute('data-bar-count')) === 205 &&
            document.body.innerText.includes('Added 5 closed candles')
          ) {
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            return {
              barCount: Number(host.getAttribute('data-bar-count')),
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
              sawLoading: Boolean(document.querySelector('[data-testid="vela-chart-loading"]')),
              hasError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for incremental refresh in Vela');
      })()
    `);
    assert.equal(incSnap.barCount, 205);
    assert.equal(incSnap.sameCanvas, true, 'Real Vela.setMarket({ data }) must update in-place without recreating canvas DOM');
    assert.equal(incSnap.sawLoading, false);
    assert.equal(incSnap.hasError, false);

    // Step 3: Considerable-gap automatic full replacement via real Vela.setMarket({ data })
    const replaceSnap = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="refresh-chart-button"]').click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (
            host &&
            Number(host.getAttribute('data-bar-count')) === 150 &&
            document.body.innerText.includes('History Synchronized')
          ) {
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            return {
              barCount: Number(host.getAttribute('data-bar-count')),
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
              hasError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for full replacement refresh in Vela');
      })()
    `);
    assert.equal(replaceSnap.barCount, 150);
    assert.equal(replaceSnap.sameCanvas, true);
    assert.equal(replaceSnap.hasError, false);

    // Capture bitmap after replacement to prove Chromium canvas pixels remain painted
    const image = await win.webContents.capturePage();
    const bitmap = image.toBitmap();
    let nonBg = 0;
    for (let i = 0; i < bitmap.length; i += 160) {
      if (Math.abs(bitmap[i] - 34) > 6 || Math.abs(bitmap[i + 1] - 23) > 6 || Math.abs(bitmap[i + 2] - 19) > 6) {
        nonBg += 1;
      }
    }
    assert.ok(nonBg > 200, 'Expected real painted pixels after in-place Vela refresh');

    // Step 4: Failure preserves chart & shows error toast with Retry button
    const errSnap = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="refresh-chart-button"]').click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (document.body.innerText.includes('MetaTrader 5 Unavailable')) {
            const host = document.querySelector('[data-testid="vela-chart-container"]');
            const alertEl = document.querySelector('[role="alert"]');
            return {
              barCount: Number(host.getAttribute('data-bar-count')),
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
              hasRetryButton: Boolean(alertEl && alertEl.innerText.includes('Retry')),
              hasChartError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for MT5_TERMINAL_UNAVAILABLE error toast');
      })()
    `);
    assert.equal(errSnap.barCount, 150);
    assert.equal(errSnap.sameCanvas, true);
    assert.equal(errSnap.hasRetryButton, true);
    assert.equal(errSnap.hasChartError, false);

    const unmountClean = await win.webContents.executeJavaScript(`
      (() => {
        window.__unmountSmokeWorkspace();
        return document.querySelectorAll('canvas').length === 0;
      })()
    `);
    assert.equal(unmountClean, true);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join(' | ')}`);

    const summary = {
      status: 'pass',
      initBarCount: initSnapshot.barCount,
      upToDateSameCanvas: upToDateSnap.sameCanvas,
      incrementalBarCount: incSnap.barCount,
      incrementalSameCanvas: incSnap.sameCanvas,
      replacementBarCount: replaceSnap.barCount,
      replacementSameCanvas: replaceSnap.sameCanvas,
      nonBackgroundSampledPixels: nonBg,
      errorToastPreservedChart: errSnap.barCount === 150 && errSnap.sameCanvas && errSnap.hasRetryButton,
    };
    writeReport(summary);
    process.stderr.write(`ELECTRON_REFRESH_SMOKE_PASS ${JSON.stringify(summary)}\n`);
  } finally {
    win.destroy();
    server.close();
    await vite.close();
  }
}

app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  writeReport({ status: 'started' });
  try {
    await runSmoke();
    app.exit(0);
  } catch (err) {
    const errText = err && err.stack ? err.stack : String(err);
    writeReport({ status: 'failed', error: errText });
    console.error('ELECTRON_REFRESH_SMOKE_FAIL:', errText);
    app.exit(1);
  }
});
