/**
 * GIF Engine — Headless Video-to-GIF Extraction & Encoding (Restored from V1)
 *
 * Extracts discrete frames sequentially from a source video Blob (WebM or MP4),
 * applies spatial cropping and resolution scaling (with even output dimensions),
 * generates a global 256-color RGB565 palette from up to 100k sampled pixels,
 * maps pixels via a persistent RGB565 lookup cache, and encodes via gifenc.
 */

import gifencPkg from 'gifenc';

const { GIFEncoder, quantize, applyPalette } = gifencPkg;
export { GIFEncoder, quantize, applyPalette };

export type GifFps = 10 | 15 | 24;
export type GifResolutionScale = 0.5 | 0.75 | 1.0;

export interface GifCropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GifEncodingOptions {
  readonly startTime: number; // In seconds
  readonly endTime: number; // In seconds
  readonly cropRect?: GifCropRect; // In source video pixel space
  readonly fps: GifFps;
  readonly resolutionScale?: number; // 0.5, 0.75, 1.0 (default: 1.0)
  readonly loop?: boolean; // Default: true (repeat 0)
  readonly totalDurationSeconds?: number;
  readonly onProgress?: (progress: number) => void; // 0.0 to 1.0
  readonly signal?: AbortSignal;
}

export interface GifEncodingResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  readonly frameCount: number;
}

/**
 * Seeks an HTMLVideoElement to the specified timestamp and awaits the "seeked" event
 * with a fallback timeout to prevent deadlock.
 */
function seekVideo(video: HTMLVideoElement, timeSeconds: number, timeoutMs = 800): Promise<void> {
  return new Promise((resolve) => {
    if (video.readyState >= 2 && Math.abs(video.currentTime - timeSeconds) < 0.005) {
      resolve();
      return;
    }

    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      settled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      video.removeEventListener('seeked', handleSeeked);
      video.removeEventListener('error', handleError);
    };

    const handleSeeked = () => {
      if (!settled) {
        cleanup();
        resolve();
      }
    };

    const handleError = () => {
      if (!settled) {
        cleanup();
        resolve();
      }
    };

    video.addEventListener('seeked', handleSeeked, { once: true });
    video.addEventListener('error', handleError, { once: true });

    timerId = setTimeout(() => {
      if (!settled) {
        cleanup();
        resolve();
      }
    }, timeoutMs);

    try {
      video.currentTime = timeSeconds;
    } catch {
      cleanup();
      resolve();
    }
  });
}

function findNearestColorIndex(r: number, g: number, b: number, palette: number[][]): number {
  let bestIdx = 0;
  let minDistance = Infinity;

  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = p[0] - r;
    const dg = p[1] - g;
    const db = p[2] - b;
    const dist = dr * dr + dg * dg + db * db;

    if (dist < minDistance) {
      minDistance = dist;
      bestIdx = i;
      if (dist === 0) break;
    }
  }

  return bestIdx;
}

/**
 * Fast palette mapping using a persistent 16-bit (RGB565) lookup cache.
 */
export function fastApplyPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  palette: number[][],
  cache: Int16Array
): Uint8Array {
  const data = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4);
  const length = data.length;
  const index = new Uint8Array(length);

  for (let i = 0; i < length; i++) {
    const color = data[i];
    const b = (color >> 16) & 0xff;
    const g = (color >> 8) & 0xff;
    const r = color & 0xff;

    const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    let idx = cache[key];

    if (idx < 0) {
      idx = findNearestColorIndex(r, g, b, palette);
      cache[key] = idx;
    }

    index[i] = idx;
  }

  return index;
}

/**
 * Samples pixel data to generate a global palette without processing millions of pixels.
 */
export function samplePixelsForQuantize(
  rgba: Uint8ClampedArray | Uint8Array,
  maxPixels = 100000
): Uint8Array {
  const totalPixels = rgba.length / 4;
  if (totalPixels <= maxPixels) {
    return rgba instanceof Uint8Array
      ? rgba
      : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  }

  const stride = Math.ceil(totalPixels / maxPixels);
  const sampledCount = Math.floor(totalPixels / stride);
  const output = new Uint8Array(sampledCount * 4);

  const src32 = new Uint32Array(rgba.buffer, rgba.byteOffset, totalPixels);
  const dst32 = new Uint32Array(output.buffer, 0, sampledCount);

  for (let i = 0, j = 0; i < sampledCount; i++, j += stride) {
    dst32[i] = src32[j];
  }

  return output;
}

export function formatGifFilename(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timeStr = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `FX-Freeplay_GIF_${dateStr}_${timeStr}.gif`;
}

/**
 * Computes output dimensions and source crop rectangle for GIF encoding,
 * enforcing even output dimensions.
 */
