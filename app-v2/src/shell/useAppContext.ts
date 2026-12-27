import { createContext, useContext } from 'react';
import type { AppPreferences, PersistedChartSettings, ReleaseMetadata } from '@v2/persistence/schema';
import type { ChartSettingsState } from '@v2/features/charting-workspace/types/workspace';
import type { UpdateState } from '@v2/services/updateService';
import type { CustomThemePalette, SavedCustomTheme, ThemeMode } from '@v2/theme/tokens';
import type { ActiveChartRestorationResult, AppMetadata, Mt5ChartDatasetHandoff } from '@v2/types/electron';
import type { AppView, SettingsSectionId } from './types';

export interface StartupRestorationState {
  status: 'idle' | 'restoring' | 'restored' | 'empty' | 'error';
  result: ActiveChartRestorationResult | null;
}

export interface Mt5UnifiedAccount {
  accountId: string;
  login: number;
  server: string;
  brokerName: string;
  currency: string;
  balance: number | null;
  equity: number | null;
  terminalId: string | null;
  exePath: string | null;
  dataPath: string | null;
}

export interface Mt5UnifiedConnection {
  status: 'loading' | 'connected' | 'disconnected';
  connected: boolean;
  accounts: Mt5UnifiedAccount[];
  activeAccountId: string | null;
  activeTerminalId: string | null;
  activeExePath: string | null;
}

export interface AppContextValue {
  isInitialized: boolean;
  persistenceAvailable: boolean;
  startupWarning: string | null;
  currentView: AppView;
  settingsSection: SettingsSectionId;
  preferences: AppPreferences;
  themeMode: ThemeMode;
  customThemePalette: CustomThemePalette;
  savedCustomThemes: SavedCustomTheme[];
  syncChartBackgroundWithTheme: boolean;
  releaseMetadata: ReleaseMetadata;
  chartSettingsData: PersistedChartSettings;
  appVersion: string;
  appMetadata: AppMetadata | null;
  updateState: UpdateState;
  showWhatsNew: boolean;
  startupRestoration: StartupRestorationState;
  refreshStartupRestoration: () => Promise<ActiveChartRestorationResult | null>;
  invalidateStartupRestoration: () => void;
  syncRestoredHandoff: (handoff: Mt5ChartDatasetHandoff) => void;
  mt5Connection: Mt5UnifiedConnection;
  refreshMt5Connection: () => Promise<Mt5UnifiedConnection>;
  navigate: (view: AppView) => void;
  openSettings: (section?: SettingsSectionId) => void;
  completeSplash: () => void;
  updatePreferences: (patch: Partial<AppPreferences>) => Promise<void>;
  updateChartSettings: (patch: {
    settings?: Partial<ChartSettingsState>;
    customPresets?: Record<string, ChartSettingsState>;
    recentColors?: string[];
  }) => Promise<PersistedChartSettings>;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  setCustomThemePalette: (palette: CustomThemePalette) => Promise<void>;
  setSavedCustomThemes: (themes: SavedCustomTheme[]) => Promise<void>;
  setSyncChartBackgroundWithTheme: (enabled: boolean) => Promise<void>;
  previewTheme: (mode: ThemeMode, customPalette?: Partial<CustomThemePalette>) => void;
  revertThemePreview: () => void;
  acknowledgeWhatsNew: () => Promise<void>;
  checkForUpdates: () => boolean;
  downloadUpdate: () => boolean;
  installUpdate: () => boolean;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return ctx;
}
