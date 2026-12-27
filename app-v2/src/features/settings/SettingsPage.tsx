import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Info,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Sliders,
} from 'lucide-react';
import { Select } from '@v2/features/common/Select';
import { AboutPanel } from '@v2/features/about/AboutPanel';
import { UpdatesPanel } from '@v2/features/updates/UpdatesPanel';
import { useAppContext } from '@v2/shell/useAppContext';
import type { SettingsSectionId } from '@v2/shell/types';
import { THEME_OPTIONS, getSystemPreferredTheme, type ThemeMode } from '@v2/theme/tokens';
import {
  getWorkspaceArchitectureMode,
  subscribeWorkspaceArchitectureMode,
  switchWorkspaceArchitectureMode,
} from '@v2/workspace/architectureMode';
import type { WorkspaceArchitectureMode } from '@v2/workspace/contracts';
import {
  isUnifiedLiveDiagnosticsEnabled,
  setUnifiedLiveDiagnosticsEnabled,
  subscribeUnifiedLiveDiagnostics,
} from '@v2/workspace/liveTrace';

export const SettingsPage: React.FC = () => {
  const {
    settingsSection,
    preferences,
    persistenceAvailable,
    navigate,
    openSettings,
    updatePreferences,
    setThemeMode,
  } = useAppContext();

  const [savedNotice, setSavedNotice] = useState(false);
  const [architectureMode, setArchitectureMode] = useState<WorkspaceArchitectureMode>(() =>
    getWorkspaceArchitectureMode()
  );
  const [unifiedDiagnosticsEnabled, setUnifiedDiagnosticsEnabled] = useState<boolean>(() =>
    isUnifiedLiveDiagnosticsEnabled()
  );
  const [isSwitchingArchitecture, setIsSwitchingArchitecture] = useState(false);
  const [architectureError, setArchitectureError] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => subscribeWorkspaceArchitectureMode(setArchitectureMode), []);
  useEffect(() => subscribeUnifiedLiveDiagnostics(setUnifiedDiagnosticsEnabled), []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const triggerSavedNotice = () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setSavedNotice(true);
    noticeTimerRef.current = setTimeout(() => {
      setSavedNotice(false);
      noticeTimerRef.current = null;
    }, 1800);
  };

  const handleToggle = (
    key: 'hardwareAcceleration' | 'notificationsEnabled' | 'launchAtStartup' | 'startMinimized'
  ) => {
    void updatePreferences({ [key]: !preferences[key] });
    triggerSavedNotice();
  };

  const handleSelectTheme = (mode: ThemeMode) => {
    void setThemeMode(mode);
    triggerSavedNotice();
  };

  const handleSelectArchitecture = async (nextMode: WorkspaceArchitectureMode) => {
    if (nextMode === architectureMode || isSwitchingArchitecture) return;
    setArchitectureError(null);
    setIsSwitchingArchitecture(true);
    try {
      await switchWorkspaceArchitectureMode(nextMode, {
        freezeAndDrainOutgoing: async () => {
          if (typeof window !== 'undefined' && typeof window.mt5DataAPI?.setLiveSubscriptions === 'function') {
            await window.mt5DataAPI.setLiveSubscriptions({ symbols: [], exePath: null });
          }
        },
      });
      triggerSavedNotice();
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Failed to switch workspace architecture. Active architecture remains unchanged.';
      setArchitectureError(message);
    } finally {
      setIsSwitchingArchitecture(false);
    }
  };

  const sections: Array<{
    id: SettingsSectionId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'general', label: 'General', icon: Sliders },
    { id: 'appearance', label: 'Appearance', icon: Moon },
    { id: 'startup', label: 'Startup & Window', icon: Monitor },
    { id: 'updates', label: 'Updates', icon: RefreshCw },
    { id: 'about', label: 'About Desktop', icon: Info },
  ];

  return (
    <div className="flex flex-col h-full w-full bg-app-bg text-txt-primary select-none overflow-hidden font-sans">
      {/* Top Header */}
      <header className="flex items-center justify-between px-8 py-4 border-b border-border-def bg-surface/80 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border-def text-xs font-semibold text-txt-secondary hover:text-txt-primary transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 text-accent" />
            <span>Home</span>
          </button>
          <div className="h-4 w-px bg-border-def" />
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-accent" />
            <h1 className="text-xs font-bold uppercase tracking-wider text-txt-primary">
              Application Settings
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {!persistenceAvailable && (
            <span className="px-2.5 py-1 rounded-full bg-status-warning/15 border border-status-warning/30 text-[11px] font-mono text-status-warning">
              In-memory session (DB unavailable)
            </span>
          )}
          {savedNotice && (
            <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-accent-muted border border-accent/30 text-xs text-accent">
              <Check className="w-3.5 h-3.5" />
              <span>Preference saved</span>
            </div>
          )}
        </div>
      </header>

      {/* Settings Layout */}
      <div className="flex flex-1 min-h-0">
        {/* Sidebar */}
        <aside className="w-64 border-r border-border-def p-6 flex flex-col gap-1.5 shrink-0 bg-surface/30">
          <div className="text-[10px] font-bold uppercase tracking-widest text-txt-muted mb-3 px-3">
            Configuration
          </div>

          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => openSettings(id)}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer text-left ${
                settingsSection === id
                  ? 'bg-accent-muted text-txt-primary border border-accent/40 shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
              }`}
            >
              <Icon
                className={`w-4 h-4 ${
                  settingsSection === id ? 'text-accent' : 'text-txt-muted'
                }`}
              />
              <span>{label}</span>
            </button>
          ))}

          <div className="mt-auto p-3.5 rounded-xl bg-surface/60 border border-border-def text-[11px] text-txt-muted leading-relaxed">
            <div className="flex items-center gap-1.5 text-txt-secondary font-semibold mb-1">
              <Palette className="w-3.5 h-3.5 text-accent" />
              <span>V2 UI Persistence</span>
            </div>
            Preferences are stored exclusively in the isolated FXFreeplayV2_UI database.
          </div>
        </aside>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-10 max-w-3xl">
          {settingsSection === 'general' && (
            <section className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-txt-primary mb-1">General Preferences</h2>
                <p className="text-xs text-txt-muted">
                  Configure foundational application shell behaviors.
                </p>
              </div>

              <div className="divide-y divide-border-def rounded-2xl border border-border-def bg-surface/40 overflow-hidden">
                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">Default Launch View</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Home is the primary startup destination while workspaces are inactive
                    </div>
                  </div>
                  <Select
                    value={preferences.defaultLaunchView}
                    onChange={() => {
                      void updatePreferences({ defaultLaunchView: 'home' });
                      triggerSavedNotice();
                    }}
                    options={[
                      { value: 'home', label: 'Workspace Hub (Home)' },
                      { value: 'live-charts', label: 'Live Charts (Coming Soon)', disabled: true },
                      { value: 'journal', label: 'Journal (Coming Soon)', disabled: true },
                      { value: 'backtesting', label: 'Backtesting (Coming Soon)', disabled: true },
                      { value: 'research', label: 'Research (Coming Soon)', disabled: true },
                    ]}
                    className="w-60 bg-surface-elevated"
                    menuClassName="w-60"
                  />
                </div>

                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">Multi-Chart Interface</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Switch between FX Freeplay's custom layout popup and Vela's native layout picker popup
                    </div>
                  </div>
                  <Select
                    value={preferences.multiChartInterface || 'custom'}
                    onChange={(val) => {
                      void updatePreferences({
                        multiChartInterface: (val as 'custom' | 'vela_native') || 'custom',
                      });
                      triggerSavedNotice();
                    }}
                    options={[
                      { value: 'custom', label: 'Custom UI' },
                      { value: 'vela_native', label: 'Vela Native UI (Experimental)' },
                    ]}
                    className="w-60 bg-surface-elevated"
                    menuClassName="w-60"
                  />
                </div>

                <div className="p-5 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-txt-primary">
                          Workspace Architecture
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${
                            architectureMode === 'new'
                              ? 'bg-accent-muted text-accent border-accent/30'
                              : 'bg-surface-elevated text-txt-secondary border-border-def'
                          }`}
                        >
                          Active: {architectureMode === 'new' ? 'Unified' : 'Legacy'}
                        </span>
                      </div>
                      <div className="text-xs text-txt-muted mt-0.5">
                        Select between the Legacy workspace engine and the Unified multi-chart architecture
                      </div>
                    </div>
                    <Select
                      value={architectureMode}
                      disabled={isSwitchingArchitecture}
                      onChange={(val) => {
                        void handleSelectArchitecture(val as WorkspaceArchitectureMode);
                      }}
                      options={[
                        { value: 'legacy', label: 'Legacy (Current Architecture)' },
                        { value: 'new', label: 'Unified (New Architecture)' },
                      ]}
                      className="w-60 bg-surface-elevated"
                      menuClassName="w-60"
                    />
                  </div>
                  {architectureError && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 px-3 py-2 rounded-lg bg-status-error/10 border border-status-error/30 text-xs text-status-error"
                    >
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{architectureError}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">
                      Unified Live Diagnostics
                    </div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Log Unified workspace lifecycle and live-stream state transitions to Electron DevTools Console
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={unifiedDiagnosticsEnabled}
                    onClick={() => {
                      setUnifiedLiveDiagnosticsEnabled(!unifiedDiagnosticsEnabled);
                      triggerSavedNotice();
                    }}
                    className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
                      unifiedDiagnosticsEnabled
                        ? 'bg-accent'
                        : 'bg-surface-elevated border border-border-def'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                        unifiedDiagnosticsEnabled ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">Hardware Acceleration</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Accelerate GPU rendering for desktop UI and future workspaces
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.hardwareAcceleration}
                    onClick={() => handleToggle('hardwareAcceleration')}
                    className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
                      preferences.hardwareAcceleration
                        ? 'bg-accent'
                        : 'bg-surface-elevated border border-border-def'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                        preferences.hardwareAcceleration ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">System Notifications</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Display application-level alerts for updates and desktop events
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.notificationsEnabled}
                    onClick={() => handleToggle('notificationsEnabled')}
                    className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
                      preferences.notificationsEnabled
                        ? 'bg-accent'
                        : 'bg-surface-elevated border border-border-def'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                        preferences.notificationsEnabled ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </section>
          )}

          {settingsSection === 'appearance' && (
            <section className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-txt-primary mb-1">Appearance</h2>
                <p className="text-xs text-txt-muted">
                  Select an application theme. Changes apply immediately and persist across restarts.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
                {[
                  ...THEME_OPTIONS,
                  {
                    id: 'custom' as ThemeMode,
                    label: 'Custom',
                    description: 'Custom palette configured in Chart Settings',
                    previewBg: preferences.customThemePalette?.bgApp || '#131722',
                    accentColor: preferences.customThemePalette?.accentPrimary || '#6366f1',
                  },
                ].map((option) => {
                  const isActive = preferences.themeMode === option.id;
                  const description =
                    option.id === 'system'
                      ? `Follow OS (${getSystemPreferredTheme() === 'dark' ? 'Dark' : 'Light'})`
                      : option.description;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => handleSelectTheme(option.id)}
                      className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between h-32 ${
                        isActive
                          ? 'border-accent bg-accent-muted shadow-sm'
                          : 'border-border-def bg-surface/40 hover:border-border-sub hover:bg-surface-hover'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-sm font-bold text-txt-primary">{option.label}</span>
                          {isActive && <span className="w-2 h-2 rounded-full bg-accent shadow-xs" />}
                        </div>
                        <div className="text-[11px] text-txt-muted">{description}</div>
                      </div>

                      <div className="flex items-center gap-2 pt-2 border-t border-border-def/60">
                        <div
                          className="w-5 h-5 rounded-md border border-border-def shadow-xs shrink-0"
                          style={{ backgroundColor: option.previewBg }}
                        />
                        <div
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: option.accentColor }}
                        />
                        <span className="text-[10px] font-mono text-txt-muted">
                          {isActive ? 'Active' : 'Select'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {settingsSection === 'startup' && (
            <section className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-txt-primary mb-1">Startup &amp; Window Behavior</h2>
                <p className="text-xs text-txt-muted">
                  Control how FX Freeplay launches on your operating system.
                </p>
              </div>

              <div className="divide-y divide-border-def rounded-2xl border border-border-def bg-surface/40 overflow-hidden">
                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">Start at Login</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Automatically launch FX Freeplay when you sign into your computer
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.launchAtStartup}
                    onClick={() => handleToggle('launchAtStartup')}
                    className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
                      preferences.launchAtStartup
                        ? 'bg-accent'
                        : 'bg-surface-elevated border border-border-def'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                        preferences.launchAtStartup ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between p-5">
                  <div>
                    <div className="text-sm font-semibold text-txt-primary">Start Minimized</div>
                    <div className="text-xs text-txt-muted mt-0.5">
                      Keep the window hidden in the background upon system startup
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.startMinimized}
                    onClick={() => handleToggle('startMinimized')}
                    className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
                      preferences.startMinimized
                        ? 'bg-accent'
                        : 'bg-surface-elevated border border-border-def'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                        preferences.startMinimized ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </section>
          )}

          {settingsSection === 'updates' && <UpdatesPanel />}

          {settingsSection === 'about' && <AboutPanel />}
        </main>
      </div>
    </div>
  );
};
