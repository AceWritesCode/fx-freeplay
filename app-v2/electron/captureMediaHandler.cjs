const fs = require('fs');
const path = require('path');

const MEDIA_SUBDIRS = {
  screenshot: 'Screenshots',
  video: 'Videos',
  gif: 'GIFs',
};

function getDefaultCaptureDirs(app) {
  const docsRoot = app.getPath('documents');
  const baseDir = path.join(docsRoot, 'FXFreeplay');
  return {
    screenshots: path.join(baseDir, MEDIA_SUBDIRS.screenshot),
    videos: path.join(baseDir, MEDIA_SUBDIRS.video),
    gifs: path.join(baseDir, MEDIA_SUBDIRS.gif),
  };
}

function registerCaptureMediaHandlers(ipcMain, app, dialog, BrowserWindow) {
  ipcMain.handle('v2:capture-get-default-dirs', () => {
    return getDefaultCaptureDirs(app);
  });

  ipcMain.handle('v2:capture-pick-directory', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const defaultPath =
      payload && typeof payload.defaultPath === 'string' && payload.defaultPath.trim()
        ? payload.defaultPath.trim()
        : app.getPath('documents');

    const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: 'Select Save Folder',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });

    if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('v2:capture-save-media', async (_event, payload) => {
    try {
      if (!payload || typeof payload !== 'object') {
        return { ok: false, error: 'Invalid media save payload.' };
      }

      const { mediaType, filename, buffer, customDir } = payload;
      const subdir = MEDIA_SUBDIRS[mediaType];
      if (!subdir) {
        return { ok: false, error: `Unsupported media type: ${String(mediaType)}` };
      }
      if (typeof filename !== 'string' || !filename.trim()) {
        return { ok: false, error: 'Invalid filename.' };
      }

      const defaults = getDefaultCaptureDirs(app);
      const defaultDir =
        mediaType === 'screenshot'
          ? defaults.screenshots
          : mediaType === 'video'
            ? defaults.videos
            : defaults.gifs;

      const targetDir =
        typeof customDir === 'string' && customDir.trim().length > 0
          ? path.resolve(customDir.trim())
          : defaultDir;

      const safeFilename = path.basename(filename.trim());
      if (!safeFilename) {
        return { ok: false, error: 'Invalid sanitized filename.' };
      }

      await fs.promises.mkdir(targetDir, { recursive: true });
      const filePath = path.join(targetDir, safeFilename);
      const nodeBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
      await fs.promises.writeFile(filePath, nodeBuffer);

      return {
        ok: true,
        filePath,
        dir: targetDir,
        filename: safeFilename,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to write media file to disk.',
      };
    }
  });
}

module.exports = {
  getDefaultCaptureDirs,
  registerCaptureMediaHandlers,
};
