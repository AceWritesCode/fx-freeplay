import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { appLifecycleStore } from '@v2/state/appLifecycleStore';
import { chartOperationCoordinator } from '@v2/state/chartOperationCoordinator';
import {
  DEFAULT_APP_PREFERENCES,
  DEFAULT_PERSISTED_CHART_SETTINGS,
  DEFAULT_RELEASE_METADATA,
  type AppPreferences,
  type PersistedChartSettings,
  type ReleaseMetadata,
} from '@v2/persistence/schema';
import type { ChartSettingsState } from '@v2/features/charting-workspace/types/workspace';
import { preferencesService } from '@v2/services/preferencesService';
import {
  INITIAL_UPDATE_STATE,
  subscribeToUpdateEvents,
  triggerCheckForUpdates,
  triggerDownloadUpdate,
  triggerInstallUpdate,
  type UpdateState,
} from '@v2/services/updateService';
import { applyThemeModeToDOM } from '@v2/theme/themeApplier';
import {
  getThemeChartBackground,
  isValidThemeMode,
  type CustomThemePalette,
  type SavedCustomTheme,
  type ThemeMode,
} from '@v2/theme/tokens';
import type { ActiveChartRestorationResult, AppMetadata, Mt5ChartDatasetHandoff } from '@v2/types/electron';
import type { AppView, SettingsSectionId } from './types';
import { AppContext, type Mt5UnifiedAccount, type Mt5UnifiedConnection, type StartupRestorationState } from './useAppContext';

const INITIAL_MT5_CONNECTION: Mt5UnifiedConnection = {
  status: 'loading',
  connected: false,
  accounts: [],
  activeAccountId: null,
  activeTerminalId: null,
  activeExePath: null,
};

