import type { CustomPalette } from '../types/workspace';

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c; g = x;
  } else if (hue < 120) {
    r = x; g = c;
  } else if (hue < 180) {
    g = c; b = x;
  } else if (hue < 240) {
    g = x; b = c;
  } else if (hue < 300) {
    r = x; b = c;
  } else {
    r = c; b = x;
  }
  const toHex = (v: number) =>
    Math.round(clamp((v + m) * 255, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function buildPaletteFromCanvas(canvas: HTMLCanvasElement): CustomPalette {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;

  let totalLum = 0;
  let count = 0;
  let domSin = 0;
  let domCos = 0;
  let domSatSum = 0;

  let bestAccentScore = -1;
  let accentHue = 220;
  let accentSat = 0.72;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    totalLum += lum;
    count += 1;

    const [h, s, l] = rgbToHsl(r, g, b);
    const rad = (h * Math.PI) / 180;
    const weight = s * (1 - Math.abs(l - 0.5) * 1.4);
    if (weight > 0.05) {
      domSin += Math.sin(rad) * weight;
      domCos += Math.cos(rad) * weight;
      domSatSum += weight;
    }

    // Score vibrant, mid-tone pixels for accent color
    const accentScore = s * (1 - Math.abs(l - 0.5) * 1.6);
    if (accentScore > bestAccentScore && l > 0.18 && l < 0.85) {
      bestAccentScore = accentScore;
      accentHue = h;
      accentSat = clamp(s, 0.45, 0.85);
    }
  }

  const avgLum = count > 0 ? totalLum / count : 0.25;
  const baseHue =
    domSatSum > 0 ? ((Math.atan2(domSin, domCos) * 180) / Math.PI + 360) % 360 : 220;
  const isDark = avgLum < 0.52;

  if (isDark) {
    return {
      bgApp: hslToHex(baseHue, 0.22, 0.09),
      bgSurface: hslToHex(baseHue, 0.20, 0.13),
      bgSurfaceElevated: hslToHex(baseHue, 0.18, 0.18),
      bgModal: hslToHex(baseHue, 0.20, 0.13),
      textPrimary: '#f8fafc',
      textSecondary: hslToHex(baseHue, 0.10, 0.84),
      textMuted: hslToHex(baseHue, 0.10, 0.66),
      borderDefault: hslToHex(baseHue, 0.16, 0.24),
      accentPrimary: hslToHex(accentHue, accentSat, 0.58),
      statusSuccess: '#089981',
      statusWarning: '#f59e0b',
      statusError: '#f23645',
    };
  }

  return {
    bgApp: hslToHex(baseHue, 0.22, 0.96),
    bgSurface: hslToHex(baseHue, 0.24, 0.985),
    bgSurfaceElevated: hslToHex(baseHue, 0.20, 0.93),
    bgModal: hslToHex(baseHue, 0.22, 0.99),
    textPrimary: hslToHex(baseHue, 0.28, 0.12),
    textSecondary: hslToHex(baseHue, 0.18, 0.26),
    textMuted: hslToHex(baseHue, 0.14, 0.40),
    borderDefault: hslToHex(baseHue, 0.18, 0.85),
    accentPrimary: hslToHex(accentHue, clamp(accentSat, 0.5, 0.82), 0.45),
    statusSuccess: '#089981',
    statusWarning: '#d97706',
    statusError: '#e11d48',
  };
}

/**
 * Extracts a cohesive app UI CustomPalette (dark or light based on media luminance)
 * from an image or video preview URL using a downsampled offscreen canvas.
 */
export async function extractThemePaletteFromMediaUrl(
  mediaUrl: string,
  kind: 'image' | 'video' = 'image'
): Promise<CustomPalette> {
  const SIZE = 48;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize canvas context');

  if (kind === 'video') {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.src = mediaUrl;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Failed to load video frame'));
    });
    ctx.drawImage(video, 0, 0, SIZE, SIZE);
    return buildPaletteFromCanvas(canvas);
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = mediaUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load background image'));
  });
  ctx.drawImage(img, 0, 0, SIZE, SIZE);
  return buildPaletteFromCanvas(canvas);
}

