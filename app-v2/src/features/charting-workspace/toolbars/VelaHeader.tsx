import React, { useState } from 'react';
import {
  ChevronDown,
} from 'lucide-react';
import { CaptureButton } from '../capture/CaptureButton';
import {
  AccountTvIcon,
  ChartStyleIcon,
  DatabaseTvIcon,
  LayoutGridTvIcon,
  RefreshTvIcon,
  ReplayStepBackIcon,
  SearchTvIcon,
  SettingsTvIcon,
} from '../components/ToolIcons';
import {
  ChartTypePopover,
  loadFavoriteChartStyles,
  saveFavoriteChartStyles,
} from '../menus/ChartTypePopover';
import { CHART_STYLES, PRESET_TIMEFRAMES } from '../state/workspaceDefaults';
import { LayoutPopover } from '../menus/LayoutPopover';
import {
  TimeframePopover,
  loadFavoriteTimeframes,
  saveFavoriteTimeframes,
} from '../menus/TimeframePopover';
import {
  loadCustomTimeframes,
  resolveCustomTimeframeInfo,
  saveCustomTimeframes,
} from '../state/customTimeframes';
import {
  IndicatorsQuickMenu,
  type IndicatorsOpenOptions,
} from '../../pine-script/IndicatorsQuickMenu';
import type {
  CaptureSettingsState,
  CaptureType,
  ChartStyle,
  LayoutType,
  ScreenshotDestination,
  SyncOptions,
} from '../types/workspace';

interface VelaHeaderProps {
  activeSymbol: string | null;
  activeTimeframe: string;
  activeChartStyle: ChartStyle;
  layoutType: LayoutType;
  sync: SyncOptions;
  customTimeframes?: unknown;
  captureSettings: CaptureSettingsState;
  onNavigateHome: () => void;
  onOpenSymbolSearch: () => void;
  onSelectTimeframe: (tf: string) => void;
  onAddCustomTimeframe?: unknown;
  onSelectChartStyle: (style: ChartStyle) => void;
  onOpenIndicators?: (opts?: IndicatorsOpenOptions) => void;
  indicatorsChart?: unknown;
  indicatorsChartKey?: string;
  onRefreshChart: () => void;
  onCancelRefresh?: () => void;
  isRefreshing?: boolean;
  hasActiveDataset?: boolean;
  onSelectLayout: (layout: LayoutType) => void;
  onToggleSync: (key: keyof SyncOptions) => void;
  isLayoutUnlocked?: boolean;
  onToggleUnlockLayout?: () => void;
  onSelectScreenshotDest: (dest: ScreenshotDestination) => void;
  onOpenCaptureModal: (mode: CaptureType) => void;
  onExecuteCapture: (mode: CaptureType, destination?: ScreenshotDestination) => void;
  onOpenDataManagement: () => void;
  onOpenAccountSettings?: () => void;
  onOpenSettings: () => void;
  multiChartInterface?: 'custom' | 'vela_native';
  onOpenNativeLayoutPicker?: (triggerEl: HTMLElement) => void;
  isReplayMode?: boolean;
  onToggleReplayMode?: () => void;
}

type OpenMenu = 'tf' | 'style' | 'layout' | null;

