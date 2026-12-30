import {
  isValidThemeMode,
  DEFAULT_CUSTOM_PALETTE,
  type CustomThemePalette,
  type SavedCustomTheme,
} from '../theme/tokens.ts';
import type { ChartSettingsState } from '../features/charting-workspace/types/workspace.ts';
import { DEFAULT_CHART_SETTINGS } from '../features/charting-workspace/state/workspaceDefaults.ts';
import { openV2Database, readRecord, writeRecord } from './db.ts';
import {
  DEFAULT_APP_PREFERENCES,
  DEFAULT_RELEASE_METADATA,
  V2_PREFERENCE_KEYS,
  V2_RELEASE_KEYS,
  V2_STORES,
  type AppPreferences,
  type PersistedChartSettings,
  type ReleaseMetadata,
} from './schema.ts';

export interface PreferencesRepository {
  initialize(): Promise<void>;
  getPreferences(): Promise<AppPreferences>;
  savePreferences(preferences: AppPreferences): Promise<void>;
  getReleaseMetadata(): Promise<ReleaseMetadata>;
  saveReleaseMetadata(metadata: ReleaseMetadata): Promise<void>;
  getChartSettings(): Promise<PersistedChartSettings>;
  saveChartSettings(settings: PersistedChartSettings): Promise<void>;
  updateChartSettings(patch: {
    settings?: Partial<ChartSettingsState>;
    customPresets?: Record<string, ChartSettingsState>;
    recentColors?: string[];
  }): Promise<PersistedChartSettings>;
}

export function normalizeChartSettings(
  raw: Partial<PersistedChartSettings> | Partial<ChartSettingsState> | undefined
): PersistedChartSettings {
  const hasWrapper =
    raw !== null && typeof raw === 'object' && 'settings' in raw && raw.settings !== null && typeof raw.settings === 'object';
  const rawSettings = (hasWrapper ? (raw as PersistedChartSettings).settings : (raw || {})) as Partial<ChartSettingsState>;

  const normalizedSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    ...rawSettings,
    customPalette: {
      ...DEFAULT_CHART_SETTINGS.customPalette,
      ...(rawSettings.customPalette || {}),
    },
  };

  if (rawSettings.resetViewOffsetRatio === undefined && typeof window !== 'undefined' && window.localStorage) {
    try {
      const storedRatio = window.localStorage.getItem('fx_v2_reset_view_offset_ratio');
      if (storedRatio !== null) {
        const parsed = parseFloat(storedRatio);
        if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
          const ratioVal = parsed > 1 ? parsed / 100 : parsed;
          if (ratioVal >= 0.01 && ratioVal <= 1.0) {
            normalizedSettings.resetViewOffsetRatio = Math.round(ratioVal * 1000) / 1000;
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  if (normalizedSettings.resetViewOffsetRatio !== undefined) {
    let r = normalizedSettings.resetViewOffsetRatio;
    if (r > 1) {
      r = r / 100;
    }
    normalizedSettings.resetViewOffsetRatio = Math.min(1.0, Math.max(0.01, Math.round(r * 1000) / 1000));
  } else {
    normalizedSettings.resetViewOffsetRatio = 0.75;
  }

  const normalizedPresets: Record<string, ChartSettingsState> = {};
  const rawPresets = hasWrapper ? (raw as PersistedChartSettings).customPresets : undefined;
  if (rawPresets && typeof rawPresets === 'object') {
    for (const [key, preset] of Object.entries(rawPresets)) {
      if (preset && typeof preset === 'object' && typeof key === 'string' && key.trim().length > 0) {
        normalizedPresets[key.trim()] = {
          ...DEFAULT_CHART_SETTINGS,
          ...preset,
          customPalette: {
            ...DEFAULT_CHART_SETTINGS.customPalette,
            ...(preset.customPalette || {}),
          },
        };
      }
    }
  }

  const rawColors = hasWrapper ? (raw as PersistedChartSettings).recentColors : undefined;
  const normalizedColors: string[] = Array.isArray(rawColors)
    ? rawColors.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).slice(0, 20)
    : [];

  return {
    version: raw && typeof (raw as any).version === 'number' ? (raw as any).version : 1,
    settings: normalizedSettings,
    customPresets: normalizedPresets,
    recentColors: normalizedColors,
    updatedAt: raw && typeof (raw as any).updatedAt === 'number' ? (raw as any).updatedAt : Date.now(),
  };
}

function normalizeCustomThemePalette(raw: unknown): CustomThemePalette {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CUSTOM_PALETTE };
  }
  const r = raw as Record<string, unknown>;
  return {
    bgApp: typeof r.bgApp === 'string' && r.bgApp.trim() ? r.bgApp.trim() : DEFAULT_CUSTOM_PALETTE.bgApp,
    bgSurface: typeof r.bgSurface === 'string' && r.bgSurface.trim() ? r.bgSurface.trim() : DEFAULT_CUSTOM_PALETTE.bgSurface,
    bgSurfaceElevated:
      typeof r.bgSurfaceElevated === 'string' && r.bgSurfaceElevated.trim()
        ? r.bgSurfaceElevated.trim()
        : DEFAULT_CUSTOM_PALETTE.bgSurfaceElevated,
    bgModal: typeof r.bgModal === 'string' && r.bgModal.trim() ? r.bgModal.trim() : DEFAULT_CUSTOM_PALETTE.bgModal,
    textPrimary: typeof r.textPrimary === 'string' && r.textPrimary.trim() ? r.textPrimary.trim() : DEFAULT_CUSTOM_PALETTE.textPrimary,
    textSecondary:
      typeof r.textSecondary === 'string' && r.textSecondary.trim()
        ? r.textSecondary.trim()
        : DEFAULT_CUSTOM_PALETTE.textSecondary,
    textMuted: typeof r.textMuted === 'string' && r.textMuted.trim() ? r.textMuted.trim() : DEFAULT_CUSTOM_PALETTE.textMuted,
    borderDefault:
      typeof r.borderDefault === 'string' && r.borderDefault.trim()
        ? r.borderDefault.trim()
        : DEFAULT_CUSTOM_PALETTE.borderDefault,
    accentPrimary:
      typeof r.accentPrimary === 'string' && r.accentPrimary.trim()
        ? r.accentPrimary.trim()
        : DEFAULT_CUSTOM_PALETTE.accentPrimary,
    statusSuccess:
      typeof r.statusSuccess === 'string' && r.statusSuccess.trim()
        ? r.statusSuccess.trim()
        : DEFAULT_CUSTOM_PALETTE.statusSuccess,
    statusWarning:
      typeof r.statusWarning === 'string' && r.statusWarning.trim()
        ? r.statusWarning.trim()
        : DEFAULT_CUSTOM_PALETTE.statusWarning,
    statusError:
      typeof r.statusError === 'string' && r.statusError.trim()
        ? r.statusError.trim()
        : DEFAULT_CUSTOM_PALETTE.statusError,
  };
}

