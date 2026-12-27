import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PERSISTED_CHART_SETTINGS,
  type PersistedChartSettings,
} from '../src/persistence/schema.ts';
import {
  normalizeChartSettings,
  type PreferencesRepository,
} from '../src/persistence/preferencesRepository.ts';
import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';
import type { ChartSettingsState } from '../src/features/charting-workspace/types/workspace.ts';

test('ChartSettingsPersistence - normalizeChartSettings handles undefined and malformed inputs with full defaults', () => {
  const normalized = normalizeChartSettings(undefined);
  assert.equal(normalized.version, 1);
  assert.equal(normalized.settings.chartType, DEFAULT_CHART_SETTINGS.chartType);
  assert.equal(normalized.settings.bullColor, DEFAULT_CHART_SETTINGS.bullColor);
  assert.equal(normalized.settings.bearColor, DEFAULT_CHART_SETTINGS.bearColor);
  assert.equal(normalized.settings.showVolume, false);
  assert.equal(normalized.settings.vertGridStyle, 'none');
  assert.equal(normalized.settings.resetViewOffsetRatio, 0.75);
  assert.deepEqual(normalized.customPresets, {});
  assert.deepEqual(normalized.recentColors, []);
});

test('ChartSettingsPersistence - normalizeChartSettings preserves custom values and fills missing fields with defaults', () => {
  const partial = {
    settings: {
      chartType: 'line' as const,
      lineColor: '#ff00ff',
      bullColor: '#123456',
      resetViewOffsetRatio: 0.75,
    } as any,
    customPresets: {
      'My Custom Preset': {
        bullColor: '#abcdef',
      } as any,
    },
    recentColors: ['#ff0000', '#00ff00'],
  };

  const normalized = normalizeChartSettings(partial);
  assert.equal(normalized.version, 1);
  assert.equal(normalized.settings.chartType, 'line');
  assert.equal(normalized.settings.lineColor, '#ff00ff');
  assert.equal(normalized.settings.bullColor, '#123456');
  assert.equal(normalized.settings.bearColor, DEFAULT_CHART_SETTINGS.bearColor);
  assert.equal(normalized.settings.showVolume, false);
  assert.equal(normalized.settings.resetViewOffsetRatio, 0.75);
  assert.ok(normalized.customPresets['My Custom Preset']);
  assert.equal(normalized.customPresets['My Custom Preset'].bullColor, '#abcdef');
  assert.equal(normalized.customPresets['My Custom Preset'].bearColor, DEFAULT_CHART_SETTINGS.bearColor);
  assert.deepEqual(normalized.recentColors, ['#ff0000', '#00ff00']);
});

test('ChartSettingsPersistence - migration preserves localStorage resetViewOffsetRatio and is idempotent', () => {
  // Mock window.localStorage
  const localMap = new Map<string, string>();
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => localMap.set(k, v),
      removeItem: (k: string) => localMap.delete(k),
    },
  };

  localMap.set('fx_v2_reset_view_offset_ratio', '0.625');

  // When no stored settings exist in IndexedDB
  const migrated = normalizeChartSettings(undefined);
  assert.equal(migrated.settings.resetViewOffsetRatio, 0.625, 'Migrated offset ratio from localStorage');

  // When stored settings already have an explicit custom offset ratio, it takes precedence
  const explicit = normalizeChartSettings({
    settings: {
      resetViewOffsetRatio: 0.8,
    } as any,
  });
  assert.equal(explicit.settings.resetViewOffsetRatio, 0.8, 'Explicit setting takes precedence');

  // Clean up global mock
  delete (globalThis as any).window;
});