export function computeGifDimensions(
  videoWidth: number,
  videoHeight: number,
  options: Pick<GifEncodingOptions, 'cropRect' | 'resolutionScale'>
): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outWidth: number;
  outHeight: number;
} {
  const scale = options.resolutionScale ?? 1.0;
  const sx = options.cropRect
    ? Math.max(0, Math.min(Math.round(options.cropRect.x), videoWidth - 1))
    : 0;
  const sy = options.cropRect
    ? Math.max(0, Math.min(Math.round(options.cropRect.y), videoHeight - 1))
    : 0;
  const sw = options.cropRect
    ? Math.max(1, Math.min(Math.round(options.cropRect.width), videoWidth - sx))
    : videoWidth;
  const sh = options.cropRect
    ? Math.max(1, Math.min(Math.round(options.cropRect.height), videoHeight - sy))
    : videoHeight;

  let outWidth = Math.max(2, Math.round(sw * scale));
  let outHeight = Math.max(2, Math.round(sh * scale));
  if (outWidth % 2 !== 0) outWidth += 1;
  if (outHeight % 2 !== 0) outHeight += 1;

  return { sx, sy, sw, sh, outWidth, outHeight };
}

/**
 * Extracts frames from a video Blob and encodes them into an animated GIF Blob.
 */
export async function encodeGifFromVideoBlob(
  sourceBlob: Blob,
  options: GifEncodingOptions
): Promise<GifEncodingResult> {
  const {
    startTime,
    endTime,
    cropRect,
    fps = 15,
    resolutionScale = 1.0,
    loop = true,
    totalDurationSeconds,
    onProgress,
    signal,
  } = options;

  if (signal?.aborted) {
    throw new DOMException('GIF encoding aborted before start', 'AbortError');
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const objectUrl = URL.createObjectURL(sourceBlob);
  video.src = objectUrl;
  let canvas: HTMLCanvasElement | null = null;

  try {
    // Wait for first decoded frame (readyState >= 2 / loadeddata) so frame 0 is never blank
    await new Promise<void>((resolve, reject) => {
      if (video.readyState >= 2) {
        resolve();
        return;
      }

      const onLoaded = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
        resolve();
      };

      const onError = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
        reject(new Error('Failed to load source video data for GIF encoding'));
      };

      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('error', onError);
    });

    const intrinsicWidth = video.videoWidth || 1920;
    const intrinsicHeight = video.videoHeight || 1080;

    // Some WebM blobs report Infinity; fall back to provided totalDurationSeconds
    let sourceDuration = video.duration;
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
      sourceDuration = totalDurationSeconds ?? (endTime > 0 ? endTime : 10);
    }

    const clampedStart = Math.max(0, Math.min(startTime, sourceDuration));
    let clampedEnd = Math.min(sourceDuration, Math.max(clampedStart + 0.1, endTime));
    if (clampedEnd <= clampedStart) {
      clampedEnd = clampedStart + 0.1;
    }

    const { sx, sy, sw, sh, outWidth, outHeight } = computeGifDimensions(
      intrinsicWidth,
      intrinsicHeight,
      { cropRect, resolutionScale }
    );

    const frameInterval = 1 / Math.max(1, fps);
    const timestamps: number[] = [];
    for (let t = clampedStart; t <= clampedEnd; t += frameInterval) {
      timestamps.push(t);
    }
    if (timestamps.length === 0) {
      timestamps.push(clampedStart);
    }

    canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for GIF frame rendering');
    }

    const encoder = GIFEncoder();
    const frameDelayMs = Math.round(1000 / fps);
    const repeatCount = loop ? 0 : -1;

    const paletteCache = new Int16Array(65536).fill(-1);
    let globalPalette: number[][] | null = null;

    for (let i = 0; i < timestamps.length; i++) {
      if (signal?.aborted) {
        throw new DOMException('GIF encoding aborted by user', 'AbortError');
      }

      const timestamp = timestamps[i];
      await seekVideo(video, timestamp);

      if (signal?.aborted) {
        throw new DOMException('GIF encoding aborted by user', 'AbortError');
      }

      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outWidth, outHeight);
      const imageData = ctx.getImageData(0, 0, outWidth, outHeight);
      const rgba = imageData.data;

      if (!globalPalette) {
        const sampledData = samplePixelsForQuantize(rgba, 100000);
        globalPalette = quantize(sampledData, 256, { format: 'rgb565' });

        const indexedBitmap = fastApplyPalette(rgba, globalPalette, paletteCache);
        encoder.writeFrame(indexedBitmap, outWidth, outHeight, {
          palette: globalPalette,
          delay: frameDelayMs,
          repeat: repeatCount,
        });
      } else {
        const indexedBitmap = fastApplyPalette(rgba, globalPalette, paletteCache);
        encoder.writeFrame(indexedBitmap, outWidth, outHeight, {
          delay: frameDelayMs,
        });
      }

      onProgress?.((i + 1) / timestamps.length);
    }

    encoder.finish();
    const gifBytes = encoder.bytes();
    const gifBlob = new Blob([gifBytes as unknown as BlobPart], { type: 'image/gif' });

    return {
      blob: gifBlob,
      width: outWidth,
      height: outHeight,
      durationMs: Math.round((clampedEnd - clampedStart) * 1000),
      frameCount: timestamps.length,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
    video.removeAttribute('src');
    video.load();
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
}

export const encodeVideoToGif = encodeGifFromVideoBlob;
