import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  AlignLeft,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Compass,
  Crosshair,
  Eye,
  GripHorizontal,
  HelpCircle,
  ImagePlus,
  Info,
  Keyboard,
  Move,
  Paintbrush,
  Palette,
  Play,
  RefreshCw,
  Ruler,
  RotateCcw,
  Search,
  Settings2,
  Shuffle,
  Sliders,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import { AccountSettingsTab } from './AccountSettingsTab';
import { ShortcutsSettingsTab } from './ShortcutsSettingsTab';
import { QuickMenuSettingsTab } from './QuickMenuSettingsTab';
import { SETTINGS_SEARCH_INDEX } from './settingsSearchIndex';
import type { ChartConfig } from '@luxalgo/vela';
import { Select } from '@v2/features/common/Select';
import { Tooltip } from '@v2/features/common/Tooltip';
import { NumberInput } from '@v2/features/common/NumberInput';
import { AppContext } from '@v2/shell/useAppContext';
import { colorWithAlpha } from '@v2/theme/tokens';
import { formatTimestampInTimezone, findTimezoneOption } from '../state/timezones';
import { CaptureSettingsTab } from '../capture/CaptureSettingsViews';
import {
  extractContrastingCandleColorsFromMediaUrl,
  extractThemePaletteFromMediaUrl,
} from './mediaThemeExtractor';
import { VelaCheckbox } from '../components/VelaCheckbox';
import { VelaColorPicker } from '../components/VelaColorPicker';
import {
  BUILTIN_PRESETS,
  DEFAULT_CHART_SETTINGS,
  DEFAULT_CUSTOM_PALETTE,
  TIMEZONE_OPTIONS,
  chartStyleToChartType,
  chartTypeToChartStyle,
} from '../state/workspaceDefaults';
import type { DeepPartial } from '../vela/velaChartController';
import { VELA_PRICE_STYLE_MAP } from '../vela/velaDatasetAdapter';
import {
  loadVelaSymbolConfig,
  saveVelaSymbolConfig,
} from '../vela/velaSymbolSettings';
import {
  loadVelaCanvasConfig,
  saveVelaCanvasConfig,
  resolveEffectiveBrokerTimezone,
  type VelaCanvasExtras,
} from '../vela/velaCanvasSettings';
import {
  deleteCustomBackground,
  getCachedCustomBackground,
  getCustomBackground,
  pruneCustomBackgrounds,
  saveCustomBackground,
  validateBackgroundMediaFile,
} from '../vela/customBackgroundStore';
import {
  cloneHistoryValue,
  type ChartSettingsHistorySnapshot,
} from '../state/chartStateHistoryBridge';
import type {
  CaptureSettingsState,
  ChartSettingsChartType,
  ChartSettingsState,
  ChartSettingsTab,
  ChartStyle,
  CustomPalette,
} from '../types/workspace';

interface ChartSettingsModalProps {
  isOpen: boolean;
  initialTab?: ChartSettingsTab;
  settings: ChartSettingsState;
  captureSettings: CaptureSettingsState;
  recentColors: string[];
  customPresets: Record<string, ChartSettingsState>;
  favoriteTools?: readonly string[];
  activeVelaConfig?: ChartConfig | null;
  onSaveRecentColor: (color: string) => void;
  onUpdateCustomPresets: (next: Record<string, ChartSettingsState>) => void;
  onLiveVelaConfig?: (
    velaPatch: DeepPartial<ChartConfig>,
    target?: 'active' | 'all',
    extras?: VelaCanvasExtras
  ) => void;
  onLiveChartStyle?: (style: ChartStyle) => void;
  onTriggerCalibration?: () => Promise<unknown>;
  onApply: (nextChart: ChartSettingsState, nextCapture: CaptureSettingsState) => void;
  onSwitchAccount?: (accountId: string) => Promise<void>;
  onAccountDeleted?: (accountId: string) => Promise<void> | void;
  onOpenConnectWizard?: () => void;
  onCommit?: (payload: {
    before: ChartSettingsHistorySnapshot;
    after: ChartSettingsHistorySnapshot;
  }) => void;
  onClose: () => void;
}

function resolveVelaStyleToChartStyle(
  rawStyle: unknown,
  fallback: ChartStyle
): ChartStyle {
  if (rawStyle === 'heikinashi' || rawStyle === 'heikin_ashi') return 'heikin_ashi';
  if (
    rawStyle === 'bars' ||
    rawStyle === 'line' ||
    rawStyle === 'area' ||
    rawStyle === 'baseline' ||
    rawStyle === 'candles'
  ) {
    return rawStyle as ChartStyle;
  }
  return fallback;
}

const TABS: Array<{
  id: ChartSettingsTab;
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'General', label: 'General', Icon: Sliders },
  { id: 'Theme', label: 'Theme', Icon: Palette },
  {
    id: 'Symbol',
    label: 'Symbol',
    Icon: ({ className }) => (
      <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="9" y="6" width="6" height="12" rx="1" />
        <line x1="12" y1="2" x2="12" y2="6" />
        <line x1="12" y1="18" x2="12" y2="22" />
      </svg>
    ),
  },
  { id: 'StatusLine', label: 'Status line', Icon: AlignLeft },
  { id: 'Canvas', label: 'Canvas', Icon: Paintbrush },
  { id: 'CrosshairGrid', label: 'Crosshair & Grid', Icon: Crosshair },
  { id: 'Scales', label: 'Scales', Icon: Ruler },
  { id: 'Timezone', label: 'Timezone', Icon: Clock },
  { id: 'Replay', label: 'Replay', Icon: Play },
  { id: 'Shortcuts', label: 'Shortcuts', Icon: Keyboard },
  { id: 'QuickMenu', label: 'Quick Menu', Icon: Compass },
  { id: 'Capture', label: 'Capture & Recording', Icon: Camera },
  { id: 'Account', label: 'Account', Icon: UserCog },
  { id: 'Advanced', label: 'Advanced', Icon: Settings2 },
];

const CUSTOM_PALETTE_FIELDS: Array<{ key: keyof CustomPalette; label: string }> = [
  { key: 'bgApp', label: 'Main Background' },
  { key: 'bgSurface', label: 'Surface' },
  { key: 'bgSurfaceElevated', label: 'Elevated Surface' },
  { key: 'bgModal', label: 'Modal Surface' },
  { key: 'textPrimary', label: 'Primary Text' },
  { key: 'textSecondary', label: 'Secondary Text' },
  { key: 'textMuted', label: 'Muted Text' },
  { key: 'borderDefault', label: 'Border' },
  { key: 'accentPrimary', label: 'Accent' },
  { key: 'statusSuccess', label: 'Success' },
  { key: 'statusWarning', label: 'Warning' },
  { key: 'statusError', label: 'Error' },
];

const THEME_CARDS: Array<{
  id: ChartSettingsState['uiThemeMode'];
  name: string;
  desc: string;
  previewBg: string;
  previewCard: string;
  previewAccent: string;
  previewText: string;
}> = [
  {
    id: 'dark',
    name: 'Dark / Violet',
    desc: 'Classic TradingView-inspired identity',
    previewBg: '#131722',
    previewCard: '#1e222d',
    previewAccent: '#6366f1',
    previewText: '#ffffff',
  },
  {
    id: 'amoled',
    name: 'AMOLED Dark',
    desc: 'True black (#000000) for OLED displays',
    previewBg: '#000000',
    previewCard: '#0a0a0a',
    previewAccent: '#3b82f6',
    previewText: '#ffffff',
  },
  {
    id: 'light',
    name: 'Light',
    desc: 'Clean, bright modern UI',
    previewBg: '#ffffff',
    previewCard: '#ffffff',
    previewAccent: '#2563eb',
    previewText: '#0f172a',
  },
  {
    id: 'custom',
    name: 'Custom',
    desc: 'User-configurable semantic palette',
    previewBg: '#131722',
    previewCard: '#1e222d',
    previewAccent: '#6366f1',
    previewText: '#ffffff',
  },
];

const ColorPickerButton: React.FC<{
  color: string;
  disabled?: boolean;
  title: string;
  fieldKey: string;
  activeKey: string | null;
  onToggle: (info: { fieldKey: string; title: string } | null) => void;
}> = ({ color, disabled, title, fieldKey, activeKey, onToggle }) => {
  const isActive = activeKey === fieldKey;

  return (
    <button
      data-color-picker-button="true"
      type="button"
      disabled={disabled}
      onClick={() => onToggle(isActive ? null : { fieldKey, title })}
      className={`w-6 h-6 rounded border shadow-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-all active:scale-95 flex-shrink-0 ${
        isActive
          ? 'ring-2 ring-accent border-accent scale-105'
          : 'border-border-def hover:border-txt-muted'
      }`}
      style={{ backgroundColor: color }}
      title={title || 'Select Color'}
    />
  );
};