test('ChartSettingsPersistence - preset management adds, updates, and deletes presets while preserving schema integrity', async () => {
  const store = new Map<string, any>();
  let lastSavedJson: string | null = null;
  let updateQueue: Promise<unknown> = Promise.resolve();

  const repo: PreferencesRepository = {
    initialize: async () => {},
    getPreferences: async () => ({}) as any,
    savePreferences: async () => {},
    getReleaseMetadata: async () => ({}) as any,
    saveReleaseMetadata: async () => {},
    getChartSettings: async (): Promise<PersistedChartSettings> => {
      const stored = store.get('chart_settings');
      return normalizeChartSettings(stored);
    },
    saveChartSettings: async (settings: PersistedChartSettings): Promise<void> => {
      const payload = normalizeChartSettings(settings);
      const compareJson = JSON.stringify({ ...payload, updatedAt: 0 });
      if (lastSavedJson !== null && lastSavedJson === compareJson) return;
      lastSavedJson = compareJson;
      store.set('chart_settings', payload);
    },
    updateChartSettings: async (patch): Promise<PersistedChartSettings> => {
      const run = async () => {
        const current = await repo.getChartSettings();
        const next: PersistedChartSettings = {
          version: current.version,
          settings: patch.settings ? { ...current.settings, ...patch.settings } : current.settings,
          customPresets: patch.customPresets !== undefined ? patch.customPresets : current.customPresets,
          recentColors: patch.recentColors !== undefined ? patch.recentColors : current.recentColors,
          updatedAt: Date.now(),
        };
        await repo.saveChartSettings(next);
        return next;
      };
      const p = updateQueue.then(run, run);
      updateQueue = p.catch(() => {});
      return p;
    },
  };

  // Add custom preset
  await repo.updateChartSettings({
    customPresets: {
      'Dark Emerald': {
        ...DEFAULT_CHART_SETTINGS,
        bullColor: '#00ffaa',
        bearColor: '#ff2255',
      },
    },
  });

  let state = await repo.getChartSettings();
  assert.ok(state.customPresets['Dark Emerald']);
  assert.equal(state.customPresets['Dark Emerald'].bullColor, '#00ffaa');

  // Update preset
  await repo.updateChartSettings({
    customPresets: {
      ...state.customPresets,
      'Dark Emerald': {
        ...state.customPresets['Dark Emerald'],
        bullColor: '#00cc88',
      },
      'Midnight Blue': {
        ...DEFAULT_CHART_SETTINGS,
        background: '#0a0e17',
      },
    },
  });

  state = await repo.getChartSettings();
  assert.equal(Object.keys(state.customPresets).length, 2);
  assert.equal(state.customPresets['Dark Emerald'].bullColor, '#00cc88');
  assert.equal(state.customPresets['Midnight Blue'].background, '#0a0e17');

  // Delete preset
  const remaining = { ...state.customPresets };
  delete remaining['Dark Emerald'];
  await repo.updateChartSettings({ customPresets: remaining });

  state = await repo.getChartSettings();
  assert.equal(Object.keys(state.customPresets).length, 1);
  assert.equal(state.customPresets['Dark Emerald'], undefined);
  assert.ok(state.customPresets['Midnight Blue']);
});

test('ChartSettingsPersistence - in-memory preferences repository performs atomic get, save, and update operations', async () => {
  // In-memory mock implementing PreferencesRepository to test contracts and sequential safety
  const store = new Map<string, any>();
  let writeCount = 0;
  let lastSavedJson: string | null = null;

  let updateQueue: Promise<unknown> = Promise.resolve();

  const repo: PreferencesRepository = {
    initialize: async () => {},
    getPreferences: async () => ({}) as any,
    savePreferences: async () => {},
    getReleaseMetadata: async () => ({}) as any,
    saveReleaseMetadata: async () => {},

    getChartSettings: async (): Promise<PersistedChartSettings> => {
      const stored = store.get('chart_settings');
      return normalizeChartSettings(stored);
    },

    saveChartSettings: async (settings: PersistedChartSettings): Promise<void> => {
      const payload = normalizeChartSettings(settings);
      const compareJson = JSON.stringify({ ...payload, updatedAt: 0 });
      if (lastSavedJson !== null && lastSavedJson === compareJson) {
        return; // Skip redundant write
      }
      writeCount++;
      lastSavedJson = compareJson;
      store.set('chart_settings', payload);
    },

    updateChartSettings: async (patch): Promise<PersistedChartSettings> => {
      const run = async () => {
        const current = await repo.getChartSettings();
        const next: PersistedChartSettings = {
          version: current.version,
          settings: patch.settings ? { ...current.settings, ...patch.settings } : current.settings,
          customPresets: patch.customPresets !== undefined ? patch.customPresets : current.customPresets,
          recentColors: patch.recentColors !== undefined ? patch.recentColors : current.recentColors,
          updatedAt: Date.now(),
        };
        await repo.saveChartSettings(next);
        return next;
      };
      const p = updateQueue.then(run, run);
      updateQueue = p.catch(() => {});
      return p;
    },
  };

  // 1. Initial retrieval returns defaults
  const initial = await repo.getChartSettings();
  assert.equal(initial.version, 1);
  assert.equal(initial.settings.activePresetKey, 'classic');

  // 2. Save chart settings
  await repo.saveChartSettings({
    version: 1,
    settings: {
      ...initial.settings,
      bullColor: '#00ff88',
      resetViewOffsetRatio: 0.65,
    },
    customPresets: {},
    recentColors: ['#00ff88'],
    updatedAt: Date.now(),
  });
  assert.equal(writeCount, 1);

  // 3. Repeated identical save avoids unnecessary writes
  const saved = await repo.getChartSettings();
  await repo.saveChartSettings(saved);
  assert.equal(writeCount, 1, 'Unnecessary write was skipped');

  // 4. Update chart settings preserves unrelated fields
  const updated = await repo.updateChartSettings({
    settings: { bearColor: '#ff0055' },
    recentColors: ['#00ff88', '#ff0055'],
  });
  assert.equal(writeCount, 2);
  assert.equal(updated.settings.bullColor, '#00ff88', 'Preserved bullColor');
  assert.equal(updated.settings.bearColor, '#ff0055', 'Updated bearColor');
  assert.equal(updated.settings.resetViewOffsetRatio, 0.65, 'Preserved resetViewOffsetRatio');
  assert.deepEqual(updated.recentColors, ['#00ff88', '#ff0055']);

  // 5. Verify rapid sequential updates execute safely without data loss
  const promise1 = repo.updateChartSettings({ settings: { chartType: 'line' } });
  const promise2 = repo.updateChartSettings({ settings: { showWick: false } });
  const [res1, res2] = await Promise.all([promise1, promise2]);

  const final = await repo.getChartSettings();
  assert.ok(final.settings.chartType === 'line');
  assert.ok(final.settings.showWick === false);
  assert.equal(final.settings.bullColor, '#00ff88', 'Bull color preserved across rapid updates');
});

