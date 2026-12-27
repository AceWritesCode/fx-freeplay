import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_THEMES,
  DEFAULT_CUSTOM_PALETTE,
  colorWithAlpha,
  formatToHex,
  getSystemPreferredTheme,
  getThemeChartBackground,
  getThemeTokens,
  isValidThemeMode,
  resolveEffectiveThemeMode,
  type CustomThemePalette,
  type ThemeTokens,
} from '../src/theme/tokens.ts';
import {
  CSS_TOKEN_MAP,
  applyThemeModeToDOM,
  applyThemeToDOM,
} from '../src/theme/themeApplier.ts';

test('Theme Tokens: Built-in presets resolve all 23 tokens accurately', () => {
  const modes = ['dark', 'amoled', 'light'] as const;
  for (const mode of modes) {
    const tokens = getThemeTokens(mode);
    assert.ok(tokens, `Tokens for ${mode} should exist`);
    assert.strictEqual(tokens.bgApp, BUILTIN_THEMES[mode].bgApp);
    assert.strictEqual(tokens.accentPrimary, BUILTIN_THEMES[mode].accentPrimary);

    // Verify all 23 tokens in CSS_TOKEN_MAP exist on the resolved tokens
    for (const tokenKey of Object.keys(CSS_TOKEN_MAP) as Array<keyof ThemeTokens>) {
      assert.ok(
        tokens[tokenKey] && typeof tokens[tokenKey] === 'string',
        `Token ${tokenKey} must be a non-empty string in ${mode}`
      );
    }
  }
});

test('Theme Tokens: Custom palette correctly generates all 23 semantic tokens', () => {
  // Test with default custom palette
  const defaultCustomTokens = getThemeTokens('custom');
  assert.strictEqual(defaultCustomTokens.bgApp, DEFAULT_CUSTOM_PALETTE.bgApp);
  assert.strictEqual(defaultCustomTokens.accentPrimary, DEFAULT_CUSTOM_PALETTE.accentPrimary);
  assert.strictEqual(defaultCustomTokens.textPrimary, DEFAULT_CUSTOM_PALETTE.textPrimary);

  // Test with custom override palette
  const customOverride: Partial<CustomThemePalette> = {
    bgApp: '#112233',
    bgSurface: '#192837',
    textPrimary: '#abcdef',
    accentPrimary: '#ff0077',
    borderDefault: '#445566',
  };

  const customTokens = getThemeTokens('custom', customOverride);
  assert.strictEqual(customTokens.bgApp, '#112233');
  assert.strictEqual(customTokens.bgSurface, '#192837');
  assert.strictEqual(customTokens.textPrimary, '#abcdef');
  assert.strictEqual(customTokens.accentPrimary, '#ff0077');
  assert.strictEqual(customTokens.borderDefault, '#445566');
  assert.strictEqual(customTokens.accentMuted, 'rgba(255, 0, 119, 0.18)');

  // Unspecified tokens fallback to default custom palette
  assert.strictEqual(customTokens.statusSuccess, DEFAULT_CUSTOM_PALETTE.statusSuccess);
  assert.strictEqual(customTokens.statusError, DEFAULT_CUSTOM_PALETTE.statusError);
});

test('Theme Tokens: Color formatting and alpha calculations', () => {
  assert.strictEqual(formatToHex('#fff'), '#FFFFFF');
  assert.strictEqual(formatToHex('#131722'), '#131722');
  assert.strictEqual(formatToHex('rgb(255, 0, 128)'), '#FF0080');

  assert.strictEqual(colorWithAlpha('#ff0000', 0.5), 'rgba(255, 0, 0, 0.5)');
  assert.strictEqual(colorWithAlpha('rgb(0, 255, 0)', 0.2), 'rgba(0, 255, 0, 0.2)');
});

test('Theme Tokens: Chart background color resolution', () => {
  assert.strictEqual(getThemeChartBackground('dark'), '#131722');
  assert.strictEqual(getThemeChartBackground('amoled'), '#000000');
  assert.strictEqual(getThemeChartBackground('light'), '#ffffff');

  assert.strictEqual(getThemeChartBackground('custom'), '#131722');
  assert.strictEqual(
    getThemeChartBackground('custom', { bgApp: '#050a14' } as CustomThemePalette),
    '#050a14'
  );
});

test('Theme Tokens: isValidThemeMode validation', () => {
  assert.strictEqual(isValidThemeMode('dark'), true);
  assert.strictEqual(isValidThemeMode('amoled'), true);
  assert.strictEqual(isValidThemeMode('light'), true);
  assert.strictEqual(isValidThemeMode('custom'), true);
  assert.strictEqual(isValidThemeMode('system'), true);

  assert.strictEqual(isValidThemeMode('solarized'), false);
  assert.strictEqual(isValidThemeMode(''), false);
  assert.strictEqual(isValidThemeMode(null), false);
  assert.strictEqual(isValidThemeMode(123), false);
});

