export type BuiltinThemeMode = 'dark' | 'amoled' | 'light';
export type ThemeMode = BuiltinThemeMode | 'custom' | 'system';

export interface ThemeTokens {
  bgApp: string;
  bgSlot: string;
  bgSurface: string;
  bgSurfaceElevated: string;
  bgModal: string;
  bgOverlay: string;

  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;

  borderDefault: string;
  borderSubdued: string;
  borderFocus: string;

  accentPrimary: string;
  accentHover: string;
  accentMuted: string;
  surfaceHover: string;
  surfaceActive: string;

  statusSuccess: string;
  statusError: string;
  statusWarning: string;
  statusInfo: string;
}

export interface CustomThemePalette {
  bgApp: string;
  bgSurface: string;
  bgSurfaceElevated: string;
  bgModal: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderDefault: string;
  accentPrimary: string;
  statusSuccess: string;
  statusWarning: string;
  statusError: string;
}

// Alias for backward compatibility with workspace components
export type CustomPalette = CustomThemePalette;

export interface SavedCustomTheme {
  id: string;
  name: string;
  palette: CustomThemePalette;
  createdAt: number;
}

export const DEFAULT_CUSTOM_PALETTE: CustomThemePalette = {
  bgApp: '#131722',
  bgSurface: '#1e222d',
  bgSurfaceElevated: '#2a2e39',
  bgModal: '#1e222d',
  textPrimary: '#ffffff',
  textSecondary: '#b2b5be',
  textMuted: '#6b7280',
  borderDefault: '#363c4e',
  accentPrimary: '#6366f1',
  statusSuccess: '#089981',
  statusWarning: '#FF6D00',
  statusError: '#F23645',
};

export const DEFAULT_CUSTOM_THEME = DEFAULT_CUSTOM_PALETTE;

/**
 * Converts any hex or rgb/rgba color string into a clean 6-digit hex string (#RRGGBB).
 */
