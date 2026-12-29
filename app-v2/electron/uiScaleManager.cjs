const fs = require('fs');
const path = require('path');

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1040;
const AUTO_MIN_SCALE = 0.65;
const AUTO_MAX_SCALE = 1.0;
const MANUAL_MIN_SCALE = 0.6;
const MANUAL_MAX_SCALE = 1.5;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function roundScale(value) {
  return Math.round(value * 100) / 100;
}

function normalizeUiScaleMode(raw) {
  if (raw === 'auto' || raw == null || raw === '') return 'auto';
  const num = Number(raw);
  if (!Number.isFinite(num)) return 'auto';
  return roundScale(clamp(num, MANUAL_MIN_SCALE, MANUAL_MAX_SCALE));
}

function computeAutoScaleFactor(workArea) {
  const w = Number(workArea?.width || 0);
  const h = Number(workArea?.height || 0);
  if (!(w > 0) || !(h > 0)) return 1.0;
  const raw = Math.min(1.0, w / REFERENCE_WIDTH, h / REFERENCE_HEIGHT);
  return roundScale(clamp(raw, AUTO_MIN_SCALE, AUTO_MAX_SCALE));
}

function resolveEffectiveScaleFactor(mode, workArea) {
  const normalized = normalizeUiScaleMode(mode);
  if (normalized === 'auto') {
    return computeAutoScaleFactor(workArea);
  }
  return normalized;
}

function getConfigPath(app) {
  return path.join(app.getPath('userData'), 'ui-scale.json');
}

function loadUiScaleMode(app) {
  try {
    const file = getConfigPath(app);
    if (!fs.existsSync(file)) return 'auto';
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return normalizeUiScaleMode(parsed?.mode);
  } catch (_) {
    return 'auto';
  }
}

function saveUiScaleMode(app, mode) {
  const normalized = normalizeUiScaleMode(mode);
  try {
    const file = getConfigPath(app);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ mode: normalized }), 'utf8');
  } catch (_) {}
  return normalized;
}

module.exports = {
  REFERENCE_WIDTH,
  REFERENCE_HEIGHT,
  AUTO_MIN_SCALE,
  AUTO_MAX_SCALE,
  MANUAL_MIN_SCALE,
  MANUAL_MAX_SCALE,
  normalizeUiScaleMode,
  computeAutoScaleFactor,
  resolveEffectiveScaleFactor,
  loadUiScaleMode,
  saveUiScaleMode,
};