export interface MediaEdgeLuminances {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

/**
 * Samples average perceptual luminance (0..1) of the top, left, right, and bottom
 * strips of a background image/video so translucent chrome bars can auto-pick crisp
 * light or dark text/icons per edge.
 */
export async function sampleEdgeLuminancesFromMediaUrl(
  mediaUrl: string,
  kind: 'image' | 'video' = 'image'
): Promise<MediaEdgeLuminances> {
  const SIZE = 48;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { top: 0.25, left: 0.25, right: 0.25, bottom: 0.25 };

  const isRemoteHttp = /^https?:\/\//i.test(mediaUrl);

  if (kind === 'video') {
    const video = document.createElement('video');
    if (isRemoteHttp) video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.src = mediaUrl;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Failed to load video frame'));
    });
    ctx.drawImage(video, 0, 0, SIZE, SIZE);
  } else {
    const img = new Image();
    if (isRemoteHttp) img.crossOrigin = 'anonymous';
    img.src = mediaUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image'));
    });
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
  }

  const avgLum = (x: number, y: number, w: number, h: number): number => {
    const data = ctx.getImageData(x, y, w, h).data;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      count += 1;
    }
    return count > 0 ? sum / count : 0.25;
  };

  const strip = 6;
  return {
    top: avgLum(0, 0, SIZE, strip),
    left: avgLum(0, 0, strip, SIZE),
    right: avgLum(SIZE - strip, 0, strip, SIZE),
    bottom: avgLum(0, SIZE - strip, SIZE, strip),
  };
}

export interface ContrastingCandleColors {
  bullColor: string;
  bearColor: string;
}

function angularDistDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/**
 * Picks two high-contrast, harmonious bullish/bearish candle colors derived from
 * the background media while pushing both hues and lightness away from the image's
 * dominant color so candles never camouflage into the wallpaper.
 */
export async function extractContrastingCandleColorsFromMediaUrl(
  mediaUrl: string,
  kind: 'image' | 'video' = 'image',
  variantIndex: number = 0
): Promise<ContrastingCandleColors> {
  const SIZE = 48;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { bullColor: '#089981', bearColor: '#f23645' };

  const isRemoteHttp = /^https?:\/\//i.test(mediaUrl);

  if (kind === 'video') {
    const video = document.createElement('video');
    if (isRemoteHttp) video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.src = mediaUrl;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Failed to load video frame'));
    });
    ctx.drawImage(video, 0, 0, SIZE, SIZE);
  } else {
    const img = new Image();
    if (isRemoteHttp) img.crossOrigin = 'anonymous';
    img.src = mediaUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image'));
    });
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
  }

  const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
  let totalLum = 0;
  let count = 0;
  let domSin = 0;
  let domCos = 0;
  let domWeight = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    totalLum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    count += 1;

    const [h, s, l] = rgbToHsl(r, g, b);
    const w = s * (1 - Math.abs(l - 0.5) * 1.3);
    if (w > 0.05) {
      const rad = (h * Math.PI) / 180;
      domSin += Math.sin(rad) * w;
      domCos += Math.cos(rad) * w;
      domWeight += w;
    }
  }

  const avgLum = count > 0 ? totalLum / count : 0.3;
  const bgHue = domWeight > 0 ? ((Math.atan2(domSin, domCos) * 180) / Math.PI + 360) % 360 : 210;
  const isDarkBg = avgLum < 0.52;

  // Choose a bull hue well-separated from the background hue (prefer cool-green/cyan family),
  // and a bear hue strongly contrasting both the bull hue and the background hue (warm-red/coral/magenta family).
  const candidatePairs: ReadonlyArray<[number, number]> = [
    [164, 352], // Emerald & Crimson
    [186, 12],  // Cyan & Coral
    [142, 326], // Mint & Magenta
    [198, 28],  // Sky-Teal & Burnt Orange
  ];

  const rankedPairs = candidatePairs
    .map((pair) => {
      const [bH, rH] = pair;
      const score =
        Math.min(angularDistDeg(bH, bgHue), angularDistDeg(rH, bgHue)) +
        0.25 * (angularDistDeg(bH, bgHue) + angularDistDeg(rH, bgHue));
      return { pair, score };
    })
    .sort((a, b) => b.score - a.score);

  const safeIdx = Math.abs(Math.floor(variantIndex)) % rankedPairs.length;
  const [bullHue, bearHue] = rankedPairs[safeIdx].pair;
  // Strong lightness separation so candles pop unmistakably on both dark and light wallpapers
  const bullColor = isDarkBg
    ? hslToHex(bullHue, 0.78, 0.58)
    : hslToHex(bullHue, 0.80, 0.32);
  const bearColor = isDarkBg
    ? hslToHex(bearHue, 0.86, 0.62)
    : hslToHex(bearHue, 0.82, 0.40);

  return { bullColor, bearColor };
}
