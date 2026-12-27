import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_THEMES,
  getThemeTokens,
  resolveEffectiveThemeMode,
  type ThemeMode,
} from '../src/theme/tokens.ts';
import { applyThemeModeToDOM } from '../src/theme/themeApplier.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

test('Splash Screen: splash.css defines dedicated rules for light, dark, amoled, and custom themes', () => {
  const cssPath = resolve(__dirname, '../src/shell/components/splash.css');
  const cssContent = readFileSync(cssPath, 'utf-8');

  // Verify theme selectors are present
  assert.ok(cssContent.includes("[data-theme='light'] .splash"), "Should have selector for light theme splash");
  assert.ok(cssContent.includes("[data-effective-theme='light'] .splash"), "Should have selector for effective light theme splash");
  assert.ok(cssContent.includes("[data-theme='amoled'] .splash"), "Should have selector for amoled theme splash");
  assert.ok(cssContent.includes("[data-theme='custom'] .splash"), "Should have selector for custom theme splash");

  // Verify logo dual-gradient fills exist
  assert.ok(cssContent.includes('.logo-fill-top'), "Should define .logo-fill-top");
  assert.ok(cssContent.includes('.logo-fill-bottom'), "Should define .logo-fill-bottom");
  assert.ok(cssContent.includes("[data-theme='light'] .logo-fill-top"), "Should style top fill for light theme");
  assert.ok(cssContent.includes("url(#silver-light)"), "Light theme should reference #silver-light gradient");

  // Verify text colors adapt for light theme
  assert.ok(cssContent.includes("[data-theme='light'] .wordmark .fx"), "Light theme wordmark .fx styling");
  assert.ok(cssContent.includes("[data-theme='light'] .wordmark .freeplay"), "Light theme wordmark .freeplay styling");
  assert.ok(cssContent.includes("[data-theme='light'] .sub-text"), "Light theme sub-text styling");
});

test('Splash Screen: SplashScreen.tsx defines light and dark SVG gradients', () => {
  const splashTsxPath = resolve(__dirname, '../src/shell/components/SplashScreen.tsx');
  const tsxContent = readFileSync(splashTsxPath, 'utf-8');

  // Verify SVG defs contain both silver and silver-light gradients
  assert.ok(tsxContent.includes('id="silver"'), "Must define default silver gradient");
  assert.ok(tsxContent.includes('id="silver-light"'), "Must define light-mode silver/slate gradient");
  assert.ok(tsxContent.includes('id="blue"'), "Must define default blue gradient");
  assert.ok(tsxContent.includes('id="blue-light"'), "Must define light-mode blue gradient");

  // Verify classes on logo fills
  assert.ok(tsxContent.includes('logo-fill logo-fill-top'), "Top path has logo-fill-top class");
  assert.ok(tsxContent.includes('logo-fill logo-fill-bottom'), "Bottom path has logo-fill-bottom class");
});

test('Shutdown Overlay: Uses semantic theme tokens instead of hardcoded hex values', () => {
  const overlayPath = resolve(__dirname, '../src/shell/components/ShutdownOverlay.tsx');
  const overlayContent = readFileSync(overlayPath, 'utf-8');

  // Must use semantic background and border tokens
  assert.ok(overlayContent.includes('bg-overlay-bg'), "Overlay must use bg-overlay-bg");
  assert.ok(overlayContent.includes('bg-surface'), "Card must use bg-surface");
  assert.ok(overlayContent.includes('border-border-def'), "Card must use border-border-def");
  assert.ok(overlayContent.includes('bg-surface-elevated'), "Stages container must use bg-surface-elevated");
  assert.ok(overlayContent.includes('border-border-sub'), "Stages container must use border-border-sub");

  // Must use semantic text tokens
  assert.ok(overlayContent.includes('text-txt-primary'), "Must use text-txt-primary for title / active item");
  assert.ok(overlayContent.includes('text-txt-secondary'), "Must use text-txt-secondary for description / completed");
  assert.ok(overlayContent.includes('text-txt-muted'), "Must use text-txt-muted for pending items");

  // Must use semantic status colors
  assert.ok(overlayContent.includes('text-status-success'), "Must use text-status-success for completed stage icon");
  assert.ok(overlayContent.includes('text-status-warning'), "Must use text-status-warning for warning icon and text");
  assert.ok(overlayContent.includes('text-status-error'), "Must use text-status-error for error icon and text");

  // Must not have hardcoded dark modal backgrounds
  assert.ok(!overlayContent.includes('bg-[#131722]/90'), "Should not have hardcoded dark overlay background");
  assert.ok(!overlayContent.includes('bg-[#181b26]'), "Should not have hardcoded dark card background");
  assert.ok(!overlayContent.includes('bg-[#131620]'), "Should not have hardcoded dark stages box");
});

