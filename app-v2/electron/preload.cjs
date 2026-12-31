const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mt5DiscoveryAPI', {
  discoverEnvironment: (requestId) =>
    ipcRenderer.invoke('v2:mt5-discover-environment', { requestId }),
  inspectTerminal: (exePath, dataPath, requestId) =>
    ipcRenderer.invoke('v2:mt5-inspect-terminal', { exePath, dataPath, requestId }),
  authenticateAccount: (payload) =>
    ipcRenderer.invoke('v2:mt5-authenticate-account', payload),
  detectActiveChart: (exePath, expectedLogin, expectedServer, requestId) =>
    ipcRenderer.invoke('v2:mt5-detect-active-chart', {
      exePath,
      expectedLogin,
      expectedServer,
      requestId,
    }),
  installPython: () => ipcRenderer.invoke('v2:mt5-install-python'),
  installMt5Terminal: () => ipcRenderer.invoke('v2:mt5-install-terminal'),
  installMt5Library: (requestId) =>
    ipcRenderer.invoke('v2:mt5-install-library', { requestId }),
  onSetupProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => {
      if (payload && typeof payload === 'object') callback(payload);
    };
    ipcRenderer.on('v2:mt5-setup-progress', listener);
    return () => ipcRenderer.removeListener('v2:mt5-setup-progress', listener);
  },
  cancelDiscovery: (requestId) => ipcRenderer.send('v2:mt5-cancel-discovery', requestId || 'all'),
});