test('Theme Tokens: System theme resolution dynamically follows prefers-color-scheme', () => {
  // 1. Without window.matchMedia (headless fallback) -> defaults to light
  assert.strictEqual(getSystemPreferredTheme(), 'light');
  assert.strictEqual(resolveEffectiveThemeMode('system'), 'light');
  assert.strictEqual(getThemeTokens('system').bgApp, BUILTIN_THEMES.light.bgApp);
  assert.strictEqual(getThemeChartBackground('system'), '#ffffff');

  // 2. Mock window.matchMedia returning dark preference
  (globalThis as any).window = {
    matchMedia: (query: string) => ({
      matches: query.includes('dark'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  try {
    assert.strictEqual(getSystemPreferredTheme(), 'dark');
    assert.strictEqual(resolveEffectiveThemeMode('system'), 'dark');
    assert.strictEqual(getThemeTokens('system').bgApp, BUILTIN_THEMES.dark.bgApp);
    assert.strictEqual(getThemeChartBackground('system'), '#131722');

    // 3. Mock window.matchMedia returning light preference
    (globalThis as any).window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    assert.strictEqual(getSystemPreferredTheme(), 'light');
    assert.strictEqual(resolveEffectiveThemeMode('system'), 'light');
    assert.strictEqual(getThemeTokens('system').bgApp, BUILTIN_THEMES.light.bgApp);
    assert.strictEqual(getThemeChartBackground('system'), '#ffffff');
  } finally {
    delete (globalThis as any).window;
  }
});

test('Theme Applier: Applies all CSS variables to documentElement and syncs Electron', () => {
  const cssVarsSet: Record<string, string> = {};
  const mockDataset: Record<string, string> = {};

  const mockRoot = {
    style: {
      setProperty: (prop: string, val: string) => {
        cssVarsSet[prop] = val;
      },
    },
    dataset: mockDataset,
  };

  let electronThemeReported: string | null = null;
  const localStorageStore: Record<string, string> = {};
  const mockWindow = {
    electronAPI: {
      setThemeMode: (m: string) => {
        electronThemeReported = m;
      },
    },
    localStorage: {
      setItem: (k: string, v: string) => {
        localStorageStore[k] = v;
      },
      getItem: (k: string) => localStorageStore[k] ?? null,
    },
  };

  (globalThis as any).document = {
    documentElement: mockRoot,
  };
  (globalThis as any).window = mockWindow;

  try {
    // 1. Preset dark
    applyThemeModeToDOM('dark');
    assert.strictEqual(mockDataset.theme, 'dark');
    assert.strictEqual(mockDataset.effectiveTheme, 'dark');
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'dark');
    assert.strictEqual(cssVarsSet['--bg-app'], BUILTIN_THEMES.dark.bgApp);
    assert.strictEqual(cssVarsSet['--accent-primary'], BUILTIN_THEMES.dark.accentPrimary);
    assert.strictEqual(electronThemeReported, 'dark');

    // 2. Preset light
    applyThemeModeToDOM('light');
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(mockDataset.effectiveTheme, 'light');
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'light');
    assert.strictEqual(cssVarsSet['--bg-app'], BUILTIN_THEMES.light.bgApp);
    assert.strictEqual(electronThemeReported, 'light');

    // 3. Preset amoled
    applyThemeModeToDOM('amoled');
    assert.strictEqual(mockDataset.theme, 'amoled');
    assert.strictEqual(mockDataset.effectiveTheme, 'amoled');
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'amoled');
    assert.strictEqual(cssVarsSet['--bg-app'], BUILTIN_THEMES.amoled.bgApp);
    assert.strictEqual(electronThemeReported, 'amoled');

    // 4. Custom theme (dark palette)
    applyThemeModeToDOM('custom', { bgApp: '#1a1a2e', accentPrimary: '#e94560' });
    assert.strictEqual(mockDataset.theme, 'custom');
    assert.strictEqual(mockDataset.effectiveTheme, 'custom');
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'custom');
    assert.strictEqual(cssVarsSet['--bg-app'], '#1a1a2e');
    assert.strictEqual(cssVarsSet['--accent-primary'], '#e94560');
    assert.strictEqual(electronThemeReported, 'dark');

    // 5. Custom theme (light palette with fff background)
    applyThemeModeToDOM('custom', { bgApp: '#ffffff', textPrimary: '#0f172a' });
    assert.strictEqual(mockDataset.theme, 'custom');
    assert.strictEqual(mockDataset.effectiveTheme, 'custom');
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'custom');
    assert.strictEqual(cssVarsSet['--bg-app'], '#ffffff');
    assert.strictEqual(electronThemeReported, 'light');

    // 6. System theme
    applyThemeModeToDOM('system');
    assert.strictEqual(mockDataset.theme, 'system');
    assert.strictEqual(mockDataset.effectiveTheme, 'light'); // Headless fallback is light
    assert.strictEqual(localStorageStore['fx_v2_theme_mode'], 'system');
    assert.ok(cssVarsSet['--bg-app']);

    // 7. Direct applyThemeToDOM
    const customTokens = getThemeTokens('light');
    applyThemeToDOM(customTokens, 'light');
    assert.strictEqual(mockDataset.theme, 'light');
    assert.strictEqual(mockDataset.effectiveTheme, 'light');
    assert.strictEqual(cssVarsSet['--bg-app'], BUILTIN_THEMES.light.bgApp);
  } finally {
    delete (globalThis as any).document;
    delete (globalThis as any).window;
  }
});
