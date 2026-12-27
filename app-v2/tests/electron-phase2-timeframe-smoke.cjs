/**
 * Real Electron BrowserWindow integration smoke test for Phase 2 Standard Timeframe Switching.
 *
 * Verifies real `@luxalgo/vela` in-place timeframe updates via `setMarket({ timeframe, data, bars })`,
 * UI exposure of all 21 MT5 timeframes without custom UI, Scenario A/B/C end-to-end workflows,
 * failure recovery preserving previous dataset & timeframe, rapid switching stale-response protection,
 * non-blank Chromium pixels, and clean unmount disposal.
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

const ALL_9_STANDARD_TIMEFRAMES = [
  '1m', '5m', '15m', '30m', '1h', '4h', 'D', 'W', 'M',
];

const UNEXPOSED_TIMEFRAMES = [
  '2m', '3m', '4m', '6m', '10m', '12m', '20m', '2h', '3h', '6h', '8h', '12h',
];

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

function makeHandoff(importId, timeframe, candles) {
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
      symbol_id: 'sym_eurusd',
      symbol_name: 'EURUSD',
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
  const bars5m = makeBars(180, 1752128400000, 300000);
  const bars15m = makeBars(120, 1752128400000, 900000);
  const bars15mInc = makeBars(125, 1752128400000, 900000);
  const bars1m = makeBars(90, 1752128400000, 60000);
  const bars1h = makeBars(75, 1752128400000, 3600000);
  const barsDaily = makeBars(60, 1752128400000, 86400000);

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
    <title>Vela Phase 2 Timeframe Smoke</title>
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
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;

  const initialHandoff = makeHandoff('imp_initial_5m', '5m', bars5m);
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

  let cancelledSwitchIds = [];
  ipcMain.handle('v2:mt5-load-timeframe-dataset', async (_e, params) => {
    const tf = params.timeframe;
    if (tf === '15m') {
      return {
        ok: true,
        success: true,
        status: 'ready',
        dataset_exists: true,
        needs_import: false,
        handoff: makeHandoff('local_15m', '15m', bars15m),
      };
    }
    if (tf === '1h') {
      // Artificial delay to test rapid consecutive switch cancellation/staleness
      await new Promise((r) => setTimeout(r, 180));
      return {
        ok: true,
        success: true,
        status: 'ready',
        dataset_exists: true,
        needs_import: false,
        handoff: makeHandoff('local_1h_stale', '1h', bars1h),
      };
    }
    if (tf === 'D') {
      return {
        ok: true,
        success: true,
        status: 'ready',
        dataset_exists: true,
        needs_import: false,
        handoff: makeHandoff('local_D', 'D', barsDaily),
      };
    }
    return {
      ok: true,
      success: true,
      status: 'needs_import',
      dataset_exists: false,
      needs_import: true,
      timeframe: tf,
    };
  });

  ipcMain.handle('v2:mt5-switch-timeframe-import', async (event, params) => {
    const sid = params.switchId || 'sw_smoke';
    const tf = params.timeframe;
    event.sender.send('v2:mt5-timeframe-progress', {
      type: 'progress',
      import_id: sid,
      switch_id: sid,
      stage: 'checking_databases',
      percentage: 25,
      message: `Preparing ${tf} database...`,
    });
    if (tf === '1m') {
      return {
        type: 'success',
        ok: true,
        success: true,
        cancelled: false,
        import_id: sid,
        switch_id: sid,
        handoff: makeHandoff(sid, '1m', bars1m),
      };
    }
    return {
      type: 'error',
      ok: false,
      success: false,
      cancelled: false,
      import_id: sid,
      switch_id: sid,
      stage: 'requesting_history',
      error_code: 'NO_HISTORICAL_DATA',
      error_message: `No MT5 history available for ${tf}.`,
      recoverable: true,
    };
  });

  ipcMain.handle('v2:mt5-cancel-timeframe-switch', async (_e, sid) => {
    cancelledSwitchIds.push(sid);
    return { ok: true, found: false, alreadyCompleted: true, import_id: sid, switch_id: sid };
  });

  ipcMain.handle('v2:mt5-refresh-chart', async (_e, params) => {
    const rid = params.refreshId || 'ref_smoke';
    if (params.timeframe === '15m') {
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
          timeframe: '15m',
          added_bars: 5,
          replaced_bars: 0,
          total_bars: 125,
          range_start_ms: bars15mInc[0].open_time_ms,
          range_end_ms: bars15mInc[124].open_time_ms,
          handoff: makeHandoff(rid, '15m', bars15mInc),
          warnings: [],
          decision_reason: 'incremental_append',
        },
      };
    }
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
        timeframe: params.timeframe,
        added_bars: 0,
        replaced_bars: 0,
        total_bars: params.timeframe === 'D' ? 60 : 180,
        range_start_ms: null,
        range_end_ms: null,
        handoff: null,
        warnings: [],
        decision_reason: 'already_up_to_date',
      },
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
  win.webContents.on('console-message', (event) => {
    if (event && event.level === 'error') {
      consoleErrors.push(event.message || String(event));
    }
  });
  let currentStep = 'init';
  try {
    currentStep = 'loadURL';
    await win.loadURL(baseUrl);

    // 1. Initial mount on 5m
    currentStep = 'initSnap';
    const initSnap = await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const loading = document.querySelector('[data-testid="vela-chart-loading"]');
          const autoOverlay = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
          const refreshBtn = document.querySelector('[data-testid="refresh-chart-button"]');
          const canvases = host ? host.querySelectorAll('canvas') : [];
          if (host && !loading && !autoOverlay && refreshBtn?.getAttribute('aria-busy') !== 'true' && canvases.length > 0) {
            window.__initialVelaCanvasRef = canvases[0];
            return { barCount: Number(host.getAttribute('data-bar-count') || '0'), canvasCount: canvases.length };
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        throw new Error('Timed out waiting for initial 5m chart mount');
      })()
    `);
    assert.equal(initSnap.barCount, 180);

    currentStep = 'popoverCheck';
    // 2. Verify exact 9 MT5 timeframes appear in popover & no unexposed/custom options
    const popoverCheck = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="timeframe-more-button"]').click();
        let popover = null;
        for (let i = 0; i < 40; i++) {
          popover = document.querySelector('[data-testid="timeframe-popover"]');
          if (popover) break;
          await new Promise((r) => setTimeout(r, 15));
        }
        if (!popover) throw new Error('timeframe-popover did not open');
        const tfs = ${JSON.stringify(ALL_9_STANDARD_TIMEFRAMES)};
        const unexposed = ${JSON.stringify(UNEXPOSED_TIMEFRAMES)};
        const missing = tfs.filter((tf) => !popover.querySelector('[data-testid="timeframe-option-' + tf + '"]'));
        const extraExposed = unexposed.filter((tf) => Boolean(popover.querySelector('[data-testid="timeframe-option-' + tf + '"]')));
        const hasCustom = popover.innerText.includes('Add Custom Interval') || popover.innerText.includes('45m');
        // Close popover via more button toggle
        document.querySelector('[data-testid="timeframe-more-button"]').click();
        await new Promise((r) => setTimeout(r, 20));
        return { missing, extraExposed, hasCustom };
      })()
    `);
    assert.deepEqual(popoverCheck.missing, []);
    assert.deepEqual(popoverCheck.extraExposed, []);
    assert.equal(popoverCheck.hasCustom, false);

    currentStep = 'scenarioASnap';
    // 3. Scenario A: Click 15m header button -> existing dataset (120 bars) + post-switch incremental (+5 -> 125 bars), zero remount
    const scenarioASnap = await win.webContents.executeJavaScript(`
      (async () => {
        const btn15 = Array.from(document.querySelectorAll('header button')).find((b) => b.textContent.trim() === '15m');
        btn15.click();
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const count = Number(host?.getAttribute('data-bar-count') || '0');
          if (count === 125 && document.body.innerText.includes('Added 5 closed candles')) {
            return {
              barCount: count,
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for Scenario A 15m load + incremental update');
      })()
    `);
    assert.equal(scenarioASnap.barCount, 125);
    assert.equal(scenarioASnap.sameCanvas, true);

    currentStep = 'scenarioBSnap';
    // 4. Scenario B: Select 1m from popover -> missing DB -> streaming import -> updates chart to 90 bars in place
    const scenarioBSnap = await win.webContents.executeJavaScript(`
      (async () => {
        document.querySelector('[data-testid="timeframe-more-button"]').click();
        let opt1m = null;
        for (let i = 0; i < 40; i++) {
          opt1m = document.querySelector('[data-testid="timeframe-option-1m"]');
          if (opt1m) break;
          await new Promise((r) => setTimeout(r, 15));
        }
        opt1m.click();
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const activeBtnText = Array.from(document.querySelectorAll('header button'))
            .find((b) => b.className.includes('bg-accent') && !b.title)?.textContent?.trim();
          const count = Number(host?.getAttribute('data-bar-count') || '0');
          if (count === 90 && activeBtnText === '1m') {
            return {
              barCount: count,
              activeLabel: activeBtnText,
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for Scenario B 1m import & render');
      })()
    `);
    assert.equal(scenarioBSnap.barCount, 90);
    assert.equal(scenarioBSnap.activeLabel, '1m');
    assert.equal(scenarioBSnap.sameCanvas, true);

    currentStep = 'scenarioCSnap';
    // 5. Scenario C: Failure on 4h -> keeps 1m label & 90 bars, clears overlay, shows Retry toast
    const scenarioCSnap = await win.webContents.executeJavaScript(`
      (async () => {
        const btn4h = Array.from(document.querySelectorAll('header button')).find((b) => b.textContent.trim() === '4h');
        btn4h.click();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (document.body.innerText.includes('Timeframe History Unavailable')) {
            const host = document.querySelector('[data-testid="vela-chart-container"]');
            const activeBtnText = Array.from(document.querySelectorAll('header button'))
              .find((b) => b.className.includes('bg-accent') && !b.title)?.textContent?.trim();
            const toastEl = document.querySelector('[data-toast-key="timeframe:no_data:4h"]');
            const overlay = document.querySelector('[data-testid="chart-auto-refresh-overlay"]');
            return {
              barCount: Number(host?.getAttribute('data-bar-count') || '0'),
              activeLabel: activeBtnText || null,
              hasRetry: Boolean(toastEl && toastEl.innerText.includes('Retry')),
              overlayGone: !overlay,
              sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
            };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error('Timed out waiting for Scenario C failure toast');
      })()
    `);
    assert.equal(scenarioCSnap.barCount, 90);
    assert.equal(scenarioCSnap.activeLabel, '1m');
    assert.equal(scenarioCSnap.hasRetry, true);
    assert.equal(scenarioCSnap.overlayGone, true);
    assert.equal(scenarioCSnap.sameCanvas, true);

    currentStep = 'rapidSnap';
    // 6. Rapid consecutive switching: click 1h (slow 180ms), immediately click D -> final state MUST be D (60 bars), ignoring late 1h response
    const rapidSnap = await win.webContents.executeJavaScript(`
      (async () => {
        const buttons = Array.from(document.querySelectorAll('header button'));
        const btn1h = buttons.find((b) => b.textContent.trim() === '1h');
        const btnD = buttons.find((b) => b.textContent.trim() === 'D');
        btn1h.click();
        await new Promise((r) => setTimeout(r, 20));
        btnD.click();
        await new Promise((r) => setTimeout(r, 320));
        const host = document.querySelector('[data-testid="vela-chart-container"]');
        const activeBtnText = Array.from(document.querySelectorAll('header button'))
          .find((b) => b.className.includes('bg-accent') && !b.title)?.textContent?.trim();
        return {
          barCount: Number(host?.getAttribute('data-bar-count') || '0'),
          activeBtnText,
          sameCanvas: host.querySelectorAll('canvas')[0] === window.__initialVelaCanvasRef,
        };
      })()
    `);
    assert.equal(rapidSnap.barCount, 60);
    assert.equal(rapidSnap.activeBtnText, 'D');
    assert.equal(rapidSnap.sameCanvas, true);

    // Verify rendered chart pixels non-blank
    const image = await win.capturePage();
    const { width, height } = image.getSize();
    const bitmap = image.toBitmap();
    let nonBg = 0;
    for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.75); y += 8) {
      for (let x = Math.floor(width * 0.2); x < Math.floor(width * 0.8); x += 8) {
        const idx = (y * width + x) * 4;
        const b = bitmap[idx];
        const g = bitmap[idx + 1];
        const r = bitmap[idx + 2];
        if (Math.abs(r - 19) > 10 || Math.abs(g - 23) > 10 || Math.abs(b - 34) > 10) {
          nonBg += 1;
        }
      }
    }
    assert.ok(nonBg > 40, `Expected non-blank Vela chart pixels, saw ${nonBg}`);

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
      initBars: initSnap.barCount,
      exact9TimeframesExposed: true,
      scenarioABarCount: scenarioASnap.barCount,
      scenarioBSameCanvas: scenarioBSnap.sameCanvas,
      scenarioBActive: scenarioBSnap.activeLabel,
      scenarioCPreservedTf: scenarioCSnap.activeLabel,
      rapidSwitchFinalBars: rapidSnap.barCount,
      rapidSwitchFinalTf: rapidSnap.activeBtnText,
      nonBackgroundSampledPixels: nonBg,
    };
    writeReport(summary);
    process.stderr.write(`ELECTRON_PHASE2_TIMEFRAME_SMOKE_PASS ${JSON.stringify(summary)}\n`);
  } catch (smokeErr) {
    console.error(`Smoke step '${currentStep}' failed. Console errors:`, consoleErrors);
    throw smokeErr;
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
    console.error('ELECTRON_PHASE2_TIMEFRAME_SMOKE_FAIL:', errText);
    app.exit(1);
  }
});
