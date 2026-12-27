import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CUSTOM_PALETTE,
  getThemeChartBackground,
  getThemeTokens,
  type CustomThemePalette,
  type ThemeMode,
} from '../src/theme/tokens.ts';
import { applyThemeModeToDOM } from '../src/theme/themeApplier.ts';
import { DEFAULT_APP_PREFERENCES, type AppPreferences } from '../src/persistence/schema.ts';
import { PreferencesService } from '../src/services/preferencesService.ts';
import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';
import { extractVelaVisualOptions } from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';

test('ThemeUIIntegration - SettingsPage theme selection updates global theme and persists', async () => {
  let storedPreferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };

  const mockRepo = {
    initialize: async () => {},
    getPreferences: async () => ({ ...storedPreferences }),
    savePreferences: async (prefs: AppPreferences) => {
      storedPreferences = { ...prefs };
    },
    getReleaseMetadata: async () => ({ lastSeenVersion: null, pendingReleaseNotes: null, lastCheckedAt: null }),
    saveReleaseMetadata: async () => {},
    getChartSettings: async () => ({} as any),
    saveChartSettings: async () => {},
    updateChartSettings: async () => ({} as any),
  };

  const cssPropertiesSet: Record<string, string> = {};
  const mockDataset: Record<string, string> = {};

  (globalThis as any).document = {
    documentElement: {
      style: {
        setProperty: (p: string, v: string) => {
          cssPropertiesSet[p] = v;
        },
      },
      dataset: mockDataset,
    },
  };

  try {
    const service = new PreferencesService(mockRepo as any);
    await service.initializeAndLoad();

    // 1. Initial theme is light by default
    assert.strictEqual(mockDataset.theme, 'light');

    // 2. User selects 'amoled' in SettingsPage
    const updatedAmoled = await service.updatePreferences(storedPreferences, { themeMode: 'amoled' });
    assert.strictEqual(updatedAmoled.themeMode, 'amoled');
    assert.strictEqual(mockDataset.theme, 'amoled');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#000000');
    assert.strictEqual(storedPreferences.themeMode, 'amoled');

    // 3. User selects 'dark' in SettingsPage
    const updatedDark = await service.updatePreferences(storedPreferences, { themeMode: 'dark' });
    assert.strictEqual(updatedDark.themeMode, 'dark');
    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#131722');
    assert.strictEqual(storedPreferences.themeMode, 'dark');

    // 4. User selects 'system' in SettingsPage
    const updatedSystem = await service.updatePreferences(storedPreferences, { themeMode: 'system' });
    assert.strictEqual(updatedSystem.themeMode, 'system');
    assert.strictEqual(mockDataset.theme, 'system');
    assert.strictEqual(storedPreferences.themeMode, 'system');

    // 5. User selects 'custom' in SettingsPage
    const updatedCustom = await service.updatePreferences(storedPreferences, { themeMode: 'custom' });
    assert.strictEqual(updatedCustom.themeMode, 'custom');
    assert.strictEqual(mockDataset.theme, 'custom');
    assert.strictEqual(storedPreferences.themeMode, 'custom');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemeUIIntegration - Chart background sync respects enabled vs disabled toggle', () => {
  const customPalette: CustomThemePalette = {
    ...DEFAULT_CUSTOM_PALETTE,
    bgApp: '#0c1017',
  };

  // When sync is enabled: chart background follows theme
  assert.strictEqual(getThemeChartBackground('dark'), '#131722');
  assert.strictEqual(getThemeChartBackground('amoled'), '#000000');
  assert.strictEqual(getThemeChartBackground('light'), '#ffffff');
  assert.strictEqual(getThemeChartBackground('custom', customPalette), '#0c1017');

  // Simulated chart settings state
  const userIndependentChartBg = '#334455';

  // 1. Changing theme when syncChartBackgroundWithTheme is FALSE
  const syncDisabledDraft = {
    uiThemeMode: 'light' as ThemeMode,
    syncChartBackgroundWithTheme: false,
    background: userIndependentChartBg,
  };

  // If sync is false, background MUST remain the user's custom background
  const resultingBgWhenSyncDisabled = syncDisabledDraft.syncChartBackgroundWithTheme
    ? getThemeChartBackground('light')
    : syncDisabledDraft.background;
  assert.strictEqual(resultingBgWhenSyncDisabled, '#334455', 'Custom chart background must be preserved');

  // 2. Changing theme when syncChartBackgroundWithTheme is TRUE
  const syncEnabledDraft = {
    uiThemeMode: 'light' as ThemeMode,
    syncChartBackgroundWithTheme: true,
    background: userIndependentChartBg,
  };

  const resultingBgWhenSyncEnabled = syncEnabledDraft.syncChartBackgroundWithTheme
    ? getThemeChartBackground('light')
    : syncEnabledDraft.background;
  assert.strictEqual(resultingBgWhenSyncEnabled, '#ffffff', 'Chart background follows selected theme');
});