export const ChartSettingsModal: React.FC<ChartSettingsModalProps> = ({
  isOpen,
  initialTab,
  settings,
  captureSettings,
  recentColors,
  customPresets,
  favoriteTools = [],
  activeVelaConfig,
  onSaveRecentColor,
  onUpdateCustomPresets,
  onLiveVelaConfig,
  onLiveChartStyle,
  onTriggerCalibration,
  onApply,
  onSwitchAccount,
  onAccountDeleted,
  onOpenConnectWizard,
  onCommit,
  onClose,
}) => {
  const appCtx = React.useContext(AppContext);
  const [activeTab, setActiveTab] = useState<ChartSettingsTab>(initialTab ?? 'General');
  const [settingsSearch, setSettingsSearch] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const SETTINGS_WINDOW_SIZE_KEY = 'fx_v2_settings_window_size_v1';
  const [isWindowMode, setIsWindowMode] = useState(false);
  const [windowSize, setWindowSize] = useState<{ width: number; height: number }>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(SETTINGS_WINDOW_SIZE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { width?: number; height?: number };
          if (
            typeof parsed.width === 'number' &&
            typeof parsed.height === 'number' &&
            Number.isFinite(parsed.width) &&
            Number.isFinite(parsed.height)
          ) {
            return {
              width: Math.max(580, Math.min(window.innerWidth - 32, Math.round(parsed.width))),
              height: Math.max(420, Math.min(window.innerHeight - 64, Math.round(parsed.height))),
            };
          }
        }
      }
    } catch {
      /* ignore */
    }
    return { width: 740, height: 560 };
  });
  const [windowOffset, setWindowOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    kind: 'move' | 'resize-e' | 'resize-s' | 'resize-se';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  // Always reset position to screen center whenever the modal opens (size stays persistent).
  useEffect(() => {
    if (isOpen) {
      setWindowOffset({ x: 0, y: 0 });
      setSettingsSearch('');
      setIsSearchOpen(false);
    }
  }, [isOpen]);

  // Close search popover when clicking outside.
  useEffect(() => {
    if (!isSearchOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [isSearchOpen]);

  // Window move / resize pointer tracking.
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      if (ds.kind === 'move') {
        const maxX = Math.max(0, Math.floor((window.innerWidth - ds.origW) / 2) + ds.origW - 140);
        const maxY = Math.max(0, Math.floor((window.innerHeight - 32 - ds.origH) / 2) + ds.origH - 80);
        setWindowOffset({
          x: Math.max(-maxX, Math.min(maxX, ds.origX + dx)),
          y: Math.max(-maxY, Math.min(maxY, ds.origY + dy)),
        });
      } else {
        const nextW =
          ds.kind === 'resize-e' || ds.kind === 'resize-se'
            ? Math.max(580, Math.min(window.innerWidth - 32, Math.round(ds.origW + dx)))
            : ds.origW;
        const nextH =
          ds.kind === 'resize-s' || ds.kind === 'resize-se'
            ? Math.max(420, Math.min(window.innerHeight - 64, Math.round(ds.origH + dy)))
            : ds.origH;
        setWindowSize({ width: nextW, height: nextH });
      }
    };
    const onPointerUp = () => {
      const ds = dragStateRef.current;
      if (!ds) return;
      dragStateRef.current = null;
      if (ds.kind !== 'move') {
        setWindowSize((cur) => {
          try {
            if (typeof window !== 'undefined' && window.localStorage) {
              window.localStorage.setItem(SETTINGS_WINDOW_SIZE_KEY, JSON.stringify(cur));
            }
          } catch {
            /* ignore */
          }
          return cur;
        });
      }
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const searchResults = React.useMemo(() => {
    const q = settingsSearch.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_SEARCH_INDEX.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) ||
        entry.section.toLowerCase().includes(q) ||
        entry.tabLabel.toLowerCase().includes(q) ||
        (entry.keywords ?? '').toLowerCase().includes(q)
    );
  }, [settingsSearch]);

  useEffect(() => {
    if (isOpen && initialTab) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);
  const [draft, setDraft] = useState<ChartSettingsState>(settings);
  const [draftCapture, setDraftCapture] = useState<CaptureSettingsState>(captureSettings);
  const [bgMediaError, setBgMediaError] = useState<string | null>(null);
  const [bgMediaPreviewUrl, setBgMediaPreviewUrl] = useState<string>('');
  const bgMediaInputRef = useRef<HTMLInputElement | null>(null);
  const sessionUploadedBgIdsRef = useRef<string[]>([]);
  const latestDraftRef = useRef<ChartSettingsState>(settings);
  latestDraftRef.current = draft;
  const initialSettingsRef = useRef<ChartSettingsState>(settings);
  const initialCaptureRef = useRef<CaptureSettingsState>(captureSettings);

  const [currentTimeMs, setCurrentTimeMs] = useState(() => Date.now());
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationStatusText, setCalibrationStatusText] = useState<string | null>(null);
  const [calibrationNotification, setCalibrationNotification] = useState<{
    type: 'info' | 'success' | 'warning';
    text: string;
  } | null>(null);
  const notificationTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showCalibrationNotification = (notif: { type: 'info' | 'success' | 'warning'; text: string }) => {
    if (notificationTimeoutRef.current) {
      clearTimeout(notificationTimeoutRef.current);
    }
    setCalibrationNotification(notif);
    notificationTimeoutRef.current = setTimeout(() => {
      setCalibrationNotification(null);
      notificationTimeoutRef.current = null;
    }, 6000);
  };

  useEffect(() => {
    return () => {
      if (notificationTimeoutRef.current) {
        clearTimeout(notificationTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'Timezone') return;
    const interval = setInterval(() => setCurrentTimeMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [activeTab]);

  const [symbolConfig, setSymbolConfig] = useState<DeepPartial<ChartConfig>>(() => {
    return activeVelaConfig ?? loadVelaSymbolConfig() ?? {};
  });
  const initialSymbolConfigRef = useRef<DeepPartial<ChartConfig>>(
    activeVelaConfig ?? loadVelaSymbolConfig() ?? {}
  );
  const initialChartStyleRef = useRef<ChartStyle>(
    (activeVelaConfig?.series?.style as ChartStyle) || chartTypeToChartStyle(settings.chartType)
  );

  const [canvasConfig, setCanvasConfig] = useState<DeepPartial<ChartConfig>>(() => {
    return activeVelaConfig ?? loadVelaCanvasConfig()?.config ?? {};
  });
  const [canvasExtras, setCanvasExtras] = useState<VelaCanvasExtras>(() => {
    const saved = loadVelaCanvasConfig();
    return (
      saved?.extras ?? {
        backgroundType: settings.backgroundType,
        backgroundGradientStop: settings.backgroundGradientStop,
        crosshairLineMode: (canvasConfig.crosshair?.color ? 'manual' : 'auto'),
        crosshairLabelBgMode: (canvasConfig.crosshair?.labelBackground ? 'manual' : 'auto'),
        crosshairTextMode: settings.crosshairTextColorEnabled ? 'manual' : 'auto',
        crosshairTextColorEnabled: settings.crosshairTextColorEnabled,
        crosshairTextColor: settings.crosshairTextColor,
        priceScalePosition: settings.priceScalePosition ?? 'right',
        scaleBorderVisible: settings.scaleBorderVisible ?? true,
        scaleBorderColor: settings.scaleBorderColor ?? '#262b3d',
        priceLabelDensity: settings.priceLabelDensity ?? 'normal',
        showPriceScaleCrosshairLabel: settings.showPriceScaleCrosshairLabel ?? true,
        showTimeScaleLabels: settings.showTimeScaleLabels ?? true,
        zoomMode: settings.zoomMode ?? 'last_candle',
        showTimeScaleCrosshairLabel: settings.showTimeScaleCrosshairLabel ?? true,
        showTimeScaleDayOfWeek: settings.showTimeScaleDayOfWeek ?? false,
        timezoneAdjustmentEnabled: settings.timezoneAdjustmentEnabled ?? false,
        brokerTimezoneMode: settings.brokerTimezoneMode ?? 'auto',
        brokerTimezoneLabel: settings.brokerTimezoneLabel ?? 'Europe/Athens',
        autoDetectedBrokerTimezone: settings.autoDetectedBrokerTimezone ?? 'Europe/Athens',
        userTimezoneLabel: settings.userTimezoneLabel ?? 'exchange',
        timeFormat: settings.timeFormat ?? '24h',
        activeChartBorderWidth: settings.activeChartBorderWidth ?? 1.5,
        activeChartBorderOpacity: settings.activeChartBorderOpacity ?? 25,
        activeChartBorderColor: settings.activeChartBorderColor ?? '#818cf8',
      }
    );
  });
  const initialCanvasConfigRef = useRef<DeepPartial<ChartConfig>>(
    activeVelaConfig ?? loadVelaCanvasConfig()?.config ?? {}
  );
  const initialCanvasExtrasRef = useRef<VelaCanvasExtras>(
    loadVelaCanvasConfig()?.extras ?? {
      backgroundType: settings.backgroundType,
      backgroundGradientStop: settings.backgroundGradientStop,
      crosshairLineMode: (canvasConfig.crosshair?.color ? 'manual' : 'auto'),
      crosshairLabelBgMode: (canvasConfig.crosshair?.labelBackground ? 'manual' : 'auto'),
      crosshairTextMode: settings.crosshairTextColorEnabled ? 'manual' : 'auto',
      crosshairTextColorEnabled: settings.crosshairTextColorEnabled,
      crosshairTextColor: settings.crosshairTextColor,
      priceScalePosition: settings.priceScalePosition ?? 'right',
      scaleBorderVisible: settings.scaleBorderVisible ?? true,
      scaleBorderColor: settings.scaleBorderColor ?? '#262b3d',
      priceLabelDensity: settings.priceLabelDensity ?? 'normal',
      showPriceScaleCrosshairLabel: settings.showPriceScaleCrosshairLabel ?? true,
      showTimeScaleLabels: settings.showTimeScaleLabels ?? true,
      showTimeScaleCrosshairLabel: settings.showTimeScaleCrosshairLabel ?? true,
      showTimeScaleDayOfWeek: settings.showTimeScaleDayOfWeek ?? false,
      timezoneAdjustmentEnabled: settings.timezoneAdjustmentEnabled ?? false,
      brokerTimezoneLabel: settings.brokerTimezoneLabel ?? 'Europe/Athens',
      userTimezoneLabel: settings.userTimezoneLabel ?? 'exchange',
      timeFormat: settings.timeFormat ?? '24h',
    }
  );
  const latestCanvasExtrasRef = useRef<VelaCanvasExtras>(canvasExtras);
  latestCanvasExtrasRef.current = canvasExtras;

  const prevIsOpenRef = useRef(false);

  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      sessionUploadedBgIdsRef.current = [];
      setBgMediaError(null);
      const currentSymbol = cloneHistoryValue(activeVelaConfig ?? loadVelaSymbolConfig() ?? {});
      setSymbolConfig(currentSymbol);
      initialSymbolConfigRef.current = cloneHistoryValue(currentSymbol);
      initialChartStyleRef.current = resolveVelaStyleToChartStyle(
        currentSymbol?.series?.style,
        chartTypeToChartStyle(settings.chartType)
      );

      const savedCanvas = loadVelaCanvasConfig();
      const currentCanvas = cloneHistoryValue(activeVelaConfig ?? savedCanvas?.config ?? {});
      const baseExtras: VelaCanvasExtras = cloneHistoryValue(savedCanvas?.extras ?? {
        backgroundType: settings.backgroundType,
        backgroundGradientStop: settings.backgroundGradientStop,
        crosshairLineMode: (currentCanvas.crosshair?.color ? 'manual' : 'auto'),
        crosshairLabelBgMode: (currentCanvas.crosshair?.labelBackground ? 'manual' : 'auto'),
        crosshairTextMode: settings.crosshairTextColorEnabled ? 'manual' : 'auto',
        crosshairTextColorEnabled: settings.crosshairTextColorEnabled,
        crosshairTextColor: settings.crosshairTextColor,
        priceScalePosition: settings.priceScalePosition ?? 'right',
        scaleBorderVisible: settings.scaleBorderVisible ?? true,
        scaleBorderColor: settings.scaleBorderColor ?? '#262b3d',
        priceLabelDensity: settings.priceLabelDensity ?? 'normal',
        showPriceScaleCrosshairLabel: settings.showPriceScaleCrosshairLabel ?? true,
        showTimeScaleLabels: settings.showTimeScaleLabels ?? true,
        zoomMode: settings.zoomMode ?? 'last_candle',
        showTimeScaleCrosshairLabel: settings.showTimeScaleCrosshairLabel ?? true,
        showTimeScaleDayOfWeek: settings.showTimeScaleDayOfWeek ?? false,
        timezoneAdjustmentEnabled: settings.timezoneAdjustmentEnabled ?? false,
        brokerTimezoneMode: settings.brokerTimezoneMode ?? 'auto',
        brokerTimezoneLabel: settings.brokerTimezoneLabel ?? 'Europe/Athens',
        autoDetectedBrokerTimezone: settings.autoDetectedBrokerTimezone ?? 'Europe/Athens',
        userTimezoneLabel: settings.userTimezoneLabel ?? 'exchange',
        timeFormat: settings.timeFormat ?? '24h',
        activeChartBorderWidth: settings.activeChartBorderWidth ?? 1.5,
        activeChartBorderOpacity: settings.activeChartBorderOpacity ?? 25,
        activeChartBorderColor: settings.activeChartBorderColor ?? '#818cf8',
      });
      // Single source of truth: prefer settings.background* over any stale localStorage extras
      const currentExtras: VelaCanvasExtras = {
        ...baseExtras,
        backgroundType: settings.backgroundType ?? baseExtras.backgroundType,
        backgroundGradientStop: settings.backgroundGradientStop ?? baseExtras.backgroundGradientStop,
        backgroundImageId:
          settings.backgroundImageId !== undefined
            ? settings.backgroundImageId
            : baseExtras.backgroundImageId,
        backgroundImageName:
          settings.backgroundImageName !== undefined
            ? settings.backgroundImageName
            : baseExtras.backgroundImageName,
        backgroundImageKind: settings.backgroundImageKind ?? baseExtras.backgroundImageKind,
        backgroundImageOpacity:
          settings.backgroundImageOpacity ?? baseExtras.backgroundImageOpacity,
        backgroundImageBlur: settings.backgroundImageBlur ?? baseExtras.backgroundImageBlur,
        backgroundImageTintColor:
          settings.backgroundImageTintColor ?? baseExtras.backgroundImageTintColor,
        backgroundImageTintOpacity:
          settings.backgroundImageTintOpacity ?? baseExtras.backgroundImageTintOpacity,
        backgroundImageUrl: '',
      };
      setCanvasConfig(currentCanvas);
      setCanvasExtras(currentExtras);
      latestCanvasExtrasRef.current = currentExtras;
      initialCanvasConfigRef.current = cloneHistoryValue(currentCanvas);
      initialCanvasExtrasRef.current = cloneHistoryValue(currentExtras);

      const initialSettingsClone = cloneHistoryValue({
        ...settings,
        chartType: chartStyleToChartType(initialChartStyleRef.current),
      });
      initialSettingsRef.current = initialSettingsClone;
      initialCaptureRef.current = cloneHistoryValue(captureSettings);
      latestDraftRef.current = cloneHistoryValue(initialSettingsClone);
      setDraft(cloneHistoryValue(initialSettingsClone));
      setDraftCapture(cloneHistoryValue(captureSettings));
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, settings, captureSettings, activeVelaConfig]);

  // Keep a live preview URL in sync with the IndexedDB background media ID
  useEffect(() => {
    if (!isOpen) return;
    const mediaId = draft.backgroundImageId || '';
    if (!mediaId) {
      setBgMediaPreviewUrl('');
      return;
    }
    const cached = getCachedCustomBackground(mediaId);
    if (cached) {
      setBgMediaPreviewUrl(cached.url);
      return;
    }
    let cancelled = false;
    void getCustomBackground(mediaId).then((loaded) => {
      if (!cancelled) {
        setBgMediaPreviewUrl(loaded?.url ?? '');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, draft.backgroundImageId]);

  // Floating Draggable Color Picker state
  const [activeColorField, setActiveColorField] = useState<{
    fieldKey: string;
    title: string;
    initialColor: string;
  } | null>(null);
  const [pickerPos, setPickerPos] = useState<{ x: number; y: number }>({ x: 80, y: 80 });
  const colorPickerPanelRef = useRef<HTMLDivElement>(null);
  const settingsDialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeColorField) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (colorPickerPanelRef.current && !colorPickerPanelRef.current.contains(e.target as Node)) {
        const target = e.target as HTMLElement;
        if (target.closest('[data-color-picker-button]')) return;
        setActiveColorField(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [activeColorField]);

  // Footer Preset Dropdown & Save state
  const [isPresetDropdownOpen, setIsPresetDropdownOpen] = useState(false);
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [savePresetName, setSavePresetName] = useState('');
  const [saveNameError, setSaveNameError] = useState('');
  const presetDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isPresetDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (presetDropdownRef.current && !presetDropdownRef.current.contains(e.target as Node)) {
        setIsPresetDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isPresetDropdownOpen]);

  if (!isOpen) return null;

  const updateSymbolConfig = (
    updater: (prev: DeepPartial<ChartConfig>) => DeepPartial<ChartConfig>,
    patch: DeepPartial<ChartConfig>,
    target: 'active' | 'all' = 'all'
  ) => {
    setSymbolConfig((prev) => updater(prev));
    onLiveVelaConfig?.(patch, target);
  };

  const updateCanvasConfig = (
    updater: (prev: DeepPartial<ChartConfig>) => DeepPartial<ChartConfig>,
    patch: DeepPartial<ChartConfig>,
    extraPatch?: Partial<VelaCanvasExtras>
  ) => {
    let nextExtras = latestCanvasExtrasRef.current;
    if (extraPatch) {
      nextExtras = { ...latestCanvasExtrasRef.current, ...extraPatch };
      latestCanvasExtrasRef.current = nextExtras;
      setCanvasExtras(nextExtras);
    }
    setCanvasConfig((prev) => updater(prev));
    onLiveVelaConfig?.(patch, 'all', nextExtras);
  };

  const applyCustomBgUpdate = (
    settingsPatch: Partial<ChartSettingsState>,
    extraPatch: Partial<VelaCanvasExtras>,
    layoutBackground?: string
  ) => {
    const nextDraft: ChartSettingsState = {
      ...latestDraftRef.current,
      ...settingsPatch,
    };
    latestDraftRef.current = nextDraft;
    setDraft(nextDraft);
    onApply(nextDraft, draftCapture);

    const nextExtras: VelaCanvasExtras = {
      ...latestCanvasExtrasRef.current,
      ...extraPatch,
    };
    latestCanvasExtrasRef.current = nextExtras;
    setCanvasExtras(nextExtras);

    const patch: DeepPartial<ChartConfig> =
      layoutBackground !== undefined ? { layout: { background: layoutBackground } } : {};
    if (layoutBackground !== undefined) {
      setCanvasConfig((prev) => ({
        ...prev,
        layout: { ...prev.layout, background: layoutBackground },
      }));
    }
    onLiveVelaConfig?.(patch, 'all', nextExtras);
  };

  const updateField = <K extends keyof ChartSettingsState>(
    key: K,
    value: ChartSettingsState[K]
  ) => {
    const next: ChartSettingsState = { ...latestDraftRef.current, [key]: value };
    latestDraftRef.current = next;
    setDraft(next);
    onApply(next, draftCapture);
  };

  const resolveColorByKey = (fieldKey: string): string => {
    if (fieldKey.startsWith('custom_')) {
      const k = fieldKey.replace('custom_', '') as keyof CustomPalette;
      return draft.customPalette[k] || DEFAULT_CUSTOM_PALETTE[k];
    }
    if (fieldKey === 'background') {
      return (canvasConfig.layout?.background as string) ?? draft.background ?? '#131722';
    }
    if (fieldKey === 'backgroundGradientStop') {
      return canvasExtras.backgroundGradientStop ?? draft.backgroundGradientStop ?? '#000000';
    }
    if (fieldKey === 'backgroundImageTintColor') {
      return draft.backgroundImageTintColor ?? '#000000';
    }
    if (fieldKey === 'canvasTextColor') {
      return (canvasConfig.layout?.textColor as string) ?? draft.canvasTextColor ?? '#b2b5be';
    }
    if (fieldKey === 'paneSeparatorColor') {
      return (canvasConfig.panes?.separatorColor as string) ?? draft.paneSeparatorColor ?? '#262b3d';
    }
    if (fieldKey === 'scaleBorderColor') {
      const liveBorder = canvasConfig.priceScale?.borderColor as string | undefined;
      const validLive = liveBorder && liveBorder !== 'rgba(0, 0, 0, 0)' ? liveBorder : undefined;
      const validExtra =
        canvasExtras.scaleBorderColor && canvasExtras.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
          ? canvasExtras.scaleBorderColor
          : undefined;
      const validDraft =
        draft.scaleBorderColor && draft.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
          ? draft.scaleBorderColor
          : undefined;
      return validLive || validExtra || validDraft || '#262b3d';
    }
    if (fieldKey === 'crosshairColor') {
      return (canvasConfig.crosshair?.color as string) ?? draft.crosshairColor ?? '#848e9c';
    }
    if (fieldKey === 'activeChartBorderColor') {
      return draft.activeChartBorderColor || '#818cf8';
    }
    if (fieldKey === 'crosshairLabelBgColor') {
      return (canvasConfig.crosshair?.labelBackground as string) ?? draft.crosshairLabelBgColor ?? '#363c4e';
    }
    if (fieldKey === 'crosshairTextColor') {
      return canvasExtras.crosshairTextColor ?? draft.crosshairTextColor ?? '#ffffff';
    }
    if (fieldKey === 'vertGridColor') {
      return (canvasConfig.grid?.vertLines?.color as string) ?? draft.vertGridColor ?? '#242832';
    }
    if (fieldKey === 'horizGridColor') {
      return (canvasConfig.grid?.horzLines?.color as string) ?? draft.horizGridColor ?? '#242832';
    }
    if (fieldKey === 'sessionBreakColor') {
      return canvasExtras.sessionBreakColor ?? draft.sessionBreakColor ?? '#363c4e';
    }
    if (fieldKey.startsWith('symbol_')) {
      const path = fieldKey.replace('symbol_', '');
      switch (path) {
        case 'candles_upColor': return symbolConfig.candles?.upColor ?? '#089981';
        case 'candles_downColor': return symbolConfig.candles?.downColor ?? '#F23645';
        case 'candles_borderUpColor': return symbolConfig.candles?.borderUpColor ?? '#089981';
        case 'candles_borderDownColor': return symbolConfig.candles?.borderDownColor ?? '#F23645';
        case 'candles_wickUpColor': return symbolConfig.candles?.wickUpColor ?? '#089981';
        case 'candles_wickDownColor': return symbolConfig.candles?.wickDownColor ?? '#F23645';
        case 'bars_upColor': return symbolConfig.bars?.upColor ?? '#089981';
        case 'bars_downColor': return symbolConfig.bars?.downColor ?? '#F23645';
        case 'line_color': return symbolConfig.line?.color ?? '#2962FF';
        case 'area_lineColor': return symbolConfig.area?.lineColor ?? '#2962FF';
        case 'area_topColor': return symbolConfig.area?.topColor ?? 'rgba(41, 98, 255, 0.28)';
        case 'area_bottomColor': return symbolConfig.area?.bottomColor ?? 'rgba(41, 98, 255, 0.05)';
        case 'baseline_topLineColor': return symbolConfig.baseline?.topLineColor ?? '#089981';
        case 'baseline_bottomLineColor': return symbolConfig.baseline?.bottomLineColor ?? '#F23645';
        case 'baseline_topFillColor': return symbolConfig.baseline?.topFillColor ?? 'rgba(8, 153, 129, 0.28)';
        case 'baseline_topFillColor2': return symbolConfig.baseline?.topFillColor2 ?? 'rgba(8, 153, 129, 0.05)';
        case 'baseline_bottomFillColor2': return symbolConfig.baseline?.bottomFillColor2 ?? 'rgba(242, 54, 69, 0.05)';
        case 'baseline_bottomFillColor': return symbolConfig.baseline?.bottomFillColor ?? 'rgba(242, 54, 69, 0.28)';
      }
    }
    const val = draft[fieldKey as keyof ChartSettingsState];
    return typeof val === 'string' && val ? val : '#ffffff';
  };

  const applyColorByKey = (fieldKey: string, nextColor: string) => {
    if (fieldKey.startsWith('custom_')) {
      const k = fieldKey.replace('custom_', '') as keyof CustomPalette;
      setDraft((prev) => {
        const next = {
          ...prev,
          customPalette: { ...prev.customPalette, [k]: nextColor },
        };
        appCtx?.previewTheme(next.uiThemeMode, next.customPalette);
        onApply(next, draftCapture);
        return next;
      });
      return;
    }
    if (fieldKey === 'background') {
      const currentBgType = latestDraftRef.current.backgroundType;
      const stop = latestDraftRef.current.backgroundGradientStop || '#1e222d';
      applyCustomBgUpdate(
        { background: nextColor },
        { backgroundType: currentBgType, backgroundGradientStop: stop },
        nextColor
      );
      return;
    }
    if (fieldKey === 'backgroundGradientStop') {
      applyCustomBgUpdate(
        { backgroundGradientStop: nextColor },
        { backgroundType: 'Gradient', backgroundGradientStop: nextColor },
        latestDraftRef.current.background
      );
      return;
    }
    if (fieldKey === 'backgroundImageTintColor') {
      applyCustomBgUpdate(
        { backgroundImageTintColor: nextColor },
        { backgroundImageTintColor: nextColor }
      );
      return;
    }
    if (fieldKey === 'canvasTextColor') {
      setDraft((prev) => ({ ...prev, canvasTextColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          layout: { ...prev.layout, textColor: nextColor },
        }),
        { layout: { textColor: nextColor } }
      );
      return;
    }
    if (fieldKey === 'paneSeparatorColor') {
      setDraft((prev) => ({ ...prev, paneSeparatorColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          panes: { ...prev.panes, separatorColor: nextColor },
        }),
        { panes: { separatorColor: nextColor } }
      );
      return;
    }
    if (fieldKey === 'crosshairColor') {
      setDraft((prev) => ({ ...prev, crosshairColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          crosshair: { ...prev.crosshair, color: nextColor },
        }),
        { crosshair: { color: nextColor } },
        { crosshairLineMode: 'manual' }
      );
      return;
    }
    if (fieldKey === 'activeChartBorderColor') {
      setDraft((prev) => ({ ...prev, activeChartBorderColor: nextColor }));
      updateField('activeChartBorderColor', nextColor);
      updateCanvasConfig((prev) => prev, {}, { activeChartBorderColor: nextColor });
      return;
    }
    if (fieldKey === 'crosshairLabelBgColor') {
      setDraft((prev) => ({ ...prev, crosshairLabelBgColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          crosshair: { ...prev.crosshair, labelBackground: nextColor },
        }),
        { crosshair: { labelBackground: nextColor } },
        { crosshairLabelBgMode: 'manual' }
      );
      return;
    }
    if (fieldKey === 'crosshairTextColor') {
      setDraft((prev) => ({ ...prev, crosshairTextColor: nextColor }));
      updateCanvasConfig(
        (prev) => prev,
        {},
        {
          crosshairTextMode: 'manual',
          crosshairTextColorEnabled: true,
          crosshairTextColor: nextColor,
        }
      );
      return;
    }
    if (fieldKey === 'sessionBreakColor') {
      setDraft((prev) => ({ ...prev, sessionBreakColor: nextColor }));
      updateCanvasConfig((prev) => prev, {}, { sessionBreakColor: nextColor });
      return;
    }
    if (fieldKey === 'vertGridColor') {
      setDraft((prev) => ({ ...prev, vertGridColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          grid: {
            ...prev.grid,
            vertLines: { ...prev.grid?.vertLines, color: nextColor },
          },
        }),
        { grid: { vertLines: { color: nextColor } } }
      );
      return;
    }
    if (fieldKey === 'horizGridColor') {
      setDraft((prev) => ({ ...prev, horizGridColor: nextColor }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          grid: {
            ...prev.grid,
            horzLines: { ...prev.grid?.horzLines, color: nextColor },
          },
        }),
        { grid: { horzLines: { color: nextColor } } }
      );
      return;
    }
    if (fieldKey === 'scaleBorderColor') {
      setDraft((prev) => ({ ...prev, scaleBorderColor: nextColor, scaleBorderVisible: true }));
      updateCanvasConfig(
        (prev) => ({
          ...prev,
          priceScale: { ...prev.priceScale, borderColor: nextColor },
        }),
        { priceScale: { borderColor: nextColor } },
        { scaleBorderColor: nextColor, scaleBorderVisible: true, scaleBorderColorManual: true }
      );
      return;
    }
    if (fieldKey.startsWith('symbol_')) {
      const path = fieldKey.replace('symbol_', '');
      switch (path) {
        case 'candles_upColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, upColor: nextColor } }),
            { candles: { upColor: nextColor } }
          );
          setDraft((prev) => ({ ...prev, bullColor: nextColor }));
          break;
        case 'candles_downColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, downColor: nextColor } }),
            { candles: { downColor: nextColor } }
          );
          setDraft((prev) => ({ ...prev, bearColor: nextColor }));
          break;
        case 'candles_borderUpColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, borderUpColor: nextColor } }),
            { candles: { borderUpColor: nextColor } }
          );
          break;
        case 'candles_borderDownColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, borderDownColor: nextColor } }),
            { candles: { borderDownColor: nextColor } }
          );
          break;
        case 'candles_wickUpColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, wickUpColor: nextColor } }),
            { candles: { wickUpColor: nextColor } }
          );
          break;
        case 'candles_wickDownColor':
          updateSymbolConfig(
            (s) => ({ ...s, candles: { ...s.candles, wickDownColor: nextColor } }),
            { candles: { wickDownColor: nextColor } }
          );
          break;
        case 'bars_upColor':
          updateSymbolConfig(
            (s) => ({ ...s, bars: { ...s.bars, upColor: nextColor } }),
            { bars: { upColor: nextColor } }
          );
          break;
        case 'bars_downColor':
          updateSymbolConfig(
            (s) => ({ ...s, bars: { ...s.bars, downColor: nextColor } }),
            { bars: { downColor: nextColor } }
          );
          break;
        case 'line_color':
          updateSymbolConfig(
            (s) => ({ ...s, line: { ...s.line, color: nextColor } }),
            { line: { color: nextColor } }
          );
          break;
        case 'area_lineColor':
          updateSymbolConfig(
            (s) => ({ ...s, area: { ...s.area, lineColor: nextColor } }),
            { area: { lineColor: nextColor } }
          );
          break;
        case 'area_topColor':
          updateSymbolConfig(
            (s) => ({ ...s, area: { ...s.area, topColor: nextColor } }),
            { area: { topColor: nextColor } }
          );
          break;
        case 'area_bottomColor':
          updateSymbolConfig(
            (s) => ({ ...s, area: { ...s.area, bottomColor: nextColor } }),
            { area: { bottomColor: nextColor } }
          );
          break;
        case 'baseline_topLineColor':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, topLineColor: nextColor } }),
            { baseline: { topLineColor: nextColor } }
          );
          break;
        case 'baseline_bottomLineColor':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, bottomLineColor: nextColor } }),
            { baseline: { bottomLineColor: nextColor } }
          );
          break;
        case 'baseline_topFillColor':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, topFillColor: nextColor } }),
            { baseline: { topFillColor: nextColor } }
          );
          break;
        case 'baseline_topFillColor2':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, topFillColor2: nextColor } }),
            { baseline: { topFillColor2: nextColor } }
          );
          break;
        case 'baseline_bottomFillColor2':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, bottomFillColor2: nextColor } }),
            { baseline: { bottomFillColor2: nextColor } }
          );
          break;
        case 'baseline_bottomFillColor':
          updateSymbolConfig(
            (s) => ({ ...s, baseline: { ...s.baseline, bottomFillColor: nextColor } }),
            { baseline: { bottomFillColor: nextColor } }
          );
          break;
      }
      return;
    }
    updateField(fieldKey as keyof ChartSettingsState, nextColor as never);
  };

  const handleToggleColorField = (info: { fieldKey: string; title: string } | null) => {
    if (!info) {
      setActiveColorField(null);
      return;
    }
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const pickerW = 580;
    const pickerH = 440;
    const gap = 14;
    const margin = 12;
    const rect = settingsDialogRef.current?.getBoundingClientRect();
    let rawX = 24;
    let rawY = 48;
    if (rect) {
      if (screenW - rect.right >= pickerW + gap + margin) {
        // Place outside right edge, aligned with dialog top
        rawX = rect.right + gap;
        rawY = rect.top;
      } else if (rect.left >= pickerW + gap + margin) {
        // Place outside left edge, aligned with dialog top
        rawX = rect.left - pickerW - gap;
        rawY = rect.top;
      } else {
        // Fallback inside upper-left corner when viewport has no room outside
        rawX = rect.left + 16;
        rawY = rect.top + 16;
      }
    }
    const initialX = Math.max(margin, Math.min(screenW - pickerW - margin, Math.round(rawX)));
    const initialY = Math.max(margin, Math.min(screenH - pickerH - margin, Math.round(rawY)));

    setPickerPos({ x: initialX, y: initialY });
    setActiveColorField({
      fieldKey: info.fieldKey,
      title: info.title,
      initialColor: resolveColorByKey(info.fieldKey),
    });
  };

  const handleCloseColorPicker = () => {
    setActiveColorField(null);
  };

  const handlePickerDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = pickerPos.x;
    const origY = pickerPos.y;

    const handleMove = (mv: MouseEvent) => {
      setPickerPos({
        x: Math.max(8, Math.min(window.innerWidth - 320, origX + (mv.clientX - startX))),
        y: Math.max(8, Math.min(window.innerHeight - 120, origY + (mv.clientY - startY))),
      });
    };

    const handleUp = () => {
      document.removeEventListener('mousemove', handleMove);
      document.removeEventListener('mouseup', handleUp);
    };

    document.addEventListener('mousemove', handleMove);
    document.addEventListener('mouseup', handleUp);
  };

  const handleCancel = () => {
    const initialBgId = initialSettingsRef.current.backgroundImageId || '';
    for (const tempId of sessionUploadedBgIdsRef.current) {
      if (tempId && tempId !== initialBgId) {
        void deleteCustomBackground(tempId);
      }
    }
    sessionUploadedBgIdsRef.current = [];
    latestDraftRef.current = cloneHistoryValue(initialSettingsRef.current);
    latestCanvasExtrasRef.current = cloneHistoryValue(initialCanvasExtrasRef.current);

    const rollbackConfig = {
      ...initialSymbolConfigRef.current,
      ...initialCanvasConfigRef.current,
    };
    onLiveVelaConfig?.(rollbackConfig, 'all', initialCanvasExtrasRef.current);
    onLiveChartStyle?.(initialChartStyleRef.current);
    appCtx?.revertThemePreview();
    onApply(initialSettingsRef.current, initialCaptureRef.current);
    onClose();
  };

  const handleOk = () => {
    const finalDraftSnapshot = latestDraftRef.current;
    const mergedCanvasExtras: VelaCanvasExtras = {
      ...latestCanvasExtrasRef.current,
      backgroundType: finalDraftSnapshot.backgroundType,
      backgroundGradientStop: finalDraftSnapshot.backgroundGradientStop,
      backgroundImageId: finalDraftSnapshot.backgroundImageId ?? '',
      backgroundImageName: finalDraftSnapshot.backgroundImageName ?? '',
      backgroundImageKind: finalDraftSnapshot.backgroundImageKind ?? 'image',
      backgroundImageOpacity: finalDraftSnapshot.backgroundImageOpacity ?? 100,
      backgroundImageBlur: finalDraftSnapshot.backgroundImageBlur ?? 0,
      backgroundImageTintColor: finalDraftSnapshot.backgroundImageTintColor ?? '#000000',
      backgroundImageTintOpacity: finalDraftSnapshot.backgroundImageTintOpacity ?? 0,
      backgroundImageUrl: undefined,
      activeChartBorderWidth: finalDraftSnapshot.activeChartBorderWidth,
      activeChartBorderOpacity: finalDraftSnapshot.activeChartBorderOpacity,
      activeChartBorderColor: finalDraftSnapshot.activeChartBorderColor,
    };
    saveVelaSymbolConfig(symbolConfig);
    saveVelaCanvasConfig(canvasConfig, mergedCanvasExtras);

    const afterChartStyle = resolveVelaStyleToChartStyle(
      symbolConfig.series?.style,
      chartTypeToChartStyle(finalDraftSnapshot.chartType)
    );
    const finalizedDraft: ChartSettingsState = {
      ...finalDraftSnapshot,
      backgroundImageUrl: '',
      chartType: chartStyleToChartType(afterChartStyle),
    };

    sessionUploadedBgIdsRef.current = [];
    void pruneCustomBackgrounds(
      finalizedDraft.backgroundType === 'Custom Image'
        ? (finalizedDraft.backgroundImageId || null)
        : null
    );

    onApply(finalizedDraft, draftCapture);
    if (appCtx) {
      if (finalizedDraft.uiThemeMode === 'custom') {
        void appCtx.setCustomThemePalette(finalizedDraft.customPalette);
      }
      if (finalizedDraft.uiThemeMode !== appCtx.themeMode) {
        void appCtx.setThemeMode(finalizedDraft.uiThemeMode);
      }
      if (
        typeof finalizedDraft.syncChartBackgroundWithTheme === 'boolean' &&
        finalizedDraft.syncChartBackgroundWithTheme !== appCtx.syncChartBackgroundWithTheme
      ) {
        void appCtx.setSyncChartBackgroundWithTheme(finalizedDraft.syncChartBackgroundWithTheme);
      }
    }
    onCommit?.({
      before: {
        chartSettings: cloneHistoryValue(initialSettingsRef.current),
        chartStyle: initialChartStyleRef.current,
        symbolConfig: cloneHistoryValue(initialSymbolConfigRef.current),
        canvasConfig: cloneHistoryValue(initialCanvasConfigRef.current),
        canvasExtras: cloneHistoryValue(initialCanvasExtrasRef.current),
      },
      after: {
        chartSettings: cloneHistoryValue(finalizedDraft),
        chartStyle: afterChartStyle,
        symbolConfig: cloneHistoryValue(symbolConfig),
        canvasConfig: cloneHistoryValue(canvasConfig),
        canvasExtras: cloneHistoryValue(mergedCanvasExtras),
      },
    });
    onClose();
  };

  const handleReset = () => {
    setDraft(DEFAULT_CHART_SETTINGS);
    const defaultSymbolReset: DeepPartial<ChartConfig> = {
      candles: {
        bodyVisible: true,
        upColor: '#089981',
        downColor: '#F23645',
        borderVisible: true,
        borderUpColor: '#089981',
        borderDownColor: '#F23645',
        wickVisible: true,
        wickUpColor: '#089981',
        wickDownColor: '#F23645',
      },
      bars: {
        upColor: '#089981',
        downColor: '#F23645',
      },
      line: {
        color: '#2962FF',
        width: 2,
      },
      area: {
        lineColor: '#2962FF',
        width: 2,
        topColor: 'rgba(41, 98, 255, 0.28)',
        bottomColor: 'rgba(41, 98, 255, 0.05)',
      },
      baseline: {
        topLineColor: '#089981',
        bottomLineColor: '#F23645',
        topFillColor: 'rgba(8, 153, 129, 0.28)',
        topFillColor2: 'rgba(8, 153, 129, 0.05)',
        bottomFillColor2: 'rgba(242, 54, 69, 0.05)',
        bottomFillColor: 'rgba(242, 54, 69, 0.28)',
        baselineLevel: 50,
        width: 2,
      },
      series: {
        style: 'candles',
        baseline: null,
        spacing: 1,
      },
    };
    setSymbolConfig(defaultSymbolReset);
    onLiveVelaConfig?.(defaultSymbolReset, 'all');
    onLiveChartStyle?.('candles');
  };

  const handleApplyPreset = (presetKey: string) => {
    setIsPresetDropdownOpen(false);
    const builtIn = BUILTIN_PRESETS[presetKey];
    if (builtIn) {
      setDraft((prev) => {
        const next = { ...prev, ...builtIn.values, activePresetKey: presetKey };
        onApply(next, draftCapture);
        return next;
      });
      return;
    }
    const custom = customPresets[presetKey];
    if (custom) {
      const next = { ...custom, activePresetKey: presetKey };
      setDraft(next);
      onApply(next, draftCapture);
    }
  };

  const handleSavePreset = () => {
    const name = savePresetName.trim();
    if (!name) {
      setSaveNameError('Enter a name.');
      return;
    }
    if (BUILTIN_PRESETS[name.toLowerCase()]) {
      setSaveNameError('Cannot overwrite built-in preset.');
      return;
    }
    onUpdateCustomPresets({ ...customPresets, [name]: { ...draft, activePresetKey: name } });
    setDraft((prev) => ({ ...prev, activePresetKey: name }));
    setSavePresetName('');
    setSaveNameError('');
    setIsSavingPreset(false);
  };

  const activePresetLabel =
    BUILTIN_PRESETS[draft.activePresetKey]?.label ??
    (customPresets[draft.activePresetKey] ? draft.activePresetKey : 'Templates');

  const customPresetNames = Object.keys(customPresets);

  return (
    <div
      className="fixed top-8 inset-x-0 bottom-0 z-50 flex items-center justify-center bg-transparent font-sans p-4 overflow-hidden"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isWindowMode) {
          handleOk();
        }
      }}
    >
      <div
        className="relative flex-shrink-0"
        style={{
          transform: `translate(${windowOffset.x}px, ${windowOffset.y}px)`,
        }}
      >
        <div
          ref={settingsDialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          style={{
            width: `${windowSize.width}px`,
            height: `${windowSize.height}px`,
            maxWidth: '96vw',
            maxHeight: 'calc(100vh - 56px)',
          }}
          className="relative bg-modal-bg border border-border-def rounded-xl shadow-2xl overflow-hidden flex flex-col"
        >
          {/* Modal Header matching Vela uppercase style (draggable in Window Mode) */}
          <div
            onPointerDown={(e) => {
              if (!isWindowMode) return;
              if ((e.target as HTMLElement).closest('button, input')) return;
              dragStateRef.current = {
                kind: 'move',
                startX: e.clientX,
                startY: e.clientY,
                origX: windowOffset.x,
                origY: windowOffset.y,
                origW: windowSize.width,
                origH: windowSize.height,
              };
            }}
            className={`flex items-center justify-between gap-3 px-5 py-3 border-b border-border-sub shrink-0 ${
              isWindowMode ? 'cursor-move select-none' : ''
            }`}
          >
            <h2 className="text-sm font-semibold text-txt-primary tracking-wide uppercase shrink-0">
              Settings
            </h2>

            {/* Settings Search */}
            <div ref={searchContainerRef} className="relative flex-1 max-w-[280px]">
              <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={settingsSearch}
                onFocus={() => setIsSearchOpen(true)}
                onChange={(e) => {
                  setSettingsSearch(e.target.value);
                  setIsSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSettingsSearch('');
                    setIsSearchOpen(false);
                  }
                }}
                placeholder="Search settings..."
                className="w-full h-7 bg-surface border border-border-def focus:border-accent rounded-lg pl-8 pr-7 text-[11.5px] text-txt-primary placeholder-txt-muted outline-none transition-colors"
              />
              {settingsSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsSearch('');
                    setIsSearchOpen(false);
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-txt-muted hover:text-txt-primary cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}

              {isSearchOpen && settingsSearch.trim() && (
                <div className="absolute left-0 right-0 top-full mt-1.5 max-h-64 overflow-y-auto fx-thin-scrollbar rounded-xl bg-modal-bg border border-border-def shadow-2xl py-1 z-[100]">
                  {searchResults.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11px] text-txt-muted">
                      No matching settings found
                    </div>
                  ) : (
                    searchResults.map((entry, idx) => (
                      <button
                        key={`${entry.tab}-${entry.label}-${idx}`}
                        type="button"
                        onClick={() => {
                          setActiveTab(entry.tab);
                          setActiveColorField(null);
                          setSettingsSearch('');
                          setIsSearchOpen(false);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-surface-hover flex items-center justify-between gap-2 cursor-pointer transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-semibold text-txt-primary truncate">
                            {entry.label}
                          </div>
                          <div className="text-[10px] text-txt-muted truncate">
                            {entry.section}
                          </div>
                        </div>
                        <span className="px-1.5 py-0.5 rounded bg-surface-elevated border border-border-sub text-[9.5px] font-semibold text-txt-secondary shrink-0">
                          {entry.tabLabel}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsWindowMode((prev) => !prev);
                }}
                title={isWindowMode ? 'Disable movable / resizable window' : 'Enable movable & resizable window'}
                className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
                  isWindowMode
                    ? 'bg-accent text-txt-inverse'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                <Move className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleCancel}
                className="text-txt-muted hover:text-txt-primary transition-colors duration-150 p-1.5 hover:bg-surface-hover rounded-lg cursor-pointer"
                title="Cancel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Modal Body */}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Left Sidebar (scrollable so all tabs stay reachable) */}
            <div className="w-44 bg-surface border-r border-border-sub py-2 flex flex-col gap-0.5 select-none shrink-0 overflow-y-auto min-h-0 fx-thin-scrollbar">
              {TABS.map(({ id, label, Icon }) => {
                const isSelected = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setActiveTab(id);
                      setActiveColorField(null);
                    }}
                    className={`flex items-center px-4 py-2 text-xs font-semibold text-left transition-all cursor-pointer shrink-0 ${
                      isSelected
                        ? 'bg-modal-bg text-txt-primary border-l-2 border-accent'
                        : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover border-l-2 border-transparent'
                    }`}
                  >
                    <Icon className="w-4 h-4 mr-2.5 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Right Content Pane */}
            <div className="flex-1 min-h-0 p-6 overflow-y-auto fx-thin-scrollbar bg-modal-bg text-xs text-txt-secondary">
              {activeTab === 'General' && (
                <div className="flex flex-col gap-3 select-none">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Animation
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.animateZoom ?? true}
                        onChange={(e) => updateField('animateZoom', e.target.checked)}
                        label="Animate zoom"
                      />
                      <Tooltip text="Glide the chart to each zoom step instead of jumping">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.panMomentum ?? true}
                        onChange={(e) => updateField('panMomentum', e.target.checked)}
                        label="Pan momentum"
                      />
                      <Tooltip text="Keep gliding briefly after a drag release, and ease scroll-to-latest and keyboard pans">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.animatePriceScale ?? true}
                        onChange={(e) => updateField('animatePriceScale', e.target.checked)}
                        label="Animate price scale"
                      />
                      <Tooltip text="Glide the price scale to its new range while zooming or panning">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.animatePriceChanges ?? false}
                        onChange={(e) => updateField('animatePriceChanges', e.target.checked)}
                        label="Animate price changes"
                      />
                      <Tooltip text="Glide the live bar to each new price instead of snapping">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.revealOnLoad ?? false}
                        onChange={(e) => updateField('revealOnLoad', e.target.checked)}
                        label="Reveal on load"
                      />
                      <Tooltip text="Draw the candles in when a chart first loads. Takes effect on the next load">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Watermark
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display a subtle watermark overlay indicating bar replay mode during simulated sessions">
                      <VelaCheckbox
                        checked={draft.replayWatermark ?? true}
                        onChange={(e) => updateField('replayWatermark', e.target.checked)}
                        label="Replay watermark"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the ticker symbol and current timeframe in large faint text on the chart canvas">
                      <VelaCheckbox
                        checked={Boolean(draft.symbolWatermark ?? draft.showWatermark)}
                        onChange={(e) => {
                          const val = e.target.checked;
                          setDraft((prev) => {
                            const next = { ...prev, symbolWatermark: val, showWatermark: val };
                            onApply(next, draftCapture);
                            return next;
                          });
                        }}
                        label="Symbol watermark"
                      />
                    </Tooltip>
                    <ColorPickerButton
                      color={draft.watermarkColor}
                      disabled={!Boolean(draft.symbolWatermark ?? draft.showWatermark)}
                      title="Watermark Color & Opacity"
                      fieldKey="watermarkColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Controls
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={Boolean(draft.autoHideCornerControls)}
                        onChange={(e) => updateField('autoHideCornerControls', e.target.checked)}
                        label="Auto-hide fullscreen & pane controls"
                      />
                      <Tooltip text="Hide the chart fullscreen and indicator pane maximize buttons until you hover near the corner">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <VelaCheckbox
                        checked={draft.autoHideResetViewButton ?? true}
                        onChange={(e) => updateField('autoHideResetViewButton', e.target.checked)}
                        label="Auto-hide reset view controls"
                      />
                      <Tooltip text="Hide the bottom zoom, pan, and reset view pill until you hover near the bottom edge of the chart">
                        <span className="cursor-help text-txt-muted hover:text-txt-primary">
                          <Info className="w-3.5 h-3.5" />
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Interaction
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Choose whether mouse-wheel zooming keeps the last visible candle stationary or zooms around the cursor (hold Ctrl/Cmd to zoom at cursor)">
                      <span>Scroll Zoom Mode</span>
                    </Tooltip>
                    <Select
                      value={canvasExtras.zoomMode ?? draft.zoomMode ?? 'last_candle'}
                      onChange={(val) => {
                        const mode = val as 'last_candle' | 'cursor';
                        updateField('zoomMode', mode);
                        updateCanvasConfig((prev) => prev, {}, { zoomMode: mode });
                      }}
                      options={[
                        { value: 'last_candle', label: 'Anchor Last Candle' },
                        { value: 'cursor', label: 'Zoom at Cursor' },
                      ]}
                      className="w-40"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'Theme' && (
                <div className="flex flex-col gap-5 select-none">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-txt-primary">
                        Application UI Theme
                      </h3>
                      <p className="text-[11px] text-txt-muted mt-0.5">
                        Select a built-in interface theme or customize semantic UI colors.
                      </p>
                    </div>
                    {draft.uiThemeMode !== 'custom' && (
                      <button
                        type="button"
                        onClick={() => {
                          updateField('uiThemeMode', 'custom');
                          appCtx?.previewTheme('custom', draft.customPalette);
                        }}
                        className="px-3 py-1.5 text-xs font-semibold text-accent border border-accent/40 hover:bg-accent/15 rounded-lg flex items-center gap-1.5 cursor-pointer transition-all flex-shrink-0 shadow-xs"
                      >
                        <Paintbrush className="w-3.5 h-3.5" />
                        <span>Edit Theme</span>
                      </button>
                    )}
                  </div>

                  {/* Theme Option Cards */}
                  <div className="grid grid-cols-2 gap-3">
                    {THEME_CARDS.map((card) => {
                      const isSelected = draft.uiThemeMode === card.id;
                      const previewBg =
                        card.id === 'custom' ? draft.customPalette.bgApp : card.previewBg;
                      const previewCard =
                        card.id === 'custom' ? draft.customPalette.bgSurface : card.previewCard;
                      const previewAccent =
                        card.id === 'custom' ? draft.customPalette.accentPrimary : card.previewAccent;
                      const previewText =
                        card.id === 'custom' ? draft.customPalette.textPrimary : card.previewText;

                      return (
                        <div
                          key={card.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            if (draft.syncChartBackgroundWithTheme) {
                              updateCanvasConfig(
                                (cPrev) => ({
                                  ...cPrev,
                                  layout: { ...cPrev.layout, background: previewBg },
                                }),
                                { layout: { background: previewBg } },
                                { backgroundType: 'Solid' }
                              );
                            }
                            setDraft((prev) => {
                              const next = {
                                ...prev,
                                uiThemeMode: card.id,
                                ...(prev.syncChartBackgroundWithTheme
                                  ? { background: previewBg, backgroundType: 'Solid' as const }
                                  : {}),
                              };
                              appCtx?.previewTheme(
                                card.id,
                                card.id === 'custom' ? next.customPalette : undefined
                              );
                              onApply(next, draftCapture);
                              return next;
                            });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              updateField('uiThemeMode', card.id);
                              appCtx?.previewTheme(
                                card.id,
                                card.id === 'custom' ? draft.customPalette : undefined
                              );
                            }
                          }}
                          className={`p-3 rounded-xl border transition-all cursor-pointer flex flex-col justify-between ${
                            isSelected
                              ? 'border-accent bg-accent-muted/35 shadow-sm'
                              : 'border-border-def bg-surface hover:border-border-focus'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-bold text-txt-primary">{card.name}</span>
                            {isSelected && (
                              <span className="w-4 h-4 rounded-full bg-accent text-txt-inverse flex items-center justify-center">
                                <Check className="w-3 h-3 stroke-[3]" />
                              </span>
                            )}
                          </div>

                          <div
                            className="w-full h-5 rounded-md border border-border-def flex overflow-hidden shadow-inner mb-2"
                            style={{ backgroundColor: previewBg }}
                          >
                            <div
                              className="w-1/3 h-full border-r border-border-sub"
                              style={{ backgroundColor: previewCard }}
                            />
                            <div className="w-1/3 h-full border-r border-border-sub flex items-center justify-center">
                              <div
                                className="w-2.5 h-2.5 rounded-full"
                                style={{ backgroundColor: previewAccent }}
                              />
                            </div>
                            <div
                              className="w-1/3 h-full flex items-center justify-center font-bold text-[9px]"
                              style={{ color: previewText }}
                            >
                              Aa
                            </div>
                          </div>

                          <span className="text-[10.5px] text-txt-muted leading-tight">
                            {card.desc}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Sync Chart Background Switch */}
                  <div className="mt-1 pt-4 border-t border-border-sub flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-txt-primary text-xs">
                        Sync Chart Background with Theme
                      </div>
                      <p className="text-[11px] text-txt-muted mt-0.5">
                        Automatically update the chart canvas background to match the selected
                        theme.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draft.syncChartBackgroundWithTheme}
                      onClick={() =>
                        updateField(
                          'syncChartBackgroundWithTheme',
                          !draft.syncChartBackgroundWithTheme
                        )
                      }
                      className={`w-9 h-5 rounded-full relative cursor-pointer transition-colors ${
                        draft.syncChartBackgroundWithTheme
                          ? 'bg-accent'
                          : 'bg-surface-elevated border border-border-def'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                          draft.syncChartBackgroundWithTheme
                            ? 'translate-x-4'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Custom Theme Palette Grid (visible when Custom active) */}
                  {draft.uiThemeMode === 'custom' && (
                    <div className="mt-1 pt-4 border-t border-border-sub flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <h4 className="text-xs font-semibold text-txt-primary">
                            Custom Theme Palette
                          </h4>
                          <p className="text-[11px] text-txt-muted">
                            Configure base semantic colors using the floating color picker.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateField('customPalette', DEFAULT_CUSTOM_PALETTE)}
                          className="px-2.5 py-1 text-[11px] font-medium text-txt-secondary bg-surface-elevated hover:bg-surface-hover rounded-md border border-border-sub flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Reset</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        {CUSTOM_PALETTE_FIELDS.map(({ key, label }) => (
                          <div
                            key={key}
                            className="flex items-center justify-between bg-surface px-3 py-2 rounded-lg border border-border-sub"
                          >
                            <span className="text-[11px] text-txt-secondary font-medium">
                              {label}
                            </span>
                            <ColorPickerButton
                              color={draft.customPalette[key]}
                              title={label}
                              fieldKey={`custom_${key}`}
                              activeKey={activeColorField?.fieldKey ?? null}
                              onToggle={handleToggleColorField}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'Symbol' && (
                <div className="flex flex-col gap-5">
                  {(() => {
                    const currentStyle: ChartStyle =
                      symbolConfig.series?.style === 'heikinashi'
                        ? 'heikin_ashi'
                        : ((symbolConfig.series?.style as ChartStyle) || chartTypeToChartStyle(draft.chartType));
                    const currentChartType = chartStyleToChartType(currentStyle);

                    return (
                      <>
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="font-semibold text-txt-primary">Chart Type</span>
                            <p className="text-[11px] text-txt-muted mt-0.5">
                              Select chart rendering presentation style.
                            </p>
                          </div>
                          <Select
                            value={currentChartType}
                            onChange={(val) => {
                              const nextVal = val as ChartSettingsChartType;
                              const nextStyle = chartTypeToChartStyle(nextVal);
                              const velaStyle = VELA_PRICE_STYLE_MAP[nextStyle] ?? 'candles';
                              const isBaseline = nextVal === 'baseline';
                              setDraft((prev) => ({ ...prev, chartType: nextVal }));
                              updateSymbolConfig(
                                (prev) => ({
                                  ...prev,
                                  series: {
                                    ...prev.series,
                                    style: velaStyle,
                                    ...(isBaseline ? { baseline: null } : {}),
                                  },
                                }),
                                { series: { style: velaStyle, ...(isBaseline ? { baseline: null } : {}) } },
                                'active'
                              );
                              onLiveChartStyle?.(nextStyle);
                            }}
                            options={[
                              { value: 'candlestick', label: 'Candlesticks' },
                              { value: 'bars', label: 'Bars' },
                              { value: 'line', label: 'Line' },
                              { value: 'area', label: 'Area' },
                              { value: 'baseline', label: 'Baseline' },
                              { value: 'heikin_ashi', label: 'Heikin Ashi' },
                            ]}
                            className="w-40"
                          />
                        </div>

                        {/* Candlesticks & Heikin Ashi */}
                        {(currentChartType === 'candlestick' || currentChartType === 'heikin_ashi') && (
                          <>
                            <div className="border-t border-border-sub my-1" />
                            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                              Candles
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Fill color for bullish and bearish candle bodies">
                                <VelaCheckbox
                                  checked={symbolConfig.candles?.bodyVisible ?? true}
                                  onChange={(e) =>
                                    updateSymbolConfig(
                                      (prev) => ({
                                        ...prev,
                                        candles: { ...prev.candles, bodyVisible: e.target.checked },
                                      }),
                                      { candles: { bodyVisible: e.target.checked } }
                                    )
                                  }
                                  label="Body Fill"
                                />
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <ColorPickerButton
                                  color={symbolConfig.candles?.upColor ?? '#089981'}
                                  disabled={!(symbolConfig.candles?.bodyVisible ?? true)}
                                  title="Bullish Body Color"
                                  fieldKey="symbol_candles_upColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                                <ColorPickerButton
                                  color={symbolConfig.candles?.downColor ?? '#F23645'}
                                  disabled={!(symbolConfig.candles?.bodyVisible ?? true)}
                                  title="Bearish Body Color"
                                  fieldKey="symbol_candles_downColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Border color outlining candle bodies">
                                <VelaCheckbox
                                  checked={symbolConfig.candles?.borderVisible ?? true}
                                  onChange={(e) =>
                                    updateSymbolConfig(
                                      (prev) => ({
                                        ...prev,
                                        candles: { ...prev.candles, borderVisible: e.target.checked },
                                      }),
                                      { candles: { borderVisible: e.target.checked } }
                                    )
                                  }
                                  label="Borders"
                                />
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <ColorPickerButton
                                  color={symbolConfig.candles?.borderUpColor ?? '#089981'}
                                  disabled={!(symbolConfig.candles?.borderVisible ?? true)}
                                  title="Bullish Border Color"
                                  fieldKey="symbol_candles_borderUpColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                                <ColorPickerButton
                                  color={symbolConfig.candles?.borderDownColor ?? '#F23645'}
                                  disabled={!(symbolConfig.candles?.borderVisible ?? true)}
                                  title="Bearish Border Color"
                                  fieldKey="symbol_candles_borderDownColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Color of high and low candle wick lines">
                                <VelaCheckbox
                                  checked={symbolConfig.candles?.wickVisible ?? true}
                                  onChange={(e) =>
                                    updateSymbolConfig(
                                      (prev) => ({
                                        ...prev,
                                        candles: { ...prev.candles, wickVisible: e.target.checked },
                                      }),
                                      { candles: { wickVisible: e.target.checked } }
                                    )
                                  }
                                  label="Wick"
                                />
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <ColorPickerButton
                                  color={symbolConfig.candles?.wickUpColor ?? '#089981'}
                                  disabled={!(symbolConfig.candles?.wickVisible ?? true)}
                                  title="Bullish Wick Color"
                                  fieldKey="symbol_candles_wickUpColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                                <ColorPickerButton
                                  color={symbolConfig.candles?.wickDownColor ?? '#F23645'}
                                  disabled={!(symbolConfig.candles?.wickVisible ?? true)}
                                  title="Bearish Wick Color"
                                  fieldKey="symbol_candles_wickDownColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gap spacing between consecutive candle bars">
                                <span>Spacing</span>
                              </Tooltip>
                              <NumberInput
                                min={0.1}
                                max={10}
                                step={0.1}
                                value={symbolConfig.series?.spacing ?? 1}
                                onChange={(val) => {
                                  updateSymbolConfig(
                                    (prev) => ({
                                      ...prev,
                                      series: { ...prev.series, spacing: val },
                                    }),
                                    { series: { spacing: val } }
                                  );
                                }}
                                className="w-20"
                              />
                            </div>
                          </>
                        )}

                        {/* Bars Style */}
                        {currentChartType === 'bars' && (
                          <>
                            <div className="border-t border-border-sub my-1" />
                            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                              Bars
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Color of upward price bars">
                                <span>Up Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.bars?.upColor ?? '#089981'}
                                title="Bar Up Color"
                                fieldKey="symbol_bars_upColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Color of downward price bars">
                                <span>Down Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.bars?.downColor ?? '#F23645'}
                                title="Bar Down Color"
                                fieldKey="symbol_bars_downColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gap spacing between consecutive price bars">
                                <span>Spacing</span>
                              </Tooltip>
                              <NumberInput
                                min={0.1}
                                max={10}
                                step={0.1}
                                value={symbolConfig.series?.spacing ?? 1}
                                onChange={(val) => {
                                  updateSymbolConfig(
                                    (prev) => ({
                                      ...prev,
                                      series: { ...prev.series, spacing: val },
                                    }),
                                    { series: { spacing: val } }
                                  );
                                }}
                                className="w-20"
                              />
                            </div>
                          </>
                        )}

                        {/* Line Style */}
                        {currentChartType === 'line' && (
                          <>
                            <div className="border-t border-border-sub my-1" />
                            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                              Line
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Color of the continuous price line">
                                <span>Line Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.line?.color ?? '#2962FF'}
                                title="Line Chart Color"
                                fieldKey="symbol_line_color"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Thickness of the continuous price line">
                                <span>Line Width</span>
                              </Tooltip>
                              <Select
                                value={String(symbolConfig.line?.width ?? 2)}
                                onChange={(val) => {
                                  const width = Number(val);
                                  updateSymbolConfig(
                                    (prev) => ({
                                      ...prev,
                                      line: { ...prev.line, width },
                                    }),
                                    { line: { width } }
                                  );
                                }}
                                options={[
                                  { value: '1', label: '1 px' },
                                  { value: '2', label: '2 px' },
                                  { value: '3', label: '3 px' },
                                  { value: '4', label: '4 px' },
                                  { value: '5', label: '5 px' },
                                ]}
                                className="w-24"
                              />
                            </div>
                          </>
                        )}

                        {/* Area Style */}
                        {currentChartType === 'area' && (
                          <>
                            <div className="border-t border-border-sub my-1" />
                            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                              Area
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Color of the top boundary line of the area chart">
                                <span>Line Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.area?.lineColor ?? '#2962FF'}
                                title="Area Line Color"
                                fieldKey="symbol_area_lineColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Thickness of the boundary line of the area chart">
                                <span>Line Width</span>
                              </Tooltip>
                              <Select
                                value={String(symbolConfig.area?.width ?? 2)}
                                onChange={(val) => {
                                  const width = Number(val);
                                  updateSymbolConfig(
                                    (prev) => ({
                                      ...prev,
                                      area: { ...prev.area, width },
                                    }),
                                    { area: { width } }
                                  );
                                }}
                                options={[
                                  { value: '1', label: '1 px' },
                                  { value: '2', label: '2 px' },
                                  { value: '3', label: '3 px' },
                                  { value: '4', label: '4 px' },
                                  { value: '5', label: '5 px' },
                                ]}
                                className="w-24"
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gradient fill color at the top of the area under the chart line">
                                <span>Top Fill Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.area?.topColor ?? 'rgba(41, 98, 255, 0.28)'}
                                title="Area Top Fill Color"
                                fieldKey="symbol_area_topColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gradient fill color at the bottom of the area under the chart line">
                                <span>Bottom Fill Color</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.area?.bottomColor ?? 'rgba(41, 98, 255, 0.05)'}
                                title="Area Bottom Fill Color"
                                fieldKey="symbol_area_bottomColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>
                          </>
                        )}

                        {/* Baseline Style */}
                        {currentChartType === 'baseline' && (
                          <>
                            <div className="border-t border-border-sub my-1" />
                            <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                              Baseline
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Line color for prices positioned above the baseline level">
                                <span>Top Line</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.baseline?.topLineColor ?? '#089981'}
                                title="Top Line Color"
                                fieldKey="symbol_baseline_topLineColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Line color for prices positioned below the baseline level">
                                <span>Bottom Line</span>
                              </Tooltip>
                              <ColorPickerButton
                                color={symbolConfig.baseline?.bottomLineColor ?? '#F23645'}
                                title="Bottom Line Color"
                                fieldKey="symbol_baseline_bottomLineColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gradient fill colors for the zone above the baseline level">
                                <span>Fill Top Area</span>
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <ColorPickerButton
                                  color={symbolConfig.baseline?.topFillColor ?? 'rgba(8, 153, 129, 0.28)'}
                                  title="Top Fill Start"
                                  fieldKey="symbol_baseline_topFillColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                                <ColorPickerButton
                                  color={symbolConfig.baseline?.topFillColor2 ?? 'rgba(8, 153, 129, 0.05)'}
                                  title="Top Fill End"
                                  fieldKey="symbol_baseline_topFillColor2"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Gradient fill colors for the zone below the baseline level">
                                <span>Fill Bottom Area</span>
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <ColorPickerButton
                                  color={symbolConfig.baseline?.bottomFillColor2 ?? 'rgba(242, 54, 69, 0.05)'}
                                  title="Bottom Fill Start"
                                  fieldKey="symbol_baseline_bottomFillColor2"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                                <ColorPickerButton
                                  color={symbolConfig.baseline?.bottomFillColor ?? 'rgba(242, 54, 69, 0.28)'}
                                  title="Bottom Fill End"
                                  fieldKey="symbol_baseline_bottomFillColor"
                                  activeKey={activeColorField?.fieldKey ?? null}
                                  onToggle={handleToggleColorField}
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Percentage reference dividing the upper and lower price zones (0-100%)">
                                <span>Base Level %</span>
                              </Tooltip>
                              <div className="flex items-center gap-2">
                                <input
                                  type="range"
                                  min="0"
                                  max="100"
                                  step="1"
                                  value={symbolConfig.baseline?.baselineLevel ?? 50}
                                  onChange={(e) => {
                                    const level = Number(e.target.value);
                                    updateSymbolConfig(
                                      (prev) => ({
                                        ...prev,
                                        baseline: { ...prev.baseline, baselineLevel: level },
                                      }),
                                      { baseline: { baselineLevel: level } }
                                    );
                                  }}
                                  className="w-28 h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent"
                                />
                                <span className="font-mono text-xs text-txt-primary w-8 text-right">
                                  {symbolConfig.baseline?.baselineLevel ?? 50}%
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <Tooltip text="Thickness of the baseline reference line">
                                <span>Line Width</span>
                              </Tooltip>
                              <Select
                                value={String(symbolConfig.baseline?.width ?? 2)}
                                onChange={(val) => {
                                  const width = Number(val);
                                  updateSymbolConfig(
                                    (prev) => ({
                                      ...prev,
                                      baseline: { ...prev.baseline, width },
                                    }),
                                    { baseline: { width } }
                                  );
                                }}
                                options={[
                                  { value: '1', label: '1 px' },
                                  { value: '2', label: '2 px' },
                                  { value: '3', label: '3 px' },
                                  { value: '4', label: '4 px' },
                                  { value: '5', label: '5 px' },
                                ]}
                                className="w-24"
                              />
                            </div>
                          </>
                        )}
                      </>
                    );
                  })()}

                </div>
              )}

              {activeTab === 'StatusLine' && (
                <div className="flex flex-col gap-5">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Status Line
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the ticker symbol name in the upper status bar">
                      <VelaCheckbox
                        checked={draft.statusLineSymbol ?? true}
                        onChange={(e) => updateField('statusLineSymbol', e.target.checked)}
                        label="Symbol"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display a status badge indicating whether the market session is currently open or closed">
                      <VelaCheckbox
                        checked={draft.statusLineMarketStatus ?? true}
                        onChange={(e) => updateField('statusLineMarketStatus', e.target.checked)}
                        label="Open market status"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the Open, High, Low, and Close bar prices in the status line">
                      <VelaCheckbox
                        checked={draft.statusLineOHLC ?? true}
                        onChange={(e) => updateField('statusLineOHLC', e.target.checked)}
                        label="OHLC values"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the price difference and percentage change for the active or hovered bar">
                      <VelaCheckbox
                        checked={draft.statusLineBarChange ?? true}
                        onChange={(e) => updateField('statusLineBarChange', e.target.checked)}
                        label="Bar change values"
                      />
                    </Tooltip>
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Indicators
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the titles and names of applied technical indicators">
                      <VelaCheckbox
                        checked={draft.statusLineIndicatorTitles ?? true}
                        onChange={(e) => updateField('statusLineIndicatorTitles', e.target.checked)}
                        label="Titles"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display real-time computed output values for active technical indicators">
                      <VelaCheckbox
                        checked={draft.statusLineIndicatorValues ?? true}
                        onChange={(e) => updateField('statusLineIndicatorValues', e.target.checked)}
                        label="Values"
                      />
                    </Tooltip>
                  </div>
                </div>
              )}

              {activeTab === 'Canvas' && (
                <div className="flex flex-col gap-5">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Canvas Background
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Global font color for scales, watermark, and canvas coordinates">
                      <span>Text Color</span>
                    </Tooltip>
                    <ColorPickerButton
                      color={
                        (canvasConfig.layout?.textColor as string) ||
                        draft.canvasTextColor ||
                        '#b2b5be'
                      }
                      title="Canvas Text Color"
                      fieldKey="canvasTextColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Color of the horizontal splitter dividers between chart and indicator panes">
                      <span>Panel Separator Color</span>
                    </Tooltip>
                    <ColorPickerButton
                      color={
                        (canvasConfig.panes?.separatorColor as string) ||
                        draft.paneSeparatorColor ||
                        '#262b3d'
                      }
                      title="Panel Separator Color"
                      fieldKey="paneSeparatorColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Font size in pixels for scale tick numbers and axis coordinates (8-15px)">
                      <span>Text Size</span>
                    </Tooltip>
                    <NumberInput
                      min={8}
                      max={15}
                      step={1}
                      unit="px"
                      value={Math.max(8, Math.min(15, canvasConfig.layout?.fontSize ?? draft.canvasFontSize ?? 11))}
                      onChange={(val) => {
                        const clamped = Math.max(8, Math.min(15, val));
                        updateField('canvasFontSize', clamped);
                        updateCanvasConfig(
                          (prev) => ({
                            ...prev,
                            layout: { ...prev.layout, fontSize: clamped },
                          }),
                          { layout: { fontSize: clamped } }
                        );
                      }}
                      className="w-20"
                    />
                  </div>

                  <div className="rounded-2xl border border-border-def bg-surface p-4 flex flex-col gap-3.5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-txt-primary">Background</div>
                        <div className="text-[11px] text-txt-muted mt-0.5">
                          Select the backdrop style for your workspace.
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <Select
                          value={draft.backgroundType}
                          onChange={(val) => {
                            const bgType = val as ChartSettingsState['backgroundType'];
                            const current = latestDraftRef.current;
                            const stop = current.backgroundGradientStop || '#1e222d';
                            const layoutBg = bgType === 'None' ? '#131722' : current.background;
                            applyCustomBgUpdate(
                              { backgroundType: bgType },
                              {
                                backgroundType: bgType,
                                backgroundGradientStop: stop,
                                backgroundImageId: current.backgroundImageId ?? '',
                                backgroundImageName: current.backgroundImageName ?? '',
                                backgroundImageKind: current.backgroundImageKind ?? 'image',
                                backgroundImageOpacity: current.backgroundImageOpacity ?? 100,
                                backgroundImageBlur: current.backgroundImageBlur ?? 0,
                                backgroundImageTintColor: current.backgroundImageTintColor ?? '#000000',
                                backgroundImageTintOpacity: current.backgroundImageTintOpacity ?? 0,
                              },
                              layoutBg
                            );
                          }}
                          options={['Solid', 'Gradient', 'Custom Image', 'None']}
                          className="w-36"
                        />
                        {draft.backgroundType !== 'Custom Image' && (
                          <div className="flex items-center gap-1.5">
                            <ColorPickerButton
                              color={draft.background}
                              disabled={draft.backgroundType === 'None'}
                              title={
                                draft.backgroundType === 'Gradient'
                                  ? 'Top Gradient Color'
                                  : 'Canvas Background Color'
                              }
                              fieldKey="background"
                              activeKey={activeColorField?.fieldKey ?? null}
                              onToggle={handleToggleColorField}
                            />
                            {draft.backgroundType === 'Gradient' && (
                              <ColorPickerButton
                                color={draft.backgroundGradientStop}
                                title="Bottom Gradient Color"
                                fieldKey="backgroundGradientStop"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {draft.backgroundType === 'Custom Image' && (
                      <>
                        {/* Media Picker Card Row */}
                        <div className="rounded-xl border border-border-sub bg-app-bg/45 p-3 flex items-center gap-3">
                          <div
                            className="w-16 h-11 rounded-lg overflow-hidden border border-border-def shrink-0 flex items-center justify-center bg-surface-elevated"
                            style={{ backgroundColor: draft.background || '#131722' }}
                          >
                            {bgMediaPreviewUrl && draft.backgroundImageId ? (
                              draft.backgroundImageKind === 'video' ? (
                                <video
                                  src={bgMediaPreviewUrl}
                                  muted
                                  playsInline
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <img
                                  src={bgMediaPreviewUrl}
                                  alt=""
                                  className="w-full h-full object-cover"
                                />
                              )
                            ) : (
                              <ImagePlus className="w-4 h-4 text-txt-muted" />
                            )}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-semibold text-txt-primary">
                              Custom Background Media
                            </div>
                            <div className="text-[11px] text-txt-muted truncate">
                              Image, GIF, or short video animation (max 30 seconds).
                            </div>
                            {draft.backgroundImageId && draft.backgroundImageName && (
                              <div className="text-[10.5px] font-mono text-txt-secondary truncate mt-0.5">
                                {draft.backgroundImageName}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <input
                              ref={bgMediaInputRef}
                              type="file"
                              accept="image/*,video/mp4,video/webm"
                              className="hidden"
                              onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (!file) return;
                                setBgMediaError(null);
                                const validation = await validateBackgroundMediaFile(file);
                                if (!validation.ok) {
                                  setBgMediaError(validation.error);
                                  return;
                                }
                                try {
                                  const saved = await saveCustomBackground(
                                    file,
                                    validation.kind,
                                    file.name
                                  );
                                  sessionUploadedBgIdsRef.current.push(saved.id);
                                  setBgMediaPreviewUrl(saved.url);
                                  applyCustomBgUpdate(
                                    {
                                      backgroundType: 'Custom Image',
                                      backgroundImageId: saved.id,
                                      backgroundImageName: file.name,
                                      backgroundImageKind: saved.kind,
                                      backgroundImageUrl: '',
                                    },
                                    {
                                      backgroundType: 'Custom Image',
                                      backgroundImageId: saved.id,
                                      backgroundImageName: file.name,
                                      backgroundImageKind: saved.kind,
                                      backgroundImageUrl: '',
                                    },
                                    latestDraftRef.current.background
                                  );
                                  let nextAfterMedia = latestDraftRef.current;
                                  if (nextAfterMedia.autoMatchThemeToBackground) {
                                    try {
                                      const extracted = await extractThemePaletteFromMediaUrl(
                                        saved.url,
                                        saved.kind === 'video' ? 'video' : 'image'
                                      );
                                      nextAfterMedia = {
                                        ...nextAfterMedia,
                                        autoMatchThemeToBackground: true,
                                        uiThemeMode: 'custom',
                                        customPalette: extracted,
                                        background: extracted.bgApp,
                                      };
                                      latestDraftRef.current = nextAfterMedia;
                                      setDraft(nextAfterMedia);
                                      appCtx?.previewTheme('custom', extracted);
                                      onLiveVelaConfig?.(
                                        { layout: { background: extracted.bgApp } },
                                        'all'
                                      );
                                      onApply(nextAfterMedia, draftCapture);
                                    } catch {
                                      /* ignore extraction failure on upload */
                                    }
                                  }
                                  if (nextAfterMedia.autoMatchCandlesToBackground) {
                                    try {
                                      const variant = nextAfterMedia.candleMatchVariant ?? 0;
                                      const { bullColor, bearColor } =
                                        await extractContrastingCandleColorsFromMediaUrl(
                                          saved.url,
                                          saved.kind === 'video' ? 'video' : 'image',
                                          variant
                                        );
                                      const candlePatch = {
                                        candles: {
                                          upColor: bullColor,
                                          downColor: bearColor,
                                          borderUpColor: bullColor,
                                          borderDownColor: bearColor,
                                          wickUpColor: bullColor,
                                          wickDownColor: bearColor,
                                        },
                                      };
                                      const nextSymbolConfig: DeepPartial<ChartConfig> = {
                                        ...symbolConfig,
                                        candles: {
                                          ...symbolConfig.candles,
                                          ...candlePatch.candles,
                                        },
                                      };
                                      setSymbolConfig(nextSymbolConfig);
                                      saveVelaSymbolConfig(nextSymbolConfig);
                                      onLiveVelaConfig?.(candlePatch, 'all');
                                      nextAfterMedia = {
                                        ...nextAfterMedia,
                                        bullColor,
                                        bearColor,
                                        bullBorderColor: bullColor,
                                        bearBorderColor: bearColor,
                                        bullWickColor: bullColor,
                                        bearWickColor: bearColor,
                                      };
                                      latestDraftRef.current = nextAfterMedia;
                                      setDraft(nextAfterMedia);
                                      onApply(nextAfterMedia, draftCapture);
                                    } catch {
                                      /* ignore candle extraction failure on upload */
                                    }
                                  }
                                } catch (err) {
                                  setBgMediaError(
                                    err instanceof Error
                                      ? err.message
                                      : 'Failed to store background media.'
                                  );
                                }
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => bgMediaInputRef.current?.click()}
                              className="h-8 px-3 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                            >
                              <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                              <span>{draft.backgroundImageId ? 'Change Media' : 'Choose Media'}</span>
                            </button>
                            {draft.backgroundImageId && (
                              <button
                                type="button"
                                title="Remove background media"
                                aria-label="Remove background media"
                                onClick={() => {
                                  setBgMediaError(null);
                                  setBgMediaPreviewUrl('');
                                  applyCustomBgUpdate(
                                    {
                                      backgroundImageId: '',
                                      backgroundImageName: '',
                                      backgroundImageUrl: '',
                                    },
                                    {
                                      backgroundImageId: '',
                                      backgroundImageName: '',
                                      backgroundImageUrl: '',
                                    },
                                    latestDraftRef.current.background
                                  );
                                }}
                                className="h-8 w-8 rounded-lg border border-border-def bg-surface hover:bg-status-error/10 hover:border-status-error/40 hover:text-status-error text-txt-muted flex items-center justify-center cursor-pointer transition-colors shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {bgMediaError && (
                          <div className="px-3 py-2 rounded-lg bg-status-error/10 border border-status-error/30 text-status-error text-[11px]">
                            {bgMediaError}
                          </div>
                        )}

                        <div className="border-t border-border-sub" />

                        {/* Auto-match toggle switch */}
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-txt-primary">
                              Auto-match app theme to media
                            </div>
                            <div className="text-[11px] text-txt-muted mt-0.5">
                              Automatically derive accent colors and surface contrast from your selected media.
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(draft.autoMatchThemeToBackground)}
                            aria-label="Auto-match app theme to media"
                            onClick={async () => {
                              const enabled = !Boolean(draft.autoMatchThemeToBackground);
                              updateField('autoMatchThemeToBackground', enabled);
                              if (enabled && bgMediaPreviewUrl) {
                                setBgMediaError(null);
                                try {
                                  const extracted = await extractThemePaletteFromMediaUrl(
                                    bgMediaPreviewUrl,
                                    draft.backgroundImageKind === 'video' ? 'video' : 'image'
                                  );
                                  const next: ChartSettingsState = {
                                    ...latestDraftRef.current,
                                    autoMatchThemeToBackground: true,
                                    uiThemeMode: 'custom',
                                    customPalette: extracted,
                                    background: extracted.bgApp,
                                  };
                                  latestDraftRef.current = next;
                                  setDraft(next);
                                  appCtx?.previewTheme('custom', extracted);
                                  onLiveVelaConfig?.(
                                    { layout: { background: extracted.bgApp } },
                                    'all'
                                  );
                                  onApply(next, draftCapture);
                                } catch (err) {
                                  setBgMediaError(
                                    err instanceof Error
                                      ? err.message
                                      : 'Could not extract theme colors from media.'
                                  );
                                }
                              }
                            }}
                            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                              draft.autoMatchThemeToBackground ? 'bg-accent' : 'bg-border-def'
                            }`}
                          >
                            <span
                              className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                                draft.autoMatchThemeToBackground ? 'translate-x-4' : 'translate-x-0'
                              }`}
                            />
                          </button>
                        </div>

                        {/* Match Candle Colors toggle + Shuffle button + live color swatches */}
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-txt-primary">
                              Match candle colors to media
                            </div>
                            <div className="text-[11px] text-txt-muted mt-0.5">
                              Pick two high-contrast bullish &amp; bearish colors that stand out from your background.
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="inline-flex items-center gap-1" title="Current bull / bear colors">
                              <span
                                className="w-3 h-3 rounded-sm border border-black/15"
                                style={{ backgroundColor: draft.bullColor }}
                              />
                              <span
                                className="w-3 h-3 rounded-sm border border-black/15"
                                style={{ backgroundColor: draft.bearColor }}
                              />
                            </span>
                            {draft.autoMatchCandlesToBackground && (
                              <button
                                type="button"
                                disabled={!bgMediaPreviewUrl}
                                title="Shuffle to next high-contrast candle color pair"
                                aria-label="Shuffle candle colors"
                                onClick={async () => {
                                  if (!bgMediaPreviewUrl) return;
                                  setBgMediaError(null);
                                  const nextVariant = (latestDraftRef.current.candleMatchVariant ?? 0) + 1;
                                  try {
                                    const { bullColor, bearColor } =
                                      await extractContrastingCandleColorsFromMediaUrl(
                                        bgMediaPreviewUrl,
                                        draft.backgroundImageKind === 'video' ? 'video' : 'image',
                                        nextVariant
                                      );
                                    const candlePatch = {
                                      candles: {
                                        upColor: bullColor,
                                        downColor: bearColor,
                                        borderUpColor: bullColor,
                                        borderDownColor: bearColor,
                                        wickUpColor: bullColor,
                                        wickDownColor: bearColor,
                                      },
                                    };
                                    const nextSymbolConfig: DeepPartial<ChartConfig> = {
                                      ...symbolConfig,
                                      candles: {
                                        ...symbolConfig.candles,
                                        ...candlePatch.candles,
                                      },
                                    };
                                    setSymbolConfig(nextSymbolConfig);
                                    saveVelaSymbolConfig(nextSymbolConfig);
                                    onLiveVelaConfig?.(candlePatch, 'all');
                                    const next: ChartSettingsState = {
                                      ...latestDraftRef.current,
                                      candleMatchVariant: nextVariant,
                                      bullColor,
                                      bearColor,
                                      bullBorderColor: bullColor,
                                      bearBorderColor: bearColor,
                                      bullWickColor: bullColor,
                                      bearWickColor: bearColor,
                                    };
                                    latestDraftRef.current = next;
                                    setDraft(next);
                                    onApply(next, draftCapture);
                                  } catch (err) {
                                    setBgMediaError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Could not shuffle candle colors.'
                                    );
                                  }
                                }}
                                className="h-7 w-7 rounded-lg border border-border-def bg-surface hover:bg-surface-hover disabled:opacity-45 disabled:cursor-not-allowed text-txt-primary flex items-center justify-center cursor-pointer transition-colors"
                              >
                                <Shuffle className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={Boolean(draft.autoMatchCandlesToBackground)}
                              aria-label="Match candle colors to media"
                              disabled={!draft.autoMatchCandlesToBackground && !bgMediaPreviewUrl}
                              onClick={async () => {
                                const cur = latestDraftRef.current;
                                const enabling = !Boolean(cur.autoMatchCandlesToBackground);
                                if (!enabling) {
                                  // Restore original candle colors saved before toggling ON
                                  const saved = cur.savedCandleColorsBeforeMatch;
                                  const restoredBull = saved?.bullColor ?? cur.bullColor;
                                  const restoredBear = saved?.bearColor ?? cur.bearColor;
                                  const restoredBorderUp = saved?.bullBorderColor ?? restoredBull;
                                  const restoredBorderDown = saved?.bearBorderColor ?? restoredBear;
                                  const restoredWickUp = saved?.bullWickColor ?? restoredBull;
                                  const restoredWickDown = saved?.bearWickColor ?? restoredBear;
                                  const candlePatch = {
                                    candles: {
                                      upColor: restoredBull,
                                      downColor: restoredBear,
                                      borderUpColor: restoredBorderUp,
                                      borderDownColor: restoredBorderDown,
                                      wickUpColor: restoredWickUp,
                                      wickDownColor: restoredWickDown,
                                    },
                                  };
                                  const nextSymbolConfig: DeepPartial<ChartConfig> = {
                                    ...symbolConfig,
                                    candles: {
                                      ...symbolConfig.candles,
                                      ...candlePatch.candles,
                                    },
                                  };
                                  setSymbolConfig(nextSymbolConfig);
                                  saveVelaSymbolConfig(nextSymbolConfig);
                                  onLiveVelaConfig?.(candlePatch, 'all');
                                  const next: ChartSettingsState = {
                                    ...cur,
                                    autoMatchCandlesToBackground: false,
                                    ...(saved ?? {}),
                                  };
                                  latestDraftRef.current = next;
                                  setDraft(next);
                                  onApply(next, draftCapture);
                                  return;
                                }
                                if (!bgMediaPreviewUrl) return;
                                setBgMediaError(null);
                                const snapshot = {
                                  bullColor: symbolConfig.candles?.upColor ?? cur.bullColor,
                                  bearColor: symbolConfig.candles?.downColor ?? cur.bearColor,
                                  bullBorderColor: symbolConfig.candles?.borderUpColor ?? cur.bullBorderColor,
                                  bearBorderColor: symbolConfig.candles?.borderDownColor ?? cur.bearBorderColor,
                                  bullWickColor: symbolConfig.candles?.wickUpColor ?? cur.bullWickColor,
                                  bearWickColor: symbolConfig.candles?.wickDownColor ?? cur.bearWickColor,
                                };
                                try {
                                  const variant = cur.candleMatchVariant ?? 0;
                                  const { bullColor, bearColor } =
                                    await extractContrastingCandleColorsFromMediaUrl(
                                      bgMediaPreviewUrl,
                                      cur.backgroundImageKind === 'video' ? 'video' : 'image',
                                      variant
                                    );
                                  const candlePatch = {
                                    candles: {
                                      upColor: bullColor,
                                      downColor: bearColor,
                                      borderUpColor: bullColor,
                                      borderDownColor: bearColor,
                                      wickUpColor: bullColor,
                                      wickDownColor: bearColor,
                                    },
                                  };
                                  const nextSymbolConfig: DeepPartial<ChartConfig> = {
                                    ...symbolConfig,
                                    candles: {
                                      ...symbolConfig.candles,
                                      ...candlePatch.candles,
                                    },
                                  };
                                  setSymbolConfig(nextSymbolConfig);
                                  saveVelaSymbolConfig(nextSymbolConfig);
                                  onLiveVelaConfig?.(candlePatch, 'all');
                                  const next: ChartSettingsState = {
                                    ...latestDraftRef.current,
                                    autoMatchCandlesToBackground: true,
                                    savedCandleColorsBeforeMatch: snapshot,
                                    bullColor,
                                    bearColor,
                                    bullBorderColor: bullColor,
                                    bearBorderColor: bearColor,
                                    bullWickColor: bullColor,
                                    bearWickColor: bearColor,
                                  };
                                  latestDraftRef.current = next;
                                  setDraft(next);
                                  onApply(next, draftCapture);
                                } catch (err) {
                                  setBgMediaError(
                                    err instanceof Error
                                      ? err.message
                                      : 'Could not extract candle colors from media.'
                                  );
                                }
                              }}
                              className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                                draft.autoMatchCandlesToBackground ? 'bg-accent' : 'bg-border-def'
                              }`}
                            >
                              <span
                                className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                                  draft.autoMatchCandlesToBackground ? 'translate-x-4' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>
                        </div>

                        <div className="border-t border-border-sub" />

                        {/* App Backdrop Mode: Color Theme vs Full App Glass */}
                        <div className="flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-txt-primary">
                                App Backdrop Style
                              </div>
                              <div className="text-[11px] text-txt-muted mt-0.5">
                                Choose tinted solid chrome or extend this media across the whole app with frosted glass bars.
                              </div>
                            </div>
                            <div className="flex items-center p-0.5 rounded-lg border border-border-def bg-app-bg/60 shrink-0">
                              {([
                                { id: 'color', label: 'Color Theme' },
                                { id: 'full_media', label: 'Full App Glass' },
                              ] as const).map((opt) => {
                                const active = (draft.appThemeMatchMode ?? 'color') === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => updateField('appThemeMatchMode', opt.id)}
                                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                                      active
                                        ? 'bg-accent text-white shadow-xs'
                                        : 'text-txt-muted hover:text-txt-primary'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {(draft.appThemeMatchMode ?? 'color') === 'full_media' && (() => {
                            const glassEffect = draft.chromeGlassEffect ?? 'glass';
                            const glassOpacity = draft.chromeGlassOpacity ?? 13;
                            const glassOpPct = Math.round(glassOpacity);
                            const glassBlur = draft.chromeGlassBlur ?? 18;
                            const glassBlurPct = Math.round((glassBlur / 40) * 100);
                            return (
                              <div className="flex flex-col gap-3 pt-1">
                                <div className="flex items-center justify-between gap-4">
                                  <span className="text-xs font-medium text-txt-primary">Background Material</span>
                                  <Select
                                    value={glassEffect}
                                    onChange={(val) => {
                                      const eff = val as NonNullable<ChartSettingsState['chromeGlassEffect']>;
                                      const PRESETS: Record<
                                        NonNullable<ChartSettingsState['chromeGlassEffect']>,
                                        { opacity: number; blur: number }
                                      > = {
                                        transparent: { opacity: 0, blur: 0 },
                                        blur: { opacity: 24, blur: 18 },
                                        opaque: { opacity: 100, blur: 0 },
                                        glass: { opacity: 13, blur: 18 },
                                        acrylic: { opacity: 52, blur: 28 },
                                        mica: { opacity: 88, blur: 3 },
                                        matte: { opacity: 88, blur: 22 },
                                        liquid: { opacity: 16, blur: 16 },
                                      };
                                      const preset = PRESETS[eff];
                                      setDraft((prev) => {
                                        const next: ChartSettingsState = {
                                          ...prev,
                                          chromeGlassEffect: eff,
                                          chromeGlassOpacity: preset.opacity,
                                          chromeGlassBlur: preset.blur,
                                        };
                                        onApply(next, draftCapture);
                                        return next;
                                      });
                                    }}
                                    options={[
                                      { value: 'transparent', label: 'Transparent' },
                                      { value: 'blur', label: 'Blur' },
                                      { value: 'opaque', label: 'Opaque' },
                                      { value: 'glass', label: 'Glass' },
                                      { value: 'acrylic', label: 'Acrylic' },
                                      { value: 'mica', label: 'Mica' },
                                      { value: 'matte', label: 'Matte / Frosted' },
                                      { value: 'liquid', label: 'Liquid Glass' },
                                    ]}
                                    className="w-40"
                                  />
                                </div>

                                <div className="grid grid-cols-[96px_1fr_44px] items-center gap-x-3 gap-y-3">
                                  <span className="text-xs font-medium text-txt-primary">Opacity</span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={1}
                                    value={glassOpacity}
                                    onChange={(e) => updateField('chromeGlassOpacity', Number(e.target.value))}
                                    style={{
                                      background: `linear-gradient(to right, var(--accent-primary) ${glassOpPct}%, var(--border-default) ${glassOpPct}%)`,
                                    }}
                                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-accent"
                                  />
                                  <span className="text-[11px] font-mono text-txt-primary text-right tabular-nums">
                                    {glassOpacity}%
                                  </span>

                                  <span className="text-xs font-medium text-txt-primary">Blur</span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={40}
                                    step={1}
                                    value={glassBlur}
                                    onChange={(e) => updateField('chromeGlassBlur', Number(e.target.value))}
                                    style={{
                                      background: `linear-gradient(to right, var(--accent-primary) ${glassBlurPct}%, var(--border-default) ${glassBlurPct}%)`,
                                    }}
                                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-accent"
                                  />
                                  <span className="text-[11px] font-mono text-txt-primary text-right tabular-nums">
                                    {glassBlur}px
                                  </span>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      </>
                    )}
                  </div>

                  {draft.backgroundType === 'Custom Image' && (() => {
                    const blurVal = draft.backgroundImageBlur ?? 0;
                    const blurPct = Math.round((blurVal / 24) * 100);
                    const tintVal = draft.backgroundImageTintOpacity ?? 0;
                    const opacityVal = draft.backgroundImageOpacity ?? 100;
                    return (
                      <>
                        {/* Live Preview Card */}
                        <div className="rounded-2xl border border-border-def bg-surface p-3.5 flex flex-col gap-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-txt-primary">
                              <Eye className="w-3.5 h-3.5 text-accent" />
                              <span>Live Preview</span>
                            </div>
                            <div className="text-[11px] font-mono text-txt-muted tabular-nums">
                              Blur {blurVal}px · Tint {tintVal}% · Opacity {opacityVal}%
                            </div>
                          </div>
                          <div
                            className="relative h-28 w-full rounded-xl overflow-hidden border border-border-sub flex items-center justify-center"
                            style={{ backgroundColor: draft.background || '#131722' }}
                          >
                            {bgMediaPreviewUrl && draft.backgroundImageId && (
                              draft.backgroundImageKind === 'video' ? (
                                <video
                                  src={bgMediaPreviewUrl}
                                  autoPlay
                                  loop
                                  muted
                                  playsInline
                                  className="absolute inset-0 w-full h-full object-cover"
                                  style={{
                                    opacity: opacityVal / 100,
                                    filter: blurVal > 0 ? `blur(${blurVal}px)` : 'none',
                                  }}
                                />
                              ) : (
                                <img
                                  src={bgMediaPreviewUrl}
                                  alt="Custom background preview"
                                  className="absolute inset-0 w-full h-full object-cover"
                                  style={{
                                    opacity: opacityVal / 100,
                                    filter: blurVal > 0 ? `blur(${blurVal}px)` : 'none',
                                  }}
                                />
                              )
                            )}
                            {tintVal > 0 && (
                              <div
                                className="absolute inset-0 pointer-events-none"
                                style={{
                                  backgroundColor: draft.backgroundImageTintColor || '#000000',
                                  opacity: tintVal / 100,
                                }}
                              />
                            )}
                          </div>
                        </div>

                        {/* Color & Surface Adjustments Card */}
                        <div className="rounded-2xl border border-border-def bg-surface p-4 flex flex-col gap-4">
                          <div>
                            <div className="text-xs font-semibold text-txt-primary">
                              Color &amp; Surface Adjustments
                            </div>
                            <div className="text-[11px] text-txt-muted mt-0.5">
                              Control the fallback background fill and fine-tune blur, tint, and opacity.
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-txt-primary">
                                Background Color
                              </div>
                              <div className="text-[11px] text-txt-muted mt-0.5">
                                Visible when media opacity is below 100% or in Solid Color mode.
                              </div>
                            </div>
                            <div className="flex items-center gap-2 px-2 py-1 rounded-lg border border-border-def bg-app-bg/40 shrink-0">
                              <ColorPickerButton
                                color={draft.background}
                                title="Base Background Color"
                                fieldKey="background"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                              <span className="text-[11px] font-mono text-txt-primary uppercase">
                                {(draft.background || '#131722').slice(0, 7)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-txt-primary">
                                Tint Color
                              </div>
                              <div className="text-[11px] text-txt-muted mt-0.5">
                                Color overlay blended over your background media.
                              </div>
                            </div>
                            <div className="flex items-center gap-2 px-2 py-1 rounded-lg border border-border-def bg-app-bg/40 shrink-0">
                              <ColorPickerButton
                                color={draft.backgroundImageTintColor ?? '#000000'}
                                title="Background Tint Color"
                                fieldKey="backgroundImageTintColor"
                                activeKey={activeColorField?.fieldKey ?? null}
                                onToggle={handleToggleColorField}
                              />
                              <span className="text-[11px] font-mono text-txt-primary uppercase">
                                {(draft.backgroundImageTintColor || '#000000').slice(0, 7)}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-[96px_1fr_44px] items-center gap-x-3 gap-y-3.5">
                            {/* Tint */}
                            <span className="text-xs font-medium text-txt-primary">Tint</span>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={1}
                              value={tintVal}
                              onChange={(e) => {
                                const tintOpacity = Number(e.target.value);
                                applyCustomBgUpdate(
                                  { backgroundImageTintOpacity: tintOpacity },
                                  { backgroundImageTintOpacity: tintOpacity }
                                );
                              }}
                              style={{
                                background: `linear-gradient(to right, var(--accent-primary) ${tintVal}%, var(--border-default) ${tintVal}%)`,
                              }}
                              className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-accent"
                            />
                            <span className="text-[11px] font-mono text-txt-primary text-right tabular-nums">
                              {tintVal}%
                            </span>

                            {/* Blur */}
                            <span className="text-xs font-medium text-txt-primary">Blur</span>
                            <input
                              type="range"
                              min={0}
                              max={24}
                              step={1}
                              value={blurVal}
                              onChange={(e) => {
                                const blur = Number(e.target.value);
                                applyCustomBgUpdate(
                                  { backgroundImageBlur: blur },
                                  { backgroundImageBlur: blur }
                                );
                              }}
                              style={{
                                background: `linear-gradient(to right, var(--accent-primary) ${blurPct}%, var(--border-default) ${blurPct}%)`,
                              }}
                              className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-accent"
                            />
                            <span className="text-[11px] font-mono text-txt-primary text-right tabular-nums">
                              {blurVal}px
                            </span>

                            {/* Opacity */}
                            <span className="text-xs font-medium text-txt-primary">Opacity</span>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={1}
                              value={opacityVal}
                              onChange={(e) => {
                                const opacity = Number(e.target.value);
                                applyCustomBgUpdate(
                                  { backgroundImageOpacity: opacity },
                                  { backgroundImageOpacity: opacity }
                                );
                              }}
                              style={{
                                background: `linear-gradient(to right, var(--accent-primary) ${opacityVal}%, var(--border-default) ${opacityVal}%)`,
                              }}
                              className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-accent"
                            />
                            <span className="text-[11px] font-mono text-txt-primary text-right tabular-nums">
                              {opacityVal}%
                            </span>
                          </div>
                        </div>
                      </>
                    );
                  })()}

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Active Chart Border
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Border width in pixels for the active chart in multi-chart layouts (1-6px)">
                      <span>Border Width</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <button
                        data-testid="active-chart-border-preview"
                        type="button"
                        onClick={() =>
                          handleToggleColorField({
                            fieldKey: 'activeChartBorderColor',
                            title: 'Active Chart Border Color',
                          })
                        }
                        title="Active Chart Border Color & Preview"
                        className={`relative w-6 h-6 rounded border shadow-xs cursor-pointer overflow-hidden transition-all active:scale-95 flex-shrink-0 ${
                          activeColorField?.fieldKey === 'activeChartBorderColor'
                            ? 'ring-2 ring-accent border-accent scale-105'
                            : 'border-border-def hover:border-txt-muted'
                        }`}
                        style={{
                          background:
                            'repeating-conic-gradient(var(--border-subdued, #4b5563) 0% 25%, transparent 0% 50%) 50% / 8px 8px',
                        }}
                      >
                        <div
                          className="w-full h-full"
                          style={{
                            backgroundColor: colorWithAlpha(
                              draft.activeChartBorderColor || '#818cf8',
                              (draft.activeChartBorderOpacity ?? 25) <= 1
                                ? (draft.activeChartBorderOpacity ?? 25)
                                : (draft.activeChartBorderOpacity ?? 25) / 100
                            ),
                          }}
                        />
                      </button>
                      <NumberInput
                        min={1}
                        max={6}
                        step={0.5}
                        unit="px"
                        value={draft.activeChartBorderWidth ?? 1.5}
                        onChange={(val) => {
                          updateField('activeChartBorderWidth', val);
                          updateCanvasConfig((prev) => prev, {}, { activeChartBorderWidth: val });
                        }}
                        className="w-20"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Opacity and transparency percentage for the active chart highlight border (0-100%)">
                      <span>Border Transparency</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value={draft.activeChartBorderOpacity ?? 25}
                        onChange={(e) => {
                          const val = Math.min(100, Math.max(0, Number(e.target.value)));
                          updateField('activeChartBorderOpacity', val);
                          updateCanvasConfig((prev) => prev, {}, { activeChartBorderOpacity: val });
                        }}
                        className="w-24 h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent"
                      />
                      <NumberInput
                        min={0}
                        max={100}
                        step={1}
                        unit="%"
                        value={draft.activeChartBorderOpacity ?? 25}
                        onChange={(val) => {
                          const clamped = Math.min(100, Math.max(0, Math.round(val)));
                          updateField('activeChartBorderOpacity', clamped);
                          updateCanvasConfig((prev) => prev, {}, { activeChartBorderOpacity: clamped });
                        }}
                        className="w-20"
                      />
                    </div>
                  </div>


                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Margins
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Top margin padding space above the highest bar on the chart canvas (0-40%)">
                      <span>Top Margin</span>
                    </Tooltip>
                    <NumberInput
                      min={0}
                      max={40}
                      step={1}
                      unit="%"
                      value={canvasConfig.margins?.top ?? draft.marginTop ?? 10}
                      onChange={(val) => {
                        updateField('marginTop', val);
                        updateCanvasConfig(
                          (prev) => ({
                            ...prev,
                            margins: { ...prev.margins, top: val },
                          }),
                          { margins: { top: val } }
                        );
                      }}
                      className="w-20"
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Bottom margin padding space below the lowest bar on the chart canvas (0-40%)">
                      <span>Bottom Margin</span>
                    </Tooltip>
                    <NumberInput
                      min={0}
                      max={40}
                      step={1}
                      unit="%"
                      value={canvasConfig.margins?.bottom ?? draft.marginBottom ?? 8}
                      onChange={(val) => {
                        updateField('marginBottom', val);
                        updateCanvasConfig(
                          (prev) => ({
                            ...prev,
                            margins: { ...prev.margins, bottom: val },
                          }),
                          { margins: { bottom: val } }
                        );
                      }}
                      className="w-20"
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Horizontal position of the latest candle along the chart canvas (1% = far left, 100% = far right, default 75%)">
                      <span>Right Margin</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="1"
                        max="100"
                        step="1"
                        value={
                          Math.min(
                            100,
                            Math.max(
                              1,
                              Math.round(
                                draft.resetViewOffsetRatio !== undefined
                                  ? (draft.resetViewOffsetRatio > 1
                                      ? draft.resetViewOffsetRatio
                                      : draft.resetViewOffsetRatio * 100)
                                  : (draft.marginRight && draft.marginRight > 1
                                      ? draft.marginRight
                                      : 75)
                              )
                            )
                          )
                        }
                        onChange={(e) => {
                          const val = Math.min(100, Math.max(1, Number(e.target.value)));
                          const ratio = Math.round((val / 100) * 1000) / 1000;
                          updateField('resetViewOffsetRatio', ratio);
                          updateField('marginRight', val);
                          updateCanvasConfig(
                            (prev) => {
                              const nextMargins = { ...prev.margins };
                              delete (nextMargins as Record<string, unknown>).right;
                              return {
                                ...prev,
                                margins: nextMargins,
                              };
                            },
                            {}
                          );
                        }}
                        className="w-24 h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent"
                      />
                      <NumberInput
                        min={1}
                        max={100}
                        step={1}
                        unit="%"
                        value={
                          Math.min(
                            100,
                            Math.max(
                              1,
                              Math.round(
                                draft.resetViewOffsetRatio !== undefined
                                  ? (draft.resetViewOffsetRatio > 1
                                      ? draft.resetViewOffsetRatio
                                      : draft.resetViewOffsetRatio * 100)
                                  : (draft.marginRight && draft.marginRight > 1
                                      ? draft.marginRight
                                      : 75)
                              )
                            )
                          )
                        }
                        onChange={(val) => {
                          const clamped = Math.min(100, Math.max(1, Math.round(val)));
                          const ratio = Math.round((clamped / 100) * 1000) / 1000;
                          updateField('resetViewOffsetRatio', ratio);
                          updateField('marginRight', clamped);
                          updateCanvasConfig(
                            (prev) => {
                              const nextMargins = { ...prev.margins };
                              delete (nextMargins as Record<string, unknown>).right;
                              return {
                                ...prev,
                                margins: nextMargins,
                              };
                            },
                            {}
                          );
                        }}
                        className="w-20"
                      />
                    </div>
                  </div>

                </div>
              )}

              {activeTab === 'CrosshairGrid' && (
                <div className="flex flex-col gap-3 select-none">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Crosshair
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Set crosshair guideline color to automatic theme contrast or custom color">
                      <span>Line Color</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <Select
                        value={
                          (canvasExtras.crosshairLineMode ??
                            (canvasConfig.crosshair?.color ? 'manual' : 'auto')) === 'manual'
                            ? 'Manual'
                            : 'Auto'
                        }
                        onChange={(val) => {
                          const isManual = val === 'Manual';
                          const color = draft.crosshairColor || '#848e9c';
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              crosshair: {
                                ...prev.crosshair,
                                color: isManual ? color : undefined,
                              },
                            }),
                            {
                              crosshair: {
                                color: isManual ? color : undefined,
                              },
                            },
                            {
                              crosshairLineMode: isManual ? 'manual' : 'auto',
                            }
                          );
                        }}
                        options={['Auto', 'Manual']}
                        className="w-24"
                      />
                      <ColorPickerButton
                        color={
                          (canvasConfig.crosshair?.color as string) ||
                          draft.crosshairColor ||
                          '#848e9c'
                        }
                        disabled={
                          (canvasExtras.crosshairLineMode ??
                            (canvasConfig.crosshair?.color ? 'manual' : 'auto')) !== 'manual'
                        }
                        title="Crosshair Line Color & Opacity"
                        fieldKey="crosshairColor"
                        activeKey={activeColorField?.fieldKey ?? null}
                        onToggle={handleToggleColorField}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Background color of the coordinate chips on the price and time axes">
                      <span>Label Background</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <Select
                        value={
                          (canvasExtras.crosshairLabelBgMode ??
                            (canvasConfig.crosshair?.labelBackground ? 'manual' : 'auto')) === 'manual'
                            ? 'Manual'
                            : 'Auto'
                        }
                        onChange={(val) => {
                          const isManual = val === 'Manual';
                          const color = draft.crosshairLabelBgColor || '#363c4e';
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              crosshair: {
                                ...prev.crosshair,
                                labelBackground: isManual ? color : undefined,
                              },
                            }),
                            {
                              crosshair: {
                                labelBackground: isManual ? color : undefined,
                              },
                            },
                            {
                              crosshairLabelBgMode: isManual ? 'manual' : 'auto',
                            }
                          );
                        }}
                        options={['Auto', 'Manual']}
                        className="w-24"
                      />
                      <ColorPickerButton
                        color={
                          (canvasConfig.crosshair?.labelBackground as string) ||
                          draft.crosshairLabelBgColor ||
                          '#363c4e'
                        }
                        disabled={
                          (canvasExtras.crosshairLabelBgMode ??
                            (canvasConfig.crosshair?.labelBackground ? 'manual' : 'auto')) !== 'manual'
                        }
                        title="Crosshair Label Background Color & Opacity"
                        fieldKey="crosshairLabelBgColor"
                        activeKey={activeColorField?.fieldKey ?? null}
                        onToggle={handleToggleColorField}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Text color inside the price and time axis crosshair coordinate chips">
                      <span>Label Text Color</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <Select
                        value={
                          (canvasExtras.crosshairTextMode ??
                            (canvasExtras.crosshairTextColorEnabled ?? draft.crosshairTextColorEnabled
                              ? 'manual'
                              : 'auto')) === 'manual'
                            ? 'Manual'
                            : 'Auto'
                        }
                        onChange={(val) => {
                          const isManual = val === 'Manual';
                          const textColor =
                            canvasExtras.crosshairTextColor || draft.crosshairTextColor || '#ffffff';
                          updateField('crosshairTextColorEnabled', isManual);
                          updateCanvasConfig(
                            (prev) => prev,
                            {},
                            {
                              crosshairTextMode: isManual ? 'manual' : 'auto',
                              crosshairTextColorEnabled: isManual,
                              crosshairTextColor: textColor,
                            }
                          );
                        }}
                        options={['Auto', 'Manual']}
                        className="w-24"
                      />
                      <ColorPickerButton
                        color={
                          canvasExtras.crosshairTextColor ||
                          draft.crosshairTextColor ||
                          '#ffffff'
                        }
                        disabled={
                          (canvasExtras.crosshairTextMode ??
                            (canvasExtras.crosshairTextColorEnabled ?? draft.crosshairTextColorEnabled
                              ? 'manual'
                              : 'auto')) !== 'manual'
                        }
                        title="Crosshair Label Text Color"
                        fieldKey="crosshairTextColor"
                        activeKey={activeColorField?.fieldKey ?? null}
                        onToggle={handleToggleColorField}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Line pattern and width for crosshair cursor guidelines">
                      <span>Crosshair Line</span>
                    </Tooltip>
                    <div className="flex items-center gap-2">
                      <Select
                        value={
                          (canvasConfig.crosshair?.style as string) ||
                          draft.crosshairStyle ||
                          'dashed'
                        }
                        onChange={(val) => {
                          const style = val as ChartSettingsState['crosshairStyle'];
                          updateField('crosshairStyle', style);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              crosshair: { ...prev.crosshair, style },
                            }),
                            { crosshair: { style } }
                          );
                        }}
                        options={[
                          { value: 'solid', label: 'Solid' },
                          { value: 'dashed', label: 'Dashed' },
                          { value: 'dotted', label: 'Dotted' },
                        ]}
                        className="w-24"
                      />
                      <Select
                        value={canvasConfig.crosshair?.width ?? draft.crosshairSize ?? 1}
                        onChange={(val) => {
                          const size = Number(val) as 1 | 2 | 3;
                          updateField('crosshairSize', size);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              crosshair: { ...prev.crosshair, width: size },
                            }),
                            { crosshair: { width: size } }
                          );
                        }}
                        options={[
                          { value: 1, label: '1 px' },
                          { value: 2, label: '2 px' },
                          { value: 3, label: '3 px' },
                        ]}
                        className="w-20"
                      />
                    </div>
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Grid Lines
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Show or hide vertical time grid lines aligned with time scale intervals">
                      <VelaCheckbox
                        checked={Boolean(
                          canvasConfig.grid?.vertLines?.visible ??
                            (draft.vertGridStyle && draft.vertGridStyle !== 'none')
                        )}
                        onChange={(e) => {
                          const visible = e.target.checked;
                          updateField('vertGridStyle', visible ? 'solid' : 'none');
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              grid: {
                                ...prev.grid,
                                vertLines: { ...prev.grid?.vertLines, visible },
                              },
                            }),
                            { grid: { vertLines: { visible } } }
                          );
                        }}
                        label="Vertical Grid Lines"
                      />
                    </Tooltip>
                    <ColorPickerButton
                      color={
                        (canvasConfig.grid?.vertLines?.color as string) ||
                        draft.vertGridColor ||
                        '#242832'
                      }
                      disabled={
                        !Boolean(
                          canvasConfig.grid?.vertLines?.visible ??
                            (draft.vertGridStyle && draft.vertGridStyle !== 'none')
                        )
                      }
                      title="Vertical Grid Line Color & Opacity"
                      fieldKey="vertGridColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Show or hide horizontal price grid lines aligned with price scale intervals">
                      <VelaCheckbox
                        checked={Boolean(
                          canvasConfig.grid?.horzLines?.visible ??
                            (draft.horizGridStyle && draft.horizGridStyle !== 'none')
                        )}
                        onChange={(e) => {
                          const visible = e.target.checked;
                          updateField('horizGridStyle', visible ? 'solid' : 'none');
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              grid: {
                                ...prev.grid,
                                horzLines: { ...prev.grid?.horzLines, visible },
                              },
                            }),
                            { grid: { horzLines: { visible } } }
                          );
                        }}
                        label="Horizontal Grid Lines"
                      />
                    </Tooltip>
                    <ColorPickerButton
                      color={
                        (canvasConfig.grid?.horzLines?.color as string) ||
                        draft.horizGridColor ||
                        '#242832'
                      }
                      disabled={
                        !Boolean(
                          canvasConfig.grid?.horzLines?.visible ??
                            (draft.horizGridStyle && draft.horizGridStyle !== 'none')
                        )
                      }
                      title="Horizontal Grid Line Color & Opacity"
                      fieldKey="horizGridColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Session Breaks
                  </div>

                  {(() => {
                    const sessionBreaksOn = Boolean(
                      canvasExtras.showSessionBreaks ?? draft.showSessionBreaks ?? false
                    );
                    return (
                      <>
                        <div className="flex items-center justify-between">
                          <Tooltip text="Show or hide vertical session break lines at daily boundaries">
                            <VelaCheckbox
                              checked={sessionBreaksOn}
                              onChange={(e) => {
                                const visible = e.target.checked;
                                updateField('showSessionBreaks', visible);
                                updateCanvasConfig((prev) => prev, {}, {
                                  showSessionBreaks: visible,
                                });
                              }}
                              label="Show Session Breaks"
                            />
                          </Tooltip>
                        </div>

                        <div className="flex items-center justify-between">
                          <Tooltip text="Color and opacity of vertical session break lines">
                            <span>Color</span>
                          </Tooltip>
                          <ColorPickerButton
                            color={
                              canvasExtras.sessionBreakColor ||
                              draft.sessionBreakColor ||
                              '#363c4e'
                            }
                            disabled={!sessionBreaksOn}
                            title="Session Break Line Color & Opacity"
                            fieldKey="sessionBreakColor"
                            activeKey={activeColorField?.fieldKey ?? null}
                            onToggle={handleToggleColorField}
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <Tooltip text="Line pattern for vertical session break lines">
                            <span>Type</span>
                          </Tooltip>
                          <Select
                            value={
                              canvasExtras.sessionBreakStyle ??
                              draft.sessionBreakStyle ??
                              'dashed'
                            }
                            disabled={!sessionBreaksOn}
                            onChange={(val) => {
                              const style = val as 'solid' | 'dashed' | 'dotted';
                              updateField('sessionBreakStyle', style);
                              updateCanvasConfig((prev) => prev, {}, {
                                sessionBreakStyle: style,
                              });
                            }}
                            options={[
                              { label: 'Solid', value: 'solid' },
                              { label: 'Dashed', value: 'dashed' },
                              { label: 'Dotted', value: 'dotted' },
                            ]}
                            className="w-28"
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <Tooltip text="Line thickness for vertical session break lines">
                            <span>Thickness</span>
                          </Tooltip>
                          <Select
                            value={String(
                              canvasExtras.sessionBreakWidth ??
                                draft.sessionBreakWidth ??
                                1
                            )}
                            disabled={!sessionBreaksOn}
                            onChange={(val) => {
                              const width = Number(val);
                              updateField('sessionBreakWidth', width);
                              updateCanvasConfig((prev) => prev, {}, {
                                sessionBreakWidth: width,
                              });
                            }}
                            options={[
                              { label: '1 px', value: '1' },
                              { label: '2 px', value: '2' },
                              { label: '3 px', value: '3' },
                              { label: '4 px', value: '4' },
                            ]}
                            className="w-28"
                          />
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {activeTab === 'Scales' && (
                <div className="flex flex-col gap-3 select-none">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Scales
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Invert the vertical orientation of the price scale">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.invert ?? draft.invertScale)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('invertScale', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                invert: checked,
                              },
                            }),
                            {
                              priceScale: {
                                invert: checked,
                              },
                            }
                          );
                        }}
                        label="Invert Price Scale"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display a horizontal reference line tracking the latest market closing price">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.currentPriceLine ?? draft.showLastPriceLine ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showLastPriceLine', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                currentPriceLine: checked,
                              },
                            }),
                            {
                              priceScale: {
                                currentPriceLine: checked,
                              },
                            }
                          );
                        }}
                        label="Last Price Line"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display numerical price and time coordinate labels along chart axes">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.labelsVisible ?? draft.showAxisLabels ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showAxisLabels', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                labelsVisible: checked,
                              },
                            }),
                            {
                              priceScale: {
                                labelsVisible: checked,
                              },
                            }
                          );
                        }}
                        label="Axis Labels"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display price markers for active studies and chart indicators on the price axis">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.priceLabel ?? draft.showPriceScalePriceLabels ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showPriceScalePriceLabels', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                priceLabel: checked,
                              },
                            }),
                            {
                              priceScale: {
                                priceLabel: checked,
                              },
                            }
                          );
                        }}
                        label="Price Scale Price Labels"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Highlight the most recent close price marker on the price axis">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.priceLabel ?? draft.showPriceScaleLastPriceLabel ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showPriceScaleLastPriceLabel', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                priceLabel: checked,
                              },
                            }),
                            {
                              priceScale: {
                                priceLabel: checked,
                              },
                            }
                          );
                        }}
                        label="Last Price Label"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Show the exact price value chip at the crosshair pointer position">
                      <VelaCheckbox
                        checked={Boolean(canvasExtras.showPriceScaleCrosshairLabel ?? draft.showPriceScaleCrosshairLabel ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showPriceScaleCrosshairLabel', checked);
                          updateCanvasConfig(
                            (prev) => prev,
                            {},
                            { showPriceScaleCrosshairLabel: checked }
                          );
                        }}
                        label="Price Scale Crosshair Label"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display the ticker symbol name chip on the price scale">
                      <VelaCheckbox
                        checked={draft.showPriceScaleSymbolLabel}
                        onChange={(e) => updateField('showPriceScaleSymbolLabel', e.target.checked)}
                        label="Symbol Name Label"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display a live timer counting down until the current candle or bar completes">
                      <VelaCheckbox
                        checked={Boolean(canvasConfig.priceScale?.countdown ?? draft.showPriceScaleCountdown)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showPriceScaleCountdown', checked);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                countdown: checked,
                              },
                            }),
                            {
                              priceScale: {
                                countdown: checked,
                              },
                            }
                          );
                        }}
                        label="Countdown to Bar Close"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Show or hide the separating border line along the price and time scale gutters">
                      <VelaCheckbox
                        checked={Boolean(canvasExtras.scaleBorderVisible ?? draft.scaleBorderVisible ?? true)}
                        onChange={(e) => {
                          const visible = e.target.checked;
                          const storedColor =
                            canvasExtras.scaleBorderColor && canvasExtras.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
                              ? canvasExtras.scaleBorderColor
                              : draft.scaleBorderColor && draft.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
                              ? draft.scaleBorderColor
                              : '#262b3d';
                          updateField('scaleBorderVisible', visible);
                          updateField('scaleBorderColor', storedColor);
                          updateCanvasConfig(
                            (prev) => ({
                              ...prev,
                              priceScale: {
                                ...prev.priceScale,
                                borderColor: visible ? storedColor : 'rgba(0, 0, 0, 0)',
                              },
                            }),
                            {
                              priceScale: {
                                borderColor: visible ? storedColor : 'rgba(0, 0, 0, 0)',
                              },
                            },
                            {
                              scaleBorderVisible: visible,
                              scaleBorderColor: storedColor,
                            }
                          );
                        }}
                        label="Scale Border"
                      />
                    </Tooltip>
                    <ColorPickerButton
                      color={
                        canvasExtras.scaleBorderColor && canvasExtras.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
                          ? canvasExtras.scaleBorderColor
                          : draft.scaleBorderColor && draft.scaleBorderColor !== 'rgba(0, 0, 0, 0)'
                          ? draft.scaleBorderColor
                          : '#262b3d'
                      }
                      disabled={!(canvasExtras.scaleBorderVisible ?? draft.scaleBorderVisible ?? true)}
                      title="Scale Border Color & Opacity"
                      fieldKey="scaleBorderColor"
                      activeKey={activeColorField?.fieldKey ?? null}
                      onToggle={handleToggleColorField}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Position the price scale along the right or left edge of the chart canvas (Vela default is right)">
                      <span>Price Scale Placement</span>
                    </Tooltip>
                    <Select
                      value={canvasExtras.priceScalePosition ?? draft.priceScalePosition ?? 'right'}
                      onChange={(val) => {
                        const pos = val as 'right' | 'left';
                        updateField('priceScalePosition', pos);
                        updateCanvasConfig(
                          (prev) => prev,
                          {},
                          { priceScalePosition: pos }
                        );
                      }}
                      options={[
                        { value: 'right', label: 'Right' },
                        { value: 'left', label: 'Left' },
                      ]}
                      className="w-32"
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display prices linearly, logarithmically, or as percentage change from baseline">
                      <span>Scale Mode</span>
                    </Tooltip>
                    <Select
                      value={
                        canvasConfig.priceScale?.log
                          ? 'log'
                          : canvasConfig.priceScale?.mode === 'percent'
                          ? 'percent'
                          : draft.scaleMode ?? 'normal'
                      }
                      onChange={(val) => {
                        const mode = val as 'normal' | 'log' | 'percent';
                        updateField('scaleMode', mode);
                        const isLog = mode === 'log';
                        const velaMode = mode === 'percent' ? 'percent' : 'price';
                        updateCanvasConfig(
                          (prev) => ({
                            ...prev,
                            priceScale: {
                              ...prev.priceScale,
                              mode: velaMode,
                              log: isLog,
                            },
                          }),
                          {
                            priceScale: {
                              mode: velaMode,
                              log: isLog,
                            },
                          }
                        );
                      }}
                      options={[
                        { value: 'normal', label: 'Normal' },
                        { value: 'log', label: 'Logarithmic' },
                        { value: 'percent', label: 'Percentage' },
                      ]}
                      className="w-32"
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Control the density and vertical spacing of price tick labels on the price scale">
                      <span>Price Label Density</span>
                    </Tooltip>
                    <Select
                      value={
                        (canvasExtras.priceLabelDensity ?? draft.priceLabelDensity ?? 'normal') === 'compact'
                          ? 'Compact'
                          : (canvasExtras.priceLabelDensity ?? draft.priceLabelDensity ?? 'normal') === 'dense'
                          ? 'Dense'
                          : 'Normal'
                      }
                      onChange={(val) => {
                        const mode = val === 'Compact' ? 'compact' : val === 'Dense' ? 'dense' : 'normal';
                        updateField('priceLabelDensity', mode);
                        updateCanvasConfig(
                          (prev) => prev,
                          {},
                          { priceLabelDensity: mode }
                        );
                      }}
                      options={['Compact', 'Normal', 'Dense']}
                      className="w-32"
                    />
                  </div>

                  <div className="border-t border-border-sub my-1" />
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Time Scale
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Display timestamp and date labels along the horizontal time axis">
                      <VelaCheckbox
                        checked={Boolean(canvasExtras.showTimeScaleLabels ?? draft.showTimeScaleLabels ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showTimeScaleLabels', checked);
                          updateCanvasConfig(
                            (prev) => prev,
                            {},
                            { showTimeScaleLabels: checked }
                          );
                        }}
                        label="Time Scale Labels"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Include day of the week (e.g., Mon, Tue) in time axis date chips">
                      <VelaCheckbox
                        checked={Boolean(canvasExtras.showTimeScaleDayOfWeek ?? draft.showTimeScaleDayOfWeek)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showTimeScaleDayOfWeek', checked);
                          updateCanvasConfig(
                            (prev) => prev,
                            {},
                            { showTimeScaleDayOfWeek: checked }
                          );
                        }}
                        label="Day of Week in Date Label"
                      />
                    </Tooltip>
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Show the exact date and time chip at the crosshair time position">
                      <VelaCheckbox
                        checked={Boolean(canvasExtras.showTimeScaleCrosshairLabel ?? draft.showTimeScaleCrosshairLabel ?? true)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          updateField('showTimeScaleCrosshairLabel', checked);
                          updateCanvasConfig(
                            (prev) => prev,
                            {},
                            { showTimeScaleCrosshairLabel: checked }
                          );
                        }}
                        label="Time Scale Crosshair Label"
                      />
                    </Tooltip>
                  </div>
                </div>
              )}

              {activeTab === 'Timezone' && (
                <div className="flex flex-col gap-5">
                  <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                    Timezone Adjustment
                  </div>

                  <div className="flex items-center justify-between">
                    <Tooltip text="Enable manual adjustment/override of broker's server timezone. When unchecked, calibrated server timezone is used.">
                      <span>Enable Timezone Adjustment</span>
                    </Tooltip>
                    <VelaCheckbox
                      checked={Boolean(canvasExtras.timezoneAdjustmentEnabled ?? draft.timezoneAdjustmentEnabled)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        updateField('timezoneAdjustmentEnabled', checked);
                        updateCanvasConfig(
                          (prev) => prev,
                          {},
                          { timezoneAdjustmentEnabled: checked }
                        );
                      }}
                    />
                  </div>

                  {(() => {
                    const effectiveBrokerTz = resolveEffectiveBrokerTimezone({
                      brokerTimezoneMode: canvasExtras.brokerTimezoneMode ?? draft.brokerTimezoneMode,
                      brokerTimezoneLabel: canvasExtras.brokerTimezoneLabel ?? draft.brokerTimezoneLabel,
                      autoDetectedBrokerTimezone: canvasExtras.autoDetectedBrokerTimezone ?? draft.autoDetectedBrokerTimezone,
                      calibratedBrokerTimezone: canvasExtras.calibratedBrokerTimezone ?? draft.calibratedBrokerTimezone,
                      brokerTimezoneCalibrated: canvasExtras.brokerTimezoneCalibrated ?? draft.brokerTimezoneCalibrated,
                      timezoneAdjustmentEnabled: canvasExtras.timezoneAdjustmentEnabled ?? draft.timezoneAdjustmentEnabled,
                    });
                    const localZone = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'Local';
                    const localZoneOption = findTimezoneOption(localZone);
                    const brokerZoneOption = findTimezoneOption(effectiveBrokerTz);
                    const isManualOverride = Boolean(canvasExtras.timezoneAdjustmentEnabled ?? draft.timezoneAdjustmentEnabled);
                    const isCalibrated = Boolean(draft.brokerTimezoneCalibrated);

                    return (
                      <>
                        <div className="flex items-center justify-between">
                          <Tooltip text="Timezone configured on your broker's MT5 feed server">
                            <span className={!isManualOverride ? 'opacity-40' : ''}>
                              Broker&apos;s Server Timezone
                            </span>
                          </Tooltip>
                          <Select
                            disabled={!isManualOverride}
                            value={
                              isManualOverride
                                ? (canvasExtras.brokerTimezoneLabel ?? draft.brokerTimezoneLabel ?? effectiveBrokerTz)
                                : effectiveBrokerTz
                            }
                            onChange={(val) => {
                              const tz = String(val);
                              updateField('brokerTimezoneLabel', tz);
                              updateCanvasConfig(
                                (prev) => prev,
                                {},
                                { brokerTimezoneLabel: tz }
                              );
                            }}
                            options={TIMEZONE_OPTIONS.filter((o) => o.value !== 'exchange').map(
                              (o) => ({ value: o.value, label: o.label })
                            )}
                            className="w-56"
                            menuClassName="w-56"
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <Tooltip text="Target local or exchange timezone used for all displayed timestamps on charts">
                            <span>User&apos;s Target Timezone</span>
                          </Tooltip>
                          <Select
                            value={canvasExtras.userTimezoneLabel ?? draft.userTimezoneLabel ?? 'exchange'}
                            onChange={(val) => {
                              const tz = String(val);
                              updateField('userTimezoneLabel', tz);
                              updateCanvasConfig(
                                (prev) => ({
                                  ...prev,
                                  timeScale: {
                                    ...prev.timeScale,
                                    timezone: tz,
                                  },
                                }),
                                { timeScale: { timezone: tz } },
                                { userTimezoneLabel: tz }
                              );
                            }}
                            options={TIMEZONE_OPTIONS.map((o) => ({
                              value: o.value,
                              label: o.label,
                            }))}
                            className="w-56"
                            menuClassName="w-56"
                          />
                        </div>

                        <div className="flex items-center justify-between">
                          <Tooltip text="Display time in 12-hour (AM/PM) or 24-hour military format">
                            <div>
                              <span>Time Format</span>
                              <div className="text-[10px] text-txt-muted">
                                Clock display for scales and replay inputs
                              </div>
                            </div>
                          </Tooltip>
                          <Select
                            value={canvasExtras.timeFormat ?? draft.timeFormat ?? '24h'}
                            onChange={(val) => {
                              const fmt = val as '12h' | '24h';
                              updateField('timeFormat', fmt);
                              updateCanvasConfig(
                                (prev) => prev,
                                {},
                                { timeFormat: fmt }
                              );
                            }}
                            options={[
                              { value: '24h', label: '24 Hours (18:00)' },
                              { value: '12h', label: '12 Hours (06:00 PM)' },
                            ]}
                            className="w-56"
                            menuClassName="w-56"
                          />
                        </div>

                        {/* Timezone Diagnostics & Calibration Card */}
                        <div className="bg-surface p-4 rounded-xl border border-border-def flex flex-col gap-3 mt-2">
                          <div className="flex items-center justify-between border-b border-border-def pb-2.5">
                            <div className="flex items-center gap-2">
                              <Clock className="w-4 h-4 text-accent" />
                              <span className="font-semibold text-xs text-txt-primary">
                                Timezone Calibration & Multi-Clock Diagnostics
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={isCalibrating}
                              onClick={async () => {
                                if (isCalibrating) return;
                                setIsCalibrating(true);
                                setCalibrationStatusText('Sampling live ticks (0s, 5s, 10s)...');
                                try {
                                  if (onTriggerCalibration) {
                                    const res: any = await onTriggerCalibration();
                                    if (res?.status === 'calibrated' && res?.timezone) {
                                      updateField('brokerTimezoneCalibrated', true);
                                      updateField('calibratedBrokerTimezone', res.timezone);
                                      updateField('autoDetectedBrokerTimezone', res.timezone);
                                      updateField('brokerCalibrationStatus', 'calibrated');
                                      updateField('timezoneAdjustmentEnabled', false);
                                      updateCanvasConfig(
                                        (prev) => prev,
                                        {},
                                        {
                                          brokerTimezoneCalibrated: true,
                                          calibratedBrokerTimezone: res.timezone,
                                          autoDetectedBrokerTimezone: res.timezone,
                                          brokerCalibrationStatus: 'calibrated',
                                          timezoneAdjustmentEnabled: false,
                                        }
                                      );
                                      showCalibrationNotification({
                                        type: 'success',
                                        text: `Timezone successfully calibrated to ${res.timezone} and saved in database.`,
                                      });
                                    } else if (res?.status === 'market_closed') {
                                      updateField('brokerCalibrationStatus', 'market_closed');
                                      updateField('timezoneAdjustmentEnabled', true);
                                      updateCanvasConfig(
                                        (prev) => prev,
                                        {},
                                        {
                                          brokerCalibrationStatus: 'market_closed',
                                          timezoneAdjustmentEnabled: true,
                                        }
                                      );
                                      showCalibrationNotification({
                                        type: 'warning',
                                        text: 'Markets appear closed or ticks are static. Safe fallback applied. Manual adjustment unlocked.',
                                      });
                                    } else {
                                      updateField('timezoneAdjustmentEnabled', true);
                                      updateCanvasConfig(
                                        (prev) => prev,
                                        {},
                                        { timezoneAdjustmentEnabled: true }
                                      );
                                      showCalibrationNotification({
                                        type: 'warning',
                                        text: 'Live tick sampling could not confirm server time. Manual adjustment unlocked.',
                                      });
                                    }
                                  }
                                } catch (err) {
                                  console.error('Manual calibration error:', err);
                                  showCalibrationNotification({
                                    type: 'warning',
                                    text: 'Calibration encountered an unexpected error. Manual adjustment unlocked.',
                                  });
                                } finally {
                                  setIsCalibrating(false);
                                  setCalibrationStatusText(null);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-surface-elevated hover:bg-surface-elevated/80 border border-border-def text-txt-primary hover:text-accent disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${isCalibrating ? 'animate-spin text-accent' : ''}`} />
                              <span>{isCalibrating ? 'Calibrating...' : 'Calibrate Now'}</span>
                            </button>
                          </div>

                          {/* Transient Notification Banner */}
                          {calibrationNotification && (
                            <div
                              className={`flex items-center justify-between px-3 py-2 rounded-lg text-xs border ${
                                calibrationNotification.type === 'success'
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                                  : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                {calibrationNotification.type === 'success' ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                ) : (
                                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                                )}
                                <span>{calibrationNotification.text}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setCalibrationNotification(null)}
                                className="text-txt-muted hover:text-txt-primary ml-2 p-0.5 rounded hover:bg-surface"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}

                          {/* Row-Based Clocks Display */}
                          <div className="flex flex-col gap-2">
                            {/* Row 1: Local PC Time */}
                            <div className="bg-surface-elevated/60 border border-border-def/60 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="text-xs text-txt-muted font-medium whitespace-nowrap">Local Time (PC)</span>
                                <span
                                  className="px-2 py-0.5 rounded text-[11px] font-mono bg-accent/10 text-accent border border-accent/20 font-semibold truncate"
                                  title={localZoneOption.label || localZone}
                                >
                                  {localZoneOption.label || localZone}
                                </span>
                              </div>
                              <div className="font-mono text-xs font-semibold text-txt-primary whitespace-nowrap">
                                {formatTimestampInTimezone(
                                  currentTimeMs,
                                  localZone,
                                  canvasExtras.timeFormat ?? draft.timeFormat ?? '24h',
                                  true
                                )}
                              </div>
                            </div>

                            {/* Row 2: Broker Server Time */}
                            <div className="bg-surface-elevated/60 border border-border-def/60 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="text-xs text-txt-muted font-medium whitespace-nowrap">Broker Server</span>
                                <span
                                  className="px-2 py-0.5 rounded text-[11px] font-mono bg-accent/10 text-accent border border-accent/20 font-semibold truncate"
                                  title={brokerZoneOption.label || effectiveBrokerTz}
                                >
                                  {brokerZoneOption.label || effectiveBrokerTz}
                                </span>
                                {isManualOverride ? (
                                  <span className="text-[10px] text-txt-muted font-medium whitespace-nowrap">(Manual Override)</span>
                                ) : isCalibrated ? (
                                  <span className="text-[10px] text-emerald-400 font-medium whitespace-nowrap">(Calibrated)</span>
                                ) : (
                                  <span className="text-[10px] text-txt-muted font-medium whitespace-nowrap">(Auto Fallback)</span>
                                )}
                              </div>
                              <div className="font-mono text-xs font-semibold text-txt-primary whitespace-nowrap">
                                {formatTimestampInTimezone(
                                  currentTimeMs,
                                  effectiveBrokerTz,
                                  canvasExtras.timeFormat ?? draft.timeFormat ?? '24h',
                                  true
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Calibration Info Row & UTC Reference Clock */}
                          <div className="flex items-center justify-between text-xs pt-2 border-t border-border-def/60">
                            <div className="flex items-center gap-2">
                              {isCalibrating ? (
                                <span className="inline-flex items-center gap-1.5 text-accent font-medium">
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  {calibrationStatusText || 'Sampling live ticks across 5s & 10s...'}
                                </span>
                              ) : isManualOverride ? (
                                <span className="inline-flex items-center gap-1.5 text-txt-secondary font-medium">
                                  <Sliders className="w-3.5 h-3.5 text-accent" />
                                  Manual adjustment active ({effectiveBrokerTz})
                                </span>
                              ) : isCalibrated ? (
                                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Calibrated & synced in database ({draft.calibratedBrokerTimezone || effectiveBrokerTz})
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 text-txt-muted">
                                  <Clock className="w-3.5 h-3.5 text-txt-muted" />
                                  Auto fallback active ({effectiveBrokerTz})
                                </span>
                              )}
                            </div>

                            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-txt-muted whitespace-nowrap">
                              <span>UTC:</span>
                              <span className="text-txt-secondary font-medium">
                                {formatTimestampInTimezone(
                                  currentTimeMs,
                                  'Etc/UTC',
                                  canvasExtras.timeFormat ?? draft.timeFormat ?? '24h',
                                  true
                                )}
                              </span>
                            </div>
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {activeTab === 'Replay' && (
                <div className="flex flex-col gap-4">
                  <div>
                    <div className="flex items-center gap-1.5 text-[10px] font-bold text-txt-muted uppercase tracking-wider mb-1">
                      <span>Bar Replay Speed Limits</span>
                      <HelpCircle className="w-3.5 h-3.5 text-txt-muted" />
                    </div>
                    <p className="text-xs text-txt-muted">
                      Configure the maximum (slowest) and minimum (fastest) bar duration boundaries
                      for playback simulation.
                    </p>
                  </div>

                  <div className="flex flex-col gap-2 bg-surface p-3.5 rounded-lg border border-border-def">
                    <div className="flex items-center justify-between">
                      <label className="font-semibold text-txt-primary text-xs">
                        Slowest Speed (Maximum Duration per Bar)
                      </label>
                      <span className="font-mono text-accent font-bold text-xs">
                        {draft.replayMaxDuration.toFixed(2)} s/bar
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.01"
                      max="3.00"
                      step="0.01"
                      value={draft.replayMaxDuration}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        updateField('replayMaxDuration', Math.max(val, draft.replayMinDuration));
                      }}
                      className="w-full h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent"
                    />
                    <div className="flex justify-between text-[10px] text-txt-muted">
                      <span>0.01s / bar</span>
                      <span>3.00s / bar</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 bg-surface p-3.5 rounded-lg border border-border-def">
                    <div className="flex items-center justify-between">
                      <label className="font-semibold text-txt-primary text-xs">
                        Fastest Speed (Minimum Duration per Bar)
                      </label>
                      <span className="font-mono text-accent font-bold text-xs">
                        {draft.replayMinDuration.toFixed(2)} s/bar
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.01"
                      max="1.00"
                      step="0.01"
                      value={draft.replayMinDuration}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        updateField('replayMinDuration', Math.min(val, draft.replayMaxDuration));
                      }}
                      className="w-full h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent"
                    />
                    <div className="flex justify-between text-[10px] text-txt-muted">
                      <span>0.01s / bar</span>
                      <span>1.00s / bar</span>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg bg-surface border border-border-def">
                    <VelaCheckbox
                      checked={draft.replaySmoothAnimation ?? true}
                      onChange={(e) => updateField('replaySmoothAnimation', e.target.checked)}
                      label="Smooth Replay Animation"
                    />
                    <p className="text-[11px] text-txt-muted mt-1 pl-6">
                      Smoothly animates candle reveals, autoscale transitions, and viewport scrolling during bar replay playback.
                    </p>
                  </div>
                </div>
              )}

              {activeTab === 'Shortcuts' && <ShortcutsSettingsTab favoriteTools={favoriteTools} />}

              {activeTab === 'QuickMenu' && <QuickMenuSettingsTab />}

              {activeTab === 'Capture' && (
                <CaptureSettingsTab
                  settings={draftCapture}
                  onChange={(nextCap) => {
                    setDraftCapture(nextCap);
                    onApply(draft, nextCap);
                  }}
                />
              )}

              {activeTab === 'Account' && (
                <AccountSettingsTab
                  autoSwitchMt5Account={draft.autoSwitchMt5Account ?? false}
                  onChangeAutoSwitch={(enabled) => updateField('autoSwitchMt5Account', enabled)}
                  cleanCandles={draft.cleanCandles ?? false}
                  onChangeCleanCandles={(enabled) => updateField('cleanCandles', enabled)}
                  onSwitchAccount={async (accountId) => {
                    if (onSwitchAccount) {
                      await onSwitchAccount(accountId);
                    }
                  }}
                  onAccountDeleted={onAccountDeleted}
                  onOpenConnectWizard={() => {
                    onClose();
                    onOpenConnectWizard?.();
                  }}
                />
              )}

              {activeTab === 'Advanced' && (
                <div className="flex flex-col gap-5">
                  <div>
                    <h3 className="text-sm font-semibold text-txt-primary">
                      Advanced Chart Configuration
                    </h3>
                    <p className="text-[11px] text-txt-muted mt-0.5">
                      Configure high-capacity historical bar windows and deep data engine parameters.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-surface border border-border-def flex flex-col gap-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-xs font-semibold text-txt-primary">Bars to Fetch</div>
                        <div className="text-[11px] text-txt-muted mt-0.5">
                          Maximum candle depth loaded into the chart engine
                        </div>
                      </div>
                      <Select
                        value={String(draft.barsToFetch ?? 5000)}
                        onChange={(val) => updateField('barsToFetch', Number(val))}
                        options={[
                          { value: '500', label: '500 bars' },
                          { value: '1000', label: '1,000 bars' },
                          { value: '2000', label: '2,000 bars' },
                          { value: '5000', label: '5,000 bars (Default)' },
                          { value: '10000', label: '10,000 bars' },
                          { value: '20000', label: '20,000 bars' },
                          { value: '50000', label: '50,000 bars' },
                          { value: '60000', label: '60,000 bars' },
                          { value: '80000', label: '80,000 bars' },
                          { value: '100000', label: '100,000 bars (Maximum)' },
                        ]}
                        className="w-56 bg-surface-elevated shrink-0"
                        menuClassName="w-56"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer (Template Dropdown + Save as Preset + Reset + Cancel / Ok) */}
          <div className="flex items-center justify-between px-5 py-3.5 border-t border-border-sub bg-surface">
            <div className="flex items-center gap-2 relative">
              {/* Custom Preset Selector */}
              <div ref={presetDropdownRef} className="relative flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsPresetDropdownOpen((p) => !p)}
                  className="flex items-center gap-2 bg-app-bg border border-border-def hover:border-border-focus rounded-lg px-3 py-1.5 text-xs text-txt-primary font-semibold cursor-pointer min-w-[165px] justify-between"
                >
                  <span className="truncate">{activePresetLabel}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-txt-muted shrink-0" />
                </button>

                {isPresetDropdownOpen && (
                  <div className="absolute left-0 bottom-full mb-1.5 w-52 bg-modal-bg border border-border-def rounded-lg shadow-2xl py-1 z-50 text-xs">
                    <div className="px-3 py-1 text-[10px] font-bold text-txt-muted uppercase tracking-wider">
                      Built-in Templates
                    </div>
                    {Object.entries(BUILTIN_PRESETS).map(([key, preset]) => {
                      const isSelected = draft.activePresetKey === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleApplyPreset(key)}
                          className={`w-full flex items-center justify-between px-3 py-1.5 text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-accent-muted text-accent font-medium'
                              : 'hover:bg-surface-hover hover:text-txt-primary text-txt-secondary'
                          }`}
                        >
                          <span>{preset.label}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-accent flex-shrink-0" />}
                        </button>
                      );
                    })}

                    {customPresetNames.length > 0 && (
                      <>
                        <div className="px-3 py-1 text-[10px] font-bold text-txt-muted uppercase tracking-wider mt-1 border-t border-border-sub/50 pt-1.5">
                          My Presets
                        </div>
                        {customPresetNames.map((name) => {
                          const isSelected = draft.activePresetKey === name;
                          return (
                            <button
                              key={name}
                              type="button"
                              onClick={() => handleApplyPreset(name)}
                              className={`w-full flex items-center justify-between px-3 py-1.5 text-left transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-accent-muted text-accent font-medium'
                                  : 'hover:bg-surface-hover hover:text-txt-primary text-txt-secondary'
                              }`}
                            >
                              <span className="truncate">{name}</span>
                              {isSelected && (
                                <Check className="w-3.5 h-3.5 text-accent flex-shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}

                {customPresets[draft.activePresetKey] && (
                  <button
                    type="button"
                    onClick={() => {
                      const updated = { ...customPresets };
                      delete updated[draft.activePresetKey];
                      onUpdateCustomPresets(updated);
                      updateField('activePresetKey', 'classic');
                    }}
                    className="p-1 text-txt-muted hover:text-status-error transition-colors cursor-pointer"
                    title={`Delete preset "${draft.activePresetKey}"`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {!isSavingPreset ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsSavingPreset(true);
                    setSavePresetName('');
                    setSaveNameError('');
                  }}
                  className="px-2.5 py-1 border border-dashed border-border-def hover:border-accent text-txt-muted hover:text-accent rounded text-[10px] font-semibold transition-all cursor-pointer whitespace-nowrap"
                >
                  + Save as Preset
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={savePresetName}
                    onChange={(e) => {
                      setSavePresetName(e.target.value);
                      setSaveNameError('');
                    }}
                    placeholder={saveNameError || 'Preset name...'}
                    className="h-7 w-32 px-2 rounded bg-app-bg border border-border-def text-xs text-txt-primary outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    onClick={handleSavePreset}
                    className="px-2 h-7 rounded bg-accent text-txt-inverse text-[10px] font-semibold cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsSavingPreset(false)}
                    className="p-1 text-txt-muted hover:text-txt-primary cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleReset}
                className="px-3 py-1.5 text-[11px] font-medium text-txt-muted hover:text-txt-primary cursor-pointer"
                title="Reset settings to default"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-1.5 border border-border-def hover:bg-surface-hover hover:text-txt-primary rounded-lg text-xs font-semibold text-txt-muted transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleOk}
                className="px-4 py-1.5 bg-accent hover:bg-accent-hover text-txt-inverse rounded-lg text-xs font-semibold shadow-lg transition-all cursor-pointer"
              >
                Ok
              </button>
            </div>
          </div>

          {/* Window Mode Resize Handles */}
          {isWindowMode && (
            <>
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragStateRef.current = {
                    kind: 'resize-e',
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: windowOffset.x,
                    origY: windowOffset.y,
                    origW: windowSize.width,
                    origH: windowSize.height,
                  };
                }}
                className="absolute top-3 bottom-3 right-0 w-1.5 cursor-ew-resize z-20"
              />
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragStateRef.current = {
                    kind: 'resize-s',
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: windowOffset.x,
                    origY: windowOffset.y,
                    origW: windowSize.width,
                    origH: windowSize.height,
                  };
                }}
                className="absolute left-3 right-3 bottom-0 h-1.5 cursor-ns-resize z-20"
              />
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragStateRef.current = {
                    kind: 'resize-se',
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: windowOffset.x,
                    origY: windowOffset.y,
                    origW: windowSize.width,
                    origH: windowSize.height,
                  };
                }}
                title="Drag to resize"
                className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize z-30 flex items-end justify-end p-0.5 text-txt-muted hover:text-accent"
              >
                <svg viewBox="0 0 10 10" className="w-2.5 h-2.5" fill="currentColor">
                  <circle cx="8" cy="8" r="1" />
                  <circle cx="8" cy="4.5" r="1" />
                  <circle cx="4.5" cy="8" r="1" />
                </svg>
              </div>
            </>
          )}
        </div>

        {/* Floating Draggable Vela Color Picker Panel (portaled to body so dialog transform never offsets fixed position) */}
        {activeColorField &&
          createPortal(
            <div
              ref={colorPickerPanelRef}
              style={{ left: `${pickerPos.x}px`, top: `${pickerPos.y}px` }}
              className="fixed w-fit max-w-[95vw] bg-modal-bg border border-border-def rounded-xl shadow-2xl p-4 flex flex-col gap-3 select-none z-[120]"
            >
              <div
                onMouseDown={handlePickerDragStart}
                className="flex items-center justify-between pb-2 border-b border-border-sub cursor-move group/drag"
                title="Drag to move color picker"
              >
                <div className="flex items-center gap-2 min-w-0 pointer-events-none">
                  <GripHorizontal className="w-4 h-4 text-txt-muted group-hover/drag:text-accent transition-colors flex-shrink-0" />
                  <div
                    className="w-3.5 h-3.5 rounded border border-border-def shadow-xs flex-shrink-0"
                    style={{ backgroundColor: resolveColorByKey(activeColorField.fieldKey) }}
                  />
                  <span className="text-xs font-semibold text-txt-primary truncate">
                    {activeColorField.title}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseColorPicker();
                  }}
                  className="text-txt-muted hover:text-txt-primary p-1 rounded-lg hover:bg-surface-hover cursor-pointer transition-colors flex-shrink-0"
                  title="Close Color Picker"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <VelaColorPicker
                color={resolveColorByKey(activeColorField.fieldKey)}
                recentColors={recentColors}
                onSaveRecentColor={onSaveRecentColor}
                onChange={(nextColor) => applyColorByKey(activeColorField.fieldKey, nextColor)}
              />
            </div>,
            document.body
          )}
      </div>
    </div>
  );
};
