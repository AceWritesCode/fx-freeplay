export type ScreenshotFormat = 'png' | 'jpeg' | 'webp';
export type ScreenshotScale = 1 | 2 | 4;

export interface ScreenshotTargetMeta {
  readonly type: 'canvas' | 'workspace';
  readonly symbol?: string;
  readonly timeframe?: string;
}

export interface ScreenshotEngineRequest {
  readonly targetElement: HTMLElement;
  readonly targetMeta: ScreenshotTargetMeta;
  readonly format: ScreenshotFormat;
  readonly quality: number; // 0.1 to 1.0
  readonly resolutionScale: ScreenshotScale;
  readonly includeWatermark?: boolean;
  readonly watermarkText?: string;
  readonly backgroundColor?: string;
  readonly velaScreenshotDataUrl?: string | null;
}

export interface ScreenshotEngineResult {
  readonly blob: Blob;
  readonly dataUrl: string;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
  readonly format: ScreenshotFormat;
  readonly canvas: HTMLCanvasElement;
}

/**
 * Generates a deterministic filename for a chart or workspace screenshot.
 * Pattern: FX-Freeplay_Screenshot_SYMBOL_TIMEFRAME_YYYY-MM-DD_HH-mm-ss.ext
 */
export function formatScreenshotFilename(
  target: ScreenshotTargetMeta,
  format: ScreenshotFormat,
  now: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timeStr = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

  let targetIdentifier = 'Workspace';
  if (target.type === 'canvas') {
    const sym = target.symbol?.replace(/[^a-zA-Z0-9_-]/g, '') || 'Chart';
    const tf = target.timeframe?.toUpperCase().replace(/[^a-zA-Z0-9_-]/g, '') || '';
    targetIdentifier = tf ? `${sym}_${tf}` : sym;
  }

  const ext = format === 'jpeg' ? 'jpg' : format;
  return `FX-Freeplay_Screenshot_${targetIdentifier}_${dateStr}_${timeStr}.${ext}`;
}

/**
 * Triggers a browser file download for a given Blob.
 */
export function saveBlobToDevice(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export interface MediaSaveResult {
  readonly ok: boolean;
  readonly filePath?: string;
  readonly dir?: string;
  readonly filename: string;
  readonly error?: string;
}

/**
 * Saves media (screenshot, video, or GIF) to the configured folder via Electron IPC,
 * creating the destination directory automatically. Falls back to browser download
 * outside Electron.
 */
export async function saveMediaToFolder(params: {
  mediaType: 'screenshot' | 'video' | 'gif';
  blob: Blob;
  filename: string;
  customDir?: string | null;
}): Promise<MediaSaveResult> {
  const { mediaType, blob, filename, customDir } = params;
  const captureApi = typeof window !== 'undefined' ? window.electronAPI?.capture : undefined;
  if (captureApi && typeof captureApi.saveMedia === 'function') {
    try {
      const buffer = await blob.arrayBuffer();
      const res = await captureApi.saveMedia({
        mediaType,
        filename,
        buffer,
        customDir: customDir ?? null,
      });
      return {
        ok: Boolean(res.ok),
        filePath: res.filePath,
        dir: res.dir,
        filename: res.filename ?? filename,
        error: res.error,
      };
    } catch (err) {
      return {
        ok: false,
        filename,
        error: err instanceof Error ? err.message : 'Failed to save media file.',
      };
    }
  }

  saveBlobToDevice(blob, filename);
  return { ok: true, filename };
}

/**
 * Copies an image Blob to the system clipboard, converting JPEG/WebP to PNG if needed
 * because ClipboardItem strictly requires 'image/png'.
 */
export async function copyBlobToClipboard(
  blob: Blob,
  fallbackCanvas?: HTMLCanvasElement
): Promise<{ copied: boolean; error?: string }> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return { copied: false, error: 'Clipboard API is not supported in this environment.' };
  }

  try {
    let pngBlob = blob;
    if (blob.type !== 'image/png' && fallbackCanvas) {
      const converted = await new Promise<Blob | null>((resolve) => {
        fallbackCanvas.toBlob((b) => resolve(b), 'image/png');
      });
      if (!converted) {
        return { copied: false, error: 'Failed to convert image to PNG for clipboard.' };
      }
      pngBlob = converted;
    }

    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return { copied: true };
  } catch (err) {
    return {
      copied: false,
      error: err instanceof Error ? err.message : 'Failed to copy image to clipboard.',
    };
  }
}

function getMimeTypeForFormat(format: ScreenshotFormat): string {
  switch (format) {
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'png':
    default:
      return 'image/png';
  }
}