contextBridge.exposeInMainWorld('mt5DataAPI', {
  initializeEnvironment: (params) =>
    ipcRenderer.invoke('v2:db-initialize-environment', params),
  getEnvironmentSummary: (params) =>
    ipcRenderer.invoke('v2:db-get-environment-summary', params),
  validateActiveConsistency: (params) =>
    ipcRenderer.invoke('v2:db-validate-active-consistency', params),
  checkAccountReadiness: (params) =>
    ipcRenderer.invoke('v2:db-check-account-readiness', params),
  reconcileAccount: (params) =>
    ipcRenderer.invoke('v2:db-reconcile-account', params),
  resolveTimeframe: (params) =>
    ipcRenderer.invoke('v2:tf-resolve', params),
  importChartData: (request) => {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return Promise.reject(new TypeError('importChartData requires a valid request object.'));
    }
    const cleanExe = typeof request.exePath === 'string'
      ? request.exePath.trim()
      : (typeof request.exe_path === 'string' ? request.exe_path.trim() : '');
    const cleanServer = typeof request.server === 'string' ? request.server.trim() : '';
    const cleanSymbol = typeof request.symbol === 'string' ? request.symbol.trim() : '';
    const rawLogin = Number(request.login);
    const hasTf = typeof request.timeframe === 'string' && request.timeframe.trim().length > 0;

    if (!cleanExe || !cleanServer || !cleanSymbol || !Number.isInteger(rawLogin) || rawLogin <= 0 || !hasTf) {
      return Promise.reject(
        new TypeError('importChartData requires non-empty exePath, server, positive integer login, symbol, and timeframe.')
      );
    }
    return ipcRenderer.invoke('v2:mt5-import-chart', request);
  },
  onImportProgress: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('onImportProgress requires a callback function.');
    }
    const listener = (_event, progressEvent) => {
      if (progressEvent && typeof progressEvent === 'object') {
        callback(progressEvent);
      }
    };
    ipcRenderer.on('v2:mt5-import-progress', listener);
    return () => {
      ipcRenderer.removeListener('v2:mt5-import-progress', listener);
    };
  },
  cancelImport: (importId) => {
    if (typeof importId !== 'string' || !importId.trim()) {
      return Promise.reject(new TypeError('cancelImport requires a non-empty importId string.'));
    }
    return ipcRenderer.invoke('v2:mt5-cancel-import', importId.trim());
  },
  refreshChartData: (request) => {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return Promise.reject(new TypeError('refreshChartData requires a valid request object.'));
    }
    const cleanAccountId = typeof request.accountId === 'string'
      ? request.accountId.trim()
      : (typeof request.account_id === 'string' ? request.account_id.trim() : '');
    const cleanSymbol = typeof request.symbol === 'string' ? request.symbol.trim() : '';
    const hasTf = typeof request.timeframe === 'string' && request.timeframe.trim().length > 0;
    if (!cleanAccountId || !cleanSymbol || !hasTf) {
      return Promise.reject(
        new TypeError('refreshChartData requires non-empty accountId, symbol, and timeframe.')
      );
    }
    return ipcRenderer.invoke('v2:mt5-refresh-chart', request);
  },
  onRefreshProgress: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('onRefreshProgress requires a callback function.');
    }
    const listener = (_event, progressEvent) => {
      if (progressEvent && typeof progressEvent === 'object') {
        callback(progressEvent);
      }
    };
    ipcRenderer.on('v2:mt5-refresh-progress', listener);
    return () => {
      ipcRenderer.removeListener('v2:mt5-refresh-progress', listener);
    };
  },
  cancelRefresh: (refreshId) => {
    if (typeof refreshId !== 'string' || !refreshId.trim()) {
      return Promise.reject(new TypeError('cancelRefresh requires a non-empty refreshId string.'));
    }
    return ipcRenderer.invoke('v2:mt5-cancel-refresh', refreshId.trim());
  },
  loadTimeframeDataset: (request) => {
    if (!request || typeof request !== 'object') {
      return Promise.reject(new TypeError('loadTimeframeDataset requires a request object.'));
    }
    const cleanSymbol = typeof request.symbol === 'string' ? request.symbol.trim() : '';
    const hasTf = typeof request.timeframe === 'string' && request.timeframe.trim().length > 0;
    if (!cleanSymbol || !hasTf) {
      return Promise.reject(
        new TypeError('loadTimeframeDataset requires non-empty symbol and timeframe.')
      );
    }
    return ipcRenderer.invoke('v2:mt5-load-timeframe-dataset', request);
  },
  switchTimeframeImport: (request) => {
    if (!request || typeof request !== 'object') {
      return Promise.reject(new TypeError('switchTimeframeImport requires a request object.'));
    }
    const cleanSymbol = typeof request.symbol === 'string' ? request.symbol.trim() : '';
    const hasTf = typeof request.timeframe === 'string' && request.timeframe.trim().length > 0;
    if (!cleanSymbol || !hasTf) {
      return Promise.reject(
        new TypeError('switchTimeframeImport requires non-empty symbol and timeframe.')
      );
    }
    return ipcRenderer.invoke('v2:mt5-switch-timeframe-import', request);
  },
  onTimeframeSwitchProgress: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('onTimeframeSwitchProgress requires a callback function.');
    }
    const listener = (_event, progressEvent) => {
      if (progressEvent && typeof progressEvent === 'object') {
        callback(progressEvent);
      }
    };
    ipcRenderer.on('v2:mt5-timeframe-progress', listener);
    return () => {
      ipcRenderer.removeListener('v2:mt5-timeframe-progress', listener);
    };
  },
  cancelTimeframeSwitch: (switchId) => {
    if (typeof switchId !== 'string' || !switchId.trim()) {
      return Promise.reject(new TypeError('cancelTimeframeSwitch requires a non-empty switchId string.'));
    }
    return ipcRenderer.invoke('v2:mt5-cancel-timeframe-switch', switchId.trim());
  },
  syncSymbolCatalog: (params) =>
    ipcRenderer.invoke('v2:mt5-sync-symbol-catalog', params || {}),
  searchSymbolCatalog: (params) =>
    ipcRenderer.invoke('v2:db-search-symbol-catalog', params || {}),
  deleteWatchlistSymbol: (params) => {
    if (!params || typeof params.symbolName !== 'string' || !params.symbolName.trim()) {
      return Promise.reject(new TypeError('deleteWatchlistSymbol requires a non-empty symbolName.'));
    }
    return ipcRenderer.invoke('v2:db-delete-watchlist-symbol', params);
  },
  inspectDataManagement: (params) =>
    ipcRenderer.invoke('v2:db-inspect-all', params),
  inspectDatabaseTables: (params) => {
    if (!params || typeof params.dbKind !== 'string' || !params.dbKind.trim()) {
      return Promise.reject(new TypeError('inspectDatabaseTables requires dbKind.'));
    }
    return ipcRenderer.invoke('v2:db-inspect-tables', params);
  },
  queryTableRecords: (params) => {
    if (!params || typeof params.dbKind !== 'string' || typeof params.tableName !== 'string') {
      return Promise.reject(new TypeError('queryTableRecords requires dbKind and tableName.'));
    }
    return ipcRenderer.invoke('v2:db-query-records', params);
  },
  restoreActiveChart: (params) =>
    ipcRenderer.invoke('v2:db-restore-active-chart', params || {}),
  queryCandleRange: (params) => {
    if (!params || typeof params.symbol !== 'string' || !params.symbol.trim() || typeof params.timeframe !== 'string' || !params.timeframe.trim()) {
      return Promise.reject(new TypeError('queryCandleRange requires non-empty symbol and timeframe.'));
    }
    return ipcRenderer.invoke('v2:db-query-candle-range', params);
  },
  fetchOlderCandles: (params) => {
    if (!params || typeof params.symbol !== 'string' || !params.symbol.trim() || typeof params.timeframe !== 'string' || !params.timeframe.trim()) {
      return Promise.reject(new TypeError('fetchOlderCandles requires non-empty symbol and timeframe.'));
    }
    return ipcRenderer.invoke('v2:db-fetch-older-candles', params);
  },
  probeMt5Account: (params) =>
    ipcRenderer.invoke('v2:db-probe-mt5-account', params || {}),
  switchActiveAccount: (params) =>
    ipcRenderer.invoke('v2:db-switch-active-account', params || {}),
  deleteTimeframeDataset: (params) => {
    if (!params || typeof params.accountId !== 'string' || !params.accountId.trim() || typeof params.timeframeId !== 'string' || !params.timeframeId.trim()) {
      return Promise.reject(new TypeError('deleteTimeframeDataset requires non-empty accountId and timeframeId.'));
    }
    return ipcRenderer.invoke('v2:db-delete-timeframe', params);
  },
  deleteSymbolDataset: (params) => {
    if (!params || typeof params.accountId !== 'string' || !params.accountId.trim() || typeof params.symbolName !== 'string' || !params.symbolName.trim()) {
      return Promise.reject(new TypeError('deleteSymbolDataset requires non-empty accountId and symbolName.'));
    }
    return ipcRenderer.invoke('v2:db-delete-symbol', params);
  },
  deleteAccount: (params) => {
    if (!params || typeof params.accountId !== 'string' || !params.accountId.trim()) {
      return Promise.reject(new TypeError('deleteAccount requires a non-empty accountId.'));
    }
    return ipcRenderer.invoke('v2:db-delete-account', params);
  },
  deleteTerminal: (params) => {
    if (!params || typeof params.terminalId !== 'string' || !params.terminalId.trim()) {
      return Promise.reject(new TypeError('deleteTerminal requires a non-empty terminalId.'));
    }
    return ipcRenderer.invoke('v2:db-delete-terminal', params);
  },
  factoryReset: (params) => {
    if (!params || typeof params.confirm !== 'string' || params.confirm.trim().toUpperCase() !== 'RESET') {
      return Promise.reject(new TypeError("factoryReset requires confirm='RESET'."));
    }
    return ipcRenderer.invoke('v2:db-factory-reset', params);
  },
  openDataFolder: () => ipcRenderer.invoke('v2:db-open-data-folder'),
  syncJournalHistory: (params) => ipcRenderer.invoke('v2:mt5-sync-journal-history', params),
  setLiveSubscriptions: (params) => ipcRenderer.invoke('v2:mt5-live-set-subscriptions', params),
  setLiveChartStream: (params) => ipcRenderer.invoke('v2:mt5-live-set-chart-stream', params),
  setLiveChartStreams: (params) => ipcRenderer.invoke('v2:mt5-live-set-chart-streams', params),
  upsertLiveClosedCandle: (params) => ipcRenderer.invoke('v2:mt5-upsert-live-closed-candle', params),
  stopLiveStream: () => ipcRenderer.invoke('v2:mt5-live-stop'),
  onLiveTickBatch: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:mt5-live-ticks', listener);
    return () => ipcRenderer.removeListener('v2:mt5-live-ticks', listener);
  },
  onLiveChartHead: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:mt5-live-chart-head', listener);
    return () => ipcRenderer.removeListener('v2:mt5-live-chart-head', listener);
  },
  onLiveChartBar: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:mt5-live-chart-bar', listener);
    return () => ipcRenderer.removeListener('v2:mt5-live-chart-bar', listener);
  },
  onLiveStreamStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:mt5-live-status', listener);
    return () => ipcRenderer.removeListener('v2:mt5-live-status', listener);
  },
  onLiveSymbolError: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:mt5-live-symbol-error', listener);
    return () => ipcRenderer.removeListener('v2:mt5-live-symbol-error', listener);
  },
});

