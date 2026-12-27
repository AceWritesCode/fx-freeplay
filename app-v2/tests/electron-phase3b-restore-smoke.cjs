/**
 * Phase 3B Real Electron Restart Verification Smoke Test
 *
 * Launches FX Freeplay in real Electron twice sequentially against the REAL SQLite database
 * (unmocked `registerMt5DataHandlers` -> `mt5_data_bridge.py` -> `WorkspaceRestorationService`),
 * verifying zero-MT5 cold restoration across restarts with live Vela canvas rendering.
 */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const APP_V2_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_V2_DIR, '..');

function runElectronRestartWorker() {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { registerMt5DataHandlers } = require(path.join(APP_V2_DIR, 'electron', 'mt5DataHandler.cjs'));

  const args = process.argv.slice(1);
  const reportArg = args.find((a) => a.startsWith('--report='));
  const reportPath = reportArg ? reportArg.slice('--report='.length) : null;
  const runArg = args.find((a) => a.startsWith('--run='));
  const runNumber = runArg ? Number(runArg.slice('--run='.length)) : 1;

  function writeReport(obj) {
    if (!reportPath) return;
    fs.writeFileSync(reportPath, JSON.stringify(obj), 'utf8');
  }

  async function runSingleBoot() {
    const viteModule = await import(
      'file://' + path.join(REPO_ROOT, 'node_modules', 'vite', 'dist', 'node', 'index.js').replace(/\\/g, '/')
    );
    const createServer = viteModule.createServer;
    const vite = await createServer({
      configFile: path.join(APP_V2_DIR, 'vite.config.ts'),
      server: { port: 0, strictPort: false, middlewareMode: true, hmr: false, watch: null },
      appType: 'spa',
      logLevel: 'silent',
    });

    const server = http.createServer(vite.middlewares);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}/`;

    // Minimal shell IPC handlers + REAL MT5 Data IPC handler (unmocked!)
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
    registerMt5DataHandlers(ipcMain, app);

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
    win.webContents.on('console-message', (details, levelArg, msgArg) => {
      const level = details && typeof details.level !== 'undefined' ? details.level : levelArg;
      const msg = details && typeof details.message !== 'undefined' ? details.message : msgArg;
      if (level === 'error' || level === 3) {
        consoleErrors.push(String(msg));
        console.error('[RENDERER_ERROR]', String(msg));
      }
    });

    try {
      await win.loadURL(baseUrl);

      // 1. Wait through Splash -> HomePage, verify Home displays restored EURUSD • 5m status, click Enter Charts
      const homeStatus = await win.webContents.executeJavaScript(`
        (async () => {
          const deadline = Date.now() + 20000;
          while (Date.now() < deadline) {
            const buttons = Array.from(document.querySelectorAll('button'));
            const enterBtn = buttons.find((b) => /Enter Charts/i.test(b.textContent || ''));
            const txt = document.body.innerText || '';
            if (enterBtn && /Ready:\\s*EURUSD/i.test(txt)) {
              const summaryMatch = txt.match(/Ready:\\s*EURUSD[^\\n]*/i);
              enterBtn.click();
              return { homeSawRestoredStatus: summaryMatch ? summaryMatch[0] : 'ok' };
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          throw new Error('Timed out waiting for HomePage with restored EURUSD status. Text=' + (document.body.innerText || '').slice(0, 400) + ' HTML=' + (document.body.innerHTML || '').slice(0, 300));
        })()
      `);

      // 2. Wait for Vela chart container + canvases inside ChartingWorkspacePage WITHOUT any wizard/import screen
      const chartSnapshot = await win.webContents.executeJavaScript(`
        (async () => {
          const deadline = Date.now() + 25000;
          while (Date.now() < deadline) {
            const host = document.querySelector('[data-testid="vela-chart-container"]');
            const loading = document.querySelector('[data-testid="vela-chart-loading"]');
            const canvases = host ? host.querySelectorAll('canvas') : [];
            if (host && !loading && canvases.length > 0) {
              break;
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const host = document.querySelector('[data-testid="vela-chart-container"]');
          const sidebarEl = document.querySelector('[data-workspace-sidebar="true"]');
          const sidebarRect = sidebarEl ? sidebarEl.getBoundingClientRect() : null;
          const canvases = host ? Array.from(host.querySelectorAll('canvas')) : [];
          const bodyText = document.body.innerText || '';
          return {
            hasImportWizard: bodyText.includes('MetaTrader 5 Discovery'),
            hasImportScreen: Boolean(document.querySelector('[data-testid="standalone-import-screen"]')),
            hasEmptyPrompt: bodyText.includes('No Market Data Imported Yet'),
            hasRestoreError: Boolean(document.querySelector('[data-testid="workspace-restoration-error"]')),
            hasChartError: Boolean(document.querySelector('[data-testid="vela-chart-error"]')),
            hasWatchlist:
              /watchlist/i.test(bodyText) &&
              Boolean(sidebarEl && (sidebarEl.textContent || '').includes('Watchlist')),
            sidebarWidth: sidebarRect ? Math.round(sidebarRect.width) : 0,
            symbolAttr: host?.getAttribute('data-symbol'),
            tfAttr: host?.getAttribute('data-timeframe'),
            barCountAttr: Number(host?.getAttribute('data-bar-count') || '0'),
            canvasCount: canvases.length,
            canvasSizes: canvases.map((c) => ({ w: c.width, h: c.height })),
          };
        })()
      `);

      assert.equal(chartSnapshot.hasImportWizard, false, 'Import wizard must NOT appear when data exists');
      assert.equal(chartSnapshot.hasImportScreen, false, 'Import screen must NOT appear during restoration');
      assert.equal(chartSnapshot.hasEmptyPrompt, false, 'Empty prompt must NOT appear when EURUSD M5 exists');
      assert.equal(chartSnapshot.hasRestoreError, false, 'Must restore cleanly without error');
      assert.equal(chartSnapshot.hasChartError, false, 'Vela chart must initialize without error');
      assert.equal(chartSnapshot.hasWatchlist, true, 'Workspace right sidebar must remain visible');
      assert.ok(chartSnapshot.sidebarWidth >= 200, `Expected expanded right sidebar width >= 200, got ${chartSnapshot.sidebarWidth}`);

      // Verify sidebar collapse -> expand interaction works and remains expanded before restart check
      const sidebarToggleCheck = await win.webContents.executeJavaScript(`
        (async () => {
          const toggleBtn = document.querySelector('button[title="Watchlist Panel"]');
          if (!toggleBtn) throw new Error('Could not locate Watchlist Panel button');
          const sidebarEl = document.querySelector('[data-workspace-sidebar="true"]');
          const finishWidthAnimations = () => {
            if (typeof sidebarEl.getAnimations === 'function') {
              sidebarEl.getAnimations().forEach((anim) => {
                try { anim.finish(); } catch {}
              });
            }
          };
          toggleBtn.click();
          let collapsedWidth = Math.round(sidebarEl.getBoundingClientRect().width);
          const collapseDeadline = Date.now() + 1500;
          while (Date.now() < collapseDeadline) {
            await new Promise((r) => setTimeout(r, 25));
            finishWidthAnimations();
            collapsedWidth = Math.round(sidebarEl.getBoundingClientRect().width);
            if (collapsedWidth === 44 && sidebarEl.style.width === '44px') break;
          }
          const collapsedStyleWidth = sidebarEl.style.width;
          const hasPanelContentAfterCollapse = Boolean(sidebarEl.querySelector('.flex-1'));
          toggleBtn.click();
          let expandedWidth = Math.round(sidebarEl.getBoundingClientRect().width);
          const expandDeadline = Date.now() + 1500;
          while (Date.now() < expandDeadline) {
            await new Promise((r) => setTimeout(r, 25));
            finishWidthAnimations();
            expandedWidth = Math.round(sidebarEl.getBoundingClientRect().width);
            if (expandedWidth >= 200 && (sidebarEl.textContent || '').includes('Watchlist')) break;
          }
          return {
            collapsedWidth,
            collapsedStyleWidth,
            hasPanelContentAfterCollapse,
            expandedWidth,
            watchlistVisibleAgain: (sidebarEl.textContent || '').includes('Watchlist'),
          };
        })()
      `);
      assert.equal(sidebarToggleCheck.collapsedStyleWidth, '44px', 'Sidebar inline width must collapse to 44px');
      assert.equal(sidebarToggleCheck.hasPanelContentAfterCollapse, false, 'Sidebar panel content must unmount on collapse');
      assert.equal(sidebarToggleCheck.collapsedWidth, 44, 'Sidebar must collapse cleanly to icon strip');
      assert.ok(sidebarToggleCheck.expandedWidth >= 200, 'Sidebar must re-expand cleanly');
      assert.equal(sidebarToggleCheck.watchlistVisibleAgain, true);
      assert.equal(chartSnapshot.symbolAttr, 'EURUSD');
      assert.equal(chartSnapshot.tfAttr, '5m');
      assert.ok(chartSnapshot.barCountAttr > 0, 'Expected real restored candle count');
      assert.ok(chartSnapshot.canvasCount >= 2, 'Expected rendered Vela layered canvases');
      assert.ok(chartSnapshot.canvasSizes.every((s) => s.w > 0 && s.h > 0), 'Expected non-zero Vela canvas sizes');

      const image = await win.webContents.capturePage();
      const bitmap = image.toBitmap();
      let nonBgPixels = 0;
      for (let i = 0; i < bitmap.length; i += 160) {
        if (Math.abs(bitmap[i + 2] - 19) > 6 || Math.abs(bitmap[i + 1] - 23) > 6 || Math.abs(bitmap[i] - 34) > 6) {
          nonBgPixels += 1;
        }
      }
      assert.ok(nonBgPixels > 200, 'Expected real painted chart & workspace pixels');

      // 3. Verify Home navigation control stays functional, then re-enter Charts once more cleanly
      const navRoundTrip = await win.webContents.executeJavaScript(`
        (async () => {
          const homeBtn = document.querySelector('button[title*="Home"], button[aria-label*="Home"]');
          if (!homeBtn) {
            throw new Error('Could not locate Home button in workspace');
          }
          homeBtn.click();
          const deadline1 = Date.now() + 5000;
          while (Date.now() < deadline1) {
            if (Array.from(document.querySelectorAll('button')).some((b) => /Enter Charts/i.test(b.textContent || ''))) {
              break;
            }
            await new Promise((r) => setTimeout(r, 30));
          }
          const enterBtn = Array.from(document.querySelectorAll('button')).find((b) => /Enter Charts/i.test(b.textContent || ''));
          if (!enterBtn) throw new Error('Did not navigate to Home cleanly');
          enterBtn.click();
          const deadline2 = Date.now() + 15000;
          while (Date.now() < deadline2) {
            const host = document.querySelector('[data-testid="vela-chart-container"]');
            const loading = document.querySelector('[data-testid="vela-chart-loading"]');
            const canvases = host ? host.querySelectorAll('canvas') : [];
            if (host && !loading && canvases.length > 0) {
              return { symbol: host.getAttribute('data-symbol'), tf: host.getAttribute('data-timeframe'), bars: Number(host.getAttribute('data-bar-count') || '0') };
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          throw new Error('Timed out re-entering restored Charts workspace');
        })()
      `);
      assert.equal(navRoundTrip.symbol, 'EURUSD');
      assert.equal(navRoundTrip.tf, '5m');
      assert.equal(navRoundTrip.bars, chartSnapshot.barCountAttr);
      assert.equal(consoleErrors.length, 0, `Expected 0 console errors, saw: ${consoleErrors.join(' | ')}`);

      const summary = {
        run: runNumber,
        status: 'pass',
        homeStatus: homeStatus.homeSawRestoredStatus,
        symbol: chartSnapshot.symbolAttr,
        timeframe: chartSnapshot.tfAttr,
        barCount: chartSnapshot.barCountAttr,
        canvasCount: chartSnapshot.canvasCount,
        nonBackgroundSampledPixels: nonBgPixels,
        navRoundTrip,
      };
      writeReport(summary);
      process.stderr.write(`PHASE3B_RESTORE_PASS ${JSON.stringify(summary)}\n`);
    } finally {
      win.destroy();
      server.close();
      await vite.close();
    }
  }

  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    try {
      await runSingleBoot();
      app.exit(0);
    } catch (err) {
      const text = err && err.stack ? err.stack : String(err);
      writeReport({ run: runNumber, status: 'failed', error: text });
      console.error('PHASE3B_RESTORE_FAIL:', text);
      app.exit(1);
    }
  });
}

function runRestartOrchestrator() {
  const electronCli = path.join(REPO_ROOT, 'node_modules', 'electron', 'cli.js');
  const scriptPath = path.join(APP_V2_DIR, 'tests', 'electron-phase3b-restore-smoke.cjs');
  const runs = [];

  for (const runIdx of [1, 2]) {
    const tmpReport = path.join(os.tmpdir(), `fx-phase3b-smoke-${process.pid}-run${runIdx}.json`);
    const res = spawnSync(
      process.execPath,
      [electronCli, scriptPath, '--worker', `--run=${runIdx}`, `--report=${tmpReport}`],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 }
    );
    const reportExists = fs.existsSync(tmpReport);
    const parsed = reportExists ? JSON.parse(fs.readFileSync(tmpReport, 'utf8')) : null;
    if (reportExists) fs.unlinkSync(tmpReport);

    if (res.status !== 0 || !parsed || parsed.status !== 'pass') {
      console.error(`Run ${runIdx} failed:`, res.stderr || res.stdout, parsed);
      process.exit(1);
    }
    runs.push(parsed);
  }

  assert.equal(runs[0].symbol, runs[1].symbol);
  assert.equal(runs[0].timeframe, runs[1].timeframe);
  assert.ok(runs[0].barCount > 0, 'Launch 1 must restore > 0 bars');
  assert.ok(
    runs[1].barCount >= runs[0].barCount,
    `Launch 2 barCount (${runs[1].barCount}) must be >= Launch 1 barCount (${runs[0].barCount})`
  );
  console.log(JSON.stringify({ status: 'pass', launches: runs }, null, 2));
}

if (process.argv.includes('--worker')) {
  runElectronRestartWorker();
} else {
  try {
    runRestartOrchestrator();
    process.exit(0);
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
}
