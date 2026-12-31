import {
  DEFAULT_APP_PREFERENCES,
  DEFAULT_PERSISTED_CHART_SETTINGS,
  DEFAULT_RELEASE_METADATA,
  type AppPreferences,
  type PersistedChartSettings,
  type ReleaseMetadata,
} from '../persistence/schema.ts';
import type { ChartSettingsState } from '../features/charting-workspace/types/workspace.ts';
import { preferencesRepository, type PreferencesRepository } from '../persistence/preferencesRepository.ts';
import { applyThemeModeToDOM } from '../theme/themeApplier.ts';

export interface HydratedAppData {
  preferences: AppPreferences;
  releaseMetadata: ReleaseMetadata;
  chartSettings: PersistedChartSettings;
  persistenceAvailable: boolean;
  persistenceError: string | null;
}

/**
 * Application-level preferences and release state service.
 * Owns persistence orchestration and Electron OS side-effects with graceful fallback.
 */
export class PreferencesService {
  private readonly repo: PreferencesRepository;
  private persistenceAvailable = true;

  constructor(repo: PreferencesRepository = preferencesRepository) {
    this.repo = repo;
  }

  async initializeAndLoad(): Promise<HydratedAppData> {
    try {
      await this.repo.initialize();
      const [preferences, releaseMetadata, chartSettings] = await Promise.all([
        this.repo.getPreferences(),
        this.repo.getReleaseMetadata(),
        this.repo.getChartSettings(),
      ]);

      this.persistenceAvailable = true;
      applyThemeModeToDOM(preferences.themeMode, preferences.customThemePalette);
      this.syncStartupWithOS(preferences);

      console.log('[ChartSettingsPersistence] Startup hydration completed.');

      if (typeof window !== 'undefined') {
        window.electronAPI?.logger?.info(
          'PreferencesService',
          `Initialized V2 UI database (theme=${preferences.themeMode})`
        );
      }

      return {
        preferences,
        releaseMetadata,
        chartSettings,
        persistenceAvailable: true,
        persistenceError: null,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.persistenceAvailable = false;
      if (typeof window !== 'undefined') {
        window.electronAPI?.logger?.warn(
          'PreferencesService',
          `V2 UI database unavailable, falling back to defaults: ${errorMsg}`
        );
      }

      const fallbackPrefs = { ...DEFAULT_APP_PREFERENCES };
      applyThemeModeToDOM(fallbackPrefs.themeMode, fallbackPrefs.customThemePalette);

      return {
        preferences: fallbackPrefs,
        releaseMetadata: { ...DEFAULT_RELEASE_METADATA },
        chartSettings: { ...DEFAULT_PERSISTED_CHART_SETTINGS },
        persistenceAvailable: false,
        persistenceError: errorMsg,
      };
    }
  }

  async getChartSettings(): Promise<PersistedChartSettings> {
    return this.repo.getChartSettings();
  }

  async saveChartSettings(settings: PersistedChartSettings): Promise<void> {
    if (this.persistenceAvailable) {
      await this.repo.saveChartSettings(settings);
    }
  }

  async updateChartSettings(patch: {
    settings?: Partial<ChartSettingsState>;
    customPresets?: Record<string, ChartSettingsState>;
    recentColors?: string[];
  }): Promise<PersistedChartSettings> {
    if (this.persistenceAvailable) {
      return this.repo.updateChartSettings(patch);
    }
    return {
      version: 1,
      settings: { ...DEFAULT_PERSISTED_CHART_SETTINGS.settings, ...(patch.settings || {}) },
      customPresets: patch.customPresets || {},
      recentColors: patch.recentColors || [],
      updatedAt: Date.now(),
    };
  }

  async updatePreferences(
    current: AppPreferences,
    patch: Partial<AppPreferences>
  ): Promise<AppPreferences> {
    const next: AppPreferences = {
      ...current,
      ...patch,
      defaultLaunchView: 'charts',
      updatedAt: Date.now(),
    };

    if (patch.themeMode !== undefined || patch.customThemePalette !== undefined) {
      applyThemeModeToDOM(next.themeMode, next.customThemePalette);
    }

    if (patch.launchAtStartup !== undefined || patch.startMinimized !== undefined) {
      this.syncStartupWithOS(next);
    }

    if (this.persistenceAvailable) {
      try {
        await this.repo.savePreferences(next);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof window !== 'undefined') {
          window.electronAPI?.logger?.error('PreferencesService', `Failed to save preferences: ${msg}`);
        }
      }
    }

    return next;
  }

  async updateReleaseMetadata(
    current: ReleaseMetadata,
    patch: Partial<ReleaseMetadata>
  ): Promise<ReleaseMetadata> {
    const next: ReleaseMetadata = {
      ...current,
      ...patch,
    };

    if (this.persistenceAvailable) {
      try {
        await this.repo.saveReleaseMetadata(next);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof window !== 'undefined') {
          window.electronAPI?.logger?.error('PreferencesService', `Failed to save release metadata: ${msg}`);
        }
      }
    }

    return next;
  }

  private syncStartupWithOS(prefs: AppPreferences): void {
    if (typeof window !== 'undefined' && window.electronAPI?.setStartup) {
      window.electronAPI.setStartup({
        login: prefs.launchAtStartup,
        hidden: prefs.startMinimized,
      });
    }
  }
}

export const preferencesService = new PreferencesService();