test('Pre-Hydration Theme Injection: Synchronous theme setup in index.html', () => {
  const indexPath = resolve(__dirname, '../index.html');
  const indexContent = readFileSync(indexPath, 'utf-8');

  // Verify early script in head
  assert.ok(indexContent.includes('fx_v2_theme_mode'), "index.html must read fx_v2_theme_mode from localStorage");
  assert.ok(indexContent.includes('prefers-color-scheme: dark'), "index.html must support system theme detection");
  assert.ok(indexContent.includes('dataset.theme'), "index.html must set dataset.theme");
  assert.ok(indexContent.includes('dataset.effectiveTheme'), "index.html must set dataset.effectiveTheme");
});

test('Electron Window: Dynamically synchronizes native background color with system/theme', () => {
  const mainCjsPath = resolve(__dirname, '../electron/main.cjs');
  const mainCjsContent = readFileSync(mainCjsPath, 'utf-8');

  // Verify dynamic native background color
  assert.ok(mainCjsContent.includes('nativeTheme.shouldUseDarkColors'), "main.cjs checks nativeTheme.shouldUseDarkColors");
  assert.ok(mainCjsContent.includes('nativeTheme.themeSource'), "main.cjs updates nativeTheme.themeSource");
});

test('Tooltip Component: Uses semantic theme tokens and consistent arrow styling across themes', () => {
  const tooltipPath = resolve(__dirname, '../src/features/common/Tooltip.tsx');
  const tooltipContent = readFileSync(tooltipPath, 'utf-8');

  // Must use semantic tokens
  assert.ok(tooltipContent.includes('bg-surface-elevated'), "Tooltip must use bg-surface-elevated");
  assert.ok(tooltipContent.includes('border-border-def'), "Tooltip must use border-border-def");
  assert.ok(tooltipContent.includes('text-txt-primary'), "Tooltip must use text-txt-primary");

  // Must not contain hardcoded dark colors
  assert.ok(!tooltipContent.includes('bg-[#1e222d]'), "Tooltip must not hardcode bg-[#1e222d]");
  assert.ok(!tooltipContent.includes('border-[#2a2e39]'), "Tooltip must not hardcode border-[#2a2e39]");
  assert.ok(!tooltipContent.includes('text-[#d1d4dc]'), "Tooltip must not hardcode text-[#d1d4dc]");

  // Must contain arrow caret indicators for placements
  assert.ok(tooltipContent.includes("placement === 'top'"), "Tooltip supports top arrow");
  assert.ok(tooltipContent.includes("placement === 'bottom'"), "Tooltip supports bottom arrow");
});

test('Workspace: Harmonized tooltip usage in ChartSettingsModal and LayoutPopover', () => {
  const chartSettingsPath = resolve(__dirname, '../src/features/charting-workspace/settings/ChartSettingsModal.tsx');
  const chartSettingsContent = readFileSync(chartSettingsPath, 'utf-8');

  // Animation section checkboxes must use Tooltip
  assert.ok(chartSettingsContent.includes('<Tooltip text="Glide the chart to each zoom step instead of jumping">'), "Animate zoom uses Tooltip");
  assert.ok(chartSettingsContent.includes('<Tooltip text="Keep gliding briefly after a drag release, and ease scroll-to-latest and keyboard pans">'), "Pan momentum uses Tooltip");

  const layoutPopoverPath = resolve(__dirname, '../src/features/charting-workspace/menus/LayoutPopover.tsx');
  const layoutPopoverContent = readFileSync(layoutPopoverPath, 'utf-8');
  assert.ok(layoutPopoverContent.includes('<Tooltip text={tooltip}>'), "LayoutPopover sync option uses custom Tooltip");
});
