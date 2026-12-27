import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_APP_PREFERENCES,
  type AppPreferences,
  type PersistedChartSettings,
  type ReleaseMetadata,
} from '../src/persistence/schema.ts';
import {
  IndexedDBPreferencesRepository,
  normalizePreferences,
  type PreferencesRepository,
} from '../src/persistence/preferencesRepository.ts';
import { PreferencesService } from '../src/services/preferencesService.ts';
import {
  DEFAULT_CUSTOM_PALETTE,
  type CustomThemePalette,
  type SavedCustomTheme,
  type ThemeTokens,
} from '../src/theme/tokens.ts';
import { CSS_TOKEN_MAP } from '../src/theme/themeApplier.ts';

test('ThemePersistence - DEFAULT_APP_PREFERENCES contains complete theme specification', () => {
  assert.strictEqual(DEFAULT_APP_PREFERENCES.themeMode, 'light');
  assert.deepStrictEqual(DEFAULT_APP_PREFERENCES.customThemePalette, DEFAULT_CUSTOM_PALETTE);
  assert.deepStrictEqual(DEFAULT_APP_PREFERENCES.savedCustomThemes, []);
  assert.strictEqual(DEFAULT_APP_PREFERENCES.syncChartBackgroundWithTheme, true);
});

test('ThemePersistence - Normalization safely fills missing theme fields on legacy records', async () => {
  // Simulate an older preference record from an earlier version of FX Freeplay V2
  const legacyPrefsRaw = {
    themeMode: 'amoled',
    launchAtStartup: true,
    hardwareAcceleration: false,
    updatedAt: 1000,
  };

  // Create an in-memory repository implementation simulating legacy storage
  let savedData: AppPreferences | null = null;
  const mockRepo: PreferencesRepository = {
    initialize: async () => {},
    getPreferences: async () => {
      // Return legacy raw record casted
      return normalizePreferences(legacyPrefsRaw as unknown as Partial<AppPreferences>);
    },
    savePreferences: async (prefs: AppPreferences) => {
      savedData = prefs;
    },
    getReleaseMetadata: async () => ({ lastSeenVersion: null, pendingReleaseNotes: null, lastCheckedAt: null }),
    saveReleaseMetadata: async () => {},
    getChartSettings: async () => ({} as any),
    saveChartSettings: async () => {},
    updateChartSettings: async () => ({} as any),
  };

  const service = new PreferencesService(mockRepo);
  let appliedTheme: string | null = null;
  let appliedPalette: CustomThemePalette | null = null;

  (globalThis as any).document = {
    documentElement: {
      style: {
        setProperty: () => {},
      },
      dataset: {},
    },
  };

  try {
    const loaded = await service.initializeAndLoad();

    // Verify legacy fields preserved
    assert.strictEqual(loaded.preferences.themeMode, 'amoled');
    assert.strictEqual(loaded.preferences.launchAtStartup, true);
    assert.strictEqual(loaded.preferences.hardwareAcceleration, false);

    // Verify missing theme fields safely defaulted
    assert.deepStrictEqual(loaded.preferences.customThemePalette, DEFAULT_CUSTOM_PALETTE);
    assert.deepStrictEqual(loaded.preferences.savedCustomThemes, []);
    assert.strictEqual(loaded.preferences.syncChartBackgroundWithTheme, true);
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemePersistence - Legacy records without saved theme default to light mode', () => {
  const legacyRecordWithoutTheme = {
    launchAtStartup: false,
    hardwareAcceleration: true,
  };

  const normalized = normalizePreferences(legacyRecordWithoutTheme as unknown as Partial<AppPreferences>);
  assert.strictEqual(normalized.themeMode, 'light', 'Legacy record missing themeMode must default to light');
});

test('ThemePersistence - Preserves system theme mode directly in storage', async () => {
  let storedPreferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };

  const mockRepo: PreferencesRepository = {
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

  const service = new PreferencesService(mockRepo);

  (globalThis as any).document = {
    documentElement: {
      style: { setProperty: () => {} },
      dataset: {},
    },
  };

  try {
    const updated = await service.updatePreferences(storedPreferences, {
      themeMode: 'system',
    });

    assert.strictEqual(updated.themeMode, 'system', 'In-memory preference must be system');
    assert.strictEqual(storedPreferences.themeMode, 'system', 'Saved repository preference must be system');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemePersistence - Persists custom palettes, saved themes, and sync settings', async () => {
  let storedPreferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };

  const mockRepo: PreferencesRepository = {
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

  const service = new PreferencesService(mockRepo);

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
    // 1. Initial hydration (defaults to light)
    await service.initializeAndLoad();
    assert.strictEqual(mockDataset.theme, 'light');

    // 2. Update to Custom theme with user palette
    const customPalette: CustomThemePalette = {
      ...DEFAULT_CUSTOM_PALETTE,
      bgApp: '#0d1117',
      bgSurface: '#161b22',
      accentPrimary: '#58a6ff',
    };

    const savedTheme: SavedCustomTheme = {
      id: 'github_dark',
      name: 'GitHub Dark',
      palette: customPalette,
      createdAt: 123456789,
    };

    const updated = await service.updatePreferences(storedPreferences, {
      themeMode: 'custom',
      customThemePalette: customPalette,
      savedCustomThemes: [savedTheme],
      syncChartBackgroundWithTheme: true,
    });

    // Verify updated preferences returned
    assert.strictEqual(updated.themeMode, 'custom');
    assert.strictEqual(updated.syncChartBackgroundWithTheme, true);
    assert.strictEqual(updated.savedCustomThemes.length, 1);
    assert.strictEqual(updated.savedCustomThemes[0].name, 'GitHub Dark');
    assert.strictEqual(updated.customThemePalette.accentPrimary, '#58a6ff');

    // Verify DOM custom properties applied immediately
    assert.strictEqual(mockDataset.theme, 'custom');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#0d1117');
    assert.strictEqual(cssPropertiesSet['--bg-surface'], '#161b22');
    assert.strictEqual(cssPropertiesSet['--accent-primary'], '#58a6ff');

    // Verify stored in repo
    assert.strictEqual(storedPreferences.themeMode, 'custom');
    assert.strictEqual(storedPreferences.syncChartBackgroundWithTheme, true);
    assert.strictEqual(storedPreferences.customThemePalette.bgApp, '#0d1117');

    // 3. Simulate application restart (new service instance with same repo)
    const restartedService = new PreferencesService(mockRepo);
    const rehydrated = await restartedService.initializeAndLoad();

    assert.strictEqual(rehydrated.preferences.themeMode, 'custom');
    assert.strictEqual(rehydrated.preferences.syncChartBackgroundWithTheme, true);
    assert.strictEqual(rehydrated.preferences.customThemePalette.bgApp, '#0d1117');
    assert.strictEqual(rehydrated.preferences.savedCustomThemes[0].id, 'github_dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#0d1117');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemeContext - Live preview updates DOM without prematurely writing to repository', async () => {
  let saveCallCount = 0;
  let storedPreferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };

  const mockRepo: PreferencesRepository = {
    initialize: async () => {},
    getPreferences: async () => ({ ...storedPreferences }),
    savePreferences: async (prefs: AppPreferences) => {
      saveCallCount++;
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
    const service = new PreferencesService(mockRepo);
    await service.initializeAndLoad();
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(saveCallCount, 0);

    // Simulate previewing 'dark' theme
    const originalMode = storedPreferences.themeMode;
    const originalPalette = storedPreferences.customThemePalette;

    // Snapshot taken on preview
    const snapshot = { mode: originalMode, palette: originalPalette };
    const { applyThemeModeToDOM } = await import('../src/theme/themeApplier.ts');
    applyThemeModeToDOM('dark');

    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#131722');
    assert.strictEqual(saveCallCount, 0, 'Preview must never trigger database write');
    assert.strictEqual(storedPreferences.themeMode, 'light', 'Database/state remains on original light theme');

    // Simulate cancel / revert
    applyThemeModeToDOM(snapshot.mode, snapshot.palette);
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(cssPropertiesSet['--bg-app'], '#f8fafc');
    assert.strictEqual(saveCallCount, 0, 'Reverting preview must never trigger database write');
  } finally {
    delete (globalThis as any).document;
  }
});

test('ThemePersistence - chart_settings.uiThemeMode is preserved and untouched', async () => {
  const chartSettingsRaw = {
    version: 1,
    settings: {
      uiThemeMode: 'custom' as const,
      background: '#123456',
      bullColor: '#089981',
      bearColor: '#F23645',
    },
    customPresets: {},
    recentColors: [],
    updatedAt: 5000,
  };

  const { normalizeChartSettings } = await import('../src/persistence/preferencesRepository.ts');
  const normalized = normalizeChartSettings(chartSettingsRaw as any);

  assert.strictEqual(normalized.settings.uiThemeMode, 'custom');
  assert.strictEqual(normalized.settings.background, '#123456');
});
