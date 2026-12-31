import type { CustomThemePalette, SavedCustomTheme, ThemeMode } from '../theme/tokens.ts';
import { DEFAULT_CUSTOM_PALETTE } from '../theme/tokens.ts';
import type { ChartSettingsState } from '../features/charting-workspace/types/workspace.ts';
import { DEFAULT_CHART_SETTINGS } from '../features/charting-workspace/state/workspaceDefaults.ts';

export const V2_UI_DB_NAME = 'FXFreeplayV2_UI';
export const V2_UI_DB_VERSION = 4;

export const V2_STORES = {
  PREFERENCES: 'app_preferences',
  RELEASE_METADATA: 'release_metadata',
  WATCHLIST: 'watchlist',
  DRAWINGS: 'drawings',
  PINE_SCRIPTS: 'pine_scripts',
  CHART_INDICATORS: 'chart_indicators',
} as const;

export const V2_PREFERENCE_KEYS = {
  APP_SETTINGS: 'app_settings',
  CHART_SETTINGS: 'chart_settings',
  DRAWING_TOOL_TEMPLATES: 'drawing_tool_templates',
} as const;

export const V2_RELEASE_KEYS = {
  RELEASE_STATE: 'release_state',
} as const;

export const V2_WATCHLIST_KEYS = {
  SYMBOLS: 'watchlist_symbols',
} as const;

export interface AppPreferences {
  themeMode: ThemeMode;
  customThemePalette: CustomThemePalette;
  savedCustomThemes: SavedCustomTheme[];
  syncChartBackgroundWithTheme: boolean;
  launchAtStartup: boolean;
  startMinimized: boolean;
  hardwareAcceleration: boolean;
  autoCheckUpdates: boolean;
  notificationsEnabled: boolean;
  defaultLaunchView: 'charts';
  multiChartInterface: 'custom' | 'vela_native';
  updatedAt: number;
}

export interface ReleaseMetadata {
  lastSeenVersion: string | null;
  pendingReleaseNotes: string | null;
  lastCheckedAt: number | null;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  themeMode: 'light',
  customThemePalette: DEFAULT_CUSTOM_PALETTE,
  savedCustomThemes: [],
  syncChartBackgroundWithTheme: true,
  launchAtStartup: false,
  startMinimized: false,
  hardwareAcceleration: true,
  autoCheckUpdates: true,
  notificationsEnabled: true,
  defaultLaunchView: 'charts',
  multiChartInterface: 'custom',
  updatedAt: 0,
};

export const DEFAULT_RELEASE_METADATA: ReleaseMetadata = {
  lastSeenVersion: null,
  pendingReleaseNotes: null,
  lastCheckedAt: null,
};

export interface PersistedChartSettings {
  version: number;
  settings: ChartSettingsState;
  customPresets: Record<string, ChartSettingsState>;
  recentColors: string[];
  updatedAt: number;
}

export const DEFAULT_PERSISTED_CHART_SETTINGS: PersistedChartSettings = {
  version: 1,
  settings: DEFAULT_CHART_SETTINGS,
  customPresets: {},
  recentColors: [],
  updatedAt: 0,
};

export interface PersistedDrawingsRecord {
  version: number;
  symbol: string;
  slotIndex: number;
  document: unknown;
  updatedAt: number;
}

export type DrawingToolTemplatesMap = Record<string, unknown[]>;
export type DrawingToolDefaultsMap = Record<string, Record<string, unknown>>;

export interface DrawingTemplateSnapshot {
  style?: Record<string, unknown>;
  text?: Record<string, unknown>;
  /** `null` explicitly means visible on all timeframes (`showOn = undefined`). */
  showOn?: string[] | null;
  props?: Record<string, unknown>;
}

export type DrawingTemplateSnapshotsMap = Record<string, DrawingTemplateSnapshot>;

export interface PersistedDrawingToolTemplates {
  version: number;
  templates: DrawingToolTemplatesMap;
  defaults?: DrawingToolDefaultsMap;
  snapshots?: DrawingTemplateSnapshotsMap;
  updatedAt: number;
}

export interface PersistedPineScript {
  id: string;
  name: string;
  source: string;
  pineVersion: 5 | 6;
  kind: 'indicator' | 'strategy';
  overlay: boolean;
  isFavorite?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PersistedChartIndicator {
  instanceId: string;
  title: string;
  scriptId?: string;
  nativeType?: string;
  sourceSnapshot?: string;
  inputs: Record<string, string | number | boolean>;
  props: Record<string, string | number | boolean>;
  visible: boolean;
  paneId: string;
  order: number;
}

export interface PersistedChartIndicatorsRecord {
  version: number;
  chartKey: string;
  items: PersistedChartIndicator[];
  updatedAt: number;
}

export interface SchemaMigration {
  version: number;
  description: string;
  up: (db: IDBDatabase) => void;
}

export const V2_MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    description: 'Initialize dedicated V2 application UI stores (preferences and release metadata)',
    up: (db: IDBDatabase) => {
      if (!db.objectStoreNames.contains(V2_STORES.PREFERENCES)) {
        db.createObjectStore(V2_STORES.PREFERENCES);
      }
      if (!db.objectStoreNames.contains(V2_STORES.RELEASE_METADATA)) {
        db.createObjectStore(V2_STORES.RELEASE_METADATA);
      }
    },
  },
  {
    version: 2,
    description: 'Add persisted Watchlist store to FXFreeplayV2_UI IndexedDB',
    up: (db: IDBDatabase) => {
      if (!db.objectStoreNames.contains(V2_STORES.WATCHLIST)) {
        db.createObjectStore(V2_STORES.WATCHLIST);
      }
    },
  },
  {
    version: 3,
    description: 'Add persisted Drawings store to FXFreeplayV2_UI IndexedDB',
    up: (db: IDBDatabase) => {
      if (!db.objectStoreNames.contains(V2_STORES.DRAWINGS)) {
        db.createObjectStore(V2_STORES.DRAWINGS);
      }
    },
  },
  {
    version: 4,
    description: 'Add Pine Script library and per-chart indicator state stores to FXFreeplayV2_UI IndexedDB',
    up: (db: IDBDatabase) => {
      if (!db.objectStoreNames.contains(V2_STORES.PINE_SCRIPTS)) {
        db.createObjectStore(V2_STORES.PINE_SCRIPTS);
      }
      if (!db.objectStoreNames.contains(V2_STORES.CHART_INDICATORS)) {
        db.createObjectStore(V2_STORES.CHART_INDICATORS);
      }
    },
  },
];