function normalizeSavedCustomThemes(raw: unknown): SavedCustomTheme[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `theme_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Untitled Theme',
      palette: normalizeCustomThemePalette(item.palette),
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    }));
}

export function normalizePreferences(raw: Partial<AppPreferences> | undefined): AppPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_APP_PREFERENCES };
  }
  return {
    themeMode: isValidThemeMode(raw.themeMode) ? raw.themeMode : DEFAULT_APP_PREFERENCES.themeMode,
    customThemePalette: normalizeCustomThemePalette((raw as any).customThemePalette),
    savedCustomThemes: normalizeSavedCustomThemes((raw as any).savedCustomThemes),
    syncChartBackgroundWithTheme:
      typeof (raw as any).syncChartBackgroundWithTheme === 'boolean'
        ? (raw as any).syncChartBackgroundWithTheme
        : DEFAULT_APP_PREFERENCES.syncChartBackgroundWithTheme,
    launchAtStartup: Boolean(raw.launchAtStartup),
    startMinimized: Boolean(raw.startMinimized),
    hardwareAcceleration:
      typeof raw.hardwareAcceleration === 'boolean'
        ? raw.hardwareAcceleration
        : DEFAULT_APP_PREFERENCES.hardwareAcceleration,
    autoCheckUpdates:
      typeof raw.autoCheckUpdates === 'boolean'
        ? raw.autoCheckUpdates
        : DEFAULT_APP_PREFERENCES.autoCheckUpdates,
    notificationsEnabled:
      typeof raw.notificationsEnabled === 'boolean'
        ? raw.notificationsEnabled
        : DEFAULT_APP_PREFERENCES.notificationsEnabled,
    defaultLaunchView: 'charts',
    multiChartInterface: raw.multiChartInterface === 'vela_native' ? 'vela_native' : 'custom',
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  };
}

function normalizeReleaseMetadata(raw: Partial<ReleaseMetadata> | undefined): ReleaseMetadata {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_RELEASE_METADATA };
  }
  return {
    lastSeenVersion: typeof raw.lastSeenVersion === 'string' ? raw.lastSeenVersion : null,
    pendingReleaseNotes: typeof raw.pendingReleaseNotes === 'string' ? raw.pendingReleaseNotes : null,
    lastCheckedAt: typeof raw.lastCheckedAt === 'number' ? raw.lastCheckedAt : null,
  };
}

export class IndexedDBPreferencesRepository implements PreferencesRepository {
  private lastSavedChartSettingsJson: string | null = null;
  private updateQueue: Promise<unknown> = Promise.resolve();

  async initialize(): Promise<void> {
    console.log('[ChartSettingsPersistence] Settings database initializing...');
    await openV2Database();
    console.log('[ChartSettingsPersistence] Settings database initialized.');
  }

  async getPreferences(): Promise<AppPreferences> {
    const stored = await readRecord<Partial<AppPreferences>>(
      V2_STORES.PREFERENCES,
      V2_PREFERENCE_KEYS.APP_SETTINGS
    );
    return normalizePreferences(stored);
  }

  async savePreferences(preferences: AppPreferences): Promise<void> {
    const payload = normalizePreferences({
      ...preferences,
      updatedAt: Date.now(),
    });
    await writeRecord(V2_STORES.PREFERENCES, V2_PREFERENCE_KEYS.APP_SETTINGS, payload);
  }

  async getReleaseMetadata(): Promise<ReleaseMetadata> {
    const stored = await readRecord<Partial<ReleaseMetadata>>(
      V2_STORES.RELEASE_METADATA,
      V2_RELEASE_KEYS.RELEASE_STATE
    );
    return normalizeReleaseMetadata(stored);
  }

  async saveReleaseMetadata(metadata: ReleaseMetadata): Promise<void> {
    const payload = normalizeReleaseMetadata(metadata);
    await writeRecord(V2_STORES.RELEASE_METADATA, V2_RELEASE_KEYS.RELEASE_STATE, payload);
  }

  async getChartSettings(): Promise<PersistedChartSettings> {
    try {
      const stored = await readRecord<Partial<PersistedChartSettings>>(
        V2_STORES.PREFERENCES,
        V2_PREFERENCE_KEYS.CHART_SETTINGS
      );

      let migratedFromLocalStorage = false;
      let ratioToMigrate: number | null = null;

      // Check for legacy localStorage offset ratio to migrate
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          const storedRatio = window.localStorage.getItem('fx_v2_reset_view_offset_ratio');
          if (storedRatio !== null) {
            const parsed = parseFloat(storedRatio);
            if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
              const ratioVal = parsed > 1 ? parsed / 100 : parsed;
              if (ratioVal >= 0.01 && ratioVal <= 1.0) {
                if (!stored || !stored.settings || stored.settings.resetViewOffsetRatio === undefined) {
                  ratioToMigrate = Math.round(ratioVal * 1000) / 1000;
                  migratedFromLocalStorage = true;
                }
              }
            }
          }
        } catch {
          // Ignore localStorage errors
        }
      }

      const normalized = normalizeChartSettings(stored);

      if (migratedFromLocalStorage && ratioToMigrate !== null) {
        console.log('[ChartSettingsPersistence] Migration started: migrating localStorage resetViewOffsetRatio...');
        normalized.settings.resetViewOffsetRatio = ratioToMigrate;
        await writeRecord(V2_STORES.PREFERENCES, V2_PREFERENCE_KEYS.CHART_SETTINGS, normalized);
        console.log('[ChartSettingsPersistence] Migration completed: ratio persisted to IndexedDB.');
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.removeItem('fx_v2_reset_view_offset_ratio');
          }
        } catch {
          // Ignore
        }
      }

      this.lastSavedChartSettingsJson = JSON.stringify({
        ...normalized,
        updatedAt: 0,
      });

      console.log(
        `[ChartSettingsPersistence] Settings restored successfully (activePreset=${normalized.settings.activePresetKey}).`
      );

      return normalized;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[ChartSettingsPersistence] Failed to restore chart settings: ${msg}`);
      return normalizeChartSettings(undefined);
    }
  }

  private async _executeSave(settings: PersistedChartSettings): Promise<void> {
    const payload = normalizeChartSettings({
      ...settings,
      updatedAt: Date.now(),
    });

    const compareJson = JSON.stringify({
      ...payload,
      updatedAt: 0,
    });

    if (this.lastSavedChartSettingsJson !== null && this.lastSavedChartSettingsJson === compareJson) {
      return;
    }

    try {
      await writeRecord(V2_STORES.PREFERENCES, V2_PREFERENCE_KEYS.CHART_SETTINGS, payload);
      this.lastSavedChartSettingsJson = compareJson;
      console.log(`[ChartSettingsPersistence] Settings saved successfully (updatedAt=${payload.updatedAt}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[ChartSettingsPersistence] Failed to persist settings: ${msg}`);
      throw err;
    }
  }

  async saveChartSettings(settings: PersistedChartSettings): Promise<void> {
    const task = async () => {
      await this._executeSave(settings);
    };
    const nextPromise = this.updateQueue.then(task, task);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  async updateChartSettings(patch: {
    settings?: Partial<ChartSettingsState>;
    customPresets?: Record<string, ChartSettingsState>;
    recentColors?: string[];
  }): Promise<PersistedChartSettings> {
    const runUpdate = async (): Promise<PersistedChartSettings> => {
      const current = await this.getChartSettings();

      const next: PersistedChartSettings = {
        version: current.version,
        settings: patch.settings ? { ...current.settings, ...patch.settings } : current.settings,
        customPresets: patch.customPresets !== undefined ? patch.customPresets : current.customPresets,
        recentColors: patch.recentColors !== undefined ? patch.recentColors : current.recentColors,
        updatedAt: Date.now(),
      };

      await this._executeSave(next);
      return next;
    };

    const nextPromise = this.updateQueue.then(runUpdate, runUpdate);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }
}

export const preferencesRepository: PreferencesRepository = new IndexedDBPreferencesRepository();
