const { app, BrowserWindow } = require('electron');
const path = require('path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../electron/preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // Load the built app dist or dev server
  const distIndex = path.join(__dirname, '../dist/index.html');
  console.log('Loading dist index:', distIndex);
  await win.loadFile(distIndex);

  // Wait a few seconds for React to mount and workspace to initialize
  await new Promise((r) => setTimeout(r, 2000));

  const result = await win.webContents.executeJavaScript(`
    (() => {
      const dots = document.querySelectorAll('.fx-bouncing-dot');
      const velaLoading = document.querySelectorAll('.vela-loading');
      const allOverlays = document.querySelectorAll('[data-testid="vela-chart-loading"], [data-testid="chart-auto-refresh-overlay"], [data-testid="bouncing-dots-loader"]');
      
      const inspectEl = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return {
          tagName: el.tagName,
          className: el.className,
          rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
          position: style.position,
          inset: style.inset,
          top: style.top,
          left: style.left,
          display: style.display,
          backdropFilter: style.backdropFilter || style.webkitBackdropFilter,
          backgroundColor: style.backgroundColor,
          parent: el.parentElement ? {
            tagName: el.parentElement.tagName,
            className: el.parentElement.className,
            rect: el.parentElement.getBoundingClientRect(),
          } : null
        };
      };

      return {
        dotsCount: dots.length,
        dotsInfo: Array.from(dots).map(d => ({
          rect: d.getBoundingClientRect(),
          parentRect: d.parentElement?.getBoundingClientRect()
        })),
        velaLoadingCount: velaLoading.length,
        overlays: Array.from(allOverlays).map(inspectEl),
        bodySize: { width: document.body.clientWidth, height: document.body.clientHeight },
        chartContainer: inspectEl(document.querySelector('[data-testid="vela-chart-container"]')),
        workspaceChartArea: inspectEl(document.querySelector('[data-testid="workspace-chart-area"]')),
      };
    })()
  `);

  console.log('INSPECTION RESULT:\n', JSON.stringify(result, null, 2));

  win.destroy();
  app.exit(0);
});