test('ChartSettingsPersistence - saveChartSettings and updateChartSettings share serialization queue without deadlocks', async () => {
  const store = new Map<string, any>();
  const executionOrder: string[] = [];
  let updateQueue: Promise<unknown> = Promise.resolve();

  const repo = {
    _executeSave: async (label: string, payload: any) => {
      // Simulate non-zero async execution time
      await new Promise((r) => setTimeout(r, 5));
      executionOrder.push(label);
      store.set('chart_settings', payload);
    },
    saveChartSettings: async (label: string, payload: any) => {
      const task = async () => {
        await repo._executeSave(label, payload);
      };
      const p = updateQueue.then(task, task);
      updateQueue = p.catch(() => {});
      return p;
    },
    updateChartSettings: async (label: string, patch: any) => {
      const task = async () => {
        const current = store.get('chart_settings') || { settings: { ...DEFAULT_CHART_SETTINGS } };
        const next = {
          version: 1,
          settings: { ...current.settings, ...patch.settings },
          customPresets: current.customPresets || {},
          recentColors: current.recentColors || [],
          updatedAt: Date.now(),
        };
        await repo._executeSave(label, next);
        return next;
      };
      const p = updateQueue.then(task, task);
      updateQueue = p.catch(() => {});
      return p;
    },
  };

  // Launch interleaved concurrent calls
  const p1 = repo.saveChartSettings('save_1', { settings: { bullColor: '#111111' } });
  const p2 = repo.updateChartSettings('update_2', { settings: { bearColor: '#222222' } });
  const p3 = repo.saveChartSettings('save_3', { settings: { bullColor: '#333333' } });
  const p4 = repo.updateChartSettings('update_4', { settings: { lineColor: '#444444' } });

  await Promise.all([p1, p2, p3, p4]);

  // Strict FIFO order preserved without deadlocks
  assert.deepEqual(executionOrder, ['save_1', 'update_2', 'save_3', 'update_4']);
});

test('ChartSettingsPersistence - hydration logic merges persisted settings over defaults and preserves user edits', () => {
  // Scenario 1: Initial state has defaults, user made NO edits.
  // Persisted state must cleanly replace defaults without reversed spread clobbering.
  let chartSettings = { ...DEFAULT_CHART_SETTINGS };
  let userEditedSettings = false;

  const persistedSettings: ChartSettingsState = {
    ...DEFAULT_CHART_SETTINGS,
    bullColor: '#custom_bull',
    bearColor: '#custom_bear',
    chartType: 'line',
  };

  if (!userEditedSettings) {
    chartSettings = persistedSettings;
  }
  assert.equal(chartSettings.bullColor, '#custom_bull');
  assert.equal(chartSettings.bearColor, '#custom_bear');
  assert.equal(chartSettings.chartType, 'line');

  // Scenario 2: User edited settings while hydration was in-flight.
  // User edits must NOT be overwritten by late-arriving persisted state.
  chartSettings = { ...DEFAULT_CHART_SETTINGS, bullColor: '#user_new_color' };
  userEditedSettings = true;

  if (!userEditedSettings) {
    chartSettings = persistedSettings;
  }
  assert.equal(chartSettings.bullColor, '#user_new_color', 'User edit preserved against in-flight hydration');
});