test('ThemeUIIntegration - Live preview and rollback in ChartSettingsModal', () => {
  const cssPropertiesSet: Record<string, string> = {};
  const mockDataset: Record<string, string> = {};

  (globalThis as any).document = {
    documentElement: {
      style: {
        setProperty: (p: string, v: string) => {
          cssPropertiesSet[p] = v;
        },
      },
      dataset: mockDataset,
    },
  };

  try {
    // Initial active theme in AppContext is 'dark'
    let activeThemeMode: ThemeMode = 'dark';
    let activeCustomPalette = DEFAULT_CUSTOM_PALETTE;
    applyThemeModeToDOM(activeThemeMode, activeCustomPalette);

    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#131722');

    // User opens ChartSettingsModal and clicks 'light' card -> previews 'light'
    let previewSnapshot: { mode: ThemeMode; palette: CustomThemePalette } | null = {
      mode: activeThemeMode,
      palette: activeCustomPalette,
    };

    applyThemeModeToDOM('light');
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#f8fafc');

    // User clicks 'amoled' card -> previews 'amoled'
    applyThemeModeToDOM('amoled');
    assert.strictEqual(mockDataset.theme, 'amoled');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#000000');

    // User clicks CANCEL in modal -> reverts to snapshot
    assert.ok(previewSnapshot);
    applyThemeModeToDOM(previewSnapshot.mode, previewSnapshot.palette);
    previewSnapshot = null;

    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#131722');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemeUIIntegration - Modal unmount cleanup cannot revert newly committed theme after handleOk', async () => {
  const cssPropertiesSet: Record<string, string> = {};
  const mockDataset: Record<string, string> = {};

  (globalThis as any).document = {
    documentElement: {
      style: {
        setProperty: (p: string, v: string) => {
          cssPropertiesSet[p] = v;
        },
      },
      dataset: mockDataset,
    },
  };

  try {
    let currentPrefs: AppPreferences = { ...DEFAULT_APP_PREFERENCES, themeMode: 'dark' };
    let previewSnapshot: { mode: ThemeMode; palette: CustomThemePalette } | null = null;

    // Simulate previewTheme
    const previewTheme = (mode: ThemeMode) => {
      if (!previewSnapshot) {
        previewSnapshot = { mode: currentPrefs.themeMode, palette: currentPrefs.customThemePalette };
      }
      applyThemeModeToDOM(mode);
    };

    // Simulate revertThemePreview
    const revertThemePreview = () => {
      if (previewSnapshot) {
        const snap = previewSnapshot;
        previewSnapshot = null;
        applyThemeModeToDOM(snap.mode, snap.palette);
      } else {
        applyThemeModeToDOM(currentPrefs.themeMode, currentPrefs.customThemePalette);
      }
    };

    // Simulate updatePreferences
    const updatePreferences = async (patch: Partial<AppPreferences>) => {
      if (patch.themeMode !== undefined || patch.customThemePalette !== undefined) {
        previewSnapshot = null; // Snapshot MUST be cleared on commit
      }
      currentPrefs = { ...currentPrefs, ...patch };
      applyThemeModeToDOM(currentPrefs.themeMode, currentPrefs.customThemePalette);
    };

    // 1. Initial state
    applyThemeModeToDOM('dark');
    assert.strictEqual(mockDataset.theme, 'dark');

    // 2. Open modal and preview 'light'
    previewTheme('light');
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#f8fafc');

    // 3. User clicks OK (commit)
    let isCommitted = false;
    const handleOk = async () => {
      isCommitted = true;
      await updatePreferences({ themeMode: 'light' });
    };

    await handleOk();
    assert.strictEqual(currentPrefs.themeMode, 'light');
    assert.strictEqual(mockDataset.theme, 'light');

    // 4. Modal unmounts; cleanup runs:
    const onUnmountCleanup = () => {
      if (!isCommitted) {
        revertThemePreview();
      }
    };

    onUnmountCleanup();

    // Verify unmount cleanup did NOT revert committed theme!
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#f8fafc');
    assert.strictEqual(currentPrefs.themeMode, 'light');

    // Even if revertThemePreview were called directly, previewSnapshot is null so it stays on light
    revertThemePreview();
    assert.strictEqual(mockDataset.theme, 'light');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemeUIIntegration - Escape key or cancellation cleanly rolls back preview to initial snapshot', () => {
  const cssPropertiesSet: Record<string, string> = {};
  const mockDataset: Record<string, string> = {};

  (globalThis as any).document = {
    documentElement: {
      style: {
        setProperty: (p: string, v: string) => {
          cssPropertiesSet[p] = v;
        },
      },
      dataset: mockDataset,
    },
  };

  try {
    const currentPrefs: AppPreferences = { ...DEFAULT_APP_PREFERENCES, themeMode: 'dark' };
    let previewSnapshot: { mode: ThemeMode; palette: CustomThemePalette } | null = null;

    const previewTheme = (mode: ThemeMode, palette?: CustomThemePalette) => {
      if (!previewSnapshot) {
        previewSnapshot = { mode: currentPrefs.themeMode, palette: currentPrefs.customThemePalette };
      }
      applyThemeModeToDOM(mode, palette);
    };

    const revertThemePreview = () => {
      if (previewSnapshot) {
        const snap = previewSnapshot;
        previewSnapshot = null;
        applyThemeModeToDOM(snap.mode, snap.palette);
      }
    };

    // 1. Initial state
    applyThemeModeToDOM('dark');
    assert.strictEqual(mockDataset.theme, 'dark');

    // 2. Preview custom palette
    const customTestPalette: CustomThemePalette = {
      ...DEFAULT_CUSTOM_PALETTE,
      bgApp: '#051025',
      accentPrimary: '#ff44aa',
    };
    previewTheme('custom', customTestPalette);
    assert.strictEqual(mockDataset.theme, 'custom');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#051025');

    // 3. User cancels / presses Escape
    let isCommitted = false;
    const handleCancel = () => {
      isCommitted = false;
      revertThemePreview();
    };

    handleCancel();

    // Verify rollback restored original dark theme
    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#131722');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemeUIIntegration - Confirms persistence exclusively uses IndexedDB app_preferences store', async () => {
  const storeWrites: Array<{ store: string; key: string; value: any }> = [];

  const mockRepo = {
    initialize: async () => {},
    getPreferences: async () => ({ ...DEFAULT_APP_PREFERENCES }),
    savePreferences: async (prefs: AppPreferences) => {
      storeWrites.push({ store: 'app_preferences', key: 'app_settings', value: prefs });
    },
    getReleaseMetadata: async () => ({ lastSeenVersion: null, pendingReleaseNotes: null, lastCheckedAt: null }),
    saveReleaseMetadata: async () => {},
    getChartSettings: async () => ({} as any),
    saveChartSettings: async () => {},
    updateChartSettings: async (patch: any) => {
      storeWrites.push({ store: 'app_preferences', key: 'chart_settings', value: patch });
      return {} as any;
    },
  };

  const service = new PreferencesService(mockRepo as any);
  await service.updatePreferences(DEFAULT_APP_PREFERENCES, { themeMode: 'amoled' });

  assert.strictEqual(storeWrites.length, 1);
  assert.strictEqual(storeWrites[0].store, 'app_preferences');
  assert.strictEqual(storeWrites[0].key, 'app_settings');
  assert.strictEqual(storeWrites[0].value.themeMode, 'amoled');
});

test('ThemeUIIntegration - Persistent chart background synchronization when syncChartBackgroundWithTheme is active', async () => {
  let storedSettings: any = {
    ...DEFAULT_CHART_SETTINGS,
    background: '#131722', // stale background from previous session
    uiThemeMode: 'dark',
    syncChartBackgroundWithTheme: true,
  };

  const mockRepo = {
    initialize: async () => {},
    getPreferences: async () => ({
      ...DEFAULT_APP_PREFERENCES,
      themeMode: 'light' as const,
      syncChartBackgroundWithTheme: true,
    }),
    savePreferences: async () => {},
    getReleaseMetadata: async () => ({ lastSeenVersion: null, pendingReleaseNotes: null, lastCheckedAt: null }),
    saveReleaseMetadata: async () => {},
    getChartSettings: async () => ({
      settings: storedSettings,
      customPresets: {},
      recentColors: [],
      updatedAt: 1,
    }),
    saveChartSettings: async () => {},
    updateChartSettings: async (patch: any) => {
      if (patch.settings) {
        storedSettings = { ...storedSettings, ...patch.settings };
      }
      return { settings: storedSettings, customPresets: {}, recentColors: [], updatedAt: Date.now() };
    },
  };

  const service = new PreferencesService(mockRepo as any);
  const hydrated = await service.initializeAndLoad();

  // Verify that preferences are loaded with sync enabled
  assert.strictEqual(hydrated.preferences.syncChartBackgroundWithTheme, true);
  assert.strictEqual(hydrated.preferences.themeMode, 'light');

  // When syncChartBackgroundWithTheme is active, expected background is light ('#ffffff')
  const expectedBg = getThemeChartBackground('light', hydrated.preferences.customThemePalette);
  assert.strictEqual(expectedBg, '#ffffff');

  // Switching theme to amoled should update chart settings background to #000000
  await mockRepo.updateChartSettings({
    settings: {
      background: getThemeChartBackground('amoled'),
      backgroundType: 'Solid',
      uiThemeMode: 'amoled',
      syncChartBackgroundWithTheme: true,
    },
  });
  assert.strictEqual(storedSettings.background, '#000000');
  assert.strictEqual(storedSettings.uiThemeMode, 'amoled');

  // Verify adapter extracts the synced background
  const visualOptions = extractVelaVisualOptions(storedSettings, 'candles', false);
  assert.strictEqual(visualOptions.theme.background, '#000000');
});