export function formatToHex(colorStr: string): string {
  if (!colorStr || typeof colorStr !== 'string') return '#000000';
  const str = colorStr.trim();
  if (str.startsWith('#')) {
    const clean = str.replace('#', '');
    if (clean.length === 3) {
      return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toUpperCase();
    }
    if (clean.length >= 6) {
      return `#${clean.substring(0, 6)}`.toUpperCase();
    }
  }
  const rgbMatch = str.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    const r = Math.min(255, Math.max(0, parseInt(rgbMatch[1], 10))).toString(16).padStart(2, '0');
    const g = Math.min(255, Math.max(0, parseInt(rgbMatch[2], 10))).toString(16).padStart(2, '0');
    const b = Math.min(255, Math.max(0, parseInt(rgbMatch[3], 10))).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`.toUpperCase();
  }
  return str.toUpperCase();
}

/**
 * Converts any hex or rgb/rgba color string to rgba format with specified alpha opacity.
 */
export function colorWithAlpha(colorStr: string, alpha: number): string {
  if (!colorStr || typeof colorStr !== 'string') {
    return `rgba(99, 102, 241, ${alpha})`;
  }

  const str = colorStr.trim();

  // If already rgba or rgb format: rgba(r, g, b, a) or rgb(r, g, b)
  const rgbMatch = str.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\)$/i);
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // If hex format: #fff, #ffffff, #ffffffff, or without leading #
  const cleanHex = str.replace('#', '');
  if (/^[0-9a-fA-F]{3,8}$/.test(cleanHex)) {
    let r = 0;
    let g = 0;
    let b = 0;
    if (cleanHex.length === 3) {
      r = parseInt(cleanHex[0] + cleanHex[0], 16);
      g = parseInt(cleanHex[1] + cleanHex[1], 16);
      b = parseInt(cleanHex[2] + cleanHex[2], 16);
    } else if (cleanHex.length >= 6) {
      r = parseInt(cleanHex.substring(0, 2), 16);
      g = parseInt(cleanHex.substring(2, 4), 16);
      b = parseInt(cleanHex.substring(4, 6), 16);
    }
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  return `rgba(99, 102, 241, ${alpha})`;
}

export const hexToRgba = colorWithAlpha;

export const BUILTIN_THEMES: Record<BuiltinThemeMode, ThemeTokens> = {
  dark: {
    bgApp: '#131722',
    bgSlot: '#181b26',
    bgSurface: '#1e222d',
    bgSurfaceElevated: '#2a2e39',
    bgModal: '#1e222d',
    bgOverlay: 'rgba(0, 0, 0, 0.65)',

    textPrimary: '#ffffff',
    textSecondary: '#b2b5be',
    textMuted: '#6b7280',
    textInverse: '#ffffff',

    borderDefault: '#363c4e',
    borderSubdued: '#282d3b',
    borderFocus: '#6366f1',

    accentPrimary: '#6366f1',
    accentHover: '#4f46e5',
    accentMuted: 'rgba(99, 102, 241, 0.15)',
    surfaceHover: '#2a2e39',
    surfaceActive: '#363a45',

    statusSuccess: '#089981',
    statusError: '#F23645',
    statusWarning: '#FF6D00',
    statusInfo: '#2962FF',
  },

  amoled: {
    bgApp: '#000000',
    bgSlot: '#000000',
    bgSurface: '#0a0a0a',
    bgSurfaceElevated: '#171717',
    bgModal: '#0a0a0a',
    bgOverlay: 'rgba(0, 0, 0, 0.85)',

    textPrimary: '#ffffff',
    textSecondary: '#a3a3a3',
    textMuted: '#525252',
    textInverse: '#ffffff',

    borderDefault: '#383838',
    borderSubdued: '#222222',
    borderFocus: '#3b82f6',

    accentPrimary: '#3b82f6',
    accentHover: '#2563eb',
    accentMuted: 'rgba(59, 130, 246, 0.15)',
    surfaceHover: '#171717',
    surfaceActive: '#262626',

    statusSuccess: '#10b981',
    statusError: '#ef4444',
    statusWarning: '#f59e0b',
    statusInfo: '#3b82f6',
  },

  light: {
    bgApp: '#f8fafc',
    bgSlot: '#ffffff',
    bgSurface: '#ffffff',
    bgSurfaceElevated: '#f1f5f9',
    bgModal: '#ffffff',
    bgOverlay: 'rgba(15, 23, 42, 0.4)',

    textPrimary: '#0f172a',
    textSecondary: '#334155',
    textMuted: '#64748b',
    textInverse: '#ffffff',

    borderDefault: '#cbd5e1',
    borderSubdued: '#e2e8f0',
    borderFocus: '#2563eb',

    accentPrimary: '#2563eb',
    accentHover: '#1d4ed8',
    accentMuted: 'rgba(37, 99, 235, 0.12)',
    surfaceHover: '#f1f5f9',
    surfaceActive: '#e2e8f0',

    statusSuccess: '#10b981',
    statusError: '#ef4444',
    statusWarning: '#f59e0b',
    statusInfo: '#2563eb',
  },
};

export interface ThemeOptionMeta {
  id: ThemeMode;
  label: string;
  description: string;
  previewBg: string;
  accentColor: string;
}

export const THEME_OPTIONS: ThemeOptionMeta[] = [
  {
    id: 'system',
    label: 'System',
    description: 'Follow operating system appearance',
    previewBg: '#1e222d',
    accentColor: '#6366f1',
  },
  {
    id: 'light',
    label: 'Light',
    description: 'High-contrast light (#FFFFFF)',
    previewBg: '#ffffff',
    accentColor: '#2563eb',
  },
  {
    id: 'dark',
    label: 'Dark',
    description: 'Classic violet obsidian (#131722)',
    previewBg: '#131722',
    accentColor: '#6366f1',
  },
  {
    id: 'amoled',
    label: 'AMOLED',
    description: 'Pure pitch black OLED (#000000)',
    previewBg: '#000000',
    accentColor: '#3b82f6',
  },
];

export function isValidThemeMode(value: unknown): value is ThemeMode {
  return (
    value === 'dark' ||
    value === 'amoled' ||
    value === 'light' ||
    value === 'custom' ||
    value === 'system'
  );
}

/**
 * Returns 'dark' or 'light' according to current OS user preference.
 */
export function getSystemPreferredTheme(): 'light' | 'dark' {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

/**
 * Resolves any ThemeMode to an effective concrete palette mode ('dark' | 'amoled' | 'light' | 'custom').
 */
export function resolveEffectiveThemeMode(
  mode: ThemeMode
): 'dark' | 'amoled' | 'light' | 'custom' {
  if (mode === 'system') {
    return getSystemPreferredTheme();
  }
  return mode;
}

/**
 * Resolves full ThemeTokens object for any given mode or custom palette configuration.
 */
export function getThemeTokens(
  mode: ThemeMode,
  customPalette?: Partial<CustomThemePalette>
): ThemeTokens {
  const effectiveMode = resolveEffectiveThemeMode(mode);

  if (effectiveMode === 'custom') {
    const custom = { ...DEFAULT_CUSTOM_PALETTE, ...customPalette };
    return {
      bgApp: custom.bgApp,
      bgSlot: custom.bgApp,
      bgSurface: custom.bgSurface,
      bgSurfaceElevated: custom.bgSurfaceElevated,
      bgModal: custom.bgModal,
      bgOverlay: 'rgba(0, 0, 0, 0.75)',

      textPrimary: custom.textPrimary,
      textSecondary: custom.textSecondary,
      textMuted: custom.textMuted || '#6b7280',
      textInverse: '#ffffff',

      borderDefault: custom.borderDefault,
      borderSubdued: custom.borderDefault,
      borderFocus: custom.accentPrimary,

      accentPrimary: custom.accentPrimary,
      accentHover: custom.accentPrimary,
      accentMuted: colorWithAlpha(custom.accentPrimary, 0.18),
      surfaceHover: custom.bgSurfaceElevated,
      surfaceActive: custom.bgSurfaceElevated,

      statusSuccess: custom.statusSuccess || '#089981',
      statusError: custom.statusError || '#F23645',
      statusWarning: custom.statusWarning || '#FF6D00',
      statusInfo: custom.accentPrimary,
    };
  }

  return BUILTIN_THEMES[effectiveMode] ?? BUILTIN_THEMES.light;
}

/**
 * Returns the corresponding chart canvas background color for a given theme mode.
 */
export function getThemeChartBackground(
  mode: ThemeMode,
  customPalette?: Partial<CustomThemePalette>
): string {
  const effectiveMode = resolveEffectiveThemeMode(mode);
  switch (effectiveMode) {
    case 'amoled':
      return '#000000';
    case 'light':
      return '#ffffff';
    case 'custom':
      return customPalette?.bgApp || DEFAULT_CUSTOM_PALETTE.bgApp;
    case 'dark':
      return '#131722';
    default:
      return '#ffffff';
  }
}
