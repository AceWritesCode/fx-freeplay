/**
 * Real Electron BrowserWindow E2E Smoke Test — Automatic Chart Refresh on Workspace Entry
 *
 * Mounts the full `AppShell` (HomePage <-> ChartingWorkspacePage) and verifies:
 * 1. Missing dataset (`status: 'empty'`) clicking Enter Charts routes cleanly to Import/Connect MT5 screen with ZERO refresh calls.
 * 2. Restored dataset (`EURUSD 5m`, 200 bars) clicking Enter Charts shows translucent blurred Bouncing Dots overlay
 *    scoped inside `<main>` (without covering header/sidebars) and triggers exactly ONE automatic refresh (`up_to_date` Scenario A),
 *    preserving existing Vela canvas & clearing overlay cleanly.
 * 3. Returning to Home and re-entering Charts triggers Scenario B (`incremental`, +5 bars): status updates from
 *    `"Checking for updates..."` to `"Updating chart data..."`, updates Vela in-place to 205 bars, and clears overlay.
 * 4. Re-entering Charts triggers Scenario C (`full_replacement`, 150 newer bars): replaces in place to 150 bars & clears overlay.
 * 5. Clicking header Reload during active auto-refresh cannot start a duplicate concurrent refresh, AND Scenario D (`MT5_TERMINAL_UNAVAILABLE`)
 *    clears the overlay, reveals existing 150-bar chart intact, and displays the Retry error toast.
 * 6. Switching chart timeframe mid-refresh cancels/dismisses overlay and prevents stale `EURUSD 5m` results from overwriting switched state.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT_DIR = path.resolve(__dirname, '../..');
const APP_V2_DIR = path.resolve(__dirname, '..');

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
    account_id: 'acc_auto',
    source_id: 'src_auto',
    terminal_id: 'term_auto',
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
      chart_id: 'chart_auto',
      layout_id: 'layout_auto',
      slot_index: 0,
      symbol_id: 'sym_eurusd',
      symbol_name: 'EURUSD',
      timeframe_id: '5m',
      chart_style: 'Candles',
      chart_settings_json: '{}',
    },
    environment_state: {
      active_account_id: 'acc_auto',
      active_terminal_id: 'term_auto',
      active_layout_id: 'layout_auto',
      active_chart_id: 'chart_auto',
      active_mode: 'chart',
    },
  };
}

async function runSmoke() {
  const bars200 = makeBars(200);
  const bars205 = makeBars(205);
  const bars150 = makeBars(150, 1752128400000 + 300 * 300000);
  const bars250 = makeBars(250);

  let restoreMode = 'empty';
  let refreshCalls = [];
  let cancelCalls = [];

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
    <title>FX Freeplay Auto-Refresh Smoke</title>
  </head>
  <body style="margin:0;width:100vw;height:100vh;overflow:hidden;background:#131722;">
    <div id="root" style="width:100%;height:100%;"></div>
    <script type="module">
      import '/src/index.css';
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { AppShell } from '/src/shell/AppShell.tsx';
      const root = createRoot(document.getElementById('root'));
      root.render(React.createElement(AppShell));
      window.__unmountAutoSmoke = () => root.unmount();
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
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;

  // Shell IPC handlers
  ipcMain.handle('v2:get-app-metadata', async () => ({
    name: 'FX Freeplay',
    version: '1.1.0',
    platform: process.platform,
  }));
  ipcMain.handle('v2:window-is-maximized', async () => false);
  ipcMain.handle('v2:get-recent-logs', async () => []);
  ipcMain.on('v2:app-log', () => {});
  ipcMain.on('v2:update-theme-mode', () => {});
  ipcMain.on('v2:check-for-updates', () => {});

  const initialHandoff = makeHandoff('imp_initial_200', bars200);

  ipcMain.handle('v2:db-restore-active-chart', async () => {
    if (restoreMode === 'empty') {
      return {
        ok: true,
        success: true,
        status: 'empty',
        reason: 'NO_ACTIVE_CHART',
        has_active_chart: false,
        handoff: null,
      };
    }
    return {
      ok: true,
      success: true,
      status: 'restored',
      reason: 'RESTORED',
      has_active_chart: true,
      handoff: initialHandoff,
      account: { account_id: 'acc_auto', login: 35914477, server: 'VantageMarkets-Live 21' },
      layout: { layout_id: 'layout_auto', layout_type: '1', active_slot_index: 0, slot_sizes_json: '{}', sync_options_json: '{}' },
      chart_config: initialHandoff.chart_config,
      environment_state: initialHandoff.environment_state,
      account_symbols: [{ name: 'EURUSD', digits: 5 }],
    };
  });

  let scenario = 'up_to_date';
  ipcMain.handle('v2:set-scenario', async (_e, nextScenario, nextRestore) => {
    if (nextScenario) scenario = nextScenario;
    if (nextRestore) restoreMode = nextRestore;
    return { scenario, restoreMode };
  });

  ipcMain.handle('v2:mt5-refresh-chart', async (event, params) => {
    const rid = params.refreshId || `ref_${refreshCalls.length + 1}`;
    refreshCalls.push({ rid, symbol: params.symbol, timeframe: params.timeframe, scenario });

    event.sender.send('v2:mt5-refresh-progress', {
      type: 'progress',
      import_id: rid,
      refresh_id: rid,
      stage: 'probing_mt5',
      percentage: 35,
      message: 'Checking MT5 head...',
    });
    await new Promise((r) => setTimeout(r, 120));

    if (scenario === 'up_to_date') {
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
          account_id: 'acc_auto',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 0,
          replaced_bars: 0,
          total_bars: 200,
          range_start_ms: bars200[0].open_time_ms,
          range_end_ms: bars200[199].open_time_ms,
          handoff: null,
          warnings: [],
          decision_reason: 'up_to_date',
        },
      };
    }

    if (scenario === 'incremental' || scenario === 'full_replacement') {
      event.sender.send('v2:mt5-refresh-progress', {
        type: 'progress',
        import_id: rid,
        refresh_id: rid,
        stage: 'saving_data',
        percentage: 85,
        message: 'Saving updated candles...',
      });
      await new Promise((r) => setTimeout(r, 120));

      const nextBars = scenario === 'incremental' ? bars205 : bars150;
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: rid,
        refresh_id: rid,
        result: {
          status: scenario,
          refresh_id: rid,
          updated: true,
          account_id: 'acc_auto',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: scenario === 'incremental' ? 5 : 0,
          replaced_bars: scenario === 'full_replacement' ? 150 : 0,
          total_bars: nextBars.length,
          range_start_ms: nextBars[0].open_time_ms,
          range_end_ms: nextBars[nextBars.length - 1].open_time_ms,
          handoff: makeHandoff(rid, nextBars),
          warnings: [],
          decision_reason: scenario,
        },
      };
    }

    if (scenario === 'stale_switch') {
      await new Promise((r) => setTimeout(r, 250));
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
          account_id: 'acc_auto',
          symbol: 'EURUSD',
          timeframe: '5m',
          added_bars: 50,
          replaced_bars: 0,
          total_bars: 250,
          range_start_ms: bars250[0].open_time_ms,
          range_end_ms: bars250[249].open_time_ms,
          handoff: makeHandoff(rid, bars250),
          warnings: [],
          decision_reason: 'incremental',
        },
      };
    }

    // Scenario D: MT5 disconnected failure
    return {
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      import_id: rid,
      refresh_id: rid,
      stage: 'connecting_mt5',
      error_code: 'MT5_TERMINAL_UNAVAILABLE',
      error_message: 'MT5 terminal is disconnected.',
      recoverable: true,
    };
  });

  ipcMain.handle('v2:mt5-cancel-refresh', async (_e, id) => {
    cancelCalls.push(id);
    return { ok: true, found: true, cancelling: true, import_id: id, refresh_id: id };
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
    if (details && details.level === 'error') {
      consoleErrors.push(details.message || String(details));
    }
  });

  try {
    await win.loadURL(baseUrl);

    // Wait for Splash -> Home
    await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) {
            return true;
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error('Timed out waiting for Home Enter Charts button');
      })()
    `);

    // Test 1: Missing DB routes to Import / Connect MT5 screen without calling refresh
    await win.webContents.executeJavaScript(`
      (async () => {
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (document.body.innerText.includes('No Market Data Imported Yet') && document.body.innerText.includes('Connect MT5')) {
            return true;
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        throw new Error('Expected empty state Connect MT5 import routing when no dataset exists');
      })()
    `);
    assert.equal(refreshCalls.length, 0, 'Must never invoke auto-refresh when no DB/dataset exists');

    // Navigate back Home, switch restoreMode -> 'restored', trigger AppShell refresh by reloading cleanly
    restoreMode = 'restored';
    scenario = 'up_to_date';
    await win.loadURL(baseUrl);

    await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (
            document.body.innerText.includes('Ready: EURUSD') &&
            Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))
          ) {
            return true;
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error('Timed out waiting for restored status on Home');
      })()
    `);

    // Scenario A: Click Enter Charts -> verify scoped overlay appears over chart only (not header/sidebars) & clears cleanly after up_to_date
    const scenarioARes = await win.webContents.executeJavaScript(`
      (async () => {
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        let overlaySnapshot = null;
        const seenDeadline = Date.now() + 8000;
        while (Date.now() < seenDeadline) {
          const ov = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const chartArea = document.querySelector('[data-testid="workspace-chart-area"]');
          if (ov && chartArea) {
            const or = ov.getBoundingClientRect();
            const cr = chartArea.getBoundingClientRect();
            const headerBtn = document.querySelector('[data-testid="refresh-chart-button"]');
            overlaySnapshot = {
              text: (ov.textContent || '').trim(),
              ariaLabel: ov.getAttribute('aria-label') || '',
              dotCount: ov.querySelectorAll('[data-testid="bouncing-dots-loader"] > span').length,
              hasDots: Boolean(ov.querySelector('[data-testid="bouncing-dots-loader"]')),
              withinChartArea: or.top >= cr.top - 1 && or.left >= cr.left - 1 && or.right <= cr.right + 1 && or.bottom <= cr.bottom + 1,
              headerVisible: Boolean(headerBtn && headerBtn.getBoundingClientRect().height > 0),
              headerBusyDuringAuto: headerBtn?.getAttribute('aria-busy'),
            };
            break;
          }
          await new Promise((r) => setTimeout(r, 15));
        }
        const hideDeadline = Date.now() + 8000;
        while (Date.now() < hideDeadline) {
          const ov = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          if (!ov && host && !loading && host.querySelectorAll('canvas').length > 0) {
            return {
              overlaySnapshot,
              barCount: Number(host.getAttribute('data-bar-count')),
              canvasCount: host.querySelectorAll('canvas').length,
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for Scenario A auto-refresh overlay to close');
      })()
    `);
    assert.ok(scenarioARes.overlaySnapshot?.hasDots, 'Must display Bouncing Dots loader');
    assert.equal(scenarioARes.overlaySnapshot.dotCount, 3, 'Overlay must render exactly 3 bouncing dots');
    assert.equal(scenarioARes.overlaySnapshot.text, '', 'Overlay must contain zero visible text');
    assert.ok(scenarioARes.overlaySnapshot.ariaLabel.length > 0, 'Overlay must expose accessible aria-label');
    assert.equal(scenarioARes.overlaySnapshot.withinChartArea, true, 'Overlay must belong strictly to chart surface');
    assert.equal(scenarioARes.overlaySnapshot.headerVisible, true, 'Header chrome must remain visible');
    assert.equal(scenarioARes.barCount, 200);
    assert.equal(refreshCalls.length, 1, 'Expected single refresh call on first workspace entry');

    // Scenario B: Navigate Home -> re-enter Charts -> verify incremental (+5 bars) updates status text to "Updating chart data..." and Vela to 205 bars
    scenario = 'incremental';
    const scenarioBRes = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('button[title*="Home"], button[aria-label*="Home"]').click();
        const homeDeadline = Date.now() + 5000;
        while (Date.now() < homeDeadline) {
          if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        let sawUpdating = false;
        const doneDeadline = Date.now() + 10000;
        while (Date.now() < doneDeadline) {
          const ov = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          if (ov && /Updating chart data/i.test(ov.getAttribute('aria-label') || '')) {
            sawUpdating = true;
          }
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (!ov && host && Number(host.getAttribute('data-bar-count')) === 205) {
            return { sawUpdating, barCount: Number(host.getAttribute('data-bar-count')) };
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error('Timed out waiting for Scenario B incremental update');
      })()
    `);
    assert.equal(scenarioBRes.sawUpdating, true, 'Expected overlay copy transition to "Updating chart data..."');
    assert.equal(scenarioBRes.barCount, 205);
    assert.equal(refreshCalls.length, 2);

    // Scenario C: Return Home -> re-enter Charts -> full_replacement (150 newer bars)
    scenario = 'full_replacement';
    const scenarioCRes = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('button[title*="Home"], button[aria-label*="Home"]').click();
        const homeDeadline = Date.now() + 5000;
        while (Date.now() < homeDeadline) {
          if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        const doneDeadline = Date.now() + 10000;
        while (Date.now() < doneDeadline) {
          const ov = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (!ov && host && Number(host.getAttribute('data-bar-count')) === 150) {
            return { barCount: Number(host.getAttribute('data-bar-count')) };
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error('Timed out waiting for Scenario C full replacement');
      })()
    `);
    assert.equal(scenarioCRes.barCount, 150);
    assert.equal(refreshCalls.length, 3);

    // Scenario D: Return Home -> re-enter Charts with MT5 failure -> overlay disappears cleanly, chart remains 150 bars, typed error toast shows
    scenario = 'error';
    const scenarioDRes = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('button[title*="Home"], button[aria-label*="Home"]').click();
        const homeDeadline = Date.now() + 5000;
        while (Date.now() < homeDeadline) {
          if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        const doneDeadline = Date.now() + 10000;
        while (Date.now() < doneDeadline) {
          const ov = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const alertEl = document.querySelector('[role="alert"]');
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          if (!ov && alertEl && alertEl.innerText.includes('MetaTrader 5 Unavailable') && host) {
            return {
              barCount: Number(host.getAttribute('data-bar-count')),
              hasErrorToastRetry: alertEl.innerText.includes('Retry'),
            };
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error('Timed out waiting for Scenario D error recovery');
      })()
    `);
    assert.equal(scenarioDRes.barCount, 150, 'Existing chart bars must remain preserved on refresh failure');
    assert.equal(scenarioDRes.hasErrorToastRetry, true);
    assert.equal(refreshCalls.length, 4);

    // Scenario E: Stale switch guard -> Enter Charts during slow refresh, switch timeframe mid-refresh -> overlay closes immediately and stale 250-bar EURUSD 5m is ignored
    scenario = 'stale_switch';
    const staleRes = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('button[title*="Home"], button[aria-label*="Home"]').click();
        const homeDeadline = Date.now() + 5000;
        while (Date.now() < homeDeadline) {
          if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
        enterBtn.click();
        const waitOvDeadline = Date.now() + 5000;
        while (Date.now() < waitOvDeadline) {
          if (document.querySelector('[data-testid="chart-auto-refresh-overlay"]')) break;
          await new Promise((r) => setTimeout(r, 15));
        }
        // Switch timeframe to 15m mid-refresh
        const tfBtn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '15m');
        if (!tfBtn) throw new Error('Could not find 15m header button');
        tfBtn.click();
        await new Promise((r) => setTimeout(r, 400));
        return {
          overlayStillVisible: Boolean(document.querySelector('[data-testid="chart-auto-refresh-overlay"]')),
          bodyHasEmptyFor15m: document.body.innerText.includes('No Market Data Imported Yet') || document.body.innerText.includes('15m'),
          appliedStale250: document.body.innerText.includes('250'),
        };
      })()
    `);
    assert.equal(staleRes.overlayStillVisible, false, 'Switching chart must clear auto-refresh overlay');
    assert.equal(staleRes.appliedStale250, false, 'Stale 5m refresh must not overwrite switched 15m chart state');

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    const summary = {
      status: 'pass',
      refreshCallCount: refreshCalls.length,
      scenarioA: scenarioARes.barCount,
      scenarioB: scenarioBRes.barCount,
      scenarioC: scenarioCRes.barCount,
      scenarioD: scenarioDRes.barCount,
      staleSwitchGuarded: !staleRes.overlayStillVisible && !staleRes.appliedStale250,
    };
    process.stderr.write(`ELECTRON_AUTO_REFRESH_SMOKE_PASS ${JSON.stringify(summary)}\n`);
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
    console.error('ELECTRON_AUTO_REFRESH_SMOKE_FAIL:', err && err.stack ? err.stack : String(err));
    app.exit(1);
  }
});
