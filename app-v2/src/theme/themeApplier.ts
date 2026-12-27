import {
  getThemeTokens,
  resolveEffectiveThemeMode,
  type CustomThemePalette,
  type ThemeMode,
  type ThemeTokens,
} from './tokens.ts';

export const CSS_TOKEN_MAP: Record<keyof ThemeTokens, string> = {
  bgApp: '--bg-app',
  bgSlot: '--bg-slot',
  bgSurface: '--bg-surface',
  bgSurfaceElevated: '--bg-surface-elevated',
  bgModal: '--bg-modal',
  bgOverlay: '--bg-overlay',
  textPrimary: '--text-primary',
  textSecondary: '--text-secondary',
  textMuted: '--text-muted',
  textInverse: '--text-inverse',
  borderDefault: '--border-default',
  borderSubdued: '--border-subdued',
  borderFocus: '--border-focus',
  accentPrimary: '--accent-primary',
  accentHover: '--accent-hover',
  accentMuted: '--accent-muted',
  surfaceHover: '--surface-hover',
  surfaceActive: '--surface-active',
  statusSuccess: '--status-success',
  statusError: '--status-error',
  statusWarning: '--status-warning',
  statusInfo: '--status-info',
};

/**
 * Applies semantic ThemeTokens directly to DOM root documentElement via CSS custom properties.
 */
export function applyThemeToDOM(tokens: ThemeTokens, mode: ThemeMode = 'light'): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;

  for (const [tokenKey, cssVar] of Object.entries(CSS_TOKEN_MAP) as Array<[keyof ThemeTokens, string]>) {
    root.style.setProperty(cssVar, tokens[tokenKey]);
  }

  const effectiveMode = resolveEffectiveThemeMode(mode);
  root.dataset.theme = mode;
  root.dataset.effectiveTheme = effectiveMode;

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem('fx_v2_theme_mode', mode);
    } catch {
      // ignore storage access errors
    }
  }

  // Sync Electron native OS title bar / window frame theme
  if (typeof window !== 'undefined' && window.electronAPI?.setThemeMode) {
    const isLight =
      effectiveMode === 'light' ||
      (effectiveMode === 'custom' &&
        (tokens.bgApp.toLowerCase().includes('fff') ||
          tokens.textPrimary.toLowerCase() === '#0f172a' ||
          tokens.textPrimary.toLowerCase() === '#131722'));
    const electronMode = mode === 'system'
      ? 'system'
      : isLight
        ? 'light'
        : effectiveMode === 'amoled'
          ? 'amoled'
          : 'dark';
    window.electronAPI.setThemeMode(electronMode);
  }
}

/**
 * Resolves semantic ThemeTokens for mode (and optional custom palette) and applies them to document root CSS variables.
 */
export function applyThemeModeToDOM(
  mode: ThemeMode,
  customPalette?: Partial<CustomThemePalette>
): void {
  const tokens = getThemeTokens(mode, customPalette);
  applyThemeToDOM(tokens, mode);
}