contextBridge.exposeInMainWorld('lifecycleAPI', {
  getState: () => ipcRenderer.invoke('v2:lifecycle-get-state'),
  runStartupRecovery: () => ipcRenderer.invoke('v2:lifecycle-startup-recovery'),
  onShutdownProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('v2:shutdown-progress', listener);
    return () => ipcRenderer.removeListener('v2:shutdown-progress', listener);
  },
  onShutdownRequestPersistence: (callback) => {
    const listener = async () => {
      try {
        await callback();
        ipcRenderer.send('v2:shutdown-persistence-complete', { ok: true });
      } catch (err) {
        ipcRenderer.send('v2:shutdown-persistence-complete', {
          ok: false,
          error: err?.message || String(err),
        });
      }
    };
    ipcRenderer.on('v2:shutdown-request-persistence', listener);
    return () => ipcRenderer.removeListener('v2:shutdown-request-persistence', listener);
  },
  forceQuit: () => ipcRenderer.send('v2:shutdown-force-quit'),
});

contextBridge.exposeInMainWorld('updaterAPI', {
  checkForUpdates: () => ipcRenderer.send('v2:check-for-updates'),
  downloadUpdate: () => ipcRenderer.send('v2:download-update'),
  installUpdate: () => ipcRenderer.send('v2:install-update'),
  onUpdateEvent: (callback) => {
    const listener = (_event, message, data) => callback(message, data);
    ipcRenderer.on('v2:update-event', listener);
    return () => {
      ipcRenderer.removeListener('v2:update-event', listener);
    };
  },
});

