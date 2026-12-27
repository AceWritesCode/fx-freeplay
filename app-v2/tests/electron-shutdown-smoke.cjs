const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { app, BrowserWindow, ipcMain } = require('electron');
const { lifecycleManager, LifecycleState } = require('../electron/lifecycleManager.cjs');
const { pythonProcessSupervisor } = require('../electron/pythonProcessSupervisor.cjs');

const ROOT_DIR = path.resolve(__dirname, '../..');
const APP_V2_DIR = path.resolve(__dirname, '..');

// Simple static HTTP server to serve built Vite dist
function startDistServer(distPath) {
  const mimeTypes = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.gif': 'image/gif',
  };

  const server = http.createServer((req, res) => {
    let reqUrl = req.url.split('?')[0];
    if (reqUrl === '/') reqUrl = '/index.html';
    const filePath = path.join(distPath, reqUrl);

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': mimeTypes[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, baseUrl: `http://127.0.0.1:${port}` });
    });
    server.on('error', reject);
  });
}

async function run() {
  const distDir = path.resolve(APP_V2_DIR, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.error('dist/index.html not found; run npm run build first.');
    process.exit(1);
  }

  const { server, baseUrl } = await startDistServer(distDir);
  console.log(`[SmokeTest] Dist server listening at ${baseUrl}`);

  await app.whenReady();

  const { registerMt5DataHandlers } = require('../electron/mt5DataHandler.cjs');
  registerMt5DataHandlers(ipcMain, app);

  lifecycleManager.registerHooks(app);
  lifecycleManager.registerIpc(ipcMain);
  lifecycleManager.markReady();

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: '#131722',
    webPreferences: {
      preload: path.resolve(APP_V2_DIR, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  ipcMain.on('v2:window-close', () => {
    console.log('[SmokeTest] Received v2:window-close from titlebar button.');
    lifecycleManager.initiateShutdown(win);
  });

  win.on('close', (event) => {
    if (lifecycleManager.state === LifecycleState.TERMINATED) {
      return;
    }
    event.preventDefault();
    console.log('[SmokeTest] Intercepted window close event.');
    lifecycleManager.initiateShutdown(win);
  });

  await win.loadURL(baseUrl);
  console.log('[SmokeTest] Window loaded successfully.');

  // Trigger shutdown via the TitleBar close button
  console.log('[SmokeTest] Triggering window close from renderer...');
  const shutdownInitiated = await win.webContents.executeJavaScript(`
    (async () => {
      // Find the close button in TitleBar
      const titlebarCloseBtn = document.querySelector('button[title="Close"]');
      if (titlebarCloseBtn) {
        titlebarCloseBtn.click();
        return true;
      }
      // Fallback: call electronAPI.closeWindow directly
      window.electronAPI?.closeWindow?.();
      return true;
    })()
  `);

  if (!shutdownInitiated) {
    throw new Error('Failed to trigger window close from renderer.');
  }

  // Poll DOM inside the window to verify the shutdown overlay is active and showing stages!
  console.log('[SmokeTest] Verifying ShutdownOverlay appearance in DOM...');
  let overlayInspected = false;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (win.isDestroyed()) break;

    try {
      const inspect = await win.webContents.executeJavaScript(`
        (() => {
          const overlay = document.querySelector('[data-testid="shutdown-overlay"]');
          if (!overlay) return null;
          const title = overlay.querySelector('h2')?.textContent;
          const stages = Array.from(overlay.querySelectorAll('.text-xs')).map((el) => el.textContent.trim()).filter(Boolean);
          return { visible: true, title, stages };
        })()
      `);

      if (inspect && inspect.visible) {
        console.log('[SmokeTest] Shutdown overlay successfully verified in DOM:', JSON.stringify(inspect));
        overlayInspected = true;
        break;
      }
    } catch (_) {
      // If window was destroyed right as execution finished, break
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  if (!overlayInspected) {
    throw new Error('Shutdown overlay was never rendered or detected in the DOM!');
  }

  // Wait for window destruction
  console.log('[SmokeTest] Waiting for window destruction and clean termination...');
  const waitCloseDeadline = Date.now() + 8000;
  while (!win.isDestroyed() && Date.now() < waitCloseDeadline) {
    await new Promise((r) => setTimeout(r, 100));
  }

  if (!win.isDestroyed()) {
    throw new Error('Window was not destroyed within expected shutdown window!');
  }
  console.log('[SmokeTest] Window successfully destroyed.');

  // Verify LifecycleManager reached TERMINATED
  if (lifecycleManager.state !== LifecycleState.TERMINATED) {
    throw new Error(`Expected LifecycleManager state TERMINATED, got ${lifecycleManager.state}`);
  }
  console.log('[SmokeTest] LifecycleManager state confirmed TERMINATED.');

  // Verify zero active Python child processes
  const activeProcesses = pythonProcessSupervisor.getActiveProcesses();
  if (activeProcesses.length > 0) {
    throw new Error(`Found ${activeProcesses.length} lingering Python processes after shutdown!`);
  }
  console.log('[SmokeTest] Confirmed 0 orphan Python processes remain.');

  server.close();
  console.log('[SmokeTest] ALL SHUTDOWN FLOW CHECKS PASSED SUCCESSFULLY!');
  process.exit(0);
}

run().catch((err) => {
  console.error('[SmokeTest] FAILED:', err);
  process.exit(1);
});