const FALLBACK_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.0.0';

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isInitialized, setIsInitialized] = useState(false);
  const [persistenceAvailable, setPersistenceAvailable] = useState(true);
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<AppView>('splash');
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('general');
  const [preferences, setPreferences] = useState<AppPreferences>(DEFAULT_APP_PREFERENCES);
  const [releaseMetadata, setReleaseMetadata] = useState<ReleaseMetadata>(DEFAULT_RELEASE_METADATA);
  const [chartSettingsData, setChartSettingsData] = useState<PersistedChartSettings>(DEFAULT_PERSISTED_CHART_SETTINGS);
  const [appVersion, setAppVersion] = useState<string>(FALLBACK_VERSION);
  const [appMetadata, setAppMetadata] = useState<AppMetadata | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState>(INITIAL_UPDATE_STATE);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [mt5Connection, setMt5Connection] = useState<Mt5UnifiedConnection>(INITIAL_MT5_CONNECTION);
  const lifecycleSnap = useSyncExternalStore(
    appLifecycleStore.subscribe,
    appLifecycleStore.getSnapshot,
    appLifecycleStore.getSnapshot
  );

  const startupRestoration: StartupRestorationState = useMemo(() => {
    const rawStatus = lifecycleSnap.application.restorationStatus;
    if (
      rawStatus === 'idle' &&
      typeof window !== 'undefined' &&
      typeof window.mt5DataAPI?.restoreActiveChart === 'function'
    ) {
      return { status: 'restoring', result: null };
    }
    return {
      status: rawStatus === 'idle' ? 'empty' : rawStatus,
      result: lifecycleSnap.application.restorationResult,
    };
  }, [lifecycleSnap.application.restorationStatus, lifecycleSnap.application.restorationResult]);

  const releaseMetaRef = useRef<ReleaseMetadata>(DEFAULT_RELEASE_METADATA);
  const pendingSplashCompleteRef = useRef(false);
  const autoCheckedRef = useRef(false);

  useEffect(() => {
    releaseMetaRef.current = releaseMetadata;
  }, [releaseMetadata]);

  // Apply initial theme immediately on first paint so there is zero unstyled flash.
  // Reads cached preference if available before IndexedDB hydration finishes.
  useEffect(() => {
    let initialMode = DEFAULT_APP_PREFERENCES.themeMode;
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const cached = window.localStorage.getItem('fx_v2_theme_mode');
        if (cached && isValidThemeMode(cached)) {
          initialMode = cached;
        }
      } catch {
        // ignore
      }
    }
    applyThemeModeToDOM(initialMode);
  }, []);

  const refreshMt5Connection = useCallback(async (): Promise<Mt5UnifiedConnection> => {
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (!api || typeof api.getEnvironmentSummary !== 'function') {
      const disconnected: Mt5UnifiedConnection = {
        status: 'disconnected',
        connected: false,
        accounts: [],
        activeAccountId: null,
        activeTerminalId: null,
        activeExePath: null,
      };
      setMt5Connection(disconnected);
      return disconnected;
    }

    try {
      const res = (await api.getEnvironmentSummary()) as {
        ok?: boolean;
        success?: boolean;
        summary?: {
          state?: { active_account_id?: string | null; active_terminal_id?: string | null };
          accounts?: Array<{
            account_id?: string;
            last_terminal_id?: string | null;
            login?: number;
            server?: string;
            broker_name?: string;
            currency?: string;
            balance?: number | null;
            equity?: number | null;
          }>;
          terminals?: Array<{
            terminal_id?: string;
            exe_path?: string;
            data_path?: string;
          }>;
        };
      } | null;

      const summary = res?.summary;
      const rawAccounts = Array.isArray(summary?.accounts) ? summary.accounts : [];
      const rawTerminals = Array.isArray(summary?.terminals) ? summary.terminals : [];
      const activeAccountId = summary?.state?.active_account_id ?? rawAccounts[0]?.account_id ?? null;
      const activeAccountObj = rawAccounts.find((a) => a.account_id === activeAccountId) ?? null;
      const activeTerminalId =
        activeAccountObj?.last_terminal_id ??
        summary?.state?.active_terminal_id ??
        rawTerminals[0]?.terminal_id ??
        null;

      const primaryTerminal =
        rawTerminals.find((t) => t.terminal_id === activeTerminalId && t.exe_path) ??
        rawTerminals.find((t) => Boolean(t.exe_path)) ??
        null;

      const accounts: Mt5UnifiedAccount[] = rawAccounts
        .filter((a) => Boolean(a.account_id))
        .map((a) => ({
          accountId: String(a.account_id),
          login: Number(a.login || 0),
          server: String(a.server || ''),
          brokerName: String(a.broker_name || ''),
          currency: String(a.currency || 'USD'),
          balance: typeof a.balance === 'number' ? a.balance : null,
          equity: typeof a.equity === 'number' ? a.equity : null,
          terminalId: primaryTerminal?.terminal_id ? String(primaryTerminal.terminal_id) : null,
          exePath: primaryTerminal?.exe_path ? String(primaryTerminal.exe_path) : null,
          dataPath: primaryTerminal?.data_path ? String(primaryTerminal.data_path) : null,
        }));

      const connected = accounts.length > 0 && Boolean(primaryTerminal?.exe_path);
      const next: Mt5UnifiedConnection = {
        status: connected ? 'connected' : 'disconnected',
        connected,
        accounts,
        activeAccountId,
        activeTerminalId: primaryTerminal?.terminal_id ? String(primaryTerminal.terminal_id) : activeTerminalId,
        activeExePath: primaryTerminal?.exe_path ? String(primaryTerminal.exe_path) : null,
      };
      setMt5Connection(next);
      return next;
    } catch {
      const disconnected: Mt5UnifiedConnection = {
        status: 'disconnected',
        connected: false,
        accounts: [],
        activeAccountId: null,
        activeTerminalId: null,
        activeExePath: null,
      };
      setMt5Connection(disconnected);
      return disconnected;
    }
  }, []);

  const refreshStartupRestoration = useCallback(async (markRestoring = true): Promise<ActiveChartRestorationResult | null> => {
    const result = await chartOperationCoordinator.restoreWorkspace({ force: markRestoring, markRestoring });
    void refreshMt5Connection();
    return result;
  }, [refreshMt5Connection]);

  const invalidateStartupRestoration = useCallback(() => {
    chartOperationCoordinator.invalidateRestoration();
    void refreshMt5Connection();
  }, [refreshMt5Connection]);

  const syncRestoredHandoff = useCallback((handoff: Mt5ChartDatasetHandoff) => {
    chartOperationCoordinator.syncRestoredHandoff(handoff);
    void refreshMt5Connection();
  }, [refreshMt5Connection]);

  // Initialize V2 UI persistence, load preferences & metadata, pre-restore active SQLite chart cleanly, and subscribe to updater events
  useEffect(() => {
    let active = true;

    const unsubscribeUpdates = subscribeToUpdateEvents({
      onStateChange: (updater) => {
        if (!active) return;
        setUpdateState(updater);
      },
      onReleaseNotesExtracted: (notes) => {
        if (!active) return;
        const currentMeta = releaseMetaRef.current;
        void preferencesService
          .updateReleaseMetadata(currentMeta, {
            pendingReleaseNotes: notes,
            lastCheckedAt: Date.now(),
          })
          .then((updated) => {
            if (active) setReleaseMetadata(updated);
          });
      },
    });

    // Non-blocking startup SQLite chart restoration: single-flight via chartOperationCoordinator
    const restoreTimer = setTimeout(() => {
      if (active) {
        void chartOperationCoordinator.restoreWorkspace({ force: false, markRestoring: false });
        void refreshMt5Connection();
      }
    }, 0);

    async function bootstrap() {
      const [hydrated, metadata] = await Promise.all([
        preferencesService.initializeAndLoad(),
        window.electronAPI?.getAppMetadata?.().catch(() => null) ?? Promise.resolve(null),
      ]);

      if (!active) return;

      const resolvedVersion = metadata?.version || FALLBACK_VERSION;
      setAppVersion(resolvedVersion);
      setAppMetadata(metadata);

      // If syncChartBackgroundWithTheme is active, ensure chart settings background matches the active theme
      // (preserve user's Custom Image mode and base background color when active).
      const isSyncBg = Boolean(hydrated.preferences.syncChartBackgroundWithTheme);
      const isCustomBg = hydrated.chartSettings.settings.backgroundType === 'Custom Image';
      if (isSyncBg && !isCustomBg) {
        const expectedBg = getThemeChartBackground(
          hydrated.preferences.themeMode,
          hydrated.preferences.customThemePalette
        );
        if (
          hydrated.chartSettings.settings.background !== expectedBg ||
          hydrated.chartSettings.settings.uiThemeMode !== hydrated.preferences.themeMode ||
          !hydrated.chartSettings.settings.syncChartBackgroundWithTheme
        ) {
          hydrated.chartSettings.settings = {
            ...hydrated.chartSettings.settings,
            background: expectedBg,
            backgroundType: 'Solid',
            uiThemeMode: hydrated.preferences.themeMode,
            syncChartBackgroundWithTheme: true,
          };
          void preferencesService.updateChartSettings({
            settings: {
              background: expectedBg,
              backgroundType: 'Solid',
              uiThemeMode: hydrated.preferences.themeMode,
              syncChartBackgroundWithTheme: true,
            },
          });
        }
      }

      setPreferences(hydrated.preferences);
      setChartSettingsData(hydrated.chartSettings);
      applyThemeModeToDOM(hydrated.preferences.themeMode, hydrated.preferences.customThemePalette);
      setPersistenceAvailable(hydrated.persistenceAvailable);
      setStartupWarning(hydrated.persistenceError);

      let resolvedReleaseMeta = hydrated.releaseMetadata;
      if (resolvedReleaseMeta.lastSeenVersion === null) {
        resolvedReleaseMeta = await preferencesService.updateReleaseMetadata(resolvedReleaseMeta, {
          lastSeenVersion: resolvedVersion,
        });
      } else if (resolvedReleaseMeta.lastSeenVersion !== resolvedVersion) {
        setShowWhatsNew(true);
      }

      if (!active) return;
      setReleaseMetadata(resolvedReleaseMeta);
      setIsInitialized(true);

      if (hydrated.preferences.autoCheckUpdates && !autoCheckedRef.current) {
        autoCheckedRef.current = true;
        triggerCheckForUpdates();
      }

      if (pendingSplashCompleteRef.current) {
        pendingSplashCompleteRef.current = false;
        setCurrentView('charts');
      }
    }

    void bootstrap();

    return () => {
      active = false;
      clearTimeout(restoreTimer);
      unsubscribeUpdates();
    };
  }, [refreshMt5Connection, refreshStartupRestoration]);

  const navigate = useCallback((view: AppView) => {
    if (view === 'splash') return;
    setCurrentView(view);
  }, []);

  const openSettings = useCallback((section: SettingsSectionId = 'general') => {
    setSettingsSection(section);
    setCurrentView('settings');
  }, []);

  const completeSplash = useCallback(() => {
    if (isInitialized) {
      setCurrentView('charts');
    } else {
      pendingSplashCompleteRef.current = true;
    }
  }, [isInitialized]);

  const previewSnapshotRef = useRef<{ mode: ThemeMode; palette: CustomThemePalette } | null>(null);

  const updatePreferences = useCallback(async (patch: Partial<AppPreferences>) => {
    if (patch.themeMode !== undefined || patch.customThemePalette !== undefined) {
      previewSnapshotRef.current = null;
    }
    setPreferences((prev) => {
      const optimistic = { ...prev, ...patch, defaultLaunchView: 'charts' as const };
      void preferencesService.updatePreferences(prev, patch).then((persisted) => {
        setPreferences(persisted);
      });
      return optimistic;
    });
  }, []);

  const updateChartSettings = useCallback(
    async (patch: {
      settings?: Partial<ChartSettingsState>;
      customPresets?: Record<string, ChartSettingsState>;
      recentColors?: string[];
    }) => {
      setChartSettingsData((prev) => ({
        ...prev,
        settings: patch.settings ? { ...prev.settings, ...patch.settings } : prev.settings,
        customPresets: patch.customPresets !== undefined ? patch.customPresets : prev.customPresets,
        recentColors: patch.recentColors !== undefined ? patch.recentColors : prev.recentColors,
        updatedAt: Date.now(),
      }));
      const persisted = await preferencesService.updateChartSettings(patch);
      setChartSettingsData(persisted);
      return persisted;
    },
    []
  );

  // Apply theme to DOM whenever preferences.themeMode or customThemePalette changes
  useEffect(() => {
    if (!isInitialized) return;
    applyThemeModeToDOM(preferences.themeMode, preferences.customThemePalette);
  }, [isInitialized, preferences.themeMode, preferences.customThemePalette]);

  // Dynamic OS preference listener when system theme mode is active
  useEffect(() => {
    if (preferences.themeMode !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    const handleSystemThemeChange = () => {
      applyThemeModeToDOM('system', preferences.customThemePalette);
      if (
        preferences.syncChartBackgroundWithTheme &&
        chartSettingsData.settings.backgroundType !== 'Custom Image'
      ) {
        const nextBg = getThemeChartBackground('system', preferences.customThemePalette);
        void updateChartSettings({
          settings: {
            background: nextBg,
            backgroundType: 'Solid',
            uiThemeMode: 'system',
            syncChartBackgroundWithTheme: true,
          },
        });
      }
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemThemeChange);
      return () => {
        mediaQuery.removeEventListener('change', handleSystemThemeChange);
      };
    } else if (typeof (mediaQuery as any).addListener === 'function') {
      (mediaQuery as any).addListener(handleSystemThemeChange);
      return () => {
        (mediaQuery as any).removeListener(handleSystemThemeChange);
      };
    }
  }, [
    preferences.themeMode,
    preferences.customThemePalette,
    preferences.syncChartBackgroundWithTheme,
    chartSettingsData.settings.backgroundType,
    updateChartSettings,
  ]);

  const setThemeMode = useCallback(
    async (mode: ThemeMode) => {
      previewSnapshotRef.current = null;
      await updatePreferences({ themeMode: mode });

      const isCustomBg = chartSettingsData.settings.backgroundType === 'Custom Image';
      if (preferences.syncChartBackgroundWithTheme && !isCustomBg) {
        const nextBg = getThemeChartBackground(mode, preferences.customThemePalette);
        await updateChartSettings({
          settings: {
            background: nextBg,
            backgroundType: 'Solid',
            uiThemeMode: mode,
            syncChartBackgroundWithTheme: true,
          },
        });
      } else {
        await updateChartSettings({
          settings: {
            uiThemeMode: mode,
            ...(isCustomBg ? {} : { syncChartBackgroundWithTheme: false }),
          },
        });
      }
    },
    [
      preferences.syncChartBackgroundWithTheme,
      preferences.customThemePalette,
      chartSettingsData.settings.backgroundType,
      updatePreferences,
      updateChartSettings,
    ]
  );

  const setCustomThemePalette = useCallback(
    async (palette: CustomThemePalette) => {
      previewSnapshotRef.current = null;
      await updatePreferences({ customThemePalette: palette });

      if (
        preferences.themeMode === 'custom' &&
        preferences.syncChartBackgroundWithTheme &&
        chartSettingsData.settings.backgroundType !== 'Custom Image'
      ) {
        await updateChartSettings({
          settings: {
            background: palette.bgApp,
            backgroundType: 'Solid',
            customPalette: palette,
            syncChartBackgroundWithTheme: true,
          },
        });
      }
    },
    [
      preferences.themeMode,
      preferences.syncChartBackgroundWithTheme,
      chartSettingsData.settings.backgroundType,
      updatePreferences,
      updateChartSettings,
    ]
  );

  const setSavedCustomThemes = useCallback(
    async (themes: SavedCustomTheme[]) => {
      await updatePreferences({ savedCustomThemes: themes });
    },
    [updatePreferences]
  );

  const setSyncChartBackgroundWithTheme = useCallback(
    async (enabled: boolean) => {
      await updatePreferences({ syncChartBackgroundWithTheme: enabled });
      if (enabled) {
        const nextBg = getThemeChartBackground(
          preferences.themeMode,
          preferences.customThemePalette
        );
        await updateChartSettings({
          settings: {
            background: nextBg,
            backgroundType: 'Solid',
            syncChartBackgroundWithTheme: true,
          },
        });
      } else {
        await updateChartSettings({
          settings: {
            syncChartBackgroundWithTheme: false,
          },
        });
      }
    },
    [
      preferences.themeMode,
      preferences.customThemePalette,
      updatePreferences,
      updateChartSettings,
    ]
  );

  const previewTheme = useCallback(
    (mode: ThemeMode, customPalette?: Partial<CustomThemePalette>) => {
      if (!previewSnapshotRef.current) {
        previewSnapshotRef.current = {
          mode: preferences.themeMode,
          palette: preferences.customThemePalette,
        };
      }
      applyThemeModeToDOM(mode, customPalette || preferences.customThemePalette);
    },
    [preferences.themeMode, preferences.customThemePalette]
  );

  const revertThemePreview = useCallback(() => {
    if (previewSnapshotRef.current) {
      const snapshot = previewSnapshotRef.current;
      previewSnapshotRef.current = null;
      applyThemeModeToDOM(snapshot.mode, snapshot.palette);
    } else {
      applyThemeModeToDOM(preferences.themeMode, preferences.customThemePalette);
    }
  }, [preferences.themeMode, preferences.customThemePalette]);

  const acknowledgeWhatsNew = useCallback(async () => {
    setShowWhatsNew(false);
    const updated = await preferencesService.updateReleaseMetadata(releaseMetaRef.current, {
      lastSeenVersion: appVersion,
      pendingReleaseNotes: null,
    });
    setReleaseMetadata(updated);
  }, [appVersion]);

  const checkForUpdates = useCallback(() => {
    const dispatched = triggerCheckForUpdates();
    if (dispatched) {
      setUpdateState((prev) => ({
        ...prev,
        status: 'checking',
        statusMessage: 'Checking for updates...',
        errorMessage: null,
      }));
    } else {
      setUpdateState((prev) => ({
        ...prev,
        status: 'idle',
        statusMessage: 'Auto-updater is active in the packaged Electron desktop build.',
      }));
    }
    return dispatched;
  }, []);

  const downloadUpdate = useCallback(() => {
    const dispatched = triggerDownloadUpdate();
    if (dispatched) {
      setUpdateState((prev) => ({
        ...prev,
        status: 'downloading',
        downloadProgress: 0,
        statusMessage: 'Starting download...',
      }));
    }
    return dispatched;
  }, []);

  const installUpdate = useCallback(() => triggerInstallUpdate(), []);

  return (
    <AppContext.Provider
      value={{
        isInitialized,
        persistenceAvailable,
        startupWarning,
        currentView,
        settingsSection,
        preferences,
        themeMode: preferences.themeMode,
        customThemePalette: preferences.customThemePalette,
        savedCustomThemes: preferences.savedCustomThemes,
        syncChartBackgroundWithTheme: preferences.syncChartBackgroundWithTheme,
        releaseMetadata,
        chartSettingsData,
        appVersion,
        appMetadata,
        updateState,
        showWhatsNew,
        startupRestoration,
        refreshStartupRestoration,
        invalidateStartupRestoration,
        syncRestoredHandoff,
        mt5Connection,
        refreshMt5Connection,
        navigate,
        openSettings,
        completeSplash,
        updatePreferences,
        updateChartSettings,
        setThemeMode,
        setCustomThemePalette,
        setSavedCustomThemes,
        setSyncChartBackgroundWithTheme,
        previewTheme,
        revertThemePreview,
        acknowledgeWhatsNew,
        checkForUpdates,
        downloadUpdate,
        installUpdate,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};
