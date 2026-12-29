const { app, BrowserWindow, ipcMain, shell, Menu, nativeTheme, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');
const { centralLogger } = require('./logger.cjs');
const { registerMt5DiscoveryHandlers } = require('./mt5DiscoveryHandler.cjs');
const { registerMt5DataHandlers } = require('./mt5DataHandler.cjs');
const { lifecycleManager, LifecycleState } = require('./lifecycleManager.cjs');
const {
  MANUAL_MIN_SCALE,
  MANUAL_MAX_SCALE,
  loadUiScaleMode,
  saveUiScaleMode,
  resolveEffectiveScaleFactor,
} = require('./uiScaleManager.cjs');

// Prevent broken-pipe errors on detached/closed stdio streams from crashing Electron.
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', (err) => {
      if (err && err.code === 'EPIPE') return;
    });
  }
}

// --- Global Safety & Crash Policy ---
process.on('uncaughtException', (err) => {
  try {
    centralLogger.writeCrash('Uncaught Exception', err);
    if (app && app.isReady && app.isReady()) {
      try {
        dialog.showErrorBox(
          'FX Freeplay — Fatal Error',
          `An unhandled error occurred and the application must close:\n\n${err?.message || err}`
        );
      } catch (_) {}
    }
  } finally {
    if (app && app.exit) {
      app.exit(1);
    } else {
      process.exit(1);
    }
  }
});

process.on('unhandledRejection', (reason) => {
  centralLogger.writeCrash('Unhandled Rejection', reason);
  centralLogger.error(
    'UnhandledRejection',
    `Asynchronous promise rejected without catch handler: ${reason?.stack || reason}`
  );
});

centralLogger.setBroadcastCallback((entry) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) {
      w.webContents.send('v2:new-log', entry);
    }
  }
});

// UI controls when update downloads begin
autoUpdater.autoDownload = false;

function resolveIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'assets', 'icon-256.ico'),
    path.join(__dirname, '..', 'dist', 'favicon.svg'),
    path.join(__dirname, '..', 'public', 'favicon.svg'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function loadApplication(win) {
  const isDev = !app.isPackaged;
  if (isDev) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 600);
      const res = await fetch('http://localhost:5173', { signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok || res.status === 200 || res.status === 304) {
        centralLogger.info('AppLoader', 'Connected to V2 Vite dev server at http://localhost:5173');
        await win.loadURL('http://localhost:5173');
        return;
      }
    } catch (_) {
      // Dev server not reachable; fall through to built static bundle
    }
  }

  const distPath = path.join(__dirname, '..', 'dist', 'index.html');
  if (fs.existsSync(distPath)) {
    centralLogger.info('AppLoader', `Loading V2 static bundle from ${distPath}`);
    await win.loadFile(distPath);
    return;
  }

  centralLogger.error('AppLoader', `V2 bundle not found at ${distPath}`);
  const fallbackHtml = `
    <!doctype html>
    <html>
      <body style="margin:0;background:#131722;color:#fff;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;">
        <div style="max-width:480px;padding:32px;border:1px solid #2a2e39;border-radius:16px;background:#1e222d;">
          <h2 style="margin:0 0 8px 0;">FX Freeplay V2 Bundle Not Built</h2>
          <p style="color:#b2b5be;font-size:14px;line-height:1.5;margin:0;">
            Run <code>npm run dev</code> alongside Electron or run <code>npm run build</code> to generate <code>app-v2/dist/index.html</code>.
          </p>
        </div>
      </body>
    </html>
  `;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fallbackHtml)}`);
}

function wireAutoUpdaterEvents(win) {
  autoUpdater.removeAllListeners();

  const sendUpdate = (status, payload) => {
    if (!win.isDestroyed()) {
      win.webContents.send('v2:update-event', status, payload);
    }
  };

  autoUpdater.on('checking-for-update', () => sendUpdate('checking'));
  autoUpdater.on('update-available', (info) => sendUpdate('available', info));
  autoUpdater.on('update-not-available', (info) => sendUpdate('not-available', info));
  autoUpdater.on('download-progress', (progress) => sendUpdate('progress', progress));
  autoUpdater.on('update-downloaded', (info) => sendUpdate('downloaded', info));
  autoUpdater.on('error', (err) => {
    const msg = err == null ? 'unknown' : err.message || String(err);
    centralLogger.warn('AutoUpdater', msg);
    sendUpdate('error', msg);
  });
}

let mainWindow = null;
let currentUiScaleMode = 'auto';
let currentUiScaleFactor = 1.0;

function getWindowWorkArea(win) {
  try {
    const display =
      win && !win.isDestroyed()
        ? screen.getDisplayMatching(win.getBounds())
        : screen.getPrimaryDisplay();
    return display?.workAreaSize || { width: 1920, height: 1040 };
  } catch (_) {
    return { width: 1920, height: 1040 };
  }
}

function applyUiScaleToWindow(win, mode = currentUiScaleMode) {
  if (!win || win.isDestroyed()) return { mode: currentUiScaleMode, factor: currentUiScaleFactor };
  const workArea = getWindowWorkArea(win);
  const factor = resolveEffectiveScaleFactor(mode, workArea);
  currentUiScaleMode = mode;
  currentUiScaleFactor = factor;
  try {
    win.webContents.setZoomFactor(factor);
  } catch (err) {
    centralLogger.warn('UIScale', `Failed to apply zoom factor ${factor}: ${err?.message || err}`);
  }
  const state = { mode: currentUiScaleMode, factor, workArea };
  try {
    win.webContents.send('v2:ui-scale-changed', state);
  } catch (_) {}
  return state;
}

function createWindow() {
  const isDark = nativeTheme.shouldUseDarkColors;
  currentUiScaleMode = loadUiScaleMode(app);
  const primaryWorkArea = (() => {
    try {
      return screen.getPrimaryDisplay()?.workAreaSize || { width: 1280, height: 800 };
    } catch (_) {
      return { width: 1280, height: 800 };
    }
  })();
  const initialWidth = Math.max(960, Math.min(1440, primaryWorkArea.width));
  const initialHeight = Math.max(600, Math.min(900, primaryWorkArea.height));

  const win = new BrowserWindow({
    width: initialWidth,
    height: initialHeight,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: isDark ? '#131722' : '#ffffff',
    frame: false,
    autoHideMenuBar: true,
    icon: resolveIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  Menu.setApplicationMenu(null);

  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send('v2:window-maximized-changed', true);
  });
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send('v2:window-maximized-changed', false);
  });

  let moveScaleTimer = null;
  let lastDisplayId = null;
  try {
    lastDisplayId = screen.getDisplayMatching(win.getBounds()).id;
  } catch (_) {}
  win.on('moved', () => {
    if (currentUiScaleMode !== 'auto') return;
    clearTimeout(moveScaleTimer);
    moveScaleTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      try {
        const nextId = screen.getDisplayMatching(win.getBounds()).id;
        if (nextId !== lastDisplayId) {
          lastDisplayId = nextId;
          applyUiScaleToWindow(win, currentUiScaleMode);
        }
      } catch (_) {}
    }, 150);
  });

  win.webContents.on('did-finish-load', () => {
    applyUiScaleToWindow(win, currentUiScaleMode);
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    if (input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
      return;
    }
    if (mod && !input.shift && (input.key === '=' || input.key === '+')) {
      event.preventDefault();
      const next = Math.min(MANUAL_MAX_SCALE, Math.round((currentUiScaleFactor + 0.05) * 100) / 100);
      applyUiScaleToWindow(win, saveUiScaleMode(app, next));
      return;
    }
    if (mod && !input.shift && input.key === '-') {
      event.preventDefault();
      const next = Math.max(MANUAL_MIN_SCALE, Math.round((currentUiScaleFactor - 0.05) * 100) / 100);
      applyUiScaleToWindow(win, saveUiScaleMode(app, next));
      return;
    }
    if (mod && !input.shift && input.key === '0') {
      event.preventDefault();
      applyUiScaleToWindow(win, saveUiScaleMode(app, 'auto'));
      return;
    }
    if (!app.isPackaged) {
      const isF12 = input.key === 'F12';
      const isCtrlShiftI =
        mod && input.shift && (input.key === 'I' || input.key === 'i');
      const isCtrlR =
        mod && !input.shift && (input.key === 'r' || input.key === 'R');

      if (isF12 || isCtrlShiftI) {
        event.preventDefault();
        win.webContents.toggleDevTools();
      } else if (isCtrlR) {
        event.preventDefault();
        win.webContents.reload();
      }
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL() && (url.startsWith('http:') || url.startsWith('https:'))) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow = win;

  win.on('close', (event) => {
    if (lifecycleManager.state === LifecycleState.TERMINATED) {
      return; // Allow destruction
    }
    event.preventDefault();
    lifecycleManager.initiateShutdown(win);
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  wireAutoUpdaterEvents(win);
  loadApplication(win);
  centralLogger.info('Lifecycle', 'V2 main window initialized');
}

// --- Application Metadata IPC ---
ipcMain.handle('v2:get-app-metadata', () => ({
  version: app.getVersion(),
  name: app.getName(),
  platform: process.platform,
  arch: process.arch,
  electronVersion: process.versions.electron,
  chromeVersion: process.versions.chrome,
  nodeVersion: process.versions.node,
  isPackaged: app.isPackaged,
}));

// --- Auto-Updater IPC ---
ipcMain.on('v2:check-for-updates', () => {
  autoUpdater.checkForUpdates().catch((err) => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0 && !wins[0].isDestroyed()) {
      wins[0].webContents.send('v2:update-event', 'error', err?.message || String(err));
    }
  });
});

ipcMain.on('v2:download-update', () => {
  autoUpdater.downloadUpdate().catch((err) => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0 && !wins[0].isDestroyed()) {
      wins[0].webContents.send('v2:update-event', 'error', err?.message || String(err));
    }
  });
});

ipcMain.on('v2:install-update', () => {
  autoUpdater.quitAndInstall();
});

// --- Native OS & Window IPC ---
ipcMain.on('v2:open-external', (_event, url) => {
  if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
    shell.openExternal(url);
  }
});

ipcMain.on('v2:set-startup', (_event, payload) => {
  try {
    const login = Boolean(payload?.login);
    const hidden = Boolean(payload?.hidden);
    app.setLoginItemSettings({
      openAtLogin: login,
      openAsHidden: hidden,
      path: app.getPath('exe'),
    });
  } catch (err) {
    centralLogger.warn('StartupSettings', `Failed to set login item settings: ${err?.message || err}`);
  }
});

ipcMain.on('v2:update-theme-mode', (_event, mode) => {
  try {
    const isLight = mode === 'light';
    nativeTheme.themeSource = mode === 'system' ? 'system' : isLight ? 'light' : 'dark';
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) {
        const bg =
          mode === 'light'
            ? '#f8fafc'
            : mode === 'amoled'
              ? '#000000'
              : mode === 'system'
                ? (nativeTheme.shouldUseDarkColors ? '#131722' : '#f8fafc')
                : '#131722';
        w.setBackgroundColor(bg);
      }
    }
  } catch (err) {
    centralLogger.warn('ThemeSync', `Failed to update nativeTheme: ${err?.message || err}`);
  }
});

ipcMain.on('v2:window-minimize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) win.minimize();
});

ipcMain.on('v2:window-maximize-toggle', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  }
});

ipcMain.on('v2:window-close', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    lifecycleManager.initiateShutdown(win);
  }
});

ipcMain.handle('v2:window-is-maximized', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win && !win.isDestroyed() ? win.isMaximized() : false;
});

ipcMain.on('v2:window-toggle-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    win.setFullScreen(!win.isFullScreen());
  }
});

ipcMain.on('v2:window-reload', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    win.webContents.reload();
  }
});

ipcMain.handle('v2:get-ui-scale', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const workArea = getWindowWorkArea(win);
  const factor = resolveEffectiveScaleFactor(currentUiScaleMode, workArea);
  return { mode: currentUiScaleMode, factor, workArea };
});

ipcMain.handle('v2:set-ui-scale', (event, mode) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const saved = saveUiScaleMode(app, mode);
  return applyUiScaleToWindow(win, saved);
});

app.whenReady().then(() => {
  try {
    screen.on('display-metrics-changed', () => {
      if (mainWindow && !mainWindow.isDestroyed() && currentUiScaleMode === 'auto') {
        applyUiScaleToWindow(mainWindow, currentUiScaleMode);
      }
    });
  } catch (_) {}
});

// --- Central Logger IPC ---
ipcMain.on('v2:app-log', (_event, payload) => {
  if (payload && typeof payload === 'object') {
    const { level = 'INFO', category = 'Renderer', message = '' } = payload;
    centralLogger.writeEntry('RENDERER', level, category, message);
  }
});

ipcMain.handle('v2:get-recent-logs', () => centralLogger.getRecentLogs());

// --- MT5 Discovery IPC ---
registerMt5DiscoveryHandlers(ipcMain, app);

// --- MT5 Database & Timeframe IPC Foundation ---
registerMt5DataHandlers(ipcMain, app);

// --- Centralized Lifecycle Manager Registration ---
lifecycleManager.registerHooks(app);
lifecycleManager.registerIpc(ipcMain);

// --- Capture Media Save & Directory Picker IPC ---
const { dialog: electronDialog } = require('electron');
const { registerCaptureMediaHandlers } = require('./captureMediaHandler.cjs');
registerCaptureMediaHandlers(ipcMain, app, electronDialog, BrowserWindow);

// --- Lifecycle & Single-Instance Guard ---
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  centralLogger.info('Lifecycle', 'Secondary instance detected; focusing existing window and exiting');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    centralLogger.info('Lifecycle', `FX Freeplay V2 starting (v${app.getVersion()})`);

    // Run deterministic startup verification and crash recovery before opening window
    await lifecycleManager.runStartupRecovery();
    lifecycleManager.markReady();

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