/**
 * Composites all visible <canvas> elements inside `targetElement` onto an offscreen
 * high-DPI canvas, optionally renders a subtle watermark/metadata badge, and encodes
 * the resulting Blob + dataUrl.
 */
export async function captureScreenshot(
  request: ScreenshotEngineRequest
): Promise<ScreenshotEngineResult> {
  const {
    targetElement,
    targetMeta,
    format,
    quality,
    resolutionScale,
    includeWatermark = false,
    watermarkText,
    backgroundColor = '#131722',
    velaScreenshotDataUrl,
  } = request;

  const rect = targetElement.getBoundingClientRect();
  const baseWidth = Math.max(1, Math.round(rect.width || targetElement.clientWidth || 800));
  const baseHeight = Math.max(1, Math.round(rect.height || targetElement.clientHeight || 600));
  const scale = resolutionScale === 2 || resolutionScale === 4 ? resolutionScale : 1;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = baseWidth * scale;
  outCanvas.height = baseHeight * scale;

  const ctx = outCanvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for screenshot export.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);

  let drewVelaScreenshot = false;
  if (velaScreenshotDataUrl && typeof Image !== 'undefined') {
    try {
      const img = new Image();
      img.src = velaScreenshotDataUrl;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode Vela screenshot image.'));
      });
      // Draw at the chart element's logical size (scaled by resolutionScale).
      // Vela's screenshot() already includes the full chart composite at device
      // pixel resolution; stretching it to outCanvas size would distort it when
      // the data URL dimensions differ from the output canvas. Instead we draw
      // the image fitting the output canvas while preserving its aspect ratio,
      // centred with the chart background behind it.
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      if (iw > 0 && ih > 0) {
        const ow = outCanvas.width;
        const oh = outCanvas.height;
        // Scale to fill the output canvas (no letterboxing needed — Vela
        // screenshot matches the chart element aspect ratio by design).
        const fitScale = Math.min(ow / iw, oh / ih);
        const dw = iw * fitScale;
        const dh = ih * fitScale;
        const dx = (ow - dw) / 2;
        const dy = (oh - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
        drewVelaScreenshot = true;
      }
    } catch {
      drewVelaScreenshot = false;
    }
  }

  if (!drewVelaScreenshot) {
    const canvases = Array.from(targetElement.querySelectorAll('canvas'));
    for (const srcCanvas of canvases) {
      if (srcCanvas.width === 0 || srcCanvas.height === 0) continue;
      const style = typeof window !== 'undefined' ? window.getComputedStyle(srcCanvas) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        continue;
      }
      const cRect = srcCanvas.getBoundingClientRect();
      if (cRect.width <= 0 || cRect.height <= 0) continue;

      const dx = (cRect.left - rect.left) * scale;
      const dy = (cRect.top - rect.top) * scale;
      const dw = cRect.width * scale;
      const dh = cRect.height * scale;
      ctx.drawImage(srcCanvas, dx, dy, dw, dh);
    }
  }

  if (includeWatermark) {
    const label =
      watermarkText ??
      (targetMeta.type === 'canvas' && targetMeta.symbol
        ? `FX Freeplay • ${targetMeta.symbol}${targetMeta.timeframe ? ` (${targetMeta.timeframe})` : ''}`
        : 'FX Freeplay');
    const fontSize = Math.max(11, Math.round(12 * scale));
    ctx.save();
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const metrics = ctx.measureText(label);
    const padX = Math.round(10 * scale);
    const padY = Math.round(6 * scale);
    const boxW = metrics.width + padX * 2;
    const boxH = fontSize + padY * 2;
    const margin = Math.round(12 * scale);
    const x = outCanvas.width - boxW - margin;
    const y = outCanvas.height - boxH - margin;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.fillStyle = 'rgba(248, 250, 252, 0.9)';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + padX, y + boxH / 2);
    ctx.restore();
  }

  const mimeType = getMimeTypeForFormat(format);
  const clampedQuality = Math.max(0.1, Math.min(1, quality));

  const blob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error(`Failed to encode screenshot as ${mimeType}.`));
      },
      mimeType,
      format === 'png' ? undefined : clampedQuality
    );
  });

  const dataUrl = outCanvas.toDataURL(mimeType, format === 'png' ? undefined : clampedQuality);
  const filename = formatScreenshotFilename(targetMeta, format);

  return {
    blob,
    dataUrl,
    filename,
    width: outCanvas.width,
    height: outCanvas.height,
    format,
    canvas: outCanvas,
  };
}