export const VelaHeader: React.FC<VelaHeaderProps> = ({
  activeSymbol,
  activeTimeframe,
  activeChartStyle,
  layoutType,
  sync,
  captureSettings,
  onNavigateHome: _onNavigateHome,
  onOpenSymbolSearch,
  onSelectTimeframe,
  onSelectChartStyle,
  onOpenIndicators,
  indicatorsChart,
  indicatorsChartKey = '',
  onRefreshChart,
  onCancelRefresh,
  isRefreshing = false,
  hasActiveDataset = true,
  onSelectLayout,
  onToggleSync,
  isLayoutUnlocked,
  onToggleUnlockLayout,
  onSelectScreenshotDest,
  onOpenCaptureModal,
  onExecuteCapture,
  onOpenDataManagement,
  onOpenAccountSettings,
  onOpenSettings,
  multiChartInterface = 'custom',
  onOpenNativeLayoutPicker,
  isReplayMode = false,
  onToggleReplayMode,
}) => {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [favoriteTimeframes, setFavoriteTimeframes] = useState<string[]>(() =>
    loadFavoriteTimeframes()
  );
  const [customTimeframes, setCustomTimeframes] = useState<string[]>(() =>
    loadCustomTimeframes()
  );
  const [favoriteChartStyles, setFavoriteChartStyles] = useState<ChartStyle[]>(() =>
    loadFavoriteChartStyles()
  );

  const handleToggleFavoriteTimeframe = (tf: string) => {
    setFavoriteTimeframes((prev) => {
      const next = prev.includes(tf) ? prev.filter((item) => item !== tf) : [...prev, tf];
      saveFavoriteTimeframes(next);
      return next;
    });
  };

  const handleAddCustomTimeframe = (tf: string) => {
    setCustomTimeframes((prev) => {
      if (prev.includes(tf)) return prev;
      const next = [...prev, tf];
      saveCustomTimeframes(next);
      return next;
    });
  };

  const handleRemoveCustomTimeframe = (tf: string) => {
    setCustomTimeframes((prev) => {
      const next = prev.filter((item) => item !== tf);
      saveCustomTimeframes(next);
      return next;
    });
    setFavoriteTimeframes((prev) => {
      if (!prev.includes(tf)) return prev;
      const next = prev.filter((item) => item !== tf);
      saveFavoriteTimeframes(next);
      return next;
    });
  };

  const handleToggleFavoriteChartStyle = (style: ChartStyle) => {
    setFavoriteChartStyles((prev) => {
      const next = prev.includes(style) ? prev.filter((s) => s !== style) : [...prev, style];
      saveFavoriteChartStyles(next);
      return next;
    });
  };

  const getTimeframeSortMs = (tf: string): number => {
    const info = resolveCustomTimeframeInfo(tf);
    if (info.durationMs && info.durationMs > 0) return info.durationMs;
    const val = info.value ?? 1;
    if (info.unit === 'm') return val * 60_000;
    if (info.unit === 'h') return val * 3_600_000;
    if (info.unit === 'D') return val * 86_400_000;
    if (info.unit === 'W') return val * 7 * 86_400_000;
    if (info.unit === 'M') return val * 30 * 86_400_000;
    return Number.MAX_SAFE_INTEGER;
  };

  const allSelectableByValue = new Map<string, { label: string; value: string; group: 'minutes' | 'hours' | 'days' | 'custom' }>();
  for (const tf of PRESET_TIMEFRAMES) {
    allSelectableByValue.set(tf.value, tf);
  }
  for (const tf of customTimeframes) {
    if (!allSelectableByValue.has(tf)) {
      allSelectableByValue.set(tf, { label: tf, value: tf, group: 'custom' });
    }
  }
  // Ensure the active timeframe always appears temporarily even if it's an unsaved custom interval
  if (activeTimeframe && !allSelectableByValue.has(activeTimeframe)) {
    const activeInfo = resolveCustomTimeframeInfo(activeTimeframe);
    const label = activeInfo.canonicalId || activeTimeframe;
    allSelectableByValue.set(activeTimeframe, { label, value: activeTimeframe, group: 'custom' });
  }
  const visibleTimeframes = Array.from(allSelectableByValue.values())
    .filter((tf) => favoriteTimeframes.includes(tf.value) || tf.value === activeTimeframe)
    .sort((a, b) => getTimeframeSortMs(a.value) - getTimeframeSortMs(b.value));
  const visibleChartStyles = CHART_STYLES.filter(
    (opt) => favoriteChartStyles.includes(opt.value) || opt.value === activeChartStyle
  );

  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    setOpenMenu((prev) => (prev === menu ? null : menu));
  };

  return (
    <header className="h-12 w-full bg-surface border-b border-border-def px-4 flex items-center justify-between gap-2 select-none flex-shrink-0 z-40">
      {/* Left: Symbol Search */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onOpenSymbolSearch}
          className="h-8 px-2.5 rounded-lg bg-app-bg/60 hover:bg-surface-hover border border-border-sub hover:border-border-def flex items-center gap-2 text-xs font-bold text-txt-primary transition-colors cursor-pointer shrink-0"
          title="Search Symbols (Ctrl+K)"
        >
          <span className={activeSymbol ? 'text-txt-primary' : 'text-txt-muted font-semibold'}>
            {activeSymbol ?? 'Select Symbol'}
          </span>
          <SearchTvIcon className="w-[18px] h-[18px] text-txt-muted" />
        </button>
      </div>

      {/* Center: Timeframes + Chart Type + Refresh */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div className="relative flex items-center gap-0.5 bg-app-bg/60 border border-border-sub rounded-lg p-0.5 shrink-0">
          {visibleTimeframes.map((tf) => {
            const isActive = activeTimeframe === tf.value;
            return (
              <button
                key={tf.value}
                type="button"
                onClick={() => onSelectTimeframe(tf.value)}
                className={`px-2 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-accent text-txt-inverse shadow-xs'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                {tf.value}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => toggleMenu('tf')}
            data-testid="timeframe-more-button"
            className={`px-1.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
              openMenu === 'tf'
                ? 'bg-surface-elevated text-txt-primary'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="More Timeframes"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          {openMenu === 'tf' && (
            <TimeframePopover
              activeTimeframe={activeTimeframe}
              favoriteTimeframes={favoriteTimeframes}
              customTimeframes={customTimeframes}
              onSelectTimeframe={onSelectTimeframe}
              onToggleFavorite={handleToggleFavoriteTimeframe}
              onAddCustomTimeframe={handleAddCustomTimeframe}
              onRemoveCustomTimeframe={handleRemoveCustomTimeframe}
              onClose={() => setOpenMenu(null)}
            />
          )}
        </div>

        <div className="h-5 w-px bg-border-sub mx-0.5 shrink-0" />

        {/* Chart Type */}
        <div className="relative flex items-center gap-0.5 bg-app-bg/60 border border-border-sub rounded-lg p-0.5 shrink-0">
          {visibleChartStyles.map((opt) => {
            const isSelected = activeChartStyle === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onSelectChartStyle(opt.value)}
                className={`px-2 py-1 rounded-md flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                  isSelected
                    ? 'bg-accent text-txt-inverse shadow-xs'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={isSelected}
              >
                <ChartStyleIcon styleType={opt.value} className="w-[18px] h-[18px]" />
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => toggleMenu('style')}
            className={`px-1.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
              openMenu === 'style'
                ? 'bg-surface-elevated text-txt-primary'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="Chart Style"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          {openMenu === 'style' && (
            <ChartTypePopover
              activeStyle={activeChartStyle}
              favoriteStyles={favoriteChartStyles}
              onSelectStyle={onSelectChartStyle}
              onToggleFavorite={handleToggleFavoriteChartStyle}
              onClose={() => setOpenMenu(null)}
            />
          )}
        </div>

        <div className="h-5 w-px bg-border-sub mx-0.5 shrink-0" />

        {onOpenIndicators && (
          <>
            <div className="relative flex items-center gap-0.5 bg-app-bg/60 border border-border-sub rounded-lg p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => onOpenIndicators()}
                data-testid="indicators-button"
                className="h-7 px-2 rounded-md flex items-center gap-1.5 text-xs font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
                title="Indicators & Pine Scripts"
              >
                <span className="font-serif italic text-[14px] leading-none text-accent">fx</span>
                <span className="hidden lg:inline">Indicators</span>
              </button>
              <IndicatorsQuickMenu
                chart={indicatorsChart}
                chartKey={indicatorsChartKey}
                onOpenIndicators={onOpenIndicators}
              />
            </div>
            <div className="h-5 w-px bg-border-sub mx-0.5 shrink-0" />
          </>
        )}

        {/* Refresh Chart */}
        <button
          type="button"
          onClick={isRefreshing ? onCancelRefresh : onRefreshChart}
          disabled={!isRefreshing && !hasActiveDataset}
          aria-busy={isRefreshing}
          aria-label={isRefreshing ? 'Cancel Chart Refresh' : 'Refresh Chart Data'}
          data-testid="refresh-chart-button"
          className={`h-8 w-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
            isRefreshing
              ? 'border-accent/50 bg-accent/15 text-accent hover:bg-red-500/15 hover:border-red-500/40 hover:text-red-400 cursor-pointer'
              : hasActiveDataset
                ? 'border-transparent hover:border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer'
                : 'border-transparent text-txt-muted/40 cursor-not-allowed'
          }`}
          title={
            isRefreshing
              ? 'Refreshing chart data... Click to cancel'
              : hasActiveDataset
                ? 'Refresh Chart Data'
                : 'Import chart data before refreshing'
          }
        >
          <RefreshTvIcon className={`w-[18px] h-[18px] ${isRefreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Right: Replay + Layout Grid + Capture + Data Management + Settings */}
      <div className="flex items-center gap-1.5 shrink-0">
        {onToggleReplayMode && (
          <button
            type="button"
            onClick={onToggleReplayMode}
            data-testid="header-replay-button"
            aria-pressed={isReplayMode}
            className={`h-8 px-2 rounded-lg border flex items-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isReplayMode
                ? 'bg-accent-muted border-accent text-accent'
                : 'bg-app-bg/60 border-border-sub hover:border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title={isReplayMode ? 'Exit Bar Replay' : 'Bar Replay'}
          >
            <ReplayStepBackIcon className="w-[18px] h-[18px]" />
            <span className="hidden xl:inline">Replay</span>
          </button>
        )}

        <div className="relative">
          <button
            type="button"
            onClick={(e) => {
              if (multiChartInterface === 'vela_native') {
                onOpenNativeLayoutPicker?.(e.currentTarget);
              } else {
                toggleMenu('layout');
              }
            }}
            className={`h-8 px-2 rounded-lg border flex items-center gap-1 text-xs font-medium transition-colors cursor-pointer ${
              openMenu === 'layout'
                ? 'bg-accent-muted border-accent text-accent'
                : 'bg-app-bg/60 border-border-sub hover:border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="Select Layout & Chart Sync"
          >
            <LayoutGridTvIcon className="w-[18px] h-[18px]" />
            <ChevronDown className="w-3 h-3 opacity-75" />
          </button>

          {openMenu === 'layout' && (
            <LayoutPopover
              layoutType={layoutType}
              sync={sync}
              isLayoutUnlocked={isLayoutUnlocked}
              onSelectLayout={onSelectLayout}
              onToggleSync={onToggleSync}
              onToggleUnlockLayout={onToggleUnlockLayout}
              onClose={() => setOpenMenu(null)}
            />
          )}
        </div>

        <CaptureButton
          settings={captureSettings}
          onSelectDestination={onSelectScreenshotDest}
          onOpenModal={onOpenCaptureModal}
          onExecuteCapture={onExecuteCapture}
        />

        <button
          type="button"
          onClick={onOpenDataManagement}
          className="h-8 w-8 rounded-lg border border-border-sub bg-app-bg/60 hover:border-border-def hover:bg-surface-hover text-txt-muted hover:text-txt-primary flex items-center justify-center transition-colors cursor-pointer"
          title="Storage & Data Management"
        >
          <DatabaseTvIcon className="w-[18px] h-[18px]" />
        </button>

        {onOpenAccountSettings && (
          <button
            type="button"
            onClick={onOpenAccountSettings}
            className="h-8 w-8 rounded-lg border border-border-sub bg-app-bg/60 hover:border-border-def hover:bg-surface-hover text-txt-muted hover:text-txt-primary flex items-center justify-center transition-colors cursor-pointer"
            title="MT5 Account Management"
          >
            <AccountTvIcon className="w-[18px] h-[18px]" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          className="h-8 w-8 rounded-lg border border-border-sub bg-app-bg/60 hover:border-border-def hover:bg-surface-hover text-txt-muted hover:text-txt-primary flex items-center justify-center transition-colors cursor-pointer"
          title="Chart Settings"
        >
          <SettingsTvIcon className="w-[18px] h-[18px]" />
        </button>
      </div>
    </header>
  );
};
