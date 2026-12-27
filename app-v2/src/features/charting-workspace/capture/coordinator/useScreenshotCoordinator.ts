import { useCallback, useState } from 'react';
import type { CaptureSettingsState, ScreenshotDestination } from '../../types/workspace';
import {
  captureScreenshot,
  copyBlobToClipboard,
  saveMediaToFolder,
  type ScreenshotEngineResult,
} from '../engine/screenshotEngine';

export interface UseScreenshotCoordinatorDeps {
  readonly chartAreaEl: HTMLElement | null;
  readonly activeChart?: {
    readonly renderer?: unknown;
    readonly screenshot?: () => string | null;
    readonly screenshotCanvas?: () => HTMLCanvasElement | null;
  } | null;
  readonly activeSymbol: string | null;
  readonly activeTimeframe: string;
  readonly captureSettings: CaptureSettingsState;
  readonly onToast: (toast: {
    dedupeKey: string;
    severity: 'info' | 'warning' | 'error';
    title: string;
    message: string;
    autoDismissMs: number | null;
  }) => void;
}

export function useScreenshotCoordinator({
  chartAreaEl,
  activeChart,
  activeSymbol,
  activeTimeframe,
  captureSettings,
  onToast,
}: UseScreenshotCoordinatorDeps) {
  const [previewResult, setPreviewResult] = useState<ScreenshotEngineResult | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const executeScreenshot = useCallback(
    async (destinationOverride?: ScreenshotDestination) => {
      if (!chartAreaEl) {
        onToast({
          dedupeKey: 'capture:screenshot-no-target',
          severity: 'warning',
          title: 'Screenshot Unavailable',
          message: 'Chart viewport is not ready yet.',
          autoDismissMs: 3000,
        });
        return;
      }

      setIsCapturing(true);
      try {
        const cfg = captureSettings.screenshotConfig;
        const velaScreenshotDataUrl = (() => {
          if (!activeChart) return null;
          try {
            const renderer = activeChart.renderer as
              | {
                  screenshot?: () => string | null;
                  screenshotCanvas?: () => HTMLCanvasElement | null;
                  renderer?: {
                    screenshot?: () => string | null;
                    screenshotCanvas?: () => HTMLCanvasElement | null;
                  };
                }
              | undefined;
            const fromRenderer =
              renderer?.screenshot?.() ?? renderer?.renderer?.screenshot?.() ?? null;
            if (fromRenderer) return fromRenderer;

            const rendererCanvas =
              renderer?.screenshotCanvas?.() ?? renderer?.renderer?.screenshotCanvas?.() ?? null;
            if (rendererCanvas) return rendererCanvas.toDataURL('image/png');

            if (typeof activeChart.screenshot === 'function') {
              return activeChart.screenshot() ?? null;
            }
            if (typeof activeChart.screenshotCanvas === 'function') {
              const sc = activeChart.screenshotCanvas();
              return sc ? sc.toDataURL('image/png') : null;
            }
          } catch {
            /* non-fatal — engine will fall back to canvas compositing */
          }
          return null;
        })();
        const result = await captureScreenshot({
          targetElement: chartAreaEl,
          targetMeta: {
            type: activeSymbol ? 'canvas' : 'workspace',
            symbol: activeSymbol ?? undefined,
            timeframe: activeTimeframe,
          },
          format: cfg.format,
          quality: cfg.quality,
          resolutionScale: cfg.resolutionScale,
          includeWatermark: cfg.includeWatermark,
          velaScreenshotDataUrl,
        });

        const isPreviewMode = cfg.feedbackMode === 'preview' && !destinationOverride;

        const shouldSave =
          !isPreviewMode &&
          (destinationOverride === 'device'
            ? true
            : destinationOverride === 'clipboard'
            ? false
            : cfg.saveToDevice);
        const shouldCopy =
          destinationOverride === 'clipboard'
            ? true
            : destinationOverride === 'device'
            ? false
            : cfg.copyToClipboard;

        let savedPathLabel = '';
        if (shouldSave) {
          const saveRes = await saveMediaToFolder({
            mediaType: 'screenshot',
            blob: result.blob,
            filename: result.filename,
            customDir: captureSettings.saveDirectories?.screenshot,
          });
          if (!saveRes.ok) {
            onToast({
              dedupeKey: 'capture:screenshot-save-error',
              severity: 'error',
              title: 'Screenshot Save Failed',
              message: saveRes.error ?? 'Could not save screenshot to folder.',
              autoDismissMs: 4000,
            });
          } else {
            savedPathLabel = saveRes.filePath ?? saveRes.filename;
          }
        }
        if (shouldCopy) {
          const copyRes = await copyBlobToClipboard(result.blob, result.canvas);
          if (!copyRes.copied) {
            onToast({
              dedupeKey: 'capture:clipboard-error',
              severity: 'warning',
              title: 'Clipboard Copy Failed',
              message: copyRes.error ?? 'Could not copy screenshot to clipboard.',
              autoDismissMs: 3500,
            });
          }
        }

        if (isPreviewMode) {
          setPreviewResult(result);
        } else {
          const actionLabel =
            shouldSave && shouldCopy
              ? `Saved & copied (${savedPathLabel || result.filename})`
              : shouldCopy
              ? `Copied to clipboard (${result.width}×${result.height})`
              : `Saved ${savedPathLabel || result.filename}`;
          onToast({
            dedupeKey: 'capture:screenshot-done',
            severity: 'info',
            title: 'Screenshot Captured',
            message: actionLabel,
            autoDismissMs: 3500,
          });
        }
      } catch (err) {
        onToast({
          dedupeKey: 'capture:screenshot-error',
          severity: 'error',
          title: 'Screenshot Failed',
          message: err instanceof Error ? err.message : 'Failed to capture screenshot.',
          autoDismissMs: 4000,
        });
      } finally {
        setIsCapturing(false);
      }
    },
    [chartAreaEl, activeChart, activeSymbol, activeTimeframe, captureSettings, onToast]
  );

  const closePreview = useCallback(() => {
    setPreviewResult(null);
  }, []);

  const downloadPreview = useCallback(async () => {
    if (!previewResult) return false;
    const saveRes = await saveMediaToFolder({
      mediaType: 'screenshot',
      blob: previewResult.blob,
      filename: previewResult.filename,
      customDir: captureSettings.saveDirectories?.screenshot,
    });
    if (saveRes.ok) {
      onToast({
        dedupeKey: 'capture:screenshot-saved',
        severity: 'info',
        title: 'Screenshot Saved',
        message: saveRes.filePath
          ? `Saved to ${saveRes.filePath}`
          : `Saved ${saveRes.filename}`,
        autoDismissMs: 3500,
      });
      return true;
    }
    onToast({
      dedupeKey: 'capture:screenshot-save-error',
      severity: 'error',
      title: 'Screenshot Save Failed',
      message: saveRes.error ?? 'Could not save screenshot to folder.',
      autoDismissMs: 4000,
    });
    return false;
  }, [previewResult, captureSettings.saveDirectories?.screenshot, onToast]);

  return {
    isCapturing,
    previewResult,
    executeScreenshot,
    closePreview,
    downloadPreview,
  };
}