contextBridge.exposeInMainWorld('electronAPI', {
  getAppMetadata: () => ipcRenderer.invoke('v2:get-app-metadata'),
  openExternal: (url) => ipcRenderer.send('v2:open-external', url),
  setStartup: (settings) => ipcRenderer.send('v2:set-startup', settings),
  setThemeMode: (mode) => ipcRenderer.send('v2:update-theme-mode', mode),
  minimizeWindow: () => ipcRenderer.send('v2:window-minimize'),
  toggleMaximizeWindow: () => ipcRenderer.send('v2:window-maximize-toggle'),
  closeWindow: () => ipcRenderer.send('v2:window-close'),
  isMaximized: () => ipcRenderer.invoke('v2:window-is-maximized'),
  toggleFullScreen: () => ipcRenderer.send('v2:window-toggle-fullscreen'),
  reloadWindow: () => ipcRenderer.send('v2:window-reload'),
  getUiScale: () => ipcRenderer.invoke('v2:get-ui-scale'),
  setUiScale: (mode) => ipcRenderer.invoke('v2:set-ui-scale', mode),
  onUiScaleChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('v2:ui-scale-changed', listener);
    return () => ipcRenderer.removeListener('v2:ui-scale-changed', listener);
  },
  onMaximizedChange: (callback) => {
    const listener = (_event, isMax) => callback(Boolean(isMax));
    ipcRenderer.on('v2:window-maximized-changed', listener);
    return () => {
      ipcRenderer.removeListener('v2:window-maximized-changed', listener);
    };
  },
  logger: {
    log: (level, category, message) => ipcRenderer.send('v2:app-log', { level, category, message }),
    debug: (category, message) => ipcRenderer.send('v2:app-log', { level: 'DEBUG', category, message }),
    info: (category, message) => ipcRenderer.send('v2:app-log', { level: 'INFO', category, message }),
    warn: (category, message) => ipcRenderer.send('v2:app-log', { level: 'WARN', category, message }),
    error: (category, message) => ipcRenderer.send('v2:app-log', { level: 'ERROR', category, message }),
    getRecentLogs: () => ipcRenderer.invoke('v2:get-recent-logs'),
    onNewLog: (callback) => {
      const listener = (_event, entry) => callback(entry);
      ipcRenderer.on('v2:new-log', listener);
      return () => {
        ipcRenderer.removeListener('v2:new-log', listener);
      };
    },
  },
  capture: {
    getDefaultDirs: () => ipcRenderer.invoke('v2:capture-get-default-dirs'),
    pickDirectory: (defaultPath) =>
      ipcRenderer.invoke('v2:capture-pick-directory', { defaultPath }),
    saveMedia: (payload) => ipcRenderer.invoke('v2:capture-save-media', payload),
  },
});
