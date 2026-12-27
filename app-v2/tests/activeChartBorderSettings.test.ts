import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_CHART_SETTINGS } from '../src/features/charting-workspace/state/workspaceDefaults.ts';
import { normalizeChartSettings } from '../src/persistence/preferencesRepository.ts';
import { colorWithAlpha } from '../src/theme/tokens.ts';
import type { ChartSettingsState } from '../src/features/charting-workspace/types/workspace.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

test('Active Chart Border Settings - Defaults preserve existing hardcoded visual appearance', () => {
  assert.equal(DEFAULT_CHART_SETTINGS.activeChartBorderWidth, 1.5);
  assert.equal(DEFAULT_CHART_SETTINGS.activeChartBorderOpacity, 25);
  assert.equal(DEFAULT_CHART_SETTINGS.activeChartBorderColor, '#818cf8');

  // Verify that the color and opacity resolve exactly to the previous hardcoded indigo-400 at 25%
  const defaultRgba = colorWithAlpha(
    DEFAULT_CHART_SETTINGS.activeChartBorderColor,
    (DEFAULT_CHART_SETTINGS.activeChartBorderOpacity ?? 25) / 100
  );
  assert.equal(defaultRgba, 'rgba(129, 140, 248, 0.25)');

  // Verify the shadow resolves to indigo with 15% opacity
  const shadowRgba = colorWithAlpha(
    DEFAULT_CHART_SETTINGS.activeChartBorderColor,
    Math.min(1, ((DEFAULT_CHART_SETTINGS.activeChartBorderOpacity ?? 25) / 100) * 0.6)
  );
  assert.equal(shadowRgba, 'rgba(129, 140, 248, 0.15)');
});

test('Active Chart Border Settings - normalizeChartSettings preserves custom width, opacity, and color', () => {
  const customSettings: Partial<ChartSettingsState> = {
    activeChartBorderWidth: 3.5,
    activeChartBorderOpacity: 80,
    activeChartBorderColor: '#3b82f6',
  };

  const normalized = normalizeChartSettings({ settings: customSettings as any });
  assert.equal(normalized.settings.activeChartBorderWidth, 3.5);
  assert.equal(normalized.settings.activeChartBorderOpacity, 80);
  assert.equal(normalized.settings.activeChartBorderColor, '#3b82f6');

  // Verify computed RGBA for custom values
  const customRgba = colorWithAlpha(
    normalized.settings.activeChartBorderColor || '#818cf8',
    (normalized.settings.activeChartBorderOpacity ?? 25) / 100
  );
  assert.equal(customRgba, 'rgba(59, 130, 246, 0.8)');
});

test('Active Chart Border Settings - Color Preview Swatch calculation updates dynamically with opacity and color', () => {
  // Test low opacity (e.g. 10%)
  const lowOpacityRgba = colorWithAlpha('#818cf8', 10 / 100);
  assert.equal(lowOpacityRgba, 'rgba(129, 140, 248, 0.1)');

  // Test full opacity (100%)
  const fullOpacityRgba = colorWithAlpha('#818cf8', 100 / 100);
  assert.equal(fullOpacityRgba, 'rgba(129, 140, 248, 1)');

  // Test zero opacity (0%)
  const zeroOpacityRgba = colorWithAlpha('#818cf8', 0);
  assert.equal(zeroOpacityRgba, 'rgba(129, 140, 248, 0)');

  // Test custom theme color (e.g. emerald #10b981)
  const emeraldRgba = colorWithAlpha('#10b981', 50 / 100);
  assert.equal(emeraldRgba, 'rgba(16, 185, 129, 0.5)');
});

test('Active Chart Border Settings - DOM integration and testids exist in ChartSettingsModal and VelaChartCanvas', () => {
  const modalPath = resolve(__dirname, '../src/features/charting-workspace/settings/ChartSettingsModal.tsx');
  const modalSource = readFileSync(modalPath, 'utf-8');

  // Verify presence of Active Chart Border section and controls
  assert.ok(modalSource.includes('Active Chart Border'), 'ChartSettingsModal includes Active Chart Border section header');
  assert.ok(modalSource.includes('data-testid="active-chart-border-preview"'), 'Preview swatch exists with testid');
  assert.ok(modalSource.includes('activeChartBorderWidth'), 'Width control is bound to activeChartBorderWidth');
  assert.ok(modalSource.includes('activeChartBorderOpacity'), 'Transparency control is bound to activeChartBorderOpacity');

  const canvasPath = resolve(__dirname, '../src/features/charting-workspace/layout/VelaChartCanvas.tsx');
  const canvasSource = readFileSync(canvasPath, 'utf-8');

  // Verify VelaChartCanvas applies dynamic border styling based on settings
  assert.ok(canvasSource.includes('activeChartBorderWidth'), 'VelaChartCanvas uses activeChartBorderWidth');
  assert.ok(canvasSource.includes('activeChartBorderOpacity'), 'VelaChartCanvas uses activeChartBorderOpacity');
  assert.ok(canvasSource.includes('data-testid="active-chart-border"'), 'Active chart border element has testid');
});
